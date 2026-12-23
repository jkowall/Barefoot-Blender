import { useEffect, useRef, useState, type JSX } from "react";
import { Button, NumberRow } from "barefoot-design";
import type { BlendAnalysis } from "../state/session";
import type { SettingsSnapshot } from "../state/settings";
import { calculateMOD } from "../utils/calculations";
import { formatNumber, formatPercentage } from "../utils/format";
import { NumberInput } from "./NumberInput";
import { Notice } from "./Notice";

type Props = {
  analysis: BlendAnalysis | undefined;
  settings: Pick<SettingsSnapshot, "depthUnit" | "defaultMaxPPO2" | "defaultContingencyPPO2">;
  /** Undefined removes the reading. */
  onChange: (analysis: BlendAnalysis | undefined) => void;
};

/** What stops a reading from being saved, or undefined. O2 is required, because the depth comes from it. */
export const analysisProblem = ({ o2, he }: Partial<BlendAnalysis>): string | undefined => {
  if (o2 === undefined) return "Enter the oxygen reading.";
  if (o2 <= 0 || o2 > 100) return "Oxygen has to be above 0% and no more than 100%.";
  if (he !== undefined && (he < 0 || he > 100)) return "Helium has to be between 0% and 100%.";
  if (o2 + (he ?? 0) > 100 + 1e-9) return "Oxygen and helium together can't be more than 100%.";
  return undefined;
};

/** The mix measured in the tank of a saved blend, and how deep it can go. */
export const AnalyzedMix = ({ analysis, settings, onChange }: Props): JSX.Element => {
  const [draft, setDraft] = useState<Partial<BlendAnalysis> | null>(null);
  const [problem, setProblem] = useState<string>();
  const containerRef = useRef<HTMLDivElement>(null);
  const wasOpenRef = useRef(false);
  const isOpen = draft !== null;

  // The button that was pressed is gone, so focus goes to what took its place.
  useEffect(() => {
    if (wasOpenRef.current === isOpen) return;
    wasOpenRef.current = isOpen;
    containerRef.current?.querySelector<HTMLElement>(isOpen ? "input" : "button")?.focus();
  }, [isOpen]);

  const close = (): void => {
    setDraft(null);
    setProblem(undefined);
  };
  const edit = (patch: Partial<BlendAnalysis>): void => {
    setDraft({ ...draft, ...patch });
    setProblem(undefined);
  };

  if (draft !== null) {
    return (
      <div ref={containerRef}>
        <form
          className="analyzed-mix"
          onSubmit={(event) => {
            event.preventDefault();
            const found = analysisProblem(draft);
            setProblem(found);
            if (found !== undefined || draft.o2 === undefined) return;
            onChange({ o2: draft.o2, ...(draft.he !== undefined && { he: draft.he }) });
            close();
          }}
        >
          <NumberRow label="Analyzed mix">
            <NumberInput label="Measured O2" unit="%" value={draft.o2} onChange={(o2) => edit({ o2 })} />
            <NumberInput label="Measured He" unit="%" value={draft.he} onChange={(he) => edit({ he })} />
          </NumberRow>
          <div className="table-note">Leave helium empty if you did not measure it.</div>
          {problem !== undefined && <Notice tone="caution" announce>{problem}</Notice>}
          <div className="reverse-actions">
            <Button type="submit">Save analysis</Button>
            <Button variant="quiet" onClick={close}>Cancel</Button>
            {analysis && (
              <Button
                variant="quiet"
                onClick={() => {
                  onChange(undefined);
                  close();
                }}
              >
                Remove analysis
              </Button>
            )}
          </div>
        </form>
      </div>
    );
  }

  const maxPPO2 = settings.defaultMaxPPO2 ?? 1.4;
  const contingencyPPO2 = settings.defaultContingencyPPO2 ?? 1.6;
  const depth = analysis && calculateMOD(analysis.o2, maxPPO2, contingencyPPO2, settings.depthUnit);
  return (
    <div ref={containerRef} className="analyzed-mix">
      {analysis && depth && (
        <div>
          <div className="history-title">
            Analyzed {formatPercentage(analysis.o2, 2)} O2
            {analysis.he === undefined ? ", helium not measured" : ` / ${formatPercentage(analysis.he, 2)} He`}
          </div>
          <div>
            Maximum depth {formatNumber(depth.mod, 1)} {settings.depthUnit} at PPO2 {maxPPO2}
          </div>
          <div className="table-note">
            Contingency {formatNumber(depth.contingency, 1)} {settings.depthUnit} at PPO2 {contingencyPPO2}
          </div>
        </div>
      )}
      <div className="reverse-actions">
        <Button onClick={() => setDraft(analysis ?? {})}>{analysis ? "Edit analysis" : "Record analysis"}</Button>
      </div>
    </div>
  );
};
