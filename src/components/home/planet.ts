// Home's planet background, drawn on the graphics card (WebGL 2) as a dot matrix: the edge of a planet
// across the foot of the page, the sun coming over it, and a few stars above. What Earth's night side does as seen
// from orbit is in it too, more often than it really happens: storms flashing inside the clouds, and
// shooting stars.
//
// It takes two passes. The first works out how light each dot is, one pixel per dot, so the scene costs
// the same however sharp the screen is. The second draws the dots: one is lit when its light beats its
// place in a 16 by 16 ordered pattern (a Bayer matrix), and where it's brightest the gaps partly fill in.
//
// Dark theme: lit dots. Light theme: ink dots, so the sun is where the ink is heaviest.

import { link } from "@/tasks/dots";

/** Distance between dots, in CSS pixels (rounded to whole screen pixels, so every dot is the same). */
const PITCH = 2.4;
/** The width the scene was drawn for: its glow and clouds scale with the page against this, down to MIN_SCALE. */
const REF_WIDTH = 1845;
const MIN_SCALE = 0.62;
/** How far the top of the planet sits above the add-task box, in CSS pixels: a quarter of the way up to the overview,
 *  within these. So it sits as low in a small window as in a full screen one. */
const ABOVE_COMPOSER = [16, 72] as const;
/** Half the add-task box's width, with a little to spare, in CSS pixels. */
const BOX_HALF = 460;
/** The moon's light against the sun's. */
const MOONLIGHT = 0.75;
/** Hours the sun and the moon each take to come up or go down. */
const TWILIGHT = 0.5;

/** The ripple's sweep, the same length as the add-task glow's (shockwave.tsx). */
export const RIPPLE_MS = 1450;
export const SHOOTING_STAR_MS = 1200;
/** How far a shooting star goes, as a share of the page's width, and how long its tail gets, in CSS pixels. */
export const SHOOTING_STAR_TRAVEL = 0.45;
const SHOOTING_STAR_TAIL = 150;
/** A storm's flashes: when each starts, in ms, and how bright it is. Never more than three in a second. */
const FLASHES = [[0, 1], [360, 0.55], [760, 0.85]] as const;
export const STORM_MS = 1300;
/** Where the sun is when it doesn't follow the clock: just right of the add-task box. */
const SUN_AT_REST = 0.935;

const VERTEX = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }`;

const LIGHT = `#version 300 es
precision highp float;
precision highp int;
uniform vec2 u_view;      // page size, CSS px
uniform float u_rows;
uniform float u_px;       // dot spacing, CSS px
uniform float u_scale;
uniform vec2 u_centre;    // the planet's middle
uniform float u_radius;
uniform float u_sunAngle;
uniform float u_sunSide;  // -1 on the left of the page, 1 on the right: its light trails that way
uniform float u_sunRise;  // px over the planet's edge (below 0, hidden behind it)
uniform float u_power;    // 1 in full sun, less by moonlight, 0 as one gives way to the other
uniform float u_turn;     // seconds the planet has turned for
uniform float u_twinkle;  // seconds the stars have twinkled for
uniform vec4 u_greeting;  // left, top, right, bottom: no stars behind the words
uniform vec4 u_panel;     // the overview, the same way: it casts a shadow
uniform vec4 u_ripple;    // x, y, radius, strength
uniform vec4 u_shooting;  // head x, y, direction x, y
uniform float u_shootingTail;
uniform float u_shootingLight;
uniform vec3 u_storm;     // x, y, light
out vec4 color;           // light, the overview's shadow, a star's light and its size (1 fills its place in the grid)

const float BRIGHTNESS = 1.15; // of the whole scene, before the contrast

float hash(ivec2 v) {
  uint n = uint(v.x) * 374761393u + uint(v.y) * 668265263u;
  n = (n ^ (n >> 13)) * 1274126177u;
  return float(n ^ (n >> 16)) / 4294967295.0;
}
float noise(vec2 v) {
  ivec2 i = ivec2(floor(v));
  vec2 f = fract(v);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + ivec2(1, 0)), f.x), mix(hash(i + ivec2(0, 1)), hash(i + ivec2(1, 1)), f.x), f.y);
}
float clouds(vec2 v) { return noise(v) * 0.5 + noise(v * 2.1 + vec2(7, 3)) * 0.3 + noise(v * 4.3 + vec2(1, 9)) * 0.2; }

// The star in this place of the grid, if there is one: its light and its size. Nearly half are specks, some are large, and
// one in twenty is a bright one. About half of them twinkle.
vec2 star(ivec2 cell) {
  if (hash(cell + ivec2(991, 77)) >= 0.0008) return vec2(0.0);
  float kind = hash(cell + ivec2(17, 59));
  float phase = hash(cell + ivec2(3, 41));
  float lit = phase > 0.45 ? 0.5 + 0.5 * sin(u_twinkle * (0.7 + phase * 1.6) + phase * 40.0) : 0.7;
  float size = kind < 0.45 ? 0.3 : kind < 0.8 ? 0.56 : kind < 0.95 ? 0.8 : 1.0;
  return vec2((0.25 + 0.75 * lit) * mix(0.75, 1.0, kind), size);
}

void main() {
  ivec2 cell = ivec2(gl_FragCoord.x, u_rows - gl_FragCoord.y);
  vec2 p = (vec2(cell) + 0.5) * u_px;
  vec2 e = vec2(p.x - u_centre.x, u_centre.y - p.y);
  float above = (length(e) - u_radius) / u_scale;                        // from the planet's edge, up
  float along = (atan(e.x, e.y) - u_sunAngle) * u_radius / u_scale;      // along the edge, from the sun
  float ground = along + u_turn * 5.0;                                   // fixed to the planet as it turns
  float s = u_sunSide < 0.0 ? -along : along;
  float side = abs(u_sunSide);
  float away = abs(s);
  float near = exp(-away / 520.0) * u_power;
  float base = mix(0.7, 1.0, u_power);
  float light = 0.0;
  float through = 0.0; // light the overview's shadow doesn't cover

  // The air over the edge
  if (above > 0.0) {
    light += (0.17 + 0.16 * near) * base * smoothstep(230.0 + 90.0 * near, 0.0, above);
    light += (0.15 + 0.28 * near) * base * exp(-above / (24.0 + 32.0 * near));
  }
  // The edge itself, brightest on the side the sun's light trails to. It's as clear at night as in the day.
  float lee = 0.75 * exp(-away / 260.0);
  float trail = mix(exp(-away / 420.0), s > 0.0 ? exp(-s / 900.0) : lee, side) * u_power;
  float width = max(5.0, u_px * 1.15 / u_scale) + 2.0 * trail;
  light += (0.5 + 0.3 * trail) * exp(-(above / width) * (above / width));
  // The planet: cloud, and streaks of it lit by the sun
  if (above < 0.0) {
    float depth = -above;
    light += smoothstep(0.52, 0.82, clouds(vec2(ground / 210.0 + 40.0, depth / 30.0 + 11.0))) * (0.3 + 0.3 * near) * base * exp(-depth / 230.0);
    light += (0.11 + 0.08 * smoothstep(0.33, 0.7, clouds(vec2(ground / 130.0, depth / 60.0)))) * base;
    float from = s - 60.0 * side;
    float run = exp(-pow(from / (from > 0.0 ? mix(240.0, 420.0, side) : mix(240.0, 130.0, side)), 2.0));
    float streaks = smoothstep(0.44, 0.72, clouds(vec2(ground / 380.0 + 9.0, depth / 11.0 + 5.0)));
    light += (0.07 + streaks * 0.4) * run * u_power * smoothstep(8.0, 34.0, depth) * exp(-pow((depth - 50.0) / 38.0, 2.0));
    // A storm, lighting the clouds it's in from inside
    if (u_storm.z > 0.0) {
      vec2 d = (p - u_storm.xy) / u_scale;
      float puffs = clouds(vec2(ground / 34.0, depth / 13.0 + 80.0));
      float flash = u_storm.z * exp(-dot(d / vec2(62.0, 20.0), d / vec2(62.0, 20.0)));
      light += flash * smoothstep(0.2, 0.75, puffs) * 1.3;
      through = min(1.0, flash * 1.5);
    }
  }
  // The sun, hidden by the planet until it's up
  float high = above - u_sunRise;
  float shown = (u_sunRise < 0.0 ? smoothstep(-6.0, 4.0, above) : 1.0) * min(1.0, u_power * 1.2);
  float disc = length(vec2(s / (s > 0.0 ? mix(1.4, 1.7, side) : mix(1.4, 1.25, side)), high)) / 24.0;
  light += (0.8 * exp(-disc * disc) + 0.38 * exp(-length(vec2(s, high)) / 58.0)) * shown;
  light *= BRIGHTNESS;
  // Contrast: haze thins out below the middle and the edge stands out above it, levelling off below full,
  // so the glow stays dots rather than a patch of solid white. The two halves meet at the same slope. Only the
  // middle of the sun goes past it, to a small solid core.
  light = light < 0.5 ? mix(light, light * light * (3.0 - 2.0 * light), 0.85) : 0.5 + 0.42 * (1.0 - exp(-(light - 0.5) * 1.425 / 0.42));
  light += 0.12 * smoothstep(1.25, 0.45, disc) * shown * u_power;
  through = max(through, smoothstep(1.0, 0.2, length(vec2(s / 310.0, high / 200.0))) * shown);

  // Stars, in empty sky. A bright one has a faint dot on each side, for its glint.
  bool words = all(greaterThan(p, u_greeting.xy)) && all(lessThan(p, u_greeting.zw));
  vec2 spot = vec2(0.0);
  if (above > 0.0 && !words && light < 0.02) {
    spot = star(cell);
    for (int i = 0; i < 4 && spot.x == 0.0; i++) {
      vec2 next = star(cell + ivec2(i < 2 ? i * 2 - 1 : 0, i < 2 ? 0 : i * 2 - 5));
      if (next.y == 1.0) spot = vec2(next.x * 0.5, 0.56);
    }
    spot.x *= smoothstep(0.02, 0.0, light);
  }
  if (u_shootingLight > 0.0 && above > 0.0) {
    vec2 d = u_shooting.zw, v = p - u_shooting.xy;
    float behind = dot(v, -d);
    // Thickest at its head, thinning out along the tail
    float tail = exp(-behind / u_shootingTail);
    if (behind >= 0.0) light += u_shootingLight * 1.4 * tail * smoothstep(u_px * mix(1.2, 2.8, tail), 0.0, abs(dot(v, vec2(-d.y, d.x))));
  }
  // The ripple only lifts dots to a mid glow; what's brighter already stays as it is.
  if (u_ripple.w > 0.0) {
    float x = (distance(p, u_ripple.xy) - u_ripple.z) / (90.0 * u_scale + 30.0);
    float ring = u_ripple.w * exp(-x * x);
    light = max(light, min(0.6, light + 0.42 * ring));
    through = max(through, ring);
  }
  // The overview's shadow, as if lit from above the page: it falls from the panel's top corners, wider and softer
  // the further it goes, and lighter below the panel.
  float shade = 0.0;
  float fallen = p.y - u_panel.y;
  if (fallen > 0.0 && u_panel.z > u_panel.x) {
    float past = abs(p.x - (u_panel.x + u_panel.z) * 0.5) - (u_panel.z - u_panel.x) * 0.5 - fallen * 0.09;
    // It melts away over a soft band, mostly outwards, so there's no line where it stops.
    shade = smoothstep(6.0 + fallen * 0.2, -6.0 - fallen * 0.12, past) * mix(0.55, 0.16, smoothstep(u_panel.w, u_view.y, p.y)) * (1.0 - through);
  }
  color = vec4(clamp(light, 0.0, 1.0), shade, spot);
}`;

const DOTS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D u_light;
uniform vec2 u_grid;      // columns, rows
uniform float u_pitch;    // device px
uniform float u_dot;      // device px
uniform float u_height;
uniform float u_dark;
out vec4 color;

float pattern(ivec2 v) {
  int m = 0;
  for (int i = 0; i < 4; i++) {
    int x = (v.x >> i) & 1, y = (v.y >> i) & 1;
    m = m * 4 + (((x ^ y) << 1) | y);
  }
  return (float(m) + 0.5) / 256.0;
}
vec3 ink(float light) {
  return u_dark > 0.5 ? mix(vec3(0.57, 0.575, 0.59), vec3(0.935, 0.935, 0.945), light) : mix(vec3(0.70, 0.71, 0.73), vec3(0.42, 0.43, 0.46), light);
}

void main() {
  vec2 p = vec2(gl_FragCoord.x - 0.5, u_height - gl_FragCoord.y - 0.5);
  vec2 cell = floor(p / u_pitch);
  vec4 here = texelFetch(u_light, ivec2(cell.x, u_grid.y - 1.0 - cell.y), 0);
  float light = here.r;
  vec2 at = (p + 0.5) / u_pitch / u_grid;
  vec2 smoothed = texture(u_light, vec2(at.x, 1.0 - at.y)).rg;
  float around = smoothed.r;
  float fill = smoothstep(0.6, 1.0, around);
  vec2 from = p - cell * u_pitch - floor((u_pitch - u_dot) * 0.5);
  if (all(greaterThanEqual(from, vec2(0.0))) && all(lessThan(from, vec2(u_dot)))) {
    // A narrow ramp rather than a hard cut, so dots fade on and off as the light moves.
    float t = pattern(ivec2(cell));
    float lit = smoothstep(t - 0.012, t + 0.012, light) * smoothstep(0.004, 0.012, light);
    color = mix(vec4(ink(around), 1.0) * fill * 0.1, vec4(ink(light), 1.0), lit);
  } else {
    color = vec4(ink(around), 1.0) * fill;
  }
  // A star, in its own size and fading as it twinkles
  float size = max(1.0, round(u_pitch * here.a));
  from = p - cell * u_pitch - floor((u_pitch - size) * 0.5);
  if (here.b > 0.0 && all(greaterThanEqual(from, vec2(0.0))) && all(lessThan(from, vec2(size)))) color = mix(color, vec4(ink(here.b), 1.0), here.b);
  // The shadow dims the dots, and darkens the page between them a little.
  color *= 1.0 - smoothed.g;
  // It's only a few shades deep, so they're mixed pixel by pixel where they meet, or the fade would show as bands.
  float deep = smoothed.g * (u_dark > 0.5 ? 0.35 : 0.06);
  deep += (pattern(ivec2(p)) - 0.5) * smoothstep(0.0, 0.03, deep) / (u_dark > 0.5 ? 14.0 : 243.0);
  color.a += (1.0 - color.a) * max(0.0, deep);
}`;

/** A CSS cubic-bezier as a function of time. */
function bezier(x1: number, y1: number, x2: number, y2: number) {
  const at = (a: number, b: number, t: number) => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3;
  return (x: number) => {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 20; i++) {
      const mid = (lo + hi) / 2;
      if (at(x1, x2, mid) < x) lo = mid;
      else hi = mid;
    }
    return at(y1, y2, (lo + hi) / 2);
  };
}
const easeOut = bezier(0.23, 1, 0.32, 1);
const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
/** How far `t` is from `a` to `b`, 0 to 1. */
const part = (t: number, a: number, b: number) => clamp((t - a) / (b - a));

/**
 * What lights the planet: how far across the page it is (0 to 1), its strength, and how far it has come up
 * (0 to 1). The sun crosses from six in the morning to six in the evening, and a dimmer moon the other half.
 */
function lightAt(hour: number | null): { x: number; power: number; up: number } {
  if (hour === null) return { x: SUN_AT_REST, power: 1, up: 1 };
  const sinceSix = (hour + 18) % 12;
  const day = hour >= 6 && hour < 18;
  const up = clamp(Math.min(sinceSix, 12 - sinceSix) / TWILIGHT);
  return { x: 0.03 + (0.94 * sinceSix) / 12, power: (day ? 1 : MOONLIGHT) * up, up };
}

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface PlanetLayout {
  /** Top of the add-task box at rest, in CSS pixels from the page's top. */
  composerTop: number;
  /** The space between the overview and the add-task box at rest, in CSS pixels. */
  gap: number;
  /** The greeting's box, relative to the page. */
  greeting: Box | null;
  /** The overview's box, the same way. It casts a shadow. */
  panel: Box | null;
}

export interface PlanetFrame extends PlanetLayout {
  dark: boolean;
  /** The time of day in hours, or null to leave the sun at rest. */
  hour: number | null;
  /** Seconds the planet has turned for, and the stars have twinkled for. */
  turned: number;
  twinkled: number;
  /** Milliseconds into the ripple, and where it started. */
  ripple: { ms: number; x: number; y: number } | null;
  shootingStar: { ms: number; x: number; y: number; dx: number; dy: number } | null;
  /** Milliseconds into a storm, and where it is: across the page and down into the planet, 0 to 1. */
  storm: { ms: number; x: number; deep: number } | null;
  reduceMotion: boolean;
}

type Uniforms = Record<string, WebGLUniformLocation | null>;

/** Draws the planet into a canvas. Throws if WebGL 2 isn't available. */
export class PlanetRenderer {
  private gl: WebGL2RenderingContext;
  private light: { program: WebGLProgram; u: Uniforms };
  private dots: { program: WebGLProgram; u: Uniforms };
  private texture: WebGLTexture;
  private target: WebGLFramebuffer;
  private buffer: WebGLBuffer;
  private grid = "";

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { premultipliedAlpha: true, antialias: false });
    if (!gl) throw new Error("WebGL 2 isn't available");
    this.gl = gl;
    this.light = this.load(LIGHT);
    this.dots = this.load(DOTS);
    // One triangle that covers the whole canvas.
    this.buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    this.texture = gl.createTexture();
    this.target = gl.createFramebuffer();
  }

  private load(fragment: string) {
    const { gl } = this;
    const program = link(gl, VERTEX, fragment);
    const u: Uniforms = {};
    const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < count; i++) {
      const { name } = gl.getActiveUniform(program, i)!;
      u[name] = gl.getUniformLocation(program, name);
    }
    return { program, u };
  }

  private use({ program }: { program: WebGLProgram }) {
    const { gl } = this;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    const loc = gl.getAttribLocation(program, "a_pos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  }

  /** The texture the first pass draws into, one pixel per dot. */
  private fit(cols: number, rows: number) {
    if (this.grid === `${cols}x${rows}`) return;
    this.grid = `${cols}x${rows}`;
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.texture, 0);
  }

  /** Draw at the canvas's current CSS size. */
  draw(f: PlanetFrame): void {
    const { gl, canvas } = this;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    const ratio = window.devicePixelRatio || 1;
    const width = Math.round(w * ratio);
    const height = Math.round(h * ratio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const pitch = Math.max(2, Math.round(PITCH * ratio));
    const cols = Math.ceil(width / pitch);
    const rows = Math.ceil(height / pitch);
    this.fit(cols, rows);

    const sun = lightAt(f.hour);

    const radius = 1.75 * w;
    const centreX = 0.48 * w;
    const centreY = f.composerTop - clamp(f.gap / 4, ...ABOVE_COMPOSER) + radius;

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target);
    gl.viewport(0, 0, cols, rows);
    this.use(this.light);
    let u = this.light.u;
    gl.uniform2f(u.u_view!, w, h);
    gl.uniform1f(u.u_rows!, rows);
    gl.uniform1f(u.u_px!, pitch / ratio);
    gl.uniform1f(u.u_scale!, Math.max(w / REF_WIDTH, MIN_SCALE));
    gl.uniform2f(u.u_centre!, centreX, centreY);
    gl.uniform1f(u.u_radius!, radius);
    gl.uniform1f(u.u_sunAngle!, Math.asin((sun.x * w - centreX) / radius));
    gl.uniform1f(u.u_sunSide!, clamp((sun.x - 0.5) * 4, -1, 1));
    gl.uniform1f(u.u_sunRise!, -60 * (1 - sun.up));
    gl.uniform1f(u.u_power!, sun.power);
    gl.uniform1f(u.u_turn!, f.turned);
    gl.uniform1f(u.u_twinkle!, f.twinkled);
    const g = f.greeting;
    gl.uniform4f(u.u_greeting!, g?.left ?? 0, g?.top ?? 0, g?.right ?? 0, g?.bottom ?? 0);
    const o = f.panel;
    gl.uniform4f(u.u_panel!, o?.left ?? 0, o?.top ?? 0, o?.right ?? 0, o?.bottom ?? 0);

    const r = f.ripple;
    if (r) {
      const t = part(r.ms, 0, RIPPLE_MS);
      const far = Math.hypot(Math.max(r.x, w - r.x), Math.max(r.y, h - r.y));
      const strength = (1 - t ** 2.2) ** 1.6 * clamp(t / 0.06);
      // Reduced motion: a soft glow round the box, in place.
      gl.uniform4f(u.u_ripple!, r.x, r.y, f.reduceMotion ? 120 : 40 + (far + 60) * easeOut(t), strength * (f.reduceMotion ? 0.5 : 1));
    } else gl.uniform4f(u.u_ripple!, 0, 0, 0, 0);

    const m = f.shootingStar;
    if (m) {
      const t = part(m.ms, 0, SHOOTING_STAR_MS);
      const gone = SHOOTING_STAR_TRAVEL * w * (1 - (1 - t) ** 1.5);
      gl.uniform4f(u.u_shooting!, m.x + m.dx * gone, m.y + m.dy * gone, m.dx, m.dy);
      // The tail draws out behind it as it sets off.
      gl.uniform1f(u.u_shootingTail!, Math.max(1, Math.min(SHOOTING_STAR_TAIL, gone / 3)));
      gl.uniform1f(u.u_shootingLight!, Math.sin(Math.PI * t) ** 0.6);
    } else gl.uniform1f(u.u_shootingLight!, 0);

    const b = f.storm;
    if (b) {
      const x = b.x * w;
      const scale = Math.max(w / REF_WIDTH, MIN_SCALE);
      const edge = centreY - Math.sqrt(radius ** 2 - (x - centreX) ** 2);
      // Between the overview and the add-task box there's only a strip of planet to see it in.
      const deepest = Math.abs(x - w / 2) < BOX_HALF ? f.composerTop - edge : h - edge;
      const flash = FLASHES.reduce((sum, [at, bright]) => {
        const ms = b.ms - at;
        return ms < 0 ? sum : sum + bright * clamp(ms / 40) * Math.exp(-ms / 130);
      }, 0);
      gl.uniform3f(u.u_storm!, x, edge + 14 * scale + b.deep * Math.max(0, deepest - 28 * scale), Math.min(1, flash));
    } else gl.uniform3f(u.u_storm!, 0, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    this.use(this.dots);
    u = this.dots.u;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(u.u_light!, 0);
    gl.uniform2f(u.u_grid!, cols, rows);
    gl.uniform1f(u.u_pitch!, pitch);
    gl.uniform1f(u.u_dot!, Math.max(1, Math.round(pitch * 0.56)));
    gl.uniform1f(u.u_height!, height);
    gl.uniform1f(u.u_dark!, f.dark ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Frees the GPU resources. The canvas's context stays usable (React may reuse the canvas). */
  destroy(): void {
    const { gl } = this;
    gl.deleteTexture(this.texture);
    gl.deleteFramebuffer(this.target);
    gl.deleteBuffer(this.buffer);
    gl.deleteProgram(this.light.program);
    gl.deleteProgram(this.dots.program);
  }
}
