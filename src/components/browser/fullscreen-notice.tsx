// Which site has the whole screen, and how to leave it: shown in the menu layer (menu.html) each time a page goes
// fullscreen, so one can't pass for Windows or for Relay itself. Sent by Rust (`notice_fullscreen`), which has
// Escape always end fullscreen. It takes no keys; it goes by itself, or as soon as fullscreen ends.

import { useEffect, useRef, useState } from "react";
import { Kbd } from "@/components/ui/kbd";
import { leave, onShow } from "@/browser/layer";

/** How long it stays up. */
const SHOWN_FOR = 4000;

export function FullscreenNotice() {
  /** Each time is its own notice, with its own entrance and time. */
  const [notice, setNotice] = useState<{ key: number; site: string } | null>(null);
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let key = 0;
    let timer = 0;
    const close = () => {
      const closing = key;
      void leave(card.current).then(() => setNotice((n) => (n?.key === closing ? null : n)));
    };
    /** The site, empty for a page that has none; null once fullscreen is over. */
    const off = onShow<string | null>("fullscreen", (site) => {
      clearTimeout(timer);
      if (site === null) return close();
      setNotice({ key: ++key, site });
      timer = window.setTimeout(close, SHOWN_FOR);
    });
    return () => { off(); clearTimeout(timer); };
  }, []);
  if (!notice) return null;
  return (
    <div key={notice.key} className="fixed inset-x-0 top-6 z-50 mx-auto w-fit max-w-lg">
      <div
        ref={card} role="status" data-layer="" data-layer-motion="" data-layer-exit="top"
        className="menu-glass flex origin-top items-center gap-3 rounded-[14px] corner-smooth px-3.5 py-2.5 text-sm text-popover-foreground select-none animate-in fade-in-0 zoom-in-95 slide-in-from-top-2 duration-150"
      >
        {/* The whole address, wrapped and never cut short: its end is what says whose it is. */}
        <span className="min-w-0 break-words">
          {notice.site ? <bdi dir="ltr" className="font-semibold break-all">{notice.site}</bdi> : "This page"} is now full screen
        </span>
        <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">Press <Kbd>Esc</Kbd> to exit</span>
      </div>
    </div>
  );
}
