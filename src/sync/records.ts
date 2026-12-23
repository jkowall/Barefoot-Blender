/**
 * The synced records of this device and the rules that merge them (docs/sync.md). Pure: every
 * function returns a new set and takes the clock reading as a parameter.
 *
 * A record and the note that it must be sent are one thing: it waits to be sent while `sent` does not
 * name the current pairing with an account. So the two can never be saved apart.
 */
import type { StandardBlendHistoryEntry } from "../state/session";
import type { GasDefinition } from "../state/settings";
import { formatStamp, isAhead, legacyStamp, nextStamp, stampMs } from "./stamp";
import {
  DELETABLE_KINDS,
  MAX_BODY_BYTES,
  MAX_CHANGES_PER_PUSH,
  MAX_REQUEST_BYTES,
  SYNC_KINDS,
  type PushedChange,
  type SyncKind,
  type SyncPage,
  type VersionKey
} from "./transport";
import { BUILT_IN_GAS, SETTINGS, canonical, checkValue, type BlendValue, type GasValue, type SyncedSettings } from "./values";

/** How many blends the history shows. */
export const HISTORY_LIMIT = 30;
/** How many are kept behind those, so that removing one shows the next, the same on every device. */
export const HISTORY_KEPT = 200;
/** A value typed this long ago counts as finished, in case the app closed while Settings was open. */
export const TYPING_MS = 10 * 60_000;

export type UnsentReason = "too-large" | "invalid";

export type SyncRecord = {
  hlc: string;
  /**
   * deleted: gone for good, on every device.
   * dropped: too old to keep even behind the history shown. Not a deletion, and never sent as one.
   * hidden: Bank 36 was removed before this version. Only this device knows, and only it leaves it out.
   */
  state?: "deleted" | "dropped" | "hidden";
  value?: unknown;
  /**
   * For a setting changed on another device: the value this device had, until the person closes the notice
   * that says so. Versions 1.3.0 to 1.5.0 go on using it until the person takes the new one.
   */
  use?: unknown;
  /** The pairing whose account has this version. */
  sent?: string;
  /** Why it stays on this device. */
  unsent?: UnsentReason;
  /** When it was typed in Settings, while that is still open: it may be half a value, so no tab sends it. */
  typing?: number;
};

/** This device's pairing with an account. Every change to it raises `rev`, so tabs agree on the latest. */
export type Pairing = {
  id: string;
  accountId: string;
  rev: number;
  cursor: number;
  /** When a sync last finished. Absent until the first one does. */
  syncedAt?: number;
};

export type HeldReason = "newer" | "ahead" | "invalid";
/** A pulled version that could not be used, kept as it came. */
export type HeldChange = PushedChange & { reason: HeldReason; pairing: string };

export type RecordSet = {
  v: 1;
  deviceId: string;
  /** The latest stamp made or applied here. */
  clock?: string;
  records: Record<string, SyncRecord>;
  held: Record<string, HeldChange>;
  pairing?: Pairing;
};

export const keyOf = (kind: string, id: string): string => `${kind}/${id}`;
const splitKey = (key: string): { kind: SyncKind; id: string } => {
  const slash = key.indexOf("/");
  return { kind: key.slice(0, slash) as SyncKind, id: key.slice(slash + 1) };
};

const byteLength = (text: string): number => new TextEncoder().encode(text).length;
const bodyOf = (value: unknown): string => JSON.stringify({ v: 1, value });
/** Whether the record still holds what was sent. A stamp alone does not say so: two tabs can make the same one. */
const isStill = (record: SyncRecord | undefined, { hlc, deleted, body }: PushedChange): record is SyncRecord =>
  record?.hlc === hlc && (deleted ? record.state === "deleted" : record.state === undefined && bodyOf(record.value) === body);
const later = (a: string | undefined, b: string): string => (a === undefined || b > a ? b : a);

/** The stamp that places a blend in the history: the one it was added with, not that of its last edit. */
const madeOf = ({ hlc, value }: SyncRecord): string => (value as BlendValue | undefined)?.made ?? hlc;

// Merging

/** The version that stays. The same whichever comes first, and when one comes twice. */
export const mergeRecord = (a: SyncRecord, b: SyncRecord, pairing: string | undefined): SyncRecord => {
  const sentTo = [a.sent, b.sent];
  const sent = pairing !== undefined && sentTo.includes(pairing) ? pairing : (b.sent ?? a.sent);
  for (const state of ["deleted", "dropped"] as const) {
    if (a.state !== state && b.state !== state) continue;
    const hlc = a.state !== state ? b.hlc : b.state !== state ? a.hlc : later(a.hlc, b.hlc);
    // A deletion the account already has need not be sent again. A live version it has is no such thing.
    const known = state === "dropped" ? sent : [a, b].find((it) => it.state === state && it.sent !== undefined && it.sent === pairing)?.sent;
    return { hlc, state, ...(known === undefined ? {} : { sent: known }) };
  }
  if (a.hlc !== b.hlc) return a.hlc > b.hlc ? a : b;
  // One stamp with two contents: a phone restored from another's backup shares its device ID.
  const [textA, textB] = [canonical(a.value), canonical(b.value)];
  if (textA !== textB) return textA > textB ? a : b;
  const unsent = a.unsent ?? b.unsent;
  return { ...b, ...(sent === undefined ? {} : { sent }), ...(unsent === undefined ? {} : { unsent }) };
};

const isSuperseded = (set: RecordSet, held: HeldChange): boolean => {
  const record = set.records[keyOf(held.kind, held.id)];
  if (held.pairing !== set.pairing?.id) return true;
  if (record === undefined) return false;
  return record.state === "deleted" || (!held.deleted && record.hlc >= held.hlc);
};

/** What must hold after every change: history within its limit, and nothing held that no longer matters. */
const settle = (set: RecordSet): RecordSet => {
  const records = { ...set.records };
  Object.entries(records)
    .filter(([key, record]) => key.startsWith("blend/") && record.state === undefined)
    .sort(([, a], [, b]) => (madeOf(a) < madeOf(b) ? 1 : -1))
    .slice(HISTORY_KEPT)
    .forEach(([key, { hlc, sent }]) => {
      // One that waits to be sent stays until it is. Then it is remembered, so that clearing the history can
      // delete it on the server too.
      if (set.pairing === undefined) delete records[key];
      else if (sent === set.pairing.id) records[key] = { hlc, state: "dropped", sent };
    });
  const next = { ...set, records };
  const held = Object.fromEntries(Object.entries(set.held).filter(([, change]) => !isSuperseded(next, change)));
  return { ...next, held };
};

/** Without what was deleted here. A deleted Bank 36 stays out of this device's list, as one removed before sync does. */
const withoutDeletions = ({ records, deviceId }: RecordSet): RecordSet["records"] => {
  const left = Object.fromEntries(Object.entries(records).filter(([, { state }]) => state !== "deleted" && state !== "dropped"));
  const builtIn = keyOf("gas", BUILT_IN_GAS.id);
  if (records[builtIn]?.state === "deleted") left[builtIn] = { hlc: formatStamp(0, 0, deviceId), state: "hidden" };
  return left;
};

/** Two copies of one device's records, as when two tabs wrote at the same moment. */
export const mergeSets = (mine: RecordSet, stored: RecordSet): RecordSet => {
  const pairing =
    mine.pairing !== undefined && (stored.pairing === undefined || mine.pairing.rev > stored.pairing.rev)
      ? mine.pairing
      : stored.pairing;
  // One copy may be from before the device was paired, with the deletions that `pair` left behind.
  const recordsOf = (set: RecordSet): RecordSet["records"] => (set.pairing?.id === pairing?.id ? set.records : withoutDeletions(set));
  const records = { ...recordsOf(mine) };
  for (const [key, record] of Object.entries(recordsOf(stored))) {
    const own = records[key];
    records[key] = own === undefined ? record : mergeRecord(own, record, pairing?.id);
  }
  const clock = mine.clock === undefined ? stored.clock : later(stored.clock, mine.clock);
  return settle({ ...stored, records, held: { ...mine.held, ...stored.held }, pairing, clock });
};

// Changes made on this device

/** `clear` deletes the whole history, with the entries that are no longer shown. */
export type LocalChange = ({ kind: SyncKind; id: string } & ({ value: unknown } | { deleted: true })) | { kind: "blend"; clear: true };

/** A new stamp for this record. A clock that once ran far ahead holds back only what it stamped. */
const stampFor = (set: RecordSet, current: SyncRecord | undefined, now: number): string => {
  const clock = set.clock !== undefined && !isAhead(set.clock, now) ? set.clock : undefined;
  const last = current === undefined ? clock : later(clock, current.hlc);
  return nextStamp(last, now, set.deviceId);
};

export const change = (set: RecordSet, changes: readonly LocalChange[], now: number, isTyping = false): RecordSet => {
  const next = { ...set, records: { ...set.records } };
  const single = changes.flatMap((item) =>
    "clear" in item
      ? Object.keys(set.records).filter((key) => key.startsWith("blend/")).map((key) => ({ ...splitKey(key), deleted: true as const }))
      : [item]
  );
  for (const item of single) {
    const key = keyOf(item.kind, item.id);
    const current = next.records[key];
    // A deletion is final, also when this device had not heard of it before the edit.
    if (current?.state === "deleted") continue;
    const hlc = stampFor(next, current, now);
    next.clock = later(next.clock !== undefined && isAhead(next.clock, now) ? undefined : next.clock, hlc);
    if ("deleted" in item) {
      next.records[key] = { hlc, state: "deleted" };
      continue;
    }
    let { value } = item;
    if (item.kind === "gas") value = { ...(value as object), made: (current?.value as GasValue | undefined)?.made ?? hlc };
    if (item.kind === "blend" && current !== undefined) value = { ...(value as object), made: madeOf(current) };
    next.records[key] = { hlc, value, ...unsendable(item.kind, item.id, value), ...(isTyping ? { typing: now } : {}) };
  }
  return settle(next);
};

const unsendable = (kind: SyncKind, id: string, value: unknown): { unsent?: UnsentReason } => {
  // Checked as the other devices will read it: JSON has no NaN and no undefined.
  const body = bodyOf(value);
  if (checkValue(kind, id, (JSON.parse(body) as { value?: unknown }).value) !== "ok" || !/^[A-Za-z0-9_:.-]{1,128}$/.test(id)) return { unsent: "invalid" };
  return byteLength(body) > MAX_BODY_BYTES ? { unsent: "too-large" } : {};
};

/** What was typed before `until` is finished, and may be sent. */
export const finishTyping = (set: RecordSet, until: number): RecordSet => {
  if (!Object.values(set.records).some(({ typing }) => typing !== undefined && typing <= until)) return set;
  const finished = ({ typing, ...record }: SyncRecord): SyncRecord => (typing === undefined || typing <= until ? record : { ...record, typing });
  return { ...set, records: Object.fromEntries(Object.entries(set.records).map(([key, record]) => [key, finished(record)])) };
};

/** The person has seen which settings other devices changed. */
export const settingsSeen = (set: RecordSet): RecordSet => ({
  ...set,
  records: Object.fromEntries(
    Object.entries(set.records).map(([key, record]) => {
      const { use, ...rest } = record;
      return [key, use === undefined ? record : rest];
    })
  )
});

// What the app shows

const isLive = (record: SyncRecord | undefined): record is SyncRecord => record !== undefined && record.state === undefined;

/** The latest value of a setting, from any device. */
export const settingValue = (set: RecordSet, id: string): unknown => {
  const record = set.records[keyOf("setting", id)];
  return record === undefined ? SETTINGS[id]?.untouched : record.value;
};

/** The value from before another device changed it, while the person has not been told. Else the latest. */
export const settingBefore = (set: RecordSet, id: string): unknown => {
  // Not `??`: null is a cleared number.
  const before = set.records[keyOf("setting", id)]?.use;
  return before === undefined ? settingValue(set, id) : before;
};

export const gasesOf = (set: RecordSet): GasDefinition[] => {
  const gases = Object.entries(set.records)
    .filter(([key, record]) => key.startsWith("gas/") && isLive(record))
    .map(([key, record]) => ({ ...(record.value as GasValue), id: splitKey(key).id }));
  if (set.records[keyOf("gas", BUILT_IN_GAS.id)] === undefined) gases.push({ ...BUILT_IN_GAS, made: "" });
  const place = ({ id, made }: { id: string; made: string }): string => `${id === BUILT_IN_GAS.id ? 0 : 1} ${made} ${id}`;
  return gases.sort((a, b) => (place(a) < place(b) ? -1 : 1)).map(({ id, name, o2, he }) => ({ id, name, o2, he }));
};

/**
 * Newest first, by the stamp each was added with. Those made while the clock was far ahead come last: they would otherwise keep
 * every new blend off the list until their date.
 */
export const historyOf = (set: RecordSet, now: number): StandardBlendHistoryEntry[] =>
  Object.entries(set.records)
    .filter(([key, record]) => key.startsWith("blend/") && isLive(record))
    .sort(([, a], [, b]) => Number(isAhead(madeOf(a), now)) - Number(isAhead(madeOf(b), now)) || (madeOf(a) < madeOf(b) ? 1 : -1))
    .slice(0, HISTORY_LIMIT)
    .map(([key, record]) => {
      const entry: BlendValue = { ...(record.value as BlendValue) };
      delete entry.made;
      return { ...entry, id: splitKey(key).id };
    });

// From before this version

const settingsFrom = (settings: Partial<SyncedSettings>, deviceId: string): RecordSet["records"] =>
  Object.fromEntries(
    Object.entries(SETTINGS).flatMap(([id, rule]) => {
      const value = rule.read(settings);
      if (value === undefined || canonical(value) === canonical(rule.untouched)) return [];
      return [[keyOf("setting", id), { hlc: legacyStamp(0, deviceId), value, ...unsendable("setting", id, value) }]];
    })
  );

/**
 * Takes in the settings that began to sync after this device made its records. Every later change makes
 * a record, so one without a record was set before that.
 */
export const adoptSettings = (set: RecordSet, settings: Partial<SyncedSettings>): RecordSet => ({
  ...set,
  records: { ...settingsFrom(settings, set.deviceId), ...set.records }
});

/**
 * The records of a device that has saved its settings and history only in the older form. Nobody knows
 * which of those values were chosen, so one equal to the default counts as untouched and is never sent.
 * The rest get a stamp older than any change made from now on.
 */
export const recordsFrom = (
  settings: Partial<SyncedSettings>,
  history: readonly StandardBlendHistoryEntry[],
  deviceId: string,
  now: number
): RecordSet => {
  const records: Record<string, SyncRecord> = {};
  const add = (kind: SyncKind, id: string, hlc: string, value: unknown): void => {
    records[keyOf(kind, id)] = { hlc, value, ...unsendable(kind, id, value) };
  };
  Object.assign(records, settingsFrom(settings, deviceId));
  const gases = settings.customGases ?? [BUILT_IN_GAS];
  gases.forEach(({ id, name, o2, he }, index) => {
    const made = legacyStamp(index + 1, deviceId);
    if (id !== BUILT_IN_GAS.id || canonical({ name, o2, he }) !== canonical({ name: BUILT_IN_GAS.name, o2: BUILT_IN_GAS.o2, he: BUILT_IN_GAS.he })) {
      add("gas", id, made, { name, o2, he, made });
    }
  });
  if (!gases.some(({ id }) => id === BUILT_IN_GAS.id)) {
    // Removed at some time nobody recorded. Another device may have made it a gas of its own since, so
    // this is not sent as a deletion.
    records[keyOf("gas", BUILT_IN_GAS.id)] = { hlc: formatStamp(0, 0, deviceId), state: "hidden" };
  }
  // Their dates only place them in the list. The order they had is kept.
  let last: string | undefined;
  for (const { id, ...value } of [...history].reverse()) {
    const made = Date.parse(value.createdAt);
    last = nextStamp(last, Number.isNaN(made) ? 1 : Math.min(made, now), deviceId);
    add("blend", id, last, value);
  }
  return settle({ v: 1, deviceId, records, held: {} });
};

// Syncing

/**
 * Pairs this device with an account. What was deleted here before is no decision about that account's
 * own gases and blends, so those deletions stay behind.
 */
export const pair = (set: RecordSet, accountId: string, id: string): RecordSet => ({
  ...set,
  records: withoutDeletions(set),
  held: {},
  pairing: { id, accountId, rev: (set.pairing?.rev ?? 0) + 1, cursor: 0 }
});

const isWaiting = (set: RecordSet, { state, sent, unsent, typing }: SyncRecord): boolean =>
  set.pairing !== undefined && sent !== set.pairing.id && unsent === undefined && typing === undefined && state !== "dropped" && state !== "hidden";

export const waitingCount = (set: RecordSet): number => Object.values(set.records).filter((record) => isWaiting(set, record)).length;

export type Batch = { pairing: string; accountId: string; deviceId: string; cursor: number; changes: PushedChange[] };

/** What of the waiting changes to send. A full account takes only deletions, which make room. */
export type Sending = "all" | "deletions" | "nothing";

/** The oldest changes that wait, as many as fit in one call. */
export const nextBatch = (set: RecordSet, pairing: Pairing, sending: Sending = "all"): Batch => {
  const changes: PushedChange[] = [];
  let room = MAX_REQUEST_BYTES / 2;
  const waiting = Object.entries(set.records)
    .filter(([, record]) => isWaiting(set, record) && (sending === "all" || (sending === "deletions" && record.state === "deleted")))
    .sort(([, a], [, b]) => (a.hlc < b.hlc ? -1 : 1));
  for (const [key, { hlc, state, value }] of waiting) {
    const deleted = state === "deleted";
    const entry: PushedChange = { ...splitKey(key), hlc, deleted, body: deleted ? null : bodyOf(value) };
    room -= byteLength(JSON.stringify(entry));
    if (changes.length > 0 && (room < 0 || changes.length === MAX_CHANGES_PER_PUSH)) break;
    changes.push(entry);
  }
  return { pairing: pairing.id, accountId: pairing.accountId, deviceId: set.deviceId, cursor: pairing.cursor, changes };
};

const readBody = (body: string): { v: number; value: unknown } | undefined => {
  try {
    const parsed = JSON.parse(body) as { v?: unknown; value?: unknown } | null;
    return typeof parsed?.v === "number" ? { v: parsed.v, value: parsed.value } : undefined;
  } catch {
    return undefined;
  }
};

/** The record a pulled version holds, or why it cannot be used. */
const readChange = ({ kind, id, hlc, deleted, body }: PushedChange, now: number): SyncRecord | HeldReason => {
  if (!(SYNC_KINDS as readonly string[]).includes(kind)) return "newer";
  if (stampMs(hlc) === undefined) return "invalid";
  if (isAhead(hlc, now)) return "ahead";
  if (deleted) return DELETABLE_KINDS.includes(kind) ? { hlc, state: "deleted" } : "invalid";
  const read = body === null ? undefined : readBody(body);
  if (read === undefined) return "invalid";
  if (read.v > 1) return "newer";
  const checked = read.v === 1 ? checkValue(kind, id, read.value) : "invalid";
  if (checked !== "ok") return checked === "unknown" ? "newer" : "invalid";
  return { hlc, value: read.value };
};

const takeIn = (set: RecordSet, incoming: readonly PushedChange[], pairing: string, now: number): RecordSet => {
  const next = { ...set, records: { ...set.records }, held: { ...set.held } };
  for (const { kind, id, hlc, deleted, body } of incoming) {
    const heldKey = canonical([kind, id, hlc, deleted]);
    const read = readChange({ kind, id, hlc, deleted, body }, now);
    if (typeof read === "string") {
      next.held[heldKey] = { kind, id, hlc, deleted, body, reason: read, pairing };
      continue;
    }
    delete next.held[heldKey];
    next.clock = later(next.clock, hlc);
    const key = keyOf(kind, id);
    const current = next.records[key];
    const theirs: SyncRecord = { ...read, sent: pairing };
    const merged = current === undefined ? theirs : mergeRecord(current, theirs, pairing);
    if (kind === "setting" && !SETTINGS[id]?.immediate && merged.value === theirs.value && merged.use === undefined) {
      // Units, prices and limits give the numbers on screen their meaning, so the person is told.
      const before = settingBefore(next, id);
      if (canonical(before) !== canonical(merged.value)) merged.use = before;
    }
    next.records[key] = merged;
  }
  return settle(next);
};

/** One answer of the server, applied whole: what was sent, what came, and how far this device has read. */
export const applyPage = (set: RecordSet, batch: Batch, page: SyncPage, now: number): RecordSet => {
  const { pairing } = set;
  if (pairing === undefined) return set;
  const records = { ...set.records };
  for (const sent of batch.changes) {
    const key = keyOf(sent.kind, sent.id);
    const record = records[key];
    // Changed again while the call ran, or in another tab: that version still waits.
    if (isStill(record, sent)) records[key] = { ...record, sent: batch.pairing };
  }
  const read = { ...pairing, rev: pairing.rev + 1, cursor: page.cursor };
  const next = takeIn({ ...set, records, pairing: read }, page.changes, pairing.id, now);
  return !page.more && waitingCount(next) === 0 ? { ...next, pairing: { ...read, syncedAt: now } } : next;
};

/** Looks again at what is held: the date may have come, or the app may be newer. */
export const retryHeld = (set: RecordSet, now: number): RecordSet =>
  set.pairing === undefined || Object.keys(set.held).length === 0 ? set : takeIn(set, Object.values(set.held), set.pairing.id, now);

export const refuse = (set: RecordSet, sent: PushedChange, reason: UnsentReason): RecordSet => {
  const key = keyOf(sent.kind, sent.id);
  const record = set.records[key];
  return isStill(record, sent) ? { ...set, records: { ...set.records, [key]: { ...record, unsent: reason } } } : set;
};

/** The server holds these stamps with other content, so they get new ones and go again. */
export const restamp = (set: RecordSet, conflicts: readonly VersionKey[], now: number): RecordSet => {
  const next = { ...set, records: { ...set.records } };
  for (const { kind, id, hlc } of conflicts) {
    const key = keyOf(kind, id);
    const record = next.records[key];
    if (record?.hlc !== hlc) continue;
    next.clock = later(next.clock, stampFor(next, record, now));
    next.records[key] = { ...record, hlc: next.clock };
  }
  return next;
};
