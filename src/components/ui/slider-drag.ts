import * as React from "react"

/** How far the pointer moves, in px, before a press is a drag rather than a click. */
const DRAG_FROM = 3

/**
 * Dragging for the sliders (slider.tsx, value-slider.tsx). Radix keeps the thumb on the step nearest the
 * pointer, and gliding there it never catches up; here a dragged thumb stays under the pointer between steps
 * too (the value is the nearest one), and glides onto its step when let go. Give Radix `shown` as its value
 * and spread `root` on its Root; the glide is in styles.css.
 */
export function useSliderDrag({ thumb, min, max, step, value, disabled, onValueChange, onHold }: {
  /** The thumb's width in px (Radix keeps the thumb inside the track). */
  thumb: number
  min: number
  max: number
  step: number
  value: number
  disabled?: boolean
  onValueChange: (value: number) => void
  /** The slider is pressed, and later let go of (or taken off the screen). */
  onHold?: (held: boolean) => void
}) {
  // Radix places the thumb after measuring it; hold the glide back until then so it doesn't slide in on open.
  const [ready, setReady] = React.useState(false)
  React.useEffect(() => {
    const t = window.setTimeout(() => setReady(true), 80)
    return () => window.clearTimeout(t)
  }, [])

  // The press under way: where it began, and how far from the thumb's middle it took hold of it.
  const press = React.useRef<{ pointer: number; x: number; grip: number } | null>(null)
  const [pressed, setPressed] = React.useState(false)
  /** Where a drag has the thumb, in the slider's own units but between steps; null when there's no drag. */
  const [dragged, setDragged] = React.useState<number | null>(null)
  const hold = React.useRef(onHold)
  hold.current = onHold
  React.useEffect(() => {
    if (!pressed) return
    hold.current?.(true)
    return () => hold.current?.(false)
  }, [pressed])

  const onPointerDown = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (e.button !== 0 || disabled) return
    const box = (e.target as Element).closest('[data-slot="slider-thumb"]')?.getBoundingClientRect()
    press.current = { pointer: e.pointerId, x: e.clientX, grip: box ? e.clientX - (box.left + box.width / 2) : 0 }
    setPressed(true)
  }
  const onPointerMove = (e: React.PointerEvent<HTMLSpanElement>) => {
    const p = press.current
    if (p?.pointer !== e.pointerId) return
    e.preventDefault() // Radix's own move
    if (dragged === null && Math.abs(e.clientX - p.x) < DRAG_FROM) return
    const track = e.currentTarget.getBoundingClientRect()
    const along = (e.clientX - p.grip - track.left - thumb / 2) / (track.width - thumb)
    const at = min + Math.min(1, Math.max(0, along)) * (max - min)
    setDragged(at)
    const nearest = Math.min(max, min + Math.round((at - min) / step) * step)
    if (nearest !== value) onValueChange(nearest)
  }
  const onLostPointerCapture = () => {
    press.current = null
    setPressed(false)
    setDragged(null)
  }

  const dragging = dragged !== null
  return {
    /** Where the thumb is: the value, or between two while dragged. */
    shown: dragged ?? value,
    dragging,
    root: {
      "data-ready": ready || undefined,
      "data-dragging": dragging || undefined,
      onPointerDown,
      onPointerMove,
      onLostPointerCapture,
    },
  }
}
