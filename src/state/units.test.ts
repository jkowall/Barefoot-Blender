import { expect, test } from "vitest";
import { useSessionStore } from "./session";
import { useSettingsStore } from "./settings";
import { changeUnits, convertInputs } from "./units";

const metric = { pressureUnit: "bar", depthUnit: "m" } as const;
const imperial = { pressureUnit: "psi", depthUnit: "ft" } as const;

test("a new unit changes the entered pressures and depths, and nothing else", () => {
  const { standardBlend, topOff, multiGas, utilities } = useSessionStore.getInitialState();
  const inputs = {
    standardBlend: { ...standardBlend, startPressure: undefined, targetPressure: 200 },
    topOff: { ...topOff, startPressure: 50, finalPressure: 200 },
    multiGas: { ...multiGas, startPressure: 0, targetPressure: 200, gasSources: [{ id: "air", enabled: true, maxPressure: 230 }, { id: "oxygen", enabled: true }] },
    utilities: { ...utilities, eadDepth: 30, bestMixDepth: 40, bestMixMaxEND: 30, endDepth: 60, densityDepth: undefined }
  };
  const next = convertInputs(inputs, metric, imperial);
  expect(next.standardBlend).toEqual({ ...inputs.standardBlend, targetPressure: 2900.75 });
  expect(next.topOff).toEqual({ ...inputs.topOff, startPressure: 725.19, finalPressure: 2900.75 });
  expect(next.multiGas).toEqual({
    ...inputs.multiGas,
    targetPressure: 2900.75,
    gasSources: [{ id: "air", enabled: true, maxPressure: 3335.87 }, { id: "oxygen", enabled: true }]
  });
  expect(next.utilities).toEqual({ ...inputs.utilities, eadDepth: 98.43, bestMixDepth: 131.23, bestMixMaxEND: 98.43, endDepth: 196.85 });
  expect(convertInputs(inputs, metric, metric)).toEqual({});
});

test("whole PSI and feet, and two decimals of bar and meters, survive a change of unit and back", () => {
  const { standardBlend, topOff, multiGas, utilities } = useSessionStore.getInitialState();
  const roundTrip = (value: number, from: typeof metric | typeof imperial, to: typeof metric | typeof imperial): unknown[] => {
    const inputs = { standardBlend: { ...standardBlend, targetPressure: value }, topOff, multiGas, utilities: { ...utilities, eadDepth: value } };
    const there = { ...inputs, ...convertInputs(inputs, from, to) };
    const back = convertInputs(there, to, from);
    return [back.standardBlend?.targetPressure, back.utilities?.eadDepth];
  };
  for (let value = 0; value <= 5000; value += 1) expect(roundTrip(value, imperial, metric)).toEqual([value, value]);
  for (const value of [10, 50, 200, 206.8, 232, 300]) expect(roundTrip(value, metric, imperial)).toEqual([value, value]);
});

test("a new unit in Settings keeps the same fill", () => {
  useSessionStore.setState(useSessionStore.getInitialState());
  changeUnits({ pressureUnit: "bar" });
  expect(useSettingsStore.getState().pressureUnit).toBe("bar");
  expect(useSessionStore.getState().standardBlend.targetPressure).toBe(206.84);
  expect(useSessionStore.getState().utilities.eadDepth).toBe(100);
  changeUnits({ pressureUnit: "psi" });
  expect(useSessionStore.getState().standardBlend.targetPressure).toBe(3000);
});
