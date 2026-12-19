// What the menu layer (src-tauri/src/menu_layer.rs) is told about each thing it shows: the box, in
// physical pixels of the window, with the radius its frost is cut to, and how far its shadow reaches past
// the box. The layer shows the box and that reach, so the webview draws the thing's own anti-aliased edge,
// rim and shadow exactly as in Relay's window; the native frost stays cut to the box.

/** A shadow's reach past each side of a box, in CSS pixels. */
export type Reach = { left: number; top: number; right: number; bottom: number };

/**
 * Relay's floating shadow (--menu-shadow and --toast-shadow in styles.css: 0 12px 32px, plus a 1px outline
 * in dark): 32px of blur each side, moved 12px down.
 */
export const SHADOW_REACH: Reach = { left: 34, top: 22, right: 34, bottom: 46 };

/** The reach in physical pixels. */
export const physicalReach = (reach: Reach = SHADOW_REACH) => {
  const dpr = window.devicePixelRatio;
  return { left: reach.left * dpr, top: reach.top * dpr, right: reach.right * dpr, bottom: reach.bottom * dpr };
};

/** An element's box and corner, with its shadow's reach if it has one. */
export function frameOf(el: Element, reach?: Reach) {
  const r = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  const radius = Math.min(parseFloat(style.borderTopLeftRadius) || 0, r.width / 2, r.height / 2);
  // corner-shape: superellipse(k) is |x|^(2^k) + |y|^(2^k) = 1 in the corner's box; round is k = 1. On the
  // diagonal its curve is radius·(1 − 2^(−1/2^k)) in from the corner, a circle's radius·(1 − 1/√2).
  const shape = style.getPropertyValue("corner-top-left-shape");
  const k = shape === "squircle" ? 2 : Number(/superellipse\(([-\d.]+)\)/.exec(shape)?.[1] ?? 1);
  const round = (radius * (1 - 2 ** (-1 / 2 ** k))) / (1 - Math.SQRT1_2);
  const dpr = window.devicePixelRatio;
  return {
    x: r.left * dpr, y: r.top * dpr, width: r.width * dpr, height: r.height * dpr, radius: round * dpr,
    ...(reach && { reach: physicalReach(reach) }),
  };
}
