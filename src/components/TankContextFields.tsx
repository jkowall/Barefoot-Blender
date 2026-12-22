import type { JSX } from "react";
import { NumberRow } from "barefoot-design";
import { NumberInput } from "./NumberInput";

type TankContextFieldsProps = {
  tankSizeCuFt?: number;
  tankRatedPressurePsi?: number;
  defaultTankSizeCuFt?: number;
  defaultTankRatedPressurePsi?: number;
  onChange: (patch: { tankSizeCuFt?: number; tankRatedPressurePsi?: number }) => void;
};

const TankContextFields = ({
  tankSizeCuFt,
  tankRatedPressurePsi,
  defaultTankSizeCuFt = 80,
  defaultTankRatedPressurePsi = 3000,
  onChange
}: TankContextFieldsProps): JSX.Element => (
  <NumberRow label="Tank">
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
  </NumberRow>
);

export default TankContextFields;
