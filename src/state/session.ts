import { create, type StoreApi } from "zustand";
import { persist } from "zustand/middleware";
import { sharedStorage } from "./sharedStorage";
import type { FillCostBasis, GasSelection, MultiGasFillOrderMode } from "../utils/calculations";

export type StandardBlendStageKind = "helium" | "oxygen" | "topoff";
export type StandardBlendStageTemperaturesF = Partial<Record<StandardBlendStageKind, number>>;
export type StandardBlendStageTemperatureTouched = Partial<Record<StandardBlendStageKind, boolean>>;

export type StandardBlendInput = {
  startO2?: number;
  startHe?: number;
  startPressure?: number;
  targetO2?: number;
  targetHe?: number;
  targetPressure?: number;
  tankSizeCuFt?: number;
  tankRatedPressurePsi?: number;
  startTemperatureF?: number;
  fillTemperatureF?: number;
  settledTemperatureF?: number;
  stageTemperaturesF?: StandardBlendStageTemperaturesF;
  stageTemperatureTouched?: StandardBlendStageTemperatureTouched;
  topGasId: string;
  /** The selected top-off gas as it was, once the gas list no longer has that mix. topGasId then names it. */
  keptGas?: GasSelection;
};

export type GasSourceInput = {
  id: string;
  customO2?: number;
  customHe?: number;
  maxPressure?: number;
  enabled: boolean;
  // GERG-2008 stage temperature while this source is added; undefined inherits the previous stage.
  stageTemperatureF?: number;
};

export type MultiGasInput = {
  gasSources?: GasSourceInput[];
  targetO2?: number;
  targetHe?: number;
  targetPressure?: number;
  startO2?: number;
  startHe?: number;
  startPressure?: number;
  tankSizeCuFt?: number;
  tankRatedPressurePsi?: number;
  startTemperatureF?: number;
  settledTemperatureF?: number;
  // Undefined means "auto" (recommended order).
  fillOrderMode?: MultiGasFillOrderMode;
  selectedAlternativeIndex: number;
};

export type UtilityInputs = {
  modGasO2?: number;
  modMaxPPO2?: number;
  eadO2?: number;
  eadDepth?: number;
  bestMixDepth?: number;
  bestMixPPO2?: number;
  bestMixMaxEND?: number;
  endO2?: number;
  endHe?: number;
  endDepth?: number;
  densityO2?: number;
  densityHe?: number;
  densityDepth?: number;
  tankSizeCuFt?: number;
  tankRatedPressurePsi?: number;
  tankConvertPressurePsi?: number;
  tankConvertCuFt?: number;
  tankConvertLiters?: number;
};

export type TopOffInput = {
  startO2?: number;
  startHe?: number;
  // Unrounded mix from Copy Result to Start Tank; startO2/startHe hold its 2-decimal display copy.
  startMixExact?: { o2: number; he: number };
  startPressure?: number;
  finalPressure?: number;
  tankSizeCuFt?: number;
  tankRatedPressurePsi?: number;
  startTemperatureF?: number;
  startTemperatureTouched?: boolean;
  resultTemperatureF?: number;
  resultTemperatureTouched?: boolean;
  topGasId: string;
  /** The selected top-off gas as it was, once the gas list no longer has that mix. topGasId then names it. */
  keptGas?: GasSelection;
};

/** The mix measured in the tank after the fill. */
export type BlendAnalysis = {
  o2: number;
  /** Absent when helium was not measured. */
  he?: number;
};

export type StandardBlendHistoryEntry = {
  id: string;
  createdAt: string;
  startPressurePsi: number;
  targetPressurePsi: number;
  startO2: number;
  startHe: number;
  targetO2: number;
  targetHe: number;
  topGasId: string;
  topGasName: string;
  /** The gas's mix. Absent from older entries. */
  topGasO2?: number;
  topGasHe?: number;
  tankSizeCuFt?: number;
  tankRatedPressurePsi?: number;
  startTemperatureF?: number;
  fillTemperatureF?: number;
  settledTemperatureF?: number;
  stageTemperaturesF?: StandardBlendStageTemperaturesF;
  stageTemperatureTouched?: StandardBlendStageTemperatureTouched;
  estimatedCost?: number;
  estimatedCostBasis?: FillCostBasis;
  steps: {
    kind: "bleed" | "helium" | "oxygen" | "topoff";
    amountPsi: number;
    gasName: string;
  }[];
  /** The one part of an entry that can change after it is made. */
  analysis?: BlendAnalysis;
};

export type SessionState = {
  standardBlend: StandardBlendInput;
  standardBlendHistory: StandardBlendHistoryEntry[];
  multiGas: MultiGasInput;
  utilities: UtilityInputs;
  topOff: TopOffInput;
  setStandardBlend: (value: StandardBlendInput) => void;
  addStandardBlendHistory: (value: StandardBlendHistoryEntry) => void;
  /** Undefined removes the analysis. */
  setStandardBlendAnalysis: (id: string, analysis: BlendAnalysis | undefined) => void;
  removeStandardBlendHistory: (id: string) => void;
  clearStandardBlendHistory: () => void;
  setMultiGas: (value: MultiGasInput) => void;
  setUtilities: (value: Partial<UtilityInputs>) => void;
  setTopOff: (value: TopOffInput) => void;
};

/** What clearing leaves, as one list of its own: sync tells it from removing the last entry shown. */
export const CLEARED_HISTORY: StandardBlendHistoryEntry[] = [];

type SessionSetter = StoreApi<SessionState>["setState"];

const defaultValues = {
  standardBlend: {
    startO2: 21,
    startHe: 0,
    startPressure: 0,
    targetO2: 32,
    targetHe: 0,
    targetPressure: 3000,
    startTemperatureF: 70,
    settledTemperatureF: 70,
    topGasId: "air"
  },
  multiGas: {
    gasSources: [
      { id: "air", enabled: true },
      { id: "bank-36", customO2: 36, customHe: 0, enabled: true }
    ],
    targetO2: 32,
    targetHe: 0,
    targetPressure: 3000,
    startO2: 21,
    startHe: 0,
    startPressure: 0,
    startTemperatureF: 70,
    settledTemperatureF: 70,
    fillOrderMode: "auto" as MultiGasFillOrderMode,
    selectedAlternativeIndex: 0
  },
  utilities: {
    modGasO2: 32,
    modMaxPPO2: 1.4,
    eadO2: 32,
    eadDepth: 100,
    bestMixDepth: 100,
    bestMixPPO2: 1.4,
    bestMixMaxEND: 30,
    endO2: 21,
    endHe: 35,
    endDepth: 150,
    densityO2: 21,
    densityHe: 35,
    densityDepth: 150,
    tankConvertPressurePsi: 500,
    tankConvertCuFt: 13.33,
    tankConvertLiters: 377.56
  },
  topOff: {
    startO2: 32,
    startHe: 0,
    startPressure: 500,
    finalPressure: 3000,
    startTemperatureF: 70,
    topGasId: "air"
  }
};

const sessionCreator = (set: SessionSetter): SessionState => ({
  standardBlend: { ...defaultValues.standardBlend },
  standardBlendHistory: [],
  multiGas: { ...defaultValues.multiGas },
  utilities: { ...defaultValues.utilities },
  topOff: { ...defaultValues.topOff },
  setStandardBlend: (value) => set({ standardBlend: value }),
  addStandardBlendHistory: (value) =>
    set((state) => ({
      standardBlendHistory: [value, ...state.standardBlendHistory].slice(0, 30)
    })),
  setStandardBlendAnalysis: (id, analysis) =>
    set((state) => ({
      standardBlendHistory: state.standardBlendHistory.map((entry) => (entry.id === id ? { ...entry, analysis } : entry))
    })),
  removeStandardBlendHistory: (id) =>
    set((state) => ({
      standardBlendHistory: state.standardBlendHistory.filter((entry) => entry.id !== id)
    })),
  clearStandardBlendHistory: () => set({ standardBlendHistory: CLEARED_HISTORY }),
  setMultiGas: (value) => set({ multiGas: value }),
  setUtilities: (value) =>
    set((state) => ({ utilities: { ...state.utilities, ...value } })),
  setTopOff: (value) => set({ topOff: value })
});

const storage = __SYNC__ ? sharedStorage<SessionState>() : undefined;

export const useSessionStore = create<SessionState>()(
  persist(sessionCreator, {
    name: "barefoot-blender-session",
    ...(storage && { storage })
  })
);
storage?.startFrom(useSessionStore.getState());
