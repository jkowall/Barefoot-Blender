import { describe, expect, test } from "vitest";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { following, sharedStorage } from "./sharedStorage";

type State = { blend: { target: number }; topOff: { target: number }; note?: string };

const browser = () => {
  const map = new Map<string, string>();
  const keys = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key)
  };
  const openTab = (version = 1) => {
    const storage = sharedStorage<State>(keys);
    const store = create<State>()(
      persist((): State => ({ blend: { target: 1 }, topOff: { target: 1 }, note: "a" }), {
        name: "key",
        version,
        migrate: (state) => state as State,
        ...(storage && { storage })
      })
    );
    storage?.startFrom(store.getState());
    return store;
  };
  return { openTab, saved: () => (JSON.parse(map.get("key") ?? "null") as { state: State }).state };
};

describe("two tabs that save one store", () => {
  test("keep each other's fields, from the first save on", () => {
    const { openTab, saved } = browser();
    const [one, two] = [openTab(), openTab()];
    one.setState({ blend: { target: 2 }, note: undefined });
    two.setState({ topOff: { target: 3 } });
    expect(saved()).toEqual({ blend: { target: 2 }, topOff: { target: 3 } });
    // The one a person types in last wins its field.
    two.setState({ blend: { target: 4 } });
    expect(saved().blend).toEqual({ target: 4 });
  });

  test("leave what the other changed when they only follow the records", () => {
    const { openTab, saved } = browser();
    const [one, two] = [openTab(), openTab()];
    one.setState({ blend: { target: 2 } });
    following(() => two.setState({ blend: { target: 10 }, topOff: { target: 10 } }));
    expect(saved()).toMatchObject({ blend: { target: 2 }, topOff: { target: 10 } });
  });

  test("write everything over what another version saved", () => {
    const { openTab, saved } = browser();
    const old = openTab();
    old.setState({ blend: { target: 2 } });
    const next = openTab(2);
    old.setState({ blend: { target: 5 } });
    next.setState({ topOff: { target: 3 } });
    expect(saved()).toEqual({ blend: { target: 2 }, topOff: { target: 3 }, note: "a" });
  });
});

test("does without a storage the browser blocks", () => {
  expect(sharedStorage(undefined)).toBeUndefined();
});
