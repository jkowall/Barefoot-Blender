import { describe, expect, test } from "vitest";
import type { StandardBlendHistoryEntry } from "../state/session";
import { useSettingsStore } from "../state/settings";
import {
  applyPage,
  change,
  droppedBlends,
  gasesOf,
  historyOf,
  mergeSets,
  nextBatch,
  pair,
  recordsFrom,
  retryHeld,
  settingInUse,
  settingValue,
  takeSettings,
  waitingCount,
  type LocalChange,
  type RecordSet
} from "./records";
import { DAY_MS, formatStamp, isAhead, nextStamp } from "./stamp";
import type { PulledChange } from "./transport";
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
  canonical([gasesOf(set), historyOf(set), settingValue(set, "pressureUnit"), settingValue(set, "tank"), settingValue(set, "gasModel")]);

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
          setting("pressureUnit", pick(2) ? "psi" : "bar"),
          setting("tank", { size: 80 + pick(40), pressure: 3000 + pick(400) }),
          setting("gasModel", pick(2) ? "ideal" : "gerg2008"),
          blend(entry(`b${step}`)),
          remove("blend", `b${pick(step + 1)}`)
        ];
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
    const a = change(device("a"), [setting("pressureUnit", "bar")], NOW);
    const b = change(device("b"), [setting("gasModel", "ideal")], NOW + 1);
    const both = receive(a, versionsOf(b));
    expect([settingValue(both, "pressureUnit"), settingValue(both, "gasModel")]).toEqual(["bar", "ideal"]);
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
    const set = change(change(device("a"), [setting("pressureUnit", "bar")], NOW), [setting("pressureUnit", "psi")], NOW + 1);
    expect(versionsOf(set)).toMatchObject([{ id: "pressureUnit", body: '{"v":1,"value":"psi"}' }]);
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

  test("drops the oldest past 30 and sends no deletion for it", () => {
    const set = change(allSent(change(device("a"), many(30), NOW)), many(1, 30), NOW + 1);
    expect(historyOf(set)).toHaveLength(30);
    expect(droppedBlends(set)).toEqual(["b0"]);
    expect(versionsOf(set).map(({ id, deleted }) => [id, deleted])).toEqual([["b30", false]]);
  });

  test("keeps a dropped entry away when it comes again", () => {
    const first = change(device("a"), many(30), NOW);
    const log = versionsOf(first);
    const set = receive(change(allSent(first), many(1, 30), NOW + 1), log);
    expect(historyOf(set).map(({ id }) => id)).not.toContain("b0");
  });
});

describe("what cannot be used", () => {
  const at = formatStamp(NOW, 0, "other");
  test.each([
    ["a value out of range", version("gas", "g", at, { name: "G", o2: 140, he: 0, made: "" }), "invalid"],
    ["a name too long", version("gas", "g", at, { name: "G".repeat(33), o2: 30, he: 0, made: "" }), "invalid"],
    ["a unit that does not exist", version("setting", "pressureUnit", at, "atm"), "invalid"],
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
  const other = change(device("b"), [setting("pressureUnit", "bar")], NOW);

  test("waits until the person takes it", () => {
    const set = receive(receive(device("a"), versionsOf(other)), versionsOf(other));
    expect([settingInUse(set, "pressureUnit"), settingValue(set, "pressureUnit")]).toEqual(["psi", "bar"]);
    expect(settingInUse(takeSettings(set), "pressureUnit")).toBe("bar");
  });

  test("gives way to one the person changes here afterwards", () => {
    const set = change(receive(device("a"), versionsOf(other)), [setting("pressureUnit", "psi")], NOW + 1);
    expect([settingInUse(set, "pressureUnit"), settingValue(set, "pressureUnit")]).toEqual(["psi", "psi"]);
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
