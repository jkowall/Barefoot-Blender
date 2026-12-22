import { describe, expect, test } from "vitest";
import { cleanNumberText, numberTextFor, parseNumberText } from "./numberText";

describe("cleanNumberText", () => {
  test("never turns a grouped thousand into a small number", () => {
    expect(parseNumberText(cleanNumberText("3,000", "."))).toBe(3000);
  });

  test("reads a comma as the decimal mark where the device writes it that way", () => {
    expect(cleanNumberText("20,95", ",")).toBe("20.95");
    expect(cleanNumberText("20.95", ",")).toBe("20.95");
  });

  test("drops letters, spaces and repeated marks, and keeps a leading minus", () => {
    expect(cleanNumberText("3000 psi", ".")).toBe("3000");
    expect(cleanNumberText("1.2.3", ".")).toBe("1.23");
    expect(cleanNumberText("-5", ".")).toBe("-5");
    expect(cleanNumberText("\u22125", ".")).toBe("-5");
    expect(cleanNumberText("5-", ".")).toBe("5");
  });
});

describe("parseNumberText", () => {
  test("is undefined until there is a digit", () => {
    for (const text of ["", "-", ".", "-."]) expect(parseNumberText(text)).toBeUndefined();
  });

  test("reads partial decimals", () => {
    expect(parseNumberText("1.")).toBe(1);
    expect(parseNumberText(".5")).toBe(0.5);
    expect(parseNumberText("-0.5")).toBe(-0.5);
  });
});

describe("numberTextFor", () => {
  test("keeps what was typed while it means the stored value", () => {
    expect(numberTextFor("32.0", 32)).toBe("32.0");
    expect(numberTextFor("1.", 1)).toBe("1.");
    expect(numberTextFor("-", undefined)).toBe("-");
  });

  test("shows the stored value once it differs from the text", () => {
    expect(numberTextFor("150", 100)).toBe("100");
    expect(numberTextFor("", 21)).toBe("21");
    expect(numberTextFor("32", undefined)).toBe("");
  });
});
