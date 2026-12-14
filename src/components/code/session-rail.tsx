import { useCallback, useEffect, useState, type ComponentType, type ReactNode } from "react";
import { IconDeviceLaptop, IconFileDiff, IconFolder, IconGitBranch } from "@tabler/icons-react";
import { api } from "@/api";
import type { AgentProject, AgentSession, ContextUsage } from "@/agent/types";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SidebarHoverPill } from "@/components/sidebar-hover-pill";
import { cn } from "@/lib/utils";
import { ContextBar, FREE, lookOf, sortParts, tokens } from "./context-bar";
import type { useGitDiff } from "./diff-panel";

export const RAIL_W = 320;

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

/**
 * The session's context window, read from the session (a running one reports it after each turn)
 * or asked for when the rail opens. Claude splits it by what fills it; Codex gives one total.
 */
function ContextSection({ session }: { session: AgentSession }) {
  const [read, setRead] = useState<{ id: string; context: ContextUsage } | null>(null);
  const [reading, setReading] = useState(false);
  const [hover, setHover] = useState<string | null>(null);
  const context = session.context ?? (read?.id === session.id ? read.context : null);

  const load = useCallback(
    (force: boolean) => {
      const id = session.id;
      setReading(true);
      api.agent
        .context(id, force)
        .then((c) => c && setRead({ id, context: c }))
        .catch(() => {})
        .finally(() => setReading(false));
    },
    [session.id],
  );
  // Read when it opens and after each turn: between turns the answer is current.
  useEffect(() => {
    if (session.started && !session.running) load(false);
  }, [load, session.started, session.running, session.updatedAt]);

  const parts = sortParts(context?.parts ?? []);
  const buffer = parts.find((p) => p.buffer);
  const free = context ? Math.max(0, context.total - context.used - (buffer?.tokens ?? 0)) : 0;
  const pointed = parts.find((p) => p.id === hover);

  // One line, as Claude Code shows it: how full on the left, the counts on the right. Pointing at a
  // part of the bar shows that part instead.
  const pct = (n: number) => `${Math.round((n / (context?.total || 1)) * 100)}%`;
  let left: ReactNode;
  let right: ReactNode = null;
  if (!session.started) left = <span className="text-muted-foreground">Empty until the first message</span>;
  else if (!context) left = <span className="text-muted-foreground">{reading ? "Reading…" : "Couldn't read the context window"}</span>;
  else if (pointed) {
    left = (
      <>
        {pointed.label} <span className="text-muted-foreground">{pointed.buffer ? "kept free" : pct(pointed.tokens)}</span>
      </>
    );
    right = tokens(pointed.tokens);
  } else {
    left = `${pct(context.used)} used`;
    right = `${tokens(context.used)} / ${tokens(context.total)}`;
  }

  return (
    <div className="px-2">
      {/* A grid, not a flex row: the scroll area lays out as a table, where a truncated line's full
          width would otherwise widen the rail. */}
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-2 text-sm">
        <p className="truncate">{left}</p>
        {right && <p className="text-muted-foreground tabular-nums">{right}</p>}
      </div>
      <ContextBar context={context} hover={hover} onHover={setHover} className="mt-2" />
      {context && (
        // A row is let go only when the pointer leaves the list (or reaches Free space), so the pill
        // holds across the gaps and slides from row to row instead of fading out and back in.
        <div onMouseLeave={() => setHover(null)} className="relative isolate mt-3 -mx-1.5 flex flex-col gap-1">
          {/* One pill that glides between rows. It follows the row marked selected, which is whichever
              part is pointed at, in the legend or in the bar. */}
          <SidebarHoverPill follow="selected" rows="[data-legend-row]" selected='[aria-selected="true"]' className="rounded-lg bg-muted" />
          {parts.map((p, i) => (
            <Legend
              key={p.id}
              {...lookOf(p, i)}
              label={p.label}
              value={tokens(p.tokens)}
              active={hover === p.id}
              muted={p.buffer}
              onHover={(on) => setHover(on ? p.id : null)}
            />
          ))}
          <Legend {...FREE} label="Free space" value={tokens(free)} muted onHover={() => setHover(null)} />
        </div>
      )}
    </div>
  );
}

/** A legend entry: pointing at it lights its block up in the bar. */
function Legend({
  color,
  icon: Icon,
  label,
  value,
  active,
  muted,
  onHover,
}: {
  color: string;
  icon: ComponentType<{ className?: string; style?: React.CSSProperties }>;
  label: string;
  value: string;
  active?: boolean;
  muted?: boolean;
  onHover?: (on: boolean) => void;
}) {
  return (
    <div
      data-legend-row={onHover ? "" : undefined}
      aria-selected={onHover ? !!active : undefined}
      onMouseEnter={onHover && (() => onHover(true))}
      className={cn("flex h-7 min-w-0 items-center gap-2.5 rounded-lg px-1.5 text-sm", muted && "text-muted-foreground")}
    >
      <Icon className="size-4 shrink-0" style={{ color }} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="shrink-0 text-muted-foreground tabular-nums">{value}</span>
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

  // The folder's name, then its path cut in the middle so both ends show.
  const path = project?.path ?? "";
  const shortPath = path.length > 26 ? `${path.slice(0, 14)}…${path.slice(-8)}` : path;

  return (
    <ScrollArea className="h-full">
      <div className="px-2 pb-4 select-none" aria-label={`Session ${session.title || "New session"}`}>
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
        <ContextSection session={session} />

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
