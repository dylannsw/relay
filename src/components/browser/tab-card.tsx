import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { CodeBlockCopyButton } from "@/components/ui/code-block";
import { modalShowing, onShow } from "@/browser/layer";
import { HostName } from "./host-name";

export const GAP = 8;
const CLOSE_MS = 120;
/** `edge`: where Relay's sidebar ends (the card's shadow in the layer stops there, never covering a tab row). */
export type Card = { id: number; title: string; url: string; x: number; edge: number; center: number; width: number; dpr: number };
export type CardEvent = { id: number; action: "enter" | "leave" };
function domain(url: string) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
}

/** Shared card content and motion. Native: drawn in the layer, a surface that follows the card's own box as it animates. */
export function TabCard({ value, onEvent, native = false, instant = false }: { value: Card | null; onEvent: (event: CardEvent) => void; native?: boolean; instant?: boolean }) {
  const [shown, setShown] = useState<Card | null>(value);
  const ref = useRef<HTMLDivElement>(null);
  const prior = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (value) {
      const ratio = value.dpr / window.devicePixelRatio;
      const width = Math.min(value.width * ratio, window.innerWidth - 2 * GAP);
      setShown({ ...value, width, x: Math.max(GAP, Math.min(value.x * ratio, window.innerWidth - width - GAP)), center: value.center * ratio });
    }
    else if (shown) {
      if (instant) { setShown(null); prior.current = null; return; }
      const el = ref.current;
      if (el) { delete el.dataset.snap; el.dataset.state = "closing"; }
      const timer = window.setTimeout(() => { setShown(null); prior.current = null; }, CLOSE_MS);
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
  if (!shown) return null;
  const host = domain(shown.url);
  // In the layer its shadow stops at the sidebar's edge, so the layer never takes clicks meant for a tab row.
  const layer = native ? { "data-layer": "", "data-layer-edge": shown.edge } : {};
  return <div ref={ref} role="group" aria-label="Tab details" data-tab-hover-card="" {...layer} style={{ width: shown.width }}
    onPointerEnter={() => onEvent({ id: shown.id, action: "enter" })} onPointerLeave={() => onEvent({ id: shown.id, action: "leave" })}
    className="menu-glass chat-hover-card fixed z-50 rounded-[14px] corner-smooth p-2 text-sm text-popover-foreground select-none">
    <div className="px-2.5 pt-1 pb-1.5">
      <div className="line-clamp-2 break-words font-medium leading-snug" dir="auto">{shown.title}</div>
      {host && <HostName host={host} className="mt-1 text-xs text-muted-foreground" />}
    </div>
    {host && <><div className="menu-divider -mx-2 mt-1 mb-2" /><div className="flex items-center gap-1 px-1">
      {/* Keyed by tab: the tick after copying one tab's link never carries over to the next. */}
      <CodeBlockCopyButton key={shown.id} value={shown.url} aria-label="Copy link" />
    </div></>}
  </div>;
}

/** Rendered in menu.html, above live WebView2 pages, with the same theme as Relay. */
export function NativeTabHoverCard() {
  const [value, setValue] = useState<Card | null>(null);
  const [instant, setInstant] = useState(false);
  useEffect(() => {
    // None while a menu or the site card is up.
    const off = onShow<Card | null>("hover-card", card => { if (card && modalShowing()) return; setInstant(false); setValue(card); });
    const b = listen("browser-menu", () => { setInstant(true); setValue(null); });
    return () => { off(); void b.then(fn => fn()); };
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
