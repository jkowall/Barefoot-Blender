import type { JSX } from "react";
import { NumberRow } from "barefoot-design";
import type { PressureUnit } from "../state/settings";
import MetricTankInputs, { type StoredTank } from "./MetricTankInputs";
import { NumberInput } from "./NumberInput";

type TankContextFieldsProps = StoredTank & {
  pressureUnit: PressureUnit;
  defaultTankSizeCuFt?: number;
  defaultTankRatedPressurePsi?: number;
  onChange: (patch: StoredTank) => void;
};

const TankContextFields = ({
  pressureUnit,
  tankSizeCuFt,
  tankRatedPressurePsi,
  defaultTankSizeCuFt = 80,
  defaultTankRatedPressurePsi = 3000,
  onChange
}: TankContextFieldsProps): JSX.Element => (
  <NumberRow label="Tank">
    {pressureUnit === "bar" ? (
      <MetricTankInputs
        tank={{
          tankSizeCuFt: tankSizeCuFt ?? defaultTankSizeCuFt,
          tankRatedPressurePsi: tankRatedPressurePsi ?? defaultTankRatedPressurePsi
        }}
        defaultTank={{ tankSizeCuFt: defaultTankSizeCuFt, tankRatedPressurePsi: defaultTankRatedPressurePsi }}
        onChange={(tank) => onChange({ tankSizeCuFt: tank.tankSizeCuFt, tankRatedPressurePsi: tank.tankRatedPressurePsi })}
      />
    ) : (
      <>
        <NumberInput
          label="Tank Volume"
          unit="cu ft"
          value={tankSizeCuFt ?? defaultTankSizeCuFt}
          onChange={(val) => onChange({ tankSizeCuFt: val === undefined ? undefined : Math.max(1, val) })}
        />
        <NumberInput
          label="Rated Pressure"
          unit="PSI"
          value={tankRatedPressurePsi ?? defaultTankRatedPressurePsi}
          onChange={(val) => onChange({ tankRatedPressurePsi: val === undefined ? undefined : Math.max(1, val) })}
        />
      </>
    )}
  </NumberRow>
);

export default TankContextFields;
