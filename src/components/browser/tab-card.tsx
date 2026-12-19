import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { IconAlertCircle, IconCheck, IconCopy, IconPin } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { frameOf, SHADOW_REACH, type Reach } from "@/browser/layer-frame";

export const GAP = 8;
const CLOSE_MS = 120;
/** `edge`: where Relay's sidebar ends (the card's shadow in the layer stops there, never covering a tab row). */
export type Card = { id: number; title: string; url: string; keepLoaded: boolean; failed: boolean; x: number; edge: number; center: number; width: number; dpr: number };
export type CardEvent = { id: number; action: "enter" | "leave" | "pin"; keep?: boolean };
function domain(url: string) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
}

/** Shared card content and motion. Native mode tracks the actual animated rectangle, not the whole page. */
export function TabCard({ value, onEvent, native = false, instant = false }: { value: Card | null; onEvent: (event: CardEvent) => void; native?: boolean; instant?: boolean }) {
  const [shown, setShown] = useState<Card | null>(value);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [pinned, setPinned] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const prior = useRef<number | null>(null);
  const frameRef = useRef<string>("");
  // Only one region update in flight. Coalesce animation frames rather than queueing stale positions.
  const next = useRef<{ x: number; y: number; width: number; height: number; radius: number; reach?: Reach } | null>(null);
  const busy = useRef(false);
  const pending = useRef(false);
  const send = (frame: typeof next.current) => {
    if (!native) return;
    const key = JSON.stringify(frame);
    if (key === frameRef.current) return;
    frameRef.current = key; next.current = frame; pending.current = true;
    if (busy.current) return;
    const flush = async () => {
      busy.current = true;
      while (pending.current) {
        pending.current = false;
        await invoke("browser_hover_card_frame", { frame: next.current }).catch(error => {
          console.warn("Tab hover card region update failed", error);
          frameRef.current = "";
        });
      }
      busy.current = false;
    };
    void flush();
  };
  useLayoutEffect(() => {
    if (value) {
      const ratio = value.dpr / window.devicePixelRatio;
      const width = Math.min(value.width * ratio, window.innerWidth - 2 * GAP);
      setShown({ ...value, width, x: Math.max(GAP, Math.min(value.x * ratio, window.innerWidth - width - GAP)), center: value.center * ratio });
      setCopied(false); setCopyFailed(false); setPinned(value.keepLoaded);
    }
    else if (shown) {
      if (instant) { setShown(null); prior.current = null; send(null); return; }
      const el = ref.current;
      if (el) { delete el.dataset.snap; el.dataset.state = "closing"; }
      const timer = window.setTimeout(() => { setShown(null); prior.current = null; send(null); }, CLOSE_MS);
      return () => clearTimeout(timer);
    }
  }, [value, instant]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !shown || !value) return;
    const fresh = prior.current === null || el.dataset.state === "closing";
    const y = Math.max(GAP, Math.min(shown.center - el.offsetHeight / 2, window.innerHeight - el.offsetHeight - GAP));
    if (fresh) {
      delete el.dataset.snap; el.dataset.state = "";
    } else { el.dataset.snap = ""; }
    el.style.left = `${Math.round(shown.x)}px`; el.style.top = `${Math.round(y)}px`;
    if (fresh) { void el.offsetWidth; el.dataset.state = "open"; }
    prior.current = shown.id;
  }, [shown, value]);
  useLayoutEffect(() => {
    if (!native) return;
    const el = ref.current;
    if (!el) { send(null); return; }
    let raf = 0;
    const end = performance.now() + 300;
    const update = () => {
      const r = el.getBoundingClientRect();
      // Its own shadow and edge, as in Relay's window; on the left only as far as the sidebar's edge, so the
      // layer never takes clicks meant for a tab row.
      const left = shown ? Math.max(0, Math.min(SHADOW_REACH.left, r.left - shown.edge)) : 0;
      if (r.width && r.height) send(frameOf(el, { ...SHADOW_REACH, left }));
      if (performance.now() < end) raf = requestAnimationFrame(update);
    };
    // The native layer starts with an empty HWND region. Chromium may throttle RAF
    // until that region is visible, so reveal the first measured frame synchronously.
    update();
    return () => cancelAnimationFrame(raf);
  }, [shown, value, native]);
  useEffect(() => () => send(null), [native]);
  if (!shown) return null;
  const host = domain(shown.url);
  return <div ref={ref} role="group" aria-label="Tab details" data-tab-hover-card="" style={{ width: shown.width }}
    onPointerEnter={() => onEvent({ id: shown.id, action: "enter" })} onPointerLeave={() => onEvent({ id: shown.id, action: "leave" })}
    className="menu-glass chat-hover-card fixed z-50 rounded-[14px] corner-smooth p-2 text-sm text-popover-foreground select-none">
    <div className="px-2.5 pt-1 pb-1.5">
      <div className="line-clamp-2 break-words font-medium leading-snug" dir="auto">{shown.title}</div>
      {host && <div className="mt-1 truncate text-xs text-muted-foreground" dir="ltr">{host}</div>}
    </div>
    {host && <><div className="menu-divider -mx-2 my-1" /><div className="flex items-center gap-1 px-1">
      <Button variant="ghost" size="icon-xs" aria-label={pinned ? "Allow tab to sleep" : "Keep tab loaded"} title={pinned ? "Allow tab to sleep" : "Keep tab loaded"} aria-pressed={pinned} disabled={shown.failed}
        onClick={() => { setPinned(!pinned); onEvent({ id: shown.id, action: "pin", keep: !pinned }); }}><IconPin fill={pinned ? "currentColor" : "none"} /></Button>
      <Button variant="ghost" size="icon-xs" aria-label={copyFailed ? "Could not copy link" : copied ? "Link copied" : "Copy link"} title={copyFailed ? "Could not copy link" : copied ? "Copied" : "Copy link"} onClick={() => {
        void navigator.clipboard.writeText(shown.url).then(() => { setCopied(true); setCopyFailed(false); }).catch(() => setCopyFailed(true));
      }}>{copyFailed ? <IconAlertCircle /> : copied ? <IconCheck /> : <IconCopy />}</Button>
    </div></>}
  </div>;
}

/** Rendered in menu.html, above live WebView2 pages, with the same theme as Relay. */
export function NativeTabHoverCard() {
  const [value, setValue] = useState<Card | null>(null);
  const [instant, setInstant] = useState(false);
  useEffect(() => {
    const a = listen<Card | null>("relay-tab-hover-card", e => { setInstant(false); setValue(e.payload); });
    const b = listen("browser-menu", () => { setInstant(true); setValue(null); });
    return () => { void a.then(fn => fn()); void b.then(fn => fn()); };
  }, []);
  useEffect(() => {
    if (!value) return;
    const dismiss = () => {
      setInstant(true); setValue(null);
      void invoke("browser_hover_card_event", { id: value.id, action: "leave" }).catch(() => {});
    };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") dismiss(); };
    window.addEventListener("keydown", key);
    window.addEventListener("blur", dismiss);
    return () => { window.removeEventListener("keydown", key); window.removeEventListener("blur", dismiss); };
  }, [value]);
  return <TabCard value={value} native instant={instant} onEvent={e => void invoke("browser_hover_card_event", e).catch(() => {})} />;
}
