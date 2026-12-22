import { describe, expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Notice } from "./Notice";

describe("Notice", () => {
  test("says that a blend can't be made, then why", () => {
    const markup = renderToStaticMarkup(<Notice tone="error">O2 + He must be 100% or less.</Notice>);

    expect(markup).toContain('data-tone="alert"');
    expect(markup).toContain("This blend can&#x27;t be made");
    expect(markup).toContain("O2 + He must be 100% or less.");
  });

  test("shows a caution once, in the caution tone", () => {
    const markup = renderToStaticMarkup(<Notice tone="caution">Hypoxic mix (&lt;18% O2).</Notice>);

    expect(markup).toContain('data-tone="caution"');
    expect(markup.match(/Hypoxic mix/g)).toHaveLength(1);
  });
});
