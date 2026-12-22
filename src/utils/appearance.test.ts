import { SystemBarsStyle } from "@capacitor/core";
import { describe, expect, test } from "vitest";
import { resolveTheme, systemBarsStyleFor } from "./appearance";

describe("resolveTheme", () => {
  test("follows the device only when asked to", () => {
    expect(resolveTheme("dark", true)).toBe("dark");
    expect(resolveTheme("sunlight", false)).toBe("light-hc");
    expect(resolveTheme("device", true)).toBe("light-hc");
    expect(resolveTheme("device", false)).toBe("dark");
  });
});

test("status bar icons contrast with the theme", () => {
  expect(systemBarsStyleFor("dark")).toBe(SystemBarsStyle.Dark);
  expect(systemBarsStyleFor("light-hc")).toBe(SystemBarsStyle.Light);
});
