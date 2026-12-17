// Browser tabs as the interface sees them: their order, which one is in front, and whether the
// empty "new tab" page is showing. The pages themselves live in Rust (src-tauri/src/browser.rs) and
// keep running when you leave the Browser page; this store outlives the page too.

import { useSyncExternalStore } from "react";
import { api, errorText, type BrowserKey, type BrowserMenu, type BrowserTabInfo } from "@/api";
import { toast } from "sonner";

export interface BrowserState {
  tabs: BrowserTabInfo[];
  activeId: number | null;
  /** The new tab page: no page yet, the address bar waiting for one. */
  drafting: boolean;
  /**
   * Bumped to ask for the bar at the top (the command bar, which is also the address bar), and what
   * it's for: `current` goes to the tab in front, `new` opens a new tab.
   */
  barSeq: number;
  barTarget: "current" | "new";
  /** Bumped to bring the Browser page to the front (a link from Relay opened a tab). */
  showSeq: number;
  /** A page's right-click menu, drawn in Relay's style. */
  menu: BrowserMenu | null;
  /**
   * A still of the page, drawn in its place while something of Relay's is over it (the live page is a
   * native layer above Relay's HTML). Kept after the menu closes while a dialog it opened is up.
   */
  still: string | null;
  /** The page is beneath Relay, its still in its place (BrowserPage). */
  beneath: boolean;
}

let state: BrowserState = { tabs: [], activeId: null, drafting: true, barSeq: 0, barTarget: "current", showSeq: 0, menu: null, still: null, beneath: false };
const listeners = new Set<() => void>();
let started = false;

function set(patch: Partial<BrowserState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

const blank = (id: number, url = ""): BrowserTabInfo =>
  ({ id, url, title: "", favicon: null, loading: true, canGoBack: false, canGoForward: false });

/** What was typed in the address bar, as an address: a web address as is, anything else a search. */
export function toUrl(input: string): string {
  const text = input.trim();
  if (/^https?:\/\//i.test(text)) return text;
  if (!/\s/.test(text) && (/^localhost(:\d+)?(\/|$)/i.test(text) || /^[^/]+\.[a-z]{2,}(:\d+)?(\/|$)/i.test(text))) {
    return `${/^localhost/i.test(text) ? "http" : "https"}://${text}`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(text)}`;
}

const fail = (error: unknown) => toast.error(errorText(error));

/** Opens `url` in a new tab in front. */
export async function openTab(url: string) {
  try {
    const id = await api.browser.open(url, true);
    set({ tabs: [...state.tabs, blank(id, url)], activeId: id, drafting: false });
  } catch (error) {
    fail(error);
  }
}

/** The bar's Enter on a web row: `current` sends the tab in front there, `new` opens a tab. */
export function go(input: string, target: "current" | "new") {
  if (!input.trim()) return;
  const url = toUrl(input);
  if (target === "new" || state.drafting || state.activeId === null) return void openTab(url);
  const id = state.activeId;
  void api.browser.navigate(id, url).then(() => api.browser.activate(id, true)).catch(fail);
}

/** Ctrl+T or New Tab: the new tab page, with the bar open for an address. */
export function newTab() {
  set({ drafting: true, barTarget: "new", barSeq: state.barSeq + 1 });
}

/** The menu being closed: answered already, still drawn until the page is whole (closeMenu). */
let closing: number | null = null;

/**
 * Answers the page's menu: the row chosen, or null when it closed. Over the live page, the page is made
 * whole first and the menu goes after (a frame later, once that's on screen), so the hole it showed
 * through never shows empty.
 */
export function closeMenu(command: number | null) {
  const menu = state.menu;
  if (!menu || closing === menu.request) return;
  closing = menu.request;
  void api.browser.menuChoose(menu.request, command).catch(fail);
  const whole = state.beneath ? Promise.resolve() : api.browser.clip([]).then(() => new Promise((done) => requestAnimationFrame(done)));
  void whole.catch(() => {}).finally(() => state.menu === menu && set({ menu: null }));
}

/** How long a moved menu waits on the page's new one before it goes anyway (the page kept the click). */
const MOVE_WAIT_MS = 400;

/**
 * A right-click on the page's still while its menu is open (x, y in physical pixels of the window's
 * client area): the click goes on to the page, whose menu for that spot then takes this one's place
 * (onMenu). Until it comes, this one stays drawn, answered, and the page stays beneath, so nothing
 * flickers between the two.
 */
export function moveMenu(x: number, y: number) {
  const menu = state.menu;
  if (!menu || closing === menu.request) return;
  closing = menu.request;
  void api.browser.menuAt(menu.request, x, y).catch(fail);
  setTimeout(() => {
    if (state.menu !== menu) return;
    set({ menu: null });
    // No menu came: the keyboard goes back to the page, as after any menu.
    if (state.activeId !== null) void api.browser.activate(state.activeId, true).catch(() => {});
  }, MOVE_WAIT_MS);
}

/** The page is back on top: its still goes. */
export const dropStill = () => state.still && set({ still: null });

/** The page went beneath Relay, or came back on top. */
export const setBeneath = (beneath: boolean) => state.beneath !== beneath && set({ beneath });

/** Covering and uncovering, in the order asked (each waits for the one before). */
let covering: Promise<unknown> = Promise.resolve();
export const coverPage = (covered: boolean) =>
  (covering = covering.then(() => api.browser.cover(covered)).catch(() => {}));

/** Brings the Browser page to the front, from wherever Relay is. */
export const showBrowser = () => set({ showSeq: state.showSeq + 1 });

/** Ctrl+L: the bar, for the tab in front. */
export function focusAddress() {
  set({ barTarget: "current", barSeq: state.barSeq + 1 });
}

/** The bar closed: a new tab page left without an address goes back to the tab you were on. */
export function barClosed(opened: boolean) {
  const back = !opened && state.drafting && state.activeId !== null && state.tabs.some((t) => t.id === state.activeId);
  set({ barTarget: "current", ...(back && { drafting: false }) });
  if (back) void api.browser.activate(state.activeId!, true).catch(fail);
}

/** What was typed in the bar for a web page, kept a few seconds after it closes (as Zen does). */
let kept: { text: string; at: number } | null = null;
const KEEP_MS = 5000;
export const keepTyped = (text: string) => void (kept = text.trim() ? { text, at: Date.now() } : null);
export const keptTyped = () => (kept && Date.now() - kept.at < KEEP_MS ? kept.text : "");

/** The tab in front, when a page is showing (not the new tab page). */
export const pageInFront = (s: BrowserState) => (s.drafting ? undefined : s.tabs.find((t) => t.id === s.activeId));

export function activate(id: number, focus = false) {
  set({ activeId: id, drafting: false });
  void api.browser.activate(id, focus).catch(fail);
}

/** Closes a tab; the one to its right (or else left) comes to the front. */
export function closeTab(id: number) {
  const i = state.tabs.findIndex((t) => t.id === id);
  if (i < 0) return;
  const tabs = state.tabs.filter((t) => t.id !== id);
  void api.browser.close(id).catch(fail);
  if (state.activeId !== id) return set({ tabs });
  const next = tabs[i] ?? tabs[i - 1];
  set({ tabs, activeId: next?.id ?? null, drafting: !next });
  if (next) void api.browser.activate(next.id, false).catch(fail);
}

/** The next (1) or previous (-1) tab, wrapping round; the new tab page counts as one past the end. */
export function step(by: 1 | -1) {
  const { tabs } = state;
  if (!tabs.length) return;
  const i = state.drafting ? (by === 1 ? -1 : tabs.length) : tabs.findIndex((t) => t.id === state.activeId);
  const next = tabs[(i + by + tabs.length) % tabs.length];
  activate(next.id, true);
}

export function command(action: "back" | "forward" | "reload" | "stop") {
  if (state.activeId !== null && !state.drafting) void api.browser.command(state.activeId, action).catch(fail);
}

/** Relay's own shortcuts pressed in a page: replayed as the keys Relay listens for. */
function replay(key: string, shift: boolean) {
  // On the page body, not window: handlers look at the target element.
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true, shiftKey: shift, bubbles: true, cancelable: true }));
}

function onKey(action: BrowserKey) {
  switch (action) {
    case "newTab": return newTab();
    case "address": return focusAddress();
    case "close": return state.drafting ? undefined : state.activeId !== null && closeTab(state.activeId);
    case "nextTab": return step(1);
    case "prevTab": return step(-1);
    case "commandBar": return replay("k", false);
    case "addTask": return replay("K", true);
    case "bookmark": return void import("./bookmark").then((m) => m.bookmarkPage());
  }
}

/** Settings > Browser: how long a tab out of sight waits to be put to sleep and to be unloaded. Per device. */
export const SLEEP_OPTIONS = { 1: "1 minute", 5: "5 minutes", 15: "15 minutes", 30: "30 minutes", 0: "Never" } as const;
export const UNLOAD_OPTIONS = { 15: "15 minutes", 30: "30 minutes", 60: "1 hour", 120: "2 hours", 0: "Never" } as const;
const minutes = (key: string, fallback: number) => {
  const v = Number(localStorage.getItem(key) ?? fallback);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
};
let sleepTimes = { sleep: minutes("tabSleepMinutes", 5), unload: minutes("tabUnloadMinutes", 30) };
const sleepListeners = new Set<() => void>();

function sendSleepTimes() {
  void api.browser.setSleep(sleepTimes.sleep || null, sleepTimes.unload || null).catch(fail);
}

/** Minutes, 0 for never. */
export function setSleepTimes(next: Partial<typeof sleepTimes>) {
  sleepTimes = { ...sleepTimes, ...next };
  localStorage.setItem("tabSleepMinutes", String(sleepTimes.sleep));
  localStorage.setItem("tabUnloadMinutes", String(sleepTimes.unload));
  sleepListeners.forEach((l) => l());
  if (started) sendSleepTimes();
}

export const useSleepTimes = () =>
  useSyncExternalStore(
    (l) => {
      sleepListeners.add(l);
      return () => sleepListeners.delete(l);
    },
    () => sleepTimes,
  );

function start() {
  if (started || !("__TAURI_INTERNALS__" in window)) return;
  started = true;
  void api.browser.onTab((info) => {
    const was = state.tabs.find((t) => t.id === info.id);
    if (!was) return;
    // An unloaded tab loading again keeps its title and icon until the page has its own, and stays
    // faded until it has loaded.
    if (was.unloaded) {
      info = { ...info, title: info.title || was.title, favicon: info.favicon ?? was.favicon, unloaded: info.loading || !info.url.startsWith("http") };
    }
    // (WebView2 often reports the same state twice: nothing to redraw then.)
    if (sameTab(was, info)) return;
    set({ tabs: state.tabs.map((t) => (t.id === info.id ? info : t)) });
  });
  void api.browser.onUnloaded((id) =>
    set({ tabs: state.tabs.map((t) => (t.id === id ? { ...t, unloaded: true, loading: false } : t)) }));
  sendSleepTimes();
  void api.browser.onOpened(({ id, opener }) => {
    // Right after the tab that opened it, in front.
    const at = state.tabs.findIndex((t) => t.id === opener);
    const tabs = [...state.tabs];
    tabs.splice(at < 0 ? tabs.length : at + 1, 0, blank(id));
    set({ tabs, activeId: id, drafting: false });
  });
  void api.browser.onClosed((id) => closeTab(id));
  void api.browser.onKey(onKey);
  void api.browser.onMenu((menu) => {
    // A menu still open from before is answered first: WebView2 waits on each one.
    if (state.menu) void api.browser.menuChoose(state.menu.request, null).catch(() => {});
    set({ menu, ...(!state.beneath && { still: null }) });
  });
  // Only for the menu that's open: one that has closed shows over the live page to the end.
  void api.browser.onStill(({ request, snapshot }) => {
    if (snapshot && state.menu?.request === request && closing !== request) set({ still: snapshot });
  });
  void api.browser.onPageFocused((open) => state.menu && open.includes(state.menu.request) && closeMenu(null));
}

const sameTab = (a: BrowserTabInfo, b: BrowserTabInfo) =>
  a.url === b.url && a.title === b.title && a.favicon === b.favicon && a.loading === b.loading &&
  a.canGoBack === b.canGoBack && a.canGoForward === b.canGoForward && !!a.unloaded === !!b.unloaded;

function subscribe(l: () => void) {
  start();
  listeners.add(l);
  return () => listeners.delete(l);
}

/** All of the browser's state: redraws on any change. */
export const useBrowser = () => useSyncExternalStore(subscribe, () => state);

/**
 * One part of the browser's state: redraws only when it changes. `select` returns a plain value or
 * something already in the state (a tab), never a new object.
 */
export const useBrowserSelect = <T,>(select: (s: BrowserState) => T): T =>
  useSyncExternalStore(subscribe, () => select(state));

/** The tab in front on the Browser page (`browsing`), or undefined. */
export const usePageInFront = (browsing = true) => useBrowserSelect((s) => (browsing ? pageInFront(s) : undefined));
export const browserState = () => state;
