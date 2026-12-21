// The site card, from the settings button at the end of the address bar: a card in the menu layer
// (menu.html) over the live page, like the permission request (permission-card.tsx). Pages, as in other
// browsers' site panels: the site's connection, its cookies, tracking prevention and its permissions.
// The card only ever names a tab; Rust reads the site from the tab itself (browser/site.rs). While it's up it
// takes the layer and the keyboard as a menu does, so a click anywhere else closes it by focus loss.
// It animates in and out as a menu does. The native frost is cut to a box the layer is told of and can't follow a
// CSS animation frame by frame (it would trail it), so the compositor plays the frost's own entrance and exit
// (motionOf) and the card's CSS animation starts from the same moment: held at its start until the layer has
// the frame (`data-covered`), and on the way out begun (`data-closing`) once the frost's exit has. The card stays
// up, covered, until its exit is over.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ComponentType, ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  IconAdjustmentsHorizontal, IconBell, IconCamera, IconChevronLeft, IconChevronRight, IconClipboard, IconCookie, IconDownload,
  IconLock, IconLockOff, IconMapPin, IconMicrophone, IconPlayerPlay, IconShieldCheck,
} from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { frameOf, motionOf, physicalReach, SHADOW_REACH } from "@/browser/layer-frame";
import { CARD_WIDTH, cardLeft } from "@/browser/card-anchor";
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

const row = "flex h-9 w-full items-center gap-2 rounded-md px-1.5 text-left outline-none transition-colors hover:bg-foreground/10 hover:shadow-[inset_0_0_0_1px_var(--border)] focus-visible:ring-2 focus-visible:ring-ring/50";
const date = (seconds: number) => (seconds > 0 ? new Date(seconds * 1000).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "");

export function SiteSettings() {
  const [open, setOpen] = useState<Request | null>(null);
  const [info, setInfo] = useState<Info | null>(null);
  const [page, setPage] = useState<Page>("main");
  const ref = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const closing = useRef(false);

  // Plays the exit: the frost's, then the card's from the same moment. Then the layer lets go of the frost, and
  // then the card goes (unmounted first, the frost would show a frame without it).
  const close = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    const rest = ref.current, now = card.current;
    const leaving = rest && now
      ? invoke("browser_popover_frame", { frame: { ...frameOf(rest, SHADOW_REACH), motion: motionOf(now, true) }, shadow: physicalReach() }).catch(() => {})
      : Promise.resolve();
    void leaving
      .then(() => {
        now?.setAttribute("data-closing", "");
        const exits = (now?.getAnimations() ?? []).map(a => a.finished.catch(() => {}));
        return Promise.race([Promise.all(exits), new Promise(done => setTimeout(done, 300))]);
      })
      .then(() => invoke("browser_popover_frame", { frame: null }).catch(() => {}))
      .then(() => {
        closing.current = false;
        setOpen(null);
      });
  }, []);

  useEffect(() => {
    const show = listen<Request>("relay-site-settings", ({ payload }) => { setInfo(null); setPage("main"); setOpen(payload); });
    return () => void show.then(fn => fn());
  }, []);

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

  // The card's box goes to the layer as it draws and as it changes (one update in flight at a time, the next the
  // latest state); the first one, with the frost's entrance, brings the layer up and lets the card's begin.
  useLayoutEffect(() => {
    const rest = ref.current, now = card.current;
    if (!rest || !now) return;
    let busy = false, last = "", frame = 0;
    const schedule = () => { if (!frame) frame = requestAnimationFrame(send); };
    const send = () => {
      frame = 0;
      if (closing.current) return;
      const box = frameOf(rest, SHADOW_REACH);
      const key = JSON.stringify(box);
      if (key === last || busy) return;
      last = key;
      busy = true;
      const entering = !now.hasAttribute("data-covered");
      const done = () => { busy = false; now.setAttribute("data-covered", ""); schedule(); };
      void invoke("browser_popover_frame", { frame: entering ? { ...box, motion: motionOf(now) } : box, shadow: physicalReach() }).then(done, done);
    };
    send();
    const observer = new ResizeObserver(schedule);
    observer.observe(rest);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [open, info !== null]);

  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", key);
    window.addEventListener("blur", close);
    return () => { window.removeEventListener("keydown", key); window.removeEventListener("blur", close); };
  }, [open, close]);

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

  return (
    <div ref={ref} className="fixed z-50" style={{ left: cardLeft(open.right), top: open.y, width: CARD_WIDTH }}>
    <div
      ref={card} role="group" aria-label="Site information" data-site-popover=""
      className="menu-glass origin-top-right rounded-[14px] corner-smooth p-3 text-sm text-popover-foreground select-none animate-in fade-in-0 zoom-in-95 slide-in-from-top-2 duration-150"
    >
      {page === "main" ? (
        <>
          <div className="flex items-center gap-2 px-0.5 pb-2">
            <bdi dir="ltr" className="min-w-0 flex-1 truncate font-semibold">{info.host}</bdi>
          </div>
          <div className="menu-divider -mx-3 mb-1.5" />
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
              <ul className="flex flex-col gap-1">
                {PERMISSIONS.filter(p => info.permissions.some(([k]) => k === p.kind)).map(p => (
                  <PermissionRow key={p.kind} {...p} state={saved(p.kind)} onChange={s => setPermission(p.kind, s)} />
                ))}
              </ul>
            </>
          )}
        </>
      ) : (
        <>
          <div className="flex items-center gap-1 pb-2">
            <Button variant="ghost" size="icon-2xs" aria-label="Back" onClick={() => setPage("main")}><IconChevronLeft /></Button>
            <span className="min-w-0 flex-1 truncate font-semibold">{TITLES[page]}</span>
          </div>
          <div className="menu-divider -mx-3 mb-2" />
          {page === "connection" && <Connection info={info} tab={tab} />}
          {page === "cookies" && <Cookies info={info} tab={tab} onCleared={() => setInfo(i => i && { ...i, cookies: [] })} />}
          {page === "tracking" && <Tracking />}
          {page === "permissions" && (
            <>
              <ul className="flex flex-col gap-1">
                {PERMISSIONS.map(p => <PermissionRow key={p.kind} {...p} state={saved(p.kind)} onChange={s => setPermission(p.kind, s)} />)}
              </ul>
              <div className="mt-2 flex justify-end">
                <Button variant="ghost" size="sm" disabled={info.permissions.length === 0} onClick={reset}>Reset permissions</Button>
              </div>
            </>
          )}
        </>
      )}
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
    <button type="button" onClick={onClick} className={row}>
      <Icon className={cn("size-4 shrink-0", tone === "bad" ? "text-destructive" : "text-muted-foreground")} />
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {hint && <span className="shrink-0 text-xs text-muted-foreground">{hint}</span>}
      <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}

function PermissionRow({ label, icon: Icon, ask, state, onChange }: { label: string; icon: Icon; ask: string; state: State; onChange: (s: State) => void }) {
  const states: { id: State; label: string }[] = [{ id: "ask", label: ask }, { id: "allow", label: "Allow" }, { id: "block", label: "Block" }];
  return (
    <li className="flex h-9 items-center gap-2 px-1.5">
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <div role="radiogroup" aria-label={label} className="flex gap-0.5 rounded-lg bg-black/6 p-0.5 dark:bg-white/8">
        {states.map(s => (
          <button
            key={s.id} type="button" role="radio" aria-checked={state === s.id} onClick={() => onChange(s.id)}
            className={cn(
              "h-6 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50",
              state === s.id && "bg-background text-foreground shadow-xs",
            )}
          >{s.label}</button>
        ))}
      </div>
    </li>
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
      <p className="leading-snug text-muted-foreground">What you send to this site, such as passwords or card numbers, is encrypted on its way.</p>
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
      {total > 0 && (confirming ? (
        <div className="flex flex-col gap-2 px-1.5">
          <p className="text-xs leading-snug text-muted-foreground">This signs you out of {info.host}.</p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>Cancel</Button>
            <Button size="sm" variant="destructive" onClick={clear}>Clear cookies</Button>
          </div>
        </div>
      ) : (
        <div className="flex justify-end"><Button variant="ghost" size="sm" onClick={() => setConfirming(true)}>Clear cookies</Button></div>
      ))}
    </div>
  );
}

function Tracking() {
  const level = useTrackingLevel();
  return (
    <div className="flex flex-col gap-1" role="radiogroup" aria-label="Tracking prevention">
      {(Object.keys(TRACKING_LEVELS) as TrackingLevel[]).map(id => (
        <button
          key={id} type="button" role="radio" aria-checked={level === id} onClick={() => setTrackingLevel(id)}
          className={cn("flex w-full flex-col rounded-md px-1.5 py-1.5 text-left outline-none transition-colors hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring/50", level === id && "bg-foreground/10 shadow-[inset_0_0_0_1px_var(--border)]")}
        >
          <span className="font-medium">{TRACKING_LEVELS[id].label}</span>
          <span className="text-xs leading-snug text-muted-foreground">{TRACKING_LEVELS[id].detail}</span>
        </button>
      ))}
      <p className="px-1.5 pt-1 text-xs leading-snug text-muted-foreground">Applies to every site. Settings, under Browser, has it too.</p>
    </div>
  );
}
