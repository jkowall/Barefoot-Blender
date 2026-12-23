/**
 * Saves a store field by field where two tabs share it. A tab would otherwise write its whole state with
 * each change, and so put its own older inputs over the ones typed in the other tab.
 */
import type { PersistStorage, StorageValue } from "zustand/middleware";

type Fields = Record<string, unknown>;

export type SharedStorage<S> = PersistStorage<S> & {
  /** The state this tab starts with, from which its own changes count. */
  startFrom: (state: S) => void;
};

let isFollowing = false;

/**
 * Runs work that only brings this tab in line with the records. A field that another tab has changed
 * since is then left as that tab saved it.
 */
export const following = (work: () => void): void => {
  isFollowing = true;
  try {
    work();
  } finally {
    isFollowing = false;
  }
};

const isSame = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

type KeyStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Undefined where the browser blocks its storage: the app then works without saving, as it did before. */
const browserStorage = (): KeyStore | undefined => {
  try {
    return localStorage;
  } catch {
    return undefined;
  }
};

export const sharedStorage = <S,>(storage = browserStorage()): SharedStorage<S> | undefined => {
  if (storage === undefined) return undefined;
  /** The fields as this tab started with them or last saved them. */
  let known: Fields | undefined;
  const read = (name: string): StorageValue<S> | null => {
    const text = storage.getItem(name);
    return text === null ? null : (JSON.parse(text) as StorageValue<S>);
  };
  const readOrNothing = (name: string): StorageValue<S> | null => {
    try {
      return read(name);
    } catch {
      return null;
    }
  };
  return {
    startFrom(state) {
      known = { ...(state as Fields) };
    },
    getItem: read,
    setItem(name, value) {
      const own = value.state as Fields;
      const before = known;
      const stored = readOrNothing(name);
      // Another version of the app wrote it: its fields may mean something else.
      const theirs = stored?.version === value.version ? (stored?.state as Fields | undefined) : undefined;
      const isTheirs = (key: string, held: unknown): boolean =>
        held === before?.[key] || (isFollowing && !isSame(before?.[key], theirs?.[key]));
      const state =
        before === undefined || theirs === undefined
          ? own
          : Object.fromEntries(Object.entries(own).map(([key, held]) => [key, isTheirs(key, held) ? theirs[key] : held]));
      storage.setItem(name, JSON.stringify({ ...value, state }));
      known = { ...own };
    },
    removeItem: (name) => storage.removeItem(name)
  };
};
