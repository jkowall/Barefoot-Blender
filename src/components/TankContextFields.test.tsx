import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { checkValue } from "../sync/values";
import { tankWaterVolumeLiters } from "../utils/realGasBlend";
import { fromDisplayPressure, toDisplayPressure } from "../utils/units";
import { tankFromMetric } from "./MetricTankInputs";
import TankContextFields from "./TankContextFields";

describe("TankContextFields", () => {
  test("renders tank inputs without derived PSI or free-liter stats", () => {
    const markup = renderToStaticMarkup(
      <TankContextFields
        pressureUnit="psi"
        tankSizeCuFt={80}
        tankRatedPressurePsi={3000}
        onChange={vi.fn()}
      />
    );

    expect(markup).toContain('Tank Volume</span><span class="bf-sr-only">, in cu ft<');
    expect(markup).toContain('Rated Pressure</span><span class="bf-sr-only">, in PSI<');
    expect(markup).not.toContain("PSI per cu ft");
    expect(markup).not.toContain("Free gas liters");
    expect(markup).not.toContain("free gas liters");
  });

  test("shows a tank stored in cu ft and PSI by its liters and bar in bar mode", () => {
    const markup = renderToStaticMarkup(
      <TankContextFields pressureUnit="bar" tankSizeCuFt={97.03} tankRatedPressurePsi={3364.88} onChange={vi.fn()} />
    );

    expect(markup).toContain('Water Volume</span><span class="bf-sr-only">, in L<');
    expect(markup).toContain('Rated Pressure</span><span class="bf-sr-only">, in BAR<');
    expect(markup).toContain('value="12"');
    expect(markup).toContain('value="232"');
    expect(markup).not.toContain("cu ft");
  });
});

describe("tankFromMetric", () => {
  test("stores a 12 L, 232 bar tank as 97.03 cu ft at 3364.88 PSI", () => {
    expect(tankFromMetric(12, fromDisplayPressure(232, "bar"))).toEqual({ tankSizeCuFt: 97.03, tankRatedPressurePsi: 3364.88 });
  });

  test("gives back the liters and bar entered, and syncs, for every common tank", () => {
    for (const liters of [1.5, 2, 3, 5, 5.7, 7, 8.5, 10, 11.1, 12, 12.2, 15, 18, 20, 24]) {
      for (const bar of [150, 200, 207, 230, 232, 237, 300]) {
        const tank = tankFromMetric(liters, fromDisplayPressure(bar, "bar"));
        expect(tankWaterVolumeLiters(tank.tankSizeCuFt, tank.tankRatedPressurePsi)).toBeCloseTo(liters, 2);
        expect(toDisplayPressure(tank.tankRatedPressurePsi, "bar")).toBeCloseTo(bar, 2);
        expect(checkValue("setting", "tank", { size: tank.tankSizeCuFt, pressure: tank.tankRatedPressurePsi })).toBe("ok");
      }
    }
  });

  test("leaves an AL80 as it was when its volume is put back", () => {
    expect(tankFromMetric(tankWaterVolumeLiters(80, 3000), 3000)).toEqual({ tankSizeCuFt: 80, tankRatedPressurePsi: 3000 });
  });

  test("stays a tank that can sync while a number is half typed", () => {
    const tank = tankFromMetric(3, fromDisplayPressure(2, "bar"));
    expect(checkValue("setting", "tank", { size: tank.tankSizeCuFt, pressure: tank.tankRatedPressurePsi })).toBe("ok");
  });
});
