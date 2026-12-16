// The window strip in the colour of the page in front, as the user's Zen theme does it (my-arc
// zia-urlbar.uc.js, "site colour"): the most common colour along the page's top 24px, read on load and
// every few seconds; a later reading unlike the strip's colour has to be seen twice before the strip takes it.
// Colours are remembered per site, so a site opens in its colour before it has been read.
// The ink (icons and text) reads on that colour: dark in the site's hue on light sites, white on strong
// mid colours, grey on dark ones. Relay's own pages keep the theme's strip.

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { api, isTauri } from "@/api";
import { pageInFront, useBrowser } from "@/browser/store";

export type Rgb = [number, number, number];

// Zen's timings and thresholds (zia-urlbar.uc.js, section "site colour").
const CHECK_EVERY = 3000;
/** Readings from the page's first paint, for pages that recolour their header once their scripts run. */
const AFTER_PAINT = [30, 150, 450, 1200, 2800, 5000];
/** Readings after a page finishes loading. */
const AFTER_LOAD = [50, 800, 2000, 4500];
/** A first reading unlike the site's remembered colour is read again this soon. */
const UNSURE_RECHECK = 200;
/** Colours this close (0–255 per channel, summed) count as the same. */
const SAME = 24;
/** Two readings this close agree. */
const SAME_READING = 10;
/** Scroll readings: at most this often while scrolling, once more this long after it stops. */
const SCROLL_EVERY = 50;
const SCROLL_SETTLE = 80;
/** A scroll or check reading counts when this much of the strip is one colour. */
const MIN_SHARE = 0.6;

type Kind = "load" | "scroll" | "check";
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

function rememberedSite(host: string): Rgb | null {
  const rgb = host ? siteColors().get(host) : undefined;
  if (!rgb) return null;
  // Using a site moves it to the end of the list, without a save of its own.
  sites!.delete(host);
  sites!.set(host, rgb);
  return rgb;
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
  return last && last.host === host ? last.rgb : rememberedSite(host);
};

/**
 * The colour of the page in front while the Browser page shows one, or null (Relay's own pages, the
 * new tab page), and whether to snap to it. Reads it on switching tabs, after loading, and every few
 * seconds.
 */
export function useSiteColor(browsing: boolean): { color: Rgb | null; snap: boolean } {
  const browser = useBrowser();
  const page = browsing ? pageInFront(browser) : undefined;
  const id = page?.id;
  const host = hostOf(page?.url);
  const key = id === undefined ? "" : `${id} ${host}`;
  // The colour belongs to a tab on a site. On the render that switches tabs, or that takes a tab to
  // another site, the known colour shows straight away (Zen's snapColorForTab and onLocationChange),
  // not a frame later from an effect. A tab going to a site never seen keeps its colour until read.
  const [state, setState] = useState<{ key: string; id: number | undefined; color: Rgb | null }>({ key, id, color: null });
  const derive = (s: typeof state) =>
    s.key === key ? s.color : id === undefined ? null : (known(id, host) ?? (s.id === id ? s.color : null));
  const color = derive(state);
  const setColor = (update: (current: Rgb | null) => Rgb | null) =>
    setState((s) => ({ key, id, color: update(derive(s)) }));
  const pending = useRef<Rgb | null>(null);
  const colorRef = useRef(color);
  colorRef.current = color;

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

  // Readings, as Zen times them (zia-urlbar.uc.js updateColor / checkColor / requestScrollSample):
  // - "load": from the page's first paint (and again as it settles), when it finishes loading and on
  //   switching to the tab. Shown at once, unless it's unlike the site's remembered colour: then it's
  //   read again 200ms on and must agree first (a passing splash screen or blank page).
  // - "scroll": while the page scrolls, at most every 50ms, and once more as it stops. Counts when 60%
  //   of the strip is one colour; a new colour is taken when the next reading agrees.
  // - "check": every 3s and on coming back to Relay, for pages that change colour later. Two
  //   agreeing readings unlike the strip's colour correct it.
  const loading = !!page?.loading;
  const loadingRef = useRef(loading);
  loadingRef.current = loading;
  const readRef = useRef<(kind: Kind) => void>(() => {});

  useEffect(() => {
    pending.current = null;
    if (!isTauri || id === undefined) return;
    let stopped = false;
    let busy: Kind | null = null;
    let queued: Kind | null = null;
    let unsure: Rgb | null = null;
    let scrollPending: Rgb | null = null;
    let lastScrollRead = 0;
    let scrollTimer: ReturnType<typeof setTimeout> | undefined;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (ms: number, kind: Kind) => {
      const t = setTimeout(() => {
        timers.delete(t);
        read(kind);
      }, ms);
      timers.add(t);
    };
    const show = (rgb: Rgb) => setColor((current) => (current && distance(current, rgb) <= 3 ? current : rgb));
    const accept = (rgb: Rgb) => {
      pending.current = null;
      seen.set(id, { host, rgb });
      rememberSite(host, rgb);
      show(rgb);
    };
    const read = (kind: Kind) => {
      if (stopped || (kind !== "load" && (loadingRef.current || document.hidden))) return;
      // One reading at a time; one asked for meanwhile runs straight after (a load one first).
      if (busy) {
        if (kind === "load" || !queued) queued = kind;
        return;
      }
      busy = kind;
      if (kind === "scroll") lastScrollRead = Date.now();
      void api.browser
        .topColor(id)
        .catch(() => null)
        .then((reading) => {
          busy = null;
          if (stopped) return;
          if (reading) take(kind, reading.rgb, reading.share);
          if (queued) {
            const next = queued;
            queued = null;
            read(next);
          }
        });
    };
    // A scroll reading as soon as 50ms have passed since the last one.
    const scrollSoon = () => {
      if (scrollTimer) return;
      scrollTimer = setTimeout(() => {
        scrollTimer = undefined;
        read("scroll");
      }, Math.max(0, SCROLL_EVERY - (Date.now() - lastScrollRead)));
    };
    const take = (kind: Kind, rgb: Rgb, share: number) => {
      const current = colorRef.current;
      if (kind === "load") {
        const remembered = host ? siteColors().get(host) : undefined;
        if (remembered && distance(rgb, remembered) > SAME && !(unsure && distance(rgb, unsure) <= SAME)) {
          unsure = rgb;
          later(UNSURE_RECHECK, "load");
          return;
        }
        unsure = null;
        return accept(rgb);
      }
      if (kind === "scroll") {
        if (!current) return accept(rgb);
        if (share < MIN_SHARE || distance(rgb, current) <= SAME_READING) {
          scrollPending = null;
          return;
        }
        if (!scrollPending || distance(rgb, scrollPending) > SAME_READING) {
          scrollPending = rgb;
          return scrollSoon();
        }
        // (Not remembered for the site: its colour is the one at the top of the page.)
        scrollPending = null;
        seen.set(id, { host, rgb });
        return show(rgb);
      }
      if (!current) return accept(rgb);
      if (share < MIN_SHARE || distance(current, rgb) <= SAME) {
        pending.current = null;
      } else if (pending.current && distance(pending.current, rgb) <= SAME_READING) {
        accept(rgb);
      } else {
        pending.current = rgb;
      }
    };
    readRef.current = read;

    // On showing the tab (or reaching another site in it), unless it's still loading.
    if (!loadingRef.current) read("load");
    const offPainted = api.browser.onPainted((painted) => {
      if (painted === id) AFTER_PAINT.forEach((ms) => later(ms, "load"));
    });
    const offScrolled = api.browser.onScrolled((scrolled) => {
      if (scrolled !== id) return;
      scrollSoon();
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => read("scroll"), SCROLL_SETTLE);
    });
    const every = setInterval(() => read("check"), CHECK_EVERY);
    const soon = () => later(400, "check");
    window.addEventListener("focus", soon);
    document.addEventListener("visibilitychange", soon);
    return () => {
      stopped = true;
      timers.forEach(clearTimeout);
      clearTimeout(scrollTimer);
      clearTimeout(settleTimer);
      clearInterval(every);
      void offPainted.then((off) => off());
      void offScrolled.then((off) => off());
      window.removeEventListener("focus", soon);
      document.removeEventListener("visibilitychange", soon);
    };
    // setColor is rebuilt each render for this tab and site.
  }, [id, host]);

  // Finished loading: read as it settles.
  useEffect(() => {
    if (loading || id === undefined) return;
    const timers = AFTER_LOAD.map((ms) => setTimeout(() => readRef.current("load"), ms));
    return () => timers.forEach(clearTimeout);
  }, [loading, id]);

  return { color: id === undefined ? null : color, snap: settled !== id };
}

/** Forget a closed tab's colour (the site's stays remembered). */
export const forgetSiteColor = (id: number) => void seen.delete(id);
