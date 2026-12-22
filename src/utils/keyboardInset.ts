/**
 * Keeps sheets above the on-screen keyboard. iOS doesn't resize the page for its keyboard: it scrolls
 * everything up, sheet included, and leaves the page behind scrolled when the keyboard closes.
 */
export const startKeyboardInset = (): void => {
  const viewport = window.visualViewport;
  if (!viewport) return;
  let covered = 0;
  let pageTop = 0;

  // Fires before iOS scrolls, so this is where the page really was.
  document.addEventListener("focusin", () => {
    if (covered === 0) pageTop = window.scrollY;
  });

  viewport.addEventListener("resize", () => {
    // Pinch zoom also shrinks the visual viewport, so only an unzoomed page counts.
    // Floored because innerHeight is a whole number and the viewport's height isn't.
    const nowCovered = viewport.scale === 1 ? Math.max(0, Math.floor(window.innerHeight - viewport.height)) : 0;
    // Android resizes the page itself, so nothing is covered there and there is nothing to put back.
    if (nowCovered === covered) return;
    covered = nowCovered;
    document.documentElement.style.setProperty("--keyboard-inset", `${covered}px`);

    if (!document.querySelector("dialog.bf-dialog[open]")) return;
    window.scrollTo(0, pageTop);
    if (covered > 0) document.activeElement?.scrollIntoView({ block: "nearest" });
  });
};
