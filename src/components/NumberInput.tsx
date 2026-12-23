import { useState, type JSX } from "react";
import { NumberField } from "barefoot-design";
import { cleanNumberText, numberTextFor, parseNumberText } from "../utils/numberText";

type Props = {
  label: string;
  /** Shown beside the value, for example "PSI". */
  unit: string;
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  disabled?: boolean;
  onBlur?: () => void;
  placeholder?: string;
  /** The value can be negative, so phones need a keyboard with a minus sign. */
  signed?: boolean;
  selectOnClick?: boolean;
  selectOnEnter?: boolean;
};

/** A click in a field that already has focus selects its number again. */
const selectOnPress = (input: HTMLInputElement | null): (() => void) | undefined => {
  if (input === null) return undefined;
  const select = (): void => input.select();
  input.addEventListener("click", select);
  return () => input.removeEventListener("click", select);
};

/**
 * The shared NumberField for a stored number. The field works in text, so what is typed stays on
 * screen as typed ("32.0", or "1." on the way to 1.5) for as long as it means the stored number.
 */
export const NumberInput = ({
  label,
  unit,
  value,
  onChange,
  disabled,
  onBlur,
  placeholder,
  signed = false,
  selectOnClick = false,
  selectOnEnter = false
}: Props): JSX.Element => {
  const [draft, setDraft] = useState("");

  return (
    <NumberField
      ref={selectOnClick ? selectOnPress : undefined}
      label={label}
      unit={unit}
      signed={signed}
      placeholder={placeholder}
      disabled={disabled}
      value={numberTextFor(draft, value)}
      onChange={(raw) => {
        const text = cleanNumberText(raw);
        setDraft(text);
        onChange(parseNumberText(text));
      }}
      onFocus={(event) => {
        const { currentTarget: input } = event;
        requestAnimationFrame(() => input.select());
      }}
      onBlur={() => {
        // Leftovers that are not a number, such as a lone "-", don't outlive the edit.
        if (parseNumberText(draft) === undefined) setDraft("");
        onBlur?.();
      }}
      onKeyDown={selectOnEnter ? (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.select();
        }
      } : undefined}
    />
  );
};
