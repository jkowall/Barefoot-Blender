import { useState, type JSX } from "react";
import { cuFtForWaterVolume, tankWaterVolumeLiters } from "../utils/realGasBlend";
import { fromDisplayPressure, toDisplayPressure } from "../utils/units";
import { NumberInput } from "./NumberInput";
import { useClearableNumber } from "./useClearableNumber";

/** A tank as it is stored and synced, whichever unit it is shown in. Undefined stands for the default. */
export type StoredTank = { tankSizeCuFt?: number; tankRatedPressurePsi?: number };

type MetricTankInputsProps = {
  tank: Required<StoredTank>;
  defaultTank: Required<StoredTank>;
  volumeLabel?: string;
  pressureLabel?: string;
  /** Always gives both values: with the water volume fixed, a new rated pressure is also a new size in cu ft. */
  onChange: (tank: StoredTank) => void;
};

const twoDecimals = (value: number): number => Math.round(value * 100) / 100;

const waterVolume = (tank: Required<StoredTank>): number =>
  tankWaterVolumeLiters(tank.tankSizeCuFt, tank.tankRatedPressurePsi);

/** Two decimals keep the numbers readable in PSI mode, and still give back the liters and bar entered. */
export const tankFromMetric = (waterLiters: number, ratedPressurePsi: number): Required<StoredTank> => {
  const tankRatedPressurePsi = Math.max(1, twoDecimals(ratedPressurePsi));
  return {
    tankSizeCuFt: Math.max(1, twoDecimals(cuFtForWaterVolume(waterLiters, tankRatedPressurePsi))),
    tankRatedPressurePsi
  };
};

/** A tank by the numbers stamped on a metric cylinder: water volume in liters and rated pressure in bar. */
const MetricTankInputs = ({
  tank,
  defaultTank,
  volumeLabel = "Water Volume",
  pressureLabel = "Rated Pressure",
  onChange
}: MetricTankInputsProps): JSX.Element => {
  const { display, change, endEdit } = useClearableNumber<"volume" | "pressure">();
  // The volume from before the rated pressure was edited, so "2" on the way to "232" can't change it.
  const [heldLiters, setHeldLiters] = useState<number>();
  const liters = heldLiters ?? waterVolume(tank);

  const save = (next: Required<StoredTank>): void => {
    const isDefault =
      next.tankSizeCuFt === defaultTank.tankSizeCuFt && next.tankRatedPressurePsi === defaultTank.tankRatedPressurePsi;
    onChange(isDefault ? {} : next);
  };

  const saveVolume = (value: number | undefined): void => {
    if (value === undefined) save(tankFromMetric(waterVolume(defaultTank), tank.tankRatedPressurePsi));
    else onChange(tankFromMetric(value, tank.tankRatedPressurePsi));
  };

  const savePressure = (value: number | undefined): void => {
    setHeldLiters(liters);
    if (value === undefined) save(tankFromMetric(liters, defaultTank.tankRatedPressurePsi));
    else onChange(tankFromMetric(liters, fromDisplayPressure(value, "bar")));
  };

  // No tank has a zero here, so it counts as an empty field: "0" is on the way to "0.5".
  const typed = (value: number | undefined): number | undefined => (value !== undefined && value > 0 ? value : undefined);

  return (
    <>
      <NumberInput
        label={volumeLabel}
        unit="L"
        value={display("volume", twoDecimals(liters))}
        onChange={(value) => change("volume", typed(value), saveVolume)}
        onBlur={() => endEdit("volume", saveVolume)}
      />
      <NumberInput
        label={pressureLabel}
        unit="BAR"
        value={display("pressure", twoDecimals(toDisplayPressure(tank.tankRatedPressurePsi, "bar")))}
        onChange={(value) => change("pressure", typed(value), savePressure)}
        onBlur={() => {
          endEdit("pressure", savePressure);
          setHeldLiters(undefined);
        }}
      />
    </>
  );
};

export default MetricTankInputs;
