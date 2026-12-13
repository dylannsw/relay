// Messages you send while Claude is working: held here, shown as cards above the message box, and
// sent one at a time as each turn ends (also a turn running in the Claude app). As the Claude app
// queues with Ctrl+Enter; Relay queues by default. Kept in memory: quitting Relay drops them.

import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { api, errorText } from "@/api";
import { pickFor } from "./model-pick";
import type { AgentSession } from "./types";

export type Queued = { id: string; text: string; images?: string[] };

const EMPTY: Queued[] = [];
let queues: Record<string, Queued[]> = {};
const listeners = new Set<() => void>();
let sessions: AgentSession[] = [];
/** Being sent, or sent and Claude hasn't said it started yet: send nothing more meanwhile. */
const busy = new Set<string>();
/** A send failed: wait for you (a change to the queue) rather than retry on every update. */
const held = new Set<string>();

function setQueue(sessionId: string, list: Queued[]) {
  queues = { ...queues, [sessionId]: list };
  held.delete(sessionId);
  listeners.forEach((l) => l());
  drain();
}

/** Adds a message to the end of the queue; returns its id. */
export function queueMessage(sessionId: string, text: string, images?: string[]): string {
  const id = crypto.randomUUID();
  setQueue(sessionId, [...(queues[sessionId] ?? []), { id, text, images }]);
  return id;
}

/** Takes a message out of the queue; returns it (Edit puts its text back in the box). */
export function unqueue(sessionId: string, id: string): Queued | undefined {
  const list = queues[sessionId] ?? [];
  const found = list.find((q) => q.id === id);
  setQueue(sessionId, list.filter((q) => q.id !== id));
  return found;
}

/** Send now: to the front, and Claude stops, so it goes as soon as the turn has ended. */
export function sendNow(sessionId: string, id: string) {
  const list = queues[sessionId] ?? [];
  const found = list.find((q) => q.id === id);
  if (!found) return;
  setQueue(sessionId, [found, ...list.filter((q) => q.id !== id)]);
  api.agent.stop(sessionId).catch((e) => toast.error(errorText(e)));
}

export function useQueue(sessionId: string): Queued[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => queues[sessionId] ?? EMPTY,
  );
}

/** The sessions as they stand (agent/store.ts calls this on every change): sends what's due. */
export function drainQueues(next: AgentSession[]) {
  sessions = next;
  // Claude has started on what was sent: the next one waits for this turn to end.
  for (const s of next) if (s.running && busy.has(s.id)) busy.delete(s.id);
  drain();
}

function drain() {
  for (const [sessionId, list] of Object.entries(queues)) {
    const s = sessions.find((x) => x.id === sessionId);
    if (!list.length || !s || s.running || s.busyElsewhere || s.waiting || busy.has(sessionId) || held.has(sessionId)) continue;
    const next = list[0];
    busy.add(sessionId);
    const { model, effort } = pickFor(s);
    api.agent
      .send(sessionId, next.text, model, effort, next.images)
      .then(() => {
        queues = { ...queues, [sessionId]: (queues[sessionId] ?? []).filter((q) => q.id !== next.id) };
        listeners.forEach((l) => l());
        // If Claude never reports starting (it errored at once), carry on after a while.
        setTimeout(() => {
          if (busy.delete(sessionId)) drain();
        }, 5000);
      })
      .catch((e) => {
        busy.delete(sessionId);
        held.add(sessionId);
        toast.error(errorText(e));
      });
  }
}
