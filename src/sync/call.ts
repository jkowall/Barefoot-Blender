/**
 * One sync call to the Worker, and what came of it. An answer counts only when it is a page of the
 * right shape. Anything else changes nothing here.
 */
import type { FetchLike } from "../auth/client";
import type { Batch, UnsentReason } from "./records";
import { ACCOUNT_HEADER, type PulledChange, type SharedSetting, type SyncPage, type SyncRequest, type VersionKey } from "./transport";

export type CallResult =
  | { kind: "page"; page: SyncPage }
  /** The server stored nothing of the batch because of this one entry. */
  | { kind: "entry-refused"; entry: VersionKey; reason: UnsentReason }
  /** The server holds these stamps with other content. */
  | { kind: "conflicting-version"; conflicts: readonly VersionKey[] }
  /** The account holds all it may, so nothing of the batch was stored. */
  | { kind: "full" }
  | { kind: "account-changed" | "signed-out" | "rate-limited" | "off" | "offline" | "server" };

export type SyncCall = (batch: Batch) => Promise<CallResult>;

export type CallOptions = { fetch?: FetchLike; base?: string; timeoutMs?: number };

/** Long enough for a full request and page on a slow connection at a dive site. */
export const CALL_TIMEOUT_MS = 60_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isKey = (value: unknown): value is VersionKey =>
  isRecord(value) && [value.kind, value.id, value.hlc].every((part) => typeof part === "string");

const isShared = (value: unknown): value is SharedSetting =>
  isRecord(value) && typeof value.name === "string" && "value" in value && Number.isSafeInteger(value.changedAt);

const isChange = (value: unknown): value is PulledChange =>
  isRecord(value) &&
  isKey(value) &&
  Number.isSafeInteger((value as Record<string, unknown>).seq) &&
  typeof (value as Record<string, unknown>).deviceId === "string" &&
  typeof (value as Record<string, unknown>).deleted === "boolean" &&
  ((value as Record<string, unknown>).body === null || typeof (value as Record<string, unknown>).body === "string");

/** The page, or undefined when the answer is not one for this batch. */
const pageFrom = (body: unknown, batch: Batch): SyncPage | undefined => {
  if (!isRecord(body) || body.accepted !== batch.changes.length || typeof body.more !== "boolean") return undefined;
  if (!Array.isArray(body.changes) || !body.changes.every(isChange)) return undefined;
  const { cursor, shared } = body;
  if (shared !== undefined && !(Array.isArray(shared) && shared.every(isShared))) return undefined;
  if (typeof cursor !== "number" || !Number.isSafeInteger(cursor) || cursor < batch.cursor) return undefined;
  // One that says more is to come and moves nowhere would be asked for forever.
  if (body.more && cursor === batch.cursor) return undefined;
  return { accepted: batch.changes.length, cursor, more: body.more, changes: body.changes, shared };
};

const resultFrom = (status: number, body: unknown, batch: Batch): CallResult => {
  if (status === 200) {
    const page = pageFrom(body, batch);
    return page === undefined ? { kind: "server" } : { kind: "page", page };
  }
  const answer = isRecord(body) ? body : {};
  if (status === 401) return { kind: "signed-out" };
  if (status === 429) return { kind: "rate-limited" };
  if (status === 503 && (answer.error === "sync-disabled" || answer.error === "accounts-disabled")) return { kind: "off" };
  if (status === 507 && answer.error === "storage-full") return { kind: "full" };
  if (status === 409 && answer.error === "account-changed") return { kind: "account-changed" };
  if (status === 409 && answer.error === "conflicting-version" && Array.isArray(answer.conflicts) && answer.conflicts.every(isKey)) {
    return { kind: "conflicting-version", conflicts: answer.conflicts };
  }
  const { entry, reason } = answer;
  if (status === 422 && isKey(entry) && (reason === "too-large" || reason === "invalid")) {
    const sent = batch.changes.some(({ kind, id, hlc }) => kind === entry.kind && id === entry.id && hlc === entry.hlc);
    if (sent) return { kind: "entry-refused", entry, reason };
  }
  return { kind: "server" };
};

export const createSyncCall = (options: CallOptions = {}): SyncCall => {
  // Called through a wrapper: the browser's fetch refuses to run detached from the window.
  const fetchImpl: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  return async (batch) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? CALL_TIMEOUT_MS);
    // The apps' own networking takes no abort signal, so the wait is ended here too.
    const givenUp = new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(new Error("timeout"))));
    const { deviceId, cursor, changes } = batch;
    const shared = batch.shared.map(({ name, value, changedAt }) => ({ name, value, changedAt }));
    const whole = async (): Promise<CallResult> => {
      const response = await fetchImpl(`${options.base ?? "/api"}/sync`, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { accept: "application/json", "content-type": "application/json", [ACCOUNT_HEADER]: batch.accountId },
        body: JSON.stringify({ deviceId, cursor, changes, shared } satisfies SyncRequest),
        signal: controller.signal
      });
      const text = await response.text();
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
      return resultFrom(response.status, body, batch);
    };
    try {
      return await Promise.race([whole(), givenUp]);
    } catch {
      return { kind: "offline" };
    } finally {
      clearTimeout(timer);
    }
  };
};
