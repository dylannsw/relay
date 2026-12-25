import { useEffect, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { api, errorText } from "@/api";
import { DEFAULT_BOOKMARKS_CONFIG, type BookmarksConfig, type BookmarksSnapshot } from "./types";

interface State {
  snapshot: BookmarksSnapshot | null;
  error: string | null;
  config: BookmarksConfig | null;
}

let state: State = { snapshot: null, error: null, config: null };
const listeners = new Set<() => void>();

function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

let reload: Promise<void> | null = null;
let reloadAgain = false;
/** When the bookmarks were last read. */
let loadedAt = 0;
/**
 * Coming back to the window reads them again at most this often. Changes on disk are reported as they
 * happen (onBookmarksChanged); this only catches one that was missed, and it reads every note.
 */
const FOCUS_RELOAD_MS = 60_000;
export function reloadBookmarks(): Promise<void> {
  if (reload) {
    reloadAgain = true;
    return reload;
  }
  reload = (async () => {
    do {
      reloadAgain = false;
      try {
        const snapshot = await api.bookmarksLoad();
        // The same bookmarks as before: nothing to redraw.
        const same = JSON.stringify(snapshot) === JSON.stringify(state.snapshot);
        if (!same || state.error) set({ snapshot: same ? state.snapshot : snapshot, error: null });
      } catch (e) {
        set({ error: errorText(e) });
      }
      loadedAt = Date.now();
    } while (reloadAgain);
  })().finally(() => { reload = null; });
  return reload;
}

let started = false;
function start() {
  if (started) return;
  started = true;
  void reloadBookmarks();
  void api.getConfig().then(
    (config) => set({ config: config.bookmarks }),
    (e) => {
      set({ config: DEFAULT_BOOKMARKS_CONFIG });
      toast.error(errorText(e));
    },
  );
  void api.onBookmarksChanged(() => void reloadBookmarks()).then(() => void reloadBookmarks(), () => {});
  window.addEventListener("focus", () => {
    if (Date.now() - loadedAt >= FOCUS_RELOAD_MS) void reloadBookmarks();
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useBookmarks(active = true) {
  useEffect(() => { if (active) start(); }, [active]);
  return useSyncExternalStore(subscribe, () => state);
}

export const bookmarksSnapshot = () => state.snapshot;

let saveQueue = Promise.resolve();
let pendingSaves = 0;
export function saveBookmarksAppearance(patch: Partial<BookmarksConfig>) {
  set({ config: { ...(state.config ?? DEFAULT_BOOKMARKS_CONFIG), ...patch } });
  pendingSaves++;
  saveQueue = saveQueue.then(async () => {
    try {
      const saved = await api.saveBookmarksConfig(patch);
      if (pendingSaves === 1) set({ config: saved.bookmarks });
    } catch (e) {
      toast.error(errorText(e));
      if (pendingSaves === 1) {
        const config = await api.getConfig().catch(() => null);
        if (pendingSaves === 1) set({ config: config?.bookmarks ?? DEFAULT_BOOKMARKS_CONFIG });
      }
    } finally {
      pendingSaves--;
    }
  });
}
