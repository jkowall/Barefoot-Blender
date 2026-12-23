import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "./env";
import { sha256Base64Url } from "./encoding";
import { clearKeyCache } from "./idToken";
import { SESSION_HEADER } from "./auth";
import { ACCOUNT_HEADER, MAX_BODY_BYTES, type SyncPage } from "../src/sync/transport";
import worker, { handle } from "./index";
import { APPLE, GOOGLE } from "./providers";
import { createTestD1, type TestD1 } from "./testing/d1";
import { createTestProvider, type TestProvider } from "./testing/tokens";

const ORIGIN = "https://blender.example";
const START = Date.UTC(2026, 11, 21, 12, 0, 0);

let db: TestD1;
let clock: number;
let google: TestProvider;
let apple: TestProvider;
/** What the fake Google token endpoint returns for the next code exchange. */
let nextGoogleToken: () => Promise<string>;
/** When set, the fake Google token endpoint throws this instead of answering. */
let tokenEndpointFailure: Error | null;
let tokenRequests: URLSearchParams[];
/** What the provider says about the email address in the tokens signed from now on. */
let emailClaims: Record<string, unknown>;
/** The storage an account may use, when a test makes it small. */
let storageLimit: number | undefined;

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    ASSETS: { fetch: async () => new Response("asset") },
    DB: db,
    APP_ORIGIN: ORIGIN,
    LINK_ORIGIN: "https://link.blender.example",
    AUTH_ENABLED: "true",
    NATIVE_AUTH_ENABLED: "true",
    GOOGLE_CLIENT_ID: "google-client",
    GOOGLE_CLIENT_SECRET: "google-secret",
    APPLE_SERVICES_ID: "apple-services-id",
    ...overrides,
  };
}

const fakeFetch: typeof fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  if (url === GOOGLE.jwksUrl) return Response.json(google.jwks);
  if (url === APPLE.jwksUrl) return Response.json(apple.jwks);
  if (url === GOOGLE.tokenUrl) {
    if (tokenEndpointFailure !== null) throw tokenEndpointFailure;
    tokenRequests.push(new URLSearchParams(init?.body as string));
    return Response.json({ id_token: await nextGoogleToken() });
  }
  return new Response("unexpected", { status: 599 });
};

/** A browser: keeps cookies between requests and sends the app's Origin on writes. */
class Browser {
  readonly cookies = new Map<string, string>();
  constructor(private env: Env = makeEnv()) {}

  setEnv(env: Env): void {
    this.env = env;
  }

  async request(path: string, init: RequestInit & { origin?: string | null } = {}): Promise<Response> {
    const response = await this.send(path, init);
    this.receive(response);
    return response;
  }

  /** Sends a request with the cookies held now. Its answer changes none until `receive`, as when it is delayed. */
  async send(path: string, init: RequestInit & { origin?: string | null } = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    const cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    if (cookie) headers.set("cookie", cookie);
    const method = init.method ?? "GET";
    const origin = init.origin === undefined ? (method === "GET" ? null : ORIGIN) : init.origin;
    if (origin !== null) headers.set("origin", origin);
    return handle(new Request(`${ORIGIN}${path}`, { ...init, headers }), this.env, { now: () => clock, fetch: fakeFetch, storageLimit });
  }

  /** The answer arrives: applies the cookies it sets or clears, to whatever the browser holds by now. */
  receive(response: Response): void {
    for (const setCookie of response.headers.getSetCookie()) {
      const [pair] = setCookie.split(";");
      const [name, value] = pair.split("=") as [string, string];
      if (/Max-Age=0/.test(setCookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  /** The session this browser's cookie carries now, as `GET /api/auth/session` reports it. */
  async sessionId(): Promise<string> {
    const body = (await (await this.request("/api/auth/session")).json()) as { sessionId?: string };
    return body.sessionId ?? "";
  }

  /** An account write as the app sends it: naming the session the app showed. */
  async write(path: string, method: "POST" | "DELETE", sessionId?: string): Promise<Response> {
    return this.request(path, { method, headers: { [SESSION_HEADER]: sessionId ?? (await this.sessionId()) } });
  }

  /** The address the app starts a sign-in or a link at: a link names the session the app showed. */
  async startPath(provider: "google" | "apple", link: boolean): Promise<string> {
    return `/api/auth/${provider}/start${link ? `?link=1&session=${await this.sessionId()}` : ""}`;
  }

  /** Runs a whole Google sign-in, with the provider returning `subject`. */
  async signInWithGoogle(subject: string, link = false): Promise<Response> {
    const start = await this.request(await this.startPath("google", link));
    expect(start.status).toBe(302);
    const authorize = new URL(start.headers.get("location")!);
    const nonce = authorize.searchParams.get("nonce")!;
    nextGoogleToken = () => google.sign(idClaims("https://accounts.google.com", "google-client", subject, nonce));
    return this.request(`/api/auth/google/callback?state=${authorize.searchParams.get("state")}&code=auth-code`);
  }

  async signInWithApple(subject: string, link = false): Promise<Response> {
    const start = await this.request(await this.startPath("apple", link));
    const authorize = new URL(start.headers.get("location")!);
    const token = await apple.sign(idClaims("https://appleid.apple.com", "apple-services-id", subject, authorize.searchParams.get("nonce")!));
    const form = new URLSearchParams({ state: authorize.searchParams.get("state")!, code: "c", id_token: token });
    // Apple's page posts cross-site: its Origin is Apple's.
    return this.request("/api/auth/apple/callback", { method: "POST", body: form, origin: "https://appleid.apple.com" });
  }
}

function idClaims(iss: string, aud: string, sub: string, nonce: string): Record<string, unknown> {
  return { iss, aud, sub, nonce, iat: clock / 1000, exp: clock / 1000 + 600, ...emailClaims };
}

function outcome(response: Response): string | null {
  return new URL(response.headers.get("location") ?? `${ORIGIN}/`).searchParams.get("account");
}

beforeEach(async () => {
  clearKeyCache();
  db = createTestD1();
  clock = START;
  tokenRequests = [];
  storageLimit = undefined;
  emailClaims = {};
  tokenEndpointFailure = null;
  google = await createTestProvider("g1");
  apple = await createTestProvider("a1");
});

describe("routing and switches", () => {
  it("passes non-API paths to the static assets", async () => {
    const response = await new Browser().request("/cells");
    expect(await response.text()).toBe("asset");
  });

  it("reports health and which features are on", async () => {
    const response = await new Browser(makeEnv({ AUTH_ENABLED: undefined })).request("/api/health");
    expect(await response.json()).toEqual({ ok: true, accounts: false, sync: false, names: { google: "Google", apple: "Apple" } });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("answers 503 for every account request the app makes while sign-in is off", async () => {
    const browser = new Browser(makeEnv({ AUTH_ENABLED: "false" }));
    for (const path of ["/api/auth/session", "/api/account/sessions", "/api/auth/google/other"]) {
      expect((await browser.request(path)).status).toBe(503);
    }
  });

  it.each([
    ["with its address", ORIGIN],
    ["with no address set", undefined],
  ])("sends a start or a callback back to the app while sign-in is off, %s", async (_name, origin) => {
    const browser = new Browser(makeEnv({ AUTH_ENABLED: "false", APP_ORIGIN: origin as string }));
    const form = new URLSearchParams({ state: "s", id_token: "t" });
    for (const response of [
      await browser.request("/api/auth/google/start"),
      await browser.request("/api/auth/apple/start?link=1&session=s"),
      await browser.request("/api/auth/google/callback?state=s&code=c"),
      await browser.request("/api/auth/apple/callback", { method: "POST", body: form, origin: "https://appleid.apple.com" }),
    ]) {
      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe("/?account=unavailable");
      expect(response.headers.getSetCookie()).toEqual([]);
    }
  });

  it("sends the browser back with an outcome, not JSON, when a provider is not configured", async () => {
    const browser = new Browser(makeEnv({ GOOGLE_CLIENT_SECRET: undefined }));
    browser.cookies.set("__Host-blender_oauth", "a".repeat(43));
    const response = await browser.request("/api/auth/google/start");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/?account=unavailable`);
    // A sign-in another tab has under way keeps its transaction cookie.
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(browser.cookies.has("__Host-blender_oauth")).toBe(true);
  });

  it("sends the browser back with an outcome when sign-in starts or callbacks are rate-limited", async () => {
    const limiter = { limit: async () => ({ success: false }) };
    const browser = new Browser(makeEnv({ AUTH_LIMITER: limiter }));
    const start = await browser.request("/api/auth/apple/start");
    expect(start.status).toBe(303);
    expect(outcome(start)).toBe("rate-limited");
    const callback = await browser.request("/api/auth/google/callback?state=s&code=c");
    expect(callback.status).toBe(303);
    expect(outcome(callback)).toBe("rate-limited");
    const form = new URLSearchParams({ state: "s", id_token: "t" });
    const apple = await browser.request("/api/auth/apple/callback", { method: "POST", body: form, origin: "https://appleid.apple.com" });
    expect(apple.status).toBe(303);
    expect(outcome(apple)).toBe("rate-limited");
  });

  it("returns 404 for unknown API paths and unknown providers", async () => {
    const browser = new Browser();
    expect((await browser.request("/api/nope")).status).toBe(404);
    expect((await browser.request("/api/auth/facebook/start")).status).toBe(404);
    for (const path of ["/api/auth/session/x", "/api/auth/google/start/x", "/api/account/sessions/x/y"]) {
      expect((await browser.request(path)).status).not.toBe(200);
      expect((await browser.request(path)).status).not.toBe(302);
    }
  });

  it("has no accounts on any address but the app's own", async () => {
    const at = (path: string) => handle(new Request(`https://preview.example${path}`), makeEnv(), { now: () => clock, fetch: fakeFetch });
    expect(await (await at("/api/health")).json()).toMatchObject({ accounts: false });
    expect((await at("/api/auth/session")).status).toBe(503);
    expect((await at("/api/auth/google/start")).headers.get("location")).toBe("/?account=unavailable");
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM oauth_transactions").get()).toEqual({ n: 0 });
  });

  it("limits account requests before it looks anything up", async () => {
    const keys: string[] = [];
    const limiter = { limit: async ({ key }: { key: string }) => { keys.push(key); return { success: false }; } };
    const refuse = { prepare: () => { throw new Error("looked up"); }, batch: () => { throw new Error("looked up"); } };
    const browser = new Browser(makeEnv({ ACCOUNT_LIMITER: limiter, DB: refuse }));
    const response = await browser.request("/api/auth/session", { headers: { "cf-connecting-ip": "192.0.2.1" } });
    expect([response.status, await response.json(), keys]).toEqual([429, { error: "rate-limited" }, ["account:192.0.2.1"]]);
    expect((await browser.request("/api/account", { method: "DELETE" })).status).toBe(429);
  });
});

describe("Google sign-in", () => {
  it("sends the user to Google with PKCE, state, nonce, and asks for the email address and no name", async () => {
    const start = await new Browser().request("/api/auth/google/start");
    const url = new URL(start.headers.get("location")!);
    expect(url.origin + url.pathname).toBe(GOOGLE.authorizeUrl);
    expect(url.searchParams.get("scope")).toBe("openid email");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/google/callback`);
    expect(start.headers.get("set-cookie")).toMatch(/^__Host-blender_oauth=.*Secure; HttpOnly; SameSite=Lax/);
    expect(start.headers.get("x-frame-options")).toBe("DENY");
    // Apple comes back with a cross-site POST.
    const apple = await new Browser().request("/api/auth/apple/start");
    expect(apple.headers.get("set-cookie")).toMatch(/^__Host-blender_oauth=.*SameSite=None/);
  });

  it("creates an account, sets a session cookie, and reports who is signed in", async () => {
    const browser = new Browser();
    const callback = await browser.signInWithGoogle("g-sub");
    expect(callback.status).toBe(303);
    expect(outcome(callback)).toBe("signed-in");
    expect(callback.headers.getSetCookie().find((c) => c.startsWith("__Host-blender_session="))).toMatch(/HttpOnly; SameSite=Lax/);
    expect(tokenRequests[0].get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{64}$/);
    const session: unknown = await (await browser.request("/api/auth/session")).json();
    expect(session).toMatchObject({ signedIn: true, providers: ["google"] });
  });

  it("stores only a hash of the session token", async () => {
    const browser = new Browser();
    await browser.signInWithGoogle("g-sub");
    const token = browser.cookies.get("__Host-blender_session")!;
    const rows = db.raw.prepare("SELECT token_hash FROM sessions").all() as { token_hash: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).not.toContain(token);
  });

  it("keeps a session to the app it was made in, and takes one that names no app as its own", async () => {
    const browser = new Browser();
    await browser.signInWithGoogle("g-sub");
    const app = () => db.raw.prepare("SELECT app FROM sessions").get();
    const signedIn = async () => ((await (await browser.request("/api/auth/session")).json()) as { signedIn: boolean }).signedIn;
    expect(app()).toEqual({ app: "blender" });
    db.raw.exec("UPDATE sessions SET app = 'choptima'");
    expect(await signedIn()).toBe(false);
    expect((await browser.request("/api/account/sessions")).status).toBe(401);
    expect(app()).toEqual({ app: "choptima" });
    // From before the column: still signed in, and named from now on.
    db.raw.exec("UPDATE sessions SET app = NULL");
    expect(await signedIn()).toBe(true);
    expect(app()).toEqual({ app: "blender" });
  });

  it("signs the same subject in to the same account", async () => {
    await new Browser().signInWithGoogle("g-sub");
    await new Browser().signInWithGoogle("g-sub");
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 1 });
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 2 });
  });

  it("refuses a callback whose state does not match", async () => {
    const browser = new Browser();
    await browser.request("/api/auth/google/start");
    const response = await browser.request("/api/auth/google/callback?state=wrong&code=c");
    expect(outcome(response)).toBe("failed");
    expect(browser.cookies.has("__Host-blender_session")).toBe(false);
  });

  it("refuses a callback from a browser that did not start the sign-in", async () => {
    const victim = new Browser();
    const start = await new Browser().request("/api/auth/google/start");
    const state = new URL(start.headers.get("location")!).searchParams.get("state");
    const response = await victim.request(`/api/auth/google/callback?state=${state}&code=c`);
    expect(outcome(response)).toBe("expired");
  });

  it("uses a sign-in transaction once only", async () => {
    const browser = new Browser();
    const start = await browser.request("/api/auth/google/start");
    const authorize = new URL(start.headers.get("location")!);
    const oauthCookie = browser.cookies.get("__Host-blender_oauth")!;
    nextGoogleToken = () => google.sign(idClaims("https://accounts.google.com", "google-client", "g", authorize.searchParams.get("nonce")!));
    const callbackPath = `/api/auth/google/callback?state=${authorize.searchParams.get("state")}&code=c`;
    expect(outcome(await browser.request(callbackPath))).toBe("signed-in");
    browser.cookies.set("__Host-blender_oauth", oauthCookie);
    expect(outcome(await browser.request(callbackPath))).toBe("expired");
  });

  it("expires a sign-in that takes longer than ten minutes", async () => {
    const browser = new Browser();
    const start = await browser.request("/api/auth/google/start");
    const state = new URL(start.headers.get("location")!).searchParams.get("state");
    clock += 601_000;
    expect(outcome(await browser.request(`/api/auth/google/callback?state=${state}&code=c`))).toBe("expired");
  });

  it("refuses an ID token whose nonce belongs to another sign-in", async () => {
    const browser = new Browser();
    const start = await browser.request("/api/auth/google/start");
    const state = new URL(start.headers.get("location")!).searchParams.get("state");
    nextGoogleToken = () => google.sign(idClaims("https://accounts.google.com", "google-client", "g", "someone-elses-nonce"));
    expect(outcome(await browser.request(`/api/auth/google/callback?state=${state}&code=c`))).toBe("failed");
  });

  it("logs why Google refused the code exchange, and nothing from the request", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const browser = new Browser();
    const start = await browser.request("/api/auth/google/start");
    const state = new URL(start.headers.get("location")!).searchParams.get("state");
    const refuse = async () => Response.json({ error: "invalid_client", error_description: "The provided client secret is invalid." }, { status: 401 });
    const request = new Request(`${ORIGIN}/api/auth/google/callback?state=${state}&code=c`, { headers: { cookie: `__Host-blender_oauth=${browser.cookies.get("__Host-blender_oauth")}` } });
    expect(outcome(await handle(request, makeEnv(), { now: () => clock, fetch: refuse }))).toBe("failed");
    expect(logged.mock.calls).toEqual([["sign-in refused", "google", "code-exchange 401 invalid_client"]]);
    logged.mockRestore();
  });

  it("sends the browser back with a failure when Google's token endpoint cannot be reached", async () => {
    const browser = new Browser();
    const start = await browser.request("/api/auth/google/start");
    const state = new URL(start.headers.get("location")!).searchParams.get("state");
    tokenEndpointFailure = new Error("network down");
    const response = await browser.request(`/api/auth/google/callback?state=${state}&code=c`);
    expect(response.status).toBe(303);
    expect(outcome(response)).toBe("failed");
  });

  it("gives two first sign-ins racing with one new identity the same account", async () => {
    const browsers = [new Browser(), new Browser()];
    const tokens = new Map<string, string>();
    const callbacks: string[] = [];
    for (const [index, browser] of browsers.entries()) {
      const authorize = new URL((await browser.request("/api/auth/google/start")).headers.get("location")!);
      tokens.set(`code-${index}`, await google.sign(idClaims("https://accounts.google.com", "google-client", "new-sub", authorize.searchParams.get("nonce")!)));
      callbacks.push(`/api/auth/google/callback?state=${authorize.searchParams.get("state")}&code=code-${index}`);
    }
    nextGoogleToken = async () => tokens.get(tokenRequests[tokenRequests.length - 1].get("code")!)!;
    const results = await Promise.all(browsers.map((browser, index) => browser.request(callbacks[index])));
    expect(results.map(outcome)).toEqual(["signed-in", "signed-in"]);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 1 });
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM identities").get()).toEqual({ n: 1 });
  });

  it("reports a cancelled sign-in", async () => {
    const browser = new Browser();
    const start = await browser.request("/api/auth/google/start");
    const state = new URL(start.headers.get("location")!).searchParams.get("state");
    expect(outcome(await browser.request(`/api/auth/google/callback?state=${state}&error=access_denied`))).toBe("cancelled");
  });
});

describe("Sign in with Apple", () => {
  it("uses form_post and asks for the email address and no name", async () => {
    const start = await new Browser().request("/api/auth/apple/start");
    const url = new URL(start.headers.get("location")!);
    expect(url.searchParams.get("response_mode")).toBe("form_post");
    expect(url.searchParams.get("scope")).toBe("email");
  });

  it("signs in from Apple's cross-site POST", async () => {
    const browser = new Browser();
    expect(outcome(await browser.signInWithApple("a-sub"))).toBe("signed-in");
    expect(await (await browser.request("/api/auth/session")).json()).toMatchObject({ signedIn: true, providers: ["apple"] });
  });

  it("refuses a callback that is not a URL-encoded form, or is too large", async () => {
    for (const [body, type] of [
      ['{"id_token":"x"}', "application/json"],
      [`state=x&id_token=${"a".repeat(20_000)}`, "application/x-www-form-urlencoded"],
    ] as const) {
      const browser = new Browser();
      await browser.request("/api/auth/apple/start");
      const response = await browser.request("/api/auth/apple/callback", {
        method: "POST",
        body,
        headers: { "content-type": type },
        origin: "https://appleid.apple.com",
      });
      expect(outcome(response)).toBe("failed");
    }
  });

  it("refuses a token signed with Google's key as Apple's", async () => {
    const browser = new Browser();
    const start = await browser.request("/api/auth/apple/start");
    const authorize = new URL(start.headers.get("location")!);
    const token = await google.sign(idClaims("https://appleid.apple.com", "apple-services-id", "a", authorize.searchParams.get("nonce")!));
    const form = new URLSearchParams({ state: authorize.searchParams.get("state")!, id_token: token });
    const response = await browser.request("/api/auth/apple/callback", { method: "POST", body: form, origin: "https://appleid.apple.com" });
    expect(outcome(response)).toBe("failed");
  });
});

describe("linking", () => {
  it("links Apple to a Google account, and either signs in to the same account", async () => {
    const browser = new Browser();
    await browser.signInWithGoogle("g-sub");
    expect(outcome(await browser.signInWithApple("a-sub", true))).toBe("linked");
    expect(await (await browser.request("/api/auth/session")).json()).toMatchObject({ providers: ["apple", "google"] });
    await new Browser().signInWithApple("a-sub");
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 1 });
  });

  it("will not take over an identity that belongs to another account", async () => {
    await new Browser().signInWithApple("a-sub");
    const browser = new Browser();
    await browser.signInWithGoogle("g-sub");
    expect(outcome(await browser.signInWithApple("a-sub", true))).toBe("identity-in-use");
  });

  it("drops a link whose session ended before the provider answered", async () => {
    const browser = new Browser();
    await browser.signInWithGoogle("g-sub");
    const start = await browser.request(await browser.startPath("apple", true));
    const authorize = new URL(start.headers.get("location")!);
    await browser.write("/api/auth/signout", "POST");
    const token = await apple.sign(idClaims("https://appleid.apple.com", "apple-services-id", "a-sub", authorize.searchParams.get("nonce")!));
    const form = new URLSearchParams({ state: authorize.searchParams.get("state")!, id_token: token });
    const response = await browser.request("/api/auth/apple/callback", { method: "POST", body: form, origin: "https://appleid.apple.com" });
    expect(outcome(response)).toBe("expired");
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM identities").get()).toEqual({ n: 1 });
  });

  it("does not link a second identity from the same provider", async () => {
    const browser = new Browser();
    await browser.signInWithGoogle("g-sub");
    expect(outcome(await browser.signInWithGoogle("other-google-sub", true))).toBe("provider-already-linked");
  });

  it("needs a session to start linking, and sends the browser back with an outcome without one", async () => {
    const response = await new Browser().request("/api/auth/apple/start?link=1");
    expect(response.status).toBe(303);
    expect(outcome(response)).toBe("signed-out");
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM oauth_transactions").get()).toEqual({ n: 0 });
  });

  it("starts no link when the browser carries another session than the one the app showed", async () => {
    const browser = new Browser();
    await browser.signInWithGoogle("account-a");
    const shown = await browser.sessionId();
    // Another tab signs this browser in to another account, replacing the shared cookie.
    await browser.signInWithGoogle("account-b");
    const now = await browser.sessionId();
    browser.cookies.set("__Host-blender_oauth", "a".repeat(43));

    for (const provider of ["google", "apple"]) {
      for (const query of [`?link=1&session=${shown}`, "?link=1&session=", "?link=1", `?link=1&session=${now}x`]) {
        const response = await browser.request(`/api/auth/${provider}/start${query}`);
        expect(response.status).toBe(303);
        expect(response.headers.get("location")).toBe(`${ORIGIN}/?account=session-changed`);
        // A sign-in another tab has under way keeps its transaction cookie.
        expect(response.headers.getSetCookie()).toEqual([]);
      }
    }
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM oauth_transactions").get()).toEqual({ n: 0 });
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM identities").get()).toEqual({ n: 2 });

    // Chosen again for the account shown now, the link goes to that account.
    expect(outcome(await browser.signInWithApple("a-sub", true))).toBe("linked");
    expect(await (await browser.request("/api/auth/session")).json()).toMatchObject({ sessionId: now, providers: ["apple", "google"] });
  });

  it("links to the account it was chosen for when another tab signs in after the start", async () => {
    const browser = new Browser();
    await browser.signInWithGoogle("account-a");
    const chosen = browser.cookies.get("__Host-blender_session")!;
    const authorize = new URL((await browser.request(await browser.startPath("apple", true))).headers.get("location")!);
    const link = browser.cookies.get("__Host-blender_oauth")!;
    await browser.signInWithGoogle("account-b");
    browser.cookies.set("__Host-blender_oauth", link);
    const token = await apple.sign(idClaims("https://appleid.apple.com", "apple-services-id", "a-sub", authorize.searchParams.get("nonce")!));
    const form = new URLSearchParams({ state: authorize.searchParams.get("state")!, id_token: token });
    const response = await browser.request("/api/auth/apple/callback", { method: "POST", body: form, origin: "https://appleid.apple.com" });
    expect(outcome(response)).toBe("linked");
    expect(await (await browser.request("/api/auth/session")).json()).toMatchObject({ providers: ["google"] });
    browser.cookies.set("__Host-blender_session", chosen);
    expect(await (await browser.request("/api/auth/session")).json()).toMatchObject({ providers: ["apple", "google"] });
  });

  it("never passes the session ID in the address on to the provider, and the ID opens nothing without the cookie", async () => {
    const browser = new Browser();
    await browser.signInWithGoogle("g-sub");
    const id = await browser.sessionId();
    for (const provider of ["google", "apple"] as const) {
      const start = await browser.request(await browser.startPath(provider, true));
      expect(start.status).toBe(302);
      expect(start.headers.get("location")).not.toContain(id);
      expect(start.headers.get("referrer-policy")).toBe("no-referrer");
      expect(start.headers.get("cache-control")).toBe("no-store");
    }
    // Someone who has only the ID: as the header, as the address, and as the cookie itself.
    const stranger = new Browser();
    expect((await stranger.write("/api/account", "DELETE", id)).status).toBe(401);
    expect(outcome(await stranger.request(`/api/auth/apple/start?link=1&session=${id}`))).toBe("signed-out");
    stranger.cookies.set("__Host-blender_session", id);
    expect(await (await stranger.request("/api/auth/session")).json()).toEqual({ signedIn: false });
    expect((await stranger.write("/api/account", "DELETE", id)).status).toBe(401);
  });

  it("unlinks a provider but never the last one", async () => {
    const browser = new Browser();
    await browser.signInWithGoogle("g-sub");
    await browser.signInWithApple("a-sub", true);
    expect((await browser.write("/api/account/identities/apple", "DELETE")).status).toBe(200);
    const last = await browser.write("/api/account/identities/google", "DELETE");
    expect(last.status).toBe(409);
    expect(await last.json()).toEqual({ error: "last-identity" });
  });
});

describe("sessions and account deletion", () => {
  it("lists sessions and revokes another device's", async () => {
    const phone = new Browser();
    const laptop = new Browser();
    await phone.signInWithGoogle("g-sub");
    await laptop.signInWithGoogle("g-sub");
    const { sessions } = (await laptop.request("/api/account/sessions").then((r) => r.json())) as { sessions: { id: string; current: boolean }[] };
    expect(sessions).toHaveLength(2);
    const other = sessions.find((s) => !s.current)!;
    expect((await laptop.write(`/api/account/sessions/${other.id}`, "DELETE")).status).toBe(200);
    expect(await (await phone.request("/api/auth/session")).json()).toEqual({ signedIn: false });
  });

  it("cannot revoke a session of another account", async () => {
    const mine = new Browser();
    const theirs = new Browser();
    await mine.signInWithGoogle("me");
    await theirs.signInWithGoogle("them");
    const { sessions } = (await theirs.request("/api/account/sessions").then((r) => r.json())) as { sessions: { id: string }[] };
    expect((await mine.write(`/api/account/sessions/${sessions[0].id}`, "DELETE")).status).toBe(404);
  });

  it("signs out", async () => {
    const browser = new Browser();
    await browser.signInWithGoogle("g-sub");
    await browser.write("/api/auth/signout", "POST");
    expect(await (await browser.request("/api/auth/session")).json()).toEqual({ signedIn: false });
    // Signed out already: there is no session to name, and signing out again is not refused.
    expect((await browser.request("/api/auth/signout", { method: "POST" })).status).toBe(200);
  });

  it("ends a session after 90 days", async () => {
    const browser = new Browser();
    await browser.signInWithGoogle("g-sub");
    clock += 90 * 86_400_000;
    expect(await (await browser.request("/api/auth/session")).json()).toEqual({ signedIn: false });
  });

  it("refuses cookie-authenticated writes from another origin", async () => {
    const browser = new Browser();
    await browser.signInWithGoogle("g-sub");
    for (const origin of ["https://evil.example", null]) {
      expect((await browser.request("/api/account", { method: "DELETE", origin })).status).toBe(403);
    }
  });

  it("deletes the account with its identities, sessions, and every app's synced records", async () => {
    const browser = new Browser();
    await browser.signInWithGoogle("g-sub");
    await browser.signInWithApple("a-sub", true);
    // A record of this app, and one Choptima's Worker stored for the same account. This Worker may not
    // name Choptima's table, so only the foreign key takes that one.
    const { accountId } = (await (await browser.request("/api/auth/session")).json()) as { accountId: string };
    for (const table of ["blender_versions", "record_versions"]) {
      db.raw
        .prepare(`INSERT INTO ${table} (user_id, kind, record_id, hlc, device_id, deleted, body, received_at) VALUES (?, 'settings', 'r1', '1', 'd1', 0, '{}', 0)`)
        .run(accountId);
    }
    db.raw.prepare("INSERT INTO account_settings (user_id, name, value, changed_at, app) VALUES (?, 'name', '\"Ana\"', 1, 'choptima')").run(accountId);
    db.raw.prepare("INSERT INTO email_choices (user_id, wanted, chosen, created_at, app, wording) VALUES (?, 1, 0, 1, 'planner', '1')").run(accountId);
    expect((await browser.write("/api/account", "DELETE")).status).toBe(200);
    for (const table of ["users", "identities", "sessions", "blender_versions", "record_versions", "oauth_transactions", "account_settings", "email_choices"]) {
      expect(db.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    }
    // The cookie stays, and names nothing.
    expect(await (await browser.request("/api/auth/session")).json()).toEqual({ signedIn: false });
  });
});

describe("a response that arrives after another tab replaced the cookie", () => {
  const OAUTH = "__Host-blender_oauth";
  const SESSION = "__Host-blender_session";
  const LIMITED = { limit: async () => ({ success: false }) };

  /** Starts a sign-in and returns what the provider would send back for it. */
  async function begin(browser: Browser, provider: "google" | "apple", subject: string) {
    const start = await browser.request(`/api/auth/${provider}/start`);
    const params = new URL(start.headers.get("location")!).searchParams;
    const state = params.get("state")!;
    const token =
      provider === "google"
        ? await google.sign(idClaims("https://accounts.google.com", "google-client", subject, params.get("nonce")!))
        : await apple.sign(idClaims("https://appleid.apple.com", "apple-services-id", subject, params.get("nonce")!));
    /** Sends the provider's return; the answer is not applied until `receive`. */
    const send = (): Promise<Response> => {
      nextGoogleToken = async () => token;
      if (provider === "google") return browser.send(`/api/auth/google/callback?state=${state}&code=c`);
      return postApple(browser, new URLSearchParams({ state, id_token: token }));
    };
    const finish = async (): Promise<Response> => {
      const response = await send();
      browser.receive(response);
      return response;
    };
    return { state, send, finish };
  }

  function postApple(browser: Browser, body: BodyInit, type?: string): Promise<Response> {
    return browser.send("/api/auth/apple/callback", {
      method: "POST",
      body,
      origin: "https://appleid.apple.com",
      ...(type === undefined ? {} : { headers: { "content-type": type } }),
    });
  }

  describe.each(["google", "apple"] as const)("a database that fails during a %s sign-in", (provider) => {
    /** The database, failing on the statements that match. */
    function failingDb(match: RegExp): Env["DB"] {
      return {
        prepare: (sql: string) => {
          if (match.test(sql)) throw new Error("D1 is not answering");
          return db.prepare(sql);
        },
        batch: (statements: Parameters<Env["DB"]["batch"]>[0]) => db.batch(statements),
      };
    }

    let logged: ReturnType<typeof vi.spyOn>;
    beforeEach(() => { logged = vi.spyOn(console, "error").mockImplementation(() => undefined); });
    afterEach(() => { logged.mockRestore(); });

    it("ends as failed when the start cannot be stored", async () => {
      const response = await new Browser(makeEnv({ DB: failingDb(/INSERT INTO oauth_transactions/) })).request(`/api/auth/${provider}/start`);
      expect(response.status).toBe(303);
      expect(outcome(response)).toBe("failed");
      expect(response.headers.getSetCookie()).toEqual([]);
    });

    it("ends as failed when the callback fails before the account is touched, and can still complete", async () => {
      const browser = new Browser();
      const current = await begin(browser, provider, "sub");
      browser.setEnv(makeEnv({ DB: failingDb(/SELECT provider, state FROM oauth_transactions/) }));
      expect(outcome(await current.finish())).toBe("failed");
      browser.setEnv(makeEnv());
      expect(outcome(await current.finish())).toBe("signed-in");
    });

    it("ends as uncertain, not as nothing changed, when it fails once the account is being stored", async () => {
      const browser = new Browser();
      const current = await begin(browser, provider, "sub");
      browser.setEnv(makeEnv({ DB: failingDb(/INSERT INTO sessions/) }));
      const response = await current.finish();
      expect(response.status).toBe(303);
      expect(outcome(response)).toBe("uncertain");
      // The account was stored, so "nothing changed" would have been wrong; the browser is not signed in.
      expect(await db.prepare("SELECT COUNT(*) AS n FROM identities").first<{ n: number }>()).toEqual({ n: 1 });
      expect(response.headers.getSetCookie()).toEqual([]);
      // Only the error's own message is logged.
      expect(logged.mock.calls).toEqual([["sign-in error", "D1 is not answering"]]);
    });
  });

  describe.each(["google", "apple"] as const)("a refused callback, with a newer %s sign-in under way", (newer) => {
    it.each<[string, (browser: Browser, older: Record<"google" | "apple", Awaited<ReturnType<typeof begin>>>) => Promise<Response>, string]>([
      ["an older Google callback past the limit", async (b, older) => { b.setEnv(makeEnv({ AUTH_LIMITER: LIMITED })); return older.google.send(); }, "rate-limited"],
      ["an older Apple callback past the limit", async (b, older) => { b.setEnv(makeEnv({ AUTH_LIMITER: LIMITED })); return older.apple.send(); }, "rate-limited"],
      ["an older Google callback", (_b, older) => older.google.send(), "failed"],
      ["an older Apple callback", (_b, older) => older.apple.send(), "failed"],
      ["an older Google sign-in cancelled", (b, older) => b.send(`/api/auth/google/callback?state=${older.google.state}&error=access_denied`), "failed"],
      ["an older Apple sign-in cancelled", (b, older) => postApple(b, new URLSearchParams({ state: older.apple.state, error: "user_cancelled_authorize" })), "failed"],
      ["a Google callback with no state", (b) => b.send("/api/auth/google/callback?code=c"), "failed"],
      ["an Apple callback with no state", (b) => postApple(b, new URLSearchParams({ id_token: "t" })), "failed"],
      ["an Apple callback that is not a form", (b) => postApple(b, "{}", "application/json"), "failed"],
      ["an Apple callback that is too large", (b) => postApple(b, "a".repeat(20_000), "application/x-www-form-urlencoded"), "failed"],
    ])("%s leaves it to complete", async (_name, refused, expected) => {
      const browser = new Browser();
      const older = { google: await begin(browser, "google", "old-g"), apple: await begin(browser, "apple", "old-a") };
      const current = await begin(browser, newer, "new-sub");
      const cookie = browser.cookies.get(OAUTH);

      const response = await refused(browser, older);
      browser.receive(response);
      expect(outcome(response)).toBe(expected);
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(browser.cookies.get(OAUTH)).toBe(cookie);

      browser.setEnv(makeEnv());
      expect(outcome(await current.finish())).toBe("signed-in");
      expect(db.raw.prepare("SELECT subject FROM identities").all()).toEqual([{ subject: "new-sub" }]);
    });
  });

  it.each(["google", "apple"] as const)("refuses a %s callback that carries the other provider's state, and uses nothing up", async (provider) => {
    const browser = new Browser();
    const current = await begin(browser, provider, "sub");
    const wrong =
      provider === "google"
        ? await postApple(browser, new URLSearchParams({ state: current.state, id_token: "t" }))
        : await browser.send(`/api/auth/google/callback?state=${current.state}&code=c`);
    expect(outcome(wrong)).toBe("failed");
    expect(outcome(await current.finish())).toBe("signed-in");
  });

  it("a callback that used up its own sign-in leaves one that started while the provider was asked", async () => {
    for (const provider of ["google", "apple"] as const) {
      const browser = new Browser();
      const first = await begin(browser, provider, "first");
      const answer = await first.send();
      expect(outcome(answer)).toBe("signed-in");
      const second = await begin(browser, provider, "second");
      browser.receive(answer);
      expect(outcome(await second.finish())).toBe("signed-in");
    }
  });

  it("a used-up sign-in stays used up though its cookie remains", async () => {
    for (const provider of ["google", "apple"] as const) {
      const browser = new Browser();
      const only = await begin(browser, provider, "sub");
      expect(outcome(await only.finish())).toBe("signed-in");
      expect(browser.cookies.has(OAUTH)).toBe(true);
      expect(outcome(await only.finish())).toBe("expired");
      // Two callbacks at once with one cookie: one gets it.
      const raced = await begin(browser, provider, "sub");
      expect((await Promise.all([raced.send(), raced.send()])).map(outcome).sort()).toEqual(["expired", "signed-in"]);
    }
  });

  it.each([
    ["sign-out", () => "/api/auth/signout", "POST"],
    ["account deletion", () => "/api/account", "DELETE"],
    ["ending this session", (id: string) => `/api/account/sessions/${id}`, "DELETE"],
  ] as const)("a delayed answer to %s leaves the session another tab signed in to", async (_name, path, method) => {
    const browser = new Browser();
    await browser.signInWithGoogle("account-a");
    const a = await browser.sessionId();
    const answer = await browser.send(path(a), { method, headers: { [SESSION_HEADER]: a } });
    expect(answer.status).toBe(200);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 0 });

    await browser.signInWithGoogle("account-b");
    const b = await browser.sessionId();
    browser.receive(answer);
    expect(answer.headers.getSetCookie()).toEqual([]);
    expect(b).not.toBe("");
    expect(await browser.sessionId()).toBe(b);
  });

  it.each([
    ["signed out", async (browser: Browser) => { await browser.write("/api/auth/signout", "POST"); }],
    ["revoked", async (browser: Browser) => { const id = await browser.sessionId(); await browser.write(`/api/account/sessions/${id}`, "DELETE", id); }],
    ["deleted with its account", async (browser: Browser) => { await browser.write("/api/account", "DELETE"); }],
    ["expired", async () => { clock += 90 * 86_400_000; }],
  ])("the cookie of a session that was %s is signed out everywhere, is never cleared, and is replaced by a sign-in", async (_name, end) => {
    const browser = new Browser();
    await browser.signInWithGoogle("g-sub");
    const id = await browser.sessionId();
    const dead = browser.cookies.get(SESSION)!;
    await end(browser);
    expect(browser.cookies.get(SESSION)).toBe(dead);

    // Each names the dead session too, as a tab that still shows it would.
    const headers = { [SESSION_HEADER]: id };
    const answers: [Response, number][] = [
      [await browser.request("/api/auth/session"), 200],
      [await browser.request("/api/auth/signout", { method: "POST", headers }), 200],
      [await browser.request("/api/account/sessions"), 401],
      [await browser.request(`/api/account/sessions/${id}`, { method: "DELETE", headers }), 401],
      [await browser.request("/api/account/identities/google", { method: "DELETE", headers }), 401],
      [await browser.request("/api/account", { method: "DELETE", headers }), 401],
    ];
    for (const [response, status] of answers) {
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual(status === 200 ? { signedIn: false } : { error: "signed-out" });
      expect(response.headers.getSetCookie()).toEqual([]);
    }
    const link = await browser.request(`/api/auth/apple/start?link=1&session=${id}`);
    expect(outcome(link)).toBe("signed-out");
    expect(link.headers.getSetCookie()).toEqual([]);

    expect(outcome(await browser.signInWithGoogle("g-sub"))).toBe("signed-in");
    expect(browser.cookies.get(SESSION)).not.toBe(dead);
    expect(await browser.sessionId()).not.toBe(id);
    expect(await (await browser.request("/api/auth/session")).json()).toMatchObject({ signedIn: true, providers: ["google"] });
  });
});

describe("account writes bound to the session the app showed", () => {
  it("refuses a write that names another session, or none, and changes nothing", async () => {
    const browser = new Browser();
    await browser.signInWithGoogle("account-a");
    const shown = await browser.sessionId();
    // Another tab signs this browser in to another account, replacing the shared cookie.
    await browser.signInWithGoogle("account-b");
    const now = await browser.sessionId();
    expect(now).not.toBe(shown);

    for (const [path, method] of [
      ["/api/account", "DELETE"],
      ["/api/account/identities/google", "DELETE"],
      [`/api/account/sessions/${now}`, "DELETE"],
      ["/api/auth/signout", "POST"],
    ] as const) {
      const stale = await browser.write(path, method, shown);
      expect(stale.status).toBe(409);
      expect(await stale.json()).toEqual({ error: "session-changed" });
      expect((await browser.request(path, { method })).status).toBe(409);
    }
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 2 });
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM identities").get()).toEqual({ n: 2 });
    expect(await browser.sessionId()).toBe(now);

    // Named correctly, the same write goes through, and deletes only the account the cookie names.
    expect((await browser.write("/api/account", "DELETE", now)).status).toBe(200);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 1 });
  });

  it("checks the session before the header, so a browser with no session hears signed-out", async () => {
    const response = await new Browser().request("/api/account", { method: "DELETE", headers: { [SESSION_HEADER]: "anything" } });
    expect(response.status).toBe(401);
  });
});

describe("a recent sign-in", () => {
  const MINUTES = 60_000;
  const providers = async (browser: Browser): Promise<unknown> => (await (await browser.request("/api/auth/session")).json()) as unknown;

  /** Signs in again for the session the browser shows, with `subject` coming back. */
  async function again(browser: Browser, provider: "google" | "apple", subject: string): Promise<Response> {
    const id = await browser.sessionId();
    const start = await browser.request(`/api/auth/${provider}/start?confirm=1&session=${id}`);
    const address = start.headers.get("location")!;
    expect(address).not.toContain(id);
    const query = new URL(address).searchParams;
    const [nonce, state] = [query.get("nonce")!, query.get("state")!];
    if (provider === "google") {
      nextGoogleToken = () => google.sign(idClaims("https://accounts.google.com", "google-client", subject, nonce));
      return browser.request(`/api/auth/google/callback?state=${state}&code=c`);
    }
    const id_token = await apple.sign(idClaims("https://appleid.apple.com", "apple-services-id", subject, nonce));
    return browser.request("/api/auth/apple/callback", { method: "POST", body: new URLSearchParams({ state, id_token }), origin: "https://appleid.apple.com" });
  }

  it("is needed to delete the account or link a method, for ten minutes from the sign-in", async () => {
    const browser = new Browser();
    await browser.signInWithGoogle("g-sub");
    clock += 10 * MINUTES;
    expect(await providers(browser)).toMatchObject({ confirmed: true });
    clock += 1;
    expect(await providers(browser)).toMatchObject({ confirmed: false });
    const refused = await browser.write("/api/account", "DELETE");
    expect([refused.status, await refused.json()]).toEqual([403, { error: "confirm-first" }]);
    expect(outcome(await browser.request(await browser.startPath("apple", true)))).toBe("confirm-first");
    expect(await providers(browser)).toMatchObject({ signedIn: true, providers: ["google"] });
  });

  it("comes from signing in again to the same account, which replaces the session", async () => {
    for (const provider of ["google", "apple"] as const) {
      const browser = new Browser();
      await (provider === "google" ? browser.signInWithGoogle(`${provider}-sub`) : browser.signInWithApple(`${provider}-sub`));
      clock += 60 * MINUTES;
      const before = await browser.sessionId();
      expect(outcome(await again(browser, provider, `${provider}-sub`))).toBe("confirmed");
      expect(await browser.sessionId()).not.toBe(before);
      const { sessions } = (await (await browser.request("/api/account/sessions")).json()) as { sessions: unknown[] };
      expect(sessions).toHaveLength(1);
      expect((await browser.write("/api/account", "DELETE")).status).toBe(200);
    }
  });

  it("does not come from another account's sign-in or an unknown one, which change nothing", async () => {
    const other = new Browser();
    await other.signInWithGoogle("other");
    const browser = new Browser();
    await browser.signInWithGoogle("g-sub");
    clock += 60 * MINUTES;
    const before = await browser.sessionId();
    const users = () => (db.raw.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;
    for (const subject of ["other", "nobody"]) {
      const response = await again(browser, "google", subject);
      expect(outcome(response)).toBe("confirm-other");
      expect(response.headers.getSetCookie()).toEqual([]);
    }
    expect(await browser.sessionId()).toBe(before);
    expect(await providers(browser)).toMatchObject({ confirmed: false, providers: ["google"] });
    expect(users()).toBe(2);
  });

  it("is asked for only by the session the app showed", async () => {
    const browser = new Browser();
    expect(outcome(await browser.request("/api/auth/google/start?confirm=1&session=x"))).toBe("signed-out");
    await browser.signInWithGoogle("g-sub");
    expect(outcome(await browser.request("/api/auth/google/start?confirm=1&session=x"))).toBe("session-changed");
  });
});

describe("sign-in from the iOS and Android apps", () => {
  const SECRET = "s".repeat(43);

  /** The link on the page that ends the browser's part. */
  async function appLink(response: Response): Promise<URLSearchParams> {
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toEqual([]);
    const address = /href="https:\/\/link\.blender\.example\/return\?([^"]*)"/.exec(await response.text());
    return new URLSearchParams(address?.[1]);
  }

  /** The browser's part of a sign-in, up to the page that returns to the app. */
  async function throughBrowser(provider: "google" | "apple", subject: string, secret = SECRET, answer?: string): Promise<URLSearchParams> {
    const browser = new Browser();
    const start = await browser.request(`/api/auth/${provider}/start?native=${await sha256Base64Url(secret)}`);
    const query = new URL(start.headers.get("location")!).searchParams;
    const [nonce, state] = [query.get("nonce")!, query.get("state")!];
    if (provider === "google") {
      nextGoogleToken = () => google.sign(idClaims("https://accounts.google.com", "google-client", subject, nonce));
      return appLink(await browser.request(`/api/auth/google/callback?state=${state}&${answer ?? "code=c"}`));
    }
    const id_token = await apple.sign(idClaims("https://appleid.apple.com", "apple-services-id", subject, nonce));
    return appLink(
      await browser.request("/api/auth/apple/callback", { method: "POST", body: new URLSearchParams({ state, id_token }), origin: "https://appleid.apple.com" }),
    );
  }

  /** A request as the app sends it: no cookie, no Origin, and the token when it has one. */
  async function app(path: string, method = "GET", token?: string, extra: { body?: unknown; shown?: string } = {}): Promise<{ status: number; body: Record<string, unknown> }> {
    const headers: Record<string, string> = {};
    if (token !== undefined) headers.authorization = `Bearer ${token}`;
    if (extra.shown !== undefined) headers[SESSION_HEADER] = extra.shown;
    const body = extra.body === undefined ? undefined : JSON.stringify(extra.body);
    const response = await new Browser().request(path, { method, headers, body, origin: null });
    expect(response.headers.getSetCookie()).toEqual([]);
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  }

  const redeem = async (code: string | null, link: string | null = null, token?: string, secret = SECRET): Promise<Record<string, unknown>> =>
    (await app("/api/auth/native", "POST", token, { body: { code, secret, link } })).body;

  const signIn = async (subject: string): Promise<{ token: string; id: string }> => {
    const token = (await redeem((await throughBrowser("google", subject)).get("code"))).token as string;
    return { token, id: (await app("/api/auth/session", "GET", token)).body.sessionId as string };
  };

  const count = (table: string): number => (db.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

  it("touches no account until the app redeems its code, and then gives it a session", async () => {
    const code = (await throughBrowser("google", "g-sub")).get("code");
    expect(count("users") + count("sessions")).toBe(0);
    const answer = await redeem(code);
    expect(answer).toMatchObject({ outcome: "signed-in" });
    expect((await app("/api/auth/session", "GET", answer.token as string)).body).toMatchObject({ signedIn: true, providers: ["google"] });
    expect(JSON.stringify(db.raw.prepare("SELECT * FROM sessions").all())).not.toContain(answer.token as string);
    expect(count("blender_native_sign_ins")).toBe(0);
  });

  it("keeps the email address until the app redeems its code, and then on the account", async () => {
    emailClaims = { email: "ana@example.com", email_verified: true };
    const code = (await throughBrowser("google", "g-sub")).get("code");
    expect(count("identities")).toBe(0);
    const { token } = await redeem(code);
    expect((await app("/api/auth/session", "GET", token as string)).body).toMatchObject({
      emails: [{ provider: "google", address: "ana@example.com", verified: true, relay: false }],
      contact: "google",
    });
  });

  it("reaches the account the website made", async () => {
    const browser = new Browser();
    await browser.signInWithApple("a-sub");
    const token = (await redeem((await throughBrowser("apple", "a-sub")).get("code"))).token as string;
    const { accountId } = (await (await browser.request("/api/auth/session")).json()) as { accountId: string };
    expect((await app("/api/auth/session", "GET", token)).body.accountId).toBe(accountId);
  });

  it("asks for a recent sign-in as the website does, and takes one from the same account only", async () => {
    const { token, id } = await signIn("g-sub");
    clock += 11 * 60_000;
    const signInAgain = async (subject: string): Promise<Record<string, unknown>> =>
      (await app("/api/auth/native", "POST", token, { body: { code: (await throughBrowser("google", subject)).get("code"), secret: SECRET, link: null, confirm: id } })).body;
    expect((await app("/api/account", "DELETE", token, { shown: id })).status).toBe(403);
    expect(await redeem((await throughBrowser("apple", "a-sub")).get("code"), id, token)).toEqual({ outcome: "confirm-first" });
    expect(await signInAgain("someone-else")).toEqual({ outcome: "confirm-other" });
    expect(count("identities")).toBe(1);
    const answer = await signInAgain("g-sub");
    expect(answer).toMatchObject({ outcome: "confirmed" });
    expect((await app("/api/auth/session", "GET", token)).body).toEqual({ signedIn: false });
    const renewed = answer.token as string;
    const { sessionId } = (await app("/api/auth/session", "GET", renewed)).body;
    expect((await app("/api/account", "DELETE", renewed, { shown: sessionId as string })).status).toBe(200);
  });

  it("refuses a code without its secret, and leaves it for the app that has it", async () => {
    const code = (await throughBrowser("google", "g-sub")).get("code");
    expect(await redeem(code, null, undefined, "x".repeat(43))).toEqual({ outcome: "expired" });
    expect(await redeem(code)).toMatchObject({ outcome: "signed-in" });
    expect(await redeem(code)).toEqual({ outcome: "expired" });
  });

  it("refuses a code that is too old", async () => {
    const code = (await throughBrowser("google", "g-sub")).get("code");
    clock += 16 * 60_000;
    expect(await redeem(code)).toEqual({ outcome: "expired" });
    expect(count("users")).toBe(0);
  });

  it("forgets an unfinished sign-in on a schedule, and keeps one still under way", async () => {
    const code = (await throughBrowser("google", "g-sub")).get("code");
    const at = vi.spyOn(Date, "now").mockImplementation(() => clock);
    clock += 14 * 60_000;
    await worker.scheduled(null, makeEnv());
    expect(count("blender_native_sign_ins")).toBe(1);
    clock += 2 * 60_000;
    await worker.scheduled(null, makeEnv({ AUTH_ENABLED: "false" }));
    expect(count("blender_native_sign_ins")).toBe(0);
    at.mockRestore();
    expect(await redeem(code)).toEqual({ outcome: "expired" });
  });

  it("links only to the session of the app that redeems the code", async () => {
    const mine = await signIn("g-mine");
    const other = await signIn("g-other");
    expect(await redeem((await throughBrowser("apple", "a-1")).get("code"), mine.id)).toEqual({ outcome: "signed-out" });
    expect(await redeem((await throughBrowser("apple", "a-1")).get("code"), mine.id, other.token)).toEqual({ outcome: "session-changed" });
    expect(await redeem((await throughBrowser("apple", "a-1")).get("code"), mine.id, mine.token)).toEqual({ outcome: "linked" });
    expect((await app("/api/auth/session", "GET", mine.token)).body.providers).toEqual(["apple", "google"]);
    expect(await redeem((await throughBrowser("apple", "a-1")).get("code"), other.id, other.token)).toEqual({ outcome: "identity-in-use" });
  });

  it("returns to the app, with no code, when the sign-in did not finish", async () => {
    const cancelled = await throughBrowser("google", "g", SECRET, "error=access_denied");
    expect(Object.fromEntries(cancelled)).toEqual({ outcome: "cancelled" });
    const challenge = await sha256Base64Url(SECRET);
    const off = new Browser(makeEnv({ AUTH_ENABLED: "false" }));
    expect((await appLink(await off.request(`/api/auth/google/start?native=${challenge}`))).get("outcome")).toBe("unavailable");
    const limited = new Browser(makeEnv({ AUTH_LIMITER: { limit: async () => ({ success: false }) } }));
    expect((await appLink(await limited.request(`/api/auth/google/start?native=${challenge}`))).get("outcome")).toBe("rate-limited");
    for (const env of [{ AUTH_ENABLED: "false" }, { DB: { prepare: () => { throw new Error("down"); }, batch: () => { throw new Error("down"); } } }]) {
      const browser = new Browser(makeEnv(env));
      browser.cookies.set("__Host-blender_oauth", "b".repeat(43));
      const wanted = "DB" in env ? "failed" : "unavailable";
      expect((await appLink(await browser.request("/api/auth/google/callback?state=n.x&code=c"))).get("outcome")).toBe(wanted);
      if ("DB" in env) {
        const form = { method: "POST", body: new URLSearchParams({ state: "n.x" }), origin: "https://appleid.apple.com" };
        expect((await appLink(await browser.request("/api/auth/apple/callback", form))).get("outcome")).toBe(wanted);
      }
    }
    // Another browser: no cookie names the sign-in, but its state still says an app started it.
    expect((await appLink(await new Browser().request("/api/auth/google/callback?state=n.x&code=c"))).get("outcome")).toBe("expired");
  });

  it("is refused by itself while only the website's sign-in is on", async () => {
    const browser = new Browser(makeEnv({ NATIVE_AUTH_ENABLED: "false" }));
    const start = await browser.request(`/api/auth/google/start?native=${await sha256Base64Url(SECRET)}`);
    expect((await appLink(start)).get("outcome")).toBe("unavailable");
    expect((await browser.request("/api/auth/native", { method: "POST", body: "{}" })).status).toBe(503);
    expect(count("oauth_transactions") + count("blender_native_sign_ins")).toBe(0);
    expect(outcome(await browser.signInWithGoogle("g-web"))).toBe("signed-in");
  });

  it("manages the account with the token, still naming the session shown", async () => {
    const { token, id } = await signIn("g-sub");
    expect((await app("/api/account", "DELETE", token)).status).toBe(409);
    expect((await app("/api/account", "DELETE", "t".repeat(43), { shown: id })).status).toBe(401);
    await throughBrowser("google", "g-sub", "u".repeat(43));
    expect((await app("/api/account", "DELETE", token, { shown: id })).body).toEqual({ deleted: true });
    expect(count("users") + count("blender_native_sign_ins")).toBe(0);
  });

  it("never falls back to the cookie when there is an Authorization header", async () => {
    const browser = new Browser();
    await browser.signInWithGoogle("g-sub");
    for (const authorization of ["Basic abc", "Bearer wrong", "Bearer"]) {
      expect(await (await browser.request("/api/auth/session", { headers: { authorization } })).json()).toEqual({ signedIn: false });
      const write = await browser.request("/api/account", { method: "DELETE", origin: "https://evil.example", headers: { authorization } });
      expect(write.status).toBe(401);
    }
  });
});

describe("sync", () => {
  const syncEnv = (overrides: Partial<Env> = {}): Env => makeEnv({ SYNC_ENABLED: "true", ...overrides });
  const gasChange = (id: string, hlc: string, body: string | null = '{"v":1}') => ({ kind: "gas", id, hlc, deleted: body === null, body });

  async function signedIn(subject = "g-sub", env = syncEnv()): Promise<Browser> {
    const browser = new Browser(env);
    await browser.signInWithGoogle(subject);
    return browser;
  }
  async function accountId(browser: Browser): Promise<string> {
    return ((await (await browser.request("/api/auth/session")).json()) as { accountId: string }).accountId;
  }
  async function call(browser: Browser, body: unknown, account?: string): Promise<Response> {
    return browser.request("/api/sync", { method: "POST", body: JSON.stringify(body), headers: { [ACCOUNT_HEADER]: account ?? (await accountId(browser)) } });
  }
  async function sync(browser: Browser, changes: unknown[], deviceId = "d1", cursor = 0): Promise<SyncPage> {
    const response = await call(browser, { deviceId, cursor, changes });
    expect(response.status).toBe(200);
    return (await response.json()) as SyncPage;
  }
  const stored = () => db.raw.prepare("SELECT record_id AS id, hlc, deleted FROM blender_versions ORDER BY seq").all();

  it("is off unless both switches are on", async () => {
    for (const env of [makeEnv(), makeEnv({ SYNC_ENABLED: "false" }), syncEnv({ AUTH_ENABLED: "false" })]) {
      const browser = new Browser(env);
      expect((await browser.request("/api/sync", { method: "POST", body: "{}" })).status).toBe(503);
      expect(await (await browser.request("/api/health")).json()).toMatchObject({ sync: false });
    }
    expect(await (await new Browser(syncEnv()).request("/api/health")).json()).toMatchObject({ accounts: true, sync: true });
  });

  it("needs a session, the app's own origin, and the account the call names", async () => {
    expect((await new Browser(syncEnv()).request("/api/sync", { method: "POST", body: "{}" })).status).toBe(401);
    const browser = await signedIn();
    expect((await browser.request("/api/sync", { method: "POST", body: "{}", origin: "https://evil.example" })).status).toBe(403);
    for (const account of ["", "another"]) {
      const response = await call(browser, { deviceId: "d1", cursor: 0, changes: [gasChange("g", "1")] }, account);
      expect([response.status, await response.json()]).toEqual([409, { error: "account-changed" }]);
    }
    expect(stored()).toEqual([]);
  });

  it("takes a bearer token without an origin, as the iOS and Android apps send it", async () => {
    const browser = await signedIn();
    const token = [...browser.cookies].find(([name]) => name.endsWith("session"))![1];
    const request = (authorization: string, account: string) =>
      new Browser(syncEnv()).request("/api/sync", {
        method: "POST",
        origin: null,
        headers: { authorization, [ACCOUNT_HEADER]: account },
        body: JSON.stringify({ deviceId: "phone", cursor: 0, changes: [gasChange("g", "1")] }),
      });
    expect((await request(`Bearer ${token}`, await accountId(browser))).status).toBe(200);
    expect((await request("Bearer wrong", await accountId(browser))).status).toBe(401);
  });

  it("limits each account, and says so", async () => {
    const keys: string[] = [];
    const limiter = { limit: async ({ key }: { key: string }) => (keys.push(key), { success: keys.length < 2 }) };
    const browser = await signedIn("g-sub", syncEnv({ SYNC_LIMITER: limiter }));
    await sync(browser, []);
    expect((await call(browser, { deviceId: "d1", cursor: 0 })).status).toBe(429);
    expect(keys[0]).toBe(`sync:${await accountId(browser)}`);
  });

  it("gives one device's versions to another exactly as sent, and not back to the sender", async () => {
    const body = '{"v":1,"value":{"o2":32.10}}';
    const [phone, laptop] = [await signedIn(), await signedIn()];
    expect(await sync(phone, [gasChange("g", "0001", body)], "phone")).toMatchObject({ accepted: 1, changes: [] });
    const pulled = await sync(laptop, [], "laptop");
    expect(pulled.changes).toEqual([{ seq: 1, kind: "gas", id: "g", hlc: "0001", deviceId: "phone", deleted: false, body }]);
    expect((await sync(laptop, [], "laptop", pulled.cursor)).changes).toEqual([]);
  });

  describe("once the account is full", () => {
    const usage = () => db.raw.prepare("SELECT user_id AS id, bytes FROM blender_usage").all() as { id: string; bytes: number }[];
    const counted = () =>
      (db.raw.prepare("SELECT SUM(100 + LENGTH(CAST(record_id || hlc || device_id || COALESCE(body, '') AS BLOB))) AS bytes FROM blender_versions").get() as { bytes: number | null }).bytes ?? 0;
    const big = (id: string, hlc: string) => gasChange(id, hlc, JSON.stringify({ v: "é".repeat(200) }));

    it("stores nothing more but deletions, which make room again", async () => {
      storageLimit = 1_200;
      const browser = await signedIn();
      await sync(browser, [big("a", "1"), big("b", "2")]);
      expect(usage()[0].bytes).toBe(counted());
      const before = stored();
      const refused = await call(browser, { deviceId: "d1", cursor: 0, changes: [big("c", "3")], shared: [{ name: "name", value: "Jo", changedAt: 1 }] });
      expect([refused.status, await refused.json()]).toEqual([507, { error: "storage-full" }]);
      expect(stored()).toEqual(before);
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM account_settings").get()).toEqual({ n: 0 });
      // A retry of what is stored, a look, and a shared setting still go.
      await sync(browser, [big("a", "1")]);
      expect((await call(browser, { deviceId: "d1", cursor: 0, changes: [], shared: [{ name: "name", value: "Jo", changedAt: 1 }] })).status).toBe(200);
      await sync(browser, [gasChange("a", "4", null)]);
      await sync(browser, [big("c", "3")]);
      expect(usage()[0].bytes).toBe(counted());
    });

    it("takes deletions a little past the limit, not without end", async () => {
      storageLimit = 0;
      const browser = await signedIn();
      await sync(browser, [gasChange("a", "1", null)]);
      storageLimit = -250_000;
      expect((await call(browser, { deviceId: "d1", cursor: 0, changes: [gasChange("b", "2", null)] })).status).toBe(507);
    });

    it("counts each account alone, and forgets the count with the account", async () => {
      storageLimit = 700;
      const [one, other] = [await signedIn("one"), await signedIn("other")];
      await sync(one, [big("a", "1")]);
      await sync(other, [big("a", "1")]);
      expect(usage()).toHaveLength(2);
      db.raw.prepare("DELETE FROM users WHERE id = ?").run(await accountId(one));
      expect(usage()).toEqual([{ id: await accountId(other), bytes: counted() }]);
    });
  });

  describe("of the settings every Barefoot app shares", () => {
    const shared = async (browser: Browser, changes?: unknown): Promise<Response> => call(browser, { deviceId: "d1", cursor: 0, shared: changes });
    const settings = async (browser: Browser, changes?: unknown): Promise<unknown> => ((await (await shared(browser, changes)).json()) as SyncPage).shared;

    it("keeps the newest change of each, answers with what is stored, and takes no time from the future", async () => {
      const [phone, laptop] = [await signedIn(), await signedIn()];
      expect(await settings(phone, [{ name: "units.pressure", value: "bar", changedAt: 0 }, { name: "name", value: "Ana", changedAt: 20 }])).toEqual([
        { name: "name", value: "Ana", changedAt: 20 },
        { name: "units.pressure", value: "bar", changedAt: 0 },
      ]);
      // As old, older, and newer.
      expect(await settings(laptop, [{ name: "units.pressure", value: "psi", changedAt: 0 }, { name: "name", value: "Bo", changedAt: 19 }])).toEqual(await settings(phone));
      expect(await settings(laptop, [{ name: "name", value: null, changedAt: clock + 9e9 }])).toContainEqual({ name: "name", value: null, changedAt: clock });
      expect(await settings(await signedIn("someone-else"))).toEqual([]);
    });

    it("refuses a name or value outside the agreed ones, and stores nothing of that call", async () => {
      const browser = await signedIn();
      const good = { name: "theme", value: "dark", changedAt: 1 };
      for (const bad of [
        { ...good, name: "email.provider", value: "google" },
        { ...good, name: "toString" },
        { ...good, value: "neon" },
        { ...good, value: 1 },
        { ...good, changedAt: -1 },
        { ...good, name: "name", value: "a".repeat(81) },
        { ...good, name: "name", value: " Ana" },
      ]) {
        expect((await shared(browser, [good, bad])).status).toBe(400);
      }
      expect(await settings(browser)).toEqual([]);
    });

    it("passes on what only another app knows", async () => {
      const browser = await signedIn();
      db.raw.prepare("INSERT INTO account_settings (user_id, name, value, changed_at, app) VALUES (?, 'units.new', '{\"a\":1}', 5, 'planner')").run(await accountId(browser));
      expect(await settings(browser)).toEqual([{ name: "units.new", value: { a: 1 }, changedAt: 5 }]);
    });
  });

  it("keeps each account's records apart", async () => {
    await sync(await signedIn("them"), [gasChange("secret", "1")]);
    expect((await sync(await signedIn("me"), [])).changes).toEqual([]);
  });

  it("stores a retried push once, and decides between no versions", async () => {
    const browser = await signedIn();
    const changes = [gasChange("g", "0002"), gasChange("g", "0001"), gasChange("h", "0003", null)];
    await sync(browser, changes);
    await sync(browser, changes);
    expect(stored()).toEqual([
      { id: "h", hlc: "0003", deleted: 1 },
      { id: "g", hlc: "0002", deleted: 0 },
      { id: "g", hlc: "0001", deleted: 0 },
    ]);
  });

  it("refuses a stamp used again with other content, and stores nothing of that push", async () => {
    const browser = await signedIn();
    await sync(browser, [gasChange("g", "0001", '"first"')]);
    for (const changes of [
      [gasChange("fine", "0002"), gasChange("g", "0001", '"second"')],
      [gasChange("x", "0002", '"a"'), gasChange("x", "0002", '"b"')],
    ]) {
      const response = await call(browser, { deviceId: "d1", cursor: 0, changes });
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: "conflicting-version", conflicts: [{ kind: "gas", id: changes[1].id, hlc: changes[1].hlc }] });
    }
    expect(stored()).toHaveLength(1);
  });

  it("rolls back the whole push when a racing write took a key first", async () => {
    const browser = await signedIn();
    const userId = await accountId(browser);
    const original = db.batch.bind(db);
    (db as { batch: typeof db.batch }).batch = async (statements) => {
      db.raw.prepare("INSERT INTO blender_versions (user_id, kind, record_id, hlc, device_id, deleted, body, received_at) VALUES (?, 'gas', 'g', '0001', 'd1', 0, '\"other\"', 0)").run(userId);
      (db as { batch: typeof db.batch }).batch = original;
      return original(statements);
    };
    const response = await call(browser, { deviceId: "d1", cursor: 0, changes: [gasChange("fine", "0001"), gasChange("g", "0001", '"mine"')] });
    expect(response.status).toBe(409);
    expect(stored()).toEqual([{ id: "g", hlc: "0001", deleted: 0 }]);
  });

  it("removes what it holds of a deleted record, and stores no later version of it", async () => {
    const browser = await signedIn();
    await sync(browser, [gasChange("g", "0001"), gasChange("stays", "0001"), { ...gasChange("g", "0001"), kind: "blend" }]);
    await sync(browser, [gasChange("g", "0002", null), gasChange("g", "0003")]);
    // A device that had not heard of it: taken as sent, not stored, and told.
    const late = await sync(browser, [gasChange("g", "0009")], "d2", 3);
    expect(late).toMatchObject({ accepted: 1, changes: [{ id: "g", deleted: true, body: null }] });
    expect(db.raw.prepare("SELECT kind, record_id AS id, deleted FROM blender_versions ORDER BY seq").all()).toEqual([
      { kind: "gas", id: "stays", deleted: 0 },
      { kind: "blend", id: "g", deleted: 0 },
      { kind: "gas", id: "g", deleted: 1 },
    ]);
  });

  it("pages a long pull", async () => {
    const browser = await signedIn();
    await sync(browser, Array.from({ length: 150 }, (_, i) => gasChange(`g${i}`, "1")), "writer");
    const first = await sync(browser, [], "reader");
    expect([first.more, first.changes.length]).toEqual([true, 100]);
    const second = await sync(browser, [], "reader", first.cursor);
    expect([second.more, second.changes.length]).toEqual([false, 50]);
  });

  it("gives two phones that share a device ID each other's changes", async () => {
    const browser = await signedIn();
    await sync(browser, [gasChange("one", "1")], "same");
    expect((await sync(browser, [gasChange("two", "2")], "same")).changes.map(({ id }) => id)).toEqual(["one"]);
  });

  it.each([
    [{ deviceId: "", cursor: 0 }, "invalid-device"],
    [{ deviceId: "d", cursor: -1 }, "invalid-cursor"],
    [{ deviceId: "d", cursor: 0, changes: [null] }, "invalid-change"],
    [{ deviceId: "d", cursor: 0, changes: Array.from({ length: 201 }, (_, i) => ({ kind: "gas", id: `g${i}`, hlc: "1", deleted: false, body: "" })) }, "too-many-changes"],
    [{ deviceId: "d", cursor: 0, pad: "x".repeat(1_100_000) }, "invalid-body"],
  ])("refuses a malformed request (%#)", async (body, code) => {
    const response = await call(await signedIn(), body);
    expect([response.status, await response.json()]).toEqual([400, { error: code }]);
  });

  it.each([
    ["an unknown kind", { ...gasChange("x", "1"), kind: "runRecord" }, "invalid"],
    ["a deletion with a body", { ...gasChange("x", "1"), deleted: true }, "invalid"],
    ["a deletion of a setting", { ...gasChange("x", "1", null), kind: "setting" }, "invalid"],
    ["a body too large in bytes though not in characters", gasChange("x", "1", "\u20ac".repeat(MAX_BODY_BYTES / 2)), "too-large"],
  ])("names the one entry it cannot store: %s", async (_name, entry, reason) => {
    const response = await call(await signedIn(), { deviceId: "d", cursor: 0, changes: [gasChange("fine", "1"), entry] });
    expect([response.status, await response.json()]).toEqual([422, { error: "entry-refused", entry: { kind: entry.kind, id: "x", hlc: "1" }, reason }]);
    expect(stored()).toEqual([]);
  });

  it("loses everything synced when the account is deleted, and answers signed-out after", async () => {
    const browser = await signedIn();
    const account = await accountId(browser);
    await sync(browser, [gasChange("g", "1")]);
    expect((await browser.write("/api/account", "DELETE")).status).toBe(200);
    expect(stored()).toEqual([]);
    expect((await call(browser, { deviceId: "d1", cursor: 0 }, account)).status).toBe(401);
  });
});

describe("the address that opens the apps", () => {
  const LINK = "https://link.blender.example";
  const KEY = "ab:".repeat(31) + "cd";
  const get = (address: string, env: Partial<Env> = {}): Promise<Response> =>
    handle(new Request(address), makeEnv({ APPLE_APP_ID: "TEAM.app", ANDROID_SIGNERS: KEY, ...env }), { now: () => clock, fetch: fakeFetch });

  it("names the owner's app to each system, for the return address only", async () => {
    const ios = await get(`${LINK}/.well-known/apple-app-site-association`);
    expect(ios.headers.get("content-type")).toContain("application/json");
    expect(await ios.json()).toEqual({ applinks: { details: [{ appIDs: ["TEAM.app"], components: [{ "/": "/return" }] }] }, webcredentials: { apps: ["TEAM.app"] } });
    const [statement] = (await (await get(`${LINK}/.well-known/assetlinks.json`)).json()) as { relation: string[]; target: Record<string, unknown> }[];
    expect(statement.relation).toEqual(["delegate_permission/common.handle_all_urls"]);
    expect(statement.target).toMatchObject({ package_name: "com.trimixblender.barefootblender", sha256_cert_fingerprints: [KEY.toUpperCase()] });
  });

  it("names no Android app until a real fingerprint is set", async () => {
    for (const ANDROID_SIGNERS of [undefined, "", "TODO", KEY.slice(3)]) {
      expect((await get(`${LINK}/.well-known/assetlinks.json`, { ANDROID_SIGNERS })).status).toBe(404);
    }
    const both = (await (await get(`${LINK}/.well-known/assetlinks.json`, { ANDROID_SIGNERS: `TODO, ${KEY}` })).json()) as { target: { sha256_cert_fingerprints: string[] } }[];
    expect(both[0].target.sha256_cert_fingerprints).toEqual([KEY.toUpperCase()]);
  });

  it("shows nothing from the address when the app did not open, and serves no account there", async () => {
    const page = await get(`${LINK}/return?code=SECRETCODE`);
    expect(page.status).toBe(200);
    expect(await page.text()).not.toMatch(/SECRETCODE|href/);
    for (const path of ["/", "/api/health", "/api/auth/google/start", "/return/x"]) expect((await get(`${LINK}${path}`)).status).toBe(404);
  });

  it("leaves the website's own address alone", async () => {
    for (const path of ["/return", "/.well-known/assetlinks.json"]) expect(await (await get(`${ORIGIN}${path}`)).text()).toBe("asset");
  });

  it("is the same address in the Worker, the app, and both native projects", () => {
    const read = (path: string): string => readFileSync(join(import.meta.dirname, "..", path), "utf8");
    const value = (name: string): string | undefined => new RegExp(`"${name}": "([^"]*)"`).exec(read("wrangler.jsonc"))?.[1];
    const origin = value("LINK_ORIGIN")!;
    const { host } = new URL(origin);
    expect(host).not.toBe(new URL(value("APP_ORIGIN")!).host);
    expect(read("src/auth/native.ts")).toContain(`"${origin}/return?"`);
    for (const service of ["applinks", "webcredentials"]) expect(read("ios/App/App/App.entitlements")).toContain(`<string>${service}:${host}</string>`);
    expect(read("android/app/src/main/AndroidManifest.xml")).toContain(`<data android:scheme="https" android:host="${host}" android:path="/return" />`);
    const project = read("ios/App/App.xcodeproj/project.pbxproj");
    const setting = (name: string): string | undefined => new RegExp(`\\b${name} = (.*);`).exec(project)?.[1];
    expect(value("APPLE_APP_ID")).toBe(`${setting("DEVELOPMENT_TEAM")}.${setting("PRODUCT_BUNDLE_IDENTIFIER")}`);
    // Any app can claim a scheme of its own naming, so the sign-in must never go back to using one.
    expect(read("ios/App/App/Info.plist")).not.toContain("CFBundleURLSchemes");
    expect(read("android/app/src/main/AndroidManifest.xml").match(/android:scheme="[^"]*"/g)).toEqual(['android:scheme="https"']);
    // A placeholder must be empty, never something that looks filled in.
    expect(value("ANDROID_SIGNERS")).toMatch(/^$|^[0-9A-F]{2}(:[0-9A-F]{2}){31}(, *[0-9A-F]{2}(:[0-9A-F]{2}){31})*$/);
  });
});

describe("the email address", () => {
  type Emails = { emails: { provider: string; address: string; relay: boolean }[]; contact: string | null; emailChoice: unknown };
  const emailsOf = async (browser: Browser): Promise<Emails> => (await (await browser.request("/api/auth/session")).json()) as Emails;
  const post = async (browser: Browser, path: string, body: unknown, shown?: string): Promise<Response> =>
    browser.request(path, { method: "POST", body: JSON.stringify(body), headers: { [SESSION_HEADER]: shown ?? (await browser.sessionId()) } });

  it("comes with a sign-in, changes with a later one, and stays when a later one brings none", async () => {
    const browser = new Browser();
    await browser.signInWithGoogle("g-sub");
    expect(await emailsOf(browser)).toMatchObject({ emails: [], contact: null });
    for (const [claims, address] of [
      [{ email: "old@example.com", email_verified: true }, "old@example.com"],
      [{ email: "new@example.com", email_verified: "true" }, "new@example.com"],
      [{}, "new@example.com"],
      [{ email: "not an address" }, "new@example.com"],
    ] as const) {
      emailClaims = claims;
      await browser.signInWithGoogle("g-sub");
      expect((await emailsOf(browser)).emails).toMatchObject([{ provider: "google", address, verified: true }]);
    }
  });

  it("never joins two accounts", async () => {
    emailClaims = { email: "ana@example.com", email_verified: true };
    await new Browser().signInWithGoogle("g-sub");
    await new Browser().signInWithApple("a-sub");
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 2 });
  });

  it("is the first sign-in's, until another is picked, and goes with its sign-in method", async () => {
    const browser = new Browser();
    emailClaims = { email: "ana@example.com", email_verified: true };
    await browser.signInWithGoogle("g-sub");
    expect((await post(browser, "/api/account/contact", { provider: "apple" })).status).toBe(400);
    clock += 1000;
    emailClaims = { email: "x1@privaterelay.appleid.com", email_verified: "true", is_private_email: "true" };
    await browser.signInWithApple("a-sub", true);
    expect(await emailsOf(browser)).toMatchObject({ emails: [{ relay: false }, { provider: "apple", relay: true }], contact: "google" });
    expect((await post(browser, "/api/account/contact", { provider: "apple" }, "another")).status).toBe(409);
    expect(await (await post(browser, "/api/account/contact", { provider: "apple" })).json()).toMatchObject({ contact: "apple" });
    expect((await browser.write("/api/account/identities/apple", "DELETE")).status).toBe(200);
    expect(await emailsOf(browser)).toMatchObject({ emails: [{ provider: "google" }], contact: "google" });
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM account_settings").get()).toEqual({ n: 0 });
    // The last method stays, and what was picked with it.
    await post(browser, "/api/account/contact", { provider: "google" });
    expect((await browser.write("/api/account/identities/google", "DELETE")).status).toBe(409);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM account_settings").get()).toEqual({ n: 1 });
  });

  it("has a choice about being emailed, which the default never overrides", async () => {
    const browser = new Browser();
    await browser.signInWithGoogle("g-sub");
    expect((await emailsOf(browser)).emailChoice).toBeNull();
    const choose = async (wanted: boolean, chosen: boolean): Promise<unknown> =>
      ((await (await post(browser, "/api/account/email-choice", { wanted, chosen, wording: "blender-1" })).json()) as Emails).emailChoice;
    expect(await choose(true, false)).toEqual({ wanted: true, chosen: false });
    expect(await choose(false, true)).toEqual({ wanted: false, chosen: true });
    expect(await choose(true, false)).toEqual({ wanted: false, chosen: true });
    expect(db.raw.prepare("SELECT wanted, chosen, created_at, app, wording FROM email_choices ORDER BY seq").all()).toEqual([
      { wanted: 1, chosen: 0, created_at: clock, app: "blender", wording: "blender-1" },
      { wanted: 0, chosen: 1, created_at: clock, app: "blender", wording: "blender-1" },
    ]);
    for (const body of [null, {}, { wanted: 1, chosen: true, wording: "1" }, { wanted: true, chosen: true, wording: "" }]) {
      expect((await post(browser, "/api/account/email-choice", body)).status).toBe(400);
    }
  });
});

describe("the shared database", () => {
  it("never names another app's sync table, and creates only its own", () => {
    const read = (dir: string, wanted: (name: string) => boolean): string =>
      readdirSync(dir).filter(wanted).map((name) => readFileSync(join(dir, name), "utf8")).join("\n");
    const source = read(import.meta.dirname, (name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
    expect(source).toContain("blender_versions");
    expect(source).not.toMatch(/record_versions|planner_versions/);
    const statements = read(join(import.meta.dirname, "..", "migrations"), (name) => name.endsWith(".sql")).replace(/^--.*$/gm, "");
    expect(statements.match(/CREATE TABLE \w+/g)).toEqual(["CREATE TABLE blender_versions", "CREATE TABLE blender_native_sign_ins", "CREATE TABLE blender_usage"]);
    expect(statements.match(/ALTER TABLE (?!blender_)|DROP/gi)).toBeNull();
  });
});
