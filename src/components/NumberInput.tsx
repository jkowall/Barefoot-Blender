import { useEffect, useRef, useState, type JSX } from "react";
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
  className?: string;
  /** The value can be negative, so phones need a keyboard with a minus sign. */
  signed?: boolean;
  selectOnClick?: boolean;
  selectOnEnter?: boolean;
};

const selectInput = (target: EventTarget): void => {
  if (target instanceof HTMLInputElement) target.select();
};

/**
 * The shared NumberField for a stored number. The field works in text, so what is typed stays on
 * screen as typed ("32.0", or "1." on the way to 1.5) for as long as it means the stored number.
 * Focus, blur and Enter are caught as they bubble, because NumberField has no props for them.
 */
export const NumberInput = ({
  label,
  unit,
  value,
  onChange,
  disabled,
  onBlur,
  placeholder,
  className,
  signed = false,
  selectOnClick = false,
  selectOnEnter = false
}: Props): JSX.Element => {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState("");

  // NumberField always asks for the decimal keypad, which has no minus key on iPhone, and has no placeholder.
  useEffect(() => {
    const input = wrapperRef.current?.querySelector("input");
    if (!input) return;
    input.inputMode = signed ? "text" : "decimal";
    input.placeholder = placeholder ?? "";
  }, [signed, placeholder]);

  return (
    <div
      ref={wrapperRef}
      className={`number-input ${className ?? ""}`}
      onFocus={(event) => {
        const { target } = event;
        requestAnimationFrame(() => selectInput(target));
      }}
      onClick={selectOnClick ? (event) => selectInput(event.target) : undefined}
      onBlur={() => {
        // Leftovers that are not a number, such as a lone "-", don't outlive the edit.
        if (parseNumberText(draft) === undefined) setDraft("");
        onBlur?.();
      }}
      onKeyDown={selectOnEnter ? (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          selectInput(event.target);
        }
      } : undefined}
    >
      <NumberField
        label={label}
        unit={unit}
        disabled={disabled}
        value={numberTextFor(draft, value)}
        onChange={(raw) => {
          const text = cleanNumberText(raw);
          setDraft(text);
          onChange(parseNumberText(text));
        }}
      />
    </div>
  );
};
