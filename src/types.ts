// Mirrors the Rust models in src-tauri/src/models.rs.


export type Folder = "inbox" | "archive" | "trash" | "spam";

export interface Address {
  name: string;
  email: string;
}

export interface Account {
  id: string;
  email: string;
  displayName: string;
  label: string;
  color: string;
  unreadCount: number;
  lastSync: number | null;
  lastError: string | null;
  /** Whether lastError is an expired or revoked sign-in, which only signing in again fixes. */
  signedOut: boolean;
  /** Google accounts: whether the sign-in includes the Calendar scopes. */
  calendarAccess: boolean;
  /** When the calendars last synced without error (ms). */
  calendarSync: number | null;
  calendarError: string | null;
}

export interface MessageSummary {
  id: string;
  accountId: string;
  remoteId: string;
  threadId: string | null;
  from: Address;
  to: Address[];
  cc: Address[];
  replyTo: Address[];
  subject: string;
  snippet: string;
  date: number;
  isRead: boolean;
  isStarred: boolean;
  hasAttachments: boolean;
  messageIdHdr: string | null;
  referencesHdr: string | null;
  folder: Folder;
}

export interface Attachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
}

export interface MessageDetail extends MessageSummary {
  bodyHtml: string | null;
  bodyText: string | null;
  attachments: Attachment[];
}

export interface Config {
  googleClientId: string;
  googleClientSecret: string;
  syncIntervalSecs: number;
  /** Rebound keyboard shortcuts: action id -> key ("" = unassigned). */
  shortcuts: Record<string, string>;
  /** Saved on its own with `saveTasksConfig`; `saveConfig` leaves it unchanged. */
  tasks: TasksConfig;
  bookmarks: import("./bookmarks/types").BookmarksConfig;
  /** The name Home greets you by ("" = the first account's name). Saved with `saveDisplayName`. */
  displayName: string;
  /** Saved on its own with `saveCalendarConfig`. */
  calendar: CalendarConfig;
  /** Saved on its own with `api.history.saveConfig`. */
  history: HistoryConfig;
}

/** A link opened in another app while Relay is the default browser. */
export type WebLink = { kind: "open"; url: string } | { kind: "invalid" };

export interface DefaultBrowser {
  /** `unregistered`: Windows doesn't list Relay as a browser. */
  status: "relay" | "other" | "unregistered";
  /** The browser that opens web links now, when it isn't Relay and Windows can name it. `icon` is an image URL. */
  current: { name: string; icon: string | null } | null;
}

/** Settings > Browser > History. */
export interface HistoryConfig {
  /** Remember the pages you visit. */
  remember: boolean;
  /** Forget visits older than this many days (0 = keep them forever). */
  keepDays: number;
  /** Suggest visited pages while typing in the address bar. */
  suggest: boolean;
  /** Complete a site's address inside the bar as you type. */
  autofill: boolean;
}

/** One row of the History panel: a page and when it was last visited on one day. */
export interface HistoryVisit extends HistorySuggestion {
  /** Milliseconds since 1970. */
  at: number;
  /** How often, in the time listed (on that day, when the list goes by day). */
  visits: number;
}

/** What the History panel lists: visits from `sinceMs` on, and in what order. Only `date` repeats a page for each day. */
export interface HistoryFilter {
  sinceMs: number | null;
  sort: "date" | "site" | "visits" | "lastVisited";
}

/** A visited page offered while typing in the command bar. */
export interface HistorySuggestion {
  url: string;
  title: string;
  host: string;
  /** The site's icon, a PNG data URI. */
  icon: string | null;
}

/** Calendar ids are Relay's: "{account id}:{Google calendar id}". */
export interface CalendarConfig {
  /** Calendars hidden from the Calendar page and Home. */
  hidden: string[];
  /** Colors picked in Relay ("#rrggbb"), overriding Google's. */
  colors: Record<string, string>;
  /** Where new events go ("" = the first account's primary calendar). */
  defaultCalendar: string;
}

export interface TasksConfig {
  /** The Obsidian vault with the task notes ("" = not set up). */
  vaultPath: string;
  /** What's behind Home: the banner picture, or the drawn planet (home/planet.ts). */
  homeBackground: "image" | "planet";
  /** The planet slowly turns. */
  planetTurns: boolean;
  /** The planet's stars twinkle, with a shooting star now and then. */
  planetStars: boolean;
  /** The planet's sun crosses the page with the time of day. */
  planetClock: boolean;
  /** The Home banner: Relay's own copy of the picture ("" = none). Not synced. */
  bannerImage: string;
  /** Vertical focus of the banner picture: 0 shows its top, 100 its bottom. */
  bannerPosition: number;
  bannerDots: boolean;
  /** How tall the Home banner is. */
  bannerHeight: "s" | "m" | "l";
}

/** A note read from the vault, with a stamp of the file so a later write can detect changes. */
export interface NoteFile {
  /** Vault-relative path. */
  path: string;
  content: string;
  /** "" when the file doesn't exist yet. */
  stamp: string;
}

export interface TasksSnapshot {
  vaultPath: string;
  /** Tick's data.json, raw. */
  settings: string | null;
  todo: NoteFile | null;
  completed: NoteFile | null;
  /** Why tasks can't be shown, if so. */
  error: string | null;
}

export type NoteKind = "todo" | "completed";

export interface ListQuery {
  accountIds?: string[];
  /** Defaults to "inbox". */
  folder?: Folder;
  unreadOnly?: boolean;
  starredOnly?: boolean;
  search?: string;
  /** Only mail from these sender addresses (the members of a sender group). */
  fromEmails?: string[];
  limit?: number;
  offset?: number;
}

/** Synced mail grouped by sender for the Senders view; mirrors senders.rs. */
export interface SenderGroup {
  /** Lowercase registrable domain, or the full address for free-mail and own-domain senders. */
  key: string;
  /** The domain, or a single address's display name. */
  name: string;
  /** True when the group is a whole domain rather than one address. */
  isDomain: boolean;
  count: number;
  unreadCount: number;
  latestSubject: string;
  latestDate: number;
  /** Every distinct address in the group, most recent sender first. */
  addresses: string[];
}

export type ComposeMode = "new" | "reply" | "replyAll" | "forward";

export interface OutgoingMessage {
  accountId: string;
  to: string;
  cc: string;
  subject: string;
  body: string;
  mode: ComposeMode;
  replyToId?: string;
  /** Paths of files to attach. */
  attachments?: string[];
}

/** A file picked to attach. */
export interface FileInfo {
  path: string;
  name: string;
  size: number;
}

/** A message being written, saved on this PC only. */
export interface SavedDraft {
  /** Empty for a draft not saved yet. */
  id: string;
  accountId: string;
  mode: ComposeMode;
  to: string;
  cc: string;
  subject: string;
  body: string;
  replyToId?: string;
  attachments: string[];
  /** Last saved (ms). */
  updatedAt: number;
}

export interface SyncReport {
  accountId: string;
  newMessages: number;
  /** The cache changed, so the lists shown need reading again. */
  changed: boolean;
  error: string | null;
}

/**
 * Fills for a calendar's events, each with a title color (4.5:1 contrast or more) and a lighter
 * one for times and places (3:1 or more). Worked out in Rust (colors.rs).
 */
export interface EventColors {
  base: string;
  text: string;
  muted: string;
  darkBg: string;
  darkText: string;
  darkMuted: string;
}

export interface CalendarInfo {
  id: string;
  accountId: string;
  accountEmail: string;
  name: string;
  isPrimary: boolean;
  /** "owner", "writer", "reader" or "freeBusyReader". */
  accessRole: string;
  /** New events can go here. */
  canWrite: boolean;
  hidden: boolean;
  isDefault: boolean;
  googleColor: string;
  customColor: string | null;
  colors: EventColors;
  lastError: string | null;
  /** Subscribed by URL (an .ics feed): read-only and tied to no account (`accountId` is ""). */
  isFeed: boolean;
  /** Feeds: when they last refreshed without error (ms). Google calendars keep this on the account. */
  lastSync: number | null;
}

export type RsvpResponse = "needsAction" | "accepted" | "tentative" | "declined";

export interface Attendee {
  email: string;
  name: string;
  response: RsvpResponse;
  optional: boolean;
  organizer: boolean;
  isYou: boolean;
}

export interface CalendarEvent {
  id: string;
  calendarId: string;
  accountId: string;
  remoteId: string;
  recurringEventId: string | null;
  icalUid: string;
  title: string;
  location: string;
  description: string;
  /** ms. For all-day events use startDate/endDate. */
  start: number;
  end: number;
  allDay: boolean;
  /** All-day events: "2026-11-10"; endDate is the day after the last day. */
  startDate: string | null;
  endDate: string | null;
  status: string;
  /** Your reply to an invitation; null when it isn't an invitation to you. */
  myResponse: RsvpResponse | null;
  organizer: Address | null;
  attendees: Attendee[];
  htmlLink: string;
  meetLink: string | null;
  canEdit: boolean;
}

/** When an event happens: timed events use start/end (ms); all-day ones the dates, endDate being the day after the last. */
export interface EventTimes {
  allDay: boolean;
  start: number;
  end: number;
  startDate: string | null;
  endDate: string | null;
}

export interface NewEvent {
  calendarId: string;
  title: string;
  location: string;
  times: EventTimes;
  /** Guests' email addresses. */
  attendees: string[];
  /** How it repeats: one "RRULE:…" line; left out or null for a one-off event. */
  recurrence?: string | null;
}

/** A repeating event's series, as Google stores it. */
export interface SeriesInfo {
  /** Google's recurrence lines ("RRULE:…", "EXDATE:…"). */
  rules: string[];
  /** The series' first day ("2026-10-28"). */
  startDate: string;
}

/** Fields to change; anything left out stays as it is. */
export interface EventChanges {
  title?: string;
  location?: string;
  times?: EventTimes;
  /** The whole guest list wanted (people already invited keep their replies). */
  attendees?: string[];
  /** Another calendar of the same account. */
  calendarId?: string;
  /** A new repeat rule ("RRULE:…"), or "" to stop repeating. Always changes the whole series. */
  repeat?: string;
}

/** For one occurrence of a repeating event: just it, or the whole series. */
export type EditScope = "this" | "all";

/** A suggested place for an event's location (from OpenStreetMap, via Photon). */
export interface Place {
  name: string;
  detail: string;
  /** What goes in the location: the name and the address together. */
  label: string;
  lat: number;
  lon: number;
}
