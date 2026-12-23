/**
 * Sign-in from the iOS and Android apps. The app opens the provider in the phone's browser, so it never
 * sees a password, and comes back through its own URL scheme.
 *
 * 1. The app makes a random secret and opens /api/auth/:provider/start?native=<SHA-256 of the secret>.
 * 2. The provider answers as on the website. The verified identity is held here, and a page offers a
 *    link back to the app with a single-use code. No account is touched yet, and no cookie is set.
 * 3. The app sends the code and the secret to POST /api/auth/native and gets its session token.
 *
 * Another app can claim the same URL scheme and read the code, but it cannot redeem it without the
 * secret. A link works the same way and also needs the session of the app that redeems the code. So a
 * start address sent to someone else signs nobody in and links nothing.
 *
 * That does not stop another app from starting a sign-in of its own with its own secret, and taking the
 * return. The person would see the real sign-in page and Blender's name. So this stays off
 * (NATIVE_AUTH_ENABLED) until the return uses an address that only the real app can open.
 *
 * `state` starts with "n." for these sign-ins, so that a callback with nothing else to go by still
 * offers the way back to the app. It only picks the page and grants nothing.
 */
import type { Env } from "./env";
import { randomToken, sha256Base64Url } from "./encoding";
import { API_HEADERS } from "./http";
import type { ProviderName } from "./providers";

export const APP_SCHEME = "com.trimixblender.barefootblender";
export const NATIVE_STATE = "n.";
/** Bounds a whole sign-in, from the start to the app redeeming the code. */
const NATIVE_TTL_MS = 900_000;

const isToken = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);

/** The challenge of a start from an app, or null when the start is the website's. */
export function nativeChallenge(url: URL): string | null {
  const value = url.searchParams.get("native");
  return isToken(value) ? value : null;
}

export async function rememberNativeStart(env: Env, transactionHash: string, challenge: string, now: number): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM blender_native_sign_ins WHERE created_at < ?").bind(now - NATIVE_TTL_MS),
    env.DB.prepare("INSERT INTO blender_native_sign_ins (transaction_hash, challenge, created_at) VALUES (?, ?, ?)").bind(transactionHash, challenge, now),
  ]);
}

/** Holds a verified identity for the app that started the sign-in. Null when no app did. */
export async function issueNativeCode(env: Env, transactionHash: string, provider: ProviderName, subject: string): Promise<string | null> {
  const code = randomToken(32);
  const { meta } = await env.DB.prepare(
    "UPDATE blender_native_sign_ins SET code_hash = ?, provider = ?, subject = ? WHERE transaction_hash = ? AND code_hash IS NULL",
  )
    .bind(await sha256Base64Url(code), provider, subject, transactionHash)
    .run();
  return meta.changes === 1 ? code : null;
}

/** Takes the identity a code stands for, once. A wrong secret uses nothing up. */
export async function redeemNativeCode(env: Env, code: unknown, secret: unknown, now: number): Promise<{ provider: ProviderName; subject: string } | null> {
  if (!isToken(code) || !isToken(secret)) return null;
  const row = await env.DB.prepare("DELETE FROM blender_native_sign_ins WHERE code_hash = ? AND challenge = ? RETURNING provider, subject, created_at")
    .bind(await sha256Base64Url(code), await sha256Base64Url(secret))
    .first<{ provider: ProviderName; subject: string; created_at: number }>();
  return row === null || now - row.created_at > NATIVE_TTL_MS ? null : { provider: row.provider, subject: row.subject };
}

/**
 * The page that ends the browser's part. It asks for a press because browsers may block a redirect that
 * opens an app without one. `result` is a code or one of the outcomes, both of them URL-safe.
 */
export function returnPage(result: { readonly code: string } | { readonly outcome: string }): Response {
  const query = new URLSearchParams("code" in result ? { code: result.code } : { outcome: result.outcome }).toString();
  const message = "code" in result ? "One more step to finish signing in." : "The sign-in did not finish. The app shows why.";
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Return to Barefoot Blender</title>
<style>
:root { color-scheme: light dark; }
body { margin: 0; min-height: 100vh; display: grid; place-content: center; gap: 24px; padding: 24px; box-sizing: border-box; font: 18px/1.5 system-ui, sans-serif; text-align: center; background: Canvas; color: CanvasText; }
h1 { margin: 0; font-size: 24px; }
p { margin: 0; }
a { display: block; padding: 16px 24px; border: 2px solid; border-radius: 12px; color: inherit; font-weight: 600; text-decoration: none; }
</style>
</head>
<body>
<h1>Barefoot Blender</h1>
<p>${message}</p>
<a href="${APP_SCHEME}://account?${query}">Return to the app</a>
</body>
</html>
`;
  return new Response(html, {
    headers: {
      ...API_HEADERS,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
}
