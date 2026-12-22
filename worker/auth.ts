/**
 * Sign-in, account linking, sessions, and account deletion.
 *
 * GET    /api/auth/:provider/start          redirect to the provider (?link=1&session=ID links to that account)
 * GET    /api/auth/google/callback          Google returns here with a code
 * POST   /api/auth/apple/callback           Apple posts its ID token here
 * GET    /api/auth/session                  who is signed in, and with which providers
 * POST   /api/auth/signout                  end this session
 * GET    /api/account/sessions              this account's sessions
 * DELETE /api/account/sessions/:id          end one session
 * DELETE /api/account/identities/:provider  unlink a provider, if another stays linked
 * DELETE /api/account                       delete the Barefoot account, for all three apps, and everything synced to it
 *
 * Every write that ends or changes a session or the account names the session it was meant for in
 * the SESSION_HEADER header: the session the app showed when the person chose the action. If the
 * cookie now carries another session (another tab signed in to another account), the write is
 * refused with 409 `session-changed` and nothing changes.
 *
 * A link names its session too, in the `session` query parameter, because a navigation carries no
 * header. The session ID is not the session token: it signs nobody in (sessions.ts), so an address
 * may hold it.
 *
 * The start and the callbacks are full-page navigations, so they never answer with JSON. One that
 * cannot go on sends the browser back to the app with an outcome, also while sign-in is off and when
 * something fails unexpectedly: `failed` when nothing was changed, and `uncertain` when the failure
 * came after the provider had answered, while the sign-in or link was being stored.
 *
 * No response here clears a cookie. The browser's tabs share both cookies, and a response can arrive
 * after another tab has replaced the one its request carried: clearing would then drop the newer
 * sign-in. A cookie can only be set or cleared by name, never "if it still holds this value". So
 * ending a session or using up a transaction deletes the row instead. The cookie left behind names
 * nothing and authenticates nothing; it goes when a sign-in replaces it or it expires.
 */
import type { Env, RateLimit } from "./env";
import { randomToken, sha256Base64Url, timingSafeEqual } from "./encoding";
import { API_HEADERS, error, hostCookie, isSameOrigin, json, readCookie, readLimitedText, redirect } from "./http";
import { appleIdentity, authorizeUrl, clientId, googleIdentity, isProviderName, type ProviderName } from "./providers";
import { createSession, currentSession, type Session } from "./sessions";

export interface Deps {
  readonly now: () => number;
  readonly fetch: typeof fetch;
}

export const OAUTH_COOKIE = "__Host-blender_oauth";
/** The session an account write was meant for (see the comment at the top). */
export const SESSION_HEADER = "x-blender-session";
/** A sign-in must come back from the provider within this long. */
const TRANSACTION_TTL_MS = 600_000;
/** Apple's form post: an ID token, a code, the state, and on first sign-in a small user object. */
const MAX_APPLE_FORM_BYTES = 16_384;

interface TransactionRow {
  provider: ProviderName;
  state: string;
  nonce: string;
  code_verifier: string | null;
  link_session_id: string | null;
  created_at: number;
}

export function authEnabled(env: Env): boolean {
  return env.AUTH_ENABLED === "true" && typeof env.APP_ORIGIN === "string" && env.APP_ORIGIN.startsWith("http");
}

export async function withinLimit(limiter: RateLimit | undefined, key: string): Promise<boolean> {
  if (limiter === undefined) return true;
  const { success } = await limiter.limit({ key });
  return success;
}

function clientKey(request: Request): string {
  return request.headers.get("cf-connecting-ip") ?? "unknown";
}

/**
 * Where the browser lands after a sign-in, with a short outcome code the app can show. The
 * transaction cookie is left alone whatever the outcome, also once its transaction is used up: a
 * sign-in started in another tab may have replaced it, also while the provider was being asked.
 */
function backToApp(env: Env, outcome: string, cookies: string[]): Response {
  return redirect(`${env.APP_ORIGIN}/?account=${encodeURIComponent(outcome)}`, cookies);
}

/**
 * A start that cannot go to the provider. Back to the app like a callback, but the transaction
 * cookie is left alone: it may belong to a sign-in another tab has under way.
 */
function startRefused(env: Env, outcome: "unavailable" | "rate-limited" | "signed-out" | "session-changed"): Response {
  return redirect(`${env.APP_ORIGIN}/?account=${outcome}`);
}

/**
 * The answer to a navigation while sign-in is off. The path alone keeps it on the address the
 * browser is on, because APP_ORIGIN may not be set.
 */
function navigationWhileOff(): Response {
  return redirect("/?account=unavailable");
}

/** Only the error's own message is logged: no request, code, state, or token. */
function logFailure(cause: unknown): void {
  console.error("sign-in error", cause instanceof Error ? cause.message : "unknown");
}

/**
 * Answers a navigation, whatever happens. Everything that can throw here comes before the account is
 * touched (`finishSafely` holds the rest), so nothing was changed.
 */
async function navigation(env: Env, answer: () => Promise<Response>): Promise<Response> {
  try {
    return await answer();
  } catch (cause) {
    logFailure(cause);
    return backToApp(env, "failed", []);
  }
}

/** True when `shown`, the session ID the app showed, is the session the cookie carries. */
function names(shown: string | null, session: Session): boolean {
  return timingSafeEqual(shown ?? "", session.id);
}

async function start(request: Request, env: Env, provider: ProviderName, deps: Deps): Promise<Response> {
  const client = clientId(env, provider);
  if (client === null) return startRefused(env, "unavailable");
  if (!(await withinLimit(env.AUTH_LIMITER, `start:${clientKey(request)}`))) return startRefused(env, "rate-limited");

  const now = deps.now();
  let linkSessionId: string | null = null;
  const query = new URL(request.url).searchParams;
  if (query.get("link") === "1") {
    const session = await currentSession(env, request, now);
    if (session === null) return startRefused(env, "signed-out");
    // Before any transaction exists: a link chosen for one account never starts for another.
    if (!names(query.get("session"), session)) return startRefused(env, "session-changed");
    linkSessionId = session.id;
  }

  const binding = randomToken(32);
  const state = randomToken(32);
  const nonce = randomToken(32);
  const codeVerifier = provider === "google" ? randomToken(48) : null;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM oauth_transactions WHERE created_at < ?").bind(now - TRANSACTION_TTL_MS),
    env.DB.prepare(
      "INSERT INTO oauth_transactions (id_hash, provider, state, nonce, code_verifier, link_session_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).bind(await sha256Base64Url(binding), provider, state, nonce, codeVerifier, linkSessionId, now),
  ]);

  const location = authorizeUrl(env, provider, client, {
    state,
    nonce,
    codeChallenge: codeVerifier === null ? undefined : await sha256Base64Url(codeVerifier),
  });
  // SameSite=None for Apple, which returns with a cross-site POST that a Lax cookie would not accompany.
  // The cookie only names a single-use transaction; it grants nothing on its own.
  const cookie = hostCookie(OAUTH_COOKIE, binding, { maxAgeSeconds: TRANSACTION_TTL_MS / 1000, sameSite: provider === "apple" ? "None" : "Lax" });
  const headers = new Headers({ ...API_HEADERS, location });
  headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
}

/**
 * Consumes the transaction this callback belongs to: the one the browser's cookie names, when the
 * callback carries its state. Single use whatever happens next. Otherwise the outcome to send back.
 *
 * The state is checked before anything is consumed. A callback without it is not this transaction's:
 * the cookie may name a newer sign-in that another tab started, which must still complete.
 */
async function takeTransaction(
  env: Env,
  request: Request,
  provider: ProviderName,
  state: string,
  now: number,
): Promise<TransactionRow | "expired" | "failed"> {
  const binding = readCookie(request, OAUTH_COOKIE);
  if (binding === null || !/^[A-Za-z0-9_-]{43}$/.test(binding)) return "expired";
  const idHash = await sha256Base64Url(binding);
  const named = await env.DB.prepare("SELECT provider, state FROM oauth_transactions WHERE id_hash = ?")
    .bind(idHash)
    .first<Pick<TransactionRow, "provider" | "state">>();
  if (named === null) return "expired";
  if (named.provider !== provider || !timingSafeEqual(state, named.state)) return "failed";
  // DELETE ... RETURNING reads and consumes the row in one statement, so of two callbacks racing
  // with the same cookie, only one gets the transaction.
  const row = await env.DB.prepare(
    "DELETE FROM oauth_transactions WHERE id_hash = ? RETURNING provider, state, nonce, code_verifier, link_session_id, created_at",
  )
    .bind(idHash)
    .first<TransactionRow>();
  if (row === null || now - row.created_at > TRANSACTION_TTL_MS) return "expired";
  return row;
}

/** The account that owns an identity, or null. */
async function identityOwner(env: Env, provider: ProviderName, subject: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT user_id FROM identities WHERE provider = ? AND subject = ?")
    .bind(provider, subject)
    .first<{ user_id: string }>();
  return row?.user_id ?? null;
}

/**
 * Signs in (creating the account on first use) or links, once the provider's identity is verified.
 * Inserts never fail on a race: they ignore a conflict, and the outcome is read back from what was
 * stored.
 */
async function finish(env: Env, provider: ProviderName, subject: string, linkSessionId: string | null, now: number): Promise<Response> {
  if (linkSessionId !== null) {
    // The session that started the link must still be signed in. Apple's cross-site POST carries no
    // session cookie, so the session is checked by the ID the transaction recorded.
    const session = await env.DB.prepare("SELECT user_id FROM sessions WHERE id = ? AND expires_at > ?")
      .bind(linkSessionId, now)
      .first<{ user_id: string }>();
    if (session === null) return backToApp(env, "signed-out", []);
    const userId = session.user_id;
    await env.DB.prepare("INSERT OR IGNORE INTO identities (provider, subject, user_id, created_at) VALUES (?, ?, ?, ?)")
      .bind(provider, subject, userId, now)
      .run();
    const owner = await identityOwner(env, provider, subject);
    if (owner === userId) return backToApp(env, "linked", []);
    // Not stored: either another account owns this identity, or this account already has
    // another identity from the same provider (one per provider).
    return backToApp(env, owner !== null ? "identity-in-use" : "provider-already-linked", []);
  }

  let userId = await identityOwner(env, provider, subject);
  if (userId === null) {
    const newUserId = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO users (id, created_at) VALUES (?, ?)").bind(newUserId, now),
      env.DB.prepare("INSERT OR IGNORE INTO identities (provider, subject, user_id, created_at) VALUES (?, ?, ?, ?)").bind(provider, subject, newUserId, now),
    ]);
    userId = await identityOwner(env, provider, subject);
    // A concurrent first sign-in with the same identity won: use its account, drop the empty one.
    if (userId !== newUserId) await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(newUserId).run();
    if (userId === null) return backToApp(env, "failed", []);
  }
  const { cookie } = await createSession(env, userId, now);
  return backToApp(env, "signed-in", [cookie]);
}

/**
 * `finish`, for when the database fails part way: a write may have been stored although its answer
 * was lost, so the app must not be told that nothing changed.
 */
async function finishSafely(env: Env, provider: ProviderName, subject: string, linkSessionId: string | null, now: number): Promise<Response> {
  try {
    return await finish(env, provider, subject, linkSessionId, now);
  } catch (cause) {
    logFailure(cause);
    return backToApp(env, "uncertain", []);
  }
}

async function googleCallback(request: Request, env: Env, deps: Deps): Promise<Response> {
  if (!(await withinLimit(env.AUTH_LIMITER, `callback:${clientKey(request)}`))) return backToApp(env, "rate-limited", []);
  const now = deps.now();
  const query = new URL(request.url).searchParams;
  const transaction = await takeTransaction(env, request, "google", query.get("state") ?? "", now);
  if (typeof transaction === "string") return backToApp(env, transaction, []);
  if (transaction.code_verifier === null) return backToApp(env, "failed", []);
  const code = query.get("code");
  if (code === null) return backToApp(env, query.get("error") === "access_denied" ? "cancelled" : "failed", []);
  const result = await googleIdentity(env, code, transaction.code_verifier, transaction.nonce, deps.fetch, now);
  if (!result.ok) return backToApp(env, "failed", []);
  return finishSafely(env, "google", result.subject, transaction.link_session_id, now);
}

async function appleCallback(request: Request, env: Env, deps: Deps): Promise<Response> {
  if (!(await withinLimit(env.AUTH_LIMITER, `callback:${clientKey(request)}`))) return backToApp(env, "rate-limited", []);
  const now = deps.now();
  // The state is in the body, so the body is read before any transaction is touched.
  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (contentType !== "application/x-www-form-urlencoded") return backToApp(env, "failed", []);
  const text = await readLimitedText(request, MAX_APPLE_FORM_BYTES);
  if (text === null) return backToApp(env, "failed", []);
  const form = new URLSearchParams(text);
  const field = (name: string): string => form.get(name) ?? "";
  const transaction = await takeTransaction(env, request, "apple", field("state"), now);
  if (typeof transaction === "string") return backToApp(env, transaction, []);
  if (field("error") !== "") return backToApp(env, field("error") === "user_cancelled_authorize" ? "cancelled" : "failed", []);
  const result = await appleIdentity(env, field("id_token"), transaction.nonce, deps.fetch, now);
  if (!result.ok) return backToApp(env, "failed", []);
  return finishSafely(env, "apple", result.subject, transaction.link_session_id, now);
}

/** True when the write names the session its cookie carries. */
function meantFor(request: Request, session: Session): boolean {
  return names(request.headers.get(SESSION_HEADER), session);
}

async function providersOf(env: Env, userId: string): Promise<ProviderName[]> {
  const { results } = await env.DB.prepare("SELECT provider FROM identities WHERE user_id = ? ORDER BY provider")
    .bind(userId)
    .all<{ provider: ProviderName }>();
  return results.map((row) => row.provider);
}

async function deleteAccount(env: Env, session: Session): Promise<Response> {
  const id = session.userId;
  // One account serves Blender, Choptima and Planner. Deleting the user takes the other two apps'
  // synced records with it through their ON DELETE CASCADE; this Worker never names their tables. The
  // rest is deleted explicitly, so nothing it does own is left behind if foreign keys are ever off.
  await env.DB.batch([
    env.DB.prepare("DELETE FROM blender_versions WHERE user_id = ?").bind(id),
    env.DB.prepare("DELETE FROM oauth_transactions WHERE link_session_id IN (SELECT id FROM sessions WHERE user_id = ?)").bind(id),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id),
    env.DB.prepare("DELETE FROM identities WHERE user_id = ?").bind(id),
    env.DB.prepare("DELETE FROM users WHERE id = ?").bind(id),
  ]);
  return json({ deleted: true });
}

/** Routes /api/auth/* and /api/account*. Returns null for a path it does not own. */
export async function routeAuth(request: Request, env: Env, path: string[], deps: Deps): Promise<Response | null> {
  const [area, first, second] = path;
  if (area !== "auth" && area !== "account") return null;
  // Every path has at most two parts after its area, and those that take one say so below.
  if (path.length > 3) return error(404, "not-found");
  const method = request.method;

  if (area === "auth" && first !== undefined && isProviderName(first)) {
    const answer =
      second === "start" && method === "GET" ? () => start(request, env, first, deps)
      : second === "callback" && first === "google" && method === "GET" ? () => googleCallback(request, env, deps)
      : second === "callback" && first === "apple" && method === "POST" ? () => appleCallback(request, env, deps)
      : null;
    if (answer !== null) return authEnabled(env) ? navigation(env, answer) : navigationWhileOff();
    return authEnabled(env) ? error(404, "not-found") : error(503, "accounts-disabled");
  }
  if (!authEnabled(env)) return error(503, "accounts-disabled");

  // Every write below is cookie-authenticated, so it must come from the app's own origin.
  if (method !== "GET" && !isSameOrigin(request, env.APP_ORIGIN)) return error(403, "cross-origin");
  // Before the session is looked up, so that made-up tokens cannot keep the shared database busy.
  if (!(await withinLimit(env.ACCOUNT_LIMITER, `account:${clientKey(request)}`))) return error(429, "rate-limited");
  const now = deps.now();
  const session = await currentSession(env, request, now);

  if (area === "auth" && first === "session" && second === undefined && method === "GET") {
    if (session === null) return json({ signedIn: false });
    return json({ signedIn: true, sessionId: session.id, accountId: session.userId, providers: await providersOf(env, session.userId) });
  }
  if (area === "auth" && first === "signout" && second === undefined && method === "POST") {
    // With no session there is nothing to end, so the header is not needed.
    if (session !== null && !meantFor(request, session)) return error(409, "session-changed");
    if (session !== null) await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(session.id).run();
    return json({ signedIn: false });
  }
  if (area === "auth") return error(404, "not-found");

  if (session === null) return error(401, "signed-out");
  if (method !== "GET" && !meantFor(request, session)) return error(409, "session-changed");

  if (first === undefined && method === "DELETE") return deleteAccount(env, session);
  if (first === "sessions" && second === undefined && method === "GET") {
    const { results } = await env.DB.prepare(
      "SELECT id, client, created_at, last_seen_at, expires_at FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC",
    )
      .bind(session.userId, now)
      .all<{ id: string; client: string; created_at: number; last_seen_at: number; expires_at: number }>();
    return json({
      sessions: results.map((row) => ({
        id: row.id,
        client: row.client,
        createdAt: row.created_at,
        lastSeenAt: row.last_seen_at,
        expiresAt: row.expires_at,
        current: row.id === session.id,
      })),
    });
  }
  if (first === "sessions" && second !== undefined && method === "DELETE") {
    const { meta } = await env.DB.prepare("DELETE FROM sessions WHERE id = ? AND user_id = ?").bind(second, session.userId).run();
    if (meta.changes === 0) return error(404, "not-found");
    return json({ revoked: true });
  }
  if (first === "identities" && second !== undefined && isProviderName(second) && method === "DELETE") {
    // The last sign-in method cannot be removed; deleting the account is the way out. The count is
    // part of the DELETE, so two unlinks racing cannot remove both.
    const { meta } = await env.DB.prepare(
      "DELETE FROM identities WHERE user_id = ? AND provider = ? AND (SELECT COUNT(*) FROM identities WHERE user_id = ?) > 1",
    )
      .bind(session.userId, second, session.userId)
      .run();
    const providers = await providersOf(env, session.userId);
    if (meta.changes === 0) return error(providers.includes(second) ? 409 : 404, providers.includes(second) ? "last-identity" : "not-found");
    return json({ providers });
  }
  return error(404, "not-found");
}
