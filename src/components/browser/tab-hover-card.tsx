import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { isTauri, type BrowserTabInfo } from "@/api";
import { browserState } from "@/browser/store";
import { GAP, TabCard, type Card, type CardEvent } from "./tab-card";

/** How long the pointer must rest on a tab before the first card shows. Matches the chat list's cards (chat-hover-card.tsx). */
const SHOW_DELAY = 500;
/** Movement within this many pixels still counts as resting. */
const REST_JITTER = 3;
const HIDE_GRACE = 120;


export const tabTitle = (t: BrowserTabInfo) => t.title || t.url.replace(/^https?:\/\//, "") || "New Tab";

/** One card for all normal tabs. The first waits for the pointer to rest on a tab; subsequent rows swap and glide immediately. */
export function TabHoverCards({ host, enabled, activeId }: { host: HTMLElement | null; enabled: boolean; activeId: number | null }) {
  // Only an active native page needs the detached overlay; Hub views can use Relay's own DOM.
  const nativeLayer = isTauri && activeId !== null;
  const [local, setLocal] = useState<Card | null>(null);
  const localEvents = useRef<(event: CardEvent) => void>(() => {});
  const hideNow = useRef<() => void>(() => {});
  useEffect(() => { hideNow.current(); }, [activeId, enabled]);
  useEffect(() => {
    if (!host || !enabled) return;
    let showTimer = 0, hideTimer = 0;
    let row: HTMLElement | null = null, pending: HTMLElement | null = null;
    /** Where the pointer settled while waiting to show the first card. */
    let rest = { x: 0, y: 0 };
    let hoveredCard = false;
    let publishedX: number | null = null;
    let disposed = false;
    let revision = 0;
    let delivery = Promise.resolve();
    let retryTimer = 0;
    const publish = (value: Card | null) => {
      if (!nativeLayer) { setLocal(value); return; }
      const request = ++revision;
      clearTimeout(retryTimer);
      const send = (attempt: number) => {
        delivery = delivery.then(async () => {
          if (request !== revision) return;
          try {
            const ready = await invoke<boolean>("browser_layer_show", { surface: "hover-card", data: value });
            if (!ready && value && request === revision && attempt < 8) {
              retryTimer = window.setTimeout(() => send(attempt + 1), 125);
            }
          } catch (error) { console.warn("Tab hover card event failed", error); }
        });
      };
      send(0);
    };
    const cancelShow = () => { clearTimeout(showTimer); pending = null; };
    const hide = () => {
      cancelShow(); clearTimeout(hideTimer);
      if (row) publish(null);
      row = null; hoveredCard = false; publishedX = null;
    };
    hideNow.current = hide;
    const hideSoon = () => {
      cancelShow(); clearTimeout(hideTimer);
      hideTimer = window.setTimeout(() => {
        if (!hoveredCard && !row?.matches(":hover")) hide();
      }, HIDE_GRACE);
    };
    const show = (el: HTMLElement, settled = false) => {
      if (!el.isConnected || el.closest("[hidden], [inert], [data-tab-exiting]")) return;
      const tab = browserState().tabs.find(t => t.id === Number(el.dataset.browserTab));
      if (!tab) return;
      const sameRow = row === el;
      row = el;
      if (!sameRow) hoveredCard = false;
      const sidebar = host.closest('[data-sidebar="sidebar"]') ?? host;
      const r = (el.querySelector(".browser-tab-button") ?? el).getBoundingClientRect();
      // The sidebar's visible right edge is the beginning of the adjacent page frame.
      // The inner sidebar ends earlier because the inset layout adds an outer gutter.
      const frame = host.closest('[data-slot="sidebar-wrapper"]')?.querySelector('[data-slot="sidebar-inset"]');
      const edge = frame?.getBoundingClientRect().left ?? sidebar.getBoundingClientRect().right;
      // Use the painted button, not the layout width of its containing row. For an immediate
      // switch, project its current rendered edge to the final scale, then verify on transitionend.
      const style = getComputedStyle(el);
      const currentScale = Number.parseFloat(style.scale) || 1;
      const hoverScale = window.matchMedia("(hover: hover)").matches
        ? Number.parseFloat(style.getPropertyValue("--tab-hover-scale")) || 1 : 1;
      const tabRight = settled ? r.right : r.right + r.width / 2 * (hoverScale / currentScale - 1);
      const inset = Math.max(0, edge - tabRight);
      const width = Math.min(256, window.innerWidth - 2 * GAP);
      const x = Math.max(GAP, Math.min(edge + inset, window.innerWidth - width - GAP));
      if (sameRow && settled && publishedX !== null && Math.abs(x - publishedX) < 0.1) return;
      publishedX = x;
      publish({ id: tab.id, title: tabTitle(tab), url: tab.url,
        x, edge, center: r.top + r.height / 2, width, dpr: window.devicePixelRatio });
    };
    const scaleSettled = (e: TransitionEvent) => {
      if (row && e.target === row && e.propertyName === "scale" && row.matches(":hover")) show(row, true);
    };
    const pick = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLElement>("[data-browser-tab]") : null;
    const over = (e: PointerEvent) => {
      if (e.pointerType === "touch" || e.buttons) return;
      const el = pick(e.target);
      if (!el || !host.contains(el)) { if (e.type !== "pointermove") hideSoon(); return; }
      clearTimeout(hideTimer);
      if (el === row) return;
      // Any real movement starts the wait again.
      if (el === pending && Math.hypot(e.clientX - rest.x, e.clientY - rest.y) <= REST_JITTER) return;
      cancelShow();
      if (row) show(el);
      else {
        pending = el;
        rest = { x: e.clientX, y: e.clientY };
        showTimer = window.setTimeout(() => { if (pending !== el) return; pending = null; if (el.isConnected) show(el); }, SHOW_DELAY);
      }
    };
    const out = (e: PointerEvent) => {
      if (pick(e.target) !== pick(e.relatedTarget)) hideSoon();
    };
    const event = ({ id, action }: CardEvent) => {
      if (disposed || !row || Number(row.dataset.browserTab) !== id) return;
      if (action === "enter") { hoveredCard = true; clearTimeout(hideTimer); }
      if (action === "leave") { hoveredCard = false; hideSoon(); }
    };
    localEvents.current = event;
    const unlisten = nativeLayer ? listen<CardEvent>("relay-tab-hover-event", e => event(e.payload)) : null;
    const blur = () => { if (!hoveredCard) hide(); };
    const observer = new MutationObserver(() => { if (row && (!row.isConnected || row.closest("[hidden], [data-tab-exiting]"))) hide(); });
    observer.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "data-tab-exiting"] });
    host.addEventListener("transitionend", scaleSettled);
    host.addEventListener("pointerover", over); host.addEventListener("pointermove", over); host.addEventListener("pointerout", out); host.addEventListener("pointerleave", hideSoon);
    host.addEventListener("pointerdown", hide); host.addEventListener("dragstart", hide);
    host.addEventListener("contextmenu", hide); host.addEventListener("wheel", hide, { passive: true });
    window.addEventListener("scroll", hide, true); window.addEventListener("resize", hide);
    window.addEventListener("keydown", hide); window.addEventListener("blur", blur);
    if (nativeLayer) window.addEventListener("pointerdown", hide);
    return () => {
      disposed = true; hide(); observer.disconnect();
      host.removeEventListener("transitionend", scaleSettled);
      void unlisten?.then(fn => fn());
      host.removeEventListener("pointerover", over); host.removeEventListener("pointermove", over); host.removeEventListener("pointerout", out); host.removeEventListener("pointerleave", hideSoon);
      host.removeEventListener("pointerdown", hide); host.removeEventListener("dragstart", hide);
      host.removeEventListener("contextmenu", hide); host.removeEventListener("wheel", hide);
      window.removeEventListener("scroll", hide, true); window.removeEventListener("resize", hide);
      window.removeEventListener("keydown", hide); window.removeEventListener("blur", blur);
      if (nativeLayer) window.removeEventListener("pointerdown", hide);
    };
  }, [host, enabled, nativeLayer]);
  return !nativeLayer ? createPortal(<TabCard value={local} onEvent={e => localEvents.current(e)} />, document.body) : null;
}

