/**
 * A small client for the Worker's account endpoints (docs/backend.md). In the iOS and Android apps
 * native.ts supplies the requests. In a browser every request is
 * same-origin, carries the browser's own cookies and nothing else, and is never cached. The browser
 * adds the Origin header the Worker checks on every write. Nothing here sends a record: sync is a
 * separate client.
 *
 * Sign-in itself is not a request here: it is a full-page navigation to `startUrl`, and the
 * provider sends the browser back to `/?account=<outcome>` (see accountReturn.ts).
 */
import { PROVIDERS, isProvider, type AccountEmail, type AccountEmails, type AccountFailure, type AccountResult, type AccountSession, type EmailChoice, type Health, type Provider, type SessionState } from "./types";

/**
 * The header every account write carries: the session the app showed when the person chose the
 * action. The Worker refuses the write with 409 `session-changed` when the cookie now carries
 * another session (worker/auth.ts, SESSION_HEADER).
 */
export const SESSION_HEADER = "x-blender-session";

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface AccountClientOptions {
  /** The fetch to use; the browser's own by default. Tests pass a stand-in. */
  readonly fetch?: FetchLike;
  /** Where the API answers. `/api` on the app's own origin. */
  readonly base?: string;
  /** A request that has not answered in full, its body included, by then counts as offline. */
  readonly timeoutMs?: number;
}

/**
 * Every write takes `shown`: the session ID of the account the screen showed when the person chose
 * the action. It is never the Worker's to guess which account was meant.
 */
export interface AccountClient {
  /** Accounts are on only when the Worker answers that they are switched on, and off only when it answers they are off. */
  health(): Promise<Health>;
  session(): Promise<AccountResult<SessionState>>;
  signOut(shown: string): Promise<AccountResult<null>>;
  sessions(): Promise<AccountResult<readonly AccountSession[]>>;
  endSession(id: string, shown: string): Promise<AccountResult<null>>;
  /** Unlinks a provider; the value is the providers still linked. */
  unlink(provider: Provider, shown: string): Promise<AccountResult<readonly Provider[]>>;
  /** `wording` names the text the choice was shown with. */
  chooseEmail(choice: EmailChoice, wording: string, shown: string): Promise<AccountResult<AccountEmails>>;
  /** Picks whose address is used for contact. */
  chooseContact(provider: Provider, shown: string): Promise<AccountResult<AccountEmails>>;
  deleteAccount(shown: string): Promise<AccountResult<null>>;
}

const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * The address that starts a sign-in with `provider`, or, with `linkTo`, links it to the account the
 * screen showed. `linkTo` is that account's session ID: a navigation cannot carry a header, so the
 * address names it, and the Worker starts no link when the cookie now carries another session. The
 * ID signs nobody in: the token does, and only the cookie holds that.
 */
export function startUrl(provider: Provider, linkTo?: string, base = "/api"): string {
  return `${base}/auth/${provider}/start${linkTo === undefined ? "" : `?${new URLSearchParams({ link: "1", session: linkTo }).toString()}`}`;
}

/** The address that has the person sign in again to the account whose session the screen showed, and to no other. */
export function confirmUrl(provider: Provider, sessionId: string): string {
  return `/api/auth/${provider}/start?${new URLSearchParams({ confirm: "1", session: sessionId }).toString()}`;
}

/**
 * Whether a session list was read under the session `sessionId`. The account is read in two
 * requests, and another tab can replace the shared cookie between them: then the list marks another
 * session, perhaps another account's, as the current one, and the two answers must not be combined.
 */
export function listIsFor(sessions: readonly AccountSession[], sessionId: string): boolean {
  const current = sessions.filter((session) => session.current);
  return current.length === 1 && current[0]?.id === sessionId;
}

function failureOf(status: number, code: unknown): AccountFailure {
  if (status === 503) return "unavailable";
  if (status === 401) return "signed-out";
  if (status === 409 && code === "last-identity") return "last-identity";
  if (status === 409 && code === "session-changed") return "session-changed";
  if (status === 404) return "not-found";
  if (status === 403) return code === "confirm-first" ? "confirm-first" : "refused";
  if (status === 429) return "rate-limited";
  return "server";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The furthest a JavaScript Date reaches from the epoch, either way. Formatting a time past it throws. */
const MAX_DATE_MS = 8.64e15;

function isTime(value: unknown): value is number {
  return typeof value === "number" && Math.abs(value) <= MAX_DATE_MS;
}

function providersFrom(value: unknown): readonly Provider[] | undefined {
  if (!Array.isArray(value) || !value.every(isProvider)) return undefined;
  return value;
}

function emailFrom(value: unknown): AccountEmail | undefined {
  if (!isRecord(value) || !isProvider(value.provider) || typeof value.address !== "string") return undefined;
  return { provider: value.provider, address: value.address, relay: value.relay === true };
}

function emailsFrom(body: unknown): AccountEmails | undefined {
  if (!isRecord(body) || !Array.isArray(body.emails)) return undefined;
  const emails = body.emails.map(emailFrom);
  if (!emails.every((email) => email !== undefined)) return undefined;
  const { contact, emailChoice } = body;
  return { emails, contact: isProvider(contact) ? contact : null, wantsEmail: isRecord(emailChoice) ? emailChoice.wanted === true : null };
}

function sessionStateFrom(body: unknown): SessionState | undefined {
  if (!isRecord(body)) return undefined;
  if (body.signedIn === false) return { signedIn: false };
  if (body.signedIn !== true || typeof body.sessionId !== "string" || body.sessionId === "" || typeof body.accountId !== "string" || body.accountId === "") return undefined;
  const providers = providersFrom(body.providers);
  // A server that does not say asks for no confirmation.
  const confirmed = body.confirmed !== false;
  return providers === undefined ? undefined : { signedIn: true, sessionId: body.sessionId, accountId: body.accountId, confirmed, providers, email: emailsFrom(body) };
}

function sessionFrom(value: unknown): AccountSession | undefined {
  if (!isRecord(value)) return undefined;
  const { id, client, createdAt, lastSeenAt, expiresAt, current } = value;
  if (typeof id !== "string" || id === "" || typeof client !== "string" || typeof current !== "boolean") return undefined;
  if (!isTime(createdAt) || !isTime(lastSeenAt) || !isTime(expiresAt)) return undefined;
  return { id, client, createdAt, lastSeenAt, expiresAt, current };
}

function sessionsFrom(body: unknown): readonly AccountSession[] | undefined {
  if (!isRecord(body) || !Array.isArray(body.sessions)) return undefined;
  const sessions = body.sessions.map(sessionFrom);
  return sessions.every((session) => session !== undefined) ? (sessions) : undefined;
}

function namesFrom(value: unknown): Readonly<Record<Provider, string>> {
  const given = isRecord(value) ? value : {};
  return Object.fromEntries(PROVIDERS.map((provider) => [provider, typeof given[provider] === "string" ? given[provider] : provider])) as Record<Provider, string>;
}

export function createAccountClient(options: AccountClientOptions = {}): AccountClient {
  // Called through a wrapper: the browser's fetch refuses to run detached from the window.
  const fetchImpl: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  const base = options.base ?? "/api";
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  /** One request: its status and its JSON body, or offline when it did not answer in full in time. */
  async function call(method: "GET" | "POST" | "DELETE", path: string, shown?: string, sent?: unknown): Promise<{ readonly status: number; readonly body: unknown } | "offline"> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`${base}${path}`, {
        method,
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: {
          accept: "application/json",
          ...(shown === undefined ? {} : { [SESSION_HEADER]: shown }),
          ...(sent === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(sent === undefined ? {} : { body: JSON.stringify(sent) }),
        signal: controller.signal,
      });
      let body: unknown = undefined;
      const type = response.headers.get("content-type") ?? "";
      if (type.toLowerCase().startsWith("application/json")) {
        try {
          body = await response.json();
        } catch {
          // The timeout covers the body too: headers that came in time do not make an answer.
          if (controller.signal.aborted) return "offline";
          body = undefined;
        }
      }
      return { status: response.status, body };
    } catch {
      return "offline";
    } finally {
      clearTimeout(timer);
    }
  }

  async function request<T>(method: "GET" | "POST" | "DELETE", path: string, read: (body: unknown) => T | undefined, shown?: string, sent?: unknown): Promise<AccountResult<T>> {
    const answer = await call(method, path, shown, sent);
    if (answer === "offline") return { ok: false, failure: "offline" };
    if (answer.status !== 200) return { ok: false, failure: failureOf(answer.status, isRecord(answer.body) ? answer.body.error : undefined) };
    const value = read(answer.body);
    return value === undefined ? { ok: false, failure: "server" } : { ok: true, value };
  }

  return {
    async health() {
      const answer = await call("GET", "/health");
      if (answer === "offline" || answer.status !== 200 || !isRecord(answer.body) || answer.body.ok !== true) return { accounts: "no-answer", sync: false, names: namesFrom(undefined) };
      const names = namesFrom(answer.body.names);
      if (answer.body.accounts === true) return { accounts: "on", sync: answer.body.sync === true, names };
      return { accounts: answer.body.accounts === false ? "off" : "no-answer", sync: false, names };
    },
    session: () => request("GET", "/auth/session", sessionStateFrom),
    signOut: (shown) => request("POST", "/auth/signout", (body) => (isRecord(body) && body.signedIn === false ? null : undefined), shown),
    sessions: () => request("GET", "/account/sessions", sessionsFrom),
    endSession: (id, shown) => request("DELETE", `/account/sessions/${encodeURIComponent(id)}`, (body) => (isRecord(body) && body.revoked === true ? null : undefined), shown),
    unlink: (provider, shown) => request("DELETE", `/account/identities/${provider}`, (body) => (isRecord(body) ? providersFrom(body.providers) : undefined), shown),
    chooseEmail: ({ wanted, chosen }, wording, shown) => request("POST", "/account/email-choice", emailsFrom, shown, { wanted, chosen, wording }),
    chooseContact: (provider, shown) => request("POST", "/account/contact", emailsFrom, shown, { provider }),
    deleteAccount: (shown) => request("DELETE", "/account", (body) => (isRecord(body) && body.deleted === true ? null : undefined), shown),
  };
}
