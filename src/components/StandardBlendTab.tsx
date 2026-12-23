import { useEffect, useMemo, useState, type JSX } from "react";
import { Button, ConfirmDialog, DeleteIcon, NumberRow, SelectField, Slider } from "barefoot-design";
import type { GasModel, SettingsSnapshot } from "../state/settings";
import {
  useSessionStore,
  type StandardBlendInput,
  type StandardBlendHistoryEntry,
  type StandardBlendStageKind,
  type StandardBlendStageTemperatureTouched,
  type StandardBlendStageTemperaturesF
} from "../state/session";
import {
  calculateStandardBlend,
  type BlendResult,
  type BlendStep,
  type BlendVolumes,
  type CostSettings,
  type FillCostAddition,
  type FillCostBasis,
  type GasSelection,
  type ResolvedStandardBlendInput,
  summarizeBlendVolumes,
  solveRequiredStartPressure,
  solveMaxTargetWithoutHelium,
  calculateFillCostEstimate,
  clampPercent,
  clampPressure,
  listTopOffOptions
} from "../utils/calculations";
import {
  formatFillCostBasis,
  formatGasCostDetail,
  formatGasOptionLabel,
  formatNumber,
  formatPercentage,
  formatPressure,
  formatSignedPressure
} from "../utils/format";
import {
  calculateRealGasStandardBlend,
  realGasMolesToFreeGasCuFt,
  type RealGasAddition,
  type RealGasBlendResult,
  type RealGasBlendStep
} from "../utils/realGasBlend";
import {
  DEFAULT_SETTLED_TEMPERATURE_F,
  DEFAULT_START_TEMPERATURE_F,
  fromDisplayTemperature,
  temperatureUnitLabel,
  toDisplayTemperatureInput
} from "../utils/temperature";
import { KEPT_GAS_HINT, isGasKept, keepGas, withKeptGas } from "../utils/keptGas";
import { useClearableNumber } from "./useClearableNumber";
import { fromDisplayPressure, resolveFillPressureDisplay, toDisplayPressure } from "../utils/units";
import { fillInputsOf, isSameFill, type FillInputs } from "../utils/fillInputs";
import { resolveBlendPlanStopPressures } from "../utils/standardBlendPlan";
import { realGasTankSteps, tankStopsOf } from "../utils/tankPicture";
import { AccordionItem } from "./Accordion";
import { AnalyzedMix } from "./AnalyzedMix";
import { NumberInput } from "./NumberInput";
import TankContextFields from "./TankContextFields";
import TankPicture from "./TankPicture";
import TrainingMathPanel from "./TrainingMathPanel";
import { Notice } from "./Notice";



const SENSITIVITY_RANGE_PSI = 300;
const SENSITIVITY_STEP_PSI = 10;
const SENSITIVITY_METRIC_STEP_PSI = 50;
const REAL_GAS_ONLY_WARNING = "Ideal partial-pressure math has no plan for this fill; showing GERG-2008 corrected stop plan.";
const stageTemperatureOrder: StandardBlendStageKind[] = ["helium", "oxygen", "topoff"];

export const realGasResultToBlendResult = (realGasResult: RealGasBlendResult): BlendResult => {
  if (!realGasResult.success) {
    return {
      success: false,
      steps: [],
      warnings: realGasResult.warnings,
      errors: realGasResult.errors.length > 0 ? realGasResult.errors : ["GERG-2008 correction failed."]
    };
  }

  const { bleed } = realGasResult;
  return {
    success: true,
    steps: [
      ...(bleed ? [{ kind: "bleed" as const, amount: -bleed.pressureChangePsi, gasName: "Bleed" }] : []),
      ...realGasResult.steps.map((step) => ({
        kind: step.kind,
        amount: Math.max(0, step.pressureChangePsi),
        gasName: step.gasName
      }))
    ],
    warnings: [REAL_GAS_ONLY_WARNING],
    errors: [],
    ...(bleed && { bleedPressure: bleed.stopPressurePsi })
  };
};

export type StandardBlendFillCostPlan = {
  additions: FillCostAddition[];
  basis: FillCostBasis;
};

const oxygenGas: GasSelection = { id: "oxygen", name: "Oxygen", o2: 100, he: 0 };
const heliumGas: GasSelection = { id: "helium", name: "Helium", o2: 0, he: 100 };

/**
 * Choose the fill-cost gas quantities. GERG-2008 mode prices the solved real-gas moles
 * (V * (P2/Z2 - P1/Z1) / RT per addition); ideal mode, or GERG mode without a GERG solution,
 * keeps the pressure-ratio conversion.
 */
export const buildStandardBlendFillCostPlan = (
  idealVolumes: BlendVolumes,
  realGasResult: RealGasBlendResult | null,
  gasModel: GasModel,
  topGas: GasSelection,
  tankSizeCuFt: number | undefined,
  tankRatedPressurePsi: number | undefined
): StandardBlendFillCostPlan => {
  const entries: { kind: keyof BlendVolumes; label: string; gas: GasSelection }[] = [
    { kind: "oxygen", label: "Oxygen", gas: oxygenGas },
    { kind: "helium", label: "Helium", gas: heliumGas },
    { kind: "topoff", label: `${topGas.name} Top-Off`, gas: topGas }
  ];

  const additions = realGasResult?.additions;
  const solvedWaterVolumeLiters = realGasResult?.waterVolumeLiters ?? 0;
  if (gasModel === "gerg2008" && additions !== undefined && solvedWaterVolumeLiters > 0) {
    return {
      basis: "gerg2008",
      additions: entries.map(({ kind, label, gas }) => {
        const moles = additions
          .filter((addition) => addition.kind === kind)
          .reduce((sum, addition) => sum + addition.moles, 0);
        return {
          label,
          gas,
          pressurePsi: realGasResult?.steps.find((step) => step.kind === kind)?.pressureChangePsi ?? 0,
          volumeCuFt: realGasMolesToFreeGasCuFt(
            moles,
            solvedWaterVolumeLiters,
            tankSizeCuFt ?? 80,
            tankRatedPressurePsi ?? 3000
          )
        };
      })
    };
  }

  return {
    basis: gasModel === "gerg2008" ? "idealFallback" : "ideal",
    additions: entries.map(({ kind, label, gas }) => ({ label, gas, pressurePsi: idealVolumes[kind] }))
  };
};

const fillCostSettings = (
  settings: Pick<SettingsSnapshot, "pricePerCuFtO2" | "pricePerCuFtHe" | "pricePerCuFtTopOff">,
  tankSizeCuFt: number | undefined,
  tankRatedPressurePsi: number | undefined
): CostSettings => ({
  pricePerCuFtO2: settings.pricePerCuFtO2 ?? 1.0,
  pricePerCuFtHe: settings.pricePerCuFtHe ?? 3.5,
  pricePerCuFtTopOff: settings.pricePerCuFtTopOff ?? 0.1,
  tankSizeCuFt,
  tankRatedPressure: tankRatedPressurePsi
});

export type StandardBlendResultSelection = {
  result: BlendResult;
  source: "ideal" | "realGas";
};

export const selectStandardBlendResult = (
  idealResult: BlendResult,
  realGasResult: RealGasBlendResult | null
): StandardBlendResultSelection => {
  const useRealGasAsPrimary =
    realGasResult?.success === true &&
    (realGasResult.steps.length > 0 || realGasResult.bleed !== undefined) &&
    !idealResult.success;

  return useRealGasAsPrimary && realGasResult
    ? { result: realGasResultToBlendResult(realGasResult), source: "realGas" }
    : { result: idealResult, source: "ideal" };
};

type Props = {
  settings: SettingsSnapshot;
  topOffOptions: GasSelection[];
  trainingModeEnabled: boolean;
};

type RealGasStageTemperatureRow = {
  kind: StandardBlendStageKind;
  gasName: string;
  correctedStep?: RealGasBlendStep;
};

const toFraction = (percent: number | undefined, fallback: number): number => (percent ?? fallback) / 100;

const resolveStageTemperatures = (
  stageTemperaturesF: StandardBlendStageTemperaturesF | undefined,
  startTemperatureF: number
): StandardBlendStageTemperaturesF => ({
  helium: stageTemperaturesF?.helium ?? startTemperatureF,
  oxygen: stageTemperaturesF?.oxygen ?? startTemperatureF,
  topoff: stageTemperaturesF?.topoff ?? startTemperatureF
});

export const resolveInputStageTemperatures = (
  input: StandardBlendInput,
  startTemperatureF: number
): StandardBlendStageTemperaturesF => {
  if (input.stageTemperatureTouched === undefined && input.fillTemperatureF !== undefined) {
    return {
      helium: input.stageTemperaturesF?.helium ?? input.fillTemperatureF,
      oxygen: input.stageTemperaturesF?.oxygen ?? input.fillTemperatureF,
      topoff: input.stageTemperaturesF?.topoff ?? input.fillTemperatureF
    };
  }
  return resolveStageTemperatures(input.stageTemperaturesF, startTemperatureF);
};

export const stageTemperaturesForEdit = (
  input: StandardBlendInput,
  startTemperatureF: number
): StandardBlendStageTemperaturesF => {
  if (input.stageTemperatureTouched === undefined && input.fillTemperatureF !== undefined) {
    return resolveInputStageTemperatures(input, startTemperatureF);
  }
  return { ...(input.stageTemperaturesF ?? {}) };
};

export const resolveInputTankContext = (
  input: Pick<StandardBlendInput, "tankSizeCuFt" | "tankRatedPressurePsi">,
  defaultTankSizeCuFt: number | undefined,
  defaultTankRatedPressurePsi: number | undefined
): Pick<StandardBlendInput, "tankSizeCuFt" | "tankRatedPressurePsi"> => ({
  tankSizeCuFt: input.tankSizeCuFt ?? defaultTankSizeCuFt ?? 80,
  tankRatedPressurePsi: input.tankRatedPressurePsi ?? defaultTankRatedPressurePsi ?? 3000
});

const stepLabel = (kind: StandardBlendStageKind): string => {
  if (kind === "topoff") {
    return "Top-off";
  }
  return kind === "oxygen" ? "Oxygen" : "Helium";
};

const touchedFromStageTemperatures = (
  stageTemperaturesF: StandardBlendStageTemperaturesF | undefined
): StandardBlendStageTemperatureTouched => ({
  helium: stageTemperaturesF?.helium !== undefined,
  oxygen: stageTemperaturesF?.oxygen !== undefined,
  topoff: stageTemperaturesF?.topoff !== undefined
});

export const resolveHistoryStageTemperatureTouched = (
  entry: Pick<StandardBlendHistoryEntry, "stageTemperatureTouched" | "stageTemperaturesF">
): StandardBlendStageTemperatureTouched | undefined =>
  entry.stageTemperatureTouched ?? (
    entry.stageTemperaturesF === undefined || Object.values(entry.stageTemperaturesF).every((value) => value === undefined)
      ? undefined
      : touchedFromStageTemperatures(entry.stageTemperaturesF)
  );

export const resolveStageTemperatureDisplayF = (
  kind: StandardBlendStageKind,
  stageTemperaturesF: StandardBlendStageTemperaturesF | undefined,
  stageTemperatureTouched: StandardBlendStageTemperatureTouched | undefined,
  startTemperatureF: number,
  legacyFillTemperatureF: number | undefined
): number | undefined => {
  const stageTemperatureF = stageTemperaturesF?.[kind];
  if (stageTemperatureF !== undefined) {
    return stageTemperatureF;
  }
  if (stageTemperatureTouched?.[kind]) {
    return undefined;
  }
  return (stageTemperatureTouched === undefined ? legacyFillTemperatureF : undefined) ?? startTemperatureF;
};

export const updateStageTemperatureState = (
  stageTemperaturesF: StandardBlendStageTemperaturesF,
  stageTemperatureTouched: StandardBlendStageTemperatureTouched,
  kind: StandardBlendStageKind,
  value: number | undefined
): {
  stageTemperaturesF: StandardBlendStageTemperaturesF;
  stageTemperatureTouched: StandardBlendStageTemperatureTouched;
} => {
  const nextStageTemperatures: StandardBlendStageTemperaturesF = { ...stageTemperaturesF };
  const nextTouched: StandardBlendStageTemperatureTouched = { ...stageTemperatureTouched };
  const currentIndex = stageTemperatureOrder.indexOf(kind);

  nextStageTemperatures[kind] = value;
  nextTouched[kind] = true;

  for (const laterKind of stageTemperatureOrder.slice(currentIndex + 1)) {
    if (stageTemperatureTouched[laterKind]) {
      break;
    }
    nextStageTemperatures[laterKind] = value;
  }

  return { stageTemperaturesF: nextStageTemperatures, stageTemperatureTouched: nextTouched };
};

const isGasAddStep = (step: BlendStep): step is BlendStep & { kind: StandardBlendStageKind } => step.kind !== "bleed";

const stageGasName = (kind: StandardBlendStageKind, selectedTopGas: GasSelection | undefined): string => {
  if (kind === "helium") {
    return "Helium";
  }
  if (kind === "oxygen") {
    return "Oxygen";
  }
  return selectedTopGas?.name ?? "Top-off gas";
};

export const resolveRealGasStageTemperatureRows = (
  blendSteps: BlendStep[] | undefined,
  realGasSteps: RealGasBlendStep[],
  selectedTopGas: GasSelection | undefined,
  plannedAdditions?: RealGasAddition[]
): RealGasStageTemperatureRow[] => {
  const correctedByKind = new Map<StandardBlendStageKind, RealGasBlendStep>(
    realGasSteps.map((step) => [step.kind, step])
  );
  const rows: RealGasStageTemperatureRow[] = [];
  const rowKinds = new Set<StandardBlendStageKind>();

  const addRow = (kind: StandardBlendStageKind, gasName: string): void => {
    if (rowKinds.has(kind)) {
      return;
    }
    rowKinds.add(kind);
    rows.push({
      kind,
      gasName,
      correctedStep: correctedByKind.get(kind)
    });
  };

  blendSteps?.filter(isGasAddStep).forEach((step) => addRow(step.kind, step.gasName));
  realGasSteps.forEach((step) => addRow(step.kind, step.gasName));
  // GERG-only fills have no ideal plan, and a failed first stage has no corrected steps, so the
  // solved additions are the only record of which stage temperatures still need editing.
  plannedAdditions?.forEach((addition) => addRow(addition.kind, addition.gasName));

  return rows
    .sort((a, b) => stageTemperatureOrder.indexOf(a.kind) - stageTemperatureOrder.indexOf(b.kind))
    .map((row) => ({
      ...row,
      gasName: row.kind === "topoff" ? stageGasName(row.kind, selectedTopGas) : row.gasName
    }));
};

export type RealGasStopDisplay = {
  rows: RealGasStageTemperatureRow[];
  footer?: "summary" | "stageTemperature";
};

export const resolveRealGasStopDisplay = (
  blendSteps: BlendStep[] | undefined,
  realGasResult: RealGasBlendResult | null,
  selectedTopGas: GasSelection | undefined
): RealGasStopDisplay => {
  // additions is set once moles are solved, so a failure without it (no workable plan, invalid inputs,
  // initial/settled envelope) is not a stage temperature problem and stage rows would mislead.
  if (!realGasResult || (!realGasResult.success && realGasResult.additions === undefined)) {
    return { rows: [] };
  }

  // The solved additions name every stage. The ideal plan can bleed further or less and so add other
  // gases, which must not show up as corrected stops.
  const rows = resolveRealGasStageTemperatureRows(
    realGasResult.additions === undefined ? blendSteps : undefined,
    realGasResult.steps,
    selectedTopGas,
    realGasResult.additions
  );
  if (rows.length === 0) {
    return { rows };
  }
  return { rows, footer: realGasResult.success ? "summary" : "stageTemperature" };
};

// Fills mix and pressure fields left empty mid-edit with the defaults the Standard Blend solvers use.
export const resolveStandardBlendFields = (
  input: StandardBlendInput,
  pressureUnit: SettingsSnapshot["pressureUnit"]
): ResolvedStandardBlendInput => ({
  ...input,
  startPressure: input.startPressure ?? 0,
  targetPressure: resolveFillPressureDisplay(input.targetPressure, pressureUnit),
  targetO2: input.targetO2 ?? 32,
  startO2: input.startO2 ?? 21,
  startHe: input.startHe ?? 0,
  targetHe: input.targetHe ?? 0
});

/**
 * The top-off gas a reopened blend was made with, kept as it was when the gas list has no such mix. An
 * older entry does not hold the mix, so its gas can be missing.
 */
export const resolveHistoryGas = (
  entry: StandardBlendHistoryEntry,
  gases: GasSelection[]
): { gas?: GasSelection; isMissing: boolean; isUnsure?: boolean } => {
  const listed = gases.find((gas) => gas.id === entry.topGasId);
  const { topGasO2: o2, topGasHe: he } = entry;
  if (o2 === undefined || he === undefined) {
    // Air, oxygen and helium are always the same. A gas of the person's own may have had another mix then.
    const isFixed = listTopOffOptions([]).some(({ id }) => id === entry.topGasId);
    return { isMissing: listed === undefined, isUnsure: listed !== undefined && !isFixed };
  }
  if (listed?.o2 === o2 && listed.he === he) return { isMissing: false };
  return { gas: keepGas({ id: entry.topGasId, name: entry.topGasName, o2, he }), isMissing: false };
};

const StandardBlendTab = ({ settings, topOffOptions: listedGases, trainingModeEnabled }: Props): JSX.Element => {
  const standardBlend = useSessionStore((state) => state.standardBlend);
  const topOffOptions = useMemo(() => withKeptGas(listedGases, standardBlend), [listedGases, standardBlend]);
  const standardBlendHistory = useSessionStore((state) => state.standardBlendHistory);
  const setStandardBlend = useSessionStore((state) => state.setStandardBlend);
  const addStandardBlendHistory = useSessionStore((state) => state.addStandardBlendHistory);
  const setStandardBlendAnalysis = useSessionStore((state) => state.setStandardBlendAnalysis);
  const removeStandardBlendHistory = useSessionStore((state) => state.removeStandardBlendHistory);
  const clearStandardBlendHistory = useSessionStore((state) => state.clearStandardBlendHistory);
  const [calculatedResult, setCalculatedResult] = useState<BlendResult | null>(null);
  const [calculatedRealGasResult, setCalculatedRealGasResult] = useState<RealGasBlendResult | null>(null);
  const [calculatedInputs, setCalculatedInputs] = useState<FillInputs | null>(null);
  const [resultSource, setResultSource] = useState<"ideal" | "realGas">("ideal");
  const [resultStartPressurePsi, setResultStartPressurePsi] = useState(0);
  const [sensitivityDeltaPsi, setSensitivityDeltaPsi] = useState(0);
  const [planOpen, setPlanOpen] = useState(false);
  const [costOpen, setCostOpen] = useState(false);
  // The gas of a reopened blend that this device does not have, so another one is selected.
  const [missingGas, setMissingGas] = useState<string | null>(null);
  // The gas of a reopened blend that was saved without its mix.
  const [unsureGas, setUnsureGas] = useState<string | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<StandardBlendHistoryEntry | "all" | null>(null);
  const { tankSizeCuFt, tankRatedPressurePsi } = resolveInputTankContext(
    standardBlend,
    settings.defaultTankSizeCuFt,
    settings.tankRatedPressure
  );
  const startTemperatureF = standardBlend.startTemperatureF ?? DEFAULT_START_TEMPERATURE_F;
  const settledTemperatureF = standardBlend.settledTemperatureF ?? DEFAULT_SETTLED_TEMPERATURE_F;
  const stageTemperatureTouched = standardBlend.stageTemperatureTouched ?? {};
  const temperatureLabel = temperatureUnitLabel(settings.temperatureUnit);

  const selectedTopGas = useMemo(() => {
    const match = topOffOptions.find((option) => option.id === standardBlend.topGasId);
    return match ?? topOffOptions[0];
  }, [standardBlend.topGasId, topOffOptions]);

  useEffect(() => {
    if (selectedTopGas && selectedTopGas.id !== standardBlend.topGasId) {
      setStandardBlend({ ...standardBlend, topGasId: selectedTopGas.id });
    }
  }, [selectedTopGas, standardBlend, setStandardBlend]);

  const resolvedFields = useMemo(
    () => resolveStandardBlendFields(standardBlend, settings.pressureUnit),
    [standardBlend, settings.pressureUnit]
  );

  // A plan is for the inputs it was calculated from. Once they change, it must not stay on screen.
  const isPlanCurrent =
    calculatedInputs !== null && isSameFill(calculatedInputs, fillInputsOf(resolvedFields, selectedTopGas, settings));
  const result = isPlanCurrent ? calculatedResult : null;
  const realGasResult = isPlanCurrent ? calculatedRealGasResult : null;

  const startPressurePsi = useMemo(
    () => fromDisplayPressure(resolvedFields.startPressure, settings.pressureUnit),
    [resolvedFields.startPressure, settings.pressureUnit]
  );

  const negativeSensitivityLimitPsi = useMemo(
    () => Math.min(SENSITIVITY_RANGE_PSI, startPressurePsi),
    [startPressurePsi]
  );

  const clampedSensitivityDeltaPsi = Math.max(
    -negativeSensitivityLimitPsi,
    Math.min(SENSITIVITY_RANGE_PSI, sensitivityDeltaPsi)
  );

  const baseVolumes = useMemo(() => {
    if (!result || !result.success) {
      return null;
    }
    return summarizeBlendVolumes(result);
  }, [result]);

  const fillCostPlan = useMemo(() => {
    if (!baseVolumes || !selectedTopGas) {
      return null;
    }

    return buildStandardBlendFillCostPlan(
      baseVolumes,
      realGasResult,
      settings.gasModel,
      selectedTopGas,
      tankSizeCuFt,
      tankRatedPressurePsi
    );
  }, [baseVolumes, realGasResult, selectedTopGas, settings.gasModel, tankRatedPressurePsi, tankSizeCuFt]);

  const fillCost = useMemo(() => {
    if (!fillCostPlan) {
      return null;
    }

    return calculateFillCostEstimate(
      fillCostPlan.additions,
      fillCostSettings(
        {
          pricePerCuFtO2: settings.pricePerCuFtO2,
          pricePerCuFtHe: settings.pricePerCuFtHe,
          pricePerCuFtTopOff: settings.pricePerCuFtTopOff
        },
        tankSizeCuFt,
        tankRatedPressurePsi
      )
    );
  }, [
    fillCostPlan,
    settings.pricePerCuFtTopOff,
    settings.pricePerCuFtHe,
    settings.pricePerCuFtO2,
    tankRatedPressurePsi,
    tankSizeCuFt
  ]);

  const blendPlanItems = useMemo(() => {
    if (!result?.success || result.steps.length === 0) {
      return null;
    }

    const stopPressures = resolveBlendPlanStopPressures(result, resultSource, realGasResult, resultStartPressurePsi);

    return result.steps.map((step, index) => {
      const runningPsi = stopPressures[index];
      if (step.kind === "bleed") {
        return (
          <li key={step.kind} className="bleed-step">
            {index + 1}. BLEED tank down to {formatPressure(runningPsi, settings.pressureUnit)}
            <span className="result-step-total">{"->"} Tank @ {formatPressure(runningPsi, settings.pressureUnit)}</span>
          </li>
        );
      }

      const descriptor = step.kind === "topoff" ? "Top-off with" : "Add";
      const gasLabel = step.kind === "topoff" ? selectedTopGas?.name ?? step.gasName : step.gasName;
      return (
        <li key={`${step.kind}-${step.gasName}-${step.amount.toFixed(6)}-${runningPsi.toFixed(6)}`}>
          {index + 1}. {descriptor} {gasLabel}: {formatPressure(runningPsi, settings.pressureUnit)}
          <span className="result-step-total"> ({formatSignedPressure(step.amount, settings.pressureUnit)})</span>
        </li>
      );
    });
  }, [realGasResult, result, resultSource, resultStartPressurePsi, selectedTopGas?.name, settings.pressureUnit]);

  // The tank picture shows the same stops as the plan's list: the corrected ones when there are any.
  const tankPicture = useMemo(() => {
    const mixOf = (o2: number, he: number): string => `${formatNumber(o2)}/${formatNumber(he)}`;
    const startMix = mixOf(resolvedFields.startO2 ?? 21, resolvedFields.startHe ?? 0);
    const targetMix = mixOf(resolvedFields.targetO2 ?? 32, resolvedFields.targetHe ?? 0);
    const topGasName = selectedTopGas?.name;

    if (realGasResult?.success) {
      const { residualAdjustedMix: reached } = realGasResult;
      const settledTemperature = formatNumber(toDisplayTemperatureInput(settledTemperatureF, settings.temperatureUnit), 1);
      return {
        stops: tankStopsOf(
          realGasTankSteps(realGasResult).map((step) => ({
            ...step,
            gasName: step.kind === "topoff" ? topGasName ?? step.gasName : step.gasName
          })),
          // As the gauge reads now. The plan's first change counts from this gas at the first stage's temperature.
          resultStartPressurePsi
        ),
        decimals: 1,
        startMix,
        finish: `Settles at ${reached ? mixOf(reached.o2, reached.he) : targetMix}, ${formatPressure(realGasResult.targetSettledPressurePsi, settings.pressureUnit, 1)}`,
        model: `GERG-2008, ${settledTemperature} ${temperatureLabel}`
      };
    }
    if (!result?.success) {
      return null;
    }
    const stopPressures = resolveBlendPlanStopPressures(result, resultSource, realGasResult, resultStartPressurePsi);
    return {
      stops: tankStopsOf(
        result.steps.map((step, index) => ({
          kind: step.kind,
          gasName: step.kind === "topoff" ? topGasName ?? step.gasName : step.gasName,
          stopPsi: stopPressures[index],
          changePsi: step.kind === "bleed" ? -step.amount : step.amount
        })),
        resultStartPressurePsi
      ),
      decimals: 0,
      startMix,
      finish: `Makes ${targetMix} at ${formatPressure(fromDisplayPressure(resolvedFields.targetPressure, settings.pressureUnit), settings.pressureUnit)}`,
      model: "Ideal gas"
    };
  }, [
    realGasResult,
    resolvedFields,
    result,
    resultSource,
    resultStartPressurePsi,
    selectedTopGas?.name,
    settings.pressureUnit,
    settings.temperatureUnit,
    settledTemperatureF,
    temperatureLabel
  ]);

  const updateField = <K extends keyof StandardBlendInput>(key: K, value: StandardBlendInput[K]): void => {
    setStandardBlend({ ...standardBlend, [key]: value });
  };

  const buildResolvedInput = (input: StandardBlendInput): ResolvedStandardBlendInput => {
    const resolvedStartTemperatureF = input.startTemperatureF ?? DEFAULT_START_TEMPERATURE_F;
    const resolvedTankContext = resolveInputTankContext(
      input,
      settings.defaultTankSizeCuFt,
      settings.tankRatedPressure
    );
    return {
      ...resolveStandardBlendFields(input, settings.pressureUnit),
      ...resolvedTankContext,
      startTemperatureF: resolvedStartTemperatureF,
      settledTemperatureF: input.settledTemperatureF ?? DEFAULT_SETTLED_TEMPERATURE_F,
      stageTemperaturesF: resolveInputStageTemperatures(input, resolvedStartTemperatureF)
    };
  };

  const setStandardBlendAndRefreshRealGas = (nextStandardBlend: StandardBlendInput): void => {
    setStandardBlend(nextStandardBlend);
    if (!result) {
      // Without this, a plan hidden by an edit could come back without this temperature.
      setCalculatedResult(null);
      return;
    }
    if (!selectedTopGas || settings.gasModel !== "gerg2008") {
      return;
    }

    const correctedResult = calculateRealGasStandardBlend(
      { pressureUnit: settings.pressureUnit },
      buildResolvedInput(nextStandardBlend),
      selectedTopGas
    );
    setCalculatedRealGasResult(correctedResult);
    if (resultSource === "realGas") {
      setCalculatedResult(realGasResultToBlendResult(correctedResult));
    }
  };

  // Start/Settled Temp fields the user has emptied stay empty until a number is typed or focus
  // leaves, instead of refilling with the default mid-edit (which made a leading "-" impossible).
  // The saved temperature is kept meanwhile and cleared only if the field is left empty.
  const clearableTemperatures = useClearableNumber<"startTemperatureF" | "settledTemperatureF">();
  const updateTemperatureField = (
    key: "startTemperatureF" | "settledTemperatureF",
    value: number | undefined
  ): void => {
    clearableTemperatures.change(key, value, (saved) => saveTemperatureField(key, saved));
  };
  const saveTemperatureField = (
    key: "startTemperatureF" | "settledTemperatureF",
    value: number | undefined
  ): void => {
    const nextValue = value === undefined ? undefined : fromDisplayTemperature(value, settings.temperatureUnit);
    setStandardBlendAndRefreshRealGas({ ...standardBlend, [key]: nextValue });
  };

  const updateStageTemperatureField = (
    kind: StandardBlendStageKind,
    value: number | undefined
  ): void => {
    const nextValue = value === undefined ? undefined : fromDisplayTemperature(value, settings.temperatureUnit);
    const nextStageTemperatureState = updateStageTemperatureState(
      stageTemperaturesForEdit(standardBlend, startTemperatureF),
      stageTemperatureTouched,
      kind,
      nextValue
    );

    setStandardBlendAndRefreshRealGas({
      ...standardBlend,
      stageTemperaturesF: nextStageTemperatureState.stageTemperaturesF,
      stageTemperatureTouched: nextStageTemperatureState.stageTemperatureTouched
    });
  };

  const stageTemperatureDisplay = (kind: StandardBlendStageKind): number | undefined => {
    const temperatureF = resolveStageTemperatureDisplayF(
      kind,
      standardBlend.stageTemperaturesF,
      standardBlend.stageTemperatureTouched,
      startTemperatureF,
      standardBlend.fillTemperatureF
    );
    return temperatureF === undefined ? undefined : toDisplayTemperatureInput(temperatureF, settings.temperatureUnit);
  };

  const onCalculate = (): void => {
    if (!selectedTopGas) {
      setCalculatedResult(null);
      setCalculatedRealGasResult(null);
      setResultSource("ideal");
      setSensitivityDeltaPsi(0);
      return;
    }

    const resolvedInput = buildResolvedInput(standardBlend);

    const blendResult = calculateStandardBlend(
      { pressureUnit: settings.pressureUnit },
      resolvedInput,
      selectedTopGas
    );
    const correctedResult = settings.gasModel === "gerg2008"
      ? calculateRealGasStandardBlend({ pressureUnit: settings.pressureUnit }, resolvedInput, selectedTopGas)
      : null;
    const selection = selectStandardBlendResult(blendResult, correctedResult);
    const effectiveResult = selection.result;

    if (effectiveResult.success && effectiveResult.steps.length > 0) {
      const costPlan = buildStandardBlendFillCostPlan(
        summarizeBlendVolumes(effectiveResult),
        correctedResult,
        settings.gasModel,
        selectedTopGas,
        tankSizeCuFt,
        tankRatedPressurePsi
      );
      const estimate = calculateFillCostEstimate(
        costPlan.additions,
        fillCostSettings(settings, tankSizeCuFt, tankRatedPressurePsi)
      );

      const historyEntry: StandardBlendHistoryEntry = {
        id: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
        startPressurePsi: fromDisplayPressure(resolvedInput.startPressure, settings.pressureUnit),
        targetPressurePsi: fromDisplayPressure(resolvedInput.targetPressure, settings.pressureUnit),
        startO2: resolvedInput.startO2 ?? 21,
        startHe: resolvedInput.startHe ?? 0,
        targetO2: resolvedInput.targetO2 ?? 32,
        targetHe: resolvedInput.targetHe ?? 0,
        topGasId: selectedTopGas.id,
        topGasName: selectedTopGas.name,
        topGasO2: selectedTopGas.o2,
        topGasHe: selectedTopGas.he,
        tankSizeCuFt,
        tankRatedPressurePsi,
        startTemperatureF,
        fillTemperatureF: resolvedInput.stageTemperaturesF?.topoff ?? startTemperatureF,
        settledTemperatureF,
        stageTemperaturesF: resolvedInput.stageTemperaturesF,
        stageTemperatureTouched,
        estimatedCost: estimate.totalCost,
        estimatedCostBasis: costPlan.basis,
        steps: effectiveResult.steps.map((step) => ({
          kind: step.kind,
          amountPsi: step.amount,
          gasName: step.kind === "topoff" ? selectedTopGas.name : step.gasName
        }))
      };
      addStandardBlendHistory(historyEntry);
    }

    setCalculatedResult(effectiveResult);
    setCalculatedRealGasResult(correctedResult);
    setCalculatedInputs(fillInputsOf(resolvedInput, selectedTopGas, settings));
    setResultSource(selection.source);
    setResultStartPressurePsi(fromDisplayPressure(resolvedInput.startPressure, settings.pressureUnit));
    setSensitivityDeltaPsi(0);
    setPlanOpen(true);
    setCostOpen(true);
  };

  const applyHistory = (entry: StandardBlendHistoryEntry): void => {
    const { gas, isMissing, isUnsure } = resolveHistoryGas(entry, listedGases);
    setMissingGas(isMissing ? entry.topGasName : null);
    setUnsureGas(isUnsure ? entry.topGasName : null);
    setStandardBlend({
      startO2: entry.startO2,
      startHe: entry.startHe,
      startPressure: toDisplayPressure(entry.startPressurePsi, settings.pressureUnit),
      targetO2: entry.targetO2,
      targetHe: entry.targetHe,
      targetPressure: toDisplayPressure(entry.targetPressurePsi, settings.pressureUnit),
      tankSizeCuFt: entry.tankSizeCuFt,
      tankRatedPressurePsi: entry.tankRatedPressurePsi,
      startTemperatureF: entry.startTemperatureF ?? standardBlend.startTemperatureF,
      fillTemperatureF: entry.fillTemperatureF ?? standardBlend.fillTemperatureF,
      settledTemperatureF: entry.settledTemperatureF ?? standardBlend.settledTemperatureF,
      stageTemperaturesF: entry.stageTemperaturesF,
      stageTemperatureTouched: resolveHistoryStageTemperatureTouched(entry),
      topGasId: gas?.id ?? entry.topGasId,
      keptGas: gas
    });
    setCalculatedResult(null);
    setCalculatedRealGasResult(null);
    setResultSource("ideal");
    setSensitivityDeltaPsi(0);
    setPlanOpen(false);
  };

  const sensitivityAnalysis = useMemo(() => {
    if (!selectedTopGas || !result || !result.success || resultSource !== "ideal" || !baseVolumes) {
      return null;
    }

    const computeBlend = (deltaPsi: number): BlendResult | null => {
      if (Math.abs(deltaPsi) <= 1e-6) {
        return result;
      }

      const adjustedStartPsi = clampPressure(startPressurePsi + deltaPsi);
      const candidate: StandardBlendInput = {
        ...resolvedFields,
        startPressure: toDisplayPressure(adjustedStartPsi, settings.pressureUnit)
      };
      return calculateStandardBlend({ pressureUnit: settings.pressureUnit }, candidate, selectedTopGas);
    };

    const currentBlend = computeBlend(clampedSensitivityDeltaPsi);
    const adjustedStartPsi = clampPressure(startPressurePsi + clampedSensitivityDeltaPsi);
    const adjustedStartDisplay = toDisplayPressure(adjustedStartPsi, settings.pressureUnit);

    if (!currentBlend || !currentBlend.success) {
      return {
        available: false as const,
        deltaPsi: clampedSensitivityDeltaPsi,
        adjustedStartPsi,
        adjustedStartDisplay,
        error: currentBlend?.errors[0] ?? "Unable to evaluate sensitivity."
      };
    }

    if (currentBlend.steps.some((step) => step.kind === "bleed")) {
      return {
        available: false as const,
        deltaPsi: clampedSensitivityDeltaPsi,
        adjustedStartPsi,
        adjustedStartDisplay,
        error: "Blend requires bleed at this starting pressure."
      };
    }

    const currentVolumes = summarizeBlendVolumes(currentBlend);

    const differenceFromBase = {
      helium: currentVolumes.helium - baseVolumes.helium,
      oxygen: currentVolumes.oxygen - baseVolumes.oxygen,
      topoff: currentVolumes.topoff - baseVolumes.topoff
    };

    const computePerStep = (direction: 1 | -1) => {
      const targetDeltaPsi = clampedSensitivityDeltaPsi + direction * SENSITIVITY_METRIC_STEP_PSI;
      if (
        targetDeltaPsi < -negativeSensitivityLimitPsi ||
        targetDeltaPsi > SENSITIVITY_RANGE_PSI
      ) {
        return null;
      }

      const blend = computeBlend(targetDeltaPsi);
      if (!blend || !blend.success || blend.steps.some((step) => step.kind === "bleed")) {
        return null;
      }
      const volumes = summarizeBlendVolumes(blend);
      return {
        deltaPsi: targetDeltaPsi,
        difference: {
          helium: volumes.helium - currentVolumes.helium,
          oxygen: volumes.oxygen - currentVolumes.oxygen,
          topoff: volumes.topoff - currentVolumes.topoff
        }
      };
    };

    return {
      available: true as const,
      deltaPsi: clampedSensitivityDeltaPsi,
      adjustedStartPsi,
      adjustedStartDisplay,
      differenceFromBase,
      currentVolumes,
      perPlus: computePerStep(1),
      perMinus: computePerStep(-1),
      warnings: currentBlend.warnings
    };
  }, [
    baseVolumes,
    clampedSensitivityDeltaPsi,
    negativeSensitivityLimitPsi,
    resolvedFields,
    result,
    resultSource,
    selectedTopGas,
    settings.pressureUnit,
    startPressurePsi
  ]);

  const requiredStart = useMemo(() => {
    if (!result || !result.success || resultSource !== "ideal" || !selectedTopGas) {
      return null;
    }
    return solveRequiredStartPressure(
      { pressureUnit: settings.pressureUnit },
      resolvedFields,
      selectedTopGas
    );
  }, [resolvedFields, result, resultSource, selectedTopGas, settings.pressureUnit]);

  const noHeliumTarget = useMemo(() => {
    if (!result || !result.success || resultSource !== "ideal" || !selectedTopGas) {
      return null;
    }
    return solveMaxTargetWithoutHelium(
      { pressureUnit: settings.pressureUnit },
      resolvedFields,
      selectedTopGas
    );
  }, [resolvedFields, result, resultSource, selectedTopGas, settings.pressureUnit]);

  const sliderMinDisplay = toDisplayPressure(-negativeSensitivityLimitPsi, settings.pressureUnit);
  const sliderMaxDisplay = toDisplayPressure(SENSITIVITY_RANGE_PSI, settings.pressureUnit);
  const sliderValueDisplay = toDisplayPressure(clampedSensitivityDeltaPsi, settings.pressureUnit);
  const sliderStepDisplay = Math.max(
    Math.abs(toDisplayPressure(SENSITIVITY_STEP_PSI, settings.pressureUnit)),
    settings.pressureUnit === "psi" ? 5 : 0.25
  );
  const showBaseBlendPlan = settings.gasModel !== "gerg2008" || realGasResult?.success !== true;
  const realGasStopDisplay = resolveRealGasStopDisplay(
    result?.success ? result.steps : undefined,
    realGasResult,
    selectedTopGas
  );

  const realGasBleed = realGasResult?.bleed;

  const trainingMath = useMemo(() => {
    if (!trainingModeEnabled || !result?.success || !selectedTopGas || !baseVolumes) {
      return null;
    }

    const effectiveStartPressurePsi = result.bleedPressure ?? startPressurePsi;
    const targetPressurePsi = fromDisplayPressure(resolvedFields.targetPressure, settings.pressureUnit);
    const startO2Fraction = toFraction(standardBlend.startO2, 21);
    const startHeFraction = toFraction(standardBlend.startHe, 0);
    const startN2Fraction = Math.max(0, 1 - startO2Fraction - startHeFraction);
    const targetO2Fraction = toFraction(standardBlend.targetO2, 32);
    const targetHeFraction = toFraction(standardBlend.targetHe, 0);
    const targetN2Fraction = Math.max(0, 1 - targetO2Fraction - targetHeFraction);
    const topO2Fraction = selectedTopGas.o2 / 100;
    const topHeFraction = selectedTopGas.he / 100;
    const topN2Fraction = Math.max(0, 1 - topO2Fraction - topHeFraction);

    const startO2Psi = effectiveStartPressurePsi * startO2Fraction;
    const startHePsi = effectiveStartPressurePsi * startHeFraction;
    const startN2Psi = effectiveStartPressurePsi * startN2Fraction;
    const targetO2Psi = targetPressurePsi * targetO2Fraction;
    const targetHePsi = targetPressurePsi * targetHeFraction;
    const targetN2Psi = targetPressurePsi * targetN2Fraction;
    const deltaO2Psi = targetO2Psi - startO2Psi;
    const deltaHePsi = targetHePsi - startHePsi;
    const deltaN2Psi = targetN2Psi - startN2Psi;
    const commonHandMethod =
      resultSource === "ideal" &&
      topHeFraction <= 0.000001 &&
      1 - topO2Fraction > 0.000001;
    const handHeliumAddPsi = commonHandMethod ? clampPressure(deltaHePsi) : 0;
    const pressureLeftAfterHeliumPsi = commonHandMethod
      ? clampPressure(targetPressurePsi - effectiveStartPressurePsi - handHeliumAddPsi)
      : 0;
    const rawHandOxygenAddPsi = commonHandMethod
      ? (
          targetO2Psi * 100 -
          startO2Psi * 100 -
          selectedTopGas.o2 * pressureLeftAfterHeliumPsi
        ) / (100 - selectedTopGas.o2)
      : 0;
    const handOxygenAddPsi = clampPressure(rawHandOxygenAddPsi);
    const handTopoffPsi = commonHandMethod
      ? clampPressure(targetPressurePsi - effectiveStartPressurePsi - handHeliumAddPsi - handOxygenAddPsi)
      : 0;
    const effectiveStartPressureDisplay = toDisplayPressure(effectiveStartPressurePsi, settings.pressureUnit);
    const targetPressureDisplay = toDisplayPressure(targetPressurePsi, settings.pressureUnit);
    const pressureLeftAfterHeliumDisplay = toDisplayPressure(pressureLeftAfterHeliumPsi, settings.pressureUnit);
    const startO2PointsDisplay = effectiveStartPressureDisplay * (standardBlend.startO2 ?? 21);
    const startHePointsDisplay = effectiveStartPressureDisplay * (standardBlend.startHe ?? 0);
    const targetO2PointsDisplay = targetPressureDisplay * (standardBlend.targetO2 ?? 32);
    const targetHePointsDisplay = targetPressureDisplay * (standardBlend.targetHe ?? 0);

    return {
      realGasPrimary: resultSource === "realGas",
      commonHandMethod,
      effectiveStartPressurePsi,
      targetPressurePsi,
      startO2Fraction,
      startHeFraction,
      startN2Fraction,
      targetO2Fraction,
      targetHeFraction,
      targetN2Fraction,
      topO2Fraction,
      topHeFraction,
      topN2Fraction,
      startO2Psi,
      startHePsi,
      startN2Psi,
      targetO2Psi,
      targetHePsi,
      targetN2Psi,
      deltaO2Psi,
      deltaHePsi,
      deltaN2Psi,
      handHeliumAddPsi,
      pressureLeftAfterHeliumPsi,
      pressureLeftAfterHeliumDisplay,
      handOxygenAddPsi,
      handTopoffPsi,
      startO2PointsDisplay,
      startHePointsDisplay,
      targetO2PointsDisplay,
      targetHePointsDisplay
    };
  }, [
    baseVolumes,
    resolvedFields.targetPressure,
    result,
    resultSource,
    selectedTopGas,
    settings.pressureUnit,
    standardBlend.startHe,
    standardBlend.startO2,
    standardBlend.targetHe,
    standardBlend.targetO2,
    startPressurePsi,
    trainingModeEnabled
  ]);

  return (
    <>
      <AccordionItem title="Start Tank" defaultOpen={true}>
        <NumberRow label="Start tank">
          <NumberInput
            label="Oxygen"
            unit="%"
            value={standardBlend.startO2}
            onChange={(val) => updateField("startO2", val)}
            onBlur={() => updateField("startO2", clampPercent(standardBlend.startO2 ?? 0))}
          />
          <NumberInput
            label="Helium"
            unit="%"
            value={standardBlend.startHe}
            onChange={(val) => updateField("startHe", val)}
            onBlur={() => updateField("startHe", clampPercent(standardBlend.startHe ?? 0))}
          />
          <NumberInput
            label="Pressure"
            unit={settings.pressureUnit.toUpperCase()}
            value={standardBlend.startPressure}
            onChange={(val) => updateField("startPressure", val)}
            onBlur={() => updateField("startPressure", clampPressure(standardBlend.startPressure ?? 0))}
          />
        </NumberRow>
      </AccordionItem>

      <AccordionItem title="Target Blend" defaultOpen={true}>
        <NumberRow label="Target blend">
          <NumberInput
            label="Oxygen"
            unit="%"
            value={standardBlend.targetO2}
            onChange={(val) => updateField("targetO2", val)}
            onBlur={() => updateField("targetO2", clampPercent(standardBlend.targetO2 ?? 0))}
          />
          <NumberInput
            label="Helium"
            unit="%"
            value={standardBlend.targetHe}
            onChange={(val) => updateField("targetHe", val)}
            onBlur={() => updateField("targetHe", clampPercent(standardBlend.targetHe ?? 0))}
          />
          <NumberInput
            label="Pressure"
            unit={settings.pressureUnit.toUpperCase()}
            value={standardBlend.targetPressure}
            onChange={(val) => updateField("targetPressure", val)}
            onBlur={() => updateField("targetPressure", clampPressure(standardBlend.targetPressure ?? 0))}
          />
        </NumberRow>
      </AccordionItem>

      <AccordionItem title="Top-Off Gas" defaultOpen={true}>
        <SelectField
          label="Select Gas"
          value={selectedTopGas?.id ?? ""}
          options={topOffOptions.map((option) => ({ value: option.id, label: formatGasOptionLabel(option) }))}
          onChange={(value) => {
            setMissingGas(null);
            setUnsureGas(null);
            updateField("topGasId", value);
          }}
          hint={isGasKept(standardBlend) ? KEPT_GAS_HINT : "What gas is being used other than oxygen and helium?"}
        />
        {missingGas !== null && selectedTopGas && (
          <Notice tone="caution" title="Check the top-off gas">
            {`The blend you opened used ${missingGas}, which is not in your gas list. ${selectedTopGas.name} is selected instead.`}
          </Notice>
        )}
        {unsureGas !== null && selectedTopGas && (
          <Notice tone="caution" title="Check the top-off gas">
            {`This older blend was saved without the mix of ${unsureGas}. ${formatGasOptionLabel(selectedTopGas)} is in your gas list now. Check that it is the mix you used.`}
          </Notice>
        )}
        <Button variant="primary" size="large" block onClick={onCalculate}>
          Calculate
        </Button>
      </AccordionItem>

      {calculatedResult && !isPlanCurrent && (
        <Notice tone="caution" title="Calculate again" announce>
          The inputs changed, so the last blend plan no longer applies.
        </Notice>
      )}

      {result && (
        <AccordionItem title="Blend Plan" isOpen={planOpen} onToggle={() => setPlanOpen(!planOpen)}>
          {!result.success && result.errors.length > 0 && (
            <Notice tone="error" announce>{result.errors[0]}</Notice>
          )}
          {result.success && result.steps.length === 0 && (
            <div className="table-note">No gas additions required.</div>
          )}
          {tankPicture && <TankPicture {...tankPicture} pressureUnit={settings.pressureUnit} />}
          {showBaseBlendPlan && blendPlanItems && <ol className="result-list">{blendPlanItems}</ol>}
          {result.warnings.map((warning) => (
            <Notice key={warning} tone="caution">
              {warning}
            </Notice>
          ))}
          {result.success && result.steps.length > 0 && (
            <div className="table-note">Analyze the tank after the fill, then record the reading in Blend History below.</div>
          )}
          {trainingMath && baseVolumes && (
            <TrainingMathPanel
              title="Standard Blend Hand Math"
              note="This mirrors the worksheet method taught for partial-pressure fills. Always analyze the finished gas with calibrated oxygen and helium analyzers."
            >
              {result.bleedPressure !== undefined && (
                <p>
                  The original start pressure was {formatPressure(startPressurePsi, settings.pressureUnit)}. The worksheet starts after the bleed-down, at {formatPressure(trainingMath.effectiveStartPressurePsi, settings.pressureUnit)}.
                  {resultSource === "ideal" && realGasBleed && " This is the ideal bleed-down. To fill the tank, drain to the corrected pressure under GERG-2008 Corrected Stops."}
                </p>
              )}
              {trainingMath.realGasPrimary ? (
                <div className="training-math-note">
                  This result is a GERG-2008 correction case. The hand-fill partial-pressure worksheet has no normal pressure add to show; GERG-2008 estimates corrected stop pressures from absolute pressure, temperature, cylinder volume, component moles, and mixture compressibility.
                </div>
              ) : trainingMath.commonHandMethod ? (
                <>
                  <div className="formula-sheet" aria-label="Standard blend visual formula worksheet">
                    <div className="formula-step">
                      <span className="formula-step-label">Step 1</span>
                      <div className="formula-equation">
                        <span>He Fill P</span>
                        <span>=</span>
                        <span className="formula-fraction">
                          <span>{formatNumber(trainingMath.targetHePointsDisplay, 0)} - {formatNumber(trainingMath.startHePointsDisplay, 0)}</span>
                          <span>100</span>
                        </span>
                        <span>=</span>
                        <strong>{formatPressure(trainingMath.handHeliumAddPsi, settings.pressureUnit)}</strong>
                      </div>
                    </div>
                    <div className="formula-step">
                      <span className="formula-step-label">Step 2</span>
                      <div className="formula-equation">
                        <span>O2 Fill P</span>
                        <span>=</span>
                        <span className="formula-fraction">
                          <span>{formatNumber(trainingMath.targetO2PointsDisplay, 0)} - {formatNumber(trainingMath.startO2PointsDisplay, 0)} - ({formatNumber(selectedTopGas.o2, 1)} x {formatNumber(trainingMath.pressureLeftAfterHeliumDisplay, 1)})</span>
                          <span>{formatNumber(100 - selectedTopGas.o2, 1)}</span>
                        </span>
                        <span>=</span>
                        <strong>{formatPressure(trainingMath.handOxygenAddPsi, settings.pressureUnit)}</strong>
                      </div>
                    </div>
                    <div className="formula-step">
                      <span className="formula-step-label">Step 3</span>
                      <div className="formula-equation">
                        <span>Top-off</span>
                        <span>=</span>
                        <span>Final P - Start P - He P - O2 P</span>
                        <span>=</span>
                        <strong>{formatPressure(trainingMath.handTopoffPsi, settings.pressureUnit)}</strong>
                      </div>
                    </div>
                  </div>
                  <div className="training-math-grid training-math-grid-support">
                    <div>
                      <h4>Slate setup</h4>
                      <ul>
                        <li>Use pressure-percent points: mix percent x pressure.</li>
                        <li>Start O2 points = {formatNumber((standardBlend.startO2 ?? 21), 1)} x {formatPressure(trainingMath.effectiveStartPressurePsi, settings.pressureUnit)} = {formatNumber(trainingMath.startO2PointsDisplay, 0)}</li>
                        <li>Target O2 points = {formatNumber((standardBlend.targetO2 ?? 32), 1)} x {formatPressure(trainingMath.targetPressurePsi, settings.pressureUnit)} = {formatNumber(trainingMath.targetO2PointsDisplay, 0)}</li>
                        <li>Start He points = {formatNumber((standardBlend.startHe ?? 0), 1)} x {formatPressure(trainingMath.effectiveStartPressurePsi, settings.pressureUnit)} = {formatNumber(trainingMath.startHePointsDisplay, 0)}</li>
                        <li>Target He points = {formatNumber((standardBlend.targetHe ?? 0), 1)} x {formatPressure(trainingMath.targetPressurePsi, settings.pressureUnit)} = {formatNumber(trainingMath.targetHePointsDisplay, 0)}</li>
                      </ul>
                    </div>
                    <div>
                      <h4>Formula reference</h4>
                      <ul>
                        <li>Reference shortcut: PO2 = ((FO2 want - FO2 top) / N2 top) x P(fill).</li>
                        <li>FO2 want = target O2 = {formatNumber((standardBlend.targetO2 ?? 32), 1)}%; FO2 top = top-off O2 = {formatNumber(selectedTopGas.o2, 1)}%.</li>
                        <li>N2 top = 100 - top-off O2 = 100 - {formatNumber(selectedTopGas.o2, 1)} = {formatNumber(trainingMath.topN2Fraction * 100, 1)}%.</li>
                        <li>Top-off O2 credit = FO2 top x pressure left = {formatNumber(selectedTopGas.o2, 1)} x {formatNumber(trainingMath.pressureLeftAfterHeliumDisplay, 1)} = {formatNumber(selectedTopGas.o2 * trainingMath.pressureLeftAfterHeliumDisplay, 0)} pressure-percent points.</li>
                      </ul>
                    </div>
                    <div>
                      <h4>Fill worksheet</h4>
                      <ul>
                        <li>Helium first = (target He points - start He points) / 100 = ({formatNumber(trainingMath.targetHePointsDisplay, 0)} - {formatNumber(trainingMath.startHePointsDisplay, 0)}) / 100 = {formatPressure(trainingMath.handHeliumAddPsi, settings.pressureUnit)}</li>
                        <li>Pressure left after He = final - start - He = {formatPressure(trainingMath.targetPressurePsi, settings.pressureUnit)} - {formatPressure(trainingMath.effectiveStartPressurePsi, settings.pressureUnit)} - {formatPressure(trainingMath.handHeliumAddPsi, settings.pressureUnit)} = {formatPressure(trainingMath.pressureLeftAfterHeliumPsi, settings.pressureUnit)}</li>
                        <li>Oxygen add = (target O2 points - start O2 points - top gas O2% x pressure left) / (100 - top gas O2%)</li>
                        <li>Oxygen add = ({formatNumber(trainingMath.targetO2PointsDisplay, 0)} - {formatNumber(trainingMath.startO2PointsDisplay, 0)} - {formatNumber(selectedTopGas.o2, 1)} x {formatNumber(trainingMath.pressureLeftAfterHeliumDisplay, 1)}) / ({formatNumber(100 - selectedTopGas.o2, 1)}) = {formatPressure(trainingMath.handOxygenAddPsi, settings.pressureUnit)}</li>
                        <li>Top-off = final - start - He - O2 = {formatPressure(trainingMath.targetPressurePsi, settings.pressureUnit)} - {formatPressure(trainingMath.effectiveStartPressurePsi, settings.pressureUnit)} - {formatPressure(trainingMath.handHeliumAddPsi, settings.pressureUnit)} - {formatPressure(trainingMath.handOxygenAddPsi, settings.pressureUnit)} = {formatPressure(trainingMath.handTopoffPsi, settings.pressureUnit)}</li>
                      </ul>
                    </div>
                  </div>
                </>
              ) : (
                <div className="training-math-grid training-math-grid-support">
                  <div>
                    <h4>Gas-balance worksheet</h4>
                    <ul>
                      <li>This top-off gas is not the common helium, oxygen, then air/nitrox-bank hand-fill case, so balance the gas that only comes from the top-off.</li>
                      {trainingMath.topN2Fraction > 0.000001 ? (
                        <li>Top-off = N2 needed / top-off N2 = {formatPressure(trainingMath.deltaN2Psi, settings.pressureUnit)} / {formatNumber(trainingMath.topN2Fraction, 3)} = {formatPressure(baseVolumes.topoff, settings.pressureUnit)}</li>
                      ) : (
                        <li>Selected top-off gas has no N2, so O2 and He additions carry the fill directly.</li>
                      )}
                      <li>Helium add = He needed - top-off He = {formatPressure(trainingMath.deltaHePsi, settings.pressureUnit)} - ({formatPressure(baseVolumes.topoff, settings.pressureUnit)} x {formatNumber(trainingMath.topHeFraction, 3)}) = {formatPressure(baseVolumes.helium, settings.pressureUnit)}</li>
                      <li>Oxygen add = O2 needed - top-off O2 = {formatPressure(trainingMath.deltaO2Psi, settings.pressureUnit)} - ({formatPressure(baseVolumes.topoff, settings.pressureUnit)} x {formatNumber(trainingMath.topO2Fraction, 3)}) = {formatPressure(baseVolumes.oxygen, settings.pressureUnit)}</li>
                    </ul>
                  </div>
                  <div>
                    <h4>Pressure check</h4>
                    <ul>
                      <li>Start + He + O2 + top-off = {formatPressure(trainingMath.effectiveStartPressurePsi, settings.pressureUnit)} + {formatPressure(baseVolumes.helium, settings.pressureUnit)} + {formatPressure(baseVolumes.oxygen, settings.pressureUnit)} + {formatPressure(baseVolumes.topoff, settings.pressureUnit)} = {formatPressure(trainingMath.targetPressurePsi, settings.pressureUnit)}</li>
                    </ul>
                  </div>
                </div>
              )}
              {settings.gasModel === "gerg2008" && (
                <div className="training-math-note">
                  GERG-2008 mode keeps this ideal partial-pressure plan as the working fill order, then estimates corrected stop pressures from absolute pressure, measured stage temperatures, cylinder volume, component moles, and mixture compressibility. The detailed GERG solver stays high level here by design.
                </div>
              )}
            </TrainingMathPanel>
          )}
          {settings.gasModel === "gerg2008" && realGasResult && (
            <div className="cost-breakdown">
              <div className="section-title">GERG-2008 Corrected Stops</div>
              <div className="real-gas-temperature-grid">
                <NumberInput
                  label="Initial Temp"
                  unit={temperatureLabel}
                  signed
                  value={clearableTemperatures.display("startTemperatureF", toDisplayTemperatureInput(startTemperatureF, settings.temperatureUnit))}
                  onBlur={() => clearableTemperatures.endEdit("startTemperatureF", (saved) => saveTemperatureField("startTemperatureF", saved))}
                  onChange={(val) => updateTemperatureField("startTemperatureF", val)}
                  selectOnEnter
                />
                <NumberInput
                  label="Settled Temp"
                  unit={temperatureLabel}
                  signed
                  value={clearableTemperatures.display("settledTemperatureF", toDisplayTemperatureInput(settledTemperatureF, settings.temperatureUnit))}
                  onBlur={() => clearableTemperatures.endEdit("settledTemperatureF", (saved) => saveTemperatureField("settledTemperatureF", saved))}
                  onChange={(val) => updateTemperatureField("settledTemperatureF", val)}
                  selectOnEnter
                />
              </div>
              <div className="table-note">
                Stage temps default to the initial temperature. Enter a measured cylinder temperature on a stop row to update that stop and any following unedited stops.
              </div>
              {!realGasResult.success && realGasResult.errors.map((error) => (
                <Notice key={error} tone="caution">
                  {error}
                </Notice>
              ))}
              {realGasResult.success && realGasResult.steps.length === 0 && !realGasBleed && (
                <div className="table-note">No corrected gas additions required.</div>
              )}
              {(realGasBleed || realGasStopDisplay.rows.length > 0) && (
                <>
                  <ol className="result-list">
                    {realGasBleed && (
                      <li className="real-gas-step bleed-step">
                        <div className="real-gas-step-main">
                          <span>
                            1. BLEED tank down to{" "}
                            <strong>{formatPressure(realGasBleed.stopPressurePsi, settings.pressureUnit, 1)}</strong>
                          </span>
                        </div>
                        <div className="real-gas-step-detail">
                          {formatSignedPressure(realGasBleed.pressureChangePsi, settings.pressureUnit, 1)} at Initial Temp, Z {formatNumber(realGasBleed.z, 4)}
                        </div>
                      </li>
                    )}
                    {realGasStopDisplay.rows.map((row, index) => {
                      const step = row.correctedStep;
                      const descriptor = row.kind === "topoff" ? "Top-off with" : "Add";
                      return (
                        <li className="real-gas-step" key={`${row.kind}-${row.gasName}`}>
                          <div className="real-gas-step-main">
                            <span>
                              {index + (realGasBleed ? 2 : 1)}. {descriptor} {row.gasName}:{" "}
                              <strong>
                                {step
                                  ? formatPressure(step.stopPressurePsi, settings.pressureUnit, 1)
                                  : "needs valid temp"}
                              </strong>
                            </span>
                            <div className="stage-temperature-field">
                              <NumberInput
                                label={`${stepLabel(row.kind)} Temp`}
                                unit={temperatureLabel}
                                signed
                                value={stageTemperatureDisplay(row.kind)}
                                onChange={(val) => updateStageTemperatureField(row.kind, val)}
                                selectOnEnter
                              />
                            </div>
                          </div>
                          <div className="real-gas-step-detail">
                            {step
                              ? `${formatSignedPressure(step.pressureChangePsi, settings.pressureUnit, 1)}, Z ${formatNumber(step.z, 4)}`
                              : "Corrected stop hidden until this stage temperature is back in range."}
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                  {realGasStopDisplay.footer === "summary" && (
                    <div className="table-note">
                      {realGasBleed ? "After the bleed" : "Initial reference"}: {formatPressure(realGasResult.startHotPressurePsi, settings.pressureUnit, 1)}
                      {realGasResult.startZ !== undefined && <> (Z {formatNumber(realGasResult.startZ, 4)})</>}. Final stage stop: {formatPressure(realGasResult.finalHotPressurePsi, settings.pressureUnit, 1)} for settled target {formatPressure(realGasResult.targetSettledPressurePsi, settings.pressureUnit, 1)}.
                    </div>
                  )}
                  {realGasStopDisplay.footer === "stageTemperature" && (
                    <div className="table-note">
                      Correct the temperature input to restore corrected stop pressures.
                    </div>
                  )}
                </>
              )}
              {realGasResult.warnings.map((warning) => (
                <Notice key={warning} tone="caution">
                  {warning}
                </Notice>
              ))}
            </div>
          )}
        </AccordionItem>
      )}

      <AccordionItem title="Cost Calculation" isOpen={costOpen} onToggle={() => setCostOpen((open) => !open)}>
        <TankContextFields
          pressureUnit={settings.pressureUnit}
          tankSizeCuFt={standardBlend.tankSizeCuFt}
          tankRatedPressurePsi={standardBlend.tankRatedPressurePsi}
          defaultTankSizeCuFt={settings.defaultTankSizeCuFt}
          defaultTankRatedPressurePsi={settings.tankRatedPressure}
          onChange={(patch) => setStandardBlend({ ...standardBlend, ...patch })}
        />
        <div className="cost-breakdown">
          <div className="section-title">Fill Cost</div>
          {fillCost && fillCost.lines.length > 0 ? (
            <>
              <div className="grid two">
                {fillCost.lines.map((line) => (
                  <div key={line.label} className="cost-line">
                    <span>{line.label}:</span>
                    <span>{formatGasCostDetail(line.volumeCuFt, line.volumeLiters, line.unitPrice, line.cost)}</span>
                  </div>
                ))}
              </div>
              {fillCostPlan && fillCostPlan.basis !== "ideal" && (
                <div className="table-note">{formatFillCostBasis(fillCostPlan.basis, settings.temperatureUnit)}</div>
              )}
              <div className="cost-total">
                <strong>Total: {"$"}{fillCost.totalCost.toFixed(2)}</strong>
              </div>
            </>
          ) : (
            <div className="table-note">Calculate a successful blend with gas additions to see the estimated fill cost.</div>
          )}
        </div>
      </AccordionItem>

      <AccordionItem title={`Blend History (${standardBlendHistory.length})`} defaultOpen={false}>
        {standardBlendHistory.length === 0 && (
          <div className="table-note">No saved blends yet.</div>
        )}
        {standardBlendHistory.length > 0 && (
          <>
            <div className="history-list">
              {standardBlendHistory.map((entry) => (
                <div key={entry.id} className="history-item">
                  <div className="history-title">
                    {formatPercentage(entry.targetO2)} O2 / {formatPercentage(entry.targetHe)} He @{" "}
                    {formatPressure(entry.targetPressurePsi, settings.pressureUnit)}
                  </div>
                  <div className="table-note">
                    {new Date(entry.createdAt).toLocaleString()} • Top-Off {entry.topGasName}
                  </div>
                  <div className="table-note">
                    Start {formatPercentage(entry.startO2)} O2 / {formatPercentage(entry.startHe)} He @{" "}
                    {formatPressure(entry.startPressurePsi, settings.pressureUnit)}
                  </div>
                  {entry.estimatedCost !== undefined && (
                    <div className="table-note">
                      Estimated Cost: {"$"}{entry.estimatedCost.toFixed(2)}
                      {entry.estimatedCostBasis === "gerg2008" && " (GERG-2008)"}
                    </div>
                  )}
                  <div className="table-note">
                    Steps: {entry.steps
                      .map((step) => {
                        const signedAmount = step.kind === "bleed" ? -step.amountPsi : step.amountPsi;
                        return `${step.kind} ${formatSignedPressure(signedAmount, settings.pressureUnit)}`;
                      })
                      .join(", ")}
                  </div>
                  <AnalyzedMix
                    analysis={entry.analysis}
                    settings={settings}
                    onChange={(analysis) => setStandardBlendAnalysis(entry.id, analysis)}
                  />
                  <div className="reverse-actions">
                    <Button onClick={() => applyHistory(entry)}>
                      Recreate
                    </Button>
                    <Button variant="destructive" icon={<DeleteIcon />} onClick={() => setPendingRemoval(entry)}>
                      Remove
                    </Button>
                  </div>
                </div>
              ))}
            </div>
            <ConfirmDialog
              open={pendingRemoval !== null}
              title={pendingRemoval === "all" ? "Clear the blend history?" : "Remove this blend?"}
              body={pendingRemoval === "all"
                ? "Every saved blend is deleted from this device. This can't be undone."
                : "The saved blend is deleted from this device. This can't be undone."}
              confirmLabel={pendingRemoval === "all" ? "Clear history" : "Remove blend"}
              confirmTone="irreversible"
              confirmIcon={<DeleteIcon />}
              onCancel={() => setPendingRemoval(null)}
              onConfirm={() => {
                if (pendingRemoval === "all") clearStandardBlendHistory();
                else if (pendingRemoval) removeStandardBlendHistory(pendingRemoval.id);
                setPendingRemoval(null);
              }}
            />
            <div className="history-actions">
              <Button variant="destructive" icon={<DeleteIcon />} onClick={() => setPendingRemoval("all")}>
                Clear History
              </Button>
            </div>
          </>
        )}
      </AccordionItem>

      {result?.success && sensitivityAnalysis && (
        <AccordionItem title="Fill Sensitivity" defaultOpen={false}>
          <Slider
            label={`Adjust Start Pressure (${settings.pressureUnit.toUpperCase()})`}
            min={sliderMinDisplay}
            max={sliderMaxDisplay}
            step={sliderStepDisplay}
            value={sliderValueDisplay}
            display={formatSignedPressure(sensitivityAnalysis.deltaPsi, settings.pressureUnit)}
            onChange={(nextDisplay) => {
              const nextPsi = fromDisplayPressure(nextDisplay, settings.pressureUnit);
              const clampedPsi = Math.max(-negativeSensitivityLimitPsi, Math.min(SENSITIVITY_RANGE_PSI, nextPsi));
              setSensitivityDeltaPsi(clampedPsi);
            }}
          />
          <div className="sensitivity-summary">
            <span>Baseline {formatPressure(startPressurePsi, settings.pressureUnit)}</span>
            <span>
              Adjusted {formatPressure(sensitivityAnalysis.adjustedStartPsi, settings.pressureUnit)}
              {` (${formatSignedPressure(sensitivityAnalysis.deltaPsi, settings.pressureUnit)})`}
            </span>
          </div>

          {sensitivityAnalysis.available ? (
            <>
              <div className="grid three">
                <div className="stat">
                  <div className="stat-label">Helium Δ</div>
                  <div className="stat-value">{formatSignedPressure(sensitivityAnalysis.differenceFromBase.helium, settings.pressureUnit)}</div>
                </div>
                <div className="stat">
                  <div className="stat-label">Oxygen Δ</div>
                  <div className="stat-value">{formatSignedPressure(sensitivityAnalysis.differenceFromBase.oxygen, settings.pressureUnit)}</div>
                </div>
                <div className="stat">
                  <div className="stat-label">Top-Off Δ</div>
                  <div className="stat-value">{formatSignedPressure(sensitivityAnalysis.differenceFromBase.topoff, settings.pressureUnit)}</div>
                </div>
              </div>

              <div className="sensitivity-per50">
                <div className="per50-block">
                  <div className="per50-title">+{formatPressure(SENSITIVITY_METRIC_STEP_PSI, "psi")}{settings.pressureUnit === "psi" ? "" : ` (~${formatPressure(SENSITIVITY_METRIC_STEP_PSI, settings.pressureUnit)})`}</div>
                  {sensitivityAnalysis.perPlus ? (
                    <ul>
                      <li>ΔHe {formatSignedPressure(sensitivityAnalysis.perPlus.difference.helium, settings.pressureUnit)}</li>
                      <li>ΔO2 {formatSignedPressure(sensitivityAnalysis.perPlus.difference.oxygen, settings.pressureUnit)}</li>
                      <li>ΔTop {formatSignedPressure(sensitivityAnalysis.perPlus.difference.topoff, settings.pressureUnit)}</li>
                    </ul>
                  ) : (
                    <div className="table-note">Out of range</div>
                  )}
                </div>
                <div className="per50-block">
                  <div className="per50-title">-{formatPressure(SENSITIVITY_METRIC_STEP_PSI, "psi")}{settings.pressureUnit === "psi" ? "" : ` (~${formatPressure(SENSITIVITY_METRIC_STEP_PSI, settings.pressureUnit)})`}</div>
                  {sensitivityAnalysis.perMinus ? (
                    <ul>
                      <li>ΔHe {formatSignedPressure(sensitivityAnalysis.perMinus.difference.helium, settings.pressureUnit)}</li>
                      <li>ΔO2 {formatSignedPressure(sensitivityAnalysis.perMinus.difference.oxygen, settings.pressureUnit)}</li>
                      <li>ΔTop {formatSignedPressure(sensitivityAnalysis.perMinus.difference.topoff, settings.pressureUnit)}</li>
                    </ul>
                  ) : (
                    <div className="table-note">Out of range</div>
                  )}
                </div>
              </div>

              {sensitivityAnalysis.warnings.map((warning) => (
                <Notice key={warning} tone="caution">
                  {warning}
                </Notice>
              ))}
              <div className="table-note">Metrics show changes relative to the baseline plan.</div>
            </>
          ) : (
            <Notice tone="caution">{sensitivityAnalysis.error}</Notice>
          )}
        </AccordionItem>
      )}

      {result?.success && (requiredStart || noHeliumTarget) && (
        <AccordionItem title="Reverse Solvers" defaultOpen={false}>
          <div className="grid two">
            <div className="reverse-block">
              <div className="section-title">Required Start Pressure (no helium)</div>
              {requiredStart?.success ? (
                <>
                  <div className="reverse-value">{formatPressure(requiredStart.startPressurePsi, settings.pressureUnit)}</div>
                  <div className="table-note">
                    Needs {formatSignedPressure(requiredStart.startPressurePsi - startPressurePsi, settings.pressureUnit)} relative to current start.
                  </div>
                </>
              ) : (
                <Notice tone="caution">
                  {requiredStart?.errors[0] ?? "Target cannot be met without helium addition."}
                </Notice>
              )}
            </div>
            <div className="reverse-block">
              <div className="section-title">Max Target Without Helium</div>
              {noHeliumTarget?.success ? (
                <>
                  <div className="reverse-value">
                    {formatPercentage(resolvedFields.targetO2)} O2 / {formatPercentage(noHeliumTarget.targetHe)} He
                  </div>
                  <div className="reverse-actions">
                    <Button
                      onClick={() => updateField("targetHe", Number(noHeliumTarget.targetHe.toFixed(1)))}
                    >
                      Apply He%
                    </Button>
                  </div>
                  <div className="table-note">O2 held at current target; remaining volume is N2.</div>
                  {noHeliumTarget.blend?.bleedPressure !== undefined && (
                    <div className="table-note">
                      Bleed to {formatPressure(noHeliumTarget.blend.bleedPressure, settings.pressureUnit)} first.
                    </div>
                  )}
                </>
              ) : (
                <Notice tone="caution">
                  {noHeliumTarget?.errors[0] ?? "Unable to determine a helium-free target."}
                </Notice>
              )}
            </div>
          </div>
        </AccordionItem>
      )}
    </>
  );
};

export default StandardBlendTab;
