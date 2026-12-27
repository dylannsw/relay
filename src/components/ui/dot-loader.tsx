import { useDensity } from "@/lib/density"
import { cn } from "@/lib/utils"

/** Four dots each way, less the corners. */
const GRID = 4
/**
 * A dot's width, and the most the grid fills, in CSS pixels. The dots are the same size everywhere: a bigger or
 * smaller loader takes more or fewer dots, never scaled ones.
 */
const DOT = 2.5
const FILL = 15.3
/** Frames a second. */
const FPS = 30
/** How bright a dot is at rest, against 1 when fully lit. */
const REST = 0.25
/**
 * In dark mode, how strong the glow round a fully lit dot is, and how far it reaches from the dot's middle, in CSS
 * pixels, fading evenly. The shape is measured from Linear's loader, a little stronger; neighbouring glows add up.
 */
const GLOW = 0.1
const REACH = 6.25

/** How far `t` is from `at`, in a loop that runs from 0 to 1. */
const apart = (t: number, at: number) => Math.abs(((((t - at + 0.5) % 1) + 1) % 1) - 0.5)
const ease = (v: number) => (1 - Math.cos(Math.PI * Math.min(1, Math.max(0, v)))) / 2
/** Lights up and fades again, brightest at `at`, over `reach` either side. */
const flash = (t: number, at: number, reach: number) => ease(1 - apart(t, at) / reach)
/** Stays lit between two moments, fading over `fade` at each end. */
const hold = (t: number, from: number, to: number, fade: number) =>
  ease(1 - (apart(t, (from + to) / 2) - (to - from) / 2) / fade)

/** Whether a dot is one of the four in the middle. */
const inner = (x: number, y: number) => Math.max(Math.abs(x), Math.abs(y)) < 1

/** Where the sweep's light comes from: above, to the left and in front. */
const LIGHT = [-0.45, -0.55, 0.7] as const

/**
 * Each pattern: how long one loop takes, and how lit (0 to 1) the dot `x`, `y` steps from the centre is at `t`,
 * the point in the loop from 0 to 1. With an even grid, `x` and `y` are -1.5, -0.5, 0.5 or 1.5.
 */
const PATTERNS = {
  /** The grid as a ball's face: bands of light turn round it, dimmer on its shaded side. */
  sweep: {
    seconds: 1.2,
    light: (x, y, t) => {
      const [nx, ny] = [x / (GRID / 2), y / (GRID / 2)]
      const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny))
      const lit = Math.min(1, Math.max(0.25, 0.25 + 1.35 * (nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2])))
      const turn = (Math.atan2(nx, nz) / (2 * Math.PI)) * 3.4 - y * 0.04
      return lit * ((1 + Math.cos(2 * Math.PI * (turn - t))) / 2) ** 3.7
    },
  },
  /** A wide, soft band crossing corner to corner. */
  drift: { seconds: 2.8, light: (x, y, t) => flash(t, 0.22 + ((x + y + 2) / 4) * 0.52, 0.26) },
  /** Every other dot, then the ones between them. */
  lattice: { seconds: 2.1, light: (x, y, t) => flash(t, (x + y) % 2 ? 0.25 : 0.75, 0.34) },
  /** Opens from the middle, stays open, then empties from the middle. */
  "flower-bloom": { seconds: 2.6, light: (x, y, t) => (inner(x, y) ? hold(t, 0.2, 0.62, 0.14) : hold(t, 0.38, 0.8, 0.14)) },
  /** One column at a time, left to right. */
  "token-stream": { seconds: 1.75, light: (x, _, t) => flash(t, 0.12 + (x + 1.5) * 0.25, 0.19) },
  /** The edge, closing in to the middle. */
  embedding: { seconds: 2.1, light: (x, y, t) => flash(t, inner(x, y) ? 0.66 : 0.34, 0.26) },
  /** A pair drops down the left, then down the right. */
  "tool-calling": { seconds: 2.4, light: (x, y, t) => flash(t, (x < 0 ? 0.1 : 0.6) + (y + 1.5) * 0.1, 0.12) },
  /** The left side, the right side, then the middle. */
  "mcp-handshake": { seconds: 2.1, light: (x, _, t) => flash(t, x < -1 ? 0.16 : x > 1 ? 0.44 : 0.74, 0.17) },
  /** A line scans down, then the thing it found lights up in the middle. */
  "vision-analyze": {
    seconds: 2.4,
    light: (x, y, t) => Math.max(flash(t, 0.12 + (y + 1.5) * 0.15, 0.12), inner(x, y) ? hold(t, 0.76, 0.86, 0.08) : 0),
  },
} satisfies Record<string, { seconds: number; light: (x: number, y: number, t: number) => number }>

export type DotPattern = keyof typeof PATTERNS

type Strip = { plain: string; glowing: string; size: number; frames: number }
const strips = new Map<string, Strip>()

/**
 * Every frame side by side in one picture, used as a mask so the dots take the text colour. Dots, gaps and
 * frames are whole screen pixels, so a dot is equally sharp in each frame at any display scale. The glow is
 * drawn into the picture too, so it costs nothing while the loader runs.
 */
function strip(pattern: DotPattern, density: number) {
  const key = `${pattern}@${density}`
  const made = strips.get(key)
  if (made) return made
  const { seconds, light } = PATTERNS[pattern]
  const frames = Math.round(seconds * FPS)
  const dot = Math.max(1, Math.round(DOT * density))
  const pitch = Math.max(dot + 1, Math.floor((FILL * density - dot) / (GRID - 1)))
  // Room all round for the glow, so none of it is cut off or shows in the next frame.
  const room = Math.ceil(REACH * density - dot / 2) + 1
  const size = pitch * (GRID - 1) + dot + room * 2
  const middle = (GRID - 1) / 2
  let dots = ""
  let glows = ""
  for (let frame = 0; frame < frames; frame++) {
    for (let row = 0; row < GRID; row++) {
      for (let col = 0; col < GRID; col++) {
        // No corners, so the grid reads as round.
        if (row % (GRID - 1) === 0 && col % (GRID - 1) === 0) continue
        const bright = REST + (1 - REST) * light(col - middle, row - middle, frame / frames)
        const at = `cx="${frame * size + room + col * pitch + dot / 2}" cy="${room + row * pitch + dot / 2}"`
        dots += `<circle ${at} r="${dot / 2}" opacity="${bright.toFixed(2)}"/>`
        glows += `<circle ${at} r="${REACH * density}" fill="url(#g)" opacity="${(GLOW * bright).toFixed(3)}"/>`
      }
    }
  }
  const picture = (body: string) => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size * frames}" height="${size}">${body}</svg>`
    return `url("${URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }))}")`
  }
  const next = {
    plain: picture(dots),
    glowing: picture(`<defs><radialGradient id="g"><stop/><stop offset="1" stop-opacity="0"/></radialGradient></defs>${glows}${dots}`),
    size: size / density,
    frames,
  }
  strips.set(key, next)
  return next
}

/**
 * A round grid of dots with light moving through it, in the text colour: a browser tab loading, and what Claude is
 * doing on the Code page, each activity with its own `pattern`. Anything else that waits uses Spinner. The dots glow
 * in dark mode only: round dark dots on a light page a glow reads as a smudge. Decorative: the words beside it say
 * what's going on. Only a transform moves, so it keeps going while the page is busy.
 */
function DotLoader({ className, pattern = "sweep" }: { className?: string; pattern?: DotPattern }) {
  const { plain, glowing, size, frames } = strip(pattern, useDensity())
  return (
    <span data-slot="dot-loader" aria-hidden className={cn("inline-flex size-4 shrink-0 items-center justify-center", className)}>
      <span className="pointer-events-none block shrink-0 overflow-hidden" style={{ width: size, height: size }}>
        <span className="block h-full bg-current [--frames:var(--plain)] motion-reduce:animate-none! dark:[--frames:var(--glowing)]" style={{
          "--plain": plain,
          "--glowing": glowing,
          width: size * frames,
          mask: "var(--frames) 0 0 / 100% 100% no-repeat",
          animation: `dot-loader ${PATTERNS[pattern].seconds}s steps(${frames}) infinite`,
        } as React.CSSProperties} />
      </span>
    </span>
  )
}

export { DotLoader }
