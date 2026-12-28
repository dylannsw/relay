import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

/** A drawing that plays one movement, rests, and plays it again. It ends as it began. */
export interface Cycle {
  view: string;
  art: string;
  label: string;
  /** Before the first time, how long it takes, and the rest before the next (ms). With no rest, it runs on without a break. */
  first: number;
  run: number;
  quiet: number;
  /** The moment shown when Windows animations are off. */
  still: number;
  /** Finds the moving parts, and returns what puts them where they are `t` ms in. */
  parts: (svg: SVGSVGElement) => (t: number) => void;
}

/** Shows a `cycle`. It moves only while on screen, and holds still when Windows animations are off. */
export function CycleArt({ cycle, className }: { cycle: Cycle; className?: string }) {
  const root = useRef<SVGSVGElement>(null);

  useEffect(() => {
    const svg = root.current;
    if (!svg) return;
    const draw = cycle.parts(svg);
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let timer = 0;
    let start = 0;
    let visible = false;

    const tick = (now: number) => {
      start ||= now;
      let t = now - start;
      if (t >= cycle.run && !cycle.quiet) {
        t %= cycle.run;
        start = now - t;
      }
      if (t >= cycle.run) {
        draw(0);
        wait(cycle.quiet);
        return;
      }
      draw(t);
      frame = requestAnimationFrame(tick);
    };
    const wait = (ms: number) => {
      timer = window.setTimeout(() => {
        start = 0;
        frame = requestAnimationFrame(tick);
      }, ms);
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
    const update = () => {
      stop();
      draw(still.matches ? cycle.still : 0);
      if (visible && !still.matches) wait(cycle.first);
    };

    update();
    const seen = new IntersectionObserver((entries) => {
      const now = entries[entries.length - 1]!.isIntersecting;
      if (now === visible) return;
      visible = now;
      update();
    });
    seen.observe(svg);
    still.addEventListener("change", update);
    return () => {
      seen.disconnect();
      still.removeEventListener("change", update);
      stop();
    };
  }, [cycle]);

  return <svg ref={root} className={cn("iso iso-svg", className)} viewBox={cycle.view} role="img" aria-label={cycle.label} dangerouslySetInnerHTML={{ __html: cycle.art }} />;
}
