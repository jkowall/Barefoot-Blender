/**
 * The Account dialog's words. Nothing here says that signing in copies or syncs anything: that is
 * `src/sync/words.ts`, for a build and a server that sync. `words.test.ts` holds that line.
 */
import type { MessageTone } from "barefoot-design";
import { isNativeApp } from "../utils/platform";
import type { AccountFailure, AccountOutcome } from "./types";

/**
 * What the person signs in on. The provider names are not here: the server gives them, because
 * scripts/verify-ios-store-copy.mjs keeps some of them out of the iOS build.
 */
const PLACE = isNativeApp() ? "app" : "browser";

export const ACCOUNT = {
  title: "Account",
  close: "Close",
  checking: "Checking whether accounts are available.",
  /** While the account is read again after an action. */
  rereading: "Reading the account from the server again.",
  unavailable: "Accounts are not available yet. The app works fully without one.",
  /** What an account is, shown whenever sign-in is offered. */
  intro: "A Barefoot account is optional, and one account works in Blender and Choptima, and in Planner once it has accounts. It holds a random identifier, the ID and email address each linked provider gives you, whether you want to be emailed, and your sessions.",
  /** Where nothing syncs. */
  recordsStay: `Signing in does not copy, back up, or sync anything. Your settings, gases, and blend history stay in this ${PLACE} only, as they do without an account.`,
  signIn: (provider: string) => `Sign in with ${provider}`,
  signInHint: "Opens the provider's sign-in page, then brings you back here.",
  methodsTitle: "Sign-in methods",
  linked: "Linked",
  notLinked: "Not linked",
  link: (provider: string) => `Link ${provider}`,
  unlink: (provider: string) => `Unlink ${provider}`,
  unlinkHint: "The last sign-in method cannot be unlinked. Deleting the account is the way to remove it.",
  sessionsTitle: "Sessions",
  sessionsIntro: "Every place signed in to this account, in Blender, Choptima, and Planner. The list does not say which app. A session ends by itself 90 days after its sign-in.",
  sessionsFailed: "The list of sessions could not be read.",
  thisBrowser: isNativeApp() ? "This app" : "Blender in this browser",
  otherSession: "Another sign-in",
  signedInAt: "Signed in",
  lastUsed: "Last used",
  endsAt: "Ends",
  endSession: "End this session",
  signOut: "Sign out",
  deleteIntro: "Deletes the account for Blender, Choptima, and Planner. What is on this device stays.",
  deleteButton: "Delete the account",
  confirmTitle: "Delete the account for all three apps?",
  confirmBody: [
    "This deletes your one Barefoot account, so it is gone from Blender, Choptima, and Planner. Its sign-in methods, all its sessions, and everything synced to it from any of the three apps are deleted from the server. This cannot be undone.",
    "What is stored on your devices stays as it is.",
  ],
  confirmLabel: "Delete the account",
  /** Before linking a method or deleting the account, when the sign-in is over 10 minutes old. */
  confirmFirstTitle: "Sign in again first",
  confirmFirstBody:
    "Linking a sign-in method and deleting the account need a sign-in from the last 10 minutes. Sign in again with a method that is linked to this account, then choose again.",
  confirmWith: (provider: string) => `Sign in again with ${provider}`,
  confirmCancel: "Cancel",
  tryAgain: "Try again",
  unreachableTitle: "No answer from the account server",
  unreachableBody: "The account could not be read just now. The app works fully without an account.",
  /** The two reads of the account came back under different sessions, so neither is shown. */
  changedTitle: "The sign-in changed while the account was being read",
  changedBody: `This ${PLACE} may have signed in or out in another tab. No account is shown until it is read again.`,
} as const;

/**
 * Every text the email choice has been shown with, by the name stored with each choice. Never change or
 * remove one: add the next, and point `EMAIL_WORDING` to it.
 */
export const EMAIL_WORDINGS = {
  "blender-1": {
    label: "Email me about Barefoot apps",
    description: "News and updates about Blender, Choptima, and Planner. On unless you turn it off, which you can do any time under Account.",
  },
} as const;
export const EMAIL_WORDING = "blender-1" satisfies keyof typeof EMAIL_WORDINGS;

/** The email part of the Account dialog. */
export const EMAIL = {
  title: "Email",
  ...EMAIL_WORDINGS[EMAIL_WORDING],
  none: "This account has no email address. It works fully without one.",
  relay: "A private address. Apple passes mail on to you.",
  from: (provider: string) => `From ${provider}`,
  /** Which of two addresses is used. */
  contactTitle: "Send email to",
  add: (provider: string) => `Add your email from ${provider}`,
  addHint: "Opens the provider's sign-in page again. Your account stays the same.",
  notStored: `This ${PLACE} could not keep your choice about email, so the sign-in did not start. Free some space on this device and try again.`,
} as const;

/** One message after a sign-in or link comes back to the app, with its tone. Never green: nothing here is a check. */
export const OUTCOME_MESSAGES: Readonly<Record<AccountOutcome, { readonly tone: MessageTone; readonly text: string }>> = {
  "signed-in": { tone: "info", text: "Signed in." },
  linked: { tone: "info", text: "The sign-in method is linked to the account that started the link." },
  cancelled: { tone: "info", text: "Sign-in cancelled. Nothing changed." },
  expired: { tone: "caution", text: "The sign-in took longer than 10 minutes or was started in another browser. Nothing changed. Try again from here." },
  failed: { tone: "caution", text: "The sign-in did not complete. Nothing changed." },
  uncertain: { tone: "caution", text: "The server had a problem before it could confirm the sign-in, so whether it was completed is not known. Check the account below, and try again if it is not as you expect." },
  "identity-in-use": { tone: "caution", text: "That sign-in belongs to another account, so it was not linked. Nothing changed." },
  "provider-already-linked": { tone: "caution", text: "This account already has a sign-in from that provider, so it was not linked. Nothing changed." },
  "signed-out": { tone: "caution", text: `This ${PLACE} was signed out before that finished, so nothing changed.` },
  "session-changed": { tone: "caution", text: `This ${PLACE} signed in or out in another tab since the account was shown, so nothing changed. Check the account below and choose again.` },
  confirmed: { tone: "info", text: "You signed in again. For the next 10 minutes you can link a sign-in method or delete the account." },
  "confirm-first": { tone: "caution", text: "Nothing was linked, because your last sign-in was more than 10 minutes ago." },
  "confirm-other": { tone: "caution", text: "That sign-in is not linked to this account. Nothing changed. Sign in again with one that is." },
  "rate-limited": { tone: "caution", text: "Too many sign-in attempts from this connection. Nothing changed. Wait a minute and try again." },
  unavailable: { tone: "caution", text: "Sign-in with that provider is not available right now. Nothing changed." },
};

/** After an action, what happened. */
export const ACTION_MESSAGES = {
  signedOut: `Signed out of Blender in this ${PLACE}. What is on this device stays.`,
  emailOn: "You'll be emailed about Barefoot apps.",
  emailOff: "You won't be emailed about Barefoot apps.",
  contact: (address: string) => `Email goes to ${address}.`,
  sessionEnded: "The session is ended.",
  unlinked: (provider: string) => `${provider} is unlinked. Whoever signed in with it before stays signed in until that session ends. You can end it in the list.`,
  deleted: "The account is deleted. What is on this device stays.",
  /** The server never held a token of Apple's to revoke, so Apple has the person remove it (TN3194). */
  deletedWithApple:
    "The account is deleted. What is on this device stays. Your Apple Account still lists this sign-in. To remove it, go to account.apple.com, choose Sign-In and Security, then Sign in with Apple.",
} as const;

/**
 * Why an action was not done. Each says that nothing changed, or, where the answer was lost or
 * could not be read, that whether it was done is unconfirmed: the server may have done it before
 * the answer was lost.
 */
export const FAILURE_MESSAGES: Readonly<Record<AccountFailure, string>> = {
  offline: "The account server did not answer, so whether this was done is unconfirmed. Check the account below before trying again.",
  unavailable: "Accounts are not available right now. Nothing changed.",
  "signed-out": `This ${PLACE} is no longer signed in. Nothing changed.`,
  "last-identity": "The last sign-in method cannot be unlinked. Nothing changed.",
  "session-changed": `This ${PLACE} signed in or out in another tab since the account was shown, so nothing was done. Check the account below and choose again.`,
  "confirm-first": "Nothing changed, because your last sign-in was more than 10 minutes ago.",
  "not-found": "That is no longer on the account. The list shows what is.",
  refused: "The server refused the request. Nothing changed.",
  "rate-limited": "Too many requests. Wait a minute and try again. Nothing changed.",
  server: "The account server gave an answer the app could not read, so whether this was done is unconfirmed. Check the account below before trying again.",
};
