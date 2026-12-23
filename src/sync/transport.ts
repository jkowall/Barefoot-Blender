/**
 * What the sync client and the Worker agree on (docs/sync.md): the kinds, the limits, and the shape
 * of a call. No imports, so both sides can take it.
 */

/** One setting, one custom gas, one blend history entry. */
export const SYNC_KINDS = ["setting", "gas", "blend"] as const;
export type SyncKind = (typeof SYNC_KINDS)[number];
/** The kinds whose records can be deleted. */
export const DELETABLE_KINDS: readonly string[] = ["gas", "blend"];

export const MAX_REQUEST_BYTES = 1_048_576;
export const MAX_CHANGES_PER_PUSH = 200;
export const PULL_PAGE = 100;
/** The largest body, in UTF-8 bytes. */
export const MAX_BODY_BYTES = 65_536;

/** The header that names the account a call is for. */
export const ACCOUNT_HEADER = "x-blender-account";

/**
 * The settings every Barefoot app shares, and what each may hold. Null is a cleared one. The names and
 * values are agreed with Choptima and Planner: change none here alone.
 */
export const SHARED_SETTINGS: Readonly<Record<string, readonly string[] | "text">> = {
  name: "text",
  theme: ["dark", "sunlight", "device"],
  "units.pressure": ["bar", "psi"],
  "units.depth": ["m", "ft"],
  "units.temperature": ["c", "f"],
  "units.cylinder": ["l", "cuft"],
};
export const MAX_SHARED_TEXT = 80;

export const isSharedValue = (name: string, value: unknown): boolean => {
  const allowed = Object.entries(SHARED_SETTINGS).find(([known]) => known === name)?.[1];
  if (allowed === undefined) return false;
  if (value === null) return true;
  if (typeof value !== "string") return false;
  return allowed === "text" ? value !== "" && value === value.trim() && value.length <= MAX_SHARED_TEXT : allowed.includes(value);
};

/** A shared setting as this device last changed it. */
export interface SharedChange {
  readonly name: string;
  readonly value: string | null;
  /** Milliseconds since the epoch, or 0 when nobody kept the time. */
  readonly changedAt: number;
}

/** A shared setting as the account holds it. A newer version of any app can have written it. */
export interface SharedSetting {
  readonly name: string;
  readonly value: unknown;
  readonly changedAt: number;
}

/** Names one version of a record. */
export interface VersionKey {
  readonly kind: string;
  readonly id: string;
  readonly hlc: string;
}

/** One record version as it is sent. The body is JSON text, and a deletion has none. */
export interface PushedChange extends VersionKey {
  readonly deleted: boolean;
  readonly body: string | null;
}

/** One record version of a page. A newer version of the app can have pushed a kind this one does not know. */
export interface PulledChange extends PushedChange {
  readonly seq: number;
  readonly deviceId: string;
}

export interface SyncRequest {
  readonly deviceId: string;
  readonly cursor: number;
  readonly changes: readonly PushedChange[];
  /** Left out by versions up to 1.5.0. */
  readonly shared?: readonly SharedChange[];
}

/** Every answer to a call, a push's included. */
export interface SyncPage {
  readonly accepted: number;
  readonly cursor: number;
  readonly more: boolean;
  readonly changes: readonly PulledChange[];
  /** All the account's shared settings, after those of this call. Missing from a server older than this version. */
  readonly shared?: readonly SharedSetting[];
}
