import { create, type StoreApi } from "zustand";
import { persist } from "zustand/middleware";
import { sanitizeGasName } from "../utils/gasNames";
import { sharedStorage } from "./sharedStorage";

export type PressureUnit = "psi" | "bar";
export type DepthUnit = "ft" | "m";
export type TemperatureUnit = "f" | "c";
export type GasModel = "ideal" | "gerg2008";

export type Appearance = "dark" | "sunlight" | "device";

export type GasDefinition = {
  id: string;
  name: string;
  o2: number;
  he: number;
};

type SettingsState = {
  appearance: Appearance;
  pressureUnit: PressureUnit;
  depthUnit: DepthUnit;
  temperatureUnit: TemperatureUnit;
  gasModel: GasModel;
  defaultMaxPPO2?: number;
  defaultContingencyPPO2?: number;
  trainingModeEnabled: boolean;
  oxygenIsNarcotic: boolean;
  customGases: GasDefinition[];
  pricePerCuFtO2?: number;
  pricePerCuFtHe?: number;
  pricePerCuFtTopOff?: number;
  defaultTankSizeCuFt?: number;
  tankRatedPressure?: number;
  setAppearance: (appearance: Appearance) => void;
  setPressureUnit: (unit: PressureUnit) => void;
  setDepthUnit: (unit: DepthUnit) => void;
  setTemperatureUnit: (unit: TemperatureUnit) => void;
  setGasModel: (model: GasModel) => void;
  setDefaultMaxPPO2: (value: number | undefined) => void;
  setDefaultContingencyPPO2: (value: number | undefined) => void;
  setTrainingModeEnabled: (value: boolean) => void;
  setOxygenIsNarcotic: (value: boolean) => void;
  upsertCustomGas: (gas: GasDefinition) => void;
  removeCustomGas: (id: string) => void;
  setPricePerCuFtO2: (value: number | undefined) => void;
  setPricePerCuFtHe: (value: number | undefined) => void;
  setPricePerCuFtTopOff: (value: number | undefined) => void;
  setDefaultTankSizeCuFt: (value: number | undefined) => void;
  setTankRatedPressure: (value: number | undefined) => void;
};

export type PersistedSettingsState = Partial<SettingsState> & {
  // Legacy field name kept for migration from v0.6.12
  pricePerCuFtAir?: number;
};

type SettingsSetter = StoreApi<SettingsState>["setState"];

const defaultGas: GasDefinition = {
  id: "bank-36",
  name: "Bank 36",
  o2: 36,
  he: 0
};

export const sanitizeCustomGas = (gas: GasDefinition): GasDefinition => ({
  ...gas,
  name: sanitizeGasName(gas.name)
});

const sanitizePersistedCustomGases = (state: PersistedSettingsState): PersistedSettingsState =>
  state.customGases === undefined
    ? state
    : {
        ...state,
        customGases: state.customGases.map(sanitizeCustomGas)
      };

export const migrateSettingsState = (persisted: PersistedSettingsState): PersistedSettingsState => {
  const sanitized = sanitizePersistedCustomGases(persisted);
  const withTrainingModeDefault: PersistedSettingsState = {
    ...sanitized,
    trainingModeEnabled: sanitized.trainingModeEnabled ?? false
  };
  if (withTrainingModeDefault.pricePerCuFtTopOff !== undefined) {
    return withTrainingModeDefault;
  }
  if (withTrainingModeDefault.pricePerCuFtAir !== undefined) {
    return {
      ...withTrainingModeDefault,
      pricePerCuFtTopOff: withTrainingModeDefault.pricePerCuFtAir
    };
  }
  return withTrainingModeDefault;
};

const settingsCreator = (set: SettingsSetter, get: () => SettingsState): SettingsState => ({
  appearance: "dark",
  pressureUnit: "psi",
  depthUnit: "ft",
  temperatureUnit: "f",
  gasModel: "gerg2008",
  defaultMaxPPO2: 1.4,
  defaultContingencyPPO2: 1.6,
  trainingModeEnabled: false,
  oxygenIsNarcotic: false,
  customGases: [defaultGas],
  pricePerCuFtO2: 1.0,
  pricePerCuFtHe: 3.5,
  pricePerCuFtTopOff: 0.1,
  defaultTankSizeCuFt: 80,
  tankRatedPressure: 3000,
  setAppearance: (appearance: Appearance) => set({ appearance }),
  setPressureUnit: (unit: PressureUnit) => set({ pressureUnit: unit }),
  setDepthUnit: (unit: DepthUnit) => set({ depthUnit: unit }),
  setTemperatureUnit: (unit: TemperatureUnit) => set({ temperatureUnit: unit }),
  setGasModel: (model: GasModel) => set({ gasModel: model }),
  setDefaultMaxPPO2: (value: number | undefined) => set({ defaultMaxPPO2: value }),
  setDefaultContingencyPPO2: (value: number | undefined) => set({ defaultContingencyPPO2: value }),
  setTrainingModeEnabled: (value: boolean) => set({ trainingModeEnabled: value }),
  setOxygenIsNarcotic: (value: boolean) => set({ oxygenIsNarcotic: value }),
  upsertCustomGas: (gas: GasDefinition) => {
    const sanitizedGas = sanitizeCustomGas(gas);
    const gases = get().customGases;
    const existingIndex = gases.findIndex((item: GasDefinition) => item.id === sanitizedGas.id);
    if (existingIndex >= 0) {
      const next = gases.slice();
      next[existingIndex] = sanitizedGas;
      set({ customGases: next });
    } else {
      set({ customGases: [...gases, sanitizedGas] });
    }
  },
  removeCustomGas: (id: string) => {
    set({ customGases: get().customGases.filter((item: GasDefinition) => item.id !== id) });
  },
  setPricePerCuFtO2: (value: number | undefined) => set({ pricePerCuFtO2: value }),
  setPricePerCuFtHe: (value: number | undefined) => set({ pricePerCuFtHe: value }),
  setPricePerCuFtTopOff: (value: number | undefined) => set({ pricePerCuFtTopOff: value }),
  setDefaultTankSizeCuFt: (value: number | undefined) => set({ defaultTankSizeCuFt: value }),
  setTankRatedPressure: (value: number | undefined) => set({ tankRatedPressure: value })
});

const storage = __SYNC__ ? sharedStorage<SettingsState>() : undefined;

export const useSettingsStore = create<SettingsState>()(
  persist(settingsCreator, {
    name: "barefoot-blender-settings",
    version: 5,
    ...(storage && { storage }),
    migrate: (persisted: unknown) => migrateSettingsState((persisted ?? {}) as PersistedSettingsState) as SettingsState
  })
);
storage?.startFrom(useSettingsStore.getState());

export type SettingsSnapshot = SettingsState;
