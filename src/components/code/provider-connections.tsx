// Settings > Code > Providers: how Relay reaches Claude, Codex and Gemini (each CLI, its version and updates, and
// the login it uses), how much of each plan's usage limits is used, and which of its models the model menu offers.
import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { IconAlertCircle, IconDownload, IconRefresh } from "@tabler/icons-react";
import { AGENT_ORDER, AGENTS, isModelOn, loadModels, modelsFor, setModelOn, shownModels, usePickVersion } from "@/agent/model-pick";
import { providerColor, ProviderIcon } from "@/agent/provider-icon";
import type { AgentCli, AgentConnection, AgentUsage } from "@/agent/types";
import { api, errorText } from "@/api";
import { relativeTime } from "@/format";
import { cn } from "@/lib/utils";
import { checkCliUpdate, CLI_NAMES, CLIS, installCliUpdate, useUpdater, type CliUpdate } from "@/updater";
import { IconSwap } from "@/components/icon-swap";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { FOLD, RowChevron } from "@/components/sidebar-row";
import { SectionTitle } from "@/components/section-title";
import { Tip } from "@/components/tip";
import { UpdateLine } from "@/components/update-line";

const NAMES = { claude: "Claude Code", codex: "Codex", gemini: "Gemini (Antigravity CLI)" } as const;
/** What to run once to sign in, by agent. */
const SIGN_IN = { claude: "claude", codex: "codex login", gemini: "agy" } as const;

/** Reads every agent's connection; `reload` asks again (their usage is read fresh each time). */
function useAgentConnections() {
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

/** Asks for each provider's models; one that already answered isn't asked again. */
const loadAllModels = () => AGENT_ORDER.forEach((p) => void loadModels(p));

export function ProviderConnections({ title }: { title: string }) {
  const { list, error, loading, reload } = useAgentConnections();
  const { clis } = useUpdater();
  useEffect(loadAllModels, []);
  const checking = loading || CLIS.some((cli) => clis[cli].status.kind === "checking");
  return (
    <>
      <SectionTitle
        action={
          <Tip label="Refresh" align="end">
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Refresh"
              disabled={checking}
              onClick={() => {
                void reload();
                loadAllModels();
                for (const cli of CLIS) void checkCliUpdate(cli);
              }}
            >
              <IconSwap>{checking ? <Spinner /> : <IconRefresh />}</IconSwap>
            </Button>
          </Tip>
        }
      >
        {title}
      </SectionTitle>
      {error ? (
        <p className="flex items-start gap-2 text-sm text-destructive">
          <IconAlertCircle className="mt-0.5 size-4 shrink-0" />
          {error}
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {list
            ? list.map((c) => <ConnectionCard key={c.provider} c={c} update={c.provider === "gemini" ? null : clis[c.provider]} />)
            : (["claude", "codex", "gemini"] as const).map((p) => <Skeleton key={p} className="h-40 rounded-xl" />)}
        </div>
      )}
    </>
  );
}

/** What the version's tooltip says: how it stands against the newest one, when that's known. */
function versionNote({ status, checkedAt }: CliUpdate) {
  if (status.kind === "elsewhere") {
    return status.by === "app" ? "Comes with the Codex app and updates with it" : "Relay can't update this copy. Update it the way you installed it";
  }
  if (status.kind === "current") return checkedAt ? `Up to date, checked ${relativeTime(checkedAt)}` : "Up to date";
  return null;
}

/** `update`: the CLI's update state, or null for Antigravity, which updates itself. */
function ConnectionCard({ c, update }: { c: AgentConnection; update: CliUpdate | null }) {
  const installed = !!c.path;
  // The updater's reading is newer after an update; the connection's is there before any check.
  const version = update?.installed ?? c.version;
  const note = update && versionNote(update);
  const state = !installed ? "Not installed" : c.signedIn ? "Connected" : "Signed out";
  const who = c.signedIn ? [c.account, c.plan && `${c.plan} plan`].filter(Boolean).join(" · ") : null;
  const maker = AGENTS[c.provider].maker;
  const color = providerColor(maker);
  return (
    <div className="rounded-xl border">
      {/* Lit in the mark's colour, which also tints its tile; a mark in the text colour gets a grey tile and the default
          browser card's soft white, in dark mode only.
          The light ends at the bottom edge, so the divider never cuts it off. */}
      <div
        data-lit-card=""
        className="relative flex items-center gap-4 rounded-t-xl p-4 [--lit-height:100%] last:rounded-b-xl dark:[--media-a:rgb(255_255_255/50%)]"
        style={color ? { "--media-a": color } as CSSProperties : undefined}
      >
        <div className={cn("flex size-11 shrink-0 items-center justify-center rounded-xl", color ? "bg-[color-mix(in_oklab,var(--media-a)_15%,var(--muted))]" : "bg-muted")}>
          <ProviderIcon provider={maker} className="size-6" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">{NAMES[c.provider]}</div>
          <div className="flex text-sm text-muted-foreground">
            <span className="truncate">
              {who || (installed ? `Run ${SIGN_IN[c.provider]} once to sign in.` : "Relay can't find it on this PC.")}
            </span>
            {who && version && (
              <span className="shrink-0 whitespace-pre">
                {" · "}
                {note ? <Tip label={note}><span>v{version}</span></Tip> : `v${version}`}
              </span>
            )}
          </div>
        </div>
        <span className={cn("flex shrink-0 items-center gap-1.5 text-xs", state === "Connected" ? "text-success" : "text-muted-foreground")}>
          <span className={cn("size-2 rounded-full", state === "Connected" ? "bg-success" : installed ? "bg-star" : "bg-destructive")} />
          {state}
        </span>
      </div>
      {installed && update && c.provider !== "gemini" && <CliUpdateRow cli={c.provider} status={update.status} />}
      {installed && (c.signedIn || c.error) && (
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
          </div>
        </>
      )}
      {installed && <ProviderModels provider={c.provider} />}
    </div>
  );
}

/** The provider's models, folded away, each with a switch for whether the model menu offers it. */
function ProviderModels({ provider }: { provider: AgentConnection["provider"] }) {
  usePickVersion();
  const [open, setOpen] = useState(false);
  const models = modelsFor(provider);
  if (!models.length) return null;
  const on = shownModels(provider).length;
  return (
    <>
      <Separator />
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="flex w-full items-center gap-2 rounded-b-xl px-4 py-3.5 text-left text-sm outline-none focus-visible:ring-1 focus-visible:ring-ring">
          <span className="flex-1 font-medium">Models</span>
          <span className="text-muted-foreground tabular-nums">{on} of {models.length}</span>
          <RowChevron open={open} />
        </CollapsibleTrigger>
        <CollapsibleContent className={FOLD}>
          <div className="px-4 pb-3">
            <p className="pb-2 text-xs text-muted-foreground">
              Models you turn off leave the model menu. Sessions already using one keep it.
            </p>
            {models.map((m) => (
              <label key={m.id} className="flex min-h-10 items-center justify-between gap-4 text-sm">
                <span className="min-w-0 truncate">{m.label}</span>
                <Switch size="sm" checked={isModelOn(provider, m.id)} onCheckedChange={(v) => setModelOn(provider, m.id, v)} aria-label={m.label} />
              </label>
            ))}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </>
  );
}

/** A CLI's update, only while there's something to do or wait for. */
function CliUpdateRow({ cli, status: s }: { cli: AgentCli; status: CliUpdate["status"] }) {
  if (s.kind !== "available" && s.kind !== "updating" && s.kind !== "error") return null;
  const name = CLI_NAMES[cli];
  return (
    <>
      <Separator />
      <div className="flex min-h-16 items-center gap-3 px-4 py-3.5">
        {s.kind === "available" && (
          <>
            <UpdateLine icon={<IconDownload className="text-primary" />} detail="Sessions already open keep the old version until they restart.">
              {name} {s.latest} is available
            </UpdateLine>
            <Button className="shrink-0" onClick={() => void installCliUpdate(cli)}>
              Update
            </Button>
          </>
        )}
        {s.kind === "updating" && <UpdateLine icon={<Spinner />}>Updating {name} to {s.latest}…</UpdateLine>}
        {s.kind === "error" && <UpdateLine icon={<IconAlertCircle className="text-destructive" />}>{s.message}</UpdateLine>}
      </div>
    </>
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
