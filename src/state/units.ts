/** The pressures and depths a person has entered are stored in the unit shown. This changes them with it. */
import { useSessionStore, type SessionState } from "./session";
import { useSettingsStore, type SettingsSnapshot } from "./settings";
import { fromDisplayDepth, fromDisplayPressure, toDisplayDepth, toDisplayPressure } from "../utils/units";

type Inputs = Pick<SessionState, "standardBlend" | "topOff" | "multiGas" | "utilities">;
type Units = Pick<SettingsSnapshot, "pressureUnit" | "depthUnit">;

/**
 * Two decimals: 200 bar becomes 2900.75 PSI, within 0.01 of the same pressure. A value within
 * `wholeWithin` of a whole number becomes it, so 3000 PSI is 3000 again after a trip through 206.84 bar.
 */
const round = (value: number, wholeWithin = 0): number => {
  const whole = Math.round(value);
  return Math.abs(value - whole) <= wholeWithin ? whole : Math.round(value * 100) / 100;
};

// What two decimals of a bar or a meter can be off by, in the smaller unit.
const PSI_ROUNDING = 0.073;
const FEET_ROUNDING = 0.017;

const converted = <T extends object, K extends keyof T>(input: T, keys: readonly K[], convert: (value: number) => number): T => {
  const next = { ...input };
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "number") next[key] = convert(value) as T[K];
  }
  return next;
};

export const convertInputs = (inputs: Inputs, from: Units, to: Units): Partial<Inputs> => {
  const pressure = (value: number): number => round(toDisplayPressure(fromDisplayPressure(value, from.pressureUnit), to.pressureUnit), to.pressureUnit === "psi" ? PSI_ROUNDING : 0);
  const depth = (value: number): number => round(toDisplayDepth(fromDisplayDepth(value, from.depthUnit), to.depthUnit), to.depthUnit === "ft" ? FEET_ROUNDING : 0);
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

/** Changes the units the person chose, and keeps every pressure and depth they entered the same. */
export const changeUnits = (patch: Partial<Units>): void => {
  const before = useSettingsStore.getState();
  useSessionStore.setState(convertInputs(useSessionStore.getState(), before, { ...before, ...patch }));
  useSettingsStore.setState(patch);
};
