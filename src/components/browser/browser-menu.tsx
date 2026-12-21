// A browser tab's right-click menu, drawn in Relay's style in the menu layer: a transparent window of
// its own above the page (src-tauri/src/menu_layer.rs, its page menu.html). The page beneath stays live
// the whole time; the menu's frost is the compositor's blur of what's on screen now, drawn by the layer's
// window beneath this page, cut to each menu's box (`frameOf`, layer-frame.ts). The layer covers only the
// menus and their shadows' reach, so each draws its own rim, corners and shadow as in Relay's window.
// Windows routes every other click to the page or Relay.

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentType } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  IconAdjustmentsHorizontal,
  IconArrowBackUp,
  IconArrowForwardUp,
  IconArrowLeft,
  IconArrowRight,
  IconBook,
  IconBookmark,
  IconClipboard,
  IconCode,
  IconCopy,
  IconCut,
  IconDeviceFloppy,
  IconExternalLink,
  IconHighlight,
  IconHighlightOff,
  IconLanguage,
  IconLink,
  IconMail,
  IconMoodSmile,
  IconPhoto,
  IconPhotoDown,
  IconPictureInPicture,
  IconPlayerPause,
  IconPlayerPlay,
  IconPrinter,
  IconQrcode,
  IconRefresh,
  IconRepeat,
  IconRotate,
  IconRotateClockwise,
  IconScreenshot,
  IconSearch,
  IconSelectAll,
  IconShare,
  IconTextDirectionLtr,
  IconTextSpellcheck,
  IconTool,
  IconVolume,
  IconVolumeOff,
  IconX,
  IconZoomIn,
  IconZzz,
} from "@tabler/icons-react";
import type { BrowserMenu, BrowserMenuItem } from "@/api";
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { frameOf, motionOf, physicalReach } from "@/browser/layer-frame";

/**
 * Relay's icon for each of WebView2's own rows, by the row's name: its English label in lower camel case
 * (WebView2 lists no full set; Edge's media and text rows come and go). Keys are the name lowercased with
 * only letters and digits, so a row is also found by its label (`iconFor`).
 */
const ICONS: Record<string, ComponentType> = {
  // Page
  back: IconArrowLeft,
  forward: IconArrowRight,
  reload: IconRefresh,
  saveas: IconDeviceFloppy,
  print: IconPrinter,
  createqrcode: IconQrcode,
  createqrcodeforthispage: IconQrcode,
  share: IconShare,
  webcapture: IconScreenshot,
  inspect: IconCode,
  inspectelement: IconCode,
  moretools: IconTool,
  // Text
  emoji: IconMoodSmile,
  emojiandgifs: IconMoodSmile,
  undo: IconArrowBackUp,
  redo: IconArrowForwardUp,
  cut: IconCut,
  copy: IconCopy,
  paste: IconClipboard,
  pasteandmatchstyle: IconClipboard,
  pasteasplaintext: IconClipboard,
  selectall: IconSelectAll,
  copylinktohighlight: IconHighlight,
  removehighlight: IconHighlightOff,
  spelling: IconTextSpellcheck,
  spellcheck: IconTextSpellcheck,
  spellingandgrammar: IconTextSpellcheck,
  addtodictionary: IconBook,
  languagesettings: IconLanguage,
  writingdirection: IconTextDirectionLtr,
  translate: IconLanguage,
  translateselection: IconLanguage,
  readaloud: IconVolume,
  readaloudselection: IconVolume,
  // Links
  openlinkinnewwindow: IconExternalLink,
  openlinkinnewtab: IconExternalLink,
  copylinklocation: IconLink,
  copylinkaddress: IconLink,
  copylink: IconLink,
  copylinktext: IconCopy,
  copyemailaddress: IconMail,
  savelinkas: IconDeviceFloppy,
  // Pictures
  copyimage: IconCopy,
  copyimagelocation: IconLink,
  copyimagelink: IconLink,
  saveimageas: IconDeviceFloppy,
  openimageinnewwindow: IconPhoto,
  openimageinnewtab: IconPhoto,
  magnifyimage: IconZoomIn,
  rotateclockwise: IconRotateClockwise,
  rotatecounterclockwise: IconRotate,
  // Video and sound
  play: IconPlayerPlay,
  pause: IconPlayerPause,
  mute: IconVolumeOff,
  unmute: IconVolume,
  loop: IconRepeat,
  showallcontrols: IconAdjustmentsHorizontal,
  showcontrols: IconAdjustmentsHorizontal,
  pictureinpicture: IconPictureInPicture,
  savevideoas: IconDeviceFloppy,
  saveaudioas: IconDeviceFloppy,
  savemediaas: IconDeviceFloppy,
  savevideoframeas: IconPhotoDown,
  copyvideoframe: IconCopy,
  copyvideoaddress: IconLink,
  copyaudioaddress: IconLink,
  copyvideolocation: IconLink,
  copyaudiolocation: IconLink,
  copymedialocation: IconLink,
  openvideoinnewtab: IconExternalLink,
  openaudioinnewtab: IconExternalLink,
  openvideoinnewwindow: IconExternalLink,
  openaudioinnewwindow: IconExternalLink,
  // A sidebar tab's own rows
  unload: IconZzz,
  duplicate: IconCopy,
  closetab: IconX,
};

const iconKey = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

/** A row's icon: by its name, else by its label (rows WebView2 names generically), else by what it does. */
function iconFor(it: BrowserMenuItem): ComponentType | undefined {
  const label = iconKey(it.label);
  return (
    ICONS[iconKey(it.name)] ??
    ICONS[label] ??
    (label.startsWith("search") ? IconSearch : undefined) ??
    (it.name === "spellCheck" ? IconTextSpellcheck : undefined)
  );
}

/** WebView2's wording where Relay's differs: tabs, not windows. */
const LABELS: Record<string, string> = {
  openLinkInNewWindow: "Open Link in New Tab",
  openImageInNewWindow: "Open Image in New Tab",
};

/**
 * Title Case, as Relay's menus are, with small words lowercase ("Save Video as", also before Edge's "…"),
 * and without the "…" Edge puts on some rows that open a dialog and not on others.
 */
const SMALL = new Set(["a", "an", "and", "as", "at", "by", "for", "in", "of", "on", "or", "the", "to", "with"]);
const titleCase = (label: string) =>
  label
    .replace(/\s*(\.\.\.|…)\s*$/, "")
    .replace(/\S+/g, (w, at: number) => (at > 0 && SMALL.has(w.toLowerCase()) ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1)));

/** WebView2 spells arrow keys out ("Alt+Left arrow"); Relay shows the arrow. */
const shortKeys = (keys: string) =>
  keys.replace(/(Left|Right|Up|Down) arrow/g, (_, d: string) => ({ Left: "←", Right: "→", Up: "↑", Down: "↓" })[d] ?? d);

const PAGE_MENU = "[data-page-menu]";

// ---- The menu showing, if any ----

let menu: BrowserMenu | null = null;
const listeners = new Set<() => void>();
const set = (next: BrowserMenu | null) => {
  menu = next;
  listeners.forEach((l) => l());
};
const useMenu = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => menu,
  );

/** The menu being answered: still drawn while it plays its exit, then until the layer has emptied, so nothing shows half gone. */
let closing: number | null = null;
let started = false;
let latestRequest = 0;

/** Takes the menus Rust sends (`browser-menu`) and tells it the layer is listening. */
async function start() {
  if (started) return;
  started = true;
  await listen<BrowserMenu>("browser-menu", (e) => {
    if (e.payload.request <= latestRequest) return;
    latestRequest = e.payload.request;
    closing = null;
    set(e.payload);
  });
  await listen<[number, BrowserMenu["saveImage"]]>("browser-menu-image", ({ payload: [request, saveImage] }) => {
    if (menu?.request === request && closing !== request) set({ ...menu, saveImage });
  });
  await invoke("browser_menu_layer_ready");
}

/**
 * Answers the menu: the row chosen, or null when it closed. The layer starts the frost's exit in the compositor,
 * and as that has begun the menu plays its own (so the two keep time); the answer is acted on then. Rust empties
 * the layer once the exit is over, and only then does the menu go from the page, so it never shows without its
 * frost nor the frost without it. A menu that opened meanwhile (a right-click on the page during the exit) is
 * left alone.
 */
function closeMenu(command: number | null, save = false, restore = false) {
  const request = menu?.request;
  if (request === undefined || closing === request) return;
  closing = request;
  const menus = placedMenus();
  const frames = menus.map((m) => ({ ...menuFrame(m), motion: motionOf(m as HTMLElement, true) }));
  void invoke("browser_menu_frost", { request, frames, shadow: physicalReach() })
    .catch(() => {})
    .then(() => {
      menus.forEach((m) => m.setAttribute("data-closing", ""));
      return invoke("browser_menu_choose", { request, command, save, restore, linger: true }).catch(() => {});
    })
    .then(() => Promise.race([
      Promise.all(placedMenus().flatMap((m) => m.getAnimations()).map((a) => a.finished.catch(() => {}))),
      new Promise((done) => setTimeout(done, 300)),
    ]))
    .then(() => (menu?.request === request ? invoke("browser_menu_dismiss", { request }).catch(() => {}) : undefined))
    .finally(() => {
      if (menu?.request === request) set(null);
    });
}

/** Every menu showing (the menu and any open submenu) once Radix has placed it. */
const placedMenus = () => [...document.querySelectorAll(PAGE_MENU)].filter((m) => m.hasAttribute("data-side"));

/** One menu's box as the layer is told of it: its popper wrapper, which the entrance and exit animations don't move. */
const menuFrame = (m: Element) => frameOf(m.closest("[data-radix-popper-content-wrapper]") ?? m);

function Rows({ items }: { items: BrowserMenuItem[] }) {
  // No separator first, last, or twice in a row.
  const rows = items.filter((it, i, all) => it.kind !== "separator" || (i > 0 && i < all.length - 1 && all[i - 1].kind !== "separator"));
  return rows.map((it, i) => {
    const label = LABELS[it.name] ?? titleCase(it.label);
    const Icon = iconFor(it);
    if (it.kind === "separator") return <ContextMenuSeparator key={`s${i}`} />;
    if (it.kind === "submenu") {
      return (
        <ContextMenuSub key={it.id}>
          <ContextMenuSubTrigger inset={!Icon || undefined} disabled={!it.enabled}>{Icon && <Icon />}{label}</ContextMenuSubTrigger>
          <ContextMenuSubContent data-page-menu="" data-page-sub="">
            <Rows items={it.children} />
          </ContextMenuSubContent>
        </ContextMenuSub>
      );
    }
    if (it.kind === "check" || it.kind === "radio") {
      return (
        <ContextMenuCheckboxItem key={it.id} inset={!Icon || undefined} checked={it.checked} disabled={!it.enabled} onSelect={() => closeMenu(it.id)}>
          {Icon && <Icon />}
          {label}
        </ContextMenuCheckboxItem>
      );
    }
    return (
      <ContextMenuItem key={it.id} inset={!Icon || undefined} disabled={!it.enabled} onSelect={() => closeMenu(it.id)}>
        {Icon && <Icon />}
        {label}
        {it.shortcut && <ContextMenuShortcut>{shortKeys(it.shortcut)}</ContextMenuShortcut>}
      </ContextMenuItem>
    );
  });
}

/**
 * The layer's page: the menu, opened at the pointer's tip to its bottom right. Once it has drawn, Rust
 * brings the layer to the front with the frost under it (`browser_menu_reveal`); as submenus open and
 * close the frost and the area the layer covers follow (`browser_menu_frost`). A click away from the layer
 * (the page, Relay) makes it lose the keyboard, which closes the menu
 * and returns to the page on Escape.
 */
export function PageMenu() {
  const open = useMenu();
  const [opened, setOpened] = useState<number | null>(null);
  const trigger = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void start();
    // (After a moment: focus passing between the layer's window and its webview can blur it briefly. Only
    // the menu that was showing: a right-click on the page blurs the layer too, and opens the next one.)
    let timer = 0;
    const away = () => {
      clearTimeout(timer);
      const request = menu?.request;
      timer = window.setTimeout(() => !document.hasFocus() && menu?.request === request && closing !== request && closeMenu(null), 100);
    };
    window.addEventListener("blur", away);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("blur", away);
    };
  }, []);

  // Opens Relay's context menu at the click, as a right-click there would.
  useLayoutEffect(() => {
    if (!open || !trigger.current) return;
    const dpr = window.devicePixelRatio;
    trigger.current.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: open.x / dpr, clientY: open.y / dpr }));
  }, [open?.request]);

  // Shown once drawn (a frame after Radix has placed it); then the frost and the area covered follow
  // the menus (one update in flight at a time, the next the latest state). A menu's entrance is held at its
  // start until the layer has it (`data-covered`), and its frost's entrance is played by the compositor from
  // the same moment. A submenu shows once the layer covers it, so none is ever cut off.
  useEffect(() => {
    if (!open) return;
    const request = open.request;
    let revealed = false;
    let busy = false;
    let last = "";
    let frame = 0;
    const send = () => {
      frame = 0;
      const menus = placedMenus();
      if (!menus.length || closing === request) return;
      const rests = menus.map(menuFrame);
      const key = JSON.stringify(rests);
      const covered = () => menus.forEach((m) => m.setAttribute("data-covered", ""));
      if (key === last) covered();
      else if (!busy) {
        last = key;
        busy = true;
        const done = () => {
          busy = false;
          covered();
          changed();
        };
        // A menu not yet covered is coming in: its frost comes in with it.
        const frames = rests.map((f, i) => (menus[i].hasAttribute("data-covered") ? f : { ...f, motion: motionOf(menus[i] as HTMLElement) }));
        const command = revealed ? "browser_menu_frost" : "browser_menu_reveal";
        revealed = true;
        void invoke(command, { request, frames, shadow: physicalReach() }).then(done, done);
      }
    };
    const changed = () => {
      if (!frame) frame = requestAnimationFrame(send);
    };
    const observer = new MutationObserver(changed);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "data-state", "data-side", "data-closing"] });
    changed();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [open?.request]);

  if (!open) return null;
  const save = open.saveImage;
  return (
    <ContextMenu key={open.request} onOpenChange={(isOpen) => (isOpen ? setOpened(open.request) : closeMenu(null))}>
      <ContextMenuTrigger asChild onContextMenu={(e) => e.isTrusted && e.preventDefault()}>
        <div ref={trigger} className="fixed inset-0" />
      </ContextMenuTrigger>
      <ContextMenuContent forceMount={opened === open.request || undefined} data-page-menu="" onEscapeKeyDown={() => closeMenu(null, false, !open.sidebar)}>
        {!open.sidebar && (
          <>
            <ContextMenuItem disabled={!save} onSelect={() => closeMenu(null, true)}>
              <IconBookmark />
              Save Image to Bookmarks
            </ContextMenuItem>
            <ContextMenuSeparator />
          </>
        )}
        <Rows items={open.items} />
      </ContextMenuContent>
    </ContextMenu>
  );
}
