import { Button, Callout } from "barefoot-design";
import type { JSX } from "react";
import { useSyncStore } from "../sync/status";
import { OUTCOMES, SYNC, formatSyncTime } from "../sync/words";

type SyncPanelProps = {
  /** The account this device is signed in to. */
  accountId: string;
  /** An action on the account is under way. */
  busy: boolean;
  /** Asks before this device leaves the account it last synced with. The dialog is the caller's. */
  onAddToOther: () => void;
};

/** The sync part of the Account dialog. Signing in starts it. The button is for a device where that did not happen. */
export const SyncPanel = ({ accountId, busy, onAddToOther }: SyncPanelProps): JSX.Element => {
  const view = useSyncStore();
  const held = busy || view.running;
  const status = view.running ? (
    <p role="status">{SYNC.running}</p>
  ) : (
    view.outcome !== undefined &&
    view.outcome !== "done" &&
    view.outcome !== "other-account" && (
      <Callout announce title={OUTCOMES[view.outcome]} tone={view.outcome === "offline" ? "info" : "caution"} />
    )
  );

  if (view.accountId === undefined && view.running) {
    return (
      <section className="account-part">
        <h3>{SYNC.title}</h3>
        {status}
      </section>
    );
  }

  if (view.accountId === undefined) {
    return (
      <section className="account-part">
        <h3>{SYNC.title}</h3>
        <p>{SYNC.offer}</p>
        <p>{SYNC.offerDeletes}</p>
        {status}
        <div className="account-buttons">
          <Button disabled={held} onClick={() => view.begin(accountId)}>
            {SYNC.start}
          </Button>
        </div>
      </section>
    );
  }

  if (view.accountId !== accountId) {
    return (
      <section className="account-part">
        <h3>{SYNC.title}</h3>
        {status}
        <Callout
          actions={
            <Button disabled={held} onClick={onAddToOther}>
              {SYNC.otherAdd}
            </Button>
          }
          title={SYNC.otherTitle}
          tone="caution"
        >
          {SYNC.otherBody}
        </Callout>
      </section>
    );
  }

  const { newer, ahead, invalid } = view.held;
  return (
    <section className="account-part">
      <h3>{SYNC.title}</h3>
      {status}
      <dl className="account-times">
        <div>
          <dt>{SYNC.lastSynced}</dt>
          <dd>{view.syncedAt === undefined ? SYNC.neverFinished : formatSyncTime(view.syncedAt)}</dd>
        </div>
        <div>
          <dt>{SYNC.waiting}</dt>
          <dd>{view.waiting}</dd>
        </div>
      </dl>
      {!view.isSaved && <Callout title={SYNC.notSaved} tone="caution" />}
      {newer + ahead + invalid > 0 && (
        <Callout title={SYNC.heldTitle} tone="caution">
          <ul className="account-lines">
            {newer > 0 && <li>{SYNC.held.newer(newer)}</li>}
            {ahead > 0 && <li>{SYNC.held.ahead(ahead)}</li>}
            {invalid > 0 && <li>{SYNC.held.invalid(invalid)}</li>}
          </ul>
        </Callout>
      )}
      {view.unsent.length > 0 && (
        <Callout title={SYNC.unsentTitle} tone="caution">
          <ul className="account-lines">
            {view.unsent.map(({ kind, name, reason }) => (
              <li key={`${kind} ${name}`}>{`${SYNC.unsentKinds[kind] ?? kind} ${name}: ${SYNC.unsentReasons[reason]}`}</li>
            ))}
          </ul>
        </Callout>
      )}
      <div className="account-buttons">
        <Button disabled={held} onClick={view.now}>
          {SYNC.now}
        </Button>
      </div>
      <p className="table-note">{SYNC.signOutNote}</p>
    </section>
  );
};
