/**
 * Sign-in from the iOS and Android apps. The app opens the provider in the phone's browser, so it never
 * sees a password, and comes back through an https address that the phone opens only in the real app
 * (appLinks.ts).
 *
 * 1. The app makes a random secret and opens /api/auth/:provider/start?native=<SHA-256 of the secret>.
 * 2. The provider answers as on the website. The verified identity is held here, and a page offers a
 *    link back to the app with a single-use code. No account is touched yet, and no cookie is set.
 * 3. The app sends the code and the secret to POST /api/auth/native and gets its session token.
 *
 * A code is no use without the secret. A link works the same way and also needs the session of the app
 * that redeems the code. So a start address sent to someone else signs nobody in and links nothing.
 *
 * Another app can start a sign-in with a secret of its own, and the person would see the real sign-in
 * page and Blender's name. The return address is what stops it: the code reaches the real app, which did
 * not start that sign-in and drops it. Never offer the code through a URL scheme, which any app can claim.
 *
 * `state` starts with "n." for these sign-ins, so that a callback with nothing else to go by still
 * offers the way back to the app. It only picks the page and grants nothing.
 */
import type { Env } from "./env";
import { randomToken, sha256Base64Url } from "./encoding";
import { RETURN_PATH } from "./appLinks";
import { page } from "./http";
import type { ProviderName } from "./providers";
import type { ProviderEmail } from "./shared";

export const NATIVE_STATE = "n.";
/** Bounds a whole sign-in, from the start to the app redeeming the code. */
const NATIVE_TTL_MS = 900_000;

const isToken = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);

/** The challenge of a start from an app, or null when the start is the website's. */
export function nativeChallenge(url: URL): string | null {
  const value = url.searchParams.get("native");
  return isToken(value) ? value : null;
}

/**
 * Deletes every sign-in that ran out. A row can hold a provider's ID for a person, and no account owns it
 * yet, so deleting an account in another Barefoot app cannot take it along. A schedule runs this too
 * (wrangler.jsonc), so that a row goes also when nobody signs in again.
 */
export async function forgetExpiredNativeStarts(env: Env, now: number): Promise<void> {
  await env.DB.prepare("DELETE FROM blender_native_sign_ins WHERE created_at < ?").bind(now - NATIVE_TTL_MS).run();
}

export async function rememberNativeStart(env: Env, transactionHash: string, challenge: string, now: number): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM blender_native_sign_ins WHERE created_at < ?").bind(now - NATIVE_TTL_MS),
    env.DB.prepare("INSERT INTO blender_native_sign_ins (transaction_hash, challenge, created_at) VALUES (?, ?, ?)").bind(transactionHash, challenge, now),
  ]);
}

/** A verified identity, with the address that came with it, if any. */
export interface VerifiedIdentity {
  readonly provider: ProviderName;
  readonly subject: string;
  readonly email: ProviderEmail | null;
}

/** Holds a verified identity for the app that started the sign-in. Null when no app did. */
export async function issueNativeCode(env: Env, transactionHash: string, { provider, subject, email }: VerifiedIdentity): Promise<string | null> {
  const code = randomToken(32);
  const { meta } = await env.DB.prepare(
    "UPDATE blender_native_sign_ins SET code_hash = ?, provider = ?, subject = ?, email = ?, email_verified = ?, email_is_relay = ? WHERE transaction_hash = ? AND code_hash IS NULL",
  )
    .bind(await sha256Base64Url(code), provider, subject, email?.address ?? null, email === null ? null : Number(email.verified), email === null ? null : Number(email.relay), transactionHash)
    .run();
  return meta.changes === 1 ? code : null;
}

/** Takes the identity a code stands for, once. A wrong secret uses nothing up. */
export async function redeemNativeCode(env: Env, code: unknown, secret: unknown, now: number): Promise<VerifiedIdentity | null> {
  if (!isToken(code) || !isToken(secret)) return null;
  const row = await env.DB.prepare("DELETE FROM blender_native_sign_ins WHERE code_hash = ? AND challenge = ? RETURNING provider, subject, email, email_verified, email_is_relay, created_at")
    .bind(await sha256Base64Url(code), await sha256Base64Url(secret))
    .first<{ provider: ProviderName; subject: string; email: string | null; email_verified: number | null; email_is_relay: number | null; created_at: number }>();
  if (row === null || now - row.created_at > NATIVE_TTL_MS) return null;
  const email = row.email === null ? null : { address: row.email, verified: row.email_verified === 1, relay: row.email_is_relay === 1 };
  return { provider: row.provider, subject: row.subject, email };
}

/**
 * The page that ends the browser's part. It asks for a press because phones open an app from a link the
 * person follows, not from a redirect. `result` is a code or one of the outcomes, both of them URL-safe.
 */
export function returnPage(env: Env, result: { readonly code: string } | { readonly outcome: string }): Response {
  const query = new URLSearchParams("code" in result ? { code: result.code } : { outcome: result.outcome }).toString();
  const message = "code" in result ? "One more step to finish signing in." : "The sign-in did not finish. The app shows why.";
  return page("Return to Barefoot Blender", `<p>${message}</p>\n<a href="${env.LINK_ORIGIN}${RETURN_PATH}?${query}">Return to the app</a>`);
}
