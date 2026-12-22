// Browser tabs as the interface sees them: their order, which one is in front, and whether the
// empty "new tab" page is showing. The pages themselves live in Rust (src-tauri/src/browser.rs) and
// keep running when you leave the Browser page; this store outlives the page too.

import { useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, errorText, type BrowserKey, type BrowserMenu, type BrowserTabInfo } from "@/api";
import { bindingOf, keyToEvent } from "@/shortcuts";
import { toUrl } from "./address";
import { sendTracking } from "./tracking";
import { SESSION_KEY, decodeSession, encodeSession, validSessionUrl } from "./session";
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
   * invoked it: `new-tab` brings the Browser view to the front and opens a tab, `address` edits the
   * address of the page in front. Null once it closes, and when it opens as the command bar (Ctrl+K).
   */
  barSeq: number;
  barRequest: "address" | "new-tab" | null;
  /** Bumped to bring the Browser page to the front (a link from Relay opened a tab). */
  showSeq: number;
}

let state: BrowserState = { tabs: [], activeId: null, drafting: true, barSeq: 0, barRequest: null, showSeq: 0 };
const listeners = new Set<() => void>();
let started = false;
let hydrated = false;
let savedSnapshot: string | null = null;
let pendingRestore: { id: number; request: number } | null = null;

/**
 * What you do with tabs is saved at once. Pages report their title, icon and loading state in bursts, and
 * saving writes out every tab with its icon: a burst is saved once, shortly after it starts (or as Relay closes).
 */
const SAVE_AFTER = 400;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
const saveSoon = () => void (saveTimer ??= setTimeout(saveSession, SAVE_AFTER));
// (Not there in the store's tests, which run without a page.)
globalThis.addEventListener?.("beforeunload", () => { if (saveTimer) saveSession(); });

function saveSession() {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (!hydrated) return;
  const snapshot = encodeSession(state.tabs, state.tabs.findIndex(t => t.id === state.activeId));
  if (snapshot === savedSnapshot) return;
  try {
    if (snapshot === null) localStorage.removeItem(SESSION_KEY);
    else localStorage.setItem(SESSION_KEY, snapshot);
    savedSnapshot = snapshot;
  } catch { /* Storage failure must not interrupt browsing. */ }
}

/** `reported`: a page's own news, which is saved a little later. */
function set(patch: Partial<BrowserState>, reported = false) {
  state = { ...state, ...patch };
  if (patch.tabs || "activeId" in patch) (reported ? saveSoon : saveSession)();
  listeners.forEach((l) => l());
}

const blank = (id: number, url = ""): BrowserTabInfo =>
  ({ id, url, title: "", favicon: null, loading: true, canGoBack: false, canGoForward: false });


const fail = (error: unknown) => void toast.error(errorText(error));

// Selection, visibility and focus are barriers. Consecutive positions can be in flight
// together, but a hide or a tab switch must still wait for them and precede the next batch.
let queue = Promise.resolve();
let layouts = { ready: queue, latest: 0 };
function ordered(work: () => Promise<void>) {
  queue = queue.then(work).catch((error) => { fail(error); });
  layouts = { ready: queue, latest: 0 };
  return queue;
}

// Seed from the document's time origin so a shell reload can keep using the same native host.
let layoutSequence = Math.floor(performance.timeOrigin * 1000);
export function layoutPage(bounds: Parameters<typeof api.browser.layout>[0]) {
  if (!bounds) return ordered(() => api.browser.layout(null));
  const sequence = ++layoutSequence;
  const batch = layouts;
  batch.latest = sequence;
  const sent = batch.ready.then(() => {
    // Coalesce samples collected while an earlier command was still running.
    if (sequence !== batch.latest) return;
    return api.browser.layout(bounds, sequence);
  }).catch(fail);
  queue = Promise.all([queue, sent]).then(() => {});
  return sent;
}

let selection = 0;

/** Tabs that were unloaded and are loading their page again. */
const waking = new Set<number>();
/** Shows a tab's page. The address label stays neutral (`switching`) until the native layer has hidden the previous document. */
async function selectController(id: number, focus: boolean, request: number) {
  if (state.activeId !== id || state.drafting) return;
  // Showing an unloaded tab brings its page back: the tab leaves its faded look at once, while the
  // page loads (its title and icon are kept until the page has its own: see waking).
  if (state.tabs.some(t => t.id === id && t.unloaded)) {
    waking.add(id);
    set({ tabs: state.tabs.map(t => t.id === id ? { ...t, unloaded: false, loading: true } : t) });
  }
  try {
    await api.browser.activate(id, focus);
  } catch (error) {
    waking.delete(id);
    if (state.activeId === id && request === selection) {
      await api.browser.layout(null);
      set({ switching: false, tabs: state.tabs.map(t => t.id === id ? { ...t, failed: true, loading: false } : t) });
    }
    throw error;
  }
  if (request === selection && state.activeId === id) set({ switching: false });
}
export function openTab(url: string) {
  start();
  const request = ++selection;
  return ordered(async () => {
    const id = await api.browser.open(url);
    // A new user-opened tab may replace a snapshot after restoration failed completely.
    if (started && !hydrated) hydrated = true;
    const front = selection === request;
    set({ tabs: [...state.tabs, blank(id, url)], ...(front && { activeId: id, drafting: false, switching: true }) });
    if (front) await selectController(id, true, request);
    else set({ tabs: state.tabs.map(t => t.id === id ? { ...t, unloaded: true, loading: false } : t) });
  });
}

/** Goes to what was typed in the bar: in `tab` when its address was being edited, otherwise in a new tab. */
export function go(input: string, tab?: number) {
  if (!input.trim()) return;
  const url = toUrl(input);
  if (!url) return toast.error("Enter a valid web address or start a search with ? and a space.");
  if (tab === undefined || !state.tabs.some(t => t.id === tab)) return void openTab(url);
  const request = selection;
  void ordered(async () => {
    await api.browser.navigate(tab, url);
    await selectController(tab, true, request);
  });
}

/**
 * Ctrl+T or New Tab: the bar, open for an address. Over a web page (`browsing`, one is on screen) the page
 * stays in front behind the bar, as in Zen; from anywhere else the new tab page shows.
 */
export function newTab(browsing = true) {
  if (browsing && pageInFront(state)) return set({ barRequest: "new-tab", barSeq: state.barSeq + 1 });
  pendingRestore = null;
  selection++;
  set({ drafting: true, barRequest: "new-tab", barSeq: state.barSeq + 1 });
}

/** Covering and uncovering, in the order asked (each waits for the one before). */
export const coverPage = (covered: boolean) => ordered(() => api.browser.cover(covered));

/** A picture of tab `id`'s page as it is on screen (an object URL, to be revoked), or null; in order with covering. */
export async function pageStill(id: number): Promise<string | null> {
  let url: string | null = null;
  await ordered(async () => {
    const picture = await api.browser.still(id).catch(() => null);
    if (picture?.byteLength) url = URL.createObjectURL(new Blob([picture], { type: "image/jpeg" }));
  });
  return url;
}

/** Draws tab `id`'s page into `canvas` as it changes, until the returned function is called. A frame that comes while one is being decoded replaces any other waiting. */
export function pageLive(id: number, canvas: HTMLCanvasElement): () => void {
  let live = true;
  let busy = false;
  let next: ArrayBuffer | null = null;
  const draw = async () => {
    if (busy) return;
    busy = true;
    while (live && next) {
      const picture = next;
      next = null;
      const frame = await createImageBitmap(new Blob([picture], { type: "image/jpeg" })).catch(() => null);
      if (!frame) continue;
      if (live) {
        if (canvas.width !== frame.width) canvas.width = frame.width;
        if (canvas.height !== frame.height) canvas.height = frame.height;
        canvas.getContext("2d")?.drawImage(frame, 0, 0);
      }
      frame.close();
    }
    busy = false;
  };
  const stop = api.browser.live(id, (picture) => {
    next = picture;
    void draw();
  });
  return () => {
    live = false;
    stop();
  };
}

/** Brings the Browser page to the front, from wherever Relay is. */
export const showBrowser = () => set({ showSeq: state.showSeq + 1 });

/** Ctrl+L, or a click on the page's title: the bar with the page's address selected, to edit or replace. */
export function focusAddress() {
  set({ barRequest: "address", barSeq: state.barSeq + 1 });
}

/** The bar closed: a new tab page left without an address goes back to the tab you were on. */
export function barClosed(opened: boolean) {
  const back = !opened && state.drafting && state.activeId !== null && state.tabs.some((t) => t.id === state.activeId);
  set({ barRequest: null, ...(back && { drafting: false }) });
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
  pendingRestore = null;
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
  if (pendingRestore?.id === id) pendingRestore = null;
  closedListeners.forEach(fn => fn(id));
  const tabs = state.tabs.filter((t) => t.id !== id);
  void ordered(() => api.browser.close(id));
  if (state.activeId !== id) return set({ tabs });
  const next = tabs[i] ?? tabs[i - 1];
  set({ tabs, activeId: next?.id ?? null, drafting: !next, switching: !!next });
  if (next) activate(next.id);
}

/** `tabs` with one put before another, or last with null; the same array if that changes nothing. */
export function reorderTabs(tabs: BrowserTabInfo[], id: number, before: number | null): BrowserTabInfo[] {
  const tab = tabs.find((t) => t.id === id);
  if (!tab || id === before) return tabs;
  const next = tabs.filter((t) => t !== tab);
  const at = before === null ? next.length : next.findIndex((t) => t.id === before);
  if (at < 0) return tabs;
  next.splice(at, 0, tab);
  return next.some((t, i) => t !== tabs[i]) ? next : tabs;
}

/** Moves a tab in the sidebar (see reorderTabs). The order is saved with the session. */
export function moveTab(id: number, before: number | null) {
  const tabs = reorderTabs(state.tabs, id, before);
  if (tabs !== state.tabs) set({ tabs });
}

export function command(action: "back" | "forward" | "reload" | "stop") {
  if (state.activeId !== null && !state.drafting) {
    const id = state.activeId;
    void ordered(() => api.browser.command(id, action));
  }
}

/** Zooms the page in front; its site keeps the level. */
export function zoomPage(action: "in" | "out" | "reset") {
  if (state.activeId !== null && !state.drafting) {
    const id = state.activeId;
    void ordered(() => api.browser.zoom(id, action));
  }
}

export function reloadTab(id: number) {
  void ordered(async () => { if (state.tabs.some(t => t.id === id)) await api.browser.command(id, "reload"); });
}

let unloading = false;
export async function unloadTabs(ids: number[]) {
  if (unloading) return;
  const targets = ids.filter(id => state.tabs.some(t => t.id === id && !t.unloaded));
  if (!targets.length) return void toast("No tabs to unload");
  unloading = true;
  try {
    const done = await api.browser.unload(targets);
    const skipped = targets.length - done.length;
    toast(done.length ? `Unloaded ${done.length} ${done.length === 1 ? "tab" : "tabs"}${skipped ? ` · ${skipped} skipped` : ""}` : `No tabs unloaded · ${skipped} skipped`);
  } catch (error) { fail(error); }
  finally { unloading = false; }
}

export function unloadOtherTabs() {
  const front = pageInFront(state);
  if (front) void unloadTabs(state.tabs.filter(t => t.id !== front.id && !t.unloaded).map(t => t.id));
}

/** A sidebar tab's right-click menu: the same rows in the menu layer and in Relay's own fallback. */
export type TabMenuRow = { id: number; name: string; label: string; enabled: boolean; separator?: boolean };
export function tabMenuRows(id: number): TabMenuRow[] {
  const t = state.tabs.find(x => x.id === id);
  return [
    { id: 1, name: "reload", label: "Reload", enabled: !!t },
    { id: 2, name: "unload", label: "Unload", enabled: !!t && id !== state.activeId && !t.keepLoaded && !t.loading && !t.unloaded },
    { id: 3, name: "duplicate", label: "Duplicate", enabled: !!t && validSessionUrl(t.url) },
    { id: 0, name: "", label: "", enabled: true, separator: true },
    { id: 4, name: "closeTab", label: "Close Tab", enabled: !!t },
  ];
}

/** A row chosen in a tab's menu, checked against the tab as it is now. */
export function runTabMenu(id: number, row: number) {
  if (!tabMenuRows(id).some(r => r.id === row && r.enabled && !r.separator)) return;
  switch (row) {
    case 1: return reloadTab(id);
    case 2: return void unloadTabs([id]);
    case 3: return duplicateTab(id);
    case 4: return closeTab(id);
  }
}

/**
 * Opens a tab's menu in the menu layer above the live page (browser-menu.tsx), so the page is never
 * covered. False when the layer can't: Relay then draws the menu itself.
 */
export async function openTabMenu(id: number, clientX: number, clientY: number): Promise<boolean> {
  const dpr = window.devicePixelRatio;
  try { return await api.browser.sidebarMenu(id, Math.round(clientX * dpr), Math.round(clientY * dpr), tabMenuRows(id)); }
  catch { return false; }
}

export function duplicateTab(id: number) {
  const source = state.tabs.find(t => t.id === id);
  if (!source || !validSessionUrl(source.url)) return;
  const request = ++selection;
  void ordered(async () => {
    const at = state.tabs.findIndex(t => t.id === id);
    if (at < 0) return;
    const copy = await api.browser.open(source.url);
    const current = state.tabs.findIndex(t => t.id === id);
    if (current < 0) { await api.browser.close(copy); return; }
    const tabs = [...state.tabs];
    tabs.splice(current + 1, 0, { ...blank(copy, source.url), title: source.title, favicon: source.favicon,
      faviconVariants: source.faviconVariants, unloaded: true, loading: false });
    const front = request === selection;
    set({ tabs, ...(front && { activeId: copy, drafting: false, switching: true, showSeq: state.showSeq + 1 }) });
    if (front) await selectController(copy, true, request);
  });
}

/** Relay's own shortcuts pressed in a page: replayed as the keys Relay listens for. */
function replay(key: string) {
  // On the page body, not window: handlers look at the target element.
  document.body.dispatchEvent(new KeyboardEvent("keydown", { ...keyToEvent(key), bubbles: true, cancelable: true }));
}

function onKey(action: BrowserKey) {
  switch (action) {
    case "newTab": return newTab();
    case "address": return focusAddress();
    case "close": return state.drafting ? undefined : state.activeId !== null && closeTab(state.activeId);
    // Through Relay's own Ctrl+Tab, so a page with focus cycles the whole sidebar the same way.
    case "nextTab": return replay("ctrl+Tab");
    case "prevTab": return replay("ctrl+shift+Tab");
    case "commandBar":
    case "addTask":
    case "history":
    case "downloads": return replay(bindingOf(action));
    case "bookmark": return void import("./bookmark").then((m) => m.bookmarkPage());
    case "unloadOtherTabs": return unloadOtherTabs();
    case "reload": return command("reload");
  }
}

/**
 * Ctrl+R and F5 (with Shift or Ctrl too) with Relay's interface in focus: on the Browser page they reload
 * the page in front, as with the page in focus (browser.rs's shortcut); anywhere, never Relay's interface.
 */
export function onReloadKey(e: KeyboardEvent, browserShowing: boolean) {
  const reload = e.key === "F5" || (e.ctrlKey && !e.altKey && e.code === "KeyR");
  if (!reload) return;
  e.preventDefault();
  if (browserShowing && !e.repeat && pageInFront(state)) command("reload");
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

export function decide(request: number, allow: boolean, remember = true) {
  if (request !== state.prompt?.request) return;
  set({ prompt: undefined });
  void api.browser.decide(request, allow, remember).catch(fail);
}

export function activateRestored() {
  const pending = pendingRestore;
  if (!pending || pending.request !== selection || state.activeId !== pending.id || state.drafting) return;
  pendingRestore = null;
  void ordered(() => selectController(pending.id, false, pending.request));
}

function start() {
  if (started || typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  started = true;
  const registrations = [listen<[number, number, string, string]>("browser-prompt", ({ payload: [request, tab, origin, description] }) => {
    if (pageInFront(state)?.id !== tab) return void api.browser.decide(request, false).catch(fail);
    set({ prompt: { request, tab, origin, description } });
  }),
  listen<number>("browser-prompt-closed", ({payload}) => {
    if (state.prompt?.request === payload) set({ prompt: undefined });
  }),
  listen<[number, string]>("browser-certificate-error", ({payload: [tab, origin]}) => {
    if (pageInFront(state)?.id === tab) toast.error("Blocked an invalid certificate from " + origin);
  }),
  api.browser.onTab((info) => {
    const was = state.tabs.find((t) => t.id === info.id);
    if (!was) return;
    const reportedUrl = info.url;
    info = { ...info, keepLoaded: was.keepLoaded, zoom: was.zoom, url: validSessionUrl(info.url) ? info.url : was.url };
    // A tab loading again after being unloaded keeps its title and icon until the page has its own.
    // It is no longer faded: that ended when it was shown.
    if (was.unloaded || waking.has(info.id)) {
      const blankPage = !validSessionUrl(reportedUrl);
      if (!info.loading && !blankPage) waking.delete(info.id);
      info = { ...info, title: info.title || was.title, favicon: info.favicon ?? was.favicon,
        faviconVariants: info.favicon ? info.faviconVariants : was.faviconVariants, unloaded: was.unloaded && (info.loading || blankPage) };
    }
    // (WebView2 often reports the same state twice: nothing to redraw then.)
    if (sameTab(was, info)) return;
    set({ tabs: state.tabs.map((t) => (t.id === info.id ? info : t)) }, true);
  }),
  api.browser.onZoom((id, zoom) => {
    if (state.tabs.some(t => t.id === id && t.zoom !== zoom)) set({ tabs: state.tabs.map(t => t.id === id ? { ...t, zoom } : t) }, true);
  }),
  api.browser.onUnloaded((id) => {
    waking.delete(id);
    set({ tabs: state.tabs.map((t) => (t.id === id ? { ...t, unloaded: true, loading: false } : t)) });
  }),
  api.browser.onOpened(({ id, opener }) => {
    // Right after the tab that opened it, in front.
    const at = state.tabs.findIndex((t) => t.id === opener);
    const tabs = [...state.tabs];
    tabs.splice(at < 0 ? tabs.length : at + 1, 0, blank(id));
    set({ tabs });
    activate(id, true);
  }),
  listen<[number, string]>("browser-failed", ({ payload: [id, url] }) => {
    set({ tabs: state.tabs.map(t => t.id === id ? { ...blank(id, url), failed: true, loading: false } : t),
      ...(state.activeId === id && { switching: false }) });
  }),
  api.browser.onClosed((id) => closeTab(id)),
  api.browser.onKey(onKey),
  // A row chosen in a sidebar tab's menu, drawn in the menu layer (openTabMenu).
  listen<[number, number]>("browser-tab-menu", ({ payload: [id, row] }) => runTabMenu(id, row)),
  // Save Image to Bookmarks, chosen in a page's menu (the menu layer, browser-menu.tsx): Add bookmark
  // opens here, in Relay's window.
  listen<BrowserMenu["saveImage"]>("browser-save-image", (e) => {
    const save = e.payload;
    if (save) void import("./bookmark").then((m) => m.saveImage(save));
  })];
  sendSleepTimes();
  sendTracking();
  const restoreRequest = selection;
  void ordered(async () => {
    await Promise.all(registrations);
    let saved = null;
    try { savedSnapshot = localStorage.getItem(SESSION_KEY); saved = decodeSession(savedSnapshot); } catch { /* unavailable */ }
    if (!saved) { hydrated = true; return; }
    const rows: { source: number; tab: BrowserTabInfo }[] = [];
    for (const [source, row] of saved.tabs.entries()) {
      try {
        const id = await api.browser.open(row.url);
        rows.push({ source, tab: { ...blank(id, row.url), title: row.title, favicon: row.favicon ?? null, loading: false, unloaded: true } });
      } catch { /* Continue with other reservations. */ }
    }
    if (!rows.length) return; // Keep the snapshot if every reservation failed.
    const chosen = rows.find(row => row.source === saved.activeIndex) ?? rows[0];
    const unchanged = selection === restoreRequest;
    if (unchanged) pendingRestore = { id: chosen.tab.id, request: restoreRequest };
    set({ tabs: rows.map(row => row.tab), activeId: chosen.tab.id, ...(unchanged && { drafting: false }) });
    hydrated = true;
    saveSession();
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

/**
 * One part of the browser's state: redraws only when it changes. `select` returns a plain value or
 * something already in the state (a tab), never a new object.
 */
export const useBrowserSelect = <T,>(select: (s: BrowserState) => T): T =>
  useSyncExternalStore(subscribe, () => select(state));

/** The tab in front on the Browser page (`browsing`), or undefined. */
export const usePageInFront = (browsing = true) => useBrowserSelect((s) => (browsing ? pageInFront(s) : undefined));
export const browserState = () => state;
