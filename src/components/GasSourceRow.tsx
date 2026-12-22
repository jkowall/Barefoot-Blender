import { memo, useMemo, type JSX } from "react";
import { Button, ChevronRightIcon, DeleteIcon, NumberRow, SelectField, Toggle } from "barefoot-design";
import type { GasSourceInput } from "../state/session";
import type { PressureUnit } from "../state/settings";
import { type GasSelection, clampPercent } from "../utils/calculations";
import { formatGasOptionLabel } from "../utils/format";
import { NumberInput } from "./NumberInput";

type Props = {
  source: GasSourceInput;
  index: number;
  baseOptions: GasSelection[];
  onUpdate: (index: number, patch: Partial<GasSourceInput>) => void;
  onRemove: (index: number) => void;
  canRemove: boolean;
  showDivider: boolean;
  pressureUnit: PressureUnit;
  // Up/down controls for a user-chosen fill order.
  showMoveControls?: boolean;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  onMove?: (index: number, direction: -1 | 1) => void;
  bankLimitNote?: string;
};

const DEFAULT_BANK_LIMIT_NOTE = "Limit this source to current bank pressure. Leave blank for no limit.";

const sanitizeCustomMix = (o2: number, he: number): { o2: number; he: number } => {
  const nextO2 = clampPercent(o2);
  const maxHe = 100 - nextO2;
  const nextHe = Math.min(maxHe, Math.max(0, he));
  return { o2: nextO2, he: nextHe };
};

export const GasSourceRow = memo(({
  source,
  index,
  baseOptions,
  onUpdate,
  onRemove,
  canRemove,
  showDivider,
  pressureUnit,
  showMoveControls = false,
  canMoveUp = false,
  canMoveDown = false,
  onMove,
  bankLimitNote = DEFAULT_BANK_LIMIT_NOTE
}: Props): JSX.Element => {
  const options = useMemo(() => {
    const custom: GasSelection = {
      id: "custom",
      name: "Custom",
      o2: source.customO2 ?? 32,
      he: source.customHe ?? 0
    };
    return [...baseOptions, custom];
  }, [baseOptions, source.customO2, source.customHe]);

  return (
    <div className="gas-source-row">
      <SelectField
        label={`Gas ${index + 1}`}
        value={source.id}
        options={options.map((option) => ({ value: option.id, label: formatGasOptionLabel(option) }))}
        onChange={(value) => onUpdate(index, { id: value })}
      />
      {(showMoveControls || canRemove) && (
        <div className="gas-source-actions">
          {showMoveControls && (
            <>
              <Button
                icon={<ChevronRightIcon className="bf-icon icon-up" />}
                onClick={() => onMove?.(index, -1)}
                disabled={!canMoveUp}
                title="Fill this gas earlier"
                aria-label={`Move Gas ${index + 1} up`}
              >
                Up
              </Button>
              <Button
                icon={<ChevronRightIcon className="bf-icon icon-down" />}
                onClick={() => onMove?.(index, 1)}
                disabled={!canMoveDown}
                title="Fill this gas later"
                aria-label={`Move Gas ${index + 1} down`}
              >
                Down
              </Button>
            </>
          )}
          {canRemove && (
            <Button
              variant="destructive"
              icon={<DeleteIcon />}
              onClick={() => onRemove(index)}
              title="Remove gas source"
              aria-label={`Remove Gas ${index + 1}`}
            >
              Remove
            </Button>
          )}
        </div>
      )}
      <Toggle
        label={`Use Gas ${index + 1}`}
        checked={source.enabled}
        onChange={(enabled) => onUpdate(index, { enabled })}
      />
      {source.id === "custom" && (
        <>
          <NumberRow label="Custom mix">
            <NumberInput
              label="Custom O2"
              unit="%"
              value={source.customO2}
              onChange={(val) => {
                if (val === undefined) {
                  onUpdate(index, { customO2: undefined });
                } else {
                  const { o2, he } = sanitizeCustomMix(val, source.customHe ?? 0);
                  onUpdate(index, { customO2: o2, customHe: he });
                }
              }}
            />
            <NumberInput
              label="Custom He"
              unit="%"
              value={source.customHe}
              onChange={(val) => {
                if (val === undefined) {
                  onUpdate(index, { customHe: undefined });
                } else {
                  const { o2, he } = sanitizeCustomMix(source.customO2 ?? 32, val);
                  onUpdate(index, { customO2: o2, customHe: he });
                }
              }}
            />
          </NumberRow>
          <div className="table-note">N2 auto-balances remaining fraction.</div>
        </>
      )}
      <NumberInput
        label="Bank Available Pressure"
        unit={pressureUnit.toUpperCase()}
        value={source.maxPressure}
        placeholder="Unlimited"
        onChange={(val) => onUpdate(index, { maxPressure: val === undefined ? undefined : Math.max(0, val) })}
      />
      <div className="table-note">{bankLimitNote}</div>
      {showDivider && <hr className="gas-source-divider" />}
    </div>
  );
});

GasSourceRow.displayName = "GasSourceRow";
