import { useId, useLayoutEffect, useMemo, useRef } from "react";
import { cn } from "@/lib/utils";
import { OPEN, VIEW, cabinetSvg, slide } from "./filing-cabinet";

/** How long the drawer rests shut, then open, before it moves again (ms). */
const SHUT_FOR = 1800;
const OPEN_FOR = 3000;
/** First slide out, shortly after the empty state appears. */
const FIRST = 500;
/** A drawer on ball-bearing slides: a spring just short of critical damping, so it settles with the barest give. */
const STIFF = 62;
const DRAG = 2 * Math.sqrt(STIFF) * 0.92;

/**
 * The empty-state filing cabinet. Its middle drawer slides out to show it's empty, rests, and slides
 * back. It moves only while on screen, and holds still (half open) when Windows animations are off.
 */
export function FilingCabinetArt({ className }: { className?: string }) {
  const id = `fc-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const art = useMemo(() => ({ __html: cabinetSvg(id) }), [id]);
  const root = useRef<SVGSVGElement>(null);

  // Before the first paint, so with animations off it is never seen shut.
  useLayoutEffect(() => {
    const svg = root.current;
    if (!svg) return;
    const parts = svg.querySelectorAll<SVGGElement>("[data-slide]");
    const lit = svg.querySelectorAll<SVGGElement>(".fc-front > [data-lit]");
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    let x = 0;
    let v = 0;
    let target = 0;
    let frame = 0;
    let timer = 0;
    let last = 0;
    let visible = false;
    let drawn = -1;

    const draw = () => {
      const out = Math.max(0, x);
      if (out === drawn) return;
      drawn = out;
      const move = slide(out);
      for (const part of parts) part.setAttribute("transform", move);
      // Its outline brightens with the travel, so nothing switches as it leaves or meets the case. Set only on
      // the parts that use it: on the whole drawing, the browser restyles every part of it each frame.
      const travel = Math.min(1, out / OPEN).toFixed(3);
      for (const part of lit) part.style.setProperty("--fc-out", travel);
    };

    const tick = (now: number) => {
      const dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60;
      last = now;
      for (let i = 0; i < 4; i++) {
        v += ((target - x) * STIFF - v * DRAG) * (dt / 4);
        x += v * (dt / 4);
      }
      if (Math.abs(target - x) < 0.02 && Math.abs(v) < 0.02) {
        x = target;
        v = 0;
        draw();
        frame = 0;
        schedule();
        return;
      }
      draw();
      frame = requestAnimationFrame(tick);
    };

    const go = (to: number) => {
      target = to;
      if (!frame && visible) {
        last = 0;
        frame = requestAnimationFrame(tick);
      }
    };

    const schedule = () => {
      clearTimeout(timer);
      if (!visible || still.matches) return;
      timer = window.setTimeout(() => go(target > 0 ? 0 : OPEN), target > 0 ? OPEN_FOR : SHUT_FOR);
    };

    const rest = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      clearTimeout(timer);
      if (still.matches) {
        x = target = OPEN * 0.75;
        v = 0;
        draw();
      }
    };

    draw();
    const seen = new IntersectionObserver((entries) => {
      visible = entries[entries.length - 1]!.isIntersecting;
      if (!visible || still.matches) return rest();
      if (x === target) {
        clearTimeout(timer);
        timer = window.setTimeout(() => go(target > 0 ? 0 : OPEN), x === 0 && drawn <= 0 ? FIRST : target > 0 ? OPEN_FOR : SHUT_FOR);
      } else go(target);
    });
    seen.observe(svg);
    const onMotion = () => (still.matches ? rest() : schedule());
    still.addEventListener("change", onMotion);
    if (still.matches) rest();
    return () => {
      seen.disconnect();
      still.removeEventListener("change", onMotion);
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [id]);

  return (
    <svg
      ref={root}
      className={cn("iso iso-svg", className)}
      viewBox={VIEW}
      role="img"
      aria-label="An empty filing cabinet with its middle drawer sliding open"
      dangerouslySetInnerHTML={art}
    />
  );
}
