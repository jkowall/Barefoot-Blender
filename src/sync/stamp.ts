/**
 * Hybrid logical clock stamps, the same form Barefoot Choptima uses. A stamp is
 * `${milliseconds, 13 digits}-${counter, 4 hex digits}-${device ID}`. The first two parts have a fixed
 * width, so stamps compare as plain strings. Versions of a record are ordered by stamp and never by a
 * date the record holds, because device clocks are wrong.
 */
const STAMP = /^(\d{13})-([0-9a-f]{4})-([a-z0-9]{1,40})$/;
const MAX_MS = 9_999_999_999_999;
export const DAY_MS = 86_400_000;

export const formatStamp = (ms: number, counter: number, deviceId: string): string =>
  `${String(ms).padStart(13, "0")}-${counter.toString(16).padStart(4, "0")}-${deviceId}`;

/** The stamp's milliseconds, or undefined for text that is not a stamp. */
export const stampMs = (stamp: string): number | undefined => {
  const ms = STAMP.exec(stamp)?.[1];
  return ms === undefined ? undefined : Number(ms);
};

export const isAhead = (stamp: string, now: number): boolean => (stampMs(stamp) ?? 0) > now + DAY_MS;

/** A stamp of this device that is later than `now`, or just after `last` when the clock is behind it. */
export const nextStamp = (last: string | undefined, now: number, deviceId: string): string => {
  const wall = Math.min(MAX_MS, Math.max(0, Math.trunc(now)));
  const match = last === undefined ? null : STAMP.exec(last);
  if (match === null || wall > Number(match[1])) return formatStamp(wall, 0, deviceId);
  const ms = Number(match[1]);
  const counter = parseInt(match[2] ?? "0", 16) + 1;
  return counter > 0xffff ? formatStamp(Math.min(MAX_MS, ms + 1), 0, deviceId) : formatStamp(ms, counter, deviceId);
};

/** The time in a stamp for something nobody kept the time of. */
export const LEGACY_MS = 1;

/** For what was saved before stamps existed. Any later change is newer than it, on any device. */
export const legacyStamp = (order: number, deviceId: string): string => formatStamp(LEGACY_MS, order, deviceId);
