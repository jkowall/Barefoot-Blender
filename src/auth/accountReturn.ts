/**
 * The way back from a provider. The Worker ends every sign-in and link with a redirect to
 * `/?account=<outcome>` (worker/auth.ts). The app reads the outcome once, takes the query out of the
 * address so a reload does not show it again, and opens the Account dialog, which shows one message for
 * it.
 */
import { isAccountOutcome, type AccountOutcome } from "./types";

const PARAM = "account";

export interface AddressParts {
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
}

export interface ReturnRead {
  /** The outcome, or undefined when the query held none or one this build does not know. */
  readonly outcome: AccountOutcome | undefined;
  /** The address to put in place of the current one, or undefined when it needs no change. */
  readonly replaceWith: string | undefined;
}

/**
 * Reads an address. Pure: the caller replaces the address. Other query parameters are kept, and so is
 * the hash. A path that starts with more than one slash keeps one: `//example.org` as the start of a
 * replacement would name another origin, which the browser refuses.
 */
export function readAccountReturn(address: AddressParts): ReturnRead {
  const query = new URLSearchParams(address.search);
  if (!query.has(PARAM)) return { outcome: undefined, replaceWith: undefined };
  const value = query.get(PARAM);
  query.delete(PARAM);
  const rest = query.toString();
  return {
    outcome: isAccountOutcome(value) ? value : undefined,
    replaceWith: `${address.pathname.replace(/^\/+/, "/")}${rest === "" ? "" : `?${rest}`}${address.hash}`,
  };
}

let held: AccountOutcome | undefined;
let taken = false;

/**
 * Reads the address of this page load once, replaces it without a new history entry, and holds the
 * outcome until the Account dialog takes it. Later calls change nothing.
 */
export function captureAccountReturn(win: Pick<Window, "location" | "history"> | undefined = typeof window === "undefined" ? undefined : window): void {
  if (taken || win === undefined) return;
  taken = true;
  const { outcome, replaceWith } = readAccountReturn(win.location);
  held = outcome;
  if (replaceWith === undefined) return;
  // This runs as the app loads: an address the browser will not take must not stop the app.
  try {
    win.history.replaceState(win.history.state, "", replaceWith);
  } catch {
    // The outcome is still shown; the address keeps its query until the next navigation.
  }
}

/** Holds the outcome of a sign-in that came back to the iOS or Android app, which has no address to read. */
export function holdAccountOutcome(outcome: AccountOutcome | undefined): void {
  held = outcome;
}

/** The outcome this page load came back with, if any, without taking it. */
export function peekAccountOutcome(): AccountOutcome | undefined {
  return held;
}

/** Forgets the outcome once its message is on screen, so opening the dialog again does not repeat it. */
export function clearAccountOutcome(): void {
  held = undefined;
}
