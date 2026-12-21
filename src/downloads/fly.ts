/**
 * A new download's icon flying to the Library button, as Zen's does (ZenDownloadAnimation.mjs, MPL 2.0,
 * adapted): a circle with a down arrow leaves the last click, rises on an arc toward whichever side of
 * the window has more room, swells to 1.8x half way and shrinks to 0.45x as it lands, fading out
 * in the last few percent. Where the Library button is out of sight it lands at the window's corner.
 */
import { api, isTauri } from "@/api";

const STEPS = 60;
const MAX_ARC = 1200;
const ARC_RATIO = 2;
const SCALE_END = 0.45;
const DURATION = 1000;
const EASING = "cubic-bezier(0.37, 0, 0.63, 1)";
const ARROW = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" width="70%" height="70%"><path d="M12 5v14"/><path d="m19 12-7 7-7-7"/></svg>`;

const ease = (t: number) => (t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t);

export interface Point { x: number; y: number }

/** Where the animation should land: the Library button's centre, or the window's lower corner. */
function destination(): { end: Point; button: boolean } {
  const rect = document.querySelector("[data-library-button]")?.getBoundingClientRect();
  if (rect && rect.width > 0 && rect.right > 1 && rect.bottom > 1 && rect.left < innerWidth && rect.top < innerHeight) {
    return { end: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }, button: true };
  }
  return { end: { x: 42, y: innerHeight - 40 }, button: false };
}

function keyframes(dx: number, dy: number, arc: number, down: boolean): Keyframe[] {
  const direction = down ? 1 : -1;
  const frames: Keyframe[] = [];
  for (let i = 0; i <= STEPS; i++) {
    const progress = i / STEPS;
    const eased = ease(progress);
    const opacity = progress < 0.3 ? 0.3 + (progress / 0.3) * 0.6
      : progress < 0.98 ? 0.9 + ((progress - 0.3) / 0.6) * 0.1
      : 1 - ((progress - 0.9) / 0.1);
    const scale = progress < 0.5 ? 0.5 + (progress / 0.5) * 1.3 : 1.8 - ((progress - 0.5) / 0.5) * (1.8 - SCALE_END);
    const x = dx * eased;
    const y = dy * eased + direction * arc * (1 - (2 * eased - 1) ** 2);
    frames.push({ offset: progress, opacity: Math.max(0, opacity), transform: `translate(calc(${x}px - 50%), calc(${y}px - 50%)) scale(${scale})` });
  }
  return frames;
}

/**
 * Fly an icon from `start` to the Library button. `landed` runs as it arrives (also with motion reduced).
 * While a browser page is on screen it flies in the layer, the window above the page ("fly"):
 * drawn here it would pass beneath the page.
 */
export function flyDownload(start: Point, landed: () => void) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return landed();
  const { end } = destination();
  if (!isTauri) return flyIcon(start, end, landed);
  void api.browser.fly(start, end)
    .then((above) => above ? void window.setTimeout(landed, DURATION) : flyIcon(start, end, landed))
    .catch(() => flyIcon(start, end, landed));
}

/** The flight itself, drawn in this page: Relay's window, or the menu layer. */
export function flyIcon(start: Point, end: Point, done: () => void = () => {}) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const distance = Math.hypot(dx, dy);
  const top = Math.min(start.y, end.y);
  const bottom = innerHeight - Math.max(start.y, end.y);
  const down = bottom > top;
  const arc = Math.min(distance * ARC_RATIO, MAX_ARC, (down ? bottom : top) * 0.8);

  const el = document.createElement("div");
  el.className = "pointer-events-none fixed flex size-[30px] items-center justify-center rounded-full bg-popover text-(--brand) shadow-lg ring-1 ring-border";
  el.style.cssText += `left:${start.x}px;top:${start.y}px;z-index:2147483000;opacity:0`;
  el.dataset.downloadFly = "";
  // In the layer (src/browser/layer.ts): no frost, which would trail it, and room round it for a frame or two of travel.
  el.dataset.layer = "";
  el.dataset.layerClear = "";
  el.dataset.layerReach = "fly";
  el.innerHTML = ARROW;
  document.body.appendChild(el);
  const finish = () => {
    el.remove();
    done();
  };
  el.animate(keyframes(dx, dy, arc, down), { duration: DURATION, easing: EASING, fill: "forwards" }).addEventListener("finish", finish, { once: true });
}
