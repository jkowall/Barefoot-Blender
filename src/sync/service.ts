/**
 * When this tab syncs. Nothing starts until the person has started syncing on this device: until then
 * no request is made. From then on it syncs when the app opens, a second after a change, when the app
 * comes back into view or online, all the time while in view, and when asked. One tab at a time. Nobody
 * should have to press "Sync now" (Jonah, 2026-12-23).
 */
import type { AccountClient } from "../auth/client";
import type { SyncCall } from "./call";
import { waitingCount } from "./records";
import { runSync, type SyncOutcome } from "./run";
import type { RecordStore } from "./store";

/** Runs the work while no other tab syncs. `wait`: until it can, else `busy` at once when another tab does. */
export type Exclusive = <T>(work: () => Promise<T>, wait: boolean) => Promise<T | "busy">;

export type SyncStatus = { running: boolean; outcome?: SyncOutcome };

export type ServiceOptions = {
  store: RecordStore;
  call: SyncCall;
  session: AccountClient["session"];
  exclusive: Exclusive;
  onStatus: (status: SyncStatus) => void;
  /** False while the app is out of view, or Settings is open and a value may be half typed. */
  mayRun: () => boolean;
  /** Settings is open. A sync that was already running stops before its next call. */
  isEditing?: () => boolean;
};

export type SyncService = {
  /** The person chose to sync this device with this account. */
  begin: (accountId: string) => Promise<void>;
  /** The person asked, or signed in or out. */
  now: () => Promise<void>;
  /** Something changed here. */
  changed: () => void;
  /** The person tapped, typed or scrolled. */
  used: () => void;
  /** The app came into view, the device came online, or Settings closed. */
  returned: () => void;
  /** The app is going out of view: what waits goes now, since a timer may not run there. */
  leaving: () => void;
};

export const AFTER_CHANGE_MS = 1_000;
/** How often an app in view looks for changes from elsewhere, while it is in use and after that. */
export const IN_USE_MS = 15_000;
export const IDLE_MS = 60_000;
/** Opening the app, coming back to it, or touching it counts as use for this long. */
export const USE_LASTS_MS = 5 * 60_000;
export const FIRST_RETRY_MS = 15_000;
const LONGEST_RETRY_MS = 5 * 60_000;
/** A return this soon after a finished sync asks for no other: some systems report one return twice. */
export const FRESH_MS = 2_000;

/** Endings that a timer would only meet again. */
const WAITS_FOR_PERSON: readonly SyncOutcome[] = ["signed-out", "off", "other-account"];

export const createSyncService = ({ store, call, session, exclusive, onStatus, mayRun, isEditing }: ServiceOptions): SyncService => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dueAt = Number.POSITIVE_INFINITY;
  let current: Promise<void> | undefined;
  /** The account the person chose, until this device is paired with it: a retry starts that again. */
  let chosen: string | undefined;
  let failures = 0;
  let usedAt = Date.now();
  let finishedAt = Number.NEGATIVE_INFINITY;
  let status: SyncStatus = { running: false };

  const report = (next: SyncStatus): void => {
    status = next;
    onStatus(next);
  };

  const plan = (ms: number): void => {
    clearTimeout(timer);
    dueAt = Date.now() + ms;
    timer = setTimeout(() => {
      dueAt = Number.POSITIVE_INFINITY;
      // Out of view the timer is left to run out: the return starts the next sync.
      if (mayRun()) void attempt();
    }, ms);
  };

  const regular = (): number => (Date.now() - usedAt < USE_LASTS_MS ? IN_USE_MS : IDLE_MS);

  const outcomeFor = async (accountId: string | undefined, asked: boolean): Promise<SyncOutcome | "busy" | "paused"> => {
    const paired = store.get().pairing?.accountId;
    // The call names its account and the server checks it, so a sync that follows a finished one needs no
    // other request. Whatever it meets instead is asked about the next time.
    if (!asked && paired !== undefined && status.outcome === "done") {
      return exclusive(() => runSync({ store, call, accountId: paired, begin: false, isEditing }), false);
    }
    const signedIn = await session();
    if (!signedIn.ok) {
      const { failure } = signedIn;
      if (failure === "unavailable") return "off";
      return failure === "signed-out" || failure === "offline" || failure === "rate-limited" ? failure : "server";
    }
    if (!signedIn.value.signedIn) return "signed-out";
    // What the person agreed to was said of one account. Another tab may have signed in to another since.
    if (accountId !== undefined && accountId !== signedIn.value.accountId) return "account-changed";
    const account = signedIn.value.accountId;
    return exclusive(() => runSync({ store, call, accountId: account, begin: accountId !== undefined, isEditing }), asked);
  };

  const sync = async (asked: boolean): Promise<void> => {
    const accountId = chosen;
    if (accountId === undefined && store.get().pairing === undefined) return;
    const before = status;
    // Looking for changes is not worth a word on the screen, unless the person asked or something goes.
    if (asked || waitingCount(store.get()) > 0) report({ ...before, running: true });
    const outcome = await outcomeFor(accountId, asked).catch((): SyncOutcome => "server");
    if (outcome === "busy") {
      // The other tab sends what waits here too, unless it had passed that point.
      report({ ...before, running: false });
      plan(FIRST_RETRY_MS);
      return;
    }
    if (outcome === "paused") {
      report({ ...before, running: false });
      // Not finished, so closing Settings goes on with it.
      finishedAt = Number.NEGATIVE_INFINITY;
      plan(AFTER_CHANGE_MS);
      return;
    }
    if (outcome === "account-changed" || WAITS_FOR_PERSON.includes(outcome) || store.get().pairing?.accountId === accountId) chosen = undefined;
    report({ running: false, outcome });
    if (outcome === "done") {
      failures = 0;
      finishedAt = Date.now();
      plan(waitingCount(store.get()) > 0 ? AFTER_CHANGE_MS : regular());
    } else if (outcome === "full") {
      // Trying sooner helps only after a change here, such as a deletion, which plans its own.
      failures = 0;
      plan(IDLE_MS);
    } else if (WAITS_FOR_PERSON.includes(outcome)) {
      clearTimeout(timer);
      dueAt = Number.POSITIVE_INFINITY;
    } else {
      plan(Math.min(FIRST_RETRY_MS * 2 ** failures, LONGEST_RETRY_MS));
      failures += 1;
    }
  };

  const attempt = async (accountId?: string, asked = false): Promise<void> => {
    while (current !== undefined) {
      await current;
      // The one that ran did what this one would, unless the person asked.
      if (!asked) return;
    }
    clearTimeout(timer);
    if (accountId !== undefined) chosen = accountId;
    current = sync(asked).finally(() => {
      current = undefined;
    });
    return current;
  };

  return {
    begin: (accountId) => attempt(accountId, true),
    now: () => attempt(undefined, true),
    changed() {
      usedAt = Date.now();
      // After a failure the planned retry sends this too, and some endings wait for the person.
      if (failures > 0 || (status.outcome !== undefined && WAITS_FOR_PERSON.includes(status.outcome))) return;
      if (store.get().pairing === undefined || waitingCount(store.get()) === 0) return;
      if (dueAt > Date.now() + AFTER_CHANGE_MS) plan(AFTER_CHANGE_MS);
    },
    used() {
      usedAt = Date.now();
      // The next look was planned for an app left alone. A failure or a wait for the person stays as it is.
      if (status.outcome !== "done" || current !== undefined) return;
      const soonest = Math.max(finishedAt + IN_USE_MS, usedAt);
      if (dueAt !== Number.POSITIVE_INFINITY && dueAt > soonest) plan(soonest - usedAt);
    },
    returned() {
      if (!mayRun()) return;
      usedAt = Date.now();
      if (Date.now() - finishedAt >= FRESH_MS || waitingCount(store.get()) > 0) void attempt();
      else plan(regular());
    },
    leaving() {
      // Only what a change planned: after a failure or for the person to settle, it waits its turn.
      if (dueAt <= Date.now() + AFTER_CHANGE_MS && waitingCount(store.get()) > 0) void attempt();
    }
  };
};

const LOCK = "blender-sync";

/** The browser's lock across its tabs. Without one, each page is still applied whole or not at all. */
export const browserLock: Exclusive = async (work, wait) => {
  const locks = (navigator as { locks?: LockManager }).locks;
  if (locks === undefined) return work();
  return locks.request(LOCK, wait ? {} : { ifAvailable: true }, async (lock) => (lock === null ? ("busy" as const) : work()));
};
