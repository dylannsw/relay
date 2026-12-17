// Where links from Relay open (Settings > Browser): a tab in Relay, or the default browser.
// Stored per device. Only web addresses go to a tab; mailto: and the like always leave Relay.

import { useSyncExternalStore } from "react";
import { api, isTauri } from "@/api";
import { openTab, showBrowser } from "./store";

export const LINK_TARGETS = {
  relay: "Relay",
  system: "Default browser",
} as const;
export type LinkTarget = keyof typeof LINK_TARGETS;

const KEY = "openLinksIn";
const stored = localStorage.getItem(KEY);
let target: LinkTarget = stored === "system" ? "system" : "relay";
const listeners = new Set<() => void>();

export function setLinkTarget(next: LinkTarget) {
  target = next;
  localStorage.setItem(KEY, next);
  listeners.forEach((l) => l());
}

export const useLinkTarget = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => target,
  );

/** Opens a link from Relay where Settings says: a new tab in front, or the default browser. */
export function openLink(url: string): Promise<void> {
  if (isTauri && target === "relay" && /^https?:\/\//i.test(url)) {
    showBrowser();
    return openTab(url);
  }
  return api.openExternal(url);
}
