import { useLayoutEffect, useRef, useState } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { useTasks, useTasksState } from "@/tasks/store";
import { useTodayEvents } from "@/calendar/events";
import { useCalendars } from "@/calendar/store";
import { clockTime } from "@/format";
import { currentHaloPalette } from "@/halo";
import { playShockwave } from "@/lib/sfx";
import { cn } from "@/lib/utils";
import type { Account } from "@/types";
import { BANNER_HEIGHTS, HomeBanner } from "./home-banner";
import { HomeOverview } from "./home-overview";
import { HomePlanet, type HomePlanetHandle } from "./home-planet";
import { greetingName, HomeWelcome } from "./home-welcome";
import { TaskComposer } from "./task-composer";

/** Width of Home's centred column (the greeting, the overview and the add-task box). */
const COLUMN = "mx-auto w-[min(100%-3rem,56rem)]";

/**
 * Relay's home page. The greeting and overview sit centred between the top of the page and the
 * add-task box, which is pinned to the bottom; the banner fills the space above them and has
 * faded out by the time it reaches the greeting. On a short window the page scrolls and the
 * banner keeps a minimum height.
 *
 * With the planet for a background (Settings), it's drawn behind the whole page, the greeting and overview sit
 * midway between the top of the page and the add-task box, the overview casts a shadow over the planet, the box
 * is frosted, and adding a task sends a ripple through the dots in place of the glow.
 */
export function HomePage({ accounts, onOpenTasks, onOpenCalendar, onOpenMail, onTaskAdded }: {
  accounts: Account[];
  onOpenTasks: () => void;
  onOpenCalendar: () => void;
  onOpenMail: () => void;
  /** A task was added from the box (at this rect): the window-wide glow starts there. */
  onTaskAdded: (origin: DOMRect) => void;
}) {
  const t = useTasks();
  const { config } = useTasksState();
  const planet = config?.homeBackground === "planet";
  const planetScene = useRef<HomePlanetHandle>(null);
  const composer = useRef<HTMLDivElement>(null);
  const greeting = useRef<HTMLDivElement>(null);
  const overview = useRef<HTMLDivElement>(null);
  const space = useRef<HTMLDivElement>(null);
  const today = useTodayEvents();
  const cal = useCalendars();
  const calendarConnected = accounts.some((a) => a.calendarAccess) || cal.calendars.some((c) => c.isFeed);
  const now = Date.now();
  // The next event still to start today (all-day ones don't count as "next").
  const next = today.find((e) => !e.allDay && e.start >= now);
  const ready = t.status === "ready";
  const unread = accounts.reduce((n, a) => n + a.unreadCount, 0);
  const scroller = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);

  // The scroll area's own height, so its content can fill it (the banner takes the rest).
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const fit = () => setHeight(el.clientHeight);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [t.status]);

  if (t.status === "loading") {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    );
  }

  // The glow's setting (off, or a colour) also says whether there's a ripple.
  const ripple = (origin: DOMRect) => {
    if (!currentHaloPalette()) return;
    playShockwave();
    planetScene.current?.ripple(origin);
  };

  return (
    <div className="relative flex h-full flex-col">
      {planet && (
        <HomePlanet
          key={t.status} // The add-task box it's laid out round is another height until the tasks load.
          ref={planetScene}
          composer={composer}
          greeting={greeting}
          overview={overview}
          space={space}
          turns={config.planetTurns}
          stars={config.planetStars}
          clock={config.planetClock}
        />
      )}
      <ScrollArea ref={scroller} className="min-h-0 flex-1">
        <div className="flex flex-col" style={{ minHeight: height || undefined }}>
          {/* The banner reaches 2.5rem under the greeting (where its fade is faintest). The size
              chosen in Settings (S/M/L) sets how much of the spare room it takes, so the greeting and
              overview sit lower the taller it is. */}
          {planet ? <div className="min-h-[30px] flex-1" /> : <HomeBanner className={BANNER_HEIGHTS[config?.bannerHeight ?? "m"]} />}
          <div className={cn(COLUMN, "relative flex flex-col gap-6", !planet && "-mt-10")}>
            <HomeWelcome ref={greeting} name={greetingName(t.displayName, accounts.map((a) => a.displayName))} />
            <div ref={overview}>
              <HomeOverview
                stats={ready ? t.stats : null}
                dateFormat={t.settings.dateFormat}
                heatColor={t.settings.heatmapColor}
                unread={unread}
                accounts={accounts.length}
                accountsWithUnread={accounts.filter((a) => a.unreadCount > 0).length}
                onOpenTasks={onOpenTasks}
                onOpenMail={onOpenMail}
                events={
                  calendarConnected
                    ? {
                        count: today.length,
                        next: next
                          ? `Next: ${next.title} at ${clockTime(next.start)}`
                          : today.length
                            ? "Nothing else today"
                            : "A free day",
                      }
                    : null
                }
                onOpenCalendar={onOpenCalendar}
              />
            </div>
          </div>
          {/* Shares the spare room with the banner above (which takes more; the planet's empty space takes the
              same), keeping the overview off the add-task box (never closer than 30px to it). */}
          <div ref={space} className="min-h-[30px] flex-1" />
        </div>
      </ScrollArea>
      <div ref={composer} className="shrink-0 pb-4">
        <TaskComposer
          className={COLUMN}
          sections={t.addSections}
          ready={ready}
          vaultPath={t.vaultPath}
          frosted={planet}
          onAdded={planet ? ripple : onTaskAdded}
        />
      </div>
    </div>
  );
}
