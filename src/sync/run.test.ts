import { beforeEach, describe, expect, test, vi } from "vitest";
import { useSettingsStore } from "../state/settings";
import type { SyncCall } from "./call";
import { createSyncCall } from "./call";
import { change, gasesOf, pair, recordsFrom, waitingCount, type LocalChange } from "./records";
import { runSync } from "./run";
import { AFTER_CHANGE_MS, REGULAR_MS, createSyncService, type SyncStatus } from "./service";
import { DAMAGED_KEY, RECORDS_KEY, openRecords, type RecordStore } from "./store";

const NOW = Date.UTC(2026, 11, 22, 12);
const gas = (id: string, o2 = 32): LocalChange => ({ kind: "gas", id, value: { name: id, o2, he: 0 } });
const page = (accepted = 0, changes: unknown[] = [], cursor = 1, more = false) => ({ accepted, changes, cursor, more }) as never;

class Memory {
  readonly map = new Map<string, string>();
  limit = Number.POSITIVE_INFINITY;
  getItem = (key: string): string | null => this.map.get(key) ?? null;
  setItem = (key: string, value: string): void => {
    if (value.length > this.limit) throw new Error("QuotaExceededError");
    this.map.set(key, value);
  };
}

let memory: Memory;
const open = (): RecordStore => openRecords(memory, () => recordsFrom(useSettingsStore.getInitialState(), [], "device", NOW), () => undefined);
const ids = (store: RecordStore): string[] => gasesOf(store.get()).map(({ id }) => id);

beforeEach(() => {
  memory = new Memory();
});

describe("the stored records", () => {
  test("keep what two tabs write, though each opened before the other wrote", () => {
    const [one, two] = [open(), open()];
    one.update((set) => change(set, [gas("one")], NOW));
    two.update((set) => change(set, [gas("two")], NOW + 1));
    one.absorb();
    expect(ids(one)).toEqual(["bank-36", "one", "two"]);
    expect(ids(open())).toEqual(["bank-36", "one", "two"]);
  });

  test("get back a write that another tab's overwrote at the same moment", () => {
    const [one, two] = [open(), open()];
    const before = memory.getItem(RECORDS_KEY) ?? "";
    one.update((set) => change(set, [gas("one")], NOW));
    // The second tab had read the key just before.
    memory.setItem(RECORDS_KEY, before);
    two.update((set) => change(set, [gas("two")], NOW + 1));
    expect(ids(open())).toEqual(["bank-36", "two"]);
    one.absorb();
    two.absorb();
    expect([ids(one), ids(two), ids(open())]).toEqual(Array(3).fill(["bank-36", "one", "two"]));
  });

  test("count a change the browser could not save, and save it with the next", () => {
    const store = open();
    memory.limit = 10;
    store.update((set) => change(set, [gas("one")], NOW));
    expect([store.isSaved(), ids(store).includes("one"), ids(open()).includes("one")]).toEqual([false, true, false]);
    memory.limit = Number.POSITIVE_INFINITY;
    store.update((set) => change(set, [gas("two")], NOW + 1));
    expect(ids(open())).toEqual(["bank-36", "one", "two"]);
  });

  test("that cannot be read are kept, not overwritten", () => {
    memory.setItem(RECORDS_KEY, "{broken");
    expect(ids(open())).toEqual(["bank-36"]);
    expect(memory.getItem(DAMAGED_KEY)).toBe("{broken");
  });
});

describe("one sync", () => {
  const run = (store: RecordStore, call: SyncCall, begin: "signed-in" | "asked" | null = "asked") =>
    runSync({ store, call, accountId: "me", begin: begin ?? undefined, now: () => NOW, newId: () => "pairing" });

  test("sends again after a lost answer, and then once more for nothing", async () => {
    const store = open();
    store.update((set) => change(set, [gas("one")], NOW));
    const sent: string[][] = [];
    let lost = true;
    const call: SyncCall = async (batch) => {
      sent.push(batch.changes.map(({ hlc }) => hlc));
      if (lost) return { kind: "offline" };
      return { kind: "page", page: page(batch.changes.length) };
    };
    expect(await run(store, call)).toBe("offline");
    expect(waitingCount(store.get())).toBe(1);
    lost = false;
    expect(await run(store, call)).toBe("done");
    expect(sent[1]).toEqual(sent[0]);
    expect(await run(store, call)).toBe("done");
    expect(sent[2]).toEqual([]);
  });

  test("uses nothing of a page that cannot be saved, and does not move on", async () => {
    const store = open();
    expect(await run(store, async () => ({ kind: "page", page: page() }))).toBe("done");
    const cursor = store.get().pairing?.cursor;
    const body = JSON.stringify({ v: 1, value: { name: "Far", o2: 30, he: 0, made: "" } });
    const incoming = [{ seq: 9, kind: "gas", id: "far", hlc: "1000000000000-0000-other", deviceId: "other", deleted: false, body }];
    let tries = 0;
    const call: SyncCall = async () => {
      tries += 1;
      memory.limit = tries === 1 ? 10 : Number.POSITIVE_INFINITY;
      return { kind: "page", page: page(0, incoming, 9) };
    };
    expect(await run(store, call)).toBe("storage");
    expect([ids(store), store.get().pairing?.cursor]).toEqual([["bank-36"], cursor]);
    memory.limit = Number.POSITIVE_INFINITY;
    expect(await run(store, call)).toBe("done");
    expect([ids(store), store.get().pairing?.cursor]).toEqual([["bank-36", "far"], 9]);
  });

  test("sends nothing to another account until the person agrees, and then everything", async () => {
    const store = open();
    store.update((set) => pair(change(set, [gas("one")], NOW), "someone-else", "earlier"));
    const call = vi.fn<SyncCall>(async (batch) => ({ kind: "page", page: page(batch.changes.length) }));
    expect(await run(store, call, null)).toBe("other-account");
    expect(await run(store, call, "signed-in")).toBe("other-account");
    expect(call).not.toHaveBeenCalled();
    expect(await run(store, call)).toBe("done");
    expect(call.mock.calls[0][0]).toMatchObject({ accountId: "me", cursor: 0, changes: [{ id: "one" }] });
  });

  test("asks nothing at a sign-in when the other account was in the database that is gone", async () => {
    const store = open();
    const last = (syncedAt: number): void =>
      store.update((set) => ({ ...set, pairing: { ...pair(set, "in-the-old-one", "earlier").pairing!, syncedAt } }));
    store.update((set) => change(set, [gas("one")], NOW));
    const call = vi.fn<SyncCall>(async (batch) => ({ kind: "page", page: page(batch.changes.length) }));
    last(Date.UTC(2026, 11, 23, 4));
    expect(await run(store, call, "signed-in")).toBe("other-account");
    last(Date.UTC(2026, 11, 23, 3));
    expect(await run(store, call, null)).toBe("other-account");
    expect(await run(store, call, "signed-in")).toBe("done");
    expect(call.mock.calls[0][0]).toMatchObject({ accountId: "me", cursor: 0, changes: [{ id: "one" }] });
  });

  test("sends a full account only deletions, tries the rest once they made room, and still takes what is there", async () => {
    const answer = (status: number, body: unknown) => createSyncCall({ fetch: async () => Response.json(body, { status }) });
    const batch = { pairing: "p", accountId: "me", deviceId: "d", cursor: 0, changes: [], shared: [] };
    expect(await answer(507, { error: "storage-full" })(batch)).toEqual({ kind: "full" });

    const store = open();
    store.update((set) => change(set, [gas("old")], NOW));
    expect(await run(store, async ({ changes }) => ({ kind: "page", page: page(changes.length) }))).toBe("done");
    store.update((set) => change(change(set, [gas("one"), gas("two")], NOW), [{ kind: "gas", id: "old", deleted: true }], NOW));
    const sent: string[][] = [];
    const server = (takes: (deleted: boolean) => boolean): SyncCall => async ({ changes }) => {
      sent.push(changes.map(({ id }) => id));
      return changes.every(({ deleted }) => takes(deleted)) ? { kind: "page", page: page(changes.length) } : { kind: "full" };
    };
    // Not even the deletion fits: one empty call still reads what is there.
    expect(await run(store, server(() => false))).toBe("full");
    expect(sent).toEqual([["one", "two", "old"], ["old"], []]);
    expect(waitingCount(store.get())).toBe(3);
    // The deletion goes, and it did not make enough room.
    sent.length = 0;
    expect(await run(store, server((deleted) => deleted))).toBe("full");
    expect(sent).toEqual([["one", "two", "old"], ["old"], ["one", "two"], []]);
    expect(waitingCount(store.get())).toBe(2);
    expect(await run(store, server(() => true))).toBe("done");
    // A server that refuses a call which stores nothing is broken, and is not asked forever.
    expect(await run(store, async () => ({ kind: "full" }))).toBe("server");
  });

  test("keeps back the one entry the server refuses, and sends the rest", async () => {
    const store = open();
    store.update((set) => change(set, [gas("bad"), gas("good")], NOW));
    const call: SyncCall = async ({ changes }) => {
      const bad = changes.find(({ id }) => id === "bad");
      return bad ? { kind: "entry-refused", entry: bad, reason: "invalid" } : { kind: "page", page: page(changes.length) };
    };
    expect(await run(store, call)).toBe("done");
    expect(store.get().records["gas/bad"].unsent).toBe("invalid");
    expect(store.get().records["gas/good"].sent).toBe("pairing");
  });

  test("gives a new stamp to one the server holds with other content", async () => {
    const store = open();
    store.update((set) => change(set, [gas("one")], NOW));
    const first = store.get().records["gas/one"].hlc;
    const call: SyncCall = async ({ changes }) =>
      changes[0]?.hlc === first ? { kind: "conflicting-version", conflicts: [changes[0]] } : { kind: "page", page: page(changes.length) };
    expect(await run(store, call)).toBe("done");
    expect(store.get().records["gas/one"].hlc > first).toBe(true);
  });

  test("still sends what changed while the call ran", async () => {
    const store = open();
    store.update((set) => change(set, [gas("one", 32)], NOW));
    const bodies: (string | null)[] = [];
    const call: SyncCall = async ({ changes }) => {
      bodies.push(...changes.map(({ body }) => body));
      if (bodies.length === 1) store.update((set) => change(set, [gas("one", 40)], NOW + 1));
      return { kind: "page", page: page(changes.length) };
    };
    expect(await run(store, call)).toBe("done");
    expect(bodies.map((body) => (JSON.parse(body ?? "") as { value: { o2: number } }).value.o2)).toEqual([32, 40]);
  });
});

describe("a call", () => {
  const batch = { pairing: "p", accountId: "me", deviceId: "d", cursor: 5, changes: [], shared: [] };
  const answering = (body: unknown, status = 200) => createSyncCall({ fetch: async () => Response.json(body, { status }) })(batch);

  test("takes no answer that is not a page for it", async () => {
    expect((await answering({ accepted: 0, cursor: 5, more: false, changes: [] })).kind).toBe("page");
    for (const body of [
      null,
      { accepted: 1, cursor: 5, more: false, changes: [] },
      { accepted: 0, cursor: 4, more: false, changes: [] },
      { accepted: 0, cursor: 5, more: true, changes: [] },
      { accepted: 0, cursor: 5, more: false, changes: [{ kind: "gas" }] },
      { accepted: 0, cursor: 5, more: false, changes: [], shared: [{ name: "theme" }] }
    ]) {
      expect((await answering(body)).kind).toBe("server");
    }
  });

  test.each([
    [401, {}, "signed-out"],
    [429, {}, "rate-limited"],
    [503, { error: "sync-disabled" }, "off"],
    [503, {}, "server"],
    [409, { error: "account-changed" }, "account-changed"],
    [500, {}, "server"]
  ])("reads status %i %o as %s", async (status, body, kind) => {
    expect((await answering(body, status)).kind).toBe(kind);
  });

  test("gives up on an answer that does not come", async () => {
    const call = createSyncCall({ fetch: () => new Promise(() => undefined), timeoutMs: 5 });
    expect(await call(batch)).toEqual({ kind: "offline" });
  });
});

describe("when it syncs", () => {
  const signedIn = { ok: true, value: { signedIn: true, sessionId: "s", accountId: "me", providers: [] } } as const;
  const service = (store: RecordStore, call: SyncCall, session: () => Promise<unknown> = async () => signedIn, mayRun = () => true) => {
    const statuses: SyncStatus[] = [];
    const made = createSyncService({
      store,
      call,
      session: session as never,
      exclusive: async (work) => work(),
      onStatus: (status) => statuses.push(status),
      mayRun,
      isEditing: () => !mayRun()
    });
    return { ...made, last: () => statuses[statuses.length - 1] };
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    return () => vi.useRealTimers();
  });

  test("makes no request before a sign-in", async () => {
    const session = vi.fn();
    const sync = service(open(), vi.fn(), session);
    sync.returned();
    sync.changed();
    await sync.now();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(session).not.toHaveBeenCalled();
  });

  test("starts at a sign-in, and tries that again by itself after it failed", async () => {
    const store = open();
    store.update((set) => change(set, [gas("one")], NOW));
    let online = false;
    const session = async () => (online ? signedIn : { ok: false, failure: "offline" });
    const call = vi.fn<SyncCall>(async (batch) => ({ kind: "page", page: page(batch.changes.length) }));
    const sync = service(store, call, session);
    await sync.signedIn();
    expect([sync.last()?.outcome, store.get().pairing]).toEqual(["offline", undefined]);
    online = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect([sync.last()?.outcome, store.get().pairing?.accountId, waitingCount(store.get())]).toEqual(["done", "me", 0]);
  });

  test("waits for the answer when the sign-in is to another account than the last", async () => {
    const store = open();
    store.update((set) => pair(change(set, [gas("one")], NOW), "someone-else", "earlier"));
    const call = vi.fn<SyncCall>(async (batch) => ({ kind: "page", page: page(batch.changes.length) }));
    const sync = service(store, call);
    await sync.signedIn();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect([sync.last()?.outcome, call.mock.calls.length]).toEqual(["other-account", 0]);
    await sync.begin("me");
    expect([sync.last()?.outcome, store.get().pairing?.accountId]).toEqual(["done", "me"]);
  });

  test("sends a change a few seconds later, and tries again by itself after being offline", async () => {
    const store = open();
    let online = true;
    const call = vi.fn<SyncCall>(async (batch) => (online ? { kind: "page", page: page(batch.changes.length) } : { kind: "offline" }));
    const sync = service(store, call);
    await sync.begin("me");
    expect(sync.last()).toEqual({ running: false, outcome: "done" });
    online = false;
    store.update((set) => change(set, [gas("one")], NOW));
    sync.changed();
    await vi.advanceTimersByTimeAsync(AFTER_CHANGE_MS);
    expect([sync.last()?.outcome, waitingCount(store.get())]).toEqual(["offline", 1]);
    online = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect([sync.last()?.outcome, waitingCount(store.get())]).toEqual(["done", 0]);
  });

  test("looks for changes from elsewhere by itself while in view, and at once on a return, without showing that it does", async () => {
    let inView = true;
    const call = vi.fn<SyncCall>(async (batch) => ({ kind: "page", page: page(batch.changes.length) }));
    const session = vi.fn(async () => signedIn);
    const sync = service(open(), call, session, () => inView);
    await sync.begin("me");
    const during: (boolean | undefined)[] = [];
    call.mockImplementation(async (batch) => {
      during.push(sync.last()?.running);
      return { kind: "page", page: page(batch.changes.length) };
    });
    await vi.advanceTimersByTimeAsync(4 * REGULAR_MS);
    expect([during, session.mock.calls.length]).toEqual([[false, false, false, false], 1]);
    during.length = 2;
    inView = false;
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(during.length).toBe(2);
    inView = true;
    sync.returned();
    await vi.advanceTimersByTimeAsync(0);
    expect(during.length).toBe(3);
  });

  test("asks who is signed in once a call was refused", async () => {
    let account = "me";
    const session = vi.fn(async () => ({ ...signedIn, value: { ...signedIn.value, accountId: account } }));
    const call: SyncCall = async (batch) => (batch.accountId === account ? { kind: "page", page: page(batch.changes.length) } : { kind: "account-changed" });
    const sync = service(open(), call, session);
    await sync.begin("me");
    account = "someone-else";
    await vi.advanceTimersByTimeAsync(REGULAR_MS);
    expect(sync.last()?.outcome).toBe("account-changed");
    await vi.advanceTimersByTimeAsync(REGULAR_MS);
    expect(sync.last()?.outcome).toBe("other-account");
  });

  test("waits for the person once signed out, and goes on after the sign-in", async () => {
    const store = open();
    let state: unknown = signedIn;
    const call = vi.fn<SyncCall>(async (batch) => ({ kind: "page", page: page(batch.changes.length) }));
    const sync = service(store, call, async () => state);
    await sync.begin("me");
    state = { ok: true, value: { signedIn: false } };
    await sync.now();
    store.update((set) => change(set, [gas("one")], NOW));
    sync.changed();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect([sync.last()?.outcome, call.mock.calls.length, waitingCount(store.get())]).toEqual(["signed-out", 1, 1]);
    state = signedIn;
    await sync.now();
    expect(waitingCount(store.get())).toBe(0);
  });

  test("starts with no other account than the one the person was asked about", async () => {
    const store = open();
    const sync = service(store, vi.fn());
    await sync.begin("someone-else");
    expect([sync.last()?.outcome, store.get().pairing]).toEqual(["account-changed", undefined]);
  });

  test("sends nothing while Settings is open", async () => {
    const store = open();
    let editing = false;
    const call = vi.fn<SyncCall>(async (batch) => ({ kind: "page", page: page(batch.changes.length) }));
    const sync = service(store, call, undefined, () => !editing);
    await sync.begin("me");
    editing = true;
    store.update((set) => change(set, [gas("one", 3)], NOW));
    sync.changed();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(call).toHaveBeenCalledTimes(1);
    editing = false;
    sync.returned();
    await vi.advanceTimersByTimeAsync(0);
    expect(call).toHaveBeenCalledTimes(2);
  });

  test("stops before its next call when Settings opens while it runs, and goes on after", async () => {
    const store = open();
    let editing = false;
    let calls = 0;
    const call = vi.fn<SyncCall>(async (batch) => {
      calls += 1;
      editing = calls === 1;
      return { kind: "page", page: page(batch.changes.length, [], calls, calls === 1) };
    });
    const sync = service(store, call, undefined, () => !editing);
    await sync.begin("me");
    expect([calls, sync.last()?.running]).toEqual([1, false]);
    editing = false;
    sync.returned();
    await vi.advanceTimersByTimeAsync(0);
    expect([calls, sync.last()?.outcome]).toEqual([2, "done"]);
  });

  test("tries the start again by itself after it failed", async () => {
    const store = open();
    let online = false;
    const session = async () => (online ? signedIn : { ok: false, failure: "offline" });
    const sync = service(store, vi.fn<SyncCall>(async (batch) => ({ kind: "page", page: page(batch.changes.length) })), session);
    await sync.begin("me");
    expect([sync.last()?.outcome, store.get().pairing]).toEqual(["offline", undefined]);
    online = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect([sync.last()?.outcome, store.get().pairing?.accountId]).toEqual(["done", "me"]);
  });

  test("sends what was typed long ago in a tab that is gone", async () => {
    const store = open();
    store.update((set) => change(set, [gas("one")], NOW - 11 * 60_000, true));
    const call = vi.fn<SyncCall>(async (batch) => ({ kind: "page", page: page(batch.changes.length) }));
    await service(store, call).begin("me");
    expect(call.mock.calls[0][0].changes.map(({ id }) => id)).toEqual(["one"]);
  });
});
