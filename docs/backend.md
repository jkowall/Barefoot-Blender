# Backend: Accounts

The Worker in `worker/` answers `/api/*`: Google sign-in, Sign in with Apple, sessions, linking, and account deletion. Every other path is a static asset, as before. It is on for the website (`AUTH_ENABLED` in `wrangler.jsonc`) and off in the iOS and Android apps. The calculators never need it.

It is a port of Barefoot Choptima's Worker. That repository's `documentation/backend.md` gives the full reasoning behind each rule. A security fix in one belongs in the other.

## One Account, One Database

Blender, Choptima, and Planner share one Barefoot account, so they share one D1 database, `barefoot`. Its account tables come from Choptima's repository. Until December 2026 the three used `barefoot-choptima`, which held only test data, so nothing was copied from it.

- Choptima's migrations own `users`, `identities`, `sessions`, and `oauth_transactions`. Never create or alter them here.
- Migrations here may only create Blender's own tables. Their history is in `blender_migrations`, so the two repositories' migrations don't collide.
- Never read or write another app's tables. `worker/worker.test.ts` checks this.
- Deleting the account deletes the user's row. Every app's synced records go with it, because each table refers to `users` with `ON DELETE CASCADE`.
- `worker/testing/choptima-migrations/` is a copy of Choptima's schema, used only by the tests.

## The Switch

`AUTH_ENABLED` controls both halves:

- **The Worker** reads it at run time. While it is off, account endpoints answer 503, and sign-in starts and callbacks return to the app.
- **The app** reads it at build time (`__ACCOUNTS__` in `vite.config.ts`). While it is off, the Account row and dialog are not in the bundle.

`SYNC_ENABLED` does the same for sync, and only counts while accounts are on.

Native builds (`npm run build:native`, which every mobile script uses) also need `ACCOUNTS_IN_NATIVE_BUILDS` in `vite.config.ts`. It is on. The stores' privacy answers must be updated before the first release with accounts ("Store Privacy Answers" in `docs/mobile-release.md`).

## Layout

| Path | What it holds |
| --- | --- |
| `worker/index.ts` | Entry, `/api/health`, routing |
| `worker/auth.ts` | Sign-in starts and callbacks, linking, sessions, deletion |
| `worker/providers.ts`, `worker/idToken.ts` | Google and Apple endpoints, ID token verification |
| `worker/native.ts`, `src/auth/native.ts` | Sign-in from the iOS and Android apps, server and app halves |
| `worker/appLinks.ts` | `link.trimix-blender.com`, the address that opens the apps |
| `worker/sync.ts` | Sync ([sync.md](sync.md)) |
| `worker/sessions.ts` | Session creation and lookup |
| `migrations/` | Blender's own tables. Never edit one that has been applied |
| `src/auth/` | The app's account client and all of its wording |
| `src/components/AccountDialog.tsx` | The Account screen |

## Endpoints

| Method and path | What it does |
| --- | --- |
| `GET /api/health` | `{ ok, accounts, sync, names }`. `names` is what to call each provider |
| `GET /api/auth/{google,apple}/start` | Goes to the provider. `?link=1&session=<id>` links instead, and `?confirm=1&session=<id>` signs in again to the same account only |
| `GET /api/auth/google/callback`, `POST /api/auth/apple/callback` | The provider returns here, then to `/?account=<outcome>` |
| `POST /api/auth/native` | An app swaps its code and secret for a session token |
| `GET /api/auth/session` | Whether this browser is signed in, with which providers, and whether the sign-in is recent (`confirmed`) |
| `POST /api/auth/signout` | Ends this session |
| `GET /api/account/sessions`, `DELETE /api/account/sessions/:id` | Lists sessions, ends one |
| `DELETE /api/account/identities/:provider` | Unlinks a provider, never the last one |
| `POST /api/sync` | Sends and pulls records ([sync.md](sync.md)) |
| `DELETE /api/account` | Deletes the account for all three apps |

**A recent sign-in.** Linking a provider and deleting the account need a sign-in from the last 10 minutes (`FRESH_SIGN_IN_MS` in `worker/sessions.ts`). Without one they end as `confirm-first` and change nothing. Signing in again replaces the session with a new one, and only a provider linked to the same account can do it (`confirm-other` otherwise). A browser still signed in to the provider may ask for no password.

## Sign-In in the iOS and Android Apps

The provider's page opens in the phone's browser, or on iOS in Apple's sign-in window. It never opens in the app's own web view.

1. The app makes a random secret and opens `/api/auth/<provider>/start?native=<SHA-256 of the secret>`.
2. After the provider answers, the Worker holds the verified identity in `blender_native_sign_ins` and shows a page with a **Return to the app** link. The link is `https://link.trimix-blender.com/return` and carries a single-use code. The phone opens it in Blender (see The Return Address).
3. The app sends the code and its secret to `POST /api/auth/native` and gets a session token. Only now is an account created, signed in to, or linked.

- A sign-in that never finishes leaves a row with the provider's ID and email address for the person. No account owns it, so deleting an account in Choptima does not take it along. It is useless after 15 minutes, and a scheduled run every 15 minutes deletes it.
- The token goes in an `Authorization` header. A request with that header never uses the cookie, and needs no `Origin` check because a browser never adds it by itself.
- The token and the secret are in the iOS Keychain, or on Android encrypted with a Keystore key, through `capacitor-secure-storage-plugin`. One volunteer maintains it, so its version is pinned exactly: read its code again before updating it.
  - On Android it reports a failed write as done, so the app reads each value back.
  - `patches/` removes its fallback to unencrypted storage on Android, and keeps the token on the one iPhone.
  - The iOS Keychain outlives the app. A fresh install notices that it has never run and forgets the token and secret.
  - Ending the session from any device makes a token useless.
- Provider names come from the server, because `scripts/verify-ios-store-copy.mjs` keeps "Google" out of the iOS build.
- Sessions from the apps are stored as `web`, the only kind Choptima's table accepts.

### The Return Address

Any app can start a sign-in with a secret of its own, and the person would see the real Google or Apple page and Blender's name. So the code must come back to the real Blender app only. Any app can claim a URL scheme, but not this address:

- iOS (Universal Links) and Android (App Links) each read a file under `https://link.trimix-blender.com/.well-known/`. It names the app and who signed it. `worker/appLinks.ts` serves both files.
- **iOS uses `ASWebAuthenticationSession`** (`ios/App/App/SignInPlugin.swift`), which hands the address back to the app from iOS 17.4. It needs `webcredentials` next to `applinks`, in the file and in `App.entitlements`. On older versions, or when iOS refuses the address, Safari opens instead and the link is a Universal Link. Never use `SFSafariViewController` (`@capacitor/browser`) here: Apple doesn't let a link in it open an app, so the 1.4.0 (20) test build could not finish a sign-in.
- The host differs from the website's because both systems keep a link in the browser when it leads to the host the browser is already on.
- Chrome on Android also asks the server for the address when it opens the app, so the code reaches the Worker. Keep request URLs out of its logs.
- If the phone doesn't open the app, the address shows a short page that says to try again. The code is not used up, and no other app gets it.
- **What's left:** Android 11 and earlier can offer a choice of apps for an address when Blender isn't installed or verified. Another app that claims the address would be in that list. iOS never offers it. Android 12 and later doesn't either, unless the person has chosen that app for the address in the phone's settings.

### Before the Apps

`NATIVE_AUTH_ENABLED` switches sign-in from the apps, and also needs `AUTH_ENABLED`. It is on, for the test builds. Before a store release:

1. **The return address (needed).** Set up on 2026-12-22: Associated Domains is on for the App ID at Apple, `ANDROID_SIGNERS` holds Google Play's app signing key, and `link.trimix-blender.com` is a custom domain of this Worker. Keep that domain out of `wrangler.jsonc`: a list of routes there could replace the website's own. What's left:
   - After the deploy, open both files under `/.well-known/`. Then install a store-signed build on real phones and sign in. A build signed with another key, such as a debug build, doesn't open from the link on Android.
2. **Storage: done.** `patches/` changes the storage plugin in two places, applied by `npm ci`. On Android it no longer falls back to unencrypted storage, so without a key the sign-in fails. On iOS the token never leaves the phone, also not in an encrypted backup. `src/auth/storagePatch.test.ts` fails when the patch is missing. When the plugin is updated, make the patch again.
3. **Apple sign-in on deletion: done.** The server never exchanges Apple's code, so it holds no token to revoke. For that case [TN3194](https://developer.apple.com/documentation/technotes/tn3194-handling-account-deletions-and-revoking-tokens-for-sign-in-with-apple) asks the app to delete the account and send the person to their Apple Account. The message after a deletion does.

## Rules to Keep

- **What an account holds:** a random ID, each provider's ID and email address for the person, sessions, the choice about being emailed, and the settings all Barefoot apps share. Google is asked for `openid email` and Apple for `email`, so no name arrives.
- **Email (`worker/shared.ts`):**
  - An account is found by the provider's ID and never by an address. An address can change hands.
  - A sign-in replaces the address of its own provider. One that brings none leaves it. Apple gives the address only to people whose first sign-in came after it was asked for.
  - Unlinking a provider deletes its address, and the pick of it for contact.
  - `email_choices` only grows. An account with no row was never told of the choice and is **not** emailed. `chosen` is 0 when the person only left the default, which is on. That does not count as consent in the EU or Canada.
  - `wording` names the text that was shown. All of them are in `EMAIL_WORDINGS` in `src/auth/words.ts`: add a new one, never change an old one.
  - Nothing sends email yet.
- **Tokens:** D1 stores only SHA-256 hashes of the session and transaction cookies.
- **Writes:** each needs `Origin` to equal `APP_ORIGIN` (or a bearer token), and an `X-Blender-Session` header naming the session the screen showed. Another tab may have signed in to a different account since.
- **Cookies are never cleared.** A late answer could otherwise sign out a newer session. Signing out deletes the row.
- **Service worker:** `navigateFallbackDenylist` keeps `/api/` out of the app shell. Without it, sign-in breaks for everyone who has visited before.
- **One address:** accounts answer only on `APP_ORIGIN`. Branch previews and a `workers.dev` address use the same database, so there every account request is refused as if sign-in were off.
- **Limits:** per client IP, 20 sign-in steps of each kind and 120 other account requests a minute.
- **Logs:** invocation logs stay off, because a callback URL carries a sign-in code. A refused sign-in logs `sign-in refused` with the provider and a short reason, such as `code-exchange 401 invalid_client` for a wrong Google secret.

## Turning It On

These steps are the owner's, in this order. Each changes production.

1. **Choptima first.** Its delete confirmation and privacy page must say that the account covers Blender, Choptima, and Planner, and that must be live.
2. **Rate limits.** Confirm namespaces `1003`, `1004`, and `1010` are unused in the Cloudflare account.
3. **Google Cloud,** project `barefoot-choptima`:
   - Create a web client with redirect URI `https://trimix-blender.com/api/auth/google/callback`, and put its ID in `GOOGLE_CLIENT_ID` in `wrangler.jsonc`. The ID is public. The secret is not.
   - Add `trimix-blender.com` as an authorized domain, and check that the app name on the sign-in screen suits all three apps.
4. **Apple,** in Choptima's developer team: create Services ID `com.trimixblender.barefootblender.web` with domain `trimix-blender.com` and return URL `https://trimix-blender.com/api/auth/apple/callback`. In another team, Apple would give the same person a different ID.
5. **Secret:** `npx wrangler secret put GOOGLE_CLIENT_SECRET`.
6. **Migrations,** before the deploy that turns this on: `npx wrangler d1 migrations apply barefoot --remote`. Choptima's migrations up to `0006_shared_settings_and_email.sql` must be in first. It must list only files of this repository. `0003_blender_native_sign_in_email.sql` must be in before the version that asks for the email address is deployed, or sign-in from the apps fails. `0004_blender_usage.sql` must be in before the version with the storage limit is deployed, or every sync that sends something fails. To have each deploy apply new ones, change the deploy command in Cloudflare to `npx wrangler d1 migrations apply barefoot --remote && npx wrangler deploy`. Its build token then needs permission to edit D1.
7. **Privacy page:** read it, and set its effective date to the day it goes live.
8. **Merge.** Then sign in on two devices, and check that a gas travels both ways and that a deletion does too.
9. **The apps:** try both providers on real phones, update the App Store and Google Play privacy answers, and release new versions.

To turn sync off again, set `SYNC_ENABLED` to `"false"` and deploy. Nothing on a device or the server is deleted. `AUTH_ENABLED` does the same for both.

## Local Development

`npm run dev` has no API, so the Account screen says accounts are not available. To see the screen, run `ACCOUNTS=true npm run dev`.

For the whole flow, put `APP_ORIGIN=http://localhost:8787`, `LINK_ORIGIN=http://127.0.0.1:8787`, `AUTH_ENABLED=true`, and the provider values in `.dev.vars` (ignored by git). Apply Choptima's migrations and then this repository's with `--local`, build with `ACCOUNTS=true npm run build`, and run `npx wrangler dev`. Apple accepts only HTTPS return URLs.

`npm run check:deploy` validates the Worker and its bindings without deploying.

## Open Items

- `www.trimix-blender.com` serves the app too, without a redirect, and accounts don't answer there. A redirect would send people away from what that address has stored in their browser, so decide what they should see before turning accounts on.
- The session list doesn't say which app a session is from, although each names its app now (`app` in Choptima's table). A session works only in its own app. One from before 2026-12-23 names none, and belongs to the app it is next used in.
