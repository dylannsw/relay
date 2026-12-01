import type { ComponentProps } from "react";
import { defaultRehypePlugins, type Components, type ExtraProps } from "streamdown";
import { api } from "@/api";
import { MessageResponse } from "@/components/ai-elements/message";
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
      <code className="rounded-sm bg-muted px-1 py-px font-mono text-[0.9em]" {...props}>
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

const components: Components = {
  code: Code,
  a: ({ node: _, href, children }) => (
    <a
      href={href}
      className="text-primary underline underline-offset-2 hover:no-underline"
      onClick={(e) => {
        e.preventDefault();
        if (href && /^https?:/i.test(href)) void api.openExternal(href);
      }}
    >
      {children}
    </a>
  ),
};

/** Tables keep only Copy, shown on hover; code blocks bring their own. */
const controls = { table: { copy: true, download: false, fullscreen: false }, code: false, mermaid: false } as const;

export function Markdown({ text, streaming = false, className }: { text: string; streaming?: boolean; className?: string }) {
  return (
    <MessageResponse
      className={cn(
        // Headings stay close to body size: a reply isn't a document.
        "text-sm leading-relaxed break-words [&_h1]:text-base [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:text-sm [&_h3]:font-semibold [&_h4]:text-sm [&_h4]:font-semibold",
        // Chat spacing for lists, and numbered lists indented like bullets.
        "[&_li]:my-0.5 [&_li]:py-0 [&_ol]:my-2 [&_ol]:pl-5 [&_ul]:my-2 [&_ul]:pl-5 [&_li>p]:my-0",
        // One frame for tables, with Copy on hover (styles.css).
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
