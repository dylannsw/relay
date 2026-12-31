import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { IconApps, IconArrowBackUp, IconBooks, IconCalendar, IconCalendarMonth, IconCalendarWeek, IconDownload, IconFile, IconFileText, IconFileZip, IconFolder, IconHistory, IconMovie, IconMusic, IconPhoto, IconPlayerPause, IconPlayerPlay, IconRefresh, IconShieldX, IconTrash, IconWorld, IconX } from "@tabler/icons-react";
import { api, type BrowserDownload, type DownloadAction } from "@/api";
import type { HistoryVisit } from "@/types";
import { siteHost, siteLabel } from "@/browser/address";
import { forgetClosed, forgetClosedSite } from "@/browser/closed-tabs";
import { localPng } from "@/browser/favicon";
import { SEPARATOR, type MenuRow } from "@/browser/row-menu";
import { browserState, openBehind, openTab, pageInFront, splitInFront } from "@/browser/store";
import { FILE_KINDS, fileKind, readSearch, sinceOf, WHEN, type FileKind, type Sort, type When } from "@/library/filter";
import { refreshLibrary, setLibrary, useLibrary, type LibraryTab } from "@/library/store";
import { cn } from "@/lib/utils";
import { bytes, clockTime, listDate } from "@/format";
import { IconSwap } from "@/components/icon-swap";
import { RowMenu } from "@/components/browser/row-menu";
import { SidebarHoverPill } from "@/components/sidebar-hover-pill";
import { SearchField } from "@/components/search-field";
import { HistorySearch } from "@/components/library/history-search";
import { SideWindow, type SidePage } from "@/components/side-window";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { TabsContent } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import { toastError } from "@/lib/toast-error";
import { Tip } from "@/components/tip";

/** Rows asked for at a time; the list asks for the next page when its end scrolls into view. */
const PAGE = 50;
const HOUR = 3_600_000;

const WHEN_ICONS = { today: IconCalendar, week: IconCalendarWeek, month: IconCalendarMonth };
const KIND_ICONS = { images: IconPhoto, video: IconMovie, audio: IconMusic, documents: IconFileText, archives: IconFileZip, apps: IconApps };
/**
 * The sidebar's rows: each page whole, then its parts. A row's id is its page, then the part after a colon, so
 * one row is ever the open one.
 */
const VIEWS: readonly (SidePage & { tab: LibraryTab; when?: When; kind?: FileKind })[] = [
  { id: "history", tab: "history", group: "History", label: "All History", icon: IconHistory },
  ...WHEN.map((x) => ({ id: "history:" + x.id, tab: "history" as const, group: "History", label: x.label, name: "History: " + x.label, icon: WHEN_ICONS[x.id], when: x.id })),
  { id: "downloads", tab: "downloads", group: "Downloads", label: "All Files", name: "Downloads: All Files", icon: IconDownload },
  ...FILE_KINDS.map((x) => ({ id: "downloads:" + x.id, tab: "downloads" as const, group: "Downloads", label: x.label, name: "Downloads: " + x.label, icon: KIND_ICONS[x.id], kind: x.id })),
];

/** (Radix's own wrapper would grow with a long title instead of cutting it: see SettingsDialog.) */
const LIST = "min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:!block";

const dayStart = (at: number) => new Date(at).setHours(0, 0, 0, 0);
const dayAgo = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
const dateOnly = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

/** A day's heading, as Zen words it: Today, Yesterday, 3 days ago, then the date from a week back. */
function dayLabel(day: number) {
  const ago = Math.round((dayStart(Date.now()) - day) / 86_400_000);
  const text = ago <= 6 ? dayAgo.format(-ago, "day") : dateOnly.format(day);
  return text.charAt(0).toLocaleUpperCase() + text.slice(1);
}

/**
 * The Library: History and Downloads in Settings' window (side-window.tsx). Its sidebar has every view of both, and
 * each is its name and a search field over its list.
 */
export function LibraryDialog({ onBrowse }: { onBrowse: () => void }) {
  const { tab } = useLibrary();
  const downloads = useDownloadRows();
  const [picked, setPicked] = useState<string>(tab);
  /** How far back Downloads lists: kept as you go through its kinds of file. */
  const [since, setSince] = useState<When | null>(null);
  let view = VIEWS.find((x) => x.id === picked)!;
  // The other page was asked for from outside the sidebar (Ctrl+H, Ctrl+J): it opens whole.
  if (view.tab !== tab) {
    setPicked(tab);
    setSince(null);
    view = VIEWS.find((x) => x.id === tab)!;
  }
  const active = downloads.rows?.filter((row) => row.status === "active").length;
  return (
    <SideWindow
      icon={<IconBooks />}
      title="Library"
      description="Pages you visited and files you downloaded."
      pages={VIEWS.map((x) => x.id === "downloads" ? { ...x, count: active } : x)}
      page={view.id}
      onPage={(id) => {
        setPicked(id);
        setLibrary(true, VIEWS.find((x) => x.id === id)!.tab);
      }}
      footer={tab === "history" ? <ClearHistory when={view.when ?? null} /> : <ClearDownloads {...downloads} kind={view.kind ?? null} when={since} />}
      // Escape clears a search first (search-field.tsx), then closes the window.
      onEscapeKeyDown={(e) => { if (e.target instanceof HTMLInputElement && e.target.value) e.preventDefault(); }}
      onClose={() => setLibrary(false)}
    >
      {/* Keyed by page, not by view: the search stays as you go through a page's views. */}
      <TabsContent key={tab} value={view.id} className="flex min-h-0 min-w-0 flex-col">
        {tab === "history" ? <HistorySection title={view.label} when={view.when ?? null} onBrowse={onBrowse} />
          : <DownloadsSection {...downloads} title={view.label} kind={view.kind ?? null} when={since} onWhen={setSince} onBrowse={onBrowse} />}
      </TabsContent>
    </SideWindow>
  );
}

/** Whether a page's search field takes focus as it shows: always, but for one reached by going through the sidebar's rows. */
const useSearchFocus = () => useState(() => !document.activeElement?.closest("[role=tab]"))[0];

/**
 * What a page starts with: the view's name over the rows' icons, then its `filter` and its search (`children`),
 * over the line Settings' page titles have (section-title.tsx).
 */
const PageHead = ({ title, filter, children }: { title: string; filter?: ReactNode; children: ReactNode }) => (
  <>
    <div className="flex shrink-0 items-center justify-between gap-4 py-4 pr-4 pl-6.5">
      <h2 className="shrink-0 text-lg font-semibold">{title}</h2>
      <div className="flex min-w-0 items-center gap-2">
        {filter}
        <div className="flex w-72 min-w-0">{children}</div>
      </div>
    </div>
    <div aria-hidden className="menu-divider menu-divider-strong shrink-0" />
  </>
);

type ClearRange = "hour" | When | "all";
const clearSince = (range: ClearRange) => range === "all" ? null : range === "hour" ? Date.now() - HOUR : sinceOf(range);

/** A footer's Clear question: whether it's open, and the time range picked in it, which starts as the one listed (`when`). */
function useClearing(when: When | null) {
  const [open, setOpen] = useState(false);
  const [range, setRange] = useState<ClearRange>("all");
  return { open, setOpen, range, setRange, ask: () => { setRange(when ?? "all"); setOpen(true); } };
}

/**
 * A footer's Clear button and its question, which has the time range. `children` says what goes, from `count` (null
 * until it's known). `what` is what's cleared, as in "Clear downloads".
 */
function ClearButton({ what, label, count, clearing, clear, children }: {
  what: string; label: string; count: number | null; clearing: ReturnType<typeof useClearing>; clear: (since: number | null) => Promise<void>; children: ReactNode;
}) {
  const { open, setOpen, range, setRange, ask } = clearing;
  return (
    <>
      <Button variant="destructive-ghost" onClick={ask}><IconTrash />{label}</Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear {what}?</AlertDialogTitle>
            <AlertDialogDescription aria-live="polite">{children}</AlertDialogDescription>
          </AlertDialogHeader>
          <Select value={range} onValueChange={(x) => setRange(x as ClearRange)}>
            <SelectTrigger aria-label="Time range" className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="hour">Last Hour</SelectItem>
              {WHEN.map((x) => <SelectItem key={x.id} value={x.id}>{x.label}</SelectItem>)}
              <SelectSeparator />
              <SelectItem value="all">Everything</SelectItem>
            </SelectContent>
          </Select>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={count === 0} onClick={() => void clear(clearSince(range)).catch(toastError)}>Clear</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** How many go, picked out of a Clear question's text so a new number is seen when the range changes. */
const Going = ({ children }: { children: ReactNode }) => <span className="font-medium text-foreground">{children}</span>;

/** The footer's Clear History. */
function ClearHistory({ when }: { when: When | null }) {
  const clearing = useClearing(when);
  const { open, range } = clearing;
  const [count, setCount] = useState<number | null>(null);
  // Counted while it's asked about, so the number stays as it was while the dialog fades out.
  useEffect(() => {
    if (!open) return;
    let stale = false;
    api.history.count(clearSince(range)).then((n) => { if (!stale) setCount(n); }, (e) => {
      if (stale) return;
      setCount(null);
      toastError(e);
    });
    return () => { stale = true; };
  }, [open, range]);
  return (
    <ClearButton what="history" label="Clear History" count={count} clearing={clearing} clear={async (since) => {
      await api.history.clear(since);
      forgetClosed(since);
      refreshLibrary();
    }}>
      {count === 0 ? "You didn't visit any pages in this time, so there's nothing to clear."
        : <>{count === null ? "The pages" : <Going>{count === 1 ? "1 page" : `${count.toLocaleString()} pages`}</Going>} you visited will be forgotten. This can't be undone.</>}
    </ClearButton>
  );
}

/** A download still moving or paused: the one kind Clear Downloads keeps. */
const isLive = (row: BrowserDownload) => row.status === "active" || row.status === "paused";

/** The footer's Clear Downloads: the entries leave the list, and their files stay where they are. Every kind of file goes, whichever is listed. */
function ClearDownloads({ rows, setRows, kind, when }: ReturnType<typeof useDownloadRows> & { kind: FileKind | null; when: When | null }) {
  const clearing = useClearing(when);
  /** The same rule as the backend: a finished download started since the range's start goes. */
  const goes = (row: BrowserDownload, since: number | null) => !isLive(row) && (since === null || row.started >= since);
  const from = clearSince(clearing.range);
  const going = rows?.filter((row) => goes(row, from)).length ?? null;
  // It stays as it was asked about while the dialog fades out, when they've just gone.
  const [count, setCount] = useState(going);
  if (clearing.open && count !== going) setCount(going);
  return (
    <ClearButton what="downloads" label="Clear Downloads" count={count} clearing={clearing} clear={async (since) => {
      await api.downloads.clear(since);
      setRows((prev) => prev?.filter((row) => !goes(row, since)) ?? null);
    }}>
      {count === 0 ? "There are no finished downloads from this time, so there's nothing to clear."
        : count === 1 ? <><Going>1 finished download</Going> will be removed from this list. Its file stays on your computer.</>
        : <>{count === null ? "Finished downloads" : <Going>{count.toLocaleString()} finished downloads</Going>}{kind && " of all types"} will be removed from this list. Their files stay on your computer.</>}
    </ClearButton>
  );
}

/** Every download, newest first, kept up to date; null until they're read. */
function useDownloadRows() {
  const [rows, setRows] = useState<BrowserDownload[] | null>(null);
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
        toastError(e);
      }
    });
    return () => { disposed = true; stop?.(); };
  }, []);
  return { rows, setRows };
}

function DownloadsSection({ rows, setRows, title, kind, when, onWhen, onBrowse }: ReturnType<typeof useDownloadRows> & { title: string; kind: FileKind | null; when: When | null; onWhen: (when: When | null) => void; onBrowse: () => void }) {
  const [query, setQuery] = useState("");
  const focusSearch = useSearchFocus();
  const [confirming, setConfirming] = useState<BrowserDownload | null>(null);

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
      toastError(e);
    }
  };
  const term = query.trim().toLowerCase();
  const since = sinceOf(when);
  const matches = rows?.filter((row) =>
    (row.name + " " + row.host).toLowerCase().includes(term) && (!kind || fileKind(row.name) === kind)
    && (since === null || row.started >= since));
  return (
    <section aria-label="Downloads" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PageHead title={title} filter={
        <Select value={when ?? "any"} onValueChange={(x) => onWhen(x === "any" ? null : x as When)}>
          <SelectTrigger aria-label="Time range" className="w-36 shrink-0"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="any">Any Time</SelectItem>
            <SelectSeparator />
            {WHEN.map((x) => <SelectItem key={x.id} value={x.id}>{x.label}</SelectItem>)}
          </SelectContent>
        </Select>
      }>
        <SearchField size="lg" className="min-w-0" autoFocus={focusSearch} value={query} onValueChange={setQuery} placeholder="Search Downloads…" aria-label="Search Downloads" />
      </PageHead>
      {/* Another kind of file or time starts from the top. */}
      <ScrollArea key={`${kind} ${when}`} className={LIST} viewportClassName="fade-scroll px-4 pt-2 pb-3 [--fade-size:--spacing(4)]">
        {!matches ? <div className="flex justify-center py-3"><Spinner /></div> : !matches.length ? (
          <Empty className="flex-none px-3 py-8">
            <EmptyHeader><EmptyDescription>{term || kind || when ? "No downloads found" : "Files you download will show up here."}</EmptyDescription></EmptyHeader>
          </Empty>
        ) : (
          <div className="group/rows relative isolate flex flex-col gap-1">
            <SidebarHoverPill rows="[data-download-row]" className="rounded-xl bg-tint-hover dark:bg-accent/60 motion-reduce:transition-opacity!" />
            {matches.map((row, i) => (
              <Fragment key={row.id}>
                {(!i || dayStart(matches[i-1].started) !== dayStart(row.started)) && (
                  <h3 className="px-2.5 pt-3 pb-1 text-xs font-semibold text-muted-foreground">{dayLabel(dayStart(row.started))}</h3>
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
  const kind = fileKind(row.name);
  const FileIcon = kind ? KIND_ICONS[kind] : IconFile;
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
  const open = () => row.risky ? ask() : act("open");
  const menu = (): MenuRow[] => [
    ...(live ? [
      active ? { id: 1, name: "pauseDownload", label: "Pause", enabled: true } : { id: 2, name: "resumeDownload", label: "Resume", enabled: true },
      { id: 3, name: "cancelDownload", label: "Cancel", enabled: true },
    ] : [
      ...(complete ? [
        { id: 4, name: "openFile", label: "Open", enabled: true },
        { id: 5, name: "showInFolder", label: "Show in Folder", enabled: true },
      ] : [{ id: 6, name: "retryDownload", label: "Retry", enabled: row.retryable && status !== "blocked" }]),
      SEPARATOR,
      { id: 7, name: "removeFromList", label: "Remove from List", enabled: true },
    ]),
  ];
  const run = (id: number) => {
    if (id === 4) return open();
    const action = ({ 1: "pause", 2: "resume", 3: "cancel", 5: "reveal", 6: "retry", 7: "remove" } as const)[id];
    if (action) act(action);
  };
  return (
    <RowMenu rows={menu} run={run}><div data-row="" data-download-row="" className="group/row relative flex min-w-0 items-center gap-2.5 rounded-xl px-2.5 py-2">
      <IconSwap>{live ? (
        <svg viewBox="0 0 24 24" role="progressbar" aria-label={row.name} aria-valuenow={percent}
          className={cn("size-5 shrink-0 -rotate-90", active ? "text-(--brand)" : "text-muted-foreground", active && percent === undefined && "motion-safe:animate-spin")}>
          <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2.5" opacity=".2" />
          <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" pathLength="100" strokeDasharray={`${percent ?? 28} 100`} />
        </svg>
      ) : status === "blocked" ? <IconShieldX className="size-5 shrink-0 text-destructive" />
        : <FileIcon className="size-5 shrink-0 text-muted-foreground" />}</IconSwap>
      <Tip label={row.name} cut align="start">
        <button type="button" disabled={!complete} onClick={open}
          className={cn("flex min-w-0 flex-1 flex-col text-left", live && "pr-16")}>
          <bdi className="w-full truncate text-sm font-medium">{row.name}</bdi>
          <span className="w-full truncate text-xs text-muted-foreground">{detail}</span>
        </button>
      </Tip>
      {!live && <RowTime>{clockTime(row.started)}</RowTime>}
      <div className={cn(ROW_ACTIONS, live && "opacity-100")}>
        {live ? <>
          <RowAction label={active ? "Pause download" : "Resume download"} onClick={() => act(active ? "pause" : "resume")}>
            <IconSwap>{active ? <IconPlayerPause /> : <IconPlayerPlay />}</IconSwap>
          </RowAction>
          <RowAction label="Cancel download" onClick={() => act("cancel")}><IconX /></RowAction>
        </> : <>
          {complete ? <RowAction label="Show in folder" onClick={() => act("reveal")}><IconFolder /></RowAction>
            : row.retryable && status !== "blocked" && <RowAction label="Retry download" onClick={() => act("retry")}><IconRefresh /></RowAction>}
          <RowAction label="Remove from list" onClick={() => act("remove")}><IconX /></RowAction>
        </>}
      </div>
    </div></RowMenu>
  );
}

/** The history list: a search field, which also takes the order, then every page by the day it was visited. */
function HistorySection({ title, when, onBrowse }: { title: string; when: When | null; onBrowse: () => void }) {
  const { refresh } = useLibrary();
  const [query, setQuery] = useState("");
  const { words, sort } = readSearch(query);
  const focusSearch = useSearchFocus();
  /** What `rows` were sorted by: they stay as they were until the new ones are there. */
  const [listed, setListed] = useState<Sort>("date");
  // The address outlives `open`, so the dialog keeps its title while it fades out.
  const [forgetting, setForgetting] = useState({ url: "", open: false });
  const [rows, setRows] = useState<HistoryVisit[]>([]);
  const [state, setState] = useState<"loading" | "more" | "done">("loading");
  const asked = useRef(0);

  // The first page, again whenever the words change (a moment after typing), the filter does, or history was cleared.
  const typed = useRef(words);
  useEffect(() => {
    const request = ++asked.current;
    const typing = !!words && words !== typed.current;
    typed.current = words;
    const timer = setTimeout(() => {
      api.history.list(words, { sinceMs: sinceOf(when), sort }, null, PAGE).then(
        (page) => {
          if (request !== asked.current) return;
          setRows(page);
          setListed(sort);
          setState(page.length < PAGE ? "done" : "more");
        },
        (e) => {
          if (request !== asked.current) return;
          setState("done");
          toastError(e);
        },
      );
    }, typing ? 120 : 0);
    return () => clearTimeout(timer);
  }, [words, when, sort, refresh]);

  const loadMore = useCallback(() => {
    const last = rows[rows.length - 1];
    if (!last || state !== "more") return;
    const request = asked.current;
    setState("loading");
    const newestFirst = sort === "date" || sort === "lastVisited";
    api.history.list(words, { sinceMs: sinceOf(when), sort }, newestFirst ? last.at : rows.length, PAGE).then(
      (page) => {
        if (request !== asked.current) return;
        // Counted from the start, a page visited meanwhile can push one already shown into the next lot.
        setRows((all) => newestFirst ? [...all, ...page] : [...all, ...page.filter((p) => !all.some((a) => a.url === p.url))]);
        setState(page.length < PAGE ? "done" : "more");
      },
      () => request === asked.current && setState("done"),
    );
  }, [rows, state, words, when, sort]);

  // The next page loads as the end of the list comes into view.
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = end.current;
    if (!el || state !== "more") return;
    const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && loadMore());
    observer.observe(el);
    return () => observer.disconnect();
  }, [loadMore, state]);

  // Under their day or their site; the most visited are one list.
  const groups = useMemo(() => {
    const groups: { label: string; rows: HistoryVisit[] }[] = [];
    for (const row of rows) {
      const label = listed === "visits" ? "" : listed === "site" ? siteHost(row.url) : dayLabel(dayStart(row.at));
      const last = groups[groups.length - 1];
      if (last?.label === label) last.rows.push(row);
      else groups.push({ label, rows: [row] });
    }
    return groups;
  }, [rows, listed]);

  const open = (url: string, side?: "right") => {
    setLibrary(false);
    void openTab(url, side);
    onBrowse();
  };
  // (The Library stays, to open more from.)
  const behind = (url: string) => void openBehind(url);
  const forgetSite = async () => {
    const { url } = forgetting;
    setForgetting({ url, open: false });
    try {
      await api.browser.forgetSite(url);
      await api.history.forgetSite(url);
      forgetClosedSite(siteHost(url));
      // (After More from This Site, nothing would be left to see.)
      if (words === siteHost(url)) setQuery("");
      toast(`Forgot ${siteHost(url)}`);
    } catch (e) {
      toastError(e);
    }
    refreshLibrary();
  };
  const run = (url: string, row: number) => {
    switch (row) {
      case 1: return open(url);
      case 2: return behind(url);
      case 3: return open(url, "right");
      case 4: return void api.copyText(url).then(() => toast("Link copied"), toastError);
      case 5: return setQuery(siteHost(url));
      case 6: return forget(url);
      case 7: return setForgetting({ url, open: true });
    }
  };
  const forget = (url: string) => {
    const same = (a: string) => siteLabel(a) === siteLabel(url);
    setRows((all) => all.filter((r) => !same(r.url)));
    api.history.forget(url).catch((e) => {
      toastError(e);
      refreshLibrary();
    });
  };

  return (
    <section aria-label="History" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PageHead title={title}>
        <HistorySearch autoFocus={focusSearch} value={query} onValueChange={setQuery} />
      </PageHead>
      {/* A new order or time starts from the top. */}
      <ScrollArea key={`${sort} ${when}`} className={LIST} viewportClassName="fade-scroll px-4 pt-2 pb-3 [--fade-size:--spacing(4)]">
        {state !== "loading" && rows.length === 0 ? (
          <Empty className="flex-none px-3 py-8">
            <EmptyHeader>
              <EmptyDescription>{words || when ? "No history found" : "Pages you visit will show up here."}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="group/rows relative isolate flex flex-col">
            <SidebarHoverPill rows="[data-history-row]" className="rounded-xl bg-tint-hover dark:bg-accent/60 motion-reduce:transition-opacity!" />
            {groups.map((group) => (
              <div key={group.label} className="flex flex-col gap-1">
                {group.label && <h3 className="truncate px-2.5 pt-3 pb-1 text-xs font-semibold text-muted-foreground">{group.label}</h3>}
                {group.rows.map((row) => (
                  <Row key={`${row.url} ${row.at}`} row={row} counted={listed === "visits"} dated={listed === "visits" || listed === "site"} onOpen={() => open(row.url)} onOpenBehind={() => behind(row.url)}
                    onForget={() => forget(row.url)} onMenu={(id) => run(row.url, id)} />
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
      <AlertDialog open={forgetting.open} onOpenChange={(open) => setForgetting((f) => ({ ...f, open }))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Forget <bdi>{siteHost(forgetting.url)}</bdi>?</AlertDialogTitle>
            <AlertDialogDescription>
              Its pages leave your history, and its cookies and saved data are deleted, which signs you out there. This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void forgetSite()}>Forget site</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

/** A page's right-click menu, as things are when it opens. */
function historyMenu(): MenuRow[] {
  const browser = browserState();
  return [
    { id: 1, name: "openInNewTab", label: "Open in New Tab", enabled: true },
    { id: 2, name: "openInBackground", label: "Open in Background", enabled: true },
    { id: 3, name: "splitTabs", label: "Open in Split View", enabled: !!pageInFront(browser) && !splitInFront(browser) },
    SEPARATOR,
    { id: 4, name: "copyLink", label: "Copy Link", enabled: true },
    { id: 5, name: "moreFromSite", label: "More from This Site", enabled: true },
    SEPARATOR,
    { id: 6, name: "removeFromList", label: "Remove from History", enabled: true },
    { id: 7, name: "forgetSite", label: "Forget This Site", enabled: true },
  ];
}

/** `counted`: says how often it was visited, not only where it is. `dated`: when is a day, for a list that isn't by day. Ctrl or the middle button opens it behind. */
function Row({ row, counted, dated, onOpen, onOpenBehind, onForget, onMenu }: {
  row: HistoryVisit; counted: boolean; dated: boolean; onOpen: () => void; onOpenBehind: () => void; onForget: () => void; onMenu: (row: number) => void;
}) {
  return (
    <RowMenu rows={historyMenu} run={onMenu}><div data-row="" data-history-row="" className="group/row relative">
      <button type="button" onClick={(e) => e.ctrlKey ? onOpenBehind() : onOpen()}
        // (Pressing the middle button over a list that scrolls would start scrolling with the pointer.)
        onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
        onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); onOpenBehind(); } }}
        className="flex w-full min-w-0 items-center gap-2.5 rounded-xl px-2.5 py-2 text-left">
        {localPng(row.icon) ? (
          <img src={row.icon} alt="" draggable={false} className="size-4 shrink-0 rounded-[3px]" />
        ) : (
          <IconWorld className="size-4 shrink-0 text-muted-foreground" />
        )}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium">{row.title || siteLabel(row.url)}</span>
          <span className="truncate text-xs text-muted-foreground">
            {counted && `${row.visits} ${row.visits === 1 ? "visit" : "visits"} · `}{siteLabel(row.url)}
          </span>
        </span>
        <RowTime>{dated ? listDate(row.at) : clockTime(row.at)}</RowTime>
      </button>
      <div className={ROW_ACTIONS}>
        <RowAction label="Remove from history" onClick={onForget}><IconTrash /></RowAction>
        <RowAction label="Reopen page" onClick={onOpen}><IconArrowBackUp /></RowAction>
      </div>
    </div></RowMenu>
  );
}

/** A row's buttons, in place of its time while it's pointed at or the keyboard is in it (not the focus a click leaves
    behind). One row at a time: the pointer's, over the keyboard's. */
const ROW_ACTIONS = "absolute top-1/2 right-1.5 flex -translate-y-1/2 gap-0.5 opacity-0 group-not-has-[[data-row]:hover]/rows:group-has-[:focus-visible]/row:opacity-100 group-hover/row:opacity-100";
const RowTime = ({ children }: { children: ReactNode }) => (
  <span className="min-w-14 shrink-0 text-right text-xs text-muted-foreground tabular-nums group-not-has-[[data-row]:hover]/rows:group-has-[:focus-visible]/row:opacity-0 group-hover/row:opacity-0">{children}</span>
);

function RowAction({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={label} onClick={onClick}>{children}</Button>
      </TooltipTrigger>
      <TooltipContent align="end">{label}</TooltipContent>
    </Tooltip>
  );
}
