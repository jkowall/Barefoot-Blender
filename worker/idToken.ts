/**
 * Verification of provider ID tokens (OpenID Connect JWTs signed with RS256).
 *
 * A token is accepted only when its signature verifies against a key from the provider's JWKS,
 * its issuer and audience match, it has not expired, and its nonce equals the one this Worker
 * issued for the sign-in. Anything else is refused with a reason, and nothing from an unverified
 * token is used.
 */
import { base64UrlDecode, timingSafeEqual } from "./encoding";

export interface VerifyOptions {
  readonly jwksUrl: string;
  readonly issuers: readonly string[];
  readonly audiences: readonly string[];
  /** The nonce issued for this sign-in. */
  readonly nonce: string;
  /** Milliseconds since the epoch; injectable for tests. */
  readonly now?: number;
  readonly fetcher?: typeof fetch;
}

export type VerifyResult =
  | { readonly ok: true; readonly subject: string; readonly claims: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly reason: string };

/** Clock skew allowed on exp and iat, in seconds. */
const SKEW_SECONDS = 60;
/** A key set that does not arrive is given up, because every waiting sign-in shares the fetch. */
export const PROVIDER_TIMEOUT_MS = 5_000;
/** Upper bound on a token's length; provider ID tokens are a few kilobytes at most. */
const MAX_TOKEN_LENGTH = 16_384;

interface Jwk {
  readonly kty?: string;
  readonly kid?: string;
  readonly n?: string;
  readonly e?: string;
  readonly alg?: string;
  readonly use?: string;
}

interface CachedKeys {
  readonly keys: readonly Jwk[];
  readonly expiresAt: number;
  readonly fetchedAt: number;
}

const keyCache = new Map<string, CachedKeys>();
/** One fetch per key set at a time: concurrent verifications share it. */
const inFlight = new Map<string, Promise<CachedKeys>>();
/** A key set is fetched again for an unknown key ID at most this often. */
const MIN_REFETCH_MS = 60_000;
const DEFAULT_KEYS_TTL_MS = 3_600_000;

/** Test hook: forget cached key sets. */
export function clearKeyCache(): void {
  keyCache.clear();
  inFlight.clear();
}

function decodeJson(segment: string): Record<string, unknown> | null {
  const bytes = base64UrlDecode(segment);
  if (bytes === null) return null;
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function maxAgeMs(cacheControl: string | null): number {
  const match = cacheControl?.match(/(?:^|[\s,])max-age=(\d+)/i);
  if (!match) return DEFAULT_KEYS_TTL_MS;
  return Math.min(Number(match[1]) * 1000, 24 * DEFAULT_KEYS_TTL_MS);
}

function fetchKeys(url: string, fetcher: typeof fetch, now: number): Promise<CachedKeys> {
  const pending = inFlight.get(url);
  if (pending !== undefined) return pending;
  const request = loadKeys(url, fetcher, now).finally(() => inFlight.delete(url));
  inFlight.set(url, request);
  return request;
}

async function loadKeys(url: string, fetcher: typeof fetch, now: number): Promise<CachedKeys> {
  const response = await fetcher(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`key set fetch failed: ${response.status}`);
  const body = (await response.json()) as { keys?: unknown };
  const keys = Array.isArray(body.keys) ? (body.keys as Jwk[]) : [];
  const cached = { keys, fetchedAt: now, expiresAt: now + maxAgeMs(response.headers.get("cache-control")) };
  keyCache.set(url, cached);
  return cached;
}

/** The signing key with this ID. A key of another kind may share it. */
const signingKey = (keys: readonly Jwk[], kid: string): Jwk | undefined =>
  keys.find((key) => key.kid === kid && key.kty === "RSA" && (key.use === undefined || key.use === "sig"));

async function findKey(url: string, kid: string, fetcher: typeof fetch, now: number): Promise<Jwk | undefined> {
  let cached = keyCache.get(url);
  if (cached === undefined || cached.expiresAt <= now) cached = await fetchKeys(url, fetcher, now);
  let key = signingKey(cached.keys, kid);
  // Providers rotate keys; an unknown key ID earns one early refetch, rate-limited.
  if (key === undefined && now - cached.fetchedAt >= MIN_REFETCH_MS) {
    cached = await fetchKeys(url, fetcher, now);
    key = signingKey(cached.keys, kid);
  }
  return key;
}

export async function verifyIdToken(token: string, options: VerifyOptions): Promise<VerifyResult> {
  const now = options.now ?? Date.now();
  const fetcher = options.fetcher ?? fetch;
  if (token.length === 0 || token.length > MAX_TOKEN_LENGTH) return { ok: false, reason: "malformed" };
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "malformed" };
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const header = decodeJson(headerPart);
  const claims = decodeJson(payloadPart);
  const signature = base64UrlDecode(signaturePart);
  if (header === null || claims === null || signature === null) return { ok: false, reason: "malformed" };

  // Only RS256 is accepted. This refuses "none" and any algorithm switch.
  if (header.alg !== "RS256" || typeof header.kid !== "string") return { ok: false, reason: "algorithm" };

  let jwk: Jwk | undefined;
  try {
    jwk = await findKey(options.jwksUrl, header.kid, fetcher, now);
  } catch {
    return { ok: false, reason: "keys-unavailable" };
  }
  if (jwk === undefined || typeof jwk.n !== "string" || typeof jwk.e !== "string") {
    return { ok: false, reason: "unknown-key" };
  }
  if (jwk.alg !== undefined && jwk.alg !== "RS256") return { ok: false, reason: "algorithm" };

  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  let verified: boolean;
  try {
    const key = await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e, ext: true }, algorithm, false, ["verify"]);
    verified = await crypto.subtle.verify(algorithm, key, signature, new TextEncoder().encode(`${headerPart}.${payloadPart}`));
  } catch {
    return { ok: false, reason: "signature" };
  }
  if (!verified) return { ok: false, reason: "signature" };

  if (typeof claims.iss !== "string" || !options.issuers.includes(claims.iss)) return { ok: false, reason: "issuer" };
  // Meant for this app alone: no other audience, and issued to no other client (`azp`).
  const audiences: unknown[] = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  const isOurs = (client: unknown): boolean => typeof client === "string" && options.audiences.includes(client);
  if (audiences.length === 0 || !audiences.every(isOurs) || (claims.azp !== undefined && !isOurs(claims.azp))) {
    return { ok: false, reason: "audience" };
  }
  const nowSeconds = now / 1000;
  if (typeof claims.exp !== "number" || claims.exp + SKEW_SECONDS <= nowSeconds) return { ok: false, reason: "expired" };
  if (typeof claims.iat !== "number" || claims.iat - SKEW_SECONDS > nowSeconds) return { ok: false, reason: "issued-in-future" };
  if (typeof claims.nonce !== "string" || !timingSafeEqual(claims.nonce, options.nonce)) return { ok: false, reason: "nonce" };
  if (typeof claims.sub !== "string" || claims.sub.length === 0 || claims.sub.length > 255) return { ok: false, reason: "subject" };

  return { ok: true, subject: claims.sub, claims };
}
