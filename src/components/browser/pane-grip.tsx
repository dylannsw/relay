// The grip hanging from each page's strip of a split while the strip, or the page just under it, is pointed at, as on
// a pane in the user's Zen theme: dragging it carries a small picture of the page, the two pages dim where they are,
// and a zone over the other one shows where letting go would put it (browser-page.tsx shows it).
// The live page is above Relay's HTML, so it's cut open round the grip.

import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { motion, motionValue } from "motion/react";
import { IconGripHorizontal } from "@tabler/icons-react";
import { api, isTauri } from "@/api";
import { StripTip } from "@/components/strip-tip";
import { THRESHOLD } from "@/components/browser/tab-drag";
import { sideOf, type Side } from "@/browser/split";
import { browserState, dragPane, endPaneDrag, splitInFront, useBrowserSelect } from "@/browser/store";

/** Where the picture in hand is: down and right of the pointer, as in Zen. */
const held = { x: motionValue(0), y: motionValue(0) };
const BESIDE = 16;
/** The part of the other page, from each edge, that puts the one in hand on that side of it; its middle changes the two over. */
const EDGE = 0.25;
function edgeAt(r: DOMRect, at: { clientX: number; clientY: number }): Side | null {
  const edges: [Side, away: number, reach: number][] = [
    ["left", at.clientX - r.left, r.width * EDGE],
    ["right", r.right - at.clientX, r.width * EDGE],
    ["top", at.clientY - r.top, r.height * EDGE],
    ["bottom", r.bottom - at.clientY, r.height * EDGE],
  ];
  return edges.filter(([, away, reach]) => away < reach).sort((a, b) => a[1] - b[1])[0]?.[0] ?? null;
}
/** How long it stays once the pointer leaves the strip, ms: the page under it reports the pointer a moment later. */
const LINGER = 120;

/** The grip, CSS pixels: its width, how far it hangs under the strip, and its corners. */
const SHAPE = { width: 48, height: 20, radius: 10 };
/** `SHAPE` in whole screen pixels, so that its outline and the page's opening meet exactly. */
function gripPixels() {
  const px = (v: number) => Math.round(v * window.devicePixelRatio);
  return { width: px(SHAPE.width), height: px(SHAPE.height), radius: px(SHAPE.radius) };
}

/**
 * The grip's shape, with the strip's line running down round it and back up: the strip's own two lines
 * (title-bar.tsx: `.pane-grip-line` the lowest, `.pane-grip-groove` the one above it), drawn the same distance inside.
 * `bottom`: the strip's bottom edge. The screen's scaling gives its lines a whole number of pixels each, by where they
 * fall, so these are given the same.
 */
function GripShape({ bottom }: { bottom: number }) {
  const scale = window.devicePixelRatio;
  const { width: w, height: h, radius: r } = gripPixels();
  const [end, above, top] = [0, 1, 2].map((v) => Math.round((bottom - v) * scale)) as [number, number, number];
  const line = end - above;
  const groove = above - top;
  /** How much of the strip it's drawn over, to open the lines there. */
  const over = end - top;
  /** From the strip's line on the left, down round it and up to the line on the right, `i` inside the edge. */
  const edge = (i: number) => `M0 ${-i}H${i}V${h - r}A${r - i} ${r - i} 0 0 0 ${r} ${h - i}H${w - r}A${r - i} ${r - i} 0 0 0 ${w - i} ${h - r}V${-i}H${w}`;
  // (Drawn in screen pixels.)
  return (
    <svg className="pane-grip-shape" width={w / scale} height={(h + over) / scale} viewBox={`0 ${-over} ${w} ${h + over}`} fill="none" style={{ top: -over / scale }}>
      <path className="pane-grip-fill" d={`${edge(0)}V${-over}H0Z`} />
      <path className="pane-grip-groove" strokeWidth={groove} d={edge(line + groove / 2)} />
      <path className="pane-grip-line" strokeWidth={line} d={edge(line / 2)} />
    </svg>
  );
}

/**
 * Where it goes in its strip, on whole screen pixels as its size is: the strip's middle and bottom edge can fall
 * between two. (By `left` and `top`, not a transform, which would blur its lines across two.) `x`: its left side from
 * the page's, in screen pixels.
 */
function gripPlace(grip: HTMLElement) {
  const strip = grip.closest("[data-window-strip]")!.getBoundingClientRect();
  const scale = window.devicePixelRatio;
  const { width, height } = gripPixels();
  const side = Math.round((strip.left + strip.width / 2) * scale - width / 2);
  return {
    x: side - Math.round(strip.left * scale),
    left: side / scale - strip.left,
    top: Math.round(strip.bottom * scale) / scale - strip.top,
    width: width / scale,
    height: height / scale,
    bottom: strip.bottom,
  };
}

const inside = (r: DOMRect, at: { clientX: number; clientY: number }) =>
  at.clientX >= r.left && at.clientX <= r.right && at.clientY >= r.top && at.clientY <= r.bottom;

/** The last opening or closing sent: each waits for the one before, so they arrive in order. */
let sent = Promise.resolve();
const notch = (...args: Parameters<typeof api.browser.notch>) => { sent = sent.then(() => api.browser.notch(...args)).catch(() => {}); };

/** Opens tab `id`'s page round `grip`; the returned function closes it again. */
function openPage(id: number, grip: HTMLElement) {
  notch(id, { ...gripPixels(), x: gripPlace(grip).x });
  return () => notch(id, null);
}

/**
 * The small picture of a page being dragged. While it's in <body> the live pages are beneath Relay, as for its menus
 * (browser-page.tsx), so it stays, empty, until a page let go of has faded back in.
 */
export function PanePicture({ still, shown }: { still?: string; shown: boolean }) {
  return createPortal(
    <motion.div aria-hidden data-pane-ghost="" className="pane-picture smooth-shadow-ring-sm" hidden={!shown} style={held}>
      {still && <img src={still} alt="" draggable={false} />}
    </motion.div>,
    document.body,
  );
}

export function PaneGrip({ tab, side }: { tab: number; side: Side }) {
  const drag = useBrowserSelect((s) => s.paneDrag?.tab === tab);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), [tab]);

  const grip = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);
  const [place, setPlace] = useState({ left: 0, top: 0, width: 0, height: 0, bottom: 0 });
  /** The tab whose page the pointer is over, just under its strip. */
  const [near, setNear] = useState<number | null>(null);
  useEffect(() => {
    if (!isTauri) return;
    const off = api.browser.onNearStrip(setNear);
    return () => void off.then((f) => f());
  }, []);
  useEffect(() => {
    // (The grip is in the strip, so going down to it isn't leaving.)
    const strip = grip.current!.closest<HTMLElement>("[data-window-strip]")!;
    let timer = 0;
    const enter = (e: PointerEvent) => {
      window.clearTimeout(timer);
      if (!e.buttons) setHovered(true);
    };
    const leave = () => { timer = window.setTimeout(() => setHovered(false), LINGER); };
    strip.addEventListener("pointerenter", enter);
    strip.addEventListener("pointerleave", leave);
    return () => {
      window.clearTimeout(timer);
      strip.removeEventListener("pointerenter", enter);
      strip.removeEventListener("pointerleave", leave);
    };
  }, []);
  const shown = hovered || near === tab || drag;
  useLayoutEffect(() => {
    if (shown) setPlace(gripPlace(grip.current!));
  }, [shown, side, drag]);
  useEffect(() => {
    if (isTauri && shown) return openPage(tab, grip.current!);
  }, [tab, shown, side, drag]);

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    stop.current?.();
    const grip = e.currentTarget;
    const { pointerId, clientX: startX, clientY: startY } = e;
    // From the start: past the grip is the page, which would take the mouse.
    grip.setPointerCapture(pointerId);
    let started = false;
    let home: Side = side;
    let own: DOMRect | undefined;
    let other: DOMRect | undefined;

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      // Let go where Relay couldn't see it.
      if (!(ev.buttons & 1)) return finish(false);
      if (!started) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < THRESHOLD) return;
        for (const p of document.querySelectorAll<HTMLElement>("[data-pane]")) {
          if (p.dataset.pane === String(tab)) own = p.getBoundingClientRect();
          else other = p.getBoundingClientRect();
        }
        const split = splitInFront(browserState());
        if (!own || !other || !split) return finish(false);
        home = sideOf(split, tab);
        started = true;
        document.documentElement.dataset.draggingCard = "";
      }
      // (Taken again when the pages went beneath Relay: the drag is still on.)
      if (!grip.hasPointerCapture(pointerId)) grip.setPointerCapture(pointerId);
      held.x.set(ev.clientX + BESIDE);
      held.y.set(ev.clientY + BESIDE);
      const to = inside(other!, ev) ? edgeAt(other!, ev) ?? "swap" : null;
      // (On the side it's on already, nothing would change.)
      dragPane(tab, to === home ? null : to);
    };
    const finish = (drop: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", onKey, true);
      stop.current = null;
      if (!started) return;
      if (grip.hasPointerCapture(pointerId)) grip.releasePointerCapture(pointerId);
      delete document.documentElement.dataset.draggingCard;
      // (The pointer has left the strip, wherever that is now.)
      setHovered(false);
      endPaneDrag(drop);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const area = grip.closest("[data-page-area]")?.getBoundingClientRect();
      finish(!!area && inside(area, ev));
    };
    const cancel = () => finish(false);
    const onKey = (ev: KeyboardEvent) => {
      if (!started || ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(false);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", onKey, true);
    stop.current = cancel;
  };

  return (
    <StripTip label="Drag to rearrange">
      <div ref={grip} aria-hidden data-shown={shown || undefined} data-held={drag || undefined} className="pane-grip"
        style={{ left: place.left, top: place.top, width: place.width, height: place.height }} onPointerDown={onPointerDown}>
        <GripShape bottom={place.bottom} />
        <IconGripHorizontal className="size-4" stroke={2.25} />
      </div>
    </StripTip>
  );
}
