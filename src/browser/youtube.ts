// Settings > Browser: whether every YouTube video opens in theater mode. Stored per device, off at first.

import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";

const KEY = "youtubeTheater";
let theater = localStorage.getItem(KEY) === "1";
const listeners = new Set<() => void>();

/** Hands the choice to the browser: the interface does it at startup, and each change does it again. */
export function sendYoutubeTheater() {
  void invoke("browser_set_youtube_theater", { enabled: theater }).catch(() => {});
}

export function setYoutubeTheater(next: boolean) {
  theater = next;
  localStorage.setItem(KEY, next ? "1" : "0");
  listeners.forEach((l) => l());
  sendYoutubeTheater();
}

export const useYoutubeTheater = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => theater,
  );
