/** The parts the front-on empty-state drawings are made of, in the isometric kit's tones. Units are each drawing's own; y runs down. */
export type Point = [number, number];
export type Tone = "hi" | "mid" | "lo" | "faint" | "lit";
export type Shade = 0 | 1 | 2 | 3 | "top";

export const DEG = Math.PI / 180;
export const n = (v: number) => +v.toFixed(2);

export const line = (d: string, tone: Tone = "faint") => `<path class="iso-line" data-tone="${tone}" d="${d}"/>`;
export const dots = (points: Point[], r: number, tone: Tone = "mid") =>
  `<g class="iso-dots" data-tone="${tone}">${points.map(([x, y]) => `<circle cx="${n(x)}" cy="${n(y)}" r="${r}"/>`).join("")}</g>`;
export const text = (x: number, y: number, s: string | number, size: number, tone: Tone) =>
  `<text x="${n(x)}" y="${n(y)}" font-size="${size}" font-weight="600" text-anchor="middle" fill="var(--anatomy-${tone})">${s}</text>`;
/** A face alone, with no outline. */
export const face = (d: string, shade: Shade) => (shade === "top" ? `<path class="iso-top" d="${d}"/>` : `<path class="iso-shade" data-shade="${shade}" d="${d}"/>`);

/** A part with a face, an outline and whatever is drawn on it. `shade` 0 is the darkest, "top" the lightest. */
export function solid(d: string, { shade = 3, tone = "mid", lit = false, inner = "" }: { shade?: Shade; tone?: Tone; lit?: boolean; inner?: string } = {}) {
  return `<g class="iso-solid"${lit ? " data-lit" : ""}><path class="iso-fill" d="${d}"/>${face(d, shade)}${inner}<path class="iso-line iso-edge" data-tone="${tone}" d="${d}"/></g>`;
}

export function box(x: number, y: number, w: number, h: number, r: number) {
  return `M${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${y + h - r}Q${x + w} ${y + h} ${x + w - r} ${y + h}H${x + r}Q${x} ${y + h} ${x} ${y + h - r}V${y + r}Q${x} ${y} ${x + r} ${y}Z`;
}
export const ring = (x: number, y: number, r: number) => `M${n(x - r)} ${n(y)}A${n(r)} ${n(r)} 0 1 1 ${n(x + r)} ${n(y)}A${n(r)} ${n(r)} 0 1 1 ${n(x - r)} ${n(y)}Z`;

export const ease = (t: number) => {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
};
