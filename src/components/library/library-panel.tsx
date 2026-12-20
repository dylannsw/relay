import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IconArrowBackUp, IconArrowLeft, IconFile, IconFolder, IconPlayerPause, IconPlayerPlay, IconRefresh, IconShieldX, IconTrash, IconWorld, IconX } from "@tabler/icons-react";
import { api, errorText, type BrowserDownload, type DownloadAction } from "@/api";
import type { HistoryVisit } from "@/types";
import { siteLabel } from "@/browser/address";
import { localPng } from "@/browser/favicon";
import { openTab } from "@/browser/store";
import { refreshLibrary, setLibrary, useLibrary } from "@/library/store";
import { cn } from "@/lib/utils";
import { bytes } from "@/format";
import historySprite from "@/assets/zen/library-history-sprite.svg?raw";
import downloadsSprite from "@/assets/zen/library-downloads-sprite.svg?raw";
import { Sprite, type SpriteCue } from "@/components/library/sprite";
import { SidebarBrand } from "@/components/title-bar";
import { SidebarHoverPill } from "@/components/sidebar-hover-pill";
import { SearchField } from "@/components/search-field";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuSub,
  ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";

/** Rows asked for at a time; the list asks for the next page when its end scrolls into view. */
const PAGE = 50;
const HOUR = 3_600_000;

/** What the tab's menu clears, as Zen offers it. */
const CLEAR_RANGES: { label: string; since: () => number | null }[] = [
  { label: "Last Hour", since: () => Date.now() - HOUR },
  { label: "Last 12 Hours", since: () => Date.now() - 12 * HOUR },
  { label: "Today", since: () => new Date().setHours(0, 0, 0, 0) },
  { label: "Last Week", since: () => Date.now() - 7 * 24 * HOUR },
  { label: "Last Month", since: () => Date.now() - 30 * 24 * HOUR },
  { label: "Everything", since: () => null },
];

const dayStart = (at: number) => new Date(at).setHours(0, 0, 0, 0);
const dayAgo = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
const dateOnly = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const dateAndTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** A day's heading, as Zen words it: Today, Yesterday, 3 days ago, then the date from a week back. */
function dayLabel(day: number) {
  const ago = Math.round((dayStart(Date.now()) - day) / 86_400_000);
  const text = ago <= 6 ? dayAgo.format(-ago, "day") : dateOnly.format(day);
  return text.charAt(0).toLocaleUpperCase() + text.slice(1);
}

/** The panel that slides over the sidebar (library/store.ts): a rail of sections beside the section's own list. */
export function LibraryPanel({ onBrowse }: { onBrowse: () => void }) {
  const { open, shown, tab } = useLibrary();
  // Escape closes the panel, from wherever focus is. The search field keeps the key while it has text to
  // clear, and a menu or dialog that is open has it first.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("[role=dialog], [role=alertdialog], [role=menu]")) setLibrary(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  return (
    <div
      data-library=""
      data-shown={shown || undefined}
      inert={!open}
      className="fixed inset-y-0 left-0 flex bg-sidebar text-sidebar-foreground"
      style={{
        width: "var(--library-width)",
        transform: "translateX(calc(-100% * (1 - var(--library))))",
        visibility: shown ? "visible" : "hidden",
      }}
    >
      <Rail />
      <div className="flex min-w-0 flex-1 flex-col">
        <div data-tauri-drag-region className="h-(--window-strip-height) shrink-0" />
        {shown && (tab === "history" ? <HistorySection onBrowse={onBrowse} /> : <DownloadsSection onBrowse={onBrowse} />)}
      </div>
    </div>
  );
}

function Rail() {
  const { tab } = useLibrary();
  const [cue, setCue] = useState<SpriteCue>(null);
  useEffect(() => {
    setCue((c) => ({ kind: "play", n: (c?.n ?? 0) + 1 }));
  }, [tab]);
  const tabStyle = "flex flex-col items-center gap-1 rounded-[10px] px-3 py-4 text-[12px] font-medium [--sprite-fill:transparent] [--sprite-stroke:currentColor] hover:bg-tint-hover aria-[current=page]:bg-sidebar-accent aria-[current=page]:[--sprite-fill:color-mix(in_srgb,var(--brand),white_60%)] aria-[current=page]:[--sprite-stroke:var(--brand)] dark:aria-[current=page]:[--sprite-fill:color-mix(in_srgb,var(--brand),black_60%)]";
  const [clearing, setClearing] = useState<(typeof CLEAR_RANGES)[number] | null>(null);
  const clear = async () => {
    const range = clearing;
    setClearing(null);
    if (!range) return;
    try {
      await api.history.clear(range.since());
      refreshLibrary();
      toast.success("History cleared");
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  return (
    <nav aria-label="Library" className="relative grid w-27.5 shrink-0 grid-rows-[1fr_auto_1fr]">
      <SidebarBrand />
      <div className="flex flex-col gap-2 px-2.5">
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <button
              type="button"
              aria-current={tab === "history" ? "page" : undefined}
              onClick={() => setLibrary(true, "history")}
              className={tabStyle}
            >
              <Sprite svg={historySprite} size={20} cue={tab === "history" ? cue : null} />
              History
            </button>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuSub>
              <ContextMenuSubTrigger>Clear History</ContextMenuSubTrigger>
              <ContextMenuSubContent>
                {CLEAR_RANGES.map((range, i) => (
                  <Fragment key={range.label}>
                    {i === CLEAR_RANGES.length - 1 && <ContextMenuSeparator />}
                    <ContextMenuItem onSelect={() => setClearing(range)}>{range.label}</ContextMenuItem>
                  </Fragment>
                ))}
              </ContextMenuSubContent>
            </ContextMenuSub>
          </ContextMenuContent>
        </ContextMenu>
        <button type="button" aria-current={tab === "downloads" ? "page" : undefined}
          onClick={() => setLibrary(true, "downloads")} className={tabStyle}>
          <Sprite svg={downloadsSprite} size={20} cue={tab === "downloads" ? cue : null} />
          Downloads
        </button>
      </div>
      <div className="self-end px-3.5 pb-4">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon" aria-label="Close Library" onClick={() => setLibrary(false)}>
              <IconArrowLeft className="size-5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top">Close Library</TooltipContent>
        </Tooltip>
      </div>
      <AlertDialog open={!!clearing} onOpenChange={(o) => !o && setClearing(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear history?</AlertDialogTitle>
            <AlertDialogDescription>
              The pages you visited in this time frame will be forgotten. This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void clear()}>Clear history</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </nav>
  );
}

function DownloadsSection({ onBrowse }: { onBrowse: () => void }) {
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<BrowserDownload[] | null>(null);
  const [confirming, setConfirming] = useState<BrowserDownload | null>(null);
  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    // Subscribe before reading the list so a completion during startup wins over the snapshot.
    const load = async () => {
      let loading = true;
      const updates = new Map<string, BrowserDownload>();
      stop = await api.downloads.onChange((row) => {
        if (disposed) return;
        if (loading) updates.set(row.id, row);
        else setRows((prev) => {
          if (!prev) return [row];
          const i = prev.findIndex((r) => r.id === row.id);
          if (i < 0) return [row, ...prev].sort((a, b) => b.started - a.started);
          const next = prev.slice();
          next[i] = row;
          return next;
        });
      });
      if (disposed) return stop();
      const snapshot = await api.downloads.list();
      if (disposed) return;
      for (const row of snapshot) if (!updates.has(row.id)) updates.set(row.id, row);
      loading = false;
      setRows([...updates.values()].sort((a, b) => b.started - a.started));
      updates.clear();
    };
    void load().catch((e) => {
      if (!disposed) {
        setRows([]);
        toast.error(errorText(e));
      }
    });
    return () => { disposed = true; stop?.(); };
  }, []);

  const act = async (row: BrowserDownload, action: DownloadAction) => {
    try {
      const url = await api.downloads.action(row.id, action);
      if (action === "remove") setRows((prev) => prev?.filter((r) => r.id !== row.id) ?? null);
      if (action === "retry" && url) {
        setLibrary(false);
        onBrowse();
        await openTab(url);
      }
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  const term = query.trim().toLowerCase();
  const matches = rows?.filter((row) => (row.name + " " + row.host).toLowerCase().includes(term));
  return (
    <section aria-label="Downloads" className="flex min-w-0 flex-1 flex-col">
      <div className="px-3.5 pt-4 pb-2">
        <SearchField autoFocus value={query} onValueChange={setQuery} placeholder="Search Downloads…" aria-label="Search Downloads" />
      </div>
      <ScrollArea className="flex-1" viewportClassName="px-2.5 pb-2.5">
        {!matches ? <div className="flex justify-center py-3"><Spinner /></div> : !matches.length ? (
          <Empty className="flex-none px-3 py-8">
            <EmptyHeader><EmptyDescription>{term ? "No downloads found" : "Files you download will show up here."}</EmptyDescription></EmptyHeader>
          </Empty>
        ) : (
          <div className="relative isolate flex flex-col gap-1">
            <SidebarHoverPill rows="[data-download-row]" className="rounded-xl bg-tint-hover dark:bg-accent/60 motion-reduce:transition-opacity!" />
            {matches.map((row, i) => (
              <Fragment key={row.id}>
                {(!i || dayStart(matches[i-1].started) !== dayStart(row.started)) && (
                  <h3 className="px-2 pt-2.5 pb-1 text-xs font-semibold text-muted-foreground">{dayLabel(dayStart(row.started))}</h3>
                )}
                <DownloadRow row={row} act={(action) => void act(row, action)} ask={() => setConfirming(row)} />
              </Fragment>
            ))}
          </div>
        )}
      </ScrollArea>
      <AlertDialog open={!!confirming} onOpenChange={(o) => !o && setConfirming(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Open this file?</AlertDialogTitle>
            <AlertDialogDescription>
              <bdi>{confirming?.name}</bdi> can run code on your computer. Only open it if you trust{confirming?.host ? " " + confirming.host : " the site it came from"}. Windows may ask again before it starts.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => confirming && void act(confirming, "openAnyway")}>Open</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function DownloadRow({ row, act, ask }: { row: BrowserDownload; act: (action: DownloadAction) => void; ask: () => void }) {
  const { status, received, total, speed } = row;
  const active = status === "active";
  const live = active || status === "paused";
  const complete = status === "completed";
  const percent = total > 0 ? Math.min(100, Math.round(received / total * 100)) : undefined;
  const seconds = speed > 0 && total > received ? Math.ceil((total - received) / speed) : 0;
  const eta = seconds < 60 ? seconds + "s" : seconds < 3600 ? Math.ceil(seconds / 60) + "m" : Math.ceil(seconds / 3600) + "h";
  const progress = bytes(received) + (total > 0 ? " / " + bytes(total) : "");
  const transfer = [progress, speed > 0 && bytes(speed) + "/s", seconds > 0 && eta + " left"].filter(Boolean).join(" · ");
  const detail = live ? (active ? transfer : "Paused · " + progress)
    : [complete ? bytes(received) : status === "blocked" ? "Blocked by Windows security" : status === "failed" ? "Interrupted" : "Canceled", row.host].filter(Boolean).join(" · ");
  return (
    <div data-download-row="" className="group/row relative flex min-w-0 items-center gap-2 rounded-xl py-2 pr-1.5 pl-3">
      {live ? (
        <svg viewBox="0 0 24 24" role="progressbar" aria-label={row.name} aria-valuenow={percent}
          className={cn("size-5 shrink-0 -rotate-90", active ? "text-(--brand)" : "text-muted-foreground", active && percent === undefined && "motion-safe:animate-spin")}>
          <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2.5" opacity=".2" />
          <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" pathLength="100" strokeDasharray={`${percent ?? 28} 100`} />
        </svg>
      ) : status === "blocked" ? <IconShieldX className="size-5 shrink-0 text-destructive" />
        : <IconFile className="size-5 shrink-0 text-muted-foreground" />}
      <button type="button" disabled={!complete} onClick={() => row.risky ? ask() : act("open")} title={row.name}
        className="flex min-w-0 flex-1 flex-col text-left">
        <bdi className="w-full truncate text-sm font-medium">{row.name}</bdi>
        <span className="w-full truncate text-xs text-muted-foreground" title={detail}>{detail}</span>
      </button>
      <div className={cn("flex shrink-0 gap-0.5", !live && "opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100")}>
        {live ? <>
          {active ? <RowAction size="icon-sm" label="Pause download" onClick={() => act("pause")}><IconPlayerPause /></RowAction>
            : <RowAction size="icon-sm" label="Resume download" onClick={() => act("resume")}><IconPlayerPlay /></RowAction>}
          <RowAction size="icon-sm" label="Cancel download" onClick={() => act("cancel")}><IconX /></RowAction>
        </> : <>
          {complete ? <RowAction size="icon-sm" label="Show in folder" onClick={() => act("reveal")}><IconFolder /></RowAction>
            : row.retryable && status !== "blocked" && <RowAction size="icon-sm" label="Retry download" onClick={() => act("retry")}><IconRefresh /></RowAction>}
          <RowAction size="icon-sm" label="Remove from list" onClick={() => act("remove")}><IconX /></RowAction>
        </>}
      </div>
    </div>
  );
}

/** The history list: a search field, then every page by the day it was visited. */
function HistorySection({ onBrowse }: { onBrowse: () => void }) {
  const { refresh } = useLibrary();
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<HistoryVisit[]>([]);
  const [state, setState] = useState<"loading" | "more" | "done">("loading");
  const asked = useRef(0);
  const search = useRef<HTMLInputElement>(null);

  // Focus the search field once the panel has settled enough to take it.
  useEffect(() => {
    const frame = requestAnimationFrame(() => search.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  // The first page, again whenever the words change (a moment after typing) or history was cleared.
  useEffect(() => {
    const request = ++asked.current;
    const timer = setTimeout(() => {
      api.history.list(query.trim(), null, PAGE).then(
        (page) => {
          if (request !== asked.current) return;
          setRows(page);
          setState(page.length < PAGE ? "done" : "more");
        },
        (e) => {
          if (request !== asked.current) return;
          setState("done");
          toast.error(errorText(e));
        },
      );
    }, query ? 120 : 0);
    return () => clearTimeout(timer);
  }, [query, refresh]);

  const loadMore = useCallback(() => {
    const last = rows[rows.length - 1];
    if (!last || state !== "more") return;
    const request = asked.current;
    setState("loading");
    api.history.list(query.trim(), last.at, PAGE).then(
      (page) => {
        if (request !== asked.current) return;
        setRows((all) => [...all, ...page]);
        setState(page.length < PAGE ? "done" : "more");
      },
      () => request === asked.current && setState("done"),
    );
  }, [rows, state, query]);

  // The next page loads as the end of the list comes into view.
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = end.current;
    if (!el || state !== "more") return;
    const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && loadMore());
    observer.observe(el);
    return () => observer.disconnect();
  }, [loadMore, state]);

  const days = useMemo(() => {
    const groups: { day: number; rows: HistoryVisit[] }[] = [];
    for (const row of rows) {
      const day = dayStart(row.at);
      const last = groups[groups.length - 1];
      if (last?.day === day) last.rows.push(row);
      else groups.push({ day, rows: [row] });
    }
    return groups;
  }, [rows]);

  const open = (url: string) => {
    setLibrary(false);
    void openTab(url);
    onBrowse();
  };
  const forget = (url: string) => {
    const same = (a: string) => siteLabel(a) === siteLabel(url);
    setRows((all) => all.filter((r) => !same(r.url)));
    api.history.forget(url).catch((e) => {
      toast.error(errorText(e));
      refreshLibrary();
    });
  };

  return (
    <section aria-label="History" className="flex min-w-0 flex-1 flex-col">
      <div className="px-3.5 pt-4 pb-2">
        <SearchField ref={search} value={query} onValueChange={setQuery} placeholder="Search History…" aria-label="Search History" />
      </div>
      <ScrollArea className="flex-1" viewportClassName="px-2.5 pb-2.5">
        {state !== "loading" && rows.length === 0 ? (
          <Empty className="flex-none px-3 py-8">
            <EmptyHeader>
              <EmptyDescription>{query.trim() ? "No history found" : "Pages you visit will show up here."}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="relative isolate flex flex-col">
            <SidebarHoverPill rows="[data-history-row]" className="rounded-xl bg-tint-hover dark:bg-accent/60 motion-reduce:transition-opacity!" />
            {days.map((group) => (
              <div key={group.day} className="flex flex-col gap-1">
                <h3 className="px-2 pt-2.5 pb-1 text-xs font-semibold text-muted-foreground">{dayLabel(group.day)}</h3>
                {group.rows.map((row) => (
                  <Row key={`${row.url} ${row.at}`} row={row} onOpen={() => open(row.url)} onForget={() => forget(row.url)} />
                ))}
              </div>
            ))}
            <div ref={end} className="h-px" />
            {state === "loading" && rows.length > 0 && (
              <div className="flex justify-center py-3 text-muted-foreground"><Spinner /></div>
            )}
          </div>
        )}
      </ScrollArea>
    </section>
  );
}

function Row({ row, onOpen, onForget }: { row: HistoryVisit; onOpen: () => void; onForget: () => void }) {
  return (
    <div data-history-row="" className="group/row relative">
      <button type="button" onClick={onOpen} className="flex w-full min-w-0 items-center gap-3 rounded-xl px-3 py-2 text-left">
        {localPng(row.icon) ? (
          <img src={row.icon} alt="" draggable={false} className="size-4 shrink-0 rounded-[3px]" />
        ) : (
          <IconWorld className="size-4 shrink-0 text-muted-foreground" />
        )}
        <span className="flex min-w-0 flex-1 flex-col group-focus-within/row:pr-16 group-hover/row:pr-16">
          <span className="truncate text-sm font-medium">{row.title || siteLabel(row.url)}</span>
          <span className="truncate text-xs text-muted-foreground">
            <span className="group-hover/row:hidden">{siteLabel(row.url)}</span>
            <span className="hidden group-hover/row:inline">{dateAndTime.format(row.at)}</span>
          </span>
        </span>
      </button>
      <div className={cn("absolute top-1/2 right-1.5 flex -translate-y-1/2 gap-0.5", "opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100")}>
        <RowAction label="Remove from history" onClick={onForget}><IconTrash /></RowAction>
        <RowAction label="Reopen page" onClick={onOpen}><IconArrowBackUp /></RowAction>
      </div>
    </div>
  );
}

function RowAction({ label, onClick, children, size = "icon-xs" }: { label: string; onClick: () => void; children: React.ReactNode; size?: "icon-xs" | "icon-sm" }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size={size} aria-label={label} onClick={onClick}>{children}</Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
