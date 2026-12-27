// The Code page's state: the CLI's status, projects, sessions, and the items of each conversation
// that has been opened, kept current from the backend's agent events. Shared by the sidebar
// (its "needs you" badge) and the Code page.

import { useSyncExternalStore } from "react";
import { api, errorText, type AgentEvent } from "@/api";
import type { AgentCliStatus, AgentItem, AgentMode, AgentProject, AgentProvider, AgentSession } from "./types";
import { lastProvider, rememberProvider } from "./model-pick";
import { drainQueues } from "./queue";

export interface AgentState {
  cli: AgentCliStatus | null;
  projects: AgentProject[];
  /** Most recently used first. */
  sessions: AgentSession[];
  loaded: boolean;
  error: string | null;
  /** Conversations loaded so far, by session id, in order. */
  items: Record<string, AgentItem[]>;
  /** Imported chats their own app has deleted, as of when each was last loaded. */
  missing: Record<string, boolean>;
  /** The conversation open on the Code page, picked in the sidebar's Code mode. */
  selectedId: string | null;
  /** Each session's guess at your next message, shown in its empty box until a new turn starts. */
  suggestions: Record<string, string>;
  /** The new-session page is open: you pick a folder and write the first message there. */
  composing: boolean;
  /** Sessions whose turn ended while you were elsewhere, marked Done until you open them. */
  done: Record<string, true>;
}

let state: AgentState = { cli: null, projects: [], sessions: [], loaded: false, error: null, items: {}, missing: {}, selectedId: null, suggestions: {}, composing: false, done: {} };
const listeners = new Set<() => void>();
let started = false;

function set(patch: Partial<AgentState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
  // A turn may have ended: queued messages go out (agent/queue.ts).
  if (patch.sessions) drainQueues(state.sessions);
}

const byRecent = (a: AgentSession, b: AgentSession) => b.updatedAt - a.updatedAt;

function upsertSession(s: AgentSession) {
  const old = state.sessions.find((x) => x.id === s.id);
  const rest = state.sessions.filter((x) => x.id !== s.id);
  // Live updates don't carry where a session came from; keep what the list said.
  const sessions = [...rest, { ...s, origin: s.origin ?? old?.origin ?? null }].sort(byRecent);
  // A turn ended while you were on another session: Done until you open it.
  if (old?.running && !s.running && s.id !== state.selectedId && !state.done[s.id]) state = { ...state, done: { ...state.done, [s.id]: true } };
  // A new turn makes the last guess stale.
  if (s.running && state.suggestions[s.id]) {
    const { [s.id]: _, ...suggestions } = state.suggestions;
    return set({ sessions, suggestions });
  }
  set({ sessions });
}

/** Drops a session's suggestion: taken, or you started typing your own. */
export function clearSuggestion(sessionId: string) {
  if (!state.suggestions[sessionId]) return;
  const { [sessionId]: _, ...suggestions } = state.suggestions;
  set({ suggestions });
}

function upsertItem(sessionId: string, item: AgentItem) {
  const list = state.items[sessionId];
  if (!list) return; // not opened yet: it loads in full when it is
  const i = list.findIndex((x) => x.id === item.id);
  const next = i >= 0 ? list.map((x, j) => (j === i ? item : x)) : [...list, item].sort((a, b) => a.seq - b.seq);
  set({ items: { ...state.items, [sessionId]: next } });
}

function appendDelta(sessionId: string, itemId: string, text: string) {
  const list = state.items[sessionId];
  if (!list) return;
  set({
    items: {
      ...state.items,
      [sessionId]: list.map((x) => (x.id === itemId && (x.kind === "text" || x.kind === "thinking") ? { ...x, text: x.text + text } : x)),
    },
  });
}

/** Item events for conversations still loading, replayed once they've loaded. */
const loading = new Map<string, AgentEvent[]>();

let listTimer: ReturnType<typeof setTimeout> | undefined;
/**
 * Reads the session list again, once for a burst of changes: a session used, renamed or archived
 * in the Claude app or Codex. Projects are Relay's own list, so they don't change that way.
 */
function refreshSessionsSoon() {
  clearTimeout(listTimer);
  listTimer = setTimeout(async () => {
    try {
      set({ sessions: (await api.agent.sessions()).sort(byRecent) });
    } catch {
      // The next change tries again.
    }
  }, 300);
}

/** Commands that start a suggestion like `git push`: they stay as typed. */
const commands = new Set(["git", "gh", "npm", "npx", "pnpm", "yarn", "bun", "node", "deno", "cargo", "rustc", "go", "python", "pip", "uv", "make", "docker", "cd", "ls", "cat", "rm", "mv", "cp", "mkdir", "curl", "ssh", "sudo", "tsc", "vite", "tauri"]);

/**
 * A suggestion starts with a capital, as a sentence does. The models write it the way you'd type a
 * quick reply, all lower case ("commit this"), but one that opens with a command, a path or a name
 * (`git push`, `src/app.ts`, `useState`) is left alone.
 */
function capitalised(text: string): string {
  const first = text.split(/\s/, 1)[0];
  if (!/^[a-z][a-z']*$/.test(first) || commands.has(first)) return text;
  return text[0].toUpperCase() + text.slice(1);
}

function onEvent(e: AgentEvent) {
  if (e.type === "session") return upsertSession(e.session);
  if (e.type === "suggestion") return set({ suggestions: { ...state.suggestions, [e.sessionId]: capitalised(e.text) } });
  if (e.type === "transcript") {
    // Used in the Claude app or the CLI: its title and place in the list may have changed, and an
    // open conversation shows what was said there.
    refreshSessionsSoon();
    const live = state.sessions.find((s) => s.id === e.sessionId)?.live;
    if (state.items[e.sessionId] && !live) void loadItems(e.sessionId, true).catch(() => {});
    return;
  }
  const buffered = loading.get(e.sessionId);
  if (buffered) return void buffered.push(e);
  if (e.type === "item") upsertItem(e.sessionId, e.item);
  else if (e.type === "items") {
    if (state.items[e.sessionId]) set({ items: { ...state.items, [e.sessionId]: e.items } });
  } else appendDelta(e.sessionId, e.itemId, e.text);
}

/** Subscribes to the backend once and loads the lists. Safe to call from every page. */
export function startAgent() {
  if (started) return;
  started = true;
  void api.agent.onEvent(onEvent);
  void refresh();
}

export async function refresh() {
  try {
    const [cli, projects, sessions] = await Promise.all([api.agent.cliStatus("claude"), api.agent.projects(), api.agent.sessions()]);
    set({ cli, projects, sessions: sessions.sort(byRecent), loaded: true, error: null });
    // Drafts left from before (Relay closed while one was open), except the one you're on.
    for (const s of sessions) if (s.id !== state.selectedId) dropDraft(s.id);
  } catch (e) {
    set({ error: errorText(e), loaded: true });
  }
}

export async function recheckCli() {
  set({ cli: await api.agent.cliStatus("claude") });
}

/**
 * Loads a conversation the first time it's opened; later changes arrive as events. `fresh` loads it
 * again from Claude Code's saved file.
 */
export async function loadItems(sessionId: string, fresh = false) {
  if ((state.items[sessionId] && !fresh) || loading.has(sessionId)) return;
  loading.set(sessionId, []);
  try {
    const { items, missing } = await api.agent.items(sessionId);
    set({ items: { ...state.items, [sessionId]: items }, missing: { ...state.missing, [sessionId]: missing } });
  } finally {
    // Changes that arrived during the fetch, on top of what it returned. A streaming item already
    // has its text so far; a delta from just before the fetch may show twice until that text ends.
    const buffered = loading.get(sessionId) ?? [];
    loading.delete(sessionId);
    buffered.forEach(onEvent);
  }
}

export async function addProject(path: string): Promise<AgentProject> {
  const p = await api.agent.addProject(path);
  if (!state.projects.some((x) => x.id === p.id)) {
    set({ projects: [...state.projects, p].sort((a, b) => a.name.localeCompare(b.name)) });
  }
  return p;
}

export async function removeProject(id: string) {
  await api.agent.removeProject(id);
  set({ projects: state.projects.filter((p) => p.id !== id), sessions: state.sessions.filter((s) => s.projectId !== id) });
}

/**
 * A new session you never wrote in. Sending sets its title straight away (it only counts as started
 * once Claude answers), so no title, no messages and nothing running means nothing was sent.
 */
const isDraft = (s: AgentSession | undefined): s is AgentSession =>
  !!s && !s.started && !s.title && !s.live && !s.running && !state.items[s.id]?.length;

/** Drops `id` if it's a draft: like the Claude app, a new session you leave without writing in goes. */
function dropDraft(id: string | null) {
  const s = state.sessions.find((x) => x.id === id);
  if (isDraft(s)) void deleteSession(s.id).catch(() => {});
}

/** Conversations kept in memory after you leave them, so going back shows them at once. */
const KEPT_CONVERSATIONS = 8;
/** Opened conversations, the latest last. */
let opened: string[] = [];

/**
 * Lets go of the conversations opened longest ago; each loads again when it's next opened. One that's
 * working or waiting for you stays, and so does one that hasn't started (nothing is saved to load).
 */
function forgetOldItems() {
  const { selectedId, sessions, items } = state;
  // Loaded without being picked in the sidebar (a new session): it counts as the oldest.
  opened = [...Object.keys(items).filter((id) => !opened.includes(id)), ...opened].filter((id) => items[id] && id !== selectedId);
  if (selectedId) opened.push(selectedId);
  const idle = opened.filter((id) => {
    const s = sessions.find((x) => x.id === id);
    return id !== selectedId && !!s?.started && !s.running && !s.waiting && !loading.has(id);
  });
  const drop = new Set(idle.slice(0, Math.max(0, opened.length - KEPT_CONVERSATIONS)));
  if (!drop.size) return;
  opened = opened.filter((id) => !drop.has(id));
  set({ items: Object.fromEntries(Object.entries(items).filter(([id]) => !drop.has(id))) });
}

export function selectSession(id: string | null) {
  const left = state.selectedId;
  if (left === id && !state.composing) return;
  const { [id ?? ""]: _, ...done } = state.done;
  set({ selectedId: id, composing: false, done });
  dropDraft(left);
  forgetOldItems();
}

/**
 * Opens the session `step` places after (or before, when negative) the open one, in the sidebar's
 * order: project by project, wrapping round. Sessions of the projects in `folded` are skipped, as
 * they're out of sight, except the open one. From the new-session page it lands on the first or last.
 */
export function stepSession(step: number, folded: string[] = []) {
  const order = state.projects.flatMap((p) =>
    state.sessions.filter((s) => s.projectId === p.id && (!folded.includes(p.id) || s.id === state.selectedId)),
  );
  if (!order.length) return;
  const at = order.findIndex((s) => s.id === state.selectedId);
  const i = at < 0 ? (step > 0 ? 0 : order.length - 1) : (at + step + order.length) % order.length;
  steppedAt = Date.now();
  selectSession(order[i]!.id);
}

let steppedAt = 0;
/** True just after stepSession opened a session: the composer stays unfocused so the next Tab keeps stepping. */
export const justStepped = () => Date.now() - steppedAt < 1000;

/** Opens the new-session page; the session itself starts when you send its first message. */
export function openNewSession() {
  const left = state.selectedId;
  set({ selectedId: null, composing: true });
  dropDraft(left);
}

/** Picks the agent for a session that hasn't started; new sessions start with it too. */
export async function setProvider(id: string, provider: AgentProvider) {
  rememberProvider(provider);
  upsertSession(await api.agent.setProvider(id, provider));
}

export async function newSession(projectId: string, mode: AgentMode, plan: boolean): Promise<AgentSession> {
  const provider = lastProvider();
  const s = await api.agent.newSession(projectId, mode, plan && provider === "claude", provider);
  const left = state.selectedId;
  set({ items: { ...state.items, [s.id]: [] }, selectedId: s.id, composing: false });
  upsertSession(s);
  dropDraft(left);
  return s;
}

export async function setMode(sessionId: string, mode: AgentMode, plan: boolean) {
  upsertSession(await api.agent.setMode(sessionId, mode, plan));
}

/** Renames a session, showing the new name straight away. */
export async function renameSession(sessionId: string, title: string) {
  const name = title.trim();
  const before = state.sessions.find((s) => s.id === sessionId);
  if (!before || !name || name === before.title) return;
  upsertSession({ ...before, title: name });
  try {
    await api.agent.rename(sessionId, name);
  } catch (e) {
    upsertSession(before);
    throw e;
  }
}

/** Brought in from the Claude app, the CLI or Codex (they set `origin`). It can't be archived, only deleted from Relay. */
export const isImported = (s: AgentSession) => s.fromClaude || s.origin != null;

/**
 * Takes a session out of Relay's list. Archived, Claude Code's saved conversation stays (the Claude
 * app still has it); deleted `forever`, that conversation goes too.
 */
export async function deleteSession(sessionId: string, forever = false) {
  await api.agent.deleteSession(sessionId, forever);
  const { [sessionId]: _, ...items } = state.items;
  set({
    sessions: state.sessions.filter((s) => s.id !== sessionId),
    items,
    selectedId: state.selectedId === sessionId ? null : state.selectedId,
  });
}

/** Brings an archived session back, under its folder, and opens it. */
export async function restoreSession(id: string) {
  await api.agent.restoreSession(id);
  await refresh();
  selectSession(id);
}

/** Imports a chat from the Claude app, Codex or Antigravity, under its folder, and opens it. */
export async function importSession(id: string) {
  const s = await api.agent.importSession(id);
  await refresh();
  selectSession(s.id);
}

/** Sessions with a request waiting for you, for the sidebar badge. */
export const waitingSessions = (s: AgentState) => s.sessions.filter((x) => x.waiting > 0).length;

function subscribe(l: () => void) {
  listeners.add(l);
  return () => void listeners.delete(l);
}

export const agentState = () => state;

/** Calls `l` after any change here, every streamed word included, until the function it returns is called. */
export const onAgentChange = subscribe;

/**
 * One piece of the Code page's state. The component re-renders only when that piece changes, not
 * on every streamed word of every conversation. `pick` must return something already in the state
 * (a list, a value) or a primitive, never a new object.
 */
export function useAgent<T>(pick: (s: AgentState) => T): T {
  return useSyncExternalStore(subscribe, () => pick(state));
}
