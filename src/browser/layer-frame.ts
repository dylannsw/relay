// What the menu layer (src-tauri/src/menu_layer.rs) is told about each thing it shows: the box, in
// physical pixels of the window, with the radius its frost is cut to, and how far its shadow reaches past
// the box. The layer shows the box and that reach, so the webview draws the thing's own anti-aliased edge,
// rim and shadow exactly as in Relay's window; the native frost stays cut to the box.

/** A shadow's reach past each side of a box, in CSS pixels. */
export type Reach = { left: number; top: number; right: number; bottom: number };

/**
 * Relay's floating shadow (--menu-shadow and --toast-shadow in styles.css: 0 12px 32px, plus a 1px
 * outline): 32px of blur each side, moved 12px down.
 */
export const SHADOW_REACH: Reach = { left: 34, top: 22, right: 34, bottom: 46 };

/** The reach in physical pixels. */
export const physicalReach = (reach: Reach = SHADOW_REACH) => {
  const dpr = window.devicePixelRatio;
  return { left: reach.left * dpr, top: reach.top * dpr, right: reach.right * dpr, bottom: reach.bottom * dpr };
};

/** How long an exit takes, and how small it ends (page-menu-out in styles.css). */
export const EXIT_MS = 120;
const EXIT_SCALE = 0.95;
/** How long one that leaves by the window's top edge takes (layer-exit-top in styles.css). */
const EDGE_EXIT_MS = 200;

/** Whether it leaves by sliding off the window's top edge (`data-layer-exit="top"`); with reduced motion, as the rest do. */
export const exitsByTop = (el: HTMLElement) =>
  el.dataset.layerExit === "top" && !matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The frost's entrance or exit for something that animates in or out (a menu, a card), for the layer to play in
 * the compositor beside the element's own CSS animation, which starts when the layer has the frame and the
 * element loses `data-covered`/gains `data-closing`. An entrance is read off the element while its animation is
 * still held at its start (scale, slide and the point it scales about); an exit is the one in styles.css,
 * or the whole way off the top edge, shadow too, without fading.
 */
export function motionOf(el: HTMLElement, out = false) {
  const dpr = window.devicePixelRatio;
  const style = getComputedStyle(el);
  const [ox, oy] = style.transformOrigin.split(" ").map(parseFloat);
  const origin = { originX: (ox || 0) / (el.offsetWidth || 1), originY: (oy || 0) / (el.offsetHeight || 1) };
  if (out && exitsByTop(el)) {
    const dy = -(el.getBoundingClientRect().bottom + SHADOW_REACH.bottom) * dpr;
    return { out, fade: false, scale: 1, dx: 0, dy, ...origin, ms: EDGE_EXIT_MS };
  }
  if (out) return { out, scale: EXIT_SCALE, dx: 0, dy: 0, ...origin, ms: EXIT_MS };
  const m = new DOMMatrix(style.transform === "none" ? undefined : style.transform);
  const timing = el.getAnimations()[0]?.effect?.getComputedTiming().duration;
  return { out, scale: m.a || 1, dx: m.e * dpr, dy: m.f * dpr, ...origin, ms: typeof timing === "number" ? timing : 150 };
}

/**
 * An element's box and corner, with its shadow's reach if it has one. `corner` is what draws the corner, when the
 * box is a wrapper round it (where an animated card comes to rest has no corner of its own).
 */
export function frameOf(el: Element, reach?: Reach, corner: Element = el) {
  const r = el.getBoundingClientRect();
  const style = getComputedStyle(corner);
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
