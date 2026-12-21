// Where the browser's cards (site settings, a permission request) hang: below the title bar, as far under it as the
// address bar sits above its bottom edge, and ending where the address bar does. CSS pixels of Relay's window.

export const CARD_WIDTH = 320;

/** The card's right edge and top, or null when there's no address bar to hang from. */
export function cardAnchor(from?: Element | null): { right: number; y: number } | null {
  const bar = (from?.closest("[data-address-bar]") ?? document.querySelector("[data-address-bar]"))?.getBoundingClientRect();
  if (!bar) return null;
  const strip = (from?.closest("[data-window-strip]") ?? document.querySelector("[data-window-strip]"))?.getBoundingClientRect();
  return { right: bar.right, y: strip ? strip.bottom + (strip.bottom - bar.bottom) : bar.bottom + 8 };
}

/** The card's left edge for that right edge. */
export const cardLeft = (right: number) => Math.max(8, right - CARD_WIDTH);
