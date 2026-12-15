import { useLayoutEffect, useRef, type ComponentProps } from "react";
import { useChatZoom } from "@/telegram/zoom";

/** Every mounted ShrinkWrap, re-fitted together when the window's width changes. */
const fitters = new Set<() => void>();
let frame = 0;
if (typeof window !== "undefined") {
  window.addEventListener("resize", () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => fitters.forEach((fit) => fit()));
  });
}

/**
 * Text that wraps leaves its box as wide as the widest it could be, so a bubble can end well short
 * of its text with empty space after the last word of each line. This narrows the box to the widest
 * line it really holds. One-line text is left alone. `watch` is what the text depends on.
 *
 * The chat zoom is CSS `zoom`: measurements come back zoomed, and a width set in CSS pixels is
 * zoomed again, so the measured width is divided by the zoom before it's set. It refits when the
 * zoom changes, and never goes past the bubble (max-width), so text is never cut off.
 */
export function ShrinkWrap({ watch, style, ...props }: ComponentProps<"div"> & { watch?: unknown }) {
  const ref = useRef<HTMLDivElement>(null);
  const zoom = useChatZoom();
  const fit = () => {
    const el = ref.current;
    if (!el) return;
    el.style.width = "";
    const range = document.createRange();
    range.selectNodeContents(el);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0);
    if (rects.length < 2) return;
    const box = el.getBoundingClientRect();
    // Zoomed pixels per CSS pixel of this box (1 when nothing above it is zoomed).
    const scale = el.offsetWidth ? box.width / el.offsetWidth : 1;
    const widest = (Math.max(...rects.map((r) => r.right)) - box.left) / scale;
    // A line as wide as the box (a block inside it) means nothing to trim.
    if (widest > 0 && widest < el.offsetWidth - 1) el.style.width = `${Math.ceil(widest) + 1}px`;
  };
  useLayoutEffect(() => {
    fit();
    fitters.add(fit);
    return () => void fitters.delete(fit);
  }, [watch, zoom]);
  return <div ref={ref} style={{ maxWidth: "100%", ...style }} {...props} />;
}
