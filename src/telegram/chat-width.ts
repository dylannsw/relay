// How wide a conversation's messages may grow: chats (Settings > Chats) and Code sessions (Settings > Code) each
// have their own. Past it the conversation stays centred and the gutters grow. Stored per device.

import { useSyncExternalStore } from "react";

export const CHAT_WIDTHS = {
  narrow: { label: "Narrow", px: 864 },
  wide: { label: "Wide", px: 1296 },
} as const;
export type ChatWidth = keyof typeof CHAT_WIDTHS;

const isWidth = (v: string | null): v is ChatWidth => v === "narrow" || v === "wide";

function widthStore(key: string, fallback: () => ChatWidth) {
  const stored = localStorage.getItem(key);
  let width: ChatWidth = isWidth(stored) ? stored : fallback();
  const listeners = new Set<() => void>();
  const set = (next: ChatWidth) => {
    width = next;
    localStorage.setItem(key, next);
    listeners.forEach((l) => l());
  };
  const use = (): ChatWidth =>
    useSyncExternalStore(
      (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      () => width,
    );
  return [set, use] as const;
}

export const [setChatWidth, useChatWidth] = widthStore("chatWidth", () => "narrow");

// Code sessions start from whatever chats used, since the two shared one setting before.
export const [setCodeWidth, useCodeWidth] = widthStore("codeWidth", () => {
  const chat = localStorage.getItem("chatWidth");
  return isWidth(chat) ? chat : "narrow";
});
