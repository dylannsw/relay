// How the address bar names the page in front (Settings > Browser): "site / title", or just the title.
// Stored per device.

import { useSyncExternalStore } from "react";

const KEY = "addressTitleOnly";
let titleOnly = localStorage.getItem(KEY) === "1";
const listeners = new Set<() => void>();

export function setTitleOnly(next: boolean) {
  titleOnly = next;
  localStorage.setItem(KEY, next ? "1" : "0");
  listeners.forEach((l) => l());
}

export const useTitleOnly = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => titleOnly,
  );
