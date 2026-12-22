const localeDecimal = (): string =>
  new Intl.NumberFormat().formatToParts(1.1).find((part) => part.type === "decimal")?.value ?? ".";

/**
 * Keeps only what can be part of a number, as a browser's number input does. A comma is a decimal
 * mark only where the device writes numbers that way. Elsewhere it groups thousands and is dropped,
 * so a pasted "3,000" is 3000 and never 3.
 */
export const cleanNumberText = (raw: string, decimal: string = localeDecimal()): string => {
  const pointed = decimal === "," ? raw.replaceAll(",", ".") : raw;
  const kept = pointed.replace(/\u2212/g, "-").replace(/[^\d.-]/g, "");
  const negative = kept.startsWith("-");
  const digits = kept.replaceAll("-", "");
  const point = digits.indexOf(".");
  const single = point === -1 ? digits : digits.slice(0, point + 1) + digits.slice(point + 1).replaceAll(".", "");
  return (negative ? "-" : "") + single;
};

/** The number the text means, or undefined while it isn't one yet: "", "-" and ".". */
export const parseNumberText = (text: string): number | undefined =>
  /\d/.test(text) ? Number(text) : undefined;

/** What a field shows: the typed text while it still means the stored value, else the stored value. */
export const numberTextFor = (draft: string, value: number | undefined): string =>
  parseNumberText(draft) === value ? draft : value === undefined ? "" : String(value);
