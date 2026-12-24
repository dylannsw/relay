import { IconSwap } from "@/components/icon-swap";
import { SidebarBrand } from "@/components/title-bar";
import { Fragment, memo, useEffect, useRef, useState } from "react";
import {
  IconAlertCircle,
  IconArrowLeft,
  IconBriefcase,
  IconBriefcase2,
  IconFolder,
  IconBrandTelegram,
  IconMilitaryRank,
  IconUsers,
  IconBookmark,
  IconPlus,
  IconX,
  IconChecklist,
  IconSchool,
  IconInbox,
  IconLogin2,
  IconSettings,
  IconSmartHome,
  IconSparkles,
  IconTag,
  IconUser,
  type TablerIcon,
} from "@tabler/icons-react";
import { CalendarIcon, DraftIcon } from "@/components/icons";
import { cn } from "@/lib/utils";
import { useHandlers } from "@/lib/handlers";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarCount,
  SidebarMenuBadge,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { ShortcutKbd } from "@/components/shortcut-kbd";
import { Sprite, type SpriteCue } from "@/components/library/sprite";
import { setLibrary, toggleLibrary, useLibrary } from "@/library/store";
import { LibraryPanel } from "@/components/library/library-panel";
import { useDownloads } from "@/downloads/store";
import { DownloadCard } from "@/components/downloads/download-card";
import { MediaCard } from "@/components/browser/media-card";
import librarySprite from "@/assets/zen/library-sprite.svg?raw";
import { ColorDot } from "@/components/color-dot";
import { SidebarHoverPill } from "@/components/sidebar-hover-pill";
import { FOLD, RowChevron } from "@/components/sidebar-row";
import type { Account, Folder } from "@/types";
import { relativeTime } from "@/format";
import { FOLDERS } from "@/folders";
import { useTasks } from "@/tasks/store";
import { useTodayEvents } from "@/calendar/events";
import { unreadChats, useTelegram } from "@/telegram/store";
import { startAgent, useAgent, waitingSessions } from "@/agent/store";
import { ArchivedMenu, CodeSidebarItems } from "@/components/code/code-sidebar";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AnimatePresence, LayoutGroup, motion, useIsPresent, useReducedMotion } from "motion/react";
import { glide, tabClose, tabSlide } from "@/lib/motion";
import { activate as activateTab, closeTab, newTab, openTabMenu, reorderTabs, runTabMenu, tabMenuRows, useBrowserSelect } from "@/browser/store";
import { TabDragCard, useTabDrag } from "@/components/browser/tab-drag";
import { SplitCards } from "@/components/browser/split-drop";
import { settleSplits, splitOf } from "@/browser/split";
import { ContextMenu, ContextMenuTrigger, ContextMenuContent, ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { isTauri, type BrowserTabInfo } from "@/api";
import { TabHoverCards, tabTitle } from "@/components/browser/tab-hover-card";
import { BrowserFavicon } from "@/components/browser/favicon";
import { Tip } from "@/components/tip";

/**
 * Home, or the Tasks list (optionally filtered to a section). Mail: all inboxes and groups show
 * inbox mail; a single account can show any of its folders.
 */
export type View =
  | { kind: "home" }
  | { kind: "tasks" }
  | { kind: "calendar" }
  | { kind: "bookmarks" }
  /** Web pages in tabs. */
  | { kind: "browser" }
  /** Claude Code sessions. */
  | { kind: "code" }
  | { kind: "all" }
  | { kind: "label"; label: string }
  | { kind: "account"; id: string; folder: Folder }
  /** One account's drafts: messages being written, saved on this PC. */
  | { kind: "drafts"; id: string }
  /** Sender groups of one account's (or every account's) inbox or archive, for bulk tidying. */
  | { kind: "cleanup" }
  /** Telegram: All chats (folder null) or one of your Telegram folders. */
  | { kind: "chats"; folder: number | null };

/** Home, Tasks, Calendar, Chats and Drafts: pages without the mail list. */
export const isPageView = (v: View) =>
  v.kind === "home" || v.kind === "tasks" || v.kind === "calendar" || v.kind === "bookmarks" || v.kind === "browser" || v.kind === "code" || v.kind === "chats" || v.kind === "drafts";

/** An icon for a Telegram folder, guessed from its name. */
export function chatFolderIcon(title: string): TablerIcon {
  const t = title.toLowerCase();
  if (/intern/.test(t)) return IconBriefcase2;
  if (/work|job|office/.test(t)) return IconBriefcase;
  if (/friend|family|personal/.test(t)) return IconUsers;
  if (/army|military|ns\b|camp|unit/.test(t)) return IconMilitaryRank;
  if (/school|uni|class|study/.test(t)) return IconSchool;
  return IconFolder;
}

const LABEL_ORDER = ["Personal", "Work", "School"];
const LABEL_ICONS: Record<string, TablerIcon> = {
  Personal: IconUser,
  Work: IconBriefcase,
  School: IconSchool,
};

/** Icon for an account group (Personal, Work, School, or a custom one). */
export const labelIcon = (label: string): TablerIcon => LABEL_ICONS[label] ?? IconTag;

interface Props {
  accounts: Account[];
  view: View;
  onView: (v: View) => void;
  /** Signs an account in again after its sign-in expires. Adding accounts lives in Settings. */
  onReconnect: () => void;
  onOpenSettings: () => void;
  /** Saved drafts per account id. */
  draftCounts?: Record<string, number>;
  className?: string;
}

/** The groups' side padding: 6px, a little tighter than the stock 8px. */
const GUTTER = "px-1.5";

const sameView = (a: View, b: View) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Account groups in sidebar order: Personal, Work, School, then any others A–Z. Only labels two or
 * more accounts share: a group of one is the same inbox as that account's own entry.
 */
export function sortedLabels(accounts: Account[]): string[] {
  const counts = new Map<string, number>();
  for (const a of accounts) counts.set(a.label, (counts.get(a.label) ?? 0) + 1);
  return [...counts.keys()].filter((l) => counts.get(l)! >= 2).sort((a, b) => {
    const ia = LABEL_ORDER.indexOf(a);
    const ib = LABEL_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
}

/**
 * Marks a sidebar button as a Ctrl+Tab stop for `v`. Only top-level items get one: each account
 * counts once, as its inbox (its other folders aren't stops of their own), and Chats counts once,
 * as All chats.
 */
const stop = (v: View) => ({ "data-sidebar-stop": JSON.stringify(v) });

/**
 * The sidebar's stops, top to bottom, read from the rendered sidebar so Ctrl+Tab always follows
 * its order. Before the sidebar has rendered, falls back to the pages and accounts.
 */
let lastStops: View[] = [];
function sidebarViews(accounts: Account[]): View[] {
  const marked = [...document.querySelectorAll<HTMLElement>("[data-sidebar-stop]")]
    .map((el) => JSON.parse(el.dataset.sidebarStop!) as View);
  // In Code mode only the Code tab is left: step on through Hub's items as they were last shown.
  if (marked.length > 1) lastStops = marked;
  if (lastStops.length) return lastStops;
  return [
    { kind: "home" },
    { kind: "tasks" },
    { kind: "calendar" },
    { kind: "bookmarks" },
    { kind: "browser" },
    { kind: "code" },
    ...accounts.map((a): View => ({ kind: "account", id: a.id, folder: "inbox" })),
  ];
}

/** The view `step` items after (or before, when negative) `current` in the sidebar, wrapping round. */
export function stepSidebarView(accounts: Account[], current: View, step: number): View {
  const views = sidebarViews(accounts);
  // A filtered Tasks list, another of an account's folders or a Telegram folder counts as that item.
  const at = views.findIndex((v) =>
    v.kind === "account" && (current.kind === "account" || current.kind === "drafts")
      ? v.id === current.id
      : v.kind === "label" && current.kind === "label"
        ? v.label === current.label
        : v.kind === current.kind,
  );
  const i = at < 0 ? (step > 0 ? -1 : 0) : at;
  return views[(i + step + views.length) % views.length]!;
}

/** An account that expands to its Inbox, Drafts, Archived, Deleted and Spam folders. */
function AccountItem({ account: a, view, onView, onReconnect, drafts }: {
  account: Account;
  view: View;
  onView: (v: View) => void;
  onReconnect: () => void;
  drafts: number;
}) {
  const viewing = (view.kind === "account" || view.kind === "drafts") && view.id === a.id;
  const draftsView: View = { kind: "drafts", id: a.id };
  const [open, setOpen] = useState(viewing);
  /** Expanded by going to it (Ctrl+Tab, the command bar…), not by you: it closes again when you move on. */
  const autoOpened = useRef(viewing);
  // Going to one of this account's folders from elsewhere (or on launch) expands it; moving on to
  // another item closes it again, unless you opened or closed it yourself meanwhile.
  useEffect(() => {
    if (viewing) {
      setOpen((was) => {
        if (!was) autoOpened.current = true;
        return true;
      });
    } else if (autoOpened.current && view.kind !== "code") {
      autoOpened.current = false;
      setOpen(false);
    }
    // Switching to Code hides the Hub sidebar without leaving the account: it stays as it was.
  }, [viewing, view.kind]);

  return (
    <Collapsible
      asChild
      open={open}
      onOpenChange={(next) => {
        autoOpened.current = false; // your choice now: it stays as you left it
        setOpen(next);
      }}
      className="group/collapsible"
    >
      <SidebarMenuItem>
        <CollapsibleTrigger asChild>
          <SidebarMenuButton
            isActive={viewing && !open}
            {...stop({ kind: "account", id: a.id, folder: "inbox" })}
            className="relative"
          >
            <IconSwap>
              {a.lastError ? (
                <IconAlertCircle className="text-destructive" />
              ) : (
                // The dot sits in an icon-sized slot so the address lines up with the labels above.
                <span className="flex size-4.5 shrink-0 items-center justify-center">
                  <ColorDot color={a.color} />
                </span>
              )}
            </IconSwap>
            <Tip label={`Gmail · ${a.label} · synced ${relativeTime(a.lastSync)}`} align="start" className="max-w-48">
              <span className="min-w-0 flex-1 truncate">{a.email}</span>
            </Tip>
            <RowChevron open={open} />
          </SidebarMenuButton>
        </CollapsibleTrigger>
        <CollapsibleContent className={FOLD}>
          {/* A light indent, as under All Chats: enough to read as the account's folders, not a full step. */}
          <SidebarMenuSub className="pl-3">
            {a.lastError && (
              <SidebarMenuSubItem>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <SidebarMenuSubButton asChild>
                      <button type="button" className="w-full text-destructive" onClick={onReconnect}>
                        <IconLogin2 className="text-destructive!" />
                        <span>Sign In Again</span>
                      </button>
                    </SidebarMenuSubButton>
                  </TooltipTrigger>
                  <TooltipContent align="start" className="max-w-48">
                    {a.lastError}
                  </TooltipContent>
                </Tooltip>
              </SidebarMenuSubItem>
            )}
            {FOLDERS.map((f) => {
              const v: View = { kind: "account", id: a.id, folder: f.id };
              return (
                <Fragment key={f.id}>
                  <SidebarMenuSubItem>
                    <SidebarMenuSubButton asChild isActive={sameView(view, v)}>
                      <button type="button" className="w-full" onClick={() => onView(v)}>
                        <f.icon />
                        <span className="min-w-0 flex-1 truncate">{f.label}</span>
                        {f.id === "inbox" && a.unreadCount > 0 && <SidebarCount>{a.unreadCount}</SidebarCount>}
                      </button>
                    </SidebarMenuSubButton>
                  </SidebarMenuSubItem>
                  {/* Drafts sits under Inbox, as in Gmail. */}
                  {f.id === "inbox" && (
                    <SidebarMenuSubItem>
                      <SidebarMenuSubButton asChild isActive={sameView(view, draftsView)}>
                        <button type="button" className="w-full" onClick={() => onView(draftsView)}>
                          <DraftIcon />
                          <span className="min-w-0 flex-1 truncate">Drafts</span>
                          {drafts > 0 && <SidebarCount>{drafts}</SidebarCount>}
                        </button>
                      </SidebarMenuSubButton>
                    </SidebarMenuSubItem>
                  )}
                </Fragment>
              );
            })}
          </SidebarMenuSub>
        </CollapsibleContent>
      </SidebarMenuItem>
    </Collapsible>
  );
}

/** The top-level pages, with open tasks and today's events counted. */
function PageItems({ view, onView }: { view: View; onView: (v: View) => void }) {
  const t = useTasks();
  const open = t.status === "ready" ? t.tasks.length : 0;
  const today = useTodayEvents().length;
  return (
    <>
      <SidebarMenuItem>
        <SidebarMenuButton
          isActive={view.kind === "home"}
          {...stop({ kind: "home" })}
          onClick={() => onView({ kind: "home" })}
          // Selected, its icon is Home's own orange-red instead of the accent colour.
          className="[--sidebar-icon-active:var(--home)]"
        >
          <IconSmartHome />
          <span>Home</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
      <SidebarMenuItem>
        <SidebarMenuButton
          isActive={view.kind === "tasks"}
          {...stop({ kind: "tasks" })}
          onClick={() => onView({ kind: "tasks" })}
          className="[--sidebar-icon-active:var(--home)]"
        >
          <IconChecklist />
          <span>Tasks</span>
        </SidebarMenuButton>
        {open > 0 && <SidebarMenuBadge>{open}</SidebarMenuBadge>}
      </SidebarMenuItem>
      <SidebarMenuItem>
        <SidebarMenuButton
          isActive={view.kind === "calendar"}
          {...stop({ kind: "calendar" })}
          onClick={() => onView({ kind: "calendar" })}
          className="[--sidebar-icon-active:var(--home)]"
        >
          <CalendarIcon />
          <span>Calendar</span>
        </SidebarMenuButton>
        {today > 0 && <SidebarMenuBadge>{today}</SidebarMenuBadge>}
      </SidebarMenuItem>
      <SidebarMenuItem>
        <SidebarMenuButton
          isActive={view.kind === "bookmarks"}
          {...stop({ kind: "bookmarks" })}
          onClick={() => onView({ kind: "bookmarks" })}
          className="[--sidebar-icon-active:var(--home)]"
        >
          <IconBookmark />
          <span>Bookmarks</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </>
  );
}

/**
 * Telegram: All chats, with your own Telegram folders folded away beneath it (in their order), each
 * with how many unread chats it has (muted ones don't count, as in Telegram). Clicking All chats
 * opens it and unfolds the folders; clicking it again, or its chevron, shows or hides them. Going to a folder from elsewhere unfolds them,
 * and moving on folds them again unless you opened or closed them yourself, as with accounts.
 * Before you sign in it's just All chats, which opens the sign-in.
 */
function ChatItems({ view, onView }: { view: View; onView: (v: View) => void }) {
  const tg = useTelegram();
  const ready = tg.status?.stage === "ready";
  const folders = ready ? tg.folders : [];
  const inFolder = view.kind === "chats" && view.folder !== null;
  const [open, setOpen] = useState(inFolder);
  const autoOpened = useRef(inFolder);
  useEffect(() => {
    if (inFolder) {
      setOpen((was) => {
        if (!was) autoOpened.current = true;
        return true;
      });
    } else if (autoOpened.current && view.kind !== "chats" && view.kind !== "code") {
      autoOpened.current = false;
      setOpen(false);
    }
  }, [inFolder, view.kind]);

  const allUnread = ready ? unreadChats(tg.chats, null) : 0;
  const allSelected = view.kind === "chats" && view.folder === null;
  const allButton = (
    <SidebarMenuButton
      isActive={allSelected}
      {...stop({ kind: "chats", folder: null })}
      // The first click opens All chats and unfolds the folders; clicking it again once it's open shows or hides them.
      onClick={() => {
        if (allSelected && folders.length > 0) {
          autoOpened.current = false; // your choice now: it stays as you left it
          setOpen((o) => !o);
        } else {
          onView({ kind: "chats", folder: null });
          // Unfolded for you, so it folds again when you move on (as going to a folder does).
          setOpen((was) => {
            if (!was) autoOpened.current = true;
            return true;
          });
        }
      }}
      className="relative"
    >
      <IconBrandTelegram />
      <span className="min-w-0 flex-1 truncate">Chats</span>
      {folders.length > 0 ? <RowChevron open={open} /> : allUnread > 0 && <SidebarCount>{allUnread}</SidebarCount>}
    </SidebarMenuButton>
  );

  return (
    <>
          {folders.length === 0 ? (
            <SidebarMenuItem>{allButton}</SidebarMenuItem>
          ) : (
            <Collapsible
              asChild
              open={open}
              onOpenChange={(next) => {
                autoOpened.current = false; // your choice now: it stays as you left it
                setOpen(next);
              }}
              className="group/collapsible"
            >
              <SidebarMenuItem>
                {allButton}
                <CollapsibleContent className={FOLD}>
                  {/* A light indent: enough to read as children of All Chats, not a full step. */}
                  <SidebarMenuSub className="pl-3">
                    {folders.map((f) => {
                      const Icon = chatFolderIcon(f.title);
                      const unread = unreadChats(tg.chats, f.id);
                      return (
                        <SidebarMenuSubItem key={f.id}>
                          <SidebarMenuSubButton asChild isActive={view.kind === "chats" && view.folder === f.id}>
                            <button type="button" className="w-full" onClick={() => onView({ kind: "chats", folder: f.id })}>
                              <Icon />
                              <span className="min-w-0 flex-1 truncate">{f.title}</span>
                              {unread > 0 && <SidebarCount>{unread}</SidebarCount>}
                            </button>
                          </SidebarMenuSubButton>
                        </SidebarMenuSubItem>
                      );
                    })}
                  </SidebarMenuSub>
                </CollapsibleContent>
              </SidebarMenuItem>
            </Collapsible>
          )}
    </>
  );
}

const MAIL_KINDS = new Set<View["kind"]>(["all", "label", "account", "drafts", "cleanup"]);

/**
 * Mail: one item for all of it. Clicking it opens All inboxes and unfolds Clean up, your account
 * groups and the accounts themselves (each folding out to its folders). Clicking it again, or its
 * chevron, folds them. Going to any mail view from elsewhere unfolds it; moving on folds it again
 * unless you opened or closed it yourself, as with All chats.
 */
function MailItem({ accounts, view, onView, onReconnect, draftCounts }: {
  accounts: Account[];
  view: View;
  onView: (v: View) => void;
  onReconnect: () => void;
  draftCounts?: Record<string, number>;
}) {
  const inMail = MAIL_KINDS.has(view.kind);
  const [open, setOpen] = useState(inMail);
  const autoOpened = useRef(inMail);
  useEffect(() => {
    if (inMail) {
      setOpen((was) => {
        if (!was) autoOpened.current = true;
        return true;
      });
    } else if (autoOpened.current && view.kind !== "code") {
      autoOpened.current = false;
      setOpen(false);
    }
  }, [inMail, view.kind]);

  const totalUnread = accounts.reduce((n, a) => n + a.unreadCount, 0);
  const labels = sortedLabels(accounts);
  const allSelected = view.kind === "all";
  return (
    <Collapsible
      asChild
      open={open}
      onOpenChange={(next) => {
        autoOpened.current = false; // your choice now: it stays as you left it
        setOpen(next);
      }}
      className="group/collapsible"
    >
      <SidebarMenuItem>
        <SidebarMenuButton
          // Folded, it stands for whichever mail view you're on.
          isActive={allSelected || (inMail && !open)}
          {...stop({ kind: "all" })}
          onClick={() => {
            if (allSelected) {
              autoOpened.current = false;
              setOpen((o) => !o);
            } else {
              onView({ kind: "all" });
              setOpen((was) => {
                if (!was) autoOpened.current = true;
                return true;
              });
            }
          }}
          className="relative"
        >
          <IconInbox />
          <span className="min-w-0 flex-1 truncate">Mail</span>
          <IconSwap className="justify-items-end">
            {!open && totalUnread > 0 ? <SidebarCount>{totalUnread}</SidebarCount> : <RowChevron open={open} />}
          </IconSwap>
        </SidebarMenuButton>
        <CollapsibleContent className={FOLD}>
          <SidebarMenuSub className="pl-3">
            <SidebarMenuSubItem>
              <SidebarMenuSubButton asChild isActive={view.kind === "cleanup"} className="[--sidebar-icon-active:var(--star)]">
                <button type="button" className="w-full" onClick={() => onView({ kind: "cleanup" })}>
                  <IconSparkles />
                  <span className="min-w-0 flex-1 truncate">Clean Up</span>
                </button>
              </SidebarMenuSubButton>
            </SidebarMenuSubItem>
            {labels.map((label) => {
              const Icon = LABEL_ICONS[label] ?? IconTag;
              const unread = accounts.filter((a) => a.label === label).reduce((n, a) => n + a.unreadCount, 0);
              const v: View = { kind: "label", label };
              return (
                <SidebarMenuSubItem key={label}>
                  <SidebarMenuSubButton asChild isActive={sameView(view, v)}>
                    <button type="button" className="w-full" onClick={() => onView(v)}>
                      <Icon />
                      <span className="min-w-0 flex-1 truncate">{label}</span>
                      {unread > 0 && <SidebarCount>{unread}</SidebarCount>}
                    </button>
                  </SidebarMenuSubButton>
                </SidebarMenuSubItem>
              );
            })}
            {accounts.map((a) => (
              <AccountItem
                key={a.id}
                account={a}
                view={view}
                onView={onView}
                onReconnect={onReconnect}
                drafts={draftCounts?.[a.id] ?? 0}
              />
            ))}
          </SidebarMenuSub>
        </CollapsibleContent>
      </SidebarMenuItem>
    </Collapsible>
  );
}

/**
 * Open web pages, under the divider: New tab, then a row per tab (its icon, title, and a close
 * button on hover). Clicking one shows it on the Browser page.
 */
const MotionTabRow = motion.create(SidebarMenuItem);

/**
 * A closed tab fades while the rows below rise into its place, in one move as in Zen (animateItemClose in
 * its ZenVerticalTabsManager). The margin takes back the row (h-9) and the list's gap
 * (gap-1), so nothing is left to shift when the row goes. With reduced motion it only fades.
 */
const TAB_EXIT = { opacity: 0, scale: 0.95, marginBottom: "-2.5rem", transition: tabClose };
const TAB_EXIT_REDUCED = { opacity: 0, transition: tabClose };
const TAB_TRANSITION = { duration: 0.18, ease: [0.22, 1, 0.36, 1] as const, layout: tabSlide };

/** Set while Relay draws a tab's menu itself, because the menu layer couldn't (see onTabMenu). */
let drawTabMenu = false;

/**
 * A tab's menu opens in the menu layer, above the live page, as a page's own menu does: a menu in Relay's
 * HTML would put the page beneath Relay while it's open. Relay draws it only where there's no layer.
 */
function onTabMenu(e: React.MouseEvent<HTMLElement>, id: number) {
  if (!isTauri || drawTabMenu) { drawTabMenu = false; return; }
  e.preventDefault();
  const target = e.currentTarget;
  const { clientX, clientY } = e;
  void openTabMenu(id, clientX, clientY).then((shown) => {
    if (shown || !target.isConnected) return;
    drawTabMenu = true;
    target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX, clientY }));
  });
}

/** What a tab's row holds, and the card it lifts off as while it's dragged. */
function TabRowContents({ tab: t, active, onOpen }: { tab: BrowserTabInfo; active: boolean; onOpen?: () => void }) {
  return (
    <>
      <SidebarMenuButton isActive={active} aria-current={active ? "page" : undefined} aria-label={tabTitle(t)}
        onClick={onOpen} onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); closeTab(t.id); } }}
        className={cn("browser-tab-button text-meta", t.unloaded && "browser-tab-unloaded")}>
        <BrowserFavicon page={t} />
        <span className="min-w-0 flex-1 truncate">{tabTitle(t)}</span>
      </SidebarMenuButton>
      <SidebarMenuAction aria-label={`Close ${tabTitle(t)}`} className="browser-tab-close rounded-sm" onClick={() => closeTab(t.id)}>
        <IconX />
      </SidebarMenuAction>
    </>
  );
}

/** The rows of a tab's menu, drawn as it opens, so they're for the tab as it is then. */
const TabMenuItems = ({ id }: { id: number }) =>
  tabMenuRows(id).map((r, i) => r.separator ? <ContextMenuSeparator key={`s${i}`} />
    : <ContextMenuItem key={r.id} disabled={!r.enabled} onSelect={() => runTabMenu(id, r.id)}>{r.label}</ContextMenuItem>);

/**
 * `held`: it's being dragged as a card, so its row is an empty gap. `order`: every tab in turn. The rows
 * slide when it changes; a row redraws for that or for its own tab, not for what another page is doing.
 * `split`: which of a split's two it is, in the split's box (SplitBox).
 */
const BrowserTabRow = memo(function BrowserTabRow({ tab: t, active, held, order, split, onOpen, onMenu }: { tab: BrowserTabInfo; active: boolean; held: boolean; order: string; split?: "first" | "second"; onOpen: (id: number) => void; onMenu: (open: boolean) => void }) {
  const present = useIsPresent();
  const reduce = useReducedMotion();
  return (
    <ContextMenu onOpenChange={onMenu}><ContextMenuTrigger asChild onContextMenu={(e) => onTabMenu(e, t.id)}><MotionTabRow data-browser-tab={t.id} data-tab-exiting={!present || undefined} inert={!present}
      data-split={split}
      layout="position" layoutDependency={order} initial={{ opacity: 0, scale: 0.85, marginBottom: "0rem" }} animate={{ opacity: 1, scale: 1, marginBottom: "0rem" }}
      exit={reduce ? TAB_EXIT_REDUCED : TAB_EXIT} transition={TAB_TRANSITION} data-tab-held={held || undefined}>
      <TabRowContents tab={t} active={active} onOpen={() => onOpen(t.id)} />
    </MotionTabRow></ContextMenuTrigger>
    <ContextMenuContent>
      <TabMenuItems id={t.id} />
    </ContextMenuContent></ContextMenu>
  );
});

/** The box round a split's two tabs: a row of no height just above them, so growing it leaves the tabs their own hover. */
const SplitBox = memo(function SplitBox({ order }: { order: string }) {
  return (
    <motion.li role="presentation" className="split-box" layout="position" layoutDependency={order}
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={TAB_TRANSITION}><div /></motion.li>
  );
});

/** `browsing`: the Browser page is showing. `coding`: Code's sidebar is, with this one hidden. */
const TabItems = memo(function TabItems({ browsing, coding, onView }: { browsing: boolean; coding: boolean; onView: (v: View) => void }) {
  const tabs = useBrowserSelect((s) => s.tabs);
  const splits = useBrowserSelect((s) => s.splits);
  const activeId = useBrowserSelect((s) => s.activeId);
  const drafting = useBrowserSelect((s) => s.drafting);
  const [host, setHost] = useState<HTMLUListElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const { drag, card, cards, onPointerDown } = useTabDrag(list);
  const front = browsing && !drafting ? activeId : null;
  const held = drag && tabs.find((t) => t.id === drag.id);
  const shown = drag ? reorderTabs(tabs, drag.id, drag.before) : tabs;
  // (A tab in hand is out of its box until it's put down.)
  const boxes = settleSplits(shown, splits).filter((s) => !drag || !s.tabs.includes(drag.id));
  const order = [...shown.map((t) => t.id), ...boxes.map((s) => s.tabs.join("+"))].join();
  const { open } = useHandlers({ open: (id: number) => { activateTab(id, true); onView({ kind: "browser" }); } });
  return (
    <div ref={list} className="relative" onPointerDown={onPointerDown}>
    <SidebarMenu ref={setHost}>
      <SidebarMenuItem>
        <SidebarMenuButton isActive={browsing && drafting} {...stop({ kind: "browser" })}
          onClick={() => { newTab(browsing); onView({ kind: "browser" }); }}>
          <IconPlus />
          <span>New Tab</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
      {/* (presenceAffectsLayout would redraw every row each time; `order` tells them when to move.) */}
      <AnimatePresence initial={false} presenceAffectsLayout={false}>
        {shown.flatMap(t => {
          const box = splitOf(boxes, t.id);
          const first = box?.tabs[0] === t.id;
          const row = <BrowserTabRow key={t.id} tab={t} order={order} onMenu={setMenuOpen} active={t.id === front} held={drag?.id === t.id} onOpen={open}
            split={box && (first ? "first" : "second")} />;
          return first ? [<SplitBox key={`split-${Math.min(...box!.tabs)}`} order={order} />, row] : row;
        })}
      </AnimatePresence>
      <TabHoverCards host={host} enabled={!coding && !menuOpen && !drag} activeId={front} />
    </SidebarMenu>
    {drag?.over && <SplitCards ref={cards} area={drag.over.area} side={drag.over.side} />}
    {held && <TabDragCard drag={drag} card={card}><TabRowContents tab={held} active={held.id === front} /></TabDragCard>}
    </div>
  );
});

/**
 * Hub or Code, at the top of the sidebar: which the sidebar shows. Code shows your projects and sessions and
 * opens the Code page; Hub goes back to the page you were on before. A glowing dot on the Code tab
 * says a session is waiting for you, so a question or approval shows from anywhere.
 */
function ModeSwitch({ view, onView }: { view: View; onView: (v: View) => void }) {
  const coding = view.kind === "code";
  const lastRelay = useRef<View>(coding ? { kind: "home" } : view);
  if (!coding) lastRelay.current = view;
  const waiting = useAgent(waitingSessions);
  useEffect(startAgent, []);
  const modes = [
    { id: "hub", label: "Hub" },
    { id: "code", label: "Code" },
  ] as const;
  return (
    <Tabs
      value={coding ? "code" : "hub"}
      onValueChange={(m) => onView(m === "code" ? { kind: "code" } : lastRelay.current)}
    >
      <LayoutGroup id="sidebar-mode">
        {/* (Its track is nearly the sidebar's own shade: outlined like a split's box.) */}
        <TabsList className="w-full shadow-[inset_0_0_0_1px_var(--sidebar-well-border)]">
          {modes.map((m) => (
            <TabsTrigger
              key={m.id}
              value={m.id}
              {...(m.id === "code" && stop({ kind: "code" }))}
              className="data-active:bg-transparent data-active:shadow-none dark:data-active:border-transparent dark:data-active:bg-transparent"
            >
              {(m.id === "code") === coding && (
                <motion.span
                  layoutId="pill"
                  transition={glide}
                  className="absolute inset-0 rounded-[inherit] corner-smooth bg-background smooth-shadow-ring-xs dark:bg-input/40"
                />
              )}
              <span className="relative flex items-center gap-1.5">
                {m.label}
                {m.id === "code" && waiting > 0 && (
                  <Tip label={`${waiting} session${waiting === 1 ? "" : "s"} waiting for you`} align="end">
                    <span
                      className="waiting-dot shrink-0"
                      role="status"
                      aria-label={`${waiting} session${waiting === 1 ? "" : "s"} waiting for you`}
                    />
                  </Tip>
                )}
              </span>
            </TabsTrigger>
          ))}
        </TabsList>
      </LayoutGroup>
    </Tabs>
  );
}

/** The sidebar items' own colour (SidebarMenuButton): softened at rest, full while pointed at. */
const FOOTER_ICON = "text-sidebar-foreground/70 hover:text-sidebar-foreground";

/** Shows the Library in the sidebar, and is the way back while it's `open`. Zen's icon, which plays as the pointer reaches it. */
function LibraryButton({ open }: { open: boolean }) {
  const [cue, setCue] = useState<SpriteCue>(null);
  const next = (kind: "in" | "out" | "play") => setCue((c) => ({ kind, n: (c?.n ?? 0) + 1 }));
  // The icon comes back at rest: what it played before the Library opened is over.
  useEffect(() => {
    if (open) setCue(null);
  }, [open]);
  // A download's icon has just landed on this button: the icon plays once, as it does for the pointer.
  const { landed } = useDownloads();
  const lastLanded = useRef(landed);
  useEffect(() => {
    if (landed !== lastLanded.current) next("play");
    lastLanded.current = landed;
  }, [landed]);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={open ? "Close Library" : "Library"}
          data-library-button={open ? undefined : ""}
          onClick={() => (open ? setLibrary(false) : toggleLibrary("history"))}
          onPointerEnter={() => !open && next("in")}
          onPointerLeave={() => !open && cue?.kind === "in" && next("out")}
          className={cn(FOOTER_ICON, "dark:[--sprite-glow:white]")}
        >
          {/* ph-icon: lightened with the other icons in light mode (styles.css). */}
          <IconSwap>{open ? <IconArrowLeft className="size-5" /> : <Sprite svg={librarySprite} size={20} cue={cue} className="ph-icon" />}</IconSwap>
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" align="start">
        {open ? "Close Library" : "Library"} <ShortcutKbd id="history" />
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * The row at the foot of the sidebar: the Library, or in Code the archived sessions, then Settings. While the
 * Library is up (its shortcut opens it in Code too), the way back is in the same place, so the footer itself
 * never moves.
 */
function FooterButtons({ coding, onOpenSettings }: { coding: boolean; onOpenSettings: () => void }) {
  const { open: library } = useLibrary();
  return (
    <div className="flex items-center justify-between">
      {/* The whole button changes between Hub and Code, as Archived opens a menu. */}
      <IconSwap>{coding && !library ? <ArchivedMenu className={FOOTER_ICON} /> : <LibraryButton open={library} />}</IconSwap>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon" aria-label="Settings" className={FOOTER_ICON} onClick={onOpenSettings}>
            <IconSettings className="size-5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" align="end">
          Settings <ShortcutKbd id="settings" />
        </TooltipContent>
      </Tooltip>
    </div>
  );
}

// These follow their own stores: going to another view doesn't redraw them.
const CodeItems = memo(CodeSidebarItems);
const Downloads = memo(DownloadCard);

export function AppSidebar({ accounts, view, onView, onReconnect, onOpenSettings, draftCounts, className }: Props) {
  const { open: library } = useLibrary();
  // The Library lives in the sidebar, so asking for it (its shortcut, the command bar, a download card) with the
  // sidebar folded away brings the sidebar back.
  const { open: sidebarOpen, setOpen: setSidebarOpen } = useSidebar();
  useEffect(() => {
    if (library && !sidebarOpen) setSidebarOpen(true);
  }, [library]);
  const { openTab } = useHandlers({ openTab: (id: number) => { activateTab(id, true); onView({ kind: "browser" }); } });
  return (
    <Sidebar variant="inset" className={className}>
      <SidebarBrand />
      {/* The Library takes the sidebar's place between the brand and the footer, which stay put. What it covers
          stays mounted (so what you folded or unfolded is kept) and fades back in when it closes. */}
      {library && (
        <div className="flex min-h-0 flex-1 flex-col animate-in fade-in slide-in-from-right-6 duration-300 ease-(--ease-out-soft) motion-reduce:animate-none">
          <LibraryPanel onBrowse={() => onView({ kind: "browser" })} />
        </div>
      )}
      {/* Only fades: the items inside slide in again by themselves as they show (Hub from the left, Code from
          the right), and a slide here would add to theirs. */}
      <div hidden={library} className="flex min-h-0 flex-1 flex-col animate-in fade-in duration-300 ease-(--ease-out-soft) motion-reduce:animate-none">
      {/* Pinned: the items below scroll under it, fading out at the edge like the model list. */}
      <SidebarGroup className={cn(GUTTER, "pb-0 shrink-0")}>
        <ModeSwitch view={view} onView={onView} />
      </SidebarGroup>
      {/* (Into the margin on both sides, which it clips at: a split's box grows past the rows.) */}
      <SidebarContent className="hover-pill-host fade-scroll relative isolate -mx-1 overflow-x-hidden px-1">
        <SidebarHoverPill />
        {/* Both stay mounted and the other one is hidden, so switching keeps what you folded or
            unfolded. Shown again, it slides in from the side of its tab (Hub left, Code right) while
            fading in (the animation restarts when it stops being hidden). */}
        <div hidden={view.kind !== "code"} className="animate-in fade-in slide-in-from-right-6 duration-300 ease-(--ease-out-soft) motion-reduce:animate-none">
          <CodeItems />
        </div>
        <div hidden={view.kind === "code"} className="animate-in fade-in slide-in-from-left-6 duration-300 ease-(--ease-out-soft) motion-reduce:animate-none">
        {/* Relay's own screens, then (under the engraved divider) the web pages you have open. */}
        <SidebarGroup className={GUTTER}>
          <SidebarGroupContent>
            <SidebarMenu>
              <PageItems view={view} onView={onView} />
              <ChatItems view={view} onView={onView} />
              <MailItem accounts={accounts} view={view} onView={onView} onReconnect={onReconnect} draftCounts={draftCounts} />
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        <div aria-hidden className="menu-divider my-1 shrink-0" />
        <SidebarGroup className={GUTTER}>
          <SidebarGroupContent>
            <TabItems browsing={view.kind === "browser"} coding={view.kind === "code"} onView={onView} />
          </SidebarGroupContent>
        </SidebarGroup>

        </div>
      </SidebarContent>
      </div>

      <SidebarFooter className="shrink-0 p-0">
        <Downloads />
        <MediaCard browsing={view.kind === "browser"} covered={view.kind === "code" || library} onOpen={openTab} />
        {/* Extend the divider through the sidebar's 8px outer padding. */}
        <div aria-hidden className="menu-divider menu-divider-strong -mx-2 shrink-0" />
        <FooterButtons coding={view.kind === "code"} onOpenSettings={onOpenSettings} />
      </SidebarFooter>
    </Sidebar>
  );
}
