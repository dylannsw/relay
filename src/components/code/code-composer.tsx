// The one writing box for Code, used by an open session and by the new-session page: the tray,
// field and send button, with everything that happens to files (pictures attach, anything else goes
// in as @"path", by paste, drop or the Attach button). What differs, like the menus underneath,
// the placeholder and what Send does, comes in as props. Telegram chats have their own composer.

import { useEffect, useRef, useState, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { IconPaperclip, IconPlayerStopFilled, IconX } from "@tabler/icons-react";
import { toast } from "sonner";
import { api, errorText, isTauri } from "@/api";
import { ComposerAttach, ComposerField, ComposerOptions, ComposerSubmit, ComposerTray } from "@/components/composer-tray";
import { openPicture } from "@/components/chats/glance";
import { InputGroupTextarea } from "@/components/ui/input-group";
import { Kbd } from "@/components/ui/kbd";
import { fileParts, sortPaths } from "./attach";
import { FileTile } from "./file-tile";

export function CodeComposer({
  text,
  setText,
  pics,
  setPics,
  files,
  setFiles,
  boxRef,
  label,
  placeholder,
  suggestion,
  onAcceptSuggestion,
  canSend = true,
  busy,
  running,
  onSend,
  onStop,
  options,
}: {
  text: string;
  setText: Dispatch<SetStateAction<string>>;
  /** Pictures waiting to go with the message, as data URLs. */
  pics: string[];
  setPics: Dispatch<SetStateAction<string[]>>;
  /** Other files waiting to go with the message, as paths. The page adds them to the message as @paths when it sends. */
  files: string[];
  setFiles: Dispatch<SetStateAction<string[]>>;
  /** The text box, which the page focuses when something else changes (a folder, a mode). */
  boxRef: RefObject<HTMLTextAreaElement | null>;
  label: string;
  placeholder: string;
  /** The agent's guess at your next message: shown in place of the placeholder, and Tab takes it. */
  suggestion?: string;
  onAcceptSuggestion?: () => void;
  /** False while there's nowhere to send it yet (no folder chosen). */
  canSend?: boolean;
  busy: boolean;
  /** While the agent works and the box is empty, the button stops it instead. */
  running?: boolean;
  /** `now`: Ctrl+Enter. */
  onSend: (now: boolean) => void;
  onStop?: () => void;
  /** The buttons after Attach: folder, model, mode. */
  options: ReactNode;
}) {
  const picker = useRef<HTMLInputElement>(null);
  // Files being dragged over the window: how many (0 when none).
  const [dragging, setDragging] = useState(0);

  // Typing anywhere on the page goes into the box, as on Home; "/" just jumps there. Skipped while
  // you're typing somewhere else, a dialog or menu is open, or the page is hidden behind another.
  // It listens first (capture) so a plain letter types rather than firing an app shortcut.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key.length !== 1 || e.key === " ") return;
      const t = e.target as HTMLElement | null;
      if (t?.closest?.("input, textarea, select, [contenteditable=''], [contenteditable='true'], [role=menu], [role=listbox]")) return;
      // A number picks an option while a question has the keys; anything else still types.
      if (/^[1-9]$/.test(e.key) && t?.closest?.('[data-slot="question-dock"]')) return;
      if (document.querySelector("[role=dialog], [role=alertdialog], [role=menu], [role=listbox]")) return;
      const el = boxRef.current;
      if (!el || el.disabled || !el.offsetParent) return;
      if (e.key === "/") e.preventDefault();
      el.focus();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [boxRef]);

  /** Files read in the browser, from a paste or the picker outside the app. */
  const addImages = (files: File[]) => {
    for (const f of files.filter((f) => f.type.startsWith("image/"))) {
      const r = new FileReader();
      r.onload = () => setPics((list) => (list.includes(String(r.result)) ? list : [...list, String(r.result)]));
      r.onerror = () => toast.error(`Couldn't read ${f.name}`);
      r.readAsDataURL(f);
    }
  };
  /** Files as paths, which is how the app hands over dropped and picked ones. */
  const addPaths = async (paths: string[]) => {
    const { pics: got, refs } = await sortPaths(paths);
    if (got.length) setPics((list) => [...list, ...got.filter((s) => !list.includes(s))]);
    if (refs.length) setFiles((list) => [...list, ...refs.filter((p) => !list.includes(p))]);
    boxRef.current?.focus();
  };
  // Dropped files reach the webview as paths, not File objects. A ref keeps the listener current.
  const add = useRef(addPaths);
  add.current = addPaths;
  useEffect(() => {
    if (!isTauri) return;
    let stop: (() => void) | undefined;
    let active = true;
    void import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent(({ payload }) => {
          if (payload.type === "enter") return setDragging(payload.paths.length || 1);
          if (payload.type === "over") return setDragging((n) => n || 1);
          setDragging(0);
          if (payload.type !== "drop" || !boxRef.current?.offsetParent || document.querySelector("[role=dialog], [role=alertdialog]")) return;
          void add.current(payload.paths);
        }),
      )
      .then((unlisten) => (active ? (stop = unlisten) : unlisten()), () => {});
    return () => {
      active = false;
      stop?.();
    };
  }, [boxRef]);

  // Pictures and files on the clipboard are attached; text still pastes as text. Pictures alone are
  // read here; any other file (a video copied in Explorer, say) is attached by its path, read in
  // Rust, so it goes from where it is however big it is.
  const paste = (e: { clipboardData: DataTransfer | null; preventDefault: () => void }) => {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (!files.length || e.clipboardData?.types.includes("text/plain")) return;
    if (files.every((f) => f.type.startsWith("image/"))) {
      e.preventDefault();
      addImages(files);
    } else if (isTauri) {
      e.preventDefault();
      api.telegram.pastedFiles(files).then(addPaths, (err) => toast.error(errorText(err)));
    }
  };

  // Files pasted while the box isn't focused attach too (as long as you're not pasting into some
  // other field, a dialog is closed and this page is the one showing). In the box itself, onPaste does it.
  const pasteAnywhere = useRef(paste);
  pasteAnywhere.current = paste;
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest?.("input, textarea, select, [contenteditable=''], [contenteditable='true']")) return;
      if (document.querySelector("[role=dialog], [role=alertdialog]")) return;
      const el = boxRef.current;
      if (!el || el.disabled || !el.offsetParent) return;
      pasteAnywhere.current(e);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [boxRef]);

  const attached = pics.length + files.length;
  // The page the composer is in, which the drop zone covers (not the sidebar beside it).
  const pane = boxRef.current?.closest<HTMLElement>("[data-slot=sidebar-inset]") ?? null;
  const ready = (!!text.trim() || attached > 0) && canSend;
  const removeButton = (onClick: () => void, what: string) => (
    <button
      type="button"
      onClick={onClick}
      className="absolute top-1.5 right-1.5 flex size-7 items-center justify-center rounded-md corner-smooth border bg-background text-muted-foreground opacity-0 shadow-xs outline-hidden transition-opacity group-hover/pic:opacity-100 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-ring"
    >
      <IconX className="size-4" />
      <span className="sr-only">Remove {what}</span>
    </button>
  );
  return (
    <>
    {/* Files dragged in: the page (not the sidebar) becomes a drop zone (as the task page's Done and Delete zones, but frosted, in the accent colour). */}
    {pane && createPortal(<AnimatePresence>{dragging > 0 && boxRef.current?.offsetParent && <FileDropZone key="drop" count={dragging} />}</AnimatePresence>, pane)}
    <ComposerTray
      frosted
      // Outside the app the browser's own drag events carry the files.
      onDragOver={(e) => {
        if (isTauri || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(1);
      }}
      onDragLeave={(e) => {
        if (!isTauri && !e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(0);
      }}
      onDrop={(e) => {
        if (isTauri) return;
        setDragging(0);
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        addImages(Array.from(e.dataTransfer.files));
      }}
    >
      <ComposerField>
        {/* Attachments: 128px rounded squares, 8px in from the field's 14px corners. As in the Claude app the
            row grows open for the first one and closes after the last; a tile shrinks away and the others slide
            into its place. Each tile carries its own 8px gap, so nothing jumps when one is gone. */}
        <AnimatePresence initial={false}>
          {attached > 0 && (
            <motion.div
              key="row"
              className="order-first w-full overflow-hidden"
              initial={{ height: 0 }}
              animate={{ height: "auto" }}
              exit={{ height: 0 }}
              transition={attachMotion}
            >
              <div className="flex flex-wrap gap-y-2 p-2 pb-0">
                <AnimatePresence initial>
                  {pics.map((src, i) => (
                    <Tile key={src}>
                      <div className="group/pic relative size-32">
                        <button type="button" className="block size-full cursor-zoom-in rounded-xl outline-hidden focus-visible:ring-1 focus-visible:ring-ring" onClick={(e) => openPicture(e.currentTarget.querySelector("img")!)}>
                          {/* The whole picture, not cropped: it fits inside the square. */}
                          <img src={src} alt="Attached picture" className="size-full rounded-xl corner-smooth border border-foreground/15 bg-muted object-contain dark:bg-background" />
                        </button>
                        {removeButton(() => setPics((list) => list.filter((_, j) => j !== i)), "picture")}
                      </div>
                    </Tile>
                  ))}
                  {files.map((path) => (
                    <Tile key={path}>
                      <FileTile path={path} className="group/pic size-32 rounded-xl border-foreground/15">
                        {removeButton(() => setFiles((list) => list.filter((p) => p !== path)), fileParts(path).name)}
                      </FileTile>
                    </Tile>
                  ))}
                </AnimatePresence>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        <InputGroupTextarea
          ref={boxRef}
          onPaste={paste}
          // The caret glides as fast as in a Telegram chat's box (src/lib/caret-glide.ts).
          data-fast-caret-glide=""
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Tab" && suggestion && !e.shiftKey) {
              e.preventDefault();
              onAcceptSuggestion?.();
              return;
            }
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              onSend(e.ctrlKey || e.metaKey);
            }
          }}
          rows={1}
          placeholder={suggestion ? "" : placeholder}
          aria-label={label}
          // The chat box's type and padding.
          className="no-scrollbar max-h-50 min-h-[calc(1.4em+16px)] pt-3 pr-4 pb-1 pl-[18px] text-title leading-[1.4] md:text-title"
        />
        {/* The suggestion as the placeholder, laid over the empty box in its type and padding, with Tab as a key chip (as the command bar's shortcuts) after it. */}
        {suggestion && (
          <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 flex pt-3 pr-4 pl-[18px] text-title leading-[1.4] text-muted-foreground">
            <span className="min-w-0 truncate">{suggestion}</span>
            {/* Centred on the text's line: a flex row as tall as it. Outline only, no fill. */}
            <span className="flex h-[1.4em] shrink-0 -translate-y-px items-center pl-1.5">
              <Kbd className="h-6 min-w-6 bg-transparent px-1.5 text-sm">Tab</Kbd>
            </span>
          </div>
        )}
        {running && !text.trim() && !attached ? (
          <ComposerSubmit ready label="Stop" icon={<IconPlayerStopFilled />} onClick={() => onStop?.()} />
        ) : (
          <ComposerSubmit ready={ready} busy={busy} label="Send" onClick={() => onSend(false)} />
        )}
      </ComposerField>
      <ComposerOptions>
        <input
          ref={picker}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          multiple
          hidden
          onChange={(e) => {
            addImages(Array.from(e.target.files ?? []));
            e.target.value = "";
            boxRef.current?.focus();
          }}
        />
        {/* Beside a wide side panel there's no room for its label. */}
        <ComposerAttach className="@max-[440px]/chat:[&>span]:sr-only" onClick={() => (isTauri ? void api.pickAttachments().then(addPaths) : picker.current?.click())} />
        {options}
      </ComposerOptions>
    </ComposerTray>
    </>
  );
}


/**
 * Over the page while files are dragged in: the task page's drop zone (a dashed line inside
 * a frosted pane, a label in the middle), in the accent colour. Letting go anywhere attaches them.
 */
function FileDropZone({ count }: { count: number }) {
  return (
    <motion.div
      data-kind="files"
      className="drop-zone menu-glass pointer-events-none absolute inset-0 z-50"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18, ease: "easeOut" }}
    >
      <div className="drop-zone-line">
        <span className="flex items-center gap-2">
          <IconPaperclip className="size-5" />
          <span className="drop-zone-label">{count > 1 ? `Attach ${count} files` : "Drop to attach"}</span>
        </span>
      </div>
    </motion.div>
  );
}

/** How the attachment row and its tiles open and close: quick, easing out. */
const attachMotion = { duration: 0.14, ease: [0.2, 0, 0, 1] as const };

const fadeOut = { duration: 0.15, ease: "easeOut" as const };

/**
 * One attachment's slot: grows from nothing to 128px wide (plus its 8px gap) as it fades in, and
 * shrinks back out when removed, so the tiles after it slide up to close the space.
 */
function Tile({ children }: { children: ReactNode }) {
  return (
    <motion.div
      className="shrink-0 overflow-x-clip pr-2"
      initial={{ width: 0, opacity: 0, scale: 0.85 }}
      animate={{ width: 136, opacity: 1, scale: 1 }}
      // Removing: the tile fades and blurs out where it is, then the space closes and the others slide over.
      exit={{ opacity: 0, filter: "blur(4px)", width: 0, transition: { opacity: fadeOut, filter: fadeOut, width: { ...attachMotion, delay: fadeOut.duration } } }}
      transition={attachMotion}
    >
      {children}
    </motion.div>
  );
}
