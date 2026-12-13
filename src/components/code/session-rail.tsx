import { useMemo, type ComponentType, type ReactNode } from "react";
import { IconChevronDown, IconDeviceLaptop, IconFileDiff, IconFolder, IconGitBranch } from "@tabler/icons-react";
import type { AgentProject, AgentSession } from "@/agent/types";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import type { useGitDiff } from "./diff-panel";

export const RAIL_W = 320;

/**
 * MOCK: the backend doesn't report token usage yet (nothing in AgentSession or the stream events),
 * so the Context section shows this sample, scaled to a 400K window. Replace with the CLI's
 * per-turn `usage` and the /context breakdown once the backend sends them.
 */
const CONTEXT = {
  total: 400_000,
  autoCompact: "Auto (400K)",
  buffer: 33_000,
  parts: [
    { id: "messages", label: "Messages", tokens: 123_700, dot: "bg-primary" },
    { id: "tools", label: "System tools", tokens: 18_800, dot: "bg-orange-500" },
    { id: "mcp", label: "MCP tools", tokens: 16_700, dot: "bg-teal-500" },
    { id: "prompt", label: "System prompt", tokens: 11_000, dot: "bg-star" },
    { id: "skills", label: "Skills", tokens: 10_000, dot: "bg-muted-foreground/60" },
    { id: "memory", label: "Memory files", tokens: 1_100, dot: "bg-muted-foreground/40" },
  ],
  compacted: "24 minutes ago",
};

const k = (n: number) => (n >= 100_000 ? `${(n / 1000).toFixed(0)}K` : n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, "")}K` : String(n));
const pct = (n: number) => `${((n / CONTEXT.total) * 100).toFixed(1)}%`;

function Heading({ children }: { children: ReactNode }) {
  return <h3 className="px-2 pt-4 pb-1 text-sm font-medium">{children}</h3>;
}

/** An icon, a label and whatever sits at the end. A button when `onClick` is given. */
function Row({ icon: Icon, children, end, onClick }: { icon?: ComponentType<{ className?: string }>; children: ReactNode; end?: ReactNode; onClick?: () => void }) {
  const body = (
    <>
      {Icon && <Icon className="size-4.5 shrink-0 text-muted-foreground" />}
      <span className="min-w-0 flex-1 truncate text-left">{children}</span>
      {end}
    </>
  );
  const cls = "flex min-h-8 w-full items-center gap-2.5 rounded-lg px-2 text-sm";
  return onClick ? (
    <button type="button" onClick={onClick} className={cn(cls, "outline-none hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring")}>
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}

function Legend({ dot, label, value, share, muted }: { dot: string; label: string; value: string; share?: string; muted?: boolean }) {
  return (
    <div className={cn("flex min-h-7 items-center gap-2.5 px-2 text-sm", muted && "text-muted-foreground")}>
      <span className={cn("size-2.5 shrink-0 rounded-[3px]", dot)} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="tabular-nums text-muted-foreground">{value}</span>
      <span className="w-12 text-right tabular-nums">{share ?? "—"}</span>
    </div>
  );
}

export function SessionRail({
  session,
  project,
  git,
  onOpenChanges,
}: {
  session: AgentSession;
  project: AgentProject | undefined;
  git: ReturnType<typeof useGitDiff>;
  onOpenChanges: () => void;
}) {
  const files = git.files ?? [];
  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);

  const used = useMemo(() => CONTEXT.parts.reduce((n, p) => n + p.tokens, 0), []);
  const free = CONTEXT.total - used - CONTEXT.buffer;
  // The folder's name, then its path cut in the middle so both ends show.
  const path = project?.path ?? "";
  const shortPath = path.length > 26 ? `${path.slice(0, 14)}…${path.slice(-8)}` : path;

  return (
    <ScrollArea className="h-full">
      <div className="px-2 pb-4" aria-label={`Session ${session.title || "New session"}`}>
        <Heading>Environment</Heading>
        {/* MOCK: the PC's name isn't read yet. */}
        <Row icon={IconDeviceLaptop}>This PC</Row>
        {project && (
          <Row icon={IconFolder}>
            {project.name} <span className="text-muted-foreground">· {shortPath}</span>
          </Row>
        )}
        {git.branch && <Row icon={IconGitBranch}>{git.branch}</Row>}

        <div className="mx-2 mt-3 border-t" />
        <Heading>Context</Heading>
        <div className="px-2">
          <div className="mb-2 flex items-baseline justify-between text-sm">
            <span>{Math.round((used / CONTEXT.total) * 100)}% used</span>
            <span className="tabular-nums text-muted-foreground">
              {k(used)} / {k(CONTEXT.total)}
            </span>
          </div>
          <div className="flex h-1.5 gap-px overflow-hidden rounded-full bg-foreground/10">
            {CONTEXT.parts.map((p) => (
              <span key={p.id} className={p.dot} style={{ width: `${(p.tokens / CONTEXT.total) * 100}%` }} />
            ))}
          </div>
          <div className="mt-3 flex items-center justify-between text-sm">
            <span>Auto-compact at</span>
            <span className="flex items-center gap-1 text-muted-foreground">
              {CONTEXT.autoCompact}
              <IconChevronDown className="size-4" />
            </span>
          </div>
          <p className="mt-1 mb-2 text-xs text-muted-foreground">Lower uses less of your limit. Claude summarizes older messages sooner.</p>
        </div>
        {CONTEXT.parts.map((p) => (
          <Legend key={p.id} dot={p.dot} label={p.label} value={k(p.tokens)} share={pct(p.tokens)} />
        ))}
        <div className="h-2" />
        <Legend muted dot="bg-muted-foreground/30" label="Autocompact buffer" value={k(CONTEXT.buffer)} share={pct(CONTEXT.buffer)} />
        <Legend muted dot="bg-foreground/10" label="Free space" value={k(free)} share={pct(free)} />
        <p className="mt-2 px-2 text-xs text-muted-foreground">Compacted {CONTEXT.compacted}</p>

        <div className="mx-2 mt-3 border-t" />
        <Heading>Changes</Heading>
        {files.length > 0 ? (
          <div className="flex items-center gap-1">
            <Row icon={IconFileDiff} onClick={onOpenChanges}>
              <span className="text-success">+{added}</span> <span className="text-destructive">−{removed}</span>
            </Row>
            {/* Opening a PR isn't wired up. */}
            <Button variant="secondary" size="sm" disabled title="Not wired up yet" className="shrink-0">
              Create PR
            </Button>
          </div>
        ) : (
          <p className="px-2 py-1 text-sm text-muted-foreground">No changes since the last commit.</p>
        )}
      </div>
    </ScrollArea>
  );
}
