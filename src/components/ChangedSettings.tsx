import { Button, Callout } from "barefoot-design";
import type { JSX } from "react";
import { useSyncStore } from "../sync/status";
import { SYNC } from "../sync/words";

/**
 * Settings another device changed. They are in use already. The person is told, because a unit, a price
 * or a limit gives the numbers on screen their meaning.
 */
export const ChangedSettings = (): JSX.Element | null => {
  const changed = useSyncStore((state) => state.changedElsewhere);
  const seen = useSyncStore((state) => state.settingsSeen);
  if (changed.length === 0) return null;
  return (
    <div className="notice">
      <Callout actions={<Button onClick={seen}>{SYNC.changedSeen}</Button>} announce title={SYNC.changedTitle} tone="info">
        <ul className="changed-settings">
          {changed.map(({ id, label, from, to }) => (
            <li key={id}>{SYNC.changedLine(label, from, to)}</li>
          ))}
        </ul>
        <p>{SYNC.changedBody}</p>
      </Callout>
    </div>
  );
};
