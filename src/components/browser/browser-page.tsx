import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { IconWorld } from "@tabler/icons-react";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { api, isTauri } from "@/api";
import { onLibraryMotion, useLibrary } from "@/library/store";
import { useTintMode } from "@/browser/site-color";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { activateRestored, command, coverPage, decide, layoutPage, useBrowserSelect, usePageInFront } from "@/browser/store";

/**
 * Menus, dialogs and the command bar portal to <body>. A page is a native layer drawn above all of
 * Relay's HTML, so while one of them is open the page goes beneath Relay (tooltips don't count: they're
 * small and brief). A page's own right-click menu isn't one of these: it shows in a window of its own
 * above the live page (browser-menu.tsx, menu_layer.rs).
 */
const OVERLAY = "[role=dialog], [role=alertdialog], [data-radix-popper-content-wrapper]:not(:has([data-slot=tooltip-content]))";

/** Whether any of Relay's overlays is open. */
function useOverlay(): boolean {
  const [overlay, setOverlay] = useState(false);
  useEffect(() => {
    const check = () => setOverlay(!!document.querySelector(OVERLAY));
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true });
    check();
    return () => observer.disconnect();
  }, []);
  return overlay;
}

/** The area a tab's page is drawn over (the tabs themselves are in the sidebar). */
export function BrowserPage() {
  const active = usePageInFront();
  const activeId = active?.id;
  useEffect(() => { if (activeId) activateRestored(); }, [activeId]);
  const prompt = useBrowserSelect(s => s.prompt);
  const overlay = useOverlay();
  const tint = useTintMode();
  useEffect(() => {
    if (!isTauri) return;
    const update = () => void api.browser.watchScroll(!!activeId && tint === "scroll" && !overlay && !document.hidden);
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      document.removeEventListener("visibilitychange", update);
      void api.browser.watchScroll(false);
    };
  }, [activeId, tint, overlay]);
  const { shown: libraryShown } = useLibrary();
  const area = useRef<HTMLDivElement>(null);

  // Places the page over the area, in physical pixels, and follows it as the window resizes.
  const showing = !!active && !active.failed;
  useLayoutEffect(() => {
    if (!isTauri) return;
    const el = area.current;
    if (!showing || !el) {
      void layoutPage(null);
      return;
    }
    // (Sent only when it moved: the observer and the window's resize event both fire on a resize.)
    const frame = el.closest('[data-slot="sidebar-inset"]');
    let base = 0, travel = 0, lastX = NaN;
    let viewport: { y: number; radius: number; width: number; height: number };
    // Spring updates only change X. Reading layout after each CSS write would force
    // the shell to reflow before it could even dispatch the native move.
    const move = (progress: number) => {
      const x = Math.round(base + progress * travel);
      if (x === lastX) return;
      lastX = x;
      void layoutPage({ x, ...viewport });
    };
    const place = () => {
      const r = el.getBoundingClientRect();
      const dpr = window.devicePixelRatio;
      const style = frame && getComputedStyle(frame);
      const shift = parseFloat(style?.translate ?? "") || 0;
      base = (r.left - shift) * dpr;
      travel = (parseFloat(style?.getPropertyValue("--library-travel") ?? "") || 0) * dpr;
      const y = Math.round(r.top * dpr);
      const radius = Math.round((parseFloat(style?.borderBottomLeftRadius ?? "") || 0) * dpr);
      const width = Math.round((r.right - shift) * dpr) - Math.round(base);
      const height = Math.round(r.bottom * dpr) - y;
      if (!viewport || viewport.y !== y || viewport.radius !== radius || viewport.width !== width || viewport.height !== height) {
        viewport = { y, radius, width, height };
        lastX = NaN;
      }
      move(parseFloat(style?.getPropertyValue("--library") ?? "") || 0);
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    const unsubscribe = onLibraryMotion(move);
    window.addEventListener("resize", place);
    return () => {
      unsubscribe();
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [showing, activeId, libraryShown]);

  // Covered, the page goes beneath Relay's webview, still rendered (not hidden: a hidden WebView2 shows
  // a blank frame when shown again).
  useEffect(() => {
    if (isTauri && activeId) void coverPage(overlay);
  }, [overlay, activeId]);

  // Leaving the page hides the tab; it keeps running behind.
  useEffect(() => () => void (isTauri && layoutPage(null)), []);

  return (
    <div ref={area} className="relative min-h-0 flex-1 bg-background">
      {prompt && prompt.tab === activeId && (
        <AlertDialog key={prompt.request} open onOpenChange={open => { if (!open) decide(prompt.request, false); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Allow this request?</AlertDialogTitle>
              <AlertDialogDescription className="break-all">
                <bdi dir="ltr" className="font-semibold text-foreground">{prompt.origin}</bdi> wants to <bdi>{prompt.description}</bdi>.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel onClick={() => decide(prompt.request, false)}>Block</AlertDialogCancel>
              <AlertDialogAction onClick={() => decide(prompt.request, true)}>Allow once</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      {active?.failed && (
        <Empty className="h-full">
          <EmptyHeader>
            <EmptyTitle>This tab stopped working</EmptyTitle>
            <EmptyDescription>Reload the page or enter a new web address.</EmptyDescription>
            {/^https?:/.test(active.url) && <button className="underline" onClick={() => command("reload")}>Try again</button>}
          </EmptyHeader>
        </Empty>
      )}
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
