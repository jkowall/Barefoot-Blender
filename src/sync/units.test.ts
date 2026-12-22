import { expect, test } from "vitest";
import { useSessionStore } from "../state/session";
import { convertInputs } from "./units";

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
