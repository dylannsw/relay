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
  /** Started outside Relay (the Claude app or the CLI); its history is read from Claude Code's saved file. */
  fromClaude: boolean;
  /** Found in Claude Code's files but not used in Relay yet. Sending a message brings it in. */
  external: boolean;
  /** "Claude app" or "Claude Code", for one started outside Relay. */
  origin: string | null;
  /** The Claude app's own id for it (`local_…`), which links in Claude's replies name. */
  localId?: string | null;
  /** The session that started this one (an orchestrator's child). Nothing in the backend sets it yet; the browser preview's sample does. */
  parentSessionId?: string | null;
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
    /** `images`: pictures attached to it in the Claude app, as data URLs. */
    | { kind: "user"; text: string; images?: string[] | null }
    | { kind: "text"; text: string; streaming: boolean }
    /** Claude's thinking. The backend doesn't send these yet; the browser preview's sample does. */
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
      }
    | { kind: "turnEnd"; outcome: TurnOutcome; costUsd: number; durationMs: number; detail: string | null }
    | { kind: "notice"; text: string; error: boolean }
    /** This session started a child session: shown as a card that opens it. */
    | { kind: "childStart"; childId: string }
    /** A child's report to this session ("Message from nested session"). */
    | { kind: "childMessage"; childId: string; text: string; title?: string | null; localId?: string | null }
    /** A message another session sent this one ("Received message from <title>"); `localId` is the sender's Claude app id. */
    | { kind: "received"; text: string; title: string; localId?: string | null }
    /** The app's nudge to report back, sent when the children finish. */
    | { kind: "reportBack"; text: string }
  );

export type AgentToolItem = Extract<AgentItem, { kind: "tool" }>;

/** One hunk of a file change: where it starts on each side, and its lines, each starting " ", "+" or "-". */
export type AgentHunk = { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] };

/** Your answer to an approval, a question or a plan. */
export interface AgentAnswer {
  allow: boolean;
  message?: string;
  /** AskUserQuestion: question text to the chosen label(s), comma-separated for several. */
  answers?: Record<string, string>;
}

export interface AgentCliStatus {
  found: boolean;
  path: string | null;
  version: string | null;
  error: string | null;
}

/** The questions in an AskUserQuestion tool call. */
export interface AgentQuestion {
  question: string;
  header?: string;
  multiSelect?: boolean;
  options: { label: string; description?: string }[];
}
