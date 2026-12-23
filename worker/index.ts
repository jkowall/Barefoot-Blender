/**
 * The Worker entry. Static assets are served by Workers Static Assets; this script runs first only
 * for /api/* (`assets.run_worker_first` in wrangler.jsonc).
 *
 * Sign-in is off unless AUTH_ENABLED is "true", and sync unless SYNC_ENABLED is too (wrangler.jsonc).
 */
import type { Env } from "./env";
import { routeAppLinks } from "./appLinks";
import { authEnabled, routeAuth, type Deps } from "./auth";
import { error, json } from "./http";
import { forgetExpiredNativeStarts } from "./native";
import { PROVIDER_NAMES } from "./providers";
import { routeSync, syncEnabled } from "./sync";

/**
 * The same deployment also answers on addresses such as a branch preview's, with the real database
 * behind it. Accounts work only on the app's own address, where the zone's own protections apply.
 */
const forAddress = (env: Env, url: URL): Env => (url.origin === env.APP_ORIGIN ? env : { ...env, AUTH_ENABLED: "false" });

export async function handle(request: Request, bindings: Env, deps: Deps): Promise<Response> {
  const url = new URL(request.url);
  if (url.origin === bindings.LINK_ORIGIN) return routeAppLinks(bindings, url);
  const env = forAddress(bindings, url);
  if (url.pathname !== "/api" && !url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
  const path = url.pathname.split("/").slice(2).filter((segment) => segment !== "");

  try {
    if (path.length === 1 && path[0] === "health" && request.method === "GET") {
      return json({ ok: true, accounts: authEnabled(env), sync: syncEnabled(env), names: PROVIDER_NAMES });
    }
    return (await routeAuth(request, env, path, deps)) ?? (await routeSync(request, env, path, deps)) ?? error(404, "not-found");
  } catch (cause) {
    // No request data in the log: only the error's own message.
    console.error("api error", cause instanceof Error ? cause.message : "unknown");
    return error(500, "server-error");
  }
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handle(request, env, { now: Date.now, fetch: (input, init) => fetch(input, init) });
  },
  /** On the schedule in wrangler.jsonc, whatever the switches say: rows can outlast a switch turned off. */
  scheduled(_event: unknown, env: Env): Promise<void> {
    return forgetExpiredNativeStarts(env, Date.now());
  },
};
