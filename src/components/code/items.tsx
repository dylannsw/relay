import { createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { IconSwap } from "@/components/icon-swap";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  IconAlertTriangle,
  IconArrowBackUp,
  IconBan,
  IconBraces,
  IconBrain,
  IconBrowser,
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconCircleCheck,
  IconCircleDashed,
  IconClock,
  IconCornerDownRight,
  IconFileText,
  IconHelpCircle,
  IconInfoCircle,
  IconListCheck,
  IconListDetails,
  IconPencil,
  IconPlayerStop,
  IconRobot,
  IconSearch,
  IconStack2,
  IconTerminal2,
  IconTool,
  IconX,
  type Icon,
} from "@tabler/icons-react";
import { toastError } from "@/lib/toast-error";
import { clockTime, daysAgo, fullDate } from "@/format";
import { ShrinkWrap } from "@/components/shrink-wrap";
import { CodeBlockCopyButton } from "@/components/ui/code-block";
import { api } from "@/api";
import { openPicture } from "@/components/chats/glance";
import { splitFileRefs } from "./attach";
import { FileTile } from "./file-tile";
import { setMode } from "@/agent/store";
import { Message, MessageContent } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { DotLoader, type DotPattern } from "@/components/ui/dot-loader";
import { Spinner } from "@/components/ui/spinner";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SidebarHoverPill } from "@/components/sidebar-hover-pill";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import { cn } from "@/lib/utils";
import type { AgentAnswer, AgentItem, AgentQuestion, AgentThinkingItem, AgentToolItem, ChangedFile, TurnSnapshots } from "@/agent/types";
import { FileIcon } from "./file-icon";
import { CodeSection, DiffStat, FileDiff, diffStat, langOf, rowsFromPatch, rowsFromStrings, type DiffRow } from "./code-view";
import { Markdown } from "./markdown";
import { Visual, isVisual } from "./visual";
import { ArtifactCard, ArtifactCards, artifactCards } from "./artifact-card";
import { actionLabel, appLabel, batchActions, shortName, summarize, type Segment } from "./tool-labels";
import { Tip } from "@/components/tip";

const TOOL_ICONS: Record<string, Icon> = {
  Bash: IconTerminal2,
  Read: IconFileText,
  Write: IconPencil,
  Edit: IconPencil,
  MultiEdit: IconPencil,
  NotebookEdit: IconPencil,
  Grep: IconSearch,
  Glob: IconSearch,
  WebFetch: IconBrowser,
  WebSearch: IconBrowser,
  Agent: IconRobot,
  Task: IconRobot,
  TodoWrite: IconListCheck,
};

function answer(item: AgentToolItem, a: AgentAnswer) {
  if (!item.approval) return;
  api.agent.answer(item.sessionId, item.approval.requestId, a).catch((e) => toastError(e));
}

/** The session's project folder, so paths inside it show relative to it. */
const ProjectPath = createContext<string | undefined>(undefined);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `text` with the project folder taken off its paths, in Windows, forward-slash and Git Bash spellings. */
function useShorten() {
  const root = useContext(ProjectPath);
  return useMemo(() => {
    if (!root) return (t: string) => t;
    const win = root.replace(/[\\/]+$/, "");
    const fwd = win.replace(/\\/g, "/");
    const bash = fwd.replace(/^([A-Za-z]):/, (_, d: string) => `/${d.toLowerCase()}`);
    const alts = [...new Set([win, fwd, bash])].map(escapeRe).join("|");
    const inside = new RegExp(`(?:${alts})[\\\\/]`, "gi");
    const itself = new RegExp(`(?:${alts})(?![\\w-])`, "gi");
    return (t: string) => t.replace(inside, "").replace(itself, ".");
  }, [root]);
}

/** `mcp__server__do_thing` → "Do thing"; built-in tools keep their names. */
const toolName = (name: string) => {
  if (!name.startsWith("mcp__")) return name;
  const last = name.split("__").pop() ?? name;
  const words = last.replace(/[_-]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** Tool calls that show on their own, never folded into a group: they ask you something, or draw a visual. */
const standsAlone = (it: AgentToolItem) =>
  it.name === "AskUserQuestion" || it.name === "ExitPlanMode" || it.approval?.state === "pending" || isVisual(it);

/**
 * Claude's task list tools: drawn as the task box (TaskBox), never as lines. The last two are the
 * Claude app's own, in conversations started there.
 */
const APP_PLAN = "mcp__ccd_turn__update_plan";
const APP_WRAP_UP = "mcp__ccd_turn__wrap_up";
const TASK_TOOLS = new Set(["TodoWrite", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet", APP_PLAN, APP_WRAP_UP]);
const isTaskTool = (it: AgentItem) => it.kind === "tool" && TASK_TOOLS.has(it.name);

/** What a group holds: tool calls, and Claude's thinking between them. */
type Step = AgentToolItem | AgentThinkingItem;
const isTool = (it: AgentItem): it is AgentToolItem => it.kind === "tool";

type Entry =
  | { kind: "item"; item: AgentItem }
  | { kind: "group"; id: string; steps: Step[] }
  /** The files a finished turn changed, under its last reply. */
  | { kind: "changes"; id: string; files: TurnFile[]; snapshots?: TurnSnapshots }
  /** The Claude app's wrap-up from the conversation's last turn: its recap, question and answers. */
  | { kind: "followUp"; item: AgentToolItem }
  /** A finished turn's work before its reply, folded into one line (foldWork). */
  | { kind: "work"; id: string; entries: Entry[]; ms: number | null };

/** A row of the changed-files card. `stat` is null for a binary file. */
type TurnFile = { path: string; stat: { added: number; removed: number } | null; created?: boolean };

/**
 * A turn's changed files. A turn run in Relay inside a git repository has them from git, counting
 * every change and ignoring line-ending flips; other turns add up what their tool calls changed.
 */
function turnFiles(fromGit: ChangedFile[] | null, edits: AgentToolItem[]): TurnFile[] {
  if (fromGit?.length) return fromGit.map((f) => ({ path: f.path, stat: f.added === null || f.removed === null ? null : { added: f.added, removed: f.removed }, created: f.created }));
  const by = new Map<string, TurnFile>();
  for (const f of edits.flatMap(filesOf)) {
    const was = by.get(f.path);
    by.set(f.path, was ? { ...was, stat: addStats([was.stat, f.stat]), created: was.created || f.created } : f);
  }
  return [...by.values()];
}

/** The files one tool call changed: an edit's own, or those Claude Code found a shell command changed. */
function filesOf(item: AgentToolItem): TurnFile[] {
  if (item.files?.length) return item.files.map((f) => ({ path: f.path, stat: f.added === null || f.removed === null ? null : { added: f.added, removed: f.removed }, created: f.created }));
  const stat = EDIT_TOOLS.includes(item.name) ? editStat(item) : null;
  if (!stat) return [];
  // Claude's Write answers "File created successfully" for a file that wasn't there.
  return [{ path: str(item.input?.file_path ?? item.input?.notebook_path), stat, created: item.name === "Write" && /created successfully/i.test(item.output ?? "") }];
}

/**
 * Runs of tool calls, with the thinking before each, become one group, as in the Claude app; a tool
 * call alone is its own line, and so is thinking that no tool call follows. A turn that has
 * ended (the next message is yours, or it's the last and nothing runs) ends with the files it
 * changed, and the last one with its wrap-up.
 */
function entries(items: AgentItem[], running: boolean): Entry[] {
  const out: Entry[] = [];
  // Published pages show as cards, on their own like visuals.
  const cards = artifactCards(items).ids;
  let run: Step[] = [];
  let edits: AgentToolItem[] = [];
  let fromGit: ChangedFile[] | null = null;
  let snapshots: TurnSnapshots | undefined;
  let wrapUp: AgentToolItem | null = null;
  const flush = () => {
    const end = run.map(isTool).lastIndexOf(true) + 1;
    const steps = run.slice(0, end);
    const after = run.slice(end).filter((it) => it.kind === "thinking");
    if (steps.length === 1) out.push({ kind: "item", item: steps[0] });
    else if (steps.length) out.push({ kind: "group", id: steps[0].id, steps });
    if (after.length) out.push({ kind: "item", item: joinThoughts(after) });
    run = [];
  };
  const endTurn = () => {
    flush();
    const files = turnFiles(fromGit, edits);
    if (files.length) out.push({ kind: "changes", id: `changes-${out.length}`, files, snapshots });
    edits = [];
    fromGit = null;
    snapshots = undefined;
  };
  for (const it of items) {
    if (it.kind === "user") {
      endTurn();
      wrapUp = null;
    }
    if (it.kind === "changes") {
      fromGit = it.files;
      // Without files from git, the card lists what the tools changed, which isn't in the snapshots.
      snapshots = it.files.length ? it.snapshots : undefined;
      continue;
    }
    if (it.kind === "tool") edits.push(it);
    if (it.kind === "tool" && it.name === APP_WRAP_UP && !it.isError) wrapUp = it;
    if (isTaskTool(it)) continue;
    if (it.kind === "thinking" || (it.kind === "tool" && !standsAlone(it) && !cards.has(it.id))) run.push(it);
    // Empty text between tool calls shows nothing, so it doesn't break a run.
    else if (it.kind === "text" && !it.text.trim()) continue;
    else {
      flush();
      out.push({ kind: "item", item: it });
    }
  }
  if (running) flush();
  else {
    endTurn();
    if (wrapUp) out.push({ kind: "followUp", item: wrapUp });
  }
  return foldWork(out, running, cards);
}

/** A question you answered: it shows as a card (AnswerCard). */
const isAnswered = (it: AgentItem) => it.kind === "tool" && it.name === "AskUserQuestion" && it.approval?.state === "allowed";

/** Thoughts with nothing between them, as one. */
const joinThoughts = (run: AgentThinkingItem[]): AgentThinkingItem => ({
  ...run[run.length - 1],
  id: run[0].id,
  text: run.map((t) => t.text).filter(Boolean).join("\n\n"),
  durationMs: run.every((t) => t.durationMs !== null) ? run.reduce((n, t) => n + (t.durationMs ?? 0), 0) : null,
});

/**
 * Each finished turn's work, folded into one line so the conversation reads as your messages and
 * Claude's replies: everything between your message and Claude's last reply (steps, the lines it
 * wrote while working). The reply and what follows it (changed files, the follow-up, a stop or
 * error) stay out. A turn still going stays open, so you can watch it; one with a single entry of
 * work has nothing to fold.
 */
function foldWork(list: Entry[], running: boolean, cards: Set<string>): Entry[] {
  const out: Entry[] = [];
  let turn: Entry[] = [];
  let start: number | null = null;
  const close = (finished: boolean) => {
    let reply = -1;
    for (let i = turn.length - 1; i >= 0 && reply < 0; i--) {
      const e = turn[i];
      if (e.kind === "item" && e.item.kind === "text") reply = i;
    }
    // With no reply, the work runs up to the turn's end.
    const end = reply >= 0 ? reply : turn.findIndex((e) => e.kind === "changes" || e.kind === "followUp" || (e.kind === "item" && e.item.kind === "turnEnd"));
    const work = turn.slice(0, end < 0 ? turn.length : end);
    // Visuals are what the turn made, not how, and your answers are yours: they stay out of the
    // fold, under it, always in view as in the Claude app.
    const kept = work.filter((e) => e.kind === "item" && (isVisual(e.item) || cards.has(e.item.id) || isAnswered(e.item)));
    const steps = work.filter((e) => !kept.includes(e));
    if (finished && steps.length > 1) out.push({ kind: "work", id: `work-${entryId(steps[0])}`, entries: steps, ms: turnTime(turn, start) }, ...kept, ...turn.slice(work.length));
    else out.push(...turn);
    turn = [];
  };
  for (const e of list) {
    if (e.kind === "item" && e.item.kind === "user") {
      close(true);
      start = e.item.createdAt || null;
      out.push(e);
    } else turn.push(e);
  }
  close(!running);
  return out;
}

/**
 * How long a finished turn worked: Claude Code's own count when the turn ended in Relay, otherwise
 * from your message to the turn's last step or reply (a conversation from the Claude app).
 */
function turnTime(turn: Entry[], start: number | null): number | null {
  const end = turn.find((e) => e.kind === "item" && e.item.kind === "turnEnd");
  if (end?.kind === "item" && end.item.kind === "turnEnd" && end.item.durationMs > 0) return end.item.durationMs;
  if (!start) return null;
  const at = turn.flatMap((e) =>
    e.kind === "group" ? e.steps : e.kind === "changes" || e.kind === "work" ? [] : [e.item],
  ).map((it) => it.createdAt);
  const last = Math.max(0, ...at);
  return last > start ? last - start : null;
}

/** "45s", "3m 12s", "1h 4m". */
const durationText = (ms: number) => {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
};

const entryId = (e: Entry): string => (e.kind === "item" || e.kind === "followUp" ? e.item.id : e.id);

/** Every tool call in some entries, groups opened up. */
const toolsIn = (list: Entry[]): AgentToolItem[] =>
  list.flatMap((e) => (e.kind === "group" ? e.steps.filter(isTool) : e.kind === "item" && e.item.kind === "tool" ? [e.item] : []));

export type TaskStatus = "pending" | "in_progress" | "completed";
export type Task = { id: string; text: string; status: TaskStatus; activeForm?: string };

/**
 * Claude's task list as it stands after these items. Claude Code keeps it with TaskCreate and
 * TaskUpdate (the default), or, with its task tools turned off, rewrites it whole with TodoWrite.
 * A created task's number only comes back in TaskCreate's result ("Task #3 created…").
 * Conversations from the Claude app keep it with the app's own tool instead: the whole list
 * (`items`), or a step on (`advance`), or steps by number (`done`, `start`); its wrap-up ticks
 * off the rest.
 */
export function taskList(items: AgentItem[]): Task[] {
  let tasks: Task[] = [];
  for (const it of items) {
    if (it.kind !== "tool" || it.isError || !TASK_TOOLS.has(it.name)) continue;
    const input = (it.input ?? {}) as Record<string, unknown>;
    if (it.name === "TodoWrite" && Array.isArray(input.todos)) {
      tasks = (input.todos as Record<string, unknown>[]).map((t, i) => ({
        id: String(i),
        text: str(t.content),
        status: (t.status as TaskStatus) ?? "pending",
        activeForm: str(t.activeForm) || undefined,
      }));
    } else if (it.name === APP_PLAN) {
      if (Array.isArray(input.items)) {
        tasks = (input.items as Record<string, unknown>[]).map((t, i) => ({
          id: String(i),
          text: str(t.content),
          status: (t.status as TaskStatus) ?? "pending",
        }));
      } else {
        const set = (i: number, status: TaskStatus) => {
          if (tasks[i]) tasks[i] = { ...tasks[i], status };
        };
        tasks = [...tasks];
        if (input.advance === true) {
          const at = tasks.findIndex((t) => t.status === "in_progress");
          if (at >= 0) set(at, "completed");
          const next = tasks.findIndex((t) => t.status === "pending");
          if (next >= 0) set(next, "in_progress");
        }
        if (Array.isArray(input.done)) for (const n of input.done) set(Number(n) - 1, "completed");
        if (typeof input.start === "number") set(input.start - 1, "in_progress");
      }
    } else if (it.name === APP_WRAP_UP) {
      tasks = tasks.map((t) => ({ ...t, status: "completed" }));
    } else if (it.name === "TaskCreate") {
      const id = /Task #(\w+) created/.exec(it.output ?? "")?.[1];
      // Claude Code keeps finished tasks in the list; once every one is done, the next one starts
      // a new list, as TodoWrite and the Claude app do, so an old job's steps don't pile up.
      if (id && tasks.length && tasks.every((t) => t.status === "completed")) tasks = [];
      if (id) tasks.push({ id, text: str(input.subject), status: "pending", activeForm: str(input.activeForm) || undefined });
    } else if (it.name === "TaskUpdate") {
      const id = str(input.taskId);
      if (input.status === "deleted") tasks = tasks.filter((t) => t.id !== id);
      else
        tasks = tasks.map((t) =>
          t.id !== id ? t : {
            ...t,
            status: (input.status as TaskStatus) ?? t.status,
            text: str(input.subject) || t.text,
            activeForm: str(input.activeForm) || t.activeForm,
          },
        );
    }
  }
  return tasks;
}

/**
 * What the live line takes in, as the Claude app does: the steps and thinking since Claude last
 * wrote something, finished ones included, so they show inside the live line rather than above it.
 * Empty when there are none (a reply streaming shows itself; a step waiting on you or one with a
 * card of its own stays in the list).
 */
function liveRun(items: AgentItem[]): Step[] {
  const run: Step[] = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (isTaskTool(it) || (it.kind === "text" && !it.text.trim() && !it.streaming)) continue;
    if (it.kind === "thinking" || (it.kind === "tool" && !it.approval && !standsAlone(it))) {
      run.unshift(it);
      continue;
    }
    break;
  }
  return run;
}

/** When the turn under way began: your last message, or null before there is one. */
function turnStart(items: AgentItem[]): number | null {
  for (let i = items.length - 1; i >= 0; i--) if (items[i].kind === "user") return items[i].createdAt || null;
  return null;
}

/**
 * The conversation's entries, with runs of tool calls folded into groups. With `live` (the turn
 * is going and nothing waits on you) the step Claude is on leaves the list for one live line at
 * the end, as in the Claude app, with the task box above it.
 */
/** Memoized: the page around it redraws on its own state (side panels, the composer). */
export const ItemList = memo(function ItemList({
  items,
  running,
  live = false,
  projectPath,
  onReply,
}: {
  items: AgentItem[];
  running: boolean;
  live?: boolean;
  projectPath?: string;
  /** A follow-up card's answer, sent as your next message. */
  onReply?: (text: string) => void;
}) {
  const run = useMemo(() => (live ? liveRun(items) : []), [items, live]);
  const list = useMemo(() => entries(run.length ? items.filter((it) => !(run as AgentItem[]).includes(it)) : items, running), [items, run, running]);
  // A task list belongs to its turn: once you send something new and Claude hasn't made a list
  // since, the old one is no longer pinned.
  const tasks = useMemo(() => {
    let from = 0;
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].kind === "user") {
        from = i + 1;
        break;
      }
    }
    return taskList(items.slice(from));
  }, [items]);
  const cards = useMemo(() => artifactCards(items), [items]);
  const last = items[items.length - 1];
  const streamingReply = last?.kind === "text" && last.streaming;
  const render = (e: Entry, last: boolean): ReactNode =>
    e.kind === "group" ? (
      // Only the last group can still be working.
      <ToolGroup key={e.id} steps={e.steps} running={running && last} />
    ) : e.kind === "changes" ? (
      <ChangedFiles key={e.id} files={e.files} snapshots={e.snapshots} />
    ) : e.kind === "followUp" ? (
      <FollowUp key={e.item.id} item={e.item} onReply={onReply} />
    ) : e.kind === "work" ? (
      // A finished turn's: nothing in it is still working.
      <WorkFold key={e.id} entries={e.entries} ms={e.ms}>
        {e.entries.map((x) => render(x, false))}
      </WorkFold>
    ) : (
      <ItemView key={e.item.id} item={e.item} running={running} />
    );
  return (
    <ProjectPath.Provider value={projectPath}>
      <ArtifactCards.Provider value={cards}>
      {list.map((e, i) => render(e, i === list.length - 1))}
      {live && tasks.some((t) => t.status !== "completed") && <TaskBox tasks={tasks} />}
      {live && !streamingReply && <LiveLine run={run} tasks={tasks} since={turnStart(items)} />}
      </ArtifactCards.Provider>
    </ProjectPath.Provider>
  );
});

/**
 * A finished turn's work as one line, closed: how long Claude worked ("Worked for 3m 12s", as the
 * Claude app sums up a turn) with the lines it changed. Without a time, what it did in a step
 * group's words. Open it for the work as it was, each step and line in place.
 */
function WorkFold({ entries, ms, children }: { entries: Entry[]; ms: number | null; children: ReactNode }) {
  const tools = useMemo(() => toolsIn(entries), [entries]);
  const stat = useMemo(() => sumStats(tools), [tools]);
  const messages = entries.filter((e) => e.kind === "item" && e.item.kind === "text").length;
  return (
    <Line>
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceIcon>
              <IconListDetails />
            </TraceIcon>
            <TraceTitle>
              {ms
                ? `Worked for ${durationText(ms)}`
                : tools.length
                ? groupSummary(tools).map((s, i) => (s.file ? <span key={i} className="text-foreground">{s.text}</span> : s.text))
                : plural(messages, "message", "messages")}
            </TraceTitle>
            {stat && (
              <TraceDescription>
                <DiffStat {...stat} />
              </TraceDescription>
            )}
          </TraceLine>
        </TraceCollapsibleTrigger>
        {/* The conversation's own rhythm inside: 12px between entries, lines in a row closer, unless one has pictures.
            No rule or indent: the steps line up with the line above. The content is 4px wider on
            each side than it looks, so a focus ring at its edge isn't cut off. */}
        <TraceCollapsibleContent className="m-0 border-l-0 px-1" style={{ marginInline: -4 }}>
          <div className="flex flex-col gap-3 pt-3 [&>[data-line='']:first-child]:-mt-1 [&>[data-line='']+[data-line='']]:-mt-1">{children}</div>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Line>
  );
}

/**
 * Seconds since `start`, ticking once a second; without one, since this first showed. The turn's
 * start comes from the conversation, so leaving and coming back doesn't restart the count.
 */
function useElapsed(start: number | null) {
  const [shown] = useState(() => Date.now());
  const since = start ?? shown;
  const [, tick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, []);
  return Math.max(0, Math.floor((Date.now() - since) / 1000));
}

const elapsedText = (s: number) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`);

/** The loader's pattern for each kind of step; related steps share one, and `stepPattern` covers the rest. */
const TOOL_PATTERNS: Record<string, DotPattern> = {
  Read: "drift",
  Grep: "drift",
  Glob: "drift",
  Edit: "drift",
  MultiEdit: "drift",
  NotebookEdit: "drift",
  Write: "token-stream",
  WebFetch: "embedding",
  WebSearch: "embedding",
  Agent: "lattice",
  Task: "lattice",
};

/** The loader's pattern for the step Claude is on, or between steps. */
function stepPattern(step: Step | null): DotPattern {
  if (!step) return "drift";
  if (step.kind === "thinking") return "flower-bloom";
  if (TOOL_PATTERNS[step.name]) return TOOL_PATTERNS[step.name];
  // Commands, and tools with no pattern of their own.
  if (!step.name.startsWith("mcp__")) return "tool-calling";
  // The only MCP tools with words of their own look at or work a page or screen.
  return appLabel(step) ? "vision-analyze" : "mcp-handshake";
}

/**
 * What Claude is doing right now, as one line that changes its words: "Thinking", "Running npm
 * test", or between steps the task it's on ("Running tests") or "Working". The time counts up
 * from when that began, and the loader beside it has a pattern for each kind of step. While a step runs
 * it opens to show it so far.
 */
function LiveLine({ run, tasks, since }: { run: Step[]; tasks: Task[]; since: number | null }) {
  const shorten = useShorten();
  const secs = useElapsed(since);
  // The latest step, in its running words even once done: Claude is still on it until it writes or moves on.
  const item = run[run.length - 1] ?? null;
  const task = tasks.find((t) => t.status === "in_progress");
  const pattern = stepPattern(item);
  const label =
    item?.kind === "thinking" ? "Thinking"
    : item?.kind === "tool" ? <ToolTitle item={item} state="input-available" />
    : task?.activeForm ?? "Working";
  const details =
    run.length > 1 ? run.map((it) => <StepRow key={it.id} item={it} running />)
    : item?.kind === "tool" ? toolDetails(item, shorten, true, false, false)?.node
    : item?.kind === "thinking" && item.text ? <Markdown text={item.text} streaming className="text-muted-foreground" />
    : null;
  const line = (
    <TraceLine status="running">
      <TraceIcon>
        <IconSwap><DotLoader key={pattern} pattern={pattern} className="text-foreground" /></IconSwap>
      </TraceIcon>
      <TraceTitle>{label}</TraceTitle>
      <TraceDescription>{elapsedText(secs)}</TraceDescription>
    </TraceLine>
  );
  return (
    <Line aria-live="polite">
      {details ? (
        <TraceCollapsible>
          <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
          <TraceCollapsibleContent className={run.length === 1 && item?.kind === "thinking" ? cn(PANEL_CONTENT, "pl-6") : PANEL_CONTENT}>
            {run.length === 1 && item?.kind === "thinking" ? details : <div className={cn(PANEL, "divide-y")}>{details}</div>}
          </TraceCollapsibleContent>
        </TraceCollapsible>
      ) : (
        line
      )}
    </Line>
  );
}

const TASK_ICON: Record<TaskStatus, ReactNode> = {
  pending: <IconCircleDashed className="size-4 text-muted-foreground" />,
  in_progress: <Spinner className="size-4 text-foreground" />,
  completed: <IconCircleCheck className="size-4 text-muted-foreground" />,
};

/** Claude's task list while it works, as the Claude app shows it: one row per task, the one it's on in full colour. */
function TaskBox({ tasks }: { tasks: Task[] }) {
  return (
    // Outlined, no fill, like the changed-files card.
    <div className="flex flex-col gap-2.5 overflow-hidden rounded-[10px] border px-3.5 py-3" aria-label="Claude's tasks">
      {tasks.map((t) => (
        <div key={t.id} className="flex items-center gap-2.5 text-sm">
          <span className="flex size-4 shrink-0 items-center justify-center"><IconSwap>{TASK_ICON[t.status]}</IconSwap></span>
          <span className={cn("min-w-0 truncate", t.status === "in_progress" ? "text-foreground" : "text-muted-foreground")}>{t.text}</span>
        </div>
      ))}
    </div>
  );
}

/** How many files the changed-files card lists before "Show N more", as in the Claude app. */
const FILES_SHOWN = 3;

/**
 * Opens a changed file (its full path, as Claude edited it) in the conversation's changes panel,
 * at that file: as that turn changed it when Relay has the turn's snapshots, else among the
 * uncommitted changes. Without it, a changed file's row does nothing.
 */
export const OpenChange = createContext<((path: string, line?: number, turn?: TurnSnapshots) => void) | null>(null);

/**
 * The files a turn changed, as the Claude app lists them under its last reply: "Edited N files",
 * a row per file (its type's icon, its name, the lines added and removed), the first three and
 * "Show N more". A row opens the file in the changes panel.
 */
function ChangedFiles({ files, snapshots }: { files: TurnFile[]; snapshots?: TurnSnapshots }) {
  const shorten = useShorten();
  const openChange = useContext(OpenChange);
  const [more, setMore] = useState(false);
  const shown = more ? files : files.slice(0, FILES_SHOWN);
  const row = "flex w-full items-center gap-2.5 rounded-[4px] px-2 py-1.5 text-left outline-none hover:bg-tint-hover focus-visible:ring-3 focus-visible:ring-ring/50";
  return (
    // Outlined, no fill: the rows are the page's own.
    <div className="overflow-hidden rounded-[10px] border text-sm" aria-label="Changed files">
      <div className="border-b px-3.5 py-3">{files.length === 1 ? "Edited 1 file" : `Edited ${files.length} files`}</div>
      <div className="flex flex-col gap-1 p-1.5">
        {shown.map((f) => (
          <Tip key={f.path} label={f.created ? `${shorten(f.path)} · New file` : shorten(f.path)} align="start">
            <button type="button" className={row} onClick={() => openChange?.(f.path, undefined, snapshots)}>
              <FileIcon path={f.path} />
              <span className={cn("min-w-0 truncate", f.created && "text-success")}>{f.path.split(/[\\/]/).pop()}</span>
              {(f.stat || f.created) && (
                <span className="ml-auto flex shrink-0 gap-2 pl-2 tabular-nums">
                  {f.created && <span className="text-success">A</span>}
                  {f.stat && <DiffStat {...f.stat} />}
                </span>
              )}
            </button>
          </Tip>
        ))}
        {!more && files.length > FILES_SHOWN && (
          <button type="button" className={cn(row, "pl-[34px] text-muted-foreground hover:text-foreground")} onClick={() => setMore(true)}>
            Show {files.length - FILES_SHOWN} more
          </button>
        )}
      </div>
    </div>
  );
}

/** The Claude app's own buttons, as what Relay sends Claude instead (it can't press them). */
const APP_ACTIONS: Record<string, [string, string]> = {
  commit: ["Commit", "Commit these changes."],
  create_pr: ["Create PR", "Open a pull request for this."],
  verify: ["Verify", "Check that this works."],
  merge: ["Merge", "Merge the pull request."],
  fix_ci: ["Fix CI", "Fix the failing checks."],
  address_comments: ["Address comments", "Address the review comments."],
  resolve_conflicts: ["Resolve conflicts", "Resolve the merge conflicts."],
};

/**
 * The Claude app's next-step box, from its wrap-up, when it asks you something: what's now true,
 * the question and its answers. An answer goes as your next message; × puts it away.
 */
function FollowUp({ item, onReply }: { item: AgentToolItem; onReply?: (text: string) => void }) {
  const [closed, setClosed] = useState(false);
  const input = item.input ?? {};
  const recap = str(input.recap);
  const ask = str(input.ask);
  const actions = (Array.isArray(input.actions) ? (input.actions as { label?: string; action?: string }[]) : [])
    .map((a) => (a.action ? APP_ACTIONS[a.action] : a.label ? [a.label, a.label] : null))
    .filter((a): a is [string, string] => !!a);
  // As in the Claude app: with nothing for you to decide, the recap is only the session's status
  // there and no box is drawn.
  if (closed || !ask) return null;
  return (
    <div className={cn(PANEL, "relative space-y-3 py-3 pr-11 pl-3.5 text-sm")} aria-label="Next step">
      <Button variant="ghost" size="icon-sm" aria-label="Dismiss" className="absolute top-2 right-2" onClick={() => setClosed(true)}>
        <IconX />
      </Button>
      {recap && <p className="text-muted-foreground">{recap}</p>}
      {ask && <p>{ask}</p>}
      {onReply && actions.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {actions.map(([label, text], i) => (
            <Button
              key={label}
              size="sm"
              variant={i === 0 ? "default" : "secondary"}
              onClick={() => {
                onReply(text);
                setClosed(true);
              }}
            >
              {label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "a file" / "3 files", as the Claude app counts. */
const counted = (one: string, many: string) => (n: number) => (n === 1 ? one : `${n} ${many}`);
const FILES = counted("a file", "files");

/** A kind of step in the Claude app's words: its verb, and what it counts ("3 commands"). */
type Kind = {
  key: string;
  verb: string;
  meta?: (n: number) => string;
  /** Counts distinct files, and up to how many the summary names ("edited items.tsx and api.ts"). */
  files?: number;
};

/** The Claude app's words for each built-in kind of step. Kinds without a count repeat as "searched code 3 times". */
const KINDS: Record<string, Kind> = {
  Read: { key: "read", verb: "read", meta: FILES, files: 1 },
  Edit: { key: "edit", verb: "edited", meta: FILES, files: 2 },
  MultiEdit: { key: "edit", verb: "edited", meta: FILES, files: 2 },
  NotebookEdit: { key: "notebook", verb: "edited", meta: counted("a notebook", "notebooks"), files: 1 },
  Bash: { key: "bash", verb: "ran", meta: counted("a command", "commands") },
  PowerShell: { key: "bash", verb: "ran", meta: counted("a command", "commands") },
  Grep: { key: "grep", verb: "searched code" },
  Glob: { key: "glob", verb: "searched for files" },
  WebSearch: { key: "websearch", verb: "searched the web" },
  WebFetch: { key: "webfetch", verb: "fetched", meta: counted("a page", "pages") },
  Agent: { key: "agent", verb: "ran", meta: counted("a subagent", "subagents") },
  Task: { key: "agent", verb: "ran", meta: counted("a subagent", "subagents") },
};

const CREATE: Kind = { key: "create", verb: "created", meta: FILES, files: 2 };

/** A Write that made the file is "created"; one over an existing file, "edited", as the app counts it. */
const writeKind = (t: AgentToolItem): Kind => (/created successfully/i.test(t.output ?? "") ? CREATE : KINDS.Edit);

const FILE_TOOLS = ["Read", "Edit", "MultiEdit", "Write", "NotebookEdit"];

const baseName = (path: string) => path.split(/[\\/]/).pop() || path;

/**
 * "Ran 3 commands, edited items.tsx": what a run of tool calls did, in the Claude app's words.
 * Each kind once, in the order it first came; a batch counts as its actions (tool-labels.ts).
 */
function groupSummary(tools: AgentToolItem[]): Segment[] {
  const parts = new Map<string, { kind: Kind; ids: Set<string>; n: number; failed: number }>();
  const add = (kind: Kind, id: string, failed: boolean, steps = 1) => {
    const p = parts.get(kind.key) ?? { kind, ids: new Set<string>(), n: 0, failed: 0 };
    p.ids.add(id);
    p.n += steps;
    p.failed += +failed;
    parts.set(kind.key, p);
  };
  for (const t of tools) {
    const actions = batchActions(t);
    if (actions) {
      actions.forEach((a, i) => {
        const word = actionLabel(a.name, a.input, null)?.word ?? "used a tool";
        add({ key: `label:${word}`, verb: word }, `${t.id}:${i}`, false);
      });
      continue;
    }
    // A command that changed files is an edit, as the app counts it; one that failed is both.
    if (t.files?.length) {
      t.files.forEach((f, i) => add(f.created ? CREATE : KINDS.Edit, f.path, false, i ? 0 : 1));
      if (!t.isError) continue;
    }
    const kind = t.name === "Write" ? writeKind(t) : KINDS[t.name];
    if (kind) {
      add(kind, kind.files ? str(t.input?.file_path ?? t.input?.notebook_path) || t.id : t.id, t.isError);
      continue;
    }
    const l = appLabel(t);
    add(l ? { key: `label:${l.word}`, verb: l.word } : { key: "tool", verb: "used", meta: counted("a tool", "tools") }, t.id, t.isError);
  }
  return summarize(
    [...parts.values()].map(({ kind, ids, n, failed }) => {
      const named = kind.files && ids.size <= kind.files ? [...ids].map(baseName) : undefined;
      return {
        words: named ? kind.verb : kind.meta ? `${kind.verb} ${kind.meta(kind.files ? ids.size : n)}` : kind.verb,
        files: named,
        // Words without a count say how often instead.
        times: kind.meta ? 1 : n,
        n,
        failed,
      };
    }),
  );
}

/** Our tool call's state, in the AI SDK's terms that shadcn's Tool maps to a line. */
function toolState(item: AgentToolItem, running: boolean) {
  const a = item.approval;
  if (a?.state === "pending") return "approval-requested";
  if (a && a.state !== "allowed") return "output-denied";
  if (item.isError) return "output-error";
  if (item.output === null && running) return "input-available";
  return "output-available";
}

/** Each tool's verb: while it runs, once done, and after "Failed to" or "Allow Claude to". */
const VERBS: Record<string, [string, string, string]> = {
  Bash: ["Running", "Ran", "run"],
  Read: ["Reading", "Read", "read"],
  Edit: ["Editing", "Edited", "edit"],
  MultiEdit: ["Editing", "Edited", "edit"],
  NotebookEdit: ["Editing", "Edited", "edit"],
  Write: ["Writing", "Wrote", "write"],
  Grep: ["Searching for", "Searched for", "search for"],
  Glob: ["Finding", "Found", "find"],
  WebFetch: ["Fetching", "Fetched", "fetch"],
  WebSearch: ["Searching the web for", "Searched the web for", "search the web for"],
  Agent: ["Running an agent:", "Ran an agent:", "run an agent:"],
  Task: ["Running an agent:", "Ran an agent:", "run an agent:"],
  TodoWrite: ["Updating the todo list", "Updated the todo list", "update the todo list"],
};

function verbs(name: string): [string, string, string] {
  if (VERBS[name]) return VERBS[name];
  const n = toolName(name);
  return [`Using ${n}`, `Used ${n}`, `use ${n}`];
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Everything opens the same way, as in the Claude app: under its line, one card with its
 * sections split by hairlines. Code inside it is flat, so the card is the only frame.
 */
const PANEL = "card-rim overflow-hidden rounded-[10px] border bg-card";
/** A line's opened content without Trace's indent rule: the panel is the frame. */
const PANEL_CONTENT = "mt-1.5 mb-0 ml-0 border-l-0 pr-0 pl-0";

/**
 * A line in the conversation (tool calls, thinking, notices). Lines in a row sit closer
 * together than the gap between replies (conversation.tsx), except one with `pictures` at its end,
 * which is as tall as they are.
 */
function Line({ pictures = false, ...props }: ComponentProps<typeof Trace> & { pictures?: boolean }) {
  return <Trace data-line={pictures ? "pictures" : ""} {...props} />;
}

/** The height of a line with pictures at its end: theirs (Thumbnails). */
const PICTURE_LINE = "min-h-7";

/** The line's sentence, in the tense of the call's state, as shadcn's Tool writes it. */
function ToolTitle({ item, state, prefix }: { item: AgentToolItem; state: string; prefix?: string }) {
  const shorten = useShorten();
  // A step the Claude app words itself ("Captured page", "Resized browser to 1300 x 850").
  const l = prefix ? null : appLabel(item);
  if (l) {
    const words = state === "input-available" ? l.running : state === "output-error" || state === "output-denied" ? l.failed : l.done;
    return <span>{l.object ? `${words} ${l.object}` : words}</span>;
  }
  const [present, past, base] =
    item.name !== "Write" ? verbs(item.name)
    : /created successfully/i.test(item.output ?? "") ? ["Creating", "Created", "create"]
    : item.output ? ["Editing", "Edited", "edit"]
    : ["Writing", "Wrote", "write"];
  // A file step names just the file, brighter, as the Claude app does ("Created tool-labels.ts");
  // a search in one place names the place.
  const file = FILE_TOOLS.includes(item.name) ? str(item.input?.file_path ?? item.input?.notebook_path) : "";
  const place = item.name === "Grep" ? str(item.input?.path) : "";
  if ((file || place) && !prefix) {
    const lead = state === "input-available" ? present : state === "output-error" ? `Failed to ${base}` : state === "output-denied" ? `Didn't ${base}` : past;
    return (
      <span>
        {cap(lead)} <span className="text-foreground">{file ? baseName(file) : place}</span>
      </span>
    );
  }
  const target = item.name === "TodoWrite" ? "" : shorten(item.summary);
  const lead =
    prefix ? `${prefix} ${base}`
    : state === "input-available" ? present
    : state === "output-error" ? `Failed to ${base}`
    : state === "output-denied" ? `Didn't ${base}`
    : past;
  return (
    <span>
      {cap(lead)}
      {/* The path or command in the line's own font and size, so the line reads as one sentence. */}
      {target && <> {target}</>}
      {prefix && "?"}
    </span>
  );
}

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : JSON.stringify(v, null, 2));

/** "(412 lines)": the short output Read sends instead of the file. */
const lineCount = (out: string | null) => /^\((\d+) lines?\)$/.exec(out?.trim() ?? "")?.[1];

const EDIT_TOOLS = ["Edit", "MultiEdit", "Write", "NotebookEdit"];

type Stat = { added: number; removed: number };

/** Lines a file change added and removed, or null when it isn't one (or it failed). */
function editStat(item: AgentToolItem): Stat | null {
  const input = item.input ?? {};
  // A command can fail after it changed files.
  if (item.files?.length) return addStats(filesOf(item).map((f) => f.stat));
  if (item.isError) return null;
  if (item.patch?.length) {
    const lines = item.patch.flatMap((h) => h.lines);
    return { added: lines.filter((l) => l[0] === "+").length, removed: lines.filter((l) => l[0] === "-").length };
  }
  if (item.name === "Edit" && typeof input.old_string === "string") return diffStat(input.old_string, str(input.new_string));
  if (item.name === "MultiEdit" && Array.isArray(input.edits)) {
    const stats = (input.edits as { old_string?: string; new_string?: string }[]).map((e) => diffStat(str(e.old_string), str(e.new_string)));
    return { added: stats.reduce((n, s) => n + s.added, 0), removed: stats.reduce((n, s) => n + s.removed, 0) };
  }
  // Its last line break isn't a line of its own, as the diff draws it.
  if (item.name === "Write" && typeof input.content === "string") return { added: input.content.replace(/\n$/, "").split("\n").length, removed: 0 };
  return null;
}

/** Several counts as one, or null when none is known. */
function addStats(all: (Stat | null)[]): Stat | null {
  const stats = all.filter((s) => s !== null);
  return stats.length ? { added: stats.reduce((n, s) => n + s.added, 0), removed: stats.reduce((n, s) => n + s.removed, 0) } : null;
}

/** Lines added and removed across several tool calls, or null if none changed a file. */
const sumStats = (tools: AgentToolItem[]) => addStats(tools.map(editStat));

/** The secondary text after a line's title: lines changed, or a file's length. */
function toolDescription(item: AgentToolItem): ReactNode {
  const stat = editStat(item);
  if (stat) return <DiffStat {...stat} />;
  if (item.isError) return null;
  const lines = lineCount(item.output);
  if (lines) return plural(Number(lines), "line", "lines");
  return null;
}

/**
 * The file change a tool call makes, as File Diffs: from Claude Code's hunks once it has run (real
 * line numbers), otherwise from its input. A new file's lines are numbered from 1. Null when it
 * isn't a file change.
 */
function fileDiffs(item: AgentToolItem, shorten: (t: string) => string, flat: boolean, header = true, wrap = false): ReactNode[] | null {
  const input = item.input ?? {};
  const path = str(input.file_path ?? input.notebook_path);
  const diff = (key: string, rows: DiffRow[]) => <FileDiff key={key} file={shorten(path)} rows={rows} language={langOf(path)} flat={flat} header={header} wrap={wrap} />;
  if (item.patch?.length) return [diff("patch", rowsFromPatch(item.patch))];
  if (item.name === "Edit" && typeof input.old_string === "string") return [diff("diff", rowsFromStrings(input.old_string, str(input.new_string)))];
  if (item.name === "MultiEdit" && Array.isArray(input.edits)) {
    return (input.edits as { old_string?: string; new_string?: string }[]).map((e, i) => diff(`diff${i}`, rowsFromStrings(str(e.old_string), str(e.new_string))));
  }
  if (item.name === "Write" && typeof input.content === "string") {
    return [diff("content", input.content.replace(/\n$/, "").split("\n").map((text, i) => ({ type: "add", cur: i + 1, text })))];
  }
  return null;
}

/**
 * What a tool line shows when opened, or null when there's nothing more to see. `diffOnly`: it's
 * nothing but file diffs, which bring their own frame, so they needn't sit in a panel.
 */
function toolDetails(item: AgentToolItem, shorten: (t: string) => string, flat = true, row = false, header = true): { node: ReactNode; diffOnly: boolean } | null {
  const input = item.input ?? {};
  // A screenshot opens to just the picture, as in the Claude app: its input and the browser's
  // notes about tabs say nothing the picture doesn't.
  if (item.images?.length && shortName(item.name) === "computer" && ["screenshot", "zoom"].includes(str(input.action))) {
    return { node: <Pictures images={item.images} />, diffOnly: false };
  }
  const out = item.output !== null && item.output !== "" && !lineCount(item.output) ? shorten(item.output) : null;
  const parts: ReactNode[] = [];
  const diffs = fileDiffs(item, shorten, flat, header);
  if (diffs) {
    parts.push(...diffs);
  } else if (item.name === "Bash") {
    const cmd = str(input.command);
    // The line already shows a short command; a long or multi-line one gets its own block.
    if (cmd.includes("\n") || cmd.length > 80) parts.push(<CodeSection key="cmd" title="Command" icon={IconTerminal2} code={cmd} language="bash" wrap maxHeight="20rem" />);
  } else if (!["Read", "Grep", "Glob", "TodoWrite"].includes(item.name) && Object.keys(input).length) {
    parts.push(<CodeSection key="input" title="Input" icon={IconBraces} code={str(input)} language="json" maxHeight="20rem" />);
  }
  // The files a command changed, each under its name: the line above says what ran, not which.
  for (const f of item.files ?? []) {
    if (f.patch?.length) parts.push(<FileDiff key={`file:${f.path}`} file={shorten(f.path)} rows={rowsFromPatch(f.patch)} language={langOf(f.path)} flat={flat} />);
  }
  // A successful edit's "Edited" says nothing the line doesn't.
  const editDone = ["Edit", "MultiEdit", "Write", "NotebookEdit"].includes(item.name) && !item.isError;
  if (out && !editDone) {
    // In a group's row, output that's all there is goes without its header, as in Claude's app:
    // the row above already says what ran and whether it failed. With a command or input above
    // it, the headers tell the two apart.
    const alone = row && parts.length === 0;
    parts.push(
      <CodeSection
        key="out"
        header={!alone}
        title={item.isError ? "Error" : "Output"}
        icon={item.isError ? IconAlertTriangle : IconCornerDownRight}
        code={out}
        language={!item.isError && item.name === "Bash" ? "ansi" : "text"}
        wrap
        error={item.isError}
        maxHeight="20rem"
      />,
    );
  }
  if (item.images?.length) parts.push(<Pictures key="images" images={item.images} />);
  if (outcomeNote(item)) parts.push(<OutcomeRow key="note" item={item} />);
  // Sections of a panel: the caller puts them in one, unless they're only diffs.
  return parts.length ? { node: <>{parts}</>, diffOnly: !!diffs && parts.length === diffs.length } : null;
}

/**
 * What happened to a request once answered, when it wasn't simply allowed: a lead in the step
 * lines' grey and, when there is one, the reason in the text colour.
 */
function outcomeNote(item: AgentToolItem): { lead: string; reason?: string } | null {
  const a = item.approval;
  if (!a || a.state === "pending" || a.state === "allowed") return null;
  if (a.state === "cancelled") return { lead: "Expired before an answer" };
  if (a.requestId) return a.message ? { lead: "You denied this:", reason: a.message } : { lead: "You denied this" };
  return a.message ? { lead: "Not allowed:", reason: a.message } : { lead: "Not allowed in this mode" };
}

/** A line of text in a tool's panel, with the diff header's icon and padding (styles.css, .panel-row). */
function PanelRow({ icon: I, children }: { icon: Icon; children: ReactNode }) {
  return (
    <p className="panel-row">
      <I aria-hidden />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/** outcomeNote as a panel row. */
function OutcomeRow({ item }: { item: AgentToolItem }) {
  const note = outcomeNote(item);
  if (!note) return null;
  return (
    <PanelRow icon={item.approval?.state === "cancelled" ? IconClock : IconBan}>
      {note.lead}
      {note.reason && <> <strong>{note.reason}</strong></>}
    </PanelRow>
  );
}

/**
 * One tool call as a Trace line: "Ran npm test". It opens to a panel with the call's input and
 * output; file edits open to their diff. Put it inside a `Trace`, or with `row`, inside a group's
 * panel, where it's a full-width row and opens below itself in the same panel.
 */
function ToolLine({ item, running, row = false }: { item: AgentToolItem; running: boolean; row?: boolean }) {
  const state = toolState(item, running);
  const I = TOOL_ICONS[item.name] ?? IconTool;
  const shorten = useShorten();
  const status = state === "input-available" ? "running" : state === "output-error" ? "error" : undefined;
  const desc = toolDescription(item);
  // Opened on its own, a change that's only diffs shows them as their own cards; anything else, and
  // every row in a group's panel, has them flat inside the panel.
  // The line above already names the file and its counts, so its diffs go without a header.
  const own = toolDetails(item, shorten, false, false, false);
  const details = row || !own?.diffOnly ? toolDetails(item, shorten, true, row, false) : own;
  const pics = item.images ?? [];
  const line = (
    <TraceLine status={status} className={!row && pics.length ? PICTURE_LINE : undefined}>
      <TraceIcon>
        <I />
      </TraceIcon>
      <TraceTitle>
        <ToolTitle item={item} state={state} />
      </TraceTitle>
      {desc && <TraceDescription>{desc}</TraceDescription>}
      {/* In a group's panel, right after the line; on its own, at the column's far end. */}
      {row && <Thumbnails images={pics} />}
    </TraceLine>
  );
  const thumbs = !row && <Thumbnails images={pics} float />;
  // A row in a group's panel has the section headers' padding (styles.css, .file-diff-head), so its
  // icon sits in one column with theirs when it opens.
  if (!details) return row ? <div className="px-3.5 py-3">{line}</div> : <>{line}{thumbs}</>;
  return (
    <>
      <TraceCollapsible>
        <TraceCollapsibleTrigger className={row ? "w-full rounded-none px-3.5 py-3 focus-visible:ring-inset" : undefined}>{line}</TraceCollapsibleTrigger>
        <TraceCollapsibleContent className={row ? "m-0 border-l-0 p-0" : PANEL_CONTENT}>
          <div className={row ? "divide-y border-t" : details.diffOnly ? "space-y-2" : cn(PANEL, "divide-y")}>{details.node}</div>
        </TraceCollapsibleContent>
      </TraceCollapsible>
      {thumbs}
    </>
  );
}

/** The pictures a step sent back, full size in its opened panel. */
function Pictures({ images }: { images: string[] }) {
  return (
    <div className="flex flex-wrap gap-2 p-3">
      {images.map((src, i) => (
        <img key={i} src={src} alt="" className="max-h-80 max-w-full rounded-[6px] border object-contain" />
      ))}
    </div>
  );
}

/**
 * Small previews of pictures a step sent back, as in the Claude app. `float`: at the column's far
 * end, level with the line (its Line is `relative`), outside the line so its › stays by the words.
 */
function Thumbnails({ images, float = false }: { images: string[]; float?: boolean }) {
  if (!images.length) return null;
  return (
    <span className={cn("flex shrink-0 gap-1.5", float ? "pointer-events-none absolute top-0 right-0" : "ml-1")}>
      {images.map((src, i) => (
        <img key={i} src={src} alt="" className="h-7 w-11 rounded-[4px] border object-cover object-top" />
      ))}
    </span>
  );
}

/** A step in a group's panel. */
const StepRow = ({ item, running }: { item: Step; running: boolean }) =>
  item.kind === "tool" ? <ToolLine item={item} running={running} row /> : <ThinkingRow item={item} />;

/** Thinking in a group's panel, as the Claude app shows it there: its first words, opening to all of it. */
function ThinkingRow({ item }: { item: AgentThinkingItem }) {
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger className="w-full rounded-none px-3.5 py-3 focus-visible:ring-inset">
        <TraceLine status={item.streaming ? "running" : undefined}>
          <TraceIcon>
            <IconBrain />
          </TraceIcon>
          <TraceTitle>{firstWords(item.text) || "Thinking"}</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      {/* Lined up with the words above: the row's padding, icon and gap. */}
      <TraceCollapsibleContent className="m-0 border-l-0 pt-0 pr-3.5 pb-3 pl-[38px]">
        <Markdown text={item.text} streaming={item.streaming} className="text-muted-foreground" />
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

/** The start of a thought as plain text, for one line. */
const firstWords = (text: string) => text.slice(0, 300).replace(/[*`#]+/g, "").replace(/\s+/g, " ").trim();

/** A run of steps as one summary line (shadcn's Chain of Thought); open it for each one. */
function ToolGroup({ steps, running }: { steps: Step[]; running: boolean }) {
  const shorten = useShorten();
  const tools = steps.filter(isTool);
  const working = running && tools.some((t) => t.output === null && t.approval?.state !== "denied");
  const failed = tools.filter((t) => t.isError).length;
  const last = tools[tools.length - 1];
  const stat = sumStats(tools);
  // The latest pictures the steps sent back, as the Claude app shows them on the line.
  const pics = tools.flatMap((t) => t.images ?? []).slice(-2);
  return (
    <Line className="relative" pictures={pics.length > 0}>
      {/* Closed while it works too: the line says what it's doing now. */}
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine status={working ? "running" : undefined} className={pics.length ? PICTURE_LINE : undefined}>
            <TraceIcon>
              <IconStack2 />
            </TraceIcon>
            {/* Failures are in the words, "(1 failed)", as in the Claude app; a lone file's name is brighter. */}
            <TraceTitle>
              {groupSummary(tools).map((s, i) => (s.file ? <span key={i} className="text-foreground">{s.text}</span> : s.text))}
            </TraceTitle>
            {stat && !working && <TraceDescription><DiffStat {...stat} /></TraceDescription>}
            {/* While it works, what it's doing now. */}
            {working && !failed && <TraceDescription>{`${toolName(last.name)} ${shorten(last.summary)}`.slice(0, 60)}</TraceDescription>}
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className={PANEL_CONTENT}>
          <div className={cn(PANEL, "divide-y")}>
            {steps.map((s) => (
              <StepRow key={s.id} item={s} running={running} />
            ))}
          </div>
        </TraceCollapsibleContent>
      </TraceCollapsible>
      <Thumbnails images={pics} float />
    </Line>
  );
}

/** Claude's thinking (shadcn's Reasoning): "Thinking" while it streams, then "Thought for 4s" (or, without a time, the Claude app's "Thought process"); open it to read it. */
function Thinking({ item }: { item: AgentThinkingItem }) {
  const secs = item.durationMs ? Math.max(1, Math.round(item.durationMs / 1000)) : null;
  const line = (
    <TraceLine status={item.streaming ? "running" : undefined}>
      <TraceIcon>
        <IconBrain />
      </TraceIcon>
      <TraceTitle>{item.streaming ? "Thinking" : secs ? `Thought for ${secs}s` : "Thought process"}</TraceTitle>
    </TraceLine>
  );
  // Nothing to open until the first words arrive.
  if (!item.text) return <Line>{line}</Line>;
  return (
    <Line>
      <TraceCollapsible>
        <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
        {/* No box: the thoughts as plain grey text, lined up with the line's title. */}
        <TraceCollapsibleContent className={cn(PANEL_CONTENT, "pl-6")}>
          <Markdown text={item.text} streaming={item.streaming} className="text-muted-foreground" />
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Line>
  );
}

type UserItem = Extract<AgentItem, { kind: "user" }>;

/** How far a rewind goes back, as Claude Code's /rewind offers it. */
export type RewindHow = "both" | "conversation" | "code";

const REWIND_LABELS: Record<RewindHow, string> = {
  both: "Restore Code and Conversation",
  conversation: "Restore Conversation",
  code: "Restore Code",
};

/**
 * What your messages' hover row can do beyond Copy: rewind the session to just before one, or edit
 * one and send it again from there. Null where it can't (a Codex session, or while Claude works).
 */
export const UserMessageActions = createContext<{
  rewind: (item: UserItem, how: RewindHow) => Promise<void>;
  /** Rewinds code and conversation to before `item`, then sends `text` (with its pictures and files) in its place. */
  edit: (item: UserItem, text: string) => Promise<void>;
} | null>(null);

/** "2:14 PM" today; on other days how long ago ("Yesterday", "3 days ago", "2 weeks ago"). The full date is its tooltip. */
function messageTime(ms: number) {
  return daysAgo(ms) ?? clockTime(ms);
}

/**
 * Something you sent: its pictures and files, its bubble, and under it, on hover, when you sent it
 * and Rewind, Edit and Copy, as the Claude app has them. Edit turns the bubble into a box to change
 * it in; sending that rewinds to before it and sends the new text in its place.
 */
function UserMessage({ item }: { item: UserItem }) {
  const actions = useContext(UserMessageActions);
  // Files sent as @"path" show as tiles, not as the path.
  const { text, files } = splitFileRefs(item.text ?? "");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const rewind = async (how: RewindHow) => {
    if (!actions) return;
    setBusy(true);
    try {
      await actions.rewind(item, how);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    // As wide as a Telegram bubble may be, with room above and below so it stands apart from Claude's replies.
    <Message from="user" className={cn("group/user mt-4 mb-1 max-w-[min(78%,40rem)] first:mt-0", editing && "max-w-[min(100%,40rem)]")}>
      {/* Attached pictures: one height, each as wide as its shape, wrapping onto more lines. Other files as squares of that height. */}
      {(!!item.images?.length || files.length > 0) && (
        <div className="flex flex-wrap justify-end gap-1.5">
          {item.images?.map((src, i) => (
            <button key={i} type="button" className="block cursor-zoom-in rounded-[10px] outline-hidden focus-visible:ring-1 focus-visible:ring-ring" onClick={(e) => openPicture(e.currentTarget.querySelector("img")!)}>
              <img src={src} alt="Attached picture" className="h-28 max-w-56 rounded-[10px] border object-cover" />
            </button>
          ))}
          {files.map((path, i) => (
            <FileTile key={path + i} path={path} className="size-28 rounded-[10px]" />
          ))}
        </div>
      )}
      {editing && actions ? (
        <EditBox
          initial={text}
          onCancel={() => setEditing(false)}
          onSend={async (t) => {
            await actions.edit(item, t);
            setEditing(false);
          }}
        />
      ) : (
        text && (
          <MessageContent className="bubble-in whitespace-pre-wrap">
            <ShrinkWrap watch={text}>{text}</ShrinkWrap>
          </MessageContent>
        )
      )}
      {!editing && (
        // Kept in the layout, faded out, so hovering doesn't shift the conversation. Stays up while
        // its menu is open or a rewind is under way.
        <div
          className={cn(
            "-mt-1 flex items-center justify-end gap-px opacity-0 transition-opacity duration-150 group-hover/user:opacity-100 focus-within:opacity-100",
            (menuOpen || busy) && "opacity-100",
          )}
        >
          {!!item.createdAt && (
            <Tip label={fullDate(item.createdAt)} align="end">
              <time className="mr-1 text-xs text-muted-foreground tabular-nums" dateTime={new Date(item.createdAt).toISOString()}>
                {messageTime(item.createdAt)}
              </time>
            </Tip>
          )}
          {actions && (
            <>
              <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
                <Tip label="Rewind to here" align="end">
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon-2xs" className="text-muted-foreground [&_svg:not([class*='size-'])]:size-3.5" aria-label="Rewind to here" disabled={busy}>
                      <IconSwap>{busy ? <Spinner /> : <IconArrowBackUp />}</IconSwap>
                    </Button>
                  </DropdownMenuTrigger>
                </Tip>
                <DropdownMenuContent side="bottom" align="end" className="w-max">
                  {(Object.keys(REWIND_LABELS) as RewindHow[]).map((how) => (
                    <DropdownMenuItem key={how} onSelect={() => void rewind(how)}>
                      {REWIND_LABELS[how]}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
              <Tip label="Edit" align="end">
                <Button variant="ghost" size="icon-2xs" className="text-muted-foreground [&_svg:not([class*='size-'])]:size-3.5" aria-label="Edit" disabled={busy} onClick={() => setEditing(true)}>
                  <IconPencil />
                </Button>
              </Tip>
            </>
          )}
          <CodeBlockCopyButton value={text} size="icon-2xs" className="text-muted-foreground [&_svg:not([class*='size-'])]:size-3.5" />
        </div>
      )}
    </Message>
  );
}

/** The bubble while you edit it: Enter sends, Shift+Enter breaks the line, Escape gives up. */
function EditBox({ initial, onCancel, onSend }: { initial: string; onCancel: () => void; onSend: (text: string) => Promise<void> }) {
  const [text, setText] = useState(initial);
  const [sending, setSending] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  // Grows with the text, up to the cap in its class.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);
  const send = async () => {
    const t = text.trim();
    if (!t || sending) return;
    setSending(true);
    try {
      await onSend(t);
    } catch (e) {
      toastError(e);
      setSending(false);
    }
  };
  return (
    <div className="flex w-full flex-col gap-2 rounded-[10px] border bg-card p-2">
      <textarea
        ref={box}
        value={text}
        rows={1}
        disabled={sending}
        aria-label="Edit message"
        className="max-h-64 w-full resize-none bg-transparent px-1.5 py-1 text-sm outline-none"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <div className="flex items-center justify-end gap-2">
        <span className="mr-auto pl-1.5 text-xs text-muted-foreground">Sending rewinds code and conversation to here.</span>
        <Button variant="outline" size="sm" disabled={sending} onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" disabled={sending || !text.trim()} onClick={() => void send()}>
          {sending && <Spinner />}
          Send
        </Button>
      </div>
    </div>
  );
}

/** One entry of the conversation. `running`: the session's turn is still going. */
export function ItemView({ item, running }: { item: AgentItem; running: boolean }) {
  const cards = useContext(ArtifactCards);
  switch (item.kind) {
    case "user":
      return <UserMessage item={item} />;
    case "text":
      return item.text ? (
        <Message from="assistant" className="max-w-full">
          <MessageContent className="w-full">
            <Markdown text={item.text} streaming={item.streaming} />
          </MessageContent>
        </Message>
      ) : null;
    case "thinking":
      return <Thinking item={item} />;
    case "tool":
      // Waiting on you: it's in the dock above the message box (PendingDock), not here.
      if (item.approval?.state === "pending") return null;
      if (item.name === "AskUserQuestion") return isAnswered(item) ? <AnswerCard item={item} questions={questionsOf(item)} /> : <UnansweredQuestions item={item} questions={questionsOf(item)} />;
      if (item.name === "ExitPlanMode") return <PlanLine item={item} />;
      if (cards.ids.has(item.id))
        return (
          <Line>
            <ArtifactCard item={item} />
          </Line>
        );
      if (isVisual(item))
        return (
          <Line>
            <Visual item={item} />
          </Line>
        );
      return (
        <Line className="relative" pictures={!!item.images?.length}>
          <ToolLine item={item} running={running} />
        </Line>
      );
    case "turnEnd":
      if (item.outcome === "completed") return null;
      return (
        <StatusLine icon={item.outcome === "error" ? IconAlertTriangle : IconPlayerStop} error={item.outcome === "error"}>
          {item.outcome === "stopped" ? "Stopped" : item.detail || "Something went wrong."}
        </StatusLine>
      );
    case "notice":
      return (
        <StatusLine icon={item.error ? IconAlertTriangle : IconInfoCircle} error={item.error}>
          {item.text}
        </StatusLine>
      );
  }
}

/** A notice or a turn's end, as a plain line like the tool calls; red when something failed. */
function StatusLine({ icon: I, error, children }: { icon: Icon; error: boolean; children: ReactNode }) {
  return (
    <Line>
      <TraceLine status={error ? "error" : undefined} className="items-start">
        <TraceIcon className="h-5">
          <I />
        </TraceIcon>
        <TraceTitle className="whitespace-pre-wrap">{children}</TraceTitle>
      </TraceLine>
    </Line>
  );
}

/** What Claude is told for a question you skipped. */
const SKIPPED = "(skipped)";

/** The questions an AskUserQuestion call carries, without empty ones. */
const questionsOf = (item: AgentToolItem) => ((item.input?.questions as AgentQuestion[] | undefined) ?? []).filter((q) => q?.question);

/** The first request in a session that's waiting on you, if any: it's what the dock shows. */
export function pendingOf(items: AgentItem[] | undefined): AgentToolItem | null {
  return (items?.find((it) => it.kind === "tool" && it.approval?.state === "pending") as AgentToolItem | undefined) ?? null;
}

/**
 * What you typed in the message box while a request waits: it answers the request instead, so
 * Claude reads it (a question or plan is set aside, a tool call refused, with your words as why).
 */
export function replyInstead(item: AgentToolItem, text: string) {
  answer(item, { allow: false, message: text });
}

/**
 * The request waiting on you, docked above the message box as in the Claude app: a question, a
 * tool call to allow, or Claude's plan. It floats, so it wears the right-click menu's frosted glass
 * (styles.css, .menu-glass), its 14px corner and 8px padding, and engraved dividers. Inner cards take the corner less the padding: 6px.
 */
export function PendingDock({ item, projectPath, onOpenPlan }: { item: AgentToolItem; projectPath?: string; onOpenPlan?: () => void }) {
  return (
    <ProjectPath.Provider value={projectPath}>
      <div
        data-slot="pending-dock"
        className="menu-glass flex max-h-[60vh] min-h-0 flex-col rounded-[14px] p-2 text-popover-foreground duration-150 ease-(--ease-out-soft) animate-in fade-in-0 slide-in-from-bottom-2"
      >
        {item.name === "AskUserQuestion" ? (
          <QuestionDock key={item.id} item={item} />
        ) : item.name === "ExitPlanMode" ? (
          <PlanDock item={item} onOpenPlan={onOpenPlan} />
        ) : (
          <ApprovalDock item={item} />
        )}
      </div>
    </ProjectPath.Provider>
  );
}

/**
 * A part of the dock whose content changes height (the question card's options, from one question
 * to the next): it follows at the speed of a step opening in the conversation (ui/trace.tsx),
 * 160ms growing and 120ms shrinking on a sharp ease-out. Animating this part, not the whole card,
 * keeps what's below it (the typing row) moving with the edge instead of jumping. The content is
 * measured inside; past the dock's max height it scrolls.
 */
function DockResize(props: ComponentProps<"div">) {
  const inner = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ h: number; grow: boolean } | null>(null);
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const h = el.offsetHeight;
      setSize((s) => (s?.h === h ? s : { h, grow: !s || h > s.h }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div
      style={{ height: size?.h ?? "auto", transitionDuration: size?.grow === false ? "120ms" : "160ms" }}
      className="no-scrollbar min-h-0 overflow-y-auto transition-[height] ease-[cubic-bezier(0.23,1,0.32,1)] scroll-fade-y motion-reduce:transition-none"
    >
      <div ref={inner} {...props} />
    </div>
  );
}

/** The dock's first row: an amber icon (what's waiting on you) if any, the title, and controls at its end. */
function DockHeader({ icon: I, children, end }: { icon?: Icon; children: ReactNode; end?: ReactNode }) {
  return (
    <div className="flex min-h-7.5 shrink-0 items-center gap-2.5 pl-2.5">
      {I && <I className="size-4.5 shrink-0 text-star" aria-hidden />}
      <div className="min-w-0 flex-1 py-1 text-sm font-medium [overflow-wrap:anywhere]">{children}</div>
      {end && <div className="flex shrink-0 items-center gap-0.5">{end}</div>}
    </div>
  );
}

/** The menus' engraved divider, edge to edge. */
const DockDivider = () => <div className="menu-divider -mx-2 my-1.5 shrink-0" />;

/**
 * The dock's answer row, at its right as in the Claude app: Add note, then refuse, then the
 * primary answer. Add note swaps the row for a note field with Back and Send; Send refuses with
 * your note, so Claude reads it as what to do instead (Esc goes back, Enter sends).
 */
function DockAnswer({ item, allowLabel = "Allow", denyLabel = "Deny", notePlaceholder }: { item: AgentToolItem; allowLabel?: string; denyLabel?: string; notePlaceholder: string }) {
  const [noting, setNoting] = useState(false);
  if (noting) return <NoteRow item={item} placeholder={notePlaceholder} onBack={() => setNoting(false)} />;
  return (
    <div className="flex shrink-0 items-center justify-end gap-1.5">
      <Button size="sm" variant="ghost" onClick={() => setNoting(true)}>
        Add note
      </Button>
      <Button size="sm" variant="outline" className="bg-transparent dark:bg-transparent" onClick={() => answer(item, { allow: false })}>
        {denyLabel}
      </Button>
      <Button size="sm" onClick={() => answer(item, { allow: true })}>
        {allowLabel}
      </Button>
    </div>
  );
}

/** A note for Claude in place of the answer row: Back, or Send to refuse with it (Esc, Enter). */
function NoteRow({ item, placeholder, onBack }: { item: AgentToolItem; placeholder: string; onBack: () => void }) {
  const [note, setNote] = useState("");
  const send = () => note.trim() && answer(item, { allow: false, message: note.trim() });
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <input
        autoFocus
        value={note}
        onChange={(e) => setNote(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") send();
          else if (e.key === "Escape") onBack();
        }}
        placeholder={placeholder}
        aria-label="Note for Claude"
        className="h-9.5 min-w-0 flex-1 bg-transparent px-2.5 text-sm outline-none placeholder:text-muted-foreground"
      />
      <Button size="sm" variant="outline" className="bg-transparent dark:bg-transparent" onClick={onBack}>
        Back
      </Button>
      <Button size="sm" disabled={!note.trim()} onClick={send}>
        Send
      </Button>
    </div>
  );
}

/** What the approval asks, as a question: "Allow Claude to run this command?" */
function approvalQuestion(name: string) {
  const what: Record<string, string> = {
    Bash: "run this command",
    Edit: "edit this file",
    MultiEdit: "edit this file",
    Write: "write this file",
    NotebookEdit: "edit this notebook",
    Read: "read this file",
    Grep: "search these files",
    Glob: "find these files",
    WebFetch: "fetch this page",
    WebSearch: "search the web",
  };
  return `Allow Claude to ${what[name] ?? `use ${toolName(name)}`}?`;
}

/**
 * A tool call waiting for your OK, laid out as the Claude app's approval card: the question, then
 * Claude's reason in grey and what it will do (a command always in full, with a `$` prompt; a file
 * change as its diff), then Add note / Deny / Allow.
 */
function ApprovalDock({ item }: { item: AgentToolItem }) {
  const shorten = useShorten();
  const why = typeof item.input?.description === "string" ? item.input.description : null;
  const own = toolDetails(item, shorten, false);
  const details =
    item.name === "Bash" ? null
    : own?.diffOnly ? own
    : toolDetails(item, shorten, true);
  // A command shows in full however short; a tool with nothing more to show shows its target.
  const plain = item.name === "Bash" ? str(item.input?.command) : !details && item.summary ? shorten(item.summary) : null;
  return (
    <>
      <DockHeader>{approvalQuestion(item.name)}</DockHeader>
      <DockDivider />
      <ScrollArea viewportClassName="space-y-2 scroll-fade-y">
        {why && <p className="px-2.5 pt-0.5 text-sm text-muted-foreground">{why}</p>}
        {plain ? (
          <div className="[&_.file-diff]:rounded-[6px]">
            <CodeSection framed header={false} prompt={item.name === "Bash"} title="Command" code={plain} language={item.name === "Bash" ? "bash" : "text"} wrap maxHeight="20rem" />
          </div>
        ) : details?.diffOnly ? (
          <div className="space-y-2 [&_.file-diff]:rounded-[6px]">{details.node}</div>
        ) : (
          details && <div className={cn(PANEL, "divide-y rounded-[6px]")}>{details.node}</div>
        )}
      </ScrollArea>
      <DockDivider />
      <DockAnswer item={item} notePlaceholder="Tell Claude what to do instead" />
    </>
  );
}

/** The plan's text from an ExitPlanMode call, or a line saying there's none. */
export const planText = (item: AgentToolItem) => str(item.input?.plan) || "_Claude didn't include the plan's text._";

/** A plan's name: its first heading, else its first line. */
function planTitle(plan: string) {
  const heading = /^#{1,6}\s+(.+)$/m.exec(plan)?.[1];
  const first = plan.split("\n").find((l) => l.trim())?.replace(/^[#>*\-\s]+/, "");
  return (heading ?? first ?? "").replace(/[*_`]/g, "").trim() || "Untitled plan";
}

/**
 * Claude's plan in plan mode (ExitPlanMode), as the Claude app's plan card: what it is and its
 * name, Open plan to read it in full (the plan's side panel, conversation.tsx), then Reject /
 * Revise… at the left and Accept / a split "Accept and …" button at the right. Accept carries on in
 * the mode under plan mode; the split button switches the session to Auto or Accept edits first, its
 * chevron picking which (remembered on this device, like the Claude app's). Revise… opens a note
 * for Claude, who keeps planning with it.
 */
function PlanDock({ item, onOpenPlan }: { item: AgentToolItem; onOpenPlan?: () => void }) {
  const [revising, setRevising] = useState(false);
  const accept = async (mode?: PlanAccept) => {
    // Still in plan mode until the answer lands, so the switch changes nothing before it.
    if (mode) await setMode(item.sessionId, mode, true).catch((e) => toastError(e));
    answer(item, { allow: true });
  };
  const outline = "bg-transparent dark:bg-transparent";
  return (
    <>
      <div className="flex shrink-0 items-center gap-3 pl-2.5">
        <div className="min-w-0 flex-1 py-1">
          <div className="text-sm font-medium">Claude proposed a plan</div>
          <div className="truncate text-sm text-muted-foreground">{planTitle(planText(item))}</div>
        </div>
        {onOpenPlan && (
          <Button size="sm" variant="ghost" onClick={onOpenPlan}>
            Open plan
          </Button>
        )}
      </div>
      <DockDivider />
      {revising ? (
        <NoteRow item={item} placeholder="Tell Claude what to change in the plan" onBack={() => setRevising(false)} />
      ) : (
        <div className="flex shrink-0 items-center gap-1.5">
          <Button size="sm" variant="outline" className={outline} onClick={() => answer(item, { allow: false })}>
            Reject
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setRevising(true)}>
            Revise…
          </Button>
          <Button size="sm" variant="outline" className={cn("ml-auto", outline)} onClick={() => void accept()}>
            Accept
          </Button>
          <AcceptSplit onAccept={(m) => void accept(m)} />
        </div>
      )}
    </>
  );
}

type PlanAccept = "auto" | "acceptEdits";
const PLAN_ACCEPT: Record<PlanAccept, string> = { auto: "Accept and use Auto", acceptEdits: "Accept and allow edits" };
const PLAN_ACCEPT_KEY = "planAccept";

/**
 * A split button: the action, the floating action bar's pill divider, and a chevron that opens a menu of the other
 * choices. Picking one only swaps the button (and is kept for next time); it doesn't accept, so a
 * stray click in the menu can't start Claude working. Ctrl+Enter presses the button from anywhere,
 * the message box included (caught before it, so it doesn't also send).
 */
function AcceptSplit({ onAccept }: { onAccept: (mode: PlanAccept) => void }) {
  const [mode, setChoice] = useState<PlanAccept>(() =>
    localStorage.getItem(PLAN_ACCEPT_KEY) === "acceptEdits" ? "acceptEdits" : "auto",
  );
  const pick = (m: PlanAccept) => {
    setChoice(m);
    localStorage.setItem(PLAN_ACCEPT_KEY, m);
  };
  const latest = useRef(() => onAccept(mode));
  latest.current = () => onAccept(mode);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey && e.key === "Enter") || e.repeat || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      latest.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  return (
    // One blue 38px button, 10px corners, in two halves that each light up on their own hover:
    // the action and a 40px chevron. Their touching edges drop the see-through border buttons
    // have (bg-clip-padding), so no hairline of the card shows at the seam, and the action skips
    // the press nudge so the halves never step out of line. The divider is a full-height 1px line
    // over the seam, a lighter mix of the accent (primary + 30% white), so it follows the accent
    // colour setting. Buttons paint inside a see-through 1px border (bg-clip-padding), so their blue
    // stops a screen pixel short of top and bottom; the line takes the same border, or it pokes out.
    <div className="relative flex shrink-0">
      <Button
        size="sm"
        className="rounded-r-none border-r-0 active:not-aria-[haspopup]:scale-100"
        onClick={() => onAccept(mode)}
      >
        {PLAN_ACCEPT[mode]}
      </Button>
      <DropdownMenu>
        <Tip label="More ways to accept" align="end">
          <DropdownMenuTrigger asChild>
            <Button size="icon-sm" className="w-10 rounded-l-none border-l-0 aria-expanded:bg-primary/80" aria-label="More ways to accept">
              <IconChevronDown />
            </Button>
          </DropdownMenuTrigger>
        </Tip>
        {/* Above, as in the Claude app, so it doesn't cover the message box. The chevron half runs to
            the button's edges, so end-aligned the menu lines up with the button's right edge, with
            the menus' usual 4px gap above it. */}
        <DropdownMenuContent side="top" align="end" className="w-max">
          {(Object.keys(PLAN_ACCEPT) as PlanAccept[]).map((m) => (
            <DropdownMenuItem key={m} onSelect={() => pick(m)}>
              {PLAN_ACCEPT[m]}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <div aria-hidden className="pointer-events-none absolute inset-y-0 right-10 w-px translate-x-1/2 border-y border-transparent bg-clip-padding bg-[color-mix(in_oklab,var(--primary),white_30%)]" />
    </div>
  );
}

/**
 * Claude asking you something (AskUserQuestion), one question at a time: its options as menu rows
 * numbered 1 to n, then a row to type your own answer. Click an option or press its number to mark
 * it; Next (or Enter) moves on, and after the last question Send sends them all. A double-click or
 * a held key counts once, so it never reaches the question after. ‹ › (or the arrow keys) page back
 * and forth, keeping what you picked; × or Esc sets the questions aside.
 */
function QuestionDock({ item }: { item: AgentToolItem }) {
  const questions = useMemo(() => questionsOf(item), [item]);
  const n = questions.length;
  const [at, setAt] = useState(0);
  const [picks, setPicks] = useState<number[][]>(() => questions.map(() => []));
  const [typed, setTyped] = useState<string[]>(() => questions.map(() => ""));
  const host = useRef<HTMLDivElement>(null);
  // Keys go to the dock, not the message box, as soon as a question arrives, and stay with it when
  // the focused option isn't in the next one.
  useEffect(() => {
    if (!host.current?.contains(document.activeElement)) host.current?.focus({ preventScroll: true });
  }, [at]);
  if (!n) return null;
  const q = questions[at];

  const send = (p: number[][], t: string[]) =>
    answer(item, {
      allow: true,
      answers: Object.fromEntries(
        questions.map((q, i) => [q.question, t[i].trim() || p[i].map((j) => q.options[j]?.label).filter(Boolean).join(", ") || SKIPPED]),
      ),
    });
  /** On to the next question, or send them all after the last. */
  const next = (p = picks, t = typed) => (at < n - 1 ? setAt(at + 1) : send(p, t));
  const choose = (j: number) => {
    if (!q.options[j]) return;
    const mine = picks[at];
    const p = picks.map((x, i) => (i !== at ? x : q.multiSelect ? (mine.includes(j) ? mine.filter((k) => k !== j) : [...mine, j].sort()) : [j]));
    const t = typed.map((x, i) => (i === at ? "" : x));
    setPicks(p);
    setTyped(t);
  };
  const skip = () => {
    const p = picks.map((x, i) => (i === at ? [] : x));
    const t = typed.map((x, i) => (i === at ? "" : x));
    setPicks(p);
    setTyped(t);
    next(p, t);
  };
  const dismiss = () => answer(item, { allow: false, message: "The user set the questions aside." });
  const answered = picks[at].length > 0 || typed[at].trim() !== "";

  return (
    <div
      ref={host}
      data-slot="question-dock"
      tabIndex={-1}
      className="flex min-h-0 flex-col outline-none"
      onKeyDown={(e) => {
        if (e.key === "Escape") return dismiss();
        // In the typing row, keys are letters, not shortcuts.
        if (e.target instanceof HTMLInputElement) return;
        if (/^[1-9]$/.test(e.key)) {
          e.preventDefault();
          if (!e.repeat) choose(Number(e.key) - 1);
        } else if (e.key === "Enter") {
          // Enter picks the focused option; once it's picked, Enter is Next or Send. Held down, it does neither.
          const option = (e.target as Element).closest('[data-slot="dock-option"]');
          if (e.repeat) e.preventDefault();
          else if (answered && (e.target === host.current || option?.getAttribute("aria-checked") === "true")) {
            e.preventDefault();
            next();
          }
        } else if (e.key === "ArrowLeft" && at > 0) setAt(at - 1);
        else if (e.key === "ArrowRight" && at < n - 1) setAt(at + 1);
      }}
    >
      <DockHeader
        end={
          <>
            {n > 1 && (
              <>
                <Button variant="ghost" size="icon-xs" aria-label="Previous question" disabled={at === 0} onClick={() => setAt(at - 1)}>
                  <IconChevronLeft />
                </Button>
                <span className="px-0.5 text-xs text-muted-foreground tabular-nums">
                  {at + 1} of {n}
                </span>
                <Button variant="ghost" size="icon-xs" aria-label="Next question" disabled={at === n - 1} onClick={() => setAt(at + 1)}>
                  <IconChevronRight />
                </Button>
              </>
            )}
            <Tip label="Set aside" keys="Escape" align="end">
              <Button variant="ghost" size="icon-xs" aria-label="Set the questions aside" onClick={dismiss}>
                <IconX />
              </Button>
            </Tip>
          </>
        }
      >
        {q.question}
      </DockHeader>
      <DockDivider />
      <DockResize role={q.multiSelect ? "group" : "radiogroup"} aria-label={q.question} className="relative isolate flex flex-col gap-1">
        {/* The sidebar's hover and selected row, not the menus': a pick stays on show, so it's kept quiet. */}
        <SidebarHoverPill rows='[data-slot="dock-option"]' active='[aria-checked="true"]' />
        {q.options.map((o, j) => {
          const on = picks[at].includes(j);
          return (
            <button
              key={j}
              type="button"
              role={q.multiSelect ? "checkbox" : "radio"}
              aria-checked={on}
              data-slot="dock-option"
              onClick={() => choose(j)}
              className="relative flex w-full cursor-default items-center gap-2.5 rounded-md corner-smooth py-2.5 pr-8 pl-2.5 text-left text-sm outline-hidden select-none focus-visible:ring-1 focus-visible:ring-ring aria-checked:bg-sidebar-accent aria-checked:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--sidebar-foreground)_10%,transparent)]"
            >
              <span className="dock-key">{j + 1}</span>
              <span className="min-w-0 flex-1">
                {o.label}
                {o.description && <span className="block text-xs text-muted-foreground">{o.description}</span>}
              </span>
              {on && <IconCheck className="absolute top-1/2 right-2.5 size-4.5 shrink-0 -translate-y-1/2" />}
            </button>
          );
        })}
      </DockResize>
      <DockDivider />
      <div className="flex shrink-0 items-center gap-2.5 pl-2.5">
        <span className="dock-key">
          <IconPencil />
        </span>
        <input
          value={typed[at]}
          onChange={(e) => {
            const v = e.target.value;
            setTyped(typed.map((x, i) => (i === at ? v : x)));
            // Your own words stand in for the options.
            if (v && picks[at].length) setPicks(picks.map((x, i) => (i === at ? [] : x)));
          }}
          onKeyDown={(e) => e.key === "Enter" && !e.repeat && typed[at].trim() && next()}
          placeholder="Something else"
          aria-label="Your own answer"
          className="h-9.5 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
        {/* A double-click's second click would land on the next question's Skip, so it's ignored. */}
        <Button size="sm" variant={answered ? "default" : "ghost"} onClick={(e) => e.detail < 2 && (answered ? next() : skip())}>
          {!answered ? "Skip" : at < n - 1 ? "Next" : "Send"}
        </Button>
      </div>
    </div>
  );
}

/** The questions Claude asked and what you answered, as the changed-files card's sibling. */
function AnswerCard({ item, questions }: { item: AgentToolItem; questions: AgentQuestion[] }) {
  const answerTo = (q: AgentQuestion) => {
    const a = item.approval?.answers?.[q.question];
    return a === SKIPPED ? undefined : a;
  };
  const total = questions.length;
  const answered = questions.filter(answerTo).length;
  const Icon = answered ? IconCircleCheck : IconHelpCircle;
  const noun = total === 1 ? "question" : "questions";
  return (
    // Outlined, no fill, with the changed-files card's header, paddings and corners. The icon is the
    // grey of the sidebar's icons.
    <div className="divide-y overflow-hidden rounded-[10px] border text-sm" aria-label="Your answers">
      <div className="flex items-center gap-2.5 px-3.5 py-3">
        <span className="shrink-0 text-foreground/70">
          <Icon aria-hidden className="size-4" />
        </span>
        {answered === 0 ? `Asked ${total} ${noun}` : answered === total ? `Answered ${total} ${noun}` : `Answered ${answered} of ${total} ${noun}`}
      </div>
      {questions.map((q) => {
        const answer = answerTo(q);
        return (
          <div key={q.question} className="flex flex-col gap-0.5 px-3.5 py-2.5 wrap-break-word">
            <p className="text-muted-foreground">{q.question}</p>
            <p className={answer ? "whitespace-pre-wrap" : "text-muted-foreground"}>{answer || "No answer"}</p>
          </div>
        );
      })}
    </div>
  );
}

/** Questions without an answer, as a line that opens to them. */
function UnansweredQuestions({ item, questions }: { item: AgentToolItem; questions: AgentQuestion[] }) {
  // Asked in another app, which hasn't saved an answer (yet).
  const open = !item.approval && item.output === null;
  return (
    <Line>
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceIcon>
              <IconHelpCircle />
            </TraceIcon>
            <TraceTitle>{open ? "Asked you a question" : "Skipped Claude's question"}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className={PANEL_CONTENT}>
          <div className={cn(PANEL, "divide-y")}>
            {questions.map((q) => (
              <PanelRow key={q.question} icon={IconHelpCircle}>
                {q.question}
              </PanelRow>
            ))}
            <OutcomeRow item={item} />
          </div>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Line>
  );
}

/** Claude's plan once answered: a line that opens to the plan, and what you said. */
function PlanLine({ item }: { item: AgentToolItem }) {
  const text = str(item.input?.plan) || "_Claude didn't include the plan's text._";
  const approved = item.approval?.state === "allowed";
  return (
    <Line>
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceIcon>
              <IconListCheck />
            </TraceIcon>
            <TraceTitle>{approved ? "Approved the plan" : item.approval ? "Kept planning" : "Plan"}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className={PANEL_CONTENT}>
          <div className={cn(PANEL, "divide-y")}>
            <Markdown text={text} className="px-2.5 py-2 text-foreground" />
            <OutcomeRow item={item} />
          </div>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Line>
  );
}
