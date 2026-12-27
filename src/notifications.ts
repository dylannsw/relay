// Windows notifications for new Telegram messages and Code sessions that need you, and where a click on one
// (or on a website's, which the backend shows itself: browser/notices.rs) takes you. Nothing is said about
// what Relay is already showing while it's the window in front.

import { useEffect, useRef, useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, isTauri, type NotificationKind } from "@/api";
import { AGENTS } from "@/agent/model-pick";
import { agentState, onAgentChange, selectSession } from "@/agent/store";
import type { AgentSession } from "@/agent/types";
import { activate, showBrowser } from "@/browser/store";
import type { View } from "@/components/app-sidebar";
import { chatOnScreen, onTelegramChange, onTelegramEvent, requestOpenChat, telegramState } from "@/telegram/store";
import type { TgEvent } from "@/telegram/types";

export interface NotificationPrefs {
  chats: boolean;
  sessions: boolean;
}

const KEY = "relay.notifications";
const read = (): NotificationPrefs => {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return { chats: saved.chats !== false, sessions: saved.sessions !== false };
  } catch {
    return { chats: true, sessions: true };
  }
};
let prefs = read();
const listeners = new Set<() => void>();

export function setNotifications(patch: Partial<NotificationPrefs>) {
  prefs = { ...prefs, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Storage unavailable: the choice still applies until Relay closes.
  }
  listeners.forEach((l) => l());
}

export const useNotificationPrefs = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => prefs,
  );

/** Shows one from Settings; fails when Windows has Relay's notifications turned off. */
export const testNotification = () =>
  api.notifications.show({ kind: "test", id: "test", title: "Test notification", body: "This is how Relay's notifications look.", onScreen: false });

/** What's been notified about and not dealt with since, as "kind:id". */
const up = new Set<string>();

async function show(kind: NotificationKind, id: string, title: string, body: string, onScreen: boolean) {
  const key = `${kind}:${id}`;
  up.add(key);
  try {
    await api.notifications.show({ kind, id, title, body, onScreen });
  } catch {
    // Turned off in Windows: Settings' Test button says so.
  }
  // Read or answered while it was on its way.
  if (!up.has(key)) void api.notifications.clear(kind, id);
}

function settle(kind: NotificationKind, id: string) {
  if (up.delete(`${kind}:${id}`)) void api.notifications.clear(kind, id);
}

/** Messages older than this are catching up (the PC was asleep, or offline): the chat list shows those. */
const FRESH_MS = 5 * 60_000;
/** The album last notified about: its other pictures arrive as messages of their own. */
let lastAlbum: string | null = null;

function onMessage({ message: m, chat, edited }: TgEvent) {
  const last = chat?.last;
  if (!prefs.chats || !m || !chat || !last || edited || m.outgoing || m.service || last.id !== m.id) return;
  if (chat.muted || chat.archived || !chat.unread || Date.now() - last.date > FRESH_MS) return;
  if (m.groupedId && m.groupedId === lastAlbum) return;
  lastAlbum = m.groupedId ?? null;
  const title = last.topic ? `${chat.name} · ${last.topic}` : chat.name;
  // A channel's posts are its own; in a group it matters who's talking.
  const body = chat.kind === "group" && last.sender ? `${last.sender}: ${last.text}` : last.text;
  void show("chat", chat.id, title, body, chatOnScreen(chat.id, last.topicId ?? null));
}

function settleReadChats() {
  if (![...up].some((key) => key.startsWith("chat:"))) return;
  for (const c of telegramState().chats) if (!c.unread && !c.mentions) settle("chat", c.id);
}

/** What a session is waiting for, in a line. Its conversation is loaded while it works, unless it was never opened. */
function request(s: AgentSession): string {
  const agent = AGENTS[s.provider].name;
  const item = agentState().items[s.id]?.filter((x) => x.kind === "tool" && x.approval?.state === "pending").at(-1);
  if (item?.kind !== "tool") return `${agent} is waiting for your answer.`;
  if (item.name === "ExitPlanMode") return `${agent} has a plan for you to review.`;
  if (item.name === "AskUserQuestion") {
    const [first] = (item.input?.questions as { question?: string }[] | undefined) ?? [];
    return first?.question ?? `${agent} has a question for you.`;
  }
  return `${agent} needs your OK: ${item.summary || item.name}`;
}

/** Requests each session had waiting, as of the last look; null until the list has loaded. */
let waiting: Map<string, number> | null = null;
let seen: AgentSession[] | null = null;

function onSessions(onScreen: (id: string) => boolean) {
  const { sessions, loaded } = agentState();
  // (The store also changes with every streamed word.)
  if (!loaded || sessions === seen) return;
  seen = sessions;
  const before = waiting;
  waiting = new Map(sessions.map((s) => [s.id, s.waiting]));
  for (const s of sessions) {
    if (!s.waiting) settle("session", s.id);
    else if (before && prefs.sessions && s.waiting > (before.get(s.id) ?? 0)) {
      // A moment later, so what it's asking has arrived too, and one answered at once isn't mentioned.
      setTimeout(() => {
        const now = agentState().sessions.find((x) => x.id === s.id);
        if (now?.waiting) void show("session", now.id, now.title || "New session", request(now), onScreen(now.id));
      }, 200);
    }
  }
  // Deleted or archived with one still up.
  for (const id of before?.keys() ?? []) if (!waiting.has(id)) settle("session", id);
}

/** Notifies while Relay runs. `goTo` opens a page; `uncover` first clears what would cover it (Settings, the command bar). */
export function useNotifications(view: View, goTo: (v: View) => void, uncover: () => void) {
  const latest = useRef({ view, goTo, uncover });
  latest.current = { view, goTo, uncover };

  useEffect(() => {
    if (!isTauri) return;
    const sessions = () => onSessions((id) => latest.current.view.kind === "code" && agentState().selectedId === id);
    sessions();
    const stops = [onTelegramEvent(onMessage), onTelegramChange(settleReadChats), onAgentChange(sessions)];
    const listening = [
      listen<{ kind: NotificationKind; id: string }>("notification-opened", ({ payload: { kind, id } }) => {
        up.delete(`${kind}:${id}`);
        if (kind === "test") return;
        latest.current.uncover();
        if (kind === "chat") {
          latest.current.goTo({ kind: "chats" });
          requestOpenChat(id);
        } else {
          latest.current.goTo({ kind: "code" });
          selectSession(id);
        }
      }),
      listen<number>("browser-notification-opened", ({ payload: tab }) => {
        latest.current.uncover();
        activate(tab, true);
        showBrowser();
      }),
    ];
    return () => {
      stops.forEach((stop) => stop());
      listening.forEach((l) => void l.then((stop) => stop()));
    };
  }, []);
}
