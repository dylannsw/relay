import { useEffect, useId, useRef } from "react";
import { cn } from "@/lib/utils";

const COLS = 18;
const ROWS = 6;
/** The board's face, and the pitch of its windows. Each cell is drawn around its own hinge. */
const WIDTH = 336;
const HEIGHT = 180;
const PITCH_X = 16;
const PITCH_Y = 23.5;
const FIRST_X = (WIDTH - (COLS - 1) * PITCH_X) / 2;
// A window reaches 1.4 further below its hinge than above it.
const FIRST_Y = (HEIGHT - (ROWS - 1) * PITCH_Y - 1.4) / 2;

/**
 * How long each row's drums take over one flap (ms), quickest at the top. They average twice the speed
 * of the Solari board at Trenton station, which was timed from film at 120ms.
 */
const BEATS = [50, 54, 58, 62, 66, 70];
/** How much of that the flap spends falling, as on the real one. */
const FALL = 5 / 6;
/** How far each column starts behind the one to its left (ms). */
const STEP = 55;
/** Before the first turn, between clearing and turning again, and how long the message stays up. */
const LEAD = 300;
const PAUSE = 1200;
const REST = 11_500;

/** The order printed on every drum, as on the real one but without its symbols. */
const DRUM = " 1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const FLAPS = DRUM.length;

/** What it settles on, by row: centred, with every other window blank. */
const MESSAGE = ["", "", "THIS SESSION", "HAS DEPARTED", "", ""].map((line) =>
  line.padStart(line.length + Math.floor((COLS - line.length) / 2)).padEnd(COLS),
);

/** The flap's two halves, either side of the hinge. */
const UPPER = "M-5.4 -.2V-6.3a.8 .8 0 0 1 .8 -.8H4.6a.8 .8 0 0 1 .8 .8V-.2Z";
const LOWER = "M-5.4 .2V6a.8 .8 0 0 0 .8 .8H4.6a.8 .8 0 0 0 .8 -.8V.2Z";
const UPPER_FILL = "#303030";
const LOWER_FILL = "#2a2a2a";

/** Each window's place, and its letter as a position on the drum. */
const CELLS = Array.from({ length: ROWS * COLS }, (_, i) => {
  const row = Math.floor(i / COLS);
  const col = i % COLS;
  return {
    x: FIRST_X + col * PITCH_X,
    y: FIRST_Y + row * PITCH_Y,
    letter: DRUM.indexOf(MESSAGE[row]![col]!),
    beat: BEATS[row]!,
    // Left to right, but motors never catch the beat at quite the same moment.
    start: col * STEP + ((i * 37) % 11) * 1.5,
  };
});
/** Turning the message on to blank, and then the whole drum round. */
const CLEAR = Math.max(...CELLS.map((c) => (c.letter ? c.start + (FLAPS - c.letter) * c.beat : 0))) + PAUSE;
const REVEAL = LEAD + Math.max(...CELLS.map((c) => c.start + FLAPS * c.beat));

/** A drum `t` ms into turning `count` flaps on from `start`: what's showing, what's coming, how far it has fallen. */
function turn(start: number, count: number, t: number, beat: number) {
  const n = Math.floor(t / beat);
  const fallen = (t / beat - n) / FALL;
  const at = (k: number) => DRUM[(start + k) % FLAPS]!;
  if (n < 0) return { from: at(0), to: at(0), angle: 0 };
  if (n >= count) return { from: at(count), to: at(count), angle: 0 };
  if (fallen >= 1) return { from: at(n + 1), to: at(n + 1), angle: 0 };
  // Slow off the top, quicker as it falls.
  return { from: at(n), to: at(n + 1), angle: Math.PI * fallen ** 1.8 };
}

/**
 * The deleted-session picture: a split-flap board on the wall. A wave of turning drums crosses it from
 * the left, the top row running ahead, and leaves the message behind. After a rest it clears and goes again.
 * It moves only while on screen, and just shows the message when Windows animations are off. The board
 * is black in both themes, as the real ones are.
 */
export function FlapBoard({ className }: { className?: string }) {
  const id = `fb-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const root = useRef<SVGSVGElement>(null);

  useEffect(() => {
    const svg = root.current;
    if (!svg) return;
    const cells = [...svg.querySelectorAll<SVGGElement>("[data-cell]")].map((g) => {
      const part = <T extends SVGElement>(name: string) => g.querySelector<T>(`[data-part=${name}]`)!;
      return {
        top: part("top"),
        bottom: part("bottom"),
        flap: part("flap"),
        leaf: part("leaf"),
        half: part("half"),
        letter: part("letter"),
        shade: part("shade"),
        was: "",
      };
    });
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let timer = 0;
    let began = 0;
    let visible = false;
    /** Whether this turn starts from an empty board, or from the message, which clears first. */
    let first = true;

    const draw = (t: number) =>
      CELLS.forEach((cell, i) => {
        const el = cells[i]!;
        const clearing = !first && t < CLEAR;
        const { from, to, angle } = clearing
          ? turn(cell.letter, cell.letter ? FLAPS - cell.letter : 0, t - cell.start, cell.beat)
          : // A blank window goes all the way round to blank again.
            turn(0, cell.letter || FLAPS, t - (first ? 0 : CLEAR) - LEAD - cell.start, cell.beat);
        const turning = from !== to;
        const now = from + to + angle.toFixed(2);
        if (el.was === now) return;
        el.was = now;
        el.top.textContent = to;
        el.bottom.textContent = from;
        el.flap.style.display = turning ? "" : "none";
        if (!turning) return;
        const up = angle < Math.PI / 2;
        el.flap.setAttribute("transform", `scale(1 ${Math.max(0.02, Math.abs(Math.cos(angle))).toFixed(3)})`);
        el.leaf.setAttribute("d", up ? UPPER : LOWER);
        el.leaf.setAttribute("fill", up ? UPPER_FILL : LOWER_FILL);
        el.half.setAttribute("clip-path", `url(#${id}-${up ? "upper" : "lower"})`);
        el.letter.textContent = up ? from : to;
        el.shade.setAttribute("d", up ? UPPER : LOWER);
        el.shade.setAttribute("opacity", (0.5 * Math.sin(angle)).toFixed(2));
      });

    const stop = () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
    const settle = () => {
      draw((first ? 0 : CLEAR) + REVEAL);
      first = false;
    };
    const tick = (now: number) => {
      began ||= now;
      if (now - began < (first ? 0 : CLEAR) + REVEAL) {
        draw(now - began);
        frame = requestAnimationFrame(tick);
        return;
      }
      settle();
      timer = window.setTimeout(play, REST);
    };
    const play = () => {
      began = 0;
      frame = requestAnimationFrame(tick);
    };
    const update = () => {
      stop();
      if (still.matches) settle();
      else if (!visible) {
        // Before it's first seen it stays empty, ready for its first wave.
        if (!first) settle();
      } else if (first) play();
      else timer = window.setTimeout(play, REST);
    };

    draw(0);
    const seen = new IntersectionObserver((entries) => {
      visible = entries[entries.length - 1]!.isIntersecting;
      update();
    });
    seen.observe(svg);
    still.addEventListener("change", update);
    return () => {
      seen.disconnect();
      still.removeEventListener("change", update);
      stop();
    };
  }, [id]);

  return (
    <svg
      ref={root}
      className={cn("pointer-events-none block h-auto w-full overflow-visible select-none", className)}
      viewBox={`-8 -8 ${WIDTH + 16} ${HEIGHT + 24}`}
      role="img"
      aria-label="A split-flap board that reads: this session has departed"
    >
      <defs>
        <linearGradient id={`${id}-face`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#2d2d2d" />
          <stop offset=".5" stopColor="#1c1c1c" />
          <stop offset="1" stopColor="#171717" />
        </linearGradient>
        <linearGradient id={`${id}-rim`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#6a6a6a" />
          <stop offset=".25" stopColor="#3c3c3c" />
          <stop offset="1" stopColor="#2b2b2b" />
        </linearGradient>
        <clipPath id={`${id}-upper`}>
          <rect x="-6" y="-7.2" width="12" height="7.1" />
        </clipPath>
        <clipPath id={`${id}-lower`}>
          <rect x="-6" y=".1" width="12" height="7" />
        </clipPath>
        {/* A window: its recess, the spare flaps stacked at the bottom, and the two resting halves. */}
        <g id={`${id}-window`}>
          <rect x="-6.2" y="-8.2" width="12.4" height="17.8" rx="1" fill="#0a0a0a" />
          <path d="M-5.4 9.6H5.4" stroke="#3d3d3d" strokeWidth=".5" />
          <path d="M-5.1 7.55H5.1M-5.1 8.55H5.1" stroke="#333" strokeWidth=".45" />
          <path d={UPPER} fill={UPPER_FILL} />
          <path d={LOWER} fill={LOWER_FILL} />
          <path d="M0 -8.1V-6.5" stroke="#5c5c5c" />
        </g>
      </defs>
      <rect x="6" y="10" width={WIDTH - 12} height={HEIGHT - 2} rx="4" className="opacity-[0.28] blur-[5px] dark:opacity-50" />
      <rect width={WIDTH} height={HEIGHT} rx="3.5" fill="#101010" />
      <rect x=".5" y=".5" width={WIDTH - 1} height={HEIGHT - 1} rx="3" fill="none" stroke={`url(#${id}-rim)`} />
      <rect x="2.6" y="2.6" width={WIDTH - 5.2} height={HEIGHT - 5.2} rx="1.6" fill={`url(#${id}-face)`} stroke="#080808" strokeWidth=".8" />
      <g fill="#fff" fontSize="12" textAnchor="middle">
        {CELLS.map((cell, i) => (
          <g key={i} data-cell="" transform={`translate(${cell.x} ${cell.y})`}>
            <use href={`#${id}-window`} />
            <g clipPath={`url(#${id}-upper)`}>
              <text data-part="top" y="4.25" />
            </g>
            <g clipPath={`url(#${id}-lower)`}>
              <text data-part="bottom" y="4.25" />
            </g>
            <g data-part="flap" style={{ display: "none" }}>
              <path data-part="leaf" />
              <g data-part="half">
                <text data-part="letter" y="4.25" />
              </g>
              <path data-part="shade" fill="#000" />
            </g>
            <path d="M-6 0H6" stroke="#0a0a0a" strokeWidth=".4" />
            <path d="M-5.75 -1.1V1.1M5.75 -1.1V1.1" stroke="#5c5c5c" strokeWidth=".5" />
          </g>
        ))}
      </g>
    </svg>
  );
}
