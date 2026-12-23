import { describe, expect, test } from "vitest";
import { needsAttention, useSyncStore, type SyncView } from "./status";
import { OUTCOMES, SYNC, menuLine } from "./words";

const strings = (value: unknown): string[] => {
  if (typeof value === "string") return [value];
  if (typeof value === "function") return strings((value as (...args: unknown[]) => unknown)(2, "a", "b"));
  return typeof value === "object" && value !== null ? Object.values(value).flatMap(strings) : [];
};
const view = (changes: Partial<SyncView>): SyncView => ({ ...useSyncStore.getInitialState(), accountId: "me", ...changes });

describe("sync's words", () => {
  const all = strings([SYNC, OUTCOMES]);

  test("hold no dash and never call sync a backup", () => {
    expect(all.filter((text) => /[\u2013\u2014]/.test(text))).toEqual([]);
    expect(all.filter((text) => /back(s|ed)? ?up/i.test(text))).toEqual([SYNC.offerDeletes]);
    expect(SYNC.offerDeletes).toMatch(/^Sync is not a backup/);
  });

  test("say in the menu when it last synced, or what is wrong", () => {
    expect(menuLine(view({ accountId: undefined }))).toBe("Sign in, or manage your account");
    expect(menuLine(view({ syncedAt: 0, outcome: "offline" }))).toMatch(/^Last synced /);
    expect(menuLine(view({ outcome: "signed-out" }))).toBe("Syncing is paused");
    expect(menuLine(view({ held: { newer: 1, ahead: 0, invalid: 0 } }))).toBe("Some changes are not synced");
  });

  test("ask for attention only when the person can do something", () => {
    expect(["offline", "server", "rate-limited", "off", "done"].map((outcome) => needsAttention(view({ outcome: outcome as "done" })))).toEqual(Array(5).fill(false));
    expect(["signed-out", "other-account", "storage", "full"].map((outcome) => needsAttention(view({ outcome: outcome as "done" })))).toEqual(Array(4).fill(true));
    expect(needsAttention(view({ accountId: undefined, outcome: "signed-out" }))).toBe(false);
  });
});
