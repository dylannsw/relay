// The media card's picture and the two colours of its glow, as the user's Zen theme has them
// (zia-media-findbar.uc.js): the picture's left and right halves, averaged and made more vivid.

import { api } from "@/api";

export type Glow = [string, string];
export interface Art { src: string; glow: Glow | null }

/** The tile is 38px: enough for a screen at 250%. */
const SIZE = 96;
const VIVID = 1.6;
const KEEP = 40;

/** A YouTube video's own thumbnail, for a page that gives its player no artwork. */
export function youTubeThumbnail(address: string): string | null {
  let url: URL;
  try { url = new URL(address); } catch { return null; }
  if (!/^(www\.|m\.)?youtube\.com$/.test(url.host)) return null;
  const id = url.searchParams.get("v") ?? url.pathname.match(/^\/(?:shorts|live)\/([\w-]+)/)?.[1] ?? "";
  return /^[\w-]+$/.test(id) ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : null;
}

/** The two colours of RGBA pixels `size` wide; null for a picture with nothing solid in it. */
export function glowOf(data: ArrayLike<number>, size: number): Glow | null {
  const halves = [[0, 0, 0, 0], [0, 0, 0, 0]];
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const half = halves[(i / 4) % size < size / 2 ? 0 : 1];
    for (let c = 0; c < 3; c++) half[c] += data[i + c];
    half[3]++;
  }
  const [a, b] = halves.map(([r, g, b, n]) => {
    if (!n) return null;
    const grey = (r + g + b) / 3 / n;
    return `rgb(${[r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, grey + (v / n - grey) * VIVID)))).join(" ")})`;
  });
  return a || b ? [(a ?? b)!, (b ?? a)!] : null;
}

/** Draws a picture (a data URL) over a square, cropped to fill it, and reads its glow. */
async function square(src: string): Promise<Art> {
  const image = new Image();
  image.src = src;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = "high";
  const scale = SIZE / Math.min(image.naturalWidth, image.naturalHeight);
  const [w, h] = [image.naturalWidth * scale, image.naturalHeight * scale];
  ctx.drawImage(image, (SIZE - w) / 2, (SIZE - h) / 2, w, h);
  return { src: canvas.toDataURL("image/webp", 0.9), glow: glowOf(ctx.getImageData(0, 0, SIZE, SIZE).data, SIZE) };
}

const cache = new Map<string, Promise<Art | null>>();
function kept(key: string, load: () => Promise<Art>) {
  let art = cache.get(key);
  if (!art) {
    if (cache.size >= KEEP) cache.delete(cache.keys().next().value!);
    // One that fails (no connection) is asked for again next time.
    art = load().catch(() => { cache.delete(key); return null; });
    cache.set(key, art);
  }
  return art;
}

/** The artwork at a web address. Relay's backend fetches it: only from the public internet, and made small. */
export const loadArtwork = (url: string) => kept(url, async () => square(await api.browser.preview(url)));

/** A tab's icon, for its colours. */
export const loadIcon = (icon: string) => kept(icon, () => square(icon));
