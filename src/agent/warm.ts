// Starts the agent while you type, so your message doesn't wait for it: Claude Code, Codex and
// Antigravity all take a moment to start. Relay closes it again a couple of minutes after you stop.

import { useEffect, useRef } from "react";

/** While you keep typing, how often to ask again: well inside the two minutes it stays up unused. */
const AGAIN_MS = 60_000;

/**
 * Calls `start` once there's something in the box (`draft`), again when `what` changes (the session,
 * model, effort or mode it starts with), and now and then as you go on typing. Null `what`: not now.
 */
export function useWarmAgent(draft: string, what: string | null, start: () => Promise<void>) {
  const last = useRef({ what: "", at: 0 });
  useEffect(() => {
    if (!draft.trim() || what === null) return;
    if (last.current.what === what && Date.now() - last.current.at < AGAIN_MS) return;
    last.current = { what, at: Date.now() };
    // Only a head start: if it can't, sending starts it and says what's wrong.
    start().catch(() => {});
  }, [draft, what]);
}
