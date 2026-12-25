// The frosted window background (Settings > Appearance): the sidebar, the margin round the main panel and the
// gaps between split panes let a blur of what's behind Relay through. Windows draws the blur beneath Relay's
// webview (src-tauri/src/frost.rs) and styles.css tints it, wherever <html> has `data-frosted`.

import { useSyncExternalStore } from "react";
import { api } from "./api";
import { getAppearance, onAppearance } from "./appearance";

/** Why the background is solid though the setting is on: Windows' transparency effects are off, or it can't draw it. */
export type FrostBlock = "effects-off" | "unsupported" | null;

const effectsOff = matchMedia("(prefers-reduced-transparency: reduce)");
let unsupported = false;
let asked = 0;
/** The last change sent to Rust: one at a time, so a dragged slider's can't land out of order. */
let sent: Promise<unknown> = Promise.resolve();
const listeners = new Set<() => void>();

const wanted = () => getAppearance().frosted && !effectsOff.matches && !unsupported;
const mark = (on: boolean) => document.documentElement.toggleAttribute("data-frosted", on);

/** Turning on, the blur is there before the background lets it through; turning off, the background is solid first. */
async function sync() {
  const on = wanted();
  const turn = ++asked;
  if (!on) mark(false);
  await sent;
  if (turn !== asked) return;
  const sending = api.setWindowFrost(on, getAppearance().frostBlur).catch(() => false);
  sent = sending;
  const drawn = await sending;
  if (turn !== asked) return;
  if (on && !drawn) unsupported = true;
  mark(on && drawn);
  listeners.forEach((l) => l());
}

/** Call once before rendering, after `initAppearance`. */
export function initFrost() {
  // Rust starts with the blur drawn, so the first paint can already be frosted.
  mark(wanted());
  void sync();
  let last = getAppearance();
  onAppearance(() => {
    const now = getAppearance();
    const changed = now.frosted !== last.frosted || now.frostBlur !== last.frostBlur;
    last = now;
    if (changed) void sync();
  });
  effectsOff.addEventListener("change", () => void sync());
}

let tuning = 0;
let held = false;
/** While the frost is being adjusted, the dimming behind Settings lifts, so the sidebar shows what each change does. */
export function showFrost() {
  const root = document.documentElement;
  root.setAttribute("data-frost-tuning", "");
  window.clearTimeout(tuning);
  if (!held) tuning = window.setTimeout(() => root.removeAttribute("data-frost-tuning"), 1200);
}

/** A slider was taken hold of, or let go: the dimming stays lifted for as long as it's held. */
export function holdFrost(on: boolean) {
  held = on;
  showFrost();
}

export function useFrostBlock(): FrostBlock {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => (unsupported ? "unsupported" : effectsOff.matches ? "effects-off" : null),
  );
}
