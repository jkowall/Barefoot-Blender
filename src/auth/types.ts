/**
 * What the Worker's account endpoints answer (docs/backend.md), as the app reads them.
 * Every answer is checked against these shapes before the app uses it.
 */

export type Provider = "google" | "apple";

/** The sign-in providers, in the order the screen lists them. */
export const PROVIDERS: readonly Provider[] = ["google", "apple"];

export function isProvider(value: unknown): value is Provider {
  return value === "google" || value === "apple";
}

/** The email address a sign-in method gave. */
export interface AccountEmail {
  readonly provider: Provider;
  readonly address: string;
  /** A private address that Apple passes on, as Hide My Email gives. */
  readonly relay: boolean;
}

export interface AccountEmails {
  /** The one from the first sign-in comes first. A method that gave none is missing. */
  readonly emails: readonly AccountEmail[];
  /** Whose address is used for contact. */
  readonly contact: Provider | null;
  /** Whether the person wants to be emailed, or null when nobody has told them of the choice. */
  readonly wantsEmail: boolean | null;
}

/** The choice about being emailed. `chosen`: the person set it, and did not only leave the default. */
export interface EmailChoice {
  readonly wanted: boolean;
  readonly chosen: boolean;
}

/**
 * `GET /api/auth/session`. `confirmed`: the sign-in is from the last 10 minutes, which linking a method
 * and deleting the account need.
 */
export type SessionState =
  | { readonly signedIn: false }
  | { readonly signedIn: true; readonly sessionId: string; readonly accountId: string; readonly confirmed: boolean; readonly providers: readonly Provider[];
      /** Undefined from a server that keeps no addresses. */
      readonly email?: AccountEmails };

/** One entry of `GET /api/account/sessions`. Times are milliseconds since the epoch, as the Worker stores them. */
export interface AccountSession {
  readonly id: string;
  readonly client: string;
  readonly createdAt: number;
  readonly lastSeenAt: number;
  readonly expiresAt: number;
  readonly current: boolean;
}

/**
 * Why a request did not do what it asked.
 *
 * offline       no answer: no network, or it took too long. A write may or may not have been done
 * unavailable   accounts are switched off (503)
 * signed-out    no session, or it ended (401)
 * last-identity the only sign-in method cannot be unlinked (409)
 * session-changed the write named a session the browser no longer carries, so the Worker
 *               refused it (409): another tab signed in or out since the account was shown
 * confirm-first the person has to sign in again first (403)
 * not-found     the session or sign-in method is not there (404)
 * refused       the Worker refused the request's origin (403)
 * rate-limited  too many requests (429)
 * server        any other answer, or one the app could not read. A write may or may not have been done
 */
export type AccountFailure = "offline" | "unavailable" | "signed-out" | "last-identity" | "session-changed" | "confirm-first" | "not-found" | "refused" | "rate-limited" | "server";

/**
 * `GET /api/health`, as the Account dialog reads it.
 *
 * on        the Worker says accounts are on
 * off       the Worker says accounts are off
 * no-answer no answer, or not the Worker's (a static server with no Worker answers with the app's page)
 */
export interface Health {
  readonly accounts: "on" | "off" | "no-answer";
  /** Whether the Worker takes records. Never true while accounts are off. */
  readonly sync: boolean;
  /** What the server calls each provider. Its ID stands in for one the answer leaves out. */
  readonly names: Readonly<Record<Provider, string>>;
}

export type AccountResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: AccountFailure };

/**
 * The outcome the Worker puts in `/?account=<outcome>` when a sign-in or a link comes back from
 * the provider, or could not start (worker/auth.ts, backToApp and startRefused).
 */
export const ACCOUNT_OUTCOMES = [
  "signed-in",
  "linked",
  "cancelled",
  "expired",
  "failed",
  "uncertain",
  "identity-in-use",
  "provider-already-linked",
  "signed-out",
  "session-changed",
  "confirmed",
  "confirm-first",
  "confirm-other",
  "rate-limited",
  "unavailable",
] as const;

export type AccountOutcome = (typeof ACCOUNT_OUTCOMES)[number];

export function isAccountOutcome(value: unknown): value is AccountOutcome {
  return typeof value === "string" && (ACCOUNT_OUTCOMES as readonly string[]).includes(value);
}
