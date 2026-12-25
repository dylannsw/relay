import * as React from "react"
import { cn } from "@/lib/utils"
import { Slider as SliderPrimitive } from "radix-ui"
import { useSliderDrag } from "./slider-drag"

/** The thumb's width in px, which the step ticks have to allow for (Radix keeps the thumb inside the track). */
const THUMB = 20
/** The squares: 4px, slightly rounded, 5px apart (five rows fill the 24px track exactly). */
const CELL = 4
const PITCH = 5

const rnd = (i: number) => {
  const s = Math.sin(i * 12.9898 + 78.233) * 43758.5453
  return s - Math.floor(s)
}

/**
 * The mosaic of rounded squares behind the thumb, drawn on a canvas so every square can twinkle on
 * its own. They are faint at the tail and brighter toward the thumb, in the canvas's CSS colour.
 * The canvas spans the whole track (resizing one clears it). The mosaic's head glides with the thumb
 * (at `pct` percent) and its tail grows out from the thumb: on open, and when it turns on, it
 * unrolls from the thumb to the track's start; when `active` goes off it rolls back into the thumb
 * and the loop stops. While the thumb is `held` to the pointer it doesn't glide, so neither does the head.
 */
function SquareGrid({ active, pct, held }: { active: boolean; pct: number; held: boolean }) {
  const ref = React.useRef<HTMLCanvasElement>(null)
  // Read by the running loop, so a move of the thumb never restarts it.
  const thumb = React.useRef({ pct, held })
  thumb.current = { pct, held }
  /** Paints once, where there's no loop to do it (reduced motion). */
  const repaint = React.useRef(() => {})
  // Where the mosaic runs from and to, in px; -1 until the canvas has been measured.
  const head = React.useRef(-1)
  const tail = React.useRef(-1)
  React.useEffect(() => {
    const cv = ref.current
    const ctx = cv?.getContext("2d")
    if (!cv || !ctx) return
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    let w = 0
    let h = 0
    let colour = ""
    let frames = 0
    let raf = 0
    let last = performance.now()
    const thumbX = () => THUMB / 2 + (thumb.current.pct / 100) * (w - THUMB)
    const tailTo = () => (active ? 0 : head.current)

    const draw = (now: number) => {
      ctx.clearRect(0, 0, w, h)
      if (!w || !h || head.current - tail.current < 1) return
      if (frames++ % 4 === 0) colour = getComputedStyle(cv).color
      ctx.fillStyle = colour
      const rows = Math.max(1, Math.floor((h + PITCH - CELL) / PITCH))
      const top = Math.round((h - (rows * PITCH - (PITCH - CELL))) / 2)
      const t = now / 1000
      // Columns stay put on the track; the head and tail only decide which of them show.
      for (let c = Math.max(0, Math.floor((tail.current - CELL) / PITCH)); c * PITCH < head.current; c++) {
        const x = c * PITCH
        const ramp = Math.pow(x / head.current, 1.6)
        const edge = Math.min(1, Math.max(0, (x - tail.current) / 14))
        if (edge === 0) continue
        for (let r = 0; r < rows; r++) {
          const i = c * rows + r
          const tw = 0.5 + 0.5 * Math.sin(t * (1.1 + rnd(i + 999) * 2.4) + rnd(i) * Math.PI * 2)
          // A faint floor so the tail still reads as a grid, then the swell toward the thumb, with the odd cell flaring.
          const flare = rnd(i + 31) > 0.9 ? 0.35 : 0
          ctx.globalAlpha = edge * Math.min(1, 0.04 + 0.1 * tw + ramp * (0.15 + 0.8 * tw + flare * tw))
          ctx.beginPath()
          if (ctx.roundRect) ctx.roundRect(x, top + r * PITCH, CELL, CELL, 1)
          else ctx.rect(x, top + r * PITCH, CELL, CELL)
          ctx.fill()
        }
      }
    }
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      const toHead = thumbX()
      head.current += (toHead - head.current) * (1 - Math.exp(-dt / 0.07))
      if (thumb.current.held || Math.abs(toHead - head.current) < 0.3) head.current = toHead
      const toTail = tailTo()
      tail.current += (toTail - tail.current) * (1 - Math.exp(-dt / 0.09))
      if (Math.abs(toTail - tail.current) < 0.5) tail.current = toTail
      draw(now)
      if (!active && head.current - tail.current < 1) return
      raf = requestAnimationFrame(tick)
    }
    const fit = () => {
      const dpr = window.devicePixelRatio || 1
      w = cv.offsetWidth
      h = cv.offsetHeight
      cv.width = Math.round(w * dpr)
      cv.height = Math.round(h * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      // First measure: start collapsed on the thumb, so an open menu grows the mosaic out of it.
      if (head.current < 0) head.current = tail.current = thumbX()
      if (still) {
        head.current = thumbX()
        tail.current = tailTo()
      }
      // Resizing clears the canvas, so paint again now rather than waiting for the next frame.
      draw(still ? 0 : performance.now())
    }
    const ro = new ResizeObserver(fit)
    ro.observe(cv)
    fit()
    if (!still) raf = requestAnimationFrame(tick)
    else
      repaint.current = () => {
        head.current = thumbX()
        tail.current = tailTo()
        draw(0)
      }
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      repaint.current = () => {}
    }
  }, [active])
  React.useEffect(() => repaint.current(), [pct])
  return <canvas ref={ref} aria-hidden className="absolute inset-0 size-full" style={{ color: "var(--tint)", transition: "color 300ms" }} />
}

/**
 * A stepped slider. The track is plain light grey with a tick for every step and a slightly darker
 * fill up to the thumb; the thumb glides between steps, and follows the pointer when dragged. `tint`
 * colours the fill, ticks and squares, and `squares` swaps the fill for a mosaic of twinkling squares
 * that fades toward its tail. A plain setting takes a ValueSlider instead.
 */
function Slider({
  className,
  min = 0,
  max = 100,
  step = 1,
  value,
  onValueChange,
  tint,
  squares = false,
  ...props
}: Omit<React.ComponentProps<typeof SliderPrimitive.Root>, "defaultValue" | "value" | "onValueChange"> & {
  value: number
  onValueChange: (value: number) => void
  /** Any CSS colour, e.g. `var(--effort-teal)`; grey when left out. */
  tint?: string
  squares?: boolean
}) {
  const { shown, dragging, root } = useSliderDrag({ thumb: THUMB, min, max, step, value, disabled: props.disabled, onValueChange })
  const stops = Math.max(2, Math.round((max - min) / step) + 1)
  return (
    <SliderPrimitive.Root
      data-slot="slider"
      min={min}
      max={max}
      step={step}
      value={[shown]}
      onValueChange={([v]) => onValueChange(v)}
      {...root}
      className={cn("relative flex h-6 w-full touch-none items-center select-none data-disabled:opacity-50", className)}
      style={{ "--tint": tint ?? "var(--foreground)" } as React.CSSProperties}
      {...props}
    >
      <SliderPrimitive.Track className="relative h-full grow overflow-hidden rounded-[8px] corner-smooth bg-foreground/10">
        <SliderPrimitive.Range
          data-slot="slider-range"
          className="absolute h-full"
          style={{ backgroundColor: squares ? "transparent" : `color-mix(in srgb, var(--tint) ${tint ? 28 : 10}%, transparent)` }}
        />
        <SquareGrid active={squares} pct={((shown - min) / (max - min)) * 100} held={dragging} />
        {Array.from({ length: stops }, (_, i) => {
          const p = (i / (stops - 1)) * 100
          const passed = min + i * step <= shown
          return (
            <span
              key={i}
              aria-hidden
              data-slot="slider-tick"
              className={cn(
                "slider-tick absolute top-1/2 size-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full",
                squares && passed && "opacity-0",
              )}
              style={{
                left: `calc(${p}% + ${THUMB / 2 - (p * THUMB) / 100}px)`,
                backgroundColor: `color-mix(in srgb, var(--tint) ${passed ? (tint ? 80 : 45) : 25}%, transparent)`,
              }}
            />
          )
        })}
      </SliderPrimitive.Track>
      <SliderPrimitive.Thumb
        data-slot="slider-thumb"
        aria-valuenow={value}
        className="block h-6 w-5 rounded-[8px] corner-smooth bg-white shadow-sm ring-1 ring-black/10 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
    </SliderPrimitive.Root>
  )
}

export { Slider }
