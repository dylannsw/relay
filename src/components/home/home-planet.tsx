import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref, type RefObject } from "react";
import { useTheme } from "next-themes";
import { PlanetRenderer, RIPPLE_MS, SHOOTING_STAR_MS, SHOOTING_STAR_TRAVEL, STORM_MS, type Box, type PlanetLayout } from "./planet";

export interface HomePlanetHandle {
  /** Sends a ripple through the dots from the middle of `origin` (a box in the viewport). */
  ripple: (origin: DOMRect) => void;
}

/** Frames a second for the slow motion (turning, twinkling, storms). The quick animations draw every frame. */
const SLOW_FPS = 20;
/** How far apart things come, in ms: at least the first, plus up to the second. */
const STAR_GAP = [5_000, 7_000] as const;
const STORM_GAP = [2_000, 3_000] as const;
/** One shooting star in this many has another right behind it. */
const STAR_PAIRS = 4;
/** Kept clear of stars round the greeting, in px. */
const GREETING_ROOM = 12;

function hourNow() {
  const d = new Date();
  return d.getHours() + d.getMinutes() / 60;
}

/**
 * Home's planet background (planet.ts draws it), behind the whole page. It only draws while something moves:
 * nothing at all with its motion off, bar once a minute when the sun follows the clock.
 */
export function HomePlanet({ ref, composer, greeting, overview, space, turns, stars, clock }: {
  ref?: Ref<HomePlanetHandle>;
  /** The add-task box (its wrapper at the foot of the page) and the greeting, which the scene is laid out round. */
  composer: RefObject<HTMLElement | null>;
  greeting: RefObject<HTMLElement | null>;
  /** The overview, which casts a shadow over the planet. */
  overview: RefObject<HTMLElement | null>;
  /** The empty space between the overview and the box: the planet's edge runs through it. */
  space: RefObject<HTMLElement | null>;
  turns: boolean;
  stars: boolean;
  clock: boolean;
}) {
  const dark = useTheme().resolvedTheme === "dark";
  const canvas = useRef<HTMLCanvasElement>(null);
  /** Bumped when the graphics card resets, to start again with a fresh canvas. */
  const [contextKey, setContextKey] = useState(0);
  const options = useRef({ dark, turns, stars, clock });
  options.current = { dark, turns, stars, clock };
  const scene = useRef<{ wake: () => void; ripple: (origin: DOMRect) => void } | null>(null);

  useImperativeHandle(ref, () => ({ ripple: (origin) => scene.current?.ripple(origin) }), []);

  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    let renderer: PlanetRenderer;
    try {
      renderer = new PlanetRenderer(el);
    } catch {
      return; // No WebGL: Home keeps its plain background.
    }
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    // The box's height at rest. It grows upwards when a note opens, and the planet shouldn't move with it.
    let restHeight = 0;
    /** Null until the page around the canvas has been laid out: nothing is drawn before that. */
    let layout: PlanetLayout | null = null;
    let frame = 0;
    let last = 0;
    let turned = 0;
    let twinkled = 0;
    let ripple: { start: number; x: number; y: number } | null = null;
    let star: { start: number; x: number; y: number; dx: number; dy: number } | null = null;
    let storm: { start: number; x: number; deep: number } | null = null;
    const after = ([least, extra]: readonly [number, number]) => performance.now() + least + Math.random() * extra;
    let nextStar = after(STAR_GAP);
    let nextStorm = after(STORM_GAP);

    const measure = () => {
      const page = el.getBoundingClientRect();
      /** An element's box relative to the page, with `room` round it. */
      const boxOf = (ref: RefObject<HTMLElement | null>, room = 0): Box | null => {
        const r = ref.current?.getBoundingClientRect();
        return r ? { left: r.left - page.left - room, top: r.top - page.top - room, right: r.right - page.left + room, bottom: r.bottom - page.top + room } : null;
      };
      const box = composer.current?.offsetHeight ?? 0;
      restHeight ||= box;
      layout = {
        composerTop: page.height - restHeight,
        // While the box is grown, the space above it is squeezed: keep what it was.
        gap: layout && box > restHeight ? layout.gap : (space.current?.offsetHeight ?? 0),
        greeting: boxOf(greeting, GREETING_ROOM),
        panel: boxOf(overview),
      };
    };

    const draw = (now: number) => {
      if (!layout) return;
      const { dark, clock } = options.current;
      const since = (start: number) => Math.max(0, now - start);
      if (ripple && since(ripple.start) >= RIPPLE_MS) ripple = null;
      if (star && since(star.start) >= SHOOTING_STAR_MS) star = null;
      if (storm && since(storm.start) >= STORM_MS) storm = null;
      renderer.draw({
        ...layout,
        dark,
        hour: clock ? hourNow() : null,
        turned,
        twinkled,
        ripple: ripple && { ...ripple, ms: since(ripple.start) },
        shootingStar: star && { ...star, ms: since(star.start) },
        storm: storm && { ...storm, ms: since(storm.start) },
        reduceMotion: reduced.matches,
      });
    };

    const step = (now: number) => {
      frame = 0;
      const { turns, stars } = options.current;
      const moving = !reduced.matches && (turns || stars);
      if (!reduced.matches && stars && !star && now >= nextStar) {
        // Falls through the clear sky over the greeting, never behind the words: steeper the more of it there is.
        const sky = layout?.greeting?.top ?? el.clientHeight * 0.15;
        const fall = sky * (0.4 + Math.random() * 0.25);
        const slope = Math.asin(Math.min(0.45, fall / (SHOOTING_STAR_TRAVEL * el.clientWidth)));
        const right = Math.random() < 0.5;
        star = {
          start: now,
          x: el.clientWidth * (right ? 0.08 + Math.random() * 0.3 : 0.62 + Math.random() * 0.3),
          y: sky * (0.1 + Math.random() * 0.2),
          dx: Math.cos(slope) * (right ? 1 : -1),
          dy: Math.sin(slope),
        };
        nextStar = Math.random() < 1 / STAR_PAIRS ? now + SHOOTING_STAR_MS + 200 : after(STAR_GAP);
      }
      if (moving && turns && !storm && now >= nextStorm) {
        storm = { start: now, x: 0.04 + Math.random() * 0.92, deep: Math.random() };
        nextStorm = after(STORM_GAP);
      }
      const quick = !!ripple || !!star;
      // A little early, so a frame that lands just before its time isn't left for the next one.
      if (quick || now - last >= 1000 / SLOW_FPS - 4) {
        const passed = last ? Math.min(0.1, (now - last) / 1000) : 0;
        if (moving && turns) turned += passed;
        if (moving && stars) twinkled += passed;
        last = now;
        draw(now);
      }
      if (moving || ripple || star) frame = requestAnimationFrame(step);
      else last = 0;
    };

    const wake = () => {
      if (!layout) return;
      draw(performance.now());
      frame ||= requestAnimationFrame(step);
    };
    scene.current = {
      wake,
      ripple: (origin) => {
        const page = el.getBoundingClientRect();
        ripple = { start: performance.now(), x: origin.left + origin.width / 2 - page.left, y: origin.top + origin.height / 2 - page.top };
        frame ||= requestAnimationFrame(step);
      },
    };
    // Runs first once the page is laid out, just before it's painted: in this effect, what comes after the canvas on
    // the page (the box, the space above it) can't be measured yet. Then it runs whenever the page, that space or the
    // overview changes size, and redraws in the same frame, so the dots keep their size and spacing throughout.
    const place = () => {
      measure();
      wake();
    };
    const ro = new ResizeObserver(() => {
      if (!layout) for (const part of [space.current, overview.current]) if (part) ro.observe(part);
      place();
    });
    ro.observe(el);
    // On a short window the page scrolls: the overview's shadow goes with it.
    const root = el.parentElement;
    root?.addEventListener("scroll", place, { capture: true, passive: true });
    // The sun moves on even when nothing else does.
    const minute = window.setInterval(() => !frame && options.current.clock && draw(performance.now()), 60_000);
    const lost = (e: Event) => e.preventDefault();
    const restored = () => setContextKey((k) => k + 1);
    reduced.addEventListener("change", wake);
    el.addEventListener("webglcontextlost", lost);
    el.addEventListener("webglcontextrestored", restored);
    return () => {
      cancelAnimationFrame(frame);
      window.clearInterval(minute);
      ro.disconnect();
      root?.removeEventListener("scroll", place, { capture: true });
      reduced.removeEventListener("change", wake);
      el.removeEventListener("webglcontextlost", lost);
      el.removeEventListener("webglcontextrestored", restored);
      scene.current = null;
      renderer.destroy();
    };
  }, [contextKey, composer, greeting, overview, space]);

  // The theme or a setting changed: draw again straight away.
  useEffect(() => scene.current?.wake(), [dark, turns, stars, clock]);

  return <canvas key={contextKey} ref={canvas} className="pointer-events-none absolute inset-0 size-full" aria-hidden />;
}
