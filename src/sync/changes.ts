/** What the person changed, read from the app's state before and after. */
import type { StandardBlendHistoryEntry } from "../state/session";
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

/** `dropped` gives the entries that fell off the end earlier: clearing the history deletes those too. */
export const historyChanges = (
  after: readonly StandardBlendHistoryEntry[],
  before: readonly StandardBlendHistoryEntry[],
  dropped: () => readonly string[]
): LocalChange[] => {
  if (after === before) return [];
  const known = new Set(before.map(({ id }) => id));
  const added = after.filter(({ id }) => !known.has(id));
  // The oldest entry makes room for a new one. That is no deletion.
  if (added.length > 0) return added.reverse().map(({ id, ...value }) => ({ kind: "blend", id, value }));
  const kept = new Set(after.map(({ id }) => id));
  const gone = [...known].filter((id) => !kept.has(id));
  return [...gone, ...(after.length === 0 && gone.length > 0 ? dropped() : [])].map((id) => ({ kind: "blend", id, deleted: true }));
};
