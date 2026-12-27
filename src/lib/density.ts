import { useSyncExternalStore } from "react";

const density = () => window.devicePixelRatio || 1;
const listeners = new Set<() => void>();
let query: MediaQueryList | undefined;
const watch = () => {
  query = window.matchMedia(`(resolution: ${density()}dppx)`);
  query.addEventListener("change", change);
};
const change = () => {
  query?.removeEventListener("change", change);
  watch();
  listeners.forEach((notify) => notify());
};
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  if (!query) watch();
  return () => {
    listeners.delete(notify);
    if (listeners.size) return;
    query?.removeEventListener("change", change);
    query = undefined;
  };
};

/** Screen pixels per CSS pixel, kept current as the display scale changes. */
export const useDensity = () => useSyncExternalStore(subscribe, density, () => 1);
