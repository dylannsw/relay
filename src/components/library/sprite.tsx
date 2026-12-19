import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

/** What a sprite should play: forwards on hover, back on leave, or the whole strip once. `n` makes the same cue play again. */
export type SpriteCue = { kind: "in" | "out" | "play"; n: number } | null;

const FRAMES = 36;
const LAST = `translateX(${(-(FRAMES - 1) / FRAMES) * 100}%)`;
const STEPS = `steps(${FRAMES}, jump-none)`;
const FORWARDS = [{ transform: "translateX(0)" }, { transform: LAST }];
// Zen's timings for its Library icons (zen-library.css, zen-single-components.css).
const TIMING = { in: 350, out: 300, play: 583 } as const;

/**
 * One of Zen's Library icons: a strip of 36 frames, each `size` px square, shown one at a time through a
 * window and played by stepping the strip sideways. `svg` is the strip itself (src/assets/zen), whose
 * colours come from `--sprite-fill`, `--sprite-stroke` and `--sprite-glow` on this element or above it.
 */
export function Sprite({ svg, size, cue, className }: { svg: string; size: number; cue?: SpriteCue; className?: string }) {
  const strip = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = strip.current;
    if (!el || !cue || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const animation = el.animate(cue.kind === "out" ? [...FORWARDS].reverse() : FORWARDS, {
      duration: TIMING[cue.kind],
      easing: STEPS,
      fill: cue.kind === "in" ? "forwards" : "none",
    });
    return () => animation.cancel();
  }, [cue]);
  return (
    <span aria-hidden className={cn("block shrink-0 overflow-clip", className)} style={{ width: size, height: size }}>
      <span
        ref={strip}
        className="block h-full [&>svg]:block [&>svg]:size-full"
        style={{ width: `${FRAMES * 100}%` }}
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    </span>
  );
}
