import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { IconWorld } from "@tabler/icons-react";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { api, isTauri } from "@/api";
import { onLibraryMotion, registerSlideFrame, useLibrary } from "@/library/store";
import { useTintMode } from "@/browser/site-color";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { CARD_WIDTH, cardAnchor, cardLeft } from "@/browser/card-anchor";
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

  // A request shows as a small card in the layer over the live page, as other browsers show theirs. Only
  // where the layer isn't up (it's made with the first tab) does it fall back to a dialog, which takes the
  // page away.
  const [inDialog, setInDialog] = useState<number>();
  const requestId = prompt && prompt.tab === activeId ? prompt.request : undefined;
  useEffect(() => {
    if (requestId === undefined || !prompt) return;
    const rect = area.current?.getBoundingClientRect();
    if (!isTauri || !rect) return setInDialog(requestId);
    let live = true;
    // It hangs where the site settings card does, under the address bar.
    const at = cardAnchor() ?? { right: rect.left + 12 + CARD_WIDTH, y: rect.top + 12 };
    api.browser.showPrompt({ request: requestId, origin: prompt.origin, description: prompt.description, x: cardLeft(at.right), y: at.y })
      .then(shown => { if (live && !shown) setInDialog(requestId); })
      .catch(() => { if (live) setInDialog(requestId); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestId]);

  // Places the page over the area, in physical pixels, and follows it as the window resizes.
  const showing = !!active && !active.failed;
  // The Library slides Relay's frame, title bar and all, and a page is a native window that can't move in
  // step with Relay's drawing. So while it slides, a still of the page (copied from the screen) slides in
  // the frame and the page waits beneath Relay, coming back up where the slide ends.
  const preview = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = preview.current;
    if (!isTauri || !showing || !activeId || overlay || !canvas) return;
    let token = 0;
    let covered = false;
    return registerSlideFrame({
      async prepare() {
        const request = ++token;
        // One that's slow to come (it takes tens of milliseconds) isn't waited for: the page slides itself.
        const still = await api.browser.slideFrame(activeId).catch(() => null);
        if (!still) return false;
        if (token !== request) {
          still.release();
          return false;
        }
        const { width, height } = still;
        try {
          // The compositor's BGRA to canvas RGBA, opaque, in place (the columns past `rgba` already are).
          const pixels = new Uint32Array(still.pixels);
          for (let row = 0; row < pixels.length; row += width) {
            for (let i = row; i < row + still.rgba; i++) {
              const p = pixels[i];
              pixels[i] = 0xff000000 | (p & 0xff00) | ((p & 0xff) << 16) | ((p >>> 16) & 0xff);
            }
          }
          canvas.width = width;
          canvas.height = height;
          canvas.getContext("2d")?.putImageData(new ImageData(new Uint8ClampedArray(still.pixels), width, height), 0, 0);
        } finally {
          still.release();
        }
        canvas.hidden = false;
        // Painted and on screen before the page goes beneath it, or the frame shows empty for a moment.
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if (token !== request) return false;
        covered = true;
        await coverPage(true);
        return token === request;
      },
      release() {
        const request = ++token;
        const clear = () => {
          if (request !== token) return;
          canvas.hidden = true;
          canvas.width = canvas.height = 0;
        };
        // coverPage is ordered after the move to where the slide ended: the still stays until the page is up.
        if (covered) void coverPage(false).then(clear);
        else clear();
        covered = false;
      },
    });
  }, [activeId, showing, overlay]);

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
    // Library updates only change X. Reading layout after each CSS write would force
    // the shell to reflow before it could even dispatch the native move.
    const move = (progress: number) => {
      if (progress > 0 && progress < 1 && preview.current && !preview.current.hidden) return;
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
      <canvas ref={preview} hidden aria-hidden className="pointer-events-none absolute inset-0 size-full" />
      {prompt && prompt.tab === activeId && inDialog === prompt.request && (
        <AlertDialog key={prompt.request} open onOpenChange={open => { if (!open) decide(prompt.request, false, false); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Allow this request?</AlertDialogTitle>
              <AlertDialogDescription className="break-all">
                <bdi dir="ltr" className="font-semibold text-foreground">{prompt.origin}</bdi> wants to <bdi>{prompt.description}</bdi>.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel onClick={() => decide(prompt.request, false)}>Block</AlertDialogCancel>
              <AlertDialogAction onClick={() => decide(prompt.request, true)}>Allow</AlertDialogAction>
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
