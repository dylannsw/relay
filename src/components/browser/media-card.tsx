import { memo, useEffect, useId, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  IconPictureInPicture,
  IconPlayerPauseFilled,
  IconPlayerPlayFilled,
  IconPlayerTrackNextFilled,
  IconPlayerTrackPrevFilled,
  IconX,
} from "@tabler/icons-react";
import { IconSwap } from "@/components/icon-swap";
import { BrowserFavicon } from "@/components/browser/favicon";
import { Button } from "@/components/ui/button";
import { FillBar } from "@/components/ui/fill-bar";
import { useSidebar } from "@/components/ui/sidebar";
import { clock } from "@/format";
import { smooth } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { localPng } from "@/browser/favicon";
import { useBrowserSelect, useSplitInFront } from "@/browser/store";
import { closeMedia, mediaButton, muteMedia, positionNow, refreshMedia, seekMedia, toggleMedia, useMediaElsewhere, type TabMedia } from "@/browser/media";
import { loadArtwork, loadIcon, youTubeThumbnail, type Art } from "@/browser/media-art";

/** Leaving the tab that's playing: the card waits this long, so flicking past other tabs doesn't raise it (Zen's delay). */
const LEAVE_MS = 500;
/** What was playing has stopped: the card waits this long, so it stays up between two tracks. */
const REST_MS = 3000;
const REREAD_MS = 5000;
const SEEK_STEP = 5;

/**
 * What's playing in a tab you're not looking at, at the foot of the sidebar above the divider, after the music
 * card of the user's Zen theme: the picture in a ring that fills as it plays, the title and the artist. The
 * pointer (or keyboard focus) opens it, lit in the picture's colours, onto a seek bar and the other buttons.
 * One card: the newest media; closing it shows the one before. It goes when the media stops, unless it was paused
 * from here, and what you paused before leaving its tab gets none. `covered`: the sidebar is showing Code or the
 * Library instead of the tabs, so the card is away until they're back.
 */
export const MediaCard = memo(function MediaCard({ browsing, covered, onOpen }: { browsing: boolean; covered: boolean; onOpen: (tab: number) => void }) {
  const front = useBrowserSelect((s) => (browsing && !s.drafting ? s.activeId : null));
  const beside = useSplitInFront(browsing)?.tabs.find((t) => t !== front);
  /** The tab whose card is up. */
  const [up, setUp] = useState<number | null>(null);
  const media = useMediaElsewhere(front, beside, up);
  const tab = media?.tab ?? null;
  useEffect(() => {
    if (tab === null) return setUp(null);
    void refreshMedia(tab);
    // (Another tab's takes the place of a card already up at once.)
    const timer = window.setTimeout(() => setUp(tab), LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [tab]);
  const stopped = !!media?.paused && !media.held;
  useEffect(() => {
    if (!stopped) return;
    const timer = window.setTimeout(() => setUp(null), REST_MS);
    return () => window.clearTimeout(timer);
  }, [stopped, tab]);
  return (
    <AnimatePresence initial={false}>
      {media && up !== null && !covered && (
        <motion.div
          key="media"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={smooth}
          // Clips the card as it comes and goes; the margins take back the footer's gap, which would otherwise jump
          // in with it, and the padding inside leaves room for the card's edge.
          className="-my-1 shrink-0 overflow-hidden px-2"
        >
          <div className="pt-1 pb-3"><Card media={media} onOpen={onOpen} /></div>
        </motion.div>
      )}
    </AnimatePresence>
  );
});

function Card({ media, onOpen }: { media: TabMedia; onOpen: (tab: number) => void }) {
  const page = useBrowserSelect((s) => s.tabs.find((t) => t.id === media.tab));
  const { open: sidebar, openMobile, isMobile } = useSidebar();
  const [open, setOpen] = useState(false);
  /** Where the seek bar is being dragged to, 0 to 1. */
  const [drag, setDrag] = useState<number | null>(null);
  const art = useArt(media, page);
  const position = usePosition(media, isMobile ? openMobile : sidebar);
  const { duration, paused } = media;
  const at = drag !== null && duration ? drag * duration : position;
  const played = duration ? at / duration : 0;

  // The page's title changes with the track.
  useEffect(() => void refreshMedia(media.tab), [media.tab, page?.title, page?.url]);

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const step = e.key === "ArrowRight" ? SEEK_STEP : e.key === "ArrowLeft" ? -SEEK_STEP : 0;
    if (!step || !(e.target as HTMLElement).matches("[role=slider]")) return;
    e.preventDefault();
    e.stopPropagation();
    seekMedia(media, position + step);
  };

  const sound = media.muted ? "muted" : paused ? "paused" : "playing";
  return (
    <section
      aria-label="Now playing"
      data-media-card=""
      data-open={open || undefined}
      onPointerEnter={() => setOpen(true)}
      onPointerLeave={() => setOpen(false)}
      onFocus={(e) => e.target.matches(":focus-visible") && setOpen(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}
      onKeyDown={onKeyDown}
      style={{ "--media-a": art?.glow?.[0] ?? "var(--brand)", "--media-b": art?.glow?.[1] ?? "var(--brand)" } as CSSProperties}
      className="corner-smooth smooth-shadow-ring-xs relative rounded-[10px] bg-background p-2 dark:bg-input/40"
    >
      <div className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          aria-label={`Go to ${media.title || "the tab that's playing"}`}
          onClick={() => onOpen(media.tab)}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-[7px] text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Picture art={art} page={page} played={played} dimmed={paused} />
          <span className="flex min-w-0 flex-1 flex-col">
            <bdi className="w-full truncate text-xs font-medium" title={media.title}>{media.title}</bdi>
            <bdi className="w-full truncate text-2xs text-muted-foreground">{media.artist}</bdi>
          </span>
        </button>
        {/* At rest the sound bars; open, the button. */}
        <span className="relative flex shrink-0">
          <SoundBars sound={sound} className={cn("pointer-events-none absolute inset-0 transition-opacity duration-200", open && "opacity-0")} />
          <CardButton label={paused ? "Play" : "Pause"} onClick={() => toggleMedia(media)} className={cn(!open && "opacity-0")}>
            <IconSwap>{paused ? <IconPlayerPlayFilled /> : <IconPlayerPauseFilled />}</IconSwap>
          </CardButton>
        </span>
      </div>
      <div inert={!open} className={cn("grid transition-[grid-template-rows,opacity] duration-300 ease-(--ease-out-soft)", open ? "grid-rows-[1fr]" : "grid-rows-[0fr] opacity-0")}>
        <div className="min-h-0 overflow-hidden">
          {/* The bar in the text's colour: the accent would fight the picture's. */}
          <div className="flex h-4 items-center gap-2 px-1 mt-2 text-2xs text-muted-foreground tabular-nums [--primary-foreground:var(--background)] [--primary:var(--foreground)]">
            {duration ? (
              <>
                <span>{clock(at)}</span>
                <FillBar seek label="Seek" value={played} onChange={setDrag} max={Math.round(duration)} now={Math.round(at)}
                  valueText={`${clock(at)} of ${clock(duration)}`} className="h-2 min-w-0 flex-1"
                  onCommit={() => { if (drag !== null) seekMedia(media, drag * duration); setDrag(null); }} />
                <span>-{clock(duration - at)}</span>
              </>
            ) : (
              <>
                <span className="h-px flex-1 bg-border" />
                Live
                <span className="h-px flex-1 bg-border" />
              </>
            )}
          </div>
          <div className="mt-1 flex items-center">
            <CardButton label={media.muted ? "Unmute" : "Mute"} disabled={media.muted === null} onClick={() => muteMedia(media)} className="mr-auto">
              <SoundBars sound={sound} />
            </CardButton>
            <CardButton label="Previous" disabled={!media.previous} onClick={() => mediaButton(media, "previous")}><IconPlayerTrackPrevFilled /></CardButton>
            <CardButton label="Next" disabled={!media.next} onClick={() => mediaButton(media, "next")}><IconPlayerTrackNextFilled /></CardButton>
            <CardButton label="Picture in picture" disabled={!media.pip} onClick={() => mediaButton(media, "pip")}><IconPictureInPicture /></CardButton>
            <CardButton label="Pause and close" onClick={() => closeMedia(media)}><IconX /></CardButton>
          </div>
        </div>
      </div>
    </section>
  );
}

function CardButton({ label, className, children, ...props }: { label: string; className?: string; children: ReactNode; disabled?: boolean; onClick: () => void }) {
  return (
    <Button type="button" variant="ghost" size="icon-2xs" aria-label={label} title={label} className={cn("size-7", className)} {...props}>
      {children}
    </Button>
  );
}

/** Each bar's height at rest, of the full 11px, and how long it takes to rise. */
const BARS = [[0.64, 0.55], [1, 0.68], [0.82, 0.5], [0.5, 0.74]];
const SoundBars = ({ sound, className }: { sound: "playing" | "paused" | "muted"; className?: string }) => (
  <span aria-hidden data-sound={sound} className={cn("sound-bars", className)}>
    {BARS.map(([rest, beat], i) => <i key={i} style={{ "--i": i, "--rest": rest, "--beat": `${beat}s` } as CSSProperties} />)}
  </span>
);

/** The artwork, or the site's icon on a tile in its colour, inside a ring that shows how far it has got. A new picture flips over. */
function Picture({ art, page, played, dimmed }: { art: Shown | null; page: Parameters<typeof BrowserFavicon>[0]["page"]; played: number; dimmed: boolean }) {
  const gradient = useId();
  const picture = art?.icon ? null : art?.src;
  return (
    <span className="relative flex size-[46px] shrink-0 items-center justify-center">
      <svg viewBox="0 0 46 46" aria-hidden className="absolute inset-0 size-full">
        <defs>
          <linearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" style={{ stopColor: "var(--media-a)" }} />
            <stop offset="1" style={{ stopColor: "var(--media-b)" }} />
          </linearGradient>
        </defs>
        {/* 38px of picture with a 7px corner, 2px clear all round, then the 2px ring. */}
        <rect x="1" y="1" width="44" height="44" rx="10" fill="none" strokeWidth="2" className="stroke-foreground/12" />
        {played > 0.002 && (
          <rect x="1" y="1" width="44" height="44" rx="10" fill="none" strokeWidth="2" strokeLinecap="round" pathLength="100"
            stroke={`url(#${gradient})`} strokeDasharray={`${Math.min(1, played) * 100} 100`} />
        )}
      </svg>
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={picture ?? "icon"}
          initial={{ rotateY: -90 }}
          animate={{ rotateY: [-90, 8, 0], transition: { duration: 0.38, times: [0, 0.75, 1], ease: [0.2, 0.8, 0.3, 1] } }}
          exit={{ rotateY: 90, transition: { duration: 0.2, ease: [0.55, 0, 1, 0.45] } }}
          style={{ transformPerspective: 240 }}
          className="flex size-[38px]"
        >
          <span className={cn("flex size-full items-center justify-center overflow-hidden rounded-[7px] transition-[opacity,filter] duration-200", dimmed && "opacity-75 saturate-75",
            !picture && "bg-[color-mix(in_oklab,var(--media-a)_24%,var(--background))]")}>
            {picture ? <img src={picture} alt="" draggable={false} className="size-full object-cover" /> : <BrowserFavicon page={page} />}
          </span>
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

type Shown = Art & { icon?: boolean };

/** The media's picture, else its tab's icon for the colours. The last one stays until the next has loaded. */
function useArt(media: TabMedia, page: { url: string; favicon: string | null } | undefined): Shown | null {
  const artwork = media.artwork ?? youTubeThumbnail(page?.url ?? "");
  const icon = localPng(page?.favicon) ? page.favicon : null;
  const [art, setArt] = useState<Shown | null>(null);
  useEffect(() => {
    let current = true;
    void (async () => {
      const picture: Shown | null = artwork ? await loadArtwork(artwork) : null;
      if (picture || !icon) return picture;
      const colours = await loadIcon(icon);
      return colours && { ...colours, icon: true };
    })().then((next) => current && setArt(next));
    return () => { current = false; };
  }, [artwork, icon]);
  return art;
}

/** Counts the seconds as it plays, and reads the page's own count again now and then. Neither while nobody can see it. */
function usePosition(media: TabMedia, visible: boolean): number {
  const [, tick] = useState(0);
  const running = visible && !media.paused;
  useEffect(() => {
    if (!running) return;
    const count = window.setInterval(() => { if (!document.hidden) tick((n) => n + 1); }, 1000);
    const read = window.setInterval(() => { if (!document.hidden) void refreshMedia(media.tab); }, REREAD_MS);
    return () => { window.clearInterval(count); window.clearInterval(read); };
  }, [running, media.tab]);
  return positionNow(media);
}
