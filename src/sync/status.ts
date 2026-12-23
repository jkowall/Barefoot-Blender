/** What the screens show about sync. Small on purpose: the menu reads it in every build. */
import { create } from "zustand";
import type { HeldReason, UnsentReason } from "./records";
import type { SyncOutcome } from "./run";

export type SyncView = {
  /** Undefined until this device syncs. */
  accountId?: string;
  syncedAt?: number;
  running: boolean;
  outcome?: SyncOutcome;
  waiting: number;
  held: Readonly<Record<HeldReason, number>>;
  unsent: readonly { kind: string; name: string; reason: UnsentReason }[];
  /** False when the browser could not save the last change. */
  isSaved: boolean;
  /** Settings another device changed, with what this one had and what it uses now, until the person has seen it. */
  changedElsewhere: readonly { id: string; label: string; from: string; to: string }[];
  /** The appearance is this device's own. */
  isAppearanceHere: boolean;
};

type SyncActions = {
  begin: (accountId: string) => void;
  signedIn: () => void;
  now: () => void;
  settingsSeen: () => void;
  keepAppearanceHere: (here: boolean) => void;
  /** Settings is open: what is typed there is not sent yet, and nothing changes under it. */
  setEditing: (editing: boolean) => void;
};

const nothing = (): void => undefined;

export const useSyncStore = create<SyncView & SyncActions>()(() => ({
  running: false,
  waiting: 0,
  held: { newer: 0, ahead: 0, invalid: 0 },
  unsent: [],
  isSaved: true,
  changedElsewhere: [],
  isAppearanceHere: false,
  begin: nothing,
  signedIn: nothing,
  now: nothing,
  settingsSeen: nothing,
  keepAppearanceHere: nothing,
  setEditing: nothing
}));

const hasIssues = ({ held, unsent }: SyncView): boolean => held.newer + held.ahead + held.invalid + unsent.length > 0;

/** Whether the person has to do something. Being offline is normal and never counts. */
export const needsAttention = (view: SyncView): boolean =>
  view.accountId !== undefined &&
  (hasIssues(view) || !view.isSaved || ["signed-out", "other-account", "storage", "full"].includes(view.outcome ?? ""));
