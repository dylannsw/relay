import { createContext, useContext, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  IconAlertTriangle,
  IconBrain,
  IconBrowser,
  IconCheck,
  IconFileText,
  IconHelpCircle,
  IconListCheck,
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
import { toast } from "sonner";
import { api, errorText } from "@/api";
import { Message, MessageContent } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Item, ItemActions, ItemContent, ItemFooter, ItemMedia, ItemTitle } from "@/components/ui/item";
import {
  Questionnaire,
  QuestionnaireActions,
  QuestionnaireChoice,
  QuestionnaireChoiceDescription,
  QuestionnaireChoices,
  QuestionnaireError,
  QuestionnaireInput,
  QuestionnaireItem,
  QuestionnaireNext,
  QuestionnairePrevious,
  QuestionnaireProgress,
  QuestionnaireSubmit,
  QuestionnaireTitle,
} from "@/components/ui/questionnaire";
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
import type { AgentAnswer, AgentItem, AgentQuestion, AgentToolItem } from "@/agent/types";
import { CodeView, DiffStat, DiffView, diffStat, langOf } from "./code-view";
import { Markdown } from "./markdown";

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
  api.agent.answer(item.sessionId, item.approval.requestId, a).catch((e) => toast.error(errorText(e)));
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

/** Tool calls that show on their own, never folded into a group: they ask you something. */
const standsAlone = (it: AgentToolItem) =>
  it.name === "AskUserQuestion" || it.name === "ExitPlanMode" || it.approval?.state === "pending";

type Entry = { kind: "item"; item: AgentItem } | { kind: "group"; id: string; tools: AgentToolItem[] };

/** Runs of two or more tool calls in a row become one group, as in the Claude app. */
function entries(items: AgentItem[]): Entry[] {
  const out: Entry[] = [];
  let run: AgentToolItem[] = [];
  const flush = () => {
    if (run.length === 1) out.push({ kind: "item", item: run[0] });
    else if (run.length > 1) out.push({ kind: "group", id: run[0].id, tools: run });
    run = [];
  };
  for (const it of items) {
    if (it.kind === "tool" && !standsAlone(it)) run.push(it);
    // Empty text between tool calls shows nothing, so it doesn't break a run.
    else if (it.kind === "text" && !it.text.trim()) continue;
    else {
      flush();
      out.push({ kind: "item", item: it });
    }
  }
  flush();
  return out;
}

/** The conversation's entries, with runs of tool calls folded into groups. */
export function ItemList({ items, running, projectPath }: { items: AgentItem[]; running: boolean; projectPath?: string }) {
  const list = useMemo(() => entries(items), [items]);
  return (
    <ProjectPath.Provider value={projectPath}>
      {list.map((e, i) =>
        e.kind === "group" ? (
          // Only the last group can still be working.
          <ToolGroup key={e.id} tools={e.tools} running={running && i === list.length - 1} />
        ) : (
          <ItemView key={e.item.id} item={e.item} running={running} />
        ),
      )}
    </ProjectPath.Provider>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "Edited 3 files, ran 5 commands": what a run of tool calls did, by kind. */
function groupSummary(tools: AgentToolItem[]) {
  const files = (names: string[]) =>
    new Set(tools.filter((t) => names.includes(t.name)).map((t) => String(t.input?.file_path ?? t.input?.notebook_path ?? t.id))).size;
  const count = (names: string[]) => tools.filter((t) => names.includes(t.name)).length;
  const known = ["Edit", "MultiEdit", "Write", "NotebookEdit", "Read", "Bash", "Grep", "Glob", "WebFetch", "WebSearch", "Agent", "Task"];
  const parts = [
    [files(["Edit", "MultiEdit", "Write", "NotebookEdit"]), "edited a file", "edited {} files"],
    [files(["Read"]), "read a file", "read {} files"],
    [count(["Bash"]), "ran a command", "ran {} commands"],
    [count(["Grep", "Glob"]), "searched once", "searched {} times"],
    [count(["WebFetch", "WebSearch"]), "looked something up online", "looked up {} things online"],
    [count(["Agent", "Task"]), "ran an agent", "ran {} agents"],
    [tools.filter((t) => !known.includes(t.name)).length, "used a tool", "used {} tools"],
  ] as const;
  const text = parts
    .filter(([n]) => n > 0)
    .map(([n, one, many]) => (n === 1 ? one : many.replace("{}", String(n))))
    .join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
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

/** The line's sentence, in the tense of the call's state, as shadcn's Tool writes it. */
function ToolTitle({ item, state, prefix }: { item: AgentToolItem; state: string; prefix?: string }) {
  const shorten = useShorten();
  const [present, past, base] = verbs(item.name);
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
      {target && <> <span className="font-mono text-[0.85em]">{target}</span></>}
      {prefix && "?"}
    </span>
  );
}

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : JSON.stringify(v, null, 2));

/** "(412 lines)": the short output Read sends instead of the file. */
const lineCount = (out: string | null) => /^\((\d+) lines?\)$/.exec(out?.trim() ?? "")?.[1];

/** The secondary text after a line's title: lines changed, or a file's length. */
function toolDescription(item: AgentToolItem): ReactNode {
  const input = item.input ?? {};
  if (item.isError) return null;
  if (item.name === "Edit" && typeof input.old_string === "string") return <DiffStat {...diffStat(input.old_string, str(input.new_string))} />;
  if (item.name === "MultiEdit" && Array.isArray(input.edits)) {
    const stats = (input.edits as { old_string?: string; new_string?: string }[]).map((e) => diffStat(str(e.old_string), str(e.new_string)));
    return <DiffStat added={stats.reduce((n, s) => n + s.added, 0)} removed={stats.reduce((n, s) => n + s.removed, 0)} />;
  }
  if (item.name === "Write" && typeof input.content === "string") return <DiffStat added={input.content.split("\n").length} removed={0} />;
  const lines = lineCount(item.output);
  if (lines) return plural(Number(lines), "line", "lines");
  return null;
}

/** What a tool line shows when opened, or null when there's nothing more to see. */
function toolDetails(item: AgentToolItem, shorten: (t: string) => string): ReactNode {
  const input = item.input ?? {};
  const out = item.output !== null && item.output !== "" && !lineCount(item.output) ? shorten(item.output) : null;
  const parts: ReactNode[] = [];
  if (item.name === "Edit" && typeof input.old_string === "string") {
    parts.push(<DiffView key="diff" before={input.old_string} after={str(input.new_string)} language={langOf(input.file_path)} />);
  } else if (item.name === "MultiEdit" && Array.isArray(input.edits)) {
    (input.edits as { old_string?: string; new_string?: string }[]).forEach((e, i) =>
      parts.push(<DiffView key={`diff${i}`} before={str(e.old_string)} after={str(e.new_string)} language={langOf(input.file_path)} />),
    );
  } else if (item.name === "Write" && typeof input.content === "string") {
    parts.push(<CodeView key="content" code={input.content} language={langOf(input.file_path)} lineNumbers />);
  } else if (item.name === "Bash") {
    const cmd = str(input.command);
    // The line already shows a short command; a long or multi-line one gets its own block.
    if (cmd.includes("\n") || cmd.length > 80) parts.push(<CodeView key="cmd" code={cmd} language="bash" wrap />);
  } else if (!["Read", "Grep", "Glob", "TodoWrite"].includes(item.name) && Object.keys(input).length) {
    parts.push(<CodeView key="input" code={str(input)} language="json" />);
  }
  // A successful edit's "Edited" says nothing the line doesn't.
  const editDone = ["Edit", "MultiEdit", "Write", "NotebookEdit"].includes(item.name) && !item.isError;
  if (out && !editDone) {
    parts.push(<CodeView key="out" code={out} language={item.name === "Bash" ? "ansi" : "text"} wrap error={item.isError} />);
  }
  const note = outcomeNote(item);
  if (note) parts.push(<p key="note" className="text-xs">{note}</p>);
  return parts.length ? <div className="space-y-2">{parts}</div> : null;
}

/** What happened to a request once answered, when it wasn't simply allowed. */
function outcomeNote(item: AgentToolItem) {
  const a = item.approval;
  if (!a || a.state === "pending" || a.state === "allowed") return null;
  if (a.state === "cancelled") return "Expired before an answer";
  if (a.requestId) return `You denied this${a.message ? `: ${a.message}` : ""}`;
  return a.message || "Not allowed in this mode";
}

/**
 * One tool call as a Trace line: "Ran npm test". It opens to show the call's input and output;
 * file edits open to their diff. Put it inside a `Trace`.
 */
function ToolLine({ item, running, defaultOpen = false }: { item: AgentToolItem; running: boolean; defaultOpen?: boolean }) {
  const state = toolState(item, running);
  const I = TOOL_ICONS[item.name] ?? IconTool;
  const shorten = useShorten();
  const status = state === "input-available" ? "running" : state === "output-error" ? "error" : undefined;
  const desc = toolDescription(item);
  const details = toolDetails(item, shorten);
  const line = (
    <TraceLine status={status}>
      <TraceIcon>
        <I />
      </TraceIcon>
      <TraceTitle>
        <ToolTitle item={item} state={state} />
      </TraceTitle>
      {desc && <TraceDescription>{desc}</TraceDescription>}
    </TraceLine>
  );
  if (!details) return line;
  return (
    <TraceCollapsible defaultOpen={defaultOpen}>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent>{details}</TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

/** A run of tool calls as one summary line (shadcn's Chain of Thought); open it for each call. */
function ToolGroup({ tools, running }: { tools: AgentToolItem[]; running: boolean }) {
  const shorten = useShorten();
  const [open, setOpen] = useState<boolean>();
  const working = running && tools.some((t) => t.output === null && t.approval?.state !== "denied");
  const failed = tools.filter((t) => t.isError).length;
  const last = tools[tools.length - 1];
  return (
    <Trace>
      <TraceCollapsible open={open ?? working} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger>
          <TraceLine status={working ? "running" : undefined}>
            <TraceIcon>
              <IconStack2 />
            </TraceIcon>
            <TraceTitle>{groupSummary(tools)}</TraceTitle>
            {failed > 0 && <TraceDescription className="text-destructive">{plural(failed, "failed", "failed")}</TraceDescription>}
            {/* While it works, what it's doing now. */}
            {working && !failed && <TraceDescription className="font-mono text-xs">{`${toolName(last.name)} ${shorten(last.summary)}`.slice(0, 60)}</TraceDescription>}
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <Trace>
            {tools.map((t) => (
              <ToolLine key={t.id} item={t} running={running} />
            ))}
          </Trace>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

/** Claude's thinking (shadcn's Reasoning): open while it streams, then "Thought for 4s". */
function Thinking({ item }: { item: Extract<AgentItem, { kind: "thinking" }> }) {
  const [open, setOpen] = useState<boolean>();
  const scroller = useRef<HTMLDivElement>(null);
  // Follow the newest line while it streams.
  useEffect(() => {
    const el = scroller.current;
    if (item.streaming && el) el.scrollTop = el.scrollHeight;
  }, [item.text, item.streaming]);
  const secs = item.durationMs ? Math.max(1, Math.round(item.durationMs / 1000)) : null;
  const line = (
    <TraceLine status={item.streaming ? "running" : undefined}>
      <TraceIcon>
        <IconBrain />
      </TraceIcon>
      <TraceTitle>{item.streaming ? "Thinking" : secs ? `Thought for ${secs}s` : "Thought"}</TraceTitle>
    </TraceLine>
  );
  // Nothing to open until the first words arrive.
  if (!item.text) return <Trace>{line}</Trace>;
  return (
    <Trace>
      <TraceCollapsible open={open ?? item.streaming} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <div ref={scroller} className="max-h-48 scroll-fade-y overflow-y-auto">
            <Markdown text={item.text} streaming={item.streaming} className="text-muted-foreground" />
          </div>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

/** One entry of the conversation. `running`: the session's turn is still going. */
export function ItemView({ item, running }: { item: AgentItem; running: boolean }) {
  switch (item.kind) {
    case "user":
      return (
        // As wide as a Telegram bubble may be, with room above and below so it stands apart from Claude's replies.
        <Message from="user" className="my-4 max-w-[min(78%,40rem)] first:mt-0">
          <MessageContent className="bubble-in whitespace-pre-wrap">{item.text}</MessageContent>
        </Message>
      );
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
      if (item.name === "AskUserQuestion") return <QuestionCard item={item} />;
      if (item.name === "ExitPlanMode") return <PlanCard item={item} />;
      if (item.approval?.state === "pending") return <ApprovalCard item={item} />;
      return (
        <Trace>
          <ToolLine item={item} running={running} defaultOpen={["Edit", "MultiEdit", "Write"].includes(item.name) && !item.isError} />
        </Trace>
      );
    case "turnEnd":
      if (item.outcome === "completed") return null;
      return (
        <p className={cn("flex items-start gap-1.5 text-xs", item.outcome === "error" ? "text-destructive" : "text-muted-foreground")}>
          {item.outcome === "error" ? <IconAlertTriangle className="mt-px size-3.5 shrink-0" /> : <IconPlayerStop className="mt-px size-3.5 shrink-0" />}
          <span className="whitespace-pre-wrap">{item.outcome === "stopped" ? "Stopped" : item.detail || "Something went wrong."}</span>
        </p>
      );
    case "notice":
      return (
        <p className={cn("rounded-lg px-3 py-2 text-xs whitespace-pre-wrap", item.error ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground")}>
          {item.text}
        </p>
      );
  }
}

/**
 * A request waiting on you, as shadcn's Confirmation: an outlined Item on the card surface. Its
 * icon is amber, the colour that marks things to answer, as it's the one thing the turn waits on.
 */
function Ask({ icon: I, title, action, children, footer }: { icon: Icon; title: ReactNode; action?: ReactNode; children?: ReactNode; footer?: ReactNode }) {
  return (
    <Item variant="outline" className="card-rim gap-y-3 rounded-[10px] bg-card">
      <ItemMedia variant="icon" className="text-star">
        <I />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="min-w-0 font-medium [overflow-wrap:anywhere]">{title}</ItemTitle>
      </ItemContent>
      {action && <ItemActions>{action}</ItemActions>}
      {children && <div className="w-full min-w-0 basis-full">{children}</div>}
      {footer && <ItemFooter className="w-full basis-full">{footer}</ItemFooter>}
    </Item>
  );
}

/** Allow / Deny, with a note for Claude when you deny; buttons and note the same height. */
function ApprovalButtons({ item, allowLabel = "Allow", denyLabel = "Deny", notePlaceholder }: { item: AgentToolItem; allowLabel?: string; denyLabel?: string; notePlaceholder: string }) {
  const [note, setNote] = useState("");
  const deny = () => answer(item, { allow: false, message: note.trim() || undefined });
  return (
    <div className="flex w-full min-w-0 items-center gap-1.5">
      <Button size="xs" onClick={() => answer(item, { allow: true })}>
        <IconCheck />
        {allowLabel}
      </Button>
      <Button size="xs" variant="outline" onClick={deny}>
        <IconX />
        {denyLabel}
      </Button>
      <Input
        value={note}
        onChange={(e) => setNote(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && note.trim() && deny()}
        placeholder={notePlaceholder}
        className="h-7.5 min-w-0 flex-1 text-xs"
      />
    </div>
  );
}

/** A tool call waiting for your OK: what it will do, then Allow / Deny. */
function ApprovalCard({ item }: { item: AgentToolItem }) {
  const shorten = useShorten();
  const details = toolDetails(item, shorten);
  const why = typeof item.input?.description === "string" ? item.input.description : null;
  return (
    <Ask
      icon={IconAlertTriangle}
      title={<ToolTitle item={item} state="approval-requested" prefix="Allow Claude to" />}
      footer={<ApprovalButtons item={item} notePlaceholder="Optional: why not, or what to do instead" />}
    >
      {(why || details) && (
        <div className="space-y-2">
          {why && <p className="text-xs text-muted-foreground">{why}</p>}
          {details}
        </div>
      )}
    </Ask>
  );
}

/** Claude asking you something (AskUserQuestion), one question at a time with shadcn's Questionnaire. */
function QuestionCard({ item }: { item: AgentToolItem }) {
  const questions = ((item.input?.questions as AgentQuestion[] | undefined) ?? []).filter((q) => q?.question);
  const pending = item.approval?.state === "pending";
  const defs = useMemo(
    () => questions.map((q, i) => ({ name: `q${i}`, required: true, choices: q.options.map((_, j) => ({ value: `o${j}` })) })),
    [questions],
  );

  if (!pending) return <AnsweredQuestions item={item} questions={questions} />;

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const answers = Object.fromEntries(
      questions.map((q, i) => {
        const values = data.getAll(`q${i}`).map(String).filter((v) => v.trim());
        const typed = values.find((v) => !/^o\d+$/.test(v));
        const picked = values.filter((v) => /^o\d+$/.test(v)).map((v) => q.options[Number(v.slice(1))]?.label ?? v);
        return [q.question, typed?.trim() || picked.join(", ")];
      }),
    );
    answer(item, { allow: true, answers });
  };

  return (
    <Ask
      icon={IconHelpCircle}
      title={questions.length > 1 ? `Claude has ${questions.length} questions` : "Claude has a question"}
      action={
        <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={() => answer(item, { allow: false, message: "The user skipped the question." })}>
          Skip
        </Button>
      }
    >
      <Questionnaire items={defs} defaultItem="q0" shortcuts="numbers" onSubmit={submit} className="gap-3">
        {questions.length > 1 && <QuestionnaireProgress />}
        {questions.map((q, i) => (
          <QuestionnaireItem key={i} name={`q${i}`} required multiple={q.multiSelect} className="gap-3">
            <QuestionnaireTitle className="mb-0! text-sm">{q.question}</QuestionnaireTitle>
            <QuestionnaireChoices className="gap-1.5">
              {q.options.map((o, j) => (
                <QuestionnaireChoice key={j} value={`o${j}`} className="min-h-0 rounded-[7px] py-2">
                  <span className="font-medium">{o.label}</span>
                  {o.description && <QuestionnaireChoiceDescription className="text-xs">{o.description}</QuestionnaireChoiceDescription>}
                </QuestionnaireChoice>
              ))}
              <QuestionnaireInput aria-label="Your own answer" placeholder="Or type your own answer" className="h-8.5 rounded-[7px] text-sm" />
            </QuestionnaireChoices>
            <QuestionnaireError />
          </QuestionnaireItem>
        ))}
        <QuestionnaireActions className="min-h-0">
          {questions.length > 1 && <QuestionnairePrevious size="xs" />}
          <QuestionnaireNext size="xs">Next</QuestionnaireNext>
          <QuestionnaireSubmit size="xs">
            <IconCheck />
            Answer
          </QuestionnaireSubmit>
        </QuestionnaireActions>
      </Questionnaire>
    </Ask>
  );
}

/** An answered question, as a line that opens to the questions and your answers. */
function AnsweredQuestions({ item, questions }: { item: AgentToolItem; questions: AgentQuestion[] }) {
  const answers = item.approval?.answers;
  const skipped = item.approval?.state !== "allowed";
  const first = questions[0];
  const title = skipped ? "Skipped Claude's question" : questions.length === 1 ? `Answered: ${answers?.[first.question] ?? ""}` : `Answered ${questions.length} questions`;
  return (
    <Trace>
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceIcon>
              <IconHelpCircle />
            </TraceIcon>
            <TraceTitle>{title}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="space-y-1.5">
          {questions.map((q) => (
            <p key={q.question}>
              {q.question} <span className="font-medium text-foreground">{answers?.[q.question] ?? "(no answer)"}</span>
            </p>
          ))}
          {outcomeNote(item) && <p className="text-xs">{outcomeNote(item)}</p>}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

/** Claude's plan in plan mode (ExitPlanMode): approve it to let Claude start, or keep planning. */
function PlanCard({ item }: { item: AgentToolItem }) {
  const plan = str(item.input?.plan);
  const pending = item.approval?.state === "pending";
  const body = <Markdown text={plan || "_Claude didn't include the plan's text._"} className="rounded-[7px] border bg-background px-3 py-2.5 text-foreground" />;
  if (!pending) {
    const approved = item.approval?.state === "allowed";
    return (
      <Trace>
        <TraceCollapsible>
          <TraceCollapsibleTrigger>
            <TraceLine>
              <TraceIcon>
                <IconListCheck />
              </TraceIcon>
              <TraceTitle>{approved ? "Approved the plan" : item.approval ? "Kept planning" : "Plan"}</TraceTitle>
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent className="space-y-1.5">
            {body}
            {outcomeNote(item) && <p className="text-xs">{outcomeNote(item)}</p>}
          </TraceCollapsibleContent>
        </TraceCollapsible>
      </Trace>
    );
  }
  return (
    <Ask
      icon={IconListCheck}
      title="Claude's plan is ready"
      footer={<ApprovalButtons item={item} allowLabel="Approve plan" denyLabel="Keep planning" notePlaceholder="Optional: what to change in the plan" />}
    >
      {body}
    </Ask>
  );
}
