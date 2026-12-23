/**
 * POST /api/sync: one call pushes a device's changes and pulls what the account has after the
 * device's cursor.
 *
 * The server stores every pushed record version as it arrived and decides nothing about it. Choosing
 * between versions is the devices' job (docs/sync.md). The same version pushed twice is stored once.
 *
 * Request:  { deviceId, cursor, changes: [{ kind, id, hlc, deleted, body }], shared: [{ name, value, changedAt }] },
 *           body a string or null, with the account the call is for in the X-Blender-Account header
 * Response: { accepted, cursor, changes: [{ seq, kind, id, hlc, deviceId, deleted, body }], more, shared }
 *
 * `shared` holds the settings of all three Barefoot apps (shared.ts). Of those the server does choose:
 * the newest change stays, and the answer has what is stored.
 */
import type { Env } from "./env";
import { error, isSameOrigin, json, readBearer, readJson } from "./http";
import { currentSession } from "./sessions";
import { readSharedChanges, sharedSettings, storingShared } from "./shared";
import { authEnabled, clientKey, withinLimit, type Deps } from "./auth";
import {
  ACCOUNT_HEADER,
  DELETABLE_KINDS,
  MAX_BODY_BYTES,
  MAX_CHANGES_PER_PUSH,
  MAX_REQUEST_BYTES,
  PULL_PAGE,
  SYNC_KINDS,
  type PushedChange,
  type SyncPage,
  type SyncRequest,
  type VersionKey,
} from "../src/sync/transport";

const ID_PATTERN = /^[A-Za-z0-9_:.-]{1,128}$/;
/** Format check only; the server does not interpret the clock. */
const HLC_PATTERN = /^[0-9A-Za-z:._-]{1,64}$/;

/**
 * What one account may keep here, in bytes (blender_usage). Every change is kept as a version, about 200
 * bytes for a setting and 1 or 2 KB for a blend, so this is many years of use. It is there for a script.
 */
const STORAGE_LIMIT = 5_000_000;
/** Deletions make room but are kept too, so they may go this far past the limit. */
const DELETIONS_BEYOND = 250_000;

/** What is wrong with a request: a code for its shape, or the one entry that cannot be stored and why. */
type RequestProblem = string | { readonly entry: VersionKey; readonly reason: "too-large" | "invalid" };

export function syncEnabled(env: Env): boolean {
  return authEnabled(env) && env.SYNC_ENABLED === "true";
}

/** The change as stored, or why it cannot be. */
function readChange({ kind, id, hlc, deleted, body }: Readonly<Record<string, unknown>>): PushedChange | "too-large" | "invalid" {
  if (typeof kind !== "string" || !(SYNC_KINDS as readonly string[]).includes(kind)) return "invalid";
  if (typeof id !== "string" || !ID_PATTERN.test(id) || typeof hlc !== "string" || !HLC_PATTERN.test(hlc)) return "invalid";
  if (deleted === true) {
    return DELETABLE_KINDS.includes(kind) && (body === undefined || body === null) ? { kind, id, hlc, deleted, body: null } : "invalid";
  }
  // The server stores the text exactly as sent and never parses it, so no value inside can be
  // rounded or reformatted on the way through.
  if (deleted !== false || typeof body !== "string") return "invalid";
  return new TextEncoder().encode(body).length > MAX_BODY_BYTES ? "too-large" : { kind, id, hlc, deleted, body };
}

/** Validates a request; returns the first problem found. */
function parseSyncRequest(value: unknown): SyncRequest | { readonly problem: RequestProblem } {
  const problem = (code: RequestProblem) => ({ problem: code });
  if (typeof value !== "object" || value === null) return problem("invalid-body");
  const input = value as Record<string, unknown>;
  if (typeof input.deviceId !== "string" || !ID_PATTERN.test(input.deviceId)) return problem("invalid-device");
  if (typeof input.cursor !== "number" || !Number.isSafeInteger(input.cursor) || input.cursor < 0) return problem("invalid-cursor");
  const rawChanges = input.changes ?? [];
  if (!Array.isArray(rawChanges)) return problem("invalid-changes");
  if (rawChanges.length > MAX_CHANGES_PER_PUSH) return problem("too-many-changes");
  const changes: PushedChange[] = [];
  for (const raw of rawChanges as unknown[]) {
    if (typeof raw !== "object" || raw === null) return problem("invalid-change");
    const { kind, id, hlc } = raw as Record<string, unknown>;
    if (typeof kind !== "string" || typeof id !== "string" || typeof hlc !== "string") return problem("invalid-change");
    const change = readChange(raw as Record<string, unknown>);
    if (typeof change === "string") return problem({ entry: { kind, id, hlc }, reason: change });
    changes.push(change);
  }
  const shared = readSharedChanges(input.shared);
  if (shared === null) return problem("invalid-shared");
  return { deviceId: input.deviceId, cursor: input.cursor, changes, shared };
}

interface VersionRow {
  seq: number;
  kind: string;
  record_id: string;
  hlc: string;
  device_id: string;
  deleted: number;
  body: string | null;
}

/**
 * Changes whose key (kind, record ID, clock stamp, device) is already stored with other content. An
 * identical retry is not a conflict.
 */
async function conflictingVersions(env: Env, userId: string, request: SyncRequest): Promise<VersionKey[]> {
  const { results } = await env.DB.prepare(
    `SELECT stored.kind AS kind, stored.record_id AS id, stored.hlc AS hlc FROM json_each(?2) AS sent
      CROSS JOIN blender_versions AS stored ON stored.user_id = ?1 AND stored.kind = sent.value ->> 'kind' AND stored.record_id = sent.value ->> 'id'
        AND stored.hlc = sent.value ->> 'hlc' AND stored.device_id = ?3
      WHERE stored.deleted IS NOT (sent.value ->> 'deleted') OR stored.body IS NOT (sent.value ->> 'body')`,
  )
    .bind(userId, JSON.stringify(request.changes), request.deviceId)
    .all<{ kind: string; id: string; hlc: string }>();
  return results.map(({ kind, id, hlc }) => ({ kind, id, hlc }));
}

/** Keys that appear more than once in one push with different content. */
function repeatedKeys(request: SyncRequest): VersionKey[] {
  const seen = new Map<string, PushedChange>();
  const conflicts: VersionKey[] = [];
  for (const change of request.changes) {
    const { kind, id, hlc } = change;
    const key = JSON.stringify([kind, id, hlc]);
    const earlier = seen.get(key);
    if (earlier === undefined) seen.set(key, change);
    else if (earlier.deleted !== change.deleted || earlier.body !== change.body) conflicts.push({ kind, id, hlc });
  }
  return conflicts;
}

/**
 * The statements that store a push, for one transaction. CROSS JOIN keeps SQLite, which has no
 * statistics here, from reading everything the account holds for each entry.
 *
 * Deletions go first. What was stored of a deleted record is removed, and a version of it that
 * arrives later is taken as sent and not stored: a device that had not heard of the deletion would
 * otherwise put the deleted record back here.
 *
 * A stored key with the same content is left as it is (a retry). One with other content, written by a
 * request racing this one, sets deleted to 2, which the table's CHECK refuses, so nothing from this
 * push is stored.
 */
function storing(env: Env, userId: string, request: SyncRequest, now: number) {
  const changes = JSON.stringify(request.changes);
  const insert = (which: string) =>
    env.DB.prepare(
      `INSERT INTO blender_versions (user_id, kind, record_id, hlc, device_id, deleted, body, received_at)
      SELECT ?1, sent.value ->> 'kind', sent.value ->> 'id', sent.value ->> 'hlc', ?3, sent.value ->> 'deleted', sent.value ->> 'body', ?4
      FROM json_each(?2) AS sent WHERE ${which} ORDER BY sent.key
      ON CONFLICT (user_id, kind, record_id, hlc, device_id) DO UPDATE SET
        deleted = CASE WHEN excluded.deleted = blender_versions.deleted AND excluded.body IS blender_versions.body THEN blender_versions.deleted ELSE 2 END`,
    ).bind(userId, changes, request.deviceId, now);
  const deletions = request.changes.filter((change) => change.deleted);
  return [
    insert("sent.value ->> 'deleted' = 1"),
    insert(`sent.value ->> 'deleted' = 0
        AND NOT EXISTS (SELECT 1 FROM blender_versions AS gone
          WHERE gone.user_id = ?1 AND gone.kind = sent.value ->> 'kind' AND gone.record_id = sent.value ->> 'id' AND gone.deleted = 1)`),
    ...(deletions.length === 0
      ? []
      : [
          env.DB.prepare(
            `DELETE FROM blender_versions WHERE seq IN (
              SELECT stored.seq FROM json_each(?2) AS sent CROSS JOIN blender_versions AS stored
                ON stored.user_id = ?1 AND stored.kind = sent.value ->> 'kind' AND stored.record_id = sent.value ->> 'id' AND stored.deleted = 0)`,
          ).bind(userId, JSON.stringify(deletions)),
        ]),
  ];
}

/**
 * The last statement of a push that stores versions. It does nothing while the account is within its limit
 * with them. Past it, it stores a null that blender_usage refuses, so nothing from this push is stored. As
 * part of the transaction it also counts what other devices store at the same moment.
 */
function withinStorage(env: Env, userId: string, request: SyncRequest, limit: number) {
  const allowed = request.changes.every(({ deleted }) => deleted) ? limit + DELETIONS_BEYOND : limit;
  return env.DB.prepare("INSERT INTO blender_usage (user_id, bytes) SELECT user_id, NULL FROM blender_usage WHERE user_id = ? AND bytes > ?").bind(userId, allowed);
}

export async function routeSync(request: Request, env: Env, path: string[], deps: Deps): Promise<Response | null> {
  if (path[0] !== "sync") return null;
  if (path.length !== 1) return error(404, "not-found");
  if (!syncEnabled(env)) return error(503, "sync-disabled");
  if (request.method !== "POST") return error(405, "method-not-allowed", { allow: "POST" });
  // The iOS and Android apps send a bearer token instead of the browser's cookie, and no origin.
  if (readBearer(request) === null && !isSameOrigin(request, env.APP_ORIGIN)) return error(403, "cross-origin");

  // Before the session is looked up, like every account request (auth.ts).
  if (!(await withinLimit(env.ACCOUNT_LIMITER, `sync:${clientKey(request)}`))) return error(429, "rate-limited");
  const now = deps.now();
  const session = await currentSession(env, request, now);
  if (session === null) return error(401, "signed-out");
  // Another tab can have signed in to another account since the app looked. What this call carries is
  // for the account it names, so it goes no further under another.
  if (request.headers.get(ACCOUNT_HEADER) !== session.userId) return error(409, "account-changed");
  if (!(await withinLimit(env.SYNC_LIMITER, `sync:${session.userId}`))) return error(429, "rate-limited");

  const parsed = parseSyncRequest(await readJson(request, MAX_REQUEST_BYTES));
  if ("problem" in parsed) {
    if (typeof parsed.problem === "string") return error(400, parsed.problem);
    return json({ error: "entry-refused", ...parsed.problem }, 422);
  }

  const { shared = [] } = parsed;
  if (parsed.changes.length + shared.length > 0) {
    const repeated = repeatedKeys(parsed);
    if (repeated.length > 0) return json({ error: "conflicting-version", conflicts: repeated }, 409);
    const conflicts = await conflictingVersions(env, session.userId, parsed);
    if (conflicts.length > 0) return json({ error: "conflicting-version", conflicts }, 409);
    try {
      await env.DB.batch([
        ...storing(env, session.userId, parsed, now),
        ...storingShared(env, session.userId, shared, now),
        // Shared settings alone always go: there are only a few of them.
        ...(parsed.changes.length === 0 ? [] : [withinStorage(env, session.userId, parsed, deps.storageLimit ?? STORAGE_LIMIT)]),
      ]);
    } catch (cause) {
      if (cause instanceof Error && /NOT NULL constraint failed: blender_usage/i.test(cause.message)) return error(507, "storage-full");
      if (!(cause instanceof Error) || !/CHECK constraint/i.test(cause.message)) throw cause;
      return json({ error: "conflicting-version", conflicts: await conflictingVersions(env, session.userId, parsed) }, 409);
    }
  }

  // The newest version at this moment bounds the page, so the cursor can move past this request's own
  // versions without skipping one another device stores while this runs.
  const latest = await env.DB.prepare("SELECT MAX(seq) AS seq FROM blender_versions WHERE user_id = ?")
    .bind(session.userId)
    .first<{ seq: number | null }>();
  const ceiling = latest?.seq ?? 0;
  const size = deps.pullPage ?? PULL_PAGE;
  // Only what this very request carries is left out, not every version with this device's ID: a phone
  // restored from another's backup shares its ID, and each needs the other's changes.
  const own = JSON.stringify(parsed.changes.map(({ kind, id, hlc }) => JSON.stringify([kind, id, hlc])));
  const { results } = await env.DB.prepare(
    `SELECT seq, kind, record_id, hlc, device_id, deleted, body FROM blender_versions
      WHERE user_id = ? AND seq > ? AND seq <= ? AND NOT (device_id = ? AND json_array(kind, record_id, hlc) IN (SELECT value FROM json_each(?)))
      ORDER BY seq LIMIT ?`,
  )
    .bind(session.userId, parsed.cursor, ceiling, parsed.deviceId, own, size + 1)
    .all<VersionRow>();
  const more = results.length > size;
  const page = more ? results.slice(0, size) : results;

  return json({
    accepted: parsed.changes.length,
    cursor: more ? page[page.length - 1]!.seq : Math.max(parsed.cursor, ceiling),
    more,
    changes: page.map((row) => ({
      seq: row.seq,
      kind: row.kind,
      id: row.record_id,
      hlc: row.hlc,
      deviceId: row.device_id,
      deleted: row.deleted === 1,
      body: row.body,
    })),
    shared: await sharedSettings(env, session.userId),
  } satisfies SyncPage);
}
