import { describe, expect, test } from "vitest";
import { resolveHistoryGas } from "../components/StandardBlendTab";
import { resolveTopOffSelectedGas } from "../components/TopOffTab";
import type { StandardBlendHistoryEntry } from "../state/session";
import { listTopOffOptions } from "./calculations";
import { keepGas, withKeptGas } from "./keptGas";

const bank = { id: "bank", name: "Bank", o2: 36, he: 0 };

describe("a gas kept for the inputs on screen", () => {
  const input = { topGasId: "kept:bank", keptGas: keepGas(bank) };

  test("stays selected after it left the list, in place of the first gas", () => {
    expect(resolveTopOffSelectedGas(input.topGasId, withKeptGas(listTopOffOptions([]), input))).toMatchObject({ name: "Bank", o2: 36 });
  });

  test("leaves the list once another gas is selected", () => {
    expect(withKeptGas(listTopOffOptions([]), { ...input, topGasId: "air" })).toHaveLength(3);
  });
});

describe("the top-off gas of a reopened blend", () => {
  const entry = { topGasId: "bank", topGasName: "Bank", topGasO2: 36, topGasHe: 0 } as StandardBlendHistoryEntry;

  test("is the listed one while its mix is the same", () => {
    expect(resolveHistoryGas(entry, [bank])).toEqual({ isMissing: false });
  });

  test("is kept as it was when the listed one changed or is gone", () => {
    for (const gases of [[{ ...bank, o2: 32 }], []]) expect(resolveHistoryGas(entry, gases).gas).toMatchObject({ id: "kept:bank", o2: 36 });
  });

  test("is missing, or one to check, when an older entry does not say its mix", () => {
    const older = { ...entry, topGasO2: undefined, topGasHe: undefined };
    expect(resolveHistoryGas(older, [])).toEqual({ isMissing: true, isUnsure: false });
    expect(resolveHistoryGas(older, [bank])).toEqual({ isMissing: false, isUnsure: true });
    const air = { id: "air", name: "Air", o2: 21, he: 0 };
    expect(resolveHistoryGas({ ...older, topGasId: "air" }, [air])).toEqual({ isMissing: false, isUnsure: false });
  });
});
