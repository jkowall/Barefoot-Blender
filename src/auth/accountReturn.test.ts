import { describe, expect, it, vi } from "vitest";
import { captureAccountReturn, clearAccountOutcome, peekAccountOutcome, readAccountReturn } from "./accountReturn";
import { ACCOUNT_OUTCOMES } from "./types";

describe("readAccountReturn", () => {
  it("reads every outcome the Worker sends", () => {
    for (const outcome of ACCOUNT_OUTCOMES) {
      expect(readAccountReturn({ pathname: "/", search: `?account=${outcome}`, hash: "" })).toEqual({ outcome, replaceWith: "/" });
    }
  });

  it("keeps a hash and any other query parameter", () => {
    expect(readAccountReturn({ pathname: "/", search: "?a=1&account=linked", hash: "#/today" })).toEqual({ outcome: "linked", replaceWith: "/?a=1#/today" });
  });

  it("cleans the address of an outcome this build does not know, and shows nothing for it", () => {
    expect(readAccountReturn({ pathname: "/", search: "?account=%3Cb%3E", hash: "" })).toEqual({ outcome: undefined, replaceWith: "/" });
    expect(readAccountReturn({ pathname: "/", search: "?account=", hash: "#a" })).toEqual({ outcome: undefined, replaceWith: "/#a" });
  });

  it("keeps the replacement on this origin when the path starts with more than one slash", () => {
    expect(readAccountReturn({ pathname: "//example.org", search: "?account=signed-in", hash: "" })).toEqual({ outcome: "signed-in", replaceWith: "/example.org" });
    expect(readAccountReturn({ pathname: "///a//b", search: "?account=linked", hash: "#/today" })).toEqual({ outcome: "linked", replaceWith: "/a//b#/today" });
  });

  it("changes nothing for an ordinary address", () => {
    expect(readAccountReturn({ pathname: "/", search: "", hash: "#/cells" })).toEqual({ outcome: undefined, replaceWith: undefined });
    expect(readAccountReturn({ pathname: "/", search: "?accounts=signed-in", hash: "" })).toEqual({ outcome: undefined, replaceWith: undefined });
  });
});

describe("captureAccountReturn", () => {
  it("replaces the address once, without a history entry, and holds the outcome until it is cleared", () => {
    const replaced: string[] = [];
    const win = {
      location: { pathname: "/", search: "?account=signed-in", hash: "" },
      history: { state: null, replaceState: (_state: unknown, _unused: string, url: string) => { replaced.push(url); } },
    } as unknown as Pick<Window, "location" | "history">;
    captureAccountReturn(win);
    captureAccountReturn(win);
    expect(replaced).toEqual(["/"]);
    expect(peekAccountOutcome()).toBe("signed-in");
    expect(peekAccountOutcome()).toBe("signed-in");
    clearAccountOutcome();
    expect(peekAccountOutcome()).toBeUndefined();
  });
});

describe("captureAccountReturn when the browser refuses the address", () => {
  it("does not throw, and still holds the outcome", async () => {
    vi.resetModules();
    const fresh = await import("./accountReturn");
    const win = {
      location: { pathname: "/", search: "?account=linked", hash: "" },
      history: { state: null, replaceState: () => { throw new DOMException("refused", "SecurityError"); } },
    } as unknown as Pick<Window, "location" | "history">;
    expect(() => fresh.captureAccountReturn(win)).not.toThrow();
    expect(fresh.peekAccountOutcome()).toBe("linked");
  });
});
