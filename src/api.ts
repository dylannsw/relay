import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import type { MenuRow } from "@/browser/row-menu";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { pageBackground } from "./browser/page-background";
import type {
  BookmarkBoard, BookmarkMedia, BookmarkNoteChange, BookmarksConfig, BookmarksSnapshot, BookmarkWriteOutcome,
  BookmarkTarget, NewBookmark, BookmarkHandoff, CaptureOutcome, CaptureRequest, CaptureStage,
} from "./bookmarks/types";
import type { AgentAnswer, AgentCli, AgentCliStatus, AgentConnection, AgentConversation, AgentImportable, AgentItem, AgentMode, AgentProject, AgentProvider, AgentSession, CodexModel, ContextUsage, TurnSnapshots } from "./agent/types";
import type { TgChatList, TgEvent, TgFormat, TgMembers, TgMention, TgMessage, TgProgress, TgReactor, TgStatus, TgStickerSet, TgTopic } from "./telegram/types";
import type {
  Account,
  CalendarConfig,
  CalendarEvent,
  CalendarInfo,
  EditScope,
  EventChanges,
  NewEvent,
  Place,
  Config,
  HistoryConfig, HistoryFilter,
  DefaultBrowser,
  WebLink,
  HistorySuggestion,
  HistoryVisit,
  FileInfo,
  Folder,
  SavedDraft,
  ListQuery,
  MessageDetail,
  MessageSummary,
  NoteKind,
  OutgoingMessage,
  SenderGroup,
  SyncReport,
  TasksConfig,
  TasksSnapshot,
  SeriesInfo,
} from "./types";

export interface BrowserTabInfo {
  id: number;
  url: string;
  title: string;
  favicon: string | null;
  /** Optional smaller native frame and higher-resolution source for display-density selection. */
  faviconVariants?: { native: string; nativeSize: number; originalSize: number };
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** Unloaded after a long time out of sight: only the address is kept, and showing it loads the page again. */
  unloaded?: boolean;
  failed?: boolean;
  /** Why Relay blocked the page at `url` (its certificate): the warning shows in its place. Back is then to the page before. */
  blocked?: string;
  /** The warning can offer to open the page anyway. */
  canProceed?: boolean;
  /** The page's site was opened in spite of its certificate. */
  notSecure?: boolean;
  /** The page's zoom (1 = 100%), remembered for its site; unset until the page has reported it. */
  zoom?: number;
}

/** One row of a page's right-click menu, as WebView2 offers it. */
export interface BrowserMenuItem {
  id: number;
  /** WebView2's name for the row (`back`, `copyImage`...). */
  name: string;
  label: string;
  kind: "command" | "check" | "radio" | "separator" | "submenu";
  enabled: boolean;
  checked: boolean;
  shortcut: string;
  children: BrowserMenuItem[];
}

/** A page's right-click menu, for Relay to draw in its own style, in the menu layer above the page (browser-menu.tsx). */
export interface BrowserMenu {
  request: number;
  /** Where it was asked for (the pointer's tip, for a right-click), in physical pixels of the window's client area. */
  x: number;
  y: number;
  items: BrowserMenuItem[];
  saveImage: { image: string; page: string; link: string | null } | null;
  /** A sidebar row's menu (a tab's, a Library row's), not the page's. */
  sidebar: boolean;
}

/** What a tab is playing, for the sidebar's media card (src-tauri/src/browser/media.rs). */
export interface BrowserMedia {
  title: string;
  artist: string;
  artwork: string | null;
  /** Seconds; no duration for a live stream, or when the page doesn't tell. */
  position: number;
  duration: number | null;
  rate: number;
  paused: boolean;
  /** Null when its player can't be muted from here. */
  muted: boolean | null;
  /** There's a video that can go picture in picture. */
  pip: boolean;
  next: boolean;
  previous: boolean;
}
export type MediaAction = "play" | "pause" | "seek" | "mute" | "unmute" | "pip" | "next" | "previous";

/** A Relay shortcut pressed while a page had focus. */
export type BrowserKey = "newTab" | "address" | "close" | "nextTab" | "prevTab" | "commandBar" | "addTask" | "unloadOtherTabs" | "splitTabs" | "unsplitTabs" | "copyLink" | "reopenTab" | "history" | "downloads" | "reload" | "find";
export type DownloadAction = "pause" | "resume" | "cancel" | "open" | "openAnyway" | "reveal" | "retry" | "remove";
export interface BrowserDownload {
  id: string;
  started: number;
  name: string;
  host: string;
  status: "active" | "paused" | "completed" | "failed" | "canceled" | "blocked";
  received: number;
  total: number;
  speed: number;
  retryable: boolean;
  /** A type that can run code: opening it asks first. */
  risky: boolean;
  /** Where the pointer was in the window (CSS pixels) as it started. */
  from?: [number, number] | null;
}

/** True inside the Tauri window; false when the UI runs in a plain browser (`npm run dev`). */
export const isTauri = "__TAURI_INTERNALS__" in window;

/**
 * The browser preview's stand-in for the backend (mock.ts and its sample data), loaded only there.
 * `import.meta.env.DEV` is false in a release build, so the mocks aren't part of Relay's bundle.
 */
const preview = import.meta.env.DEV && !isTauri;
const mocks = () => import("./mock");

function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return preview ? mocks().then((m) => m.mockInvoke<T>(cmd, args)) : invoke<T>(cmd, args);
}

/** What a notification is about: a Telegram chat, a Code session, or Settings' Test button. */
export type NotificationKind = "chat" | "session" | "test";

export const api = {
  /** Windows notifications (src/notifications.ts). Nothing in a preview. */
  notifications: {
    /** A newer one about the same thing takes the last one's place. `onScreen`: not shown while Relay is the window in front. */
    show: (request: { kind: NotificationKind; id: string; title: string; body: string; onScreen: boolean }): Promise<void> =>
      isTauri ? invoke("notification_show", { request }) : Promise.resolve(),
    clear: (kind: NotificationKind, id: string): Promise<void> => (isTauri ? invoke("notification_clear", { kind, id }) : Promise.resolve()),
  },
  /** Draws (or hides) the blur behind Relay's window, `blur` steps softer; false when this Windows can't (src/frost.ts). */
  setWindowFrost: (on: boolean, blur: number) => call<boolean>("set_window_frost", { on, blur }),
  getConfig: () => call<Config>("get_config"),
  saveConfig: (config: Config) => call<Config>("save_config", { config }),
  saveDisplayName: (name: string) => call<Config>("save_display_name", { name }),

  listAccounts: () => call<Account[]>("list_accounts"),
  addAccount: () => call<Account>("add_account"),
  cancelSignIn: () => call<void>("cancel_sign_in"),
  removeAccount: (id: string) => call<void>("remove_account", { id }),
  updateAccount: (id: string, label: string, color: string) =>
    call<Account>("update_account", { id, label, color }),

  listMessages: (query: ListQuery) => call<MessageSummary[]>("list_messages", { query }),
  /** How many messages the query matches in all (its limit and offset ignored). */
  countMessages: (query: ListQuery) => call<number>("count_messages", { query }),
  /** The same query as `listMessages` (its limit ignored), grouped by sender. */
  listSenderGroups: (query: ListQuery) => call<SenderGroup[]>("list_sender_groups", { query }),
  getMessage: (id: string) => call<MessageDetail>("get_message", { id }),
  downloadAttachment: (messageId: string, attachmentId: string) =>
    call<string>("download_attachment", { messageId, attachmentId }),
  /** Saves bytes made here (a visual's HTML or PNG) to Downloads and shows the file; the saved path. */
  saveToDownloads: (name: string, bytes: Uint8Array) => call<string>("save_to_downloads", { name, bytes: Array.from(bytes) }),

  setRead: (id: string, read: boolean) => call<void>("set_read", { id, read }),
  setStarred: (id: string, starred: boolean) => call<void>("set_starred", { id, starred }),
  moveMessage: (id: string, folder: Folder) => call<void>("move_message", { id, folder }),
  /** Moves many at once. */
  moveMessages: (ids: string[], folder: Folder) => call<void>("move_messages", { ids, folder }),
  send: (message: OutgoingMessage) => call<void>("send_message", { message }),
  /** Name and size of each file (unreadable ones are left out). */
  fileInfo: (paths: string[]) => call<FileInfo[]>("file_info", { paths }),
  /** Files chosen in Windows' file picker to attach to an email; empty if cancelled. */
  pickAttachments: async (): Promise<string[]> => {
    if (!isTauri) return ["C:\\Users\\you\\Documents\\Design draft.pdf", "C:\\Users\\you\\Documents\\User data.xlsx"];
    const picked = await openDialog({ multiple: true, title: "Attach files" });
    return Array.isArray(picked) ? picked : picked ? [picked] : [];
  },
  listDrafts: () => call<SavedDraft[]>("list_drafts"),
  /** Saves (or first creates) a draft; resolves to it as saved, with its id. */
  saveDraft: (draft: SavedDraft) => call<SavedDraft>("save_draft", { draft }),
  deleteDraft: (id: string) => call<void>("delete_draft", { id }),

  syncNow: () => call<SyncReport[]>("sync_now"),

  /** Signs a Google account in again with the Calendar scopes, that account preselected. */
  grantCalendarAccess: (id: string) => call<Account>("grant_calendar_access", { id }),
  listCalendars: () => call<CalendarInfo[]>("list_calendars"),
  /** Cached events on visible calendars overlapping [from, to) (ms). */
  listCalendarEvents: (from: number, to: number) => call<CalendarEvent[]>("list_calendar_events", { from, to }),
  /** Returns the calendars with the new settings applied (colors recomputed). */
  saveCalendarConfig: (calendar: CalendarConfig) => call<CalendarInfo[]>("save_calendar_config", { calendar }),
  syncCalendars: () => call<void>("sync_calendars"),
  /** Subscribes to an .ics address (read once first; an empty name uses the calendar's own). */
  addCalendarFeed: (url: string, name: string) => call<CalendarInfo[]>("add_calendar_feed", { url, name }),
  /** Renames a subscribed calendar and, with `url`, gives it a new address. */
  updateCalendarFeed: (id: string, name: string, url: string | null) =>
    call<CalendarInfo[]>("update_calendar_feed", { id, name, url }),
  removeCalendarFeed: (id: string) => call<CalendarInfo[]>("remove_calendar_feed", { id }),
  /** Places matching what's typed in a location field; `near` (lat, lon) favours nearby ones. */
  searchPlaces: (query: string, near?: [number, number]) => call<Place[]>("search_places", { query, near: near ?? null }),
  /** `notify`: Google emails the guests. */
  createCalendarEvent: (event: NewEvent, notify: boolean) => call<void>("create_calendar_event", { event, notify }),
  updateCalendarEvent: (id: string, changes: EventChanges, scope: EditScope, notify: boolean) =>
    call<void>("update_calendar_event", { id, changes, scope, notify }),
  deleteCalendarEvent: (id: string, scope: EditScope, notify: boolean) =>
    call<void>("delete_calendar_event", { id, scope, notify }),
  /** The repeat rule of the series an event belongs to (null for one-off events). */
  calendarEventSeries: (id: string) => call<SeriesInfo | null>("calendar_event_series", { id }),
  /** Reply to an invitation; Google tells the organizer. */
  rsvpCalendarEvent: (id: string, response: "accepted" | "tentative" | "declined", scope: EditScope) =>
    call<void>("rsvp_calendar_event", { id, response, scope }),
  onCalendarUpdated: (cb: () => void): Promise<() => void> =>
    isTauri ? listen("calendar-updated", () => cb()) : Promise.resolve(() => {}),

  /** Live speech-to-text (Windows' recogniser): what's been heard arrives through `onDictation`. */
  dictationStart: (session: number) => (preview ? mocks().then((m) => m.mockDictation.start(session)) : invoke<void>("dictation_start", { session })),
  dictationStop: () => (preview ? mocks().then((m) => m.mockDictation.stop()) : invoke<void>("dictation_stop")),
  onDictation: (cb: (session: number, text: string) => void): Promise<() => void> =>
    !preview
      ? listen<{ session: number; text: string }>("dictation-heard", (e) => cb(e.payload.session, e.payload.text))
      : mocks().then((m) => m.mockDictation.listen(cb)),

  saveTasksConfig: (tasks: TasksConfig) => call<Config>("save_tasks_config", { tasks }),
  saveObsidianVault: (vaultPath: string) => call<Config>("save_obsidian_vault", { vaultPath }),
  tasksLoad: () => call<TasksSnapshot>("tasks_load"),
  /** Saves a note if it's unchanged since it was read; returns its new stamp. */
  tasksWrite: (note: NoteKind, content: string, expected: string) =>
    call<string>("tasks_write", { note, content, expected }),
  setTaskBanner: (source: string) => call<Config>("set_task_banner", { source }),
  readImage: (path: string) => call<ArrayBuffer>("read_image", { path }),

  /** A folder chosen in Windows' folder picker, or null if cancelled. */
  pickFolder: async (title: string, defaultPath?: string): Promise<string | null> => {
    if (!isTauri) return call<string | null>("pick_folder", { title, defaultPath });
    const picked = await openDialog({ directory: true, title, defaultPath: defaultPath || undefined });
    return typeof picked === "string" ? picked : null;
  },
  /** A picture chosen in Windows' file picker, or null if cancelled. */
  pickImage: async (title: string, defaultPath?: string): Promise<string | null> => {
    if (!isTauri) return Promise.reject("Choosing a picture only works in the desktop app (npm run app).");
    const picked = await openDialog({
      title,
      defaultPath: defaultPath || undefined,
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp"] }],
    });
    return typeof picked === "string" ? picked : null;
  },

  onTasksChanged: (cb: () => void): Promise<() => void> =>
    preview ? mocks().then((m) => m.mockVaultEvents("tasks-changed", cb)) : listen("tasks-changed", () => cb()),

  bookmarksLoad: () => call<BookmarksSnapshot>("bookmarks_load"),
  takeBookmarkHandoffs: () => isTauri ? invoke<BookmarkHandoff[]>("take_bookmark_handoffs") : Promise.resolve([]),
  onBookmarkHandoffQueued: (cb: () => void): Promise<() => void> =>
    isTauri ? listen("bookmark-handoff-queued", () => cb()) : Promise.resolve(() => {}),
  saveBookmarksConfig: (patch: Partial<BookmarksConfig>) => call<Config>("save_bookmarks_config", { patch }),
  /** Opens the bookmarks folder in Explorer. */
  openBookmarksFolder: () => call<void>("bookmarks_open_folder"),
  bookmarksWriteBoards: (expected: string | null, boards: BookmarkBoard[]) =>
    call<BookmarkWriteOutcome>("bookmarks_write_boards", { expected, boards }),
  bookmarksWriteNote: (id: string, notePath: string, expected: string, changes: BookmarkNoteChange[]) =>
    call<BookmarkWriteOutcome>("bookmarks_write_note", { id, notePath, expected, changes }),
  createBookmark: (bookmark: NewBookmark) =>
    call<BookmarkWriteOutcome>("bookmarks_create", { bookmark }),
  captureBookmark: (captureId: string, request: CaptureRequest) =>
    call<CaptureOutcome>("bookmarks_capture", { captureId, request }),
  onBookmarkCaptureProgress: (cb: (progress: { captureId: string; stage: CaptureStage }) => void): Promise<() => void> =>
    isTauri ? listen<{ captureId: string; stage: CaptureStage }>("bookmark-capture-progress", (e) => cb(e.payload)) : Promise.resolve(() => {}),
  /** Pictures and videos chosen in Windows' file picker; empty if cancelled. */
  pickBookmarkFiles: async (): Promise<string[]> => {
    if (!isTauri) return ["C:\\Users\\you\\Pictures\\Moodboard.jpg"];
    const picked = await openDialog({
      multiple: true,
      title: "Choose pictures or videos",
      filters: [{ name: "Pictures and videos", extensions: ["jpg", "jpeg", "png", "gif", "webp", "avif", "bmp", "mp4", "m4v", "webm", "mov"] }],
    });
    return Array.isArray(picked) ? picked : picked ? [picked] : [];
  },
  recoverBookmark: (target: BookmarkTarget) =>
    call<BookmarkWriteOutcome>("bookmarks_recover_note", { target }),
  revealBookmarkNote: (path: string) => call<void>("bookmark_reveal_note", { path }),
  revealBookmarkMedia: (mediaPath: string) => call<void>("bookmark_reveal_media", { mediaPath }),
  exportBookmarks: (mediaPaths: string[]) => call<{ exported: string[]; errors: string[] }>("bookmarks_export", { mediaPaths }),
  sampleBookmarkImage: async (mediaPath: string): Promise<Blob> => {
    if (!isTauri) return (await fetch(mediaPath)).blob();
    return new Blob([await call<ArrayBuffer>("bookmark_sample_image", { mediaPath })], { type: "image/png" });
  },
  /** `tile`: a picture's smaller copy for the wall (the original when it's already small). */
  bookmarkMediaUrl: ({ mediaPath, revision }: BookmarkMedia, tile = false): string | undefined => {
    if (!mediaPath) return;
    return isTauri ? `${convertFileSrc(mediaPath, "bookmark-media")}?v=${encodeURIComponent(revision ?? "")}${tile ? "&tile" : ""}` : mediaPath;
  },
  onBookmarksChanged: (cb: () => void): Promise<() => void> =>
    preview ? mocks().then((m) => m.mockVaultEvents("bookmarks-changed", cb)) : listen("bookmarks-changed", () => cb()),

  /** Browser tabs: WebView2 pages placed over the Browser page (see src-tauri/src/browser.rs). */
  /** Puts text on the clipboard, also while a web page has the keyboard: the web clipboard refuses then. */
  copyText: (text: string) => (isTauri ? invoke<void>("clipboard_write_text", { text }) : navigator.clipboard.writeText(text)),
  browser: {
    /** `remember`: keep a permission's answer for the site (not when the dialog was just dismissed). */
    decide: (request: number, allow: boolean, remember = true) => invoke<void>("browser_decide", { request, allow, remember }),
    /**
     * Shows something in the layer above the page (src-tauri/src/menu_layer.rs): `surface` names what (a component
     * in menu.html hears it with `onShow`), `data` is what it shows. With `overPage`, only while a page is on
     * screen. False when the layer can't: show it in Relay's window instead.
     */
    layer: {
      show: (surface: string, data: unknown, overPage = false) => invoke<boolean>("browser_layer_show", { surface, data, overPage }),
      onClosed: (cb: (surface: string) => void) => listen<string>("relay-layer-closed", (e) => cb(e.payload)),
    },
    showSiteSettings: (card: { tab: number; right: number; y: number }) => invoke<boolean>("browser_layer_show", { surface: "site-settings", data: card }),
    showPrompt: (card: { request: number; origin: string; description: string; x: number; y: number }) =>
      invoke<boolean>("browser_layer_show", { surface: "permission", data: card }),
    clear: (permissionsOnly: boolean) => invoke<void>("browser_clear", { permissionsOnly }),
    preview: (url: string) => invoke<string>("bookmark_image_preview", { url }),
    open: (url: string) => invoke<number>("browser_open", { url }),
    navigate: (id: number, url: string) => invoke<void>("browser_navigate", { id, url }),
    command: (id: number, action: "back" | "forward" | "reload" | "stop" | "proceed") => invoke<void>("browser_command", { id, action }),
    /**
     * `background`: what the tab shows until its page has drawn, if this loads it. `alone`: it isn't half of a
     * split, so it can take the place of a single page at once.
     */
    activate: (id: number, focus: boolean, alone: boolean) => invoke<void>("browser_activate", { id, focus, alone, background: pageBackground() }),
    /** Loads an unloaded tab without bringing it to the front (the other half of a split). */
    wake: (id: number) => invoke<void>("browser_wake", { id, background: pageBackground() }),
    close: (id: number) => invoke<void>("browser_close", { id }),
    /** The most common colour along the top of a tab's visible page, or null. */
    topColor: (id: number) =>
      invoke<{ rgb: [number, number, number]; share: number } | null>("browser_top_color", { id }),
    /** The pages on screen, one or two side by side, in physical pixels of the window's client area; none hides them. */
    layout: (panes: { tab: number; x: number; y: number; width: number; height: number; radius: number }[], sequence?: number) =>
      invoke<void>("browser_layout", { panes, sequence }),
    /** Cuts a notch in the top edge of tab `id`'s page (physical pixels), where what Relay draws there shows; null fills it in. */
    notch: (id: number, notch: { x: number; width: number; height: number; radius: number } | null) => invoke<void>("browser_notch", { id, notch }),
    onTab: (cb: (t: BrowserTabInfo) => void) => listen<BrowserTabInfo>("browser-tab", (e) => cb(e.payload)),
    /** A page opened a tab; `middle`: with a middle click. */
    onOpened: (cb: (o: { id: number; opener: number; middle: boolean }) => void) =>
      listen<{ id: number; opener: number; middle: boolean }>("browser-opened", (e) => cb(e.payload)),
    onClosed: (cb: (id: number) => void) => listen<number>("browser-closed", (e) => cb(e.payload)),
    /** A picture (JPEG) of the page in front as it is on screen; empty when it isn't showing or takes too long. */
    still: (id: number) => invoke<ArrayBuffer>("browser_still", { id }),
    /** The page's frames (JPEGs) as it changes, covered or not, until the returned function is called. */
    live: (id: number, onFrame: (picture: ArrayBuffer) => void) => {
      const frames = new Channel<ArrayBuffer>(onFrame);
      const started = invoke<void>("browser_live", { id, frames }).catch(() => {});
      // (Never ahead of its own start, which would leave it running.)
      return () => void started.then(() => invoke<void>("browser_live_stop", { stream: frames.id })).catch(() => {});
    },
    /** Something of Relay's is over the page (it goes beneath Relay, still rendered), or no longer is. */
    cover: (covered: boolean) => invoke<void>("browser_cover", { covered }),
    /** A tab was unloaded after a long time out of sight. */
    onUnloaded: (cb: (id: number) => void) => listen<number>("browser-unloaded", (e) => cb(e.payload)),
    unload: (ids: number[]) => invoke<number[]>("browser_unload", { ids }),
    /** The keys of the shortcuts that work with a page in focus (shortcuts.ts). */
    setShortcuts: (bindings: Record<string, string>) => invoke<void>("browser_shortcuts", { bindings }),
    /** A download's icon flying above the page, in the layer (CSS pixels); false when no page is showing (fly it as usual). */
    fly: (start: { x: number; y: number }, end: { x: number; y: number }) =>
      invoke<boolean>("browser_layer_show", { surface: "fly", data: { start, end }, overPage: true }),
    /** A sidebar tab's menu in the layer, at physical pixels of the window's client area; false when the layer can't show it. */
    rowMenu: (key: number, tab: number | null, x: number, y: number, rows: MenuRow[]) =>
      invoke<boolean>("browser_row_menu", { key, tab, x, y, rows }),
    /** Deletes the cookies and stored data of the site `url` is on. */
    forgetSite: (url: string) => call<void>("browser_forget_site", { url }),
    /** What a tab is playing (or was), or null; fails when its page is asleep or doesn't answer. */
    media: (tab: number) => invoke<BrowserMedia | null>("browser_media", { tab }),
    /** `at`: where to seek to, in seconds. False when the page had nothing to do it with. */
    mediaAction: (tab: number, action: MediaAction, at?: number) => invoke<boolean>("browser_media_action", { tab, action, at }),
    /** Sound started or stopped in a tab's page. */
    onAudio: (cb: (id: number, on: boolean) => void) => listen<[number, boolean]>("browser-audio", (e) => cb(...e.payload)),
    /** Steps a page's zoom; its site remembers it. */
    zoom: (id: number, action: "in" | "out" | "reset") => invoke<void>("browser_zoom", { id, action }),
    /** A page's zoom changed (or it took its site's): a fraction, 1 for 100%. */
    onZoom: (cb: (id: number, zoom: number) => void) => listen<[number, number]>("browser-zoom", (e) => cb(e.payload[0], e.payload[1])),
    /** How long a tab out of sight waits to be put to sleep and to be unloaded, in minutes; null for never. */
    setSleep: (sleepMinutes: number | null, unloadMinutes: number | null) =>
      invoke<void>("browser_set_sleep", { sleepMinutes, unloadMinutes }),
    onKey: (cb: (action: BrowserKey) => void) => listen<BrowserKey>("browser-key", (e) => cb(e.payload)),
    watchScroll: (enabled: boolean) => invoke<void>("browser_watch_scroll", { enabled }),
    /** The front tab's HTML is in, though the rest of its page may still be loading. */
    onReady: (cb: (id: number, url: string) => void) => listen<[number, string]>("browser-ready", (e) => cb(...e.payload)),
    /** A visible page has moved. */
    /** The pointer came to be just under a split page's strip, over the page (its tab), or left it (null). */
    onNearStrip: (cb: (id: number | null) => void) => listen<number | null>("browser-near-strip", (e) => cb(e.payload)),
    onScrolled: (cb: (id: number) => void) => listen<number>("browser-scrolled", (e) => cb(e.payload)),
  },

  downloads: {
    list: () => call<BrowserDownload[]>("download_list"),
    action: (id: string, action: DownloadAction) => call<string | null>("download_action", { id, action }),
    /** Forgets the finished downloads started since `sinceMs` (all of them for null) from the list. Their files stay. */
    clear: (sinceMs: number | null) => call<void>("download_clear", { sinceMs }),
    onChange: (cb: (row: BrowserDownload) => void) => preview
      ? mocks().then((m) => m.watchDownloads(cb))
      : listen<BrowserDownload>("download-changed", (e) => cb(e.payload)),
  },
  /** Browsing history, kept by Relay (src-tauri/src/history.rs): suggestions and autofill for the address bar. */
  history: {
    /** Pages matching every word typed, best first. Empty when suggestions are turned off. */
    suggest: (query: string, limit: number) => call<HistorySuggestion[]>("history_suggest", { query, limit }),
    /** The sites visited most, one page each: what the address bar lists before anything is typed. */
    top: (limit: number) => call<HistorySuggestion[]>("history_top", { limit }),
    /** What to add after `typed` to finish a site or page address from history, or null. */
    autofill: (typed: string) => call<string | null>("history_autofill", { typed }),
    /**
     * A page of the History panel's list. `after` is where it goes on from: the last row's `at` where the newest
     * come first (`date`, `lastVisited`), otherwise how many rows are shown.
     */
    list: (query: string, filter: HistoryFilter, after: number | null, limit: number) =>
      call<HistoryVisit[]>("history_list", { query, filter, after, tzOffsetMs: -new Date().getTimezoneOffset() * 60_000, limit }),
    forget: (url: string) => call<void>("history_forget", { url }),
    /** Forgets every page of the site `url` is on. */
    forgetSite: (url: string) => call<void>("history_forget_site", { url }),
    /** Forgets history from this time (milliseconds since 1970) on; null clears all of it. */
    clear: (sinceMs: number | null) => call<void>("history_clear", { sinceMs }),
    /** How many pages were visited from this time (milliseconds since 1970) on; null counts every page kept. */
    count: (sinceMs: number | null = null) => call<number>("history_count", { sinceMs }),
    saveConfig: (history: HistoryConfig) => call<Config>("save_history_config", { history }),
  },

  takeWebLinks: () => isTauri ? invoke<WebLink[]>("take_web_links") : Promise.resolve([]),
  onWebLinkQueued: (cb: () => void): Promise<() => void> =>
    isTauri ? listen("web-link-queued", () => cb()) : Promise.resolve(() => {}),
  defaultBrowser: () => call<DefaultBrowser>("default_browser"),
  openDefaultBrowserSettings: () => call<void>("open_default_browser_settings"),

  openExternal: (url: string) =>
    isTauri ? openUrl(url) : Promise.resolve(void window.open(url, "_blank", "noopener")),

  onMailUpdated: (cb: (reports: SyncReport[]) => void): Promise<() => void> =>
    isTauri ? listen<SyncReport[]>("mail-updated", (e) => cb(e.payload)) : Promise.resolve(() => {}),

  telegram: {
    status: () => call<TgStatus>("telegram_status"),
    setKeys: (apiId: string, apiHash: string) => call<TgStatus>("telegram_set_keys", { apiId, apiHash }),
    sendCode: (phone: string) => call<TgStatus>("telegram_send_code", { phone }),
    signIn: (code: string) => call<TgStatus>("telegram_sign_in", { code }),
    checkPassword: (password: string) => call<TgStatus>("telegram_check_password", { password }),
    restartLogin: () => call<TgStatus>("telegram_restart_login"),
    reconnect: () => call<TgStatus>("telegram_reconnect"),
    signOut: () => call<TgStatus>("telegram_sign_out"),
    chats: () => call<TgChatList>("telegram_chats"),
    /** Oldest first: the latest page, or the page before message `before`. */
    messages: (chatId: string, before?: number, limit?: number, topic?: number) =>
      call<TgMessage[]>("telegram_messages", { chatId, before: before ?? null, limit: limit ?? null, topic: topic ?? null }),
    /** A group with topics: its topics, pinned first, then by latest message. */
    topics: (chatId: string) => call<TgTopic[]>("telegram_topics", { chatId }),
    send: (chatId: string, text: string, replyTo?: number, mentions?: TgMention[], formats?: TgFormat[], topic?: number) =>
      call<TgMessage>("telegram_send", { chatId, text, replyTo: replyTo ?? null, mentions: mentions?.length ? mentions : null, formats: formats?.length ? formats : null, topic: topic ?? null }),
    /** The people you could tag in a group: the most recently active, or (in a big group) those matching `query`. */
    members: (chatId: string, query?: string) => call<TgMembers>("telegram_members", { chatId, query: query ?? null }),
    /** Marks a chat read; in a group with topics, `topic` marks that topic read up to message `upTo`. */
    markRead: (chatId: string, topic?: number, upTo?: number) => call<void>("telegram_mark_read", { chatId, topic: topic ?? null, upTo: upTo ?? null }),
    /** Shows you online to others (and gets their online status pushed) while Relay is focused. */
    setOnline: (online: boolean) => call<void>("telegram_set_online", { online }),
    /** Sets your reactions on a message (an empty list takes yours off). */
    react: (chatId: string, messageId: number, emojis: string[]) => call<void>("telegram_react", { chatId, messageId, emojis }),
    /** Who reacted to a message in a group, newest first (up to 100). */
    reactors: (chatId: string, messageId: number) => call<TgReactor[]>("telegram_reactors", { chatId, messageId }),
    /** Forwards messages to another chat; resolves to the new messages there, oldest first. */
    forward: (fromChatId: string, toChatId: string, ids: number[]) => call<TgMessage[]>("telegram_forward", { fromChatId, toChatId, ids }),
    /** Changes the text (or caption) of one of your messages; resolves to the message as it now is. */
    edit: (chatId: string, messageId: number, text: string, formats?: TgFormat[]) =>
      call<TgMessage>("telegram_edit", { chatId, messageId, text, formats: formats?.length ? formats : null }),
    /** Deletes messages; `revoke` also deletes them for the other person (one-to-one chats). */
    deleteMessages: (chatId: string, ids: number[], revoke: boolean) => call<void>("telegram_delete_messages", { chatId, ids, revoke }),
    /** Moves a chat into Telegram's archive, or back out of it. */
    archive: (chatId: string, archived: boolean) => call<void>("telegram_archive", { chatId, archived }),
    /** Deletes a chat. `revoke` also deletes it for the other person (one-to-one chats only). */
    deleteChat: (chatId: string, revoke: boolean) => call<void>("telegram_delete_chat", { chatId, revoke }),
    /** A chat's small profile picture; empty when it has none. */
    chatPhoto: (chatId: string) => call<ArrayBuffer>("telegram_chat_photo", { chatId }),
    photo: (chatId: string, messageId: number) => call<ArrayBuffer>("telegram_photo", { chatId, messageId }),
    /** A sticker or GIF's file. */
    sticker: (chatId: string, messageId: number) => call<ArrayBuffer>("telegram_sticker", { chatId, messageId }),
    /** A video's preview picture. */
    thumb: (chatId: string, messageId: number) => call<ArrayBuffer>("telegram_thumb", { chatId, messageId }),
    /** A URL the player can stream a message's photo, video or voice message from (downloaded once, then cached). */
    mediaUrl: async (chatId: string, messageId: number): Promise<string> => {
      const path = await call<string>("telegram_media_file", { chatId, messageId });
      return isTauri ? convertFileSrc(path) : path;
    },
    /** Sends a file from this PC (pictures as photos), with an optional caption. */
    sendFile: (chatId: string, path: string, caption: string, replyTo?: number, formats?: TgFormat[], topic?: number) =>
      call<TgMessage>("telegram_send_file", { chatId, path, caption, replyTo: replyTo ?? null, formats: formats?.length ? formats : null, topic: topic ?? null }),
    /** Sends a voice message recorded in the app: Opus audio, its length in seconds, and 100 levels (0–31). */
    sendVoice: (chatId: string, bytes: Uint8Array, duration: number, waveform: number[], replyTo?: number, topic?: number) =>
      call<TgMessage>("telegram_send_voice", { chatId, bytes: Array.from(bytes), duration, waveform, replyTo: replyTo ?? null, topic: topic ?? null }),
    /** Files chosen in Windows' file picker to send; empty if cancelled. */
    pickFiles: async (): Promise<string[]> => {
      if (!isTauri) return ["C:\\Users\\you\\Documents\\Demo-day-schedule.pdf", "C:\\Users\\you\\Pictures\\Team photo.jpg"];
      const picked = await openDialog({ multiple: true, title: "Attach files" });
      return Array.isArray(picked) ? picked : picked ? [picked] : [];
    },
    /**
     * Turns a paste into files to attach. Files copied in Explorer keep their own paths; pictures
     * (a screenshot, "Copy image") are saved to a temp file first.
     */
    pastedFiles: async (blobs: File[]): Promise<string[]> => {
      if (!isTauri) return blobs.map((b) => `C:\\Users\\you\\Pictures\\${b.name || "Pasted image.png"}`);
      const copied = await invoke<string[]>("clipboard_file_paths");
      if (copied.length) return copied;
      return Promise.all(
        blobs.map(async (b) => {
          const ext = b.type.split("/")[1]?.replace("jpeg", "jpg").replace(/\+.*/, "") || "png";
          // The browser calls every pasted picture "image.png".
          const name = !b.name || /^image\.\w+$/i.test(b.name) ? `Pasted image ${pastedStamp()}.${ext}` : b.name;
          return invoke<string>("stage_pasted_file", new Uint8Array(await b.arrayBuffer()), { headers: { "x-name": encodeURIComponent(name) } });
        }),
      );
    },
    /** Your recent stickers, then each installed set. */
    stickerSets: () => call<TgStickerSet[]>("telegram_sticker_sets"),
    /** A sticker's file from the picker. */
    stickerFile: (id: string) => call<ArrayBuffer>("telegram_sticker_file", { id }),
    sendSticker: (chatId: string, id: string, replyTo?: number, topic?: number) =>
      call<TgMessage>("telegram_send_sticker", { chatId, id, replyTo: replyTo ?? null, topic: topic ?? null }),
    /** Saves a message's media to Downloads and shows it in File Explorer; the saved path. */
    saveMedia: (chatId: string, messageId: number) => call<string>("telegram_save_media", { chatId, messageId }),
    onProgress: (cb: (p: TgProgress) => void): Promise<() => void> =>
      isTauri ? listen<TgProgress>("telegram-download-progress", (e) => cb(e.payload)) : Promise.resolve(() => {}),
    onUpdated: (cb: (e: TgEvent) => void): Promise<() => void> =>
      preview ? mocks().then((m) => m.mockTelegramEvents(cb)) : listen<TgEvent>("telegram-updated", (e) => cb(e.payload)),
  },
  /** The Code page: Claude Code sessions run by the CLI installed on this PC. */
  agent: {
    cliStatus: (cli: AgentCli) => call<AgentCliStatus>("agent_cli_status", { cli }),
    /** The newest published version. */
    cliLatest: (cli: AgentCli) => call<string>("agent_cli_latest", { cli }),
    /** Runs the CLI's own `update` and returns its status afterwards. */
    cliUpdate: (cli: AgentCli) => call<AgentCliStatus>("agent_cli_update", { cli }),
    projects: () => call<AgentProject[]>("agent_projects"),
    addProject: (path: string) => call<AgentProject>("agent_add_project", { path }),
    /** Removes it from Relay; the folder is untouched. */
    removeProject: (id: string) => call<void>("agent_remove_project", { id }),
    sessions: () => call<AgentSession[]>("agent_sessions"),
    newSession: (projectId: string, mode: AgentMode, plan: boolean, provider?: AgentProvider) =>
      call<AgentSession>("agent_new_session", { projectId, mode, plan, provider }),
    setProvider: (sessionId: string, provider: AgentProvider) => call<AgentSession>("agent_set_provider", { sessionId, provider }),
    claudeModels: () => call<CodexModel[]>("agent_claude_models"),
    codexModels: () => call<CodexModel[]>("agent_codex_models"),
    geminiModels: () => call<CodexModel[]>("agent_gemini_models"),
    connections: () => call<AgentConnection[]>("agent_connections"),
    /** How full a session's context window is; read now for one that isn't running (the session event follows). */
    context: (sessionId: string, force = false) => call<ContextUsage | null>("agent_session_context", { sessionId, force }),
    items: (sessionId: string) => call<AgentConversation>("agent_items", { sessionId }),
    /** Which of these are imported chats their own app has deleted. */
    deletedElsewhere: (sessionIds: string[]) => call<string[]>("agent_deleted_elsewhere", { sessionIds }),
    /** You're typing in this session: starts its agent now, so sending doesn't wait for it. */
    warm: (sessionId: string, model: string | null, effort: string | null) => call<void>("agent_warm", { sessionId, model: model || null, effort }),
    /** As `warm`, for a session `newSession` hasn't made yet; it takes over what this started. */
    warmNew: (projectId: string, mode: AgentMode, plan: boolean, provider: AgentProvider, model: string | null, effort: string | null) =>
      call<void>("agent_warm_new", { projectId, mode, plan, provider, model: model || null, effort }),
    /** `model` and `effort` are the composer's picks; null leaves them to Claude Code's defaults. */
    /** `images`: pictures attached to the message, as data URLs. */
    send: (sessionId: string, text: string, model: string | null = null, effort: string | null = null, images: string[] = []) =>
      call<void>("agent_send", { sessionId, text, images: images.length ? images : null, model: model || null, effort }),
    stop: (sessionId: string) => call<void>("agent_stop", { sessionId }),
    answer: (sessionId: string, requestId: string, answer: AgentAnswer) =>
      call<void>("agent_answer", { sessionId, requestId, answer }),
    setMode: (sessionId: string, mode: AgentMode, plan: boolean) =>
      call<AgentSession>("agent_set_mode", { sessionId, mode, plan }),
    /** The Claude app's "Allow bypass permissions mode", read from its config. */
    bypassAllowed: () => call<boolean>("agent_bypass_allowed"),
    /** Turns it on or off in the Claude app's config; what it is afterwards. */
    setBypassAllowed: (on: boolean) => call<boolean>("agent_set_bypass_allowed", { on }),
    rename: (sessionId: string, title: string) => call<void>("agent_rename_session", { sessionId, title }),
    /** Archives a session (hidden from Relay, kept for the Claude app); `forever` deletes its saved conversation too. */
    deleteSession: (sessionId: string, forever = false) => call<void>("agent_delete_session", { sessionId, forever }),
    /**
     * Takes a Claude session back to just before your message `itemId`: `code` puts the files back
     * from Claude Code's checkpoints, `conversation` cuts that message and what came after. Whether
     * the files were put back (a message sent before Relay kept checkpoints has none).
     */
    rewind: (sessionId: string, itemId: string, conversation: boolean, code: boolean) =>
      call<boolean>("agent_rewind", { sessionId, itemId, conversation, code }),
    /** Sessions archived in Relay, most recent first. */
    archivedSessions: () => call<AgentSession[]>("agent_archived_sessions"),
    restoreSession: (sessionId: string) => call<void>("agent_restore_session", { sessionId }),
    /** Chats in the Claude app, Codex and Antigravity that could be imported, newest first. */
    importable: () => call<AgentImportable[]>("agent_importable"),
    importSession: (sessionId: string) => call<AgentSession>("agent_import", { sessionId }),
    /**
     * The project's git changes against its last commit, new files included, as unified diff text.
     * New folders with too many files to list (build output, usually) come apart, as a count.
     * Given a `turn`, what that turn changed instead.
     */
    gitDiff: (cwd: string, turn?: TurnSnapshots) =>
      call<{ branch: string | null; diff: string; folders: { path: string; files: number }[] }>("agent_git_diff", { cwd, turn }),
    /** A file of the project's repository as it is on disk, or as a turn's snapshot (`tree`) has it; `path` as git names it. */
    readFile: (cwd: string, path: string, tree?: string) => call<string>("agent_read_file", { cwd, path, tree }),
    /** Opens `path` in File Explorer if it's a folder (true); false for a file, which the changes panel shows. */
    openFolder: (cwd: string, path: string) => call<boolean>("agent_open_folder", { cwd, path }),
    /** Session changes, new or changed items, streamed text, and saved conversations changing. */
    onEvent: (cb: (e: AgentEvent) => void): Promise<() => void> => {
      if (preview) return mocks().then((m) => m.mockAgentEvents(cb));
      const subs = [
        listen<AgentSession>("agent-session", (e) => cb({ type: "session", session: e.payload })),
        listen<{ sessionId: string; item: AgentItem }>("agent-item", (e) => cb({ type: "item", ...e.payload })),
        listen<{ sessionId: string; itemId: string; text: string }>("agent-delta", (e) => cb({ type: "delta", ...e.payload })),
        listen<{ sessionId: string; items: AgentItem[] }>("agent-items", (e) => cb({ type: "items", ...e.payload })),
        listen<{ sessionId: string }>("agent-transcript", (e) => cb({ type: "transcript", ...e.payload })),
        listen<{ sessionId: string; text: string }>("agent-suggestion", (e) => cb({ type: "suggestion", ...e.payload })),
      ];
      return Promise.all(subs).then((offs) => () => offs.forEach((off) => off()));
    },
  },
};

export type AgentEvent =
  | { type: "session"; session: AgentSession }
  | { type: "item"; sessionId: string; item: AgentItem }
  | { type: "delta"; sessionId: string; itemId: string; text: string }
  /** A conversation in full, replacing what was loaded (Claude's process ended in Relay). */
  | { type: "items"; sessionId: string; items: AgentItem[] }
  /** A saved conversation changed outside Relay (the Claude app or the CLI), or appeared or went. */
  | { type: "transcript"; sessionId: string }
  /** A guess at your next message after a turn: Claude's prompt suggestion, or Codex's. */
  | { type: "suggestion"; sessionId: string; text: string };

/** "2026-11-15 14.32.10", for naming a pasted picture. */
function pastedStamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
}

export function errorText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return JSON.stringify(e);
}
