// Dragging a tab to a new place in the sidebar, as in the user's Zen theme (its zia-tabdrag.uc.js): the held tab
// lifts off as a solid card that follows the pointer, and the other rows slide apart to leave a one-row gap where it
// would land. The gap is the tab's own row, kept out of sight: the list is drawn in the order a drop would give, so
// every slide is the rows' own Motion layout, and a drop changes nothing but the card gliding down into the gap.
// Off the sidebar the gap goes home, and letting go there (or Esc) puts the tab back; but over the page, near one of
// its sides, it splits the tab with the page (split-drop.tsx).

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { createPortal, flushSync } from "react-dom";
import { animate, motion, useMotionValue, useReducedMotion, type MotionValue } from "motion/react";
import { clearOfSplits, type Side } from "@/browser/split";
import { browserState, moveTab, pageInFront, splitTab } from "@/browser/store";
import { pullCards, sideAt } from "@/components/browser/split-drop";

/** How far the pointer moves before a press is a drag, not a click. */
export const THRESHOLD = 5;
/** Within this much of the sidebar's top or bottom edge, a held tab scrolls the list, by up to this many pixels a second. */
const EDGE = 36;
const SCROLL_SPEED = 700;
/** The space between two rows (gap-1). */
const GAP = 4;
/** A hovered tab's size (--tab-hover-scale), which the card starts at, and how much it grows as it's picked up. */
const HOVER = 1.03;
const LIFT = 1.035;
/** Picking up and putting down: 180ms, easing out as a cubic. */
const GLIDE = { duration: 0.18, ease: (t: number) => 1 - (1 - t) ** 3 };

/**
 * `before`: the tab the gap is before, or null for last. `fades`: it lands away from the pointer, on a row with no
 * fill. `over`: it's held over the page, and which side it would split to, if near one.
 */
export interface TabDrag { id: number; before: number | null; phase: "held" | "landing"; fades: boolean; over?: { area: DOMRect; side: Side | null } }
export interface TabCardBox { x: MotionValue<number>; y: MotionValue<number>; scale: MotionValue<number>; width: number; originX: number; originY: number }

/** `list` is the positioned box round the rows. Rows are measured by their layout (offsetTop): where they're sliding to. */
export function useTabDrag(list: RefObject<HTMLElement | null>) {
  const [drag, setDrag] = useState<TabDrag | null>(null);
  const reduce = useReducedMotion();
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const scale = useMotionValue(1);
  const box = useRef({ width: 0, originX: 0, originY: 0 });
  const stop = useRef<(() => void) | null>(null);
  const settle = useRef<(() => void) | null>(null);
  const cards = useRef<HTMLDivElement>(null);
  useEffect(() => () => { stop.current?.(); settle.current?.(); }, []);

  const onPointerDown = (e: ReactPointerEvent) => {
    const host = list.current;
    if (!host || e.button !== 0 || e.pointerType === "touch" || !(e.target instanceof Element)) return;
    const held = e.target.closest<HTMLElement>("[data-browser-tab]");
    if (!held || !host.contains(held) || e.target.closest(".browser-tab-close")) return;
    stop.current?.();

    const { pointerId, clientX: startX, clientY: startY } = e;
    const id = Number(held.dataset.browserTab);
    const scroller = host.closest<HTMLElement>('[data-sidebar="content"]');
    let started = false;
    let pointer = { x: startX, y: startY };
    let grab = { x: 0, y: 0 };
    let before: number | null = null;
    /** Undefined off the page, null over its middle. */
    let side: Side | null | undefined;
    let frame = 0;
    let ticked = 0;
    let lift: { stop: () => void } | undefined;

    const rows = () => [...host.querySelectorAll<HTMLElement>("[data-browser-tab]:not([data-tab-exiting])")];
    const idOf = (row: HTMLElement | undefined) => (row ? Number(row.dataset.browserTab) : null);
    const home = () => {
      const { tabs } = browserState();
      return tabs[tabs.findIndex((t) => t.id === id) + 1]?.id ?? null;
    };
    /** Where the held tab's row (the gap) is, or is sliding to, on screen. */
    const slot = () => {
      const r = host.getBoundingClientRect();
      return { x: r.left + held.offsetLeft, y: r.top + held.offsetTop };
    };

    /** The tab the gap should be before, for the pointer where it is. */
    const target = (): number | null => {
      const area = scroller?.getBoundingClientRect();
      if (area && (pointer.x < area.left || pointer.x > area.right)) return home();
      // Above or below the sidebar's list it's the rows in view that count.
      const at = (area ? Math.max(area.top, Math.min(area.bottom, pointer.y)) : pointer.y) - host.getBoundingClientRect().top;
      const all = rows();
      const bottom = (row: HTMLElement) => row.offsetTop + row.offsetHeight;
      if (at >= held.offsetTop - GAP && at < bottom(held) + GAP) return before;
      const away = (row: HTMLElement) => Math.max(row.offsetTop - at, at - bottom(row), 0);
      const others = all.filter((row) => row !== held);
      if (!others.length) return before;
      const over = others.reduce((near, row) => (away(row) < away(near) ? row : near));
      // Its upper half is before it, its lower half after.
      return at <= over.offsetTop + over.offsetHeight / 2 ? idOf(over) : idOf(others[others.indexOf(over) + 1]);
    };
    const place = () => {
      x.set(pointer.x - grab.x);
      y.set(pointer.y - grab.y);
      const { tabs, splits } = browserState();
      const next = clearOfSplits(tabs, splits, id, target());
      const area = pageInFront(browserState()) && document.querySelector("[data-page-area]")?.getBoundingClientRect();
      const nextSide = area ? sideAt(area, pointer.x, pointer.y) : undefined;
      if (area && nextSide !== undefined) pullCards(cards.current, area, nextSide, pointer.x, pointer.y);
      if (next === before && nextSide === side) return;
      before = next;
      side = nextSide;
      setDrag({ id, before, phase: "held", fades: false, over: area && side !== undefined ? { area, side } : undefined });
    };
    const tick = (now: number) => {
      const elapsed = ticked ? Math.min(50, now - ticked) / 1000 : 0;
      ticked = now;
      if (!held.isConnected || held.hasAttribute("data-tab-exiting")) return finish(false);
      const all = rows();
      if (scroller && all.length) {
        const area = scroller.getBoundingClientRect();
        const over = pointer.y - (area.bottom - EDGE), under = area.top + EDGE - pointer.y;
        // Only as far as there are tabs to reach: not on up into the sidebar's other items.
        const step = pointer.x < area.left || pointer.x > area.right ? 0
          : over > 0 && all.at(-1)!.getBoundingClientRect().bottom > area.bottom - EDGE ? over
          : under > 0 && all[0]!.getBoundingClientRect().top < area.top + EDGE ? -under : 0;
        if (step) scroller.scrollTop += Math.max(-1, Math.min(1, step / EDGE)) * SCROLL_SPEED * elapsed;
      }
      place();
      frame = requestAnimationFrame(tick);
    };

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      // Let go where Relay couldn't see it.
      if (!(ev.buttons & 1)) return finish(false);
      // Taken when the page went beneath Relay: the drag is still on.
      if (started && !host.hasPointerCapture(pointerId)) host.setPointerCapture(pointerId);
      pointer = { x: ev.clientX, y: ev.clientY };
      if (!started) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < THRESHOLD) return;
        started = true;
        settle.current?.();
        // The pointer is the list's until it's let go, over the page and outside the window too.
        host.setPointerCapture(pointerId);
        document.documentElement.dataset.draggingCard = "";
        const from = slot();
        grab = { x: startX - from.x, y: startY - from.y };
        // It grows round the point it's held by.
        box.current = { width: held.offsetWidth, originX: grab.x / held.offsetWidth, originY: grab.y / held.offsetHeight };
        before = home();
        scale.set(reduce ? 1 : HOVER);
        if (!reduce) lift = animate(scale, HOVER * LIFT, GLIDE);
        frame = requestAnimationFrame(tick);
        setDrag({ id, before, phase: "held", fades: false });
      }
      place();
    };
    const finish = (drop: boolean) => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", onKey, true);
      stop.current = null;
      if (!started) return;
      lift?.stop();
      if (host.hasPointerCapture(pointerId)) host.releasePointerCapture(pointerId);
      delete document.documentElement.dataset.draggingCard;
      // The click that ends a drag isn't a click on a tab.
      const swallow = (c: MouseEvent) => { c.stopPropagation(); c.preventDefault(); };
      window.addEventListener("click", swallow, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);

      if (drop && side) {
        setDrag(null);
        return splitTab(id, side);
      }
      if (reduce || !held.isConnected || held.hasAttribute("data-tab-exiting")) {
        if (drop) moveTab(id, before);
        return setDrag(null);
      }
      const landed: TabDrag = { id, before: drop ? before : home(), phase: "landing", fades: false };
      flushSync(() => {
        if (drop) moveTab(id, before);
        setDrag(landed);
      });
      // It settles to the size and look its row will have: a hovered one, if the pointer is over it.
      const to = slot();
      const hovered = pointer.x >= to.x && pointer.x <= to.x + held.offsetWidth && pointer.y >= to.y && pointer.y <= to.y + held.offsetHeight;
      if (!hovered) setDrag({ ...landed, fades: true });
      const glides = [animate(x, to.x, GLIDE), animate(y, to.y, GLIDE), animate(scale, hovered ? HOVER : 1, GLIDE)];
      // By the clock rather than the animations' end, so a stalled window can't leave the tab hidden.
      const timer = window.setTimeout(() => settle.current?.(), GLIDE.duration * 1000 + 20);
      settle.current = () => {
        window.clearTimeout(timer);
        glides.forEach((glide) => glide.stop());
        settle.current = null;
        setDrag(null);
      };
    };
    const up = (ev: PointerEvent) => { if (ev.pointerId === pointerId) finish(true); };
    const cancel = () => finish(false);
    const onKey = (ev: KeyboardEvent) => {
      if (!started || ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(false);
    };
    // Only letting go or Esc ends a drag, as in Zen. Losing the focus or the pointer's capture doesn't: both can
    // happen as it starts, when a live page goes beneath Relay for the card and hands Relay the keyboard.
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", onKey, true);
    stop.current = cancel;
  };

  const card: TabCardBox = { x, y, scale, ...box.current };
  return { drag, card, cards, onPointerDown };
}

/**
 * The held tab's card (`children`: its row's contents). A child of <body>, like Relay's dialogs, so that a live page
 * goes beneath Relay for it (browser-page.tsx) and it can be carried out over it.
 */
export function TabDragCard({ drag, card, children }: { drag: TabDrag; card: TabCardBox; children: React.ReactNode }) {
  return createPortal(
    <motion.div aria-hidden inert data-tab-ghost={drag.phase} data-fades={drag.fades || undefined}
      className="group/menu-item pointer-events-none fixed top-0 left-0 z-(--z-overlay) rounded-md" style={card}>
      {children}
    </motion.div>,
    document.body,
  );
}
