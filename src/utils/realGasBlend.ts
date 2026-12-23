import type { PressureUnit } from "../state/settings";
import type { StandardBlendInput, TopOffInput } from "../state/session";
import { MIN_BLEED_PLAN_ADDITION_PSI, type GasSelection } from "./calculations";
import {
  ATM_PRESSURE_PSI,
  KPA_PER_PSI,
  R_GERG,
  absoluteKpaToGaugePsi,
  gasFractionsFromPercents,
  gaugePsiToAbsoluteKpa,
  gergDensityFromPressure,
  gergPressureFromDensity,
  normalizeGergFractions,
  type GergGasFractions
} from "./gerg2008";
import {
  DEFAULT_SETTLED_TEMPERATURE_F,
  DEFAULT_START_TEMPERATURE_F,
  FREE_GAS_REFERENCE_TEMPERATURE_F,
  fahrenheitToKelvin
} from "./temperature";
import { fromDisplayPressure } from "./units";

export type RealGasBlendStep = {
  kind: "helium" | "oxygen" | "topoff";
  gasName: string;
  molesAdded: number;
  stopPressurePsi: number;
  pressureChangePsi: number;
  temperatureF: number;
  z: number;
};

export type RealGasAddition = {
  kind: RealGasBlendStep["kind"];
  gasName: string;
  moles: number;
};

// Draining the cylinder at Start Temp before the first addition.
export type RealGasBleed = {
  stopPressurePsi: number;
  // Negative.
  pressureChangePsi: number;
  temperatureF: number;
  z: number;
};

export type RealGasBlendResult = {
  success: boolean;
  // Set when the plan starts with a bleed-down. steps holds only the gas additions after it.
  bleed?: RealGasBleed;
  steps: RealGasBlendStep[];
  // Pressure just before the first addition (after any bleed), at the first stage temperature.
  startHotPressurePsi: number;
  finalHotPressurePsi: number;
  targetSettledPressurePsi: number;
  // Gas moles added, for fill-cost volumes. Set once the fill is solved, even if a stage temperature
  // is out of range.
  additions?: RealGasAddition[];
  waterVolumeLiters?: number;
  // Z of the cylinder contents before the first addition, at the first stage temperature.
  startZ?: number;
  // Set when the 1 atm left in an empty (0 psig) cylinder makes the exact target unreachable: the mix
  // (percent) this plan actually ends at.
  residualAdjustedMix?: { o2: number; he: number; n2: number };
  warnings: string[];
  errors: string[];
};

export type RealGasTopOffResult = {
  success: boolean;
  finalO2: number;
  finalHe: number;
  finalN2: number;
  startPressurePsi: number;
  goalPressurePsi: number;
  resultPressurePsi: number;
  addedPressure: number;
  startTemperatureF: number;
  resultTemperatureF: number;
  topOffMoles: number;
  z: number;
  // Z of the start state at Start Temp, and of the final mix at goal pressure and Start Temp.
  startZ?: number;
  goalZ?: number;
  waterVolumeLiters?: number;
  warnings: string[];
  errors: string[];
};

type RealGasBlendSettings = {
  pressureUnit: PressureUnit;
};

export type ComponentMoles = {
  o2: number;
  he: number;
  n2: number;
};

type StepPlan = {
  kind: RealGasBlendStep["kind"];
  gasName: string;
  moles: number;
  fractions: GergGasFractions;
};

const CUFT_TO_LITERS = 28.316846592;
export const MOLE_TOLERANCE = 1e-8;
const ATM_PRESSURE_KPA = ATM_PRESSURE_PSI * KPA_PER_PSI;

// Ideal free-gas liters per mole at 1 atm and the free-gas reference temperature.
export const FREE_GAS_LITERS_PER_MOLE =
  R_GERG * fahrenheitToKelvin(FREE_GAS_REFERENCE_TEMPERATURE_F) / ATM_PRESSURE_KPA;

const NO_REAL_GAS_PLAN_ERROR =
  "No GERG-2008 fill or bleed-down reaches this target with the selected top-off gas. Change the top-off gas or the target.";

const pureOxygenFractions: GergGasFractions = { o2: 1, he: 0, n2: 0 };
const pureHeliumFractions: GergGasFractions = { o2: 0, he: 1, n2: 0 };

export const componentMolesFromTotal = (totalMoles: number, fractions: GergGasFractions): ComponentMoles => ({
  o2: totalMoles * fractions.o2,
  he: totalMoles * fractions.he,
  n2: totalMoles * fractions.n2
});

export const addGasMoles = (components: ComponentMoles, moles: number, fractions: GergGasFractions): ComponentMoles => ({
  o2: components.o2 + moles * fractions.o2,
  he: components.he + moles * fractions.he,
  n2: components.n2 + moles * fractions.n2
});

export const totalMoles = (components: ComponentMoles): number => components.o2 + components.he + components.n2;

export const fractionsFromMoles = (components: ComponentMoles): GergGasFractions => {
  const total = totalMoles(components);
  if (total <= MOLE_TOLERANCE) {
    return { o2: 0.21, he: 0, n2: 0.79 };
  }
  return normalizeGergFractions({
    o2: components.o2 / total,
    he: components.he / total,
    n2: components.n2 / total
  });
};

/**
 * Infer cylinder water volume from nominal tank size, using the same gauge-pressure ratio as
 * pressureToCuFt: tank size is the free gas between 0 gauge and rated pressure. An aluminum 80
 * (80 cu ft at 3000 PSI) infers about 11.1 L.
 */
export const tankWaterVolumeLiters = (tankSizeCuFt: number, tankRatedPressurePsi: number): number => {
  if (
    !Number.isFinite(tankSizeCuFt) ||
    !Number.isFinite(tankRatedPressurePsi) ||
    tankSizeCuFt <= 0 ||
    tankRatedPressurePsi <= 0
  ) {
    return 0;
  }
  const freeGasLiters = tankSizeCuFt * CUFT_TO_LITERS;
  const waterVolumeLiters = freeGasLiters * ATM_PRESSURE_PSI / tankRatedPressurePsi;
  return Number.isFinite(waterVolumeLiters) ? waterVolumeLiters : 0;
};

/** The inverse of tankWaterVolumeLiters: 12 L at 232 bar (3364.88 PSI) is a 97.03 cu ft tank. */
export const cuFtForWaterVolume = (waterVolumeLiters: number, tankRatedPressurePsi: number): number =>
  waterVolumeLiters * tankRatedPressurePsi / (ATM_PRESSURE_PSI * CUFT_TO_LITERS);

/**
 * Convert solved gas moles to free-gas cu ft at 1 atm and 70 F.
 * Moles scale linearly with cylinder volume while stop pressures do not, so moles solved for one
 * tank context are rescaled to the current tank context instead of re-running the solver.
 */
export const realGasMolesToFreeGasCuFt = (
  moles: number,
  solvedWaterVolumeLiters: number,
  tankSizeCuFt: number,
  tankRatedPressurePsi: number
): number => {
  const liveWaterVolumeLiters = tankWaterVolumeLiters(tankSizeCuFt, tankRatedPressurePsi);
  if (
    !Number.isFinite(moles) ||
    !Number.isFinite(solvedWaterVolumeLiters) ||
    moles <= 0 ||
    solvedWaterVolumeLiters <= 0 ||
    liveWaterVolumeLiters <= 0
  ) {
    return 0;
  }
  return moles * (liveWaterVolumeLiters / solvedWaterVolumeLiters) * FREE_GAS_LITERS_PER_MOLE / CUFT_TO_LITERS;
};

type AdditionMoles = {
  helium: number;
  oxygen: number;
  topoff: number;
};

// Split component deltas into helium, oxygen, and top-off gas moles. Null when the top-off gas has
// no nitrogen but the target needs more.
const splitAdditionMoles = (delta: ComponentMoles, topFractions: GergGasFractions): AdditionMoles | null => {
  if (topFractions.n2 > MOLE_TOLERANCE) {
    const topoff = delta.n2 / topFractions.n2;
    return {
      topoff,
      helium: delta.he - topFractions.he * topoff,
      oxygen: delta.o2 - topFractions.o2 * topoff
    };
  }
  if (delta.n2 > MOLE_TOLERANCE) {
    return null;
  }
  return { topoff: 0, helium: delta.he, oxygen: delta.o2 };
};

export const stateFromComponents = (
  temperatureK: number,
  components: ComponentMoles,
  waterVolumeLiters: number
): { success: boolean; pressurePsi: number; z: number; warnings: string[]; errors: string[] } => {
  const total = totalMoles(components);
  if (total <= MOLE_TOLERANCE) {
    return { success: true, pressurePsi: 0, z: 1, warnings: [], errors: [] };
  }

  const state = gergPressureFromDensity(temperatureK, total / waterVolumeLiters, fractionsFromMoles(components));
  return {
    success: state.success,
    pressurePsi: absoluteKpaToGaugePsi(state.pressureKpa),
    z: state.z,
    warnings: state.warnings,
    errors: state.errors
  };
};

export const invalidGergMix = (...mixes: GergGasFractions[]): boolean =>
  mixes.some((mix) => mix.o2 < -MOLE_TOLERANCE || mix.he < -MOLE_TOLERANCE || mix.n2 < -MOLE_TOLERANCE);

export const percentFromFraction = (value: number): number => Math.max(0, Math.min(100, value * 100));

export const appendMixSafetyWarnings = (warnings: string[], o2Percent: number): void => {
  if (o2Percent < 18) {
    warnings.push("Hypoxic mix (<18% O2).");
  }
  if (o2Percent > 40) {
    warnings.push("High O2 - fire risk (>40% O2).");
  }
};

const TARGET_SAFETY_FLAGS = ["Hypoxic mix (<18% O2).", "High O2 - fire risk (>40% O2)."];

// Safety flags follow the mix a plan actually reaches, not an unreachable target.
export const replaceSafetyWarningsWithReachedMix = (warnings: string[], reachedO2Percent: number): void => {
  for (const targetFlag of TARGET_SAFETY_FLAGS) {
    const index = warnings.indexOf(targetFlag);
    if (index >= 0) {
      warnings.splice(index, 1);
    }
  }
  appendMixSafetyWarnings(warnings, reachedO2Percent);
};

export const residualAdjustedMixWarning = (mix: { o2: number; he: number }): string => {
  const heliumText = mix.he > 0.005 ? ` / ${mix.he.toFixed(2)}% He` : "";
  return `An empty cylinder still holds 1 atm of the start mix, so this plan ends at ${mix.o2.toFixed(2)}% O2${heliumText} instead of the exact target. Purge the cylinder and set the start mix to the purge gas to reach the target exactly.`;
};

/**
 * Ideal-equivalent gauge PSI per mole: the pressure n moles would add at the 70 F free-gas reference
 * if Z were 1. Mixing is linear in moles, so the ideal pressure-point solvers can run on moles
 * expressed in these units, and pressureToCuFt of the result equals realGasMolesToFreeGasCuFt.
 */
export const idealEquivalentPsiPerMole = (waterVolumeLiters: number): number => {
  if (!Number.isFinite(waterVolumeLiters) || waterVolumeLiters <= 0) {
    return 0;
  }
  return R_GERG * fahrenheitToKelvin(FREE_GAS_REFERENCE_TEMPERATURE_F) / (waterVolumeLiters * KPA_PER_PSI);
};

export type RealGasStagePlan<K extends string = string> = {
  key: K;
  gasName: string;
  moles: number;
  fractions: GergGasFractions;
  temperatureF: number;
};

export type RealGasStageState<K extends string = string> = {
  key: K;
  gasName: string;
  molesAdded: number;
  stopPressurePsi: number;
  pressureChangePsi: number;
  temperatureF: number;
  z: number;
};

export type RealGasStageSimulation<K extends string = string> = {
  success: boolean;
  steps: RealGasStageState<K>[];
  startHotPressurePsi: number;
  // Z of the cylinder contents before the first addition, at the first stage temperature.
  startZ?: number;
  finalHotPressurePsi: number;
  finalComponents: ComponentMoles;
  warnings: string[];
  errors: string[];
};

/**
 * Add each stage's moles in order and report the gauge stop pressure at that stage's temperature.
 * Pressure change is measured at the stage temperature, so it is not simply the difference between
 * consecutive stops when stage temperatures differ. On a GERG failure the completed stages are kept.
 */
export const simulateRealGasStages = <K extends string>(
  startComponents: ComponentMoles,
  stages: RealGasStagePlan<K>[],
  waterVolumeLiters: number,
  startPressurePsi: number
): RealGasStageSimulation<K> => {
  const warnings: string[] = [];
  const steps: RealGasStageState<K>[] = [];
  let runningComponents = startComponents;
  let startZ: number | undefined;
  let startHotPressurePsi = startPressurePsi;
  let previousPressurePsi = startPressurePsi;

  for (const stage of stages) {
    const temperatureK = fahrenheitToKelvin(stage.temperatureF);
    const beforeState = stateFromComponents(temperatureK, runningComponents, waterVolumeLiters);
    warnings.push(...beforeState.warnings);
    if (!beforeState.success) {
      return {
        success: false,
        steps,
        startHotPressurePsi,
        startZ,
        finalHotPressurePsi: previousPressurePsi,
        finalComponents: runningComponents,
        warnings,
        errors: beforeState.errors
      };
    }
    if (steps.length === 0) {
      startHotPressurePsi = beforeState.pressurePsi;
      startZ = beforeState.z;
    }

    const nextComponents = addGasMoles(runningComponents, stage.moles, stage.fractions);
    const state = stateFromComponents(temperatureK, nextComponents, waterVolumeLiters);
    warnings.push(...state.warnings);
    if (!state.success) {
      return {
        success: false,
        steps,
        startHotPressurePsi,
        startZ,
        finalHotPressurePsi: previousPressurePsi,
        finalComponents: runningComponents,
        warnings,
        errors: state.errors
      };
    }

    runningComponents = nextComponents;
    steps.push({
      key: stage.key,
      gasName: stage.gasName,
      molesAdded: stage.moles,
      stopPressurePsi: state.pressurePsi,
      pressureChangePsi: state.pressurePsi - beforeState.pressurePsi,
      temperatureF: stage.temperatureF,
      z: state.z
    });
    previousPressurePsi = state.pressurePsi;
  }

  return {
    success: true,
    steps,
    startHotPressurePsi,
    startZ,
    finalHotPressurePsi: previousPressurePsi,
    finalComponents: runningComponents,
    warnings,
    errors: []
  };
};

/**
 * Refine a common scale on a set of additions so the final mix's GERG density at the target
 * pressure and settled temperature matches the cylinder contents (start moles plus scaled additions).
 * Evaluating at the target pressure keeps every pass inside the GERG envelope. The mix barely moves
 * with the scale, so this converges in a few passes; a density failure keeps the last scale.
 */
export const refineAdditionScaleToSettledTarget = (
  startComponents: ComponentMoles,
  additions: { moles: number; fractions: GergGasFractions }[],
  targetPressurePsi: number,
  settledTemperatureK: number,
  waterVolumeLiters: number,
  initialScale: number
): number => {
  const additionsTotal = additions.reduce((sum, addition) => sum + addition.moles, 0);
  if (additionsTotal <= MOLE_TOLERANCE) {
    return initialScale;
  }
  const residualMoles = totalMoles(startComponents);
  const withScaledAdditions = (scale: number): ComponentMoles =>
    additions.reduce(
      (components, addition) => addGasMoles(components, addition.moles * scale, addition.fractions),
      startComponents
    );

  let scale = initialScale;
  for (let pass = 0; pass < 8 && scale > 0; pass += 1) {
    const density = gergDensityFromPressure(
      settledTemperatureK,
      gaugePsiToAbsoluteKpa(targetPressurePsi),
      fractionsFromMoles(withScaledAdditions(scale))
    );
    if (!density.success) {
      break;
    }
    const nextScale = Math.max(0, (density.densityMolPerLiter * waterVolumeLiters - residualMoles) / additionsTotal);
    const converged = Math.abs(nextScale - scale) * additionsTotal <= MOLE_TOLERANCE;
    scale = nextScale;
    if (converged) {
      break;
    }
  }
  return scale;
};

const realGasTopOffFailure = (
  startPressurePsi: number,
  goalPressurePsi: number,
  startTemperatureF: number,
  resultTemperatureF: number,
  warnings: string[],
  errors: string[]
): RealGasTopOffResult => ({
  success: false,
  finalO2: 0,
  finalHe: 0,
  finalN2: 0,
  startPressurePsi,
  goalPressurePsi,
  resultPressurePsi: goalPressurePsi,
  addedPressure: 0,
  startTemperatureF,
  resultTemperatureF,
  topOffMoles: 0,
  z: 1,
  warnings: [...new Set(warnings)],
  errors
});

const pressureForTopOffMoles = (
  topOffMoles: number,
  startComponents: ComponentMoles,
  topFractions: GergGasFractions,
  temperatureK: number,
  waterVolumeLiters: number
): { components: ComponentMoles; success: boolean; pressurePsi: number; z: number; warnings: string[]; errors: string[] } => {
  const components = addGasMoles(startComponents, topOffMoles, topFractions);
  return {
    components,
    ...stateFromComponents(temperatureK, components, waterVolumeLiters)
  };
};

// Bleeds smaller than this (ideal-equivalent PSI) cannot be metered, so the plan skips them.
const MIN_BLEED_PSI = 0.05;

/**
 * Most moles of the start mix, up to startMoles, that can stay in the cylinder with every addition
 * still non-negative, or null when no amount works. Each addition is affine in the kept moles, so the
 * workable amounts form one range. A nitrogen-free top gas pins the kept moles to the target's nitrogen.
 */
const mostKeptStartMoles = (
  target: ComponentMoles,
  startFractions: GergGasFractions,
  topFractions: GergGasFractions,
  startMoles: number
): number | null => {
  const topHasNitrogen = topFractions.n2 > MOLE_TOLERANCE;
  const additionsAt = (components: ComponentMoles): number[] => {
    const topoff = topHasNitrogen ? components.n2 / topFractions.n2 : 0;
    return [topoff, components.he - topFractions.he * topoff, components.o2 - topFractions.o2 * topoff];
  };
  const atZero = additionsAt(target);
  const usedPerKeptMole = additionsAt(startFractions);

  let minMoles = 0;
  let maxMoles = startMoles;
  if (!topHasNitrogen) {
    if (startFractions.n2 * startMoles > MOLE_TOLERANCE) {
      minMoles = target.n2 / startFractions.n2;
      maxMoles = Math.min(maxMoles, minMoles);
    } else if (target.n2 > MOLE_TOLERANCE) {
      return null;
    }
  }
  for (let index = 0; index < atZero.length; index += 1) {
    const used = usedPerKeptMole[index];
    if (Math.abs(used) * startMoles <= MOLE_TOLERANCE) {
      if (atZero[index] < -MOLE_TOLERANCE) {
        return null;
      }
    } else if (used > 0) {
      maxMoles = Math.min(maxMoles, atZero[index] / used);
    } else {
      minMoles = Math.max(minMoles, atZero[index] / used);
    }
  }
  return minMoles <= maxMoles + MOLE_TOLERANCE ? Math.max(0, maxMoles) : null;
};

const stepTemperatureF = (
  inputs: StandardBlendInput,
  kind: RealGasBlendStep["kind"],
  startTemperatureF: number
): number => {
  if (inputs.stageTemperatureTouched === undefined) {
    return inputs.stageTemperaturesF?.[kind] ?? inputs.fillTemperatureF ?? startTemperatureF;
  }
  return inputs.stageTemperaturesF?.[kind] ?? startTemperatureF;
};

export const calculateRealGasTopOff = (
  settings: RealGasBlendSettings,
  inputs: TopOffInput,
  topGas: GasSelection
): RealGasTopOffResult => {
  const startPressurePsi = fromDisplayPressure(inputs.startPressure ?? 0, settings.pressureUnit);
  const goalPressurePsi = fromDisplayPressure(inputs.finalPressure ?? 0, settings.pressureUnit);
  const startTemperatureF = inputs.startTemperatureF ?? DEFAULT_START_TEMPERATURE_F;
  const resultTemperatureF = inputs.resultTemperatureF ?? startTemperatureF;
  const startTemperatureK = fahrenheitToKelvin(startTemperatureF);
  const resultTemperatureK = fahrenheitToKelvin(resultTemperatureF);
  const warnings: string[] = [];

  if (!Number.isFinite(goalPressurePsi)) {
    return realGasTopOffFailure(
      startPressurePsi,
      goalPressurePsi,
      startTemperatureF,
      resultTemperatureF,
      warnings,
      ["Goal pressure must be a finite value."]
    );
  }

  if (goalPressurePsi <= MOLE_TOLERANCE) {
    return realGasTopOffFailure(
      startPressurePsi,
      goalPressurePsi,
      startTemperatureF,
      resultTemperatureF,
      warnings,
      ["Goal pressure must be greater than zero."]
    );
  }

  if (!Number.isFinite(startPressurePsi)) {
    return realGasTopOffFailure(
      startPressurePsi,
      goalPressurePsi,
      startTemperatureF,
      resultTemperatureF,
      warnings,
      ["Start pressure must be a finite value."]
    );
  }

  if (startPressurePsi < -MOLE_TOLERANCE) {
    return realGasTopOffFailure(
      startPressurePsi,
      goalPressurePsi,
      startTemperatureF,
      resultTemperatureF,
      warnings,
      ["Start pressure cannot be negative."]
    );
  }

  if (goalPressurePsi < startPressurePsi - MOLE_TOLERANCE) {
    return realGasTopOffFailure(
      startPressurePsi,
      goalPressurePsi,
      startTemperatureF,
      resultTemperatureF,
      warnings,
      ["Goal pressure is below current pressure. Bleed-down required."]
    );
  }

  const waterVolumeLiters = tankWaterVolumeLiters(inputs.tankSizeCuFt ?? 0, inputs.tankRatedPressurePsi ?? 0);
  if (waterVolumeLiters <= 0) {
    return realGasTopOffFailure(
      startPressurePsi,
      goalPressurePsi,
      startTemperatureF,
      resultTemperatureF,
      warnings,
      ["Tank size and rated pressure are required for GERG-2008 correction."]
    );
  }

  const startFractions = gasFractionsFromPercents(inputs.startO2 ?? 21, inputs.startHe ?? 0);
  const topFractions = gasFractionsFromPercents(topGas.o2, topGas.he);
  if (invalidGergMix(startFractions, topFractions)) {
    return realGasTopOffFailure(
      startPressurePsi,
      goalPressurePsi,
      startTemperatureF,
      resultTemperatureF,
      warnings,
      ["Gas fractions must be between 0% and 100%, and O2% + He% must not exceed 100%."]
    );
  }

  // A cylinder at 0 gauge still holds 1 atm absolute of the start mix, so 0 gauge is not a vacuum.
  const startDensity = gergDensityFromPressure(
    startTemperatureK,
    gaugePsiToAbsoluteKpa(Math.max(0, startPressurePsi)),
    startFractions
  );
  warnings.push(...startDensity.warnings);
  if (!startDensity.success) {
    return realGasTopOffFailure(
      startPressurePsi,
      goalPressurePsi,
      startTemperatureF,
      resultTemperatureF,
      warnings,
      startDensity.errors
    );
  }
  const startComponents = componentMolesFromTotal(startDensity.densityMolPerLiter * waterVolumeLiters, startFractions);
  const startZ = startDensity.z;

  if (Math.abs(goalPressurePsi - startPressurePsi) <= MOLE_TOLERANCE) {
    const resultState = stateFromComponents(resultTemperatureK, startComponents, waterVolumeLiters);
    warnings.push(...resultState.warnings);
    if (!resultState.success) {
      return realGasTopOffFailure(
        startPressurePsi,
        goalPressurePsi,
        startTemperatureF,
        resultTemperatureF,
        warnings,
        resultState.errors
      );
    }
    const finalFractions = fractionsFromMoles(startComponents);
    appendMixSafetyWarnings(warnings, percentFromFraction(finalFractions.o2));
    return {
      success: true,
      finalO2: percentFromFraction(finalFractions.o2),
      finalHe: percentFromFraction(finalFractions.he),
      finalN2: percentFromFraction(finalFractions.n2),
      startPressurePsi,
      goalPressurePsi,
      resultPressurePsi: resultState.pressurePsi,
      addedPressure: 0,
      startTemperatureF,
      resultTemperatureF,
      topOffMoles: 0,
      z: resultState.z,
      startZ,
      goalZ: startZ,
      waterVolumeLiters,
      warnings: [...new Set(warnings)],
      errors: []
    };
  }

  const topGasTargetDensity = gergDensityFromPressure(startTemperatureK, gaugePsiToAbsoluteKpa(goalPressurePsi), topFractions);
  warnings.push(...topGasTargetDensity.warnings);
  if (!topGasTargetDensity.success) {
    return realGasTopOffFailure(
      startPressurePsi,
      goalPressurePsi,
      startTemperatureF,
      resultTemperatureF,
      warnings,
      topGasTargetDensity.errors
    );
  }

  let lowMoles = 0;
  let highMoles = Math.max(
    MOLE_TOLERANCE,
    topGasTargetDensity.densityMolPerLiter * waterVolumeLiters - totalMoles(startComponents)
  );
  let highState = pressureForTopOffMoles(highMoles, startComponents, topFractions, startTemperatureK, waterVolumeLiters);

  for (let attempt = 0; attempt < 80 && highState.success && highState.pressurePsi < goalPressurePsi; attempt += 1) {
    const pressureRatio = goalPressurePsi / Math.max(1, highState.pressurePsi);
    const growth = pressureRatio > 2 ? 2 : Math.max(1.02, Math.min(1.2, pressureRatio));
    highMoles *= growth;
    highState = pressureForTopOffMoles(highMoles, startComponents, topFractions, startTemperatureK, waterVolumeLiters);
  }

  if (!highState.success) {
    return realGasTopOffFailure(
      startPressurePsi,
      goalPressurePsi,
      startTemperatureF,
      resultTemperatureF,
      warnings,
      highState.errors
    );
  }

  if (highState.pressurePsi < goalPressurePsi - 0.01) {
    return realGasTopOffFailure(
      startPressurePsi,
      goalPressurePsi,
      startTemperatureF,
      resultTemperatureF,
      warnings,
      ["GERG-2008 top-off solver failed to bracket the goal pressure."]
    );
  }

  for (let iteration = 0; iteration < 80; iteration += 1) {
    const midMoles = (lowMoles + highMoles) / 2;
    const midState = pressureForTopOffMoles(midMoles, startComponents, topFractions, startTemperatureK, waterVolumeLiters);
    if (!midState.success) {
      highMoles = midMoles;
      continue;
    }

    if (Math.abs(midState.pressurePsi - goalPressurePsi) <= 0.01) {
      lowMoles = midMoles;
      highMoles = midMoles;
      break;
    }

    if (midState.pressurePsi < goalPressurePsi) {
      lowMoles = midMoles;
    } else {
      highMoles = midMoles;
    }
  }

  const topOffMoles = (lowMoles + highMoles) / 2;
  const finalStartTemperatureState = pressureForTopOffMoles(topOffMoles, startComponents, topFractions, startTemperatureK, waterVolumeLiters);
  if (!finalStartTemperatureState.success) {
    return realGasTopOffFailure(
      startPressurePsi,
      goalPressurePsi,
      startTemperatureF,
      resultTemperatureF,
      warnings,
      finalStartTemperatureState.errors
    );
  }

  const resultState = stateFromComponents(resultTemperatureK, finalStartTemperatureState.components, waterVolumeLiters);
  warnings.push(...finalStartTemperatureState.warnings, ...resultState.warnings);
  if (!resultState.success) {
    return realGasTopOffFailure(
      startPressurePsi,
      goalPressurePsi,
      startTemperatureF,
      resultTemperatureF,
      warnings,
      resultState.errors
    );
  }

  const finalFractions = fractionsFromMoles(finalStartTemperatureState.components);
  const finalO2 = percentFromFraction(finalFractions.o2);
  const finalHe = percentFromFraction(finalFractions.he);
  const finalN2 = percentFromFraction(finalFractions.n2);
  appendMixSafetyWarnings(warnings, finalO2);

  return {
    success: true,
    finalO2,
    finalHe,
    finalN2,
    startPressurePsi,
    goalPressurePsi,
    resultPressurePsi: resultState.pressurePsi,
    addedPressure: Math.max(0, goalPressurePsi - startPressurePsi),
    startTemperatureF,
    resultTemperatureF,
    topOffMoles,
    z: resultState.z,
    startZ,
    goalZ: finalStartTemperatureState.z,
    waterVolumeLiters,
    warnings: [...new Set(warnings)],
    errors: []
  };
};

export const calculateRealGasStandardBlend = (
  settings: RealGasBlendSettings,
  inputs: StandardBlendInput,
  topGas: GasSelection
): RealGasBlendResult => {
  const startPressurePsi = fromDisplayPressure(inputs.startPressure ?? 0, settings.pressureUnit);
  const targetPressurePsi = fromDisplayPressure(inputs.targetPressure ?? 0, settings.pressureUnit);
  const tankSizeCuFt = inputs.tankSizeCuFt ?? 80;
  const tankRatedPressurePsi = inputs.tankRatedPressurePsi ?? 3000;
  const waterVolumeLiters = tankWaterVolumeLiters(tankSizeCuFt, tankRatedPressurePsi);
  const warnings: string[] = [];
  const errors: string[] = [];

  if (!Number.isFinite(targetPressurePsi)) {
    return {
      success: false,
      steps: [],
      startHotPressurePsi: startPressurePsi,
      finalHotPressurePsi: targetPressurePsi,
      targetSettledPressurePsi: targetPressurePsi,
      warnings,
      errors: ["Target pressure must be a finite value."]
    };
  }

  if (targetPressurePsi <= 0) {
    return {
      success: false,
      steps: [],
      startHotPressurePsi: startPressurePsi,
      finalHotPressurePsi: targetPressurePsi,
      targetSettledPressurePsi: targetPressurePsi,
      warnings,
      errors: ["Target pressure must be greater than zero."]
    };
  }

  if (!Number.isFinite(startPressurePsi)) {
    return {
      success: false,
      steps: [],
      startHotPressurePsi: startPressurePsi,
      finalHotPressurePsi: targetPressurePsi,
      targetSettledPressurePsi: targetPressurePsi,
      warnings,
      errors: ["Start pressure must be a finite value."]
    };
  }

  if (startPressurePsi < 0) {
    return {
      success: false,
      steps: [],
      startHotPressurePsi: startPressurePsi,
      finalHotPressurePsi: targetPressurePsi,
      targetSettledPressurePsi: targetPressurePsi,
      warnings,
      errors: ["Start pressure cannot be negative."]
    };
  }

  if (waterVolumeLiters <= 0) {
    return {
      success: false,
      steps: [],
      startHotPressurePsi: startPressurePsi,
      finalHotPressurePsi: targetPressurePsi,
      targetSettledPressurePsi: targetPressurePsi,
      warnings,
      errors: ["Tank size and rated pressure are required for GERG-2008 correction."]
    };
  }

  const startFractions = gasFractionsFromPercents(inputs.startO2 ?? 21, inputs.startHe ?? 0);
  const targetFractions = gasFractionsFromPercents(inputs.targetO2 ?? 32, inputs.targetHe ?? 0);
  const topFractions = gasFractionsFromPercents(topGas.o2, topGas.he);
  if (invalidGergMix(startFractions, targetFractions, topFractions)) {
    return {
      success: false,
      steps: [],
      startHotPressurePsi: startPressurePsi,
      finalHotPressurePsi: targetPressurePsi,
      targetSettledPressurePsi: targetPressurePsi,
      warnings,
      errors: ["Gas fractions must be between 0% and 100%, and O2% + He% must not exceed 100%."]
    };
  }

  const targetO2Percent = inputs.targetO2 ?? 32;
  if (targetO2Percent < 18) {
    warnings.push("Hypoxic mix (<18% O2).");
  }
  if (targetO2Percent > 40) {
    warnings.push("High O2 - fire risk (>40% O2).");
  }

  const startTemperatureK = fahrenheitToKelvin(inputs.startTemperatureF ?? DEFAULT_START_TEMPERATURE_F);
  const startTemperatureF = inputs.startTemperatureF ?? DEFAULT_START_TEMPERATURE_F;
  const settledTemperatureK = fahrenheitToKelvin(inputs.settledTemperatureF ?? DEFAULT_SETTLED_TEMPERATURE_F);

  // A cylinder at 0 gauge still holds 1 atm absolute of the start mix, so 0 gauge is not a vacuum.
  const startDensity = gergDensityFromPressure(startTemperatureK, gaugePsiToAbsoluteKpa(startPressurePsi), startFractions);
  warnings.push(...startDensity.warnings);
  if (!startDensity.success) {
    return {
      success: false,
      steps: [],
      startHotPressurePsi: startPressurePsi,
      finalHotPressurePsi: targetPressurePsi,
      targetSettledPressurePsi: targetPressurePsi,
      warnings,
      errors: startDensity.errors
    };
  }
  const startComponents = componentMolesFromTotal(startDensity.densityMolPerLiter * waterVolumeLiters, startFractions);

  const targetDensity = gergDensityFromPressure(settledTemperatureK, gaugePsiToAbsoluteKpa(targetPressurePsi), targetFractions);
  warnings.push(...targetDensity.warnings);
  if (!targetDensity.success) {
    return {
      success: false,
      steps: [],
      startHotPressurePsi: startPressurePsi,
      finalHotPressurePsi: targetPressurePsi,
      targetSettledPressurePsi: targetPressurePsi,
      warnings,
      errors: targetDensity.errors
    };
  }

  const targetComponents = componentMolesFromTotal(targetDensity.densityMolPerLiter * waterVolumeLiters, targetFractions);
  const delta = {
    o2: targetComponents.o2 - startComponents.o2,
    he: targetComponents.he - startComponents.he,
    n2: targetComponents.n2 - startComponents.n2
  };

  const noNitrogenFailure = (): RealGasBlendResult => ({
    success: false,
    steps: [],
    startHotPressurePsi: startPressurePsi,
    finalHotPressurePsi: targetPressurePsi,
    targetSettledPressurePsi: targetPressurePsi,
    warnings,
    errors: ["Selected top-off gas has no nitrogen and cannot reach the target N2 fraction."]
  });
  const removeGasFailure = (): RealGasBlendResult => ({
    success: false,
    steps: [],
    startHotPressurePsi: startPressurePsi,
    finalHotPressurePsi: targetPressurePsi,
    targetSettledPressurePsi: targetPressurePsi,
    warnings,
    errors: [NO_REAL_GAS_PLAN_ERROR]
  });
  const isInfeasible = (moles: AdditionMoles): boolean =>
    moles.topoff < -MOLE_TOLERANCE || moles.helium < -MOLE_TOLERANCE || moles.oxygen < -MOLE_TOLERANCE;

  // Without enough nitrogen anywhere, removing start gas only makes the shortfall larger.
  let split = splitAdditionMoles(delta, topFractions);
  if (!split) {
    return noNitrogenFailure();
  }

  let keptComponents = startComponents;
  let keptPressurePsi = startPressurePsi;
  let bleed: RealGasBleed | undefined;
  let residualAdjusted = false;
  // A nitrogen-free top gas leaves excess start nitrogen out of the split, so check it as well.
  if (isInfeasible(split) || delta.n2 < -MOLE_TOLERANCE) {
    // Some start gas has to go. Keep as much as the target allows, down to the 1 atm at 0 gauge.
    const startMoles = totalMoles(startComponents);
    const psiPerMole = idealEquivalentPsiPerMole(waterVolumeLiters);
    const residualDensity = gergDensityFromPressure(startTemperatureK, gaugePsiToAbsoluteKpa(0), startFractions);
    if (!residualDensity.success) {
      return { ...removeGasFailure(), errors: residualDensity.errors };
    }
    const residualStartMoles = Math.min(startMoles, residualDensity.densityMolPerLiter * waterVolumeLiters);
    const mostKept = mostKeptStartMoles(targetComponents, startFractions, topFractions, startMoles);
    residualAdjusted = mostKept === null || mostKept < residualStartMoles - MOLE_TOLERANCE;
    const keptMoles = mostKept === null || residualAdjusted ? residualStartMoles : mostKept;

    if ((startMoles - keptMoles) * psiPerMole > MIN_BLEED_PSI) {
      keptComponents = componentMolesFromTotal(keptMoles, startFractions);
      const drained = stateFromComponents(startTemperatureK, keptComponents, waterVolumeLiters);
      if (!drained.success) {
        return { ...removeGasFailure(), errors: drained.errors };
      }
      keptPressurePsi = residualAdjusted ? 0 : Math.max(0, drained.pressurePsi);
      bleed = {
        stopPressurePsi: keptPressurePsi,
        pressureChangePsi: keptPressurePsi - startPressurePsi,
        temperatureF: startTemperatureF,
        z: drained.z
      };
    }

    if (!residualAdjusted) {
      const afterBleed = splitAdditionMoles(
        {
          o2: targetComponents.o2 - keptMoles * startFractions.o2,
          he: targetComponents.he - keptMoles * startFractions.he,
          n2: targetComponents.n2 - keptMoles * startFractions.n2
        },
        topFractions
      );
      if (!afterBleed || isInfeasible(afterBleed)) {
        return removeGasFailure();
      }
      // The addition that limits the bleed is zero up to rounding, and one that nearly limits it can
      // be too small to meter. Leave both out, like the ideal bleed plan.
      const meterable = (moles: number): number => (moles * psiPerMole > MIN_BLEED_PLAN_ADDITION_PSI ? moles : 0);
      split = {
        helium: meterable(afterBleed.helium),
        oxygen: meterable(afterBleed.oxygen),
        topoff: meterable(afterBleed.topoff)
      };
    }
  }

  if (residualAdjusted) {
    // The 1 atm left in an empty cylinder cannot be bled off, so the exact target is out of reach.
    // Plan the gases as if the cylinder were empty, scaled so the total moles still match the target,
    // and report the mix this plan actually ends at.
    const vacuumSplit = splitAdditionMoles(targetComponents, topFractions);
    if (!vacuumSplit) {
      return noNitrogenFailure();
    }
    if (isInfeasible(vacuumSplit)) {
      return removeGasFailure();
    }
    const targetTotal = totalMoles(targetComponents);
    const residualMoles = totalMoles(keptComponents);
    if (bleed && targetTotal <= residualMoles) {
      return removeGasFailure();
    }
    const initialScale = targetTotal > MOLE_TOLERANCE ? Math.max(0, (targetTotal - residualMoles) / targetTotal) : 0;
    // The residual shifts the final mix slightly, so refine the scale until the final mix's density at
    // the target pressure and settled temperature matches the cylinder contents.
    const scale = refineAdditionScaleToSettledTarget(
      keptComponents,
      [
        { moles: vacuumSplit.helium, fractions: pureHeliumFractions },
        { moles: vacuumSplit.oxygen, fractions: pureOxygenFractions },
        { moles: vacuumSplit.topoff, fractions: topFractions }
      ],
      targetPressurePsi,
      settledTemperatureK,
      waterVolumeLiters,
      initialScale
    );
    split = {
      helium: vacuumSplit.helium * scale,
      oxygen: vacuumSplit.oxygen * scale,
      topoff: vacuumSplit.topoff * scale
    };
  }
  const { topoff: topoffMoles, helium: heliumMoles, oxygen: oxygenMoles } = split;

  const plannedSteps: StepPlan[] = [];
  if (heliumMoles > MOLE_TOLERANCE) {
    plannedSteps.push({ kind: "helium", gasName: "Helium", moles: heliumMoles, fractions: pureHeliumFractions });
  }
  if (oxygenMoles > MOLE_TOLERANCE) {
    plannedSteps.push({ kind: "oxygen", gasName: "Oxygen", moles: oxygenMoles, fractions: pureOxygenFractions });
  }
  if (topoffMoles > MOLE_TOLERANCE) {
    plannedSteps.push({ kind: "topoff", gasName: topGas.name, moles: topoffMoles, fractions: topFractions });
  }
  const additions: RealGasAddition[] = plannedSteps.map((step) => ({
    kind: step.kind,
    gasName: step.gasName,
    moles: step.moles
  }));

  let residualAdjustedMix: RealGasBlendResult["residualAdjustedMix"];
  if (residualAdjusted) {
    const finalComponents = plannedSteps.reduce(
      (components, step) => addGasMoles(components, step.moles, step.fractions),
      keptComponents
    );
    const finalFractions = fractionsFromMoles(finalComponents);
    residualAdjustedMix = {
      o2: percentFromFraction(finalFractions.o2),
      he: percentFromFraction(finalFractions.he),
      n2: percentFromFraction(finalFractions.n2)
    };
    replaceSafetyWarningsWithReachedMix(warnings, residualAdjustedMix.o2);
    warnings.push(residualAdjustedMixWarning(residualAdjustedMix));
  }

  const simulation = simulateRealGasStages(
    keptComponents,
    plannedSteps.map((step) => ({
      key: step.kind,
      gasName: step.gasName,
      moles: step.moles,
      fractions: step.fractions,
      temperatureF: stepTemperatureF(inputs, step.kind, startTemperatureF)
    })),
    waterVolumeLiters,
    keptPressurePsi
  );
  warnings.push(...simulation.warnings);
  const steps: RealGasBlendStep[] = simulation.steps.map((step) => ({
    kind: step.key,
    gasName: step.gasName,
    molesAdded: step.molesAdded,
    stopPressurePsi: step.stopPressurePsi,
    pressureChangePsi: step.pressureChangePsi,
    temperatureF: step.temperatureF,
    z: step.z
  }));

  return {
    success: simulation.success,
    ...(bleed && { bleed }),
    steps,
    startHotPressurePsi: simulation.startHotPressurePsi,
    finalHotPressurePsi: simulation.finalHotPressurePsi,
    targetSettledPressurePsi: targetPressurePsi,
    additions,
    waterVolumeLiters,
    startZ: simulation.startZ ?? bleed?.z,
    residualAdjustedMix,
    warnings: simulation.success ? [...new Set(warnings)] : warnings,
    errors: simulation.success ? errors : simulation.errors
  };
};
