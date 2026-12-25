// The model and effort under the Code composer. Each session shows what its saved conversation
// last ran on (the same file the Claude app and the CLI write), and a pick made here is sent with the
// next message: Claude Code reads both as its process starts, so the backend restarts an idle
// process (resuming the same conversation) when they've changed.

import { useSyncExternalStore } from "react";
import { api } from "@/api";
import type { AgentProvider, AgentSession } from "./types";

/** Who makes a model, for its icon. */
export type Provider = "anthropic" | "openai" | "google";

/** Each agent's maker (for its icon), its name in the UI, and the app its chats are imported from. */
export const AGENTS: Record<AgentProvider, { maker: Provider; name: string; app: string }> = {
  claude: { maker: "anthropic", name: "Claude", app: "Claude" },
  codex: { maker: "openai", name: "Codex", app: "Codex" },
  gemini: { maker: "google", name: "Gemini", app: "Antigravity" },
};

/** Every agent, in the order the model menu lists them. */
export const AGENT_ORDER: AgentProvider[] = ["claude", "codex", "gemini"];

export interface AgentModel {
  /** What `claude --model` (or Codex's `model`) takes; "" leaves it to the agent's own default. */
  id: string;
  label: string;
  provider: Provider;
  /** The effort steps this model offers (`CLAUDE_EFFORTS` when its CLI hasn't said), and its default. */
  efforts?: string[];
  defaultEffort?: string | null;
}

/**
 * Claude models Relay knows without asking: the whole list until the CLI answers, and after that the
 * ones it leaves out (it names only the newest of each kind), listed below its own.
 */
const BUILT_IN: AgentModel[] = [
  { id: "claude-fable-5-2", label: "Claude Fable 5.2", provider: "anthropic" },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5", provider: "anthropic" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", provider: "anthropic" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", provider: "anthropic" },
  { id: "claude-opus-4-5", label: "Claude Opus 4.5", provider: "anthropic" },
  { id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5", provider: "anthropic" },
  { id: "claude-haiku-4-5", label: "Claude Haiku 4.5", provider: "anthropic" },
];

/** Every effort step, low to ultra, as `claude --effort` and Codex name them. */
export const EFFORTS = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
  { id: "xhigh", label: "Extra High" },
  { id: "max", label: "Max" },
  { id: "ultra", label: "Ultra" },
] as const;
export type Effort = (typeof EFFORTS)[number]["id"];
/** Claude Code's steps: low to max. */
const CLAUDE_EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];

/**
 * Each agent's models, asked of its CLI (Claude Code's `initialize`, Codex's `model/list`,
 * `agy models`), so new models appear by themselves.
 */
const listed: Record<AgentProvider, AgentModel[]> = { claude: BUILT_IN, codex: [], gemini: [] };
const loading: Partial<Record<AgentProvider, Promise<void>>> = {};

/** Asks the backend for an agent's models, once (again after a failure, or with `again`: its CLI was updated). */
export function loadModels(provider: AgentProvider, again = false) {
  if (again) delete loading[provider];
  const ask = { claude: api.agent.claudeModels, codex: api.agent.codexModels, gemini: api.agent.geminiModels }[provider];
  loading[provider] ??= ask()
    .then((list) => {
      if (provider === "claude") {
        const own = list.map((m): AgentModel => ({ id: m.id, label: claudeLabel(m.id), provider: "anthropic", efforts: m.efforts }));
        listed.claude = [...own, ...BUILT_IN.filter((b) => !own.some((m) => m.id === b.id))];
        return notify();
      }
      const maker = AGENTS[provider].maker;
      listed[provider] = list.map((m) => ({ id: m.id, label: m.label, provider: maker, efforts: m.efforts, defaultEffort: m.defaultEffort }));
      notify();
    })
    .catch(() => {
      delete loading[provider];
    });
  return loading[provider];
}

/** Every model a provider has, those switched off included. */
export function modelsFor(provider: AgentProvider): AgentModel[] {
  return listed[provider];
}

const HIDDEN_KEY = "code-hidden-models";
/**
 * Models switched off in Settings > Code > Providers. The ones that are off are what's saved, so
 * a model that comes out later starts on.
 */
const hidden = readHidden();

function readHidden(): Record<AgentProvider, Set<string>> {
  let saved: Partial<Record<AgentProvider, unknown>> | null = null;
  try {
    saved = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "null");
  } catch {
    // Unreadable: every model is on.
  }
  const ids = (p: AgentProvider) => {
    const v = saved?.[p];
    return new Set(Array.isArray(v) ? v.filter((id): id is string => typeof id === "string") : []);
  };
  return { claude: ids("claude"), codex: ids("codex"), gemini: ids("gemini") };
}

export const isModelOn = (provider: AgentProvider, id: string) => !hidden[provider].has(id);

/** Switches a model on or off in the model menu. A session already running on it keeps it. */
export function setModelOn(provider: AgentProvider, id: string, on: boolean) {
  if (on) hidden[provider].delete(id);
  else hidden[provider].add(id);
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(Object.fromEntries(AGENT_ORDER.map((p) => [p, [...hidden[p]]]))));
  } catch {
    // Storage unavailable: it lasts until the app closes.
  }
  notify();
}

/** The models the menu offers for a provider: the ones switched on. */
export function shownModels(provider: AgentProvider): AgentModel[] {
  return listed[provider].filter((m) => isModelOn(provider, m.id));
}

/** The effort steps a model offers, low to high. */
export function effortsFor(provider: AgentProvider, model: string): Effort[] {
  const list = listed[provider];
  const m = list.find((x) => x.id === model) ?? list[0];
  const steps = (m?.efforts ?? []).filter((e): e is Effort => EFFORTS.some((x) => x.id === e));
  return steps.length ? steps : CLAUDE_EFFORTS;
}

export interface ModelPick {
  /** "" is Claude Code's own default. */
  model: string;
  /** null when nothing says: no flag is sent, and the slider shows Medium. */
  effort: Effort | null;
}

/** A session as the pick needs it: what its saved file says it last ran on. */
type PickSession = Pick<AgentSession, "id" | "model" | "effort" | "provider">;

/** Each provider remembers its own last pick: a Claude model means nothing to Codex. */
const KEYS: Record<AgentProvider, string> = { claude: "code-model-pick", codex: "code-model-pick-codex", gemini: "code-model-pick-gemini" };

function readLast(provider: AgentProvider): ModelPick {
  try {
    const v = JSON.parse(localStorage.getItem(KEYS[provider]) ?? "null") as Partial<ModelPick> | null;
    return { model: typeof v?.model === "string" ? v.model : "", effort: asEffort(v?.effort) };
  } catch {
    return { model: "", effort: null };
  }
}

const asEffort = (v: unknown): Effort | null => EFFORTS.find((e) => e.id === v)?.id ?? null;

/** The last pick made in any session of each provider: where a session with no history yet starts. */
const lastBy: Record<AgentProvider, ModelPick> = { claude: readLast("claude"), codex: readLast("codex"), gemini: readLast("gemini") };

const PROVIDER_KEY = "code-provider";
/** The agent a new session starts with: the one picked last, or another if all of its models are switched off. */
export function lastProvider(): AgentProvider {
  let last: AgentProvider = "claude";
  try {
    const p = localStorage.getItem(PROVIDER_KEY);
    if (p === "codex" || p === "gemini") last = p;
  } catch {
    // Storage unavailable.
  }
  // An empty list hasn't loaded yet, which isn't the same as switched off.
  if (!modelsFor(last).length || shownModels(last).length) return last;
  return AGENT_ORDER.find((p) => shownModels(p).length) ?? last;
}
export function rememberProvider(p: AgentProvider) {
  try {
    localStorage.setItem(PROVIDER_KEY, p);
  } catch {
    // Storage unavailable.
  }
  notify();
}
/** Picks made in a session that its saved file doesn't show yet, with what the file said when made and the agent they're for. */
const overrides = new Map<string, { pick: Partial<ModelPick>; provider: AgentProvider; base: Pick<AgentSession, "model" | "effort"> }>();
let version = 0;
const listeners = new Set<() => void>();
const notify = () => {
  version++;
  listeners.forEach((l) => l());
};

/**
 * What a session is running on, which the picker shows and the next message asks for. Claude Code's
 * saved file is the truth, because the Claude app and the CLI write to it too: a turn there changes
 * it here. A pick made here wins only until the file says something different. A model switched off in
 * Settings is never a session's starting point, but one that already runs on it stays on it.
 */
export function pickFor(session: PickSession): ModelPick {
  const o = overrides.get(session.id);
  const live = o && o.provider === session.provider && o.base.model === session.model && o.base.effort === session.effort ? o.pick : undefined;
  const last = lastBy[session.provider];
  const ifOn = (id = "") => (isModelOn(session.provider, id) ? id : "");
  // With every model switched off there's still one to run: the first the provider has.
  const first = shownModels(session.provider)[0] ?? modelsFor(session.provider)[0];
  return {
    // No "Default" entry: a session with nothing saved takes the last chat's model, else the first listed.
    model: ifOn(live?.model) || session.model || ifOn(last.model) || first?.id || "",
    effort: live?.effort ?? asEffort(session.effort) ?? last.effort,
  };
}

export function setSessionPick(session: PickSession, next: Partial<ModelPick>) {
  const was = overrides.get(session.id);
  const kept = was && was.base.model === session.model && was.base.effort === session.effort ? was.pick : {};
  // On to another agent, the effort carries over but the model can't.
  const keep = was?.provider === session.provider ? kept : { effort: kept.effort };
  overrides.set(session.id, { pick: { ...keep, ...next }, provider: session.provider, base: { model: session.model, effort: session.effort } });
  const last = (lastBy[session.provider] = { ...lastBy[session.provider], ...next });
  try {
    localStorage.setItem(KEYS[session.provider], JSON.stringify(last));
  } catch {
    // Storage unavailable: the pick lasts until the app closes.
  }
  notify();
}

/** Re-renders when any pick is made, a list loads, or a model is switched on or off. */
export function usePickVersion() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => version,
  );
}

/** A model from the saved file that isn't in the list (an older or dated one) still gets a name. */
export function modelFor(id: string, provider: AgentProvider = "claude"): AgentModel {
  const known = modelsFor(provider).find((m) => m.id === id);
  if (known) return known;
  if (provider !== "claude") return { id, label: id, provider: AGENTS[provider].maker };
  return { id, label: claudeLabel(id), provider: "anthropic" };
}

/** claude-opus-4-1-20250805 -> Claude Opus 4.1 */
function claudeLabel(id: string): string {
  const words: string[] = [];
  for (const part of id.replace(/-\d{8}$/, "").split("-")) {
    const end = words.length - 1;
    if (/^\d+$/.test(part) && end >= 0 && /^[\d.]+$/.test(words[end])) words[end] += `.${part}`;
    else words.push(/^\d+$/.test(part) ? part : part.charAt(0).toUpperCase() + part.slice(1));
  }
  return words.join(" ");
}
