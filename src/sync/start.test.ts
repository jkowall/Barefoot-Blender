import { beforeEach, describe, expect, test, vi } from "vitest";
import type { StandardBlendHistoryEntry } from "../state/session";
import type { RecordSet } from "./records";

vi.mock("../auth/native", () => ({ createNativeFetch: () => fetch, nativeClientOptions: {} }));

const SETTINGS_KEY = "barefoot-blender-settings";
const SESSION_KEY = "barefoot-blender-session";
const RECORDS_KEY = "barefoot-blender-records";

const entry = (id: string, createdAt: string): StandardBlendHistoryEntry => ({
  id,
  createdAt,
  startPressurePsi: 500,
  targetPressurePsi: 3000,
  startO2: 32,
  startHe: 0,
  targetO2: 18,
  targetHe: 45,
  topGasId: "air",
  topGasName: "Air",
  tankSizeCuFt: 80,
  tankRatedPressurePsi: 3000,
  startTemperatureF: 70,
  stageTemperaturesF: {},
  stageTemperatureTouched: {},
  estimatedCost: 41.2,
  estimatedCostBasis: "gerg2008",
  steps: [{ kind: "helium", amountPsi: 1200, gasName: "Helium" }]
});

/** What version 1.2.1 stores, for someone who changed some things. */
const today = {
  settings: {
    state: {
      appearance: "sunlight",
      pressureUnit: "bar",
      depthUnit: "ft",
      temperatureUnit: "f",
      gasModel: "gerg2008",
      defaultMaxPPO2: 1.3,
      defaultContingencyPPO2: 1.6,
      trainingModeEnabled: true,
      oxygenIsNarcotic: false,
      customGases: [
        { id: "custom-2", name: "Trimix bank", o2: 21, he: 35 },
        { id: "custom-1", name: "New Bank", o2: 32, he: 0 }
      ],
      pricePerCuFtO2: 1,
      pricePerCuFtHe: 3.5,
      pricePerCuFtTopOff: 0.1,
      defaultTankSizeCuFt: 100,
      tankRatedPressure: 3442
    },
    version: 5
  },
  session: {
    state: {
      standardBlend: { startO2: 21, startHe: 0, startPressure: 0, targetO2: 32, targetHe: 0, targetPressure: 200, topGasId: "custom-2" },
      standardBlendHistory: [
        entry("newest", "2026-12-20T10:00:00.000Z"),
        // Two in one millisecond, and one made while the clock was wrong.
        entry("twin-2", "2026-12-19T10:00:00.000Z"),
        entry("twin-1", "2026-12-19T10:00:00.000Z"),
        entry("clock-was-wrong", "2031-01-01T00:00:00.000Z"),
        entry("oldest", "2026-01-01T10:00:00.000Z")
      ],
      multiGas: { gasSources: [{ id: "custom-1", enabled: true }, { id: "air", enabled: true }], selectedAlternativeIndex: 0 },
      utilities: { modGasO2: 28 },
      topOff: { startO2: 32, startHe: 0, startPressure: 40, finalPressure: 200, topGasId: "custom-1" }
    },
    version: 0
  }
};

let stored: Map<string, string>;
let listeners: Map<string, ((event: unknown) => void)[]>;

/** Opens the app: its modules start afresh over what is stored. */
const openApp = async () => {
  vi.resetModules();
  listeners = new Map();
  const target = {
    addEventListener: (name: string, listener: (event: unknown) => void) => listeners.set(name, [...(listeners.get(name) ?? []), listener])
  };
  const localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key)
  };
  vi.stubGlobal("localStorage", localStorage);
  vi.stubGlobal("window", { ...target, localStorage });
  vi.stubGlobal("document", { ...target, visibilityState: "visible" });
  const settings = (await import("../state/settings")).useSettingsStore;
  const session = (await import("../state/session")).useSessionStore;
  const sync = (await import("./status")).useSyncStore;
  const records = await import("./records");
  const { startSync } = await import("./index");
  startSync();
  const read = (): RecordSet => JSON.parse(stored.get(RECORDS_KEY) ?? "null") as RecordSet;
  /** Another tab, which synced, writes the records. */
  const arrive = (next: (set: RecordSet) => RecordSet): void => {
    stored.set(RECORDS_KEY, JSON.stringify(next(read())));
    for (const listener of listeners.get("storage") ?? []) listener({ key: RECORDS_KEY });
  };
  return { settings, session, sync, records, read, arrive };
};

const store = (): void => {
  stored.set(SETTINGS_KEY, JSON.stringify(today.settings));
  stored.set(SESSION_KEY, JSON.stringify(today.session));
};

beforeEach(() => {
  stored = new Map();
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("offline"))));
  return () => vi.unstubAllGlobals();
});

describe("the first start of a version that syncs", () => {
  test("changes nothing the person sees, and makes no request", async () => {
    store();
    const { settings, session } = await openApp();
    const { state } = today.settings;
    expect(settings.getState()).toMatchObject(state);
    expect(settings.getState().customGases).toEqual(state.customGases);
    expect(session.getState()).toMatchObject(today.session.state);
    expect(session.getState().standardBlendHistory).toEqual(today.session.state.standardBlendHistory);
    expect(fetch).not.toHaveBeenCalled();
  });

  test("leaves the older keys readable for the version before", async () => {
    store();
    await openApp();
    expect(JSON.parse(stored.get(SETTINGS_KEY) ?? "")).toMatchObject(today.settings);
    expect(JSON.parse(stored.get(SESSION_KEY) ?? "")).toMatchObject(today.session);
  });

  test("counts only what differs from the defaults as chosen, and older than any change from now on", async () => {
    store();
    const { read, settings } = await openApp();
    expect(Object.keys(read().records).sort()).toEqual([
      "blend/clock-was-wrong",
      "blend/newest",
      "blend/oldest",
      "blend/twin-1",
      "blend/twin-2",
      "gas/bank-36",
      "gas/custom-1",
      "gas/custom-2",
      "setting/appearance",
      "setting/defaultMaxPPO2",
      "setting/pressureUnit",
      "setting/tank",
      "setting/trainingModeEnabled"
    ]);
    // Removed before anything recorded when, so it is not sent as a deletion.
    expect(read().records["gas/bank-36"].state).toBe("hidden");
    const old = read().records["setting/pressureUnit"].hlc;
    settings.getState().setDepthUnit("m");
    expect(read().records["setting/depthUnit"].hlc > old).toBe(true);
  });

  test("on a new device has nothing to send", async () => {
    const { read } = await openApp();
    expect(read().records).toEqual({});
  });
});

describe("settings that began to sync later", () => {
  const PROFILE_KEY = "barefoot-blender-profile";
  const late = ["name", "appearance", "trainingModeEnabled"];
  const nameOf = async (): Promise<string> => (await import("../state/profile")).useProfileStore.getState().name;

  test("are kept and taken in on a device that has records from before", async () => {
    store();
    const { read } = await openApp();
    const before = read();
    for (const id of late) delete before.records[`setting/${id}`];
    stored.set(RECORDS_KEY, JSON.stringify(before));
    stored.set(PROFILE_KEY, JSON.stringify({ state: { name: "Ana" }, version: 0 }));
    const again = await openApp();
    expect(await nameOf()).toBe("Ana");
    expect(again.settings.getState()).toMatchObject({ appearance: "sunlight", trainingModeEnabled: true });
    expect(late.map((id) => again.read().records[`setting/${id}`].value)).toEqual(["Ana", "sunlight", true]);
    // Older than any change made on purpose since.
    expect(again.read().records["setting/name"].hlc).toBe(again.read().records["setting/pressureUnit"].hlc);
  });

  test("are used at once when another device changes them, and so is a cleared name", async () => {
    store();
    stored.set(PROFILE_KEY, JSON.stringify({ state: { name: "Ana" }, version: 0 }));
    const { settings, sync, records, arrive } = await openApp();
    const from = (values: Record<string, unknown>, seq: number): void =>
      arrive((set) => {
        const paired = set.pairing === undefined ? records.pair(set, "me", "p") : set;
        const other = records.change(
          records.pair(records.recordsFrom({}, [], "other", 0), "me", "q"),
          Object.entries(values).map(([id, value]) => ({ kind: "setting", id, value })),
          Date.now() + seq
        );
        const changes = records.nextBatch(other, other.pairing!).changes.filter(({ id }) => id in values).map((change, index) => ({ ...change, seq: seq * 10 + index, deviceId: "other" }));
        return records.applyPage(paired, { ...records.nextBatch(paired, paired.pairing!), changes: [] }, { accepted: 0, cursor: seq * 10 + 9, more: false, changes }, Date.now());
      });
    from({ name: "Ben", appearance: "device", trainingModeEnabled: false }, 1);
    expect(await nameOf()).toBe("Ben");
    expect(settings.getState()).toMatchObject({ appearance: "device", trainingModeEnabled: false });
    expect(sync.getState().changedElsewhere).toEqual([]);
    from({ name: "" }, 2);
    expect(await nameOf()).toBe("");
  });

  test("are recorded when the person changes the name", async () => {
    const { read } = await openApp();
    (await import("../state/profile")).useProfileStore.getState().setName("Ana");
    expect(read().records["setting/name"].value).toBe("Ana");
  });
});

describe("a change by the person", () => {
  test("is kept in the records, deletions included", async () => {
    store();
    const { settings, session, read } = await openApp();
    settings.getState().upsertCustomGas({ id: "custom-1", name: "Bank 40", o2: 40, he: 0 });
    settings.getState().removeCustomGas("custom-2");
    session.getState().removeStandardBlendHistory("oldest");
    expect(read().records["gas/custom-1"].value).toMatchObject({ name: "Bank 40", o2: 40, he: 0 });
    expect(read().records["gas/custom-2"].state).toBe("deleted");
    expect(read().records["blend/oldest"].state).toBe("deleted");
    session.getState().clearStandardBlendHistory();
    expect(Object.entries(read().records).filter(([key, { state }]) => key.startsWith("blend/") && state !== "deleted")).toEqual([]);
    const again = await openApp();
    expect(again.settings.getState().customGases).toEqual([{ id: "custom-1", name: "Bank 40", o2: 40, he: 0 }]);
    expect(again.session.getState().standardBlendHistory).toEqual([]);
  });

  test("made while sync was switched off is taken in later", async () => {
    store();
    await openApp();
    vi.resetModules();
    const settings = (await import("../state/settings")).useSettingsStore;
    const session = (await import("../state/session")).useSessionStore;
    (await import("./whileOff")).listChangesWhileOff();
    settings.getState().upsertCustomGas({ id: "custom-1", name: "New Bank", o2: 34, he: 0 });
    settings.getState().upsertCustomGas({ id: "custom-1", name: "New Bank", o2: 35, he: 0 });
    settings.getState().setPressureUnit("psi");
    session.getState().addStandardBlendHistory(entry("while-off", "2026-12-21T10:00:00.000Z"));
    const again = await openApp();
    expect(again.settings.getState().pressureUnit).toBe("psi");
    expect(again.settings.getState().customGases).toContainEqual({ id: "custom-1", name: "New Bank", o2: 35, he: 0 });
    expect(again.session.getState().standardBlendHistory[0].id).toBe("while-off");
    expect(stored.has("barefoot-blender-records-while-off")).toBe(false);
  });
});

describe("the history", () => {
  test("keeps its older entries when the only one shown is removed", async () => {
    const { session, read, records, arrive } = await openApp();
    arrive((set) => records.change(set, [{ kind: "blend", id: "a", value: entry("a", "2026-12-20T10:00:00.000Z") }], Date.now()));
    session.getState().removeStandardBlendHistory("a");
    expect(read().records["blend/a"].state).toBe("deleted");
    session.getState().addStandardBlendHistory(entry("b", "2026-12-20T10:00:00.000Z"));
    session.getState().addStandardBlendHistory(entry("c", "2026-12-20T10:00:00.000Z"));
    session.getState().removeStandardBlendHistory("c");
    expect(session.getState().standardBlendHistory.map(({ id }) => id)).toEqual(["b"]);
  });

  test("stays cleared when that happened while sync was off", async () => {
    store();
    await openApp();
    vi.resetModules();
    const session = (await import("../state/session")).useSessionStore;
    (await import("./whileOff")).listChangesWhileOff();
    session.getState().addStandardBlendHistory(entry("while-off", "2026-12-21T10:00:00.000Z"));
    session.getState().clearStandardBlendHistory();
    session.getState().addStandardBlendHistory(entry("after", "2026-12-21T11:00:00.000Z"));
    const again = await openApp();
    expect(again.session.getState().standardBlendHistory.map(({ id }) => id)).toEqual(["after"]);
  });

  test("keeps a blend in its place when its analysis is recorded, and sends it again", async () => {
    const { session, read } = await openApp();
    session.getState().addStandardBlendHistory(entry("a", "2026-12-20T10:00:00.000Z"));
    session.getState().addStandardBlendHistory(entry("b", "2026-12-20T11:00:00.000Z"));
    const added = read().records["blend/a"].hlc;
    session.getState().setStandardBlendAnalysis("a", { o2: 18.2, he: 44.6 });
    const shown = session.getState().standardBlendHistory;
    expect(shown.map(({ id, analysis }) => [id, analysis])).toEqual([["b", undefined], ["a", { o2: 18.2, he: 44.6 }]]);
    expect(shown[1]).not.toHaveProperty("made");
    expect(read().records["blend/a"].hlc > added).toBe(true);
    expect(read().records["blend/a"].value).toMatchObject({ made: added, analysis: { o2: 18.2, he: 44.6 } });
    session.getState().setStandardBlendAnalysis("a", undefined);
    expect(read().records["blend/a"].value).not.toHaveProperty("analysis");
    expect((await openApp()).session.getState().standardBlendHistory.map(({ id }) => id)).toEqual(["b", "a"]);
  });

  test("keeps the place of a blend added and analyzed while sync was off", async () => {
    store();
    await openApp();
    vi.useFakeTimers({ now: Date.now() + 60_000 });
    try {
      vi.resetModules();
      const session = (await import("../state/session")).useSessionStore;
      (await import("./whileOff")).listChangesWhileOff();
      session.getState().addStandardBlendHistory(entry("first", "2026-12-21T10:00:00.000Z"));
      vi.advanceTimersByTime(1000);
      session.getState().addStandardBlendHistory(entry("second", "2026-12-21T11:00:00.000Z"));
      vi.advanceTimersByTime(1000);
      session.getState().setStandardBlendAnalysis("first", { o2: 18 });
      vi.advanceTimersByTime(1000);
      const history = (await openApp()).session.getState().standardBlendHistory;
      expect(history.slice(0, 2).map(({ id, analysis }) => [id, analysis])).toEqual([["second", undefined], ["first", { o2: 18 }]]);
    } finally {
      vi.useRealTimers();
    }
  });
});

test("a change made while sync was off keeps its own time", async () => {
  store();
  await openApp();
  vi.useFakeTimers({ now: Date.now() + 60_000 });
  try {
    vi.resetModules();
    const settings = (await import("../state/settings")).useSettingsStore;
    (await import("./whileOff")).listChangesWhileOff();
    const at = Date.now();
    settings.getState().setPressureUnit("psi");
    vi.setSystemTime(at + 86_400_000);
    const { read } = await openApp();
    expect(Number(read().records["setting/pressureUnit"].hlc.slice(0, 13))).toBe(at);
  } finally {
    vi.useRealTimers();
  }
});

describe("another tab", () => {
  test("that changes a unit changes it here, and the numbers with it", async () => {
    store();
    const { settings, session, records, arrive } = await openApp();
    arrive((set) => records.change(set, [{ kind: "setting", id: "pressureUnit", value: "psi" }], Date.now()));
    expect(settings.getState().pressureUnit).toBe("psi");
    expect(session.getState().standardBlend.targetPressure).toBeCloseTo(2900.75, 1);
  });

  test("with Settings open changes nothing here until it closes", async () => {
    store();
    const { settings, records, arrive } = await openApp();
    arrive((set) => records.change(set, [{ kind: "gas", id: "custom-1", value: { name: "New Bank", o2: 5, he: 0 } }], Date.now(), true));
    expect(settings.getState().customGases[1].o2).toBe(32);
    arrive((set) => records.finishTyping(set, Date.now()));
    expect(settings.getState().customGases[1].o2).toBe(5);
  });
});

describe("a change from another device", () => {
  test("to a gas in use leaves the numbers on screen, and the list shows the new one", async () => {
    store();
    const { settings, session, records, arrive } = await openApp();
    arrive((set) =>
      records.change(
        set,
        [
          { kind: "gas", id: "custom-2", deleted: true },
          { kind: "gas", id: "custom-1", value: { name: "New Bank", o2: 50, he: 0 } }
        ],
        Date.now()
      )
    );
    expect(settings.getState().customGases).toEqual([{ id: "custom-1", name: "New Bank", o2: 50, he: 0 }]);
    expect(session.getState().standardBlend).toMatchObject({
      topGasId: "kept:custom-2",
      keptGas: { id: "kept:custom-2", name: "Trimix bank", o2: 21, he: 35 }
    });
    expect(session.getState().topOff.keptGas).toMatchObject({ name: "New Bank", o2: 32, he: 0 });
    expect(session.getState().multiGas.gasSources).toEqual([
      { id: "custom", customO2: 32, customHe: 0, enabled: true },
      { id: "air", enabled: true }
    ]);
    // The gas is still deleted, and still in use, after the app opens again.
    expect((await openApp()).session.getState().standardBlend.keptGas?.o2).toBe(21);
  });

  test("to a unit is used at once with the inputs converted, and the notice stays over a restart", async () => {
    store();
    const { settings, session, sync, records, arrive } = await openApp();
    arrive((set) => {
      const paired = records.pair(set, "me", "p");
      const other = records.change(records.pair(records.recordsFrom({}, [], "other", 0), "me", "q"), [{ kind: "setting", id: "pressureUnit", value: "psi" }], Date.now());
      const [change] = records.nextBatch(other, other.pairing!).changes.filter(({ id }) => id === "pressureUnit");
      const page = { accepted: 0, cursor: 1, more: false, changes: [{ ...change, seq: 1, deviceId: "other" }] };
      return records.applyPage(paired, { ...records.nextBatch(paired, paired.pairing!), changes: [] }, page, Date.now());
    });
    expect(settings.getState().pressureUnit).toBe("psi");
    expect(session.getState().standardBlend.targetPressure).toBe(2900.75);
    const notice = [{ id: "pressureUnit", label: "Pressure unit", from: "BAR", to: "PSI" }];
    expect(sync.getState().changedElsewhere).toEqual(notice);
    const again = await openApp();
    expect(again.settings.getState().pressureUnit).toBe("psi");
    expect(again.sync.getState().changedElsewhere).toEqual(notice);
    again.sync.getState().settingsSeen();
    expect(again.session.getState().standardBlend).toMatchObject({ startPressure: 0, targetPressure: 2900.75 });
    expect(again.session.getState().topOff).toMatchObject({ startPressure: 580.15, finalPressure: 2900.75 });
    expect(again.sync.getState().changedElsewhere).toEqual([]);
  });

  test("to the tank, made in cu ft and PSI, is told in liters and bar in bar mode", async () => {
    store();
    const { settings, sync, records, arrive } = await openApp();
    arrive((set) => {
      const paired = records.pair(set, "me", "p");
      const other = records.change(records.pair(records.recordsFrom({}, [], "other", 0), "me", "q"), [{ kind: "setting", id: "tank", value: { size: 80, pressure: 3000 } }], Date.now());
      const [change] = records.nextBatch(other, other.pairing!).changes.filter(({ id }) => id === "tank");
      const page = { accepted: 0, cursor: 1, more: false, changes: [{ ...change, seq: 1, deviceId: "other" }] };
      return records.applyPage(paired, { ...records.nextBatch(paired, paired.pairing!), changes: [] }, page, Date.now());
    });
    expect(sync.getState().changedElsewhere).toEqual([
      { id: "tank", label: "Tank defaults", from: "12.09 L @ 237 BAR (100 cu ft)", to: "11.1 L @ 207 BAR (80 cu ft)" }
    ]);
    expect(settings.getState()).toMatchObject({ defaultTankSizeCuFt: 80, tankRatedPressure: 3000 });
  });

  test("to a unit that came just before the app closed converts the inputs at the next start", async () => {
    store();
    const { records, read } = await openApp();
    // Saved by a sync, but never shown. 1.5.0 left its unanswered notices like this too.
    const set = read();
    const other = records.change(records.recordsFrom({}, [], "other", 0), [{ kind: "setting", id: "pressureUnit", value: "psi" }], Date.now());
    set.records["setting/pressureUnit"] = { ...other.records["setting/pressureUnit"], use: "bar" };
    stored.set(RECORDS_KEY, JSON.stringify(set));
    for (let start = 0; start < 2; start += 1) {
      const { settings, session } = await openApp();
      expect(settings.getState().pressureUnit).toBe("psi");
      expect(session.getState().standardBlend.targetPressure).toBe(2900.75);
    }
  });

  test("waits while Settings is open", async () => {
    store();
    const { settings, sync, records, arrive } = await openApp();
    sync.getState().setEditing(true);
    arrive((set) => records.change(set, [{ kind: "gas", id: "custom-1", deleted: true }], Date.now()));
    expect(settings.getState().customGases).toHaveLength(2);
    sync.getState().setEditing(false);
    expect(settings.getState().customGases).toHaveLength(1);
  });
});
