import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { framePage } from "@/lib/frame-page";
import { IconChartDots3, IconCopy, IconDots, IconFileCode, IconPhoto } from "@tabler/icons-react";
import { useTheme } from "next-themes";
import { openLink } from "@/browser/links";
import { toast } from "sonner";
import { toastError } from "@/lib/toast-error";
import { api, errorText } from "@/api";
import type { AgentToolItem } from "@/agent/types";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import { Tip } from "@/components/tip";

/**
 * The Claude app's inline visuals: its `show_widget` tool takes an SVG or an HTML fragment
 * (`widget_code`) written against the app's own stylesheet (colour variables, SVG classes such as
 * `c-blue` and `th`, Tabler's icon font, pre-styled form controls) and draws it in the
 * conversation. Relay draws it the same way: in a sandboxed frame, with that stylesheet rebuilt from
 * Relay's own colours, so a visual made in the Claude app looks at home here.
 */
export const VISUAL_TOOL = "mcp__visualize__show_widget";
export const isVisual = (it: { kind: string; name?: string }) => it.kind === "tool" && it.name === VISUAL_TOOL;

/** The app's colour ramps: 50, 100, 200, 400, 600, 800, 900. */
const RAMPS: Record<string, string[]> = {
  purple: ["#EEEDFE", "#CECBF6", "#AFA9EC", "#7F77DD", "#534AB7", "#3C3489", "#26215C"],
  teal: ["#E1F5EE", "#9FE1CB", "#5DCAA5", "#1D9E75", "#0F6E56", "#085041", "#04342C"],
  coral: ["#FAECE7", "#F5C4B3", "#F0997B", "#D85A30", "#993C1D", "#712B13", "#4A1B0C"],
  pink: ["#FBEAF0", "#F4C0D1", "#ED93B1", "#D4537E", "#993556", "#72243E", "#4B1528"],
  gray: ["#F1EFE8", "#D3D1C7", "#B4B2A9", "#888780", "#5F5E5A", "#444441", "#2C2C2A"],
  blue: ["#E6F1FB", "#B5D4F4", "#85B7EB", "#378ADD", "#185FA5", "#0C447C", "#042C53"],
  green: ["#EAF3DE", "#C0DD97", "#97C459", "#639922", "#3B6D11", "#27500A", "#173404"],
  amber: ["#FAEEDA", "#FAC775", "#EF9F27", "#BA7517", "#854F0B", "#633806", "#412402"],
  red: ["#FCEBEB", "#F7C1C1", "#F09595", "#E24B4A", "#A32D2D", "#791F1F", "#501313"],
};

/**
 * `c-{ramp}` on a shape or a group: light is the 50 fill, 600 stroke, 800 title and 600 subtitle;
 * dark the 800 fill, 200 stroke, 100 title and 200 subtitle. Direct children only, as in the app.
 */
const rampCss = (dark: boolean) =>
  Object.entries(RAMPS)
    .map(([name, [s50, s100, s200, , s600, s800]]) => {
      const [fill, stroke, title, sub] = dark ? [s800, s200, s100, s200] : [s50, s600, s800, s600];
      const shape = `rect,circle,ellipse,polygon`;
      return (
        `${shape.split(",").map((s) => `${s}.c-${name},.c-${name}>${s}`).join(",")}{fill:${fill};stroke:${stroke}}` +
        `.c-${name}>.t,.c-${name}>.th{fill:${title}}.c-${name}>.ts{fill:${sub}}`
      );
    })
    .join("");

/**
 * Relay's own colours and font where the visual sits, for the app's variable names. Read off the
 * visual's own element: in the mixed theme the sidebar is dark and the conversation light.
 */
type Tokens = { bg: string; card: string; muted: string; fg: string; mutedFg: string; border: string; font: string; dark: boolean };
function relayTokens(el: Element): Tokens {
  const css = getComputedStyle(el);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  const bg = v("--background", "#fff");
  return {
    bg,
    card: v("--card", "#fafafa"),
    muted: v("--muted", "#f5f5f5"),
    fg: v("--foreground", "#222"),
    mutedFg: v("--muted-foreground", "#666"),
    border: v("--border", "rgba(0,0,0,.1)"),
    font: css.fontFamily || "system-ui, sans-serif",
    dark: luminance(bg) < 0.4,
  };
}

/** How light a CSS colour is, 0 to 1, by drawing it (any syntax: oklch, hex, rgb). */
function luminance(color: string) {
  const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!c) return 1;
  c.fillStyle = color;
  c.fillRect(0, 0, 1, 1);
  const [r, g, b] = c.getImageData(0, 0, 1, 1).data;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/** The app's stylesheet for visuals, rebuilt: variables, SVG classes, form controls. */
function hostCss(t: Tokens) {
  const dark = t.dark;
  const role = dark
    ? { accent: "#85B7EB", danger: "#F09595", success: "#97C459", warning: "#EF9F27", bgA: "rgba(55,138,221,.2)", bgD: "rgba(226,75,74,.2)", bgS: "rgba(99,153,34,.2)", bgW: "rgba(239,159,39,.2)" }
    : { accent: "#185FA5", danger: "#A32D2D", success: "#3B6D11", warning: "#854F0B", bgA: "rgba(55,138,221,.13)", bgD: "rgba(226,75,74,.13)", bgS: "rgba(99,153,34,.13)", bgW: "rgba(239,159,39,.16)" };
  const ink = dark ? "255,255,255" : "0,0,0";
  return `:root{color-scheme:${dark ? "dark" : "light"};
--surface-0:${t.muted};--surface-1:${t.bg};--surface-2:${t.card};--surface-3:${t.card};--surface-popover:${t.card};--bg-neutral:rgba(${ink},${dark ? ".06" : ".04"});
--text-primary:${t.fg};--text-secondary:${t.mutedFg};--text-muted:${t.mutedFg};
--text-accent:${role.accent};--text-danger:${role.danger};--text-success:${role.success};--text-warning:${role.warning};
--bg-accent:${role.bgA};--bg-danger:${role.bgD};--bg-success:${role.bgS};--bg-warning:${role.bgW};
--fill-accent:${role.accent};--fill-ghost-hover:rgba(${ink},.06);--fill-ghost-selected:rgba(${ink},.1);
--border:${t.border};--border-strong:rgba(${ink},.18);--border-stronger:rgba(${ink},.3);
--border-accent:${role.accent};--border-danger:${role.danger};--border-success:${role.success};--border-warning:${role.warning};
--font-sans:${t.font};--font-voice:Georgia,serif;--font-mono:ui-monospace,Consolas,monospace;
--radius:8px;--pad-sm:4px;--pad-md:8px;--pad-lg:12px;--pad-xl:16px;--gap-xs:2px;--gap-sm:4px;--gap-md:8px;--gap-lg:12px;--gap-xl:16px;
--p:var(--text-primary);--s:var(--text-secondary);--t:var(--text-secondary);--bg2:var(--surface-0);--b:var(--border)}
html,body{margin:0;background:transparent;overflow:hidden}body{display:flow-root}
body{font-family:var(--font-sans);font-size:16px;line-height:1.7;color:var(--text-primary)}
*{box-sizing:border-box}
h1,h2,h3{font-weight:500;color:var(--text-primary);margin:0 0 .5em}h1{font-size:22px}h2{font-size:18px}h3{font-size:16px}
a{color:var(--text-accent)}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
svg{font-family:var(--font-sans);max-width:100%;display:block}
.t,.ts,.th{fill:var(--text-primary);font-size:14px}.ts{fill:var(--text-secondary);font-size:12px}.th{font-weight:500}
.box{fill:var(--surface-1);stroke:var(--border-strong)}
.node{cursor:pointer}.node:hover{opacity:.82}
.arr{stroke:var(--text-secondary);stroke-width:1.5;fill:none}
.leader{stroke:var(--text-secondary);stroke-width:.5;stroke-dasharray:3 3;fill:none}
${rampCss(dark)}
button{font:inherit;font-size:14px;line-height:1.4;display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:var(--radius);border:.5px solid var(--border-strong);background:transparent;color:var(--text-primary);cursor:pointer;transition:background .15s,transform .1s}
button:hover{background:var(--fill-ghost-hover)}button:active{transform:scale(.98)}
input:not([type=range]):not([type=checkbox]):not([type=radio]),select,textarea{font:inherit;font-size:14px;height:36px;padding:0 10px;border-radius:var(--radius);border:.5px solid var(--border-strong);background:var(--surface-2);color:var(--text-primary)}
textarea{height:auto;padding:8px 10px}
input[type=range]{accent-color:var(--fill-accent)}
.ti{line-height:1}`;
}

/** Tabler's outline icon font, which visuals use for icons (`<i class="ti ti-home">`). */
const ICON_FONT = `<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@tabler/icons-webfont@3/dist/tabler-icons.min.css">`;

/**
 * Runs in the frame: its height to Relay so the frame fits it, link clicks and `openLink` to
 * Relay (the sandbox can't open them itself), and a picture of itself when Relay asks for one.
 * `sendPrompt` exists so a visual's buttons don't throw; it doesn't fill the message box yet.
 */
const BRIDGE = `<script>(()=>{
const d=document.documentElement,post=m=>parent.postMessage(Object.assign({relayVisual:1},m),"*");
const b=document.body,size=()=>post({height:b.offsetHeight});new ResizeObserver(size).observe(b);addEventListener("load",size);size();
window.openLink=u=>post({open:String(u)});window.sendPrompt=()=>{};
addEventListener("click",e=>{const a=e.target.closest&&e.target.closest("a[href]");if(a){e.preventDefault();post({open:a.href})}},true);
let font;const dataUrl=blob=>new Promise(r=>{const f=new FileReader();f.onload=()=>r(f.result);f.readAsDataURL(blob)});
const iconCss=()=>font??=(async()=>{try{const l=document.querySelector('link[href*="tabler-icons"]');if(!l)return"";
let css=await(await fetch(l.href)).text();const m=css.match(/url\\(["']?([^"')]+\\.woff2[^"')]*)["']?\\)/);
if(m){const src=await dataUrl(await(await fetch(new URL(m[1],l.href))).blob());css=css.replace(/@font-face\\s*{[^}]*}/g,"")+'@font-face{font-family:"tabler-icons";src:url('+src+') format("woff2")}'}
return css}catch{return""}})();
addEventListener("message",async e=>{if(!e.data||e.data.relayCapture!==1)return;try{
const w=b.offsetWidth,h=b.offsetHeight,clone=b.cloneNode(true),live=b.querySelectorAll("canvas");
clone.querySelectorAll("canvas").forEach((c,i)=>{const img=document.createElement("img");img.src=live[i].toDataURL();img.style.cssText=getComputedStyle(live[i]).cssText;img.width=live[i].clientWidth;img.height=live[i].clientHeight;c.replaceWith(img)});
clone.querySelectorAll("script").forEach(s=>s.remove());
const css=[...document.head.querySelectorAll("style")].map(s=>s.textContent).join("\\n")+await iconCss();
const xml='<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="'+h+'"><foreignObject width="100%" height="100%"><html xmlns="http://www.w3.org/1999/xhtml" data-mode="'+d.dataset.mode+'"><head><style><![CDATA['+css.replace(/]]>/g,"")+']]></style></head>'+new XMLSerializer().serializeToString(clone)+'</html></foreignObject></svg>';
const img=new Image();img.src="data:image/svg+xml;charset=utf-8,"+encodeURIComponent(xml);await img.decode();
const cv=document.createElement("canvas");cv.width=w*2;cv.height=h*2;const g=cv.getContext("2d");
g.fillStyle=e.data.background;g.fillRect(0,0,cv.width,cv.height);g.scale(2,2);g.drawImage(img,0,0,w,h);
post({png:cv.toDataURL("image/png")})}catch(err){post({captureError:String(err&&err.message||err)})}});
})()</script>`;

/** The visual as a page of its own: the app's stylesheet, then the widget. */
function page(code: string, t: Tokens, bridge: boolean) {
  return `<!DOCTYPE html><html data-mode="${t.dark ? "dark" : "light"}"><head><meta charset="utf-8">${ICON_FONT}<style>${hostCss(t)}</style></head><body>${code}${bridge ? BRIDGE : ""}</body></html>`;
}

/** A visual's file name, from its snake_case title. */
const fileName = (title: string, ext: string) => `${(title || "visual").replace(/[^\w-]+/g, "_").slice(0, 80)}.${ext}`;

const dataUrlBytes = (url: string) => Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), (c) => c.charCodeAt(0));

/** Before the frame says how tall its page is. */
const FRAME_START = 160;

/**
 * "Made a visual", open, and the visual under it, as the Claude app shows one. On hover, a ⋯
 * button at its top right copies it as a picture or saves it as HTML or PNG.
 */
export function Visual({ item }: { item: AgentToolItem }) {
  const code = typeof item.input?.widget_code === "string" ? item.input.widget_code : "";
  const title = typeof item.input?.title === "string" ? item.input.title : "visual";
  const { theme, resolvedTheme } = useTheme();
  const box = useRef<HTMLDivElement>(null);
  // Read once the box is on the page, and again when the theme changes.
  const [tokens, setTokens] = useState<Tokens | null>(null);
  useLayoutEffect(() => {
    if (box.current) setTokens(relayTokens(box.current));
  }, [theme, resolvedTheme]);
  const doc = useMemo(() => (tokens ? page(code, tokens, true) : ""), [code, tokens]);
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(FRAME_START);
  // The picture Relay asked the frame for, waiting on its answer.
  const capture = useRef<{ resolve: (png: string) => void; reject: (e: Error) => void } | null>(null);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return;
      const m = e.data as { relayVisual?: number; height?: unknown; open?: unknown; png?: unknown; captureError?: unknown } | null;
      if (!m || m.relayVisual !== 1) return;
      if (typeof m.height === "number" && m.height > 0) setHeight(Math.ceil(m.height));
      if (typeof m.open === "string" && /^https?:\/\//i.test(m.open)) void openLink(m.open);
      if (typeof m.png === "string") capture.current?.resolve(m.png);
      if (typeof m.captureError === "string") capture.current?.reject(new Error(m.captureError));
      if (typeof m.png === "string" || typeof m.captureError === "string") capture.current = null;
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  /** A PNG of the visual as drawn, at twice its size, on Relay's background. */
  const png = () =>
    new Promise<string>((resolve, reject) => {
      const win = frame.current?.contentWindow;
      if (!win) return reject(new Error("The visual isn't showing."));
      capture.current?.reject(new Error("Replaced by a newer request."));
      capture.current = { resolve, reject };
      win.postMessage({ relayCapture: 1, background: tokens?.bg ?? "#fff" }, "*");
    });

  const copyImage = () => {
    // The blob as a promise, so the clipboard write starts inside the click.
    const blob = png().then((url) => new Blob([dataUrlBytes(url)], { type: "image/png" }));
    navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]).then(
      () => toast.success("Image copied"),
      (e) => toastError(`Couldn't copy the image: ${errorText(e)}`),
    );
  };
  const save = (name: string, bytes: Promise<Uint8Array>) =>
    // File Explorer opens on the saved file, so there's no toast.
    bytes.then((b) => api.saveToDownloads(name, b)).catch((e) => toastError(`Couldn't save ${name}: ${errorText(e)}`));

  if (!code) return null;
  return (
    <TraceCollapsible defaultOpen>
      <TraceCollapsibleTrigger>
        <TraceLine>
          <TraceIcon>
            <IconChartDots3 />
          </TraceIcon>
          <TraceTitle>Made a visual</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="mt-1.5 mb-0 ml-0 border-l-0 pr-0 pl-0">
        <div ref={box} className="group/visual relative overflow-hidden rounded-[10px] border p-4">
          {tokens && (
            <iframe
              ref={frame}
              title={title.replace(/_/g, " ")}
              className="block w-full border-0"
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              {...framePage(doc)}
              style={{ height }}
            />
          )}
          <DropdownMenu>
            <Tip label="Visual options" align="end">
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Visual options"
                  className="absolute top-2 right-2 bg-background/80 opacity-0 backdrop-blur transition-opacity group-hover/visual:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"
                >
                  <IconDots />
                </Button>
              </DropdownMenuTrigger>
            </Tip>
            <DropdownMenuContent side="bottom" align="end" className="w-max">
              <DropdownMenuItem onSelect={copyImage}>
                <IconCopy /> Copy Image
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => tokens && void save(fileName(title, "html"), Promise.resolve(new TextEncoder().encode(page(code, tokens, false))))}>
                <IconFileCode /> Download as HTML
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void save(fileName(title, "png"), png().then(dataUrlBytes))}>
                <IconPhoto /> Download as PNG
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}
