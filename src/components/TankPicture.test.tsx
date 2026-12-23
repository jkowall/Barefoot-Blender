import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { tankStopsOf } from "../utils/tankPicture";
import TankPicture from "./TankPicture";

const render = (steps: Parameters<typeof tankStopsOf>[0], startPsi: number, pressureUnit: "psi" | "bar" = "psi"): string =>
  renderToStaticMarkup(
    <TankPicture
      stops={tankStopsOf(steps, startPsi)}
      pressureUnit={pressureUnit}
      decimals={1}
      startMix="21/35"
      finish="Makes 18/45 at 3000 PSI"
      model="Ideal gas"
    />
  );

const air = { kind: "topoff" as const, gasName: "Air", stopPsi: 3000, changePsi: 1149.8 };

describe("TankPicture", () => {
  test("reads out the fill in order and draws a layer for each part", () => {
    const markup = render([{ kind: "helium", gasName: "Helium", stopPsi: 1850.2, changePsi: 1050.2 }, air], 800);

    expect(markup).toContain(
      'aria-label="Tank picture. In the tank now: 800 PSI of 21/35. Add Helium to 1850.2 PSI. Top-off with Air to 3000 PSI. Makes 18/45 at 3000 PSI. Ideal gas."'
    );
    expect(markup.match(/<rect /g)).toHaveLength(3);
    // The labels stand beside their layers, so the last stop comes first.
    expect(markup.indexOf("Top-off with Air to</span>")).toBeLessThan(markup.indexOf("In the tank now</span>"));
  });

  test("starts from the bleed when the tank is bled first", () => {
    const markup = render([{ kind: "bleed", gasName: "Bleed", stopPsi: 857.1, changePsi: -142.9 }, air], 1000);
    expect(markup).toContain("Bleed down to 857.1 PSI");
    expect(markup).toContain("<span>-142.9</span>");
    expect(markup).not.toContain("In the tank now");
  });

  test("follows the pressure unit", () => {
    expect(render([air], 0, "bar")).toContain("206.8 BAR");
  });

  test("draws nothing without a plan", () => {
    expect(render([], 3000)).toBe("");
  });
});
