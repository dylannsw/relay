// The window strip in the colour of the page in front, as the user's Zen theme does it (my-arc
// zia-urlbar.uc.js, "site colour"): the most common colour along the page's top 24px, read on load and
// while scrolling when enabled. A site with no remembered colour is also read as soon as its HTML is in.
// Colours are remembered per site, so a site opens in its colour before it has been read.
// The ink (icons and text) reads on that colour: dark in the site's hue on light sites, white on strong
// mid colours, grey on dark ones. Relay's own pages keep the theme's strip.

import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { api, isTauri } from "@/api";
import { browserState, onTabRemoved, useBrowserSelect, type BrowserState } from "@/browser/store";

export type Rgb = [number, number, number];

export const TINTS = { scroll: "Follow scrolling", page: "On page load", off: "Off" } as const;
export type TintMode = keyof typeof TINTS;
const stored = localStorage.getItem("tabTint");
let mode: TintMode = stored === "off" || stored === "page" ? stored : "scroll";
const subscribers = new Set<() => void>();
export function setTintMode(value: TintMode) {
  mode = value;
  localStorage.setItem("tabTint", value);
  subscribers.forEach(fn => fn());
}
export function useTintMode() {
  return useSyncExternalStore(fn => {
    subscribers.add(fn);
    return () => { subscribers.delete(fn); };
  }, () => mode);
}

/** The least time between two readings while scrolling, and the most it grows to while they agree. */
const SAMPLE_MS = 500;
const SAMPLE_STEADY_MS = 2000;
/** How long a page gets to draw once its HTML is in, before a new site's early reading. */
const FIRST_DRAW_MS = 50;

const LIGHT_THRESHOLD = 150;
const INK_MAX = 90;
const INK_SATURATION = 0.34;
const LIGHT_INK_LIGHTNESS = 40;
const MIN_INK_CONTRAST = 4.5;
const DARK_INK = "hsl(0 0% 60%)";

const distance = (a: Rgb, b: Rgb) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
const brightness = ([r, g, b]: Rgb) => (r * 299 + g * 587 + b * 114) / 1000;

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function hueSaturation([r, g, b]: Rgb): [number, number] {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const d = max - min;
  if (d < 0.0001) return [0, 0];
  const l = (max + min) / 2;
  const s = Math.min(d / (1 - Math.abs(2 * l - 1)), 1);
  const h = max === R ? 60 * (((G - B) / d) % 6) : max === G ? 60 * ((B - R) / d + 2) : 60 * ((R - G) / d + 4);
  return [(h + 360) % 360, s];
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

/**
 * The strip's CSS variables for a site colour (read by `[data-site-tint]` in styles.css). `snap`: no
 * fade, for switching tabs.
 */
export function tintStyle(rgb: Rgb, snap = false): CSSProperties {
  const b = brightness(rgb);
  const light = b > LIGHT_THRESHOLD;
  const vivid = !light && b >= 40 && Math.max(...rgb) - Math.min(...rgb) >= 110;
  let ink = DARK_INK;
  if (light) {
    // The site's hue at a third of its saturation, 40% lightness or darker until it reads at 4.5:1.
    const [h, s] = hueSaturation(rgb);
    const behind = luminance(rgb) + 0.05;
    let l = LIGHT_INK_LIGHTNESS;
    while (l > 0 && behind / (luminance(hslToRgb(h, s * INK_SATURATION, l / 100)) + 0.05) < MIN_INK_CONTRAST) l--;
    ink = `hsl(${Math.round(h)} ${Math.round(s * INK_SATURATION * 100)}% ${l}%)`;
  } else if (b >= INK_MAX || vivid) {
    ink = "#fff";
  }
  return {
    "--site-bg": `rgb(${rgb.join(" ")})`,
    "--site-ink": ink,
    // The line between strip and page (Zen: the light-site line under the bar, and the page's hairline
    // frame, white at 7% in a dark theme, whose top edge shows on dark and mid sites).
    "--site-line": light ? "rgb(0 0 0 / 6%)" : "rgb(255 255 255 / 7%)",
    colorScheme: light ? "light" : "dark",
    ...(snap && { transition: "none" }),
  } as CSSProperties;
}

/** A tab's last colour and the site it was read on: switching back to the tab shows it at once. */
const seen = new Map<number, { host: string; rgb: Rgb }>();

// Colours remembered per site, so a site opens in its colour before it's read (Zen's
// rememberSiteColor): the last 200 sites, least recently used first, saved within 20s and on quitting.
const SITES_KEY = "relay.browser.siteColors";
const SITES_MAX = 200;
let sites: Map<string, Rgb> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function siteColors(): Map<string, Rgb> {
  if (!sites) {
    try {
      sites = new Map(Object.entries(JSON.parse(localStorage.getItem(SITES_KEY) ?? "{}") as Record<string, Rgb>));
    } catch {
      sites = new Map();
    }
  }
  return sites;
}

function saveSites() {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (sites) localStorage.setItem(SITES_KEY, JSON.stringify(Object.fromEntries(sites)));
}
if (typeof window !== "undefined") window.addEventListener("beforeunload", saveSites);

function rememberSite(host: string, rgb: Rgb) {
  if (!host) return;
  const colors = siteColors();
  const old = colors.get(host);
  colors.delete(host);
  colors.set(host, rgb);
  while (colors.size > SITES_MAX) colors.delete(colors.keys().next().value!);
  if ((!old || distance(old, rgb) > 3) && !saveTimer) saveTimer = setTimeout(saveSites, 20000);
}

function hostOf(url: string | undefined): string {
  try {
    return url ? new URL(url).hostname : "";
  } catch {
    return "";
  }
}

/** What a tab shows before it's read: its own last colour on this site, else the site's remembered one. */
const known = (id: number, host: string) => {
  const last = seen.get(id);
  // (Looked up during render, so not moved up the list here: taking a reading does that.)
  return last && last.host === host ? last.rgb : ((host && siteColors().get(host)) || null);
};

/**
 * The colour of tab `id`'s page while it's on screen, or null without one (Relay's own pages, the
 * new tab page), and whether to snap to it. Reads it on switching tabs, after loading, and optionally on scroll.
 */
export function useSiteColor(tab: number | undefined): { color: Rgb | null; snap: boolean } {
  // A warning in a page's place has the theme's strip: the page under it is another site's.
  const blocked = useBrowserSelect((s) => s.tabs.some((t) => t.id === tab && t.blocked));
  const id = blocked ? undefined : tab;
  // Only what the colour depends on, so a new title or history state doesn't redraw.
  const tint = useTintMode();
  const page = (s: BrowserState) => s.tabs.find((t) => t.id === id);
  const host = useBrowserSelect((s) => hostOf(page(s)?.url));
  const loading = useBrowserSelect((s) => !!page(s)?.loading);
  /** A new site's early reading while it's under way; the one after loading waits for it. */
  const early = useRef<Promise<void> | null>(null);
  const key = id === undefined ? "" : `${id} ${host}`;
  // The colour belongs to a tab on a site. On the render that switches tabs, or that takes a tab to
  // another site, the known colour shows straight away (Zen's snapColorForTab and onLocationChange),
  // not a frame later from an effect. A tab going to a site never seen keeps its colour until read.
  const [state, setState] = useState<{ key: string; id: number | undefined; color: Rgb | null }>({ key, id, color: null });
  const derive = (s: typeof state) =>
    s.key === key ? s.color : id === undefined ? null : (known(id, host) ?? (s.id === id ? s.color : null));
  const color = derive(state);
  // No fade until two frames after a switch (Zen's zia-color-snap), so the strip changes with the page.
  const [settled, setSettled] = useState(id);
  useEffect(() => {
    let second = 0;
    const first = requestAnimationFrame(() => (second = requestAnimationFrame(() => setSettled(id))));
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [id]);

  // A site never seen is read as soon as its HTML is in, rather than once every picture and script is. It may
  // still be blank or a splash screen, so the site's colour is only remembered from the reading after loading.
  useEffect(() => {
    if (!isTauri || id === undefined || tint === "off") return;
    let stopped = false;
    const read = async (host: string) => {
      const wanted = () => !stopped && !document.hidden && hostOf(browserState().tabs.find((t) => t.id === id)?.url) === host;
      await new Promise(resolve => setTimeout(resolve, FIRST_DRAW_MS));
      if (!wanted()) return;
      const result = await api.browser.topColor(id).catch(() => null);
      if (!result || !wanted()) return;
      seen.set(id, { host, rgb: result.rgb });
      setState({ key: `${id} ${host}`, id, color: result.rgb });
    };
    const off = api.browser.onReady((tab, url) => {
      const host = hostOf(url);
      if (tab !== id || stopped || early.current || !host || known(id, host)) return;
      early.current = read(host).finally(() => { early.current = null; });
    });
    return () => {
      stopped = true;
      void off.then(unlisten => unlisten());
    };
  }, [id, tint]);

  // One settled load sample. During scrolling rate-limit to 2 Hz, slowing while the
  // colour stays the same (each reading is a picture of the whole page), then sample
  // after the final movement. No idle screenshots or open-ended retry loop.
  useEffect(() => {
    if (!isTauri || id === undefined || loading || tint === "off") return;
    let stopped = false;
    let busy = false;
    let last = 0;
    let wait = SAMPLE_MS;
    let timer: ReturnType<typeof setTimeout>;
    const sample = async (scroll: boolean) => {
      if (stopped || document.hidden || busy) return;
      busy = true;
      await early.current;
      if (stopped) return;
      last = performance.now();
      const result = await api.browser.topColor(id).catch(() => null);
      busy = false;
      if (stopped || !result || (scroll && result.share < 0.6)) return;
      const rgb = result.rgb;
      const before = seen.get(id);
      wait = before?.host === host && distance(before.rgb, rgb) <= 3 ? Math.min(wait * 2, SAMPLE_STEADY_MS) : SAMPLE_MS;
      seen.set(id, { host, rgb });
      if (!scroll) rememberSite(host, rgb);
      setState(s => {
        const current = derive(s);
        return { key, id, color: current && distance(current, rgb) <= 3 ? current : rgb };
      });
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void sample(false), 300);
    };
    schedule();
    const off = tint === "scroll" && api.browser.onScrolled(tab => {
      if (tab !== id || stopped) return;
      clearTimeout(timer);
      if (performance.now() - last >= wait) void sample(true);
      timer = setTimeout(() => void sample(true), Math.max(240, SAMPLE_MS - (performance.now() - last)));
    });
    document.addEventListener("visibilitychange", schedule);
    return () => {
      stopped = true;
      clearTimeout(timer);
      if (off) void off.then(unlisten => unlisten());
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [id, host, loading, tint]);

  return { color: id === undefined || tint === "off" ? null : color, snap: settled !== id };
}

export function clearSiteColors() {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  seen.clear();
  sites?.clear();
  localStorage.removeItem(SITES_KEY);
}

/** Forget a closed tab's colour (the site's stays remembered). */
onTabRemoved(id => seen.delete(id));
