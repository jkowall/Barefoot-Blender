import { Button, Callout } from "barefoot-design";
import type { JSX } from "react";
import { useSyncStore } from "../sync/status";
import { SYNC } from "../sync/words";

/**
 * Settings another device changed. They wait here for the person, because a unit, a price or a limit
 * gives the numbers already on screen their meaning.
 */
export const OfferedSettings = (): JSX.Element | null => {
  const offered = useSyncStore((state) => state.offered);
  const take = useSyncStore((state) => state.takeSettings);
  if (offered.length === 0) return null;
  return (
    <div className="notice">
      <Callout actions={<Button onClick={take}>{SYNC.take}</Button>} title={SYNC.offeredTitle} tone="info">
        <ul className="offered-settings">
          {offered.map(({ id, label, from, to }) => (
            <li key={id}>{SYNC.offeredChange(label, from, to)}</li>
          ))}
        </ul>
        <p>{SYNC.offeredBody}</p>
      </Callout>
    </div>
  );
};
