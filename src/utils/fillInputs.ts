import type { SettingsSnapshot } from "../state/settings";
import type { GasSelection, ResolvedStandardBlendInput } from "./calculations";
import { fromDisplayPressure } from "./units";

/** What a Standard Blend plan depends on, apart from its temperatures, which the tab applies as they change. */
export type FillInputs = {
  startPressurePsi: number;
  targetPressurePsi: number;
  startO2?: number;
  startHe?: number;
  targetO2?: number;
  targetHe?: number;
  topO2?: number;
  topHe?: number;
  topName?: string;
  gasModel: SettingsSnapshot["gasModel"];
};

export const fillInputsOf = (
  input: ResolvedStandardBlendInput,
  topGas: GasSelection | undefined,
  settings: Pick<SettingsSnapshot, "pressureUnit" | "gasModel">
): FillInputs => ({
  startPressurePsi: fromDisplayPressure(input.startPressure, settings.pressureUnit),
  targetPressurePsi: fromDisplayPressure(input.targetPressure, settings.pressureUnit),
  startO2: input.startO2,
  startHe: input.startHe,
  targetO2: input.targetO2,
  targetHe: input.targetHe,
  topO2: topGas?.o2,
  topHe: topGas?.he,
  topName: topGas?.name,
  gasModel: settings.gasModel
});

/** Changing the pressure unit rounds the entered pressures by less than this, and it is still the same fill. */
const SAME_PRESSURE_PSI = 0.1;

export const isSameFill = (a: FillInputs, b: FillInputs): boolean =>
  (Object.keys(b) as (keyof FillInputs)[]).every((key) =>
    key === "startPressurePsi" || key === "targetPressurePsi" ? Math.abs(a[key] - b[key]) < SAME_PRESSURE_PSI : a[key] === b[key]
  );
