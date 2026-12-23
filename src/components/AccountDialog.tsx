import { Button, Callout, CloseIcon, ConfirmDialog, DeleteIcon, DialogFrame, IconButton, SegmentedChoice, Toggle } from "barefoot-design";
import { useCallback, useEffect, useId, useRef, useState, type JSX } from "react";
import {
  ACCOUNT,
  ACTION_MESSAGES,
  EMAIL,
  FAILURE_MESSAGES,
  OUTCOME_MESSAGES,
  PROVIDERS,
  clearAccountOutcome,
  confirmUrl,
  createAccountClient,
  forgetEmailChoice,
  holdEmailChoice,
  listIsFor,
  peekAccountOutcome,
  readEmailChoice,
  startUrl,
  type AccountEmails,
  type AccountResult,
  type AccountSession,
  type Provider
} from "../auth";
import { EMAIL_WORDING } from "../auth/words";
import { nativeClientOptions, startNativeSignIn } from "../auth/native";
import { useSyncStore } from "../sync/status";
import { OUTCOMES, SYNC } from "../sync/words";
import { isNativeApp } from "../utils/platform";
import { SyncPanel } from "./SyncPanel";
import "./AccountDialog.css";

const native = isNativeApp();
const client = createAccountClient(native ? nativeClientOptions : {});

type Names = Readonly<Record<Provider, string>>;

type View =
  | { kind: "checking"; again: boolean }
  | { kind: "unavailable" }
  | { kind: "unreachable" }
  // The sign-in changed between the two reads, so what they say cannot be put together.
  | { kind: "changed" }
  | { kind: "signed-out"; names: Names; sync: boolean }
  | {
      kind: "signed-in";
      names: Names;
      // Whether this build syncs and the server takes records.
      sync: boolean;
      accountId: string;
      // The session this view shows. Every write names it, so it cannot act on another account.
      sessionId: string;
      // Whether the sign-in is recent enough to link a method or delete the account.
      confirmed: boolean;
      providers: readonly Provider[];
      // Missing from a server that keeps no addresses.
      email?: AccountEmails;
      sessions: readonly AccountSession[] | "failed";
    };

type Message = (typeof OUTCOME_MESSAGES)[keyof typeof OUTCOME_MESSAGES];

/**
 * Tells the account what the person chose on the sign-in screen. Without that, one that was never told
 * of the choice is told by this dialog, which shows it on. The server lets no default undo a choice.
 */
const settleEmailChoice = async (email: AccountEmails | undefined, sessionId: string): Promise<AccountEmails | undefined> => {
  if (email === undefined) return undefined;
  const made = readEmailChoice();
  if (made === null && email.wantsEmail !== null) return email;
  const stored = await client.chooseEmail(made ?? { wanted: true, chosen: false }, EMAIL_WORDING, sessionId);
  if (!stored.ok) return email;
  forgetEmailChoice();
  return stored.value;
};

/**
 * What the account server says now. No answer to the health check reads as not available, unless this
 * dialog has heard that accounts are on: then it is a server that did not answer, which can be asked
 * again. Coming back from a provider is hearing it too.
 */
const readView = async (seenOnRef: { current: boolean }): Promise<View> => {
  const { accounts, sync: serverSyncs, names } = await client.health();
  const sync = __SYNC__ && serverSyncs;
  if (accounts === "off") return { kind: "unavailable" };
  if (accounts === "no-answer") return { kind: seenOnRef.current ? "unreachable" : "unavailable" };
  seenOnRef.current = true;
  const session = await client.session();
  if (!session.ok) return { kind: session.failure === "unavailable" ? "unavailable" : "unreachable" };
  if (!session.value.signedIn) return { kind: "signed-out", names, sync };
  const sessions = await client.sessions();
  // The session can end between the two requests: then this browser is signed out, not signed in with a
  // list that failed.
  if (!sessions.ok && sessions.failure === "signed-out") return { kind: "signed-out", names, sync };
  if (!sessions.ok && sessions.failure === "unavailable") return { kind: "unavailable" };
  // Another tab can replace the shared cookie between the two requests: the list is then another
  // session's, and is never shown beside this one's sign-in methods.
  if (sessions.ok && !listIsFor(sessions.value, session.value.sessionId)) return { kind: "changed" };
  return {
    kind: "signed-in",
    names,
    sync,
    accountId: session.value.accountId,
    sessionId: session.value.sessionId,
    confirmed: session.value.confirmed,
    providers: session.value.providers,
    email: await settleEmailChoice(session.value.email, session.value.sessionId),
    sessions: sessions.ok ? sessions.value : "failed"
  };
};

const formatTime = (time: number): string =>
  new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

type EmailPartProps = {
  email: AccountEmails;
  names: Names;
  providers: readonly Provider[];
  busy: boolean;
  onAdd: () => void;
  onChoose: (wanted: boolean) => void;
  onContact: (email: AccountEmails["emails"][number]) => void;
};

const EmailPart = ({ email, names, providers, busy, onAdd, onChoose, onContact }: EmailPartProps): JSX.Element => {
  const { emails, contact, wantsEmail } = email;
  // Apple gives the address only at the very first sign-in, so asking it again would bring nothing.
  const canAdd = providers.includes("google") && !emails.some(({ provider }) => provider === "google");
  return (
    <section className="account-part">
      <h3>{EMAIL.title}</h3>
      {emails.length === 0 && <p>{EMAIL.none}</p>}
      {emails.map(({ provider, address, relay }) => (
        <div key={provider}>
          <p className="account-name account-address">{address}</p>
          <p className="table-note">{[EMAIL.from(names[provider]), ...(relay ? [EMAIL.relay] : [])].join(". ")}</p>
        </div>
      ))}
      {canAdd && (
        <>
          <div className="account-buttons">
            <Button disabled={busy} onClick={onAdd}>
              {EMAIL.add(names.google)}
            </Button>
          </div>
          <p className="table-note">{EMAIL.addHint}</p>
        </>
      )}
      {emails.length > 1 && contact !== null && (
        <SegmentedChoice
          label={EMAIL.contactTitle}
          onChange={(picked) => {
            const chosen = emails.find(({ provider }) => provider === picked);
            if (!busy && chosen !== undefined) onContact(chosen);
          }}
          options={emails.map(({ provider }) => ({ value: provider, label: names[provider] }))}
          value={contact}
        />
      )}
      <Toggle checked={wantsEmail === true} description={EMAIL.description} disabled={busy} label={EMAIL.label} onChange={onChoose} />
    </section>
  );
};

type AccountDialogProps = { onClose: () => void };

/**
 * Sign-in and the account. It reads the account when it opens and after every action. Sign-in is a
 * full-page navigation to the server, or in the iOS and Android apps a page in the phone's browser.
 * Coming back signed in starts syncing.
 */
const AccountDialog = ({ onClose }: AccountDialogProps): JSX.Element => {
  const titleId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [view, setView] = useState<View>({ kind: "checking", again: false });
  const [busy, setBusy] = useState(false);
  // The session the delete confirmation was opened for. It shows only while the view shows that session.
  const [confirmingFor, setConfirmingFor] = useState<string | null>(null);
  // The account the person is asked about adding this device to.
  const [addingTo, setAddingTo] = useState<string | null>(null);
  const [cameBackWith] = useState(peekAccountOutcome);
  // The person chose something that needs a recent sign-in, and is asked for one.
  const [askingAgain, setAskingAgain] = useState(cameBackWith === "confirm-first" || cameBackWith === "confirm-other");
  // On until the person turns it off, on the sign-in screen or later in the account.
  const [emailChoice, setEmailChoice] = useState({ wanted: true, chosen: false });
  const isPaired = useSyncStore((state) => state.accountId !== undefined);
  // Each message has its own key, so one that reads the same as the last is still announced.
  const [message, setMessage] = useState<{ value: Message; key: number } | null>(
    cameBackWith === undefined ? null : { value: OUTCOME_MESSAGES[cameBackWith], key: 0 }
  );
  const seenOnRef = useRef(cameBackWith !== undefined && cameBackWith !== "unavailable");
  // The latest read: an older one that answers late is dropped, as is one that outlives the dialog.
  const latestReadRef = useRef(0);

  const refresh = useCallback(async (): Promise<void> => {
    const ticket = ++latestReadRef.current;
    const next = await readView(seenOnRef);
    if (ticket === latestReadRef.current) {
      setView(next);
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    clearAccountOutcome();
    void refresh();
    // In the iOS and Android apps a sign-in comes back without a reload.
    if (__SYNC__ && cameBackWith === "signed-in") useSyncStore.getState().signedIn();
    else if (__SYNC__ && cameBackWith !== undefined) useSyncStore.getState().now();
    // Back from a provider's page can restore this page from the browser's cache as it was left, with the
    // buttons held. What it shows may be long out of date, so it is read again.
    const restored = (event: PageTransitionEvent): void => {
      if (!event.persisted) return;
      setConfirmingFor(null);
      setAddingTo(null);
      setView({ kind: "checking", again: true });
      void refresh();
    };
    window.addEventListener("pageshow", restored);
    return () => {
      window.removeEventListener("pageshow", restored);
      latestReadRef.current += 1;
    };
  }, [cameBackWith, refresh]);

  const readAgain = (): void => {
    headingRef.current?.focus();
    setView({ kind: "checking", again: true });
    void refresh();
  };

  // Whatever the answer, the old view gives way to a fresh read: its controls may no longer apply.
  const act = async <T,>(run: () => Promise<AccountResult<T>>, done: string): Promise<void> => {
    setBusy(true);
    const result = await run();
    setAskingAgain(!result.ok && result.failure === "confirm-first");
    setMessage((last) => ({
      value: result.ok ? { tone: "info", text: done } : { tone: "caution", text: FAILURE_MESSAGES[result.failure] },
      key: (last?.key ?? 0) + 1
    }));
    readAgain();
    // Signing out or deleting the account pauses sync, and the menu says so.
    if (__SYNC__) useSyncStore.getState().now();
  };

  // With the session this view shows, links the provider to its account, or confirms it, and no other.
  const signIn = (provider: Provider, { link, confirm }: { link?: string; confirm?: string } = {}): void => {
    if (view.kind === "signed-out" && !holdEmailChoice(emailChoice)) {
      setMessage((last) => ({ value: { tone: "caution", text: EMAIL.notStored }, key: (last?.key ?? 0) + 1 }));
      return;
    }
    setBusy(true);
    if (!native) {
      window.location.assign(confirm === undefined ? startUrl(provider, link) : confirmUrl(provider, confirm));
      return;
    }
    // The app reopens this dialog when the browser comes back or is closed (App.tsx).
    startNativeSignIn(provider, { link, confirm }).catch(() => {
      setMessage((last) => ({ value: OUTCOME_MESSAGES.failed, key: (last?.key ?? 0) + 1 }));
      setBusy(false);
    });
  };

  const askAgain = (): void => {
    setMessage(null);
    setAskingAgain(true);
    headingRef.current?.focus();
  };

  const problem = view.kind === "unreachable" || view.kind === "changed" ? view.kind : null;

  return (
    <>
      <DialogFrame open presentation="modal" onCancel={onClose} titleId={titleId} focusSelector="[data-account-title]">
        <div className="bf-dialog__panel">
          <header className="bf-dialog__header">
            <h2 className="bf-dialog__title" data-account-title="" id={titleId} ref={headingRef} tabIndex={-1}>
              {ACCOUNT.title}
            </h2>
            <IconButton icon={<CloseIcon />} label={ACCOUNT.close} onClick={onClose} variant="quiet" />
          </header>

          <div className="account-content">
            {message !== null && (
              <Callout announce key={message.key} title={message.value.text} tone={message.value.tone} />
            )}
            {view.kind === "signed-in" && askingAgain && (
              <Callout
                actions={
                  <>
                    {view.providers.map((provider) => (
                      <Button disabled={busy} key={provider} onClick={() => signIn(provider, { confirm: view.sessionId })}>
                        {ACCOUNT.confirmWith(view.names[provider])}
                      </Button>
                    ))}
                    <Button disabled={busy} onClick={() => setAskingAgain(false)} variant="quiet">
                      {ACCOUNT.confirmCancel}
                    </Button>
                  </>
                }
                announce
                title={ACCOUNT.confirmFirstTitle}
                tone="info"
              >
                {ACCOUNT.confirmFirstBody}
              </Callout>
            )}
            {view.kind === "checking" && <p role="status">{view.again ? ACCOUNT.rereading : ACCOUNT.checking}</p>}
            {view.kind === "unavailable" && <p>{ACCOUNT.unavailable}</p>}
            {problem !== null && (
              <Callout
                actions={<Button onClick={readAgain}>{ACCOUNT.tryAgain}</Button>}
                title={problem === "changed" ? ACCOUNT.changedTitle : ACCOUNT.unreachableTitle}
                tone="caution"
              >
                {problem === "changed" ? ACCOUNT.changedBody : ACCOUNT.unreachableBody}
              </Callout>
            )}

            {view.kind === "signed-out" && (
              <>
                <p>{ACCOUNT.intro}</p>
                {view.sync || isPaired ? (
                  <>
                    <p>{SYNC.signInStarts}</p>
                    <p>{SYNC.offerDeletes}</p>
                  </>
                ) : (
                  <p>{ACCOUNT.recordsStay}</p>
                )}
                {isPaired && <p>{`${OUTCOMES["signed-out"]} ${SYNC.signInOther}`}</p>}
                <Toggle
                  checked={emailChoice.wanted}
                  description={EMAIL.description}
                  disabled={busy}
                  label={EMAIL.label}
                  onChange={(wanted) => setEmailChoice({ wanted, chosen: true })}
                />
                <div className="account-buttons">
                  {PROVIDERS.map((provider) => (
                    <Button disabled={busy} key={provider} onClick={() => signIn(provider)}>
                      {ACCOUNT.signIn(view.names[provider])}
                    </Button>
                  ))}
                </div>
                <p className="table-note">{ACCOUNT.signInHint}</p>
              </>
            )}

            {view.kind === "signed-in" && (
              <>
                {view.sync || isPaired ? (
                  <SyncPanel accountId={view.accountId} busy={busy} onAddToOther={() => setAddingTo(view.accountId)} />
                ) : (
                  <p>{ACCOUNT.recordsStay}</p>
                )}

                {view.email !== undefined && (
                  <EmailPart
                    busy={busy}
                    email={view.email}
                    names={view.names}
                    onAdd={() => signIn("google", { confirm: view.sessionId })}
                    onChoose={(wanted) =>
                      void act(
                        () => client.chooseEmail({ wanted, chosen: true }, EMAIL_WORDING, view.sessionId),
                        wanted ? ACTION_MESSAGES.emailOn : ACTION_MESSAGES.emailOff
                      )
                    }
                    onContact={({ provider, address }) =>
                      void act(() => client.chooseContact(provider, view.sessionId), ACTION_MESSAGES.contact(address))
                    }
                    providers={view.providers}
                  />
                )}

                <section className="account-part">
                  <h3>{ACCOUNT.methodsTitle}</h3>
                  <ul className="account-list">
                    {PROVIDERS.map((provider) => {
                      const linked = view.providers.includes(provider);
                      const name = view.names[provider];
                      return (
                        <li className="account-item" key={provider}>
                          <span className="account-name">{name}</span>
                          <span className="account-state">{linked ? ACCOUNT.linked : ACCOUNT.notLinked}</span>
                          {!linked && (
                            <Button disabled={busy} onClick={() => (view.confirmed ? signIn(provider, { link: view.sessionId }) : askAgain())}>
                              {ACCOUNT.link(name)}
                            </Button>
                          )}
                          {linked && view.providers.length > 1 && (
                            <Button
                              disabled={busy}
                              onClick={() =>
                                void act(() => client.unlink(provider, view.sessionId), ACTION_MESSAGES.unlinked(name))
                              }
                            >
                              {ACCOUNT.unlink(name)}
                            </Button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  {view.providers.length === 1 && <p className="table-note">{ACCOUNT.unlinkHint}</p>}
                </section>

                <section className="account-part">
                  <h3>{ACCOUNT.sessionsTitle}</h3>
                  {view.sessions === "failed" ? (
                    <p>{ACCOUNT.sessionsFailed}</p>
                  ) : (
                    <ul className="account-list">
                      {view.sessions.map((session) => (
                        <li className="account-item" key={session.id}>
                          <div className="account-session">
                            <span className="account-name">
                              {session.current ? ACCOUNT.thisBrowser : ACCOUNT.otherSession}
                            </span>
                            <dl className="account-times">
                              <div>
                                <dt>{ACCOUNT.signedInAt}</dt>
                                <dd>{formatTime(session.createdAt)}</dd>
                              </div>
                              <div>
                                <dt>{ACCOUNT.lastUsed}</dt>
                                <dd>{formatTime(session.lastSeenAt)}</dd>
                              </div>
                              <div>
                                <dt>{ACCOUNT.endsAt}</dt>
                                <dd>{formatTime(session.expiresAt)}</dd>
                              </div>
                            </dl>
                          </div>
                          {!session.current && (
                            <Button
                              disabled={busy}
                              onClick={() =>
                                void act(
                                  () => client.endSession(session.id, view.sessionId),
                                  ACTION_MESSAGES.sessionEnded
                                )
                              }
                            >
                              {ACCOUNT.endSession}
                            </Button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="table-note">{ACCOUNT.sessionsIntro}</p>
                </section>

                <div className="account-buttons">
                  <Button
                    disabled={busy}
                    onClick={() => void act(() => client.signOut(view.sessionId), ACTION_MESSAGES.signedOut)}
                  >
                    {ACCOUNT.signOut}
                  </Button>
                  <Button
                    disabled={busy}
                    icon={<DeleteIcon />}
                    onClick={() => (view.confirmed ? setConfirmingFor(view.sessionId) : askAgain())}
                    variant="destructive"
                  >
                    {ACCOUNT.deleteButton}
                  </Button>
                </div>
                <p className="table-note">{ACCOUNT.deleteIntro}</p>
              </>
            )}
          </div>
        </div>
      </DialogFrame>

      <ConfirmDialog
        body={ACCOUNT.confirmBody.map((line) => (
          <p key={line}>{line}</p>
        ))}
        confirmIcon={<DeleteIcon />}
        confirmLabel={ACCOUNT.confirmLabel}
        confirmTone="irreversible"
        onCancel={() => setConfirmingFor(null)}
        onConfirm={() => {
          const shown = confirmingFor;
          setConfirmingFor(null);
          const hadApple = view.kind === "signed-in" && view.providers.includes("apple");
          if (shown !== null) void act(() => client.deleteAccount(shown), hadApple ? ACTION_MESSAGES.deletedWithApple : ACTION_MESSAGES.deleted);
        }}
        open={view.kind === "signed-in" && confirmingFor === view.sessionId}
        title={ACCOUNT.confirmTitle}
      />
      <ConfirmDialog
        body={SYNC.otherConfirmBody.map((line) => (
          <p key={line}>{line}</p>
        ))}
        confirmLabel={SYNC.otherConfirm}
        onCancel={() => setAddingTo(null)}
        onConfirm={() => {
          if (addingTo !== null) useSyncStore.getState().begin(addingTo);
          setAddingTo(null);
        }}
        open={view.kind === "signed-in" && addingTo === view.accountId}
        title={SYNC.otherConfirmTitle}
      />
    </>
  );
};

export default AccountDialog;
