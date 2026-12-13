import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  IconCheck,
  IconChevronDown,
  IconDots,
  IconFileDiff,
  IconLayoutSidebarRight,
  IconListCheck,
  IconPencil,
  IconPlayerStopFilled,
  IconShieldCheck,
  IconArchive,
  IconX,
} from "@tabler/icons-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { toast } from "sonner";
import { api, errorText } from "@/api";
import { ComposerAttach, ComposerField, ComposerOptions, ComposerSubmit, ComposerTray } from "@/components/composer-tray";
import { PageHeader, PageTitle } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { InputGroupTextarea } from "@/components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import { SidebarHoverPill } from "@/components/sidebar-hover-pill";
import { ProviderIcon } from "@/agent/provider-icon";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { CHAT_WIDTHS, useCodeWidth } from "@/telegram/chat-width";
import { useChatZoom, useChatZoomKeys } from "@/telegram/zoom";
import { clearSuggestion, deleteSession, loadItems, setMode, setProvider, useAgent } from "@/agent/store";
import { EFFORTS, effortsFor, loadCodexModels, modelFor, modelsFor, pickFor, setSessionPick, usePickVersion, type Effort } from "@/agent/model-pick";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { AgentMode, AgentProject, AgentSession, AgentToolItem } from "@/agent/types";
import { loadBypass, useBypassAllowed } from "@/agent/bypass";
import { queueMessage, sendNow, unqueue, useQueue, type Queued } from "@/agent/queue";
import { ItemList, OpenChange, PendingDock, pendingOf, planText, replyInstead } from "./items";
import { Markdown, OpenFileLink } from "./markdown";
import { CodeSection, langOf } from "./code-view";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { GitDiffPanel, useGitDiff } from "./diff-panel";
import { RAIL_W, SessionRail } from "./session-rail";
import { ScrollArea } from "@/components/ui/scroll-area";
import { smooth } from "@/lib/motion";
import {
  Conversation as AiConversation,
  ConversationContent,
  ConversationEmptyState,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import { GlanceHost, openPicture } from "@/components/chats/glance";
import { UsageComposer, UsageHeader, usageMock } from "./usage-meter-mock";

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
 * The mode button and its menu, under the composer, laid out as the Claude app's Mode menu: Auto,
 * Manual, Accept edits and Plan with what each does, the current one's number in the accent, 1 to
 * 5 picking them while it's open. Bypass permissions is the fifth: until the Claude app's "Allow
 * bypass permissions mode" is on (agent/bypass.ts) it shows greyed out, and picking it opens
 * Settings > Code to turn that on. Plan keeps the mode underneath (Relay sends plan mode on top of it), so picking
 * another mode leaves plan mode.
 */
/**
 * What you'd half-written in each session's box, kept while you look at other chats. In memory
 * only: it lasts as long as Relay is open.
 */
const drafts = new Map<string, { text: string; pics: string[] }>();

/**
 * A project file a reply linked to, read-only in a dialog. Read through `readFile`, which refuses
 * anything outside the project; never opened with another app, so a link can't run a script.
 */
function FileViewer({ cwd, file, onClose }: { cwd: string; file: { path: string; line?: number }; onClose: () => void }) {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  // Claude links files relative to the project; an absolute one inside it is made relative.
  const root = norm(cwd);
  const abs = norm(file.path);
  const rel = abs.toLowerCase().startsWith(root.toLowerCase() + "/") ? abs.slice(root.length + 1) : abs;
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.agent.readFile(cwd, rel).then(setCode, (e) => setError(errorText(e)));
  }, [cwd, rel]);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-3 sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="truncate font-mono text-sm">
            {rel}
            {file.line ? <span className="text-muted-foreground">:{file.line}</span> : null}
          </DialogTitle>
        </DialogHeader>
        {error ? (
          <p className="text-sm text-destructive">{error}</p>
        ) : code === null ? (
          <Spinner className="text-muted-foreground" />
        ) : (
          <CodeSection framed header={false} title={rel} code={code} language={langOf(rel)} maxHeight="70vh" />
        )}
      </DialogContent>
    </Dialog>
  );
}

function ModeMenu({ session, onOpenSettings }: { session: AgentSession; onOpenSettings: () => void }) {
  const [open, setOpen] = useState(false);
  const allowed = useBypassAllowed();
  const change = (mode: AgentMode, plan: boolean) => {
    setOpen(false);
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
        {/* Styled as the chat's Attach button, in its place. */}
        <Button type="button" variant="outline" size="sm" className={cn("text-muted-foreground", session.plan && "text-primary")}>
          {session.plan ? <IconListCheck /> : <IconShieldCheck />}
          {modeLabel(session)}
        </Button>
      </DropdownMenuTrigger>
      {/* As wide as its longest line, so every mode's line stays on one row. */}
      <DropdownMenuContent
        align="start"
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
const agentName = (s: AgentSession) => (s.provider === "codex" ? "Codex" : "Claude");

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
 * The model and effort for what you send next, at the far right of the options row. One pick for
 * every session (see model-pick.ts). It floats as the right-click menus do: their glass, rows and
 * sliding hover pill, with the models scrolling (no bar) above the effort slider.
 */
function ModelMenu({ session }: { session: AgentSession }) {
  usePickVersion();
  const provider = session.provider;
  useEffect(() => {
    if (provider === "codex") void loadCodexModels();
  }, [provider]);
  const { model, effort } = pickFor(session);
  const list = modelsFor(provider);
  const current = modelFor(model, provider);
  // A model the saved file names that isn't in the list still shows, checked, after Default.
  const models = list.some((m) => m.id === model) ? list : [list[0], current, ...list.slice(1)];
  // The model's own steps (Codex models differ); the slider moves along them.
  const steps = effortsFor(provider, model);
  const picked = steps.indexOf((effort ?? current.defaultEffort ?? "medium") as Effort);
  const step = picked >= 0 ? picked : Math.max(0, steps.indexOf("medium"));
  const level = Math.max(0, EFFORTS.findIndex((e) => e.id === steps[step]));
  // Claude or Codex: chosen before the first message, then kept.
  const canSwitch = !session.started && !session.external;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className={cn(usageMock !== "composer" && "ml-auto", "text-muted-foreground")} aria-label="Model and effort">
          <ProviderIcon provider={current.provider} />
          {current.label}
          <span className="text-muted-foreground/60">{EFFORTS[level].label}</span>
          <IconChevronDown />
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="end" className="w-64 gap-0 p-2">
        {canSwitch && (
          <Tabs value={provider} onValueChange={(p) => setProvider(session.id, p as AgentSession["provider"]).catch((e) => toast.error(errorText(e)))}>
            <TabsList className="mb-2 w-full">
              <TabsTrigger value="claude">
                <ProviderIcon provider="anthropic" />
                Claude
              </TabsTrigger>
              <TabsTrigger value="codex">
                <ProviderIcon provider="openai" />
                Codex
              </TabsTrigger>
            </TabsList>
          </Tabs>
        )}
        <div className="relative isolate flex max-h-60 flex-col gap-1 overflow-y-auto no-scrollbar fade-scroll" role="listbox" aria-label="Model">
          <SidebarHoverPill rows='[data-slot="model-option"]' className="menu-hover-pill" />
          {models.map((m) => (
            <button
              key={m.id || "default"}
              type="button"
              role="option"
              aria-selected={m.id === model}
              data-slot="model-option"
              onClick={() => setSessionPick(session, { model: m.id })}
              className="relative flex w-full shrink-0 cursor-default items-center gap-2.5 rounded-md corner-smooth py-1.5 pr-8 pl-2.5 text-left text-sm outline-hidden select-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <ProviderIcon provider={m.provider} className="size-4.5 shrink-0" />
              {m.label}
              {m.id === model && <IconCheck className="absolute right-2 size-4.5 shrink-0" />}
            </button>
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
      className="menu-glass flex max-h-[30vh] min-h-0 flex-col gap-1 overflow-y-auto rounded-[14px] p-2 text-popover-foreground duration-150 ease-(--ease-out-soft) animate-in fade-in-0 slide-in-from-bottom-2"
    >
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
          <Button variant="ghost" size="icon-sm" aria-label="Edit" title="Edit" onClick={() => onEdit(q.id)}>
            <IconPencil />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label="Remove" title="Remove" onClick={() => onRemove(q.id)}>
            <IconX />
          </Button>
        </div>
      ))}
    </div>
  );
}

/**
 * The chat's writing box, for a session: the same tray, field and send button, floating over the
 * conversation's end at the same width. Permissions sit where the chat has Attach and Stickers, and
 * the send button stops Claude while it works.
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
  useEffect(() => {
    if (text || pics.length) drafts.set(session.id, { text, pics });
    else drafts.delete(session.id);
  }, [session.id, text, pics]);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState(false);
  const queued = useQueue(session.id);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => box.current?.focus(), [session.id]);
  // The agent's guess at your next message: the empty box's placeholder, and Tab takes it.
  const guess = useAgent().suggestions[session.id];
  const suggestion = !pending && !session.running && !text && !pics.length ? guess : undefined;

  const addImages = (files: File[]) => {
    const images = files.filter((f) => f.type.startsWith("image/"));
    for (const f of images) {
      const r = new FileReader();
      r.onload = () => setPics((list) => (list.includes(String(r.result)) ? list : [...list, String(r.result)]));
      r.onerror = () => toast.error(`Couldn't read ${f.name}`);
      r.readAsDataURL(f);
    }
  };
  // Pictures on the clipboard are attached; text still pastes as text.
  const paste = (e: React.ClipboardEvent) => {
    const files = Array.from(e.clipboardData.files);
    if (!files.some((f) => f.type.startsWith("image/")) || e.clipboardData.types.includes("text/plain")) return;
    e.preventDefault();
    addImages(files);
  };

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
    if ((!t && !pics.length) || sending) return;
    // While Claude works (here or in the Claude app), or behind messages already waiting, it queues.
    if (session.running || session.busyElsewhere || queued.length) {
      const id = queueMessage(session.id, t, pics);
      setText("");
      setPics([]);
      if (now && session.running) sendNow(session.id, id);
      return;
    }
    setSending(true);
    try {
      const { model, effort } = pickFor(session);
      await api.agent.send(session.id, t, model, effort, pics);
      setText("");
      setPics([]);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setSending(false);
    }
  };
  const stop = () => api.agent.stop(session.id).catch((e) => toast.error(errorText(e)));

  return (
    // As in a chat: 8px wider each side than the messages, and no wider than Settings > Chats allows.
    // Behind its lower half the page shows, so nothing peeks out below it.
    <div ref={boxRef} className="absolute inset-x-0 bottom-0 px-2 pb-3 @3xl/chat:px-[max(92px,calc((100cqw_-_var(--chat-max))/2_-_8px))]">
      <div aria-hidden className="absolute inset-x-0 bottom-0 bg-background" style={{ top: dockH ? dockH / 2 : "50%" }} />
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
      <ComposerTray
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(e) => {
          setDragging(false);
          if (!e.dataTransfer.files.length) return;
          e.preventDefault();
          addImages(Array.from(e.dataTransfer.files));
        }}
        className={cn(dragging && "ring-2 ring-primary/50")}
      >
        <ComposerField>
          {pics.length > 0 && (
            // Every picture the same height, as wide as its shape; 8px in from the field's 14px corners, so 6px.
            <div className="order-first flex w-full flex-wrap gap-2 p-2 pb-0">
              {pics.map((src, i) => (
                <div key={src.slice(-64) + i} className="group/pic relative h-16">
                  <button type="button" className="block h-full cursor-zoom-in rounded-md outline-hidden focus-visible:ring-1 focus-visible:ring-ring" onClick={(e) => openPicture(e.currentTarget.querySelector("img")!)}>
                    <img src={src} alt="Attached picture" className="h-full w-auto rounded-md corner-smooth border object-cover" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setPics((list) => list.filter((_, j) => j !== i))}
                    className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full border bg-background text-muted-foreground shadow-xs outline-hidden hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <IconX className="size-3" />
                    <span className="sr-only">Remove picture</span>
                  </button>
                </div>
              ))}
            </div>
          )}
          <InputGroupTextarea
            ref={box}
            onPaste={paste}
            // The caret glides as fast as in a Telegram chat's box (src/lib/caret-glide.ts).
            data-fast-caret-glide=""
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Tab" && suggestion && !e.shiftKey) {
                e.preventDefault();
                setText(suggestion);
                clearSuggestion(session.id);
                return;
              }
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send(e.ctrlKey || e.metaKey);
              }
            }}
            rows={1}
            placeholder={suggestion ? `${suggestion}  (Tab)` : pending ? "Or reply directly…" : session.title ? `Reply to ${agentName(session)}` : `What should ${agentName(session)} do?`}
            aria-label="Message to Claude"
            // The chat box's type and padding.
            className="no-scrollbar max-h-50 min-h-[calc(1.4em+16px)] pt-3 pr-4 pb-1 pl-[18px] text-title leading-[1.4] md:text-title"
          />
          {session.running && !text.trim() && !pics.length ? (
            <ComposerSubmit ready label="Stop" icon={<IconPlayerStopFilled />} onClick={stop} />
          ) : (
            <ComposerSubmit ready={!!text.trim() || pics.length > 0} busy={sending} label="Send" onClick={() => void send()} />
          )}
        </ComposerField>
        <ComposerOptions>
          <input
            ref={picker}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            hidden
            onChange={(e) => {
              addImages(Array.from(e.target.files ?? []));
              e.target.value = "";
              box.current?.focus();
            }}
          />
          <ComposerAttach onClick={() => picker.current?.click()} />
          <ModeMenu session={session} onOpenSettings={onOpenSettings} />
          {usageMock === "composer" && <UsageComposer />}
          <ModelMenu session={session} />
        </ComposerOptions>
      </ComposerTray>
    </div>
  );
}

export function Conversation({ session, project, onOpenSettings }: { session: AgentSession; project: AgentProject | undefined; onOpenSettings: () => void }) {
  const agent = useAgent();
  const items = agent.items[session.id];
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
  }, []);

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
  // panel is as wide as the window allows (null: closed), fixed while it's open; one side panel at
  // a time.
  const git = useGitDiff(project?.path, `${session.running}${session.busyElsewhere}`);
  // A project file a reply links to, open read-only over the conversation.
  const [fileView, setFileView] = useState<{ path: string; line?: number } | null>(null);
  const [gitW, setGitW] = useState<number | null>(null);
  const page = useRef<HTMLDivElement>(null);
  // The file it scrolls to, when opened from a changed-files card (its full path).
  const [gitFocus, setGitFocus] = useState<{ path: string } | null>(null);
  const openGit = (path?: string) => {
    // 60% of the page, so the conversation keeps the rest; 360 to 860px.
    if (!gitW) setGitW(Math.round(Math.min(860, Math.max(360, (page.current?.clientWidth ?? 1200) * 0.6))));
    git.reload();
    setPlanFor(null);
    setGitFocus(path ? { path } : null);
  };
  const toggleGit = () => (gitW ? setGitW(null) : openGit());
  // Stable, as is onReply, so opening and closing a panel doesn't draw the whole conversation again.
  const openGitNow = useRef(openGit);
  openGitNow.current = openGit;
  const openChange = useCallback((path: string) => openGitNow.current(path), []);
  const reply = useCallback((text: string) => queueMessage(session.id, text), [session.id]);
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
    <div ref={page} data-chat-page className="flex h-full min-w-0">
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
        {usageMock === "header" && <UsageHeader />}
        {project && !git.error && (
          <Button variant="ghost" size="icon" title="Changes since the last commit" aria-pressed={!!gitW} className={cn("size-8", gitW && "bg-muted")} onClick={toggleGit}>
            <IconFileDiff />
          </Button>
        )}
        <Button variant="ghost" size="icon" title="Session info" aria-pressed={rail} className={cn("size-8", rail && "bg-muted")} onClick={() => setRail((r) => !r)}>
          <IconLayoutSidebarRight />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="size-8" title="Session">
              <IconDots />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setRenaming(true)}>
              <IconPencil />
              Rename
            </DropdownMenuItem>
            {/* Only from Relay's list: Claude Code's file stays, so the Claude app still has it. */}
            <DropdownMenuItem onSelect={() => deleteSession(session.id).catch((e) => toast.error(errorText(e)))}>
              <IconArchive />
              Archive
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </PageHeader>

      {/* Laid out as a chat: as wide as Settings > Chats allows, centred past that. */}
      <div className="@container/chat relative min-h-0 flex-1" style={{ "--chat-max": `${CHAT_WIDTHS[chatWidth].px}px` } as CSSProperties}>
      {/* AI Elements' Conversation: follows new output while you're at the bottom, stays put if
          you've scrolled up to read. Keyed by session so each opens at its end. */}
      <AiConversation key={session.id} initial="instant" resize={settled ? "smooth" : "instant"} className="absolute inset-0">
        <ConversationContent
          scrollClassName="no-scrollbar overscroll-contain"
          // Room at the end for the composer floating over it.
          style={{ paddingBottom: composerH + 60 }}
          className="px-4 pt-5 @3xl/chat:px-[max(100px,calc((100cqw_-_var(--chat-max))/2))]"
        >
          {/* Ctrl+= / Ctrl+- zoom what's said, as in a Telegram chat (the same zoom); the
              column's width and the composer stay as they are. */}
          {/* One rhythm: 12px between entries, 8px between lines in a row (tool calls,
              thinking, notices), so a run of them reads as one block. */}
          <div className="chat-items flex flex-col gap-3 [&>[data-line]+[data-line]]:-mt-1" style={zoom === 1 ? undefined : { zoom }}>
          {!items ? (
            <div className="flex justify-center py-10">
              <Spinner className="text-muted-foreground" />
            </div>
          ) : items.length === 0 ? (
            <ConversationEmptyState className="py-16">
              <p className="text-sm text-muted-foreground">
                {agentName(session)} works in <span className="font-mono text-xs">{project?.path}</span>.
                <br />
                Tell it what to do.
              </p>
            </ConversationEmptyState>
          ) : (
            <OpenChange.Provider value={openChange}>
            <OpenFileLink.Provider value={(path, line) => setFileView({ path, line })}>
            <ItemList
              items={items}
              // Working in the Claude app counts too: its file shows each step as it lands.
              running={session.running || session.busyElsewhere}
              live={(session.running && !session.waiting) || session.busyElsewhere}
              projectPath={project?.path}
              // Through the queue: it goes now if Claude is free, else once the turn ends.
              onReply={reply}
            />
            </OpenFileLink.Provider>
            </OpenChange.Provider>
          )}
          </div>
        </ConversationContent>
        <ConversationScrollButton style={{ bottom: composerH + 12 }} title="Jump to the latest" />
      </AiConversation>

      {fileView && project && <FileViewer cwd={project.path} file={fileView} onClose={() => setFileView(null)} />}
      <Composer key={session.id} session={session} boxRef={composerBox} pending={pending} projectPath={project?.path} onOpenPlan={openPlan} onOpenSettings={onOpenSettings} />

      </div>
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
        <SlideAside key="git" label="Changes since the last commit" width={gitW}>
          <GitDiffPanel cwd={project.path} diff={git} focus={gitFocus} onClose={() => setGitW(null)} />
        </SlideAside>
      )}
      {rail && (
        <SlideAside key="rail" label="Session info" width={RAIL_W}>
          <SessionRail session={session} project={project} git={git} onOpenChanges={() => { setRail(false); openGit(); }} />
        </SlideAside>
      )}
    </AnimatePresence>
    </div>
  );
}

/**
 * A side panel that widens in beside the conversation and narrows away again, the conversation's
 * edge moving with it. While it moves, messages out of view skip being laid out (`data-sliding`,
 * styles.css): a long conversation wrapping all its text again on every frame couldn't keep up.
 * The panel's own content keeps its width, so it isn't laid out again either.
 */
function SlideAside({ label, width, children }: { label: string; width: number; children: ReactNode }) {
  const sliding = (on: boolean) => {
    const page = document.querySelector<HTMLElement>("[data-chat-page]");
    if (page) page.toggleAttribute("data-sliding", on);
  };
  return (
    <motion.aside
      aria-label={label}
      className="h-full shrink-0 overflow-hidden border-l"
      initial={{ width: 0 }}
      animate={{ width }}
      exit={{ width: 0 }}
      transition={smooth}
      onAnimationStart={() => sliding(true)}
      onAnimationComplete={() => sliding(false)}
    >
      <div className="h-full" style={{ width, contain: "strict" }}>
        {children}
      </div>
    </motion.aside>
  );
}
