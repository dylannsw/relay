"use client"

// A scroll area whose bar floats over its edge instead of taking width (after Kubai's "999 Design
// Tips 032"). Scrolling stays the browser's own (wheel, keys, touch, anchoring, find); only its bar is
// hidden, and a thin one is drawn on top:
// - 4px thumb, 3px from the edge and the ends, foreground at 40%. Pointing within 16px of the edge
//   widens it to 8px at 50% over an 8px track at 6%; dragging it, 60%. Clicks elsewhere in that strip
//   go through to the content.
// - Its length is the share in view, at least 32px and at most 40% of the track, so content barely
//   taller than the view doesn't draw a heavy block.
// - It follows the system: where the browser draws classic bars (most of Windows) it stays shown;
//   where it draws overlay ones it shows while scrolling, pointed at or dragged, and fades 800ms after.
// - High contrast gets the native bar back; reduced motion drops the fades.

import * as React from "react"
import { cn } from "@/lib/utils"

const HIT = 16
const INSET = 3
const MIN_THUMB = 32
const MAX_SHARE = 0.4
const LINGER_MS = 800

/** Whether the browser draws classic bars (which take width) rather than overlay ones. */
let classic = true
const modeListeners = new Set<() => void>()
function measure() {
  if (typeof document === "undefined") return
  const probe = document.createElement("div")
  probe.style.cssText = "position:absolute;top:-9999px;width:100px;height:100px;overflow:scroll;visibility:hidden"
  // Measures the platform's own bar, not Relay's styled one.
  probe.style.setProperty("scrollbar-width", "auto")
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

/** Hides the platform's bar on an element that scrolls by itself (with `ScrollBar` drawn over it). */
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
  /** The scrolling element's own scroll event. */
  onViewportScroll?: React.UIEventHandler<HTMLDivElement>
}) {
  const viewport = React.useRef<HTMLDivElement>(null)
  const [overflowing, setOverflowing] = React.useState(false)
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
          "min-h-0 w-full flex-auto overflow-x-hidden overflow-y-auto rounded-[inherit] outline-none focus-visible:ring-1 focus-visible:ring-ring",
          viewportClassName,
          menu && overflowing && "pr-4",
          clearEdge && overflowing && "pr-3",
        )}
      >
        {children}
      </div>
      {!hideScrollbar && <ScrollBar viewport={viewport} edge={menu ? MENU_EDGE : INSET} onOverflow={setOverflowing} />}
    </div>
  )
}

/**
 * The bar alone, for an element that scrolls by itself (Radix Select's viewport): put it in a
 * positioned box the scrolling element fills, and give that element NATIVE_BAR_HIDDEN.
 */
function ScrollBar({
  viewport,
  edge = INSET,
  onOverflow,
}: {
  viewport: React.RefObject<HTMLElement | null>
  /** The thumb's distance from the edge. */
  edge?: number
  onOverflow?: (overflowing: boolean) => void
}) {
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
      const track = el.clientHeight - INSET * 2
      const range = el.scrollHeight - el.clientHeight
      setOverflows(range > 1)
      if (range <= 1 || !thumb.current) return
      const length = Math.min(Math.max((el.clientHeight / el.scrollHeight) * track, MIN_THUMB), Math.max(track * MAX_SHARE, MIN_THUMB))
      const travel = track - length
      geometry.current = { length, travel, range }
      thumb.current.style.height = `${length}px`
      thumb.current.style.transform = `translateY(${(el.scrollTop / range) * travel}px)`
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
  }, [viewport, overflows])

  React.useEffect(() => { onOverflow?.(overflows) }, [overflows, onOverflow])

  // Overlay bars: shown while the position changes (whoever changed it), then fade.
  React.useEffect(() => {
    const el = viewport.current
    if (!el || always) return
    let timer = 0
    const show = () => {
      setActive(true)
      clearTimeout(timer)
      timer = window.setTimeout(() => setActive(false), LINGER_MS)
    }
    el.addEventListener("scroll", show, { passive: true })
    return () => { clearTimeout(timer); el.removeEventListener("scroll", show) }
  }, [viewport, always])

  // Pointing within the strip along the edge widens the bar. Watched from the box it sits in, so the
  // strip itself lets clicks through to the content under it: only the thumb (and the track while
  // widened) take the pointer.
  React.useEffect(() => {
    const host = bar.current?.parentElement
    if (!host) return
    const move = (e: PointerEvent) => {
      if (e.pointerType === "touch") return
      setHover(e.clientX >= host.getBoundingClientRect().right - HIT)
    }
    const leave = () => setHover(false)
    host.addEventListener("pointermove", move)
    host.addEventListener("pointerleave", leave)
    return () => { host.removeEventListener("pointermove", move); host.removeEventListener("pointerleave", leave) }
  }, [overflows])

  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = viewport.current
    if (!el || e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const target = e.currentTarget
    target.setPointerCapture(e.pointerId)
    const startY = e.clientY
    const startTop = el.scrollTop
    const { travel, range } = geometry.current
    setDragging(true)
    const move = (ev: PointerEvent) => {
      if (travel > 0) el.scrollTop = startTop + ((ev.clientY - startY) / travel) * range
    }
    const end = () => {
      setDragging(false)
      target.removeEventListener("pointermove", move)
      target.removeEventListener("pointerup", end)
      target.removeEventListener("pointercancel", end)
    }
    target.addEventListener("pointermove", move)
    target.addEventListener("pointerup", end)
    target.addEventListener("pointercancel", end)
  }

  // A click on the track pages by 90% of the view towards it.
  const page = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = viewport.current
    if (!el || !thumb.current || e.button !== 0) return
    e.preventDefault()
    const above = e.clientY < thumb.current.getBoundingClientRect().top
    el.scrollBy({ top: (above ? -0.9 : 0.9) * el.clientHeight, behavior: "smooth" })
  }

  if (!overflows) return null
  const wide = hover || dragging
  const shown = always || active || wide
  return (
    <div
      ref={bar}
      aria-hidden
      data-slot="scroll-area-scrollbar"
      className={cn(
        "pointer-events-none absolute top-0 right-0 bottom-0 z-10 touch-none select-none forced-colors:hidden",
        "transition-opacity motion-reduce:transition-none",
        shown ? "opacity-100 duration-150" : "opacity-0 duration-200",
      )}
      style={{ width: HIT }}
    >
      {/* Track: only while pointed at or dragged. */}
      <div
        onPointerDown={page}
        className={cn(
          "absolute rounded-full bg-foreground/6 transition-opacity duration-150 motion-reduce:transition-none",
          wide ? "pointer-events-auto opacity-100" : "opacity-0",
        )}
        style={{ top: INSET, bottom: INSET, right: edge, width: 8 }}
      />
      <div
        ref={thumb}
        data-slot="scroll-area-thumb"
        onPointerDown={startDrag}
        className={cn(
          "pointer-events-auto absolute rounded-full transition-[width,background-color] duration-150 ease-(--ease-out-soft) motion-reduce:transition-none",
          dragging ? "bg-foreground/60" : hover ? "bg-foreground/50" : always ? "bg-foreground/40" : "bg-foreground/30",
        )}
        style={{ top: INSET, right: edge, width: wide ? 8 : 4 }}
      />
    </div>
  )
}

export { ScrollArea, ScrollBar }
