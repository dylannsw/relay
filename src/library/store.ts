import { useSyncExternalStore } from "react";
import { animate } from "motion/react";

/**
 * The Library: a panel that slides over the sidebar, as Zen's does. Its History section lists what the
 * browser has visited (src-tauri/src/history.rs).
 *
 * How far it has opened is `--library` on the root, 0 to 1, written on every frame of a spring (the one
 * Zen drives its panel with). The panel, the page translation and the sidebar's fade all
 * read that one variable from CSS (styles.css), so nothing re-renders while it moves.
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
// Translations do not trigger ResizeObserver. Let the native page track the same spring.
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

/** Zen's own spring for the Library (ZenLibrary.mjs, animateProgress). */
const SPRING = { type: "spring", stiffness: 720, damping: 47, mass: 1.2 } as const;

function slide(to: 0 | 1) {
  running?.stop();
  running = null;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    write(to);
    if (to === 0) set({ shown: false });
    return;
  }
  running = animate(progress, to, {
    ...SPRING,
    onUpdate: write,
    onComplete: () => {
      write(to);
      running = null;
      if (to === 0) set({ shown: false });
    },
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
  slide(open ? 1 : 0);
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
