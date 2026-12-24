import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Command as CommandPrimitive } from "cmdk";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import {
  IconAdjustmentsHorizontal,
  IconArrowBackUp,
  IconArrowDown,
  IconArrowLeft,
  IconArrowRight,
  IconArrowUp,
  IconBookmark,
  IconCheck,
  IconChecklist,
  IconChevronLeft,
  IconChevronRight,
  IconCircleHalf2,
  IconCornerDownLeft,
  IconEdit,
  IconFilter,
  IconFolder,
  IconInbox,
  IconLayoutSidebar,
  IconLink,
  IconMoon,
  IconRefresh,
  IconSearch,
  IconHistory,
  IconDownload,
  IconSettings,
  IconSmartHome,
  IconSparkles,
  IconStar,
  IconSun,
  IconX,
  type TablerIcon, IconTerminal2, IconWorld } from "@tabler/icons-react";
import { IconSwap } from "@/components/icon-swap";
import { CalendarIcon } from "@/components/icons";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Command, CommandEmpty, CommandGroup, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Kbd, keyChip } from "@/components/ui/kbd";
import { LoadingGlow } from "@/components/browser/loading-glow";
import { useSidebar } from "@/components/ui/sidebar";
import { ShortcutKbd } from "@/components/shortcut-kbd";
import { StripTip } from "@/components/strip-tip";
import { initials } from "@/components/mail-window";
import { labelIcon, sortedLabels, type View } from "@/components/app-sidebar";
import type { Filter } from "@/components/mail-list";
import { FOLDERS } from "@/folders";
import { listDate, senderName } from "@/format";
import { matchShortcut, type ShortcutId } from "@/shortcuts";
import { api, errorText, isTauri } from "@/api";
import { addTask, lastTask, useTasks } from "@/tasks/store";
import { sectionKey, splitStatus, type TaskStatus } from "@/tasks/tick";
import { STATUSES, STATUS_META } from "@/tasks/status";
import { chooseVault } from "@/components/obsidian-vault";
import { captureClipboard } from "@/bookmarks/capture";
import { useBookmarks } from "@/bookmarks/store";
import { isWebUrl, openBookmarkDialog, showBookmarks } from "@/bookmarks/ui";
import { BoardIcon } from "@/components/bookmarks/bookmark-editors";
import { pageLabel, toUrl } from "@/browser/address";
import { useTitleOnly } from "@/browser/bar";
import { barClosed, browserState, copyLink, focusAddress, go, keepTyped, keptTyped, pageInFront, reopenTab, useBrowserSelect, usePageInFront, useTab, zoomPage } from "@/browser/store";
import { validSessionUrl } from "@/browser/session";
import { toggleLibrary } from "@/library/store";
import type { SettingsSection } from "@/components/settings-dialog";
import { ColorDot } from "@/components/color-dot";
import { ChatAvatar } from "@/components/chats/chat-avatar";
import { requestOpenChat, useTelegram } from "@/telegram/store";
import type { TgChat } from "@/telegram/types";
import type { Account, HistorySuggestion, MessageSummary } from "@/types";
import { localPng } from "@/browser/favicon";
import { siteLabel } from "@/browser/address";
import { cardAnchor } from "@/browser/card-anchor";

export type CommandBarMode = "search" | "task";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: CommandBarMode;
  onModeChange: (mode: CommandBarMode) => void;
  /** The search currently filtering the list (shown in the title bar when set). */
  search: string;
  onSearch: (q: string) => void;
  /** Where "Search … for" applies, e.g. "All inboxes" or "Archived". */
  scopeLabel: string;
  canFilterMail: boolean;
  searchMessages: (q: string) => Promise<MessageSummary[]>;
  accounts: Account[];
  accountById: Map<string, Account>;
  onOpenMessage: (m: MessageSummary) => void;
  onNavigate: (v: View) => void;
  onCompose: () => void;
  onSync: () => void;
  onSettings: (section?: SettingsSection) => void;
  onFilter: (f: Filter) => void;
  /** A task was added from the bar: send the window-wide glow out from `origin` (the bar's middle). */
  onTaskAdded: (origin?: DOMRect) => void;
  /** The Browser page is in front: the bar is its address bar too. */
  browsing: boolean;
}

interface Entry {
  id: string;
  label: string;
  /** Extra words the entry matches on. */
  keywords?: string;
  icon: ReactNode;
  /** The icon fills its own 24px slot (an account's dot), so it gets no tile. */
  bareIcon?: boolean;
  /** A rebindable action's key, or a fixed key such as "alt+d". */
  shortcut?: ShortcutId;
  fixedKey?: string;
  hint?: string;
  /** Only listed once something is typed (keeps the empty bar short). */
  onlyWhenSearching?: boolean;
  /** Stays open when chosen (it changes the bar itself, e.g. into task mode). */
  keepOpen?: boolean;
  run: () => void;
}

/** Every word typed must appear somewhere in the label or keywords. */
const matches = (e: Entry, q: string) => {
  const hay = `${e.label} ${e.keywords ?? ""}`.toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
};

/** An account's colour, centred in the same 24px slot as the icon tiles (bare, like a site's favicon in Zen). */
const Dot = ({ color }: { color: string }) => (
  <span className="flex size-6 shrink-0 items-center justify-center">
    <ColorDot color={color} />
  </span>
);
const Ico = ({ icon: I }: { icon: TablerIcon }) => <I />;
/** A row's icon in a 24px squircle tile (styles.css .cb-tile). */
const Tile = ({ children }: { children: ReactNode }) => <span className="cb-tile">{children}</span>;

const ROW = "h-11 gap-3 px-3 text-title";
/** The bar's text field: 18px, centred, over its own drawn placeholder. */
const INPUT = "absolute inset-0 size-full bg-transparent text-center text-[18px] outline-none placeholder:text-transparent";

// Once open, the body glides between heights as rows come and go: ease-out expo, so most of the change
// lands in the first ~100ms and the rest settles softly (Zen's 180ms ease-out cubic crept).
const GLIDE_MS = 240;
const GLIDE_EASE = "cubic-bezier(.16,1,.3,1)";
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * For the box inside `.cb-body`: animates its parent's height to follow it. `last` is the body's height
 * across mode switches (each mode has its own box), -1 while closed: the first size after opening is
 * taken as it is (the bar only rises); later ones glide from the height before.
 */
function glideHeight(inner: HTMLDivElement | null, last: { current: number }) {
  const outer = inner?.parentElement;
  if (!inner || !outer) return;
  let anim: Animation | undefined;
  let first = true;
  const ro = new ResizeObserver(() => {
    const h = inner.offsetHeight;
    if (h === last.current && !first) return;
    // From the height shown before this change: mid-glide, wherever the glide is; otherwise the last size
    // (the box's own auto height has already jumped to the new size by now). A new box (a mode switch)
    // starts from the old one's. Just opened: as it is.
    const gliding = anim?.playState === "running";
    const from = last.current < 0 ? h : gliding && !first ? outer.offsetHeight : last.current;
    first = false;
    last.current = h;
    if (reducedMotion() || from === h) return;
    anim?.cancel();
    anim = outer.animate([{ height: `${from}px` }, { height: `${h}px` }], { duration: GLIDE_MS, easing: GLIDE_EASE });
  });
  ro.observe(inner);
  return () => {
    ro.disconnect();
    anim?.cancel();
  };
}

/** Ref for the list: its top fade follows the scroll (0–20px), and the bottom fade lengthens while more is below (0–32px). */
function scrollFades(list: HTMLDivElement | null) {
  if (!list) return;
  const update = () => {
    const below = list.scrollHeight - list.clientHeight - list.scrollTop;
    list.style.setProperty("--cb-top-fade", `${Math.min(list.scrollTop, 20)}px`);
    list.style.setProperty("--cb-bottom-fade", `${Math.min(Math.max(0, below), 32)}px`);
  };
  list.addEventListener("scroll", update, { passive: true });
  // (This also sets them the first time, once the bar is laid out and before it's painted. Measuring here
  // instead would style the whole window an extra time as the bar opens.)
  const ro = new ResizeObserver(update);
  ro.observe(list);
  if (list.firstElementChild) ro.observe(list.firstElementChild);
  return () => {
    list.removeEventListener("scroll", update);
    ro.disconnect();
  };
}

/** Keys shown in the footer; each sinks while held. */
type HintKey = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Enter" | "Tab" | ">";
const KEY_FACE: Record<HintKey, ReactNode> = {
  ArrowUp: <IconArrowUp />,
  ArrowDown: <IconArrowDown />,
  ArrowLeft: <IconArrowLeft />,
  ArrowRight: <IconArrowRight />,
  Enter: <IconCornerDownLeft />,
  Tab: "Tab",
  ">": ">",
};
const isHintKey = (k: string): k is HintKey => k in KEY_FACE;

/** Task mode's first section is Tick's default one, shown under this name. */
const NO_CATEGORY = "No Category";

type TaskRow = "section" | "status";

/** The item `step` places from `index` in a list, wrapping at both ends. */
const wrap = <T,>(list: readonly T[], index: number, step: number): T => list[(((index + step) % list.length) + list.length) % list.length]!;

/**
 * One option in task mode: its name, and its value between arrows. The value has a fixed width (longer
 * ones are cut short), so the arrows never move; it bounces each time it changes.
 */
function OptionRow({ row, label, icon, rowRef, onStep, held, value, valueColor }: {
  row: TaskRow;
  label: string;
  icon: ReactNode;
  rowRef: (el: HTMLDivElement | null) => void;
  /** Move to the previous (-1) or next (1) value. */
  onStep: (step: number) => void;
  /** Keys being held: an arrow chip sinks with its key while this row has focus (styles.css). */
  held: readonly string[];
  value: string;
  /** The value's own colour (a status's), else the row's text colour. */
  valueColor?: string;
}) {
  const el = useRef<HTMLDivElement | null>(null);
  const valueEl = useRef<HTMLSpanElement>(null);
  const shown = useRef(value);
  // A new value pops: a little smaller, past full size, then settles. Not on first showing.
  useEffect(() => {
    if (shown.current === value) return;
    shown.current = value;
    if (reducedMotion()) return;
    valueEl.current?.animate(
      [{ scale: 0.9, opacity: 0.6 }, { scale: 1.06, opacity: 1, offset: 0.45 }, { scale: 1 }],
      { duration: 300, easing: "cubic-bezier(0.2, 0.9, 0.3, 1)" },
    );
  }, [value]);
  // The arrows are key chips like the footer's.
  const arrow = (step: number, name: string, Icon: TablerIcon, key: string) => (
    <button
      type="button"
      tabIndex={-1}
      aria-label={`${name} ${label.toLowerCase()}`}
      // Keep focus where it is until the click, then put it on this row.
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        onStep(step);
        el.current?.focus();
      }}
      data-row-arrow=""
      data-pressed={held.includes(key) ? "" : undefined}
      className="cb-key cb-muted hover:bg-(--cb-tile) hover:text-(--cb-text)!"
    >
      <Icon />
    </button>
  );
  return (
    <div
      ref={(node) => {
        el.current = node;
        rowRef(node);
      }}
      role="group"
      aria-label={label}
      tabIndex={-1}
      data-task-row={row}
      // Right padding puts the last chip's edge in line with the footer's last hint.
      className="flex h-11 items-center gap-3 rounded-control pr-[7px] pl-3 text-title outline-none"
    >
      <Tile>{icon}</Tile>
      <span>{label}</span>
      <span className="ml-auto flex min-w-0 items-center gap-2">
        {arrow(-1, "Previous", IconChevronLeft, "ArrowLeft")}
        <span ref={valueEl} className="block w-32 truncate text-center" title={value} style={{ color: valueColor }}>
          {value}
        </span>
        {arrow(1, "Next", IconChevronRight, "ArrowRight")}
      </span>
    </div>
  );
}

/**
 * The command bar: a frosted panel over the dimmed window, styled and animated like the Zen
 * theme's floating URL bar (styles.css .cmdbar). Search mail, run actions or jump anywhere.
 * ">" shows commands only.
 */
function CommandPanel(p: Props & { onRemoved: () => void }) {
  const { resolvedTheme, setTheme } = useTheme();
  const { toggleSidebar } = useSidebar();
  const [query, setQuery] = useState("");
  /** The text the bar opened with: the list stays short until it changes. */
  const [openedWith, setOpenedWith] = useState("");
  const [results, setResults] = useState<MessageSummary[]>([]);
  /** Pages from browsing history matching what's typed. */
  const [visited, setVisited] = useState<HistorySuggestion[]>([]);
  /** The most visited sites have been asked for (so an empty answer is an empty history, not still loading). */
  const [topLoaded, setTopLoaded] = useState(false);
  /** The highlighted row. Kept here so the most visited sites, which arrive after the bar opens, can take it from the first action. */
  const [highlighted, setHighlighted] = useState("");
  /**
   * An address completed from history inside the field: what was typed, and the whole text with the
   * completion (selected, so the next key replaces it and Backspace removes it).
   */
  const [fill, setFill] = useState<{ typed: string; full: string } | null>(null);
  const fillSeq = useRef(0);
  /** Text is being put in (typed or pasted), not taken out: only then does the field complete. */
  const inserting = useRef(false);
  /** A web row was chosen: closing doesn't keep the text or go back from the new tab page. */
  const wentWeb = useRef(false);
  const wasOpen = useRef(false);
  /** The tab whose address is being edited (it goes where Enter says), and that address. Set as the bar opens. */
  const editing = useRef<{ tab: number; url: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  const t = useTasks();
  /** Search mode finds mail and commands; task mode (Tab) adds a task. The input text is the task's name there. */
  const { mode, onModeChange } = p;
  /** The section picked in task mode (until then, the last one used). */
  const [chosen, setChosen] = useState<string>();
  /** The Status row's value (a trailing #doing / #priority in the name overrides it). */
  const [status, setStatus] = useState<TaskStatus>(lastTask.status);
  const [busy, setBusy] = useState(false);
  const taskInput = useRef<HTMLInputElement>(null);
  const rows = useRef<Record<TaskRow, HTMLElement | null>>({ section: null, status: null });
  const panel = useRef<HTMLDivElement>(null);
  /** Mode switches since it opened: the new body (and the chip or icon) animates in only after one. */
  const [swaps, setSwaps] = useState(0);
  /** Footer keys being held. */
  const [held, setHeld] = useState<HintKey[]>([]);
  /** The body's height for glideHeight (-1 while closed). */
  const bodyHeight = useRef(-1);
  const bodyRef = useCallback((el: HTMLDivElement | null) => glideHeight(el, bodyHeight), []);
  /** Where the shockwave leaves from: the middle of the whole bar. */
  const barBox = () => panel.current?.getBoundingClientRect();

  // Start with the applied search or a fresh task before painting the newly opened bar.
  useLayoutEffect(() => {
    if (!p.open) {
      bodyHeight.current = -1;
      if (wasOpen.current) {
        wasOpen.current = false;
        // Typed for the web and not used: kept a few seconds, in case the bar opens again.
        if (p.browsing && mode === "search" && !wentWeb.current && query !== editing.current?.url) keepTyped(query);
        barClosed(wentWeb.current);
      }
      return;
    }
    wasOpen.current = true;
    wentWeb.current = false;
    // Opened from a page's title or Ctrl+L, the bar starts with the page's address, selected below. A new tab
    // starts fresh (or with a recently cancelled query).
    const page = p.browsing ? pageInFront(browserState()) : undefined;
    editing.current = page && !page.failed && browserState().barRequest === "address"
      ? { tab: page.id, url: /^https?:/.test(page.url) ? page.url : "" } : null;
    const start = editing.current ? editing.current.url : p.browsing ? keptTyped() : p.search;
    setQuery(mode === "search" ? start : "");
    setOpenedWith(mode === "search" ? start : "");
    setFill(null);
    setVisited([]);
    if (p.browsing) requestAnimationFrame(() => inputRef.current?.select());
    setChosen(undefined);
    setStatus(lastTask.status);
    setSwaps(0);
    setHeld([]);
  }, [p.open]);

  useLayoutEffect(() => () => { fillSeq.current++; }, [p.open, mode, p.browsing]);

  /** Switching mode: the bar dips, swells a little, and settles. */
  const press = () => {
    if (reducedMotion()) return;
    panel.current?.animate(
      [
        { scale: 1, easing: "cubic-bezier(0.3, 0, 0.6, 1)" },
        { scale: 0.994, offset: 60 / 480, easing: "cubic-bezier(0.25, 0.8, 0.3, 1)" },
        { scale: 1.009, offset: 200 / 480, easing: "cubic-bezier(0.45, 0, 0.25, 1)" },
        { scale: 1 },
      ],
      { duration: 480 },
    );
  };

  const enterTask = (name: string) => {
    setQuery(name);
    setChosen(undefined);
    setStatus(lastTask.status);
    onModeChange("task");
    setSwaps((n) => n + 1);
    press();
  };
  const leaveTask = () => {
    onModeChange("search");
    setSwaps((n) => n + 1);
    press();
  };

  // Task mode's choices. The default section comes first and is shown as "No category"; a remembered
  // section that no longer exists falls back to it.
  const sections = t.addSections;
  const section =
    [chosen, lastTask.section].map((k) => k && sections.find((s) => sectionKey(s) === sectionKey(k))).find(Boolean) ?? sections[0] ?? "";
  const sectionLabel = (s: string) => (s === sections[0] ? NO_CATEGORY : s);
  const rawName = query.trim();
  const split = splitStatus(rawName);
  /** A #doing / #priority at the end of the name sets the status; removing it goes back to the Status row's own value. */
  const tagged = split.text !== rawName;
  const taskStatus = tagged ? split.status : status;
  const taskName = split.text.trim();
  /** The Status row's colour: the status's own, except Backlog, which keeps the bar's text colour. */
  const statusColor = taskStatus === "backlog" ? undefined : STATUS_META[taskStatus].color;
  const StatusGlyph = STATUS_META[taskStatus].icon;

  const stepSection = (step: number) => {
    if (sections.length) setChosen(wrap(sections, sections.indexOf(section), step));
  };
  const stepStatus = (step: number) => {
    setStatus(wrap(STATUSES, STATUSES.indexOf(taskStatus), step));
    // Picking a status by hand takes over from a tag in the name, which is taken out so it isn't written twice.
    if (tagged) setQuery(split.text);
  };

  const addFromBar = async () => {
    if (busy || t.status !== "ready" || !taskName) return;
    setBusy(true);
    // Measured while the bar is still up: the glow starts from its middle.
    const origin = barBox();
    // The bar closes at once and the glow goes out from where it was; saving (read, write, reload
    // the note) carries on behind it, and a failed save says so in its toast.
    p.onOpenChange(false);
    p.onTaskAdded(origin);
    try {
      const added = await addTask(taskName, section, undefined, taskStatus);
      lastTask.section = added;
      lastTask.status = taskStatus;
      toast.success(`Added to ${added}`, { description: taskName });
    } catch (e) {
      toast.error(errorText(e), { description: `Not added: ${taskName}` });
    } finally {
      setBusy(false);
    }
  };

  const focusRow = (row: TaskRow | "input") => (row === "input" ? taskInput.current : rows.current[row])?.focus();

  /**
   * Task mode's keys. Down/Up walk input → Section → Status (Down on Status wraps to the input);
   * Left/Right change an option row's value; typing on a row goes back to the input, which gets the key.
   */
  const onTaskKeyDown = (e: React.KeyboardEvent) => {
    onKeyDown(e);
    if (e.defaultPrevented || e.nativeEvent.isComposing) return;
    const row = (e.target as HTMLElement).closest<HTMLElement>("[data-task-row]")?.dataset.taskRow as TaskRow | undefined;
    if (e.key === "Tab") {
      e.preventDefault();
      leaveTask();
    } else if (e.key === "Enter") {
      e.preventDefault();
      void addFromBar();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      focusRow(!row ? "section" : row === "section" ? "status" : "input");
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (row) focusRow(row === "status" ? "section" : "input");
    } else if (row && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      (row === "section" ? stepSection : stepStatus)(e.key === "ArrowLeft" ? -1 : 1);
    } else if (row && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key.length === 1 || e.key === "Backspace")) {
      // Not prevented: the key goes to the input once it has focus, so nothing typed is lost.
      focusRow("input");
    } else if (!row && e.key === "Backspace" && query === "") {
      e.preventDefault();
      leaveTask();
    }
  };

  const commandsOnly = query.trimStart().startsWith(">");
  const q = (commandsOnly ? query.trimStart().slice(1) : query).trim();

  // Matching messages, fetched shortly after typing pauses.
  useEffect(() => {
    if (!p.open || mode === "task" || commandsOnly || !q) {
      setResults([]);
      return;
    }
    const id = ++seq.current;
    const t = setTimeout(async () => {
      try {
        const found = await p.searchMessages(q);
        if (seq.current === id) setResults(found);
      } catch {
        if (seq.current === id) setResults([]);
      }
    }, 120);
    return () => clearTimeout(t);
  }, [q, commandsOnly, p.open, mode]);

  // Pages from history matching what was typed (not the completion shown after it).
  const typedText = fill && fill.full === query ? fill.typed : query;
  const lookup = commandsOnly || mode === "task" ? "" : typedText.trim();
  /** Nothing typed yet, on any page of Relay: the sites visited most are listed instead. */
  const idle = p.open && mode === "search" && !commandsOnly && !lookup;
  const histSeq = useRef(0);
  useEffect(() => {
    if (!p.open || (!lookup && !idle)) {
      setVisited([]);
      setTopLoaded(false);
      return;
    }
    const id = ++histSeq.current;
    const t = setTimeout(() => {
      (lookup ? api.history.suggest(lookup, 6) : api.history.top(6)).then(
        (found) => {
          if (histSeq.current !== id) return;
          setVisited(found);
          setTopLoaded(!lookup);
          if (!lookup && found.length) setHighlighted("hist-0");
        },
        () => histSeq.current === id && setVisited([]),
      );
    }, lookup ? 30 : 0);
    return () => clearTimeout(t);
  }, [lookup, idle, p.open]);

  /** Types into the field, then finishes a site or page address from history after it (selected). */
  const onType = (value: string) => {
    const grew = inserting.current;
    inserting.current = false;
    const id = ++fillSeq.current;
    const field = inputRef.current;
    const canFill = p.browsing && grew && field && field.selectionStart === value.length &&
      field.selectionEnd === value.length && !value.trimStart().startsWith(">");
    // Keep a matching address in place while typing through its selected suffix.
    // Clearing it for even one frame makes the centered input jump sideways.
    if (canFill && fill && value.length > fill.typed.length && value.length < fill.full.length &&
        fill.full.startsWith(value) && !/[?#]/.test(value)) {
      setFill({ typed: value, full: fill.full });
      return;
    }
    setQuery(value);
    setFill(null);
    if (!canFill) return;
    void api.history.autofill(value).then(
      (rest) => {
        // A slower answer for text that has since changed is dropped.
        if (!rest || id !== fillSeq.current || document.activeElement !== field ||
            field.value !== value || field.selectionStart !== value.length || field.selectionEnd !== value.length) return;
        setFill({ typed: value, full: value + rest });
        setQuery(value + rest);
      },
      () => {},
    );
  };
  useLayoutEffect(() => {
    const field = inputRef.current;
    if (!fill || !field) return;
    // When the full value hasn't changed, React can leave the native edit in place until after layout.
    if (field.value === fill.typed) field.value = fill.full;
    if (field.value === fill.full) field.setSelectionRange(fill.typed.length, fill.full.length);
  }, [fill]);

  const close = () => p.onOpenChange(false);
  const run = (fn: () => void) => () => {
    close();
    fn();
  };

  const bookmarks = useBookmarks(p.open).snapshot;
  const bookmarkVault = bookmarks && !bookmarks.error ? bookmarks.vaultPath : "";
  const actions: Entry[] = useMemo(
    () => [
      { id: "add-task", label: "Add task", keywords: "new todo to-do tick", icon: <IconChecklist />, shortcut: "addTask", keepOpen: true, run: () => enterTask("") },
      { id: "compose", label: "Compose new message", keywords: "write new email", icon: <IconEdit />, shortcut: "compose", run: p.onCompose },
      { id: "sync", label: "Check for new mail", keywords: "sync refresh fetch", icon: <IconRefresh />, shortcut: "sync", run: p.onSync },
      { id: "unread", label: "Show unread only", keywords: "filter", icon: <IconFilter />, run: () => p.onFilter("unread") },
      { id: "starred", label: "Show starred", keywords: "filter flagged", icon: <IconStar />, run: () => p.onFilter("starred") },
      { id: "all", label: "Show all mail", keywords: "filter clear", icon: <IconInbox />, run: () => p.onFilter("all") },
      // A command for each theme other than the current one.
      ...(
        [
          { id: "theme-light", theme: "light", label: "Switch to light theme", icon: <IconSun /> },
          { id: "theme-dark", theme: "dark", label: "Switch to dark theme", icon: <IconMoon /> },
          { id: "theme-mixed", theme: "mixed", label: "Switch to mixed theme", icon: <IconCircleHalf2 /> },
        ] as const
      )
        .filter((t) => t.theme !== resolvedTheme)
        .map(({ theme, ...t }) => ({ ...t, keywords: "appearance mode", run: () => setTheme(theme) })),
      { id: "sidebar", label: "Toggle sidebar", keywords: "hide show", icon: <IconLayoutSidebar />, fixedKey: "alt+d", run: toggleSidebar },
      { id: "reopen-tab", label: "Reopen closed tab", keywords: "restore undo close last recently browser page", icon: <IconArrowBackUp />, shortcut: "reopenTab", run: reopenTab },
      { id: "history", label: "Open history", keywords: "library visited pages browsing recent sites", icon: <IconHistory />, shortcut: "history", run: () => toggleLibrary("history") },
      { id: "downloads", label: "Open downloads", keywords: "library downloaded files", icon: <IconDownload />, shortcut: "downloads", run: () => toggleLibrary("downloads") },
      { id: "settings", label: "Open settings", keywords: "preferences accounts shortcuts hotkeys keyboard appearance", icon: <IconSettings />, shortcut: "settings", run: p.onSettings },
      { id: "add-bookmark", label: "Add bookmark", keywords: "save link page picture video bookmarks", icon: <IconBookmark />, run: () => openBookmarkDialog({ kind: "add" }) },
      {
        id: "bookmark-clipboard", label: "Save bookmark from clipboard", keywords: "paste link picture bookmarks", icon: <IconBookmark />,
        run: () => (bookmarkVault ? void captureClipboard(bookmarkVault, null) : openBookmarkDialog({ kind: "add" })),
      },
      { id: "new-bookmark-board", label: "New bookmark board", keywords: "create collection bookmarks", icon: <IconBookmark />, run: () => openBookmarkDialog({ kind: "board" }) },
      { id: "bookmark-settings", label: "Bookmark settings", keywords: "bookmarks preferences vault appearance", icon: <IconBookmark />, run: () => p.onSettings("bookmarks") },
    ],
    [p.onCompose, p.onSync, p.onFilter, p.onSettings, onModeChange, resolvedTheme, setTheme, toggleSidebar, bookmarkVault],
  );

  const destinations: Entry[] = useMemo(() => {
    const labels = sortedLabels(p.accounts);
    return [
      { id: "go-home", label: "Home", keywords: "overview dashboard start", icon: <IconSmartHome />, run: () => p.onNavigate({ kind: "home" }) },
      { id: "go-tasks", label: "Tasks", keywords: "to-do todo tick list", icon: <IconChecklist />, run: () => p.onNavigate({ kind: "tasks" }) },
      { id: "go-calendar", label: "Calendar", keywords: "events schedule week agenda google", icon: <CalendarIcon />, run: () => p.onNavigate({ kind: "calendar" }) },
      { id: "go-bookmarks", label: "Bookmarks", keywords: "saved board collection home", icon: <IconBookmark />, run: () => showBookmarks(null) },
      { id: "go-code", label: "Code", keywords: "claude agent sessions coding terminal", icon: <IconTerminal2 />, run: () => p.onNavigate({ kind: "code" }) },
      ...(bookmarks?.boards ?? []).map((board) => ({
        id: `go-bookmark-board-${board.id}`,
        label: `Bookmark board · ${board.name}`,
        keywords: "bookmarks saved collection",
        icon: <BoardIcon icon={board.icon} />,
        run: () => showBookmarks(board.id),
      })),
      { id: "go-cleanup", label: "Clean up", keywords: "senders group bulk delete tidy declutter", icon: <IconSparkles />, run: () => p.onNavigate({ kind: "cleanup" }) },
      { id: "go-all", label: "All inboxes", keywords: "home everything", icon: <IconInbox />, shortcut: "goAll", run: () => p.onNavigate({ kind: "all" }) },
      ...labels.map((label) => ({
        id: `go-label-${label}`,
        label,
        keywords: "group inbox",
        icon: <Ico icon={labelIcon(label)} />,
        run: () => p.onNavigate({ kind: "label", label }),
      })),
      ...p.accounts.flatMap((a) =>
        FOLDERS.map((f) => ({
          id: `go-${a.id}-${f.id}`,
          label: f.label,
          hint: a.email,
          keywords: `${a.email} ${a.label} gmail ${f.id}`,
          icon: f.id === "inbox" ? <Dot color={a.color} /> : <f.icon />,
          bareIcon: f.id === "inbox",
          onlyWhenSearching: f.id !== "inbox",
          run: () => p.onNavigate({ kind: "account", id: a.id, folder: f.id }),
        })),
      ),
    ];
  }, [p.accounts, p.onNavigate, bookmarks?.boards]);

  // Private conversations and groups (not channels or archived chats), once something is typed.
  const tg = useTelegram();
  const shownChats = useMemo(() => {
    if (!q || tg.status?.stage !== "ready") return [];
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return tg.chats
      .filter((c) => !c.archived && c.kind !== "channel" && words.every((w) => c.name.toLowerCase().includes(w)))
      .slice(0, 6);
  }, [q, tg.chats, tg.status]);
  const openChat = (c: TgChat) => {
    p.onNavigate({ kind: "chats", folder: null });
    requestOpenChat(c.id);
  };

  const shownActions = q ? actions.filter((e) => matches(e, q)) : actions;
  // Without a query, list just each account's inbox; typing reveals the other folders.
  const shownDestinations = q ? destinations.filter((e) => matches(e, q)) : destinations.filter((e) => !e.onlyWhenSearching);

  // Modified shortcuts can close the bar or jump to task mode. Plain keys keep typing.
  const onKeyDown = (e: React.KeyboardEvent) => {
    // Shift+Delete forgets the highlighted page, as in Zen.
    const row = e.key === "Delete" && e.shiftKey ? /^hist-(\d+)$/.exec(highlighted) : null;
    const page = row && visited[Number(row[1])];
    if (page) {
      e.preventDefault();
      void api.history.forget(page.url).then(() => setVisited((v) => v.filter((h) => h !== page)));
      return;
    }
    const modified = e.ctrlKey || e.metaKey || e.altKey;
    const action = modified ? matchShortcut(e.nativeEvent, "list") : null;
    if (action === "commandBar" || (p.browsing && e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "l")) {
      // Ctrl+K, or Ctrl+L on the Browser page (as in Zen), closes the bar again.
      e.preventDefault();
      close();
    } else if (action === "addTask") {
      e.preventDefault();
      if (mode === "task") focusRow("input");
      else enterTask("");
    } else if (e.key === "Tab" && mode === "search") {
      // Tab switches to task mode, carrying over what's typed (without the ">" of commands-only).
      e.preventDefault();
      enterTask(commandsOnly ? q : query);
    }
  };

  /**
   * The input row (72px): the mode's icon or chip on the left and the bar's key on the right, in equal
   * slots so the typed text is centred on the whole bar. The placeholder is drawn over the field so it
   * can shine without repainting the input.
   */
  const field = (input: ReactNode, placeholder: string) => (
    <div className="cb-input-row flex h-[72px] shrink-0 items-center px-5">
      {/* Task mode is just the field; search keeps its icon and the bar's key. */}
      {mode === "search" && (
        <span className="flex w-28 shrink-0 items-center">
          <IconSearch className={cn("cb-muted size-5", swaps > 0 && "cb-icon-back")} />
        </span>
      )}
      <span className="relative h-full min-w-0 flex-1">
        {input}
        {!query && (
          <span aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden text-[18px] whitespace-pre">
            <span className="cb-placeholder">{placeholder}</span>
          </span>
        )}
      </span>
      {mode === "search" && (
        <span className="flex w-28 shrink-0 justify-end">
          <ShortcutKbd id="commandBar" />
        </span>
      )}
    </div>
  );

  /** A key hint in the footer: its keys (each sinks while held), then what it does. */
  const hint = (keys: HintKey[], label: string, pushRight = false) => (
    <span className={cn("flex items-center gap-1", pushRight && "ml-auto")}>
      {keys.map((k) => (
        <span key={k} className="cb-key" data-pressed={held.includes(k) ? "" : undefined}>
          {KEY_FACE[k]}
        </span>
      ))}
      <span data-label className="ml-1">{label}</span>
    </span>
  );
  const footer = (hints: ReactNode) => (
    <div className="cb-footer flex h-12 shrink-0 items-center gap-5 px-[19px] text-xs font-semibold select-none">{hints}</div>
  );

  const entry = (e: Entry) => (
    <CommandItem key={e.id} value={e.id} onSelect={e.keepOpen ? e.run : run(e.run)} className={ROW}>
      {e.bareIcon ? e.icon : <Tile>{e.icon}</Tile>}
      <span className="truncate">{e.label}</span>
      {e.hint && <span className="cb-muted truncate text-sm">{e.hint}</span>}
      {(e.shortcut || e.fixedKey) && (
        <CommandShortcut className="tracking-normal">
          <ShortcutKbd id={e.shortcut} keys={e.fixedKey} />
        </CommandShortcut>
      )}
    </CommandItem>
  );

  const placeholder = "Search or enter command";

  /**
   * The web row opens a new tab, or goes there in the tab whose address is being edited. Browser views put it first; other views put it after mail search.
   */
  const openWeb = (input: string) => {
    wentWeb.current = true;
    keepTyped("");
    go(input, editing.current?.tab);
    if (!p.browsing) p.onNavigate({ kind: "browser" });
  };
  const webUrl = q && !commandsOnly ? toUrl(q) : "";
  const isSearch = webUrl?.startsWith("https://www.google.com/search?");
  const webRow = webUrl && (
    <CommandGroup value="web-actions">
      <CommandItem
        value="web"
        aria-label={isSearch ? `Search Google for ${q}` : `Open ${q}`}
        onSelect={run(() => openWeb(q))}
        className={ROW}
      >
        <Tile><IconSwap>{isSearch ? <IconSearch /> : <IconWorld />}</IconSwap></Tile>
        <span data-label className="truncate font-medium">{q}</span>
      </CommandItem>
    </CommandGroup>
  );

  /** Pages visited before, from history (Zen's address bar lists them above everything else). */
  const historyGroup = idle && topLoaded && visited.length === 0 ? (
    // Nothing visited yet: say what will fill this spot (not a row; it can't be chosen).
    <CommandGroup heading="Suggestions">
      <div className="cb-muted flex h-11 items-center gap-3 px-3 text-sm">
        <Tile><IconWorld /></Tile>
        <span>Sites you visit will show up here.</span>
      </div>
    </CommandGroup>
  ) : !commandsOnly && visited.length > 0 && (
    <CommandGroup value="history" heading={lookup ? undefined : "Suggestions"}>
      {visited.map((h, i) => (
        <CommandItem key={h.url} value={`hist-${i}`} onSelect={run(() => openWeb(h.url))} className={ROW}>
          <span className="flex size-6 shrink-0 items-center justify-center">
            {localPng(h.icon) ? <img src={h.icon} alt="" draggable={false} className="size-4 rounded-[3px]" /> : <IconWorld className="cb-muted size-4" />}
          </span>
          <span className="truncate">{h.title || siteLabel(h.url)}</span>
          {h.title && <span className="cb-muted min-w-0 truncate text-sm">{siteLabel(h.url)}</span>}
        </CommandItem>
      ))}
    </CommandGroup>
  );

  return (
      <Dialog open={p.open} onOpenChange={p.onOpenChange}>
        <DialogContent
          ref={panel}
          showCloseButton={false}
          // Styled in styles.css (.cmdbar), on the menus' frosted glass; follows the theme as the menus do.
          className="cmdbar menu-glass"
          overlayClassName="cmdbar-scrim"
          onKeyDownCapture={(e) => {
            if (webUrl === null && p.browsing && mode === "search" && e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.stopPropagation();
              return;
            }
            const k = e.key;
            if (isHintKey(k)) setHeld((h) => (h.includes(k) ? h : [...h, k]));
          }}
          onKeyUpCapture={(e) => {
            // ">" can come up as "." once Shift is let go first.
            const up: string[] = e.key === "." || e.key === "Shift" ? [">"] : [e.key];
            setHeld((h) => (h.some((k) => up.includes(k)) ? h.filter((k) => !up.includes(k)) : h));
          }}
        >
          <DialogTitle className="sr-only">Command bar</DialogTitle>
          <DialogDescription className="sr-only">
            {mode === "task" ? "Add a task: name it, then pick its section and status." : "Search mail, run a command, or jump to a folder."}
          </DialogDescription>
          {mode === "task" ? (
            <div onKeyDown={onTaskKeyDown}>
              {field(
                <input
                  ref={taskInput}
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Add a task…"
                  aria-label="Task name"
                  className={INPUT}
                />,
                "Add a task…",
              )}

              <div className="cb-body overflow-hidden">
              <div ref={bodyRef}>
              <div className={cn("flex flex-col gap-0.5 px-3 pt-1 pb-3", swaps > 0 && "cb-swap")}>
                {t.status === "ready" ? (
                  <>
                    <OptionRow
                      row="section"
                      label="Section"
                      icon={<IconFolder />}
                      rowRef={(el) => (rows.current.section = el)}
                      onStep={stepSection}
                      held={held}
                      value={sectionLabel(section)}
                    />
                    <OptionRow
                      row="status"
                      label="Status"
                      icon={<IconSwap><StatusGlyph style={{ color: statusColor }} /></IconSwap>}
                      rowRef={(el) => (rows.current.status = el)}
                      onStep={stepStatus}
                      held={held}
                      value={STATUS_META[taskStatus].label}
                      valueColor={statusColor}
                    />
                  </>
                ) : t.status === "loading" ? (
                  <div className="cb-muted flex h-11 items-center gap-3 px-3">
                    <Spinner />
                    Loading tasks…
                  </div>
                ) : (
                  <div className="cb-muted flex min-h-11 items-center gap-3 px-3 text-sm">
                    <span className="flex-1">{t.vaultPath ? (t.error ?? "Tasks aren't available.") : "Connect your Obsidian vault to add tasks."}</span>
                    <Button size="sm" onClick={() => void chooseVault(t.vaultPath)}>
                      {t.vaultPath ? "Choose another folder" : "Choose vault folder"}
                    </Button>
                  </div>
                )}
              </div>

              {footer(
                <>
                  {hint(["Enter"], "Add")}
                  {hint(["ArrowDown", "ArrowUp"], "Move")}
                  {hint(["ArrowLeft", "ArrowRight"], "Change")}
                  {hint(["Tab"], "Back to search", true)}
                </>,
              )}
              </div>
              </div>
            </div>
          ) : (
          <Command
            shouldFilter={false}
            loop
            onKeyDown={onKeyDown}
            value={highlighted}
            onValueChange={setHighlighted}
            // As Raycast: the pointer only hovers a row (fainter, styles.css); the keys move the selection.
            disablePointerSelection
            className="rounded-none! bg-transparent p-0"
          >
            {field(
              <CommandPrimitive.Input
                ref={inputRef}
                autoFocus
                value={query}
                onValueChange={onType}
                onInputCapture={(e) => {
                  const event = e.nativeEvent as InputEvent;
                  inserting.current = !event.isComposing && event.inputType.startsWith("insert");
                }}
                placeholder={placeholder}
                className={INPUT}
              />,
              placeholder,
            )}

            <div className="cb-body overflow-hidden">
            <div ref={bodyRef}>
            <CommandList
              ref={scrollFades}
              className={cn("cb-list px-1 pt-1 pb-3.5", swaps > 0 && "cb-swap")}
              style={{ maxHeight: query === openedWith ? "var(--cb-list-rest-height)" : "var(--cb-list-max-height)", scrollPaddingBlock: "8px 24px" }}
            >
              <CommandEmpty className="cb-muted py-10">Nothing matches “{q}”.</CommandEmpty>

              {webUrl === null && (
                <div className="px-3 py-2 text-sm">Enter a full web address or type ? followed by a space to search.</div>
              )}
              {/* The web first, as in Zen: Google (or the address typed), then pages visited, then Relay's own. */}
              {webRow}
              {historyGroup}

              {q && !commandsOnly && p.canFilterMail && (
                <CommandGroup heading="Search">
                  <CommandItem value="search" onSelect={run(() => p.onSearch(q))} className={ROW}>
                    <Tile>
                      <IconSearch />
                    </Tile>
                    <span data-label className="truncate">
                      Search {p.scopeLabel} for “<span className="font-medium">{q}</span>”
                    </span>
                    <CommandShortcut className="tracking-normal">
                      <Kbd>Enter</Kbd>
                    </CommandShortcut>
                  </CommandItem>
                </CommandGroup>
              )}


              {!commandsOnly && isWebUrl(q) && (
                <CommandGroup heading="Bookmark">
                  <CommandItem value="add-bookmark-url" onSelect={run(() => openBookmarkDialog({ kind: "add", url: q.trim() }))} className={ROW}>
                    <Tile><IconBookmark /></Tile>
                    <span data-label className="truncate">Add bookmark for “<span className="font-medium">{q.trim()}</span>”</span>
                  </CommandItem>
                </CommandGroup>
              )}

              {shownChats.length > 0 && !commandsOnly && (
                <CommandGroup heading="Chats">
                  {shownChats.map((c) => (
                    <CommandItem key={c.id} value={`chat-${c.id}`} onSelect={run(() => openChat(c))} className={ROW}>
                      <ChatAvatar id={c.id} name={c.name} hasPhoto={c.hasPhoto} saved={c.kind === "saved"} size={24} />
                      <span className="truncate">{c.name}</span>
                      {c.kind === "group" && <span className="cb-muted text-sm">Group</span>}
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}

              {results.length > 0 && (
                <CommandGroup heading="Messages">
                  {results.map((m) => {
                    const a = p.accountById.get(m.accountId);
                    return (
                      <CommandItem
                        key={m.id}
                        value={`msg-${m.id}`}
                        onSelect={run(() => p.onOpenMessage(m))}
                        className="gap-3 px-3 py-2"
                      >
                        <Avatar size="sm">
                          <AvatarFallback className="text-2xs">{initials(m.from.name, m.from.email)}</AvatarFallback>
                        </Avatar>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-title">{m.subject || "(no subject)"}</span>
                          <span className="cb-muted block truncate text-xs">
                            {senderName(m.from)} · {m.snippet}
                          </span>
                        </span>
                        {a && <Dot color={a.color} />}
                        <span className="cb-muted shrink-0 text-xs">{listDate(m.date)}</span>
                      </CommandItem>
                    );
                  })}
                </CommandGroup>
              )}

              {shownActions.length > 0 && <CommandGroup heading="Actions">{shownActions.map(entry)}</CommandGroup>}
              {shownDestinations.length > 0 && <CommandGroup heading="Go to">{shownDestinations.map(entry)}</CommandGroup>}
            </CommandList>

            {footer(
              <>
                {hint([">"], "Commands only")}
                {hint(["Tab"], "Add task")}
                {hint(["ArrowDown", "ArrowUp"], "Navigate", true)}
                {hint(["Enter"], "Open")}
              </>,
            )}
            </div>
            </div>
          </Command>
          )}
          <OnRemoved run={p.onRemoved} />
        </DialogContent>
      </Dialog>
  );
}

/** Calls `run` when it leaves the page: inside a dialog, that's once its closing animation is over. */
function OnRemoved({ run }: { run: () => void }) {
  useEffect(() => run, [run]);
  return null;
}

/**
 * The command bar, which the field in the window strip (AddressBar) opens. It's there only while it's open or
 * closing, so tasks, chats and pages changing don't redraw a bar nobody sees.
 */
export function CommandBar(p: Props) {
  const [mounted, setMounted] = useState(p.open);
  if (p.open && !mounted) setMounted(true);
  const open = useRef(p.open);
  open.current = p.open;
  // (Opened again before it was gone: it stays.)
  const onRemoved = useCallback(() => { if (!open.current) setMounted(false); }, []);
  return mounted ? <CommandPanel {...p} onRemoved={onRemoved} /> : null;
}

/** Copies the page's address, at the left end of the docked address: shown on hover, then a tick for as long as it says so. */
function CopyLinkButton({ tab }: { tab: number }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <span className="absolute top-1/2 left-[5px] flex -translate-y-1/2">
      <StripTip label="Copy link" shortcut="copyLink">
        <Button type="button" variant="ghost" size="icon-2xs" aria-label={copied ? "Link copied" : "Copy link"} data-strip-chip=""
          onClick={() => void copyLink(tab).then(setCopied)}
          className={cn("text-muted-foreground transition-opacity duration-150 focus-visible:opacity-100", copied ? "opacity-100" : "opacity-0 group-hover/bar:opacity-100")}>
          {copied ? <IconCheck /> : <IconLink />}
        </Button>
      </StripTip>
    </span>
  );
}

/** The field in the window strip. */
export function AddressBar({ tab, onOpen, ...p }: Pick<Props, "search" | "onSearch" | "browsing"> & {
  /** The page it's for, in a split; otherwise the one in front. */
  tab?: number;
  onOpen: () => void;
  /** What it shows on a Relay page, where a web page would show its site: "Home", "Bookmarks"… */
  pageName: string;
}) {
  /** The web page it names, when the Browser page is showing one. */
  const front = usePageInFront(p.browsing && tab === undefined);
  const own = useTab(tab);
  const page = own ?? front;

  // The site settings card (browser/site-settings.tsx) is open: its icon stays shown. The card closes by
  // itself when this window is pressed (the layer loses focus first), so a press on the icon while it's open
  // is told by when the press began and when the card closed: that press only closes it.
  const [siteSettingsOpen, setSiteSettingsOpen] = useState(false);
  const siteSettingsClosed = useRef(0);
  const siteSettingsPress = useRef({ at: 0, wasOpen: false });
  const siteSettingsOpenRef = useRef(false);
  siteSettingsOpenRef.current = siteSettingsOpen;
  useEffect(() => {
    if (!isTauri) return;
    const closed = api.browser.layer.onClosed((surface) => {
      if (surface !== "site-settings") return;
      siteSettingsClosed.current = Date.now();
      setSiteSettingsOpen(false);
    });
    return () => void closed.then(fn => fn());
  }, []);
  // A different page in front has its own settings: the card is gone with the layer's focus, and the icon rests.
  const pageId = page?.id;
  useEffect(() => setSiteSettingsOpen(false), [pageId]);
  const switching = useBrowserSelect(s => s.switching);
  const titleOnly = useTitleOnly();
  const docked = page && (switching ? pageLabel("", "") : pageLabel(page.url, page.title));

  return (
      // Centred in the window strip: the page in front ("site / title", as Zen docks it), or the applied search
      // when there is one.
      <div data-address-bar="" className="group/bar relative w-full">
        <button
          type="button"
          onClick={() => (page ? focusAddress() : onOpen())}
          data-strip-pill=""
          className="flex h-8 w-full items-center gap-2 rounded-lg border bg-background pr-[5px] pl-2.5 text-sm text-muted-foreground/70 transition-[border-color,box-shadow] duration-200 ease-(--ease-out-soft) outline-none focus-visible:border-field-focus"
        >
          {docked ? (
            <span className="docked-label flex min-w-0 flex-1 items-center justify-center gap-1 px-12 text-xs font-semibold">
              {docked.insecure && <span className="shrink-0 font-semibold text-foreground">Not secure</span>}
              {titleOnly && docked.title ? (
                <bdi className="min-w-0 truncate text-foreground">{docked.title}</bdi>
              ) : (
                <>
                  <bdi dir="rtl" className="max-w-full min-w-0 shrink truncate font-semibold text-foreground">
                    <bdi dir="ltr">{docked.host}</bdi>
                  </bdi>
                  {docked.title && <bdi className="docked-title min-w-0 max-w-[45%] shrink-[10] truncate"> / {docked.title}</bdi>}
                </>
              )}
            </span>
          ) : !p.search && !p.browsing ? (
            // A Relay page: the bar reads like a docked web page, with the page's name where a site's would be.
            <span className="flex min-w-0 flex-1 items-center justify-center px-12 text-xs font-semibold">
              <span className="min-w-0 truncate text-foreground">{p.pageName}</span>
            </span>
          ) : (
            <>
              <IconSearch className="size-4 shrink-0" />
              <span className="flex-1 truncate text-left">
                {p.search ? <span className="text-foreground">{p.search}</span> : p.browsing ? "Search or enter address…" : "Search…"}
              </span>
              {!p.search && <ShortcutKbd id="commandBar" />}
            </>
          )}
        </button>
        {docked && !switching && page && <LoadingGlow loading={page.loading} />}
        {/* (Keyed by address: the tick never carries over to another page.) */}
        {docked && !switching && page && validSessionUrl(page.url) && <CopyLinkButton key={`${page.id} ${page.url}`} tab={page.id} />}
        {docked && !switching && page && (
          // Where the search shows its shortcut, on hover: the page's zoom (off 100% only; a click resets it)
          // and the site's settings, its permissions.
          <span className="absolute top-1/2 right-[5px] flex -translate-y-1/2 items-center gap-1">
            {page.zoom !== undefined && Math.abs(page.zoom - 1) > 0.005 && (
              <StripTip label="Reset zoom" keys="ctrl+0">
                <button type="button" data-strip-chip="" aria-label={`Zoom ${Math.round(page.zoom * 100)}%, reset`} onClick={() => zoomPage("reset", page.id)}
                  className={cn(keyChip, "cursor-pointer bg-background font-sans opacity-0 transition-[opacity,color,background-color,border-color] duration-150 outline-none group-hover/bar:opacity-100 focus-visible:opacity-100 hover:border-border-strong hover:text-foreground focus-visible:border-field-focus")}>
                  {Math.round(page.zoom * 100)}%
                </button>
              </StripTip>
            )}
            {page.url.startsWith("https://") && (
              <StripTip label="Site settings">
                <Button type="button" variant="ghost" size="icon-2xs" aria-label="Site settings" data-strip-chip=""
                  aria-expanded={siteSettingsOpen}
                  onPointerDown={() => { siteSettingsPress.current = { at: Date.now(), wasOpen: siteSettingsOpenRef.current }; }}
                  onClick={(e) => {
                    const press = siteSettingsPress.current;
                    if (press.wasOpen || siteSettingsClosed.current >= press.at - 150) return;
                    // The card hangs below the title bar, as far under it as the address bar sits above its bottom edge,
                    // and ends where the address bar does.
                    const at = cardAnchor(e.currentTarget);
                    if (!at) return;
                    void api.browser.showSiteSettings({ tab: page.id, ...at })
                      .then(shown => setSiteSettingsOpen(shown)).catch(() => {});
                  }}
                  className={cn("text-muted-foreground transition-opacity duration-150 focus-visible:opacity-100", siteSettingsOpen ? "bg-black/7 text-foreground opacity-100 dark:bg-white/10" : "opacity-0 group-hover/bar:opacity-100")}>
                  <IconAdjustmentsHorizontal />
                </Button>
              </StripTip>
            )}
          </span>
        )}
        {p.search && (
          // (The wrapper holds the position, so the button's own press nudge doesn't fight the centring.)
          <span className="absolute top-1/2 right-1.5 flex -translate-y-1/2">
            <Button type="button" variant="ghost" size="icon-2xs" aria-label="Clear search" onClick={() => p.onSearch("")} className="text-muted-foreground">
              <IconX />
            </Button>
          </span>
        )}
      </div>
  );
}
