import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { useTasksState } from "@/tasks/store";
import { useVirtualizer } from "@tanstack/react-virtual";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import { toastError } from "@/lib/toast-error";
import {
  IconArchive,
  IconArrowBackUp,
  IconArrowLeft,
  IconArrowBackUpDouble,
  IconArrowForwardUp,
  IconCopy,
  IconEye,
  IconFolder,
  IconSquareCheck,
  IconEdit,
  IconInbox,
  IconMail,
  IconMailOpened,
  IconPaperclip,
  IconRefresh,
  IconStar,
  IconTrash,
  IconX,
} from "@tabler/icons-react";
import { cn } from "@/lib/utils";
import { glide, quick, smooth } from "@/lib/motion";
import { IconSwap } from "@/components/icon-swap";
import { PageTitle } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { GradientButton } from "@/components/ui/gradient-button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { FilingCabinetArt } from "@/components/iso/filing-cabinet-art";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { SidebarCount } from "@/components/ui/sidebar";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AccountChip } from "@/components/account-chip";
import { ShortcutKbd, ShortcutText } from "@/components/shortcut-kbd";
import { SelectionSlot } from "@/components/selection-slot";
import { SELECTION_BAR_ROOM, SelectionBar, SelectionBarAction, SelectionBarSeparator } from "@/components/selection-bar";
import { SenderRows, type SendersProps } from "@/components/sender-list";
import type { ShortcutId } from "@/shortcuts";
import type { Account, ComposeMode, Folder, MessageSummary, SenderGroup } from "@/types";
import { listDate, senderName } from "@/format";
import { FOLDERS, folderLabel } from "@/folders";
import { PageHeader } from "@/components/page-header";
import { listCard, listCardSelected } from "@/components/list-card";
import { Tip } from "@/components/tip";

export type Filter = "all" | "unread" | "starred";

/** The list that is showing: its key, empty until the first one loads, and what it was asked for. */
export interface Listed {
  key: string;
  folder: Folder;
  filter: Filter;
  search: string;
}

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "unread", label: "Unread" },
  { id: "starred", label: "Starred" },
];

interface Props {
  title: string;
  /** Shown as a chip after the title when viewing one account's folder. */
  account?: Account;
  folder: Folder;
  /** Its key changes whenever a different list is shown, so it can fade in as a whole. */
  listed: Listed;
  isDemo: boolean;
  syncing: boolean;
  onSync: () => void;
  onCompose: () => void;
  /** Empties the sidebar search (the empty "No results" state offers it). */
  onClearSearch?: () => void;
  filter: Filter;
  onFilter: (f: Filter) => void;
  messages: MessageSummary[];
  accounts: Account[];
  accountsLoaded: boolean;
  accountById: Map<string, Account>;
  selectedId: string | null;
  checked: Set<string>;
  showAccount: boolean;
  canLoadMore: boolean;
  /** How many emails the list holds in all (loaded or not); hidden while unknown. */
  count?: number;
  onOpen: (m: MessageSummary) => void;
  onMove: (m: MessageSummary, to: Folder) => void;
  /** `range` extends the selection from the last checked row (Shift-click). */
  onToggleCheck: (m: MessageSummary, range: boolean) => void;
  onCheckAll: (on: boolean) => void;
  onBulkMove: (to: Folder) => void;
  onBulkRead: (read: boolean) => void;
  onReplyTo: (m: MessageSummary, mode: ComposeMode) => void;
  onToggleRead: (m: MessageSummary) => void;
  onToggleStar: (m: MessageSummary) => void;
  onLoadMore: () => void;
  onAddAccount: () => void;
  /** The inbox's Messages | Senders toggle and sender groups; absent outside the inbox. */
  senders?: SendersProps;
}

const CLEANUP_FOLDERS = [
  { id: "inbox", label: "Inbox" },
  { id: "archive", label: "Archived" },
] as const;

/** Clean up's account picker: one account, or all of them at once. */
function AccountPicker({ s, accounts }: { s: SendersProps; accounts: Account[] }) {
  if (accounts.length < 2) return null;
  return (
    <Select value={s.accountId ?? "*"} onValueChange={(v) => s.onAccount(v === "*" ? null : v)}>
      <SelectTrigger size="sm" className="min-w-0 max-w-60" aria-label="Account to clean up">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="*">All accounts</SelectItem>
        {accounts.map((a) => (
          <SelectItem key={a.id} value={a.id}>
            {a.email}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Tabs with a pill that slides to the active one (stock Tabs, the pill drawn on top). */
export function PillTabs<T extends string>(props: {
  id: string;
  value: T;
  /** `count` (unread, say) follows the label in the sidebar's count badge; 0 shows nothing. */
  items: readonly { id: T; label: string; count?: number }[];
  onChange: (v: T) => void;
  /** Extra classes for each trigger (e.g. tighter padding). */
  triggerClass?: string;
}) {
  return (
    <Tabs value={props.value} onValueChange={(v) => props.onChange(v as T)}>
      <LayoutGroup id={props.id}>
        {/* Tabs that carry counts stand apart, so a badge doesn't crowd the next tab. */}
        <TabsList className={cn("group-data-vertical/tabs:h-9.5 group-data-vertical/tabs:flex-row", props.items.some((f) => f.count !== undefined) && "gap-1")}>
          {props.items.map((f) => (
            <TabsTrigger
              key={f.id}
              value={f.id}
              // The active background is drawn by the sliding pill below instead.
              className={cn("group-data-vertical/tabs:w-auto group-data-vertical/tabs:justify-center data-active:bg-transparent data-active:shadow-none dark:data-active:border-transparent dark:data-active:bg-transparent",
                // The badge sits as close to the end as to the top and bottom, and the padding it takes
                // over leaves the tab as wide as with a bare number.
                !!f.count && "pr-1 pl-2.5",
                props.triggerClass)}
            >
              {props.value === f.id && (
                <motion.span
                  data-pill-tab=""
                  layoutId="pill"
                  transition={glide}
                  className="absolute inset-0 rounded-[inherit] corner-smooth bg-background smooth-shadow-ring-xs dark:bg-input/40"
                />
              )}
              {/* The selected label is semibold; a hidden semibold copy holds every tab at that
                  width so switching tabs doesn't nudge the others. */}
              <span
                data-label={f.label}
                className="relative inline-flex flex-col after:invisible after:h-0 after:overflow-hidden after:font-semibold after:content-[attr(data-label)]"
              >
                {f.label}
              </span>
              {!!f.count && <SidebarCount className="relative">{f.count}</SidebarCount>}
            </TabsTrigger>
          ))}
        </TabsList>
      </LayoutGroup>
    </Tabs>
  );
}

/** Moves offered for a message, given the folder it's in (never its own folder). */
function movesFrom(folder: Folder): { to: Folder; label: string; icon: ReactNode; shortcut: ShortcutId }[] {
  return [
    folder !== "inbox" && { to: "inbox" as const, label: "Move to Inbox", icon: <IconInbox />, shortcut: "moveInbox" as const },
    folder !== "archive" && { to: "archive" as const, label: "Archive", icon: <IconArchive />, shortcut: "archive" as const },
    folder !== "trash" && { to: "trash" as const, label: "Delete", icon: <IconTrash />, shortcut: "delete" as const },
  ].filter((x) => !!x);
}

export function MailList(p: Props) {
  const sd = p.senders && !p.senders.group ? p.senders : undefined; // the sender list is showing
  const gv = p.senders?.group ? { ...p.senders, group: p.senders.group } : undefined; // a group is open
  const mode = sd ? "senders" : gv ? "group" : "messages";
  const nChecked = sd ? sd.checked.size : p.messages.filter((m) => p.checked.has(m.id)).length;
  const total = sd ? sd.groups.length : p.messages.length;
  const allChecked = nChecked > 0 && nChecked === total;
  const selecting = nChecked > 0;
  const checkAll = sd ? sd.onCheckAll : p.onCheckAll;
  const bulkMove = sd ? sd.onBulkMove : p.onBulkMove;

  // The header names the list that is showing, so the title, count and account change in one
  // step when the new list arrives. Switching them as soon as the folder was clicked (before
  // its count was known) slid the account chip left, then back right once the count came in.
  const shownHead = useRef<{ title: string; account: Account | undefined; count: number | undefined } | null>(null);
  if (p.count !== undefined) shownHead.current = { title: p.title, account: p.account, count: p.count };
  // Clean up has no count: its header follows the view directly. Before the first list has
  // loaded, the row keeps its place but stays hidden, so the count doesn't push it over.
  const head = p.senders ? { title: p.title, account: p.account, count: undefined } : shownHead.current;
  const headPending = !head;
  const shown = head ?? { title: p.title, account: p.account, count: undefined };

  // The activity grid's green from Home, for the Unread chip.
  const heat = useTasksState().settings.heatmapColor || "var(--primary)";

  return (
    <div className="relative flex h-full flex-col" style={{ "--heat": heat } as React.CSSProperties}>
      <PageHeader etched className="gap-0">
        {gv ? (
          <GroupTitle s={gv} />
        ) : (
          <>
        {/* Select All lives in the selection bar, so the title never moves. */}
        <div className="relative flex h-full min-w-0 flex-1 items-center">
              <div className={cn("flex min-w-0 items-center gap-2.5", headPending && "invisible")}>
                {/* Folder names are short; when the header is tight the account chip truncates instead. */}
                <PageTitle className="flex-none shrink-0">{shown.title}</PageTitle>
                {/* The folder's size, beside its name: same size, lighter, so it reads as a figure
                    about the title rather than a second title. Follows the filter and search;
                    an empty list says so itself. */}
                {!!shown.count && (
                  <span
                    className="-ml-1 shrink-0 text-lg font-medium text-muted-foreground"
                    aria-label={`${shown.count.toLocaleString()} ${shown.count === 1 ? "email" : "emails"}`}
                  >
                    {shown.count.toLocaleString()}
                  </span>
                )}
                {shown.account && <AccountChip account={shown.account} className="min-w-0" />}
                {p.senders && <AccountPicker s={p.senders} accounts={p.accounts} />}
                {/* Beside what it refreshes; muted grey like the window controls. */}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button variant="ghost" size="icon-sm" className="shrink-0 text-muted-foreground" onClick={p.onSync} disabled={p.syncing}>
                      <IconSwap>{p.syncing ? <Spinner /> : <IconRefresh />}</IconSwap>
                      <span className="sr-only">Check for new mail</span>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>
                    Check for new mail <ShortcutKbd id="sync" />
                  </TooltipContent>
                </Tooltip>
                {p.isDemo && <Badge variant="outline">Sample data</Badge>}
              </div>
        </div>
          </>
        )}
        <div className="ml-3 flex shrink-0 items-center gap-2">
          {/* Clean up swaps the filter for Inbox | Archived. Hidden inside a group (it belongs
              to the sender list). */}
          {p.senders ? (
            !gv &&<PillTabs id="cleanup-folder" value={p.senders.folder} items={CLEANUP_FOLDERS} onChange={p.senders.onFolder} />
          ) : (
            <PillTabs id="mail-filter" value={p.filter} items={FILTERS} onChange={p.onFilter} />
          )}
          <Tip shortcut="compose" align="end">
            <GradientButton size="sm" onClick={p.onCompose}>
              <IconEdit />
              Compose
            </GradientButton>
          </Tip>
        </div>
      </PageHeader>

      <motion.div
        // From one empty list to another the picture stays put and only its words change.
        key={p.listed.key && !gv && total === 0 ? "empty" : `${p.listed.key}|${mode}`}
        className="flex min-h-0 flex-1 flex-col"
        // Only fades: moving it too restyles every row on every frame.
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={smooth}
      >
        {gv ? (
          <>
            <GroupToolbar s={gv} p={p} nChecked={nChecked} />
            {!gv.ready ? (
              <div className="flex flex-1 items-center justify-center">
                <Spinner />
              </div>
            ) : p.messages.length === 0 ? (
              <ListEmpty {...p} />
            ) : (
              <MessageRows {...p} selecting groupMode />
            )}
          </>
        ) : total === 0 ? (
          <ListEmpty {...p} />
        ) : sd ? (
          <SenderRows s={sd} />
        ) : (
          <MessageRows {...p} selecting={selecting} />
        )}
      </motion.div>

      {/* An open group is always in selection mode, so its bar stays up (Keep Latest works with
          nothing ticked); elsewhere it comes up with the first tick. */}
      <SelectionBar
        open={gv ? gv.ready && p.messages.length > 0 : selecting}
        label={gv ? `${nChecked} of ${p.messages.length} selected` : `${nChecked} ${sd ? (nChecked === 1 ? "sender " : "senders ") : ""}selected`}
        onClear={gv ? undefined : () => checkAll(false)}
      >
        {/* Beside the count it changes; the same in the inbox, the sender list and a group. */}
        <SelectionBarAction
          label={allChecked ? "Clear Selection" : "Select All"}
          text={allChecked ? "Clear" : "Select All"}
          shortcut={allChecked ? undefined : "selectAll"}
          onClick={() => checkAll(!allChecked)}
        />
        <SelectionBarSeparator />
        {movesFrom(p.folder).map((a) => (
          <SelectionBarAction
            key={a.to}
            label={a.label}
            icon={a.icon}
            destructive={a.to === "trash"}
            disabled={nChecked === 0}
            shortcut={sd ? undefined : a.shortcut}
            onClick={() => bulkMove(a.to)}
          />
        ))}
        {mode === "messages" && (
          <>
            <SelectionBarSeparator />
            <SelectionBarAction label="Mark as Read" icon={<IconMailOpened />} onClick={() => p.onBulkRead(true)} />
            <SelectionBarAction label="Mark as Unread" icon={<IconMail />} onClick={() => p.onBulkRead(false)} />
          </>
        )}
        {gv && (
          <>
            <SelectionBarSeparator />
            <SelectionBarAction
              label="Keep Latest"
              text="Keep Latest"
              hint="Tick everything except the newest message"
              disabled={p.messages.length < 2}
              onClick={gv.onKeepLatest}
            />
          </>
        )}
      </SelectionBar>
    </div>
  );
}

/** A typical row's height (with its 8px gap) before it has been measured. */
const ROW_ESTIMATE = 112;
/** Fetch the next page once the user is this many rows from the end. */
const LOAD_AHEAD = 20;

/**
 * Only the rows in view (plus a few either side) exist; the rest are empty space, so a folder
 * shows just as fast with 20 emails as with 2,000. Rows sit at measured offsets and slide to
 * their new place when mail arrives or leaves; a row scrolled out of view just goes, while one
 * that left the list fades out.
 */
function MessageRows(p: Props & { selecting: boolean; groupMode?: boolean }) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const { messages } = p;
  const virtualizer = useVirtualizer({
    count: messages.length,
    getScrollElement: () => viewportRef.current,
    estimateSize: () => ROW_ESTIMATE,
    getItemKey: (i) => messages[i]!.id,
    overscan: 6,
    paddingStart: 12,
    // While the selection bar floats over the bottom, the last row can still scroll clear of it.
    paddingEnd: p.selecting ? SELECTION_BAR_ROOM : 4,
  });
  const items = virtualizer.getVirtualItems();

  // Which mail this list has already shown, to tell new mail (fades in) from rows that are
  // only scrolling into view, and to slide rows only while the list itself is changing.
  const ids = useMemo(() => new Set(messages.map((m) => m.id)), [messages]);
  const seen = useRef<Set<string> | null>(null);
  const slideUntil = useRef(0);
  const prev = seen.current;
  if (prev && (prev.size !== ids.size || messages.some((m) => !prev.has(m.id)))) {
    slideUntil.current = performance.now() + 500;
  }
  const sliding = performance.now() < slideUntil.current;
  useEffect(() => {
    seen.current = ids;
  }, [ids]);

  // Keep the highlighted row in view during keyboard navigation.
  useEffect(() => {
    const i = p.selectedId ? messages.findIndex((m) => m.id === p.selectedId) : -1;
    if (i >= 0) virtualizer.scrollToIndex(i, { align: "auto" });
    // Only when the highlight moves, not whenever the list refreshes.
  }, [p.selectedId]);

  // Scrolling near the end asks for the next page.
  const last = items.at(-1)?.index ?? -1;
  const { canLoadMore, onLoadMore } = p;
  useEffect(() => {
    if (canLoadMore && last >= messages.length - LOAD_AHEAD) onLoadMore();
  }, [canLoadMore, onLoadMore, last, messages.length]);

  return (
    <ScrollArea className="min-h-0 flex-1" viewportRef={viewportRef} hideScrollbar>
      <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
        {/* custom: the mail still in the list, so only rows that left it play their exit. */}
        <AnimatePresence initial={false} custom={ids}>
          {items.map((vi) => {
            const m = messages[vi.index]!;
            return (
              <motion.div
                key={m.id}
                data-index={vi.index}
                ref={virtualizer.measureElement}
                className="absolute top-0 left-0 w-full px-4 pb-2"
                initial={prev && !prev.has(m.id) ? { opacity: 0, y: vi.start } : false}
                animate={{ opacity: 1, y: vi.start }}
                exit="gone"
                variants={{
                  gone: (live: Set<string>) =>
                    live.has(m.id) ? { opacity: 1, transition: { duration: 0 } } : { opacity: 0, transition: quick },
                }}
                transition={{ y: sliding ? smooth : { duration: 0 }, opacity: smooth }}
              >
                <MessageRow {...p} m={m} />
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </ScrollArea>
  );
}

function MessageRow({ m, ...p }: Props & { m: MessageSummary; selecting: boolean; groupMode?: boolean }) {
  const account = p.accountById.get(m.accountId);
  const highlighted = m.id === p.selectedId;
  const checked = p.checked.has(m.id);
  const showAccount = p.showAccount && !!account;
  const hasChips = showAccount || m.hasAttachments;
  return (
    <ContextMenu>
    <ContextMenuTrigger asChild>
    <div
      data-id={m.id}
      data-highlighted={highlighted || undefined}
      role="button"
      tabIndex={-1}
      onClick={(e) => {
        // Ctrl-click starts (or adds to) a selection, Shift-click selects a range, and once
        // anything is selected a plain click ticks rows too. Otherwise a click opens the email.
        // (In a sender group the checkboxes always show, so a plain click still opens the email.)
        if (e.shiftKey || e.ctrlKey || e.metaKey || (p.selecting && !p.groupMode)) {
          e.preventDefault();
          p.onToggleCheck(m, e.shiftKey);
        } else {
          p.onOpen(m);
        }
      }}
      className={cn(
        listCard,
        // Hover: a step past --accent, quick and with no movement: this is the list used most, so the
        // hover should never trail the pointer.
        "group/row flex rounded-xl p-3.5 transition-[background-color,border-color] duration-150 hover:bg-[color-mix(in_oklab,var(--accent),var(--foreground)_10%)] data-[state=open]:border-border-strong data-[state=open]:bg-accent/60",
        highlighted && "bg-muted hover:bg-[color-mix(in_oklab,var(--accent),var(--foreground)_10%)]",
        // Selected: the same sky frame and sky-tinted card colour as a selected task card.
        checked && listCardSelected,
      )}
    >
      <SelectionSlot
        show={p.selecting}
        onClick={(e) => {
          e.stopPropagation();
          p.onToggleCheck(m, e.shiftKey);
        }}
      >
        <Checkbox checked={checked} aria-label={`Select message from ${senderName(m.from)}`} tabIndex={-1} />
      </SelectionSlot>

      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex h-6 items-center gap-2">
          <span className="truncate text-title font-semibold">{senderName(m.from)}</span>
          <AnimatePresence initial={false}>
            {!m.isRead && (
              <motion.span
                key="unread"
                className="shrink-0 rounded-md bg-[color-mix(in_srgb,var(--heat)_16%,transparent)] px-2 py-0.5 text-xs font-medium text-[color-mix(in_oklab,var(--heat),var(--foreground)_55%)] dark:text-[color-mix(in_oklab,var(--heat),white_25%)]"
                initial={{ scale: 0.5, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.5, opacity: 0 }}
                transition={quick}
              >
                Unread
              </motion.span>
            )}
          </AnimatePresence>
          <span className="ml-auto shrink-0 text-meta whitespace-nowrap text-muted-foreground">{listDate(m.date)}</span>
        </div>
        <div className={cn("line-clamp-1 text-sm", m.isRead ? "font-normal" : "font-medium")}>
          {m.subject || "(no subject)"}
        </div>
        {m.snippet && <div className="line-clamp-2 text-sm text-muted-foreground">{m.snippet}</div>}
        {hasChips && (
          <div className="flex items-center gap-2 pt-1.5">
            {showAccount && <AccountChip account={account} className="max-w-[70%]" />}
            {m.hasAttachments && (
              <Badge variant="tint">
                <IconPaperclip />
                Attachment
              </Badge>
            )}
          </div>
        )}
      </div>
    </div>
    </ContextMenuTrigger>
    <RowMenu {...p} m={m} />
    </ContextMenu>
  );
}

/** "Move to" submenu listing every folder; the one the mail is already in is disabled. */
function MoveToMenu({ current, onMove }: { current: Folder; onMove: (to: Folder) => void }) {
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>
        <IconFolder />
        Move to
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="min-w-44">
        {FOLDERS.map((f) => (
          <ContextMenuItem key={f.id} disabled={f.id === current} onSelect={() => onMove(f.id)}>
            <f.icon />
            {f.label}
          </ContextMenuItem>
        ))}
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}

/** Right-click menu: actions for one email, or for the whole selection when it's part of one. */
function RowMenu({ m, ...p }: Props & { m: MessageSummary }) {
  // Only a ticked row needs the selection; every row renders this menu, so skip the scan otherwise.
  const selection = p.checked.has(m.id) ? p.messages.filter((x) => p.checked.has(x.id)) : [];
  if (selection.length > 1) {
    return (
      <ContextMenuContent className="min-w-60">
        <ContextMenuLabel>{selection.length} selected</ContextMenuLabel>
        {movesFrom(p.folder).map((a) => (
          <ContextMenuItem key={a.to} variant={a.to === "trash" ? "destructive" : "default"} onSelect={() => p.onBulkMove(a.to)}>
            {a.icon}
            {a.label}
            <ContextMenuShortcut><ShortcutText id={a.shortcut} /></ContextMenuShortcut>
          </ContextMenuItem>
        ))}
        <MoveToMenu current={p.folder} onMove={p.onBulkMove} />
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => p.onBulkRead(true)}>
          <IconMailOpened />
          Mark as Read
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => p.onBulkRead(false)}>
          <IconMail />
          Mark as Unread
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => p.onCheckAll(false)}>
          <IconX />
          Clear Selection
          <ContextMenuShortcut>Esc</ContextMenuShortcut>
        </ContextMenuItem>
      </ContextMenuContent>
    );
  }
  const checked = p.checked.has(m.id);
  return (
    <ContextMenuContent className="min-w-60">
      <ContextMenuItem onSelect={() => p.onOpen(m)}>
        <IconEye />
        Open
        <ContextMenuShortcut><ShortcutText id="open" /></ContextMenuShortcut>
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => p.onReplyTo(m, "reply")}>
        <IconArrowBackUp />
        Reply
        <ContextMenuShortcut><ShortcutText id="reply" /></ContextMenuShortcut>
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => p.onReplyTo(m, "replyAll")}>
        <IconArrowBackUpDouble />
        Reply All
        <ContextMenuShortcut><ShortcutText id="replyAll" /></ContextMenuShortcut>
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => p.onReplyTo(m, "forward")}>
        <IconArrowForwardUp />
        Forward
        <ContextMenuShortcut><ShortcutText id="forward" /></ContextMenuShortcut>
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => p.onToggleRead(m)}>
        {m.isRead ? <IconMail /> : <IconMailOpened />}
        {m.isRead ? "Mark as Unread" : "Mark as Read"}
        <ContextMenuShortcut><ShortcutText id="toggleRead" /></ContextMenuShortcut>
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => p.onToggleStar(m)}>
        <IconStar className={cn(m.isStarred && "fill-star text-star")} />
        {m.isStarred ? "Unstar" : "Star"}
        <ContextMenuShortcut><ShortcutText id="toggleStar" /></ContextMenuShortcut>
      </ContextMenuItem>
      <ContextMenuSeparator />
      {movesFrom(m.folder).map((a) => (
        <ContextMenuItem key={a.to} variant={a.to === "trash" ? "destructive" : "default"} onSelect={() => p.onMove(m, a.to)}>
          {a.icon}
          {a.label}
          <ContextMenuShortcut><ShortcutText id={a.shortcut} /></ContextMenuShortcut>
        </ContextMenuItem>
      ))}
      <MoveToMenu current={m.folder} onMove={(to) => p.onMove(m, to)} />
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => p.onToggleCheck(m, false)}>
        <IconSquareCheck />
        {checked ? "Deselect" : "Select"}
        <ContextMenuShortcut><ShortcutText id="select" /></ContextMenuShortcut>
      </ContextMenuItem>
      <ContextMenuItem
        onSelect={() =>
          void navigator.clipboard
            .writeText(m.from.email)
            .catch(() => toastError("Couldn't copy to the clipboard."))
        }
      >
        <IconCopy />
        Copy Sender Address
      </ContextMenuItem>
    </ContextMenuContent>
  );
}

/** Title of an open sender group: back to the list, the group's name and how many messages it holds. */
function GroupTitle({ s }: { s: SendersProps & { group: SenderGroup } }) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      <Tip label="Back to senders" align="start">
        <Button variant="ghost" size="icon-sm" className="shrink-0 text-muted-foreground" onClick={s.onBack}>
          <IconArrowLeft />
          <span className="sr-only">Back to senders</span>
        </Button>
      </Tip>
      <PageTitle className="flex-initial">{s.group.name}</PageTitle>
      <Badge variant="secondary">
        {s.group.count}
      </Badge>
    </div>
  );
}

/** One address of an open group; click to narrow the list to it. */
function AddressChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Button variant={active ? "default" : "outline"} size="xs" aria-pressed={active} onClick={onClick} className="max-w-full">
      <span className="truncate">{children}</span>
    </Button>
  );
}

/** Under an open group's title: select-all, and the addresses to narrow by. (Its actions are in the floating bar.) */
function GroupToolbar({ s, p, nChecked }: { s: SendersProps & { group: SenderGroup }; p: Props; nChecked: number }) {
  // Until the group's mail loads, `messages` still holds the previous list: count from the group.
  const total = s.ready ? p.messages.length : s.group.count;
  const allChecked = nChecked > 0 && nChecked === total;
  const addresses = s.group.addresses;
  return (
    <div className="flex shrink-0 flex-col gap-2.5 border-b px-4 py-3">
      <label className="flex w-fit cursor-default items-center gap-3 text-sm font-medium">
        <Checkbox
          checked={allChecked ? true : nChecked > 0 ? "indeterminate" : false}
          onCheckedChange={() => p.onCheckAll(!allChecked)}
        />
        Select all
      </label>
      {addresses.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          <AddressChip active={s.narrow === null} onClick={() => s.onNarrow(null)}>
            All addresses
          </AddressChip>
          {addresses.map((a) => (
            <AddressChip key={a} active={s.narrow === a} onClick={() => s.onNarrow(s.narrow === a ? null : a)}>
              {a}
            </AddressChip>
          ))}
        </div>
      )}
    </div>
  );
}

function ListEmpty(p: Props) {
  if (p.accounts.length === 0) {
    if (!p.accountsLoaded) return null;
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="illustration">
            <FilingCabinetArt />
          </EmptyMedia>
          <EmptyTitle>No Accounts Yet</EmptyTitle>
          <EmptyDescription>
            Add your Gmail accounts to bring all your mail into one inbox.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent className="flex-row justify-center">
          <Button onClick={p.onAddAccount}>Add Google Account</Button>
        </EmptyContent>
      </Empty>
    );
  }
  // Nothing has loaded yet, so there's nothing to call empty.
  if (!p.listed.key) return null;
  // Worded for the list that is showing, not the one on its way.
  const { folder, filter, search } = p.listed;
  const [title, description] = search.trim()
    ? ["No Results", "Nothing in your loaded mail matches that search."]
    : filter === "unread"
      ? ["All Caught Up", "You have no unread messages here."]
      : filter === "starred"
        ? ["Nothing Starred", "Messages you star show up here."]
        : folder === "inbox"
          ? ["Inbox Is Empty", "New mail appears here after the next sync."]
          : [`Nothing in ${folderLabel(folder)}`, "Messages in this folder will show up here."];
  // A filtered list that's empty can step back out to everything in the folder.
  const exit = search.trim()
    ? p.onClearSearch && { label: "Clear search", run: p.onClearSearch }
    : filter !== "all" && { label: "Show all mail", run: () => p.onFilter("all") };
  return (
    <Empty>
      {/* Glides when the button under it comes or goes. */}
      <motion.div layout="position" layoutDependency={title} transition={glide} className="flex w-full justify-center">
        <EmptyHeader>
          <EmptyMedia variant="illustration">
            <FilingCabinetArt />
          </EmptyMedia>
          <EmptyTitle>{title}</EmptyTitle>
          <EmptyDescription>{description}</EmptyDescription>
        </EmptyHeader>
      </motion.div>
      {exit && (
        <EmptyContent>
          <Button variant="outline" onClick={exit.run}>
            {exit.label}
          </Button>
        </EmptyContent>
      )}
    </Empty>
  );
}
