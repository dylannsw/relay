// The find bar, in the menu layer (menu.html) above the live page, at the bottom of it, in the middle. It isn't modal: it
// takes the keyboard as it opens, and stays up while the page is clicked and scrolled. Rust searches the page
// (src-tauri/src/browser/find.rs), says how many matches there are, and takes the bar away when its page goes.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { IconChevronDown, IconChevronUp, IconSearch, IconX } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import type { FindRequest } from "@/browser/find";
import { leave as leaveLayer, onShow } from "@/browser/layer";
import { cn } from "@/lib/utils";

/** `id`: new each time it opens, so one leaving never takes the next with it. */
type Open = FindRequest & { id: number };
type Count = { at: number; of: number };

/** A search, its count and the buttons share one line. */
const WIDTH = 384;
/** Off the page's bottom edge, as the floating action bar is (selection-bar.tsx). */
const LIFT = 20;

let opened = 0;

/** The field. Text too long for it is cut with "…" at whichever end is out of sight: the start, as it's typed. */
function FindField({ field, value, onValue, onEnter }: {
  field: React.RefObject<HTMLInputElement | null>;
  value: string;
  onValue: (value: string) => void;
  onEnter: (back: boolean) => void;
}) {
  const [cut, setCut] = useState({ start: false, end: false });
  const measure = useCallback(() => {
    const el = field.current;
    if (!el) return;
    // (Against the whole room, the dots' own included, or they would keep themselves there.)
    const long = el.scrollWidth > el.parentElement!.clientWidth;
    const start = long && el.scrollLeft > 1;
    const end = long && el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setCut((was) => (was.start === start && was.end === end ? was : { start, end }));
  }, [field]);
  const toEnd = useCallback(() => {
    if (field.current) field.current.scrollLeft = field.current.scrollWidth;
    measure();
  }, [field, measure]);
  // The dots and the count take room from the field: with the cursor at the end, the end stays in view.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    const fit = () => (el.selectionEnd === el.value.length ? toEnd() : measure());
    fit();
    const sizes = new ResizeObserver(fit);
    sizes.observe(el);
    return () => sizes.disconnect();
  }, [field, value, measure, toEnd]);
  return (
    <span className="flex min-w-0 flex-1 items-center text-foreground">
      {cut.start && <span aria-hidden>…</span>}
      <input
        ref={field} value={value} aria-label="Find in page" placeholder="Find in page" autoComplete="off" spellCheck={false}
        onChange={(e) => onValue(e.target.value)}
        onScroll={measure}
        // (Chromium goes back to the start of the text as the field loses the keyboard.)
        onBlur={() => requestAnimationFrame(toEnd)}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); onEnter(e.shiftKey); } }}
        // (A letter cut through by the dots fades out beside them.)
        className={cn("min-w-0 flex-1 bg-transparent outline-none select-text placeholder:text-muted-foreground",
          cut.start && "mask-l-from-[calc(100%-8px)]", cut.end && "mask-r-from-[calc(100%-8px)]")}
      />
      {cut.end && <span aria-hidden>…</span>}
    </span>
  );
}

export function FindBar() {
  const [open, setOpen] = useState<Open | null>(null);
  /** Kept when the bar closes: it opens with what was last searched for, selected. */
  const [text, setText] = useState("");
  const [count, setCount] = useState<Count | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const now = useRef<Open | null>(null);
  const leaving = useRef(0);
  /** What the page is being searched for: "" until something is. */
  const sought = useRef("");

  const leave = useCallback(() => {
    const bar = now.current;
    if (!bar || leaving.current === bar.id) return;
    leaving.current = bar.id;
    void leaveLayer(card.current).then(() => {
      if (now.current?.id !== bar.id) return;
      now.current = null;
      setOpen(null);
      void invoke("browser_layer_closed", { surface: "find" }).catch(() => {});
    });
  }, []);

  /** One search at a time, and then the latest, so that they never arrive out of order. */
  const busy = useRef(false);
  const search = useCallback((next: string) => {
    sought.current = next;
    setCount(null);
    if (busy.current) return;
    busy.current = true;
    void (async () => {
      let sent: string | undefined;
      try {
        while (now.current && sent !== sought.current) {
          sent = sought.current;
          await invoke("browser_find", { tab: now.current.tab, text: sent });
        }
      } catch {
        leave(); // The page went before it could be searched.
      } finally {
        busy.current = false;
      }
    })();
  }, [leave]);

  const takeKeyboard = () => {
    field.current?.focus();
    field.current?.select();
    void invoke("browser_layer_focus").catch(() => {});
  };

  useEffect(() => {
    const off = onShow<FindRequest>("find", (request) => {
      const last = now.current;
      const up = !!last && last.tab === request.tab && leaving.current !== last.id;
      // (It moved just as it closed.)
      if (!up && !request.focus) return;
      now.current = { ...request, id: up ? last.id : ++opened };
      setOpen(now.current);
      if (!up) search("");
      else if (request.focus) takeKeyboard();
    });
    const counted = listen<[number, number, number]>("browser-find-count", ({ payload: [tab, at, of] }) => {
      if (tab === now.current?.tab && sought.current) setCount({ at, of });
    });
    const closed = listen<number>("browser-find-closed", ({ payload }) => { if (payload === now.current?.tab) leave(); });
    return () => {
      off();
      void counted.then((fn) => fn());
      void closed.then((fn) => fn());
    };
  }, [leave, search]);

  const id = open?.id;
  useEffect(() => { if (id) takeKeyboard(); }, [id]);

  if (!open) return null;
  const close = () => {
    void invoke("browser_find_close", { tab: open.tab }).catch(() => {});
    leave();
  };
  const step = (back: boolean) => {
    // What it opened with is searched for once it's asked for.
    if (text && sought.current !== text) return search(text);
    void invoke("browser_find_step", { tab: open.tab, back }).catch(() => {});
  };
  const none = !text || count?.of === 0;
  const width = Math.min(WIDTH, open.room - 16);

  return (
    <div key={open.id} className="fixed z-50" style={{ left: Math.round(open.x - width / 2), bottom: `calc(100% - ${open.bottom - LIFT}px)`, width }}>
      <div
        ref={card} role="search" aria-label="Find in page" data-layer="" data-layer-motion=""
        onKeyDown={(e) => { if (e.key === "Escape" && !e.nativeEvent.isComposing) { e.preventDefault(); close(); } }}
        className="menu-glass flex origin-bottom items-center gap-1 rounded-[14px] corner-smooth p-1.5 text-sm text-popover-foreground select-none animate-in fade-in-0 zoom-in-95 slide-in-from-bottom-2 duration-150"
      >
        <label className="flex h-7.5 min-w-0 flex-1 items-center gap-2 pl-1.5">
          <IconSearch className="size-4 shrink-0 text-muted-foreground" />
          <FindField field={field} value={text} onValue={(value) => { setText(value); search(value); }} onEnter={step} />
          {/* (As far from the divider as the arrow drawn in the button on its other side.) */}
          <span role="status" className="ml-2 shrink-0 pr-[11px] text-xs whitespace-nowrap text-muted-foreground tabular-nums">
            {text && count && (count.of ? `${count.at} of ${count.of}` : "No results")}
          </span>
        </label>
        <span aria-hidden className="menu-divider-upright h-4 shrink-0" />
        <Button variant="ghost" size="icon-xs" aria-label="Previous match" disabled={none} onClick={() => step(true)}><IconChevronUp className="size-4" /></Button>
        <Button variant="ghost" size="icon-xs" aria-label="Next match" disabled={none} onClick={() => step(false)}><IconChevronDown className="size-4" /></Button>
        <Button variant="ghost" size="icon-xs" aria-label="Close" onClick={close}><IconX className="size-4" /></Button>
      </div>
    </div>
  );
}
