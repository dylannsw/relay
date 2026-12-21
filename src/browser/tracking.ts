import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";

/**
 * Settings > Browser (and the site card's tracking page): how much tracking WebView2 blocks, for every site.
 * It's a setting of the browser's profile, not of a site. The card lives in the menu layer's own page, so the
 * level is kept in localStorage, which both pages share, and each hears the other's change by `storage`.
 */
export const TRACKING_LEVELS = {
  off: { label: "Off", detail: "Trackers aren't blocked." },
  basic: { label: "Basic", detail: "Blocks harmful trackers. Ads and most trackers still load." },
  balanced: { label: "Balanced", detail: "Blocks trackers from sites you haven't visited, and harmful ones. Rarely breaks a page." },
  strict: { label: "Strict", detail: "Blocks most trackers on every site. Some sites may not work." },
} as const;
export type TrackingLevel = keyof typeof TRACKING_LEVELS;
const TRACKING_KEY = "trackingPrevention";
const readTracking = (): TrackingLevel => {
  const v = localStorage.getItem(TRACKING_KEY);
  return v && v in TRACKING_LEVELS ? (v as TrackingLevel) : "balanced";
};
let tracking = readTracking();

/** Hands the level to the browser: the interface does it at startup, and each change does it again. */
export function sendTracking() {
  void invoke("browser_set_tracking_prevention", { level: tracking }).catch(() => {});
}
const trackingListeners = new Set<() => void>();

export function setTrackingLevel(level: TrackingLevel) {
  tracking = level;
  localStorage.setItem(TRACKING_KEY, level);
  trackingListeners.forEach((l) => l());
  sendTracking();
}

export const useTrackingLevel = () =>
  useSyncExternalStore(
    (l) => {
      trackingListeners.add(l);
      return () => trackingListeners.delete(l);
    },
    () => tracking,
  );

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key !== TRACKING_KEY) return;
    tracking = readTracking();
    trackingListeners.forEach((l) => l());
  });
}
