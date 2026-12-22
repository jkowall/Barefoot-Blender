/**
 * Where the synced records are kept: one localStorage key, written whole. A change and the note that it
 * must be sent are then saved together or not at all, and so are a pulled page and the place read up to.
 *
 * Two tabs can still write at the same moment, and the later write replaces the earlier one. So a tab
 * reads the key again before each write and merges, and when another tab's write arrives without
 * something this tab holds, it writes the merged records back (`absorb`).
 */
import { canonical } from "./values";
import { mergeSets, type RecordSet } from "./records";

export const RECORDS_KEY = "barefoot-blender-records";
/** A copy of records that could not be read, kept instead of overwritten. */
export const DAMAGED_KEY = "barefoot-blender-records-damaged";

type Store = Pick<Storage, "getItem" | "setItem">;

const isRecordSet = (value: unknown): value is RecordSet => {
  const set = value as Partial<RecordSet> | null;
  return typeof set === "object" && set !== null && set.v === 1 && typeof set.deviceId === "string" && typeof set.records === "object" && typeof set.held === "object";
};

export type RecordStore = {
  get: () => RecordSet;
  /** Applies a change made here. It counts in this tab even when the browser cannot save it yet. */
  update: (next: (set: RecordSet) => RecordSet) => void;
  /** Applies a change that counts only once it is saved. False when it could not be: nothing changed. */
  commit: (next: (set: RecordSet) => RecordSet) => boolean;
  /** Another tab wrote. */
  absorb: () => void;
  /** Whether everything this tab holds is saved. */
  isSaved: () => boolean;
};

export const openRecords = (storage: Store, create: () => RecordSet, onChange: () => void): RecordStore => {
  const read = (): RecordSet | undefined => {
    const text = storage.getItem(RECORDS_KEY);
    if (text === null) return undefined;
    try {
      const value: unknown = JSON.parse(text);
      if (isRecordSet(value)) return value;
    } catch {
      // Kept below.
    }
    storage.setItem(DAMAGED_KEY, text);
    return undefined;
  };

  const write = (set: RecordSet): boolean => {
    try {
      storage.setItem(RECORDS_KEY, JSON.stringify(set));
      return true;
    } catch {
      return false;
    }
  };

  let current = read() ?? create();
  let saved = write(current);

  const latest = (): RecordSet => {
    const stored = read();
    return stored === undefined ? current : mergeSets(current, stored);
  };

  return {
    get: () => current,
    update(next) {
      current = next(latest());
      saved = write(current);
      onChange();
    },
    commit(next) {
      const wanted = next(latest());
      if (!write(wanted)) return false;
      current = wanted;
      saved = true;
      onChange();
      return true;
    },
    absorb() {
      const stored = read();
      current = latest();
      if (stored === undefined || canonical(current) !== canonical(stored)) saved = write(current);
      onChange();
    },
    isSaved: () => saved
  };
};
