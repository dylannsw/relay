// The layer's one way of showing things over a page (src-tauri/src/menu_layer.rs, its page menu.html). Anything
// in the layer's page marked `data-layer` is shown: this file tells Rust its box, its shadow's reach, the frost's
// entrance and exit, and whether it's modal, as it comes, changes and goes. A surface needs nothing else.
//
// Marks, on the element that draws the thing (its corner, tint and rim):
// - `data-layer="modal"`: it takes the layer and the keyboard while it's up (a menu, the site card), and a click
//   away closes it: it hears `layer-away`. `data-layer=""`: shown, click-through round it (a card, a toast).
// - `data-layer-motion`: it comes and goes as a menu does. Its CSS entrance is held at its start until the layer
//   has its frost (`data-covered`), and the compositor plays the frost's entrance from that moment, so the two
//   keep time; `leave()` plays both exits the same way (`data-closing`). Its box is where it comes to rest: its
//   popper wrapper, or else its parent. Without it, the layer follows the element's own box every frame (a hover
//   card snapping between rows, a sliding toast).
// - `data-layer-exit="top"`, with `data-layer-motion`: it leaves by sliding off the window's top edge.
// - `data-layer-clear`: no frost (a flying download icon). `data-layer-reach="fly"`: a wider margin round it.
// - `data-layer-edge`: a left edge, in CSS pixels, its shadow stops at (the sidebar's, so it never takes a tab
//   row's clicks). `data-layer-top`: the same for its top edge (a title bar button's bottom, for its tooltip).
// Sonner's toasts are surfaces as they are.
//
// Relay's window sends things to show with `api.browser.layer.show(surface, data)`; `onShow` hears them here.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { frameOf, motionOf, SHADOW_REACH, type Reach } from "./layer-frame";

const SURFACES = "[data-layer], [data-sonner-toast]";
const POPPER = "[data-radix-popper-content-wrapper]";
/** Room round a flying download icon: its shadow at 1.8x, and a frame or two of travel. */
const REACHES: Record<string, Reach> = { fly: { left: 48, top: 48, right: 48, bottom: 48 } };
/** The longest an exit may take before the thing goes anyway. */
const EXIT_LIMIT = 300;

/** Hears what Relay's window asks the layer to show under `surface`. Returns the unlisten. */
export function onShow<T>(surface: string, show: (data: T) => void) {
  const off = listen<{ surface: string; data: T }>("relay-layer-show", ({ payload }) => {
    if (payload.surface === surface) show(payload.data);
  });
  return () => void off.then((fn) => fn());
}

/** Something modal is showing (a menu, the site card). */
export const modalShowing = () => !!document.querySelector('[data-layer="modal"]:not([data-layer-gone])');

/**
 * Plays a surface's exit (its frost's and its own, from the same moment) and takes it off the layer. Resolves
 * once the layer no longer shows it, so it can go from the page without a frame of frost alone.
 */
export function leave(el: Element | null | undefined): Promise<void> {
  if (!el?.isConnected || el.hasAttribute("data-layer-gone")) return Promise.resolve();
  const gone = new Promise<void>((done) => {
    el.addEventListener("layer-gone", () => done(), { once: true });
    setTimeout(done, EXIT_LIMIT + 700);
  });
  if (el.hasAttribute("data-layer-motion")) el.setAttribute("data-leaving", "");
  else el.setAttribute("data-layer-gone", "");
  schedule();
  return gone;
}

// ---- Telling Rust what shows ----

const ids = new WeakMap<Element, number>();
let nextId = 1;
const idOf = (el: Element) => {
  let id = ids.get(el);
  if (!id) ids.set(el, (id = nextId++));
  return id;
};

/** Where an animated thing comes to rest, which its animation doesn't move. */
const restOf = (el: HTMLElement) =>
  el.hasAttribute("data-layer-motion") ? el.closest(POPPER) ?? el.parentElement ?? el : el;

function reachOf(el: HTMLElement, box: Element): Reach {
  const reach = REACHES[el.dataset.layerReach ?? ""] ?? SHADOW_REACH;
  const { left, top } = box.getBoundingClientRect();
  /** The reach towards an edge it stops at, if it has one. */
  const upTo = (edge: string | undefined, from: number, far: number) => {
    const at = parseFloat(edge ?? "");
    return Number.isFinite(at) ? Math.max(0, Math.min(far, from - at)) : far;
  };
  // One that leaves by the top edge is shown all the way up to it.
  const above = el.dataset.layerExit === "top" ? Math.max(0, top) : upTo(el.dataset.layerTop, top, reach.top);
  return { ...reach, left: upTo(el.dataset.layerEdge, left, reach.left), top: above };
}

/** A Radix menu is on screen once it's placed (it has a side). */
const placed = (el: HTMLElement) => !el.closest(POPPER) || el.hasAttribute("data-side");

let busy = false;
let again = false;
/** What Rust was last told shows; nothing, to start with. */
const NOTHING = JSON.stringify([[], false]);
let last = "";
let frame = 0;

/** Sends what shows, if it changed (one update at a time; the next is the latest state). */
function sync() {
  frame = 0;
  if (busy) {
    again = true;
    return;
  }
  const shown = [...document.querySelectorAll<HTMLElement>(SURFACES)].filter((el) => !el.hasAttribute("data-layer-gone") && placed(el));
  const entering: HTMLElement[] = [];
  const leaving: HTMLElement[] = [];
  const frames = [];
  const key: unknown[] = [];
  for (const el of shown) {
    const rest = restOf(el);
    const box = frameOf(rest, reachOf(el, rest), el);
    if (!(box.width > 0 && box.height > 0)) continue;
    const animated = el.hasAttribute("data-layer-motion");
    const out = el.hasAttribute("data-leaving");
    let motion;
    if (animated && out && !el.hasAttribute("data-closing")) {
      leaving.push(el);
      motion = motionOf(el, true);
      el.style.setProperty("--layer-exit-y", `${motion.dy / window.devicePixelRatio}px`);
    } else if (animated && !out && !el.hasAttribute("data-covered")) {
      entering.push(el);
      motion = motionOf(el);
    }
    const id = idOf(el);
    const clear = el.hasAttribute("data-layer-clear");
    frames.push({ id, ...box, clear, ...(motion && { motion }) });
    key.push([id, box, clear, out]);
  }
  const modal = shown.some((el) => el.dataset.layer === "modal");
  // Things taken off the layer: they hear it once Rust has drawn the layer without them.
  const gone = [...document.querySelectorAll<HTMLElement>("[data-layer-gone]:not([data-layer-told])")];
  const next = JSON.stringify([key, modal]);
  if (next !== last || gone.length) {
    last = next;
    busy = true;
    const done = () => {
      busy = false;
      entering.forEach((el) => {
        el.setAttribute("data-covered", "");
        el.dispatchEvent(new CustomEvent("layer-shown", { bubbles: true }));
      });
      leaving.forEach(closing);
      gone.forEach((el) => {
        el.setAttribute("data-layer-told", "");
        el.dispatchEvent(new CustomEvent("layer-gone"));
      });
      if (again) {
        again = false;
        sync();
      }
    };
    void invoke("browser_layer_frames", { frames, modal }).then(done, () => {
      last = "";
      done();
    });
  }
  // Follows them frame by frame while any is up (they slide, stack, snap and fade).
  if (shown.length || next !== NOTHING) schedule();
}

/** The frost's exit has begun: the thing's own begins, and when it's over the thing comes off the layer. */
function closing(el: HTMLElement) {
  el.setAttribute("data-closing", "");
  const exits = el.getAnimations().map((a) => a.finished.catch(() => {}));
  void Promise.race([Promise.all(exits), new Promise((done) => setTimeout(done, EXIT_LIMIT))]).then(() => {
    el.setAttribute("data-layer-gone", "");
    schedule();
  });
}

function schedule() {
  if (!frame) frame = requestAnimationFrame(sync);
}

let started = false;

/** Starts showing the layer's page's surfaces, and tells Rust it's listening. */
export async function startLayer() {
  if (started) return;
  started = true;
  // The layer starts with nothing on screen, where Chromium may hold back animation frames: a change is sent at
  // once, and followed by frame from then on.
  new MutationObserver(() => {
    cancelAnimationFrame(frame);
    sync();
  }).observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["style", "class", "data-state", "data-side", "data-leaving", "data-layer-gone"],
  });
  // A click away from the layer (the page, Relay) takes its keyboard: what's modal closes. After a moment, as
  // focus passing between the layer's window and its webview can blur it briefly; and only what was up then (a
  // right-click on the page blurs the layer too, and opens the next menu).
  let timer = 0;
  window.addEventListener("blur", () => {
    clearTimeout(timer);
    const up = [...document.querySelectorAll('[data-layer="modal"]')];
    timer = window.setTimeout(() => {
      if (document.hasFocus()) return;
      up.forEach((el) => el.isConnected && el.dispatchEvent(new CustomEvent("layer-away", { bubbles: true })));
    }, 100);
  });
  await invoke("browser_layer_ready");
}
