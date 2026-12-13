// The new-session page, as the Claude app's: pick the folder to work in, then write the first
// message. The session only starts when that message goes, so nothing is made until you send.

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { IconCheck, IconChevronDown, IconDeviceLaptop, IconFolder, IconFolderPlus, IconX } from "@tabler/icons-react";
import { toast } from "sonner";
import { api, errorText } from "@/api";
import { ComposerAttach, ComposerField, ComposerOptions, ComposerSubmit, ComposerTray } from "@/components/composer-tray";
import { PageHeader, PageTitle } from "@/components/page-header";
import { InputGroupTextarea } from "@/components/ui/input-group";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { AgentProject } from "@/agent/types";
import { addProject, newSession, useAgent } from "@/agent/store";
import { lastProvider, pickFor, rememberProvider } from "@/agent/model-pick";
import type { AgentMode, AgentProvider, AgentSession } from "@/agent/types";
import { ModeMenu, ModelMenu } from "./conversation";
import { cn } from "@/lib/utils";
import { CHAT_WIDTHS, useCodeWidth } from "@/telegram/chat-width";

/**
 * What the mode and model menus show before the session exists: a stand-in that hasn't started,
 * so they offer every choice, Claude or Codex included. Model and effort picks are remembered per
 * agent (model-pick.ts), which is where the new session starts from.
 */
const standIn = (projectId: string, mode: AgentMode, plan: boolean, provider: AgentProvider): AgentSession => ({
  id: "new-session",
  projectId,
  title: "",
  mode,
  plan,
  started: false,
  model: null,
  effort: null,
  createdAt: 0,
  updatedAt: 0,
  live: false,
  running: false,
  waiting: 0,
  busyElsewhere: false,
  fromClaude: false,
  external: false,
  origin: null,
  provider,
});

/**
 * The folder button under the composer, as the Claude app's: your folders, most recently used
 * first, the current one ticked, and Open a Folder to add another.
 */
function FolderMenu({ projects, current, onPick, onOpen }: {
  projects: AgentProject[];
  current: AgentProject | null;
  onPick: (id: string) => void;
  onOpen: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="text-muted-foreground" title={current?.path}>
          <IconFolder />
          <span className="max-w-40 truncate">{current?.name ?? "Choose Folder"}</span>
          <IconChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-64">
        {projects.length > 0 && (
          <>
            <DropdownMenuLabel>Recent</DropdownMenuLabel>
            {projects.map((p) => (
              <DropdownMenuItem key={p.id} onSelect={() => onPick(p.id)} title={p.path} className="pr-2">
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                {p.id === current?.id && <IconCheck className="text-primary" />}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem onSelect={onOpen}>Open a Folder</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function NewSessionPage({ onOpenSettings }: { onOpenSettings: () => void }) {
  const agent = useAgent();
  const chatWidth = useCodeWidth();
  // Starts on the folder you last worked in (sessions are most recent first).
  const [projectId, setProjectId] = useState(() => agent.sessions[0]?.projectId ?? agent.projects[0]?.id ?? null);
  const project = agent.projects.find((p) => p.id === projectId) ?? null;
  // Most recently used first: by each folder's latest session, then the rest as listed.
  const lastUsed = (id: string) => agent.sessions.find((s) => s.projectId === id)?.updatedAt ?? 0;
  const recent = [...agent.projects].sort((a, b) => lastUsed(b.id) - lastUsed(a.id));
  const [text, setText] = useState("");
  // Pictures to go with the first message, as data URLs.
  const [pics, setPics] = useState<string[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const addImages = (files: File[]) => {
    for (const f of files.filter((f) => f.type.startsWith("image/"))) {
      const r = new FileReader();
      r.onload = () => setPics((list) => (list.includes(String(r.result)) ? list : [...list, String(r.result)]));
      r.onerror = () => toast.error(`Couldn't read ${f.name}`);
      r.readAsDataURL(f);
    }
  };
  const [sending, setSending] = useState(false);
  // Starts in your last session's mode, with the agent you picked last.
  const [mode, setMode] = useState<AgentMode>(() => agent.sessions[0]?.mode ?? "supervised");
  const [plan, setPlan] = useState(false);
  const [provider, setProvider] = useState<AgentProvider>(lastProvider);
  const draft = standIn(projectId ?? "", mode, plan && provider === "claude", provider);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => box.current?.focus(), []);

  const addFolder = async () => {
    try {
      const path = await api.pickFolder("Choose a folder to work in");
      if (!path) return;
      setProjectId((await addProject(path)).id);
      box.current?.focus();
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const send = async () => {
    const t = text.trim();
    if ((!t && !pics.length) || !project || sending) return;
    setSending(true);
    try {
      // Creating it opens it, so this page gives way to it.
      const s = await newSession(project.id, mode, plan);
      const { model, effort } = pickFor(s);
      await api.agent.send(s.id, t, model, effort, pics);
    } catch (e) {
      toast.error(errorText(e));
      setSending(false);
    }
  };

  return (
    <div className="flex h-full min-w-0 flex-col">
      <PageHeader etched>
        <PageTitle>New session</PageTitle>
      </PageHeader>

      <div className="@container/chat relative min-h-0 flex-1" style={{ "--chat-max": `${CHAT_WIDTHS[chatWidth].px}px` } as CSSProperties}>
        {/* The folders, centred above the composer. Card 10px, rows 7px inside its 3px padding. */}
        <div className="flex h-full items-center justify-center overflow-y-auto px-4 pb-32">
          <div className="w-full max-w-md">
            <p className="mb-2 px-1 text-sm text-muted-foreground">Where should it work?</p>
            <div role="listbox" aria-label="Folder" className="flex flex-col gap-1 rounded-[10px] border bg-card p-[3px]">
              {agent.projects.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  role="option"
                  aria-selected={p.id === projectId}
                  title={p.path}
                  onClick={() => {
                    setProjectId(p.id);
                    box.current?.focus();
                  }}
                  className={cn(
                    "flex h-9 items-center gap-2.5 rounded-[7px] px-2.5 text-left text-sm outline-hidden hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring",
                    p.id === projectId && "bg-muted",
                  )}
                >
                  <IconDeviceLaptop className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{p.name}</span>
                  {p.id === projectId && <IconCheck className="size-4 shrink-0" />}
                </button>
              ))}
              <button
                type="button"
                onClick={() => void addFolder()}
                className="flex h-9 items-center gap-2.5 rounded-[7px] px-2.5 text-left text-sm text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
              >
                <IconFolderPlus className="size-4 shrink-0" />
                <span>Choose Folder…</span>
              </button>
            </div>
          </div>
        </div>

        {/* The composer where a conversation's sits, so the first message stays put as the session opens. */}
        <div className="absolute inset-x-0 bottom-0 px-2 pb-3 @3xl/chat:px-[max(92px,calc((100cqw_-_var(--chat-max))/2_-_8px))]">
          <ComposerTray
            onDragOver={(e) => e.dataTransfer.types.includes("Files") && e.preventDefault()}
            onDrop={(e) => {
              if (!e.dataTransfer.files.length) return;
              e.preventDefault();
              addImages(Array.from(e.dataTransfer.files));
            }}
          >
            <ComposerField>
              {pics.length > 0 && (
                <div className="order-first flex w-full flex-wrap gap-2 p-2 pb-0">
                  {pics.map((src, i) => (
                    <div key={src.slice(-64) + i} className="relative h-16">
                      <img src={src} alt="Attached picture" className="h-full w-auto rounded-md corner-smooth border object-cover" />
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
                onPaste={(e) => {
                  const files = Array.from(e.clipboardData.files);
                  if (!files.some((f) => f.type.startsWith("image/")) || e.clipboardData.types.includes("text/plain")) return;
                  e.preventDefault();
                  addImages(files);
                }}
                ref={box}
                data-fast-caret-glide=""
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void send();
                  }
                }}
                rows={1}
                placeholder={project ? `What should it do in ${project.name}?` : "Choose a folder first"}
                aria-label="First message"
                className="no-scrollbar max-h-50 min-h-[calc(1.4em+16px)] pt-3 pr-4 pb-1 pl-[18px] text-title leading-[1.4] md:text-title"
              />
              <ComposerSubmit ready={(!!text.trim() || pics.length > 0) && !!project} busy={sending} label="Send" onClick={() => void send()} />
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
              <FolderMenu
                projects={recent}
                current={project}
                onPick={(id) => {
                  setProjectId(id);
                  box.current?.focus();
                }}
                onOpen={() => void addFolder()}
              />
              <ModelMenu
                session={draft}
                onProvider={(p) => {
                  rememberProvider(p);
                  setProvider(p);
                }}
              />
              <ModeMenu
                session={draft}
                onOpenSettings={onOpenSettings}
                onChange={(m, p) => {
                  setMode(m);
                  setPlan(p);
                  box.current?.focus();
                }}
              />
            </ComposerOptions>
          </ComposerTray>
        </div>
      </div>
    </div>
  );
}
