/**
 * For a build with sync switched off again, on a device that has synced records. It keeps a list of what
 * the person changes meanwhile, so that a later build with sync takes those changes in instead of
 * undoing them.
 */
import { useProfileStore } from "../state/profile";
import { useSessionStore } from "../state/session";
import { useSettingsStore } from "../state/settings";
import { historyChanges, nameChanges, settingsChanges } from "./changes";
import { change, type LocalChange, type RecordSet } from "./records";

const CHANGES_KEY = "barefoot-blender-records-while-off";

/** With the time it was made: an edit from last week must not win over one made elsewhere since. */
type ListedChange = LocalChange & { at: number };

const read = (): ListedChange[] => {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(CHANGES_KEY) ?? "[]");
    return Array.isArray(value) ? (value as ListedChange[]) : [];
  } catch {
    return [];
  }
};

export const listChangesWhileOff = (): void => {
  const add = (changes: readonly LocalChange[]): void => {
    if (changes.length === 0) return;
    const at = Date.now();
    // An edit of a blend does not replace the change that added it, whose time gives the blend its place.
    const isReplaced = (listed: LocalChange): boolean =>
      changes.some(
        (made) =>
          made.kind === listed.kind &&
          ("clear" in made || (!("clear" in listed) && made.id === listed.id && (made.kind !== "blend" || "deleted" in made)))
      );
    localStorage.setItem(CHANGES_KEY, JSON.stringify([...read().filter((listed) => !isReplaced(listed)), ...changes.map((made) => ({ ...made, at }))]));
  };
  useSettingsStore.subscribe((after, before) => add(settingsChanges(after, before)));
  useProfileStore.subscribe((after, before) => add(nameChanges(after.name, before.name)));
  useSessionStore.subscribe((after, before) => add(historyChanges(after.standardBlendHistory, before.standardBlendHistory)));
};

/** Takes in the changes made while sync was off, in their order and with their own times. */
export const replay = (set: RecordSet, changes: readonly ListedChange[], now: number): RecordSet =>
  changes.reduce((next, { at, ...made }) => change(next, [made], Math.min(at, now)), set);

/** The changes made while sync was off, once: `taken` forgets them after they are saved. */
export const changesWhileOff = (): { changes: ListedChange[]; taken: () => void } => ({
  changes: read(),
  taken: () => localStorage.removeItem(CHANGES_KEY)
});
