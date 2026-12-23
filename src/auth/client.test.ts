import { describe, expect, it } from "vitest";
import { SESSION_HEADER, confirmUrl, createAccountClient, listIsFor, startUrl, type FetchLike } from "./client";

interface Call {
  readonly url: string;
  readonly init: RequestInit;
}

/** A fetch stand-in: answers by method and path, and records every request. */
function stand(answers: Record<string, () => Response | Promise<Response>>) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const answer = answers[`${init.method ?? "GET"} ${url}`];
    if (answer === undefined) throw new TypeError("Failed to fetch");
    return answer();
  };
  return { calls, client: createAccountClient({ fetch, timeoutMs: 50 }) };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });
}

describe("health", () => {
  it("is on or off only when the Worker says so", async () => {
    expect(await stand({ "GET /api/health": () => json({ ok: true, accounts: true, sync: false }) }).client.health()).toMatchObject({ accounts: "on", sync: false });
    const named = stand({ "GET /api/health": () => json({ ok: true, accounts: true, names: { google: "G", apple: 1 } }) });
    expect((await named.client.health()).names).toEqual({ google: "G", apple: "apple" });
    expect(await stand({ "GET /api/health": () => json({ ok: true, accounts: true, sync: true }) }).client.health()).toMatchObject({ accounts: "on", sync: true });
    expect(await stand({ "GET /api/health": () => json({ ok: true, accounts: false, sync: true }) }).client.health()).toMatchObject({ accounts: "off", sync: false });
    expect(await stand({ "GET /api/health": () => json({ ok: true, accounts: false, sync: false }) }).client.health()).toMatchObject({ accounts: "off", sync: false });
    expect(await stand({ "GET /api/health": () => json({ ok: true, accounts: "true" }) }).client.health()).toMatchObject({ accounts: "no-answer", sync: false });
    expect(await stand({ "GET /api/health": () => json({ accounts: true }) }).client.health()).toMatchObject({ accounts: "no-answer", sync: false });
    expect(await stand({ "GET /api/health": () => json({ error: "server-error" }, 500) }).client.health()).toMatchObject({ accounts: "no-answer", sync: false });
  });

  it("is no answer with no network, with a timeout, and when a static server answers with the app's page", async () => {
    expect(await stand({}).client.health()).toMatchObject({ accounts: "no-answer", sync: false });
    // A request that never answers: the client's own timeout ends the wait.
    const slow = createAccountClient({
      fetch: (url, init) => new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))),
      timeoutMs: 10,
    });
    expect(await slow.health()).toMatchObject({ accounts: "no-answer", sync: false });
    const html = new Response("<!doctype html><title>app</title>", { status: 200, headers: { "content-type": "text/html" } });
    expect(await stand({ "GET /api/health": () => html }).client.health()).toMatchObject({ accounts: "no-answer", sync: false });
  });
});

describe("an answer whose body stalls", () => {
  /** Headers at once, then a body that sends `sent` and nothing more until the request is aborted. */
  const stalled = (status: number, sent = ""): FetchLike => async (_url, init) => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        if (sent !== "") controller.enqueue(new TextEncoder().encode(sent));
        init.signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
      },
    });
    return new Response(body, { status, headers: { "content-type": "application/json; charset=utf-8" } });
  };

  it("is the timeout's result, as when the headers never came", async () => {
    for (const status of [200, 409, 500]) {
      const client = createAccountClient({ fetch: stalled(status, '{"deleted":'), timeoutMs: 10 });
      expect(await client.deleteAccount("s1")).toEqual({ ok: false, failure: "offline" });
      expect(await client.session()).toEqual({ ok: false, failure: "offline" });
      expect(await client.sessions()).toEqual({ ok: false, failure: "offline" });
      expect(await client.health()).toMatchObject({ accounts: "no-answer", sync: false });
    }
  });

  it("is still an answer the app could not read when the body came in full but is not JSON", async () => {
    const broken = () => new Response('{"signedIn":', { status: 200, headers: { "content-type": "application/json" } });
    expect(await stand({ "GET /api/auth/session": broken }).client.session()).toEqual({ ok: false, failure: "server" });
  });
});

describe("requests", () => {
  it("are same-origin, never cached, and never follow a redirect", async () => {
    const { calls, client } = stand({ "GET /api/auth/session": () => json({ signedIn: false }) });
    await client.session();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.init).toMatchObject({ method: "GET", credentials: "same-origin", cache: "no-store", redirect: "error" });
  });

  it("send each write with its own method and path, the session the screen showed, and no body", async () => {
    const { calls, client } = stand({
      "POST /api/auth/signout": () => json({ signedIn: false }),
      "DELETE /api/account/sessions/a%2Fb": () => json({ revoked: true }),
      "DELETE /api/account/identities/apple": () => json({ providers: ["google"] }),
      "DELETE /api/account": () => json({ deleted: true }),
    });
    expect(await client.signOut("shown-1")).toEqual({ ok: true, value: null });
    expect(await client.endSession("a/b", "shown-1")).toEqual({ ok: true, value: null });
    expect(await client.unlink("apple", "shown-1")).toEqual({ ok: true, value: ["google"] });
    expect(await client.deleteAccount("shown-1")).toEqual({ ok: true, value: null });
    expect(calls.map((call) => `${call.init.method ?? ""} ${call.url}`)).toEqual([
      "POST /api/auth/signout",
      "DELETE /api/account/sessions/a%2Fb",
      "DELETE /api/account/identities/apple",
      "DELETE /api/account",
    ]);
    expect(calls.every((call) => call.init.body === undefined)).toBe(true);
    expect(calls.every((call) => new Headers(call.init.headers).get(SESSION_HEADER) === "shown-1")).toBe(true);
  });

  it("send no session header on a read", async () => {
    const { calls, client } = stand({ "GET /api/account/sessions": () => json({ sessions: [] }) });
    await client.sessions();
    expect(new Headers(calls[0]?.init.headers).has(SESSION_HEADER)).toBe(false);
  });
});

describe("answers", () => {
  it("read the session and the session list", async () => {
    const { client } = stand({
      "GET /api/auth/session": () => json({ signedIn: true, sessionId: "s1", accountId: "a1", providers: ["apple", "google"] }),
      "GET /api/account/sessions": () => json({ sessions: [{ id: "s1", client: "web", createdAt: 1, lastSeenAt: 2, expiresAt: 3, current: true }] }),
    });
    expect(await client.session()).toEqual({ ok: true, value: { signedIn: true, sessionId: "s1", accountId: "a1", confirmed: true, providers: ["apple", "google"] } });
    expect(await client.sessions()).toEqual({ ok: true, value: [{ id: "s1", client: "web", createdAt: 1, lastSeenAt: 2, expiresAt: 3, current: true }] });
  });

  it("refuse a shape they do not expect", async () => {
    const bad = [
      { signedIn: true, providers: ["google"] },
      { signedIn: true, sessionId: "s1", accountId: "a1", providers: ["github"] },
      { signedIn: "yes" },
      [],
      null,
    ];
    for (const body of bad) {
      expect(await stand({ "GET /api/auth/session": () => json(body) }).client.session()).toEqual({ ok: false, failure: "server" });
    }
    const sessions = stand({ "GET /api/account/sessions": () => json({ sessions: [{ id: "s1", client: "web", createdAt: "1", lastSeenAt: 2, expiresAt: 3, current: true }] }) });
    expect(await sessions.client.sessions()).toEqual({ ok: false, failure: "server" });
    const deleted = stand({ "DELETE /api/account": () => json({ deleted: false }) });
    expect(await deleted.client.deleteAccount("s1")).toEqual({ ok: false, failure: "server" });
  });

  it("refuse a session time no JavaScript Date can hold, and take the last one that can", async () => {
    const times = { createdAt: 1, lastSeenAt: 2, expiresAt: 3 };
    const list = (over: Partial<typeof times>) => stand({ "GET /api/account/sessions": () => json({ sessions: [{ id: "s1", client: "web", ...times, ...over, current: true }] }) }).client.sessions();
    for (const time of [1e20, -1e20, 8.64e15 + 1, -8.64e15 - 1]) {
      for (const field of ["createdAt", "lastSeenAt", "expiresAt"]) {
        expect(await list({ [field]: time })).toEqual({ ok: false, failure: "server" });
      }
    }
    const format = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });
    expect(() => format.format(8.64e15 + 1)).toThrow(RangeError);
    for (const time of [8.64e15, -8.64e15]) {
      expect(await list({ expiresAt: time })).toMatchObject({ ok: true });
      expect(() => format.format(time)).not.toThrow();
    }
  });

  it("name each failure from its status", async () => {
    const cases: [Response, string][] = [
      [json({ error: "accounts-disabled" }, 503), "unavailable"],
      [json({ error: "signed-out" }, 401), "signed-out"],
      [json({ error: "last-identity" }, 409), "last-identity"],
      [json({ error: "session-changed" }, 409), "session-changed"],
      [json({ error: "confirm-first" }, 403), "confirm-first"],
      [json({ error: "conflict" }, 409), "server"],
      [json({ error: "not-found" }, 404), "not-found"],
      [json({ error: "cross-origin" }, 403), "refused"],
      [json({ error: "rate-limited" }, 429), "rate-limited"],
      [json({ error: "server-error" }, 500), "server"],
      [new Response("<html></html>", { status: 404, headers: { "content-type": "text/html" } }), "not-found"],
    ];
    for (const [response, failure] of cases) {
      expect(await stand({ "DELETE /api/account/identities/google": () => response }).client.unlink("google", "s1")).toEqual({ ok: false, failure });
    }
    expect(await stand({}).client.signOut("s1")).toEqual({ ok: false, failure: "offline" });
  });
});

describe("confirmUrl", () => {
  it("names the session to sign in again for", () => {
    expect(confirmUrl("apple", "a&b")).toBe("/api/auth/apple/start?confirm=1&session=a%26b");
  });
});

describe("startUrl", () => {
  it("names the provider, and for a link the session the screen showed", () => {
    expect(startUrl("google")).toBe("/api/auth/google/start");
    expect(startUrl("apple", "shown-1")).toBe("/api/auth/apple/start?link=1&session=shown-1");
    expect(startUrl("apple", "a&link=0#b")).toBe("/api/auth/apple/start?link=1&session=a%26link%3D0%23b");
  });
});

describe("listIsFor", () => {
  const entry = (id: string, current: boolean) => ({ id, client: "web", createdAt: 1, lastSeenAt: 2, expiresAt: 3, current });

  it("is true only when the list's one current session is the session that was read", () => {
    expect(listIsFor([entry("other", false), entry("s1", true)], "s1")).toBe(true);
    // Read under another session, whether or not it is on the same account.
    expect(listIsFor([entry("s2", true)], "s1")).toBe(false);
    expect(listIsFor([entry("s1", false), entry("s2", true)], "s1")).toBe(false);
    expect(listIsFor([entry("s1", false)], "s1")).toBe(false);
    expect(listIsFor([entry("s1", true), entry("s2", true)], "s1")).toBe(false);
    expect(listIsFor([], "s1")).toBe(false);
  });
});

describe("the email address and the choice about it", () => {
  const stored = { emails: [{ provider: "apple", address: "a@example.com", verified: true, relay: true }], contact: "apple", emailChoice: { wanted: false, chosen: true } };
  const read = { emails: [{ provider: "apple", address: "a@example.com", relay: true }], contact: "apple", wantsEmail: false };
  const signedIn = { signedIn: true, sessionId: "s", accountId: "me", providers: ["apple"] };

  it("are read with the session, and are missing from a server that keeps none", async () => {
    const session = async (body: unknown): Promise<unknown> => {
      const answer = await stand({ "GET /api/auth/session": () => json(body) }).client.session();
      return answer.ok && answer.value.signedIn ? answer.value.email : answer;
    };
    expect(await session({ ...signedIn, ...stored })).toEqual(read);
    expect(await session({ ...signedIn, emails: [], contact: null, emailChoice: null })).toEqual({ emails: [], contact: null, wantsEmail: null });
    expect(await session(signedIn)).toBeUndefined();
  });

  it("are written for the session the screen showed", async () => {
    const { calls, client } = stand({ "POST /api/account/email-choice": () => json(stored), "POST /api/account/contact": () => json(stored) });
    expect(await client.chooseEmail({ wanted: false, chosen: true }, "blender-1", "s")).toEqual({ ok: true, value: read });
    expect(await client.chooseContact("apple", "s")).toEqual({ ok: true, value: read });
    expect(calls.map(({ init }) => JSON.parse(init.body as string) as unknown)).toEqual([{ wanted: false, chosen: true, wording: "blender-1" }, { provider: "apple" }]);
    for (const { init } of calls) expect(init.headers).toMatchObject({ [SESSION_HEADER]: "s", "content-type": "application/json" });
  });
});
