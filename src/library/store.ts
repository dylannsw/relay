import { useSyncExternalStore } from "react";

/**
 * The Library: History and Downloads, shown in the sidebar in place of its usual contents (app-sidebar.tsx).
 * Its History section lists what the browser has visited (src-tauri/src/history.rs). Nothing beside the
 * sidebar moves, so a browser page (a native window) never has to follow it.
 */

export type LibraryTab = "history" | "downloads";

interface State {
  /** Whether the sidebar shows the Library. */
  open: boolean;
  tab: LibraryTab;
  /** Bumped when what the list shows has changed under it (history cleared). */
  refresh: number;
}

let state: State = { open: false, tab: "history", refresh: 0 };
const listeners = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};

/** Opens the Library, or closes it. With a tab, opens on that tab, or closes if it is already the open one. */
export function toggleLibrary(tab?: LibraryTab) {
  setLibrary(!state.open || (!!tab && tab !== state.tab), tab);
}

export function setLibrary(open: boolean, tab?: LibraryTab) {
  if (open === state.open) {
    if (tab && tab !== state.tab) set({ tab });
    return;
  }
  set({ open, ...(tab && { tab }) });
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
