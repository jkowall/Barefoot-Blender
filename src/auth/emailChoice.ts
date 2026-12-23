/**
 * The choice about being emailed, made on the sign-in screen before there is an account to keep it. It
 * waits here while the person is on the provider's page.
 */
import type { EmailChoice } from "./types";

const KEY = "barefoot-blender-email-choice";

/** Null when no sign-in was started here since the last one that finished. */
export function readEmailChoice(): EmailChoice | null {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<EmailChoice> | null;
    return typeof value?.wanted === "boolean" && typeof value.chosen === "boolean" ? { wanted: value.wanted, chosen: value.chosen } : null;
  } catch {
    return null;
  }
}

/** False when it could not be stored: the sign-in must then not start, or a "no" would be lost. */
export function holdEmailChoice(choice: EmailChoice): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(choice));
    return true;
  } catch {
    return false;
  }
}

export function forgetEmailChoice(): void {
  localStorage.removeItem(KEY);
}
