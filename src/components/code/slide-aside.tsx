import { useEffect, useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { animate, motion, useMotionValue, useReducedMotion } from "motion/react";
import { smooth } from "@/lib/motion";

/** How a side panel can be resized: as wide as you left it, within what the page has room for. */
export type PanelSize = {
  /** Where the width you picked is kept (localStorage). */
  key: string;
  min: number;
  /** What the conversation keeps, however wide the panel is dragged. */
  rest: number;
  /** Its width until you pick one, from the page's. */
  initial: (page: number) => number;
};

const fit = (size: PanelSize, width: number, page: number) => Math.round(Math.max(size.min, Math.min(width, page - size.rest)));

/** The width a panel opens at in a page this wide. */
export function openWidth(size: PanelSize, page: number) {
  return fit(size, Number(localStorage.getItem(size.key)) || size.initial(page), page);
}

/** One arrow key press on the edge. */
const STEP = 24;

/**
 * A side panel that widens in beside the conversation and narrows away again, the conversation's
 * edge moving with it. While it moves, messages out of view skip being laid out (`data-sliding`,
 * styles.css): a long conversation wrapping all its text again on every frame couldn't keep up.
 * The panel's own content keeps its width, so it isn't laid out again either.
 *
 * With a `size`, its edge drags: the panel and the conversation both follow the pointer. The width
 * is written straight to the page, so nothing is drawn again by React until you let go. It gives way
 * as the window narrows, and takes its width back as there's room. Double-click goes back to the
 * width it started with.
 */
export function SlideAside({
  label,
  width,
  size,
  taken = 0,
  children,
}: {
  label: string;
  /** With a `size`, the width it opens at (`openWidth`). */
  width: number;
  size?: PanelSize;
  /** Of the page's width, what another panel beside this one has. */
  taken?: number;
  children: ReactNode;
}) {
  const aside = useRef<HTMLElement>(null);
  const edge = useRef<HTMLDivElement>(null);
  const still = useReducedMotion();
  // The panel's width, and its content's: apart only while it slides open or closed.
  const outer = useMotionValue(0);
  const inner = useMotionValue(width);
  /** The width you picked, which a narrow window can keep it from having. */
  const wanted = useRef(size ? Number(localStorage.getItem(size.key)) || null : null);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const sliding = (on: boolean) => void document.querySelector(".chat-items")?.toggleAttribute("data-sliding", on);

  const room = () => (aside.current?.parentElement?.clientWidth ?? 0) - taken;
  const place = (to: number, slide = false) => {
    if (!size) return;
    const next = fit(size, to, room());
    edge.current?.setAttribute("aria-valuenow", String(next));
    if (slide && !still) {
      sliding(true);
      animate(inner, next, smooth);
      animate(outer, next, { ...smooth, onComplete: () => sliding(false) });
    } else {
      outer.jump(next);
      inner.jump(next);
    }
  };
  const pick = (to: number | null, slide = false) => {
    if (!size) return;
    wanted.current = to === null ? null : fit(size, to, room());
    if (wanted.current === null) localStorage.removeItem(size.key);
    else localStorage.setItem(size.key, String(wanted.current));
    place(wanted.current ?? size.initial(room()), slide);
  };

  const now = useRef({ place, room });
  now.current = { place, room };
  const refit = (slide: boolean) => now.current.place(wanted.current ?? size!.initial(now.current.room()), slide);
  // The page's width changing: the window, or the sidebar beside it.
  const resizable = !!size;
  useEffect(() => {
    const page = aside.current?.parentElement;
    if (!resizable || !page) return;
    let was = page.clientWidth;
    const ro = new ResizeObserver(() => {
      if (page.clientWidth === was) return;
      was = page.clientWidth;
      if (!drag.current) refit(false);
    });
    ro.observe(page);
    return () => ro.disconnect();
  }, [resizable]);
  // Another panel opening or closing beside this one.
  const takenWas = useRef(taken);
  useEffect(() => {
    if (takenWas.current === taken) return;
    takenWas.current = taken;
    if (resizable) refit(true);
  }, [taken, resizable]);

  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault(); // no text selection
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, width: inner.get() };
    sliding(true);
  };
  const onMove = (e: PointerEvent) => {
    if (drag.current) place(drag.current.width + drag.current.x - e.clientX);
  };
  // Let go, or taken away (another window, the panel closing): kept as it is.
  const onEnd = () => {
    const from = drag.current;
    if (!from) return;
    drag.current = null;
    sliding(false);
    if (inner.get() !== from.width) pick(inner.get());
  };
  const onKey = (e: KeyboardEvent) => {
    const by = e.key === "ArrowLeft" ? STEP : e.key === "ArrowRight" ? -STEP : 0;
    if (!by) return;
    e.preventDefault();
    pick(inner.get() + by);
  };

  return (
    <motion.aside
      ref={aside}
      aria-label={label}
      className="relative h-full shrink-0 border-l"
      style={size ? { width: outer } : undefined}
      initial={{ width: 0 }}
      animate={{ width }}
      exit={{ width: 0 }}
      transition={smooth}
      onAnimationStart={() => sliding(true)}
      onAnimationComplete={() => sliding(false)}
    >
      <div className="h-full overflow-hidden">
        <motion.div className="h-full" style={{ width: size ? inner : width, contain: "strict" }}>
          {children}
        </motion.div>
      </div>
      {size && (
        // Over the line between the two, a few pixels either side of it to grab.
        <div
          ref={edge}
          role="separator"
          aria-label={`Resize ${label.toLowerCase()}`}
          aria-orientation="vertical"
          aria-valuemin={size.min}
          aria-valuenow={width}
          tabIndex={0}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onLostPointerCapture={onEnd}
          onDoubleClick={() => pick(null, true)}
          onKeyDown={onKey}
          className="group/edge absolute inset-y-0 -left-1.25 z-20 w-2.25 cursor-col-resize touch-none outline-none"
        >
          <div className="mx-auto h-full w-0.5 bg-ring opacity-0 transition-opacity duration-150 group-hover/edge:opacity-100 group-focus-visible/edge:opacity-100 group-active/edge:opacity-100" />
        </div>
      )}
    </motion.aside>
  );
}
