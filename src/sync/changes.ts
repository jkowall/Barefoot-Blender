/** What the person changed, read from the app's state before and after. */
import { CLEARED_HISTORY, type StandardBlendHistoryEntry } from "../state/session";
import type { SettingsSnapshot } from "../state/settings";
import type { LocalChange } from "./records";
import { SETTINGS, canonical } from "./values";

export const settingsChanges = (after: SettingsSnapshot, before: SettingsSnapshot): LocalChange[] => {
  const changes: LocalChange[] = [];
  for (const [id, rule] of Object.entries(SETTINGS)) {
    const value = rule.read(after);
    if (canonical(value) !== canonical(rule.read(before))) changes.push({ kind: "setting", id, value });
  }
  if (after.customGases === before.customGases) return changes;
  const earlier = new Map(before.customGases.map((gas) => [gas.id, gas]));
  for (const { id, name, o2, he } of after.customGases) {
    const gas = earlier.get(id);
    earlier.delete(id);
    if (gas?.name !== name || gas.o2 !== o2 || gas.he !== he) changes.push({ kind: "gas", id, value: { name, o2, he } });
  }
  return [...changes, ...[...earlier.keys()].map((id): LocalChange => ({ kind: "gas", id, deleted: true }))];
};

export const nameChanges = (after: string, before: string): LocalChange[] =>
  after === before ? [] : [{ kind: "setting", id: "name", value: after }];

export const historyChanges = (
  after: readonly StandardBlendHistoryEntry[],
  before: readonly StandardBlendHistoryEntry[]
): LocalChange[] => {
  if (after === before) return [];
  // Removing the last entry shown leaves an empty list too, and is not this.
  if (after === CLEARED_HISTORY) return [{ kind: "blend", clear: true }];
  const known = new Map(before.map((entry) => [entry.id, entry]));
  // New ones, and those whose analysis changed.
  const written = after
    .filter((entry) => {
      const earlier = known.get(entry.id);
      return earlier !== entry && canonical(earlier) !== canonical(entry);
    })
    .reverse()
    .map(({ id, ...value }): LocalChange => ({ kind: "blend", id, value }));
  // The oldest entry makes room for a new one. That is no deletion.
  if (after.some(({ id }) => !known.has(id))) return written;
  const kept = new Set(after.map(({ id }) => id));
  return [...written, ...[...known.keys()].filter((id) => !kept.has(id)).map((id): LocalChange => ({ kind: "blend", id, deleted: true }))];
};
