import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { IconWorld } from "@tabler/icons-react";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { api, isTauri } from "@/api";
import { useTintMode } from "@/browser/site-color";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { CARD_WIDTH, cardAnchor, cardLeft } from "@/browser/card-anchor";
import { onScreen } from "@/browser/on-screen";
import { activateRestored, command, coverPage, decide, layoutPage, pageLive, pageStill, useBrowserSelect, usePageInFront } from "@/browser/store";

/**
 * Menus, dialogs and the command bar portal to <body>. A page is a native layer drawn above all of
 * Relay's HTML, so while one of them is open the page goes beneath Relay, with a picture of it in its place
 * for them to dim and blur, until their dimming has gone too: the command bar goes before it does (tooltips
 * don't count: they're small and brief). A page's own right-click menu isn't one of these: it shows in a window of its own
 * above the live page (browser-menu.tsx, menu_layer.rs). A tab dragged in the sidebar is one: its card can be carried
 * out over the page (tab-drag.tsx). The add-task wave counts too (`waving`): it can only bend what Relay itself draws.
 */
const OVERLAY = "[role=dialog], [role=alertdialog], [data-slot=dialog-overlay], [data-slot=alert-dialog-overlay], [data-tab-ghost], [data-radix-popper-content-wrapper]:not(:has([data-slot=tooltip-content]))";

/** On <html> while an overlay just opened waits for the page's picture (styles.css holds its entrance). */
const HELD = "data-page-held";
const held = () => document.documentElement.hasAttribute(HELD);
const hold = (on: boolean) => void document.documentElement.toggleAttribute(HELD, on);

/** Resolves once what's been drawn is on screen: the frame after next has begun (or soon, if none are being drawn). */
const nextPaint = () => new Promise<void>((done) => {
  requestAnimationFrame(() => requestAnimationFrame(() => done()));
  setTimeout(done, 100);
});

/** How long to wait for the picture to be shown: the overlay it holds must open regardless. */
const SHOWN_LIMIT = 600;

/** The window-wide add-task wave is running (home/shockwave.tsx marks <body>). */
const waving = () => document.body.hasAttribute("data-halo");

/** Whether any of Relay's overlays is open, or the add-task wave is passing. One that opens over a page on screen (`over`) is held as it does. */
function useOverlay(over: boolean): boolean {
  const [overlay, setOverlay] = useState(false);
  const page = useRef(over);
  page.current = over;
  useEffect(() => {
    // The live page doesn't wait for a wave already running as this opens, nor for one you act during.
    let skipWave = waving();
    let open = !!document.querySelector(OVERLAY);
    setOverlay(open);
    // (Runs before the overlay is first painted.)
    const update = () => {
      if (!waving()) skipWave = false;
      const now = !!document.querySelector(OVERLAY) || (waving() && !skipWave);
      if (now === open) return;
      open = now;
      hold(open && page.current);
      setOverlay(open);
    };
    const observer = new MutationObserver(update);
    observer.observe(document.body, { childList: true, attributes: true, attributeFilter: ["data-halo"] });
    const act = (e: Event) => {
      if (!waving() || (e instanceof KeyboardEvent && e.repeat)) return;
      skipWave = true;
      update();
    };
    const acts = ["pointerdown", "wheel", "keydown"] as const;
    for (const type of acts) window.addEventListener(type, act, { capture: true, passive: true });
    return () => {
      observer.disconnect();
      for (const type of acts) window.removeEventListener(type, act, { capture: true });
      hold(false);
    };
  }, []);
  return overlay;
}

/** The area a tab's page is drawn over (the tabs themselves are in the sidebar). */
export function BrowserPage() {
  const active = usePageInFront();
  const activeId = active?.id;
  useEffect(() => { if (activeId) activateRestored(); }, [activeId]);
  const prompt = useBrowserSelect(s => s.prompt);
  const showing = !!active && !active.failed;
  const overlay = useOverlay(isTauri && showing);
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

  // Places the page over the area, in physical pixels, and follows it as the window resizes. Nothing slides the
  // area (the Library opens inside the sidebar), so the page only ever moves when the layout really changes.
  useLayoutEffect(() => {
    if (!isTauri) return;
    const el = area.current;
    if (!showing || !el) {
      void layoutPage(null);
      return;
    }
    // (Sent only when it moved: the observer and the window's resize event both fire on a resize.)
    const frame = el.closest('[data-slot="sidebar-inset"]');
    let last = "";
    const place = () => {
      const r = el.getBoundingClientRect();
      const dpr = window.devicePixelRatio;
      const x = Math.round(r.left * dpr);
      const y = Math.round(r.top * dpr);
      const radius = Math.round((parseFloat(frame ? getComputedStyle(frame).borderBottomLeftRadius : "") || 0) * dpr);
      const bounds = { x, y, radius, width: Math.round(r.right * dpr) - x, height: Math.round(r.bottom * dpr) - y };
      const key = `${x} ${y} ${bounds.width} ${bounds.height} ${radius}`;
      if (key === last) return;
      last = key;
      void layoutPage(bounds);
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

  // Covered, the page goes beneath Relay's webview, still rendered (not hidden: a hidden WebView2 shows
  // a blank frame when shown again). Its picture must be on screen before it goes under, and it must be back on
  // top before the picture goes, so that every frame shows one or the other. While it's under, its new frames are
  // drawn over the picture, so a video keeps playing beneath the command bar and the add-task wave.
  const [still, setStill] = useState<{ tab: number; url: string } | null>(null);
  const picture = useRef<HTMLImageElement>(null);
  const moving = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!isTauri || !activeId) return hold(false);
    let live = true;
    let stopFrames: (() => void) | undefined;
    void (async () => {
      if (overlay && held()) {
        const url = await pageStill(activeId);
        if (!live) return void (url && URL.revokeObjectURL(url));
        if (url) {
          flushSync(() => setStill({ tab: activeId, url }));
          if (picture.current) await onScreen(picture.current, SHOWN_LIMIT);
          if (!live) return;
        }
      }
      await coverPage(overlay);
      if (!live) return;
      hold(false);
      if (overlay) {
        if (moving.current) stopFrames = pageLive(activeId, moving.current);
        return;
      }
      await nextPaint();
      if (live) setStill(null);
    })();
    return () => {
      live = false;
      stopFrames?.();
    };
  }, [overlay, activeId]);
  useEffect(() => () => void (still && URL.revokeObjectURL(still.url)), [still]);

  // Leaving the page hides the tab; it keeps running behind.
  useEffect(() => () => void (isTauri && layoutPage(null)), []);

  return (
    <div ref={area} className="relative min-h-0 flex-1 bg-background">
      {still && still.tab === activeId && (
        // The command bar zooms the picture (styles.css, .page-still). Below 100% the copy behind it fills the edge it leaves.
        <div className="page-still pointer-events-none absolute inset-0 overflow-hidden bg-size-[100%_100%] select-none" style={{ backgroundImage: `url("${still.url}")` }}>
          <img key={still.url} ref={picture} src={still.url} alt="" draggable={false} className="size-full" {...{ elementtiming: "page-still" }} />
          <canvas key={`${still.url} moving`} ref={moving} width={0} height={0} className="absolute inset-0 size-full" />
        </div>
      )}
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
