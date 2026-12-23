import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import type { BlendAnalysis } from "../state/session";
import { AnalyzedMix, analysisProblem } from "./AnalyzedMix";

const render = (analysis?: BlendAnalysis, settings: Partial<Parameters<typeof AnalyzedMix>[0]["settings"]> = {}): string =>
  renderToStaticMarkup(
    <AnalyzedMix
      analysis={analysis}
      settings={{ depthUnit: "ft", defaultMaxPPO2: 1.4, defaultContingencyPPO2: 1.6, ...settings }}
      onChange={vi.fn()}
    />
  );

describe("AnalyzedMix", () => {
  test("shows no depth before the tank is analyzed", () => {
    expect(render()).toContain("Record analysis");
    expect(render()).not.toContain("Maximum depth");
  });

  test("takes the depth from the measured oxygen", () => {
    const markup = render({ o2: 32, he: 0 });
    expect(markup).toContain("Analyzed 32% O2 / 0% He");
    expect(markup).toMatch(/Maximum depth 11\d(\.\d)? ft at PPO2 1\.4/);
    expect(markup).toMatch(/Contingency 13\d(\.\d)? ft at PPO2 1\.6/);
  });

  test("follows the depth unit and the PPO2 limits in Settings", () => {
    expect(render({ o2: 32 }, { depthUnit: "m", defaultMaxPPO2: 1.2 })).toMatch(/Maximum depth 2\d(\.\d)? m at PPO2 1\.2/);
  });

  test("says so when helium was not measured", () => {
    expect(render({ o2: 31.85 })).toContain("Analyzed 31.85% O2, helium not measured");
  });
});

describe("analysisProblem", () => {
  test.each([
    [{ o2: 32 }, true],
    [{ o2: 100, he: 0 }, true],
    [{ o2: 18.2, he: 44.6 }, true],
    [{ he: 45 }, false],
    [{ o2: 0, he: 45 }, false],
    [{ o2: 140 }, false],
    [{ o2: 20, he: -1 }, false],
    [{ o2: 60, he: 60 }, false]
  ])("%o can be saved: %s", (reading, isGood) => {
    expect(analysisProblem(reading) === undefined).toBe(isGood);
  });
});
