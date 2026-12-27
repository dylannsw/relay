// The colour a browser tab shows until its first page has drawn: the background of the area it sits in, so
// a loading tab doesn't flash WebView2's own white.

export type PageBackground = [number, number, number];

let last: { css: string; rgb: PageBackground } | null = null;

/** `--background` where pages show, as sRGB (the theme's own value may be an oklch() colour). */
export function pageBackground(): PageBackground | null {
  const area = document.querySelector('[data-slot="sidebar-inset"]') ?? document.documentElement;
  const css = getComputedStyle(area).getPropertyValue("--background").trim();
  if (!css) return null;
  if (last?.css === css) return last.rgb;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.fillStyle = css;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
  last = { css, rgb: [r, g, b] };
  return last.rgb;
}
