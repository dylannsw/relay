// The sidebar in Code mode: projects with their sessions, in place of Relay's pages and accounts.
// The Code page beside it shows the conversation picked here.

import { useState } from "react";
import { IconArchive, IconFolder, IconFolderOpen, IconPencil, IconPlus, IconSquareRoundedPlus, IconTrash } from "@tabler/icons-react";
import { AnimatePresence, motion } from "motion/react";
import { toast } from "sonner";
import { errorText } from "@/api";
import { deleteSession, newSession, renameSession, selectSession, useAgent } from "@/agent/store";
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
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { RowChevron } from "@/components/sidebar-row";
import { ease } from "@/lib/motion";
import { cn } from "@/lib/utils";

/** What's waiting for you to confirm deleting: one session, or every session in a project. */
type Deleting = { sessions: AgentSession[]; project?: AgentProject } | null;

/** A session's state at a glance: waiting for you, working, or nothing. */
function SessionDot({ s }: { s: AgentSession }) {
  if (s.waiting > 0) return <span role="img" aria-label="Waiting for you" className="size-2 shrink-0 rounded-full bg-star" title="Waiting for you" />;
  if (s.running || s.busyElsewhere) return <Spinner aria-label="Working" className="size-3 shrink-0 text-muted-foreground" />;
  return null;
}

/** Archives sessions: gone from Relay, kept in Claude Code's files for the Claude app. */
async function archive(sessions: AgentSession[]) {
  try {
    for (const s of sessions) await deleteSession(s.id);
    toast(sessions.length === 1 ? "Session archived" : `${sessions.length} sessions archived`, {
      description: "Still in the Claude app.",
    });
  } catch (e) {
    toast.error(errorText(e));
  }
}

/** A session under its project, inside a <FoldRow>. Right-click to rename, archive or delete it; renaming edits it in place. */
function SessionItem({ s, selected, onDelete, fold }: {
  s: AgentSession;
  selected: boolean;
  onDelete: () => void;
  /** A session that started others: whether they're shown, how many are working, and how to toggle. */
  fold?: { open: boolean; working: number; toggle: () => void };
}) {
  const [renaming, setRenaming] = useState(false);
  const finish = (title: string) => {
    setRenaming(false);
    renameSession(s.id, title).catch((e) => toast.error(errorText(e)));
  };

  return (
    <>
      {renaming ? (
        // Same box as the row, so the name stays where it was while you edit it.
        <SidebarMenuSubButton asChild isActive={selected}>
          <div>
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
              className="min-w-0 flex-1 bg-transparent outline-none"
            />
          </div>
        </SidebarMenuSubButton>
      ) : (
        <div className="relative">
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <SidebarMenuSubButton asChild isActive={selected} className={fold && "pr-8"}>
              <button type="button" className="w-full" onClick={() => selectSession(s.id)}>
                <span className={cn("min-w-0 flex-1 truncate", !s.title && "text-muted-foreground")}>{s.title || "New session"}</span>
                {/* Folded away, children that are working still show on their parent. */}
                {fold && !fold.open && fold.working > 0 && !s.running && <Spinner aria-label="Nested sessions working" className="size-3 shrink-0 text-muted-foreground" />}
                <SessionDot s={s} />
              </button>
            </SidebarMenuSubButton>
          </ContextMenuTrigger>
          <ContextMenuContent className="w-48">
            <ContextMenuItem onSelect={() => setRenaming(true)}>
              <IconPencil />
              Rename
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => void archive([s])}>
              <IconArchive />
              Archive
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem variant="destructive" onSelect={onDelete}>
              <IconTrash />
              Delete
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
        {fold && (
          <button
            type="button"
            aria-expanded={fold.open}
            aria-label={fold.open ? "Hide nested sessions" : "Show nested sessions"}
            onClick={fold.toggle}
            className="absolute top-1/2 right-1 grid size-6 -translate-y-1/2 place-items-center rounded-md outline-hidden hover:bg-sidebar-accent focus-visible:ring-1 focus-visible:ring-sidebar-ring"
          >
            <RowChevron open={fold.open} />
          </button>
        )}
        </div>
      )}
    </>
  );
}

/**
 * The project's folder, closed or open: the two cross-fade, the leaving one shrinking a little and
 * blurring as the arriving one settles in, so it reads as the folder opening rather than a swap.
 */
function FolderIcon({ open }: { open: boolean }) {
  const gone = "scale-75 opacity-0 blur-[1.5px]";
  return (
    <span
      aria-hidden
      className="grid size-4.5 shrink-0 place-items-center *:col-start-1 *:row-start-1 *:transition-[opacity,scale,filter] *:duration-200 *:ease-(--ease-out-soft) motion-reduce:*:transition-none"
    >
      <IconFolder className={cn(open && gone)} />
      <IconFolderOpen className={cn(!open && gone)} />
    </span>
  );
}

/**
 * A row under a project that folds away on its own: its height closes (260ms; opens in 220ms) while
 * its content dissolves faster, fading, blurring and drifting up, as the sidebar's other folds do.
 */
function FoldRow({ children, nested = false, last = false }: { children: React.ReactNode; nested?: boolean; last?: boolean }) {
  const gone = { height: 0, opacity: 0, filter: "blur(4px)", y: -6 };
  return (
    <motion.li
      data-slot="sidebar-menu-sub-item"
      data-sidebar="menu-sub-item"
      className="group/menu-sub-item relative overflow-hidden [--tree-line:color-mix(in_oklab,var(--sidebar-foreground)_20%,var(--sidebar))]"
      initial={gone}
      animate={{ height: "auto", opacity: 1, filter: "blur(0px)", y: 0, transition: { duration: 0.22, ease } }}
      exit={{
        ...gone,
        transition: { height: { duration: 0.26, ease }, default: { duration: 0.12, ease } },
      }}
    >
      {/* The 4px above each row, inside it, so it folds away with the row. */}
      {/* A nested row hangs off its parent by a line that curves into it (22px: the 4px above the row + half its 36px). */}
      {nested && (
        <>
          <span aria-hidden className="pointer-events-none absolute top-0 left-2.5 h-[22px] w-2.5 rounded-bl-lg border-b-[1.5px] border-l-[1.5px] border-(--tree-line)" />
          {!last && <span aria-hidden className="pointer-events-none absolute inset-y-0 left-2.5 border-l-[1.5px] border-(--tree-line)" />}
        </>
      )}
      <div className={cn("pt-1", nested && "pl-5")}>{children}</div>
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

/** Ids of the projects you folded shut, so they stay shut when the app reopens. */
function readClosed(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(CLOSED_KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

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
function ProjectItem({ project, sessions, all, selectedId, onDelete }: {
  project: AgentProject;
  sessions: AgentSession[];
  all: AgentSession[];
  selectedId: string | null;
  onDelete: (d: Deleting) => void;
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
  // Sessions another one started sit under it, indented, and fold with it.
  const [shut, setShut] = useState<string[]>([]);
  const ids = new Set(sessions.map((s) => s.id));
  const kids = new Map<string, AgentSession[]>();
  for (const s of sessions) {
    if (s.parentSessionId && ids.has(s.parentSessionId)) kids.set(s.parentSessionId, [...(kids.get(s.parentSessionId) ?? []), s]);
  }
  const rows: { s: AgentSession; nested: boolean; last: boolean }[] = [];
  for (const s of sessions) {
    if (s.parentSessionId && ids.has(s.parentSessionId)) continue;
    rows.push({ s, nested: false, last: true });
    if (!shut.includes(s.id)) {
      const list = kids.get(s.id) ?? [];
      list.forEach((c, i) => rows.push({ s: c, nested: true, last: i === list.length - 1 }));
    }
  }
  // Folded, the selected session stays, and under its parent if it's a nested one.
  const picked = sessions.find((s) => s.id === selectedId);
  const pickedParent = picked?.parentSessionId ? sessions.find((s) => s.id === picked.parentSessionId) : undefined;
  const kept = !picked
    ? []
    : pickedParent
      ? [{ s: pickedParent, nested: false, last: true }, { s: picked, nested: true, last: true }]
      : [{ s: picked, nested: false, last: true }];
  const shown = open ? rows : kept;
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
            <SidebarMenuButton title={project.path} aria-expanded={open} onClick={() => setOpen((o) => !o)} className="pr-2!">
              <FolderIcon open={open} />
              <span className="min-w-0 flex-1 truncate">{project.name}</span>
              <RowChevron open={open} className="group-has-[:focus-visible]/project:opacity-0 group-hover/project:opacity-0" />
            </SidebarMenuButton>
          </ContextMenuTrigger>
          <ContextMenuContent className="w-52">
            <ContextMenuItem onSelect={startHere}>
              <IconSquareRoundedPlus />
              New Session
            </ContextMenuItem>
            {sessions.length > 0 && (
              <>
                <ContextMenuSeparator />
                <ContextMenuItem onSelect={() => void archive(sessions)}>
                  <IconArchive />
                  Archive All Sessions
                </ContextMenuItem>
                <ContextMenuItem variant="destructive" onSelect={() => onDelete({ sessions, project })}>
                  <IconTrash />
                  Delete All Sessions
                </ContextMenuItem>
              </>
            )}
          </ContextMenuContent>
        </ContextMenu>
        <SidebarMenuAction
          onClick={startHere}
          title={`New session in ${project.name}`}
          aria-label={`New session in ${project.name}`}
          // Centred on the chevron it replaces (8px padding + half its 16px), at the same size.
          className="top-1/2! right-1.5 -translate-y-1/2 opacity-0 group-has-[:focus-visible]/project:opacity-100 group-hover/project:opacity-100 [&>svg]:size-4"
        >
          {/* A little heavier than the row's icons (2), so the small plus holds its own on hover. */}
          <IconPlus stroke={2.5} />
        </SidebarMenuAction>
      </div>
      {/* No gap or top padding of its own: each row carries its 4px, so a folding row takes it along. */}
      <SidebarMenuSub className="gap-0 pt-0 pl-3">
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
            shown.map(({ s, nested, last }) => {
              const children = kids.get(s.id);
              return (
                <FoldRow key={s.id} nested={nested} last={last}>
                  <SessionItem
                    s={s}
                    selected={s.id === selectedId}
                    onDelete={() => onDelete({ sessions: [s] })}
                    fold={
                      children && {
                        open: !shut.includes(s.id),
                        working: children.filter((c) => c.running || c.busyElsewhere).length,
                        toggle: () => setShut((x) => (x.includes(s.id) ? x.filter((i) => i !== s.id) : [...x, s.id])),
                      }
                    }
                  />
                </FoldRow>
              );
            })
          )}
        </AnimatePresence>
      </SidebarMenuSub>
    </SidebarMenuItem>
  );
}

// TEMPORARY: mockup of splitting the list into Relay's sessions and the Claude app's, switched on by
// `?sources=tabs`. A Claude app session moves to Relay once you send a message in it.
const sourceTabs = new URLSearchParams(location.search).get("sources") === "tabs";
type Source = "relay" | "claude";

/** Projects and their sessions, most recent first. */
export function CodeSidebarItems() {
  const agent = useAgent();
  const [deleting, setDeleting] = useState<Deleting>(null);
  const [busy, setBusy] = useState(false);
  const [source, setSource] = useState<Source>("relay");
  const fromApp = agent.sessions.filter((s) => s.external);
  const listed = !sourceTabs ? agent.sessions : source === "claude" ? fromApp : agent.sessions.filter((s) => !s.external);
  const byProject = new Map<string, AgentSession[]>();
  for (const s of listed) byProject.set(s.projectId, [...(byProject.get(s.projectId) ?? []), s]);
  // The Claude app's tab only lists the projects it has sessions in.
  const projects = sourceTabs && source === "claude" ? agent.projects.filter((p) => byProject.has(p.id)) : agent.projects;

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

  return (
    <SidebarGroup className="px-1.5">
      {sourceTabs ? (
        <Tabs value={source} onValueChange={(v) => setSource(v as Source)} className="mb-1 px-2.5">
          <TabsList variant="line" className="h-8 gap-3 p-0">
            <TabsTrigger value="relay" className="flex-none px-0">Relay</TabsTrigger>
            <TabsTrigger value="claude" className="flex-none px-0">
              Claude App
              {fromApp.length > 0 && <span className="text-xs font-normal text-muted-foreground tabular-nums">{fromApp.length}</span>}
            </TabsTrigger>
          </TabsList>
        </Tabs>
      ) : (
        <SidebarGroupLabel>Projects</SidebarGroupLabel>
      )}
      <SidebarGroupContent>
        {sourceTabs && source === "claude" && (
          <p className="px-2 pb-2 text-xs text-muted-foreground">
            {fromApp.length > 0 ? "Sessions from the Claude app. Send a message in one to bring it into Relay." : "Nothing from the Claude app that isn't in Relay already."}
          </p>
        )}
        {agent.loaded && agent.projects.length === 0 && (
          <p className="px-2 py-2 text-xs text-muted-foreground">Projects show here once you start a session in them in the Claude app.</p>
        )}
        <SidebarMenu>
          {projects.map((p) => (
            <ProjectItem
              key={p.id}
              project={p}
              sessions={byProject.get(p.id) ?? []}
              all={agent.sessions}
              selectedId={agent.selectedId}
              onDelete={setDeleting}
            />
          ))}
        </SidebarMenu>
      </SidebarGroupContent>

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && !busy && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {one ? "Delete session?" : `Delete ${deleting?.sessions.length} sessions?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {one
                ? `"${deleting?.sessions[0]?.title || "New session"}" and its history are deleted for good, from the Claude app too. Archive it instead to keep it there.`
                : `Every session in ${deleting?.project?.name} and their history are deleted for good, from the Claude app too. Archive them instead to keep them there.`}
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
  );
}
