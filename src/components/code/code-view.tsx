import { useMemo, type ComponentProps, type ComponentType, type CSSProperties, type ReactNode } from "react";
import { IconChevronDown, IconChevronUp, IconCode } from "@tabler/icons-react";
import { useIsCodeFenceIncomplete } from "streamdown";
import type { AgentHunk } from "@/agent/types";
import { useHighlightedCode } from "@/hooks/use-highlighted-code";
import { IconSwap } from "@/components/icon-swap";
import { Button } from "@/components/ui/button";
import { CodeBlockCopyButton } from "@/components/ui/code-block";
import { cn } from "@/lib/utils";

/** Chevrons pointing in, down over up (lucide's chevrons-down-up), drawn as Tabler draws its icons: lines hidden here. */
function IconChevronsDownUp(props: ComponentProps<"svg">) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden {...props}>
      <path d="m7 20 5-5 5 5" />
      <path d="m7 4 5 5 5-5" />
    </svg>
  );
}

/** The highlighter's language for a file, from its extension; "text" when it has none it knows. */
export function langOf(path: unknown): string {
  if (typeof path !== "string") return "text";
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return ext && ext !== path.toLowerCase() ? ext : "text";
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

/** "+3 −1", for a Trace line's description, in the line's font and size (tabular digits come from the description). */
export function DiffStat({ added, removed }: { added: number; removed: number }) {
  return (
    <span>
      {added > 0 && <span className="text-success">+{added}</span>}
      {added > 0 && removed > 0 && " "}
      {removed > 0 && <span className="text-destructive">−{removed}</span>}
    </span>
  );
}

/** One row of a file diff: unchanged, added or removed, with its line number on each side it's on. */
export type DiffRow = {
  type: "ctx" | "add" | "del" | "gap";
  old?: number;
  cur?: number;
  text: string;
  /** A gap that can be opened (FileDiff `onGap`): its id, and how many lines it hides if known. */
  gap?: string;
  count?: number;
  /** An opened gap: its lines follow, and the row folds them away again. */
  open?: boolean;
};

/** Rows from Claude Code's hunks, with real line numbers; a gap row between hunks. */
export function rowsFromPatch(hunks: AgentHunk[]): DiffRow[] {
  const rows: DiffRow[] = [];
  hunks.forEach((h, i) => {
    if (i > 0) rows.push({ type: "gap", text: "" });
    let old = h.oldStart;
    let cur = h.newStart;
    for (const line of h.lines) {
      const text = line.slice(1);
      if (line[0] === "+") rows.push({ type: "add", cur: cur++, text });
      else if (line[0] === "-") rows.push({ type: "del", old: old++, text });
      else if (line[0] === " ") rows.push({ type: "ctx", old: old++, cur: cur++, text });
      // "\ No newline at end of file" isn't a line.
    }
  });
  return rows;
}

/** Rows in runs: each gap by itself, and the lines between two gaps together (styles.css, .file-diff-block). */
function runsOf(rows: DiffRow[]): DiffRow[][] {
  const runs: DiffRow[][] = [];
  rows.forEach((r, i) => {
    if (i > 0 && r.type !== "gap" && rows[i - 1].type !== "gap") runs[runs.length - 1].push(r);
    else runs.push([r]);
  });
  return runs;
}

/** Rows from the text before and after, when the file's line numbers aren't known (yet). */
export function rowsFromStrings(before: string, after: string): DiffRow[] {
  const a = before.split("\n");
  const b = after.split("\n");
  return diffLines(a, b).map((o) =>
    o.kind === "added" ? { type: "add", text: b[o.b!] } : o.kind === "removed" ? { type: "del", text: a[o.a!] } : { type: "ctx", text: a[o.a!] },
  );
}

/**
 * A file change as aicss.dev's File Diff draws it, in Relay's colours: a header with the file and
 * +N −M, then rows with the old and new line numbers, a +/− column and the code, added rows tinted
 * green with a solid bar on the left and removed rows red with a hatched one. Unchanged lines'
 * plain code is grey (styles.css, .file-diff). Without line numbers the two number columns go.
 *
 * `flat`: no frame of its own, for inside a panel row; otherwise a card like the panels.
 */
/** `header`: the file's name and counts above the lines; off where the row above already says them. */
export function FileDiff({
  file,
  rows,
  language = "text",
  flat = false,
  header = true,
  wrap = false,
  onGap,
  className,
}: {
  file: string;
  rows: DiffRow[];
  language?: string;
  flat?: boolean;
  header?: boolean;
  /** Long lines wrap instead of scrolling sideways. */
  wrap?: boolean;
  /** Opens a gap row that has an id: "N unmodified lines", or "Show more lines" past the last change. */
  onGap?: (row: DiffRow) => void;
  className?: string;
}) {
  // Each side highlighted as one text, so a line's colours follow from the lines above it.
  const oldSide = useMemo(() => rows.filter((r) => r.type === "ctx" || r.type === "del"), [rows]);
  const newSide = useMemo(() => rows.filter((r) => r.type === "ctx" || r.type === "add"), [rows]);
  const a = useHighlightedCode(oldSide.map((r) => r.text).join("\n"), language);
  const b = useHighlightedCode(newSide.map((r) => r.text).join("\n"), language);
  const code = useMemo(() => {
    const out = new Map<DiffRow, ReactNode>();
    newSide.forEach((r, i) => out.set(r, b[i]));
    oldSide.forEach((r, i) => r.type === "del" && out.set(r, a[i]));
    return out;
  }, [a, b, oldSide, newSide]);
  const runs = useMemo(() => runsOf(rows), [rows]);
  const numbered = rows.some((r) => r.old != null || r.cur != null);
  // Number columns as wide as the longest number: the reference's 2rem holds two digits.
  const digits = String(Math.max(0, ...rows.map((r) => Math.max(r.old ?? 0, r.cur ?? 0)))).length;
  const added = rows.filter((r) => r.type === "add").length;
  const removed = rows.filter((r) => r.type === "del").length;
  return (
    <div
      data-slot="file-diff"
      data-numbered={numbered || undefined}
      data-wrap={wrap || undefined}
      style={{ "--file-diff-digits": digits } as CSSProperties}
      className={cn("file-diff", flat ? "file-diff-flat" : "card-rim rounded-[10px] border bg-card", className)}
    >
      {header && (
        <div className="file-diff-head">
          <IconCode className="file-diff-icon" aria-hidden />
          <span className="min-w-0 truncate text-foreground">{file}</span>
          <span className="file-diff-stat">
            {added > 0 && <span className="text-success">+{added}</span>}
            {removed > 0 && <span className="text-destructive">-{removed}</span>}
          </span>
        </div>
      )}
      <div className="file-diff-body scroll-fade-x">
        <div className="file-diff-lines">
          {runs.map((run, n) => {
            const r = run[0];
            return r.type === "gap" && r.gap && onGap ? (
              // A row-wide ghost Button, so its icon (18px) and the gap to its label are every other
              // button's. Its icon sits under the file header's chevron (both centred 20px in; no side borders,
              // which would push it 1px right).
              // One icon whatever its state, so opening and folding never change the row's height.
              <Button
                key={n}
                type="button"
                variant="ghost"
                className="file-diff-gap w-full justify-start rounded-none border-x-0 pl-[11px] font-sans font-normal text-muted-foreground active:not-aria-[haspopup]:scale-100 data-icon-start:pl-[11px]"
                data-type="gap"
                data-open={r.open || undefined}
                title={r.open ? "Hide these lines" : undefined}
                onClick={() => onGap(r)}
              >
                <IconSwap>{r.open ? <IconChevronUp /> : r.count == null ? <IconChevronDown /> : <IconChevronsDownUp />}</IconSwap>
                {r.count == null ? "Show more lines" : r.count === 1 ? "1 unmodified line" : `${r.count} unmodified lines`}
              </Button>
            ) : r.type === "gap" ? (
              <div key={n} className="file-diff-row" data-type="gap" aria-hidden>
                <span className="file-diff-ln">⋯</span>
              </div>
            ) : (
              <div key={n} className="file-diff-block" style={{ "--rows": run.length } as CSSProperties}>
                {run.map((r, i) => (
                  // data-line: the line's number in the file now, for a link to scroll to (diff-panel.tsx).
                  <div key={i} className="file-diff-row" data-type={r.type} data-line={r.cur}>
                    {numbered && <span className="file-diff-ln" data-side="old">{r.old ?? ""}</span>}
                    {numbered && <span className="file-diff-ln" data-side="new">{r.cur ?? ""}</span>}
                    <span className="file-diff-sign">{r.type === "add" ? "+" : r.type === "del" ? "-" : ""}</span>
                    <code>{code.get(r) ?? r.text}</code>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/**
 * Code under a header, in the file diff's look: an icon and a title where the diff has its file,
 * Copy where it has +N −M, then the code in the diff's font, size and row height, with no number
 * or sign columns. `framed` gives it the diff's card; without, it's a section of a panel.
 * `wrap` wraps long lines instead of scrolling; `error` turns the header red. Past
 * `maxHeight` the code scrolls. Without `header`, Copy floats at the top right on hover.
 */
export function CodeSection({
  title,
  icon: Icon = IconCode,
  code,
  language = "text",
  wrap = false,
  error = false,
  framed = false,
  copyDisabled = false,
  maxHeight = "30rem",
  header = true,
  prompt = false,
  actions,
  body,
}: {
  header?: boolean;
  /** Buttons in the header before Copy (a preview's Code/Preview switch). */
  actions?: ReactNode;
  /** Shown in place of the code (a preview of it); the header and Copy stay. */
  body?: ReactNode;
  /** A shell command: a muted `$` before its first line, wrapped lines hanging past it. */
  prompt?: boolean;
  title: ReactNode;
  icon?: ComponentType<{ className?: string }>;
  code: string;
  language?: string;
  wrap?: boolean;
  error?: boolean;
  framed?: boolean;
  copyDisabled?: boolean;
  maxHeight?: string;
}) {
  const text = code.replace(/\n$/, "");
  const lines = useHighlightedCode(text, language);
  return (
    <div
      data-slot="code-section"
      data-plain=""
      data-wrap={wrap || undefined}
      data-error={error || undefined}
      data-prompt={prompt || undefined}
      className={cn("file-diff", framed && "card-rim rounded-[10px] border bg-card")}
    >
      {header ? (
        <div className="file-diff-head">
          <Icon className="file-diff-icon" aria-hidden />
          <span className="file-diff-title min-w-0 truncate">{title}</span>
          {actions && <div className="file-diff-actions">{actions}</div>}
          {text && <CodeBlockCopyButton value={text} disabled={copyDisabled} className="file-diff-copy" />}
        </div>
      ) : (
        text && <CodeBlockCopyButton value={text} disabled={copyDisabled} className="file-diff-copy-float" />
      )}
      {body ?? <div className="file-diff-body scroll-fade-x" style={{ maxHeight }}>
        <div className="file-diff-lines">
          {lines.map((line, i) => (
            <div key={i} className="file-diff-row">
              <code>{line}</code>
            </div>
          ))}
        </div>
      </div>}
    </div>
  );
}

/** Fenced code in a reply: titled with its language. Copy waits until the closing fence has arrived. */
export function MarkdownCodeBlock({ code, language }: { code: string; language: string }) {
  const incomplete = useIsCodeFenceIncomplete();
  return <CodeSection framed title={language || "text"} code={code} language={language || "text"} copyDisabled={incomplete} />;
}
