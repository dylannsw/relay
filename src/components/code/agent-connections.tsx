// Settings → Code: how Relay reaches Claude, Codex and Gemini (each CLI and the login it uses) and how
// much of each plan's usage limits is used.
import { useCallback, useEffect, useState } from "react";
import { IconAlertCircle } from "@tabler/icons-react";
import { AGENTS } from "@/agent/model-pick";
import { ProviderIcon } from "@/agent/provider-icon";
import type { AgentConnection, AgentUsage } from "@/agent/types";
import { api, errorText } from "@/api";
import { relativeTime } from "@/format";
import { cn } from "@/lib/utils";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Tip } from "@/components/tip";

const NAMES = { claude: "Claude Code", codex: "Codex", gemini: "Gemini (Antigravity CLI)" } as const;
/** What to run once to sign in, by agent. */
const SIGN_IN = { claude: "claude", codex: "codex login", gemini: "agy" } as const;

/** Reads every agent's connection; `reload` asks again (their usage is read fresh each time). */
export function useAgentConnections() {
  const [list, setList] = useState<AgentConnection[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setList(await api.agent.connections());
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => void reload(), [reload]);
  return { list, error, loading, reload };
}

export function AgentConnections({ list, error }: { list: AgentConnection[] | null; error: string | null }) {
  if (error) {
    return (
      <p className="flex items-start gap-2 text-sm text-destructive">
        <IconAlertCircle className="mt-0.5 size-4 shrink-0" />
        {error}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {list
        ? list.map((c) => <ConnectionCard key={c.provider} c={c} />)
        : (["claude", "codex", "gemini"] as const).map((p) => <Skeleton key={p} className="h-40 rounded-xl" />)}
    </div>
  );
}

function ConnectionCard({ c }: { c: AgentConnection }) {
  const installed = !!c.path;
  const state = !installed ? "Not installed" : c.signedIn ? "Connected" : "Signed out";
  const who = c.signedIn ? [c.account, c.plan && `${c.plan} plan`].filter(Boolean).join(" · ") : null;
  return (
    <div className="rounded-xl border">
      <div className="flex items-center gap-4 p-4">
        <div className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-muted">
          <ProviderIcon provider={AGENTS[c.provider].maker} className="size-6" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">{NAMES[c.provider]}</div>
          <div className="truncate text-sm text-muted-foreground">
            {who || (installed ? `Run ${SIGN_IN[c.provider]} once to sign in.` : "Relay can't find it on this PC.")}
          </div>
        </div>
        <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
          <span className={cn("size-2 rounded-full", state === "Connected" ? "bg-success" : installed ? "bg-star" : "bg-destructive")} />
          {state}
        </span>
      </div>
      {installed && (
        <>
          <Separator />
          <div className="flex flex-col gap-4 p-4">
            {c.signedIn && <UsageWindows provider={c.provider} usage={c.usage} />}
            {c.error && (
              <p className="flex items-start gap-2 text-xs text-destructive">
                <IconAlertCircle className="mt-px size-3.5 shrink-0" />
                {c.error}
              </p>
            )}
            <Tip label={c.path} align="start">
              <p className="truncate text-xs text-muted-foreground">
                {c.version ? `Version ${c.version} · ` : ""}
                {c.path}
              </p>
            </Tip>
          </div>
        </>
      )}
    </div>
  );
}

function UsageWindows({ provider, usage }: { provider: AgentConnection["provider"]; usage: AgentUsage | null }) {
  if (!usage || usage.windows.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {NAMES[provider]} didn't report any usage limits for this account.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-4">
        {usage.windows.map((w) => (
          <div key={w.label} className="min-w-0">
            <div className="mb-1.5 flex items-baseline justify-between gap-2 text-sm">
              <span className="truncate">{w.label}</span>
              <span className={cn("shrink-0 font-medium tabular-nums", tone(w.used).text)}>{Math.round(w.used)}% used</span>
            </div>
            <Progress value={Math.min(w.used, 100)} className={cn("h-1.5", tone(w.used).bar)} />
            {w.resetsAt && <p className="mt-1.5 text-xs text-muted-foreground">{resets(w.resetsAt)}</p>}
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        Read from {provider === "gemini" ? "Antigravity CLI" : NAMES[provider]} {relativeTime(usage.at)}
      </p>
    </div>
  );
}

/** Amber from 80%, red at the limit. */
function tone(used: number) {
  if (used >= 100) return { text: "text-destructive", bar: "[&>[data-slot=progress-indicator]]:bg-destructive" };
  if (used >= 80) return { text: "text-star", bar: "[&>[data-slot=progress-indicator]]:bg-star" };
  return { text: "", bar: "" };
}

/** "Resets 3:40 pm (in 2h 13m)" within a day, else "Resets Mon 9:00 am". */
function resets(at: number) {
  const left = at - Date.now();
  if (left <= 0) return "Resets now";
  const time = new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (left < 86_400_000) {
    const h = Math.floor(left / 3_600_000);
    const m = Math.floor((left % 3_600_000) / 60_000);
    return `Resets ${time} (in ${h ? `${h}h ${m}m` : `${m}m`})`;
  }
  return `Resets ${new Date(at).toLocaleDateString(undefined, { weekday: "short" })} ${time}`;
}
