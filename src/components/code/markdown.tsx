import { createContext, useContext, type ComponentProps, type ReactNode } from "react";
import { defaultRehypePlugins, type Components, type ExtraProps } from "streamdown";
import { MessageResponse } from "@/components/ai-elements/message";
import { CodeBlockCopyButton } from "@/components/ui/code-block";
import { cn } from "@/lib/utils";
import { MarkdownCodeBlock } from "./code-view";
import { PREVIEW_LANGS, PreviewBlock } from "./preview-block";
import { openLink } from "@/browser/links";

/**
 * Claude's replies, through Streamdown. Raw HTML in the text is shown as text, never rendered
 * (Streamdown's `raw` step is left out), and links open in the browser rather than in Relay's
 * window. Fenced code goes to the same Code Block as tool output.
 */
const FILE_ORIGIN = "https://relay.local/";
const rehypePlugins = Object.entries(defaultRehypePlugins)
  .filter(([name]) => name !== "raw")
  // Streamdown's harden step turns relative links into "[blocked]" unless it has an origin to
  // read them against. Claude links project files that way ([mod.rs](src-tauri/src/agent/mod.rs)),
  // so they're read against a made-up origin and opened in Relay. `javascript:` stays blocked.
  .map(([name, plugin]) =>
    name === "harden" && Array.isArray(plugin) ? [plugin[0], { ...(plugin[1] as object), defaultOrigin: FILE_ORIGIN }] : plugin,
  ) as typeof defaultRehypePlugins[keyof typeof defaultRehypePlugins][];

/** Opens a project file a reply links to (the git changes panel, at that file); given by the conversation. */
export const OpenFileLink = createContext<((path: string, line?: number) => void) | null>(null);

/** A link's project file and line, or null for a web link. "src/a.ts:42", "C:/x/a.ts#L42". */
function fileOf(href: string): { path: string; line?: number } | null {
  let p: string;
  if (href.startsWith(FILE_ORIGIN)) p = href.slice(FILE_ORIGIN.length);
  else if (/^[a-z]:[\\/]/i.test(href)) p = href;
  else return null;
  p = decodeURIComponent(p.split("?")[0]);
  const m = /(?::(\d+)(?::\d+)?|#L(\d+)(?:-L?\d+)?)$/.exec(p);
  const line = m ? Number(m[1] ?? m[2]) : undefined;
  return { path: m ? p.slice(0, m.index) : p, line };
}

function Link({ href, children }: { href?: string; children?: ReactNode }) {
  const openFile = useContext(OpenFileLink);
  const file = href ? fileOf(href) : null;
  return (
    <a
      href={href}
      title={file ? file.path : undefined}
      // The underline stays: a darker shade of the link's colour, the link's own colour on hover.
      className="text-primary underline decoration-[color-mix(in_oklab,var(--primary),black_45%)] underline-offset-2 transition-colors hover:decoration-primary"
      onClick={(e) => {
        e.preventDefault();
        if (file) openFile?.(file.path, file.line);
        else if (href && /^https?:/i.test(href)) void openLink(href);
      }}
    >
      {children}
    </a>
  );
}

/** Streamdown marks fenced code with data-block; everything else is inline. */
function Code({ node: _, className, children, ...props }: ComponentProps<"code"> & ExtraProps) {
  if (!("data-block" in props)) {
    return (
      <code className="rounded-sm bg-muted px-1 py-px font-['IBM_Plex_Mono',ui-monospace,monospace] text-[0.9em]" {...props}>
        {children}
      </code>
    );
  }
  const code = typeof children === "string" ? children : String(children ?? "");
  const language = /language-(\S+)/.exec(className ?? "")?.[1]?.toLowerCase() ?? "";
  // Pages, pictures and diagrams get a preview (preview-block.tsx).
  if (PREVIEW_LANGS.has(language)) return <PreviewBlock code={code} language={language} />;
  return <MarkdownCodeBlock code={code} language={language} />;
}

/** A node of the reply's syntax tree, as much of it as reading a table's text needs. */
type HNode = { type: string; value?: string; tagName?: string; children?: HNode[] };

const textOf = (n: HNode): string => (n.type === "text" ? (n.value ?? "") : (n.children ?? []).map(textOf).join(""));

/** The table back as Markdown, for Copy: its rows, the headings first, then the divider. */
function tableMarkdown(node: HNode | undefined): string {
  const rows: string[][] = [];
  const walk = (n: HNode) => {
    if (n.tagName === "tr") {
      rows.push((n.children ?? []).filter((c) => c.tagName === "th" || c.tagName === "td").map((c) => textOf(c).trim().replace(/\|/g, "\\|")));
    } else n.children?.forEach(walk);
  };
  if (node) walk(node);
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return rows.length ? [line(rows[0]), line(rows[0].map(() => "---")), ...rows.slice(1).map(line)].join("\n") : "";
}

/** A table in the file diff's frame (styles.css, .reply-table), with Copy at the headings' end. */
function ReplyTable({ node, children }: ComponentProps<"table"> & ExtraProps) {
  return (
    <div data-slot="reply-table" className="reply-table card-rim relative rounded-[10px] border bg-card [--reply-table-body:var(--muted)] dark:[--reply-table-body:color-mix(in_oklab,var(--card),var(--background)_50%)]">
      <CodeBlockCopyButton value={tableMarkdown(node as HNode | undefined)} className="reply-table-copy" />
      <div className="reply-table-scroll">
        <table>{children}</table>
      </div>
    </div>
  );
}

const components: Components = {
  code: Code,
  table: ReplyTable,
  a: ({ node: _, href, children }) => <Link href={href}>{children}</Link>,
};

/** Tables and code blocks bring their own Copy (ReplyTable, MarkdownCodeBlock). */
const controls = { table: false, code: false, mermaid: false } as const;

/**
 * Gemini links files as `file:///C:/...`, which Streamdown's harden step always refuses (shown as
 * "[blocked]"). A bare `C:/...` fails too (its "c:" reads as a scheme the sanitizer strips), so the
 * drive path goes under the same made-up origin as Claude's relative links, which `fileOf` reads.
 */
const fileLinks = (text: string) => text.replace(/\]\(<?file:\/\/\/?([a-z]:[^)>\s]*)>?\)/gi, `](${FILE_ORIGIN}$1)`);

export function Markdown({ text, streaming = false, className }: { text: string; streaming?: boolean; className?: string }) {
  return (
    <MessageResponse
      className={cn(
        // Headings stay close to body size: a reply isn't a document.
        "text-sm leading-relaxed break-words [&_h1]:text-base [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:text-sm [&_h3]:font-semibold [&_h4]:text-sm [&_h4]:font-semibold",
        // Chat spacing for lists, and numbered lists indented like bullets.
        "[&_li]:my-0.5 [&_li]:py-0 [&_ol]:my-2 [&_ol]:pl-5 [&_ul]:my-2 [&_ul]:pl-5 [&_li>p]:my-0",
        // Block rhythm (styles.css); tables are ReplyTable.
        "reply-md",
        className,
      )}
      rehypePlugins={rehypePlugins}
      components={components}
      controls={controls}
      linkSafety={{ enabled: false }}
      isAnimating={streaming}
    >
      {fileLinks(text)}
    </MessageResponse>
  );
}
