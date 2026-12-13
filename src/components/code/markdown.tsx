import { createContext, useContext, type ComponentProps } from "react";
import { defaultRehypePlugins, type Components, type ExtraProps } from "streamdown";
import { api } from "@/api";
import { selectSession, useAgent } from "@/agent/store";
import { MessageResponse } from "@/components/ai-elements/message";
import { CodeBlockCopyButton } from "@/components/ui/code-block";
import { cn } from "@/lib/utils";
import { MarkdownCodeBlock } from "./code-view";

/**
 * Claude's replies, through Streamdown. Raw HTML in the text is shown as text, never rendered
 * (Streamdown's `raw` step is left out), and links open in the browser rather than in Relay's
 * window. Fenced code goes to the same Code Block as tool output.
 */
const rehypePlugins = Object.entries(defaultRehypePlugins)
  .filter(([name]) => name !== "raw")
  .map(([, plugin]) => plugin);

/** Streamdown marks fenced code with data-block; everything else is inline. */
function Code({ node: _, className, children, ...props }: ComponentProps<"code"> & ExtraProps) {
  if (!("data-block" in props)) {
    return (
      <code className="rounded-sm bg-muted px-1 py-px font-['IBM_Plex_Mono',ui-monospace,monospace] text-[0.9em]" {...props}>
        {children}
      </code>
    );
  }
  return (
    <MarkdownCodeBlock
      code={typeof children === "string" ? children : String(children ?? "")}
      language={/language-(\S+)/.exec(className ?? "")?.[1] ?? ""}
    />
  );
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

/** Claude Code session ids by the Claude app's `local_…` ids, from the conversation's nested-session reports. */
export const SessionLinks = createContext<Record<string, string>>({});

/**
 * A link to a session, `[title](#local_…)`: the Claude app's id for it. It opens that session's chat
 * when Relay has the session (named by this conversation's reports, else its own session list);
 * otherwise it stays plain text with a tooltip, not a link that goes nowhere.
 */
function SessionLink({ localId, children }: { localId: string; children: React.ReactNode }) {
  const known = useContext(SessionLinks);
  const { sessions } = useAgent();
  const id = known[localId] ?? sessions.find((s) => s.localId === localId)?.id;
  const target = id && sessions.some((s) => s.id === id) ? id : null;
  if (!target) {
    return (
      <span className="text-foreground" title="This session isn't in Relay's list">
        {children}
      </span>
    );
  }
  return (
    <a
      href={`#${localId}`}
      title="Open this session"
      className="text-primary underline decoration-[color-mix(in_oklab,var(--primary),black_45%)] underline-offset-2 transition-colors hover:decoration-primary"
      onClick={(e) => {
        e.preventDefault();
        selectSession(target);
      }}
    >
      {children}
    </a>
  );
}

const components: Components = {
  code: Code,
  table: ReplyTable,
  a: ({ node: _, href, children }) =>
    href?.startsWith("#local_") ? (
      <SessionLink localId={href.slice(1)}>{children}</SessionLink>
    ) : (
    <a
      href={href}
      // The underline stays: a darker shade of the link's colour, the link's own colour on hover.
      className="text-primary underline decoration-[color-mix(in_oklab,var(--primary),black_45%)] underline-offset-2 transition-colors hover:decoration-primary"
      onClick={(e) => {
        e.preventDefault();
        if (href && /^https?:/i.test(href)) void api.openExternal(href);
      }}
    >
      {children}
    </a>
    ),
};

/** Tables and code blocks bring their own Copy (ReplyTable, MarkdownCodeBlock). */
const controls = { table: false, code: false, mermaid: false } as const;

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
      {text}
    </MessageResponse>
  );
}
