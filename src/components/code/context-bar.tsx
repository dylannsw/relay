// The session rail's context window, drawn as an LED dot matrix: one glowing block per thing in the
// context (Claude Code's /context parts, or Codex's single total), the free space as an unlit grid.
// It fills left to right with a bright leading edge when it's read, the lit dots twinkle, and
// pointing at a block or its legend row lights that block up and dims the rest.

import { useEffect, useMemo, useRef, useState } from "react";
import { useReducedMotion } from "motion/react";
import {
  IconArrowsMinimize,
  IconBrain,
  IconFileText,
  IconMessages,
  IconPlug,
  IconRobot,
  IconSparkles,
  IconSquareDashed,
  IconTool,
  type Icon,
} from "@tabler/icons-react";
import type { ContextPart, ContextUsage } from "@/agent/types";
import { cn } from "@/lib/utils";

/** Distance between dot centres, the dot's side, and the matrix's height in dots. */
const PITCH = 5;
const DOT = 3;
const ROWS = 14;
export const BAR_H = ROWS * PITCH;
const RADIUS = 8;
/** The display behind the dots, the same in light and dark: it's a screen. */
const PANEL = "#161618";
const FILL_MS = 900;
const TWINKLE_MS = 110;

const GREY = "#a1a1a6";

/** Each part's colour and icon, by Claude Code's id. Codex's single part is "used". */
const LOOK: Record<string, { color: string; icon: Icon }> = {
  messages: { color: "#5b8def", icon: IconMessages },
  used: { color: "#5b8def", icon: IconMessages },
  mcp_tools: { color: "#d9733a", icon: IconPlug },
  system_tools: { color: "#4aa88a", icon: IconTool },
  system_prompt: { color: GREY, icon: IconFileText },
  skills: { color: GREY, icon: IconSparkles },
  memory_files: { color: GREY, icon: IconBrain },
  custom_agents: { color: GREY, icon: IconRobot },
};
/** Claude's /context colours: blue messages, orange MCP, green tools, grey for the rest. */
const ADDED = { color: "#9d8be8", icon: IconSparkles };
const BUFFER = { color: "#6b6b70", icon: IconArrowsMinimize };
export const FREE = { color: "#3a3a3e", icon: IconSquareDashed };

export function lookOf(part: ContextPart, _i: number) {
  if (part.buffer) return BUFFER;
  if (/added since/i.test(part.label)) return ADDED;
  return LOOK[part.id] ?? { color: GREY, icon: IconSparkles };
}

/** The order Claude's own /context lists them in; parts it adds later follow, the buffer last. */
const ORDER = ["messages", "used", "mcp_tools", "system_tools", "system_prompt", "skills", "memory_files"];

export function sortParts(parts: ContextPart[]): ContextPart[] {
  const rank = (p: ContextPart) => {
    if (p.buffer) return 1000;
    if (/instructions/i.test(p.label)) return 5.5;
    if (/added since/i.test(p.label)) return 50;
    return ORDER.includes(p.id) ? ORDER.indexOf(p.id) : 40;
  };
  return [...parts].sort((a, b) => rank(a) - rank(b));
}

/** 210852 → "210.9K", 1000000 → "1M". */
export const tokens = (n: number) =>
  n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${+(n / 1000).toFixed(1)}K` : String(n);

/** One block: a part over columns `from` to `to`. */
interface Seg {
  part: ContextPart;
  color: string;
  from: number;
  to: number;
}

/** The fewest columns a block gets, so a small part still reads as a block, not a stripe. */
const MIN_COLS = 2;

/**
 * The blocks, in columns. Used parts from the left, each at least `MIN_COLS` wide so a small one
 * still shows; the autocompact buffer at the far right, where the window ends; free space between.
 */
function layout(c: ContextUsage, cols: number): Seg[] {
  const width = (t: number) => Math.max(MIN_COLS, Math.round((t / c.total) * cols));
  const used = sortParts(c.parts).filter((p) => !p.buffer);
  const buffer = c.parts.find((p) => p.buffer);
  const bufferW = buffer ? width(buffer.tokens) : 0;
  const room = Math.max(used.length, cols - bufferW);
  const widths = used.map((p) => width(p.tokens));
  // Too many to fit beside the buffer (an almost full window): the widest give way.
  for (let over = widths.reduce((a, b) => a + b, 0) - room; over > 0; over--) {
    const i = widths.indexOf(Math.max(...widths));
    if (widths[i] <= MIN_COLS) break;
    widths[i]--;
  }
  const segs: Seg[] = [];
  let at = 0;
  used.forEach((p, i) => {
    segs.push({ part: p, color: lookOf(p, i).color, from: at, to: at + widths[i] });
    at += widths[i];
  });
  // The buffer sits right after the used blocks, as in Claude's bar, with free space beyond it.
  if (buffer && bufferW) segs.push({ part: buffer, color: BUFFER.color, from: at, to: Math.min(cols, at + bufferW) });
  return segs;
}

/** How likely a dot in row `r` is lit: most along the bottom, some along the top, few between. */
function litChance(r: number) {
  const fromBottom = ROWS - 1 - r;
  return Math.max(0.06, [0.92, 0.62, 0.36, 0.18][fromBottom] ?? 0, [0.5, 0.2][r] ?? 0);
}

/** The matrix's dots: lit or not, and the odd white sparkle. */
function seedDots(cols: number) {
  const lit = new Uint8Array(cols * ROWS);
  const sparkle = new Uint8Array(cols * ROWS);
  for (let i = 0; i < lit.length; i++) {
    lit[i] = Math.random() < litChance(i % ROWS) ? 1 : 0;
    sparkle[i] = Math.random() < 0.012 ? 1 : 0;
  }
  return { lit, sparkle };
}

function rgba(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}

export function ContextBar({
  context,
  hover,
  onHover,
  className,
}: {
  context: ContextUsage | null;
  /** The part being pointed at, here or in the legend. */
  hover: string | null;
  onHover: (id: string | null) => void;
  className?: string;
}) {
  const reduce = useReducedMotion();
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const cols = Math.max(1, Math.floor(width / PITCH));
  const segs = useMemo(() => (context ? layout(context, cols) : []), [context, cols]);
  const dots = useMemo(() => seedDots(cols), [cols]);

  // What the animation reads each frame, kept current without restarting it.
  const live = useRef({ segs, hover, reduce: !!reduce });
  live.current = { segs, hover, reduce: !!reduce };
  /** Each block's emphasis, 0 dimmed to 1 normal to 2 lit up, eased toward its target. */
  const emphasis = useRef(new Map<string, number>());
  const fillStart = useRef<number | null>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // A new reading fills the bar again from the left.
  const key = context ? `${context.used}/${context.total}/${context.parts.length}` : "";
  useEffect(() => {
    fillStart.current = key ? performance.now() : null;
  }, [key]);

  useEffect(() => {
    const el = canvas.current;
    if (!el || !width) return;
    const dpr = window.devicePixelRatio || 1;
    el.width = width * dpr;
    el.height = BAR_H * dpr;
    const g = el.getContext("2d");
    if (!g) return;
    const x0 = Math.floor((width - cols * PITCH) / 2);
    let frame = 0;
    let lastTwinkle = 0;

    const draw = (now: number) => {
      const { segs, hover, reduce } = live.current;
      // Twinkle: a few dots change each tick, keeping each row's share of lit ones.
      if (!reduce && now - lastTwinkle > TWINKLE_MS) {
        lastTwinkle = now;
        for (let n = Math.ceil(dots.lit.length * 0.03); n > 0; n--) {
          const i = Math.floor(Math.random() * dots.lit.length);
          dots.lit[i] = Math.random() < litChance(i % ROWS) ? 1 : 0;
          if (Math.random() < 0.15) dots.sparkle[i] = Math.random() < 0.012 ? 1 : 0;
        }
      }
      const t = fillStart.current == null || reduce ? 1 : Math.min(1, (now - fillStart.current) / FILL_MS);
      const eased = 1 - Math.pow(1 - t, 3);
      const usedEnd = segs.filter((s) => !s.part.buffer).reduce((m, s) => Math.max(m, s.to), 0);
      const reveal = eased * usedEnd;

      for (const s of segs) {
        const target = hover == null ? 1 : hover === s.part.id ? 2 : 0;
        const was = emphasis.current.get(s.part.id) ?? target;
        emphasis.current.set(s.part.id, reduce ? target : was + (target - was) * 0.22);
      }

      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, width, BAR_H);
      // Everything stays inside the panel's rounded ends.
      g.save();
      g.beginPath();
      g.roundRect(0, 0, width, BAR_H, RADIUS);
      g.clip();
      g.fillStyle = PANEL;
      g.fillRect(0, 0, width, BAR_H);

      const owner = new Int16Array(cols).fill(-1);
      segs.forEach((s, k) => {
        const shown = s.part.buffer ? (t >= 1 ? s.to : s.from) : Math.min(s.to, Math.ceil(reveal));
        for (let c = s.from; c < shown; c++) owner[c] = k;
      });
      /** Where column `c` starts: the grid is centred, so the outer columns reach the panel's edges. */
      const edge = (c: number) => (c <= 0 ? 0 : c >= cols ? width : x0 + c * PITCH);
      const cell = (c: number, r: number) => g.fillRect(x0 + c * PITCH + (PITCH - DOT) / 2, r * PITCH + (PITCH - DOT) / 2, DOT, DOT);

      // The unlit grid of free space.
      g.fillStyle = "rgba(255,255,255,0.07)";
      for (let c = 0; c < cols; c++) {
        if (owner[c] !== -1) continue;
        for (let r = 0; r < ROWS; r++) cell(c, r);
      }

      segs.forEach((s, k) => {
        let to = s.from;
        while (to < cols && owner[to] === k) to++;
        if (to === s.from) return;
        const e = emphasis.current.get(s.part.id) ?? 1;
        const dim = Math.min(1, 0.3 + 0.7 * e);
        const lift = Math.max(0, e - 1);
        const x = edge(s.from);
        const w = edge(to) - x;
        // Only the bar's own ends are round; a side facing free space or another block is straight.
        const left = s.from === 0 ? RADIUS : 0;
        const right = to >= cols ? RADIUS : 0;
        const quiet = s.part.buffer;
        const LINE = 1.5;
        /** The block's outline, inset by `by` with its corners following. */
        const shape = (by: number) => {
          g.beginPath();
          g.roundRect(x + by, by, w - 2 * by, BAR_H - 2 * by, [left && left - by, right && right - by, right && right - by, left && left - by]);
        };

        // Tint and dots stay inside the outline, so corner dots are cut by its curve.
        g.save();
        shape(LINE);
        g.clip();
        g.fillStyle = rgba(s.color, (quiet ? 0.06 : 0.12 + 0.1 * lift) * dim);
        g.fillRect(x, 0, w, BAR_H);

        // Unlit dots, then lit ones with a little glow, then sparkles.
        g.shadowBlur = 0;
        g.fillStyle = rgba(s.color, (quiet ? 0.22 : 0.2) * dim);
        for (let c = s.from; c < to; c++)
          for (let r = 0; r < ROWS; r++) {
            const lit = !quiet && (dots.lit[c * ROWS + r] || lift > 0.5);
            if (!lit) cell(c, r);
          }
        if (!quiet) {
          g.shadowColor = s.color;
          g.shadowBlur = 3 + 3 * lift;
          g.fillStyle = rgba(s.color, dim);
          for (let c = s.from; c < to; c++) for (let r = 0; r < ROWS; r++) if (dots.lit[c * ROWS + r] || lift > 0.5) cell(c, r);
          g.shadowColor = "#fff";
          g.fillStyle = `rgba(255,255,255,${0.95 * dim})`;
          for (let c = s.from; c < to; c++) for (let r = 0; r < ROWS; r++) if (dots.sparkle[c * ROWS + r]) cell(c, r);
        }
        g.restore();

        // The block's glowing outline, its inner edge where the dots stop.
        g.shadowColor = s.color;
        g.shadowBlur = quiet ? 0 : (8 + 8 * lift) * dim;
        g.strokeStyle = rgba(s.color, (quiet ? 0.55 : 0.95) * dim);
        g.lineWidth = LINE;
        shape(LINE / 2);
        g.stroke();
        g.shadowBlur = 0;
      });

      // Where two blocks meet: a thin light divider.
      g.fillStyle = "rgba(255,255,255,0.5)";
      for (let c = 1; c < cols; c++) if (owner[c] !== -1 && owner[c - 1] !== -1 && owner[c] !== owner[c - 1]) g.fillRect(x0 + c * PITCH - 0.5, 1.5, 1, BAR_H - 3);

      // Filling: a white-hot column at the leading edge, bleeding into the free grid.
      if (t < 1 && reveal > 0) {
        const ex = x0 + Math.ceil(reveal) * PITCH;
        const bloom = g.createLinearGradient(ex - PITCH * 3, 0, ex + PITCH * 2, 0);
        bloom.addColorStop(0, "rgba(255,255,255,0)");
        bloom.addColorStop(0.7, "rgba(255,255,255,0.28)");
        bloom.addColorStop(1, "rgba(255,255,255,0)");
        g.fillStyle = bloom;
        g.fillRect(ex - PITCH * 3, 0, PITCH * 5, BAR_H);
        g.shadowColor = "#fff";
        g.shadowBlur = 10;
        g.fillStyle = "#fff";
        for (let r = 0; r < ROWS; r++) g.fillRect(ex - PITCH + (PITCH - DOT) / 2, r * PITCH + (PITCH - DOT) / 2, DOT, DOT);
        g.shadowBlur = 0;
      }
      g.restore();

      const settled = segs.every((s) => {
        const target = hover == null ? 1 : hover === s.part.id ? 2 : 0;
        return Math.abs((emphasis.current.get(s.part.id) ?? target) - target) < 0.01;
      });
      // Still: drawn once more only when something changes (reduced motion, nothing moving).
      if (!reduce || t < 1 || !settled) frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [width, cols, dots, hover, segs, reduce]);

  /** The block under the pointer. */
  const pick = (clientX: number) => {
    const el = canvas.current;
    if (!el) return null;
    const col = Math.floor((clientX - el.getBoundingClientRect().left - Math.floor((width - cols * PITCH) / 2)) / PITCH);
    return segs.find((s) => col >= s.from && col < s.to)?.part.id ?? null;
  };

  return (
    // The canvas is out of the flow: its pixel size mustn't widen what it sits in (a scroll area's
    // table, say), only follow it.
    <div ref={wrap} className={cn("relative", className)} style={{ height: BAR_H }}>
      <canvas
        ref={canvas}
        role="img"
        aria-label={
          context
            ? `Context window: ${tokens(context.used)} of ${tokens(context.total)} tokens used. ${context.parts.map((p) => `${p.label} ${tokens(p.tokens)}`).join(", ")}.`
            : "Context window: not read yet"
        }
        className="absolute inset-0 block size-full"
        onMouseMove={(e) => onHover(pick(e.clientX))}
        onMouseLeave={() => onHover(null)}
      />
    </div>
  );
}
