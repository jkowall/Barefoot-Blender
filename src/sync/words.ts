/** Sync's words. Sync is never called a backup, and being offline is never an error. */
import { isNativeApp } from "../utils/platform";
import type { SyncOutcome } from "./run";
import type { SyncView } from "./status";

const PLACE = isNativeApp() ? "app" : "browser";
const changes = (count: number): string => (count === 1 ? "1 change" : `${count} changes`);

export const SYNC = {
  title: "Sync",
  signInNote: "Signing in by itself copies nothing. Once signed in, you choose whether to sync this device.",
  accountHolds: "Once you start syncing, the account also holds copies of your settings, the name you entered, your gases, and your blend history.",
  offer:
    "Syncing copies all your settings, the name you entered, custom gases, and blend history to your account on the server, and brings the account's to this device. The numbers in each tab stay on this device.",
  offerDeletes:
    "Sync is not a backup. A gas or a blend deleted on one device is deleted on every device that syncs, and on the server. The history shows the 30 newest blends from all your devices.",
  start: "Start syncing this device",
  otherTitle: "This device last synced with another account",
  otherBody:
    "Nothing syncs until you choose. Sign out and sign in to the other account to go on with it, or add what is on this device to this account.",
  otherAdd: "Add this device to this account",
  otherConfirmTitle: "Add this device to this account?",
  otherConfirmBody: [
    "The settings, gases, and blends on this device, those that came from the other account included, are copied to the account you are signed in to now, and its own come to this device.",
    "This device then syncs with this account only. The other account keeps what it has."
  ],
  otherConfirm: "Add them",
  running: "Syncing now.",
  lastSynced: "Last synced",
  neverFinished: "The first sync has not finished",
  waiting: "Waiting to be sent",
  now: "Sync now",
  signOutNote: "Signing out stops syncing on this device. What is here stays, and changes wait until you sign in again.",
  notSaved: `This ${PLACE} could not save your last change. Free some space on this device, then make the change again.`,
  heldTitle: "Some changes from your other devices are missing here",
  held: {
    newer: (count: number) => `${changes(count)} from a newer version of the app. Update the app on this device.`,
    ahead: (count: number) =>
      `${changes(count)} dated more than a day in the future. Check the date and time on this device and on the others. Each is used once its date comes.`,
    invalid: (count: number) => `${changes(count)} that the app cannot read.`
  },
  unsentTitle: "Not sent to your other devices",
  unsentReasons: { "too-large": "Too large to send", invalid: "Has a value the app cannot sync" },
  unsentKinds: { setting: "Setting", gas: "Gas", blend: "Blend" } as Readonly<Record<string, string>>,
  offeredTitle: "Your settings changed on another device",
  offeredBody:
    "This device still uses the first value of each. If a pressure or depth unit changes, the numbers you have entered are converted to it.",
  offeredChange: (label: string, from: string, to: string) => `${label}: ${from} to ${to}`,
  take: "Use the new settings"
} as const;

export const OUTCOMES: Readonly<Record<Exclude<SyncOutcome, "done">, string>> = {
  offline: "The server did not answer. Your changes wait on this device, and the app tries again by itself.",
  server: "Syncing failed because of a problem on the server. What is on this device is unchanged, and the app tries again by itself.",
  "rate-limited": "The server asked for a pause. The app tries again by itself.",
  storage: `This ${PLACE} could not save what the server sent, so none of it was used. Free some space on this device. The app tries again by itself.`,
  full: "Your account has no room for more from Blender. Your changes wait on this device, and changes from your other devices still come here. To make room, delete blends you no longer need from Blend History. That deletes them on every device that syncs.",
  "account-changed": "Another tab changed the account, so syncing stopped. The app tries again by itself.",
  off: "Syncing is switched off on the server for now. What is on this device stays.",
  "signed-out": `Syncing is paused, because this ${PLACE} is signed out. Changes wait on this device until you sign in again.`,
  "other-account": `Syncing is paused, because this ${PLACE} is signed in to another account than the one this device last synced with.`
};

export const formatSyncTime = (time: number): string =>
  new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** The line under Account in the menu. */
export const menuLine = (view: SyncView): string => {
  if (view.accountId === undefined) return "Sign in, or manage your account";
  if (view.outcome === "signed-out" || view.outcome === "other-account") return "Syncing is paused";
  if (view.outcome === "storage" || !view.isSaved) return "Not enough space to sync";
  if (view.outcome === "full") return "Your account is full";
  if (view.held.newer + view.held.ahead + view.held.invalid + view.unsent.length > 0) return "Some changes are not synced";
  if (view.outcome === "off") return "Syncing is switched off for now";
  return view.syncedAt === undefined ? SYNC.neverFinished : `${SYNC.lastSynced} ${formatSyncTime(view.syncedAt)}`;
};
