import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { toastError } from "@/lib/toast-error";
import { IconArchive, IconCheck, IconMessageDots, IconPin, type TablerIcon } from "@tabler/icons-react";
import { api, isTauri } from "@/api";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { GradientSplitButton } from "@/components/ui/gradient-button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { IconSwap } from "@/components/icon-swap";
import { TelephoneArt } from "@/components/iso/telephone-art";
import { PillTabs } from "@/components/mail-list";
import { wheelSideways } from "@/lib/wheel-sideways";
import { archivedChats, chatsIn, removeChat, requestOpenChat, setArchived, setChatFolder, unreadChats, useTelegram } from "@/telegram/store";
import type { TgChat, TgFolder } from "@/telegram/types";
import { Conversation } from "./conversation";
import { ChatList, type ListEnter } from "./chat-list";
import { TelegramSetup } from "./telegram-setup";
import { PageHeader, PageTitle } from "@/components/page-header";

type Filter = "unread" | "pinned" | "archived";
const FILTERS: Record<Filter, { label: string; icon: TablerIcon; empty: string }> = {
  unread: { label: "Unread", icon: IconMessageDots, empty: "You're all caught up." },
  pinned: { label: "Pinned", icon: IconPin, empty: "No pinned chats." },
  archived: { label: "Archived", icon: IconArchive, empty: "No archived chats." },
};

/** All chats and your Telegram folders, in their order, each with its unread chats (muted ones don't count, as in Telegram). */
function FolderTabs({ folders, chats, folder }: { folders: TgFolder[]; chats: TgChat[]; folder: number | null }) {
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => (row.current ? wheelSideways(row.current) : undefined), []);
  // The open folder stays in view when there are more than fit.
  useEffect(() => {
    row.current?.querySelector('[role="tab"][data-state="active"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [folder]);
  const items = [
    { id: "all", label: "All", count: unreadChats(chats, null) },
    ...folders.map((f) => ({ id: String(f.id), label: f.title, count: unreadChats(chats, f.id) })),
  ];
  return (
    <div ref={row} className="no-scrollbar min-w-0 overflow-x-auto rounded-[10px] corner-smooth">
      <PillTabs id="chat-folder" value={folder === null ? "all" : String(folder)} items={items} onChange={(id) => setChatFolder(id === "all" ? null : Number(id))} />
    </div>
  );
}

/** One filter at a time: the button turns it on and off (Unread unless another is on), the chevron picks another. */
function ChatFilter({ value, onChange }: { value: Filter | null; onChange: (v: Filter | null) => void }) {
  const shown = value ?? "unread";
  const { label, icon: Icon } = FILTERS[shown];
  return (
    <GradientSplitButton
      on={value !== null}
      onClick={() => onChange(value ? null : shown)}
      menuLabel="More filters"
      menu={
        <DropdownMenuContent align="end" className="w-44">
          {(Object.keys(FILTERS) as Filter[]).map((id) => {
            const f = FILTERS[id];
            return (
              <DropdownMenuItem key={id} onSelect={() => onChange(id === value ? null : id)}>
                <f.icon />
                {f.label}
                {id === value && <IconCheck className="ml-auto" aria-label="On" />}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      }
    >
      <IconSwap><Icon /></IconSwap>
      {label}
    </GradientSplitButton>
  );
}

/** Telegram: sign-in until you're connected, then your chats beside the open conversation. */
export function ChatsPage() {
  const tg = useTelegram();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter | null>(null);
  // A folder deleted in Telegram falls back to all chats.
  const folder = tg.folders.some((f) => f.id === tg.folder) ? tg.folder : null;
  // A new folder's list slides in from the side its tab is on; a filter has no side, so its list rises.
  // Worked out once per switch and kept: a class that changed later would replay the animation.
  const [shown, setShown] = useState<{ folder: number | null; filter: Filter | null; enter: ListEnter }>({ folder, filter, enter: "below" });
  if (shown.folder !== folder || shown.filter !== filter) {
    const tab = (id: number | null) => tg.folders.findIndex((f) => f.id === id); // All is -1: first
    const step = tab(folder) - tab(shown.folder);
    setShown({ folder, filter, enter: step > 0 ? "right" : step < 0 ? "left" : "below" });
  }
  const [deleting, setDeleting] = useState<TgChat | null>(null);
  const [both, setBoth] = useState(false);
  const [busy, setBusy] = useState(false);

  const list = useMemo(() => {
    let l = filter === "archived" ? archivedChats(tg.chats, folder) : chatsIn(tg.chats, folder);
    if (filter === "unread") l = l.filter((c) => c.unread > 0 || c.markedUnread || c.mentions > 0 || c.id === selectedId);
    if (filter === "pinned") l = l.filter((c) => c.pinned);
    return l;
  }, [tg.chats, folder, filter, selectedId]);
  const selected = tg.chats.find((c) => c.id === selectedId) ?? null;

  // A chat picked in the command bar.
  useEffect(() => {
    if (!tg.openRequest) return;
    setSelectedId(tg.openRequest);
    setFilter(null);
    setChatFolder(null);
    requestOpenChat(null);
  }, [tg.openRequest]);

  if (!tg.status) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner className="text-muted-foreground" />
      </div>
    );
  }
  if (tg.status.stage !== "ready") return <TelegramSetup status={tg.status} />;

  const archive = (c: TgChat) => {
    const archived = !c.archived;
    setArchived(c.id, archived)
      .then(() => {
        // The chat leaves this list, so close it rather than leave a conversation with no row.
        if (archived && c.id === selectedId) setSelectedId(null);
        toast(archived ? "Chat archived" : "Chat unarchived", {
          action: { label: "Undo", onClick: () => void setArchived(c.id, !archived).catch((e) => toastError(e)) },
        });
      })
      .catch((e) => toastError(e));
  };

  const askDelete = (c: TgChat) => {
    setBoth(false);
    setDeleting(c);
  };
  const confirmDelete = async () => {
    const c = deleting;
    if (!c) return;
    setBusy(true);
    try {
      await api.telegram.deleteChat(c.id, both);
      removeChat(c.id);
      if (c.id === selectedId) setSelectedId(null);
      setDeleting(null);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const oneToOne = deleting && (deleting.kind === "user" || deleting.kind === "bot");
  const personal = oneToOne || deleting?.kind === "saved";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader etched className="gap-2">
        {tg.folders.length > 0 ? (
          <>
            <h1 className="sr-only">Chats</h1>
            <FolderTabs folders={tg.folders} chats={tg.chats} folder={folder} />
          </>
        ) : (
          <PageTitle>All Chats</PageTitle>
        )}
        {!isTauri && <Badge variant="outline">Sample data</Badge>}
        {/* The filter at the far right, as on the mail pages. */}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <ChatFilter value={filter} onChange={setFilter} />
        </div>
      </PageHeader>
      <div className="flex min-h-0 flex-1">
      <aside className="flex w-1/5 min-w-0 shrink-0 flex-col border-r">
        <ChatList
          chats={list}
          selectedId={selectedId}
          onOpen={(c) => setSelectedId(c.id)}
          onArchive={archive}
          onDelete={askDelete}
          animateKey={`${shown.folder}-${shown.filter}`}
          enter={shown.enter}
          loaded={tg.loaded}
          emptyText={filter ? FILTERS[filter].empty : folder === null ? "No chats yet." : "No chats in this folder."}
        />
      </aside>
      <section className="min-w-0 flex-1">
        {selected ? (
          <Conversation key={selected.id} chat={selected} />
        ) : (
          <Empty className="h-full">
            <EmptyHeader>
              {/* Three quarters of the usual size: it's so much wider and fuller than the other drawings. */}
              <EmptyMedia variant="illustration" className="w-[min(75%,50vh)]">
                <TelephoneArt />
              </EmptyMedia>
              <EmptyTitle>Select a Chat</EmptyTitle>
              <EmptyDescription>The phone isn't going to answer itself.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </section>
      </div>

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && !busy && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{personal ? "Delete chat?" : "Leave and delete chat?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {personal
                ? `This clears your history with ${deleting?.name} and removes the chat from your list.`
                : `You'll leave ${deleting?.name} and lose its history. The chat stays for everyone else.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {oneToOne && (
            <div className="flex items-center gap-2">
              <Checkbox id="delete-both" checked={both} onCheckedChange={(v) => setBoth(v === true)} />
              <Label htmlFor="delete-both">Also delete for {deleting?.name}</Label>
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                void confirmDelete();
              }}
            >
              {oneToOne ? (both ? "Delete for both" : "Delete for me") : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

    </div>
  );
}
