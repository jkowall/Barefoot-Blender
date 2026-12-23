import { describe, expect, test } from "vitest";
import type { StandardBlendHistoryEntry } from "../state/session";
import { useSettingsStore } from "../state/settings";
import {
  applyPage,
  change,
  finishTyping,
  gasesOf,
  historyOf,
  isAppearanceHere,
  keepAppearanceHere,
  mergeSets,
  nextBatch,
  pair,
  recordsFrom,
  refuse,
  restamp,
  retryHeld,
  settingBefore,
  settingValue,
  settingsSeen,
  waitingCount,
  type LocalChange,
  type RecordSet
} from "./records";
import { DAY_MS, formatStamp, isAhead, nextStamp } from "./stamp";
import type { PulledChange, SharedSetting } from "./transport";
import { canonical } from "./values";

const NOW = Date.UTC(2026, 11, 22, 12);
const gas = (id: string, o2: number, he = 0, name = id): LocalChange => ({ kind: "gas", id, value: { name, o2, he } });
const setting = (id: string, value: unknown): LocalChange => ({ kind: "setting", id, value });
const entry = (id: string, at = NOW): StandardBlendHistoryEntry => ({
  id,
  createdAt: new Date(at).toISOString(),
  startPressurePsi: 0,
  targetPressurePsi: 3000,
  startO2: 21,
  startHe: 0,
  targetO2: 32,
  targetHe: 0,
  topGasId: "air",
  topGasName: "Air",
  steps: [{ kind: "oxygen", amountPsi: 400, gasName: "Oxygen" }]
});
const blend = ({ id, ...value }: StandardBlendHistoryEntry): LocalChange => ({ kind: "blend", id, value });
const remove = (kind: "gas" | "blend", id: string): LocalChange => ({ kind, id, deleted: true });
const device = (name: string): RecordSet => pair(recordsFrom(useSettingsStore.getInitialState(), [], name, NOW), "account", `pairing-${name}`);

/** Everything the devices sent, as the server keeps it. */
const versionsOf = (...sets: RecordSet[]): PulledChange[] =>
  sets
    .flatMap((set) => (set.pairing ? nextBatch(set, set.pairing).changes.map((sent) => ({ ...sent, deviceId: set.deviceId })) : []))
    .map((sent, index) => ({ ...sent, seq: index + 1 }));

const receive = (set: RecordSet, changes: PulledChange[], now = NOW): RecordSet => {
  if (set.pairing === undefined) throw new Error("not paired");
  const batch = { ...nextBatch(set, set.pairing), changes: [] };
  return applyPage(set, batch, { accepted: 0, cursor: set.pairing.cursor + changes.length, more: false, changes }, now);
};
const version = (kind: string, id: string, hlc: string, value: unknown, v = 1): PulledChange => ({
  seq: 1,
  kind,
  id,
  hlc,
  deviceId: "other",
  deleted: value === undefined,
  body: value === undefined ? null : JSON.stringify({ v, value })
});

const shown = (set: RecordSet): string =>
  canonical([gasesOf(set), historyOf(set, NOW), settingValue(set, "oxygenIsNarcotic"), settingValue(set, "tank"), settingValue(set, "gasModel")]);

/** A repeatable random sequence, so that a failure can be run again. */
const randomFrom = (seed: number) => (): number => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return seed / 2_147_483_648;
};
const shuffled = <T,>(items: readonly T[], random: () => number): T[] =>
  items.map((item) => ({ item, at: random() })).sort((a, b) => a.at - b.at).map(({ item }) => item);

describe("stamps", () => {
  test("go up though the clock goes back, and past a full counter", () => {
    const first = nextStamp(undefined, NOW, "a");
    const second = nextStamp(first, NOW - 5000, "a");
    expect(second > first).toBe(true);
    expect(nextStamp(formatStamp(NOW, 0xffff, "a"), NOW, "a")).toBe(formatStamp(NOW + 1, 0, "a"));
  });

  test("of a clock that ran far ahead hold back only what it stamped", () => {
    let set = change(device("a"), [gas("early", 32)], NOW + 40 * DAY_MS);
    set = change(set, [gas("late", 30)], NOW);
    expect(isAhead(set.records["gas/late"].hlc, NOW)).toBe(false);
    // An edit of the one from the future still has to come after it.
    const edited = change(set, [gas("early", 33)], NOW);
    expect(edited.records["gas/early"].hlc > set.records["gas/early"].hlc).toBe(true);
  });
});

describe("merging", () => {
  test("ends the same on three devices, whatever the order and with repeats", () => {
    for (let seed = 1; seed <= 150; seed += 1) {
      const random = randomFrom(seed);
      const pick = (count: number): number => Math.floor(random() * count);
      const devices = ["a", "b", "c"].map(device);
      const log: PulledChange[] = [];
      for (let step = 0; step < 30; step += 1) {
        const at = pick(3);
        // Clocks that disagree by up to two hours.
        const now = NOW + step * 1000 + (at - 1) * 3_600_000;
        const id = `g${pick(3)}`;
        const made: LocalChange[] = [
          gas(id, pick(100)),
          gas("bank-36", pick(100)),
          remove("gas", id),
          setting("oxygenIsNarcotic", pick(2) === 0),
          setting("tank", { size: 80 + pick(40), pressure: 3000 + pick(400) }),
          setting("gasModel", pick(2) ? "ideal" : "gerg2008"),
          blend(entry(`b${step}`)),
          remove("blend", `b${pick(step + 1)}`)
        ];
        const shownBlends = historyOf(devices[at], now);
        const analyzed = shownBlends[pick(shownBlends.length)];
        if (analyzed !== undefined) made.push(blend({ ...analyzed, analysis: { o2: pick(50), he: pick(50) } }));
        devices[at] = change(devices[at], [made[pick(made.length)]], now);
        log.push(...versionsOf(devices[at]));
        if (random() < 0.3) devices[at] = receive(devices[at], shuffled(log, random).slice(0, pick(log.length + 1)));
      }
      const ends = devices.map((set) => receive(receive(set, shuffled(log, random)), shuffled(log, random)));
      expect(new Set(ends.map(shown)).size, `seed ${seed}`).toBe(1);
      expect(ends.every(({ held }) => Object.keys(held).length === 0)).toBe(true);
    }
  });

  test("keeps changes to two settings from two devices", () => {
    const a = change(device("a"), [setting("oxygenIsNarcotic", true)], NOW);
    const b = change(device("b"), [setting("gasModel", "ideal")], NOW + 1);
    const both = receive(a, versionsOf(b));
    expect([settingValue(both, "oxygenIsNarcotic"), settingValue(both, "gasModel")]).toEqual([true, "ideal"]);
  });

  test("never mixes two versions of a gas or of the tank", () => {
    const a = change(device("a"), [gas("g", 18, 45, "Deep"), setting("tank", { size: 100, pressure: 3442 })], NOW);
    const b = change(device("b"), [gas("g", 32, 0, "Shallow"), setting("tank", { size: 80, pressure: 2640 })], NOW + 1);
    for (const set of [receive(a, versionsOf(b)), receive(b, versionsOf(a))]) {
      expect(gasesOf(set)).toContainEqual({ id: "g", name: "Shallow", o2: 32, he: 0 });
      expect(settingValue(set, "tank")).toEqual({ size: 80, pressure: 2640 });
    }
  });

  test("never sends a default, and lets no default overwrite a choice", () => {
    const fresh = device("fresh");
    expect(waitingCount(fresh)).toBe(0);
    const chosen = change(device("a"), [setting("gasModel", "ideal"), remove("gas", "bank-36")], NOW - 10 * DAY_MS);
    const merged = receive(fresh, versionsOf(chosen));
    expect(settingValue(merged, "gasModel")).toBe("ideal");
    expect(gasesOf(merged)).toEqual([]);
  });

  test("sends a default that the person went back to", () => {
    const set = change(change(device("a"), [setting("gasModel", "ideal")], NOW), [setting("gasModel", "gerg2008")], NOW + 1);
    expect(versionsOf(set)).toMatchObject([{ id: "gasModel", body: '{"v":1,"value":"gerg2008"}' }]);
  });

  test("lets no later edit undo a deletion", () => {
    const start = change(device("a"), [gas("g", 32)], NOW);
    const b = receive(device("b"), versionsOf(start));
    const deleted = change(start, [remove("gas", "g")], NOW + 1);
    const edited = change(b, [gas("g", 40)], NOW + 5000);
    expect(gasesOf(receive(deleted, versionsOf(edited)))).not.toContainEqual(expect.objectContaining({ id: "g" }));
    expect(gasesOf(receive(edited, versionsOf(deleted)))).not.toContainEqual(expect.objectContaining({ id: "g" }));
  });
});

describe("history", () => {
  const many = (count: number, from = 0): LocalChange[] =>
    Array.from({ length: count }, (_, index) => blend(entry(`b${from + index}`)));
  const allSent = (set: RecordSet): RecordSet => {
    if (set.pairing === undefined) return set;
    const batch = nextBatch(set, set.pairing);
    return applyPage(set, batch, { accepted: batch.changes.length, cursor: 1, more: false, changes: [] }, NOW);
  };

  const clear: LocalChange = { kind: "blend", clear: true };
  const historyIds = (set: RecordSet, now = NOW): string[] => historyOf(set, now).map(({ id }) => id);

  test("shows the newest 30, and the next one when one of them is removed", () => {
    const set = change(change(device("a"), many(30), NOW), many(1, 30), NOW + 1);
    expect(historyIds(set)).toHaveLength(30);
    expect(historyIds(set)).not.toContain("b0");
    expect(historyIds(change(set, [remove("blend", "b30")], NOW + 2))).toContain("b0");
  });

  test("lets go of what is older than the 200 it keeps, once sent, and sends no deletion for it", () => {
    const set = change(allSent(change(device("a"), many(200), NOW)), many(1, 200), NOW + 1);
    expect(set.records["blend/b0"].state).toBe("dropped");
    expect(versionsOf(set).map(({ id, deleted }) => [id, deleted])).toEqual([["b200", false]]);
    expect(receive(set, versionsOf(change(device("a"), many(1), NOW))).records["blend/b0"].state).toBe("dropped");
  });

  test("keeps what still waits to be sent, however old", () => {
    const set = change(change(device("a"), many(200), NOW), many(5, 200), NOW + 1);
    expect(versionsOf(set).map(({ id }) => id)).toContain("b0");
  });

  test("is cleared with the entries that are no longer shown", () => {
    const set = change(allSent(change(allSent(change(device("a"), many(200), NOW)), many(1, 200), NOW + 1)), [clear], NOW + 2);
    expect(historyIds(set)).toEqual([]);
    expect(waitingCount(set)).toBe(201);
    expect(Object.entries(set.records).filter(([key, { state }]) => key.startsWith("blend/") && state !== "deleted")).toEqual([]);
  });

  test("keeps an analyzed blend in its place on every device, and the later of two readings", () => {
    const start = change(change(device("a"), [blend(entry("old"))], NOW), [blend(entry("new"))], NOW + 1);
    const b = change(receive(device("b"), versionsOf(start)), [blend({ ...entry("old"), analysis: { o2: 31.5 } })], NOW + 2);
    const a = change(start, [blend({ ...entry("old"), analysis: { o2: 31.8, he: 0 } })], NOW + 3);
    for (const set of [receive(a, versionsOf(b)), receive(b, versionsOf(a))]) {
      expect(historyOf(set, NOW).map(({ id, analysis }) => [id, analysis])).toEqual([["new", undefined], ["old", { o2: 31.8, he: 0 }]]);
    }
  });

  test("does not bring back a removed blend when another device analyzes it", () => {
    const start = change(device("a"), [blend(entry("gone"))], NOW);
    const analyzed = change(receive(device("b"), versionsOf(start)), [blend({ ...entry("gone"), analysis: { o2: 32 } })], NOW + 5);
    const removed = change(start, [remove("blend", "gone")], NOW + 1);
    expect(historyIds(receive(removed, versionsOf(analyzed)))).toEqual([]);
    expect(historyIds(receive(analyzed, versionsOf(removed)))).toEqual([]);
  });

  test("shows a new entry though the clock once ran years ahead", () => {
    const future = change(device("a"), many(30), NOW + 900 * DAY_MS);
    expect(historyIds(change(future, many(1, 30), NOW))[0]).toBe("b30");
  });
});

describe("pairing with another account", () => {
  const cleaned = (): RecordSet => change(device("a"), [remove("gas", "mine"), remove("gas", "bank-36"), remove("blend", "old")], NOW);

  test("does not delete there what was deleted here before", () => {
    const set = pair(cleaned(), "other", "p2");
    expect(versionsOf(set)).toEqual([]);
    expect(gasesOf(set)).toEqual([]);
  });

  test("nor when another tab still holds those deletions", () => {
    const before = cleaned();
    expect(versionsOf(mergeSets(before, pair(before, "other", "p2")))).toEqual([]);
    expect(versionsOf(mergeSets(pair(before, "other", "p2"), before))).toEqual([]);
  });
});

describe("what is being typed", () => {
  test("is shown but not sent until it is finished", () => {
    const set = change(device("a"), [gas("g", 3)], NOW, true);
    expect([gasesOf(set).some(({ id }) => id === "g"), waitingCount(set), versionsOf(set)]).toEqual([true, 0, []]);
    expect(waitingCount(finishTyping(set, NOW - 1))).toBe(0);
    expect(waitingCount(finishTyping(set, NOW))).toBe(1);
  });
});

describe("an answer for a stamp that two tabs used", () => {
  const one = change(device("a"), [gas("g", 30)], NOW);
  const two = change(device("a"), [gas("g", 40)], NOW);
  const batch = nextBatch(one, one.pairing!);
  const answer = { accepted: 1, cursor: 1, more: false, changes: [] };

  test("counts only for the value that was sent", () => {
    expect(two.records["gas/g"].hlc).toBe(one.records["gas/g"].hlc);
    expect(waitingCount(applyPage(one, batch, answer, NOW))).toBe(0);
    const left = applyPage(two, batch, answer, NOW);
    expect(waitingCount(left)).toBe(1);
    const [conflict] = nextBatch(left, left.pairing!).changes;
    expect(restamp(left, [conflict], NOW).records["gas/g"].hlc > one.records["gas/g"].hlc).toBe(true);
  });

  test("refuses only the value that was sent, and not a deletion", () => {
    expect(refuse(one, batch.changes[0], "invalid").records["gas/g"].unsent).toBe("invalid");
    expect(refuse(two, batch.changes[0], "invalid").records["gas/g"].unsent).toBeUndefined();
    const { hlc } = one.records["gas/g"];
    const deleted: RecordSet = { ...one, records: { "gas/g": { hlc, state: "deleted" } } };
    expect(waitingCount(applyPage(deleted, batch, answer, NOW))).toBe(1);
  });
});

describe("what cannot be used", () => {
  const at = formatStamp(NOW, 0, "other");
  test.each([
    ["a value out of range", version("gas", "g", at, { name: "G", o2: 140, he: 0, made: "" }), "invalid"],
    ["more oxygen and helium than fits", version("gas", "g", at, { name: "G", o2: 60, he: 60, made: "" }), "invalid"],
    ["a blend with such a mix", version("blend", "b", at, { ...entry("b"), targetO2: 60, targetHe: 60 }), "invalid"],
    ["a blend with an analysis that can't be", version("blend", "b", at, { ...entry("b"), analysis: { o2: 60, he: 60 } }), "invalid"],
    ["a name too long", version("gas", "g", at, { name: "G".repeat(33), o2: 30, he: 0, made: "" }), "invalid"],
    ["a gas model that does not exist", version("setting", "gasModel", at, "atm"), "invalid"],
    ["a blend without its steps", version("blend", "b", at, { ...entry("b"), steps: undefined }), "invalid"],
    ["text that is not JSON", { ...version("gas", "g", at, {}), body: "{" }, "invalid"],
    ["no real stamp", version("gas", "g", "yesterday", { name: "G", o2: 30, he: 0, made: "" }), "invalid"],
    ["a later form", version("gas", "g", at, { mix: [30, 0] }, 2), "newer"],
    ["a setting this version lacks", version("setting", "altitude", at, 5000), "newer"],
    ["a setting named like a built-in", version("setting", "constructor", at, 1), "newer"],
    ["a kind this version lacks", version("cylinder", "c", at, {}), "newer"],
    ["a date two days ahead", version("gas", "g", formatStamp(NOW + 2 * DAY_MS, 0, "other"), { name: "G", o2: 30, he: 0, made: "" }), "ahead"]
  ])("is kept aside, counted, and not applied: %s", (_name, change_, reason) => {
    const set = receive(device("a"), [change_]);
    expect(Object.values(set.held).map((held) => held.reason)).toEqual([reason]);
    expect(shown(set)).toBe(shown(device("a")));
  });

  test("is used once its date has come", () => {
    const early = version("gas", "g", formatStamp(NOW + 2 * DAY_MS, 0, "other"), { name: "G", o2: 30, he: 0, made: "" });
    const set = retryHeld(receive(device("a"), [early]), NOW + 2 * DAY_MS);
    expect(set.held).toEqual({});
    expect(gasesOf(set).map(({ id }) => id)).toContain("g");
  });

  test("stays on this device when it was made here", () => {
    const set = change(device("a"), [setting("defaultMaxPPO2", Number.NaN), blend({ ...entry("b"), topGasName: "x".repeat(70_000) })], NOW);
    // JSON turns NaN into null, which is a cleared field.
    expect(set.records["setting/defaultMaxPPO2"].unsent).toBeUndefined();
    expect(set.records["blend/b"].unsent).toBe("too-large");
    expect(versionsOf(set).map(({ id }) => id)).toEqual(["defaultMaxPPO2"]);
  });
});

describe("a setting changed on another device", () => {
  const other = change(device("b"), [setting("gasModel", "ideal")], NOW);

  test("is used at once, and the value before it is kept until the person has seen that", () => {
    const set = receive(receive(device("a"), versionsOf(other)), versionsOf(other));
    expect([settingBefore(set, "gasModel"), settingValue(set, "gasModel")]).toEqual(["gerg2008", "ideal"]);
    expect(settingBefore(settingsSeen(set), "gasModel")).toBe("ideal");
  });

  test("is told also when the number was cleared here", () => {
    const cleared = change(device("a"), [setting("pricePerCuFtO2", null)], NOW - 1);
    const set = receive(cleared, versionsOf(change(device("b"), [setting("pricePerCuFtO2", 2)], NOW)));
    expect([settingBefore(set, "pricePerCuFtO2"), settingValue(set, "pricePerCuFtO2")]).toEqual([null, 2]);
  });

  test("gives way to one the person changes here afterwards", () => {
    const set = change(receive(device("a"), versionsOf(other)), [setting("gasModel", "gerg2008")], NOW + 1);
    expect([settingBefore(set, "gasModel"), settingValue(set, "gasModel")]).toEqual(["gerg2008", "gerg2008"]);
    expect(waitingCount(set)).toBe(1);
  });
});

describe("two copies of one device", () => {
  test("merge to the same, whichever is stored", () => {
    const start = change(device("a"), [gas("g", 32)], NOW);
    const one = change(start, [gas("one", 30), remove("gas", "g")], NOW + 1);
    const two = change(start, [gas("two", 40), gas("g", 50)], NOW + 2);
    expect(canonical(mergeSets(one, two))).toBe(canonical(mergeSets(two, one)));
    expect(gasesOf(mergeSets(one, two)).map(({ id }) => id)).toEqual(["bank-36", "one", "two"]);
  });
});

describe("the settings every Barefoot app shares", () => {
  /** The account's shared settings, by the server's rules (worker/shared.ts). */
  const server = () => {
    const stored = new Map<string, SharedSetting>();
    return {
      stored,
      /** One call. `meanwhile` is what the person changes while it runs. */
      sync(set: RecordSet, now = NOW, meanwhile = (it: RecordSet): RecordSet => it): RecordSet {
        const batch = nextBatch(set, set.pairing!);
        for (const { name, value, changedAt } of batch.shared) {
          const at = Math.min(changedAt, now);
          if (at > (stored.get(name)?.changedAt ?? -1)) stored.set(name, { name, value, changedAt: at });
        }
        const page = { accepted: batch.changes.length, cursor: 0, more: false, changes: [], shared: [...stored.values()] };
        return applyPage(meanwhile(set), batch, page, now);
      }
    };
  };
  const unit = (set: RecordSet): unknown => settingValue(set, "pressureUnit");

  test("go to the account by their shared names, and not as records of Blender's", () => {
    const set = change(device("a"), [setting("pressureUnit", "bar"), setting("name", " Ana "), setting("gasModel", "ideal")], NOW);
    const batch = nextBatch(set, set.pairing!);
    expect(batch.changes.map(({ id }) => id)).toEqual(["gasModel"]);
    expect(batch.shared).toMatchObject([
      { name: "units.pressure", value: "bar", changedAt: NOW },
      { name: "name", value: "Ana", changedAt: NOW }
    ]);
    expect(waitingCount(server().sync(set))).toBe(0);
  });

  test("end the same on every device, with the newest change, though the clocks disagree", () => {
    for (let seed = 1; seed <= 150; seed += 1) {
      const random = randomFrom(seed);
      const pick = (count: number): number => Math.floor(random() * count);
      const account = server();
      const devices = ["a", "b", "c"].map(device);
      let last: unknown;
      for (let step = 1; step <= 30; step += 1) {
        const at = pick(3);
        const now = NOW + step * 1000;
        // Up to two days off, either way. Having just heard from the account, a change is the newest.
        const local = now + (at - 1) * 2 * DAY_MS;
        devices[at] = account.sync(devices[at], now);
        if (random() < 0.5) continue;
        last = pick(2) ? "psi" : "bar";
        devices[at] = account.sync(change(devices[at], [setting("pressureUnit", last)], local), now + 1);
      }
      const ends = devices.map((set) => account.sync(set, NOW + 40_000));
      expect(ends.map(unit), `seed ${seed}`).toEqual(Array(3).fill(last ?? "psi"));
      expect(ends.map(waitingCount)).toEqual([0, 0, 0]);
    }
  });

  test("give way on joining when nobody kept the time, and are sent when the account has none", () => {
    const old = (name: string, pressureUnit: "bar" | "psi"): RecordSet => {
      const settings = { ...useSettingsStore.getInitialState(), pressureUnit, depthUnit: "m" as const };
      return pair(recordsFrom(settings, [], name, NOW), "account", `pairing-${name}`);
    };
    const account = server();
    account.stored.set("units.pressure", { name: "units.pressure", value: "psi", changedAt: 5 });
    const set = account.sync(old("a", "bar"));
    expect([unit(set), settingBefore(set, "pressureUnit")]).toEqual(["psi", "bar"]);
    expect(account.stored.get("units.depth")).toEqual({ name: "units.depth", value: "m", changedAt: 0 });
    // A default nobody chose is not sent.
    expect(account.stored.has("units.temperature")).toBe(false);
  });

  test("go once more from a device that had sent them as records of Blender's", () => {
    const set = change(device("a"), [setting("pressureUnit", "bar")], NOW);
    set.records["setting/pressureUnit"].sent = "pairing-a";
    const account = server();
    expect(unit(account.sync(set))).toBe("bar");
    expect(account.stored.get("units.pressure")?.value).toBe("bar");
    // What such a version sends is not used.
    expect(unit(receive(device("b"), [version("setting", "pressureUnit", formatStamp(NOW, 0, "a"), "bar")]))).toBe("psi");
  });

  test("keep a change made while the call ran, and send it next", () => {
    const account = server();
    account.stored.set("units.pressure", { name: "units.pressure", value: "psi", changedAt: NOW + 50 });
    let set = account.sync(device("a"), NOW + 60, (it) => change(it, [setting("pressureUnit", "bar")], NOW));
    expect([unit(set), waitingCount(set)]).toEqual(["bar", 1]);
    set = account.sync(set, NOW + 60);
    expect([unit(set), account.stored.get("units.pressure")?.value]).toEqual(["bar", "bar"]);
  });

  test("leave this device's own in place of a value it does not know", () => {
    const account = server();
    account.stored.set("theme", { name: "theme", value: "neon", changedAt: NOW + 5 });
    const set = account.sync(change(device("a"), [setting("appearance", "sunlight")], NOW), NOW + 9);
    expect([settingValue(set, "appearance"), waitingCount(set)]).toEqual(["sunlight", 0]);
  });

  test("leave out an appearance kept on this device, until the person shares it again", () => {
    const account = server();
    account.stored.set("theme", { name: "theme", value: "dark", changedAt: 5 });
    let set = keepAppearanceHere(change(account.sync(device("a")), [setting("appearance", "sunlight")], NOW), true, NOW + 1);
    set = account.sync(change(set, [setting("appearance", "device")], NOW + 2), NOW + 3);
    expect([settingValue(set, "appearance"), isAppearanceHere(set), account.stored.get("theme")?.value]).toEqual(["device", true, "dark"]);
    set = account.sync(keepAppearanceHere(set, false, NOW + 4), NOW + 5);
    expect([settingValue(set, "appearance"), isAppearanceHere(set), account.stored.get("theme")?.value]).toEqual(["dark", false, "dark"]);
    // Nobody shared one yet: this device's goes.
    account.stored.clear();
    set = account.sync(account.sync(keepAppearanceHere(keepAppearanceHere(set, true, NOW + 6), false, NOW + 7), NOW + 8), NOW + 9);
    expect([account.stored.get("theme")?.value, waitingCount(set)]).toEqual(["dark", 0]);
  });
});
