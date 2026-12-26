// Draws the dotted pictures on the Settings cards (src/components/picture-card.tsx): dots on a clear
// background, one picture for each theme. Needs ffmpeg.
//
//   node scripts/dotted-picture.mjs photo.png src/assets/chats/phone
//
// writes phone-dark.webp and phone-light.webp. The image is cropped around its middle to fit, and anything
// see-through in it becomes the quiet dots of the background, so cut the subject out first if it should stand
// clear. Strong shapes work best: there are only 93 by 58 dots.
//
// The dots are grey unless you add --color. For a dark image, --gamma below 1 brings up its shadows. The
// browser's desk used --color --gamma 0.45, on the part 928 by 579 starting 355 down its 928 by 1232 picture.
//
// In place of an image it also takes a .txt with the dots themselves, to touch up by hand. The old computer
// saying hello is one, as its word is too fine to come out of a photo:
//
//   node scripts/dotted-picture.mjs scripts/telegram-computer.txt src/assets/telegram/mac
//
// Each row is a line, each dot a brightness from 0000 to 9999, or .... for background.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";

const COLS = 93, ROWS = 58;
/** Pixels to a dot: 4 on the card, saved at twice that. */
const N = 8;
const W = COLS * N, H = ROWS * N;

const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (t) => Math.min(1, Math.max(0, t));

function ffmpeg(args, input) {
  const { status, stdout, stderr, error } = spawnSync("ffmpeg", ["-v", "error", ...args], { input, maxBuffer: 1 << 28 });
  if (error) throw new Error(`Couldn't run ffmpeg: ${error.message}`);
  if (status !== 0) throw new Error(String(stderr));
  return stdout;
}

/** Each dot's brightness from 0 to 1, or null for background. */
function fromImage(file) {
  const px = ffmpeg(["-i", file, "-frames:v", "1", "-vf", `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`, "-f", "rawvideo", "-pix_fmt", "rgba", "-"]);
  const cells = [];
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    let seen = 0, light = 0;
    const rgb = [0, 0, 0];
    for (let y = r * N; y < (r + 1) * N; y++) for (let x = c * N; x < (c + 1) * N; x++) {
      const i = (y * W + x) * 4, a = px[i + 3] / 255;
      seen += a;
      for (let k = 0; k < 3; k++) rgb[k] += a * px[i + k];
      light += (a * (0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2])) / 255;
    }
    cells.push(seen / (N * N) < 0.5 ? null : { light: light / seen, rgb: rgb.map((v) => v / seen) });
  }
  // Spread over the whole range, but for the few darkest and brightest dots, so a flat photo still has shape.
  const sorted = cells.filter(Boolean).map((cell) => cell.light).sort((a, b) => a - b);
  if (!sorted.length) throw new Error("There's nothing to draw: the image is see-through.");
  const at = (p) => sorted[Math.round((sorted.length - 1) * p)];
  const low = at(0.02), range = at(0.98) - low || 1;
  return cells.map((cell) => cell && { light: clamp((cell.light - low) / range) ** gamma, rgb: cell.rgb });
}

function fromText(file) {
  const cells = readFileSync(file, "utf8").trim().split(/\r?\n/).flatMap((row) => row.match(/.{4}/g) ?? []);
  if (cells.length !== COLS * ROWS) throw new Error(`${file} should have ${ROWS} rows of ${COLS} dots.`);
  return cells.map((cell) => cell === "...." ? null : { light: Number(cell) / 9999 });
}

/** A dot's radius, opacity and grey, and how much it lights the gaps around it. */
function dot(light, dark) {
  if (dark) {
    if (light === null) return { radius: 2.6, alpha: 0.36, grey: 236, glow: 0.04 };
    return { radius: lerp(1.3, 3.2, light), alpha: lerp(0.34, 1, light), grey: lerp(78, 246, light), glow: 0.23 * light * light };
  }
  if (light === null) return { radius: 1.7, alpha: 0.8, grey: 209, glow: 0 };
  // On white the dark parts are the ink.
  const ink = 1 - light;
  // In colour, softer than black and never so pale that the colour is lost.
  if (color) return { radius: lerp(1.9, 2.9, ink), alpha: lerp(0.84, 1, ink), grey: lerp(172, 64, ink), glow: 0 };
  return { radius: lerp(1.9, 3.2, ink), alpha: lerp(0.84, 1, ink), grey: lerp(196, 20, ink), glow: 0 };
}

/** The colour at the brightness its grey dot would have. Near black there's no colour to speak of, only noise. */
function tint(rgb, grey) {
  const light = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  const strength = clamp((light - 6) / 24);
  return rgb.map((v) => lerp(grey, (v * grey) / Math.max(1, light), strength));
}

function draw(cells, dark) {
  const dots = cells.map((cell) => {
    const d = dot(cell ? cell.light : null, dark);
    return { ...d, rgb: color && cell?.rgb ? tint(cell.rgb, d.grey) : [d.grey, d.grey + 2, d.grey + 4] };
  });
  const near = (r, c) => dots[Math.min(ROWS - 1, Math.max(0, r)) * COLS + Math.min(COLS - 1, Math.max(0, c))].glow;
  const glow = (x, y) => {
    const u = x / N - 0.5, v = y / N - 0.5, c = Math.floor(u), r = Math.floor(v);
    return lerp(lerp(near(r, c), near(r, c + 1), u - c), lerp(near(r + 1, c), near(r + 1, c + 1), u - c), v - r);
  };
  const out = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const d = dots[Math.floor(y / N) * COLS + Math.floor(x / N)];
    const cx = (x % N) - N / 2, cy = (y % N) - N / 2;
    // How much of the pixel the dot covers, for smooth edges.
    let cover = 0;
    for (let sy = 0.125; sy < 1; sy += 0.25) for (let sx = 0.125; sx < 1; sx += 0.25) {
      if ((cx + sx) ** 2 + (cy + sy) ** 2 <= d.radius ** 2) cover += 1 / 16;
    }
    const g = dark ? glow(x + 0.5, y + 0.5) : 0;
    const alpha = lerp(g, Math.max(d.alpha, g), cover);
    if (alpha > 0) out.set([...d.rgb.map((v) => Math.min(255, v)), Math.round(alpha * 255)], (y * W + x) * 4);
  }
  return out;
}

const { values, positionals: [source, out] } = parseArgs({
  allowPositionals: true,
  options: { color: { type: "boolean" }, gamma: { type: "string", default: "1" } },
});
const color = values.color, gamma = Number(values.gamma);
if (!source || !out) {
  console.error("Usage: node scripts/dotted-picture.mjs [--color] [--gamma 0.5] <image, or .txt of dots> <where to save, without -dark.webp>");
  process.exit(1);
}
const cells = source.endsWith(".txt") ? fromText(source) : fromImage(source);
mkdirSync(dirname(out), { recursive: true });
for (const theme of ["dark", "light"]) {
  const file = `${out}-${theme}.webp`;
  ffmpeg(["-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${W}x${H}`, "-i", "-", "-c:v", "libwebp", "-lossless", "1", "-compression_level", "6", "-pix_fmt", "bgra", file], draw(cells, theme === "dark"));
  console.log(file);
}
