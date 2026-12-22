import { describe, expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Notice } from "./Notice";

describe("Notice", () => {
  test("names each tone in words, not only by color", () => {
    const error = renderToStaticMarkup(<Notice tone="error">O2 + He must be 100% or less.</Notice>);
    const caution = renderToStaticMarkup(<Notice tone="caution">Hypoxic mix (&lt;18% O2).</Notice>);

    expect(error).toContain("notice-error");
    expect(error).toContain("Error: </span>O2 + He must be 100% or less.");
    expect(caution).toContain("notice-caution");
    expect(caution).toContain("Caution: </span>Hypoxic mix (&lt;18% O2).");
  });

  test("gives each tone its own shape", () => {
    const outline = (markup: string): string | undefined => /<path d="([^"]+)"/.exec(markup)?.[1];

    expect(outline(renderToStaticMarkup(<Notice tone="error">x</Notice>))).not.toBe(
      outline(renderToStaticMarkup(<Notice tone="caution">x</Notice>))
    );
  });
});
