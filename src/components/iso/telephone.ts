/**
 * The telephone drawn on the Chats page while no chat is open: a rotary desk phone seen from the front,
 * its handset resting on the cradle. Drawn flat, in the isometric kit's tones, so it sits with the other
 * empty states. Units are the drawing's own; y runs down. Only the handset, its cord and the sound lines
 * move (telephone-art.tsx).
 */
import { standingView } from "./frame";

type Point = [number, number];
type Tone = "hi" | "mid" | "lo" | "faint" | "lit";

const CX = 150;
/** The top of the handset and the bottom of the feet. */
const TOP = 42;
const BOTTOM = 207;
export const VIEW = standingView(TOP, BOTTOM, CX);

const DEG = Math.PI / 180;
const n = (v: number) => +v.toFixed(2);

const line = (d: string, tone: Tone = "faint") => `<path class="iso-line" data-tone="${tone}" d="${d}"/>`;
const dots = (points: Point[], r: number, tone: Tone = "mid") =>
  `<g class="iso-dots" data-tone="${tone}">${points.map(([x, y]) => `<circle cx="${n(x)}" cy="${n(y)}" r="${r}"/>`).join("")}</g>`;
const text = (x: number, y: number, s: string | number, size: number, tone: Tone) =>
  `<text x="${n(x)}" y="${n(y)}" font-size="${size}" font-weight="600" text-anchor="middle" fill="var(--anatomy-${tone})">${s}</text>`;

/** A part with a face, an outline and whatever is drawn on it. `shade` 0 is the darkest, "top" the lightest. */
function solid(d: string, { shade = 3, tone = "mid", lit = false, inner = "" }: { shade?: 0 | 1 | 2 | 3 | "top"; tone?: Tone; lit?: boolean; inner?: string } = {}) {
  const face = shade === "top" ? `<path class="iso-top" d="${d}"/>` : `<path class="iso-shade" data-shade="${shade}" d="${d}"/>`;
  return `<g class="iso-solid"${lit ? " data-lit" : ""}><path class="iso-fill" d="${d}"/>${face}${inner}<path class="iso-line iso-edge" data-tone="${tone}" d="${d}"/></g>`;
}

function box(x: number, y: number, w: number, h: number, r: number) {
  return `M${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${y + h - r}Q${x + w} ${y + h} ${x + w - r} ${y + h}H${x + r}Q${x} ${y + h} ${x} ${y + h - r}V${y + r}Q${x} ${y} ${x + r} ${y}Z`;
}
const ring = (x: number, y: number, r: number) => `M${n(x - r)} ${n(y)}A${n(r)} ${n(r)} 0 1 1 ${n(x + r)} ${n(y)}A${n(r)} ${n(r)} 0 1 1 ${n(x - r)} ${n(y)}Z`;

/** Bands of lighter tone narrowing towards the middle, for a face that curves away at both sides. */
const curved = (d: string) =>
  ([[0.93, 1], [0.8, 2], [0.62, 3], [0.36, "top"]] as const)
    .map(([k, s]) => `<path class="${s === "top" ? "iso-top" : "iso-shade"}" data-shade="${s}" transform="translate(${CX} 0) scale(${k} 1) translate(${-CX} 0)" d="${d}"/>`)
    .join("");

/* The dial. Holes run anticlockwise from 1, at the upper right, to 0, just past the finger stop. */
const DIAL = { x: CX, y: 146, r: 34 };
const STOP = -25;
const onDial = (deg: number, r: number): Point => [DIAL.x + DIAL.r * r * Math.cos(deg * DEG), DIAL.y - DIAL.r * r * Math.sin(deg * DEG)];

function dial() {
  const { x, y, r } = DIAL;
  const holes = Array.from({ length: 10 }, (_, i) => onDial(62 + i * 26.5, 0.7));
  const rims = holes.map(([hx, hy]) => ring(hx, hy, r * 0.135)).join("");
  const stop = ([[STOP + 4, 1.13], [STOP + 5, 0.6], [STOP - 5, 0.6], [STOP - 4, 1.13]] as const).map(([a, k]) => onDial(a, k).map(n).join(" ")).join("L");
  return [
    solid(ring(x, y, r * 1.13), { shade: 1 }),
    line(ring(x, y, r * 1.07)),
    solid(ring(x, y, r), { shade: "top", tone: "hi" }),
    `<path class="fc-cavity" data-depth="1" d="${rims}"/>`,
    line(rims, "mid"),
    holes.map(([hx, hy], i) => text(hx, hy + r * 0.075, (i + 1) % 10, 7.1, "hi")).join(""),
    line(ring(x, y, r * 0.95)),
    solid(ring(x, y, r * 0.41), { shade: 2 }),
    line(ring(x, y, r * 0.34)),
    dots([90, 210, 330].map((a) => onDial(a, 0.375)), 0.6),
    text(x, y + r * 0.055, "CHATS", 5.3, "mid"),
    solid(`M${stop}Z`, { tone: "hi" }),
  ].join("");
}

const BODY = "M113 95C110 124 88 150 74 184Q70 197 83 197H217Q230 197 226 184C212 150 190 124 187 95Q186 88 178 88H122Q114 88 113 95Z";
const BODY_GROOVE = "M118 97C115 126 94 152 80.5 185Q78.6 190.6 84 190.6H216Q221.4 190.6 219.5 185C206 152 185 126 182 97Q181.4 93.4 177 93.4H123Q118.6 93.4 118 97Z";

/** One arm of the cradle, on the left (-1) or right (1). */
function arm(side: -1 | 1) {
  const x = (v: number) => CX + side * v;
  return solid(`M${x(34)} 91V72Q${x(34)} 66 ${x(30)} 66H${x(25)}Q${x(22)} 66 ${x(22)} 70V91Z`, { shade: 2 }) + line(`M${x(28)} 66V88`);
}

/** Behind the cord: the shadow, the feet and the buttons the handset holds down. */
const behind = [
  `<ellipse class="iso-halo" cx="${CX}" cy="206" rx="86" ry="7"/>`,
  solid(box(90, 200, 18, 7, 2), { shade: 0 }),
  solid(box(192, 200, 18, 7, 2), { shade: 0 }),
  solid(box(132.5, 83, 7, 8, 1.6)),
  solid(box(160.5, 83, 7, 8, 1.6)),
].join("");

const body = [
  arm(-1),
  arm(1),
  solid(BODY, { shade: 0, tone: "hi", inner: curved(BODY) }),
  line(BODY_GROOVE),
  solid(box(71, 196, 158, 6, 3), { shade: 1 }),
  dots([[86, 184], [214, 184]], 0.9),
  dial(),
].join("");

const HANDSET =
  "M65 78Q63.4 86 70 86H103Q109.6 86 108 79L106 71C111 63.5 120 61 131 61H169C180 61 189 63.5 194 71L192 79Q190.4 86 197 86H230Q236.6 86 235 78L230.5 59C226 44.5 210 42 192 42H108C90 42 74 44.5 69.5 59Z";
/** The ribs round the two caps. */
const ribs = Array.from({ length: 9 }, (_, i) => `M${70 + i * 4.2} 74.6V79.4M${196.4 + i * 4.2} 74.6V79.4`).join("");

const handset = [
  solid(HANDSET, {
    shade: 2,
    tone: "lit",
    lit: true,
    inner: `<path class="iso-top" d="M73 58C78 47.5 92 45 108 45H192C208 45 222 47.5 227 58C220 51.5 207 50.5 192 50.5H108C93 50.5 80 51.5 73 58Z"/>`,
  }),
  line(ribs),
  line("M65.8 74.6H106.9M193.1 74.6H234.2", "mid"),
  line("M64.7 79.4H108M192 79.4H235.3"),
  line("M112 56.4H188"),
  dots([[112, 56.4], [188, 56.4]], 0.7),
  solid(box(74, 86, 9, 4, 1.4), { shade: 1, tone: "hi" }),
].join("");

/** Three arcs beside each end of the handset. */
const sound = ([[64, -1], [236, 1]] as const)
  .flatMap(([x, side]) =>
    [9, 14.5, 20].map((r, i) => {
      const a = (34 - i * 3) * DEG;
      const ax = n(x + side * Math.cos(a) * r);
      return line(`M${ax} ${n(62 - Math.sin(a) * r)}A${r} ${r} 0 0 ${side > 0 ? 1 : 0} ${ax} ${n(62 + Math.sin(a) * r)}`, i ? "mid" : "hi");
    }),
  )
  .join("");

/** What the handset turns about, and where the cord leaves it. */
const PIVOT: Point = [CX, 62];
const PLUG: Point = [78.5, 89.4];

/** The handset's place, raised by `lift` and turned anticlockwise by `tilt` degrees. */
export const handsetAt = (tilt: number, lift: number) => `translate(0 ${n(-lift)}) rotate(${(-tilt).toFixed(3)} ${PIVOT[0]} ${PIVOT[1]})`;

/** The coiled cord, from the handset wherever it is to the back of the base. */
export function cordAt(tilt: number, lift: number): string {
  const a = tilt * DEG;
  const dx = PLUG[0] - PIVOT[0];
  const dy = PLUG[1] - PIVOT[1];
  const from: Point = [PIVOT[0] + dx * Math.cos(a) + dy * Math.sin(a), PIVOT[1] - dx * Math.sin(a) + dy * Math.cos(a) - lift];
  const curve: [Point, Point, Point, Point] = [from, [from[0] - 6, from[1] + 34], [38, 214], [80, 191]];
  const STEPS = 320;
  const LOOPS = 25;
  const points: string[] = [];
  for (let i = 0; i <= STEPS; i++) {
    const t = i / STEPS;
    const u = 1 - t;
    const along = (k: 0 | 1) => u ** 3 * curve[0][k] + 3 * u * u * t * curve[1][k] + 3 * u * t * t * curve[2][k] + t ** 3 * curve[3][k];
    const slope = (k: 0 | 1) => u * u * (curve[1][k] - curve[0][k]) + 2 * u * t * (curve[2][k] - curve[1][k]) + t * t * (curve[3][k] - curve[2][k]);
    const length = Math.hypot(slope(0), slope(1)) || 1;
    const tx = slope(0) / length;
    const ty = slope(1) / length;
    // The loops grow out of a straight end and shrink back into one.
    const r = 3 * Math.min(1, t / 0.05, u / 0.05);
    const turn = t * LOOPS * 2 * Math.PI;
    points.push(`${n(along(0) - ty * r * Math.sin(turn) + tx * r * 0.75 * Math.cos(turn))} ${n(along(1) + tx * r * Math.sin(turn) + ty * r * 0.75 * Math.cos(turn))}`);
  }
  return `M${points.join("L")}`;
}

/** The whole phone at rest. The moving parts are marked for telephone-art.tsx to find. */
export const PHONE = `${behind}<path data-cord class="iso-line" data-tone="hi" d="${cordAt(0, 0)}"/>${body}<g data-handset>${handset}</g><g data-sound opacity="0">${sound}</g>`;
