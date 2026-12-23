/**
 * Joins the synced records to the app's state. The records decide what is stored; the settings and
 * session stores show it, and go on saving their own copy in the older keys, so an earlier version of
 * the app still finds everything there.
 */
import { createAccountClient } from "../auth/client";
import { createNativeFetch, nativeClientOptions } from "../auth/native";
import { useProfileStore } from "../state/profile";
import { useSessionStore, type SessionState } from "../state/session";
import { useSettingsStore, type GasDefinition, type PressureUnit } from "../state/settings";
import { following } from "../state/sharedStorage";
import { formatTank } from "../utils/format";
import { keepGas } from "../utils/keptGas";
import { isNativeApp } from "../utils/platform";
import { CALL_TIMEOUT_MS, createSyncCall } from "./call";
import { historyChanges, nameChanges, settingsChanges } from "./changes";
import {
  TYPING_MS,
  adoptSettings,
  change,
  finishTyping,
  gasesOf,
  historyOf,
  isAppearanceHere,
  keepAppearanceHere,
  recordsFrom,
  retryHeld,
  settingBefore,
  settingValue,
  settingsSeen,
  waitingCount,
  type LocalChange,
  type RecordSet
} from "./records";
import { browserLock, createSyncService, type SyncStatus } from "./service";
import { useSyncStore, type SyncView } from "./status";
import { RECORDS_KEY, openRecords } from "./store";
import { SETTINGS, canonical, patchFor, type SyncedSettings } from "./values";
import { convertInputs } from "../state/units";
import { changesWhileOff, replay } from "./whileOff";

type Inputs = Pick<SessionState, "standardBlend" | "topOff" | "multiGas">;

/**
 * The inputs on screen after another device changed or deleted a gas: one they use keeps the mix it had.
 */
export const keepInputs = (inputs: Inputs, before: readonly GasDefinition[], after: readonly GasDefinition[]): Partial<Inputs> => {
  const changed = before.filter((gas) => {
    const now = after.find(({ id }) => id === gas.id);
    return now?.o2 !== gas.o2 || now.he !== gas.he;
  });
  const used = (id: string): GasDefinition | undefined => changed.find((gas) => gas.id === id);
  const keep = <T extends { topGasId: string }>(input: T): T | undefined => {
    const gas = used(input.topGasId);
    if (gas === undefined) return undefined;
    const keptGas = keepGas(gas);
    return { ...input, topGasId: keptGas.id, keptGas };
  };
  const standardBlend = keep(inputs.standardBlend);
  const topOff = keep(inputs.topOff);
  const sources = inputs.multiGas.gasSources ?? [];
  return {
    ...(standardBlend && { standardBlend }),
    ...(topOff && { topOff }),
    ...(sources.some(({ id }) => used(id)) && {
      multiGas: {
        ...inputs.multiGas,
        gasSources: sources.map((source) => {
          const gas = used(source.id);
          return gas === undefined ? source : { ...source, id: "custom", customO2: gas.o2, customHe: gas.he };
        })
      }
    })
  };
};

const currentSettings = (): SyncedSettings => ({ ...useSettingsStore.getState(), name: useProfileStore.getState().name });

const describe = (value: unknown, unit: PressureUnit): string => {
  if (value === null) return "none";
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "object") {
    const { size, pressure } = value as { size: number | null; pressure: number | null };
    if (unit === "bar" && size !== null && pressure !== null) return formatTank(size, pressure, unit);
    return `${size ?? "none"} cu ft at ${pressure ?? "none"} PSI`;
  }
  if (value === "ideal") return "Ideal partial pressure";
  if (value === "gerg2008") return "GERG-2008";
  return typeof value === "string" ? value.toUpperCase() : `${value as number}`;
};

const nameOf = (set: RecordSet, key: string): string => {
  const id = key.slice(key.indexOf("/") + 1);
  if (key.startsWith("setting/")) return SETTINGS[id]?.label ?? id;
  const value = set.records[key]?.value as { name?: unknown; createdAt?: unknown } | undefined;
  const name = value?.name ?? value?.createdAt;
  return typeof name === "string" ? name : id;
};

const viewOf = (set: RecordSet, isSaved: boolean): Omit<SyncView, "running" | "outcome"> => {
  const held = { newer: 0, ahead: 0, invalid: 0 };
  const unit = settingValue(set, "pressureUnit") as PressureUnit;
  for (const { reason } of Object.values(set.held)) held[reason] += 1;
  return {
    accountId: set.pairing?.accountId,
    syncedAt: set.pairing?.syncedAt,
    waiting: waitingCount(set),
    held,
    unsent: Object.entries(set.records).flatMap(([key, { unsent }]) =>
      unsent === undefined ? [] : [{ kind: key.slice(0, key.indexOf("/")), name: nameOf(set, key), reason: unsent }]
    ),
    isSaved,
    isAppearanceHere: isAppearanceHere(set),
    changedElsewhere: Object.entries(SETTINGS)
      .filter(([id]) => canonical(settingBefore(set, id)) !== canonical(settingValue(set, id)))
      .map(([id, { label }]) => ({ id, label, from: describe(settingBefore(set, id), unit), to: describe(settingValue(set, id), unit) }))
  };
};

/** Runs before the first render, so the app never shows a value and then replaces it. */
export const startSync = (): void => {
  const native = isNativeApp();
  let applying = false;
  let editing = false;
  let isBehind = false;
  const isVisible = (): boolean => document.visibilityState === "visible";

  /** Shows the records in the app's state, unless Settings is open, here or in another tab, or this tab is out of view. */
  const show = (atStart = false): void => {
    const isTyping = Object.values(records.get().records).some(({ typing }) => typing !== undefined && typing > Date.now() - TYPING_MS);
    if (!atStart && (editing || isTyping || !isVisible())) {
      isBehind = true;
      return;
    }
    isBehind = false;
    const set = records.get();
    const settings = useSettingsStore.getState();
    const session = useSessionStore.getState();
    const gases = gasesOf(set);
    const history = historyOf(set, Date.now());
    applying = true;
    try {
      following(() => {
        if (canonical(gases) !== canonical(settings.customGases)) {
          useSessionStore.setState(keepInputs(session, settings.customGases, gases));
          useSettingsStore.setState({ customGases: gases });
        }
        if (canonical(history) !== canonical(session.standardBlendHistory)) useSessionStore.setState({ standardBlendHistory: history });
        showSettings();
      });
    } catch {
      // Only the copy in the older keys could not be saved. The records are.
    } finally {
      applying = false;
    }
  };

  /**
   * The latest settings, from whichever device. When a unit changes, the inputs change with it. That goes
   * for the start too: the change may have come just before the app was closed.
   */
  const showSettings = (): void => {
    const before = currentSettings();
    const wanted = Object.entries(SETTINGS).filter(([id, { read }]) => canonical(settingValue(records.get(), id)) !== canonical(read(before)));
    if (wanted.length === 0) return;
    const { name, ...patch } = Object.assign({}, ...wanted.map(([id]) => patchFor(id, settingValue(records.get(), id)))) as Partial<SyncedSettings>;
    useSessionStore.setState(convertInputs(useSessionStore.getState(), before, { ...before, ...patch }));
    if (name !== undefined) useProfileStore.setState({ name });
    useSettingsStore.setState(patch);
  };

  const records = openRecords(
    window.localStorage,
    () =>
      recordsFrom(
        currentSettings(),
        useSessionStore.getState().standardBlendHistory,
        crypto.randomUUID().replace(/-/g, ""),
        Date.now()
      ),
    () => {
      useSyncStore.setState(viewOf(records.get(), records.isSaved()));
      show();
    }
  );

  const { changes, taken } = changesWhileOff();
  if (changes.length === 0 || records.commit((set) => replay(set, changes, Date.now()))) taken();
  records.update((set) => retryHeld(adoptSettings(set, currentSettings()), Date.now()));
  show(true);

  const client = createAccountClient(native ? nativeClientOptions : {});
  const service = createSyncService({
    store: records,
    call: createSyncCall(native ? { ...nativeClientOptions, fetch: createNativeFetch(CALL_TIMEOUT_MS) } : {}),
    session: () => client.session(),
    exclusive: browserLock,
    onStatus: ({ running, outcome }: SyncStatus) => useSyncStore.setState({ running, outcome }),
    mayRun: () => isVisible() && !editing,
    isEditing: () => editing
  });

  const record = (made: readonly LocalChange[]): void => {
    if (made.length === 0) return;
    records.update((set) => change(set, made, Date.now(), editing));
    service.changed();
  };
  useSettingsStore.subscribe((after, before) => {
    if (!applying) record(settingsChanges(after, before));
  });
  useProfileStore.subscribe((after, before) => {
    if (!applying) record(nameChanges(after.name, before.name));
  });
  useSessionStore.subscribe((after, before) => {
    if (!applying) record(historyChanges(after.standardBlendHistory, before.standardBlendHistory));
  });

  const catchUp = (): void => {
    if (isBehind) show();
    service.returned();
  };
  window.addEventListener("storage", (event) => {
    if (event.key === RECORDS_KEY) records.absorb();
  });
  window.addEventListener("online", catchUp);
  for (const event of ["pointerdown", "keydown", "wheel"]) window.addEventListener(event, () => service.used(), { capture: true, passive: true });
  document.addEventListener("visibilitychange", () => {
    if (isVisible()) catchUp();
    else if (!editing) service.leaving();
  });

  useSyncStore.setState({
    begin: (accountId) => void service.begin(accountId),
    now: () => void service.now(),
    settingsSeen: () => records.update(settingsSeen),
    keepAppearanceHere: (here) => {
      records.update((set) => keepAppearanceHere(set, here, Date.now()));
      // The account's appearance comes with the next answer.
      if (!here) void service.now();
    },
    setEditing: (next) => {
      if (editing === next) return;
      editing = next;
      if (editing) return;
      records.update((set) => finishTyping(set, Date.now()));
      catchUp();
    }
  });
  service.returned();
};
