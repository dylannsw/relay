import { useSyncExternalStore } from "react";
import { animate } from "motion/react";

/**
 * The Library: a panel that slides over the sidebar, as Zen's does. Its History section lists what the
 * browser has visited (src-tauri/src/history.rs).
 *
 * The panel, frame and sidebar share one CSS progress value, without React renders per frame.
 */

export type LibraryTab = "history" | "downloads";

interface State {
  /** Where the panel is heading. */
  open: boolean;
  /** Whether it is on screen at all (open, or still sliding shut). */
  shown: boolean;
  tab: LibraryTab;
  /** Bumped when what the list shows has changed under it (history cleared). */
  refresh: number;
}

let state: State = { open: false, shown: false, tab: "history", refresh: 0 };
const listeners = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};

let progress = 0;
let running: { stop: () => void } | null = null;
// The page's still (browser-page.tsx). Reversing a slide keeps the same one until a slide ends.
type SlideFrame = { prepare: () => Promise<boolean>; release: () => void };
let frame: SlideFrame | undefined;
let preparing: Promise<boolean> | undefined;
let generation = 0;
export function registerSlideFrame(next: SlideFrame) {
  frame = next;
  return () => {
    if (frame === next) {
      frame = undefined;
      preparing = undefined;
      next.release();
    }
  };
}

// Translations do not trigger ResizeObserver. Position the native host at the endpoints.
const motionListeners = new Set<(progress: number) => void>();
export function onLibraryMotion(listener: (progress: number) => void) {
  motionListeners.add(listener);
  return () => motionListeners.delete(listener);
}

const write = (value: number) => {
  progress = value;
  document.documentElement.style.setProperty("--library", String(value));
  motionListeners.forEach((listener) => listener(value));
};

async function slide(to: 0 | 1) {
  const request = ++generation;
  running?.stop();
  running = null;
  const finish = () => {
    if (generation !== request) return;
    write(to);
    running = null;
    preparing = undefined;
    frame?.release();
    if (to === 0) set({ shown: false });
  };
  const animateSlide = progress !== to && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (animateSlide && frame) {
    // With the page's still in place, the page waits beneath Relay; without one it slides itself.
    preparing ??= frame.prepare().catch(() => false);
    await preparing;
    if (generation !== request) return;
  }
  if (!animateSlide) {
    finish();
    return;
  }
  running = animate(progress, to, {
    type: "tween",
    duration: 0.18,
    ease: [0.2, 0, 0.2, 1],
    onUpdate: write,
    onComplete: finish,
  });
}

/** Opens the Library, or closes it. With a tab, opens on that tab, or closes if it is already the open one. */
export function toggleLibrary(tab?: LibraryTab) {
  setLibrary(!state.open || (!!tab && tab !== state.tab), tab);
}

export function setLibrary(open: boolean, tab?: LibraryTab) {
  if (open === state.open) {
    if (tab && tab !== state.tab) set({ tab });
    return;
  }
  set({ open, ...(open && { shown: true }), ...(tab && { tab }) });
  void slide(open ? 1 : 0);
}

/** The list should load again: history changed under it. */
export const refreshLibrary = () => set({ refresh: state.refresh + 1 });

export const libraryState = () => state;

export function useLibrary(): State {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    () => state,
  );
}
