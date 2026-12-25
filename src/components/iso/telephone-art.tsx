import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { PHONE, VIEW, cordAt, handsetAt } from "./telephone";

/** First ring, shortly after the empty state appears, then the quiet between rings (ms). */
const FIRST = 700;
const QUIET = 4100;
/** Each ring is two bursts, as [start, end] in ms. */
const BURSTS = [
  [0, 950],
  [1350, 2300],
] as const;
const RING = BURSTS[1][1];

const ease = (t: number) => {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
};
/** How hard it's ringing at `t`, 0 to 1: quick to start, a little slower to stop. */
const strength = (t: number) => BURSTS.reduce((sum, [from, to]) => sum + ease((t - from) / 90) * (1 - ease((t - to + 160) / 160)), 0);

const ART = { __html: PHONE };

/**
 * The empty-state telephone. It rings in two short bursts, its handset shaking on the cradle, then rests.
 * It rings only while on screen, and holds still when Windows animations are off.
 */
export function TelephoneArt({ className }: { className?: string }) {
  const root = useRef<SVGSVGElement>(null);

  useEffect(() => {
    const svg = root.current;
    const handset = svg?.querySelector("[data-handset]");
    const cord = svg?.querySelector("[data-cord]");
    const sound = svg?.querySelector("[data-sound]");
    if (!svg || !handset || !cord || !sound) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let timer = 0;
    let start = 0;
    let visible = false;

    const draw = (t: number) => {
      const s = strength(t);
      const tilt = Math.sin(t / 21) * 2.1 * s;
      const lift = (2.8 + 1.56 * Math.sin(t / 10.5)) * s;
      handset.setAttribute("transform", handsetAt(tilt, lift));
      cord.setAttribute("d", cordAt(tilt, lift));
      sound.setAttribute("opacity", s.toFixed(2));
    };

    const tick = (now: number) => {
      start ||= now;
      const t = now - start;
      if (t >= RING) {
        draw(RING);
        frame = 0;
        wait(QUIET);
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

    const update = () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      frame = 0;
      draw(RING);
      if (visible && !still.matches) wait(FIRST);
    };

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
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, []);

  return <svg ref={root} className={cn("iso iso-svg", className)} viewBox={VIEW} role="img" aria-label="A ringing telephone" dangerouslySetInnerHTML={ART} />;
}
