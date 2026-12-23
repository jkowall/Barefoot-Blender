import type { BlendStep } from "./calculations";
import type { RealGasBlendResult } from "./realGasBlend";

/** One part of the fill: what is in the tank first, then each step of the plan. */
export type TankStop = {
  kind: "start" | BlendStep["kind"];
  gasName: string;
  /** Tank pressure once this part is done. */
  stopPsi: number;
  /** Pressure this part adds, or takes away for a bleed. */
  changePsi: number;
};

type PlanStep = Pick<TankStop, "gasName" | "changePsi" | "stopPsi"> & { kind: BlendStep["kind"] };

/** An empty tank has no first part. Neither has one that is bled first, as part of its gas leaves again. */
export const tankStopsOf = (steps: PlanStep[], startPsi: number): TankStop[] =>
  steps.length === 0 || startPsi <= 0 || steps[0].kind === "bleed"
    ? steps
    : [{ kind: "start", gasName: "", stopPsi: startPsi, changePsi: 0 }, ...steps];

/** A corrected plan's steps, which hold its bleed apart from the gases it adds. */
export const realGasTankSteps = ({ bleed, steps }: Pick<RealGasBlendResult, "bleed" | "steps">): PlanStep[] => [
  ...(bleed ? [{ kind: "bleed" as const, gasName: "", stopPsi: bleed.stopPressurePsi, changePsi: bleed.pressureChangePsi }] : []),
  ...steps.map((step) => ({
    kind: step.kind,
    gasName: step.gasName,
    stopPsi: step.stopPressurePsi,
    changePsi: step.pressureChangePsi
  }))
];

export type TankLayer = {
  kind: TankStop["kind"];
  /** Fractions of the drawn tank's height, from its floor. */
  from: number;
  to: number;
};

/** The tank is drawn full at the highest stop. A layer has no height where a colder stage ends below the stop before it. */
export const tankLayersOf = (stops: TankStop[]): TankLayer[] => {
  const fullPsi = Math.max(0, ...stops.map((stop) => stop.stopPsi));
  const level = (psi: number): number => (fullPsi > 0 ? Math.max(0, psi) / fullPsi : 0);
  return stops.map((stop, index) => {
    const to = level(stop.stopPsi);
    const from = index === 0 ? 0 : level(stops[index - 1].stopPsi);
    return { kind: stop.kind, from: Math.min(from, to), to };
  });
};
