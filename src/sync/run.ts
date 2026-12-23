/** One sync: calls the server until nothing waits here and nothing is left to read there. */
import type { SyncCall } from "./call";
import { TYPING_MS, applyPage, finishTyping, isFree, nextBatch, pair, refuse, restamp, retryHeld, waitingCount, type Sending } from "./records";
import type { RecordStore } from "./store";

export type SyncOutcome =
  | "done"
  | "offline"
  | "server"
  | "rate-limited"
  | "off"
  | "signed-out"
  /** Another tab signed in to another account while this ran. */
  | "account-changed"
  /** Signed in to another account than the one this device syncs with. Waits for the person. */
  | "other-account"
  /** The account holds all it may. What the server had is here, and what is not a deletion waits here. */
  | "full"
  /** The browser could not save what came. */
  | "storage";

export type RunOptions = {
  store: RecordStore;
  call: SyncCall;
  accountId: string;
  /**
   * Whether this may pair the device with the account. `signed-in`: the person just signed in, which does
   * unless the device last synced with another account. `asked`: they were asked about that and agreed.
   */
  begin?: "signed-in" | "asked";
  /** Settings is open, so a value may be half typed: nothing more is sent until it closes. */
  isEditing?: () => boolean;
  now?: () => number;
  newId?: () => string;
};

const MAX_RESTAMPS = 3;

export const runSync = async (options: RunOptions): Promise<SyncOutcome | "paused"> => {
  const { store, call, accountId, isEditing = () => false, now = Date.now, newId = () => crypto.randomUUID() } = options;
  if (store.get().pairing?.accountId !== accountId) {
    if (options.begin === undefined || (options.begin === "signed-in" && !isFree(store.get()))) return "other-account";
    if (!store.commit((set) => pair(set, accountId, newId()))) return "storage";
  }
  const pairingId = store.get().pairing?.id;
  if (!store.commit((set) => retryHeld(finishTyping(set, now() - TYPING_MS), now()))) return "storage";

  let restamps = 0;
  // Once the account is full only deletions go, and nothing once those are refused as well. Pages still
  // come. When a deletion went, which makes room, the rest is tried once more.
  let sending: Sending = "all";
  let freed = false;
  for (;;) {
    if (isEditing()) return "paused";
    const { pairing } = store.get();
    // Another tab paired this device with another account.
    if (pairing === undefined || pairing.id !== pairingId) return "account-changed";
    const batch = nextBatch(store.get(), pairing, sending);
    const result = await call(batch);
    if (store.get().pairing?.id !== pairingId) return "account-changed";
    switch (result.kind) {
      case "page":
        if (!store.commit((set) => (set.pairing?.id === pairingId ? applyPage(set, batch, result.page, now()) : set))) return "storage";
        if (sending === "deletions" && batch.changes.length > 0) freed = true;
        if (result.page.more) break;
        if (waitingCount(store.get()) === 0) return "done";
        if (sending === "all" || nextBatch(store.get(), pairing, sending).changes.length > 0) break;
        if (!freed) return "full";
        sending = "all";
        freed = false;
        break;
      case "entry-refused": {
        const { kind, id, hlc } = result.entry;
        const sent = batch.changes.find((entry) => entry.kind === kind && entry.id === id && entry.hlc === hlc);
        if (sent === undefined) return "server";
        if (!store.commit((set) => refuse(set, sent, result.reason))) return "storage";
        break;
      }
      case "conflicting-version":
        restamps += 1;
        if (restamps > MAX_RESTAMPS) return "server";
        if (!store.commit((set) => restamp(set, result.conflicts, now()))) return "storage";
        break;
      case "full":
        // Refusing a call that stores nothing makes no sense.
        if (batch.changes.length === 0) return "server";
        sending = sending === "all" ? "deletions" : "nothing";
        break;
      default:
        return result.kind;
    }
  }
};
