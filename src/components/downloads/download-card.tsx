import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { IconFile, IconShieldX, IconX } from "@tabler/icons-react";
import type { BrowserDownload } from "@/api";
import { bytes, clockTime } from "@/format";
import { IconSwap } from "@/components/icon-swap";
import { useSidebar } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import { dismissDownload, useDownloads } from "@/downloads/store";
import { setLibrary, useLibrary } from "@/library/store";
import { Tip } from "@/components/tip";

const SETTLED_MS = 10000;

/*
 * Stacking as Relay's toasts do (Sonner 2's defaults, which Relay's Toaster keeps): each older card rises
 * 14px behind the one in front and shrinks by 5%, with its contents hidden, and three show at most.
 * Hovering (or focusing) the stack spreads it out 14px apart. Moves take Sonner's 400ms, eased the same.
 */
const GAP = 14;
const VISIBLE = 3;
const SCALE_STEP = 0.05;
const MOTION = "transform 400ms ease, opacity 400ms ease, height 400ms ease";

function detail(row: BrowserDownload) {
  // The card is narrow: a percentage says more than two sizes would fit.
  const progress = row.total > 0 ? Math.min(100, Math.round((row.received / row.total) * 100)) + "%" : bytes(row.received);
  if (row.status === "active") return [progress, row.speed > 0 && bytes(row.speed) + "/s"].filter(Boolean).join(" — ");
  if (row.status === "paused") return "Paused — " + progress;
  const what = row.status === "completed" ? bytes(row.received)
    : row.status === "blocked" ? "Blocked by Windows security"
    : row.status === "failed" ? "Interrupted" : "Canceled";
  return [what, row.host, clockTime(row.started)].filter(Boolean).join(" — ");
}

const isLive = (row: BrowserDownload) => row.status === "active" || row.status === "paused";

/**
 * The downloads at the foot of the sidebar, as Zen shows them: the file, then its size, where it came
 * from and when. A download in progress shows how far it is. Several stack like Relay's toasts, newest
 * in front; hovering the stack spreads them out over the tabs above. Clicking one opens the Library's
 * Downloads, and each leaves ten seconds after its download settles (not while the pointer is on the stack).
 */
export function DownloadCard() {
  const { shown } = useDownloads();
  // The Library has the sidebar (its Downloads lists these anyway).
  const { open: covered } = useLibrary();
  const { open, isMobile, openMobile } = useSidebar();
  const [expanded, setExpanded] = useState(false);
  const [heights, setHeights] = useState<Record<string, number>>({});
  const visible = !covered && (isMobile ? openMobile : open);

  // A stack of one has nothing to spread; the next one to arrive should land collapsed.
  useEffect(() => {
    if (shown.length <= 1) setExpanded(false);
  }, [shown.length]);

  // Not under the Library: its Downloads section lists these, and its list needs the room. (Their timers wait.)
  if (!shown.length || covered) return null;
  // A card that has just arrived is measured before paint; until then it borrows the height of one
  // already measured, so the cards behind never start from nothing and grow back.
  const known = shown.map((r) => heights[r.id]).find((h) => h !== undefined) ?? 0;
  const measured = (row: BrowserDownload) => heights[row.id] ?? known;
  const front = measured(shown[0]);
  // Room above the front card for the ones peeking out behind it, so a collapsed stack covers no tab:
  // the backmost one rises GAP·k and, scaled about its centre, its top comes down by half its shrink.
  const behind = Math.min(shown.length, VISIBLE) - 1;
  // Rounded up, so the backmost card's top edge never pokes past the room into the tab list.
  const peek = Math.ceil(GAP * behind - (SCALE_STEP * behind * front) / 2);

  return (
    <div
      onPointerEnter={() => shown.length > 1 && setExpanded(true)}
      onPointerLeave={() => setExpanded(false)}
      onFocus={() => shown.length > 1 && setExpanded(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setExpanded(false)}
      // Above the tab list it spreads over: later in the sidebar than its scroll area, and lifted over it.
      data-download-stack=""
      className="relative z-10 mx-2 mb-2 shrink-0"
      style={{ paddingTop: peek, transition: "padding-top 400ms ease" }}
    >
      {shown.map((row, i) => {
        let offset = 0;
        for (let j = 0; j < i; j++) offset += measured(shown[j]) + GAP;
        return (
          <Card
            key={row.id}
            row={row}
            index={i}
            count={shown.length}
            expanded={expanded}
            offset={offset}
            height={i === 0 ? undefined : expanded ? measured(row) : front}
            paused={expanded || !visible || i >= VISIBLE}
            onHeight={(h) => setHeights((m) => (m[row.id] === h ? m : { ...m, [row.id]: h }))}
          />
        );
      })}
    </div>
  );
}

interface CardProps {
  row: BrowserDownload;
  index: number;
  count: number;
  expanded: boolean;
  /** How far up it sits when the stack is spread: the heights of the newer cards and the gaps between. */
  offset: number;
  /** Its box's height, for the cards behind the front one: the front card's while tucked, its own once spread. */
  height: number | undefined;
  /** The stack is spread under the pointer: no card leaves meanwhile. */
  paused: boolean;
  onHeight: (height: number) => void;
}

function Card({ row, index, count, expanded, offset, height, paused, onHeight }: CardProps) {
  const content = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState(false);
  const live = isLive(row);
  const isFront = index === 0;
  const hidden = index >= VISIBLE;
  const tucked = !isFront && !expanded;

  // The contents' natural height (they are not stretched with the box), which the stack's offsets and the tucked cards' heights are made of.
  useLayoutEffect(() => {
    const el = content.current;
    if (!el) return;
    // The used height, fractional and untransformed (offsetHeight rounds, and the box may be scaled).
    const measure = () => onHeight(parseFloat(getComputedStyle(el).height));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // A lone card waits while the pointer is on it; a stack waits as a whole while spread.
  useEffect(() => {
    if (live || paused || hover) return;
    let timer: number | undefined;
    const update = () => {
      window.clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(() => dismissDownload(row.id), SETTLED_MS);
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [row.id, live, paused, hover]);

  const percent = row.total > 0 ? Math.min(100, Math.round((row.received / row.total) * 100)) : undefined;
  // The front card stays in the flow, so a lone card sits exactly where it always has; the rest are laid
  // over it from the bottom, risen and shrunk while tucked, or at their offset once the stack spreads.
  const style: CSSProperties = {
    zIndex: count - index,
    transition: MOTION,
    transform: isFront ? undefined
      : expanded ? `translateY(${-offset}px)`
      : `translateY(${-GAP * index}px) scale(${1 - SCALE_STEP * index})`,
    height,
    opacity: hidden ? 0 : 1,
    pointerEvents: hidden ? "none" : undefined,
  };
  return (
    <div
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      // Opaque underneath in the sidebar's colour, so the card looks as it does on the sidebar even over
      // the card behind it or the tabs it spreads over. The bridge below a spread card keeps the pointer
      // on the stack across the gap.
      className={cn(
        "group/card corner-smooth relative rounded-[10px] bg-sidebar",
        isFront ? "animate-in slide-in-from-bottom-2 duration-300 ease-(--ease-out-soft) motion-reduce:animate-none" : "absolute inset-x-0 bottom-0",
        !isFront && expanded && "after:absolute after:inset-x-0 after:top-full after:h-[14px]",
      )}
      style={style}
      inert={tucked || hidden || undefined}
    >
      <Tip label={row.name} cut align="start">
        <button
          type="button"
          onClick={() => { if (!live) dismissDownload(row.id); setLibrary(true, "downloads"); }}
          className={cn("corner-smooth smooth-shadow-ring-xs block w-full min-w-0 overflow-hidden rounded-[10px] bg-background text-left dark:bg-input/40", !isFront && "h-full")}
        >
          <div
            ref={content}
            className={cn("flex min-w-0 items-center gap-2.5 py-2 pr-8 pl-2.5 transition-opacity duration-400 ease-[ease]", tucked && "opacity-0")}
          >
            <IconSwap>{live ? (
              <svg viewBox="0 0 24 24" role="progressbar" aria-label={row.name} aria-valuenow={percent}
                className={cn("size-5 shrink-0 -rotate-90", row.status === "active" ? "text-(--brand)" : "text-muted-foreground", row.status === "active" && percent === undefined && "motion-safe:animate-spin")}>
                <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2.5" opacity=".2" />
                <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" pathLength="100" strokeDasharray={`${percent ?? 28} 100`} />
              </svg>
            ) : row.status === "blocked" ? <IconShieldX className="size-5 shrink-0 text-destructive" />
              : <IconFile className="size-5 shrink-0 text-muted-foreground" />}</IconSwap>
            <span className="flex min-w-0 flex-1 flex-col">
              <bdi className="w-full truncate text-xs font-medium">{row.name}</bdi>
              <span className="w-full truncate text-[11px] text-muted-foreground">{detail(row)}</span>
            </span>
          </div>
        </button>
      </Tip>
      {!live && !tucked && (
        <button
          type="button"
          aria-label="Dismiss"
          onClick={() => dismissDownload(row.id)}
          className="absolute top-1/2 right-1.5 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-tint-hover group-focus-within/card:opacity-100 group-hover/card:opacity-100"
        >
          <IconX className="size-4" />
        </button>
      )}
    </div>
  );
}
