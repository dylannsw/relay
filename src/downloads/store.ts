import { useSyncExternalStore } from "react";
import { api, type BrowserDownload } from "@/api";
import { flyDownload } from "@/downloads/fly";

/**
 * The newest download, for the card at the foot of the sidebar, and the icon that flies to the Library
 * button when one starts (Zen's download animation, downloads/fly.ts). The Library's Downloads list
 * keeps its own copy of every row.
 */
interface State {
  latest: BrowserDownload | null;
  /** Bumped when the flying icon reaches the Library button, which plays its own icon. */
  landed: number;
}

let state: State = { latest: null, landed: 0 };
const listeners = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};

const seen = new Set<string>();
let click: { x: number; y: number; at: number } | null = null;
let started = false;

/** Zen starts its icon at the last click: a fallback here, for a download with no pointer position. */
function remember(e: MouseEvent) {
  const target = e.target instanceof Element ? e.target.getBoundingClientRect() : null;
  // Pressing Enter on a button clicks it with no pointer position: use the button's own centre.
  if (e.detail > 0 || !target) click = { x: e.clientX, y: e.clientY, at: Date.now() };
  else click = { x: target.left + target.width / 2, y: target.top + target.height / 2, at: Date.now() };
}

function onRow(row: BrowserDownload) {
  const fresh = !seen.has(row.id);
  seen.add(row.id);
  if (!fresh) {
    if (state.latest?.id === row.id) set({ latest: row });
    return;
  }
  if (row.status === "canceled") return;
  set({ latest: row });
  // Where the pointer was as it started (a click inside the page is the page's, not Relay's); failing that, a very recent click.
  const from = row.from ? { x: row.from[0], y: row.from[1] } : click && Date.now() - click.at < 15000 ? click : null;
  if (from) flyDownload(from, () => set({ landed: state.landed + 1 }));
}

export function startDownloads() {
  if (started) return;
  started = true;
  window.addEventListener("click", remember, true);
  void api.downloads.onChange(onRow);
}

export const dismissDownload = () => set({ latest: null });

export function useDownloads(): State {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    () => state,
  );
}
