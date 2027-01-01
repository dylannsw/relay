// Browser tabs as the interface sees them: their order, which one is in front, and whether the
// empty "new tab" page is showing. The pages themselves live in Rust (src-tauri/src/browser.rs) and
// keep running when you leave the Browser page; this store outlives the page too.

import { useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, type BrowserKey, type BrowserMenu, type BrowserTabInfo } from "@/api";
import { bindingOf, keyToEvent } from "@/shortcuts";
import { toUrl } from "./address";
import { SEPARATOR, type MenuRow } from "./row-menu";
import { middleClick } from "./middle-click";
import { sendTracking } from "./tracking";
import { sendYoutubeTheater } from "./youtube";
import { afterTab, besideOnSide, clearOfSplits, joinTabs, OPPOSITE, settleSplits, sideOf, splitOf, splitPartner, type Side, type Split } from "./split";
import { hasClosed, keepClosed, takeClosed } from "./closed-tabs";
import { SESSION_KEY, decodeSession, encodeSession, validSessionUrl } from "./session";
import { toast } from "sonner";
import { toastError } from "@/lib/toast-error";

export interface BrowserState {
  tabs: BrowserTabInfo[];
  /** Tabs shown side by side, or one above the other (split.ts), each two neighbours in `tabs`. */
  splits: readonly Split[];
  prompt?: { request: number; tab: number; origin: string; description: string };
  /** The tab in front: of two side by side, the one last clicked in or chosen. */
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
  /** A split's page being dragged by its grip (pane-grip.tsx). */
  paneDrag?: PaneDrag;
}
/** `to`: where letting go would put it beside the other page, null for where it is. Let go, it has `landed` there, or goes `back`. */
export interface PaneDrag { tab: number; to: Side | "swap" | null; phase: "held" | "landed" | "back" }

let state: BrowserState = { tabs: [], splits: [], activeId: null, drafting: true, barSeq: 0, barRequest: null, showSeq: 0 };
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
  const at = (id: number | null) => state.tabs.findIndex(t => t.id === id);
  const firsts = (splits: readonly Split[]) => splits.map((s) => at(s.tabs[0]));
  const snapshot = encodeSession(state.tabs, at(state.activeId), firsts(state.splits), firsts(state.splits.filter((s) => s.stacked)));
  if (snapshot === savedSnapshot) return;
  try {
    if (snapshot === null) localStorage.removeItem(SESSION_KEY);
    else localStorage.setItem(SESSION_KEY, snapshot);
    savedSnapshot = snapshot;
  } catch { /* Storage failure must not interrupt browsing. */ }
}

/** `reported`: a page's own news, which is saved a little later. */
function set(patch: Partial<BrowserState>, reported = false) {
  const next = { ...state, ...patch };
  // Tabs moved apart or closed end their split, whatever did it.
  state = { ...next, splits: settleSplits(next.tabs, next.splits) };
  if (patch.tabs || patch.splits || "activeId" in patch) (reported ? saveSoon : saveSession)();
  listeners.forEach((l) => l());
}

const blank = (id: number, url = ""): BrowserTabInfo =>
  ({ id, url, title: "", favicon: null, loading: true, canGoBack: false, canGoForward: false });


const fail = (error: unknown) => void toastError(error);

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
/** The pages on screen and where; null hides them. */
export function layoutPage(panes: Parameters<typeof api.browser.layout>[0] | null) {
  if (!panes?.length) return ordered(() => api.browser.layout([]));
  const sequence = ++layoutSequence;
  const batch = layouts;
  batch.latest = sequence;
  const sent = batch.ready.then(() => {
    // Coalesce samples collected while an earlier command was still running.
    if (sequence !== batch.latest) return;
    return api.browser.layout(panes, sequence);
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
    await api.browser.activate(id, focus, !splitOf(state.splits, id));
  } catch (error) {
    waking.delete(id);
    if (state.activeId === id && request === selection) {
      await api.browser.layout([]);
      set({ switching: false, tabs: state.tabs.map(t => t.id === id ? { ...t, failed: true, loading: false } : t) });
    }
    throw error;
  }
  if (request === selection && state.activeId === id) set({ switching: false });
}

/** Loads the page beside the one in front, if it's unloaded. The one in front is loaded by being chosen. */
export function wakePane(id: number) {
  void ordered(async () => {
    if (!state.tabs.some(t => t.id === id && t.unloaded) || !onScreen(state, id)) return;
    waking.add(id);
    set({ tabs: state.tabs.map(t => t.id === id ? { ...t, unloaded: false, loading: true } : t) });
    try {
      await api.browser.wake(id);
    } catch (error) {
      waking.delete(id);
      set({ tabs: state.tabs.map(t => t.id === id ? { ...t, failed: true, loading: false } : t) });
      throw error;
    }
  });
}

/** `side`: beside the page in front, there, rather than in its place. */
export function openTab(url: string, side?: Side) {
  start();
  const request = ++selection;
  return ordered(async () => {
    const id = await api.browser.open(url);
    // A new user-opened tab may replace a snapshot after restoration failed completely.
    if (started && !hydrated) hydrated = true;
    const front = selection === request;
    const tabs = [...state.tabs, blank(id, url)];
    const other = side && front ? besideOnSide(shownTabs(state), id, side) : undefined;
    const joined = other !== undefined && joinTabs(tabs, state.splits, id, other, side!);
    set({ tabs, ...joined, ...(front && { activeId: id, drafting: false, switching: !joined }) });
    if (front) await selectController(id, true, request);
    else set({ tabs: state.tabs.map(t => t.id === id ? { ...t, unloaded: true, loading: false } : t) });
  });
}

/**
 * Opens a page in a new tab behind the one in front, and loads it there. With no tab yet, it's the one the Browser
 * shows next. From the Library, which hides the tabs: a toast says it worked.
 */
export function openBehind(url: string) {
  start();
  return ordered(async () => {
    const id = await api.browser.open(url);
    if (started && !hydrated) hydrated = true;
    const first = state.activeId === null;
    set({ tabs: [...state.tabs, { ...blank(id, url), ...(first && { loading: false, unloaded: true }) }], ...(first && { activeId: id }) });
    try {
      if (!first) await api.browser.wake(id);
    } catch (error) {
      set({ tabs: state.tabs.map(t => t.id === id ? { ...t, failed: true, loading: false } : t) });
      throw error;
    }
    toast("Opened in a background tab");
  });
}

/** Goes to what was typed in the bar: in `tab` when its address was being edited, otherwise in a new tab. */
export function go(input: string, tab?: number) {
  if (!input.trim()) return;
  const url = toUrl(input);
  if (!url) return toastError("Not a web address. Type ? and a space to search.");
  if (tab === undefined || !state.tabs.some(t => t.id === tab)) {
    const side = splitNext;
    splitNext = undefined;
    return void openTab(url, side);
  }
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
  splitNext = undefined;
  if (browsing && pageInFront(state)) return set({ barRequest: "new-tab", barSeq: state.barSeq + 1 });
  pendingRestore = null;
  selection++;
  set({ drafting: true, barRequest: "new-tab", barSeq: state.barSeq + 1 });
}

/** Covering and uncovering, in the order asked (each waits for the one before). */
export const coverPage = (covered: boolean) => ordered(() => api.browser.cover(covered));

/** Pictures of these tabs' pages as they are on screen (object URLs, to be revoked), those that could be had; in order with covering. */
export async function pageStills(ids: readonly number[]): Promise<Map<number, string>> {
  const stills = new Map<number, string>();
  await ordered(async () => {
    await Promise.all(ids.map(async (id) => {
      const picture = await api.browser.still(id).catch(() => null);
      if (picture?.byteLength) stills.set(id, URL.createObjectURL(new Blob([picture], { type: "image/jpeg" })));
    }));
  });
  return stills;
}

const decode = (picture: ArrayBuffer) => createImageBitmap(new Blob([picture], { type: "image/jpeg" })).catch(() => null);
function paint(canvas: HTMLCanvasElement, frame: ImageBitmap) {
  if (canvas.width !== frame.width) canvas.width = frame.width;
  if (canvas.height !== frame.height) canvas.height = frame.height;
  canvas.getContext("2d")?.drawImage(frame, 0, 0);
}

/**
 * Draws tab `id`'s page into `canvas` once it has come to the size it was just laid out at (`fits`), which takes it a
 * moment, while `wanted`. For a page that doesn't change by itself: its live frames may stop one short.
 */
export async function drawPage(id: number, canvas: HTMLCanvasElement, fits: (frame: ImageBitmap) => boolean, wanted: () => boolean) {
  for (let tries = 0; tries < 6 && wanted(); tries++) {
    let picture: ArrayBuffer | null = null;
    await ordered(async () => { picture = await api.browser.still(id).catch(() => null); });
    const frame = picture && (picture as ArrayBuffer).byteLength ? await decode(picture) : null;
    const done = !!frame && wanted() && fits(frame);
    if (done) paint(canvas, frame);
    frame?.close();
    if (done) return;
    await new Promise((r) => setTimeout(r, 40));
  }
}

/** Draws tab `id`'s page into `canvas` as it changes (`drawn` is told of each frame), until the returned function is called. A frame that comes while one is being decoded replaces any other waiting. */
export function pageLive(id: number, canvas: HTMLCanvasElement, drawn: (frame: ImageBitmap) => void): () => void {
  let live = true;
  let busy = false;
  let next: ArrayBuffer | null = null;
  const draw = async () => {
    if (busy) return;
    busy = true;
    while (live && next) {
      const picture = next;
      next = null;
      const frame = await decode(picture);
      if (!frame) continue;
      if (live) {
        drawn(frame);
        paint(canvas, frame);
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
  splitNext = undefined;
  set({ barRequest: "address", barSeq: state.barSeq + 1 });
}

/** The bar closed: a new tab page left without an address goes back to the tab you were on. */
export function barClosed(opened: boolean) {
  splitNext = undefined;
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

/** The two tabs on screen when the one in front is half of a split. */
export const splitInFront = (s: BrowserState) => (s.drafting ? undefined : splitOf(s.splits, s.activeId));

/** The tabs whose pages show on the Browser page, left to right. */
export function shownTabs(s: BrowserState): readonly number[] {
  const front = pageInFront(s);
  return splitInFront(s)?.tabs ?? (front ? [front.id] : []);
}
const onScreen = (s: BrowserState, id: number) => shownTabs(s).includes(id);
/** Whether a tab has a page of its own to show, rather than a message of Relay's in its place (it stopped working, or was blocked). */
export const hasPage = (tab: BrowserTabInfo | undefined) => !!tab && !tab.failed && !tab.blocked;

/** The side a split's new tab goes on, while the bar waits for its address. */
let splitNext: Side | undefined;

/**
 * Puts tab `id` on one side of the page in front and brings it to the front. In a split, it takes the place of the
 * page on that side, or changes places if it's the one beside it. The page in front itself, on its own, gets a new
 * tab beside it on the other side, once the bar has an address for it.
 */
export function splitTab(id: number, side: Side) {
  if (!state.tabs.some((t) => t.id === id)) return;
  const shown = shownTabs(state);
  if (!shown.length) return activate(id, true);
  const other = besideOnSide(shown, id, side);
  if (other === undefined) {
    newTab();
    splitNext = OPPOSITE[side];
    return;
  }
  const joined = joinTabs(state.tabs, state.splits, id, other, side);
  if (!joined) return;
  set(joined);
  activate(id, true);
}

/** How long the pages take to settle once one is let go of, ms (styles.css, [data-pane-drag]). */
const PANE_SETTLE = 280;
let paneTimer = 0;

/** Holds `tab`'s page of the split in front. */
export function dragPane(tab: number, to: PaneDrag["to"]) {
  const { paneDrag: d } = state;
  if (d?.phase === "held" && d.tab === tab && d.to === to) return;
  window.clearTimeout(paneTimer);
  set({ paneDrag: { tab, to, phase: "held" } });
}

/** Lets go of it: `drop` puts it where that was to be, otherwise it stays. */
export function endPaneDrag(drop: boolean) {
  const { paneDrag: d } = state;
  if (d?.phase !== "held") return;
  const split = splitInFront(state);
  if (!split?.tabs.includes(d.tab)) return set({ paneDrag: undefined });
  const side = drop && (d.to === "swap" ? OPPOSITE[sideOf(split, d.tab)] : d.to);
  set({ paneDrag: { tab: d.tab, to: null, phase: side ? "landed" : "back" } });
  if (side) splitTab(d.tab, side);
  paneTimer = window.setTimeout(() => set({ paneDrag: undefined }), PANE_SETTLE);
}

/** Splits the tab in front with its neighbour, side by side in the list's order; it stays in front. */
export function splitWithNeighbour() {
  const tab = pageInFront(state);
  if (!tab || splitInFront(state)) return;
  const other = splitPartner(state.tabs, state.splits, tab.id);
  if (!other) return void toast("No other tab to split with");
  const joined = joinTabs(state.tabs, state.splits, other.id, tab.id, other.side);
  if (!joined) return;
  set(joined);
  activate(tab.id, true);
}

/** Shows the two tabs on screen on their own again. */
export function unsplitInFront() {
  const split = splitInFront(state);
  if (split) unsplitTab(split.tabs[0]);
}

/** Shows a split's two tabs on their own again. */
export function unsplitTab(id: number) {
  set({ splits: state.splits.filter((s) => !s.tabs.includes(id)) });
}

/** The page beside the one in front was clicked in, or its bar was. */
export function focusPane(id: number) {
  if (state.activeId !== id && splitInFront(state)?.tabs.includes(id)) activate(id);
}

export function activate(id: number, focus = false) {
  pendingRestore = null;
  if (!state.tabs.some(t => t.id === id)) return;
  const request = ++selection;
  set({ activeId: id, drafting: false, switching: !onScreen(state, id) });
  void ordered(() => selectController(id, focus, request));
}

const closedListeners = new Set<(id: number) => void>();
export function onTabRemoved(fn: (id: number) => void) {
  closedListeners.add(fn);
  return () => { closedListeners.delete(fn); };
}

/**
 * Closes a tab; the one split with it, or else to its right (or left), comes to the front. `reopenable`: kept for
 * reopenTab, unless its page closed itself (a sign-in window that has done its work).
 */
export function closeTab(id: number, reopenable = true) {
  const i = state.tabs.findIndex((t) => t.id === id);
  if (i < 0) return;
  if (pendingRestore?.id === id) pendingRestore = null;
  closedListeners.forEach(fn => fn(id));
  if (reopenable) keepClosed(state.tabs[i], i);
  const beside = splitOf(state.splits, id)?.tabs.find((t) => t !== id);
  const tabs = state.tabs.filter((t) => t.id !== id);
  void ordered(() => api.browser.close(id));
  if (state.activeId !== id) return set({ tabs });
  const next = tabs.find((t) => t.id === beside) ?? tabs[i] ?? tabs[i - 1];
  set({ tabs, activeId: next?.id ?? null, drafting: !next, switching: !!next });
  if (next) activate(next.id);
}

/** Opens the tab closed last again, in front and where it was in the sidebar; asked again, the one closed before it. */
export function reopenTab() {
  start();
  const last = takeClosed();
  if (!last) return void toast("No closed tabs to reopen");
  pendingRestore = null;
  const request = ++selection;
  void ordered(async () => {
    let id: number;
    try { id = await api.browser.open(last.url); }
    catch (error) { keepClosed(last, last.index, last.at); throw error; }
    if (started && !hydrated) hydrated = true;
    const tabs = [...state.tabs];
    // (Not between two that are split.)
    const there = tabs[last.index]?.id ?? null;
    const at = splitOf(state.splits, there)?.tabs[1] === there ? last.index + 1 : last.index;
    // Unloaded until it's chosen, so it keeps its title while the page loads.
    tabs.splice(at, 0, { ...blank(id, last.url), title: last.title, unloaded: true, loading: false });
    const front = request === selection;
    set({ tabs, ...(front && { activeId: id, drafting: false, switching: true, showSeq: state.showSeq + 1 }) });
    if (front) await selectController(id, true, request);
  });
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

/** Moves a tab in the sidebar (see reorderTabs), out of its split unless it only passes the tab beside it. The order is saved with the session. */
export function moveTab(id: number, before: number | null) {
  const tabs = reorderTabs(state.tabs, id, clearOfSplits(state.tabs, state.splits, id, before));
  if (tabs !== state.tabs) set({ tabs });
}

/** For the page in front, or for `id`'s, one of those on screen. */
export function command(action: "back" | "forward" | "reload" | "stop" | "proceed", id = state.activeId) {
  if (id !== null && onScreen(state, id)) {
    void ordered(() => api.browser.command(id, action));
  }
}

/** Copies the address of `id`'s page. True once it's on the clipboard. */
export async function copyLink(id: number): Promise<boolean> {
  const url = state.tabs.find((t) => t.id === id)?.url;
  if (!url || !validSessionUrl(url)) return false;
  try { await api.copyText(url); return true; }
  catch (error) { fail(error); return false; }
}

/** The shortcut: the page in front's address, with a toast, as nothing else shows it was copied. */
export function copyLinkInFront() {
  const page = pageInFront(state);
  if (page) void copyLink(page.id).then((copied) => { if (copied) toast.success("Link copied"); });
}

/** Zooms the page in front, or `id`'s; its site keeps the level. */
export function zoomPage(action: "in" | "out" | "reset", id = state.activeId) {
  if (id !== null && onScreen(state, id)) {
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
    toast(done.length ? `Unloaded ${done.length} ${done.length === 1 ? "tab" : "tabs"}${skipped ? ` · ${skipped} skipped` : ""}` : "No tabs unloaded");
  } catch (error) { fail(error); }
  finally { unloading = false; }
}

export function unloadOtherTabs() {
  const shown = shownTabs(state);
  if (shown.length) void unloadTabs(state.tabs.filter(t => !shown.includes(t.id) && !t.unloaded).map(t => t.id));
}

/** A sidebar tab's right-click menu: the same rows in the menu layer and in Relay's own fallback. */
export function tabMenuRows(id: number): MenuRow[] {
  const t = state.tabs.find(x => x.id === id);
  const split = splitOf(state.splits, id);
  return [
    { id: 1, name: "reload", label: "Reload", enabled: !!t },
    { id: 2, name: "unload", label: "Unload", enabled: !!t && id !== state.activeId && !onScreen(state, id) && !t.loading && !t.unloaded },
    { id: 3, name: "duplicate", label: "Duplicate", enabled: !!t && validSessionUrl(t.url) },
    split ? { id: 5, name: "unsplitTabs", label: "Split Tabs", enabled: true }
      : { id: 6, name: "splitTabs", label: "Open in Split View", enabled: !!t && !!pageInFront(state) },
    SEPARATOR,
    { id: 4, name: "closeTab", label: "Close Tab", enabled: !!t },
    { id: 7, name: "reopenTab", label: "Reopen Closed Tab", enabled: hasClosed() },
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
    case 7: return reopenTab();
    case 5: return unsplitTab(id);
    // (The tab on screen goes left and its new neighbour right, as with any other tab.)
    case 6: showBrowser(); return splitTab(id, shownTabs(state)[0] === id ? "left" : "right");
  }
}

export function duplicateTab(id: number) {
  const source = state.tabs.find(t => t.id === id);
  if (!source || !validSessionUrl(source.url)) return;
  const request = ++selection;
  void ordered(async () => {
    const at = state.tabs.findIndex(t => t.id === id);
    if (at < 0) return;
    const copy = await api.browser.open(source.url);
    if (!state.tabs.some(t => t.id === id)) { await api.browser.close(copy); return; }
    const tabs = [...state.tabs];
    tabs.splice(afterTab(tabs, state.splits, id), 0, { ...blank(copy, source.url), title: source.title, favicon: source.favicon,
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
    case "unloadOtherTabs": return unloadOtherTabs();
    case "splitTabs": return splitWithNeighbour();
    case "unsplitTabs": return unsplitInFront();
    case "copyLink": return copyLinkInFront();
    case "find": return void import("./find").then((m) => m.openFind());
    case "reopenTab": return reopenTab();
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

/** The last tab opened behind the page in front, which the next one goes after; over once another tab is chosen. */
let opened: { opener: number; last: number; selection: number } | undefined;

function start() {
  if (started || typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  started = true;
  const registrations = [listen<[number, number, string, string]>("browser-prompt", ({ payload: [request, tab, origin, description] }) => {
    if (!onScreen(state, tab)) return void api.browser.decide(request, false).catch(fail);
    set({ prompt: { request, tab, origin, description } });
  }),
  listen<number>("browser-prompt-closed", ({payload}) => {
    if (state.prompt?.request === payload) set({ prompt: undefined });
  }),
  listen<[number, string]>("browser-certificate-error", ({payload: [tab, origin]}) => {
    if (onScreen(state, tab)) toastError(`Blocked ${origin}. Invalid certificate.`);
  }),
  listen<number>("browser-focused", ({ payload }) => focusPane(payload)),
  api.browser.onTab((info) => {
    const was = state.tabs.find((t) => t.id === info.id);
    if (!was) return;
    const reportedUrl = info.url;
    info = { ...info, zoom: was.zoom, url: validSessionUrl(info.url) ? info.url : was.url };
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
  api.browser.onOpened(({ id, opener, middle }) => {
    // Right after the tab that opened it, or after those it has opened behind it since it came to the front.
    const tabs = [...state.tabs];
    const follows = opened?.opener === opener && opened.selection === selection && tabs.some((t) => t.id === opened?.last);
    tabs.splice(afterTab(tabs, state.splits, follows ? opened!.last : opener), 0, blank(id));
    set({ tabs });
    if (middle && middleClick() === "background") opened = { opener, last: id, selection };
    else activate(id, true);
  }),
  listen<[number, string]>("browser-failed", ({ payload: [id, url] }) => {
    set({ tabs: state.tabs.map(t => t.id === id ? { ...blank(id, url), failed: true, loading: false } : t),
      ...(state.activeId === id && { switching: false }) });
  }),
  api.browser.onClosed((id) => closeTab(id, false)),
  api.browser.onKey(onKey),
  // Save Image to Bookmarks, chosen in a page's menu (the menu layer, browser-menu.tsx): Add bookmark
  // opens here, in Relay's window.
  listen<BrowserMenu["saveImage"]>("browser-save-image", (e) => {
    const save = e.payload;
    if (save) void import("./bookmark").then((m) => m.saveImage(save));
  })];
  sendSleepTimes();
  sendTracking();
  sendYoutubeTheater();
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
    const splits = (saved.splits ?? []).flatMap((first): Split[] => {
      const [a, b] = [first, first + 1].map(source => rows.find(row => row.source === source)?.tab.id);
      return a !== undefined && b !== undefined ? [{ tabs: [a, b], stacked: !!saved.stacked?.includes(first) }] : [];
    });
    set({ tabs: rows.map(row => row.tab), splits, activeId: chosen.tab.id, ...(unchanged && { drafting: false }) });
    hydrated = true;
    saveSession();
  });
}

const sameTab = (a: BrowserTabInfo, b: BrowserTabInfo) =>
  a.failed === b.failed && a.blocked === b.blocked && a.canProceed === b.canProceed && a.notSecure === b.notSecure && a.url === b.url && a.title === b.title && a.favicon === b.favicon && a.loading === b.loading &&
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
/** The two tabs side by side on the Browser page, or undefined. */
export const useSplitInFront = (browsing = true) => useBrowserSelect((s) => (browsing ? splitInFront(s) : undefined));
export const useTab = (id: number | undefined) => useBrowserSelect((s) => (id === undefined ? undefined : s.tabs.find((t) => t.id === id)));
export const browserState = () => state;
