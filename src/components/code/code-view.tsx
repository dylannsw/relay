import { useMemo, type ReactNode } from "react";
import { useIsCodeFenceIncomplete } from "streamdown";
import { useHighlightedCode } from "@/hooks/use-highlighted-code";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
} from "@/components/ui/code-block";
import { cn } from "@/lib/utils";

/** The highlighter's language for a file, from its extension; "text" when it has none it knows. */
export function langOf(path: unknown): string {
  if (typeof path !== "string") return "text";
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return ext && ext !== path.toLowerCase() ? ext : "text";
}

type Size = "default" | "sm";

/**
 * Code with syntax colours, in shadcn's Code Block. One look for tool input and output and for
 * fenced code in Claude's replies. Long code scrolls inside the block.
 */
export function CodeView({
  code,
  language = "text",
  size = "sm",
  title,
  copy = true,
  wrap = false,
  lineNumbers = false,
  error = false,
  className,
}: {
  code: string;
  language?: string;
  size?: Size;
  /** A header with this title and the copy button; without it, the copy button floats on hover. */
  title?: ReactNode;
  copy?: boolean;
  wrap?: boolean;
  lineNumbers?: boolean;
  error?: boolean;
  className?: string;
}) {
  const lines = useHighlightedCode(code, error ? "text" : language);
  const copyButton = copy && code ? <CodeBlockCopyButton value={code} /> : null;
  return (
    <CodeBlock size={size} variant={error ? "destructive" : "default"} className={cn("bg-card", className)}>
      {title ? (
        <CodeBlockHeader>
          <CodeBlockTitle>{title}</CodeBlockTitle>
          {copyButton && <CodeBlockActions>{copyButton}</CodeBlockActions>}
        </CodeBlockHeader>
      ) : (
        copyButton && <CodeBlockActions>{copyButton}</CodeBlockActions>
      )}
      <CodeBlockContent wrap={wrap} lineNumbers={lineNumbers} className="max-h-80">
        {lines.map((line, i) => (
          <CodeBlockLine key={i}>{line}</CodeBlockLine>
        ))}
      </CodeBlockContent>
    </CodeBlock>
  );
}

type Op = { kind: "same" | "added" | "removed"; a?: number; b?: number };

/** A line diff of `before` and `after` (longest common subsequence; edits are small). */
function diffLines(before: string[], after: string[]): Op[] {
  const n = before.length;
  const m = after.length;
  // Too big to compare line by line: show it all as removed, then added.
  if (n * m > 250_000) {
    return [...before.map((_, a) => ({ kind: "removed" as const, a })), ...after.map((_, b) => ({ kind: "added" as const, b }))];
  }
  const lcs = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      lcs[i][j] = before[i] === after[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && before[i] === after[j]) ops.push({ kind: "same", a: i++, b: j++ });
    else if (j < m && (i === n || lcs[i][j + 1] >= lcs[i + 1][j])) ops.push({ kind: "added", b: j++ });
    else ops.push({ kind: "removed", a: i++ });
  }
  return ops;
}

/** Lines added and removed between `before` and `after`. */
export function diffStat(before: string, after: string) {
  const ops = diffLines(before.split("\n"), after.split("\n"));
  return { added: ops.filter((o) => o.kind === "added").length, removed: ops.filter((o) => o.kind === "removed").length };
}

/** "+3 −1", for a Trace line's description. */
export function DiffStat({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="font-mono text-xs">
      {added > 0 && <span className="text-success">+{added}</span>}
      {added > 0 && removed > 0 && " "}
      {removed > 0 && <span className="text-destructive">−{removed}</span>}
    </span>
  );
}

/** A file change as tinted removed and added lines, each side in the file's syntax colours. */
export function DiffView({ before, after, language = "text" }: { before: string; after: string; language?: string }) {
  const a = useHighlightedCode(before, language);
  const b = useHighlightedCode(after, language);
  const ops = useMemo(() => diffLines(before.split("\n"), after.split("\n")), [before, after]);
  return (
    <CodeBlock size="sm" className="bg-card">
      <CodeBlockActions>
        <CodeBlockCopyButton value={after} />
      </CodeBlockActions>
      <CodeBlockContent className="max-h-80">
        {ops.map((o, i) => (
          <CodeBlockLine key={i} variant={o.kind === "same" ? "default" : o.kind}>
            {o.kind === "added" ? b[o.b!] : a[o.a!]}
          </CodeBlockLine>
        ))}
      </CodeBlockContent>
    </CodeBlock>
  );
}

/** Fenced code in a reply; the copy button waits until the closing fence has arrived. */
export function MarkdownCodeBlock({ code, language }: { code: string; language: string }) {
  const incomplete = useIsCodeFenceIncomplete();
  const lines = useHighlightedCode(code, language || "text");
  return (
    <CodeBlock className="my-3 bg-card">
      <CodeBlockHeader>
        <CodeBlockTitle className="font-mono text-xs font-normal text-muted-foreground">{language || "text"}</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton value={code} disabled={incomplete} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent className="max-h-120 text-xs">
        {lines.map((line, i) => (
          <CodeBlockLine key={i}>{line}</CodeBlockLine>
        ))}
      </CodeBlockContent>
    </CodeBlock>
  );
}
