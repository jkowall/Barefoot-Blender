/**
 * Google and Sign in with Apple, web redirect flows.
 *
 * Google: authorization code flow with PKCE. The callback is a GET carrying the code, which the
 * Worker exchanges (with the client secret) for an ID token, then verifies that token.
 *
 * Apple: `response_mode=form_post`. Apple's page posts the ID token to the callback, and the Worker
 * verifies it. No client secret is needed to sign in; revoking Apple tokens on account deletion
 * will need one (see docs/backend.md).
 *
 * Both flows ask for the email address and for no name. The account is the provider's subject ID and
 * nothing else: the address is for contact (shared.ts). Apple gives it only to those who first signed in
 * after it was asked for.
 */
import type { Env } from "./env";
import { PROVIDER_TIMEOUT_MS, verifyIdToken, type VerifyResult } from "./idToken";

export type ProviderName = "google" | "apple";

export const PROVIDERS: readonly ProviderName[] = ["google", "apple"];

/** As the app shows them. The app has no copy, because the iOS build may not name other platforms' makers. */
export const PROVIDER_NAMES: Readonly<Record<ProviderName, string>> = { google: "Google", apple: "Apple" };

export function isProviderName(value: string): value is ProviderName {
  return (PROVIDERS as readonly string[]).includes(value);
}

export const GOOGLE = {
  authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
  tokenUrl: "https://oauth2.googleapis.com/token",
  jwksUrl: "https://www.googleapis.com/oauth2/v3/certs",
  issuers: ["https://accounts.google.com", "accounts.google.com"],
} as const;

export const APPLE = {
  authorizeUrl: "https://appleid.apple.com/auth/authorize",
  jwksUrl: "https://appleid.apple.com/auth/keys",
  issuers: ["https://appleid.apple.com"],
} as const;

export function callbackUrl(env: Env, provider: ProviderName): string {
  return `${env.APP_ORIGIN}/api/auth/${provider}/callback`;
}

/** The client ID for a provider, or null when the Worker is not configured for it. */
export function clientId(env: Env, provider: ProviderName): string | null {
  if (provider === "google") return env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET ? env.GOOGLE_CLIENT_ID : null;
  return env.APPLE_SERVICES_ID ? env.APPLE_SERVICES_ID : null;
}

export interface AuthorizeParams {
  readonly state: string;
  readonly nonce: string;
  /** PKCE S256 challenge; Google only. */
  readonly codeChallenge?: string;
}

export function authorizeUrl(env: Env, provider: ProviderName, client: string, params: AuthorizeParams): string {
  const url = new URL(provider === "google" ? GOOGLE.authorizeUrl : APPLE.authorizeUrl);
  const query = url.searchParams;
  query.set("client_id", client);
  query.set("redirect_uri", callbackUrl(env, provider));
  query.set("state", params.state);
  query.set("nonce", params.nonce);
  if (provider === "google") {
    query.set("response_type", "code");
    query.set("scope", "openid email");
    query.set("code_challenge", params.codeChallenge ?? "");
    query.set("code_challenge_method", "S256");
    query.set("prompt", "select_account");
  } else {
    query.set("response_type", "code id_token");
    query.set("response_mode", "form_post");
    query.set("scope", "email");
  }
  return url.toString();
}

/**
 * The provider's own error code, such as `invalid_client` for a wrong client secret. Only a plain code is
 * passed on, because the reason is logged.
 */
async function errorCode(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === "string" && /^[a-z_]{1,40}$/.test(body.error) ? body.error : "unknown";
}

/** Exchanges a Google authorization code for its ID token, then verifies the token. */
export async function googleIdentity(
  env: Env,
  code: string,
  codeVerifier: string,
  nonce: string,
  fetcher: typeof fetch = fetch,
  now: number = Date.now(),
): Promise<VerifyResult> {
  const client = clientId(env, "google");
  if (client === null || env.GOOGLE_CLIENT_SECRET === undefined) return { ok: false, reason: "not-configured" };
  let idToken: string;
  try {
    const response = await fetcher(GOOGLE.tokenUrl, {
      method: "POST",
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: client,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: callbackUrl(env, "google"),
        code_verifier: codeVerifier,
      }),
    });
    if (!response.ok) return { ok: false, reason: `code-exchange ${response.status} ${await errorCode(response)}` };
    const body = (await response.json()) as { id_token?: unknown };
    if (typeof body.id_token !== "string") return { ok: false, reason: "code-exchange" };
    idToken = body.id_token;
  } catch {
    // A network failure or a body that is not JSON: the sign-in fails, and the browser goes back to the app.
    return { ok: false, reason: "code-exchange" };
  }
  // The token came straight from Google over TLS, but it is verified all the same.
  return verifyIdToken(idToken, { jwksUrl: GOOGLE.jwksUrl, issuers: GOOGLE.issuers, audiences: [client], nonce, fetcher, now });
}

/** Verifies the ID token Apple posted to the callback. */
export async function appleIdentity(
  env: Env,
  idToken: string,
  nonce: string,
  fetcher: typeof fetch = fetch,
  now: number = Date.now(),
): Promise<VerifyResult> {
  const client = clientId(env, "apple");
  if (client === null) return { ok: false, reason: "not-configured" };
  return verifyIdToken(idToken, { jwksUrl: APPLE.jwksUrl, issuers: APPLE.issuers, audiences: [client], nonce, fetcher, now });
}
