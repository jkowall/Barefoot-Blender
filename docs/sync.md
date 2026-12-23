# Sync

Sync copies a person's settings, custom gases, and blend history between their own devices. It is on for the website (`SYNC_ENABLED` in `wrangler.jsonc`) and in the apps. It needs accounts to be on ([backend.md](backend.md)).

For Blender's own records the server keeps versions and decides nothing. Every device merges what it pulls, and all end the same whatever order the versions arrive in.

## What Syncs

| Record | Merged as |
| --- | --- |
| Name, appearance, and units | One value each, for all Barefoot apps (see Global Settings) |
| Each of Blender's own settings: training mode, gas model, PPO2 limits, oxygen is narcotic, prices | One value each |
| Tank defaults: size and rated pressure | One value. A size from one device with a pressure from another is a tank nobody has |
| Each custom gas: name, O2, He | One value, so no mix appears that nobody entered |
| Each blend history entry | One value. Only its analyzed mix can change after it is made |

Every setting syncs (Jonah, 2026-12-23). These stay on the device: the safety acknowledgement, which each person should read there, and the numbers in each tab.

## Rules

1. **Order comes from a stamp,** a hybrid logical clock (`src/sync/stamp.ts`), never from a date in the record. The later stamp wins.
2. **A default is not a choice.** Untouched settings and the built-in Bank 36 have no record and are never sent.
3. **Data from before sync** gets a stamp older than any later change. A value equal to its default counts as untouched. If Bank 36 was removed back then, only that device leaves it out, because another may have made it a gas of its own.
4. **A deletion is final.** It wins over any later edit. The server removes what it held of the record and takes in no later version. Deletions made before a device is paired with an account are not sent to that account: they were no decision about its records.
5. **History shows the 30 newest entries from all devices** and keeps 200, so removing one shows the next. Their order is that in which they were added: once an analyzed mix is recorded, the entry holds its first stamp as `made`, so the new stamp does not move it. Versions 1.3.0 and 1.4.0 keep the analyzed mix but do not show it, and put that entry first. One that falls off the end is not a deletion and is never sent as one. "Clear history" is, and it also deletes the entries that are not shown.
6. **A pull keeps the numbers on screen true.**
   - A gas in use that another device changes or deletes stays selected with its old mix (`src/utils/keptGas.ts`).
   - Changed settings apply at once (Jonah, 2026-12-23). Unless they are only the name, appearance or training mode, a notice lists what changed until the person closes it. Pressure and depth inputs are stored in the display unit, so they are converted with it (`src/state/units.ts`), as they are when a unit is changed by hand. A plan on screen goes away when a setting it was calculated with changes.
   - Versions 1.3.0 to 1.5.0 keep the old value until the person takes the new one.
   - Nothing is sent or applied while Settings is open, because a value may be half typed. A record changed there is marked `typing` until Settings closes, so another tab does not send it either.
7. **What can't be used is held, counted, and shown:** a value that fails its check, one from a newer version, or one dated more than a day ahead. Held records are tried again at each start and sync.

## Global Settings

Name, appearance (`theme`), and units belong to the account and not to Blender: Choptima and Planner use the same ones. They travel in the same call, as `shared`, and are kept in `account_settings`, which is Choptima's table. The names, values and rules are agreed between the three projects, so change none here alone. The names and values are in `src/sync/transport.ts`.

- **The server decides here.** It takes a change only when its time is later than what is stored, counts a time in the future as now, and answers with everything that is stored. The device uses that answer, except over a change made while the call ran.
- **A clock that is behind** loses nothing: a change is sent with the later of the device's time and one millisecond after the last time it has seen.
- **On joining,** a device sends only what the person set. A setting with no known time is sent with time 0 and gives way to any that has one.
- **Unknown names and values** come from a newer version of some app. They are ignored, and never overwritten or deleted because of that.
- **"Only on this device"** (`here` on the appearance's record) keeps it from being sent or replaced. Turning it off takes the account's.
- **Versions 1.3.0 to 1.5.0** sent the units as records of Blender's. Those are ignored now, and a device that updates sends its own once more, as shared ones.
- The email address and the choice about being emailed also belong to the account, but not to sync: they exist from sign-in ([backend.md](backend.md)).

## Storage

All synced records are in one `localStorage` key, `barefoot-blender-records` (`src/sync/store.ts`).

- **Why one key:** `localStorage` saves one key whole or not at all. Whether a record still waits to be sent is a field of the record, so a change and its note can't be saved apart. A pulled page and the place read up to are one write too.
- **Why not IndexedDB:** it can only be read asynchronously. The calculators read settings before the first render, and would show defaults first or need a loading screen. A change made just before a tab closes could be lost.
- **Two tabs:** a tab reads the key and merges before each write. If two write at the same moment, the one whose change was lost still holds it and writes it back. Both tabs go by the same settings. The settings and session keys are saved field by field (`src/state/sharedStorage.ts`), so a tab puts nothing old over what was typed in the other.
- **No space:** if a page doesn't fit, nothing of it is applied and the next sync asks for it again.
- **The older keys** (`barefoot-blender-settings`, `barefoot-blender-session`) are still written, so an earlier version of the app finds everything.

If sync is switched off again after being on, a device with synced records lists its changes in `barefoot-blender-records-while-off`, with the time of each, and a later version with sync takes them in as made then.

## One Call

`POST /api/sync` sends up to 200 changes and returns up to 100 that other devices sent. `src/sync/transport.ts` has the shapes and limits for both sides.

- `X-Blender-Account` names the account the call is for. The server refuses it if the browser is now signed in to another.
- The same version sent twice is stored once, so a lost answer is safe to retry.
- A stamp used again with other content gets 409, and the device sends that record with a new stamp.
- A push the account has no room for gets 507 `storage-full`, and nothing of it is stored. The device then sends only its deletions, tries the rest once more if any went, and still takes what other devices sent. The rest waits, and the Account screen says so. An account may keep 5 MB of versions, counted in `blender_usage`. Deletions may go 250 KB past it. Versions up to 1.4.0 take 507 for a server fault and try again later.
- An entry the server can't store gets 422. It stays on the device, and the Account screen lists it.

Signing in starts syncing (Jonah, 2026-12-23), and the sign-in screen says first what is copied. Only an answer of `signed-in` does this. Two cases wait for the person:

- **The device last synced with another account.** Account asks before anything is copied. An account from before the move to the `barefoot` database no longer exists, so it doesn't count (`isFree` in `src/sync/records.ts`).
- **The device was already signed in without syncing,** as versions up to 1.6.1 allowed, or the start failed and the app was closed. Account shows "Start syncing this device".

Nobody should have to press "Sync now" (Jonah, 2026-12-23). A device syncs at start, a second after a change, and at once when it returns to view or online. In view it looks for changes every minute. The three Barefoot apps keep the same times, because they share the 100,000 requests a day of Cloudflare's free plan. Version 1.6.0 looks every 15 seconds while in use. A change made in Settings goes when Settings closes. Versions 1.3.0 to 1.5.0 wait 5 seconds and 5 minutes. One tab syncs at a time (`blender-sync` lock).

## Layout

| Path | What it holds |
| --- | --- |
| `worker/sync.ts` | The endpoint |
| `src/sync/values.ts` | What syncs, and the check each value must pass |
| `src/sync/records.ts` | The merge rules. Pure |
| `src/sync/store.ts` | The one key, and two tabs |
| `src/sync/call.ts`, `run.ts`, `service.ts` | One call, one sync, and when to sync |
| `src/sync/index.ts` | Joins the records to the settings and session stores |
| `src/state/units.ts` | Converts the entered numbers to a new unit |
| `src/sync/words.ts` | All of its wording |

## Adding a Setting

Add it to `SETTINGS` in `src/sync/values.ts`, with its default and its check. One that other Barefoot apps have too gets a `shared` name, once the other projects agree. An older version of the app holds a setting it doesn't know and tells the person to update. If two values are only right together, make them one entry.

## Trying It Locally

Follow Local Development in [backend.md](backend.md), and also set `SYNC_ENABLED=true` in `.dev.vars` and build with `ACCOUNTS=true SYNC=true`.
