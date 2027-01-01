import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { api, isTauri } from "@/api";
import { cn } from "@/lib/utils";
import { useTintMode } from "@/browser/site-color";
import { OPPOSITE, sideOf, type Side, type Split } from "@/browser/split";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { CycleArt } from "@/components/iso/cycle-art";
import { GLOBE } from "@/components/iso/globe";
import { BlockedPage } from "@/components/browser/blocked-page";
import { PanePicture } from "@/components/browser/pane-grip";
import { CARD_WIDTH, cardAnchor, cardLeft } from "@/browser/card-anchor";
import { onScreen } from "@/browser/on-screen";
import { activateRestored, command, coverPage, decide, drawPage, focusPane, hasPage, layoutPage, pageLive, pageStills, useBrowserSelect, usePageInFront, useTab, wakePane } from "@/browser/store";

/**
 * Menus, dialogs and the command bar portal to <body>. A page is a native layer drawn above all of
 * Relay's HTML, so while one of them is open the page goes beneath Relay, with a picture of it in its place
 * for them to dim and blur, until their dimming has gone too: the command bar goes before it does (tooltips
 * don't count: they're small and brief). A page's own right-click menu isn't one of these: it shows in a window of its own
 * above the live page (browser-menu.tsx, menu_layer.rs). A tab dragged in the sidebar is one: its card can be carried
 * out over the page (tab-drag.tsx), and so is a split's page dragged by its grip (pane-grip.tsx). The add-task wave counts too (`waving`): it can only bend what Relay itself draws.
 */
const OVERLAY = "[role=dialog], [role=alertdialog], [data-slot=dialog-overlay], [data-slot=alert-dialog-overlay], [data-tab-ghost], [data-pane-ghost], [data-radix-popper-content-wrapper]:not(:has([data-slot=tooltip-content]))";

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

const NO_STILLS: ReadonlyMap<number, string> = new Map();
const revoke = (stills: ReadonlyMap<number, string>) => stills.forEach((url) => URL.revokeObjectURL(url));
const tabsOf = (showing: string) => showing.split(",").filter(Boolean).map(Number);

/** Keys for the areas on screen, 0 or 1: a tab still there keeps the one it had, so that a page coming beside it, or the two changing over, leaves its area as it is. */
function areaKeys(last: ReadonlyMap<number | undefined, number>, panes: readonly (number | undefined)[]) {
  const free = [0, 1].filter((key) => !panes.some((tab) => last.get(tab) === key));
  return new Map(panes.map((tab) => [tab, last.get(tab) ?? free.shift()!]));
}

/** Half the gap between a split's two pages (styles.css, [data-place]). */
const HALF_GAP = 4;
/** The part of `area` that the page on `side` has. */
function halfOf(area: DOMRect, side: Side) {
  const { left, top, right, bottom } = area;
  const [x, y] = [(left + right) / 2, (top + bottom) / 2];
  return {
    left: side === "right" ? x + HALF_GAP : left,
    top: side === "bottom" ? y + HALF_GAP : top,
    right: side === "left" ? x - HALF_GAP : right,
    bottom: side === "top" ? y - HALF_GAP : bottom,
  };
}

/** Gives a page's picture the size its page had, for while its area is changing size round it (styles.css). */
function sizePicture(el: HTMLElement | null | undefined, size: { width: number; height: number } | undefined) {
  if (!el || !size) return;
  el.style.setProperty("--picture-w", `${size.width}px`);
  el.style.setProperty("--picture-h", `${size.height}px`);
}

/** What a tab's page is drawn over, and its picture while it's covered: the canvas has the frames since. */
interface Area { box: HTMLDivElement | null; picture: HTMLImageElement | null; moving: HTMLCanvasElement | null }

/**
 * The areas the pages on screen are drawn over (the tabs themselves are in the sidebar): one, under the frame's
 * own strip, or with a `split` two, side by side or one above the other, each a card with a `strip` of its own.
 */
export function BrowserPage({ split, strip }: { split?: Split; strip: (tab: number, side: Side) => ReactNode }) {
  const activeId = usePageInFront()?.id;
  useEffect(() => { if (activeId) activateRestored(); }, [activeId]);
  const beside = useTab(split?.tabs.find((id) => id !== activeId));
  useEffect(() => { if (isTauri && beside?.unloaded) wakePane(beside.id); }, [beside?.id, beside?.unloaded]);
  const prompt = useBrowserSelect(s => s.prompt);
  const panes: readonly (number | undefined)[] = split?.tabs ?? [activeId];
  /** The tabs whose pages are on screen, as text so that it changes only when they do. */
  const showing = useBrowserSelect((s) => panes.filter((id) => hasPage(s.tabs.find((t) => t.id === id))).join());
  const overlay = useOverlay(isTauri && !!showing);
  const paneDrag = useBrowserSelect((s) => (s.paneDrag && split?.tabs.includes(s.paneDrag.tab) ? s.paneDrag : undefined));
  const [beneath, setBeneath] = useState(!isTauri);
  /** A page being dragged, once the pages are beneath Relay: until then they're above anything it draws. */
  const drag = beneath ? paneDrag : undefined;
  const placeOf = (tab: number | undefined): Side | undefined => (split && tab !== undefined ? sideOf(split, tab) : undefined);
  const places = panes.map(placeOf).join();
  const keys = useRef<ReadonlyMap<number | undefined, number>>(new Map());
  keys.current = areaKeys(keys.current, panes);
  const tint = useTintMode();
  useEffect(() => {
    if (!isTauri) return;
    const update = () => void api.browser.watchScroll(!!showing && tint === "scroll" && !overlay && !document.hidden);
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      document.removeEventListener("visibilitychange", update);
      void api.browser.watchScroll(false);
    };
  }, [showing, tint, overlay]);
  const areas = useRef(new Map<number, Area>());
  const whole = useRef<HTMLDivElement>(null);
  /** The size each page was last laid out at, CSS pixels. */
  const laid = useRef(new Map<number, { width: number; height: number }>());
  /** One part of tab `id`'s area, as it comes and goes. */
  const part = <K extends keyof Area>(id: number | undefined, key: K) => (el: Area[K]) => {
    if (id === undefined) return;
    const area = areas.current.get(id) ?? { box: null, picture: null, moving: null };
    area[key] = el;
    areas.current.set(id, area);
    return () => {
      area[key] = null as Area[K];
      if (!area.box && areas.current.get(id) === area) areas.current.delete(id);
    };
  };

  // A request shows as a small card in the layer over the live page, as other browsers show theirs. Only
  // where the layer isn't up (it's made with the first tab) does it fall back to a dialog, which takes the
  // page away.
  const [inDialog, setInDialog] = useState<number>();
  const requestId = prompt && panes.includes(prompt.tab) ? prompt.request : undefined;
  useEffect(() => {
    if (requestId === undefined || !prompt) return;
    const box = areas.current.get(prompt.tab)?.box;
    const rect = box?.getBoundingClientRect();
    if (!isTauri || !rect) return setInDialog(requestId);
    let live = true;
    // It hangs where the site settings card does, under the address bar.
    const at = cardAnchor(box?.closest("[data-pane]")?.querySelector("[data-address-bar]")) ?? { right: rect.left + 12 + CARD_WIDTH, y: rect.top + 12 };
    api.browser.showPrompt({ request: requestId, origin: prompt.origin, description: prompt.description, x: cardLeft(at.right), y: at.y })
      .then(shown => { if (live && !shown) setInDialog(requestId); })
      .catch(() => { if (live) setInDialog(requestId); });
    return () => { live = false; };
  }, [requestId]);

  // Places each page over its area, in physical pixels, and follows it as the window resizes. Nothing slides the
  // areas (the Library opens inside the sidebar), so a page only ever moves when the layout really changes.
  useLayoutEffect(() => {
    if (!isTauri) return;
    const placed = tabsOf(showing).flatMap((tab) => {
      const el = areas.current.get(tab)?.box;
      return el ? [{ tab, el, frame: el.closest(".frame") }] : [];
    });
    if (!placed.length) {
      void layoutPage(null);
      return;
    }
    // (Sent only when it moved: the observer and the window's resize event both fire on a resize.)
    let last = "";
    const place = () => {
      const dpr = window.devicePixelRatio;
      const pages = placed.map(({ tab, el, frame }) => {
        let r: { left: number; top: number; right: number; bottom: number } = el.getBoundingClientRect();
        const side = placeOf(tab);
        // Let go of, the areas glide to their new places, and the pages are there at once.
        if (drag && side) {
          const half = halfOf(whole.current!.getBoundingClientRect(), side);
          r = { ...half, top: half.top + r.top - el.parentElement!.getBoundingClientRect().top };
        }
        laid.current.set(tab, { width: r.right - r.left, height: r.bottom - r.top });
        const x = Math.round(r.left * dpr);
        const y = Math.round(r.top * dpr);
        const radius = Math.round((parseFloat(frame ? getComputedStyle(frame).borderBottomLeftRadius : "") || 0) * dpr);
        return { tab, x, y, radius, width: Math.round(r.right * dpr) - x, height: Math.round(r.bottom * dpr) - y };
      });
      const key = JSON.stringify(pages);
      if (key === last) return;
      last = key;
      void layoutPage(pages);
    };
    place();
    const observer = new ResizeObserver(place);
    for (const { el } of placed) observer.observe(el);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
    // (Measured afresh after a drag.)
  }, [showing, places, !drag]);

  // Covered, the pages go beneath Relay's webview, still rendered (not hidden: a hidden WebView2 shows
  // a blank frame when shown again). A page's picture must be on screen before it goes under, and it must be back on
  // top before the picture goes, so that every frame shows one or the other. While it's under, its new frames are
  // drawn over the picture, so a video keeps playing beneath the command bar and the add-task wave.
  const [stills, setStills] = useState<ReadonlyMap<number, string>>(NO_STILLS);
  useEffect(() => {
    const tabs = tabsOf(showing);
    if (!isTauri) return;
    if (!tabs.length) return hold(false);
    if (!overlay) setBeneath(false);
    let live = true;
    const stopFrames: (() => void)[] = [];
    void (async () => {
      if (overlay && held()) {
        const taken = await pageStills(tabs);
        if (!live) return revoke(taken);
        if (taken.size) {
          flushSync(() => setStills(taken));
          for (const tab of taken.keys()) sizePicture(areas.current.get(tab)?.picture, laid.current.get(tab));
          await Promise.all([...taken.keys()].map((tab) => {
            const picture = areas.current.get(tab)?.picture;
            return picture && onScreen(picture, SHOWN_LIMIT);
          }));
          if (!live) return;
        }
      }
      await coverPage(overlay);
      if (!live) return;
      hold(false);
      if (overlay) {
        setBeneath(true);
        for (const tab of tabs) {
          const moving = areas.current.get(tab)?.moving;
          if (moving) stopFrames.push(pageLive(tab, moving, (frame) => { if (fits(tab, frame)) sizePicture(moving, laid.current.get(tab)); }));
        }
        return;
      }
      await nextPaint();
      if (live) setStills(NO_STILLS);
    })();
    return () => {
      live = false;
      stopFrames.forEach((stop) => stop());
    };
  }, [overlay, showing]);
  useEffect(() => () => revoke(stills), [stills]);

  /** Whether a picture is of tab `tab`'s page at the size it's laid out at now, by its shape. */
  const fits = (tab: number, { width, height }: { width: number; height: number }) => {
    const size = laid.current.get(tab);
    return !!size && Math.abs((width / height) * (size.height / size.width) - 1) < 0.015;
  };
  // Dragged to where the two have other sizes, the pages are drawn again as they come out there.
  useEffect(() => {
    if (!isTauri || !drag) return;
    let live = true;
    for (const tab of tabsOf(showing)) {
      const { moving, picture } = areas.current.get(tab) ?? {};
      const size = laid.current.get(tab);
      const shown = moving?.width ? moving : picture;
      if (!moving || !size || shown?.style.getPropertyValue("--picture-w") === `${size.width}px`) continue;
      void drawPage(tab, moving, (frame) => {
        if (!fits(tab, frame)) return false;
        sizePicture(moving, size);
        return true;
      }, () => live);
    }
    return () => { live = false; };
  }, [places, !drag]);

  // Leaving the page hides the tabs; they keep running behind.
  useEffect(() => () => void (isTauri && layoutPage(null)), []);

  return (
    <div ref={whole} data-page-area="" data-pane-drag={drag?.phase} className="relative flex min-h-0 flex-1">
      {/* (In the order of their keys, wherever they are: moved in the document, an area wouldn't glide.) */}
      {[...panes].sort((a, b) => keys.current.get(a)! - keys.current.get(b)!).map((tab) => {
        const place = placeOf(tab);
        const card = place && tab !== undefined;
        const still = tab !== undefined && stills.get(tab);
        return (
          <section key={keys.current.get(tab)} data-dragged={(card && tab === drag?.tab) || undefined} data-pane={card ? tab : undefined} data-place={place}
            onPointerDownCapture={card ? () => focusPane(tab) : undefined}
            className={cn("flex min-w-0 flex-1 basis-0 flex-col", card && "frame smooth-shadow-ring-sm overflow-hidden rounded-[10px] bg-background")}>
            {card && strip(tab, place)}
            <div ref={part(tab, "box")} className="pane-page relative min-h-0 flex-1 bg-background">
              {still && (
                // The command bar zooms the picture (styles.css, .page-still). Below 100% the copy behind it fills the edge it leaves.
                <div className="page-still pointer-events-none absolute inset-0 overflow-hidden bg-cover select-none" style={{ backgroundImage: `url("${still}")` }}>
                  <img key={still} ref={part(tab, "picture")} src={still} alt="" draggable={false} className="size-full object-cover object-left-top" {...{ elementtiming: "page-still" }} />
                  <canvas key={`${still} moving`} ref={part(tab, "moving")} width={0} height={0} className="absolute inset-0 size-full object-cover object-left-top" />
                </div>
              )}
              <PageMessage tab={tab} />
            </div>
          </section>
        );
      })}
      {drag?.phase === "held" && drag.to && (
        <div aria-hidden data-place={OPPOSITE[placeOf(drag.tab)!]} className="pane-zone">
          <div data-to={drag.to} data-kind="split" data-active="" className="drop-zone menu-glass"><div className="drop-zone-line" /></div>
        </div>
      )}
      {paneDrag && <PanePicture still={stills.get(paneDrag.tab)} shown={drag?.phase === "held"} />}
      {prompt && requestId !== undefined && inDialog === requestId && (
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
    </div>
  );
}

/** What shows where there's no page: a tab that stopped working, a blocked page's warning, or the new tab page (no `tab`). */
function PageMessage({ tab }: { tab?: number }) {
  const page = useTab(tab);
  if (page?.failed) {
    return (
      <Empty className="h-full">
        <EmptyHeader>
          <EmptyTitle>This tab stopped working</EmptyTitle>
          <EmptyDescription>Reload the page or enter a new web address.</EmptyDescription>
          {/^https?:/.test(page.url) && <button className="underline" onClick={() => command("reload", page.id)}>Try again</button>}
        </EmptyHeader>
      </Empty>
    );
  }
  if (page?.blocked) return <BlockedPage page={page} problem={page.blocked} />;
  if (tab !== undefined) return null;
  return (
    <Empty className="h-full">
      <EmptyHeader>
        <EmptyMedia variant="illustration">
          <CycleArt cycle={GLOBE} />
        </EmptyMedia>
        <EmptyTitle>New Tab</EmptyTitle>
        <EmptyDescription>Go anywhere. Search or type an address at the top.</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
