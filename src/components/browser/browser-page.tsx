import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { IconWorld } from "@tabler/icons-react";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { api, isTauri } from "@/api";
import { coverPage, dropStill, useBrowserSelect, usePageInFront } from "@/browser/store";
import { BrowserMenu } from "./browser-menu";

/**
 * Menus, dialogs and the command bar portal to <body>. A page is a native layer drawn above all of
 * Relay's HTML, so while one of them is open the page goes beneath Relay (tooltips don't count: they're
 * small and brief).
 */
const OVERLAY = "[role=dialog], [role=alertdialog], [data-radix-popper-content-wrapper]:not(:has([data-slot=tooltip-content]))";

function useCovered(): boolean {
  const [covered, setCovered] = useState(false);
  useEffect(() => {
    const check = () => setCovered(!!document.querySelector(OVERLAY));
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true });
    check();
    return () => observer.disconnect();
  }, []);
  return covered;
}

/** Resolves once what's been drawn is on screen: the frame after next has begun. */
const nextPaint = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

/** The area a tab's page is drawn over (the tabs themselves are in the sidebar). */
export function BrowserPage() {
  const active = usePageInFront();
  const activeId = active?.id;
  const covered = useCovered();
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

  // Covered, the page goes beneath Relay's webview, still rendered (not hidden: a hidden WebView2
  // shows a blank frame when shown again). With a still of it (a right-click), the still must be on
  // screen before the page goes under, and the page back on top before the still goes, so that what's
  // on screen is the page or its picture at every frame.
  const still = useBrowserSelect((s) => s.still);
  const stillImg = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (!isTauri || !activeId) return;
    let cancelled = false;
    void (async () => {
      if (covered && stillImg.current) {
        await stillImg.current.decode().catch(() => {});
        await nextPaint();
      }
      if (cancelled) return;
      await coverPage(covered);
      if (!covered && !cancelled) {
        await nextPaint();
        if (!cancelled) dropStill();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [covered, activeId]);

  // Leaving the page hides the tab; it keeps running behind.
  useEffect(() => () => void (isTauri && api.browser.layout(null)), []);

  return (
    <div ref={area} className="relative min-h-0 flex-1 bg-background">
      {active && still && (
        <img ref={stillImg} src={still} alt="" draggable={false} className="pointer-events-none absolute inset-0 size-full select-none" />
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
