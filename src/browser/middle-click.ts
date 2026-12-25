// What a middle-clicked link in a page does (Settings > Browser): opens a tab behind the page, or in front.
// Stored per device.

import { useSyncExternalStore } from "react";

export const MIDDLE_CLICKS = {
  background: "Background tab",
  front: "Tab in front",
} as const;
export type MiddleClick = keyof typeof MIDDLE_CLICKS;

const KEY = "middleClickOpens";
let choice: MiddleClick = localStorage.getItem(KEY) === "front" ? "front" : "background";
const listeners = new Set<() => void>();

export const middleClick = () => choice;

export function setMiddleClick(next: MiddleClick) {
  choice = next;
  localStorage.setItem(KEY, next);
  listeners.forEach((l) => l());
}

export const useMiddleClick = () =>
  useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, middleClick);
