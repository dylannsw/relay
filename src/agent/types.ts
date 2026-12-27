// The Code page's data, as the backend sends it (src-tauri/src/agent/types.rs).

export interface AgentProject {
  id: string;
  name: string;
  path: string;
  createdAt: number;
}

/**
 * Supervised ("Manual") asks before commands and edits; Auto lets Claude Code decide what to ask;
 * Accept edits asks only before commands; Full access ("Bypass permissions") never asks.
 */
export type AgentMode = "supervised" | "auto" | "acceptEdits" | "fullAccess";

/** Which agent runs a session, fixed for its life. */
export type AgentProvider = "claude" | "codex" | "gemini";

/** A chat in the Claude app, Codex or Antigravity that can be imported into Relay. */
export interface AgentImportable {
  id: string;
  provider: AgentProvider;
  title: string;
  /** The folder it ran in, where it continues. */
  folder: string;
  updatedAt: number;
}

export interface AgentSession {
  id: string;
  projectId: string;
  /** "" until the first message. */
  title: string;
  mode: AgentMode;
  /** Plan mode: Claude only reads and plans until you approve its plan. */
  plan: boolean;
  started: boolean;
  /** What its latest reply ran on, from Claude Code's saved file, so a turn in the Claude app shows here. */
  model: string | null;
  effort: string | null;
  createdAt: number;
  updatedAt: number;
  /** A Claude process is running for it. */
  live: boolean;
  /** A turn is in progress. */
  running: boolean;
  /** Requests waiting for your answer. */
  waiting: number;
  /** Mid-turn in the Claude app or the CLI, read from its saved file: Relay can watch it, not stop or answer it. */
  busyElsewhere: boolean;
  /** The last turn has ended and git is still reading what it changed. */
  readingChanges?: boolean;
  /** Started outside Relay (the Claude app or the CLI); its history is read from Claude Code's saved file. */
  fromClaude: boolean;
  /** "Claude app", "Claude Code", "Codex app" or "Antigravity", for one started outside Relay. */
  origin: string | null;
  provider: AgentProvider;
  /** How full its context window is, as last read; null until read (`api.agent.context`). */
  context?: ContextUsage | null;
}

/**
 * How full a session's context window is, the same for Claude and Codex. Claude Code splits it by
 * what fills it (/context); Codex only reports a total, so its `parts` is one "Used" part.
 */
export interface ContextUsage {
  /** Tokens in the context now. */
  used: number;
  /** The model's context window. */
  total: number;
  /** What's in it, in order; `buffer` is the space Claude keeps free for compacting. */
  parts: ContextPart[];
  /** When it was read (ms). */
  at: number;
  /**
   * Tokens in the context as of the latest reply mid-turn, when that's newer than this reading:
   * the Claude app shows the difference as "Added since update".
   */
  live?: number | null;
}

export interface ContextPart {
  /** Claude Code's id ("messages", "system_tools", "mcp_tools"…), or "used" for Codex. */
  id: string;
  label: string;
  tokens: number;
  buffer: boolean;
  /** Tools whose definitions load only when searched for: listed, but not in the context. */
  deferred?: boolean;
}

/** A model an agent offers, from its CLI (Claude Code's `initialize`, Codex's `model/list`, `agy models`). */
export interface CodexModel {
  id: string;
  label: string;
  efforts: string[];
  defaultEffort: string | null;
  isDefault: boolean;
}

export type ApprovalState = "pending" | "allowed" | "denied" | "cancelled";

export interface AgentApproval {
  /** "" when Claude denied it by itself (its mode or your rules). */
  requestId: string;
  state: ApprovalState;
  answers: Record<string, string> | null;
  message: string | null;
}

export type TurnOutcome = "completed" | "stopped" | "error";

interface ItemBase {
  id: string;
  sessionId: string;
  seq: number;
  createdAt: number;
}

export type AgentItem = ItemBase &
  (
    /** `images`: pictures attached to it, as data URLs. */
    | { kind: "user"; text: string; images?: string[] | null }
    | { kind: "text"; text: string; streaming: boolean }
    /** Claude's thinking. `durationMs` is null when it isn't known (a saved conversation doesn't say). */
    | { kind: "thinking"; text: string; streaming: boolean; durationMs: number | null }
    | {
        kind: "tool";
        name: string;
        input: Record<string, unknown> | null;
        summary: string;
        output: string | null;
        isError: boolean;
        approval: AgentApproval | null;
        /** A file change's hunks with real line numbers, once the edit has run (Claude Code's structuredPatch). */
        patch?: AgentHunk[] | null;
        /** Pictures the tool sent back (a screenshot), as data URLs. */
        images?: string[] | null;
        /** The files a shell command changed; `patch` is missing where Claude Code left the lines out. */
        files?: (ChangedFile & { patch?: AgentHunk[] | null })[] | null;
      }
    | { kind: "turnEnd"; outcome: TurnOutcome; costUsd: number; durationMs: number; detail: string | null }
    | { kind: "notice"; text: string; error: boolean }
    /**
     * The files a turn run in Relay changed, read from git when it ended; none if it changed nothing.
     * `snapshots` is missing on turns from before Relay kept them.
     */
    | { kind: "changes"; files: ChangedFile[]; snapshots?: TurnSnapshots }
  );

/** The project before and after a turn, as git trees: what the changes panel compares to show that turn. */
export type TurnSnapshots = { from: string; to: string };

/** A conversation as it opens. */
export interface AgentConversation {
  items: AgentItem[];
  /** An imported chat its own app no longer has: deleted there, so there's nothing to show or continue. */
  missing: boolean;
}

/** A file a turn changed: its full path and lines added and removed (null for a binary file). */
export type ChangedFile = { path: string; added: number | null; removed: number | null; created?: boolean };

export type AgentToolItem = Extract<AgentItem, { kind: "tool" }>;
export type AgentThinkingItem = Extract<AgentItem, { kind: "thinking" }>;

/** One hunk of a file change: where it starts on each side, and its lines, each starting " ", "+" or "-". */
export type AgentHunk = { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] };

/** Your answer to an approval, a question or a plan. */
export interface AgentAnswer {
  allow: boolean;
  message?: string;
  /** AskUserQuestion: question text to the chosen label(s), comma-separated for several. */
  answers?: Record<string, string>;
}

/** How Relay reaches one agent: its CLI, the login it uses and its usage limits. */
export interface AgentConnection {
  provider: AgentProvider;
  path: string | null;
  version: string | null;
  signedIn: boolean;
  account: string | null;
  plan: string | null;
  usage: AgentUsage | null;
  error: string | null;
}

/** Usage limits at one moment (`at`, ms). */
export interface AgentUsage {
  windows: { label: string; used: number; resetsAt: number | null }[];
  at: number;
}

/** The CLIs Relay checks for updates (Settings > Code > Providers). Antigravity isn't one: it updates itself. */
export type AgentCli = "claude" | "codex";

export interface AgentCliStatus {
  found: boolean;
  path: string | null;
  version: string | null;
  /** Relay (its own `update`), the desktop app it came inside, or you, however you installed it. */
  updatedBy: "relay" | "app" | "you";
  error: string | null;
}

/** The questions in an AskUserQuestion tool call. */
export interface AgentQuestion {
  question: string;
  header?: string;
  multiSelect?: boolean;
  options: { label: string; description?: string }[];
}
