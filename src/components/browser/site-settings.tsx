// The site card, from the settings button at the end of the address bar: a card in the menu layer
// (menu.html) over the live page, like the permission request (permission-card.tsx). Pages, as in other
// browsers' site panels: the site's connection, its cookies, tracking prevention and its permissions.
// The card only ever names a tab; Rust reads the site from the tab itself (browser/site.rs). While it's up it
// is a modal layer surface (src/browser/layer.ts): it takes the layer and the keyboard as a menu does, a click
// anywhere else closes it, and it comes and goes as a menu does. Relay's window hears it's gone as
// `relay-layer-closed` "site-settings".

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ComponentType, ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  IconAdjustmentsHorizontal, IconBell, IconCamera, IconChevronLeft, IconChevronRight, IconClipboard, IconCookie, IconDownload,
  IconLock, IconLockOff, IconMapPin, IconMicrophone, IconPlayerPlay, IconShieldCheck,
} from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { PillTabs } from "@/components/mail-list";
import { cn } from "@/lib/utils";
import { SidebarHoverPill } from "@/components/sidebar-hover-pill";
import { leave, onShow } from "@/browser/layer";
import { CARD_WIDTH } from "@/browser/card-anchor";
import { setTrackingLevel, TRACKING_LEVELS, useTrackingLevel, type TrackingLevel } from "@/browser/tracking";

type Request = { tab: number; right: number; y: number };
type State = "ask" | "allow" | "block";
type Info = {
  host: string;
  connection: "secure" | "blocked" | "failed";
  problem: string | null;
  permissions: [string, State][];
  cookies: [string, number][];
};
type Certificate = { issuer: string; subject: string; validFrom: number; validTo: number; protocol: string; cipher: string };
type Page = "main" | "connection" | "cookies" | "permissions" | "tracking";
type Icon = ComponentType<{ className?: string }>;

const PERMISSIONS: { kind: string; label: string; icon: Icon; ask: string }[] = [
  { kind: "camera", label: "Camera", icon: IconCamera, ask: "Ask" },
  { kind: "microphone", label: "Microphone", icon: IconMicrophone, ask: "Ask" },
  { kind: "location", label: "Location", icon: IconMapPin, ask: "Ask" },
  { kind: "notifications", label: "Notifications", icon: IconBell, ask: "Ask" },
  { kind: "clipboard", label: "Clipboard", icon: IconClipboard, ask: "Ask" },
  { kind: "downloads", label: "Several downloads", icon: IconDownload, ask: "Ask" },
  { kind: "autoplay", label: "Autoplay", icon: IconPlayerPlay, ask: "Default" },
];

const row = "flex h-9 w-full items-center gap-2 rounded-md px-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50";
// The rows the card's sliding hover pill follows (the same pill the menus use).
const ROWS = "[data-site-row]";
const date = (seconds: number) => (seconds > 0 ? new Date(seconds * 1000).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "");

export function SiteSettings() {
  const [open, setOpen] = useState<Request | null>(null);
  const [info, setInfo] = useState<Info | null>(null);
  const [page, setPageNow] = useState<Page>("main");
  // Which way the last page change went, so the new page slides in from that side (as the sidebar's does).
  // Null until the first change: opening the card is the card's own entrance, not a page change.
  const [slide, setSlide] = useState<"in" | "back" | null>(null);
  const setPage = useCallback((next: Page) => { setSlide(next === "main" ? "back" : "in"); setPageNow(next); }, []);
  const card = useRef<HTMLDivElement>(null);
  const closing = useRef(false);

  // Plays the exit, then the card goes, and Relay's window hears it has.
  const close = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    void leave(card.current).then(() => {
      closing.current = false;
      setOpen(null);
      void invoke("browser_layer_closed", { surface: "site-settings" }).catch(() => {});
    });
  }, []);

  useEffect(() => onShow<Request>("site-settings", (request) => { setInfo(null); setPageNow("main"); setSlide(null); setOpen(request); }), []);

  const load = useCallback((tab: number) =>
    invoke<Info>("browser_site_info", { tab }).then(setInfo), []);

  // What the site has (from Rust, which reads the site off the tab). A site it can't describe has no card.
  useEffect(() => {
    if (!open) return;
    let live = true;
    invoke<Info>("browser_site_info", { tab: open.tab })
      .then(found => { if (live) setInfo(found); })
      .catch(() => { if (live) close(); });
    return () => { live = false; };
  }, [open, close]);

  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    const away = (e: Event) => { if (e.target === card.current) close(); };
    window.addEventListener("keydown", key);
    document.addEventListener("layer-away", away);
    return () => { window.removeEventListener("keydown", key); document.removeEventListener("layer-away", away); };
  }, [open, close]);

  // The page body's height, so the card grows or shrinks to the next page instead of jumping. The body is keyed
  // by page, so a new one is measured on each change; it's also watched while it's up (the certificate arriving).
  const body = useRef<HTMLDivElement>(null);
  const [bodyHeight, setBodyHeight] = useState<number>();
  const shown = !!open && !!info;
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return setBodyHeight(undefined);
    setBodyHeight(el.offsetHeight);
    const watch = new ResizeObserver(() => setBodyHeight(el.offsetHeight));
    watch.observe(el);
    return () => watch.disconnect();
  }, [shown, page]);

  if (!open || !info) return null;
  const tab = open.tab;
  const saved = (kind: string): State => info.permissions.find(([k]) => k === kind)?.[1] ?? "ask";
  const setPermission = (kind: string, state: State) => {
    setInfo(i => i && { ...i, permissions: [...i.permissions.filter(([k]) => k !== kind), ...(state === "ask" ? [] : [[kind, state] as [string, State]])] });
    void invoke("browser_set_site_permission", { tab, kind, state }).catch(() => load(tab).catch(() => {}));
  };
  const reset = () => {
    setInfo(i => i && { ...i, permissions: [] });
    void invoke("browser_reset_site_permissions", { tab }).catch(() => load(tab).catch(() => {}));
  };
  const cookieCount = info.cookies.reduce((n, [, c]) => n + c, 0);
  const slideIn = cn(slide && "animate-in fade-in duration-300 ease-(--ease-out-soft) motion-reduce:animate-none", slide === "in" && "slide-in-from-right-6", slide === "back" && "slide-in-from-left-6");

  return (
    // Hangs from the card's right edge at whatever width the card takes, never closer than 8px to the window's left.
    // It must fit the card exactly: this is the box the layer cuts the frost to (`restOf` in browser/layer.ts).
    <div className="pointer-events-none fixed z-50" style={{ top: open.y, right: `calc(100% - ${open.right}px)`, maxWidth: open.right - 8 }}>
    <div
      ref={card} role="group" aria-label="Site information" data-site-popover="" data-layer="modal" data-layer-motion=""
      style={{ minWidth: CARD_WIDTH }}
      className="pointer-events-auto menu-glass origin-top-right rounded-[14px] corner-smooth p-3 text-sm text-popover-foreground select-none animate-in fade-in-0 zoom-in-95 slide-in-from-top-2 duration-150"
    >
      {/* The card's width, the same on every page: the full permission list, laid out but unseen, so its longest
          name and widest switch set it in whatever font Relay is using. Everything else is contained (it fits the
          width, it doesn't push it), so a long host or certificate wraps or truncates instead of widening the card. */}
      <div aria-hidden inert className="invisible h-0 overflow-hidden">
        <PermissionList sizer saved={saved} onChange={setPermission} />
      </div>
      {/* Only what changes between pages moves: the header's title and the body slide, while the card, the
          header's height and the divider under it stay put. Both headers are the back button's height (24px)
          so the divider sits at the same place on every page. */}
      <div className="mb-2 h-6 contain-inline-size">
        <div key={page} className={cn("flex h-full items-center gap-1", page === "main" && "px-0.5", slideIn)}>
          {page === "main" ? (
            <bdi dir="ltr" className="min-w-0 flex-1 truncate font-semibold">{info.host}</bdi>
          ) : (
            <>
              <Button variant="ghost" size="icon-2xs" aria-label="Back" onClick={() => setPage("main")}><IconChevronLeft /></Button>
              <span className="min-w-0 flex-1 truncate font-semibold">{TITLES[page]}</span>
            </>
          )}
        </div>
      </div>
      <div className="menu-divider -mx-3" />
      {/* The body's height eases to each page's, so the card grows or shrinks instead of jumping; the layer follows
          the card's box every frame, so the frost grows with it. Clipped at the card's 12px padding, so a page
          sliding in shows from the card's edge (and the main page's full-width divider still reaches it). */}
      <div
        style={{ height: bodyHeight }}
        className={cn("overflow-clip [overflow-clip-margin:12px] contain-inline-size", slide && "transition-[height] duration-300 ease-(--ease-out-soft) motion-reduce:transition-none")}
      >
      <div ref={body} key={page} className={cn("relative isolate", page === "main" ? "pt-1.5" : "pt-2", slideIn)}>
      <SidebarHoverPill rows={ROWS} active='[aria-checked="true"]' className="menu-hover-pill" />
      {page === "main" ? (
        <>
          <nav className="flex flex-col gap-1">
            <Link icon={info.connection === "secure" ? IconLock : IconLockOff} onClick={() => setPage("connection")} tone={info.connection === "blocked" ? "bad" : undefined}>
              {{ secure: "Connection is secure", blocked: "Connection was blocked", failed: "Page didn’t load" }[info.connection]}
            </Link>
            <Link icon={IconCookie} onClick={() => setPage("cookies")} hint={cookieCount ? String(cookieCount) : undefined}>Cookies and site data</Link>
            <Link icon={IconShieldCheck} onClick={() => setPage("tracking")} hint={<TrackingHint />}>Tracking prevention</Link>
            <Link icon={IconAdjustmentsHorizontal} onClick={() => setPage("permissions")}>Site settings</Link>
          </nav>
          {info.permissions.length > 0 && (
            <>
              <div className="menu-divider -mx-3 my-1.5" />
              <PermissionList kinds={info.permissions.map(([k]) => k)} saved={saved} onChange={setPermission} />
            </>
          )}
        </>
      ) : (
        <>
          {page === "connection" && <Connection info={info} tab={tab} />}
          {page === "cookies" && <Cookies info={info} tab={tab} onCleared={() => setInfo(i => i && { ...i, cookies: [] })} />}
          {page === "tracking" && <Tracking />}
          {page === "permissions" && (
            <>
              <PermissionList saved={saved} onChange={setPermission} />
              <Footer>
                <Button variant="tinted" size="sm" disabled={info.permissions.length === 0} onClick={reset}>Reset permissions</Button>
              </Footer>
            </>
          )}
        </>
      )}
      </div>
      </div>
    </div>
    </div>
  );
}

const TITLES: Record<Page, string> = { main: "", connection: "Connection", cookies: "Cookies and site data", permissions: "Site settings", tracking: "Tracking prevention" };

function TrackingHint() {
  return <>{TRACKING_LEVELS[useTrackingLevel()].label}</>;
}

function Link({ icon: Icon, children, hint, tone, onClick }: { icon: Icon; children: ReactNode; hint?: ReactNode; tone?: "bad"; onClick: () => void }) {
  return (
    <button type="button" data-site-row="" onClick={onClick} className={row}>
      <Icon className={cn("size-4 shrink-0", tone === "bad" ? "text-destructive" : "text-muted-foreground")} />
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {hint && <span className="shrink-0 text-xs text-muted-foreground">{hint}</span>}
      <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}

/** A page's closing action: under a full-width etched divider, at the right, in line with the switches. */
function Footer({ children }: { children: ReactNode }) {
  return (
    <>
      <div className="menu-divider -mx-3 mt-3" />
      <div className="flex justify-end gap-2 px-1.5 pt-3">{children}</div>
    </>
  );
}

/**
 * One row per permission: its icon and name, with the stock PillTabs picking Ask / Allow / Block. A grid, so the
 * names share one column as wide as the longest, and the switches all end at the right edge: the longest name is
 * 16px (gap-x-2 + pr-2) from the switch column, and the card is as wide as that needs (the `sizer` copy).
 */
function PermissionList({ kinds, saved, onChange, sizer }: { kinds?: string[]; saved: (kind: string) => State; onChange: (kind: string, s: State) => void; sizer?: boolean }) {
  return (
    <ul className="grid grid-cols-[auto_auto_1fr] items-center gap-x-2 gap-y-1 px-1.5">
      {PERMISSIONS.filter(p => !kinds || kinds.includes(p.kind)).map(({ kind, label, icon: Icon, ask }) => (
        <li key={kind} className="col-span-full grid grid-cols-subgrid items-center">
          <Icon className="size-4 shrink-0 text-muted-foreground" />
          <span className="pr-2 whitespace-nowrap">{label}</span>
          <div className="justify-self-end">
            <PillTabs
              id={`permission-${kind}${sizer ? "-sizer" : ""}`}
              value={saved(kind)}
              items={[{ id: "ask", label: ask }, { id: "allow", label: "Allow" }, { id: "block", label: "Block" }] as const}
              onChange={s => onChange(kind, s)}
              triggerClass="px-2 text-xs"
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

function Connection({ info, tab }: { info: Info; tab: number }) {
  // undefined: still asking; null: the browser had nothing to say about the certificate.
  const [cert, setCert] = useState<Certificate | null | undefined>(undefined);
  useEffect(() => {
    if (info.connection !== "secure") return;
    let live = true;
    invoke<Certificate | null>("browser_site_certificate", { tab }).then(c => { if (live) setCert(c); }).catch(() => { if (live) setCert(null); });
    return () => { live = false; };
  }, [info.connection, tab]);

  if (info.connection === "failed") {
    return <p className="px-1.5 leading-snug text-muted-foreground">This page didn’t load, so there’s no connection to check.</p>;
  }
  if (info.connection === "blocked") {
    return (
      <p className="px-1.5 leading-snug">
        <span className="font-medium text-destructive">{info.problem ?? "The site's certificate isn't trusted."}</span>{" "}
        <span className="text-muted-foreground">Relay stopped the connection to keep what you type private. It never offers to continue anyway.</span>
      </p>
    );
  }
  const fields: [string, string][] = cert ? [
    ["Issued to", cert.subject],
    ["Issued by", cert.issuer],
    ["Valid", [date(cert.validFrom), date(cert.validTo)].filter(Boolean).join(" to ")],
    ["Protocol", [cert.protocol, cert.cipher].filter(Boolean).join(", ")],
  ] : [];
  return (
    <div className="flex flex-col gap-2 px-1.5">
      {cert === undefined && <p className="text-xs text-muted-foreground">Reading the certificate…</p>}
      {cert === null && <p className="text-xs text-muted-foreground">The certificate details aren't available for this page.</p>}
      {fields.filter(([, v]) => v).map(([k, v]) => (
        <div key={k} className="flex flex-col">
          <span className="text-xs text-muted-foreground">{k}</span>
          <bdi dir="ltr" className="break-words select-text">{v}</bdi>
        </div>
      ))}
    </div>
  );
}

function Cookies({ info, tab, onCleared }: { info: Info; tab: number; onCleared: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [failed, setFailed] = useState(false);
  const total = info.cookies.reduce((n, [, c]) => n + c, 0);
  const clear = () => {
    setFailed(false);
    invoke("browser_clear_site_cookies", { tab }).then(() => { setConfirming(false); onCleared(); }).catch(() => setFailed(true));
  };
  return (
    <>
    <div className="flex flex-col gap-2">
      {total === 0 ? <p className="px-1.5 text-muted-foreground">This site isn't storing any cookies.</p> : (
        <ul className="flex flex-col gap-1">
          {info.cookies.map(([domain, count]) => (
            <li key={domain} className="flex h-8 items-center gap-2 px-1.5">
              <bdi dir="ltr" className="min-w-0 flex-1 truncate">{domain}</bdi>
              <span className="shrink-0 text-xs text-muted-foreground">{count} {count === 1 ? "cookie" : "cookies"}</span>
            </li>
          ))}
        </ul>
      )}
      {failed && <p className="px-1.5 text-xs text-destructive">Couldn't clear the cookies.</p>}
      {total > 0 && confirming && <p className="px-1.5 text-xs leading-snug text-muted-foreground">This signs you out of {info.host}.</p>}
    </div>
    {total > 0 && (
      <Footer>
        {confirming ? (
          <>
            <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>Cancel</Button>
            <Button size="sm" variant="destructive" onClick={clear}>Clear cookies</Button>
          </>
        ) : (
          <Button variant="tinted" size="sm" onClick={() => setConfirming(true)}>Clear cookies</Button>
        )}
      </Footer>
    )}
    </>
  );
}

function Tracking() {
  const level = useTrackingLevel();
  return (
    <div className="flex flex-col gap-1" role="radiogroup" aria-label="Tracking prevention">
      {(Object.keys(TRACKING_LEVELS) as TrackingLevel[]).map(id => (
        <button
          key={id} type="button" role="radio" data-site-row="" aria-checked={level === id} onClick={() => setTrackingLevel(id)}
          className={cn("flex w-full flex-col rounded-md px-1.5 py-1.5 text-left transition-[background-color,box-shadow] duration-150 ease-(--ease-out-soft) outline-none focus-visible:ring-2 focus-visible:ring-ring/50", level === id && "bg-foreground/10 shadow-[inset_0_0_0_1px_var(--border)]")}
        >
          <span className="font-medium">{TRACKING_LEVELS[id].label}</span>
          <span className="text-xs leading-snug text-muted-foreground">{TRACKING_LEVELS[id].detail}</span>
        </button>
      ))}
    </div>
  );
}
