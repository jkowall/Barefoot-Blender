import { afterEach, expect, test, vi } from "vitest";
import { startClockStrip } from "./clockStrip";

afterEach(() => vi.unstubAllGlobals());

const start = () => {
  const viewport = Object.assign(new EventTarget(), { scale: 1, offsetTop: 0 });
  const styles = new Map<string, string>();
  vi.stubGlobal("window", { visualViewport: viewport });
  vi.stubGlobal("document", {
    documentElement: { style: { setProperty: (name: string, value: string) => styles.set(name, value) } }
  });
  startClockStrip();
  const slidAfter = (event: "resize" | "scroll", change: { scale?: number; offsetTop: number }): string | undefined => {
    Object.assign(viewport, change);
    viewport.dispatchEvent(new Event(event));
    return styles.get("--page-slid");
  };
  return slidAfter;
};

test("the strip follows the page when the keyboard opens, scrolls and closes", () => {
  const slidAfter = start();
  expect(slidAfter("resize", { offsetTop: 151.7 })).toBe("151.7px");
  expect(slidAfter("scroll", { offsetTop: 24 })).toBe("24px");
  expect(slidAfter("resize", { offsetTop: 0 })).toBe("0px");
});

test("pinch zoom and a bounce past the top don't move the strip", () => {
  const slidAfter = start();
  expect(slidAfter("scroll", { scale: 1.5, offsetTop: 80 })).toBe("0px");
  expect(slidAfter("scroll", { scale: 1, offsetTop: -12 })).toBe("0px");
});

test("a browser without a visual viewport is left alone", () => {
  vi.stubGlobal("window", {});
  expect(startClockStrip).not.toThrow();
});
