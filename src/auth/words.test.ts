import { describe, expect, it } from "vitest";
import * as words from "./words";
import { ACCOUNT_OUTCOMES } from "./types";

/** Every string in the Account dialog's words, functions called with a sample argument. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value === "function") return strings((value as (...args: unknown[]) => unknown)("web"));
  if (Array.isArray(value)) return value.flatMap(strings);
  if (typeof value === "object" && value !== null) return Object.values(value).flatMap(strings);
  return [];
}

describe("the Account dialog's words", () => {
  const all = strings(words);

  it("hold no em dash or en dash, and no verdict word", () => {
    expect(all.filter((text) => /[\u2013\u2014]/.test(text))).toEqual([]);
    expect(all.filter((text) => /\b(safe|ready|pass(ed)?|good|all clear)\b/i.test(text))).toEqual([]);
  });

  it("leave it to the sync words to say that signing in syncs", () => {
    // Sync and backup are named only to say signing in does not do them, and once in the delete
    // confirmation, for copies on the server, which the Worker deletes.
    const mentions = all.filter((text) => /\b(sync|synced|syncs|back(s)? up|backup)\b/i.test(text));
    expect(mentions).toEqual([words.ACCOUNT.recordsStay, words.ACCOUNT.confirmBody[0]]);
    expect(words.ACCOUNT.recordsStay).toMatch(/^Signing in does not copy, back up, or sync/);
  });

  it("say in the delete confirmation that this covers all three apps, and that the devices keep what they hold", () => {
    expect(words.ACCOUNT.confirmBody.join(" ")).toContain("What is stored on your devices stays");
    expect(words.ACCOUNT.confirmBody.join(" ")).toContain("deleted from the server");
    expect(words.ACCOUNT.confirmBody.join(" ")).toContain("Blender, Choptima, and Planner");
  });

  it("have one message for every outcome the Worker sends, none of them green", () => {
    for (const outcome of ACCOUNT_OUTCOMES) expect(words.OUTCOME_MESSAGES[outcome].tone).toMatch(/^(info|caution)$/);
  });

  it("keep every text the email choice was shown with, as it was", () => {
    // Stored with people's choices. Add to this list, and change nothing in it.
    expect(words.EMAIL_WORDINGS).toEqual({
      "blender-1": {
        label: "Email me about Barefoot apps",
        description: "News and updates about Blender, Choptima, and Planner. On unless you turn it off, which you can do any time under Account.",
      },
    });
  });
});
