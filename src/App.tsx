import { memo, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { toastError } from "@/lib/toast-error";
import { UNDO_DELETE_MS } from "@/lib/undo-delete";
import { api, errorText, isTauri } from "@/api";
import type { Account, ComposeMode, Folder, ListQuery, MessageDetail, MessageSummary, SavedDraft, SenderGroup } from "@/types";
import { addressList, dedupeAddresses, prefixSubject } from "@/format";
import { folderLabel } from "@/folders";
import { loadShortcuts, matchShortcut, isRecordingShortcut, type ShortcutId } from "@/shortcuts";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { PageToasts } from "@/browser/page-toasts";
import { useWebLinks } from "@/browser/default-browser";
import { useNotifications } from "@/notifications";
import { setLibrary, toggleLibrary, useLibrary } from "@/library/store";
import { startDownloads } from "@/downloads/store";
import { WindowStrip } from "@/components/title-bar";
import { AppSidebar, isPageView, stepSidebarView, type View } from "@/components/app-sidebar";
import { stepCodeSession } from "@/components/code/code-sidebar";
import { HomePage } from "@/components/home/home-page";
import { BookmarkDialogs } from "@/components/bookmarks/bookmark-dialogs";
import { bookmarkUi, openBookmarkDialog, useBookmarkUi } from "@/bookmarks/ui";
import { useBookmarkHandoffs } from "@/bookmarks/handoff";
import { Shockwave, type ShockwaveHandle } from "@/components/home/shockwave";
import { MailList, type Filter, type Listed } from "@/components/mail-list";
import type { SendersProps } from "@/components/sender-list";
import { MailReader } from "@/components/mail-reader";
import { AddressBar, CommandBar, type CommandBarMode } from "@/components/command-bar";
import { ComposeDialog, type Draft } from "@/components/compose-dialog";
import { DraftsList } from "@/components/drafts-list";
import type { SettingsSection } from "@/components/settings-dialog";
import { CLI_NAMES, startAutoCheck } from "@/updater";
import { cn } from "@/lib/utils";
import { useHandlers } from "@/lib/handlers";
import { lazyPage, preloadPages } from "@/lib/lazy-page";
import { openFind } from "@/browser/find";
import { browserState, closeTab, copyLinkInFront, focusAddress, newTab, onReloadKey, reopenTab, splitWithNeighbour, unloadOtherTabs, unsplitInFront, activate as activateBrowserTab, useBrowserSelect, useSplitInFront } from "@/browser/store";
import { BrowserNav } from "@/components/browser/browser-nav";
import { PaneGrip } from "@/components/browser/pane-grip";
import { SignInDialog } from "@/components/sign-in-dialog";
import { ErrorBoundary } from "@/components/error-boundary";

// The larger pages aren't part of what Relay parses to start: they load once the first screen has settled,
// or when one is opened before then.
const TasksPage = lazyPage(() => import("@/components/tasks/tasks-page").then((m) => m.TasksPage));
const CalendarPage = lazyPage(() => import("@/components/calendar/calendar-page").then((m) => m.CalendarPage));
const BookmarksPage = lazyPage(() => import("@/components/bookmarks/bookmarks-page").then((m) => m.BookmarksPage));
const CodePage = lazyPage(() => import("@/components/code/code-page").then((m) => m.CodePage));
const BrowserPage = lazyPage(() => import("@/components/browser/browser-page").then((m) => m.BrowserPage));
const ChatsPage = lazyPage(() => import("@/components/chats/chats-page").then((m) => m.ChatsPage));
const SettingsDialog = lazyPage(() => import("@/components/settings-dialog").then((m) => m.SettingsDialog));
const LibraryDialog = lazyPage(() => import("@/components/library/library-dialog").then((m) => m.LibraryDialog));
const PRELOAD = [BrowserPage, TasksPage, CalendarPage, BookmarksPage, ChatsPage, CodePage, SettingsDialog, LibraryDialog];

// App holds the mail, the drafts and the view, so it draws again for each of them. These redraw only when
// what they show changes; their callbacks stay the same functions throughout (useHandlers).
const Sidebar = memo(AppSidebar);
const Home = memo(HomePage);
const Bar = memo(CommandBar);
const Address = memo(AddressBar);
const Mail = memo(MailList);
const Reader = memo(MailReader);

const PAGE = 200;

/** Windows 11 rounds a window's corners by this much, except when it fills the screen. */
const WINDOW_RADIUS = 8;
const windowCorners = () => {
  const full = window.outerWidth >= screen.availWidth && window.outerHeight >= screen.availHeight;
  return Array<number>(4).fill(full ? 0 : WINDOW_RADIUS);
};

const APP_WIDE = new Set<ShortcutId>(["commandBar", "addTask", "goAll", "compose", "sync", "settings", "history", "downloads", "reopenTab"]);

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export default function App() {
  const bookmarkHandoff = useBookmarkHandoffs();
  const bookmarkRequests = useBookmarkUi();
  const [accounts, setAccounts] = useState<Account[]>([]);
  /** False until the accounts have been asked for once, so an empty list isn't taken for having none. */
  const [accountsLoaded, setAccountsLoaded] = useState(false);
  const [view, setView] = useState<View>({ kind: "home" });
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounced(search, 200);
  /** How many rows "Load more" has asked for, and for which list (`wantedKey`). */
  const [paged, setPaged] = useState({ key: "", limit: PAGE });
  const [messages, setMessages] = useState<MessageSummary[]>([]);
  /** How many messages the shown list has in all, loaded or not. */
  const [total, setTotal] = useState(0);
  /** Which list `messages` holds and what it was asked for: these trail the view and filter until its mail arrives. */
  const [listed, setListed] = useState<Listed>({ key: "", folder: "inbox", filter: "all", search: "" });
  const listKey = listed.key;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** Rows ticked for bulk actions (separate from the highlighted row). */
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const checkAnchor = useRef<string | null>(null);
  const [readerOpen, setReaderOpen] = useState(false);
  const [detail, setDetail] = useState<MessageDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  /** Saved drafts on this PC, every account, newest first. */
  const [drafts, setDrafts] = useState<SavedDraft[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { open: libraryOpen } = useLibrary();
  /** Section Settings opens on next time (cleared when it closes). */
  const [settingsSection, setSettingsSection] = useState<SettingsSection>();
  const [syncing, setSyncing] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  /** A link from another app came during the sign-in: with Relay the default browser, Google's page is that link. */
  const [signInHere, setSignInHere] = useState(false);
  /** The sign-in's dialog steps aside for its page in a tab, and is back (with Cancel) on any other page. */
  const signInDialog = signingIn && !(signInHere && view.kind === "browser");
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandMode, setCommandMode] = useState<CommandBarMode>("search");
  /** Clean up: the account being tidied (null = every account) and which folder's senders. */
  const [cleanupAccount, setCleanupAccount] = useState<string | null>(null);
  const [cleanupFolder, setCleanupFolder] = useState<"inbox" | "archive">("inbox");
  const [groups, setGroups] = useState<SenderGroup[]>([]);
  /** The sender group opened from the list (a snapshot; its live counts come from `groups`). */
  const [group, setGroup] = useState<SenderGroup | null>(null);
  /** One of the open group's addresses the list is narrowed to. */
  const [narrow, setNarrow] = useState<string | null>(null);
  /** Sender rows ticked for whole-group actions. */
  const [checkedGroups, setCheckedGroups] = useState<Set<string>>(() => new Set());
  const selectedRef = useRef<string | null>(null);

  const accountById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const pageView = isPageView(view);
  const bySenders = view.kind === "cleanup";
  // Clean up starts on the account you were last looking at; a removed account falls back to all.
  useEffect(() => {
    if (view.kind === "account") setCleanupAccount(view.id);
  }, [view]);
  const cleanupId = cleanupAccount && accountById.has(cleanupAccount) ? cleanupAccount : null;
  const scopeOf = (v: View) => {
    const ids =
      v.kind === "cleanup" ? (cleanupId ? [cleanupId] : undefined)
      : v.kind === "account" ? [v.id]
      : v.kind === "label" ? accounts.filter((a) => a.label === v.label).map((a) => a.id)
      : undefined; // all inboxes (Relay's other pages too)
    const folder: Folder = v.kind === "account" ? v.folder : v.kind === "cleanup" ? cleanupFolder : "inbox";
    return { accountIds: ids, folder };
  };
  /** What's on screen: where the command bar searches, and the account a new message is written from. */
  const scope = scopeOf(view);
  // The list stays on the mail view you were last on: a page that shows no mail doesn't load another list.
  const lastMail = useRef<View>({ kind: "all" });
  if (!pageView) lastMail.current = view;
  const listScope = scopeOf(lastMail.current);
  // Stable key so a background account refresh doesn't refetch the list needlessly.
  const accountKey = listScope.accountIds?.join(",") ?? "*";
  const folder = listScope.folder;
  // Clean up has no All | Unread | Starred filter: it always groups everything.
  const listFilter: Filter = bySenders ? "all" : filter;

  const refreshAccounts = useCallback(async () => {
    try {
      setAccounts(await api.listAccounts());
    } catch (e) {
      toastError(e);
    } finally {
      setAccountsLoaded(true);
    }
  }, []);

  /** What the list shows: this view's accounts and folder, narrowed by the filter and search. */
  const scopeQuery = useCallback(
    (): ListQuery => ({
      accountIds: accountKey === "*" ? undefined : accountKey ? accountKey.split(",") : [],
      folder,
      unreadOnly: listFilter === "unread",
      starredOnly: listFilter === "starred",
      search: debouncedSearch.trim() || undefined,
    }),
    [accountKey, folder, listFilter, debouncedSearch],
  );

  const refreshGroups = useCallback(async () => {
    if (!bySenders) return;
    try {
      setGroups(await api.listSenderGroups(scopeQuery()));
    } catch (e) {
      toastError(e);
    }
  }, [bySenders, scopeQuery]);

  // Inside a sender group the list shows only that group's mail (or one of its addresses).
  const fromEmails = useMemo(
    () => (bySenders && group ? (narrow ? [narrow] : group.addresses) : undefined),
    [bySenders, group, narrow],
  );
  /** Identifies the list the current query asks for; `listKey` equals it once that list has loaded. */
  const wantedKey = `${accountKey}|${folder}|${listFilter}|${debouncedSearch}|${fromEmails ? `${group?.key}|${narrow ?? ""}` : ""}`;
  // A different list starts from the first page. Derived rather than reset in an effect, so
  // switching folders fetches once instead of once with the old page size and again after.
  const limit = paged.key === wantedKey ? paged.limit : PAGE;
  // Read through refs so loading another page doesn't refetch the rows already loaded.
  const limitRef = useRef(limit);
  limitRef.current = limit;
  const wantedRef = useRef(wantedKey);
  wantedRef.current = wantedKey;

  const refreshMessages = useCallback(async () => {
    try {
      const query = { ...scopeQuery(), fromEmails };
      const [list, count] = await Promise.all([
        api.listMessages({ ...query, limit: limitRef.current }),
        api.countMessages(query),
      ]);
      if (wantedRef.current !== wantedKey) return; // a later list is on its way
      setMessages(list);
      setTotal(count);
      // Set together with the data (not when the view changes), so a new folder's list
      // replaces the old one in one step instead of the old rows animating out first.
      setListed({ key: wantedKey, folder, filter: listFilter, search: debouncedSearch });
    } catch (e) {
      toastError(e);
    }
  }, [scopeQuery, fromEmails, wantedKey, folder, listFilter, debouncedSearch]);

  /** The next page, appended as the list scrolls near its end. */
  const loadingMore = useRef(false);
  const loadMore = async () => {
    if (loadingMore.current) return;
    loadingMore.current = true;
    const key = wantedKey;
    const have = messages.length;
    try {
      const page = await api.listMessages({ ...scopeQuery(), fromEmails, limit: PAGE, offset: have });
      if (wantedRef.current !== key) return;
      // Mail that arrived since shifts the pages, so a row can come back twice.
      setMessages((prev) => {
        const known = new Set(prev.map((m) => m.id));
        return [...prev, ...page.filter((m) => !known.has(m.id))];
      });
      setPaged({ key, limit: have + PAGE });
    } catch (e) {
      toastError(e);
    } finally {
      loadingMore.current = false;
    }
  };

  const refreshAll = useRef(() => {});
  refreshAll.current = () => {
    void refreshAccounts();
    void refreshMessages();
    void refreshGroups();
  };

  useEffect(() => startDownloads(), []);
  useEffect(() => preloadPages(PRELOAD), []);
  useEffect(() => void refreshAccounts(), [refreshAccounts]);
  // The user's rebound keyboard shortcuts live in the app config.
  useEffect(() => {
    api.getConfig().then(
      (c) => loadShortcuts(c.shortcuts),
      () => loadShortcuts({}),
    );
  }, []);
  useEffect(() => void refreshMessages(), [refreshMessages]);
  useEffect(() => void refreshGroups(), [refreshGroups]);
  // A different list starts with nothing ticked.
  useEffect(() => {
    setChecked(new Set());
    setCheckedGroups(new Set());
    checkAnchor.current = null;
  }, [accountKey, folder, listFilter, debouncedSearch, group?.key, narrow]);
  // Another account, folder or mode closes the open sender group.
  useEffect(() => {
    setGroup(null);
    setNarrow(null);
  }, [accountKey, folder, bySenders]);
  // Look for a new version of Relay, Claude Code and Codex on launch and every few hours; installing waits for the user.
  useEffect(() => {
    const view = (section: SettingsSection) => ({
      label: "View",
      onClick: () => {
        setSettingsSection(section);
        setSettingsOpen(true);
      },
    });
    return startAutoCheck(
      (version) =>
        toast(`Relay ${version} is available`, {
          duration: 15000,
          action: view("updates"),
        }),
      (cli, version) =>
        toast(`${CLI_NAMES[cli]} ${version} is available`, {
          duration: 15000,
          action: view("code-providers"),
        }),
    );
  }, []);
  useEffect(() => {
    // No reports: a long sync saved a batch. Otherwise the lists reload only if the cache changed;
    // the accounts always do, for each one's "synced" time and error.
    const unlisten = api.onMailUpdated((reports) =>
      reports.length === 0 || reports.some((r) => r.changed) ? refreshAll.current() : void refreshAccounts(),
    );
    return () => void unlisten.then((f) => f());
  }, []);

  // ----- local optimistic updates -----

  const patchMessage = (id: string, patch: Partial<MessageSummary>) => {
    setMessages((ms) => ms.map((m) => (m.id === id ? { ...m, ...patch } : m)));
    setDetail((d) => (d && d.id === id ? { ...d, ...patch } : d));
  };
  const bumpUnread = (accountId: string, delta: number) =>
    setAccounts((as) =>
      as.map((a) => (a.id === accountId ? { ...a, unreadCount: Math.max(0, a.unreadCount + delta) } : a)),
    );

  const setRead = async (m: MessageSummary, read: boolean) => {
    if (m.isRead === read) return;
    const inInbox = m.folder === "inbox";
    patchMessage(m.id, { isRead: read });
    if (inInbox) bumpUnread(m.accountId, read ? -1 : 1);
    try {
      await api.setRead(m.id, read);
      void refreshGroups(); // sender rows show unread counts
    } catch (e) {
      patchMessage(m.id, { isRead: !read });
      if (inInbox) bumpUnread(m.accountId, read ? 1 : -1);
      toastError(e);
    }
  };

  const toggleStar = async (m: MessageSummary) => {
    const starred = !m.isStarred;
    patchMessage(m.id, { isStarred: starred });
    try {
      await api.setStarred(m.id, starred);
    } catch (e) {
      patchMessage(m.id, { isStarred: !starred });
      toastError(e);
    }
  };

  /** Opens a message in the reader card (or swaps the card to it when already open). */
  const openMessage = async (m: MessageSummary) => {
    selectedRef.current = m.id;
    setSelectedId(m.id);
    setReaderOpen(true);
    setDetail(null);
    setDetailError(null);
    try {
      const d = await api.getMessage(m.id);
      if (selectedRef.current !== m.id) return; // user moved on
      setDetail(d);
      if (!d.isRead) void setRead(d, true);
    } catch (e) {
      if (selectedRef.current === m.id) setDetailError(errorText(e));
    }
  };

  /** Closes the card but keeps the row highlighted, so you're back where you were. */
  const closeReader = () => {
    selectedRef.current = null; // a load still in flight shouldn't mark it read
    setReaderOpen(false);
  };

  const clearSelection = () => {
    closeReader();
    setSelectedId(null);
  };

  /** Moves messages to another folder; they leave the current list either way. */
  const moveMessages = async (list: MessageSummary[], to: Folder) => {
    const moving = list.filter((m) => m.folder !== to);
    if (!moving.length) return;
    const ids = new Set(moving.map((m) => m.id));
    // If the highlighted row leaves, the highlight moves to the next row that stays.
    if (selectedId && ids.has(selectedId)) {
      const idx = messages.findIndex((x) => x.id === selectedId);
      const next =
        idx < 0 ? undefined :
        messages.slice(idx + 1).find((x) => !ids.has(x.id)) ??
        messages.slice(0, Math.max(0, idx)).reverse().find((x) => !ids.has(x.id));
      if (!next) clearSelection();
      else if (readerOpen) void openMessage(next);
      else setSelectedId(next.id);
    }
    // Emptying the open sender group steps straight back to the sender list (or, when it's
    // narrowed to one address, back to all its addresses), instead of showing an empty list
    // while the moves finish on the server. Not when more of the group is still unloaded.
    const emptied = bySenders && group && messages.length < limit && messages.every((m) => ids.has(m.id));
    if (emptied && narrow) {
      setNarrow(null);
    } else if (emptied) {
      const key = group.key;
      setGroups((gs) => gs.filter((g) => g.key !== key));
      clearSelection();
      setNarrow(null);
      setGroup(null);
    }
    setMessages((ms) => ms.filter((x) => !ids.has(x.id)));
    setTotal((t) => Math.max(0, t - moving.length));
    setChecked((c) => new Set([...c].filter((id) => !ids.has(id))));
    for (const m of moving) {
      const delta = (to === "inbox" ? 1 : 0) - (m.folder === "inbox" ? 1 : 0);
      if (!m.isRead && delta) bumpUnread(m.accountId, delta);
    }
    try {
      await api.moveMessages(moving.map((m) => m.id), to);
    } catch (e) {
      toastError(e);
      refreshAll.current();
      return;
    }
    void refreshGroups();
    const n = moving.length;
    const where = folderLabel(to);
    // Each message goes back to the folder it came from.
    const undo = moving.map((m) => ({ id: m.id, folder: m.folder }));
    toast.success(
      to === "archive" ? (n === 1 ? "Archived" : `Archived ${n} messages`) : n === 1 ? `Moved to ${where}` : `Moved ${n} messages to ${where}`,
      { duration: 8000, action: { label: "Undo", onClick: () => void undoMoves(undo) } },
    );
  };

  /** Puts moved messages back in the folders they came from. */
  const undoMoves = async (moved: { id: string; folder: Folder }[]) => {
    // One batch per folder they go back to.
    const byFolder = new Map<Folder, string[]>();
    for (const x of moved) byFolder.set(x.folder, [...(byFolder.get(x.folder) ?? []), x.id]);
    try {
      for (const [folder, ids] of byFolder) await api.moveMessages(ids, folder);
    } catch (e) {
      toastError(e);
    }
    refreshAll.current();
  };
  const moveMessage = (m: MessageSummary, to: Folder) => moveMessages([m], to);

  // ----- multi-select -----

  const checkedMessages = messages.filter((m) => checked.has(m.id));

  /** Ticks or unticks a row; with `range`, everything between it and the last ticked row. */
  const toggleCheck = (m: MessageSummary, range: boolean) => {
    const on = !checked.has(m.id);
    const a = messages.findIndex((x) => x.id === checkAnchor.current);
    const b = messages.findIndex((x) => x.id === m.id);
    const span = range && a >= 0 ? messages.slice(Math.min(a, b), Math.max(a, b) + 1) : [m];
    setChecked((c) => {
      const next = new Set(c);
      for (const x of span) {
        if (on) next.add(x.id);
        else next.delete(x.id);
      }
      return next;
    });
    checkAnchor.current = m.id;
  };

  const checkAll = (on: boolean) => {
    setChecked(on ? new Set(messages.map((m) => m.id)) : new Set());
    checkAnchor.current = null;
  };

  const bulkRead = (read: boolean) => {
    for (const m of checkedMessages) void setRead(m, read);
  };

  // ----- sender groups -----

  const toggleGroup = (g: SenderGroup) =>
    setCheckedGroups((c) => {
      const next = new Set(c);
      if (!next.delete(g.key)) next.add(g.key);
      return next;
    });
  const checkAllGroups = (on: boolean) => setCheckedGroups(on ? new Set(groups.map((g) => g.key)) : new Set());

  const openGroup = (g: SenderGroup) => {
    clearSelection();
    setNarrow(null);
    setGroup(g);
  };
  const closeGroup = () => {
    clearSelection();
    setChecked(new Set());
    setNarrow(null);
    setGroup(null);
    void refreshGroups();
  };
  /** Ticks everything in the open group except its newest message. */
  const keepLatest = () => {
    setChecked(new Set(messages.slice(1).map((m) => m.id)));
    checkAnchor.current = null;
  };
  const liveGroup = group ? (groups.find((g) => g.key === group.key) ?? group) : null;
  // When moving mail empties the open group (or the address it's narrowed to), step back.
  useEffect(() => {
    if (!group || !bySenders) return;
    const live = groups.find((g) => g.key === group.key);
    if (!live) closeGroup();
    else if (narrow && !live.addresses.includes(narrow)) setNarrow(null);
  }, [groups]);

  /** Moves every synced email of the ticked groups (or just `only`, from a right-click). */
  const moveGroups = async (to: Folder, only?: SenderGroup[]) => {
    const picked = only ?? groups.filter((g) => checkedGroups.has(g.key));
    if (!picked.length) return;
    try {
      // A sender can have thousands of emails now the whole mailbox is synced: page through.
      const all: MessageSummary[] = [];
      const fromEmails = picked.flatMap((g) => g.addresses);
      for (;;) {
        const page = await api.listMessages({ ...scopeQuery(), fromEmails, limit: 2000, offset: all.length });
        all.push(...page);
        if (page.length < 2000) break;
      }
      setCheckedGroups(new Set());
      await moveMessages(all, to);
    } catch (e) {
      toastError(e);
    }
  };

  // ----- compose -----

  const startCompose = (mode: ComposeMode, original?: MessageDetail, to = "") => {
    const accountId =
      original?.accountId ??
      (view.kind === "account" || view.kind === "drafts" ? view.id : scope.accountIds?.[0]) ??
      accounts[0]?.id;
    if (!accountId) {
      toastError("Add an account first.");
      return;
    }
    const me = accountById.get(accountId)?.email ?? "";
    let cc = "";
    let subject = "";
    if (original) {
      const sender = original.replyTo.length ? original.replyTo : [original.from];
      if (mode === "reply") to = addressList(sender);
      if (mode === "replyAll") {
        const toList = dedupeAddresses([...sender, ...original.to], [me]);
        to = addressList(toList);
        cc = addressList(dedupeAddresses(original.cc, [me, ...toList.map((a) => a.email)]));
      }
      subject = prefixSubject(mode === "forward" ? "Fwd:" : "Re:", original.subject);
    }
    setDraft({ mode, accountId, to, cc, subject, body: "", replyToId: original?.id, attachments: [] });
  };

  const refreshDrafts = useCallback(async () => {
    try {
      setDrafts(await api.listDrafts());
    } catch (e) {
      console.error("Couldn't load drafts", e);
    }
  }, []);
  useEffect(() => {
    void refreshDrafts();
  }, [refreshDrafts, accounts.length]);
  const draftCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const d of drafts) counts[d.accountId] = (counts[d.accountId] ?? 0) + 1;
    return counts;
  }, [drafts]);

  /** Carries on writing a saved draft (attachments that have since gone missing are dropped). */
  const openDraft = async (d: SavedDraft) => {
    try {
      const attachments = d.attachments.length ? await api.fileInfo(d.attachments) : [];
      setDraft({
        id: d.id,
        mode: d.mode,
        accountId: d.accountId,
        to: d.to,
        cc: d.cc,
        subject: d.subject,
        body: d.body,
        replyToId: d.replyToId,
        attachments,
      });
    } catch (e) {
      toastError(e);
    }
  };

  const deleteDraft = async (d: SavedDraft, onDeleted?: () => void) => {
    try {
      if (d.id) await api.deleteDraft(d.id);
      onDeleted?.();
      setDrafts((list) => list.filter((x) => x.id !== d.id));
      toast("Draft deleted", {
        duration: UNDO_DELETE_MS,
        action: {
          label: "Undo",
          onClick: () => void api.saveDraft(d).then(refreshDrafts, (e) => toastError(e)),
        },
      });
      return true;
    } catch (e) {
      toastError(e);
      return false;
    }
  };

  const sendDraft = async (savedId: string | undefined) => {
    if (!draft) return;
    try {
      await api.send({ ...draft, attachments: draft.attachments.map((a) => a.path) });
      setDraft(null);
      toast.success("Message sent");
      if (savedId) {
        await api.deleteDraft(savedId).catch((e) => console.error("Couldn't remove sent draft", e));
        void refreshDrafts();
      }
    } catch (e) {
      toastError(e);
    }
  };

  // ----- accounts & sync -----

  const addAccount = async () => {
    setSignInHere(false);
    setSigningIn(true);
    try {
      const a = await api.addAccount();
      toast.success(`Signed in as ${a.email}`);
      await refreshAccounts();
    } catch (e) {
      const text = errorText(e);
      if (!/cancelled/i.test(text)) {
        toastError(text, /in Settings/i.test(text) ? { action: { label: "Open Settings", onClick: () => openSettings("google") } } : undefined);
      }
    } finally {
      setSigningIn(false);
    }
  };

  const syncNow = async () => {
    setSyncing(true);
    try {
      const reports = await api.syncNow();
      const failed = reports.filter((r) => r.error);
      if (failed.length) {
        toastError(`${failed.length} ${failed.length === 1 ? "account" : "accounts"} couldn't sync.`);
      }
      // In Relay the backend's mail-updated event reloads what changed; the browser preview has none.
      if (!isTauri) refreshAll.current();
    } catch (e) {
      toastError(e);
    } finally {
      setSyncing(false);
    }
  };

  // ----- command bar & context menu -----

  const openCommandBar = (mode: CommandBarMode = "search") => {
    closeReader();
    setCommandMode(mode);
    setCommandOpen(true);
  };

  // The browser asks for the bar (Ctrl+T, Ctrl+L, New Tab): a new tab brings the Browser view to the front.
  const barSeq = useBrowserSelect((s) => s.barSeq);
  const lastBarSeq = useRef(barSeq);
  useEffect(() => {
    if (barSeq === lastBarSeq.current) return;
    lastBarSeq.current = barSeq;
    if (browserState().barRequest === "new-tab") setView({ kind: "browser" });
    openCommandBar();
  }, [barSeq]);

  // A link from mail, chats, Code and so on opened a tab: show it. Where you were stays as it was.
  const showSeq = useBrowserSelect((s) => s.showSeq);
  const lastShowSeq = useRef(showSeq);
  useEffect(() => {
    if (showSeq === lastShowSeq.current) return;
    lastShowSeq.current = showSeq;
    setView({ kind: "browser" });
  }, [showSeq]);

  /** Searches the current view, the same way the list does. */
  const searchMessages = (q: string) =>
    api.listMessages({ accountIds: scope.accountIds, folder: scope.folder, search: q, limit: 6 });

  /** Reply/forward from the list: loads the message first (compose quotes it). */
  const replyTo = async (m: MessageSummary, mode: ComposeMode) => {
    try {
      startCompose(mode, detail?.id === m.id ? detail : await api.getMessage(m.id));
    } catch (e) {
      toastError(e);
    }
  };

  // ----- keyboard shortcuts -----

  /** The glow that sweeps the whole window when the command bar adds a task. */
  const windowHalo = useRef<ShockwaveHandle>(null);

  /**
   * One step round the sidebar, tabs included: Relay's screens, then each tab in order (New Tab's page
   * counts as just before the first), then back to the top. Entering the tabs from a screen lands on the
   * first (or, going back, the last) rather than the tab you were last on.
   */
  const cycle = (by: 1 | -1) => {
    if (view.kind === "code") {
      stepCodeSession(by);
      return;
    }
    const b = browserState();
    if (view.kind === "browser") {
      const at = b.drafting ? -1 : b.tabs.findIndex((t) => t.id === b.activeId);
      const next = b.tabs[at + by];
      if (next && (at >= 0 || by === 1)) {
        activateBrowserTab(next.id, true);
        return;
      }
    }
    const next = stepSidebarView(accounts, view, by);
    if (next.kind === "browser" && view.kind !== "browser" && b.tabs.length) {
      activateBrowserTab(b.tabs[by === 1 ? 0 : b.tabs.length - 1].id, true);
    }
    setView(next);
    clearSelection();
  };

  const keyHandler = useRef<(e: KeyboardEvent) => void>(() => {});
  keyHandler.current = (e: KeyboardEvent) => {
    // A key replayed from a web page (browser store) may come from window, which isn't an element.
    const t = e.target instanceof HTMLElement ? e.target : document.body;
    if (draft || settingsOpen || signInDialog) return;
    // Over the Library only its own keys work: they switch its page, or close it. (Not from under its menus and questions.)
    if (libraryOpen) {
      const action = matchShortcut(e, "list", view.kind);
      if (action !== "history" && action !== "downloads") return;
      if (t.closest("input") && !(e.ctrlKey || e.metaKey || e.altKey)) return;
      if (document.querySelector("[role=alertdialog], [role=menu], [role=listbox]")) return;
      e.preventDefault();
      if (!e.repeat) toggleLibrary(action);
      return;
    }
    if (t.closest("[role=dialog]:not([data-reader]), [role=alertdialog]")) return;
    // Ctrl+Tab / Ctrl+Shift+Tab: the next or previous sidebar item, from anywhere (even while typing).
    // In Code the sidebar lists sessions, so it steps through those instead.
    if (e.key === "Tab" && e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      cycle(e.shiftKey ? -1 : 1);
      return;
    }
    // Browser keys from Relay's own interface (a page with focus sends them from Rust instead):
    // Ctrl+T anywhere, Ctrl+L and Ctrl+W on the Browser page.
    if (e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
      const key = e.key.toLowerCase();
      if (key === "t") {
        e.preventDefault();
        newTab(view.kind === "browser");
        return;
      }
      if (view.kind === "browser" && key === "l") {
        e.preventDefault();
        focusAddress();
        return;
      }
      if (view.kind === "browser" && key === "w") {
        e.preventDefault();
        const b = browserState();
        if (!b.drafting && b.activeId !== null) closeTab(b.activeId);
        return;
      }
    }
    // Shift+Tab on its own: the previous sidebar item too, unless a text field has focus
    // (there it keeps moving focus back a field).
    if (
      e.key === "Tab" && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey &&
      !t.closest("input, textarea, select, [contenteditable]")
    ) {
      e.preventDefault();
      cycle(-1);
      return;
    }
    const action = matchShortcut(e, readerOpen ? "reader" : "list", view.kind);
    if (action === "unloadOtherTabs" || action === "splitTabs" || action === "unsplitTabs" || action === "copyLink" || action === "find") {
      if (view.kind === "browser" && !browserState().drafting && browserState().activeId !== null && !e.repeat && !e.isComposing && !isRecordingShortcut()) {
        e.preventDefault();
        ({ unloadOtherTabs, splitTabs: splitWithNeighbour, unsplitTabs: unsplitInFront, copyLink: copyLinkInFront, find: openFind })[action]();
      }
      return;
    }
    // Home and Tasks have no message list, and neither does the sender list: only the
    // app-wide shortcuts apply there.
    if ((pageView || (bySenders && !group)) && !readerOpen && !(action && APP_WIDE.has(action))) {
      if (bySenders && !pageView && e.key === "Escape" && checkedGroups.size) setCheckedGroups(new Set());
      return;
    }
    const typing = !!t.closest("input, textarea, select, [contenteditable], [role=menu], [role=listbox]");
    if (typing && !((action === "commandBar" || action === "addTask") && (e.ctrlKey || e.metaKey || e.altKey))) return;

    // Escape is built in: in the list it clears the selection, then the highlight.
    // (The email card closes itself on Escape.)
    if (e.key === "Escape" && !readerOpen) {
      if (checked.size) checkAll(false);
      else if (bySenders && group) closeGroup();
      else clearSelection();
      return;
    }
    if (!action) return;
    // Copying tasks belongs to the Tasks page, which handles its own key.
    if (action === "copyTasks") return;
    // Enter on a focused button or link must keep activating it.
    if (e.key === "Enter" && t !== document.body && !t.closest("[data-id]")) return;

    const idx = messages.findIndex((m) => m.id === selectedId);
    // The highlighted row, or the open email when it came from the command bar.
    const current = idx >= 0 ? messages[idx] : readerOpen ? selected : undefined;
    // In the list, next/previous move the highlight; in the email card they page through messages.
    const go = (i: number) => {
      // A message opened from the command bar isn't in the list, so there's nowhere to page to.
      if (readerOpen && idx < 0) return;
      const m = messages[Math.max(0, i)];
      if (!m) return;
      if (readerOpen) void openMessage(m);
      else setSelectedId(m.id);
    };
    // With rows ticked (and the card closed), moves act on all of them.
    const targets = () => (!readerOpen && checkedMessages.length ? checkedMessages : current ? [current] : []);
    const write = (mode: ComposeMode) =>
      readerOpen && detail ? startCompose(mode, detail) : current && void replyTo(current, mode);
    const handlers: Record<ShortcutId, () => void> = {
      next: () => go(idx + 1),
      prev: () => go(idx - 1),
      open: () => !readerOpen && current && void openMessage(current),
      commandBar: openCommandBar,
      addTask: () => openCommandBar("task"),
      goAll: () => {
        setView({ kind: "all" });
        clearSelection();
      },
      select: () => !readerOpen && current && toggleCheck(current, false),
      selectAll: () => !readerOpen && messages.length > 0 && checkAll(true),
      archive: () => void moveMessages(targets(), "archive"),
      delete: () => void moveMessages(targets(), "trash"),
      moveInbox: () => void moveMessages(targets(), "inbox"),
      spam: () => void moveMessages(targets(), "spam"),
      toggleRead: () => current && void setRead(current, !current.isRead),
      toggleStar: () => current && void toggleStar(current),
      reply: () => write("reply"),
      replyAll: () => write("replyAll"),
      forward: () => write("forward"),
      compose: () => startCompose("new"),
      sync: () => void syncNow(),
      settings: () => openSettings(),
      copyTasks: () => {},
      unloadOtherTabs: () => {},
      splitTabs: () => {},
      unsplitTabs: () => {},
      copyLink: () => {},
      find: () => {},
      reopenTab: () => { if (!e.repeat) reopenTab(); },
      history: () => { if (!e.repeat) toggleLibrary("history"); },
      downloads: () => { if (!e.repeat) toggleLibrary("downloads"); },
    };
    e.preventDefault();
    handlers[action]();
  };
  useEffect(() => {
    const fn = (e: KeyboardEvent) => keyHandler.current(e);
    window.addEventListener("keydown", fn);
    return () => window.removeEventListener("keydown", fn);
  }, []);
  // Reload keys, before anything else can stop them: the browser's page reloads, Relay never does.
  const browserShowing = useRef(false);
  browserShowing.current = view.kind === "browser";
  useEffect(() => {
    const fn = (e: KeyboardEvent) => onReloadKey(e, browserShowing.current);
    window.addEventListener("keydown", fn, true);
    return () => window.removeEventListener("keydown", fn, true);
  }, []);

  // ----- render -----

  // A link opened in another app shows at once, over Settings, the Library or the command bar. A message being written stays open.
  const uncover = () => {
    setSettingsOpen(false);
    setSettingsSection(undefined);
    setLibrary(false);
    setCommandOpen(false);
  };
  useWebLinks(() => {
    uncover();
    setSignInHere(true);
  });
  useNotifications(view, (v) => goTo(v), uncover);

  // A Raycast link opens Add bookmark once nothing else is in the way.
  useEffect(() => {
    if (!bookmarkHandoff.url || draft || settingsOpen || libraryOpen || commandOpen || signInDialog || bookmarkUi().dialog) return;
    openBookmarkDialog({ kind: "add", url: bookmarkHandoff.url });
    bookmarkHandoff.close();
  }, [bookmarkHandoff, draft, settingsOpen, libraryOpen, commandOpen, signInDialog, bookmarkRequests.dialog]);

  // A board asked for from anywhere opens Bookmarks; the page selects the board itself.
  const destinationSeq = bookmarkRequests.destination?.seq;
  useEffect(() => {
    if (destinationSeq === undefined) return;
    setView((v) => (v.kind === "bookmarks" ? v : { kind: "bookmarks" }));
    clearSelection();
  }, [destinationSeq]);

  const titleOf = (v: View) =>
    v.kind === "cleanup"
      ? "Clean Up"
      : v.kind === "bookmarks"
      ? "Bookmarks"
      : v.kind === "browser"
      ? "Browser"
      : v.kind === "all" || isPageView(v)
      ? "All Inboxes"
      : v.kind === "label"
        ? v.label
        : v.kind === "account"
          ? folderLabel(v.folder)
          : "Drafts";
  const viewTitle = titleOf(view);
  /**
   * The view the page area shows. The sidebar and the strip follow a click at once; the page is built behind
   * the old one, in slices between frames, and replaces it when it's ready. So a large page never holds up a
   * frame, and one whose code is still loading doesn't leave the area empty.
   */
  const shown = useDeferredValue(view);
  /** Two tabs side by side: each has a card and a strip of its own, in place of the frame's. */
  const split = useSplitInFront(shown.kind === "browser");
  /** What the window bar reads on a Relay page. */
  const pageName =
    view.kind === "home" ? "Home"
    : view.kind === "tasks" ? "Tasks"
    : view.kind === "calendar" ? "Calendar"
    : view.kind === "code" ? "Code"
    : view.kind === "chats" ? "Chats"
    : viewTitle;
  const openSettings = (section?: SettingsSection) => {
    closeReader();
    // Each page has settings of its own; the inboxes, drafts and Clean Up share Google's.
    const kind = view.kind;
    const currentSection = kind === "all" || kind === "label" || kind === "account" || kind === "drafts" || kind === "cleanup" ? "google" : kind;
    setSettingsSection(section ?? currentSection);
    setSettingsOpen(true);
  };
  const senderActions = useHandlers({
    onToggle: toggleGroup,
    onCheckAll: checkAllGroups,
    onBulkMove: (to: Folder) => void moveGroups(to),
    onMoveGroup: (g: SenderGroup, to: Folder) => void moveGroups(to, [g]),
    onOpen: openGroup,
    onBack: closeGroup,
    onKeepLatest: keepLatest,
  });
  const listReady = listKey === wantedKey;
  const senders = useMemo<SendersProps | undefined>(
    () =>
      bySenders
        ? {
            ...senderActions,
            accountId: cleanupId,
            onAccount: setCleanupAccount,
            folder: cleanupFolder,
            onFolder: setCleanupFolder,
            groups,
            checked: checkedGroups,
            group: liveGroup,
            ready: listReady,
            narrow,
            onNarrow: setNarrow,
          }
        : undefined,
    [bySenders, senderActions, cleanupId, cleanupFolder, groups, checkedGroups, liveGroup, listReady, narrow],
  );
  const accountOf = (v: View) => (v.kind === "account" ? accountById.get(v.id) : undefined);
  const selectedIdx = messages.findIndex((m) => m.id === selectedId);
  // The open message: from the list, or (opened from the command bar) only in `detail`.
  const selected = selectedIdx >= 0 ? messages[selectedIdx] : detail?.id === selectedId ? (detail ?? undefined) : undefined;

  /** Goes to a view, leaving the message that was open or highlighted. */
  const goTo = (v: View) => {
    setView(v);
    clearSelection();
  };
  const actions = useHandlers({
    goTo,
    addAccount,
    openSettings: () => openSettings(),
    openSection: (section?: SettingsSection) => openSettings(section),
    vaultSettings: () => openSettings("obsidian"),
    calendarSettings: () => openSettings("calendar"),
    bookmarksSettings: () => openSettings("bookmarks"),
    codeSettings: () => openSettings("code"),
    openTasks: () => setView({ kind: "tasks" }),
    openCalendar: () => setView({ kind: "calendar" }),
    openUnread: () => {
      goTo({ kind: "all" });
      setFilter("unread");
    },
    taskAdded: (origin?: DOMRect) => windowHalo.current?.fire(origin),
    compose: () => startCompose("new"),
    sync: () => void syncNow(),
    openMessage: (m: MessageSummary) => void openMessage(m),
    openBar: () => openCommandBar(),
    barOpenChange: (open: boolean) => (open ? openCommandBar() : setCommandOpen(false)),
    searchMessages,
    clearSearch: () => setSearch(""),
  });
  const listActions = useHandlers({
    onSync: syncNow,
    onCompose: () => startCompose("new"),
    onClearSearch: () => setSearch(""),
    onOpen: (m: MessageSummary) => void openMessage(m),
    onMove: (m: MessageSummary, to: Folder) => void moveMessage(m, to),
    onToggleCheck: toggleCheck,
    onCheckAll: checkAll,
    onBulkMove: (to: Folder) => void moveMessages(checkedMessages, to),
    onBulkRead: bulkRead,
    onReplyTo: (m: MessageSummary, mode: ComposeMode) => void replyTo(m, mode),
    onToggleRead: (m: MessageSummary) => void setRead(m, !m.isRead),
    onToggleStar: (m: MessageSummary) => void toggleStar(m),
    onLoadMore: () => void loadMore(),
    onAddAccount: addAccount,
  });
  const readerActions = useHandlers({
    // Escape keeps the row highlighted so the arrow keys carry on from it; closing
    // with the mouse (click outside, or ×) leaves the list as it was before opening.
    onClose: (how?: "keyboard") => (how === "keyboard" ? closeReader() : clearSelection()),
    onPrev: () => selectedIdx > 0 && void openMessage(messages[selectedIdx - 1]),
    onNext: () => messages[selectedIdx + 1] && void openMessage(messages[selectedIdx + 1]),
    onReply: () => detail && startCompose("reply", detail),
    onReplyAll: () => detail && startCompose("replyAll", detail),
    onForward: () => detail && startCompose("forward", detail),
    onMove: (to: Folder) => selected && void moveMessage(selected, to),
    onToggleRead: () => selected && void setRead(selected, !selected.isRead),
    onToggleStar: () => selected && void toggleStar(selected),
    onDownload: async (attachmentId: string) => {
      if (!detail) return;
      try {
        // File Explorer opens on the saved file, so there's no toast.
        await api.downloadAttachment(detail.id, attachmentId);
      } catch (e) {
        toastError(e);
      }
    },
    onMailto: (address: string) => startCompose("new", undefined, address),
  });

  return (
    <SidebarProvider
      className="h-svh min-h-0 flex-col overflow-hidden bg-sidebar"
      style={{ "--window-strip-height": "3rem" } as React.CSSProperties}
    >
      <PageToasts browsing={view.kind === "browser"} />
      <div className="flex min-h-0 flex-1">
        <Sidebar
          accounts={accounts}
          view={view}
          onView={actions.goTo}
          onReconnect={actions.addAccount}
          onOpenSettings={actions.openSettings}
          draftCounts={draftCounts}
        />
        <SidebarInset
          className={cn(
            "min-w-0",
            split ? "rounded-none! bg-transparent! shadow-none!" : "frame overflow-hidden",
            // Views made of cards sit on the canvas grey, a step below the cards (Tasks' columns are
            // a step lower again), and so does Calendar's grid. Chats stays white.
            !split && shown.kind !== "chats" && "bg-canvas",
          )}
        >
          {!split && (
            <WindowStrip
              left={view.kind === "browser" && <BrowserNav />}
              browsing={view.kind === "browser"}
              center={<Address search={search} onSearch={setSearch} browsing={view.kind === "browser"} pageName={pageName} onOpen={actions.openBar} />}
            />
          )}
          {/* The view takes what the strip leaves; views size themselves h-full against this box. */}
          <div className="relative flex min-h-0 flex-1 flex-col">
          <Suspense fallback={null}>
          {shown.kind === "home" ? (
            <Home
              accounts={accounts}
              onOpenTasks={actions.openTasks}
              onOpenCalendar={actions.openCalendar}
              onOpenMail={actions.openUnread}
              onTaskAdded={actions.taskAdded}
            />
          ) : shown.kind === "tasks" ? (
            <TasksPage onOpenSettings={actions.vaultSettings} />
          ) : shown.kind === "calendar" ? (
            <CalendarPage onOpenSettings={actions.calendarSettings} />
          ) : shown.kind === "bookmarks" ? (
            <BookmarksPage onOpenSettings={actions.bookmarksSettings} />
          ) : shown.kind === "browser" ? (
            <BrowserPage split={split} strip={(tab, side) => (
              <WindowStrip pane={{ tab, side }} left={<BrowserNav tab={tab} />} under={<PaneGrip tab={tab} side={side} />}
                center={<Address tab={tab} search="" onSearch={setSearch} browsing pageName={pageName} onOpen={actions.openBar} />} />
            )} />
          ) : shown.kind === "code" ? (
            <ErrorBoundary label="Code">
              <CodePage onOpenSettings={actions.codeSettings} />
            </ErrorBoundary>
          ) : shown.kind === "chats" ? (
            <ChatsPage />
          ) : shown.kind === "drafts" ? (
            <DraftsList
              account={accountById.get(shown.id)}
              drafts={drafts.filter((d) => d.accountId === shown.id)}
              onOpen={(d) => void openDraft(d)}
              onDelete={(d) => void deleteDraft(d)}
              onCompose={() => startCompose("new")}
            />
          ) : (
          <Mail
            {...listActions}
            title={titleOf(shown)}
            account={accountOf(shown)}
            folder={folder}
            listed={listed}
            isDemo={!isTauri}
            syncing={syncing}
            filter={listFilter}
            onFilter={setFilter}
            messages={messages}
            accounts={accounts}
            accountsLoaded={accountsLoaded}
            accountById={accountById}
            selectedId={selectedId}
            checked={checked}
            showAccount={shown.kind !== "account" && !(shown.kind === "cleanup" && cleanupId) && accounts.length > 1}
            canLoadMore={messages.length >= limit}
            count={listReady && !bySenders ? total : undefined}
            senders={senders}
          />
          )}
          </Suspense>
          </div>
        </SidebarInset>
      </div>

      <Reader
        {...readerActions}
        open={readerOpen}
        detail={detail}
        error={detailError}
        account={detail ? accountById.get(detail.accountId) : undefined}
        messageId={selectedId}
        position={selectedIdx + 1}
        total={messages.length}
        folder={selected?.folder}
      />

      <Bar
        open={commandOpen}
        onOpenChange={actions.barOpenChange}
        mode={commandMode}
        onModeChange={setCommandMode}
        search={search}
        onSearch={setSearch}
        scopeLabel={view.kind === "account" ? `${folderLabel(view.folder)} (${accountOf(view)?.email ?? ""})` : viewTitle}
        canFilterMail={view.kind !== "bookmarks" && view.kind !== "browser"}
        browsing={view.kind === "browser"}
        searchMessages={actions.searchMessages}
        accounts={accounts}
        accountById={accountById}
        onOpenMessage={actions.openMessage}
        onNavigate={actions.goTo}
        onCompose={actions.compose}
        onSync={actions.sync}
        onSettings={actions.openSection}
        onFilter={setFilter}
        onTaskAdded={actions.taskAdded}
      />
      <BookmarkDialogs />
      {draft && (
        <ComposeDialog
          draft={draft}
          accounts={accounts}
          onChange={setDraft}
          onDiscard={(saved) => deleteDraft(saved, () => setDraft(null))}
          onSaved={(id) => {
            setDraft((d) => d && { ...d, id });
            void refreshDrafts();
          }}
          onSend={sendDraft}
          onClose={() => setDraft(null)}
        />
      )}
      {settingsOpen && (
        <Suspense fallback={null}>
        <SettingsDialog
          accounts={accounts}
          initialSection={settingsSection}
          onClose={() => {
            setSettingsOpen(false);
            setSettingsSection(undefined);
          }}
          onAccountsChanged={() => refreshAll.current()}
          signingIn={signingIn}
          onSignIn={() => {
            setSettingsOpen(false);
            void addAccount();
          }}
          onOpenChats={() => {
            setSettingsOpen(false);
            goTo({ kind: "chats" });
          }}
        />
        </Suspense>
      )}
      {libraryOpen && (
        <Suspense fallback={null}>
          <LibraryDialog onBrowse={() => goTo({ kind: "browser" })} />
        </Suspense>
      )}
      {signInDialog && <SignInDialog onCancel={() => void api.cancelSignIn()} />}

      {/* The window-wide shockwave: over the whole app (title bar, sidebar, page) and under toasts. It
          frames itself against this box, takes the window's corners for its edge line, and lights the
          borders of everything in the app. Absolute with no z-index, so it's not a stacking context: the
          rings screen-blend, which would isolate a stacking context round them and leave the bend
          nothing behind it to warp. The layers carry the z-index instead. */}
      <div aria-hidden className="pointer-events-none absolute inset-0">
        <Shockwave ref={windowHalo} radii={windowCorners} scope={() => document.body} layerZ="z-(--z-shockwave)" />
      </div>
    </SidebarProvider>
  );
}
