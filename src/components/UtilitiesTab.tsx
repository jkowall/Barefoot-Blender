import { useMemo, useState, type JSX } from "react";
import { NumberRow, SelectField } from "barefoot-design";
import type { SettingsSnapshot } from "../state/settings";
import { useSessionStore } from "../state/session";
import {
  airNarcoticFraction,
  calculateBestMix,
  calculateDensity,
  calculateEAD,
  calculateEND,
  calculateMOD,
  calculatePsiPerCuFt,
  clampPercent,
  clampDepth,
  clampPressure,
  cuFtToLiters,
  cuFtToPressure,
  litersToCuFt,
  pressureToCuFt
} from "../utils/calculations";
import { formatNumber, formatPressure } from "../utils/format";
import { tankWaterVolumeLiters } from "../utils/realGasBlend";
import { BAR_PER_ATM, depthPerAtm, fromDisplayPressure, PSI_PER_BAR, toDisplayPressure } from "../utils/units";
import { AccordionItem } from "./Accordion";
import MetricTankInputs from "./MetricTankInputs";
import { NumberInput } from "./NumberInput";
import TrainingMathPanel from "./TrainingMathPanel";
import { Notice } from "./Notice";

const UtilitiesTab = ({
  settings,
  trainingModeEnabled
}: {
  settings: SettingsSnapshot;
  trainingModeEnabled: boolean;
}): JSX.Element => {
  const utilities = useSessionStore((state) => state.utilities);
  const setUtilities = useSessionStore((state) => state.setUtilities);

  const modResult = useMemo(
    () =>
      calculateMOD(
        utilities.modGasO2 ?? 0,
        utilities.modMaxPPO2 ?? settings.defaultMaxPPO2 ?? 1.4,
        settings.defaultContingencyPPO2 ?? 1.6,
        settings.depthUnit
      ),
    [utilities.modGasO2, utilities.modMaxPPO2, settings.defaultMaxPPO2, settings.defaultContingencyPPO2, settings.depthUnit]
  );

  const eadResult = useMemo(
    () => calculateEAD(utilities.eadO2 ?? 0, utilities.eadDepth ?? 0, settings.depthUnit),
    [utilities.eadO2, utilities.eadDepth, settings.depthUnit]
  );

  const bestMixResult = useMemo(
    () =>
      calculateBestMix(
        utilities.bestMixDepth ?? 0,
        utilities.bestMixPPO2 ?? settings.defaultMaxPPO2 ?? 1.4,
        utilities.bestMixMaxEND ?? 30, // Default to 30m if not set
        settings.depthUnit,
        settings.oxygenIsNarcotic
      ),
    [
      utilities.bestMixDepth,
      utilities.bestMixPPO2,
      utilities.bestMixMaxEND,
      settings.defaultMaxPPO2,
      settings.depthUnit,
      settings.oxygenIsNarcotic
    ]
  );

  const endResult = useMemo(
    () =>
      calculateEND(
        utilities.endO2 ?? 0,
        utilities.endHe ?? 0,
        utilities.endDepth ?? 0,
        settings.depthUnit,
        settings.oxygenIsNarcotic
      ),
    [utilities.endO2, utilities.endHe, utilities.endDepth, settings.depthUnit, settings.oxygenIsNarcotic]
  );

  const densityResult = useMemo(
    () => calculateDensity(utilities.densityO2 ?? 0, utilities.densityHe ?? 0, utilities.densityDepth ?? 0, settings.depthUnit),
    [utilities.densityO2, utilities.densityHe, utilities.densityDepth, settings.depthUnit]
  );

  const tankSizeCuFt = utilities.tankSizeCuFt ?? settings.defaultTankSizeCuFt ?? 80;
  const tankRatedPressurePsi = utilities.tankRatedPressurePsi ?? settings.tankRatedPressure ?? 3000;
  const tankConvertPressurePsi = utilities.tankConvertPressurePsi ?? 500;
  const tankConvertCuFt = utilities.tankConvertCuFt ?? pressureToCuFt(tankConvertPressurePsi, tankSizeCuFt, tankRatedPressurePsi);
  const tankConvertLiters = utilities.tankConvertLiters ?? cuFtToLiters(tankConvertCuFt);
  const tankPsiPerCuFt = calculatePsiPerCuFt(tankSizeCuFt, tankRatedPressurePsi);
  const tankFreeGasLiters = cuFtToLiters(tankSizeCuFt);
  const isMetric = settings.pressureUnit === "bar";
  const defaultTank = {
    tankSizeCuFt: settings.defaultTankSizeCuFt ?? 80,
    tankRatedPressurePsi: settings.tankRatedPressure ?? 3000
  };
  const tankWaterLiters = tankWaterVolumeLiters(tankSizeCuFt, tankRatedPressurePsi);
  const fillValue = (value: number): number => (isMetric ? Math.round(value * 100) / 100 : value);
  const perAtm = depthPerAtm(settings.depthUnit);

  const modGasO2 = utilities.modGasO2 ?? 0;
  const modMaxPPO2 = utilities.modMaxPPO2 ?? settings.defaultMaxPPO2 ?? 1.4;
  const modContingencyPPO2 = settings.defaultContingencyPPO2 ?? 1.6;
  const modO2Fraction = modGasO2 / 100;

  const eadO2 = utilities.eadO2 ?? 0;
  const eadDepth = utilities.eadDepth ?? 0;
  const eadO2Fraction = eadO2 / 100;
  const eadN2Fraction = 1 - eadO2Fraction;
  const eadAmbient = eadDepth / perAtm + 1;

  const bestMixDepth = utilities.bestMixDepth ?? 0;
  const bestMixPPO2 = utilities.bestMixPPO2 ?? settings.defaultMaxPPO2 ?? 1.4;
  const bestMixMaxEND = utilities.bestMixMaxEND ?? 30;
  const bestMixAmbient = bestMixDepth / perAtm + 1;
  const referenceNarcoticFraction = airNarcoticFraction(settings.oxygenIsNarcotic);
  const narcoticLabel = settings.oxygenIsNarcotic ? "O2 + N2" : "N2";
  const bestMixSafeNarcoticPressure = (bestMixMaxEND / perAtm + 1) * referenceNarcoticFraction;
  const bestMixMaxNarcoticFraction = bestMixSafeNarcoticPressure / bestMixAmbient;
  const bestMixReachedEND = calculateEND(
    bestMixResult.o2,
    bestMixResult.he,
    bestMixDepth,
    settings.depthUnit,
    settings.oxygenIsNarcotic
  );

  const endO2 = utilities.endO2 ?? 0;
  const endHe = utilities.endHe ?? 0;
  const endDepth = utilities.endDepth ?? 0;
  const endO2Fraction = endO2 / 100;
  const endHeFraction = endHe / 100;
  const endN2Fraction = Math.max(0, 1 - endO2Fraction - endHeFraction);
  const endNarcoticFraction = settings.oxygenIsNarcotic ? endO2Fraction + endN2Fraction : endN2Fraction;
  const endAmbient = endDepth / perAtm + 1;

  const densityO2 = utilities.densityO2 ?? 0;
  const densityHe = utilities.densityHe ?? 0;
  const densityDepth = utilities.densityDepth ?? 0;
  const densityO2Fraction = densityO2 / 100;
  const densityHeFraction = densityHe / 100;
  const densityN2Fraction = Math.max(0, 1 - densityO2Fraction - densityHeFraction);
  const densitySurface = densityO2Fraction * 1.429 + densityN2Fraction * 1.2506 + densityHeFraction * 0.1785;
  const densityAmbient = densityDepth / perAtm + 1;

  const update = (patch: Parameters<typeof setUtilities>[0]): void => {
    setUtilities(patch);
  };

  const updateTankPressureConversion = (pressurePsi: number | undefined): void => {
    const nextPressurePsi = pressurePsi === undefined ? undefined : clampPressure(pressurePsi);
    const nextCuFt = nextPressurePsi === undefined
      ? undefined
      : pressureToCuFt(nextPressurePsi, tankSizeCuFt, tankRatedPressurePsi);
    update({
      tankConvertPressurePsi: nextPressurePsi,
      tankConvertCuFt: nextCuFt,
      tankConvertLiters: nextCuFt === undefined ? undefined : cuFtToLiters(nextCuFt)
    });
  };

  const updateTankCuFtConversion = (cuFt: number | undefined): void => {
    const nextCuFt = cuFt === undefined ? undefined : Math.max(0, cuFt);
    update({
      tankConvertCuFt: nextCuFt,
      tankConvertLiters: nextCuFt === undefined ? undefined : cuFtToLiters(nextCuFt),
      tankConvertPressurePsi: nextCuFt === undefined
        ? undefined
        : cuFtToPressure(nextCuFt, tankSizeCuFt, tankRatedPressurePsi)
    });
  };

  const updateTankLitersConversion = (liters: number | undefined): void => {
    const nextLiters = liters === undefined ? undefined : Math.max(0, liters);
    const nextCuFt = nextLiters === undefined ? undefined : litersToCuFt(nextLiters);
    update({
      tankConvertLiters: nextLiters,
      tankConvertCuFt: nextCuFt,
      tankConvertPressurePsi: nextCuFt === undefined
        ? undefined
        : cuFtToPressure(nextCuFt, tankSizeCuFt, tankRatedPressurePsi)
    });
  };

  return (
    <>
      <AccordionItem title="Maximum Operating Depth" defaultOpen={true}>
        <NumberRow label="Maximum operating depth">
          <NumberInput
            label="Gas O2"
            unit="%"
            value={utilities.modGasO2}
            onChange={(val) => update({ modGasO2: val === undefined ? undefined : clampPercent(val) })}
          />
          <NumberInput
            label="Max PPO2"
            unit="ATA"
            value={utilities.modMaxPPO2}
            onChange={(val) => update({ modMaxPPO2: val === undefined ? undefined : clampPressure(val) })}
          />
        </NumberRow>
        <div className="utility-result">
          <div>Working MOD: {formatNumber(modResult.mod, 1)} {settings.depthUnit}</div>
          <div>Contingency MOD ({settings.defaultContingencyPPO2}): {formatNumber(modResult.contingency, 1)} {settings.depthUnit}</div>
        </div>
        {trainingModeEnabled && (
          <TrainingMathPanel title="MOD Math">
            <ul>
              <li>Fraction O2 = {formatNumber(modGasO2, 1)} / 100 = {formatNumber(modO2Fraction, 3)}</li>
              <li>Ambient limit = PPO2 / fraction O2 = {formatNumber(modMaxPPO2, 2)} / {formatNumber(modO2Fraction, 3)}</li>
              <li>Working MOD = (ambient limit - 1) x {perAtm} {settings.depthUnit}/atm = {formatNumber(modResult.mod, 1)} {settings.depthUnit}</li>
              <li>Contingency MOD uses PPO2 {formatNumber(modContingencyPPO2, 2)} and returns {formatNumber(modResult.contingency, 1)} {settings.depthUnit}</li>
            </ul>
          </TrainingMathPanel>
        )}
      </AccordionItem>

      <AccordionItem title="Best Mix">
        <NumberRow label="Best mix">
          <NumberInput
            label="Target Depth"
            unit={settings.depthUnit}
            value={utilities.bestMixDepth}
            onChange={(val) => update({ bestMixDepth: val === undefined ? undefined : clampDepth(val) })}
          />
          <NumberInput
            label="Target PPO2"
            unit="ATA"
            value={utilities.bestMixPPO2}
            onChange={(val) => update({ bestMixPPO2: val === undefined ? undefined : clampPressure(val) })}
          />
          <NumberInput
            label="Max END"
            unit={settings.depthUnit}
            value={utilities.bestMixMaxEND}
            onChange={(val) => update({ bestMixMaxEND: val === undefined ? undefined : clampDepth(val) })}
          />
        </NumberRow>
        <div className="utility-result">
          <div>Best Mix: {formatNumber(bestMixResult.o2, 1)}% O2, {formatNumber(bestMixResult.he, 1)}% He</div>
          <div className="table-note">Oxygen counted as narcotic: {settings.oxygenIsNarcotic ? "Yes" : "No"}</div>
          {!bestMixResult.maxEndMet && (
            <Notice tone="caution">
              {`Max END cannot be met at this PPO2: the oxygen alone is over the narcotic limit. This mix has an END of ${formatNumber(bestMixReachedEND, 1)} ${settings.depthUnit}.`}
            </Notice>
          )}
        </div>
        {trainingModeEnabled && (
          <TrainingMathPanel title="Best Mix Math">
            <ul>
              <li>Ambient pressure = depth / depth-per-atm + 1 = {formatNumber(bestMixDepth, 1)} / {perAtm} + 1 = {formatNumber(bestMixAmbient, 3)} ATA</li>
              <li>O2 percent = target PPO2 / ambient pressure x 100 = {formatNumber(bestMixPPO2, 2)} / {formatNumber(bestMixAmbient, 3)} x 100 = {formatNumber(bestMixResult.o2, 1)}%</li>
              <li>Max {narcoticLabel} fraction from END = (({formatNumber(bestMixMaxEND, 1)} / {perAtm} + 1) x {formatNumber(referenceNarcoticFraction, 2)}) / {formatNumber(bestMixAmbient, 3)} = {formatNumber(bestMixMaxNarcoticFraction, 3)}</li>
              <li>
                {settings.oxygenIsNarcotic
                  ? `He percent = 100 - max (O2 + N2) percent${bestMixResult.maxEndMet ? "" : ", limited to 100 - O2 percent"}`
                  : "He percent = 100 - O2 percent - max N2 percent"} = {formatNumber(bestMixResult.he, 1)}%
              </li>
            </ul>
          </TrainingMathPanel>
        )}
      </AccordionItem>

      <AccordionItem title="Equivalent Air Depth">
        <NumberRow label="Equivalent air depth">
          <NumberInput
            label="Gas O2"
            unit="%"
            value={utilities.eadO2}
            onChange={(val) => update({ eadO2: val === undefined ? undefined : clampPercent(val) })}
          />
          <NumberInput
            label="Depth"
            unit={settings.depthUnit}
            value={utilities.eadDepth}
            onChange={(val) => update({ eadDepth: val === undefined ? undefined : clampDepth(val) })}
          />
        </NumberRow>
        <div className="utility-result">
          <div>EAD: {formatNumber(eadResult, 1)} {settings.depthUnit}</div>
        </div>
        {trainingModeEnabled && (
          <TrainingMathPanel title="EAD Math">
            <ul>
              <li>Ambient pressure = {formatNumber(eadDepth, 1)} / {perAtm} + 1 = {formatNumber(eadAmbient, 3)} ATA</li>
              <li>N2 fraction = 1 - O2 fraction = 1 - {formatNumber(eadO2Fraction, 3)} = {formatNumber(eadN2Fraction, 3)}</li>
              <li>EAD = (ambient x N2 fraction / 0.79 - 1) x {perAtm} = {formatNumber(eadResult, 1)} {settings.depthUnit}</li>
            </ul>
          </TrainingMathPanel>
        )}
      </AccordionItem>

      <AccordionItem title="Equivalent Narcotic Depth">
        <NumberRow label="Equivalent narcotic depth">
          <NumberInput
            label="Gas O2"
            unit="%"
            value={utilities.endO2}
            onChange={(val) => update({ endO2: val === undefined ? undefined : clampPercent(val) })}
          />
          <NumberInput
            label="Gas He"
            unit="%"
            value={utilities.endHe}
            onChange={(val) => update({ endHe: val === undefined ? undefined : clampPercent(val) })}
          />
          <NumberInput
            label="Depth"
            unit={settings.depthUnit}
            value={utilities.endDepth}
            onChange={(val) => update({ endDepth: val === undefined ? undefined : clampDepth(val) })}
          />
        </NumberRow>
        <div className="utility-result">
          <div>END: {formatNumber(endResult, 1)} {settings.depthUnit}</div>
          <div className="table-note">Oxygen counted as narcotic: {settings.oxygenIsNarcotic ? "Yes" : "No"}</div>
        </div>
        {trainingModeEnabled && (
          <TrainingMathPanel title="END Math">
            <ul>
              <li>N2 fraction = max(0, 1 - O2 - He) = max(0, 1 - {formatNumber(endO2Fraction, 3)} - {formatNumber(endHeFraction, 3)}) = {formatNumber(endN2Fraction, 3)}</li>
              <li>Narcotic fraction = {settings.oxygenIsNarcotic ? "O2 + N2" : "N2 only"} = {formatNumber(endNarcoticFraction, 3)}</li>
              <li>Ambient pressure = {formatNumber(endDepth, 1)} / {perAtm} + 1 = {formatNumber(endAmbient, 3)} ATA</li>
              <li>Air reference = {narcoticLabel} in air = {formatNumber(referenceNarcoticFraction, 2)}</li>
              <li>END = (ambient x narcotic fraction / {formatNumber(referenceNarcoticFraction, 2)} - 1) x {perAtm} = {formatNumber(endResult, 1)} {settings.depthUnit}</li>
            </ul>
          </TrainingMathPanel>
        )}
      </AccordionItem>

      <AccordionItem title="Gas Density">
        <NumberRow label="Gas density">
          <NumberInput
            label="Gas O2"
            unit="%"
            value={utilities.densityO2}
            onChange={(val) => update({ densityO2: val === undefined ? undefined : clampPercent(val) })}
          />
          <NumberInput
            label="Gas He"
            unit="%"
            value={utilities.densityHe}
            onChange={(val) => update({ densityHe: val === undefined ? undefined : clampPercent(val) })}
          />
          <NumberInput
            label="Depth"
            unit={settings.depthUnit}
            value={utilities.densityDepth}
            onChange={(val) => update({ densityDepth: val === undefined ? undefined : clampDepth(val) })}
          />
        </NumberRow>
        <div className="utility-result">
          <div>Density: {formatNumber(densityResult, 2)} g/L</div>
        </div>
        {trainingModeEnabled && (
          <TrainingMathPanel title="Gas Density Math">
            <ul>
              <li>Surface density = O2 x 1.429 + N2 x 1.2506 + He x 0.1785</li>
              <li>Surface density = {formatNumber(densityO2Fraction, 3)} x 1.429 + {formatNumber(densityN2Fraction, 3)} x 1.2506 + {formatNumber(densityHeFraction, 3)} x 0.1785 = {formatNumber(densitySurface, 3)} g/L</li>
              <li>Ambient pressure = {formatNumber(densityDepth, 1)} / {perAtm} + 1 = {formatNumber(densityAmbient, 3)} ATA</li>
              <li>Density at depth = surface density x ambient pressure = {formatNumber(densitySurface, 3)} x {formatNumber(densityAmbient, 3)} = {formatNumber(densityResult, 2)} g/L</li>
            </ul>
          </TrainingMathPanel>
        )}
      </AccordionItem>

      <AccordionItem title="Tank Conversion">
        <div className="grid long-units" role="group" aria-label="Tank">
          {isMetric ? (
            <MetricTankInputs
              tank={{ tankSizeCuFt, tankRatedPressurePsi }}
              defaultTank={defaultTank}
              onChange={(tank) => {
                const next = { ...defaultTank, ...tank };
                update({
                  tankSizeCuFt: tank.tankSizeCuFt,
                  tankRatedPressurePsi: tank.tankRatedPressurePsi,
                  tankConvertPressurePsi: cuFtToPressure(tankConvertCuFt, next.tankSizeCuFt, next.tankRatedPressurePsi)
                });
              }}
            />
          ) : (
            <>
              <NumberInput
                label="Tank Volume"
                unit="cu ft"
                value={tankSizeCuFt}
                onChange={(val) => {
                  const nextTankSize = val === undefined ? undefined : Math.max(1, val);
                  const resolvedTankSize = nextTankSize ?? settings.defaultTankSizeCuFt ?? 80;
                  update({
                    tankSizeCuFt: nextTankSize,
                    tankConvertPressurePsi: cuFtToPressure(tankConvertCuFt, resolvedTankSize, tankRatedPressurePsi)
                  });
                }}
              />
              <NumberInput
                label="Tank Volume"
                unit="free gas L"
                value={tankFreeGasLiters}
                onChange={(val) => {
                  const nextCuFt = val === undefined ? undefined : Math.max(1, litersToCuFt(val));
                  const resolvedTankSize = nextCuFt ?? settings.defaultTankSizeCuFt ?? 80;
                  update({
                    tankSizeCuFt: nextCuFt,
                    tankConvertPressurePsi: cuFtToPressure(tankConvertCuFt, resolvedTankSize, tankRatedPressurePsi)
                  });
                }}
              />
              <NumberInput
                label="Rated Pressure"
                unit="PSI"
                value={tankRatedPressurePsi}
                onChange={(val) => {
                  const nextRatedPressure = val === undefined ? undefined : Math.max(1, val);
                  const resolvedRatedPressure = nextRatedPressure ?? settings.tankRatedPressure ?? 3000;
                  update({
                    tankRatedPressurePsi: nextRatedPressure,
                    tankConvertPressurePsi: cuFtToPressure(tankConvertCuFt, tankSizeCuFt, resolvedRatedPressure)
                  });
                }}
              />
            </>
          )}
        </div>
        <div className="stat">
          <div className="stat-label">{isMetric ? "Free gas L per bar" : "PSI per cu ft"}</div>
          <div className="stat-value">{formatNumber(isMetric ? tankWaterLiters / BAR_PER_ATM : tankPsiPerCuFt, 2)}</div>
        </div>

        <div className="section-title">Fill Volume</div>
        <div className="grid long-units" role="group" aria-label="Fill volume">
          <NumberInput
            label="Pressure"
            unit={settings.pressureUnit.toUpperCase()}
            value={fillValue(toDisplayPressure(tankConvertPressurePsi, settings.pressureUnit))}
            onChange={(val) => updateTankPressureConversion(val === undefined ? undefined : fromDisplayPressure(val, settings.pressureUnit))}
          />
          <NumberInput
            label="Volume"
            unit="cu ft"
            value={fillValue(tankConvertCuFt)}
            onChange={updateTankCuFtConversion}
          />
          <NumberInput
            label="Volume"
            unit="free gas L"
            value={fillValue(tankConvertLiters)}
            onChange={updateTankLitersConversion}
          />
        </div>
        <div className="result-note">
          {isMetric
            ? `${formatNumber(tankWaterLiters, 2)} L @ ${formatPressure(tankRatedPressurePsi, "bar")} = ${formatNumber(tankFreeGasLiters, 2)} free gas L = ${formatNumber(tankSizeCuFt, 2)} cu ft.`
            : `${formatNumber(tankSizeCuFt, 2)} cu ft = ${formatNumber(tankFreeGasLiters, 2)} free gas L.`}{" "}
          {formatPressure(tankConvertPressurePsi, settings.pressureUnit, isMetric ? 1 : 0)} = {formatNumber(tankConvertCuFt, 2)} cu ft = {formatNumber(tankConvertLiters, 2)} free gas L.
        </div>
        <div className="table-note">Free gas liters are surface-equivalent gas volume, not {isMetric ? "the water volume stamped on the tank" : "metric cylinder water capacity"}.</div>
        {trainingModeEnabled && (
          <TrainingMathPanel title="Tank Conversion Math">
            <ul>
              {isMetric ? (
                <>
                  <li>Free gas L per bar = water volume / {BAR_PER_ATM} = {formatNumber(tankWaterLiters, 2)} / {BAR_PER_ATM} = {formatNumber(tankWaterLiters / BAR_PER_ATM, 2)}</li>
                  <li>Free gas liters = pressure x free gas L per bar = {formatNumber(tankConvertPressurePsi / PSI_PER_BAR, 1)} x {formatNumber(tankWaterLiters / BAR_PER_ATM, 2)} = {formatNumber(tankConvertLiters, 2)} L</li>
                  <li>cu ft = free gas liters / 28.316846592 = {formatNumber(tankConvertLiters, 2)} / 28.316846592 = {formatNumber(tankConvertCuFt, 2)} cu ft</li>
                </>
              ) : (
                <>
                  <li>PSI per cu ft = rated pressure / rated volume = {formatNumber(tankRatedPressurePsi, 0)} / {formatNumber(tankSizeCuFt, 2)} = {formatNumber(tankPsiPerCuFt, 2)}</li>
                  <li>cu ft from pressure = pressure / PSI per cu ft = {formatNumber(tankConvertPressurePsi, 0)} / {formatNumber(tankPsiPerCuFt, 2)} = {formatNumber(tankConvertCuFt, 2)} cu ft</li>
                  <li>Free gas liters = cu ft x 28.316846592 = {formatNumber(tankConvertCuFt, 2)} x 28.316846592 = {formatNumber(tankConvertLiters, 2)} L</li>
                </>
              )}
            </ul>
          </TrainingMathPanel>
        )}
      </AccordionItem>

      <UnitConverter />
    </>
  );
};

const UnitConverter = (): JSX.Element => {
  const [depthValue, setDepthValue] = useState<number | undefined>(10);
  const [depthUnit, setDepthUnit] = useState<"m" | "ft">("m");

  const [pressureValue, setPressureValue] = useState<number | undefined>(200);
  const [pressureUnit, setPressureUnit] = useState<"bar" | "psi">("bar");

  const convertedDepth = useMemo(() => {
    const val = depthValue ?? 0;
    if (depthUnit === "m") {
      return { value: val * 3.28084, unit: "ft" };
    }
    return { value: val / 3.28084, unit: "m" };
  }, [depthValue, depthUnit]);

  const convertedPressure = useMemo(() => {
    const val = pressureValue ?? 0;
    if (pressureUnit === "bar") {
      return { value: val * 14.5038, unit: "psi" };
    }
    return { value: val / 14.5038, unit: "bar" };
  }, [pressureValue, pressureUnit]);

  return (
    <section className="card">
      <h2>Unit Converter</h2>
      <div className="grid two">
        <div className="unit-converter">
          <NumberInput
            label="Depth"
            unit={depthUnit}
            value={depthValue}
            onChange={(val) => setDepthValue(val === undefined ? undefined : clampDepth(val))}
          />
          <SelectField
            label="Depth unit"
            value={depthUnit}
            options={[{ value: "m", label: "m" }, { value: "ft", label: "ft" }]}
            onChange={(value) => setDepthUnit(value === "m" ? "m" : "ft")}
          />
          <div className="unit-converter-result">= {formatNumber(convertedDepth.value, 1)} {convertedDepth.unit}</div>
        </div>
        <div className="unit-converter">
          <NumberInput
            label="Pressure"
            unit={pressureUnit}
            value={pressureValue}
            onChange={(val) => setPressureValue(val === undefined ? undefined : clampPressure(val))}
          />
          <SelectField
            label="Pressure unit"
            value={pressureUnit}
            options={[{ value: "bar", label: "bar" }, { value: "psi", label: "psi" }]}
            onChange={(value) => setPressureUnit(value === "bar" ? "bar" : "psi")}
          />
          <div className="unit-converter-result">= {formatNumber(convertedPressure.value, 0)} {convertedPressure.unit}</div>
        </div>
      </div>
    </section>
  );
};

export default UtilitiesTab;
