/**
 * The desk globe drawn on the new tab page: it turns steadily for as long as it's on screen.
 * Seen from the front and a little above. The sphere is worked out afresh as it turns; the stand never moves.
 */
import type { Cycle } from "./cycle-art";
import { DEG, box, dots, face, line, n, ring, solid, type Point } from "./flat";
import { standingView } from "./frame";
import { LAND } from "./land";

const CX = 150;
const CY = 107;
const R = 52;
/** How far the axis leans, as the Earth's does, and how far above it we look from. */
const LEAN = 23.4 * DEG;
const ABOVE = 11 * DEG;
/** The longitude facing us at rest. */
const FACING = 18;
/** Coastlines are split into steps of at most this many degrees, so that they bend with the sphere. */
const STEP = 5;

const [cosL, sinL, cosA, sinA] = [Math.cos(LEAN), Math.sin(LEAN), Math.cos(ABOVE), Math.sin(ABOVE)];

/** A place as it's seen: across, down, and towards us, in radii. */
function seen(lon: number, lat: number, turn: number): [number, number, number] {
  const a = (lon - FACING + turn) * DEG;
  const c = Math.cos(lat * DEG);
  const x = c * Math.sin(a);
  const z = c * Math.cos(a);
  const y = Math.sin(lat * DEG);
  const up = y * cosA - z * sinA;
  return [x * cosL + up * sinL, x * sinL - up * cosL, y * sinA + z * cosA];
}
const spot = (x: number, y: number) => `${(CX + x * R).toFixed(1)} ${(CY + y * R).toFixed(1)}`;

function split(points: Point[], closed: boolean): Point[] {
  return points.flatMap((a, i) => {
    const b = points[i + 1] ?? (closed ? points[0]! : undefined);
    if (!b) return [a];
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])) / STEP));
    return Array.from({ length: steps }, (_, k): Point => [a[0] + ((b[0] - a[0]) * k) / steps, a[1] + ((b[1] - a[1]) * k) / steps]);
  });
}
const COASTS = LAND.map((shape) => split(shape, true));
const GRID = [
  ...[-60, -30, 0, 30, 60].map((lat) => split([[-180, lat], [180, lat]], false)),
  ...Array.from({ length: 12 }, (_, i) => split([[i * 30, -90], [i * 30, 90]], false)),
];

/** The near side's part of some lines. */
function lines(all: Point[][], turn: number, closed: boolean): string {
  let d = "";
  for (const points of all) {
    let drawing = false;
    for (let i = 0; i < points.length + (closed ? 1 : 0); i++) {
      const [lon, lat] = points[i % points.length]!;
      const [x, y, z] = seen(lon, lat, turn);
      if (z > 0) d += `${drawing ? "L" : "M"}${spot(x, y)}`;
      drawing = z > 0;
    }
  }
  return d;
}

/** The near side's land. Whatever of a shape is round the back follows the edge of the sphere. */
function land(turn: number): string {
  let d = "";
  for (const points of COASTS) {
    const at = points.map(([lon, lat]) => seen(lon, lat, turn));
    if (!at.some(([, , z]) => z > 0)) continue;
    let edge: number | undefined;
    let start = true;
    for (const [x, y, z] of [...at, at[0]!]) {
      if (z > 0) {
        d += `${start ? "M" : "L"}${spot(x, y)}`;
        edge = undefined;
      } else {
        const a = Math.atan2(y, x);
        const swept = edge === undefined ? 0 : Math.atan2(Math.sin(a - edge), Math.cos(a - edge));
        const steps = Math.max(1, Math.ceil(Math.abs(swept) / 0.12));
        for (let k = 1; k <= steps; k++) {
          const b = edge === undefined ? a : edge + (swept * k) / steps;
          d += `${start ? "M" : "L"}${spot(Math.cos(b), Math.sin(b))}`;
          start = false;
        }
        edge = a;
      }
      start = false;
    }
    d += "Z";
  }
  return d;
}

/** Part of a circle round the globe, from one bearing to another (degrees, anticlockwise from the right). */
const polar = (deg: number, r: number): Point => [CX + Math.cos(deg * DEG) * r, CY - Math.sin(deg * DEG) * r];
const pt = (deg: number, r: number) => polar(deg, r).map(n).join(" ");
const NORTH = 90 - 23.4;
const SOUTH = NORTH - 180;
/** The brass arm runs from pole to pole, round the right. */
const [IN, OUT] = [55.5, 61.5];
const ARM = `M${pt(NORTH + 3.5, IN)}A${IN} ${IN} 0 1 1 ${pt(SOUTH - 3.5, IN)}L${pt(SOUTH - 3.5, OUT)}A${OUT} ${OUT} 0 1 0 ${pt(NORTH + 3.5, OUT)}Z`;
const scale = Array.from({ length: 35 }, (_, i) => NORTH - 5 - i * 5)
  .map((a, i) => `M${pt(a, IN)}L${pt(a, i % 2 ? IN + 3.4 : IN + 1.8)}`)
  .join("");

/** The pin at a pole, through the arm and into the sphere, with its knurled nut. */
function pin(deg: number) {
  const place = `translate(${polar(deg, 0).map(n).join(" ")}) rotate(${n(90 - deg)})`;
  return `<g transform="${place}">${[
    solid(box(-1.4, -56.5, 2.8, 5.5, 0.6), { shade: 1 }),
    solid(box(-3.6, -65.6, 7.2, 4.1, 1.2), { shade: 3, tone: "hi" }),
    line("M-1.8 -65V-62.1M0 -65V-62.1M1.8 -65V-62.1", "lo"),
  ].join("")}</g>`;
}

/** A turned part, from its right-hand outline downwards. */
const turned = (d: string, shade: 0 | 1 | 2 | 3, tone: "hi" | "mid" = "mid") =>
  solid(d, {
    shade,
    tone,
    inner: ([[0.78, 2], [0.5, 3], [0.24, "top"]] as const).map(([k, s]) => `<g transform="translate(${CX - 2} 0) scale(${k} 1) translate(${-CX} 0)">${face(d, s)}</g>`).join(""),
  });

const STEM = "M145.5 168H154.5V171.5Q154.5 173 156.5 174.5C161 178 159 184 154.8 186.5Q154 187.4 155.5 189.5H144.5Q146 187.4 145.2 186.5C141 184 139 178 143.5 174.5Q145.5 173 145.5 171.5Z";
const FOOT = "M141 189.5H159C163 193.5 178 193 184 197.5Q186 199 186 201H114Q114 199 116 197.5C122 193 137 193.5 141 189.5Z";

const stand = [
  `<ellipse class="iso-halo" cx="${CX}" cy="206" rx="50" ry="5"/>`,
  solid(box(120, 203.6, 10, 3, 1), { shade: 0 }),
  solid(box(170, 203.6, 10, 3, 1), { shade: 0 }),
  turned(FOOT, 0, "hi"),
  turned(box(111, 200.6, 78, 4.4, 2), 0),
  line("M117.5 198H182.5M133 193.6H167"),
  turned(STEM, 0),
  line("M144 175H156M145.4 186.7H154.6", "lo"),
].join("");

/** The sphere's shading: rounds of lighter tone towards the light, up and to the left. */
const shading = ([[0.93, 1], [0.8, 2], [0.62, 3], [0.38, "top"]] as const).map(([k, s]) => face(ring(CX - (1 - k) * 20, CY - (1 - k) * 24, R * k), s)).join("");

const arm = [
  solid(ARM, { shade: 3, tone: "hi" }),
  line(scale, "mid"),
  line(`M${pt(NORTH - 3.5, OUT - 1.3)}A${OUT - 1.3} ${OUT - 1.3} 0 0 1 ${pt(SOUTH + 3.5, OUT - 1.3)}`),
  pin(NORTH),
  pin(SOUTH),
  // The clamp that holds the arm to the stem.
  solid(box(143.5, 161, 13, 8.6, 1.8), { shade: 2, tone: "hi" }),
  dots([[147, 165.3], [153, 165.3]], 0.8, "hi"),
].join("");

const drawn = (turn: number) => ({ land: land(turn), coast: lines(COASTS, turn, true), grid: lines(GRID, turn, false) });
const rest = drawn(0);

const art = [
  stand,
  `<g class="iso-solid" data-lit><path class="iso-fill" d="${ring(CX, CY, R)}"/>${face(ring(CX, CY, R), 0)}</g>${shading}`,
  `<path data-grid class="iso-line" data-tone="faint" d="${rest.grid}"/>`,
  `<path data-land fill="color-mix(in oklab, var(--foreground) 15%, var(--background))" d="${rest.land}"/>`,
  `<path data-coast class="iso-line" data-tone="hi" d="${rest.coast}"/>`,
  line(ring(CX, CY, R), "lit"),
  arm,
].join("");

/** One turn (ms). */
const RUN = 20_000;

export const GLOBE: Cycle = {
  view: standingView(CY - 65.6 * Math.cos(LEAN) - 1.5, 206.6, CX),
  art,
  label: "A desk globe turning on its stand",
  first: 0,
  run: RUN,
  quiet: 0,
  still: 0,
  parts: (svg) => {
    const [land, coast, grid] = ["land", "coast", "grid"].map((name) => svg.querySelector(`[data-${name}]`)!);
    return (t) => {
      const now = drawn((360 * t) / RUN);
      land!.setAttribute("d", now.land);
      coast!.setAttribute("d", now.coast);
      grid!.setAttribute("d", now.grid);
    };
  },
};
