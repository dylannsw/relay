import { useEffect, useId, useRef, useState, type ComponentType } from "react";
import { IconBrowser, IconCode, IconEye, IconPhoto, IconSitemap } from "@tabler/icons-react";
import { useTheme } from "next-themes";
import { useIsCodeFenceIncomplete } from "streamdown";
import { IconSwap } from "@/components/icon-swap";
import { Button } from "@/components/ui/button";
import { framePage } from "@/lib/frame-page";
import { CodeSection } from "./code-view";
import { Tip } from "@/components/tip";

/**
 * Fenced code Relay can show as what it draws: a page (```html), a picture (```svg) or a diagram
 * (```mermaid). Claude is asked to use these for mockups and diagrams (claude.rs, APPENDED_PROMPT).
 * The block is a code card with a Code/Preview switch before Copy: the code while it streams in,
 * then the preview once the closing fence arrives, unless you've picked Code.
 */
export const PREVIEW_LANGS = new Set(["html", "svg", "mermaid"]);

const ICONS: Record<string, ComponentType<{ className?: string }>> = { html: IconBrowser, svg: IconPhoto, mermaid: IconSitemap };

export function PreviewBlock({ code, language }: { code: string; language: string }) {
  const incomplete = useIsCodeFenceIncomplete();
  const [picked, setPicked] = useState<"preview" | "code" | null>(null);
  // A diagram that won't parse falls back to its code, with the reason under the header.
  const [error, setError] = useState<string | null>(null);
  const showing = incomplete || error ? "code" : (picked ?? "preview");
  const text = code.replace(/\n$/, "");

  const body =
    showing === "code" ? undefined
    : language === "html" ? <HtmlPreview html={text} />
    : language === "svg" ? <SvgPreview svg={text} />
    : <MermaidPreview source={text} onError={setError} />;

  return (
    <div className="flex flex-col gap-1.5">
      <CodeSection
        framed
        title={language}
        icon={ICONS[language]}
        code={code}
        language={language === "mermaid" ? "text" : language}
        copyDisabled={incomplete}
        body={body}
        actions={
          !incomplete && !error && (
            <Tip label={showing === "code" ? "Show preview" : "Show code"} align="end">
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={showing === "code" ? "Show preview" : "Show code"}
                onClick={() => setPicked(showing === "code" ? "preview" : "code")}
              >
                <IconSwap>{showing === "code" ? <IconEye /> : <IconCode />}</IconSwap>
              </Button>
            </Tip>
          )
        }
      />
      {error && <p className="px-1 text-xs text-muted-foreground">Couldn’t draw this diagram: {error}</p>}
    </div>
  );
}

/** Before the frame says how tall its page is, and the most it grows to before scrolling inside. */
const FRAME_START = 420;
const FRAME_MAX = 720;

/**
 * The page in a sandboxed frame: its scripts run, but in an origin of their own, so it can't reach
 * Relay, its storage or Tauri, open windows or navigate Relay. A script added at its end posts the
 * page's height so the frame fits it; a page that fills the viewport keeps the starting height.
 */
function HtmlPreview({ html }: { html: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(FRAME_START);
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== ref.current?.contentWindow) return;
      const h = (e.data as { relayPreviewHeight?: unknown } | null)?.relayPreviewHeight;
      if (typeof h === "number" && h > 0) setHeight(Math.min(Math.ceil(h), FRAME_MAX));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
  return (
    <iframe
      ref={ref}
      title="HTML preview"
      className="code-preview-frame"
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      {...framePage(html + SIZE_SCRIPT)}
      style={{ height }}
    />
  );
}

const SIZE_SCRIPT = `<script>(()=>{const d=document.documentElement,p=()=>parent.postMessage({relayPreviewHeight:d.scrollHeight},"*");new ResizeObserver(p).observe(d);addEventListener("load",p);p()})()</script>`;

/** The picture as an image, so any script in it never runs. */
function SvgPreview({ svg }: { svg: string }) {
  const withNs = /xmlns=/.test(svg) ? svg : svg.replace(/<svg\b/, '<svg xmlns="http://www.w3.org/2000/svg"');
  return (
    <div className="code-preview">
      <img alt="SVG preview" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(withNs)}`} />
    </div>
  );
}

/** Mermaid loads on the first diagram (it's large), in the app's light or dark theme and font. */
let mermaidLoad: Promise<typeof import("mermaid").default> | null = null;
const loadMermaid = () => (mermaidLoad ??= import("mermaid").then((m) => m.default));

function MermaidPreview({ source, onError }: { source: string; onError: (message: string | null) => void }) {
  const { resolvedTheme } = useTheme();
  const id = `mermaid-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const mermaid = await loadMermaid();
        mermaid.initialize({
          startOnLoad: false,
          // Strict: labels are text only, no scripts or links that run anything.
          securityLevel: "strict",
          theme: resolvedTheme === "dark" ? "dark" : "neutral",
          fontFamily: getComputedStyle(document.body).fontFamily,
        });
        const { svg } = await mermaid.render(id, source);
        if (!cancelled) {
          setSvg(svg);
          onError(null);
        }
      } catch (e) {
        if (!cancelled) onError(e instanceof Error ? e.message.split("\n")[0] : String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [source, resolvedTheme, id, onError]);
  // Mermaid's own sanitised output (securityLevel strict).
  return svg ? <div className="code-preview" dangerouslySetInnerHTML={{ __html: svg }} /> : <div className="code-preview min-h-24" />;
}
