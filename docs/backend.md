# Backend: Accounts

The Worker in `worker/` answers `/api/*`: Google sign-in, Sign in with Apple, sessions, linking, and account deletion. Every other path is a static asset, as before. **It is switched off** (`AUTH_ENABLED` is `"false"` in `wrangler.jsonc`), and the calculators never need it.

It is a port of Barefoot Choptima's Worker. That repository's `documentation/backend.md` gives the full reasoning behind each rule. A security fix in one belongs in the other.

## One Account, One Database

Blender, Choptima, and Planner share one Barefoot account, so they share Choptima's D1 database, `barefoot-choptima`.

- Choptima's migrations own `users`, `identities`, `sessions`, and `oauth_transactions`. Never create or alter them here.
- Migrations here may only create Blender's own tables. Their history is in `blender_migrations`, so the two repositories' migrations don't collide.
- Never read or write another app's tables. `worker/worker.test.ts` checks this.
- Deleting the account deletes the user's row. Every app's synced records go with it, because each table refers to `users` with `ON DELETE CASCADE`.
- `worker/testing/choptima-migrations/` is a copy of Choptima's schema, used only by the tests.

## The Switch

`AUTH_ENABLED` controls both halves:

- **The Worker** reads it at run time. While it is off, account endpoints answer 503, and sign-in starts and callbacks return to the app.
- **The app** reads it at build time (`__ACCOUNTS__` in `vite.config.ts`). While it is off, the Account row and dialog are not in the bundle.

Native builds (`npm run build:native`, which every mobile script uses) never include accounts yet. Sign-in for the iOS and Android apps is separate work.

## Layout

| Path | What it holds |
| --- | --- |
| `worker/index.ts` | Entry, `/api/health`, routing |
| `worker/auth.ts` | Sign-in starts and callbacks, linking, sessions, deletion |
| `worker/providers.ts`, `worker/idToken.ts` | Google and Apple endpoints, ID token verification |
| `worker/sessions.ts` | Session creation and lookup |
| `migrations/` | Blender's own tables. Never edit one that has been applied |
| `src/auth/` | The app's account client and all of its wording |
| `src/components/AccountDialog.tsx` | The Account screen |

## Endpoints

| Method and path | What it does |
| --- | --- |
| `GET /api/health` | `{ ok, accounts, sync }` |
| `GET /api/auth/{google,apple}/start` | Goes to the provider. `?link=1&session=<id>` links instead |
| `GET /api/auth/google/callback`, `POST /api/auth/apple/callback` | The provider returns here, then to `/?account=<outcome>` |
| `GET /api/auth/session` | Whether this browser is signed in, and with which providers |
| `POST /api/auth/signout` | Ends this session |
| `GET /api/account/sessions`, `DELETE /api/account/sessions/:id` | Lists sessions, ends one |
| `DELETE /api/account/identities/:provider` | Unlinks a provider, never the last one |
| `DELETE /api/account` | Deletes the account for all three apps |

## Rules to Keep

- **What an account holds:** a random ID, each provider's ID for the person, and sessions. Google is asked only for `openid` and Apple for no scope, so no name or email address arrives.
- **Tokens:** D1 stores only SHA-256 hashes of the session and transaction cookies.
- **Writes:** each needs `Origin` to equal `APP_ORIGIN`, and an `X-Blender-Session` header naming the session the screen showed. Another tab may have signed in to a different account since.
- **Cookies are never cleared.** A late answer could otherwise sign out a newer session. Signing out deletes the row.
- **Service worker:** `navigateFallbackDenylist` keeps `/api/` out of the app shell. Without it, sign-in breaks for everyone who has visited before.
- **One address:** accounts answer only on `APP_ORIGIN`. Branch previews and a `workers.dev` address use the same database, so there every account request is refused as if sign-in were off.
- **Limits:** per client IP, 20 sign-in steps of each kind and 120 other account requests a minute.
- **Logs:** invocation logs stay off, because a callback URL carries a sign-in code.

## Turning It On

These steps are the owner's. Each changes production.

1. Confirm rate-limit namespaces `1003` and `1010` are unused in the Cloudflare account.
2. Apply the migration: `npx wrangler d1 migrations apply barefoot-choptima --remote`. Check that it lists only this repository's files.
3. Google Cloud: create a web client in the project Choptima uses, with redirect URI `https://trimix-blender.com/api/auth/google/callback`. Put its ID in `GOOGLE_CLIENT_ID`.
4. Apple: create Services ID `com.trimixblender.barefootblender.web` under the same developer team, with domain `trimix-blender.com` and return URL `https://trimix-blender.com/api/auth/apple/callback`. The team must match Choptima's, or Apple gives the same person a different ID in each app.
5. `npx wrangler secret put GOOGLE_CLIENT_SECRET`.
6. Update the privacy page, which says there is no account system.
7. Set `AUTH_ENABLED` to `"true"` and deploy.

## Local Development

`npm run dev` has no API, so the Account screen says accounts are not available. To see the screen, run `ACCOUNTS=true npm run dev`.

For the whole flow, put `APP_ORIGIN=http://localhost:8787`, `AUTH_ENABLED=true`, and the provider values in `.dev.vars` (ignored by git). Apply Choptima's migrations and then this repository's with `--local`, build with `ACCOUNTS=true npm run build`, and run `npx wrangler dev`. Apple accepts only HTTPS return URLs.

`npm run check:deploy` validates the Worker and its bindings without deploying.

## Open Items

- Sign-in for the iOS and Android apps.
- Whether Apple requires its token to be revoked when an account is deleted.
- Sessions carry no app name, because Choptima's table has no column for it. So a session from one app works in all three, and the list can't say which app each is from. This needs a migration in Choptima.
- Deleting the account needs only a session, not a fresh sign-in, as in Choptima. A stolen session could delete it.
