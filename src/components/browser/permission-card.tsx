// A page's permission request in the menu layer (menu.html), above the live page: a small card under the
// address bar, where the site settings card hangs, as other browsers show theirs. The page stays on screen and
// playing; only the card takes clicks (LayerToasts reports its box to the layer, which is click-through
// elsewhere). It animates in and out as a menu does: the wrapper is the box it ends up in and the card inside
// is what animates. LayerToasts has the frost play its entrance and exit in step with the card's (see there):
// asking to leave (`data-leaving`) is answered by the exit beginning (`data-closing`), and the card goes when it ends.

import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Button } from "@/components/ui/button";

type Card = { request: number; origin: string; description: string; x: number; y: number };

export function PermissionCard() {
  const [card, setCard] = useState<Card | null>(null);
  const element = useRef<HTMLDivElement>(null);
  const closing = useRef<number | null>(null);

  // Plays the exit, then takes the card away.
  const leave = useCallback((request: number) => {
    if (closing.current === request) return;
    closing.current = request;
    const el = element.current;
    if (el) {
      el.setAttribute("data-leaving", "");
      const ended = new Promise<void>(done => el.addEventListener("animationend", e => { if (e.animationName === "page-menu-out") done(); }));
      void Promise.race([ended, new Promise(done => setTimeout(done, 500))]).then(() => {
        if (closing.current === request) closing.current = null;
        setCard(c => (c?.request === request ? null : c));
      });
    } else {
      closing.current = null;
      setCard(c => (c?.request === request ? null : c));
    }
  }, []);

  useEffect(() => {
    const show = listen<Card>("relay-permission", ({ payload }) => { closing.current = null; setCard(payload); });
    const closed = listen<number>("browser-prompt-closed", ({ payload }) => leave(payload));
    return () => { void show.then(fn => fn()); void closed.then(fn => fn()); };
  }, [leave]);
  if (!card) return null;
  const decide = (allow: boolean) => {
    leave(card.request);
    void invoke("browser_decide", { request: card.request, allow }).catch(() => {});
  };
  return (
    <div className="fixed z-50 w-80" style={{ left: card.x, top: card.y }}>
    <div
      ref={element} role="group" aria-label="Permission request" data-permission-card=""
      className="menu-glass origin-top-right rounded-[14px] corner-smooth p-3 text-sm text-popover-foreground select-none animate-in fade-in-0 zoom-in-95 slide-in-from-top-2 duration-150"
    >
      <p className="px-0.5 break-all leading-snug">
        <bdi dir="ltr" className="font-semibold">{card.origin}</bdi> <span className="text-muted-foreground">wants to <bdi>{card.description}</bdi></span>
      </p>
      <div className="mt-3 flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={() => decide(false)}>Block</Button>
        <Button size="sm" onClick={() => decide(true)}>Allow</Button>
      </div>
    </div>
    </div>
  );
}
