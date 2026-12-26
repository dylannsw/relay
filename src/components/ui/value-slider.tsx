import * as React from "react"
import { cn } from "@/lib/utils"
import { Slider as SliderPrimitive } from "radix-ui"
import { useSliderDrag } from "./slider-drag"

/** The width in px of what's dragged: the fill's end, with the handle in its middle. */
const THUMB = 16
/** The gap in px between the value and the track's end (its `inset-x-2.5`). */
const INSET = 10
/** The least gap in px between the value and the fill or a step's dot. */
const GAP = 6
/** How much further back in px the handle goes before the value returns, so it can't flicker between its two places. */
const SLACK = 12

/**
 * A setting's slider, as tall and as round as a button and coloured like the tabs: on their track, a fill like
 * the pill behind the active one (3px in from the edge) that ends in a slim handle, a dot for every step still ahead of it, and the value written inside at the right. When the fill comes to the value,
 * the value glides over to the left end.
 */
function ValueSlider({ label, text, min, max, step = 1, value, onValueChange, onHold, disabled, className }: {
  /** What it sets, for screen readers. */
  label: string
  /** The value as written on the track, e.g. "80%". */
  text: string
  min: number
  max: number
  step?: number
  value: number
  onValueChange: (value: number) => void
  /** The slider is pressed, and later let go of (or taken off the screen). */
  onHold?: (held: boolean) => void
  disabled?: boolean
  className?: string
}) {
  const { shown, root } = useSliderDrag({ thumb: THUMB, min, max, step, value, disabled, onValueChange, onHold })
  const along = (shown - min) / (max - min)

  const track = React.useRef<HTMLSpanElement>(null)
  const written = React.useRef<HTMLSpanElement>(null)
  /** The track's width, and where on it the value starts when it's at the right, in px; 0 until measured. */
  const [size, setSize] = React.useState({ track: 0, value: 0 })
  React.useLayoutEffect(() => {
    const measure = () => {
      const w = track.current!.offsetWidth
      const value = w - INSET - written.current!.offsetWidth
      setSize((was) => (was.track === w && was.value === value ? was : { track: w, value }))
    }
    const ro = new ResizeObserver(measure)
    ro.observe(track.current!)
    ro.observe(written.current!)
    measure()
    return () => ro.disconnect()
  }, [])
  const fillEnd = THUMB + along * (size.track - THUMB)
  const [aside, setAside] = React.useState(false)
  const inTheWay = size.track > 0 && fillEnd + GAP + (aside ? SLACK : 0) > size.value
  if (inTheWay !== aside) setAside(inTheWay)

  const steps = Math.round((max - min) / step)

  return (
    <SliderPrimitive.Root
      data-slot="slider"
      min={min}
      max={max}
      step={step}
      value={[shown]}
      onValueChange={([v]) => onValueChange(v)}
      disabled={disabled}
      {...root}
      className={cn(
        "group/slider relative flex h-control-lg w-full touch-none items-center rounded-[10px] corner-smooth select-none has-focus-visible:ring-1 has-focus-visible:ring-ring data-disabled:opacity-50",
        className,
      )}
    >
      <SliderPrimitive.Track ref={track} data-slot="slider-track" className="relative h-full grow overflow-hidden rounded-[inherit] corner-smooth bg-track">
        <span
          aria-hidden
          data-slot="slider-fill"
          className="absolute inset-y-[3px] left-[3px] rounded-[7px] corner-smooth bg-background smooth-shadow-ring-xs dark:bg-input/40"
          style={{ width: `calc(${along * 100}% + ${(1 - along) * THUMB - 6}px)` }}
        />
        {size.track > 0 && Array.from({ length: steps }, (_, i) => {
          const x = THUMB / 2 + ((i + 1) / steps) * (size.track - THUMB)
          const hidden = x < fillEnd + 2 || (!aside && x + GAP > size.value)
          return (
            <span
              key={i}
              aria-hidden
              data-slot="slider-tick"
              className={cn("slider-tick absolute top-1/2 size-[3px] -translate-1/2 rounded-full bg-foreground/25", hidden && "opacity-0")}
              style={{ left: x }}
            />
          )
        })}
        <span aria-hidden className="absolute inset-x-2.5 inset-y-0 flex items-center text-meta font-medium text-muted-foreground">
          <span data-slot="slider-value" data-aside={aside || undefined} className="w-full">
            <span ref={written} data-label="" className="whitespace-nowrap tabular-nums">{text}</span>
          </span>
        </span>
      </SliderPrimitive.Track>
      <SliderPrimitive.Thumb
        data-slot="slider-thumb"
        aria-label={label}
        aria-valuenow={value}
        aria-valuetext={text}
        className="flex h-control-lg w-4 items-center justify-center outline-none"
      >
        <span className="h-4 w-0.5 rounded-full bg-muted-foreground group-hover/slider:bg-foreground group-data-dragging/slider:bg-foreground" />
      </SliderPrimitive.Thumb>
    </SliderPrimitive.Root>
  )
}

export { ValueSlider }
