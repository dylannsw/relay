"use client"

// A scroll area whose bars float over its edges instead of taking room (after Kubai's "999 Design
// Tips 032"). Scrolling stays the browser's own (wheel, keys, touch, anchoring, find); only its bars
// are hidden, and thin ones are drawn on top, down the right edge and, for sideways scrolling, along
// the bottom:
// - 4px thumb, 3px from the edge and the ends, foreground at 40%. Pointing within 16px of the edge
//   widens it to 8px at 50% over an 8px track at 6%; dragging it, 60%. Clicks elsewhere in that strip
//   go through to the content.
// - Its length is the share in view, at least 32px and at most 40% of the track, so content barely
//   longer than the view doesn't draw a heavy block.
// - It follows the system: where the browser draws classic bars (most of Windows) it stays shown;
//   where it draws overlay ones it shows while scrolling, pointed at or dragged, and fades 800ms after.
// - High contrast gets the native bars back; reduced motion drops the fades.

import * as React from "react"
import { cn } from "@/lib/utils"

const HIT = 16
const INSET = 3
const MIN_THUMB = 32
const MAX_SHARE = 0.4
const LINGER_MS = 800
/** Where both bars show, each ends this far from the corner, clear of the other's widened track. */
const CORNER = INSET + 8 + 2

/** Whether the browser draws classic bars (which take room) rather than overlay ones. */
let classic = true
const modeListeners = new Set<() => void>()
function measure() {
  if (typeof document === "undefined") return
  const probe = document.createElement("div")
  probe.style.cssText = "position:absolute;top:-9999px;width:100px;height:100px;overflow:scroll;visibility:hidden"
  // Measures the platform's own bar, not Relay's styled one: with `auto`, the ::-webkit-scrollbar rule in
  // styles.css still applies and reads as a 6px classic bar. Any other value switches that rule off.
  probe.style.setProperty("scrollbar-width", "thin")
  document.body.appendChild(probe)
  const next = probe.offsetWidth - probe.clientWidth > 0
  probe.remove()
  if (next !== classic) {
    classic = next
    modeListeners.forEach((l) => l())
  }
}
let watching = false
function subscribeMode(l: () => void) {
  if (!watching && typeof window !== "undefined") {
    watching = true
    measure()
    window.addEventListener("resize", measure)
    window.addEventListener("focus", measure)
  }
  modeListeners.add(l)
  return () => { modeListeners.delete(l) }
}
const useClassicBars = () => React.useSyncExternalStore(subscribeMode, () => classic, () => true)

/** The thumb's distance from the edge: 3px, or 6px in a menu (see `menu`). */
const MENU_EDGE = 6

/** Hides the platform's bars on an element that scrolls by itself (with `ScrollBar`s drawn over it). */
export const NATIVE_BAR_HIDDEN = "no-scrollbar forced-colors:[scrollbar-width:auto]"

/**
 * Sizes like a box: give it a height (h-full, flex-1 with min-h-0) or a max height (max-h-80), and
 * its content scrolls inside it. Padding and layout for the content go in `viewportClassName`.
 */
function ScrollArea({
  className,
  viewportClassName,
  children,
  viewportRef,
  hideScrollbar,
  menu,
  clearEdge,
  scrollX,
  onViewportScroll,
  ref,
  ...props
}: React.ComponentProps<"div"> & {
  /** Classes for the element that scrolls (padding, layout of the content). */
  viewportClassName?: string
  /** The element that actually scrolls (e.g. for a virtualized list). */
  viewportRef?: React.Ref<HTMLDivElement>
  /** Still scrolls (wheel, touch, keys); just draws no bar. */
  hideScrollbar?: boolean
  /**
   * In a menu or popover: while it scrolls, the rows leave a lane on the bar's side and the thumb sits
   * in its middle, 6px from the rows' highlight and from the menu's edge, never on a highlight.
   */
  menu?: boolean
  /** While it scrolls, keeps the content 12px clear of the edge, past the track (buttons at the edge). */
  clearEdge?: boolean
  /** Also scrolls sideways (wide content), with a bar along the bottom. */
  scrollX?: boolean
  /** The scrolling element's own scroll event. */
  onViewportScroll?: React.UIEventHandler<HTMLDivElement>
}) {
  const viewport = React.useRef<HTMLDivElement>(null)
  const [overflowing, setOverflowing] = React.useState(false)
  const [overflowingX, setOverflowingX] = React.useState(false)
  const setViewport = React.useCallback((el: HTMLDivElement | null) => {
    viewport.current = el
    if (typeof viewportRef === "function") viewportRef(el)
    else if (viewportRef) (viewportRef as React.RefObject<HTMLDivElement | null>).current = el
  }, [viewportRef])

  return (
    <div
      ref={ref}
      data-slot="scroll-area"
      data-overflowing={overflowing || undefined}
      className={cn("relative flex min-h-0 flex-col overflow-hidden", className)}
      {...props}
    >
      <div
        ref={setViewport}
        onScroll={onViewportScroll}
        data-slot="scroll-area-viewport"
        className={cn(
          NATIVE_BAR_HIDDEN,
          "min-h-0 w-full flex-auto overflow-y-auto rounded-[inherit] outline-none focus-visible:ring-1 focus-visible:ring-ring",
          scrollX ? "overflow-x-auto" : "overflow-x-hidden",
          viewportClassName,
          menu && overflowing && "pr-4",
          clearEdge && overflowing && "pr-3",
        )}
      >
        {children}
      </div>
      {!hideScrollbar && (
        <ScrollBar viewport={viewport} edge={menu ? MENU_EDGE : INSET} corner={overflowingX} onOverflow={setOverflowing} />
      )}
      {!hideScrollbar && scrollX && (
        <ScrollBar viewport={viewport} orientation="horizontal" corner={overflowing} onOverflow={setOverflowingX} />
      )}
    </div>
  )
}

/** The measurements and directions one bar works in. */
const AXES = {
  vertical: {
    view: (el: HTMLElement) => el.clientHeight,
    size: (el: HTMLElement) => el.scrollHeight,
    get: (el: HTMLElement) => el.scrollTop,
    set: (el: HTMLElement, v: number) => { el.scrollTop = v },
    by: (el: HTMLElement, v: number) => el.scrollBy({ top: v, behavior: "smooth" }),
    pointer: (e: { clientY: number }) => e.clientY,
    start: (r: DOMRect) => r.top,
    near: (e: { clientX: number }, r: DOMRect) => e.clientX >= r.right - HIT,
    translate: (v: number) => `translateY(${v}px)`,
  },
  horizontal: {
    view: (el: HTMLElement) => el.clientWidth,
    size: (el: HTMLElement) => el.scrollWidth,
    get: (el: HTMLElement) => el.scrollLeft,
    set: (el: HTMLElement, v: number) => { el.scrollLeft = v },
    by: (el: HTMLElement, v: number) => el.scrollBy({ left: v, behavior: "smooth" }),
    pointer: (e: { clientX: number }) => e.clientX,
    start: (r: DOMRect) => r.left,
    near: (e: { clientY: number }, r: DOMRect) => e.clientY >= r.bottom - HIT,
    translate: (v: number) => `translateX(${v}px)`,
  },
} as const

/**
 * One bar alone, for an element that scrolls by itself (Radix Select's viewport, a code block): put
 * it in a positioned box the scrolling element fills, and give that element NATIVE_BAR_HIDDEN.
 */
function ScrollBar({
  viewport,
  orientation = "vertical",
  edge = INSET,
  corner = false,
  onOverflow,
}: {
  viewport: React.RefObject<HTMLElement | null>
  orientation?: "vertical" | "horizontal"
  /** The thumb's distance from the edge. */
  edge?: number
  /** The other bar shows too: this one ends short of the corner they share. */
  corner?: boolean
  onOverflow?: (overflowing: boolean) => void
}) {
  const axis = AXES[orientation]
  const vertical = orientation === "vertical"
  const end = corner ? CORNER : INSET
  const always = useClassicBars()
  const bar = React.useRef<HTMLDivElement>(null)
  const thumb = React.useRef<HTMLDivElement>(null)
  const [overflows, setOverflows] = React.useState(false)
  const [active, setActive] = React.useState(false) // scrolling, pointed at or dragged
  const [hover, setHover] = React.useState(false)
  const [dragging, setDragging] = React.useState(false)
  const geometry = React.useRef({ length: 0, travel: 0, range: 0 })

  // Thumb length and position: on scroll (once a frame) and whenever either box changes size.
  React.useEffect(() => {
    const el = viewport.current
    if (!el) return
    let frame = 0
    const place = () => {
      frame = 0
      const view = axis.view(el)
      const track = view - INSET - end
      const range = axis.size(el) - view
      setOverflows(range > 1)
      if (range <= 1 || !thumb.current) return
      const length = Math.min(Math.max((view / axis.size(el)) * track, MIN_THUMB), Math.max(track * MAX_SHARE, MIN_THUMB))
      const travel = track - length
      geometry.current = { length, travel, range }
      thumb.current.style[vertical ? "height" : "width"] = `${length}px`
      thumb.current.style.transform = axis.translate((axis.get(el) / range) * travel)
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(place) }
    place()
    const ro = new ResizeObserver(schedule)
    ro.observe(el)
    // The content's size: the viewport's children, and any that come and go.
    const observeChildren = () => { for (const c of el.children) ro.observe(c) }
    observeChildren()
    const mo = new MutationObserver(() => { observeChildren(); schedule() })
    mo.observe(el, { childList: true })
    el.addEventListener("scroll", schedule, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      ro.disconnect()
      mo.disconnect()
      el.removeEventListener("scroll", schedule)
    }
  }, [viewport, overflows, axis, vertical, end])

  React.useEffect(() => { onOverflow?.(overflows) }, [overflows, onOverflow])

  // Overlay bars: shown while the position changes (whoever changed it), then fade.
  React.useEffect(() => {
    const el = viewport.current
    if (!el || always) return
    let timer = 0
    let last = axis.get(el)
    const show = () => {
      // Only this bar's own direction (a sideways scroll doesn't wake the vertical bar).
      const now = axis.get(el)
      if (now === last) return
      last = now
      setActive(true)
      clearTimeout(timer)
      timer = window.setTimeout(() => setActive(false), LINGER_MS)
    }
    el.addEventListener("scroll", show, { passive: true })
    return () => { clearTimeout(timer); el.removeEventListener("scroll", show) }
  }, [viewport, always, axis])

  // Pointing within the strip along the edge widens the bar. Watched from the box it sits in, so the
  // strip itself lets clicks through to the content under it: only the thumb (and the track while
  // widened) take the pointer.
  React.useEffect(() => {
    const host = bar.current?.parentElement
    if (!host) return
    const move = (e: PointerEvent) => {
      if (e.pointerType === "touch") return
      setHover(axis.near(e, host.getBoundingClientRect()))
    }
    const leave = () => setHover(false)
    host.addEventListener("pointermove", move)
    host.addEventListener("pointerleave", leave)
    return () => { host.removeEventListener("pointermove", move); host.removeEventListener("pointerleave", leave) }
  }, [overflows, axis])

  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = viewport.current
    if (!el || e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const target = e.currentTarget
    target.setPointerCapture(e.pointerId)
    const from = axis.pointer(e)
    const start = axis.get(el)
    const { travel, range } = geometry.current
    setDragging(true)
    const move = (ev: PointerEvent) => {
      if (travel > 0) axis.set(el, start + ((axis.pointer(ev) - from) / travel) * range)
    }
    const stop = () => {
      setDragging(false)
      target.removeEventListener("pointermove", move)
      target.removeEventListener("pointerup", stop)
      target.removeEventListener("pointercancel", stop)
    }
    target.addEventListener("pointermove", move)
    target.addEventListener("pointerup", stop)
    target.addEventListener("pointercancel", stop)
  }

  // A click on the track pages by 90% of the view towards it.
  const page = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = viewport.current
    if (!el || !thumb.current || e.button !== 0) return
    e.preventDefault()
    const before = axis.pointer(e) < axis.start(thumb.current.getBoundingClientRect())
    axis.by(el, (before ? -0.9 : 0.9) * axis.view(el))
  }

  if (!overflows) return null
  const wide = hover || dragging
  const shown = always || active || wide
  const thick = wide ? 8 : 4
  return (
    <div
      ref={bar}
      aria-hidden
      data-slot="scroll-area-scrollbar"
      data-orientation={orientation}
      className={cn(
        "pointer-events-none absolute z-10 touch-none select-none forced-colors:hidden",
        vertical ? "top-0 right-0 bottom-0" : "right-0 bottom-0 left-0",
        "transition-opacity motion-reduce:transition-none",
        shown ? "opacity-100 duration-150" : "opacity-0 duration-200",
      )}
      style={vertical ? { width: HIT } : { height: HIT }}
    >
      {/* Track: only while pointed at or dragged. */}
      <div
        onPointerDown={page}
        className={cn(
          "absolute rounded-full bg-foreground/6 transition-opacity duration-150 motion-reduce:transition-none",
          wide ? "pointer-events-auto opacity-100" : "opacity-0",
        )}
        style={vertical
          ? { top: INSET, bottom: end, right: edge, width: 8 }
          : { left: INSET, right: end, bottom: edge, height: 8 }}
      />
      <div
        ref={thumb}
        data-slot="scroll-area-thumb"
        onPointerDown={startDrag}
        className={cn(
          "pointer-events-auto absolute rounded-full transition-[width,height,background-color] duration-150 ease-(--ease-out-soft) motion-reduce:transition-none",
          dragging ? "bg-foreground/60" : hover ? "bg-foreground/50" : always ? "bg-foreground/40" : "bg-foreground/30",
        )}
        style={vertical
          ? { top: INSET, right: edge, width: thick }
          : { left: INSET, bottom: edge, height: thick }}
      />
    </div>
  )
}

export { ScrollArea, ScrollBar }
