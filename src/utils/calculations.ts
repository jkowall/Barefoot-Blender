import type { DepthUnit, GasDefinition, PressureUnit } from "../state/settings";
import type { StandardBlendInput, MultiGasInput, TopOffInput } from "../state/session";
import { depthPerAtm, fromDisplayPressure, resolveFillPressureDisplay, toDisplayPressure } from "./units";

/** Standard Blend input after the caller has defaulted every pressure and mix field. */
export type ResolvedStandardBlendInput = StandardBlendInput &
  Required<Pick<StandardBlendInput, "startPressure" | "targetPressure" | "startO2" | "startHe" | "targetO2" | "targetHe">>;

/** Top-Off input after the caller has defaulted every pressure and mix field. */
export type ResolvedTopOffInput = TopOffInput &
  Required<Pick<TopOffInput, "startPressure" | "finalPressure" | "startO2" | "startHe">>;

export type GasSelection = {
  id: string;
  name: string;
  o2: number;
  he: number;
};

export type BlendStep = {
  kind: "bleed" | "helium" | "oxygen" | "topoff";
  amount: number;
  gasName: string;
};

export type BlendResult = {
  success: boolean;
  steps: BlendStep[];
  warnings: string[];
  errors: string[];
  bleedPressure?: number;
};

export type BlendVolumes = {
  helium: number;
  oxygen: number;
  topoff: number;
};

export type TopOffProjectionRow = {
  startPressure: number;
  helium: number | null;
  oxygen: number | null;
  topGas: number | null;
  feasible: boolean;
};

export type TopOffResult = {
  success: boolean;
  finalO2: number;
  finalHe: number;
  finalN2: number;
  finalPressure: number;
  addedPressure: number;
  warnings: string[];
  errors: string[];
};

type BlendInputs = {
  startPressure: number;
  targetPressure: number;
  startO2: number;
  startHe: number;
  targetO2: number;
  targetHe: number;
  topGas: GasSelection;
};

type SolveOutcome = {
  success: boolean;
  requiresBleed: boolean;
  message?: string;
  helium?: number;
  oxygen?: number;
  topoff?: number;
};

type BlendFractions = {
  startO2Fraction: number;
  startHeFraction: number;
  startN2Fraction: number;
  targetO2Fraction: number;
  targetHeFraction: number;
  targetN2: number;
  topO2Fraction: number;
  topHeFraction: number;
  topN2Fraction: number;
};

const tolerance = 1e-6;

// Smallest addition a bleed plan lists. The bleed puts the fill on a constraint boundary, so
// at least one addition is zero in exact math; inputs that nearly put two constraints on the
// same boundary (a target He% rounded to 4 decimals) leave thousandths of a PSI that would
// render as "+0 PSI" steps.
export const MIN_BLEED_PLAN_ADDITION_PSI = 0.01;

const isCloseToZero = (value: number, eps = tolerance): boolean => Math.abs(value) <= eps;

const fraction = (percent: number): number => percent / 100;

export const clampPercent = (value: number): number => Math.min(100, Math.max(0, value));

export const clampPressure = (value: number): number => Math.max(0, value);

export const clampDepth = (value: number): number => Math.max(0, value);

const sanitizeMix = (o2: number, he: number): { valid: boolean; message?: string } => {
  if (o2 < 0 || he < 0) {
    return { valid: false, message: "Gas fractions cannot be negative." };
  }
  if (o2 > 100 || he > 100) {
    return { valid: false, message: "Gas fractions cannot exceed 100%." };
  }
  if (o2 + he > 100 + 1e-9) {
    return { valid: false, message: "O2% + He% must be 100% or less." };
  }
  return { valid: true };
};

const solveBlendInternal = (
  startPressure: number,
  targetPressure: number,
  fractions: BlendFractions
): SolveOutcome => {
  const {
    startO2Fraction,
    startHeFraction,
    startN2Fraction,
    targetO2Fraction,
    targetHeFraction,
    targetN2,
    topO2Fraction,
    topHeFraction,
    topN2Fraction
  } = fractions;

  const dTotal = targetPressure - startPressure;
  const dO2 = targetPressure * targetO2Fraction - startPressure * startO2Fraction;
  const dHe = targetPressure * targetHeFraction - startPressure * startHeFraction;
  const dN2 = targetPressure * targetN2 - startPressure * startN2Fraction;

  if (dO2 < -tolerance || dHe < -tolerance || dN2 < -tolerance) {
    return {
      success: false,
      requiresBleed: true,
      message: "Start mix exceeds target specification. Bleed-down recommended."
    };
  }

  if (isCloseToZero(dTotal)) {
    return { success: false, requiresBleed: false, message: "Target pressure matches start pressure." };
  }

  let topoff: number;
  let helium: number;
  let oxygen: number;

  if (topN2Fraction > tolerance) {
    topoff = (dTotal - dHe - dO2) / topN2Fraction;
    helium = dHe - topHeFraction * topoff;
    oxygen = dO2 - topO2Fraction * topoff;
  } else {
    const nitrogenDeltaOk = Math.abs(dTotal - (dHe + dO2)) <= 1e-4;
    if (!nitrogenDeltaOk) {
      return {
        success: false,
        requiresBleed: true,
        message: "Selected top-off gas cannot reach target without bleed-down."
      };
    }
    topoff = 0;
    helium = dHe;
    oxygen = dO2;
  }

  if (helium < -tolerance || oxygen < -tolerance || topoff < -tolerance) {
    return {
      success: false,
      requiresBleed: true,
      message: "Blend requires removing gas. Bleed-down suggested."
    };
  }

  helium = Math.max(0, helium);
  oxygen = Math.max(0, oxygen);
  topoff = Math.max(0, topoff);

  const finalPressure = startPressure + helium + oxygen + topoff;
  if (Math.abs(finalPressure - targetPressure) > 0.5) {
    return {
      success: false,
      requiresBleed: true,
      message: "Unable to match target pressure with current inputs."
    };
  }

  return {
    success: true,
    requiresBleed: false,
    helium,
    oxygen,
    topoff
  };
};

const solveBlend = (inputs: BlendInputs): SolveOutcome => {
  const {
    startPressure,
    targetPressure,
    startO2,
    startHe,
    targetO2,
    targetHe,
    topGas
  } = inputs;

  if (targetPressure <= 0) {
    return { success: false, requiresBleed: false, message: "Target pressure must be greater than zero." };
  }

  const startCheck = sanitizeMix(startO2, startHe);
  if (!startCheck.valid) {
    return { success: false, requiresBleed: false, message: startCheck.message };
  }
  const targetCheck = sanitizeMix(targetO2, targetHe);
  if (!targetCheck.valid) {
    return { success: false, requiresBleed: false, message: targetCheck.message };
  }
  const topCheck = sanitizeMix(topGas.o2, topGas.he);
  if (!topCheck.valid) {
    return { success: false, requiresBleed: false, message: topCheck.message };
  }

  const targetN2 = 1 - fraction(targetO2) - fraction(targetHe);
  if (targetN2 < -tolerance) {
    return {
      success: false,
      requiresBleed: false,
      message: "Target mix is not physically possible."
    };
  }

  // Checked after the mixes so the bleed-down search never plans from an invalid mix.
  if (startPressure > targetPressure + tolerance) {
    return {
      success: false,
      requiresBleed: true,
      message: "Target pressure is below current pressure. Bleed-down required."
    };
  }

  const startO2Fraction = fraction(startO2);
  const startHeFraction = fraction(startHe);
  const startN2Fraction = Math.max(0, 1 - startO2Fraction - startHeFraction);

  const targetO2Fraction = fraction(targetO2);
  const targetHeFraction = fraction(targetHe);

  const topO2Fraction = fraction(topGas.o2);
  const topHeFraction = fraction(topGas.he);
  const topN2Fraction = Math.max(0, 1 - topO2Fraction - topHeFraction);

  return solveBlendInternal(startPressure, targetPressure, {
    startO2Fraction,
    startHeFraction,
    startN2Fraction,
    targetO2Fraction,
    targetHeFraction,
    targetN2,
    topO2Fraction,
    topHeFraction,
    topN2Fraction
  });
};

// An amount solveBlendInternal checks, as a function of the start pressure b: atZero + perPsi * b.
type AffineInStartPsi = { atZero: number; perPsi: number };

// Highest start pressure in [0, ceilingPsi] at which every amount solveBlendInternal checks is
// non-negative, or null when no start pressure in that range works. Each amount is affine in the
// start pressure b, so the workable pressures form one range: an amount that falls as b rises caps
// it, and one that rises with b (oxygen when the top gas is richer in O2 than the target) floors
// it. A nitrogen-free top gas cannot add the nitrogen the target needs, so the start must hold
// exactly that much, which pins b to a single pressure. An amount that moves by no more than
// tolerance across [0, ceilingPsi] sets no limit here; solveBlendInternal still checks it.
const leastBleedPressurePsi = (
  targetPressure: number,
  fractions: BlendFractions,
  ceilingPsi: number
): number | null => {
  const {
    startO2Fraction,
    startHeFraction,
    startN2Fraction,
    targetO2Fraction,
    targetHeFraction,
    targetN2,
    topO2Fraction,
    topHeFraction,
    topN2Fraction
  } = fractions;

  const dO2: AffineInStartPsi = { atZero: targetPressure * targetO2Fraction, perPsi: -startO2Fraction };
  const dHe: AffineInStartPsi = { atZero: targetPressure * targetHeFraction, perPsi: -startHeFraction };
  const dN2: AffineInStartPsi = { atZero: targetPressure * targetN2, perPsi: -startN2Fraction };
  // dTotal - dHe - dO2: the nitrogen solveBlendInternal asks the top gas to supply.
  const topN2Needed: AffineInStartPsi = {
    atZero: targetPressure - dHe.atZero - dO2.atZero,
    perPsi: -1 - dHe.perPsi - dO2.perPsi
  };

  // Whether an amount moves by more than tolerance across the range. A per-PSI cutoff would drop
  // slopes such as -1.3e-7 that still move an addition by 4e-4 psi over 3000 psi.
  const moves = (perPsi: number): boolean => Math.abs(perPsi) * ceilingPsi > tolerance;

  let minPsi = 0;
  let maxPsi = ceilingPsi;
  const amounts = [dO2, dHe, dN2];
  if (topN2Fraction > tolerance) {
    const topoff = { atZero: topN2Needed.atZero / topN2Fraction, perPsi: topN2Needed.perPsi / topN2Fraction };
    amounts.push(
      topoff,
      { atZero: dHe.atZero - topHeFraction * topoff.atZero, perPsi: dHe.perPsi - topHeFraction * topoff.perPsi },
      { atZero: dO2.atZero - topO2Fraction * topoff.atZero, perPsi: dO2.perPsi - topO2Fraction * topoff.perPsi }
    );
  } else if (moves(dN2.perPsi)) {
    // dN2 is topN2Needed rounded differently; pinning with dN2's own coefficients puts the pin
    // exactly on dN2's cap below, so rounding cannot leave an empty range.
    const exactPsi = -dN2.atZero / dN2.perPsi;
    minPsi = Math.max(minPsi, exactPsi);
    maxPsi = Math.min(maxPsi, exactPsi);
  }

  for (const { atZero, perPsi } of amounts) {
    if (!moves(perPsi)) {
      continue;
    }
    if (perPsi < 0) {
      maxPsi = Math.min(maxPsi, -atZero / perPsi);
    } else {
      minPsi = Math.max(minPsi, -atZero / perPsi);
    }
  }

  return minPsi <= maxPsi + tolerance ? Math.max(0, maxPsi) : null;
};

const findBleedSolution = (inputs: BlendInputs): SolveOutcome & { bleedPressure?: number } => {
  const { startPressure, targetPressure, startO2, startHe, targetO2, targetHe, topGas } = inputs;

  const fractions: BlendFractions = {
    startO2Fraction: fraction(startO2),
    startHeFraction: fraction(startHe),
    startN2Fraction: Math.max(0, 1 - fraction(startO2) - fraction(startHe)),
    targetO2Fraction: fraction(targetO2),
    targetHeFraction: fraction(targetHe),
    targetN2: 1 - fraction(targetO2) - fraction(targetHe),
    topO2Fraction: fraction(topGas.o2),
    topHeFraction: fraction(topGas.he),
    topN2Fraction: Math.max(0, 1 - fraction(topGas.o2) - fraction(topGas.he))
  };

  // Keep as much of the start gas as possible. The kept gas can never exceed the target pressure.
  const bleedPressure = leastBleedPressurePsi(targetPressure, fractions, Math.min(startPressure, targetPressure));
  if (bleedPressure !== null) {
    const attempt = solveBlendInternal(bleedPressure, targetPressure, fractions);
    if (attempt.success) {
      return { ...attempt, bleedPressure };
    }
    // The range reaches the target pressure only when the start already holds the target mix, so
    // every addition there is zero. solveBlendInternal rejects a fill that adds nothing after its
    // composition checks pass (requiresBleed false); bleeding to the target pressure is the plan.
    if (isCloseToZero(targetPressure - bleedPressure) && !attempt.requiresBleed) {
      return { success: true, requiresBleed: false, helium: 0, oxygen: 0, topoff: 0, bleedPressure: targetPressure };
    }
  }

  // Fall back to draining the tank completely.
  const emptyAttempt = solveBlend({ ...inputs, startPressure: 0 });
  return emptyAttempt.success ? { ...emptyAttempt, bleedPressure: 0 } : { success: false, requiresBleed: true };
};

export const summarizeBlendVolumes = (result: BlendResult): BlendVolumes => {
  const summary: BlendVolumes = {
    helium: 0,
    oxygen: 0,
    topoff: 0
  };

  if (!result.success) {
    return summary;
  }

  for (const step of result.steps) {
    if (step.kind === "helium") {
      summary.helium += step.amount;
    } else if (step.kind === "oxygen") {
      summary.oxygen += step.amount;
    } else if (step.kind === "topoff") {
      summary.topoff += step.amount;
    }
  }

  return summary;
};

const targetMixWarnings = (targetO2: number): string[] => {
  const warnings: string[] = [];
  if (targetO2 < 18) {
    warnings.push("Hypoxic mix (<18% O2).");
  }
  if (targetO2 > 40) {
    warnings.push("High O2 - fire risk (>40% O2).");
  }
  return warnings;
};

export const calculateStandardBlend = (
  settings: { pressureUnit: PressureUnit },
  inputs: StandardBlendInput,
  topGas: GasSelection
): BlendResult => {
  const startPressurePsi = fromDisplayPressure(inputs.startPressure ?? 0, settings.pressureUnit);
  const targetPressurePsi = fromDisplayPressure(inputs.targetPressure ?? 0, settings.pressureUnit);

  const blendInputs: BlendInputs = {
    startPressure: startPressurePsi,
    targetPressure: targetPressurePsi,
    startO2: inputs.startO2 ?? 21,
    startHe: inputs.startHe ?? 0,
    targetO2: inputs.targetO2 ?? 32,
    targetHe: inputs.targetHe ?? 0,
    topGas
  };

  const primary = solveBlend(blendInputs);

  const warnings = targetMixWarnings(blendInputs.targetO2);

  if (primary.success) {
    const steps: BlendStep[] = [];
    if (primary.helium && primary.helium > tolerance) {
      steps.push({ kind: "helium", amount: primary.helium, gasName: "Helium" });
    }
    if (primary.oxygen && primary.oxygen > tolerance) {
      steps.push({ kind: "oxygen", amount: primary.oxygen, gasName: "Oxygen" });
    }
    if (primary.topoff && primary.topoff > tolerance) {
      steps.push({ kind: "topoff", amount: primary.topoff, gasName: topGas.name });
    }

    return {
      success: true,
      steps,
      warnings,
      errors: []
    };
  }

  if (!primary.requiresBleed) {
    return {
      success: false,
      steps: [],
      warnings,
      errors: primary.message ? [primary.message] : ["Calculation failed."]
    };
  }

  if (startPressurePsi <= tolerance) {
    return {
      success: false,
      steps: [],
      warnings,
      errors: [primary.message ?? "Blend is not possible with current inputs."]
    };
  }

  const bleed = findBleedSolution(blendInputs);
  if (!bleed.success || bleed.bleedPressure === undefined) {
    return {
      success: false,
      steps: [],
      warnings,
      errors: [primary.message ?? "Unable to compute bleed-down solution."]
    };
  }

  const bleedAmount = startPressurePsi - bleed.bleedPressure;
  const steps: BlendStep[] = [
    {
      kind: "bleed",
      amount: bleedAmount,
      gasName: "Bleed"
    }
  ];

  if (bleed.helium && bleed.helium > MIN_BLEED_PLAN_ADDITION_PSI) {
    steps.push({ kind: "helium", amount: bleed.helium, gasName: "Helium" });
  }
  if (bleed.oxygen && bleed.oxygen > MIN_BLEED_PLAN_ADDITION_PSI) {
    steps.push({ kind: "oxygen", amount: bleed.oxygen, gasName: "Oxygen" });
  }
  if (bleed.topoff && bleed.topoff > MIN_BLEED_PLAN_ADDITION_PSI) {
    steps.push({ kind: "topoff", amount: bleed.topoff, gasName: topGas.name });
  }

  return {
    success: true,
    steps,
    warnings,
    errors: [],
    bleedPressure: bleed.bleedPressure
  };
};

export const projectTopOffChart = (
  settings: { pressureUnit: PressureUnit },
  baseInputs: ResolvedStandardBlendInput,
  topGas: GasSelection
): TopOffProjectionRow[] => {
  const basePressurePsi = fromDisplayPressure(baseInputs.startPressure, settings.pressureUnit);
  const step = settings.pressureUnit === "psi" ? 100 : 10;
  const deltas = [0, step, step * 2, step * 3];

  return deltas.map((deltaDisplay) => {
    const adjustedDisplay = baseInputs.startPressure - deltaDisplay;
    const adjustedPsi = basePressurePsi - fromDisplayPressure(deltaDisplay, settings.pressureUnit);

    if (adjustedDisplay < 0 || adjustedPsi < 0) {
      return {
        startPressure: Math.max(0, adjustedPsi),
        helium: null,
        oxygen: null,
        topGas: null,
        feasible: false
      };
    }

    const attemptInputs: StandardBlendInput = {
      ...baseInputs,
      startPressure: adjustedDisplay
    };

    const result = calculateStandardBlend(settings, attemptInputs, topGas);
    if (!result.success) {
      return {
        startPressure: adjustedPsi,
        helium: null,
        oxygen: null,
        topGas: null,
        feasible: false
      };
    }

    let helium = 0;
    let oxygen = 0;
    let topoff = 0;
    let hasBleed = false;

    for (const step of result.steps) {
      if (step.kind === "helium") {
        helium = step.amount;
      } else if (step.kind === "oxygen") {
        oxygen = step.amount;
      } else if (step.kind === "topoff") {
        topoff = step.amount;
      } else if (step.kind === "bleed") {
        hasBleed = true;
      }
    }

    if (hasBleed) {
      return {
        startPressure: adjustedPsi,
        helium: null,
        oxygen: null,
        topGas: null,
        feasible: false
      };
    }

    return {
      startPressure: adjustedPsi,
      helium,
      oxygen,
      topGas: topoff,
      feasible: true
    };
  });
};

// Fills that add only oxygen and top gas to a start mix at pressure b (PSI) form a
// one-parameter family. The added amounts and the resulting target He fraction are
// affine in b, so the start pressures that work form an interval and are solved exactly.
// A top gas without nitrogen is never used, matching solveBlendInternal, so the start's
// inert gas (He + N2) must then equal the target's.
type HeliumFreeFamily = {
  minStartPsi: number;
  maxStartPsi: number;
  // Target He fraction reached from start pressure b: heFractionAtZero + heFractionPerPsi * b.
  heFractionAtZero: number;
  heFractionPerPsi: number;
};

const solveHeliumFreeFamily = (
  targetPressurePsi: number,
  startO2Fraction: number,
  startHeFraction: number,
  targetO2Fraction: number,
  topGas: GasSelection
): HeliumFreeFamily | null => {
  const startInert = 1 - startO2Fraction;
  const targetInert = 1 - targetO2Fraction;
  const topO2Fraction = fraction(topGas.o2);
  const topHeFraction = fraction(topGas.he);
  const topInert = 1 - topO2Fraction;
  const topUsable = 1 - topO2Fraction - topHeFraction > tolerance;

  // Top-off and oxygen as value(b) = atZero + perPsi * b.
  const topoffAtZero = topUsable ? (targetPressurePsi * targetInert) / topInert : 0;
  const topoffPerPsi = topUsable ? -startInert / topInert : 0;
  const oxygenAtZero = targetPressurePsi - topoffAtZero;
  const oxygenPerPsi = -1 - topoffPerPsi;

  let minStartPsi = 0;
  let maxStartPsi = targetPressurePsi;
  // Narrow [minStartPsi, maxStartPsi] to the b where atZero + perPsi * b >= 0.
  const requireNonNegative = (atZero: number, perPsi: number): boolean => {
    if (Math.abs(perPsi) <= tolerance) {
      return atZero >= -tolerance;
    }
    const boundary = -atZero / perPsi;
    if (perPsi > 0) {
      minStartPsi = Math.max(minStartPsi, boundary);
    } else {
      maxStartPsi = Math.min(maxStartPsi, boundary);
    }
    return true;
  };

  const inertAtZero = targetPressurePsi * targetInert;
  const feasible =
    requireNonNegative(oxygenAtZero, oxygenPerPsi) &&
    requireNonNegative(inertAtZero, -startInert) &&
    (topUsable || requireNonNegative(-inertAtZero, startInert));

  if (!feasible || minStartPsi > maxStartPsi + tolerance) {
    return null;
  }

  return {
    minStartPsi,
    maxStartPsi: Math.max(minStartPsi, maxStartPsi),
    heFractionAtZero: (topoffAtZero * topHeFraction) / targetPressurePsi,
    heFractionPerPsi: (startHeFraction + topoffPerPsi * topHeFraction) / targetPressurePsi
  };
};

const addsHelium = (blend: BlendResult): boolean => summarizeBlendVolumes(blend).helium > tolerance;

// Plans a helium-free fill from fillFromPsi. calculateStandardBlend rejects a start that
// already sits at the target pressure; a helium-free fill only ends there when the start
// mix is the target mix, so that plan adds nothing.
const planHeliumFreeFill = (
  settings: { pressureUnit: PressureUnit },
  inputs: ResolvedStandardBlendInput,
  topGas: GasSelection,
  fillFromPsi: number
): BlendResult => {
  const targetPressurePsi = fromDisplayPressure(inputs.targetPressure, settings.pressureUnit);
  const startPressurePsi = fromDisplayPressure(inputs.startPressure, settings.pressureUnit);
  if (
    isCloseToZero(targetPressurePsi - fillFromPsi) &&
    isCloseToZero(targetPressurePsi - startPressurePsi)
  ) {
    return { success: true, steps: [], warnings: targetMixWarnings(inputs.targetO2), errors: [] };
  }
  return calculateStandardBlend(settings, inputs, topGas);
};

export type StartPressureSolveResult = {
  success: boolean;
  startPressurePsi: number;
  blend: BlendResult | null;
  warnings: string[];
  errors: string[];
};

// Start pressure of the current start mix from which the target blends with oxygen and
// top gas alone. When helium pins a single start pressure, that pressure is returned;
// when the target's helium does not depend on it (for example nitrox from Air), the
// working start pressure nearest the current one is returned.
export const solveRequiredStartPressure = (
  settings: { pressureUnit: PressureUnit },
  inputs: ResolvedStandardBlendInput,
  topGas: GasSelection
): StartPressureSolveResult => {
  const failure = (message: string): StartPressureSolveResult => ({
    success: false,
    startPressurePsi: 0,
    blend: null,
    warnings: [],
    errors: [message]
  });

  const targetPressurePsi = fromDisplayPressure(inputs.targetPressure, settings.pressureUnit);
  if (targetPressurePsi <= tolerance) {
    return failure("Target pressure must be greater than zero.");
  }

  const tooLittleHelium = "Target cannot be met without adding helium at full cylinder pressure.";
  const unsolvable = "Unable to determine required start pressure without helium addition.";

  const family = solveHeliumFreeFamily(
    targetPressurePsi,
    fraction(inputs.startO2),
    fraction(inputs.startHe),
    fraction(inputs.targetO2),
    topGas
  );
  if (!family) {
    return failure(unsolvable);
  }

  const { minStartPsi, maxStartPsi, heFractionAtZero, heFractionPerPsi } = family;
  const targetHeFraction = fraction(inputs.targetHe);
  const heAt = (startPsi: number): number => heFractionAtZero + heFractionPerPsi * startPsi;
  const reachableHeMax = Math.max(heAt(minStartPsi), heAt(maxStartPsi));
  const reachableHeMin = Math.min(heAt(minStartPsi), heAt(maxStartPsi));

  if (targetHeFraction > reachableHeMax + tolerance) {
    return failure(tooLittleHelium);
  }
  if (targetHeFraction < reachableHeMin - tolerance) {
    return failure(unsolvable);
  }

  const currentStartPsi = fromDisplayPressure(inputs.startPressure, settings.pressureUnit);
  const startPsi =
    Math.abs(heFractionPerPsi * targetPressurePsi) <= tolerance
      ? Math.min(maxStartPsi, Math.max(minStartPsi, currentStartPsi))
      : Math.min(
          maxStartPsi,
          Math.max(minStartPsi, (targetHeFraction - heFractionAtZero) / heFractionPerPsi)
        );

  const blend = planHeliumFreeFill(
    settings,
    { ...inputs, startPressure: toDisplayPressure(startPsi, settings.pressureUnit) },
    topGas,
    startPsi
  );
  if (!blend.success || addsHelium(blend)) {
    return failure(unsolvable);
  }

  return {
    success: true,
    startPressurePsi: startPsi,
    blend,
    warnings: blend.warnings,
    errors: []
  };
};

export type NoHeliumTargetResult = {
  success: boolean;
  targetHe: number;
  blend: BlendResult | null;
  warnings: string[];
  errors: string[];
};

// Highest target He% (target O2 and pressure held) that the current start tank reaches
// with oxygen and top gas alone, using the least bleed-down Standard Blend would plan.
// With a helium-free top gas this is the helium already in the tank, diluted to the
// target pressure; lower He% targets are reachable by bleeding first. The returned blend
// includes a bleed step when the start mix must be bled anyway.
export const solveMaxTargetWithoutHelium = (
  settings: { pressureUnit: PressureUnit },
  inputs: ResolvedStandardBlendInput,
  topGas: GasSelection
): NoHeliumTargetResult => {
  const maxHe = Math.max(0, Math.min(100 - inputs.targetO2, 100));
  if (maxHe <= tolerance) {
    return {
      success: true,
      targetHe: 0,
      blend: calculateStandardBlend(settings, { ...inputs, targetHe: 0 }, topGas),
      warnings: [],
      errors: []
    };
  }

  const failure = (message: string): NoHeliumTargetResult => ({
    success: false,
    targetHe: 0,
    blend: null,
    warnings: [],
    errors: [message]
  });

  const targetPressurePsi = fromDisplayPressure(inputs.targetPressure, settings.pressureUnit);
  if (targetPressurePsi <= tolerance) {
    return failure("Target pressure must be greater than zero.");
  }

  const unreachable = "Unable to achieve a target mix without helium addition.";
  const family = solveHeliumFreeFamily(
    targetPressurePsi,
    fraction(inputs.startO2),
    fraction(inputs.startHe),
    fraction(inputs.targetO2),
    topGas
  );
  const startPressurePsi = fromDisplayPressure(inputs.startPressure, settings.pressureUnit);
  if (!family || family.minStartPsi > startPressurePsi + tolerance) {
    return failure(unreachable);
  }

  const fillFromPsi = Math.min(family.maxStartPsi, startPressurePsi);
  const heFraction = family.heFractionAtZero + family.heFractionPerPsi * fillFromPsi;
  const targetHe = Math.min(maxHe, Math.max(0, heFraction * 100));

  const blend = planHeliumFreeFill(settings, { ...inputs, targetHe }, topGas, fillFromPsi);
  if (!blend.success || addsHelium(blend)) {
    return failure(unreachable);
  }

  return {
    success: true,
    targetHe,
    blend,
    warnings: blend.warnings,
    errors: []
  };
};

export const calculateTopOffBlend = (
  settings: { pressureUnit: PressureUnit },
  inputs: ResolvedTopOffInput,
  topGas: GasSelection
): TopOffResult => {
  const startPressurePsi = fromDisplayPressure(inputs.startPressure, settings.pressureUnit);
  const finalPressurePsi = fromDisplayPressure(inputs.finalPressure, settings.pressureUnit);

  if (finalPressurePsi <= tolerance) {
    return {
      success: false,
      finalO2: 0,
      finalHe: 0,
      finalN2: 0,
      finalPressure: finalPressurePsi,
      addedPressure: 0,
      warnings: [],
      errors: ["Final pressure must be greater than zero."]
    };
  }

  if (startPressurePsi < 0) {
    return {
      success: false,
      finalO2: 0,
      finalHe: 0,
      finalN2: 0,
      finalPressure: finalPressurePsi,
      addedPressure: 0,
      warnings: [],
      errors: ["Start pressure cannot be negative."]
    };
  }

  const addedPressurePsi = finalPressurePsi - startPressurePsi;
  if (addedPressurePsi < -tolerance) {
    return {
      success: false,
      finalO2: 0,
      finalHe: 0,
      finalN2: 0,
      finalPressure: finalPressurePsi,
      addedPressure: 0,
      warnings: [],
      errors: ["Final pressure is below current pressure. Bleed-down required."]
    };
  }

  const startCheck = sanitizeMix(inputs.startO2, inputs.startHe);
  if (!startCheck.valid) {
    return {
      success: false,
      finalO2: 0,
      finalHe: 0,
      finalN2: 0,
      finalPressure: finalPressurePsi,
      addedPressure: 0,
      warnings: [],
      errors: [startCheck.message ?? "Invalid start mix."]
    };
  }

  const topCheck = sanitizeMix(topGas.o2, topGas.he);
  if (!topCheck.valid) {
    return {
      success: false,
      finalO2: 0,
      finalHe: 0,
      finalN2: 0,
      finalPressure: finalPressurePsi,
      addedPressure: 0,
      warnings: [],
      errors: [topCheck.message ?? "Invalid top-off mix."]
    };
  }

  if (startPressurePsi <= tolerance && addedPressurePsi <= tolerance) {
    return {
      success: false,
      finalO2: 0,
      finalHe: 0,
      finalN2: 0,
      finalPressure: finalPressurePsi,
      addedPressure: 0,
      warnings: [],
      errors: ["No gas in cylinder. Add pressure or adjust inputs."]
    };
  }

  const totalPressurePsi = Math.max(finalPressurePsi, tolerance);
  const addedGasPsi = Math.max(0, addedPressurePsi);

  const startO2Fraction = fraction(inputs.startO2);
  const startHeFraction = fraction(inputs.startHe);
  const startN2Fraction = Math.max(0, 1 - startO2Fraction - startHeFraction);

  const topO2Fraction = fraction(topGas.o2);
  const topHeFraction = fraction(topGas.he);
  const topN2Fraction = Math.max(0, 1 - topO2Fraction - topHeFraction);

  const totalO2 = startPressurePsi * startO2Fraction + addedGasPsi * topO2Fraction;
  const totalHe = startPressurePsi * startHeFraction + addedGasPsi * topHeFraction;
  const totalN2 = startPressurePsi * startN2Fraction + addedGasPsi * topN2Fraction;

  const finalO2Fraction = Math.max(0, Math.min(1, totalO2 / totalPressurePsi));
  const finalHeFraction = Math.max(0, Math.min(1, totalHe / totalPressurePsi));
  const finalN2Fraction = Math.max(0, Math.min(1, totalN2 / totalPressurePsi));

  const finalO2Percent = finalO2Fraction * 100;
  const finalHePercent = finalHeFraction * 100;
  const finalN2Percent = Math.max(0, Math.min(100, finalN2Fraction * 100));

  const warnings: string[] = [];
  if (finalO2Percent < 18) {
    warnings.push("Hypoxic mix (<18% O2).");
  }
  if (finalO2Percent > 40) {
    warnings.push("High O2 - fire risk (>40% O2).");
  }

  return {
    success: true,
    finalO2: finalO2Percent,
    finalHe: finalHePercent,
    finalN2: finalN2Percent,
    finalPressure: finalPressurePsi,
    addedPressure: addedGasPsi,
    warnings,
    errors: []
  };
};

export type TopOffBleedSolveInput = {
  targetPercent: number;
  startPercent: number;
  topPercent: number;
  finalPressure: number | undefined;
  pressureUnit: PressureUnit;
  startPressurePsi: number;
};

/**
 * Reverse-solves the ideal bleed preview for a typed final O2 or He percentage. With P_total the
 * final pressure and P_start_adj the pressure left after bleeding:
 * P_total * Target = P_start_adj * Start + (P_total - P_start_adj) * Top, so
 * P_start_adj = P_total * (Target - Top) / (Start - Top).
 * An empty Final Pressure uses the same unit-aware fallback as the Top-Off bleed preview. Returns null
 * when the start and top-off fractions match, because bleeding cannot change the mix.
 */
export const solveTopOffBleedForTargetPercent = ({
  targetPercent,
  startPercent,
  topPercent,
  finalPressure,
  pressureUnit,
  startPressurePsi
}: TopOffBleedSolveInput): number | null => {
  const target = targetPercent / 100;
  const start = startPercent / 100;
  const pTotal = fromDisplayPressure(resolveFillPressureDisplay(finalPressure, pressureUnit), pressureUnit);
  const numerator = pTotal * (target - (topPercent / 100));
  const denominator = start - (topPercent / 100);

  if (Math.abs(denominator) > tolerance) {
    const neededStartPsi = numerator / denominator;
    const neededBleed = startPressurePsi - neededStartPsi;
    return clampPressure(Math.min(neededBleed, startPressurePsi));
  }
  return null;
};

type TwoGasBlendResult =
  | {
    success: true;
    gas1Amount: number;
    gas2Amount: number;
    finalO2: number;
    finalHe: number;
    warning?: string;
  }
  | {
    success: false;
    error: string;
  };

const solveTwoGasBlend = (
  targetPressurePsi: number,
  targetO2: number,
  targetHe: number,
  gas1: GasSelection,
  gas2: GasSelection
): TwoGasBlendResult => {
  const targetO2Fraction = fraction(targetO2);
  const targetHeFraction = fraction(targetHe);
  if (targetO2Fraction + targetHeFraction > 1 + tolerance) {
    return {
      success: false,
      error: "O2 + He must be 100% or less."
    };
  }

  const gas1O2Fraction = fraction(gas1.o2);
  const gas1HeFraction = fraction(gas1.he);
  const gas2O2Fraction = fraction(gas2.o2);
  const gas2HeFraction = fraction(gas2.he);

  const demandO2 = targetPressurePsi * targetO2Fraction;
  const demandHe = targetPressurePsi * targetHeFraction;

  const determinant = gas1O2Fraction * gas2HeFraction - gas2O2Fraction * gas1HeFraction;

  let gas1Pressure: number | null = null;
  let gas2Pressure: number | null = null;
  let usedTrimixSolver = false;

  if (
    Math.abs(determinant) > tolerance &&
    (targetHeFraction > tolerance || gas1HeFraction > tolerance || gas2HeFraction > tolerance)
  ) {
    usedTrimixSolver = true;
    gas1Pressure = (demandO2 * gas2HeFraction - demandHe * gas2O2Fraction) / determinant;
    gas2Pressure = (gas1O2Fraction * demandHe - gas1HeFraction * demandO2) / determinant;
  }

  if (gas1Pressure === null || gas2Pressure === null) {
    if (
      targetO2 < Math.min(gas1.o2, gas2.o2) - 1e-6 ||
      targetO2 > Math.max(gas1.o2, gas2.o2) + 1e-6
    ) {
      return {
        success: false,
        error: "Target O2% must lie between Gas 1 and Gas 2 O2%."
      };
    }

    const denominator = gas1O2Fraction - gas2O2Fraction;
    if (Math.abs(denominator) < tolerance) {
      return {
        success: false,
        error: "Source gases must have different O2 percentages."
      };
    }

    gas1Pressure = targetPressurePsi * (targetO2Fraction - gas2O2Fraction) / denominator;
    gas2Pressure = targetPressurePsi - gas1Pressure;
  }

  if (gas1Pressure < -tolerance || gas2Pressure < -tolerance) {
    return {
      success: false,
      error: "Blend requires negative source gas volume."
    };
  }

  const sanitizedGas1 = Math.max(0, gas1Pressure);
  const sanitizedGas2 = Math.max(0, gas2Pressure);
  const totalPressure = sanitizedGas1 + sanitizedGas2;

  if (totalPressure <= tolerance) {
    return {
      success: false,
      error: "Unable to compute source gas contributions."
    };
  }

  if (Math.abs(totalPressure - targetPressurePsi) > Math.max(5, targetPressurePsi * 0.01)) {
    return {
      success: false,
      error: "Selected sources cannot meet the target composition at this pressure."
    };
  }

  const resultO2 = (sanitizedGas1 * gas1O2Fraction + sanitizedGas2 * gas2O2Fraction) / totalPressure * 100;
  const resultHe = (sanitizedGas1 * gas1HeFraction + sanitizedGas2 * gas2HeFraction) / totalPressure * 100;
  const heError = Math.abs(resultHe - targetHe);

  if (!usedTrimixSolver && heError > 0.5) {
    return {
      success: false,
      error: "Selected sources cannot meet the target helium percentage."
    };
  }

  let warning: string | undefined;
  if (usedTrimixSolver) {
    if (heError > 0.5) {
      warning = "Helium target may require additional trimming with oxygen or helium.";
    }
  }

  return {
    success: true,
    gas1Amount: sanitizedGas1,
    gas2Amount: sanitizedGas2,
    finalO2: resultO2,
    finalHe: resultHe,
    warning
  };
};

export const MULTI_GAS_O2_TOLERANCE = 1;
export const MULTI_GAS_HE_TOLERANCE = 5;
const MULTI_GAS_O2_STEP = 0.1;
const MULTI_GAS_HE_STEP = 0.5;
const MULTI_GAS_EXACT_PRESSURE_TOLERANCE_PSI = 0.5;
// Bleed-down search: bisect inside the highest workable breakpoint segment to 0.001 psi.
const MULTI_GAS_BLEED_SEARCH_PRECISION_PSI = 0.001;
export const MULTI_GAS_BANK_LIMIT_ERROR =
  "No valid blend found with the selected gases and bank pressure limits. Increase availability or adjust the target.";
export const MULTI_GAS_NO_BLEND_ERROR =
  "No valid blend found with available gases. Try adding more gas sources or adjusting target.";
export const MULTI_GAS_SIMILAR_BLEND_WARNING =
  "Exact target cannot be made; showing closest blend within +/-1% O2 / +/-5% He.";

const buildSearchValues = (
  target: number,
  toleranceValue: number,
  step: number,
  minValue: number,
  maxValue: number
): number[] => {
  const values: number[] = [];
  const append = (value: number) => {
    if (value < minValue - 1e-6 || value > maxValue + 1e-6) {
      return;
    }
    const rounded = Number(value.toFixed(4));
    if (!values.some((existing) => Math.abs(existing - rounded) < 1e-4)) {
      values.push(rounded);
    }
  };

  append(target);
  for (let delta = step; delta <= toleranceValue + 1e-6; delta += step) {
    append(target - delta);
    append(target + delta);
  }

  return values;
};

export type MultiGasFallbackSuggestion = {
  steps: { gas: string; amount: number }[];
  finalO2: number;
  finalHe: number;
  deviationO2: number;
  deviationHe: number;
  warning?: string;
};

const findSimilarMultiGasBlend = (
  targetPressurePsi: number,
  targetO2: number,
  targetHe: number,
  gas1: GasSelection,
  gas2: GasSelection,
  startPressurePsi: number = 0,
  startO2: number = 0,
  startHe: number = 0
): MultiGasFallbackSuggestion | null => {
  const o2Candidates = buildSearchValues(targetO2, MULTI_GAS_O2_TOLERANCE, MULTI_GAS_O2_STEP, 0, 100);

  for (const o2 of o2Candidates) {
    const heMax = Math.max(0, 100 - o2);
    const heCandidates = buildSearchValues(targetHe, MULTI_GAS_HE_TOLERANCE, MULTI_GAS_HE_STEP, 0, heMax);
    for (const he of heCandidates) {
      if (Math.abs(o2 - targetO2) < 1e-6 && Math.abs(he - targetHe) < 1e-6) {
        continue;
      }

      // Calculate required added mix for this candidate target
      const addedPressure = targetPressurePsi - startPressurePsi;
      if (addedPressure <= tolerance) continue;

      const neededO2Psi = targetPressurePsi * fraction(o2) - startPressurePsi * fraction(startO2);
      const neededHePsi = targetPressurePsi * fraction(he) - startPressurePsi * fraction(startHe);
      const neededO2 = (neededO2Psi / addedPressure) * 100;
      const neededHe = (neededHePsi / addedPressure) * 100;

      // Skip if needed mix is invalid (e.g. requires removing O2/He or > 100%)
      if (neededO2 < -1e-6 || neededHe < -1e-6 || neededO2 + neededHe > 100 + 1e-6) continue;

      const attempt = solveTwoGasBlend(addedPressure, neededO2, neededHe, gas1, gas2);
      if (attempt.success) {
        return {
          steps: [
            { gas: gas1.name, amount: attempt.gas1Amount },
            { gas: gas2.name, amount: attempt.gas2Amount }
          ],
          finalO2: o2,
          finalHe: he,
          deviationO2: o2 - targetO2,
          deviationHe: he - targetHe,
          warning: attempt.warning
        };
      }
    }
  }

  return null;
};

export const calculateMultiGasBlend = (
  settings: { pressureUnit: PressureUnit },
  inputs: MultiGasInput,
  gas1: GasSelection,
  gas2: GasSelection
): {
  success: boolean;
  steps: { gas: string; amount: number }[];
  finalO2?: number;
  finalHe?: number;
  error?: string;
  warning?: string;
  fallback?: MultiGasFallbackSuggestion;
} => {
  const targetPressurePsi = fromDisplayPressure(inputs.targetPressure ?? 0, settings.pressureUnit);
  const startPressurePsi = fromDisplayPressure(inputs.startPressure ?? 0, settings.pressureUnit);

  if (targetPressurePsi <= tolerance) {
    return {
      success: false,
      steps: [],
      error: "Target pressure must be greater than zero."
    };
  }

  if (targetPressurePsi < startPressurePsi - tolerance) {
    return {
      success: false,
      steps: [],
      error: "Target pressure is lower than start pressure. Bleed-down required first."
    };
  }

  const addedPressurePsi = targetPressurePsi - startPressurePsi;
  if (addedPressurePsi <= tolerance) {
    return {
      success: false, // Or true? If equal, we are done.
      // If exactly equal, no gas adds.
      steps: [],
      error: "Start pressure equals target pressure."
    };
  }

  const targetO2 = inputs.targetO2 ?? 32;
  const targetO2Fraction = fraction(targetO2);
  const targetHe = inputs.targetHe ?? 0;
  const targetHeFraction = fraction(targetHe);

  if (targetO2Fraction + targetHeFraction > 1 + tolerance) {
    return {
      success: false,
      steps: [],
      error: "O2 + He must be 100% or less."
    };
  }

  // Calculate required composition of the added gas
  const startO2Fraction = fraction(inputs.startO2 ?? 21);
  const startHeFraction = fraction(inputs.startHe ?? 0);

  const neededO2Psi = targetPressurePsi * targetO2Fraction - startPressurePsi * startO2Fraction;
  const neededHePsi = targetPressurePsi * targetHeFraction - startPressurePsi * startHeFraction;

  const neededO2Percent = (neededO2Psi / addedPressurePsi) * 100;
  const neededHePercent = (neededHePsi / addedPressurePsi) * 100;

  // Basic sanity check on needed mix
  if (neededO2Percent < -0.01 || neededHePercent < -0.01 || (neededO2Percent + neededHePercent) > 100.01) {
    return {
      success: false,
      steps: [],
      error: "Impossible to reach target from current start mix (requires removing gas or exceeding 100%)."
    };
  }

  const primary = solveTwoGasBlend(
    addedPressurePsi,
    Math.max(0, neededO2Percent),
    Math.max(0, neededHePercent),
    gas1,
    gas2
  );

  if (primary.success) {
    return {
      success: true,
      steps: [
        { gas: gas1.name, amount: primary.gas1Amount },
        { gas: gas2.name, amount: primary.gas2Amount }
      ],
      // We return the TARGET final mix relative to total pressure (which is what the user asked for).
      // solveTwoGasBlend returns the mix of the ADDED portion.
      // We should confirm if the caller expects the final total mix or the added mix.
      // Looking at usage: likely expects the resulting mix in the tank.
      // Since we hit the target exactly (primary.success), we return the requested target.
      finalO2: targetO2,
      finalHe: targetHe,
      warning: primary.warning
    };
  }

  const fallback = findSimilarMultiGasBlend(
    targetPressurePsi,
    targetO2,
    targetHe,
    gas1,
    gas2,
    startPressurePsi,
    inputs.startO2 ?? 0,
    inputs.startHe ?? 0
  );

  if (fallback) {
    return {
      success: false,
      steps: [],
      error: primary.error ?? "Blend cannot be computed.",
      fallback
    };
  }

  return {
    success: false,
    steps: [],
    error: primary.error ?? "Blend cannot be computed."
  };
};

export const calculateMOD = (
  o2Percent: number,
  targetPPO2: number,
  contingencyPPO2: number,
  unit: DepthUnit
): { mod: number; contingency: number } => {
  const fractionO2 = fraction(o2Percent);
  if (fractionO2 <= 0) {
    return { mod: 0, contingency: 0 };
  }
  const perAtm = depthPerAtm(unit);
  const mod = Math.max(0, (targetPPO2 / fractionO2 - 1) * perAtm);
  const contingency = Math.max(0, (contingencyPPO2 / fractionO2 - 1) * perAtm);
  return { mod, contingency };
};

export const calculateEAD = (o2Percent: number, depth: number, unit: DepthUnit): number => {
  const fractionO2 = fraction(o2Percent);
  const perAtm = depthPerAtm(unit);
  const ambient = depth / perAtm + 1;
  const nitrogenFraction = 1 - fractionO2;
  const ead = (ambient * nitrogenFraction / 0.79 - 1) * perAtm;
  return Math.max(0, ead);
};

// Narcotic fraction of the air reference in END and Best Mix: N2 only (0.79), or O2 + N2 (1.0)
// when oxygen counts as narcotic, so air at any depth has an END equal to that depth.
export const airNarcoticFraction = (oxygenIsNarcotic: boolean): number => (oxygenIsNarcotic ? 1 : 0.79);

export type BestMixResult = {
  o2: number;
  he: number;
  // False when oxygen counts as narcotic and the O2 alone is over the Max END limit.
  maxEndMet: boolean;
};

export const calculateBestMix = (
  depth: number,
  targetPPO2: number,
  maxEND: number,
  unit: DepthUnit,
  oxygenIsNarcotic: boolean
): BestMixResult => {
  const perAtm = depthPerAtm(unit);
  const ambient = depth / perAtm + 1;
  const o2 = Math.min(100, Math.max(0, (targetPPO2 / ambient) * 100));

  const safeNarcoticPressure = (maxEND / perAtm + 1) * airNarcoticFraction(oxygenIsNarcotic);
  const maxNarcoticPercent = (safeNarcoticPressure / ambient) * 100;
  const maxN2Percent = oxygenIsNarcotic ? maxNarcoticPercent - o2 : maxNarcoticPercent;
  const maxEndMet = maxN2Percent >= -1e-6;
  // When O2 alone exceeds the narcotic limit, the rest is helium and Max END cannot be met.
  const he = Math.min(100 - o2, Math.max(0, 100 - o2 - maxN2Percent));

  return { o2, he, maxEndMet };
};

export const calculateEND = (
  o2Percent: number,
  hePercent: number,
  depth: number,
  unit: DepthUnit,
  oxygenIsNarcotic: boolean
): number => {
  const fractionO2 = fraction(o2Percent);
  const fractionHe = fraction(hePercent);
  const fractionN2 = Math.max(0, 1 - fractionO2 - fractionHe);
  const narcoticFraction = oxygenIsNarcotic ? fractionO2 + fractionN2 : fractionN2;
  const perAtm = depthPerAtm(unit);
  const ambient = depth / perAtm + 1;
  const end = (ambient * narcoticFraction / airNarcoticFraction(oxygenIsNarcotic) - 1) * perAtm;
  return Math.max(0, end);
};

const gasDensityAtSurface = (o2Percent: number, hePercent: number): number => {
  const fractionO2 = fraction(o2Percent);
  const fractionHe = fraction(hePercent);
  const fractionN2 = Math.max(0, 1 - fractionO2 - fractionHe);
  const densityO2 = 1.429; // g/L at 1 ATA
  const densityN2 = 1.2506;
  const densityHe = 0.1785;
  return fractionO2 * densityO2 + fractionN2 * densityN2 + fractionHe * densityHe;
};

export const calculateDensity = (o2Percent: number, hePercent: number, depth: number, unit: DepthUnit): number => {
  const baseDensity = gasDensityAtSurface(o2Percent, hePercent);
  const perAtm = depthPerAtm(unit);
  const ambient = depth / perAtm + 1;
  return baseDensity * ambient;
};

export const listTopOffOptions = (customGases: GasDefinition[]): GasSelection[] => {
  return [
    { id: "air", name: "Air", o2: 21, he: 0 },
    { id: "oxygen", name: "Oxygen", o2: 100, he: 0 },
    { id: "helium", name: "Helium", o2: 0, he: 100 },
    ...customGases.map((gas) => ({ id: gas.id, name: gas.name, o2: gas.o2, he: gas.he }))
  ];
};

export type GasCostResult = {
  oxygenCuFt: number;
  heliumCuFt: number;
  oxygenCost: number;
  heliumCost: number;
  totalCost: number;
};

export type CostSettings = {
  pricePerCuFtO2?: number;
  pricePerCuFtHe?: number;
  pricePerCuFtTopOff?: number;
  tankSizeCuFt?: number;
  tankRatedPressure?: number;
};

export type FillCostLine = {
  label: string;
  pressurePsi: number;
  volumeCuFt: number;
  volumeLiters: number;
  unitPrice: number;
  cost: number;
};

export type FillCostEstimate = {
  lines: FillCostLine[];
  totalCost: number;
};

// "ideal" = pressure ratio in ideal mode; "gerg2008" = real-gas moles; "idealFallback" = GERG mode without a GERG solution.
export type FillCostBasis = "ideal" | "gerg2008" | "idealFallback";

export type FillCostAddition = {
  label: string;
  gas: GasSelection;
  pressurePsi: number;
  // Precomputed free-gas volume. When set, it replaces the pressure-ratio conversion.
  volumeCuFt?: number;
};

/**
 * Calculate the cost of gas additions based on PSI values and tank specifications.
 * Formula: cuFt = (psi / tankRatedPressure) * tankSizeCuFt
 */
export const calculatePsiPerCuFt = (tankSizeCuFt: number, ratedPressurePsi: number): number => {
  if (tankSizeCuFt <= 0 || ratedPressurePsi <= 0) {
    return 0;
  }
  return ratedPressurePsi / tankSizeCuFt;
};

export const pressureToCuFt = (
  pressurePsi: number,
  tankSizeCuFt: number,
  ratedPressurePsi: number
): number => {
  const psiPerCuFt = calculatePsiPerCuFt(tankSizeCuFt, ratedPressurePsi);
  if (pressurePsi <= 0 || psiPerCuFt <= 0) {
    return 0;
  }
  return pressurePsi / psiPerCuFt;
};

export const cuFtToPressure = (
  volumeCuFt: number,
  tankSizeCuFt: number,
  ratedPressurePsi: number
): number => {
  const psiPerCuFt = calculatePsiPerCuFt(tankSizeCuFt, ratedPressurePsi);
  if (volumeCuFt <= 0 || psiPerCuFt <= 0) {
    return 0;
  }
  return volumeCuFt * psiPerCuFt;
};

const LITERS_PER_CU_FT = 28.316846592;

export const cuFtToLiters = (cuFt: number): number => {
  if (cuFt <= 0) {
    return 0;
  }
  return cuFt * LITERS_PER_CU_FT;
};

export const litersToCuFt = (liters: number): number => {
  if (liters <= 0) {
    return 0;
  }
  return liters / LITERS_PER_CU_FT;
};

export const calculateGasCost = (
  oxygenPsi: number,
  heliumPsi: number,
  tankSizeCuFt: number,
  tankRatedPressure: number,
  pricePerCuFtO2: number,
  pricePerCuFtHe: number
): GasCostResult => {
  const oxygenCuFt = pressureToCuFt(oxygenPsi, tankSizeCuFt, tankRatedPressure);
  const heliumCuFt = pressureToCuFt(heliumPsi, tankSizeCuFt, tankRatedPressure);
  const oxygenCost = oxygenCuFt * pricePerCuFtO2;
  const heliumCost = heliumCuFt * pricePerCuFtHe;
  const totalCost = oxygenCost + heliumCost;

  return {
    oxygenCuFt,
    heliumCuFt,
    oxygenCost,
    heliumCost,
    totalCost
  };
};

// Air's O2 per unit of N2, using the same 21/79 split as the built-in Air gas.
const AIR_O2_PER_N2 = 0.21 / 0.79;

/**
 * Price of one cubic foot of a gas. Air costs the top-off price as entered, also inside a banked mix.
 * Only O2 beyond what air brings with the mix's N2 costs the O2 price, so a banked nitrox costs the
 * same as the oxygen and air it is made from.
 */
const calculateGasUnitPrice = (gas: GasSelection, costSettings: CostSettings): number => {
  const pricePerCuFtO2 = costSettings.pricePerCuFtO2 ?? 0;
  const pricePerCuFtHe = costSettings.pricePerCuFtHe ?? 0;
  const pricePerCuFtTopOff = costSettings.pricePerCuFtTopOff ?? 0;

  const o2Fraction = fraction(gas.o2);
  const heFraction = fraction(gas.he);
  const n2Fraction = Math.max(0, 1 - o2Fraction - heFraction);
  const addedO2Fraction = Math.max(0, o2Fraction - (n2Fraction * AIR_O2_PER_N2));
  const airFraction = o2Fraction + n2Fraction - addedO2Fraction;

  return (addedO2Fraction * pricePerCuFtO2) + (heFraction * pricePerCuFtHe) + (airFraction * pricePerCuFtTopOff);
};

export const calculateFillCostEstimate = (
  additions: FillCostAddition[],
  costSettings: CostSettings
): FillCostEstimate => {
  const tankSizeCuFt = costSettings.tankSizeCuFt ?? 80;
  const tankRatedPressure = costSettings.tankRatedPressure ?? 3000;

  if (tankRatedPressure <= 0 || tankSizeCuFt <= 0) {
    return { lines: [], totalCost: 0 };
  }

  const lines: FillCostLine[] = additions
    .filter((entry) => (entry.volumeCuFt === undefined ? entry.pressurePsi : entry.volumeCuFt) > tolerance)
    .map((entry) => {
      const volumeCuFt = entry.volumeCuFt ?? pressureToCuFt(entry.pressurePsi, tankSizeCuFt, tankRatedPressure);
      const volumeLiters = cuFtToLiters(volumeCuFt);
      const unitPrice = calculateGasUnitPrice(entry.gas, costSettings);
      const cost = volumeCuFt * unitPrice;
      return {
        label: entry.label,
        pressurePsi: entry.pressurePsi,
        volumeCuFt,
        volumeLiters,
        unitPrice,
        cost
      };
    });

  const totalCost = lines.reduce((sum, line) => sum + line.cost, 0);
  return { lines, totalCost };
};

// ============================================================================
// N-GAS BLEND OPTIMIZER
// ============================================================================

export type BlendAlternative = {
  steps: { gas: OptimizerGasSource; amount: number }[];
  finalO2: number;
  finalHe: number;
  deviationO2: number;
  deviationHe: number;
  estimatedCost: number;
  costBreakdown: { gas: string; amount: number; cost: number }[];
  fillOrder: { gas: string; amount: number }[];
};

export type NGasBlendResult = {
  success: boolean;
  alternatives: BlendAlternative[];
  error?: string;
  warnings: string[];
};

export type OptimizerGasSource = GasSelection & {
  maxPressurePsi?: number;
};

/**
 * Calculate cost priority rank for a gas (lower = cheaper).
 * Used as fallback when He price is not configured.
 */
const getGasCostRank = (gas: GasSelection): number => {
  if (gas.id === "air") return 1;
  if (gas.he === 0) return 2; // Nitrox (no He)
  if (gas.he < 20) return 3;  // Low He
  if (gas.he < 100) return 4; // High He
  return 5; // Pure He
};

/**
 * Estimate cost for using a gas at a given pressure.
 * If He price is 0/undefined, uses heuristic ranking.
 */
export const estimateGasPressureCost = (
  gas: OptimizerGasSource,
  pressurePsi: number,
  costSettings: CostSettings
): number => {
  const pricePerCuFtO2 = costSettings.pricePerCuFtO2 ?? 0;
  const pricePerCuFtHe = costSettings.pricePerCuFtHe ?? 0;
  const pricePerCuFtTopOff = costSettings.pricePerCuFtTopOff ?? 0;
  const tankSizeCuFt = costSettings.tankSizeCuFt ?? 80;
  const tankRatedPressure = costSettings.tankRatedPressure ?? 3000;

  if (tankRatedPressure <= 0 || tankSizeCuFt <= 0 || pressurePsi <= 0) return 0;

  const cuFt = pressureToCuFt(pressurePsi, tankSizeCuFt, tankRatedPressure);

  if (pricePerCuFtO2 > 0 || pricePerCuFtHe > 0 || pricePerCuFtTopOff > 0) {
    return cuFt * calculateGasUnitPrice(gas, costSettings);
  }

  // Fallback: use rank-based heuristic (rank * base cost)
  const rank = getGasCostRank(gas);
  return cuFt * rank * 0.1; // Arbitrary multiplier for comparison
};

/**
 * Sort gases by cost (cheapest first).
 */
export const rankGasesByCost = (
  gases: OptimizerGasSource[],
  costSettings: CostSettings
): OptimizerGasSource[] => {
  const referenceAmount = 100; // Use 100 PSI as reference for ranking
  return [...gases].sort((a, b) => {
    const costA = estimateGasPressureCost(a, referenceAmount, costSettings);
    const costB = estimateGasPressureCost(b, referenceAmount, costSettings);
    return costA - costB;
  });
};

const getBlendStepDedupKey = (step: { gas: OptimizerGasSource; amount: number }): string =>
  step.gas.id + ":" + Math.round(step.amount);

const buildBlendAlternativeDedupKey = (
  steps: { gas: OptimizerGasSource; amount: number }[]
): string => {
  const stepCount = steps.length;
  if (stepCount === 0) return "";
  if (stepCount === 1) return getBlendStepDedupKey(steps[0]);

  if (stepCount === 2) {
    let first = getBlendStepDedupKey(steps[0]);
    let second = getBlendStepDedupKey(steps[1]);
    if (first > second) {
      [first, second] = [second, first];
    }
    return first + "|" + second;
  }

  if (stepCount === 3) {
    let first = getBlendStepDedupKey(steps[0]);
    let second = getBlendStepDedupKey(steps[1]);
    let third = getBlendStepDedupKey(steps[2]);

    if (first > second) {
      [first, second] = [second, first];
    }
    if (second > third) {
      [second, third] = [third, second];
    }
    if (first > second) {
      [first, second] = [second, first];
    }

    return first + "|" + second + "|" + third;
  }

  return steps
    .map(getBlendStepDedupKey)
    .sort()
    .join("|");
};

/**
 * Solve a blend using exactly 2 gases.
 * Uses linear algebra to find amounts that satisfy both O2 and He targets.
 * Returns null if not solvable.
 */
const tryTwoGasSolution = (
  addedPressure: number,
  neededO2Percent: number,
  neededHePercent: number,
  gas1: OptimizerGasSource,
  gas2: OptimizerGasSource,
  options: {
    normalizeToAddedPressure?: boolean;
    pressureTolerancePsi?: number;
  } = {}
): { gas1Amount: number; gas2Amount: number; finalO2: number; finalHe: number } | null => {
  const targetO2 = fraction(neededO2Percent);
  const targetHe = fraction(neededHePercent);

  if (targetO2 + targetHe > 1 + tolerance) return null;
  if (targetO2 < -tolerance || targetHe < -tolerance) return null;

  const o1 = fraction(gas1.o2);
  const h1 = fraction(gas1.he);
  const o2 = fraction(gas2.o2);
  const h2 = fraction(gas2.he);

  // We have constraints:
  // g1 + g2 = P (total pressure)
  // g1*o1 + g2*o2 = P*targetO2 (O2 target)
  // g1*h1 + g2*h2 = P*targetHe (He target)

  // This is overdetermined (3 equations, 2 unknowns).
  // We solve using O2 and He constraints (2 equations), then check if g1+g2 = P.

  // Matrix form: [o1 o2; h1 h2] * [g1; g2] = P * [targetO2; targetHe]
  const det = o1 * h2 - o2 * h1;

  // Handle degenerate cases
  if (Math.abs(det) < tolerance) {
    // Gases are parallel in O2/He space - can't span 2D
    // Try simple nitrox blending (He = 0 case)
    if (targetHe < tolerance && h1 < tolerance && h2 < tolerance) {
      // Both gases are nitrox, solve for O2 only
      const denom = o1 - o2;
      if (Math.abs(denom) < tolerance) return null;

      const g1 = addedPressure * (targetO2 - o2) / denom;
      const g2 = addedPressure - g1;

      if (g1 < -tolerance || g2 < -tolerance) return null;

      const sg1 = Math.max(0, g1);
      const sg2 = Math.max(0, g2);

      return {
        gas1Amount: sg1,
        gas2Amount: sg2,
        finalO2: (sg1 * o1 + sg2 * o2) / addedPressure * 100,
        finalHe: 0
      };
    }
    if (h1 < tolerance && h2 < tolerance) return null;

    // Helium-bearing gases with the same O2:He ratio (such as 10/25 and 20/50): solve the total with
    // whichever fraction differs, then require the other balance within the pressure tolerance.
    const solveOnO2 = Math.abs(o1 - o2) >= Math.abs(h1 - h2);
    const [a1, a2, targetA] = solveOnO2 ? [o1, o2, targetO2] : [h1, h2, targetHe];
    const [b1, b2, targetB] = solveOnO2 ? [h1, h2, targetHe] : [o1, o2, targetO2];
    const denom = a1 - a2;
    if (Math.abs(denom) < tolerance) return null;

    const g1 = addedPressure * (targetA - a2) / denom;
    const g2 = addedPressure - g1;
    if (g1 < -tolerance || g2 < -tolerance) return null;

    const sg1 = Math.max(0, g1);
    const sg2 = Math.max(0, g2);
    const pressureTolerancePsi = options.pressureTolerancePsi ?? MULTI_GAS_EXACT_PRESSURE_TOLERANCE_PSI;
    if (Math.abs(sg1 * b1 + sg2 * b2 - addedPressure * targetB) > pressureTolerancePsi) return null;

    const totalPressure = sg1 + sg2;
    return {
      gas1Amount: sg1,
      gas2Amount: sg2,
      finalO2: totalPressure > 0 ? (sg1 * o1 + sg2 * o2) / totalPressure * 100 : 0,
      finalHe: totalPressure > 0 ? (sg1 * h1 + sg2 * h2) / totalPressure * 100 : 0
    };
  }

  // Solve the 2x2 system for O2 and He constraints
  // The target amounts are: P*targetO2 for O2, P*targetHe for He
  const rhs_o2 = addedPressure * targetO2;
  const rhs_he = addedPressure * targetHe;

  // Cramer's rule
  const g1 = (rhs_o2 * h2 - rhs_he * o2) / det;
  const g2 = (o1 * rhs_he - h1 * rhs_o2) / det;

  // Check if amounts are valid (non-negative)
  if (g1 < -tolerance || g2 < -tolerance) return null;

  let sg1 = Math.max(0, g1);
  let sg2 = Math.max(0, g2);
  let totalPressure = sg1 + sg2;

  // Check if total matches added pressure (within tolerance)
  // This is the third constraint - if it doesn't match, these 2 gases can't hit the target
  const pressureTolerancePsi = options.pressureTolerancePsi ?? MULTI_GAS_EXACT_PRESSURE_TOLERANCE_PSI;
  if (Math.abs(totalPressure - addedPressure) > pressureTolerancePsi) {
    return null;
  }

  if (options.normalizeToAddedPressure && totalPressure > tolerance) {
    const pressureScale = addedPressure / totalPressure;
    sg1 *= pressureScale;
    sg2 *= pressureScale;
    totalPressure = addedPressure;
  }

  // Verify result
  const resultO2 = totalPressure > 0 ? (sg1 * o1 + sg2 * o2) / totalPressure * 100 : 0;
  const resultHe = totalPressure > 0 ? (sg1 * h1 + sg2 * h2) / totalPressure * 100 : 0;

  return {
    gas1Amount: sg1,
    gas2Amount: sg2,
    finalO2: resultO2,
    finalHe: resultHe
  };
};

/**
 * Try to solve using a single gas source.
 * Only matches if the gas composition is very close to needed.
 */
const trySingleGasSolution = (
  addedPressure: number,
  neededO2Percent: number,
  neededHePercent: number,
  gas: OptimizerGasSource
): { amount: number; finalO2: number; finalHe: number } | null => {
  // Single gas solution requires the gas composition to closely match the needed composition
  // Use tight tolerance (0.5%) to avoid false matches
  const o2Match = Math.abs(gas.o2 - neededO2Percent) < 0.5;
  const heMatch = Math.abs(gas.he - neededHePercent) < 0.5;

  if (o2Match && heMatch) {
    return {
      amount: addedPressure,
      finalO2: gas.o2,
      finalHe: gas.he
    };
  }

  return null;
};

/**
 * Recommended fill-order comparator: pure He first, then pure O2, then by He content descending,
 * then by O2 content descending, so Air and other diluents go last.
 */
export const compareRecommendedFillOrder = (
  a: { gas: GasSelection },
  b: { gas: GasSelection }
): number => {
  // Pure He comes first
  if (a.gas.he === 100 && b.gas.he !== 100) return -1;
  if (b.gas.he === 100 && a.gas.he !== 100) return 1;
  // Then pure O2
  if (a.gas.o2 === 100 && b.gas.o2 !== 100) return -1;
  if (b.gas.o2 === 100 && a.gas.o2 !== 100) return 1;
  // Then by He content (higher He first)
  if (a.gas.he !== b.gas.he) return b.gas.he - a.gas.he;
  // Then by O2 content (higher O2 first)
  if (a.gas.o2 !== b.gas.o2) return b.gas.o2 - a.gas.o2;
  // Air/diluent last
  return 0;
};

/**
 * Get recommended fill order for a blend (He first, then O2, then diluent/Air).
 */
export const getRecommendedFillOrder = (
  steps: { gas: OptimizerGasSource; amount: number }[]
): { gas: string; amount: number }[] => {
  const sorted = [...steps]
    .filter(s => s.amount > tolerance)
    .sort(compareRecommendedFillOrder);

  return sorted.map(s => ({ gas: s.gas.name, amount: s.amount }));
};

// "auto" uses the recommended order; "manual" follows the user's source list from top to bottom.
export type MultiGasFillOrderMode = "auto" | "manual";

/**
 * Order blend steps for filling. Amounts never change with order; only the stop pressures do.
 * Manual mode sorts by each step's position in sourceOrderIds; unknown ids go last.
 */
export const orderBlendStepsForFill = <T extends { gas: GasSelection; amount: number }>(
  steps: T[],
  mode: MultiGasFillOrderMode,
  sourceOrderIds: readonly string[]
): T[] => {
  const positive = steps.filter((step) => step.amount > tolerance);
  if (mode === "auto") {
    return [...positive].sort(compareRecommendedFillOrder);
  }
  const position = (id: string): number => {
    const index = sourceOrderIds.indexOf(id);
    return index < 0 ? Number.MAX_SAFE_INTEGER : index;
  };
  return [...positive].sort((a, b) => position(a.gas.id) - position(b.gas.id));
};

/**
 * Apply a fill-order mode to an ideal blend alternative. Auto returns the alternative unchanged;
 * manual rebuilds fillOrder from the source list, keeping any bleed step first.
 */
export const applyFillOrderToAlternative = (
  alternative: BlendAlternative,
  mode: MultiGasFillOrderMode,
  sourceOrderIds: readonly string[]
): BlendAlternative => {
  if (mode === "auto") {
    return alternative;
  }
  const bleedSteps = alternative.fillOrder.filter((step) => step.amount < 0);
  const ordered = orderBlendStepsForFill(alternative.steps, mode, sourceOrderIds);
  return {
    ...alternative,
    fillOrder: [...bleedSteps, ...ordered.map((step) => ({ gas: step.gas.name, amount: step.amount }))]
  };
};

/**
 * Solve a blend using exactly 3 gases.
 * Uses Cramer's rule to solve the 3x3 linear system.
 * 
 * System of equations:
 *   g1 + g2 + g3 = P (total pressure)
 *   g1*o1 + g2*o2 + g3*o3 = P*targetO2 (O2 constraint)
 *   g1*h1 + g2*h2 + g3*h3 = P*targetHe (He constraint)
 */
const tryThreeGasSolution = (
  addedPressure: number,
  neededO2Percent: number,
  neededHePercent: number,
  gas1: OptimizerGasSource,
  gas2: OptimizerGasSource,
  gas3: OptimizerGasSource
): { gas1Amount: number; gas2Amount: number; gas3Amount: number; finalO2: number; finalHe: number } | null => {
  const targetO2 = fraction(neededO2Percent);
  const targetHe = fraction(neededHePercent);

  if (targetO2 + targetHe > 1 + tolerance) return null;
  if (targetO2 < -tolerance || targetHe < -tolerance) return null;

  const o1 = fraction(gas1.o2), h1 = fraction(gas1.he);
  const o2 = fraction(gas2.o2), h2 = fraction(gas2.he);
  const o3 = fraction(gas3.o2), h3 = fraction(gas3.he);

  // Matrix form: A * [g1; g2; g3] = [P; P*targetO2; P*targetHe]
  // where A = [[1, 1, 1], [o1, o2, o3], [h1, h2, h3]]

  // Calculate determinant of A using rule of Sarrus
  const detA = 1 * (o2 * h3 - o3 * h2) - 1 * (o1 * h3 - o3 * h1) + 1 * (o1 * h2 - o2 * h1);

  if (Math.abs(detA) < tolerance) {
    // Matrix is singular - gases are linearly dependent
    return null;
  }

  // Right-hand side vector
  const rhs1 = addedPressure;
  const rhs2 = addedPressure * targetO2;
  const rhs3 = addedPressure * targetHe;

  // Cramer's rule for g1 (replace first column with rhs)
  const detA1 = rhs1 * (o2 * h3 - o3 * h2) - 1 * (rhs2 * h3 - o3 * rhs3) + 1 * (rhs2 * h2 - o2 * rhs3);
  const g1 = detA1 / detA;

  // Cramer's rule for g2 (replace second column with rhs)
  const detA2 = 1 * (rhs2 * h3 - o3 * rhs3) - rhs1 * (o1 * h3 - o3 * h1) + 1 * (o1 * rhs3 - rhs2 * h1);
  const g2 = detA2 / detA;

  // Cramer's rule for g3 (replace third column with rhs)
  const detA3 = 1 * (o2 * rhs3 - rhs2 * h2) - 1 * (o1 * rhs3 - rhs2 * h1) + rhs1 * (o1 * h2 - o2 * h1);
  const g3 = detA3 / detA;

  // Check if all amounts are non-negative
  if (g1 < -tolerance || g2 < -tolerance || g3 < -tolerance) {
    return null;
  }

  const sg1 = Math.max(0, g1);
  const sg2 = Math.max(0, g2);
  const sg3 = Math.max(0, g3);
  const totalPressure = sg1 + sg2 + sg3;

  // Verify total matches added pressure
  if (Math.abs(totalPressure - addedPressure) > Math.max(1, addedPressure * 0.01)) {
    return null;
  }

  // Compute resulting mix
  const resultO2 = totalPressure > 0 ? (sg1 * o1 + sg2 * o2 + sg3 * o3) / totalPressure * 100 : 0;
  const resultHe = totalPressure > 0 ? (sg1 * h1 + sg2 * h2 + sg3 * h3) / totalPressure * 100 : 0;

  return {
    gas1Amount: sg1,
    gas2Amount: sg2,
    gas3Amount: sg3,
    finalO2: resultO2,
    finalHe: resultHe
  };
};

/**
 * Generate all valid blend alternatives for the given gas sources.
 * Tries all 1-gas, 2-gas, and 3-gas combinations, ranked by cost.
 */
export const generateBlendAlternatives = (
  targetPressurePsi: number,
  targetO2: number,
  targetHe: number,
  startPressurePsi: number,
  startO2: number,
  startHe: number,
  availableGases: OptimizerGasSource[],
  costSettings: CostSettings,
  maxAlternatives: number = 5,
  options: {
    allowPressureNormalization?: boolean;
  } = {}
): BlendAlternative[] => {
  const addedPressure = targetPressurePsi - startPressurePsi;
  if (addedPressure <= tolerance) return [];

  // Calculate needed composition for the added gas
  const neededO2Psi = targetPressurePsi * fraction(targetO2) - startPressurePsi * fraction(startO2);
  const neededHePsi = targetPressurePsi * fraction(targetHe) - startPressurePsi * fraction(startHe);
  const neededO2Percent = (neededO2Psi / addedPressure) * 100;
  const neededHePercent = (neededHePsi / addedPressure) * 100;

  // Validate needed mix is achievable
  if (neededO2Percent < -0.5 || neededHePercent < -0.5) return [];
  if (neededO2Percent + neededHePercent > 100.5) return [];

  const alternatives: BlendAlternative[] = [];
  // Sort enabled gases by ID once to ensure consistent ordering in step combinations
  const enabledGases = availableGases
    .filter(g => g)
    .sort((a, b) => a.id.localeCompare(b.id));

  const canUseAmount = (gas: OptimizerGasSource, amount: number): boolean => {
    if (gas.maxPressurePsi === undefined) {
      return true;
    }
    return amount <= gas.maxPressurePsi + tolerance;
  };

  // Try single-gas solutions
  for (const gas of enabledGases) {
    const solution = trySingleGasSolution(addedPressure, neededO2Percent, neededHePercent, gas);
    if (solution && canUseAmount(gas, solution.amount)) {
      // Compute actual final mix in the tank
      const totalPressure = startPressurePsi + solution.amount;
      const actualFinalO2 = (startPressurePsi * fraction(startO2) + solution.amount * fraction(gas.o2)) / totalPressure * 100;
      const actualFinalHe = (startPressurePsi * fraction(startHe) + solution.amount * fraction(gas.he)) / totalPressure * 100;

      const steps: { gas: OptimizerGasSource; amount: number }[] = [{ gas, amount: solution.amount }];
      const cost = estimateGasPressureCost(gas, solution.amount, costSettings);
      alternatives.push({
        steps,
        finalO2: actualFinalO2,
        finalHe: actualFinalHe,
        deviationO2: actualFinalO2 - targetO2,
        deviationHe: actualFinalHe - targetHe,
        estimatedCost: cost,
        costBreakdown: [{ gas: gas.name, amount: solution.amount, cost }],
        fillOrder: getRecommendedFillOrder(steps)
      });
    }
  }

  // Try two-gas solutions (all combinations)
  for (let i = 0; i < enabledGases.length; i++) {
    for (let j = i + 1; j < enabledGases.length; j++) {
      const gas1 = enabledGases[i];
      const gas2 = enabledGases[j];

      const solution = tryTwoGasSolution(
        addedPressure,
        neededO2Percent,
        neededHePercent,
        gas1,
        gas2,
        options.allowPressureNormalization
          ? {
              normalizeToAddedPressure: true,
              pressureTolerancePsi: Math.max(1, addedPressure * 0.02)
            }
          : undefined
      );
      if (solution && solution.gas1Amount > -tolerance && solution.gas2Amount > -tolerance) {
        const steps: { gas: OptimizerGasSource; amount: number }[] = [];
        if (solution.gas1Amount > tolerance) steps.push({ gas: gas1, amount: solution.gas1Amount });
        if (solution.gas2Amount > tolerance) steps.push({ gas: gas2, amount: solution.gas2Amount });
        if (!canUseAmount(gas1, solution.gas1Amount) || !canUseAmount(gas2, solution.gas2Amount)) {
          continue;
        }

        // Compute actual final mix in the tank
        const totalAdd = solution.gas1Amount + solution.gas2Amount;
        const totalPressure = startPressurePsi + totalAdd;
        const actualFinalO2 = (startPressurePsi * fraction(startO2) +
          solution.gas1Amount * fraction(gas1.o2) +
          solution.gas2Amount * fraction(gas2.o2)) / totalPressure * 100;
        const actualFinalHe = (startPressurePsi * fraction(startHe) +
          solution.gas1Amount * fraction(gas1.he) +
          solution.gas2Amount * fraction(gas2.he)) / totalPressure * 100;

        const cost1 = estimateGasPressureCost(gas1, solution.gas1Amount, costSettings);
        const cost2 = estimateGasPressureCost(gas2, solution.gas2Amount, costSettings);
        const totalCost = cost1 + cost2;

        const costBreakdown: { gas: string; amount: number; cost: number }[] = [];
        if (solution.gas1Amount > tolerance) costBreakdown.push({ gas: gas1.name, amount: solution.gas1Amount, cost: cost1 });
        if (solution.gas2Amount > tolerance) costBreakdown.push({ gas: gas2.name, amount: solution.gas2Amount, cost: cost2 });

        alternatives.push({
          steps,
          finalO2: actualFinalO2,
          finalHe: actualFinalHe,
          deviationO2: actualFinalO2 - targetO2,
          deviationHe: actualFinalHe - targetHe,
          estimatedCost: totalCost,
          costBreakdown,
          fillOrder: getRecommendedFillOrder(steps)
        });
      }
    }
  }

  // Try three-gas solutions (all triplet combinations)
  for (let i = 0; i < enabledGases.length; i++) {
    for (let j = i + 1; j < enabledGases.length; j++) {
      for (let k = j + 1; k < enabledGases.length; k++) {
        const gas1 = enabledGases[i];
        const gas2 = enabledGases[j];
        const gas3 = enabledGases[k];

        const solution = tryThreeGasSolution(addedPressure, neededO2Percent, neededHePercent, gas1, gas2, gas3);
        if (solution &&
          solution.gas1Amount > -tolerance &&
          solution.gas2Amount > -tolerance &&
          solution.gas3Amount > -tolerance) {

          const steps: { gas: OptimizerGasSource; amount: number }[] = [];
          if (solution.gas1Amount > tolerance) steps.push({ gas: gas1, amount: solution.gas1Amount });
          if (solution.gas2Amount > tolerance) steps.push({ gas: gas2, amount: solution.gas2Amount });
          if (solution.gas3Amount > tolerance) steps.push({ gas: gas3, amount: solution.gas3Amount });
          if (
            !canUseAmount(gas1, solution.gas1Amount) ||
            !canUseAmount(gas2, solution.gas2Amount) ||
            !canUseAmount(gas3, solution.gas3Amount)
          ) {
            continue;
          }

          // Compute actual final mix in the tank
          const totalAdd = solution.gas1Amount + solution.gas2Amount + solution.gas3Amount;
          const totalPressure = startPressurePsi + totalAdd;
          const actualFinalO2 = (startPressurePsi * fraction(startO2) +
            solution.gas1Amount * fraction(gas1.o2) +
            solution.gas2Amount * fraction(gas2.o2) +
            solution.gas3Amount * fraction(gas3.o2)) / totalPressure * 100;
          const actualFinalHe = (startPressurePsi * fraction(startHe) +
            solution.gas1Amount * fraction(gas1.he) +
            solution.gas2Amount * fraction(gas2.he) +
            solution.gas3Amount * fraction(gas3.he)) / totalPressure * 100;

          const cost1 = estimateGasPressureCost(gas1, solution.gas1Amount, costSettings);
          const cost2 = estimateGasPressureCost(gas2, solution.gas2Amount, costSettings);
          const cost3 = estimateGasPressureCost(gas3, solution.gas3Amount, costSettings);
          const totalCost = cost1 + cost2 + cost3;

          const costBreakdown: { gas: string; amount: number; cost: number }[] = [];
          if (solution.gas1Amount > tolerance) costBreakdown.push({ gas: gas1.name, amount: solution.gas1Amount, cost: cost1 });
          if (solution.gas2Amount > tolerance) costBreakdown.push({ gas: gas2.name, amount: solution.gas2Amount, cost: cost2 });
          if (solution.gas3Amount > tolerance) costBreakdown.push({ gas: gas3.name, amount: solution.gas3Amount, cost: cost3 });

          alternatives.push({
            steps,
            finalO2: actualFinalO2,
            finalHe: actualFinalHe,
            deviationO2: actualFinalO2 - targetO2,
            deviationHe: actualFinalHe - targetHe,
            estimatedCost: totalCost,
            costBreakdown,
            fillOrder: getRecommendedFillOrder(steps)
          });
        }
      }
    }
  }

  // Deduplicate alternatives based on gas combo and amounts
  const seen = new Set<string>();
  const uniqueAlternatives: BlendAlternative[] = [];
  for (const alt of alternatives) {
    const key = buildBlendAlternativeDedupKey(alt.steps);
    if (!seen.has(key)) {
      seen.add(key);
      uniqueAlternatives.push(alt);
    }
  }

  // Sort by cost and return top alternatives
  uniqueAlternatives.sort((a, b) => a.estimatedCost - b.estimatedCost);
  return uniqueAlternatives.slice(0, maxAlternatives);
};

const blendAlternativePressureDelta = (
  alternative: BlendAlternative,
  startPressurePsi: number,
  targetPressurePsi: number
): number => {
  const addedPressure = alternative.steps.reduce((sum, step) => sum + step.amount, 0);
  return Math.abs(startPressurePsi + addedPressure - targetPressurePsi);
};

const blendAlternativeCompositionDistance = (alternative: BlendAlternative): number => {
  const o2Distance = Math.abs(alternative.deviationO2) / MULTI_GAS_O2_TOLERANCE;
  const heDistance = Math.abs(alternative.deviationHe) / MULTI_GAS_HE_TOLERANCE;
  return o2Distance + heDistance;
};

export const findSimilarNGasAlternatives = (
  targetPressurePsi: number,
  targetO2: number,
  targetHe: number,
  startPressurePsi: number,
  startO2: number,
  startHe: number,
  availableGases: OptimizerGasSource[],
  costSettings: CostSettings,
  maxAlternatives: number = 5,
  // Pressure each trial mix needs to hold the target amount of gas. Ideal mode uses the requested
  // target pressure for every trial; real-gas callers size each trial for its own moles.
  trialTargetPressurePsi: (o2: number, he: number) => number = () => targetPressurePsi
): BlendAlternative[] => {
  const scoredAlternatives: {
    alternative: BlendAlternative;
    pressureDelta: number;
    isRequestedTargetCandidate: boolean;
    compositionDistance: number;
  }[] = [];
  const o2Candidates = buildSearchValues(targetO2, MULTI_GAS_O2_TOLERANCE, MULTI_GAS_O2_STEP, 0, 100);

  for (const o2 of o2Candidates) {
    const heMax = Math.max(0, 100 - o2);
    const heCandidates = buildSearchValues(targetHe, MULTI_GAS_HE_TOLERANCE, MULTI_GAS_HE_STEP, 0, heMax);
    for (const he of heCandidates) {
      const trialTargetPsi = trialTargetPressurePsi(o2, he);
      const alternatives = generateBlendAlternatives(
        trialTargetPsi,
        o2,
        he,
        startPressurePsi,
        startO2,
        startHe,
        availableGases,
        costSettings,
        maxAlternatives,
        { allowPressureNormalization: true }
      );

      for (const alternative of alternatives) {
        const adjustedAlternative: BlendAlternative = {
          ...alternative,
          deviationO2: alternative.finalO2 - targetO2,
          deviationHe: alternative.finalHe - targetHe
        };

        if (
          Math.abs(adjustedAlternative.deviationO2) > MULTI_GAS_O2_TOLERANCE + 1e-6 ||
          Math.abs(adjustedAlternative.deviationHe) > MULTI_GAS_HE_TOLERANCE + 1e-6
        ) {
          continue;
        }

        scoredAlternatives.push({
          alternative: adjustedAlternative,
          pressureDelta: blendAlternativePressureDelta(adjustedAlternative, startPressurePsi, trialTargetPsi),
          isRequestedTargetCandidate: Math.abs(o2 - targetO2) < 1e-6 && Math.abs(he - targetHe) < 1e-6,
          compositionDistance: blendAlternativeCompositionDistance(adjustedAlternative)
        });
      }
    }
  }

  scoredAlternatives.sort((a, b) => {
    if (Math.abs(a.pressureDelta - b.pressureDelta) > tolerance) {
      return a.pressureDelta - b.pressureDelta;
    }
    if (a.isRequestedTargetCandidate !== b.isRequestedTargetCandidate) {
      return a.isRequestedTargetCandidate ? -1 : 1;
    }
    if (Math.abs(a.alternative.estimatedCost - b.alternative.estimatedCost) > tolerance) {
      return a.alternative.estimatedCost - b.alternative.estimatedCost;
    }
    return a.compositionDistance - b.compositionDistance;
  });

  const seen = new Set<string>();
  const uniqueAlternatives: BlendAlternative[] = [];
  for (const { alternative } of scoredAlternatives) {
    const key = buildBlendAlternativeDedupKey(alternative.steps);
    if (!seen.has(key)) {
      seen.add(key);
      uniqueAlternatives.push(alternative);
    }
    if (uniqueAlternatives.length >= maxAlternatives) {
      break;
    }
  }

  return uniqueAlternatives;
};

type BleedFunctional = [number, number, number];

/**
 * Start pressures where a Multi-Gas bleed-down plan can switch between feasible
 * and infeasible, sorted from highest to lowest and ending at 0.
 *
 * At start pressure p the gas to add is v(p) = [added, neededO2, neededHe] psi,
 * which is affine in p. Every check in generateBlendAlternatives (needed-mix
 * bounds, single-gas match, 2- and 3-gas amounts, bank caps, the 2-gas pressure
 * residual) compares a linear functional of v(p) with a constant, so feasibility
 * is constant between the roots collected here.
 */
const collectBleedBreakpoints = (
  targetPressurePsi: number,
  targetO2: number,
  targetHe: number,
  startPressurePsi: number,
  startO2: number,
  startHe: number,
  availableGases: OptimizerGasSource[]
): number[] => {
  const v0: BleedFunctional = [
    targetPressurePsi,
    targetPressurePsi * fraction(targetO2),
    targetPressurePsi * fraction(targetHe)
  ];
  const dv: BleedFunctional = [-1, -fraction(startO2), -fraction(startHe)];
  const dot = (a: BleedFunctional, b: BleedFunctional) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const added: BleedFunctional = [1, 0, 0];
  const roots: number[] = [];
  // Record p where c . v(p) = k.
  const addRoot = (c: BleedFunctional, k = 0) => {
    const slope = dot(c, dv);
    if (Math.abs(slope) < 1e-12) return;
    const root = (k - dot(c, v0)) / slope;
    if (Number.isFinite(root) && root > tolerance && root < startPressurePsi - tolerance) {
      roots.push(root);
    }
  };
  // Amount functional: root at 0, and at the bank cap if one is set.
  const addAmount = (c: BleedFunctional, gas: OptimizerGasSource) => {
    addRoot(c);
    if (gas.maxPressurePsi !== undefined) addRoot(c, gas.maxPressurePsi);
  };

  // Needed-mix bounds (in percent and in fraction form).
  addRoot([0.005, 1, 0]);
  addRoot([0.005, 0, 1]);
  addRoot([1.005, -1, -1]);
  addRoot([0, 1, 0]);
  addRoot([0, 0, 1]);
  addRoot([1, -1, -1]);

  const gases = availableGases.filter((gas) => gas);
  for (const gas of gases) {
    // Single-gas match: |gas% * added - 100 * needed| < 0.5 * added.
    for (const offset of [-0.5, 0.5]) {
      addRoot([(gas.o2 + offset) / 100, -1, 0]);
      addRoot([(gas.he + offset) / 100, 0, -1]);
    }
    if (gas.maxPressurePsi !== undefined) addRoot(added, gas.maxPressurePsi);
  }

  for (let i = 0; i < gases.length; i++) {
    for (let j = i + 1; j < gases.length; j++) {
      const gas1 = gases[i];
      const gas2 = gases[j];
      const o1 = fraction(gas1.o2), h1 = fraction(gas1.he);
      const o2 = fraction(gas2.o2), h2 = fraction(gas2.he);
      const det = o1 * h2 - o2 * h1;
      if (Math.abs(det) < tolerance) {
        // Parallel pair solved on the fraction that differs (O2 for nitrox pairs); helium-bearing
        // pairs must also meet the other balance within the pressure tolerance.
        const solveOnO2 = Math.abs(o1 - o2) >= Math.abs(h1 - h2);
        const denom = solveOnO2 ? o1 - o2 : h1 - h2;
        if (Math.abs(denom) < tolerance) continue;
        const a2 = solveOnO2 ? o2 : h2;
        const g1: BleedFunctional = solveOnO2 ? [-a2 / denom, 1 / denom, 0] : [-a2 / denom, 0, 1 / denom];
        const g2: BleedFunctional = [1 - g1[0], -g1[1], -g1[2]];
        addAmount(g1, gas1);
        addAmount(g2, gas2);
        if (h1 >= tolerance || h2 >= tolerance) {
          const [b1, b2] = solveOnO2 ? [h1, h2] : [o1, o2];
          const other: BleedFunctional = solveOnO2 ? [0, 0, 1] : [0, 1, 0];
          const residual: BleedFunctional = [
            b1 * g1[0] + b2 * g2[0] - other[0],
            b1 * g1[1] + b2 * g2[1] - other[1],
            b1 * g1[2] + b2 * g2[2] - other[2]
          ];
          addRoot(residual, -MULTI_GAS_EXACT_PRESSURE_TOLERANCE_PSI);
          addRoot(residual, MULTI_GAS_EXACT_PRESSURE_TOLERANCE_PSI);
        }
        continue;
      }
      const g1: BleedFunctional = [0, h2 / det, -o2 / det];
      const g2: BleedFunctional = [0, -h1 / det, o1 / det];
      addAmount(g1, gas1);
      addAmount(g2, gas2);
      const residual: BleedFunctional = [-1, g1[1] + g2[1], g1[2] + g2[2]];
      addRoot(residual, -MULTI_GAS_EXACT_PRESSURE_TOLERANCE_PSI);
      addRoot(residual, MULTI_GAS_EXACT_PRESSURE_TOLERANCE_PSI);
    }
  }

  for (let i = 0; i < gases.length; i++) {
    for (let j = i + 1; j < gases.length; j++) {
      for (let k = j + 1; k < gases.length; k++) {
        const trio = [gases[i], gases[j], gases[k]];
        const [o1, o2, o3] = trio.map((gas) => fraction(gas.o2));
        const [h1, h2, h3] = trio.map((gas) => fraction(gas.he));
        const detA = (o2 * h3 - o3 * h2) - (o1 * h3 - o3 * h1) + (o1 * h2 - o2 * h1);
        if (Math.abs(detA) < tolerance) continue;
        // Rows of A^-1 for A = [[1, 1, 1], [o1, o2, o3], [h1, h2, h3]].
        const rows: BleedFunctional[] = [
          [(o2 * h3 - o3 * h2) / detA, (h2 - h3) / detA, (o3 - o2) / detA],
          [(o3 * h1 - o1 * h3) / detA, (h3 - h1) / detA, (o1 - o3) / detA],
          [(o1 * h2 - o2 * h1) / detA, (h1 - h2) / detA, (o2 - o1) / detA]
        ];
        rows.forEach((row, index) => addAmount(row, trio[index]));
      }
    }
  }

  roots.sort((a, b) => b - a);
  const unique = roots.filter((root, index) => index === 0 || roots[index - 1] - root > tolerance);
  unique.push(0);
  return unique;
};

/**
 * Main N-gas blend solver.
 * Finds optimal blend using available gas sources, minimizing cost.
 * Supports bleed-down scenarios when target composition requires removing gas.
 */
export const solveNGasBlend = (
  settings: { pressureUnit: PressureUnit },
  targetPressure: number,
  targetO2: number,
  targetHe: number,
  startPressure: number,
  startO2: number,
  startHe: number,
  availableGases: OptimizerGasSource[],
  costSettings: CostSettings
): NGasBlendResult => {
  const targetPressurePsi = fromDisplayPressure(targetPressure ?? 0, settings.pressureUnit);
  const startPressurePsi = fromDisplayPressure(startPressure ?? 0, settings.pressureUnit);

  const warnings: string[] = [];

  // Basic validation
  if (targetPressurePsi <= tolerance) {
    return { success: false, alternatives: [], error: "Target pressure must be greater than zero.", warnings };
  }

  if (targetO2 + targetHe > 100 + tolerance) {
    return { success: false, alternatives: [], error: "O2 + He must be 100% or less.", warnings };
  }

  if (availableGases.length === 0) {
    return { success: false, alternatives: [], error: "No gas sources available.", warnings };
  }

  // Add warnings
  if (targetO2 < 18) warnings.push("Hypoxic mix (<18% O2).");
  if (targetO2 > 40) warnings.push("High O2 - fire risk (>40% O2).");

  // First try: generate alternatives from current start tank
  let alternatives = generateBlendAlternatives(
    targetPressurePsi,
    targetO2,
    targetHe,
    startPressurePsi,
    startO2,
    startHe,
    availableGases,
    costSettings
  );

  // If no solution and bleed-down might help (target He < start He, or composition requires it)
  if (alternatives.length === 0 && startPressurePsi > tolerance) {
    // Find the maximum starting pressure (minimum bleed) that allows a solution.
    // Bank caps can make the feasible range a union of intervals that excludes 0
    // (drain too far and a capped bank cannot supply the difference), and a window
    // can be only a few psi wide. Every feasibility check is affine in the start
    // pressure, so feasibility only changes at known breakpoints: walk the segments
    // between them from the current pressure down and stop at the first that works.
    type BleedCandidate = { startPressurePsi: number; alternatives: BlendAlternative[] };
    const tryStartPressure = (pressurePsi: number): BleedCandidate | null => {
      const attemptAlts = generateBlendAlternatives(
        targetPressurePsi,
        targetO2,
        targetHe,
        pressurePsi,
        startO2,
        startHe,
        availableGases,
        costSettings
      );
      return attemptAlts.length > 0 ? { startPressurePsi: pressurePsi, alternatives: attemptAlts } : null;
    };
    // Bisect toward the highest feasible start pressure below `high`, given a
    // feasible point at `best`.
    const bisectHighestFeasible = (best: BleedCandidate, high: number) => {
      let low = best.startPressurePsi;
      while (high - low > MULTI_GAS_BLEED_SEARCH_PRECISION_PSI) {
        const mid = (low + high) / 2;
        if (mid <= low || mid >= high) break; // Float spacing exceeds the precision
        const attempt = tryStartPressure(mid);
        if (attempt) {
          best = attempt;
          low = mid; // Try to bleed less
        } else {
          high = mid; // Must bleed more
        }
      }
      return best;
    };

    const breakpoints = collectBleedBreakpoints(
      targetPressurePsi,
      targetO2,
      targetHe,
      startPressurePsi,
      startO2,
      startHe,
      availableGases
    );
    let best: BleedCandidate | null = null;
    // The current start pressure already failed.
    let upper = startPressurePsi;
    for (const breakpoint of breakpoints) {
      const midAttempt = tryStartPressure((breakpoint + upper) / 2);
      if (midAttempt) {
        best = bisectHighestFeasible(midAttempt, upper);
        break;
      }
      const pointAttempt = tryStartPressure(breakpoint);
      if (pointAttempt) {
        best = pointAttempt;
        break;
      }
      upper = breakpoint;
    }

    if (best) {
      const { startPressurePsi: bestStartPressure, alternatives: bestAlternatives } = best;
      warnings.push("Bleed-down required to achieve target mix.");

      // Add bleed step to each alternative
      for (const alt of bestAlternatives) {
        const bleedAmount = startPressurePsi - bestStartPressure;
        const bleedStep = { gas: "Bleed Tank", amount: -bleedAmount };
        alt.fillOrder = [bleedStep, ...alt.fillOrder];

        // Add bleed note to cost breakdown
        alt.costBreakdown = [
          { gas: `Bleed to ${Math.round(toDisplayPressure(bestStartPressure, settings.pressureUnit))} ${settings.pressureUnit}`, amount: bleedAmount, cost: 0 },
          ...alt.costBreakdown
        ];
      }
      alternatives = bestAlternatives;
    }
  }

  if (alternatives.length === 0) {
    const similarAlternatives = findSimilarNGasAlternatives(
      targetPressurePsi,
      targetO2,
      targetHe,
      startPressurePsi,
      startO2,
      startHe,
      availableGases,
      costSettings
    );

    if (similarAlternatives.length > 0) {
      warnings.push(MULTI_GAS_SIMILAR_BLEND_WARNING);
      return {
        success: true,
        alternatives: similarAlternatives,
        warnings
      };
    }

    return {
      success: false,
      alternatives: [],
      error: availableGases.some((gas) => gas.maxPressurePsi !== undefined)
        ? MULTI_GAS_BANK_LIMIT_ERROR
        : MULTI_GAS_NO_BLEND_ERROR,
      warnings
    };
  }

  return {
    success: true,
    alternatives,
    warnings
  };
};
