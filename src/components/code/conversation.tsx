import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  IconCheck,
  IconChevronDown,
  IconDots,
  IconFileDiff,
  IconLayoutSidebarRight,
  IconListCheck,
  IconPencil,
  IconShieldCheck,
  IconArchive,
  IconX,
} from "@tabler/icons-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { toast } from "sonner";
import { api, errorText } from "@/api";
import { CodeComposer } from "./code-composer";
import { splitFileRefs, withFiles } from "./attach";
import { IconSwap } from "@/components/icon-swap";
import { PageHeader, PageTitle } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { COMPOSER_MENU_OFFSET } from "@/components/composer-tray";
import { Slider } from "@/components/ui/slider";
import { SidebarHoverPill } from "@/components/sidebar-hover-pill";
import { ProviderIcon } from "@/agent/provider-icon";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { CHAT_WIDTHS, useCodeWidth } from "@/telegram/chat-width";
import { useChatZoom, useChatZoomKeys } from "@/telegram/zoom";
import { clearSuggestion, deleteSession, isImported, justStepped, loadItems, setMode, setProvider, useAgent } from "@/agent/store";
import { EFFORTS, effortsFor, AGENTS, AGENT_ORDER, loadModels, modelFor, pickFor, setSessionPick, shownModels, usePickVersion, type Effort } from "@/agent/model-pick";
import { useWarmAgent } from "@/agent/warm";
import type { AgentMode, AgentProject, AgentSession, AgentToolItem, TurnSnapshots } from "@/agent/types";
import { loadBypass, useBypassAllowed } from "@/agent/bypass";
import { queueMessage, sendNow, unqueue, useQueue, type Queued } from "@/agent/queue";
import { ItemList, OpenChange, PendingDock, UserMessageActions, pendingOf, planText, replyInstead, type RewindHow } from "./items";
import { Markdown, OpenFileLink } from "./markdown";
import { GitDiffPanel, lastTurnOf, useGitDiff, type DiffScope } from "./diff-panel";
import { RAIL_W, SessionRail } from "./session-rail";
import { skipOffscreen } from "./skip-offscreen";
import { SlideAside, openWidth, type PanelSize } from "./slide-aside";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Conversation as AiConversation,
  ConversationContent,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import { MissingChat } from "./missing-chat";
import { GlanceHost } from "@/components/chats/glance";
import { Tip } from "@/components/tip";

/** The modes as the Claude app names them. Supervised is its Manual, Full access its Bypass permissions. */
export const MODES: { id: AgentMode; label: string; hint: string }[] = [
  { id: "auto", label: "Auto", hint: "Claude handles permission decisions" },
  { id: "supervised", label: "Manual", hint: "Always ask before making changes" },
  { id: "acceptEdits", label: "Accept edits", hint: "Automatically accept all file edits" },
  { id: "fullAccess", label: "Bypass permissions", hint: "Never ask, for commands or file changes" },
];
/** What a new session starts in when there's no earlier one to copy (agent/mod.rs): the menu's Default. */
const DEFAULT_MODE: AgentMode = "supervised";

export const modeLabel = (s: Pick<AgentSession, "mode" | "plan">) =>
  s.plan ? "Plan" : (MODES.find((m) => m.id === s.mode)?.label ?? s.mode);

/**
 * What you'd half-written in each session's box, kept while you look at other chats. In memory
 * only: it lasts as long as Relay is open.
 */
const drafts = new Map<string, { text: string; pics: string[]; files: string[] }>();

/** Each open composer's way to be filled in: a rewound message goes back into it, as in Claude Code. */
const composerFills = new Map<string, (text: string, pics: string[], files: string[]) => void>();

/**
 * The mode button and its menu, under the composer, laid out as the Claude app's Mode menu: Auto,
 * Manual, Accept edits and Plan with what each does, the current one's number in the accent, 1 to
 * 5 picking them while it's open. Bypass permissions is the fifth: until the Claude app's "Allow
 * bypass permissions mode" is on (agent/bypass.ts) it shows greyed out, and picking it opens
 * Settings > Code to turn that on. Plan keeps the mode underneath (Relay sends plan mode on top of it), so picking
 * another mode leaves plan mode.
 */
export function ModeMenu({ session, onOpenSettings, onChange }: {
  session: AgentSession;
  onOpenSettings: () => void;
  /** In place of saving it to the session: the new-session page keeps it until the session starts. */
  onChange?: (mode: AgentMode, plan: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const allowed = useBypassAllowed();
  const change = (mode: AgentMode, plan: boolean) => {
    setOpen(false);
    if (onChange) return onChange(mode, plan);
    setMode(session.id, mode, plan).catch((e) => toast.error(errorText(e)));
  };
  const bypass = !session.plan && session.mode === "fullAccess";
  const rows = [
    ...MODES.slice(0, 3).map((m) => ({ ...m, hint: m.hint.replace("Claude", agentName(session)), on: !session.plan && session.mode === m.id, pick: () => change(m.id, false) })),
    // Codex can't start a turn in plan mode through its protocol yet.
    ...(session.provider === "claude"
      ? [{ id: "plan", label: "Plan", hint: "Create a plan before making changes", on: session.plan, pick: () => change(session.mode, true) }]
      : []),
    // Usable while it's the session's mode even if the setting was turned off since.
    allowed || bypass
      ? { ...MODES[3], on: bypass, pick: () => change("fullAccess", false) }
      : { ...MODES[3], hint: "Click to enable in settings.", on: false, locked: true, pick: () => (setOpen(false), onOpenSettings()) },
  ];
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(o) => {
        // The switch may have changed in the Claude app since the menu last opened.
        if (o) loadBypass();
        setOpen(o);
      }}
    >
      <DropdownMenuTrigger asChild>
        {/* Styled as the chat's Attach button; at the far right, after the model. */}
        <Button type="button" variant="outline" size="sm" className={cn("text-muted-foreground", session.plan && "text-primary")}>
          <IconSwap>{session.plan ? <IconListCheck /> : <IconShieldCheck />}</IconSwap>
          {modeLabel(session)}
        </Button>
      </DropdownMenuTrigger>
      {/* As wide as its longest line, so every mode's line stays on one row. */}
      <DropdownMenuContent
        align="end"
        sideOffset={COMPOSER_MENU_OFFSET}
        className="w-max min-w-75"
        onKeyDown={(e) => {
          const n = Number(e.key);
          if (n >= 1 && n <= rows.length) {
            e.preventDefault();
            rows[n - 1].pick();
          }
        }}
      >
        <DropdownMenuLabel>Mode</DropdownMenuLabel>
        {rows.map((r, i) => (
          // A locked row stays clickable (it opens Settings), so it's dimmed rather than disabled.
          <DropdownMenuItem key={r.id} onSelect={r.pick} className={cn("gap-4 pr-2.5", "locked" in r && "[&>*]:opacity-50")}>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2">
                {r.label}
                {r.id === DEFAULT_MODE && <span className="rounded-md bg-foreground/8 px-1.5 text-xs leading-5 text-muted-foreground!">Default</span>}
              </span>
              <span className="block text-[0.8125rem] whitespace-nowrap text-muted-foreground">{r.hint}</span>
            </span>
            <ModeKey n={i + 1} on={r.on} />
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The plan side panel's width. */
const PLAN_W = 420;
/** The changes panel: 60% of the page at first, so the conversation keeps the rest. */
const GIT_SIZE: PanelSize = { key: "gitPanelWidth", min: 400, rest: 360, initial: (page) => Math.min(860, page * 0.6) };

/**
 * A mode's number key, boxed like a keycap. Corners step down from the menu's: 14px glass, 8px
 * padding, so rows are 6.4px; the key sits further in than a strict concentric step allows, so it
 * takes 4px, the next step down. The current mode's key takes the accent; its name stays as it is.
 */
function ModeKey({ n, on }: { n: number; on: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex size-5 shrink-0 items-center justify-center rounded-[4px] border text-xs leading-none tabular-nums",
        on ? "border-primary/60 text-primary!" : "border-foreground/12 text-muted-foreground!",
      )}
    >
      {n}
    </span>
  );
}

/** The agent running a session, as the UI names it. */
const agentName = (s: AgentSession) => AGENTS[s.provider].name;

/** Low stays grey; Medium to Ultra run teal, blue, indigo, purple, rose (see --effort-* in styles.css). */
const EFFORT_TINT: (string | undefined)[] = [
  undefined,
  "var(--effort-teal)",
  "var(--effort-blue)",
  "var(--effort-indigo)",
  "var(--effort-purple)",
  "var(--effort-rose)",
];

/** The effort's name, rolling up when the slider goes higher and down when it goes lower. */
function EffortLabel({ level }: { level: number }) {
  const reduce = useReducedMotion();
  const was = useRef(level);
  const dir = level >= was.current ? 1 : -1;
  useEffect(() => {
    was.current = level;
  }, [level]);
  const roll = reduce ? 0 : 1;
  return (
    <span className="relative inline-flex overflow-hidden">
      <AnimatePresence mode="popLayout" initial={false} custom={dir}>
        <motion.span
          key={level}
          custom={dir}
          variants={{
            in: (d: number) => ({ opacity: 0, y: 10 * roll * d, filter: `blur(${3 * roll}px)` }),
            show: { opacity: 1, y: 0, filter: "blur(0px)" },
            out: (d: number) => ({ opacity: 0, y: -10 * roll * d, filter: `blur(${3 * roll}px)` }),
          }}
          initial="in"
          animate="show"
          exit="out"
          transition={{ type: "spring", duration: 0.35, bounce: 0.1 }}
          className="font-medium text-foreground"
          style={{ color: EFFORT_TINT[level] }}
        >
          {EFFORTS[level].label}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/**
 * The model and effort for what you send next, at the right of the options row, before the mode.
 * Each session has its own; one with no history yet starts from the last pick (see model-pick.ts).
 * It floats as the right-click menus do: their glass, rows and sliding hover pill, with the models
 * scrolling (no bar) above the effort slider.
 */
export function ModelMenu({ session, onProvider }: {
  session: AgentSession;
  /** In place of saving it to the session: the new-session page keeps it until the session starts. */
  onProvider?: (p: AgentSession["provider"]) => void;
}) {
  usePickVersion();
  const provider = session.provider;
  // Claude, Codex or Gemini: chosen before the first message, then kept.
  const canSwitch = !session.started;
  useEffect(() => {
    if (canSwitch) AGENT_ORDER.forEach((p) => void loadModels(p));
    else void loadModels(provider);
  }, [provider, canSwitch]);
  const { model, effort } = pickFor(session);
  const current = modelFor(model, provider);
  // One list: Claude's models, then Codex's and Gemini's under dividers (only the session's own once it has started;
  // an agent that isn't installed, or has every model switched off in Settings, lists nothing, so it has no section).
  // The session's own model still shows, checked, at the top when it isn't in the list: an older one its saved
  // file names, one switched off since, or any while Codex's list is empty (not loaded yet, or Codex unavailable).
  const section = (p: AgentSession["provider"]) => {
    const list = shownModels(p);
    return p !== provider || !model || list.some((m) => m.id === model) ? list : [current, ...list];
  };
  const sections = (canSwitch ? AGENT_ORDER : [provider]).map((p) => ({ p, models: section(p) })).filter((s) => s.models.length > 0);
  // The model's own steps (Codex models differ); the slider moves along them.
  const steps = effortsFor(provider, model);
  const picked = steps.indexOf((effort ?? current.defaultEffort ?? "medium") as Effort);
  const step = picked >= 0 ? picked : Math.max(0, steps.indexOf("medium"));
  const level = Math.max(0, EFFORTS.findIndex((e) => e.id === steps[step]));
  const pick = (p: AgentSession["provider"], id: string) => {
    // Saved under the provider it belongs to, so switching to Codex lands on the Codex model picked.
    setSessionPick({ ...session, provider: p }, { model: id });
    if (p === provider) return;
    if (onProvider) return onProvider(p);
    setProvider(session.id, p).catch((e) => toast.error(errorText(e)));
  };
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="ml-auto min-w-0 shrink text-muted-foreground" aria-label="Model and effort">
          <IconSwap><ProviderIcon key={current.provider} provider={current.provider} /></IconSwap>
          {/* In a narrow conversation the effort goes first, then a long name shortens. */}
          <span className="truncate">{current.label}</span>
          <span className="text-muted-foreground/60 @max-[480px]/chat:hidden">{EFFORTS[level].label}</span>
          <IconChevronDown />
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="end" sideOffset={COMPOSER_MENU_OFFSET} className="w-64 gap-0 p-2">
        {/* Out to the menu's edges (padded back in) so the divider between the two runs rim to rim.
            Opens scrolled to the checked model, which for Codex sits below Claude's. */}
        <div
          ref={(el) => {
            const on = el?.querySelector<HTMLElement>('[aria-selected="true"]');
            if (el && on) el.scrollTop = on.offsetTop - (el.clientHeight - on.offsetHeight) / 2;
          }}
          className="relative isolate -mx-2 flex max-h-72 flex-col gap-1 overflow-y-auto px-2 no-scrollbar fade-scroll"
          role="listbox"
          aria-label="Model"
        >
          <SidebarHoverPill rows='[data-slot="model-option"]' className="menu-hover-pill" />
          {sections.map(({ p, models }, i) => (
            <Fragment key={p}>
              {i > 0 && <div role="separator" className="menu-divider -mx-2 my-1 shrink-0" />}
              {models.map((m) => {
                const on = p === provider && m.id === model;
                return (
                  <button
                    key={m.id || "default"}
                    type="button"
                    role="option"
                    aria-selected={on}
                    data-slot="model-option"
                    onClick={() => pick(p, m.id)}
                    className="relative flex w-full shrink-0 cursor-default items-center gap-2.5 rounded-md corner-smooth py-1.5 pr-8 pl-2.5 text-left text-sm outline-hidden select-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <ProviderIcon provider={m.provider} className="size-4.5 shrink-0" />
                    {m.label}
                    {on && <IconCheck className="absolute right-2 size-4.5 shrink-0" />}
                  </button>
                );
              })}
            </Fragment>
          ))}
        </div>
        <div className="menu-divider -mx-2 my-2" />
        {/* Effort, Faster and Smarter sit on the slider's own edges, not the menu rows' text inset. */}
        <div className="flex items-baseline gap-1.5 text-sm">
          <span className="text-muted-foreground">Effort</span>
          <EffortLabel level={level} />
        </div>
        <div className="mt-2 flex justify-between text-xs text-muted-foreground" aria-hidden>
          <span>Faster</span>
          <span>Smarter</span>
        </div>
        <Slider
          className="mt-1.5"
          min={0}
          max={steps.length - 1}
          value={step}
          tint={EFFORT_TINT[level]}
          squares={step > 0}
          onValueChange={(i) => setSessionPick(session, { effort: steps[i] })}
          aria-label="Effort"
        />
      </PopoverContent>
    </Popover>
  );
}

/**
 * Messages waiting for Claude's turn to end, docked above the box like a request: each can go now
 * (Claude stops), go back into the box to edit, or be dropped.
 */
function QueueDock({
  items,
  canSendNow,
  onSendNow,
  onEdit,
  onRemove,
}: {
  items: Queued[];
  canSendNow: boolean;
  onSendNow: (id: string) => void;
  onEdit: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  return (
    <div
      data-slot="queue-dock"
      aria-label="Queued messages"
      className="menu-glass flex max-h-[30vh] min-h-0 flex-col overflow-hidden rounded-[14px] text-popover-foreground duration-150 ease-(--ease-out-soft) animate-in fade-in-0 slide-in-from-bottom-2"
    >
      <ScrollArea menu viewportClassName="flex flex-col gap-1 p-2">
      {items.map((q, i) => (
        <div key={q.id} className="flex items-center gap-2 py-0.5 pl-2.5">
          <p className="line-clamp-2 min-w-0 flex-1 text-sm whitespace-pre-wrap">
            <span className="text-muted-foreground">{i === 0 ? "Next: " : "Queued: "}</span>
            {q.text}
            {!!q.images?.length && <span className="text-muted-foreground"> [{q.images.length} picture{q.images.length === 1 ? "" : "s"}]</span>}
          </p>
          {canSendNow && (
            <Button variant="ghost" size="sm" onClick={() => onSendNow(q.id)}>
              Send Now
            </Button>
          )}
          <Tip label="Edit" align="end">
            <Button variant="ghost" size="icon-sm" aria-label="Edit" onClick={() => onEdit(q.id)}>
              <IconPencil />
            </Button>
          </Tip>
          <Tip label="Remove" align="end">
            <Button variant="ghost" size="icon-sm" aria-label="Remove" onClick={() => onRemove(q.id)}>
              <IconX />
            </Button>
          </Tip>
        </div>
      ))}
      </ScrollArea>
    </div>
  );
}

/**
 * The chat's writing box, for a session: the same tray, field and send button, floating over the
 * conversation's end at the same width. Attach sits at the left, the model and permissions at the
 * right, and the send button stops the agent while it works.
 */
function Composer({
  session,
  boxRef,
  pending,
  projectPath,
  onOpenPlan,
  onOpenSettings,
}: {
  session: AgentSession;
  boxRef: React.Ref<HTMLDivElement>;
  /** A request waiting on you: docked above the box, and what you send answers it instead. */
  pending: AgentToolItem | null;
  projectPath?: string;
  /** The plan card's Open plan. */
  onOpenPlan: () => void;
  /** Settings > Code, from the Mode menu's Enable. */
  onOpenSettings: () => void;
}) {
  // Mounted once per session (keyed by its id), starting from what you left half-written there.
  const [text, setText] = useState(() => drafts.get(session.id)?.text ?? "");
  // Pictures waiting to go with the message, as data URLs.
  const [pics, setPics] = useState<string[]>(() => drafts.get(session.id)?.pics ?? []);
  // Other files waiting, as paths; they go into the message as @paths when it's sent.
  const [files, setFiles] = useState<string[]>(() => drafts.get(session.id)?.files ?? []);
  useEffect(() => {
    if (text || pics.length || files.length) drafts.set(session.id, { text, pics, files });
    else drafts.delete(session.id);
  }, [session.id, text, pics, files]);
  const [sending, setSending] = useState(false);
  const queued = useQueue(session.id);
  const box = useRef<HTMLTextAreaElement>(null);
  // Not after Tab-stepping to a session, or the next Shift+Tab would land in the text box and stop.
  useEffect(() => {
    if (!justStepped()) box.current?.focus();
  }, [session.id]);
  useEffect(() => {
    composerFills.set(session.id, (t, p, f) => {
      setText(t);
      setPics(p);
      setFiles(f);
      box.current?.focus();
    });
    return () => void composerFills.delete(session.id);
  }, [session.id]);
  // The agent's guess at your next message: the empty box's placeholder, and Tab takes it.
  const guess = useAgent((s) => s.suggestions[session.id]);
  const suggestion = !pending && !session.running && !text && !pics.length && !files.length ? guess : undefined;

  usePickVersion();
  const { model, effort } = pickFor(session);
  const free = !session.running && !session.busyElsewhere && !session.waiting && !sending;
  useWarmAgent(text, free ? [session.provider, session.mode, model, effort].join() : null, () => api.agent.warm(session.id, model, effort));


  // Behind the tray's lower half the page shows, so nothing peeks out below it; with a request
  // docked above, from the dock's middle down, so nothing peeks through the gap between them.
  const dock = useRef<HTMLDivElement>(null);
  const [dockH, setDockH] = useState(0);
  useLayoutEffect(() => {
    const el = dock.current;
    if (!el) return setDockH(0);
    const ro = new ResizeObserver(() => setDockH(el.offsetHeight));
    ro.observe(el);
    setDockH(el.offsetHeight);
    return () => ro.disconnect();
  }, [pending?.id, queued.length > 0]);

  /** `now`: Ctrl+Enter, which stops Claude so this goes next rather than waiting for the turn. */
  const send = async (now = false) => {
    const t = text.trim();
    if (pending && t) {
      replyInstead(pending, t);
      setText("");
      return;
    }
    if ((!t && !pics.length && !files.length) || sending) return;
    const body = withFiles(t, files);
    // While Claude works (here or in the Claude app), or behind messages already waiting, it queues.
    if (session.running || session.busyElsewhere || queued.length) {
      const id = queueMessage(session.id, body, pics);
      setText("");
      setPics([]);
      setFiles([]);
      if (now && session.running) sendNow(session.id, id);
      return;
    }
    setSending(true);
    try {
      const { model, effort } = pickFor(session);
      await api.agent.send(session.id, body, model, effort, pics);
      setText("");
      setPics([]);
      setFiles([]);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setSending(false);
    }
  };
  const stop = () => api.agent.stop(session.id).catch((e) => toast.error(errorText(e)));

  return (
    // As in a chat: 8px wider each side than the messages, and no wider than Settings > Code allows.
    // The messages show through its frosted glass, and stop where its bottom corners curve in (their clip-path),
    // so none show under it. The page covers them from behind the cards above it to its top edge.
    <div ref={boxRef} className="absolute inset-x-0 bottom-0 px-2 pb-3 @3xl/chat:px-[max(92px,calc((100cqw_-_var(--chat-max))/2_-_8px))]">
      {dockH > 0 && <div aria-hidden className="absolute inset-x-0 bg-canvas" style={{ top: dockH / 2, height: dockH / 2 + 12 }} />}
      {(pending || queued.length > 0) && (
        <div ref={dock} className="relative mb-2 space-y-2">
          {queued.length > 0 && (
            <QueueDock
              items={queued}
              // Only a turn Relay runs can be stopped to make room.
              canSendNow={session.running && !session.busyElsewhere}
              onSendNow={(id) => sendNow(session.id, id)}
              onEdit={(id) => {
                const q = unqueue(session.id, id);
                if (q) {
                  setText((t) => (t.trim() ? `${q.text}\n${t}` : q.text));
                  if (q.images?.length) setPics((list) => [...q.images!, ...list]);
                }
                box.current?.focus();
              }}
              onRemove={(id) => unqueue(session.id, id)}
            />
          )}
          {pending && <PendingDock key={pending.id} item={pending} projectPath={projectPath} onOpenPlan={onOpenPlan} />}
        </div>
      )}
      <CodeComposer
        text={text}
        setText={setText}
        pics={pics}
        setPics={setPics}
        files={files}
        setFiles={setFiles}
        boxRef={box}
        label="Message to Claude"
        placeholder={pending ? "Or reply directly…" : session.title ? `Reply to ${agentName(session)}` : `What should ${agentName(session)} do?`}
        suggestion={suggestion}
        onAcceptSuggestion={() => {
          if (!suggestion) return;
          setText(suggestion);
          clearSuggestion(session.id);
        }}
        busy={sending}
        running={session.running}
        onSend={(now) => void send(now)}
        onStop={stop}
        options={
          <>
            <ModelMenu session={session} />
            <ModeMenu session={session} onOpenSettings={onOpenSettings} />
          </>
        }
      />
    </div>
  );
}

export function Conversation({ session, project, onOpenSettings }: { session: AgentSession; project: AgentProject | undefined; onOpenSettings: () => void }) {
  const items = useAgent((s) => s.items[session.id]);
  const missing = useAgent((s) => !!s.items[session.id] && !!s.missing[session.id]);
  const [renaming, setRenaming] = useState(false);
  // The session rail on the right (environment, context, changes); kept across sessions and restarts.
  const [rail, setRail] = useState(() => localStorage.getItem("sessionRail") === "open");
  useEffect(() => localStorage.setItem("sessionRail", rail ? "open" : "closed"), [rail]);

  // Opening a conversation lands at its end at once: while it loads and lays out (code, diffs),
  // the view jumps along with it rather than visibly scrolling down. After that, new output
  // scrolls in smoothly.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    setSettled(false);
    let t: ReturnType<typeof setTimeout> | undefined;
    // Read again from Claude Code's file each time: it may have moved on in the Claude app.
    void loadItems(session.id, !session.live)
      .catch((e) => toast.error(errorText(e)))
      .finally(() => (t = setTimeout(() => setSettled(true), 800)));
    return () => clearTimeout(t);
  }, [session.id]);

  // The floating composer's height, which the conversation leaves room for at its end.
  const chatWidth = useCodeWidth();
  const zoom = useChatZoom();
  useChatZoomKeys();
  const composerBox = useRef<HTMLDivElement>(null);
  const [composerH, setComposerH] = useState(0);
  useLayoutEffect(() => {
    const el = composerBox.current;
    if (!el) return;
    const measure = () => setComposerH(el.offsetHeight);
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
    // A missing chat has no composer; it's back if the chat is.
  }, [missing]);

  // The plan panel shows the plan waiting on you; once it's answered (or another request takes
  // its place) there's nothing to show, so it goes. Esc closes it.
  const pending = pendingOf(items);
  const [planFor, setPlanFor] = useState<string | null>(null);
  const plan = pending?.name === "ExitPlanMode" && pending.id === planFor ? pending : null;
  const openPlan = () => {
    if (!pending) return;
    setPlanFor(pending.id);
    setGitW(null);
  };
  // The project's git changes, as the Claude app's diff view: read again as each turn ends. Its
  // panel opens this wide (null: closed), as you last dragged it.
  const git = useGitDiff(project?.path, `${session.running}${session.busyElsewhere}`);
  const [gitW, setGitW] = useState<number | null>(null);
  const page = useRef<HTMLDivElement>(null);
  // The file it scrolls to (full path), opened from a changed-files card or a link, and the line.
  const [gitFocus, setGitFocus] = useState<{ path: string; line?: number } | null>(null);
  // What the panel compares: the last turn, everything uncommitted, or an earlier turn opened from its card.
  const [scope, setScope] = useState<DiffScope>("uncommitted");
  const lastTurn = useMemo(() => lastTurnOf(session, items), [session, items]);
  const openGit = (path?: string, line?: number, turn?: TurnSnapshots) => {
    if (!gitW) setGitW(openWidth(GIT_SIZE, (page.current?.clientWidth ?? 1200) - (rail ? RAIL_W : 0)));
    git.reload();
    setPlanFor(null);
    setGitFocus(path ? { path, line } : null);
    // A link to a file is to it as it is now. Opened with no file, the panel shows what it did last.
    const isLast = turn && typeof lastTurn === "object" && lastTurn?.to === turn.to && lastTurn.from === turn.from;
    if (path) setScope(isLast ? "last" : (turn ?? "uncommitted"));
  };
  const toggleGit = () => (gitW ? setGitW(null) : openGit());
  // Stable, as is onReply, so opening and closing a panel doesn't draw the whole conversation again.
  const openGitNow = useRef(openGit);
  openGitNow.current = openGit;
  const projectPathNow = useRef(project?.path);
  projectPathNow.current = project?.path;
  // A link to a folder opens it in File Explorer; the panel only shows files. Unreadable as a folder
  // (or no project folder): it goes to the panel as before.
  const openChange = useCallback((path: string, line?: number, turn?: TurnSnapshots) => {
    const cwd = projectPathNow.current;
    if (!cwd || turn) return openGitNow.current(path, line, turn);
    api.agent.openFolder(cwd, path).then((isFolder) => isFolder || openGitNow.current(path, line), () => openGitNow.current(path, line));
  }, []);
  const reply = useCallback((text: string) => queueMessage(session.id, text), [session.id]);

  // Your messages' Rewind and Edit (items.tsx), as in the Claude app. Claude sessions only, and
  // not while a turn is going here or in another app.
  const canRewind = session.provider === "claude" && !session.running && !session.busyElsewhere;
  const sessionNow = useRef(session);
  sessionNow.current = session;
  const messageActions = useMemo(() => {
    if (!canRewind) return null;
    const id = session.id;
    const noCheckpoint = "That message has no checkpoint of the files (it was sent before Relay kept them), so only the conversation was rewound.";
    return {
      rewind: async (item: { id: string; text: string; images?: string[] | null }, how: RewindHow) => {
        const restored = await api.agent.rewind(id, item.id, how !== "code", how !== "conversation");
        if (how === "code") return void toast.success("Files restored to before that message.");
        // As Claude Code does: the message goes back into the box, to send again or change.
        const { text, files } = splitFileRefs(item.text ?? "");
        composerFills.get(id)?.(text, item.images ?? [], files);
        if (how === "both" && !restored) toast.info(noCheckpoint);
      },
      edit: async (item: { id: string; text: string; images?: string[] | null }, text: string) => {
        const restored = await api.agent.rewind(id, item.id, true, true);
        const { files } = splitFileRefs(item.text ?? "");
        const { model, effort } = pickFor(sessionNow.current);
        await api.agent.send(id, withFiles(text, files), model, effort, item.images ?? []);
        if (!restored) toast.info(noCheckpoint);
      },
    };
  }, [canRewind, session.id]);
  useEffect(() => {
    if (!plan && !gitW) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      setPlanFor(null);
      setGitW(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [plan, gitW]);

  const rename = async (title: string) => {
    setRenaming(false);
    if (title.trim() && title.trim() !== session.title) {
      await api.agent.rename(session.id, title).catch((e) => toast.error(errorText(e)));
    }
  };

  return (
    <div ref={page} className="flex h-full min-w-0">
    <GlanceHost />
    <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
      {/* Just the session's title: its project already heads its group in the sidebar. */}
      <PageHeader etched className="gap-2">
        {renaming ? (
          <input
            autoFocus
            defaultValue={session.title}
            onBlur={(e) => void rename(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void rename(e.currentTarget.value);
              if (e.key === "Escape") setRenaming(false);
            }}
            aria-label="Session name"
            className="min-w-0 flex-1 bg-transparent text-lg font-semibold outline-none"
          />
        ) : (
          <PageTitle>{session.title || "New session"}</PageTitle>
        )}
        {project && !git.error && (
          <Tip label="Changes" align="end">
            <Button variant="ghost" size="icon" aria-label="Changes" aria-pressed={!!gitW} className={cn("size-8", gitW && "bg-muted")} onClick={toggleGit}>
              <IconFileDiff />
            </Button>
          </Tip>
        )}
        <Tip label="Session info" align="end">
          <Button variant="ghost" size="icon" aria-label="Session info" aria-pressed={rail} className={cn("size-8", rail && "bg-muted")} onClick={() => setRail((r) => !r)}>
            <IconLayoutSidebarRight />
          </Button>
        </Tip>
        <DropdownMenu>
          <Tip label="Session" align="end">
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="size-8" aria-label="Session">
                <IconDots />
              </Button>
            </DropdownMenuTrigger>
          </Tip>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setRenaming(true)}>
              <IconPencil />
              Rename
            </DropdownMenuItem>
            {/* Only from Relay's list: Claude Code's file stays, so the Claude app still has it. */}
            {!isImported(session) && (
              <DropdownMenuItem onSelect={() => deleteSession(session.id).catch((e) => toast.error(errorText(e)))}>
                <IconArchive />
                Archive
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </PageHeader>

      {missing ? (
        <MissingChat session={session} />
      ) : (
      /* Laid out as a chat: as wide as Settings > Code allows, centred past that. */
      <div className="@container/chat relative min-h-0 flex-1" style={{ "--chat-max": `${CHAT_WIDTHS[chatWidth].px}px` } as CSSProperties}>
      {/* AI Elements' Conversation: follows new output while you're at the bottom, stays put if
          you've scrolled up to read. Keyed by session so each opens at its end. */}
      <AiConversation key={session.id} initial="instant" resize={settled ? "smooth" : "instant"} className="absolute inset-0 [clip-path:inset(0_0_16px)]">
        <ConversationContent
          scrollClassName="no-scrollbar overscroll-contain"
          // Room at the end for the composer floating over it.
          style={{ paddingBottom: composerH + 60 }}
          className="px-4 pt-5 @3xl/chat:px-[max(100px,calc((100cqw_-_var(--chat-max))/2))]"
        >
          {/* Ctrl+= / Ctrl+- zoom what's said, as in a Telegram chat (the same zoom); the
              column's width and the composer stay as they are. */}
          {/* One rhythm: 12px between entries, 8px between lines in a row (tool calls,
              thinking, notices), so a run of them reads as one block. A line with pictures keeps
              the 12px. */}
          <div ref={skipOffscreen} className="chat-items flex flex-col gap-3 [&>[data-line='']+[data-line='']]:-mt-1" style={zoom === 1 ? undefined : { zoom }}>
          {!items ? (
            <div className="flex justify-center py-10">
              <Spinner className="text-muted-foreground" />
            </div>
          ) : items.length === 0 ? (
            // A new session: just the composer for now, blank above it.
            null
          ) : (
            <OpenChange.Provider value={openChange}>
            <OpenFileLink.Provider value={openChange}>
            <UserMessageActions.Provider value={messageActions}>
            <ItemList
              items={items}
              // Working in the Claude app counts too: its file shows each step as it lands.
              running={session.running || session.busyElsewhere}
              live={(session.running && !session.waiting) || session.busyElsewhere}
              projectPath={project?.path}
              // Through the queue: it goes now if Claude is free, else once the turn ends.
              onReply={reply}
            />
            </UserMessageActions.Provider>
            </OpenFileLink.Provider>
            </OpenChange.Provider>
          )}
          </div>
        </ConversationContent>
        <ConversationScrollButton bottom={composerH + 12} />
      </AiConversation>

      <Composer key={`composer-${session.id}`} session={session} boxRef={composerBox} pending={pending} projectPath={project?.path} onOpenPlan={openPlan} onOpenSettings={onOpenSettings} />

      </div>
      )}
    </div>

    {/* The plan waiting on you, read in full, in a side panel as in the Claude app: the
        conversation narrows to make room rather than being covered. */}
    <AnimatePresence initial={false}>
      {plan && (
        <SlideAside key="plan" label="Plan" width={PLAN_W}>
          <div className="flex h-full flex-col">
            {/* Level with the page's header, its etched line the divider. The 38px close button
                sits 9px in from the top and, to match, 9px in from the right. */}
            <PageHeader etched className="pr-2.25 pl-5">
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-muted-foreground">Plan</span>
              <Button variant="ghost" size="icon-sm" onClick={() => setPlanFor(null)}>
                <IconX />
                <span className="sr-only">Close</span>
              </Button>
            </PageHeader>
            <ScrollArea className="min-h-0 flex-1">
              <div className="px-5 pt-4 pb-6">
                <Markdown text={planText(plan)} className="text-foreground" />
              </div>
            </ScrollArea>
          </div>
        </SlideAside>
      )}
      {/* A changed file, as the Claude app opens one: beside the conversation, with its changes. */}
      {gitW && project && (
        <SlideAside key="git" label="Changes" width={gitW} size={GIT_SIZE} taken={rail ? RAIL_W : 0}>
          <GitDiffPanel
            cwd={project.path}
            uncommitted={git}
            last={lastTurn}
            scope={scope}
            onScope={(s) => {
              setGitFocus(null);
              setScope(s);
            }}
            focus={gitFocus}
            onClose={() => setGitW(null)}
          />
        </SlideAside>
      )}
      {rail && (
        <SlideAside key="rail" label="Session info" width={RAIL_W}>
          <SessionRail session={session} project={project} git={git} onOpenChanges={() => { setRail(false); setScope("uncommitted"); openGit(); }} />
        </SlideAside>
      )}
    </AnimatePresence>
    </div>
  );
}

