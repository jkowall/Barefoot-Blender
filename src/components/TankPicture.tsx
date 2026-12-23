import { useId, type JSX } from "react";
import type { PressureUnit } from "../state/settings";
import { formatNumber, formatPressure } from "../utils/format";
import { tankLayersOf, type TankStop } from "../utils/tankPicture";
import { toDisplayPressure } from "../utils/units";

type Props = {
  stops: TankStop[];
  pressureUnit: PressureUnit;
  /** Decimals of the pressures, the same as in the plan's list. */
  decimals: number;
  startMix: string;
  /** What the finished fill is, and the gas model it was worked out with. */
  finish: string;
  model: string;
};

// Drawn in 1/16 rem, so the tank and its labels grow together with the person's text size.
const WIDTH = 124;
const ROW_HEIGHT = 56;
const MIN_HEIGHT = 168;
const TANK_LEFT = 4;
const TANK_RIGHT = 74;
const TANK_TOP = 26;
const SHOULDER = 24;

const labelOf = (stop: TankStop): string => {
  if (stop.kind === "start") return "In the tank now";
  if (stop.kind === "bleed") return "Bleed down to";
  return `${stop.kind === "topoff" ? "Top-off with" : "Add"} ${stop.gasName} to`;
};

/** The tank's right edge at a height, which curves in at the shoulder. */
const edgeAt = (y: number): number => {
  const t = Math.sqrt(Math.min(1, Math.max(0, (y - TANK_TOP) / SHOULDER)));
  return TANK_RIGHT - SHOULDER * (1 - t) ** 2;
};

/** The fill plan as a tank, filled in order to each stop. It repeats the plan's list, so it is one image to a screen reader. */
const TankPicture = ({ stops, pressureUnit, decimals, startMix, finish, model }: Props): JSX.Element | null => {
  const id = useId();
  if (stops.length === 0) return null;

  const height = Math.max(MIN_HEIGHT, stops.length * ROW_HEIGHT);
  const rowHeight = height / stops.length;
  const floor = height - 4;
  const yOf = (level: number): number => floor - level * (floor - TANK_TOP);
  const tank = `M${TANK_LEFT} ${floor - 10}V${TANK_TOP + SHOULDER}q0 ${-SHOULDER} ${SHOULDER} ${-SHOULDER}H${TANK_RIGHT - SHOULDER}q${SHOULDER} 0 ${SHOULDER} ${SHOULDER}V${floor - 10}q0 10 -10 10H${TANK_LEFT + 10}q-10 0 -10 -10Z`;
  const layers = tankLayersOf(stops);
  const pressureOf = (stop: TankStop): string => formatPressure(stop.stopPsi, pressureUnit, decimals);
  // Without the unit, which the stop beside it has: a narrow phone has no room for both.
  const changeOf = ({ changePsi }: TankStop): string =>
    `${changePsi < 0 ? "-" : "+"}${formatNumber(Math.abs(toDisplayPressure(changePsi, pressureUnit)), decimals)}`;
  const description = [
    ...stops.map((stop) => (stop.kind === "start" ? `${labelOf(stop)}: ${pressureOf(stop)} of ${startMix}` : `${labelOf(stop)} ${pressureOf(stop)}`)),
    finish
  ].join(". ");

  return (
    <div className="tank-picture-space">
      <div className="tank-picture" role="img" aria-label={`Tank picture. ${description}. ${model}.`}>
        <div className="tank-picture-fill">
          <svg viewBox={`0 0 ${WIDTH} ${height}`} style={{ width: `${WIDTH / 16}rem`, height: `${height / 16}rem` }}>
            <defs>
              <clipPath id={`${id}-tank`}>
                <path d={tank} />
              </clipPath>
              <pattern id={`${id}-topoff`} width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <path className="tank-picture-hatch" d="M1.5 0V7" />
              </pattern>
            </defs>
            <path className="tank-picture-inside" d={tank} />
            <g clipPath={`url(#${id}-tank)`}>
              {layers.map((layer) => (
                <rect
                  key={layer.kind}
                  className={`tank-picture-${layer.kind}`}
                  x={TANK_LEFT}
                  y={yOf(layer.to)}
                  width={TANK_RIGHT - TANK_LEFT}
                  height={yOf(layer.from) - yOf(layer.to)}
                  fill={layer.kind === "topoff" ? `url(#${id}-topoff)` : undefined}
                />
              ))}
              {layers.map((layer) => (
                <path key={layer.kind} className="tank-picture-line" d={`M${TANK_LEFT} ${yOf(layer.to)}H${TANK_RIGHT}`} />
              ))}
            </g>
            {layers.map((layer, index) => {
              const y = Math.min(floor - 3, Math.max(TANK_TOP + 4, yOf(layer.to)));
              return (
                <path
                  key={layer.kind}
                  className="tank-picture-line"
                  d={`M${edgeAt(y)} ${y}H82L100 ${height - (index + 0.5) * rowHeight}H114`}
                />
              );
            })}
            <path className="tank-picture-outline" d={tank} />
            <path className="tank-picture-valve" d="M32 26V17H46V26M24 10H48M39 17V10" />
          </svg>
          <ol className="tank-picture-stops" reversed>
            {[...stops].reverse().map((stop) => (
              <li key={stop.kind} className={stop.kind === "bleed" ? "tank-picture-bleed-stop" : undefined}>
                <span className="tank-picture-label">{labelOf(stop)}</span>
                <span className="tank-picture-values">
                  <strong>{pressureOf(stop)}</strong>
                  <span>{stop.kind === "start" ? startMix : changeOf(stop)}</span>
                </span>
              </li>
            ))}
          </ol>
        </div>
        <div className="tank-picture-finish">
          <span>{finish}</span>
          <span>{model}</span>
        </div>
      </div>
    </div>
  );
};

export default TankPicture;
