/**
 * What syncs, and the checks a value must pass: one record for each setting, custom gas and blend
 * history entry. A record this device made is held to the same checks as one from another device.
 */
import type { StandardBlendHistoryEntry } from "../state/session";
import type { GasDefinition, SettingsSnapshot } from "../state/settings";
import { PROFILE_NAME_MAX_LENGTH } from "../state/profile";
import { GAS_NAME_MAX_LENGTH } from "../utils/gasNames";

/** The name has a store of its own (src/state/profile.ts). */
export type SyncedSettings = SettingsSnapshot & { name: string };
type Settings = Partial<SyncedSettings>;

type SettingRule = {
  /** What Settings calls it. */
  label: string;
  untouched: unknown;
  valid: (value: unknown) => boolean;
  read: (settings: Settings) => unknown;
  patch: (value: never) => Settings;
  /** Its name among the settings all Barefoot apps share. It then syncs as one of those and not as a record of Blender's. */
  shared?: string;
  /** It gives no number on screen its meaning, so another device's change is used without a notice. */
  immediate?: true;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isText = (value: unknown): value is string => typeof value === "string";
const optional = (check: (value: unknown) => boolean) => (value: unknown): boolean => value === undefined || check(value);
const atLeast = (min: number) => (value: unknown): boolean => value === null || (isNumber(value) && value >= min);

const choice = <K extends "pressureUnit" | "depthUnit" | "temperatureUnit" | "gasModel" | "appearance">(
  key: K,
  label: string,
  untouched: SettingsSnapshot[K],
  values: readonly SettingsSnapshot[K][]
): SettingRule => ({
  label,
  untouched,
  valid: (value) => (values as readonly unknown[]).includes(value),
  read: (settings) => settings[key],
  patch: (value) => ({ [key]: value })
});

const yesOrNo = (key: "oxygenIsNarcotic" | "trainingModeEnabled", label: string): SettingRule => ({
  label,
  untouched: false,
  valid: (value) => typeof value === "boolean",
  read: (settings) => settings[key],
  patch: (value: boolean) => ({ [key]: value })
});

/** A cleared number is null in a record, because JSON has no undefined. */
const amount = (
  key: "defaultMaxPPO2" | "defaultContingencyPPO2" | "pricePerCuFtO2" | "pricePerCuFtHe" | "pricePerCuFtTopOff",
  label: string,
  untouched: number
): SettingRule => ({
  label,
  untouched,
  valid: atLeast(0),
  read: (settings) => settings[key] ?? null,
  patch: (value: number | null) => ({ [key]: value ?? undefined })
});

/** Every setting syncs, each merged on its own. */
export const SETTINGS: Readonly<Record<string, SettingRule>> = {
  pressureUnit: { ...choice("pressureUnit", "Pressure unit", "psi", ["psi", "bar"]), shared: "units.pressure" },
  depthUnit: { ...choice("depthUnit", "Depth unit", "ft", ["ft", "m"]), shared: "units.depth" },
  temperatureUnit: { ...choice("temperatureUnit", "Temperature unit", "f", ["f", "c"]), shared: "units.temperature" },
  gasModel: choice("gasModel", "Gas model", "gerg2008", ["ideal", "gerg2008"]),
  defaultMaxPPO2: amount("defaultMaxPPO2", "Max PPO2", 1.4),
  defaultContingencyPPO2: amount("defaultContingencyPPO2", "Contingency PPO2", 1.6),
  oxygenIsNarcotic: yesOrNo("oxygenIsNarcotic", "Oxygen is narcotic"),
  pricePerCuFtO2: amount("pricePerCuFtO2", "O2 price", 1),
  pricePerCuFtHe: amount("pricePerCuFtHe", "He price", 3.5),
  pricePerCuFtTopOff: amount("pricePerCuFtTopOff", "Top-off price", 0.1),
  // One value: a size from one device with a rated pressure from another is a tank nobody has.
  tank: {
    label: "Tank defaults",
    untouched: { size: 80, pressure: 3000 },
    valid: (value) => isRecord(value) && atLeast(1)(value.size) && atLeast(1)(value.pressure),
    read: (settings) => ({ size: settings.defaultTankSizeCuFt ?? null, pressure: settings.tankRatedPressure ?? null }),
    patch: (value: { size: number | null; pressure: number | null }) => ({
      defaultTankSizeCuFt: value.size ?? undefined,
      tankRatedPressure: value.pressure ?? undefined
    })
  },
  name: {
    label: "Name",
    untouched: "",
    valid: (value) => isText(value) && value.length <= PROFILE_NAME_MAX_LENGTH,
    read: (settings) => settings.name,
    patch: (value: string) => ({ name: value }),
    shared: "name",
    immediate: true
  },
  appearance: { ...choice("appearance", "Appearance", "dark", ["dark", "sunlight", "device"]), shared: "theme", immediate: true },
  trainingModeEnabled: { ...yesOrNo("trainingModeEnabled", "Training mode"), immediate: true }
};

/** A value as the apps share it: they have no empty name, only a cleared one. */
export const toShared = (value: unknown): string | null => (typeof value === "string" ? value.trim() : "") || null;
export const fromShared = (id: string, value: unknown): unknown => (id === "name" && value === null ? "" : value);

export const patchFor = (id: string, value: unknown): Settings => SETTINGS[id]?.patch(value as never) ?? {};

/** The gas every new device starts with. Untouched, it is nobody's choice and is never sent. */
export const BUILT_IN_GAS: GasDefinition = { id: "bank-36", name: "Bank 36", o2: 36, he: 0 };

/** A gas merges whole, so no device shows a mix or a name that was never set together. */
export type GasValue = {
  name: string;
  o2: number;
  he: number;
  /** The stamp it was added with, which keeps the list in one order on every device. */
  made: string;
};

const isPercent = (value: unknown): boolean => isNumber(value) && value >= 0 && value <= 100;

/** Oxygen and helium together, as the calculators check them. */
const isMix = (o2: unknown, he: unknown): boolean => isPercent(o2) && isPercent(he) && (o2 as number) + (he as number) <= 100 + 1e-9;

const isGas = (value: Record<string, unknown>): boolean =>
  isText(value.name) && value.name.length <= GAS_NAME_MAX_LENGTH && isMix(value.o2, value.he) && isText(value.made);

const STAGES = ["helium", "oxygen", "topoff"];
const isStageMap = (check: (value: unknown) => boolean) => (value: unknown): boolean =>
  isRecord(value) && Object.entries(value).every(([stage, held]) => STAGES.includes(stage) && check(held));

const isAnalysis = (value: unknown): boolean => isRecord(value) && isMix(value.o2, value.he ?? 0);

const isBlend = (value: Record<string, unknown>): boolean => {
  const { steps } = value;
  return (
    isText(value.createdAt) &&
    !Number.isNaN(Date.parse(value.createdAt)) &&
    [value.startPressurePsi, value.targetPressurePsi].every(isNumber) &&
    isMix(value.startO2, value.startHe) &&
    isMix(value.targetO2, value.targetHe) &&
    isText(value.topGasId) &&
    isText(value.topGasName) &&
    isMix(value.topGasO2 ?? 0, value.topGasHe ?? 0) &&
    [
      value.tankSizeCuFt,
      value.tankRatedPressurePsi,
      value.startTemperatureF,
      value.fillTemperatureF,
      value.settledTemperatureF,
      value.estimatedCost
    ].every(optional(isNumber)) &&
    optional(isStageMap(isNumber))(value.stageTemperaturesF) &&
    optional(isStageMap((held) => typeof held === "boolean"))(value.stageTemperatureTouched) &&
    optional(isText)(value.estimatedCostBasis) &&
    optional(isAnalysis)(value.analysis) &&
    optional(isText)(value.made) &&
    Array.isArray(steps) &&
    steps.every(
      (step) => isRecord(step) && ["bleed", ...STAGES].includes(step.kind as string) && isNumber(step.amountPsi) && isText(step.gasName)
    )
  );
};

export type BlendValue = Omit<StandardBlendHistoryEntry, "id"> & {
  /** The stamp it was added with, once its analysis has changed. It keeps its place in the history by this. */
  made?: string;
};

/** Whether a value is one this version of the app can hold. `unknown` is a setting only a newer version has. */
export const checkValue = (kind: string, id: string, value: unknown): "ok" | "invalid" | "unknown" => {
  if (kind === "setting") {
    if (!Object.keys(SETTINGS).includes(id)) return "unknown";
    return SETTINGS[id]?.valid(value) ? "ok" : "invalid";
  }
  if (!isRecord(value)) return "invalid";
  return (kind === "gas" ? isGas(value) : isBlend(value)) ? "ok" : "invalid";
};

/** Text that is equal for equal values, whatever order their keys were written in. */
export const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, held: unknown) =>
    isRecord(held) ? Object.fromEntries(Object.entries(held).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : held
  ) ?? "null";
