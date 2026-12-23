/**
 * An iPhone doesn't resize the page for its keyboard: it slides the page up, and what is fixed to the top
 * goes with it. This gives how far to the styles as `--page-slid`, so the strip behind the clock stays there.
 */
export const startClockStrip = (): void => {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const place = (): void => {
    // Pinch zoom moves the visible part too, and is no keyboard.
    const slid = viewport.scale === 1 ? Math.max(0, viewport.offsetTop) : 0;
    document.documentElement.style.setProperty("--page-slid", `${String(slid)}px`);
  };
  viewport.addEventListener("resize", place);
  viewport.addEventListener("scroll", place);
};
