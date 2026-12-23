/**
 * When this tab syncs. Signing in starts it (Jonah, 2026-12-23), and until then no request is made. A
 * device that last synced with another account waits for the person's answer. From then on it syncs when the app opens, a second after a change, when the app
 * comes back into view or online, every minute while in view, and when asked. One tab at a time. Nobody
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
  /** The person just signed in: starts syncing, unless this device last synced with another account. */
  signedIn: () => Promise<void>;
  /** The person asked, signed out, or changed the account. */
  now: () => Promise<void>;
  /** Something changed here. */
  changed: () => void;
  /** The app came into view, the device came online, or Settings closed. */
  returned: () => void;
  /** The app is going out of view: what waits goes now, since a timer may not run there. */
  leaving: () => void;
};

export const AFTER_CHANGE_MS = 1_000;
/**
 * How often an app in view looks for changes from elsewhere: the same in all three Barefoot apps, which
 * share Cloudflare's daily requests (Jonah, 2026-12-23).
 */
export const REGULAR_MS = 60_000;
export const FIRST_RETRY_MS = 15_000;
const LONGEST_RETRY_MS = 5 * 60_000;
/** A return this soon after a finished sync asks for no other: some systems report one return twice. */
export const FRESH_MS = 2_000;

/** Endings that a timer would only meet again. */
const WAITS_FOR_PERSON: readonly SyncOutcome[] = ["signed-out", "off", "other-account"];

/** What may pair this device: a sign-in, with whichever account it was, or the person's answer about one. */
type Start = { accountId?: string };

export const createSyncService = ({ store, call, session, exclusive, onStatus, mayRun, isEditing }: ServiceOptions): SyncService => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dueAt = Number.POSITIVE_INFINITY;
  let current: Promise<void> | undefined;
  /** Kept until this device is paired: a retry starts that again. */
  let start: Start | undefined;
  let failures = 0;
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

  const outcomeFor = async (starting: Start | undefined, asked: boolean): Promise<SyncOutcome | "busy" | "paused"> => {
    const paired = store.get().pairing?.accountId;
    // The call names its account and the server checks it, so a sync that follows a finished one needs no
    // other request. Whatever it meets instead is asked about the next time.
    if (!asked && paired !== undefined && status.outcome === "done") {
      return exclusive(() => runSync({ store, call, accountId: paired, isEditing }), false);
    }
    const signedIn = await session();
    if (!signedIn.ok) {
      const { failure } = signedIn;
      if (failure === "unavailable") return "off";
      return failure === "signed-out" || failure === "offline" || failure === "rate-limited" ? failure : "server";
    }
    if (!signedIn.value.signedIn) return "signed-out";
    // What the person agreed to was said of one account. Another tab may have signed in to another since.
    const { accountId } = signedIn.value;
    if (starting?.accountId !== undefined && starting.accountId !== accountId) return "account-changed";
    const begin = starting && (starting.accountId === undefined ? "signed-in" : "asked");
    return exclusive(() => runSync({ store, call, accountId, begin, isEditing }), asked);
  };

  const sync = async (asked: boolean): Promise<void> => {
    const starting = start;
    const pairingId = store.get().pairing?.id;
    if (starting === undefined && pairingId === undefined) return;
    const before = status;
    // Looking for changes is not worth a word on the screen, unless the person asked or something goes.
    if (asked || waitingCount(store.get()) > 0) report({ ...before, running: true });
    const outcome = await outcomeFor(starting, asked).catch((): SyncOutcome => "server");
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
    const isSettled = outcome === "done" || outcome === "full" || outcome === "account-changed" || WAITS_FOR_PERSON.includes(outcome);
    if (isSettled || store.get().pairing?.id !== pairingId) start = undefined;
    report({ running: false, outcome });
    if (outcome === "done") {
      failures = 0;
      finishedAt = Date.now();
      plan(waitingCount(store.get()) > 0 ? AFTER_CHANGE_MS : REGULAR_MS);
    } else if (outcome === "full") {
      // Trying sooner helps only after a change here, such as a deletion, which plans its own.
      failures = 0;
      plan(REGULAR_MS);
    } else if (WAITS_FOR_PERSON.includes(outcome)) {
      clearTimeout(timer);
      dueAt = Number.POSITIVE_INFINITY;
    } else {
      plan(Math.min(FIRST_RETRY_MS * 2 ** failures, LONGEST_RETRY_MS));
      failures += 1;
    }
  };

  const attempt = async (starting?: Start, asked = false): Promise<void> => {
    while (current !== undefined) {
      await current;
      // The one that ran did what this one would, unless the person asked.
      if (!asked) return;
    }
    clearTimeout(timer);
    if (starting !== undefined) start = starting;
    current = sync(asked).finally(() => {
      current = undefined;
    });
    return current;
  };

  return {
    begin: (accountId) => attempt({ accountId }, true),
    signedIn: () => attempt({}, true),
    now: () => attempt(undefined, true),
    changed() {
      // After a failure the planned retry sends this too, and some endings wait for the person.
      if (failures > 0 || (status.outcome !== undefined && WAITS_FOR_PERSON.includes(status.outcome))) return;
      if (store.get().pairing === undefined || waitingCount(store.get()) === 0) return;
      if (dueAt > Date.now() + AFTER_CHANGE_MS) plan(AFTER_CHANGE_MS);
    },
    returned() {
      if (!mayRun()) return;
      if (Date.now() - finishedAt >= FRESH_MS || waitingCount(store.get()) > 0) void attempt();
      else plan(REGULAR_MS);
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
