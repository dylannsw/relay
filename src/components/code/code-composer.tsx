// The one writing box for Code, used by an open session and by the new-session page: the tray,
// field and send button, with everything that happens to files (pictures attach, anything else goes
// in as @"path", by paste, drop or the Attach button). What differs, like the menus underneath,
// the placeholder and what Send does, comes in as props. Telegram chats have their own composer.

import { useEffect, useRef, useState, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from "react";
import { IconPlayerStopFilled, IconX } from "@tabler/icons-react";
import { toast } from "sonner";
import { api, isTauri } from "@/api";
import { ComposerAttach, ComposerField, ComposerOptions, ComposerSubmit, ComposerTray } from "@/components/composer-tray";
import { openPicture } from "@/components/chats/glance";
import { InputGroupTextarea } from "@/components/ui/input-group";
import { Kbd } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import { sortPaths, withRefs } from "./attach";

export function CodeComposer({
  text,
  setText,
  pics,
  setPics,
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
  const [dragging, setDragging] = useState(false);

  // Typing anywhere on the page goes into the box, as on Home; "/" just jumps there. Skipped while
  // you're typing somewhere else, a dialog or menu is open, or the page is hidden behind another.
  // It listens first (capture) so a plain letter types rather than firing an app shortcut.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key.length !== 1 || e.key === " ") return;
      const t = e.target as HTMLElement | null;
      if (t?.closest?.("input, textarea, select, [contenteditable=''], [contenteditable='true'], [role=menu], [role=listbox]")) return;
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
    if (refs.length) setText((t) => withRefs(t, refs));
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
          if (payload.type === "enter" || payload.type === "over") return setDragging(true);
          setDragging(false);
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

  // Pictures on the clipboard are attached; text still pastes as text.
  const paste = (e: React.ClipboardEvent) => {
    const files = Array.from(e.clipboardData.files);
    if (!files.some((f) => f.type.startsWith("image/")) || e.clipboardData.types.includes("text/plain")) return;
    e.preventDefault();
    addImages(files);
  };

  const ready = (!!text.trim() || pics.length > 0) && canSend;
  return (
    <ComposerTray
      // Outside the app the browser's own drag events carry the files.
      onDragOver={(e) => {
        if (isTauri || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!isTauri && !e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (isTauri) return;
        setDragging(false);
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        addImages(Array.from(e.dataTransfer.files));
      }}
      className={cn(dragging && "ring-2 ring-primary/50")}
    >
      <ComposerField>
        {pics.length > 0 && (
          // Every picture the same height, as wide as its shape; 8px in from the field's 14px corners, so 6px.
          <div className="order-first flex w-full flex-wrap gap-2 p-2 pb-0">
            {pics.map((src, i) => (
              <div key={src.slice(-64) + i} className="group/pic relative h-16">
                <button type="button" className="block h-full cursor-zoom-in rounded-md outline-hidden focus-visible:ring-1 focus-visible:ring-ring" onClick={(e) => openPicture(e.currentTarget.querySelector("img")!)}>
                  <img src={src} alt="Attached picture" className="h-full w-auto rounded-md corner-smooth border object-cover" />
                </button>
                <button
                  type="button"
                  onClick={() => setPics((list) => list.filter((_, j) => j !== i))}
                  className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full border bg-background text-muted-foreground shadow-xs outline-hidden hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <IconX className="size-3" />
                  <span className="sr-only">Remove picture</span>
                </button>
              </div>
            ))}
          </div>
        )}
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
            <span className="flex h-[1.4em] shrink-0 items-center pl-2.5">
              <Kbd className="h-6 min-w-6 bg-transparent px-1.5 text-sm">Tab</Kbd>
            </span>
          </div>
        )}
        {running && !text.trim() && !pics.length ? (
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
        <ComposerAttach onClick={() => (isTauri ? void api.pickAttachments().then(addPaths) : picker.current?.click())} />
        {options}
      </ComposerOptions>
    </ComposerTray>
  );
}

