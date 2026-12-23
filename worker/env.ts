/**
 * The Worker's bindings and configuration. The D1 and rate-limit types are the subset of the
 * Cloudflare runtime API this Worker uses, declared here so the Worker needs no extra package.
 */

export interface D1Result<T = unknown> {
  readonly results: T[];
  readonly meta: { readonly changes: number };
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  /** Runs the statements in order inside one transaction. */
  batch(statements: D1PreparedStatement[]): Promise<D1Result[]>;
}

export interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Fetcher {
  fetch(request: Request): Promise<Response>;
}

export interface Env {
  readonly ASSETS: Fetcher;
  readonly DB: D1Database;
  /** Optional: absent in tests and local development without the binding. */
  readonly AUTH_LIMITER?: RateLimit;
  readonly SYNC_LIMITER?: RateLimit;
  /** Optional, like AUTH_LIMITER. */
  readonly ACCOUNT_LIMITER?: RateLimit;

  /** The app's own origin, such as https://trimix-blender.com. Redirect URIs derive from it. */
  readonly APP_ORIGIN: string;
  /** "true" turns sign-in on. Anything else leaves every account endpoint answering 503. */
  readonly AUTH_ENABLED?: string;
  /** "true" turns sync on, while sign-in is on too. */
  readonly SYNC_ENABLED?: string;
  /** "true" also lets the iOS and Android apps sign in. See "Before the Apps" in docs/backend.md. */
  readonly NATIVE_AUTH_ENABLED?: string;

  /** Google web OAuth client ID (public). */
  readonly GOOGLE_CLIENT_ID?: string;
  /** Google web OAuth client secret. Set by the owner with `wrangler secret put`. */
  readonly GOOGLE_CLIENT_SECRET?: string;
  /** Apple Services ID used as the web client ID (public). */
  readonly APPLE_SERVICES_ID?: string;
}
