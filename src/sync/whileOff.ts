/**
 * For a build with sync switched off again, on a device that has synced records. It keeps a list of what
 * the person changes meanwhile, so that a later build with sync takes those changes in instead of
 * undoing them.
 */
import { useSessionStore } from "../state/session";
import { useSettingsStore } from "../state/settings";
import { historyChanges, settingsChanges } from "./changes";
import type { LocalChange } from "./records";

const CHANGES_KEY = "barefoot-blender-records-while-off";

const read = (): LocalChange[] => {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(CHANGES_KEY) ?? "[]");
    return Array.isArray(value) ? (value as LocalChange[]) : [];
  } catch {
    return [];
  }
};

export const listChangesWhileOff = (): void => {
  const add = (changes: readonly LocalChange[]): void => {
    if (changes.length === 0) return;
    const isReplaced = ({ kind, id }: LocalChange): boolean => changes.some((change) => change.kind === kind && change.id === id);
    localStorage.setItem(CHANGES_KEY, JSON.stringify([...read().filter((change) => !isReplaced(change)), ...changes]));
  };
  useSettingsStore.subscribe((after, before) => add(settingsChanges(after, before)));
  useSessionStore.subscribe((after, before) =>
    add(historyChanges(after.standardBlendHistory, before.standardBlendHistory, () => []))
  );
};

/** The changes made while sync was off, once: `taken` forgets them after they are saved. */
export const changesWhileOff = (): { changes: LocalChange[]; taken: () => void } => ({
  changes: read(),
  taken: () => localStorage.removeItem(CHANGES_KEY)
});
