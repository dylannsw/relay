// The sidebar in Code mode: projects with their sessions, in place of Relay's pages and accounts.
// The Code page beside it shows the conversation picked here.

import { useState } from "react";
import { IconArchive, IconCircleCheck, IconCircleDotted, IconFileImport, IconFolder, IconFolderMinus, IconFolderOpen, IconPencil, IconPlus, IconRefresh, IconSquareRoundedPlus, IconTrash } from "@tabler/icons-react";
import { AnimatePresence, motion } from "motion/react";
import { toast } from "sonner";
import { api, errorText } from "@/api";
import { deleteSession, isImported, newSession, openNewSession, removeProject, renameSession, restoreSession, selectSession, stepSession, useAgent } from "@/agent/store";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { AgentProject, AgentSession } from "@/agent/types";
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
import { IconSwap } from "@/components/icon-swap";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
} from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ProviderIcon } from "@/agent/provider-icon";
import { AGENTS, modelFor } from "@/agent/model-pick";
import { ago } from "./ago";
import { ImportDialog } from "./import-dialog";
import { RowChevron } from "@/components/sidebar-row";
import { ease } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { Tip } from "@/components/tip";

/** What to delete: one session, or every session in a project. */
type Doomed = { sessions: AgentSession[]; project?: AgentProject };

/** What the delete dialog says will happen. `gone`: imported chats already deleted in their own app. */
function deleteText({ sessions, project }: Doomed, gone: string[]) {
  const imported = sessions.filter(isImported);
  const kept = imported.length - gone.length;
  if (!project) {
    const s = sessions[0]!;
    const title = `"${s.title || "New session"}"`;
    if (!imported.length) return `${title} and its history will be deleted for good. Archive it instead to keep it.`;
    if (kept) return `${title} will be removed from Relay. The chat itself stays in the app it came from, and you can import it again.`;
    return `${title} will be removed from Relay. It was already deleted in ${AGENTS[s.provider].app}, so you can't import it again.`;
  }
  const every = `Every session in ${project.name}`;
  if (imported.length === sessions.length) {
    if (!kept) return `${every} will be removed from Relay. The chats were already deleted in the apps they came from, so you can't import them again.`;
    return `${every} will be removed from Relay. The chats stay in the apps they came from, and you can import them again${gone.length ? ", except any already deleted there" : ""}.`;
  }
  const except = kept ? `, except chats you imported, which stay in the apps they came from${gone.length ? " unless already deleted there" : ""}` : "";
  return `${every} and their history will be deleted for good${except}. Archive them instead to keep them.`;
}

/**
 * At the foot of the sidebar in Code mode: the sessions you archived, read when it opens. Picking one
 * restores it under its folder, with its history, and opens it.
 */
export function ArchivedMenu({ className }: { className?: string }) {
  const projects = useAgent((s) => s.projects);
  const [list, setList] = useState<AgentSession[] | null>(null);
  const load = () => {
    setList(null);
    api.agent.archivedSessions().then(setList).catch((e) => toast.error(errorText(e)));
  };
  const folder = (id: string) => projects.find((p) => p.id === id)?.name ?? "";
  return (
    <DropdownMenu onOpenChange={(o) => o && load()}>
      <Tip label="Archived" side="top" align="start">
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" aria-label="Archived" className={className}>
            <IconArchive className="size-5" />
          </Button>
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent side="top" align="start" className="max-h-96 w-60">
        {!list ? (
          <div className="flex justify-center py-3">
            <Spinner className="text-muted-foreground" />
          </div>
        ) : list.length === 0 ? (
          <p className="px-2 py-1.5 text-sm text-muted-foreground">Nothing archived.</p>
        ) : (
          list.map((s) => (
            <DropdownMenuItem
              key={s.id}
              onSelect={() => restoreSession(s.id).catch((e) => toast.error(errorText(e)))}
              className="gap-2.5"
            >
              <ProviderIcon provider={AGENTS[s.provider].maker} className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{s.title || "Untitled"}</span>
                <span className="block truncate text-xs text-muted-foreground">{folder(s.projectId)}</span>
              </span>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{ago(s.updatedAt)}</span>
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The top line's right end, as T3 Code has it: the session's state in words when it has one
 * (waiting for you, done while you were away; working is the spinner alone), otherwise how long ago
 * it last changed.
 */
function SessionStatus({ s, done }: { s: AgentSession; done: boolean }) {
  const state =
    s.waiting > 0
      ? { icon: <IconCircleDotted className="size-3.5" />, label: "Waiting", className: "text-star" }
      : s.running || s.busyElsewhere
        ? { icon: <Spinner aria-label="Working" className="size-3" />, label: null, className: "text-muted-foreground" }
        : done
          ? { icon: <IconCircleCheck className="size-3.5" />, label: "Done", className: "text-success" }
          : null;
  if (!state) return <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{ago(s.updatedAt)}</span>;
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 text-xs font-medium", state.className)}>
      <IconSwap>{state.icon}</IconSwap>
      {state.label}
    </span>
  );
}

/**
 * The bottom line, muted: the provider and what it last ran on, an imported session's source, then
 * `children` (its state or age) at the right end.
 */
function SessionMeta({ s, children }: { s: AgentSession; children?: React.ReactNode }) {
  // The icon says which agent, so the model goes without it: "Opus 5.5", not "Claude Opus 5.5".
  const model = s.model ? modelFor(s.model, s.provider).label.replace(/^(Claude|Codex|OpenAI|Gemini)\s+/i, "") : "";
  return (
    <span className="flex h-4 min-w-0 items-center gap-1.5 text-xs font-normal text-muted-foreground">
      <ProviderIcon provider={AGENTS[s.provider].maker} className="size-3 shrink-0 opacity-60" />
      <span className="min-w-0 truncate">{model}</span>
      {/* Imported from another app: a refresh icon, the source in its tooltip. */}
      {s.origin && (
        <IconRefresh role="img" aria-label={`Imported from the ${s.origin}`} className="size-3 shrink-0">
          <title>Imported from the {s.origin}</title>
        </IconRefresh>
      )}
      <span className="flex-1" />
      {children}
    </span>
  );
}

/** A session row as a two-line card: its title on top, the full width; provider, model and state beneath. */
const CARD = "h-auto w-full flex-col items-stretch gap-0.5 py-1.5";

/** Archives sessions: gone from Relay, kept in Claude Code's files for the Claude app. */
async function archive(sessions: AgentSession[]) {
  try {
    for (const s of sessions) await deleteSession(s.id);
    toast(sessions.length === 1 ? "Session archived" : `${sessions.length} sessions archived`, {
      description: "Restore it from Archived, at the foot of the sidebar.",
    });
  } catch (e) {
    toast.error(errorText(e));
  }
}

/** A session under its project, inside a <FoldRow>. Right-click to rename, archive or delete it; renaming edits it in place. */
function SessionItem({ s, selected, done, onDelete }: { s: AgentSession; selected: boolean; done: boolean; onDelete: () => void }) {
  const [renaming, setRenaming] = useState(false);
  const finish = (title: string) => {
    setRenaming(false);
    renameSession(s.id, title).catch((e) => toast.error(errorText(e)));
  };

  return (
    <>
      {renaming ? (
        // Same box as the row, so the name stays where it was while you edit it.
        <SidebarMenuSubButton asChild isActive={selected} className={CARD}>
          <div>
            <span className="flex h-5 min-w-0 items-center gap-1.5">
              <input
                autoFocus
                defaultValue={s.title}
                onFocus={(e) => e.currentTarget.select()}
                onBlur={(e) => finish(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                  if (e.key === "Escape") setRenaming(false);
                }}
                aria-label="Session name"
                className="min-w-0 flex-1 bg-transparent text-sidebar-foreground outline-none"
              />
            </span>
            <SessionMeta s={s}>
              <SessionStatus s={s} done={done} />
            </SessionMeta>
          </div>
        </SidebarMenuSubButton>
      ) : (
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <SidebarMenuSubButton asChild isActive={selected} className={CARD}>
              <button type="button" onClick={() => selectSession(s.id)}>
                <span className="flex h-5 min-w-0 items-center gap-1.5">
                  <span className={cn("min-w-0 flex-1 truncate", s.title ? "text-sidebar-foreground" : "text-muted-foreground")}>
                    {s.title || "New session"}
                  </span>
                </span>
                <SessionMeta s={s}>
                  <SessionStatus s={s} done={done} />
                </SessionMeta>
              </button>
            </SidebarMenuSubButton>
          </ContextMenuTrigger>
          <ContextMenuContent className="min-w-48">
            <ContextMenuItem onSelect={() => setRenaming(true)}>
              <IconPencil />
              Rename
            </ContextMenuItem>
            {!isImported(s) && (
              <ContextMenuItem onSelect={() => void archive([s])}>
                <IconArchive />
                Archive
              </ContextMenuItem>
            )}
            <ContextMenuSeparator />
            <ContextMenuItem variant="destructive" onSelect={onDelete}>
              <IconTrash />
              Delete
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      )}
    </>
  );
}

/**
 * A row under a project that folds away on its own: its height closes (260ms; opens in 220ms) while
 * its content dissolves faster, fading, blurring and drifting up, as the sidebar's other folds do.
 */
function FoldRow({ children }: { children: React.ReactNode }) {
  const gone = { height: 0, opacity: 0, filter: "blur(4px)", y: -6 };
  return (
    <motion.li
      data-slot="sidebar-menu-sub-item"
      data-sidebar="menu-sub-item"
      className="group/menu-sub-item relative overflow-hidden"
      initial={gone}
      animate={{ height: "auto", opacity: 1, filter: "blur(0px)", y: 0, transition: { duration: 0.22, ease } }}
      exit={{
        ...gone,
        transition: { height: { duration: 0.26, ease }, default: { duration: 0.12, ease } },
      }}
    >
      {/* The 4px above each row, inside it, so it folds away with the row. */}
      <div className="pt-1">{children}</div>
    </motion.li>
  );
}

/** Starts a session in `projectId`, in the mode the last one used. */
async function start(projectId: string, sessions: AgentSession[]) {
  try {
    await newSession(projectId, sessions[0]?.mode ?? "supervised", false);
  } catch (e) {
    toast.error(errorText(e));
  }
}

const CLOSED_KEY = "code-closed-projects";

/** A project's chevron and the plus that takes its place on hover blend as IconSwap's icons do; both stay mounted, as the plus is a button of its own. */
const HOVER_SWAP = "transition-[opacity,filter] duration-160 ease-(--ease-out-soft)";

/** Ids of the projects you folded shut, so they stay shut when the app reopens. */
function readClosed(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(CLOSED_KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Ctrl+Tab / Shift+Tab in Code: the next or previous session in the sidebar, skipping folded projects. */
export const stepCodeSession = (step: number) => stepSession(step, readClosed());

function writeClosed(id: string, closed: boolean) {
  const rest = readClosed().filter((x) => x !== id);
  try {
    localStorage.setItem(CLOSED_KEY, JSON.stringify(closed ? [...rest, id] : rest));
  } catch {
    // Storage unavailable: it just won't be remembered.
  }
}

/**
 * A project, folding open to its sessions like All Chats. Hovering it swaps the chevron for a plus
 * that starts a session there; right-click for the same and to archive or delete all its sessions.
 */
function ProjectItem({ project, sessions, all, selectedId, done, onDelete, onRemove }: {
  project: AgentProject;
  sessions: AgentSession[];
  all: AgentSession[];
  selectedId: string | null;
  done: Record<string, true>;
  onDelete: (d: Doomed) => void;
  onRemove: () => void;
}) {
  const [open, setOpenState] = useState(() => !readClosed().includes(project.id));
  const setOpen = (next: boolean | ((o: boolean) => boolean)) =>
    setOpenState((was) => {
      const v = typeof next === "function" ? next(was) : next;
      writeClosed(project.id, !v);
      return v;
    });
  // Folded, the session you're on stays under its project (as in the Claude app) and the rest fold
  // away around it. One list throughout, so that row never moves or redraws: only the others go.
  const shown = open ? sessions : sessions.filter((s) => s.id === selectedId);
  const startHere = () => {
    setOpen(true);
    void start(project.id, all);
  };

  return (
    <SidebarMenuItem>
      {/* The row and its plus, apart from the sessions below, so hovering a session leaves the chevron be. */}
      <div className="group/project relative">
        <ContextMenu>
          <ContextMenuTrigger asChild>
            {/* Normal right padding: the plus sits over the chevron rather than beside it. */}
            <SidebarMenuButton aria-expanded={open} onClick={() => setOpen((o) => !o)} className="pr-2!">
              <IconSwap>{open ? <IconFolderOpen /> : <IconFolder />}</IconSwap>
              <span className="min-w-0 flex-1 truncate">{project.name}</span>
              <RowChevron open={open} className={cn(HOVER_SWAP, "group-has-[:focus-visible]/project:opacity-0 group-has-[:focus-visible]/project:blur-[2px] group-hover/project:opacity-0 group-hover/project:blur-[2px]")} />
            </SidebarMenuButton>
          </ContextMenuTrigger>
          <ContextMenuContent className="min-w-52">
            <ContextMenuItem onSelect={startHere}>
              <IconSquareRoundedPlus />
              New Session
            </ContextMenuItem>
            {sessions.length > 0 && (
              <>
                <ContextMenuSeparator />
                {sessions.some((s) => !isImported(s)) && (
                  <ContextMenuItem onSelect={() => void archive(sessions.filter((s) => !isImported(s)))}>
                    <IconArchive />
                    Archive All Sessions
                  </ContextMenuItem>
                )}
                <ContextMenuItem variant="destructive" onSelect={() => onDelete({ sessions, project })}>
                  <IconTrash />
                  Delete All Sessions
                </ContextMenuItem>
              </>
            )}
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={onRemove}>
              <IconFolderMinus />
              Remove from Relay
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
        <Tip label={`New session in ${project.name}`} align="end">
          <SidebarMenuAction
            onClick={startHere}
            aria-label={`New session in ${project.name}`}
            // Centred on the chevron it replaces (8px padding + half its 16px), at the same size.
            className={cn(HOVER_SWAP, "top-1/2! right-1.5 -translate-y-1/2 opacity-0 blur-[2px] group-has-[:focus-visible]/project:opacity-100 group-has-[:focus-visible]/project:blur-none group-hover/project:opacity-100 group-hover/project:blur-none [&>svg]:size-4")}
          >
            {/* A little heavier than the row's icons (2), so the small plus holds its own on hover. */}
            <IconPlus stroke={2.5} />
          </SidebarMenuAction>
        </Tip>
      </div>
      {/* No gap or top padding of its own: each row carries its 4px, so a folding row takes it along. */}
      {/* No indent: the cards run as wide as the project row above them. */}
      <SidebarMenuSub className="gap-0 pt-0">
        <AnimatePresence initial={false}>
          {open && sessions.length === 0 ? (
            <FoldRow key="start">
              <SidebarMenuSubButton asChild>
                <button type="button" className="w-full text-muted-foreground" onClick={startHere}>
                  <span>Start a Session</span>
                </button>
              </SidebarMenuSubButton>
            </FoldRow>
          ) : (
            shown.map((s) => (
              <FoldRow key={s.id}>
                <SessionItem s={s} selected={s.id === selectedId} done={!!done[s.id]} onDelete={() => onDelete({ sessions: [s] })} />
              </FoldRow>
            ))
          )}
        </AnimatePresence>
      </SidebarMenuSub>
    </SidebarMenuItem>
  );
}

/**
 * Projects and their sessions, most recent first: every agent's sessions (imported chats included)
 * in one list, as T3 Code lists every provider's threads together. Each row shows its provider.
 */
export function CodeSidebarItems() {
  const agent = {
    sessions: useAgent((s) => s.sessions),
    projects: useAgent((s) => s.projects),
    loaded: useAgent((s) => s.loaded),
    composing: useAgent((s) => s.composing),
    selectedId: useAgent((s) => s.selectedId),
    done: useAgent((s) => s.done),
  };
  // Waiting for you to confirm, with what the dialog says about it.
  const [deleting, setDeleting] = useState<(Doomed & { text: string }) | null>(null);
  // Asked before the dialog opens, so its words never change under you.
  const askDelete = async (doomed: Doomed) => {
    const imported = doomed.sessions.filter(isImported).map((s) => s.id);
    const gone = imported.length ? await api.agent.deletedElsewhere(imported).catch(() => []) : [];
    setDeleting({ ...doomed, text: deleteText(doomed, gone) });
  };
  const [busy, setBusy] = useState(false);
  // The folder waiting for you to confirm removing it, with its sessions.
  const [removing, setRemoving] = useState<{ project: AgentProject; sessions: AgentSession[] } | null>(null);
  const remove = (project: AgentProject) => {
    setRemoving(null);
    removeProject(project.id).catch((e) => toast.error(errorText(e)));
  };
  const byProject = new Map<string, AgentSession[]>();
  for (const s of agent.sessions) byProject.set(s.projectId, [...(byProject.get(s.projectId) ?? []), s]);
  const projects = agent.projects;

  const confirmDelete = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      for (const s of deleting.sessions) await deleteSession(s.id, true);
      setDeleting(null);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const one = deleting?.sessions.length === 1 && !deleting.project;
  const [importing, setImporting] = useState(false);

  return (
    <>
    {agent.loaded && (
      <SidebarGroup className="px-1.5 pb-0">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton isActive={agent.composing} onClick={openNewSession}>
              <IconSquareRoundedPlus />
              <span>New Session</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton onClick={() => setImporting(true)}>
              <IconFileImport />
              <span>Import Chat</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarGroup>
    )}
    <SidebarGroup className="px-1.5">
      <SidebarGroupLabel>Projects</SidebarGroupLabel>
      <SidebarGroupContent>
        {agent.loaded && agent.projects.length === 0 && (
          <p className="px-2 py-2 text-xs text-muted-foreground">Start a session with New Session, or bring one in from the Claude app, Codex or Antigravity with Import Chat.</p>
        )}
        <SidebarMenu>
          {projects.map((p) => (
            <ProjectItem
              key={p.id}
              project={p}
              sessions={byProject.get(p.id) ?? []}
              all={agent.sessions}
              selectedId={agent.selectedId}
              done={agent.done}
              onDelete={(d) => void askDelete(d)}
              onRemove={() => {
                const sessions = byProject.get(p.id) ?? [];
                // With nothing in it, it just goes; with sessions, you confirm first.
                if (sessions.length) setRemoving({ project: p, sessions });
                else remove(p);
              }}
            />
          ))}
        </SidebarMenu>
      </SidebarGroupContent>

      <ImportDialog open={importing} onOpenChange={setImporting} />

      <AlertDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.project.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {removing?.sessions.length === 1 ? "Its session leaves" : `Its ${removing?.sessions.length} sessions leave`} Relay too
              {removing?.sessions.some((s) => s.running) ? ", and any that are working are stopped" : ""}. Nothing is deleted: the
              folder and its chats stay, in the Claude app, Codex and Antigravity too. Add the folder again to bring them back.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => removing && remove(removing.project)}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && !busy && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {one ? "Delete session?" : `Delete ${deleting?.sessions.length} sessions?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deleting?.text}
            </AlertDialogDescription>
          </AlertDialogHeader>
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
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SidebarGroup>
    </>
  );
}
