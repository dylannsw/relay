// What the tabs are playing, for the media card at the foot of the sidebar (media-card.tsx). A tab joins
// when its page has made sound for a moment and stays, paused or not, until its card or the tab is closed
// or its page has nothing to play any more; only one that's playing gets a card (useMediaElsewhere). Pages don't tell when their player changes, so the card reads
// again when there's a sign of it (sound starting or stopping, a new title) and now and then as it plays,
// and counts the seconds itself in between.

import { useSyncExternalStore } from "react";
import { api, isTauri, type BrowserMedia, type MediaAction } from "@/api";
import { onTabRemoved } from "@/browser/store";

export interface TabMedia extends BrowserMedia {
  tab: number;
  /** When `position` was so (performance.now). */
  at: number;
  /** Paused with its card's own button: the card stays, to play it again. */
  held?: boolean;
}

/** Sound shorter than this (a notification's ping) gets no card, as in Zen. */
const SETTLE_MS = 1000;
/** How long a page's player gets to act on a button before it's read again. */
const ACT_MS = 300;

/** Newest first. */
let playing: TabMedia[] = [];
const listeners = new Set<() => void>();
const set = (next: TabMedia[]) => {
  playing = next;
  listeners.forEach((l) => l());
};
const mediaOf = (tab: number) => playing.find((m) => m.tab === tab);
const patch = (tab: number, change: Partial<TabMedia>) => set(playing.map((m) => (m.tab === tab ? { ...m, ...change } : m)));

const audible = new Set<number>();
const settling = new Map<number, ReturnType<typeof setTimeout>>();
/** The last reading or button of each tab: an answer that comes after a newer one is dropped. */
const asked = new Map<number, number>();
let asks = 0;
const ask = (tab: number) => {
  asked.set(tab, ++asks);
  return asks;
};

/** Where it has got to by now, in seconds. */
export function positionNow(m: Pick<TabMedia, "position" | "duration" | "rate" | "paused" | "at">, now = performance.now()): number {
  const at = m.paused ? m.position : m.position + ((now - m.at) / 1000) * m.rate;
  return Math.max(0, m.duration === null ? at : Math.min(at, m.duration));
}

/** Reads what a tab is playing. `join`: it gets a card if it has none. */
export async function refreshMedia(tab: number, join = false) {
  const request = ask(tab);
  const info = await api.browser.media(tab).catch(() => undefined);
  if (asked.get(tab) !== request) return;
  const was = mediaOf(tab);
  // Asleep (nothing plays then) or too busy to answer: what's known stays.
  if (info === undefined) return void (was && !was.paused && !audible.has(tab) && patch(tab, { position: positionNow(was), paused: true }));
  if (info === null) return dropMedia(tab);
  const next: TabMedia = { ...info, tab, at: performance.now(), held: info.paused && was?.held };
  if (was) set(playing.map((m) => (m === was ? next : m)));
  else if (join) set([next, ...playing]);
}

export function dropMedia(tab: number) {
  clearTimeout(settling.get(tab));
  settling.delete(tab);
  asked.delete(tab);
  if (mediaOf(tab)) set(playing.filter((m) => m.tab !== tab));
}

function onAudio(tab: number, on: boolean) {
  if (on) audible.add(tab);
  else audible.delete(tab);
  clearTimeout(settling.get(tab));
  settling.delete(tab);
  const was = mediaOf(tab);
  if (was) {
    // Started again: it's the newest.
    if (on && was.paused) set([was, ...playing.filter((m) => m !== was)]);
    void refreshMedia(tab);
  } else if (on) {
    settling.set(tab, setTimeout(() => { settling.delete(tab); void refreshMedia(tab, true); }, SETTLE_MS));
  }
}

async function act(tab: number, action: MediaAction, at?: number): Promise<boolean> {
  ask(tab);
  const done = await api.browser.mediaAction(tab, action, at).catch(() => false);
  if (mediaOf(tab)) setTimeout(() => void refreshMedia(tab), ACT_MS);
  return done;
}

export function toggleMedia(m: TabMedia) {
  patch(m.tab, { position: positionNow(m), at: performance.now(), paused: !m.paused, held: !m.paused });
  void act(m.tab, m.paused ? "play" : "pause");
}

export function seekMedia(m: TabMedia, position: number) {
  const to = Math.max(0, Math.min(m.duration ?? position, position));
  patch(m.tab, { position: to, at: performance.now() });
  void act(m.tab, "seek", to);
}

export function muteMedia(m: TabMedia) {
  if (m.muted === null) return;
  patch(m.tab, { muted: !m.muted });
  void act(m.tab, m.muted ? "unmute" : "mute");
}

export const mediaButton = (m: TabMedia, action: "next" | "previous" | "pip") => void act(m.tab, action);

/** Pauses it and puts its card away; it comes back when it plays again (or at once, if it wouldn't pause). */
export function closeMedia(m: TabMedia) {
  dropMedia(m.tab);
  if (!m.paused) void act(m.tab, "pause").then((done) => { if (!done && audible.has(m.tab)) void refreshMedia(m.tab, true); });
}

let started = false;
function subscribe(l: () => void) {
  if (!started && isTauri) {
    started = true;
    void api.browser.onAudio(onAudio);
    // (Unloading a tab closes its page without a word about its sound.)
    const gone = (tab: number) => { audible.delete(tab); dropMedia(tab); };
    void api.browser.onUnloaded(gone);
    onTabRemoved(gone);
  }
  listeners.add(l);
  return () => void listeners.delete(l);
}

/**
 * The newest media playing in a tab that isn't `front`, or `beside` it: the ones you're looking at. The tab whose
 * card is `up` counts paused too: whether it goes then is the card's to say.
 */
export const useMediaElsewhere = (front: number | null, beside?: number, up: number | null = null): TabMedia | undefined =>
  useSyncExternalStore(subscribe, () => playing.find((m) => m.tab !== front && m.tab !== beside && (!m.paused || m.tab === up)));
