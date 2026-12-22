/** The pressures and depths a person has entered are stored in the unit shown. This changes them with it. */
import type { SessionState } from "../state/session";
import type { SettingsSnapshot } from "../state/settings";
import { fromDisplayDepth, fromDisplayPressure, toDisplayDepth, toDisplayPressure } from "../utils/units";

type Inputs = Pick<SessionState, "standardBlend" | "topOff" | "multiGas" | "utilities">;
type Units = Pick<SettingsSnapshot, "pressureUnit" | "depthUnit">;

/** Two decimals: 200 bar becomes 2900.75 PSI, within 0.01 of the same pressure. */
const round = (value: number): number => Math.round(value * 100) / 100;

const converted = <T extends object, K extends keyof T>(input: T, keys: readonly K[], convert: (value: number) => number): T => {
  const next = { ...input };
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "number") next[key] = convert(value) as T[K];
  }
  return next;
};

export const convertInputs = (inputs: Inputs, from: Units, to: Units): Partial<Inputs> => {
  const pressure = (value: number): number => round(toDisplayPressure(fromDisplayPressure(value, from.pressureUnit), to.pressureUnit));
  const depth = (value: number): number => round(toDisplayDepth(fromDisplayDepth(value, from.depthUnit), to.depthUnit));
  const { gasSources } = inputs.multiGas;
  return {
    ...(from.pressureUnit !== to.pressureUnit && {
      standardBlend: converted(inputs.standardBlend, ["startPressure", "targetPressure"], pressure),
      topOff: converted(inputs.topOff, ["startPressure", "finalPressure"], pressure),
      multiGas: {
        ...converted(inputs.multiGas, ["startPressure", "targetPressure"], pressure),
        ...(gasSources && { gasSources: gasSources.map((source) => converted(source, ["maxPressure"], pressure)) })
      }
    }),
    ...(from.depthUnit !== to.depthUnit && {
      utilities: converted(inputs.utilities, ["eadDepth", "bestMixDepth", "bestMixMaxEND", "endDepth", "densityDepth"], depth)
    })
  };
};
