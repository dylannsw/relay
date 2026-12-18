// Browser tabs as the interface sees them: their order, which one is in front, and whether the
// empty "new tab" page is showing. The pages themselves live in Rust (src-tauri/src/browser.rs) and
// keep running when you leave the Browser page; this store outlives the page too.

import { useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, errorText, type BrowserKey, type BrowserMenu, type BrowserTabInfo } from "@/api";
import { toUrl } from "./address";
import { toast } from "sonner";

export interface BrowserState {
  tabs: BrowserTabInfo[];
  prompt?: { request: number; tab: number; origin: string; description: string };
  activeId: number | null;
  switching?: boolean;
  /** The new tab page: no page yet, the address bar waiting for one. */
  drafting: boolean;
  /**
   * Bumped to ask for the bar at the top (the command bar, which is also the address bar), and what
   * invoked it: `new-tab` brings the Browser view to the front, `address` opens it in place.
   * All web submissions open a new tab regardless of the request.
   */
  barSeq: number;
  barRequest: "address" | "new-tab";
  /** Bumped to bring the Browser page to the front (a link from Relay opened a tab). */
  showSeq: number;
}

let state: BrowserState = { tabs: [], activeId: null, drafting: true, barSeq: 0, barRequest: "address", showSeq: 0 };
const listeners = new Set<() => void>();
let started = false;

function set(patch: Partial<BrowserState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

const blank = (id: number, url = ""): BrowserTabInfo =>
  ({ id, url, title: "", favicon: null, loading: true, canGoBack: false, canGoForward: false });


const fail = (error: unknown) => toast.error(errorText(error));

// Native commands run asynchronously. Serialize selection, layout and focus changes so
// a delayed IPC response cannot undo a newer click.
let queue = Promise.resolve();
function ordered(work: () => Promise<void>) {
  queue = queue.then(work).catch((error) => { fail(error); });
  return queue;
}
export const layoutPage = (bounds: Parameters<typeof api.browser.layout>[0]) =>
  ordered(() => api.browser.layout(bounds));

let selection = 0;

// Keep the address label neutral until the native layer has hidden the previous document.
async function selectController(id: number, focus: boolean, request: number) {
  if (state.activeId !== id || state.drafting) return;
  try {
    await api.browser.activate(id, focus);
  } catch (error) {
    if (state.activeId === id && request === selection) {
      await api.browser.layout(null);
      set({ switching: false, tabs: state.tabs.map(t => t.id === id ? { ...t, failed: true, loading: false } : t) });
    }
    throw error;
  }
  if (request === selection && state.activeId === id) set({ switching: false });
}
export function openTab(url: string) {
  const request = ++selection;
  return ordered(async () => {
    const id = await api.browser.open(url);
    const front = selection === request;
    set({ tabs: [...state.tabs, blank(id, url)], ...(front && { activeId: id, drafting: false, switching: true }) });
    if (front) await selectController(id, true, request);
    else set({ tabs: state.tabs.map(t => t.id === id ? { ...t, unloaded: true, loading: false } : t) });
  });
}

/** The command bar always opens a new tab. Never navigate the existing document from here. */
export function go(input: string) {
  if (!input.trim()) return;
  const url = toUrl(input);
  if (!url) return toast.error("Enter a valid web address or start a search with ? and a space.");
  return void openTab(url);
}

/** Ctrl+T or New Tab: the new tab page, with the bar open for an address. */
export function newTab() {
  selection++;
  set({ drafting: true, barRequest: "new-tab", barSeq: state.barSeq + 1 });
}

/** Covering and uncovering, in the order asked (each waits for the one before). */
export const coverPage = (covered: boolean) => ordered(() => api.browser.cover(covered));

/** Brings the Browser page to the front, from wherever Relay is. */
export const showBrowser = () => set({ showSeq: state.showSeq + 1 });

/** Ctrl+L: opens the command bar without changing the current page. */
export function focusAddress() {
  set({ barRequest: "address", barSeq: state.barSeq + 1 });
}

/** The bar closed: a new tab page left without an address goes back to the tab you were on. */
export function barClosed(opened: boolean) {
  const back = !opened && state.drafting && state.activeId !== null && state.tabs.some((t) => t.id === state.activeId);
  set({ barRequest: "address", ...(back && { drafting: false }) });
  if (back) activate(state.activeId!, true);
}

/** What was typed in the bar for a web page, kept a few seconds after it closes (as Zen does). */
let kept: { text: string; at: number } | null = null;
const KEEP_MS = 5000;
export const keepTyped = (text: string) => void (kept = text.trim() ? { text, at: Date.now() } : null);
export const keptTyped = () => (kept && Date.now() - kept.at < KEEP_MS ? kept.text : "");

/** The tab in front, when a page is showing (not the new tab page). */
export const pageInFront = (s: BrowserState) => (s.drafting ? undefined : s.tabs.find((t) => t.id === s.activeId));

export function activate(id: number, focus = false) {
  if (!state.tabs.some(t => t.id === id)) return;
  const request = ++selection;
  set({ activeId: id, drafting: false, switching: true });
  void ordered(() => selectController(id, focus, request));
}

const closedListeners = new Set<(id: number) => void>();
export function onTabRemoved(fn: (id: number) => void) {
  closedListeners.add(fn);
  return () => { closedListeners.delete(fn); };
}

/** Closes a tab; the one to its right (or else left) comes to the front. */
export function closeTab(id: number) {
  const i = state.tabs.findIndex((t) => t.id === id);
  if (i < 0) return;
  closedListeners.forEach(fn => fn(id));
  const tabs = state.tabs.filter((t) => t.id !== id);
  void ordered(() => api.browser.close(id));
  if (state.activeId !== id) return set({ tabs });
  const next = tabs[i] ?? tabs[i - 1];
  set({ tabs, activeId: next?.id ?? null, drafting: !next, switching: !!next });
  if (next) activate(next.id);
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
  if (state.activeId !== null && !state.drafting) {
    const id = state.activeId;
    void ordered(() => api.browser.command(id, action));
  }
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

export function keepLoaded(id: number, keep: boolean) {
  void ordered(async () => {
    await api.browser.keepLoaded(id, keep);
    set({ tabs: state.tabs.map(t => t.id === id ? { ...t, keepLoaded: keep } : t) });
  });
}

/** Settings > Browser: how long a tab out of sight waits to be put to sleep and to be unloaded. Per device. */
export const SLEEP_OPTIONS = { 1: "1 minute", 5: "5 minutes", 15: "15 minutes", 30: "30 minutes", 0: "Never" } as const;
export const UNLOAD_OPTIONS = { 15: "15 minutes", 30: "30 minutes", 60: "1 hour", 120: "2 hours", 0: "Never" } as const;
const minutes = (key: string, fallback: number) => {
  const v = Number(localStorage.getItem(key) ?? fallback);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
};
let sleepTimes = { sleep: minutes("tabSleepMinutes", 5), unload: minutes("tabUnloadMinutes", 0) };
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

export function decide(request: number, allow: boolean) {
  if (request !== state.prompt?.request) return;
  set({ prompt: undefined });
  void api.browser.decide(request, allow).catch(fail);
}

function start() {
  if (started || !("__TAURI_INTERNALS__" in window)) return;
  started = true;
  void listen<[number, number, string, string]>("browser-prompt", ({ payload: [request, tab, origin, description] }) => {
    if (pageInFront(state)?.id !== tab) return void api.browser.decide(request, false).catch(fail);
    set({ prompt: { request, tab, origin, description } });
  });
  void listen<number>("browser-prompt-closed", ({payload}) => {
    if (state.prompt?.request === payload) set({ prompt: undefined });
  });
  void listen<[number, string]>("browser-certificate-error", ({payload: [tab, origin]}) => {
    if (pageInFront(state)?.id === tab) toast.error("Blocked an invalid certificate from " + origin);
  });
  void api.browser.onTab((info) => {
    const was = state.tabs.find((t) => t.id === info.id);
    if (!was) return;
    info = { ...info, keepLoaded: was.keepLoaded };
    // An unloaded tab loading again keeps its title and icon until the page has its own, and stays
    // faded until it has loaded.
    if (was.unloaded) {
      info = { ...info, title: info.title || was.title, favicon: info.favicon ?? was.favicon,
        faviconVariants: info.favicon ? info.faviconVariants : was.faviconVariants, unloaded: info.loading || !info.url.startsWith("http") };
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
    set({ tabs });
    activate(id, true);
  });
  void listen<[number, string]>("browser-failed", ({ payload: [id, url] }) => {
    set({ tabs: state.tabs.map(t => t.id === id ? { ...blank(id, url), failed: true, loading: false } : t),
      ...(state.activeId === id && { switching: false }) });
  });
  void api.browser.onClosed((id) => closeTab(id));
  void api.browser.onKey(onKey);
  // Save Image to Bookmarks, chosen in a page's menu (the menu layer, browser-menu.tsx): Add bookmark
  // opens here, in Relay's window.
  void listen<BrowserMenu["saveImage"]>("browser-save-image", (e) => {
    const save = e.payload;
    if (save) void import("./bookmark").then((m) => m.saveImage(save));
  });
}

const sameTab = (a: BrowserTabInfo, b: BrowserTabInfo) =>
  a.failed === b.failed && a.url === b.url && a.title === b.title && a.favicon === b.favicon && a.loading === b.loading &&
  a.faviconVariants?.native === b.faviconVariants?.native && a.faviconVariants?.nativeSize === b.faviconVariants?.nativeSize &&
  a.faviconVariants?.originalSize === b.faviconVariants?.originalSize &&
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
