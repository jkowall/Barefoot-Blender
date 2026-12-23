import { expect, test } from "vitest";
import type { GasSelection, ResolvedStandardBlendInput } from "./calculations";
import { fillInputsOf, isSameFill } from "./fillInputs";

const air: GasSelection = { id: "air", name: "Air", o2: 21, he: 0 };
const input: ResolvedStandardBlendInput = { startO2: 21, startHe: 0, startPressure: 500, targetO2: 32, targetHe: 0, targetPressure: 3000, topGasId: "air" };
const settings = { pressureUnit: "psi", gasModel: "gerg2008" } as const;
const made = fillInputsOf(input, air, settings);

test.each([
  ["target O2", fillInputsOf({ ...input, targetO2: 50 }, air, settings)],
  ["target He", fillInputsOf({ ...input, targetHe: 10 }, air, settings)],
  ["target pressure", fillInputsOf({ ...input, targetPressure: 3001 }, air, settings)],
  ["start O2", fillInputsOf({ ...input, startO2: 22 }, air, settings)],
  ["start He", fillInputsOf({ ...input, startHe: 1 }, air, settings)],
  ["start pressure", fillInputsOf({ ...input, startPressure: 501 }, air, settings)],
  ["the top-off gas's mix", fillInputsOf(input, { ...air, o2: 32 }, settings)],
  ["the gas model", fillInputsOf(input, air, { ...settings, gasModel: "ideal" })]
])("another %s is another fill", (_name, changed) => {
  expect(isSameFill(made, changed)).toBe(false);
});

test("the same fill in the other pressure unit is the same fill", () => {
  const inBar = fillInputsOf({ ...input, startPressure: 34.47, targetPressure: 206.84 }, air, { ...settings, pressureUnit: "bar" });
  expect(isSameFill(made, inBar)).toBe(true);
});
