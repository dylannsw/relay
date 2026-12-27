// The new-session page, as the Claude app's: pick the folder to work in, then write the first
// message. The session only starts when that message goes, so nothing is made until you send.

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { IconCheck, IconChevronDown, IconDeviceLaptop, IconFolder, IconFolderPlus } from "@tabler/icons-react";
import { toast } from "sonner";
import { api, errorText } from "@/api";
import { CodeComposer } from "./code-composer";
import { withFiles } from "./attach";
import { PageHeader, PageTitle } from "@/components/page-header";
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
import { lastProvider, pickFor, rememberProvider, usePickVersion } from "@/agent/model-pick";
import { useWarmAgent } from "@/agent/warm";
import type { AgentMode, AgentProvider, AgentSession } from "@/agent/types";
import { ModeMenu, ModelMenu } from "./conversation";
import { cn } from "@/lib/utils";
import { CHAT_WIDTHS, useCodeWidth } from "@/telegram/chat-width";
import { Tip } from "@/components/tip";

/**
 * What the mode and model menus show before the session exists: a stand-in that hasn't started,
 * so they offer every choice, the agent included. Model and effort picks are remembered per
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
      <Tip label={current?.path} align="start">
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="outline" size="sm" className="text-muted-foreground">
            <IconFolder />
            <span className="max-w-40 truncate">{current?.name ?? "Choose Folder"}</span>
            <IconChevronDown />
          </Button>
        </DropdownMenuTrigger>
      </Tip>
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
  const agent = { sessions: useAgent((s) => s.sessions), projects: useAgent((s) => s.projects) };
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
  // Other files to go with it, as paths; they join the message as @paths when it's sent.
  const [files, setFiles] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  // Starts in your last session's mode, with the agent you picked last.
  const [mode, setMode] = useState<AgentMode>(() => agent.sessions[0]?.mode ?? "supervised");
  const [plan, setPlan] = useState(false);
  // Read on every render: it moves on if Settings switches off all of that agent's models.
  usePickVersion();
  const provider = lastProvider();
  const draft = standIn(projectId ?? "", mode, plan && provider === "claude", provider);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => box.current?.focus(), []);

  const { model, effort } = pickFor(draft);
  useWarmAgent(text, project && !sending ? [project.id, mode, draft.plan, provider, model, effort].join() : null, () =>
    api.agent.warmNew(draft.projectId, mode, draft.plan, provider, model, effort),
  );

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
    if ((!t && !pics.length && !files.length) || !project || sending) return;
    setSending(true);
    try {
      // Creating it opens it, so this page gives way to it.
      const s = await newSession(project.id, mode, plan);
      const { model, effort } = pickFor(s);
      await api.agent.send(s.id, withFiles(t, files), model, effort, pics);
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
        <ScrollArea className="h-full" viewportClassName="flex items-center justify-center px-4 pb-32">
          <div className="w-full max-w-md">
            <p className="mb-2 px-1 text-sm text-muted-foreground">Where should it work?</p>
            <div role="listbox" aria-label="Folder" className="flex flex-col gap-1 rounded-[10px] border bg-card p-[3px]">
              {agent.projects.map((p) => (
                <Tip key={p.id} label={p.path} align="start">
                  <button
                    type="button"
                    role="option"
                    aria-selected={p.id === projectId}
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
                </Tip>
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
        </ScrollArea>

        {/* The composer where a conversation's sits, so the first message stays put as the session opens. */}
        <div className="absolute inset-x-0 bottom-0 px-2 pb-3 @3xl/chat:px-[max(92px,calc((100cqw_-_var(--chat-max))/2_-_8px))]">
          <CodeComposer
            text={text}
            setText={setText}
            pics={pics}
            setPics={setPics}
            files={files}
            setFiles={setFiles}
            boxRef={box}
            label="First message"
            placeholder={project ? `What should it do in ${project.name}?` : "Choose a folder first"}
            canSend={!!project}
            busy={sending}
            onSend={() => void send()}
            options={
              <>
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
                  onProvider={rememberProvider}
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
              </>
            }
          />
        </div>
      </div>
    </div>
  );
}
