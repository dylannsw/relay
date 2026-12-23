import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { cn } from "@/lib/utils";

const VOLUME_STEP = 0.05;
/** The volume bar's lowest setting still shows a rounded sliver of fill this wide (bar height plus 6px). */
const VOLUME_FLOOR = 17;

/** Drag or click a track to set a 0–1 value from the pointer's position. */
function useDragValue(onChange: (value: number) => void, onCommit?: () => void) {
  const dragging = useRef(false);
  const end = () => {
    if (dragging.current) onCommit?.();
    dragging.current = false;
  };
  const set = (event: PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width) onChange(Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)));
  };
  return {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      dragging.current = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      set(event);
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => { if (dragging.current) set(event); },
    onPointerUp: end,
    onPointerCancel: end,
  };
}

/**
 * A filled slider bar: the rounded track is the control, the part up to the value is filled in the accent
 * colour, and a short grip marks its end. With `floor` the fill never shrinks below a rounded sliver, so the
 * lowest setting still reads as a bar (the volume); without it, zero is empty (the seek bar). `onCommit`: a
 * drag (or a click) ended, for a control that only acts then.
 */
export function FillBar({ value, onChange, onCommit, label, floor, nudge, seek, valueText, max = 100, now, className }: {
  value: number; onChange: (value: number) => void; onCommit?: () => void; label: string; floor?: boolean; nudge?: boolean; seek?: boolean;
  valueText?: string; max?: number; now?: number; className?: string;
}) {
  const drag = useDragValue(onChange, onCommit);
  const width = floor ? `calc(${VOLUME_FLOOR}px + ${value} * (100% - ${VOLUME_FLOOR}px))` : `${value * 100}%`;
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const direction = event.key === "ArrowRight" || event.key === "ArrowUp" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowDown" ? -1 : 0;
    if (!direction) return;
    event.preventDefault();
    event.stopPropagation();
    onChange(Math.max(0, Math.min(1, value + direction * VOLUME_STEP)));
  };
  return (
    <div role="slider" tabIndex={0} aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={now ?? Math.round(value * 100)} aria-valuetext={valueText}
      data-seek={seek ? "" : undefined} onKeyDown={nudge ? onKeyDown : undefined} {...drag}
      className={cn("relative h-[11px] shrink-0 cursor-pointer touch-none overflow-hidden rounded-[4px] corner-smooth bg-foreground/8 outline-none select-none hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring", className)}>
      <div aria-hidden className="absolute inset-y-0 left-0 rounded-[4px] corner-smooth bg-primary" style={{ width }} />
      <div aria-hidden className={cn("absolute top-1/2 h-[5px] w-0.5 -translate-y-1/2 rounded-full bg-primary-foreground/80", !floor && value === 0 && "opacity-0")}
        style={{ left: `calc(${width} - 7px)` }} />
    </div>
  );
}
