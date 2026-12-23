import { describe, expect, test } from "vitest";
import { calculateRealGasStandardBlend } from "./realGasBlend";
import { realGasTankSteps, tankLayersOf, tankStopsOf } from "./tankPicture";

const helium = { kind: "helium" as const, gasName: "Helium", stopPsi: 1800, changePsi: 1000 };
const air = { kind: "topoff" as const, gasName: "Air", stopPsi: 3000, changePsi: 1200 };

describe("tankStopsOf", () => {
  test("starts with the gas already in the tank", () => {
    expect(tankStopsOf([helium, air], 800).map((stop) => [stop.kind, stop.stopPsi])).toEqual([
      ["start", 800],
      ["helium", 1800],
      ["topoff", 3000]
    ]);
  });

  test("leaves out the start of an empty tank and of one that is bled first", () => {
    const bleed = { kind: "bleed" as const, gasName: "Bleed", stopPsi: 500, changePsi: -500 };
    expect(tankStopsOf([helium, air], 0)).toEqual([helium, air]);
    expect(tankStopsOf([bleed, air], 1000)).toEqual([bleed, air]);
  });

  test("has nothing to draw without steps", () => {
    expect(tankStopsOf([], 3000)).toEqual([]);
  });
});

describe("realGasTankSteps", () => {
  test("starts with the corrected bleed when the plan needs one", () => {
    const plan = calculateRealGasStandardBlend(
      { pressureUnit: "psi" },
      { startO2: 21, startHe: 35, startPressure: 1000, targetO2: 32, targetHe: 10, targetPressure: 3000, topGasId: "air" },
      { id: "air", name: "Air", o2: 21, he: 0 }
    );
    expect(plan.bleed).toBeDefined();
    const stops = tankStopsOf(realGasTankSteps(plan), 1000);
    expect(stops[0]).toMatchObject({ kind: "bleed", stopPsi: plan.bleed?.stopPressurePsi, changePsi: plan.bleed?.pressureChangePsi });
    expect(stops.slice(1).map((stop) => stop.stopPsi)).toEqual(plan.steps.map((step) => step.stopPressurePsi));
  });
});

describe("tankLayersOf", () => {
  test("stacks the layers up to a full tank, in proportion to their pressure", () => {
    const layers = tankLayersOf(tankStopsOf([helium, air], 600));
    expect(layers.map((layer) => [layer.from, layer.to])).toEqual([[0, 0.2], [0.2, 0.6], [0.6, 1]]);
  });

  test("keeps the gas that stays after a bleed, and nothing after a bleed to empty", () => {
    const bledTo = (stopPsi: number) => tankLayersOf([{ kind: "bleed", gasName: "Bleed", stopPsi, changePsi: -100 }, air])[0];
    expect(bledTo(1500)).toEqual({ kind: "bleed", from: 0, to: 0.5 });
    expect(bledTo(0)).toEqual({ kind: "bleed", from: 0, to: 0 });
  });

  test("never draws a layer upside down when a colder stage ends lower", () => {
    const layers = tankLayersOf([{ ...helium, stopPsi: 1500 }, { ...air, stopPsi: 1200 }]);
    expect(layers[1]).toEqual({ kind: "topoff", from: 0.8, to: 0.8 });
  });
});
