import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { IconArrowRight, IconChevronDown, IconChevronRight, IconArrowAutofitHeight, IconFolder, IconListDetails, IconRefresh, IconX } from "@tabler/icons-react";
import { toast } from "sonner";
import { api, errorText } from "@/api";
import type { AgentHunk } from "@/agent/types";
import { IconSwap } from "@/components/icon-swap";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/page-header";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { FileIcon } from "./file-icon";
import { DiffStat, FileDiff, langOf, type DiffRow } from "./code-view";
import { Tip } from "@/components/tip";

/** One file of a git diff: its path as git names it, what happened to it, and its hunks. */
export type GitFile = {
  path: string;
  status: "modified" | "added" | "deleted";
  binary: boolean;
  hunks: AgentHunk[];
  added: number;
  removed: number;
  /** Not a change: a file a reply linked to that has none, shown whole at the top of the panel. */
  viewed?: boolean;
  /** Not a file: a new folder with too many to list, and how many it holds. */
  folder?: number;
};

/** Files from `git diff` text. */
export function parseGitDiff(text: string): GitFile[] {
  const files: GitFile[] = [];
  let file: GitFile | null = null;
  let hunk: AgentHunk | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\r$/, "");
    const head = /^diff --git a\/(.*) b\/(.*)$/.exec(line);
    if (head) {
      file = { path: head[2], status: "modified", binary: false, hunks: [], added: 0, removed: 0 };
      hunk = null;
      files.push(file);
      continue;
    }
    if (!file) continue;
    const at = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (at) {
      hunk = { oldStart: +at[1], oldLines: at[2] == null ? 1 : +at[2], newStart: +at[3], newLines: at[4] == null ? 1 : +at[4], lines: [] };
      file.hunks.push(hunk);
      continue;
    }
    // Before the first hunk: the file's headers. In a hunk, "--- x" is a removed line.
    if (!hunk) {
      if (line.startsWith("new file mode")) file.status = "added";
      else if (line.startsWith("deleted file mode")) file.status = "deleted";
      else if (line.startsWith("Binary files")) file.binary = true;
      continue;
    }
    if (line[0] === "+") file.added++;
    else if (line[0] === "-") file.removed++;
    if (line[0] === "+" || line[0] === "-" || line[0] === " " || line[0] === "\\") hunk.lines.push(line);
  }
  return files;
}

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;
const dirName = (p: string) => p.split(/[\\/]/).slice(0, -1).join("/");
/** What a linked file shown whole has in place of its counts: a folder too big to list may hold it. */
const viewedNote = (f: GitFile) => (f.status === "added" ? "New file" : "No changes");

/**
 * A file's header in the diff panels, as in the Claude app: a chevron, the file's name and folder,
 * its counts. It stays at the top while its lines scroll under it. A folder's has nothing to open.
 */
export function FileSection({
  path,
  stat,
  open,
  onToggle,
  note,
  isNew = false,
  folder = false,
  children,
  sectionRef,
}: {
  path: string;
  /** A file new since the last commit: its name in green, as the Claude app marks one. */
  isNew?: boolean;
  folder?: boolean;
  stat: { added: number; removed: number } | null;
  open: boolean;
  onToggle: () => void;
  note?: ReactNode;
  children: ReactNode;
  sectionRef?: (el: HTMLElement | null) => void;
}) {
  const Chevron = open ? IconChevronDown : IconChevronRight;
  return (
    <section ref={sectionRef} aria-label={path} className="border-b last:border-b-0">
      <Tip label={path} cut align="start">
        <button
          type="button"
          onClick={onToggle}
          disabled={folder}
          aria-expanded={folder ? undefined : open}
          className="sticky top-0 z-10 flex h-10 w-full items-center gap-2 border-b bg-background px-3 text-left text-sm outline-none enabled:hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
        >
          <IconSwap><Chevron className={cn("size-4 shrink-0 text-muted-foreground", folder && "invisible")} /></IconSwap>
          {folder ? <IconFolder aria-hidden className="size-4 shrink-0 text-muted-foreground" /> : <FileIcon path={path} />}
          {/* The folder gives way first, then the name. */}
          <span className={cn("min-w-0 truncate", isNew && "text-success")}>{baseName(path)}</span>
          {dirName(path) && <span className="min-w-0 shrink-[100] truncate text-muted-foreground">{dirName(path)}</span>}
          <span className="ml-auto shrink-0 pl-2 tabular-nums">{note ?? (stat && <DiffStat {...stat} />)}</span>
        </button>
      </Tip>
      {open && children}
    </section>
  );
}

/** Text as lines, without the last line break. */
const linesOf = (text: string) => text.replace(/\r?\n$/, "").split(/\r?\n/);

/**
 * A git file's rows: its hunks, and between and around them the unchanged lines they leave out, as
 * gaps that open to those lines (read from the file on disk) once `opened`.
 */
function gitRows(f: GitFile, text: string[] | null, opened: ReadonlySet<string>): DiffRow[] {
  const rows: DiffRow[] = [];
  const canOpen = f.status === "modified";
  const unchanged = (from: number, to: number, offset: number) => {
    for (let cur = from; cur <= to; cur++) rows.push({ type: "ctx", cur, old: cur - offset, text: text?.[cur - 1] ?? "" });
  };
  let end = 0; // The last new-side line shown so far.
  f.hunks.forEach((h, i) => {
    const count = h.newStart - 1 - end;
    const offset = h.newStart - h.oldStart;
    if (canOpen && count > 0) {
      const open = !!text && opened.has(`g${i}`);
      rows.push({ type: "gap", text: "", gap: `g${i}`, count, open });
      if (open) unchanged(end + 1, h.newStart - 1, offset);
    }
    let old = h.oldStart;
    let cur = h.newStart;
    for (const line of h.lines) {
      const t = line.slice(1);
      if (line[0] === "+") rows.push({ type: "add", cur: cur++, text: t });
      else if (line[0] === "-") rows.push({ type: "del", old: old++, text: t });
      else if (line[0] === " ") rows.push({ type: "ctx", old: old++, cur: cur++, text: t });
    }
    end = h.newStart + h.newLines - 1;
  });
  const last = f.hunks[f.hunks.length - 1];
  if (canOpen && last) {
    const offset = last.newStart + last.newLines - (last.oldStart + last.oldLines);
    const rest = text ? text.length - end : null;
    const open = !!text && opened.has("end");
    if (rest !== 0) rows.push({ type: "gap", text: "", gap: "end", count: rest ?? undefined, open });
    if (open) unchanged(end + 1, text!.length, offset);
  }
  return rows;
}

/** Diffs this big start closed, as lock files often are. */
const BIG = 500;

/** About how tall a file is drawn, header included, for deciding which fill the first screen. */
const estimate = (f: GitFile, open: boolean) => 40 + (open && !f.folder ? (f.hunks.reduce((n, h) => n + h.lines.length, 0) + f.hunks.length + 1) * ROW_H : 0);

/** A diff row's height (styles.css: 14px text, 1.7 line height), for the space a file not yet drawn holds. */
const ROW_H = 14 * 1.7;

/**
 * One file in the panel. Memoized, with its callbacks taking the path, so the panel changing (a
 * file folded or jumped to, the list toggled) doesn't draw every file it has drawn again.
 */
const GitFileSection = memo(function GitFileSection({
  cwd,
  file,
  open,
  onToggle,
  register,
  root,
  eager,
  fresh,
}: {
  cwd: string;
  file: GitFile;
  open: boolean;
  onToggle: (path: string) => void;
  register: (path: string, el: HTMLElement | null) => void;
  /** The box the files scroll in. */
  root: HTMLElement | null;
  /** In the first screenful (from the top, or from the file opened): drawn straight away. */
  eager: boolean;
  /** Changes when every file is folded at once: this one forgets it was drawn, so unfolding them all
   * again draws only the screenful in view rather than every file that had been. */
  fresh: number;
}) {
  const sectionRef = useCallback((el: HTMLElement | null) => register(file.path, el), [register, file.path]);
  // Drawn (and highlighted, which is the slow part) only once it comes near view: a branch can
  // change thousands of lines, and drawing them all at once froze the panel as it opened. Until
  // then it holds about the space its lines will take. The first screenful draws as the panel
  // opens, so the code slides in with it rather than appearing after.
  const [seen, setSeen] = useState(eager && open);
  useEffect(() => void (eager && open && setSeen(true)), [eager, open]);
  const freshWas = useRef(fresh);
  useEffect(() => {
    if (freshWas.current === fresh) return;
    freshWas.current = fresh;
    setSeen(false);
  }, [fresh]);
  const holder = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = holder.current;
    if (seen || !open || !root || !el) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setSeen(true), { root, rootMargin: "600px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [seen, open, root]);
  const [text, setText] = useState<string[] | null>(null);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  // A viewed file is read whole as soon as it's open: every line, none marked.
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (!file.viewed || !open || text) return;
    api.agent.readFile(cwd, file.path).then((t) => setText(linesOf(t)), (e) => setFailed(errorText(e)));
  }, [file.viewed, file.path, open, text, cwd]);
  const rows = useMemo(
    () =>
      !open ? [] : file.viewed ? (text ?? []).map((t, i): DiffRow => ({ type: "ctx", old: i + 1, cur: i + 1, text: t })) : gitRows(file, text, opened),
    [open, file, text, opened],
  );
  // Opens a gap (reading the file the first time), or folds an open one away again.
  const onGap = async (r: DiffRow) => {
    if (r.open) {
      setOpened((o) => new Set([...o].filter((g) => g !== r.gap)));
      return;
    }
    let lines = text;
    if (!lines) {
      try {
        lines = linesOf(await api.agent.readFile(cwd, file.path));
        setText(lines);
      } catch (e) {
        toast.error(errorText(e));
        return;
      }
    }
    setOpened((o) => new Set(o).add(r.gap!));
  };
  const note = file.folder ? (
    <span className="text-muted-foreground">{file.folder.toLocaleString()} new files</span>
  ) : file.viewed ? (
    <span className="text-muted-foreground">{failed ?? viewedNote(file)}</span>
  ) : file.binary ? (
    <span className="text-muted-foreground">Binary</span>
  ) : file.status === "deleted" && !file.hunks.length ? (
    <span className="text-muted-foreground">Deleted</span>
  ) : undefined;
  return (
    <FileSection path={file.path} stat={{ added: file.added, removed: file.removed }} open={open} onToggle={() => onToggle(file.path)} note={note} isNew={file.status === "added"} folder={!!file.folder} sectionRef={sectionRef}>
      {rows.length > 0 &&
        (seen ? (
          <FileDiff file={file.path} rows={rows} language={langOf(file.path)} flat header={false} wrap className="file-diff-flush" onGap={(r) => void onGap(r)} />
        ) : (
          <div ref={holder} style={{ height: rows.length * ROW_H }} />
        ))}
    </FileSection>
  );
});

/** The project's git changes, loaded and kept fresh: again whenever `refreshKey` changes. */
export function useGitDiff(cwd: string | undefined, refreshKey: unknown) {
  const [state, setState] = useState<{ branch: string | null; files: GitFile[]; error: string | null; raw: string } | null>(null);
  const load = useCallback(() => {
    if (!cwd) return;
    api.agent
      .gitDiff(cwd)
      // Unchanged, it keeps the files it has, so nothing already drawn is drawn again.
      .then((d) => {
        const raw = JSON.stringify(d.folders) + d.diff;
        const folders = () => d.folders.map((f): GitFile => ({ path: f.path, status: "added", binary: false, hunks: [], added: 0, removed: 0, folder: f.files }));
        setState((s) => (s && !s.error && s.raw === raw && s.branch === d.branch ? s : { branch: d.branch, files: [...parseGitDiff(d.diff), ...folders()], error: null, raw }));
      })
      .catch((e) => setState({ branch: null, files: [], error: errorText(e), raw: "" }));
  }, [cwd]);
  useEffect(load, [load, refreshKey]);
  return { ...state, reload: load };
}

/**
 * A place in the panel: a file, and how far down it. `row` is the line there and how far into that:
 * lines not drawn yet hold an estimated height, so the distance down the file alone can be off.
 */
type Place = { path: string; offset: number; row?: { line: number; offset: number } };

/** The changes panel as you left it, per project folder. */
const KEPT = new Map<string, { closed: ReadonlySet<string>; known: ReadonlySet<string>; top?: Place }>();

/**
 * The project's changes against its last commit, as the Claude app's diff view: "main → working
 * tree" over every changed file, each a section that folds, and beside them a list of the files
 * that jumps to one.
 */
export function GitDiffPanel({
  cwd,
  diff,
  focus,
  onClose,
}: {
  cwd: string;
  diff: ReturnType<typeof useGitDiff>;
  /** A file to scroll to, by its full path (a changed-files card's row, a link in a reply), and the line in it. */
  focus?: { path: string; line?: number } | null;
  onClose: () => void;
}) {
  // A card's file: the one git names at the end of its full path (leading "/" so a path already
  // relative to the repository matches too).
  const target = useMemo(() => {
    if (!focus || !diff.files) return null;
    const full = "/" + focus.path.replace(/\\/g, "/").toLowerCase();
    return diff.files.filter((f) => !f.folder && full.endsWith("/" + f.path.toLowerCase())).sort((x, y) => y.path.length - x.path.length)[0]?.path ?? null;
  }, [focus, diff.files]);
  // A linked file with no changes, or in a new folder too big to list: shown whole above them, by its
  // path in the project.
  const viewed = useMemo((): GitFile | null => {
    if (!focus || !diff.files || target) return null;
    const path = focus.path.replace(/\\/g, "/");
    const root = cwd.replace(/\\/g, "/").replace(/\/$/, "") + "/";
    const rel = path.toLowerCase().startsWith(root.toLowerCase()) ? path.slice(root.length) : path;
    const isNew = diff.files.some((f) => f.folder && ("/" + path.toLowerCase()).includes("/" + f.path.toLowerCase() + "/"));
    return { path: rel, status: isNew ? "added" : "modified", binary: false, hunks: [], added: 0, removed: 0, viewed: true };
  }, [focus, diff.files, target, cwd]);
  const files = useMemo(() => (viewed ? [viewed, ...(diff.files ?? [])] : (diff.files ?? [])), [viewed, diff.files]);
  // As you left it: folded files and where you'd scrolled (per project, while Relay runs), and the
  // file list shown or hidden (kept across restarts).
  const [kept] = useState(() => KEPT.get(cwd));
  const [closed, setClosed] = useState<ReadonlySet<string>>(
    () => new Set([...(kept?.closed ?? []), ...files.filter((f) => f.added + f.removed > BIG && !kept?.known.has(f.path)).map((f) => f.path)]),
  );
  const [list, setList] = useState(() => localStorage.getItem("gitPanelList") !== "hidden");
  useEffect(() => localStorage.setItem("gitPanelList", list ? "shown" : "hidden"), [list]);
  const canFold = files.some((f) => !f.folder);
  const allClosed = canFold && files.every((f) => f.folder || closed.has(f.path));
  const [active, setActive] = useState<string | null>(null);
  const sections = useRef(new Map<string, HTMLElement>());
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const toggle = useCallback(
    (path: string) =>
      setClosed((c) => {
        const next = new Set(c);
        if (!next.delete(path)) next.add(path);
        return next;
      }),
    [],
  );
  const register = useCallback((path: string, el: HTMLElement | null) => void (el ? sections.current.set(path, el) : sections.current.delete(path)), []);
  // The file the first screenful is drawn from: the one jumped to, or at the top when you left or
  // unfolded everything.
  const [from, setFrom] = useState<string | null>(null);
  const [fresh, setFresh] = useState(0);
  const jump = (path: string, line?: number) => {
    setActive(path);
    setFrom(path);
    setClosed((c) => {
      const next = new Set(c);
      next.delete(path);
      return next;
    });
    setJumpTo({ path, offset: 0, line });
  };
  // Once the file is open, its header to the top, and kept there while files above it draw (their
  // real height differs from the estimate they held), until you scroll yourself or a second passes.
  // With a line: that line to the middle of the view instead, once it's drawn.
  const [jumpTo, setJumpTo] = useState<(Place & { line?: number }) | null>(null);
  const filesBox = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = jumpTo && sections.current.get(jumpTo.path);
    const box = filesBox.current;
    if (!el || !box || !scroller) return;
    const pin = () => {
      const row = jumpTo.line ? el.querySelector(`.file-diff-row[data-line="${jumpTo.line}"]`) : null;
      if (row) return row.scrollIntoView({ block: "center" });
      const was = jumpTo.row && el.querySelector(`.file-diff-row[data-line="${jumpTo.row.line}"]`);
      if (was) {
        scroller.scrollTop += was.getBoundingClientRect().top - scroller.getBoundingClientRect().top + jumpTo.row!.offset;
        return;
      }
      el.scrollIntoView({ block: "start" });
      scroller.scrollTop += jumpTo.offset;
    };
    pin();
    const ro = new ResizeObserver(pin);
    ro.observe(box);
    const stop = () => ro.disconnect();
    const t = setTimeout(stop, 1000);
    scroller.addEventListener("wheel", stop, { once: true, passive: true });
    scroller.addEventListener("pointerdown", stop, { once: true });
    scroller.addEventListener("keydown", stop, { once: true });
    return () => {
      stop();
      clearTimeout(t);
      scroller.removeEventListener("wheel", stop);
      scroller.removeEventListener("pointerdown", stop);
      scroller.removeEventListener("keydown", stop);
    };
  }, [jumpTo, scroller]);
  // Jumped to before the first paint, each focus once (the diff being read again doesn't pull the
  // view back to it).
  const focused = useRef<{ path: string; line?: number } | null>(null);
  useLayoutEffect(() => {
    if (!focus || focused.current === focus || !diff.files) return;
    focused.current = focus;
    const path = target ?? viewed?.path;
    if (path) jump(path, focus.line);
  });
  // Opened without a file to go to: back where you were, the file then at the top as far down it.
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (restored.current || focus || !scroller || !kept?.top || !files.some((f) => f.path === kept.top!.path)) return;
    restored.current = true;
    setActive(kept.top.path);
    setFrom(kept.top.path);
    setJumpTo(kept.top);
  });
  // The file at the top of the view, and how far down it you are.
  const topOf = (scroller: HTMLElement | null, files: GitFile[]): Place | undefined => {
    if (!scroller) return undefined;
    const y = scroller.getBoundingClientRect().top;
    for (const f of files) {
      const section = sections.current.get(f.path);
      const r = section?.getBoundingClientRect();
      if (!section || !r || r.bottom <= y) continue;
      const place: Place = { path: f.path, offset: Math.max(0, Math.round(y - r.top)) };
      // Above the file's first line, the distance is all there is to keep. The hunk first, then the line
      // in it: measuring a line in a hunk out of view would lay that hunk out.
      const below = (el: Element) => el.getBoundingClientRect().bottom > y;
      const hunk = place.offset > 0 ? [...section.querySelectorAll(".file-diff-block")].find(below) : undefined;
      const row = hunk && [...hunk.querySelectorAll<HTMLElement>(".file-diff-row[data-line]")].find(below);
      if (row) place.row = { line: Number(row.dataset.line), offset: Math.round(y - row.getBoundingClientRect().top) };
      return place;
    }
  };
  // Every file unfolded from where you are (kept at the top, the screenful there drawn first), or
  // every file folded (each forgetting it was drawn).
  const foldAll = () => {
    if (!allClosed) {
      setClosed(new Set(files.map((f) => f.path)));
      setFresh((n) => n + 1);
      return;
    }
    const top = topOf(scroller, files);
    setClosed(new Set());
    if (top) {
      setFrom(top.path);
      setJumpTo({ path: top.path, offset: 0 });
    }
  };
  // Kept as the panel goes (layout cleanup: its boxes are still on the page to measure).
  const latest = useRef({ closed, files, scroller });
  latest.current = { closed, files, scroller };
  useLayoutEffect(
    () => () => {
      const { closed, files, scroller } = latest.current;
      KEPT.set(cwd, { closed, known: new Set(files.map((f) => f.path)), top: topOf(scroller, files) });
    },
    [cwd],
  );
  // The files a screen holds from the one in view (the file opened, or the top), drawn at once.
  const anchor = from ?? target ?? viewed?.path ?? (focus ? null : kept?.top?.path ?? null);
  const eager = useMemo(() => {
    const out = new Set<string>();
    const view = scroller?.clientHeight || 900;
    let h = 0;
    for (let i = Math.max(0, files.findIndex((f) => f.path === anchor)); i < files.length && h < view; i++) {
      out.add(files[i].path);
      h += estimate(files[i], !closed.has(files[i].path));
    }
    return out;
  }, [files, anchor, closed, scroller]);
  return (
    <div className="flex h-full flex-col">
      {/* Level with the page's header, as the plan panel's. */}
      <PageHeader etched className="gap-1 pr-2.25 pl-5">
        <span className="flex min-w-0 flex-1 items-center gap-2 truncate text-sm">
          {diff.branch ?? "HEAD"}
          <IconArrowRight className="size-3.5 shrink-0 text-muted-foreground" />
          working tree
        </span>
        <Tip label="Refresh" align="end">
          <Button variant="ghost" size="icon-sm" aria-label="Refresh" onClick={diff.reload}>
            <IconRefresh />
          </Button>
        </Tip>
        {/* Every file folded while any is open; otherwise every file open. One icon for both. */}
        <Tip label={allClosed ? "Expand all" : "Collapse all"} align="end">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={allClosed ? "Expand all" : "Collapse all"}
            disabled={!canFold}
            onClick={foldAll}
          >
            <IconArrowAutofitHeight />
          </Button>
        </Tip>
        <Tip label={list ? "Hide the file list" : "Show the file list"} align="end">
          <Button variant="ghost" size="icon-sm" aria-label={list ? "Hide the file list" : "Show the file list"} aria-pressed={list} onClick={() => setList((l) => !l)}>
            <IconListDetails />
          </Button>
        </Tip>
        <Button variant="ghost" size="icon-sm" onClick={onClose}>
          <IconX />
          <span className="sr-only">Close</span>
        </Button>
      </PageHeader>
      {!diff.files ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner className="text-muted-foreground" />
        </div>
      ) : diff.error || !files.length ? (
        <p className="flex flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground">{diff.error ?? "No changes since the last commit."}</p>
      ) : (
        <div className="flex min-h-0 flex-1">
          {/* Plain scrolling boxes, not ScrollArea: its content grows to the longest line, and
              these lines wrap to the column and names truncate to it. */}
          <div ref={setScroller} className="no-scrollbar min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
            <div ref={filesBox}>
              {files.map((f) => (
                <GitFileSection
                  key={f.path}
                  cwd={cwd}
                  file={f}
                  open={!closed.has(f.path)}
                  onToggle={toggle}
                  root={scroller}
                  eager={eager.has(f.path)}
                  fresh={fresh}
                  register={register}
                />
              ))}
            </div>
          </div>
          {list && (
            <div className="no-scrollbar min-h-0 w-60 shrink-0 overflow-x-hidden overflow-y-auto overscroll-contain border-l">
              <div className="flex flex-col gap-1 p-1.5">
                {files.map((f) => (
                  <Tip key={f.path} label={f.path} align="end">
                    <button
                      type="button"
                      onClick={() => jump(f.path)}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-[7px] px-2 py-1.5 text-left text-sm outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
                        active === f.path && "bg-muted",
                      )}
                    >
                      {f.folder ? <IconFolder aria-hidden className="size-4 shrink-0 text-muted-foreground" /> : <FileIcon path={f.path} />}
                      <span className={cn("min-w-0 truncate", f.status === "added" && "text-success")}>{baseName(f.path)}</span>
                      {dirName(f.path) && <span className="min-w-0 shrink-[100] truncate text-xs text-muted-foreground">{dirName(f.path)}</span>}
                      <span className="ml-auto shrink-0 pl-1 text-xs tabular-nums">
                        {f.folder ? <span className="text-muted-foreground">{f.folder.toLocaleString()} files</span> : f.viewed ? <span className="text-muted-foreground">{viewedNote(f)}</span> : <DiffStat added={f.added} removed={f.removed} />}
                      </span>
                    </button>
                  </Tip>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
