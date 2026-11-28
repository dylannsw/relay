// The model and effort under the Code composer. Each session shows what its saved conversation
// last ran on (the same file the Claude app and the CLI write), and a pick made here is sent with the
// next message: Claude Code reads both as its process starts, so the backend restarts an idle
// process (resuming the same conversation) when they've changed.

import { useSyncExternalStore } from "react";
import type { AgentSession } from "./types";

/** Who makes a model, for its icon. Only Anthropic until another CLI is added. */
export type Provider = "anthropic";

export interface AgentModel {
  /** What `claude --model` takes; "" leaves it to Claude Code's own default. */
  id: string;
  label: string;
  provider: Provider;
}

export const MODELS: AgentModel[] = [
  { id: "", label: "Default", provider: "anthropic" },
  { id: "claude-fable-5-2", label: "Claude Fable 5.2", provider: "anthropic" },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5", provider: "anthropic" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", provider: "anthropic" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", provider: "anthropic" },
  { id: "claude-opus-4-5", label: "Claude Opus 4.5", provider: "anthropic" },
  { id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5", provider: "anthropic" },
  { id: "claude-haiku-4-5", label: "Claude Haiku 4.5", provider: "anthropic" },
];

/** Low to max, as `claude --effort` names them. */
export const EFFORTS = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
  { id: "xhigh", label: "Extra High" },
  { id: "max", label: "Max" },
] as const;
export type Effort = (typeof EFFORTS)[number]["id"];

export interface ModelPick {
  /** "" is Claude Code's own default. */
  model: string;
  /** null when nothing says: no flag is sent, and the slider shows Medium. */
  effort: Effort | null;
}

/** A session as the pick needs it: what its saved file says it last ran on. */
type PickSession = Pick<AgentSession, "id" | "model" | "effort">;

const KEY = "code-model-pick";

function readLast(): ModelPick {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<ModelPick> | null;
    return { model: typeof v?.model === "string" ? v.model : "", effort: asEffort(v?.effort) };
  } catch {
    return { model: "", effort: null };
  }
}

const asEffort = (v: unknown): Effort | null => EFFORTS.find((e) => e.id === v)?.id ?? null;

/** The last pick made in any session: where a session with no history yet starts. */
let last = readLast();
/** Picks made in a session that its saved file doesn't show yet, with what the file said when made. */
const overrides = new Map<string, { pick: Partial<ModelPick>; base: Pick<AgentSession, "model" | "effort"> }>();
let version = 0;
const listeners = new Set<() => void>();
const notify = () => {
  version++;
  listeners.forEach((l) => l());
};

/**
 * What a session is running on, which the picker shows and the next message asks for. Claude Code's
 * saved file is the truth, because the Claude app and the CLI write to it too: a turn there changes
 * it here. A pick made here wins only until the file says something different.
 */
export function pickFor(session: PickSession): ModelPick {
  const o = overrides.get(session.id);
  const live = o && o.base.model === session.model && o.base.effort === session.effort ? o.pick : undefined;
  return {
    model: live?.model ?? session.model ?? last.model,
    effort: live?.effort ?? asEffort(session.effort) ?? last.effort,
  };
}

export function setSessionPick(session: PickSession, next: Partial<ModelPick>) {
  const was = overrides.get(session.id);
  const keep = was && was.base.model === session.model && was.base.effort === session.effort ? was.pick : {};
  overrides.set(session.id, { pick: { ...keep, ...next }, base: { model: session.model, effort: session.effort } });
  last = { ...last, ...next };
  try {
    localStorage.setItem(KEY, JSON.stringify(last));
  } catch {
    // Storage unavailable: the pick lasts until the app closes.
  }
  notify();
}

/** Re-renders when any pick is made. */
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
export function modelFor(id: string): AgentModel {
  const known = MODELS.find((m) => m.id === id);
  if (known) return known;
  // claude-opus-4-1-20250805 -> Claude Opus 4.1
  const words: string[] = [];
  for (const part of id.replace(/-\d{8}$/, "").split("-")) {
    const end = words.length - 1;
    if (/^\d+$/.test(part) && end >= 0 && /^[\d.]+$/.test(words[end])) words[end] += `.${part}`;
    else words.push(/^\d+$/.test(part) ? part : part.charAt(0).toUpperCase() + part.slice(1));
  }
  return { id, label: words.join(" "), provider: "anthropic" };
}
