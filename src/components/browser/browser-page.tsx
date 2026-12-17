import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { IconWorld } from "@tabler/icons-react";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { api, isTauri } from "@/api";
import { coverPage, dropStill, setBeneath, useBrowserSelect, usePageInFront } from "@/browser/store";
import { BrowserMenu } from "./browser-menu";

/**
 * Menus, dialogs and the command bar portal to <body>. A page is a native layer drawn above all of
 * Relay's HTML, so while one of them is open the page goes beneath Relay (tooltips don't count: they're
 * small and brief). A page's own right-click menu is apart (PAGE_MENU): it shows over the live page first.
 */
const OVERLAY = "[role=dialog], [role=alertdialog], [data-radix-popper-content-wrapper]:not(:has([data-slot=tooltip-content], [data-page-menu]))";
const PAGE_MENU = "[data-page-menu]";

/** Whether any of Relay's overlays is open, and whether a page's menu is drawn. */
function useOverlays(): [overlay: boolean, pageMenu: boolean] {
  const [overlay, setOverlay] = useState(false);
  const [pageMenu, setPageMenu] = useState(false);
  useEffect(() => {
    const check = () => {
      setOverlay(!!document.querySelector(OVERLAY));
      setPageMenu(!!document.querySelector(PAGE_MENU));
    };
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true });
    check();
    return () => observer.disconnect();
  }, []);
  return [overlay, pageMenu];
}

/** Resolves once what's been drawn is on screen: the frame after next has begun. */
const nextPaint = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

/** How long the still takes to fade in under a menu shown over the live page (styles.css, .page-still). */
const STILL_FADE_MS = 120;

/**
 * An element's outline as drawn (its corner radius and corner-shape), a hair outside its edge so the
 * anti-aliased rim is Relay's, in physical pixels of the window's client area.
 */
function outline(el: Element): [number, number][] {
  const r = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  const pad = 0.5;
  const radius = Math.min(parseFloat(style.borderTopLeftRadius) || 0, r.width / 2, r.height / 2) + pad;
  // corner-shape: superellipse(k) is |x|^(2^k) + |y|^(2^k) = 1 in the corner's box; round is k = 1.
  const shape = style.getPropertyValue("corner-top-left-shape");
  const k = shape === "squircle" ? 2 : Number(/superellipse\(([-\d.]+)\)/.exec(shape)?.[1] ?? 1);
  const e = 2 / 2 ** k;
  const [left, top, right, bottom] = [r.left - pad, r.top - pad, r.right + pad, r.bottom + pad];
  // Clockwise from the top of the top-right corner, each corner's centre and the angle it starts at.
  const corners = [[right - radius, top + radius, 270], [right - radius, bottom - radius, 0], [left + radius, bottom - radius, 90], [left + radius, top + radius, 180]];
  const dpr = window.devicePixelRatio;
  return corners.flatMap(([cx, cy, from]) =>
    Array.from({ length: 9 }, (_, i): [number, number] => {
      const a = ((from + i * 11.25) * Math.PI) / 180;
      const [c, s] = [Math.cos(a), Math.sin(a)];
      return [Math.round((cx + radius * Math.sign(c) * Math.abs(c) ** e) * dpr), Math.round((cy + radius * Math.sign(s) * Math.abs(s) ** e) * dpr)];
    }),
  );
}

/** The area a tab's page is drawn over (the tabs themselves are in the sidebar). */
export function BrowserPage() {
  const active = usePageInFront();
  const activeId = active?.id;
  const [overlay, pageMenu] = useOverlays();
  const area = useRef<HTMLDivElement>(null);

  // Places the page over the area, in physical pixels, and follows it as the window resizes.
  const showing = !!active;
  useLayoutEffect(() => {
    if (!isTauri) return;
    const el = area.current;
    if (!showing || !el) {
      void api.browser.layout(null);
      return;
    }
    // (Sent only when it moved: the observer and the window's resize event both fire on a resize.)
    let last = "";
    const place = () => {
      const r = el.getBoundingClientRect();
      const dpr = window.devicePixelRatio;
      const x = Math.round(r.left * dpr);
      const y = Math.round(r.top * dpr);
      const bounds = { x, y, width: Math.round(r.right * dpr) - x, height: Math.round(r.bottom * dpr) - y };
      const key = `${x} ${y} ${bounds.width} ${bounds.height}`;
      if (key === last) return;
      last = key;
      void api.browser.layout(bounds);
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [showing, activeId]);

  // A page's right-click menu shows at once, over the live page: Relay draws it beneath the page and the
  // page has the menu's shape cut out of it (browser_clip), once the menu is on screen. As the menu
  // changes (a submenu opens), so do the shapes; one that goes is let go at once.
  const menuOpen = useBrowserSelect((s) => s.menu !== null);
  const beneath = useBrowserSelect((s) => s.beneath);
  const holes = isTauri && !!activeId && menuOpen && !beneath;
  useEffect(() => {
    if (!holes) return;
    let sent: Element[] = [];
    let last = "";
    let frame = 0;
    const send = (menus: Element[]) => {
      const shapes = menus.map(outline);
      const key = JSON.stringify(shapes);
      sent = menus;
      if (key === last) return;
      last = key;
      void api.browser.clip(shapes);
    };
    const changed = () => {
      const menus = [...document.querySelectorAll(PAGE_MENU)];
      if (sent.some((m) => !menus.includes(m))) send(menus);
      cancelAnimationFrame(frame);
      // Three frames: the one that draws the menu, and two for it to reach the screen. With two, the
      // hole was cut a frame before the menu showed in it (recorded with Windows Graphics Capture).
      const wait = (n: number) => (frame = requestAnimationFrame(() => (n > 1 ? wait(n - 1) : send([...document.querySelectorAll(PAGE_MENU)]))));
      wait(3);
    };
    const observer = new MutationObserver(changed);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "data-state", "data-side"] });
    changed();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      // (Gone beneath Relay, the page was made whole as it went; closed over the page, closeMenu did it.)
    };
  }, [holes]);

  // Covered, the page goes beneath Relay's webview, still rendered (not hidden: a hidden WebView2
  // shows a blank frame when shown again). The page's menu covers it only once the still is ready: the
  // still must be on screen before the page goes under, and the page back on top before the still goes,
  // so that what's on screen is the page or its picture at every frame. The still fades in first, so
  // the menu's frost (all of it that shows through the hole) eases into the page's colours.
  const still = useBrowserSelect((s) => s.still);
  const cover = overlay || (pageMenu && !!still);
  const stillImg = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (!isTauri || !activeId) return;
    let cancelled = false;
    void (async () => {
      const img = stillImg.current;
      if (cover && img) {
        await img.decode().catch(() => {});
        if (cancelled) return;
        if (!img.hasAttribute("data-shown")) {
          img.setAttribute("data-shown", "");
          await new Promise((done) => setTimeout(done, STILL_FADE_MS));
        }
        await nextPaint();
      }
      if (cancelled) return;
      await coverPage(cover);
      if (cancelled) return;
      setBeneath(cover);
      if (!cover) {
        await nextPaint();
        if (!cancelled) dropStill();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [cover, activeId]);

  // Leaving the page hides the tab; it keeps running behind.
  useEffect(() => () => void (isTauri && api.browser.layout(null)), []);
  useEffect(() => () => void setBeneath(false), []);

  return (
    <div ref={area} className="relative min-h-0 flex-1 bg-background">
      {active && still && (
        <img ref={stillImg} src={still} alt="" draggable={false} className="page-still pointer-events-none absolute inset-0 size-full select-none" />
      )}
      <BrowserMenu />
      {!active && (
        <Empty className="h-full">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <IconWorld />
            </EmptyMedia>
            <EmptyTitle>New tab</EmptyTitle>
            <EmptyDescription>Search or type an address in the bar at the top.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </div>
  );
}
