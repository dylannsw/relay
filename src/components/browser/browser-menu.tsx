// A browser tab's right-click menu, drawn in Relay's style in the menu layer: a transparent window of
// its own above the page (src-tauri/src/menu_layer.rs, its page menu.html). The page beneath stays live
// the whole time; the menu's frost is the compositor's blur of what's on screen now, drawn by the layer's
// window beneath this page, cut to each menu's box (`frameOf`). The layer covers only the menus and their
// shadows (`areaOf`): everywhere else, clicks reach the page and Relay themselves, as beside a browser's own
// menu, so a right-click on the page opens the page's menu from the real click, at the real pointer.

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentType } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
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
  IconZoomIn,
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

/** The menu being answered: still drawn until the layer has emptied, so nothing shows half gone. */
let closing: number | null = null;
let started = false;

/** Takes the menus Rust sends (`browser-menu`) and tells it the layer is listening. */
async function start() {
  if (started) return;
  started = true;
  await listen<BrowserMenu>("browser-menu", (e) => {
    closing = null;
    outside = null;
    set(e.payload);
  });
  await invoke("browser_menu_layer_ready");
}

/**
 * Answers the menu: the row chosen, or null when it closed. Rust empties the layer and hides the frost
 * before the call returns; only then does the menu go from the page, so it never shows without its frost.
 */
function closeMenu(command: number | null) {
  const open = menu;
  if (!open || closing === open.request) return;
  closing = open.request;
  void finish(open, command);
}

async function finish(open: BrowserMenu, command: number | null) {
  await invoke("browser_menu_choose", { request: open.request, command }).catch(() => {});
  if (menu === open) set(null);
}

/**
 * A press in the layer outside its menus (on a shadow: the layer covers nothing else), passed on once it's
 * let go (`passOn`). A press on another of the menus (the menu, outside its open submenu) is Radix's.
 */
let outside: { request: number; x: number; y: number; button: number } | null = null;

function pressOutside(press: PointerEvent) {
  const open = menu;
  if (!open || closing === open.request || (press.target instanceof Element && press.target.closest(PAGE_MENU))) return;
  // Radix never sees it: it would close the menu itself, and the click would go nowhere.
  press.preventDefault();
  press.stopPropagation();
  const dpr = window.devicePixelRatio;
  outside = { request: open.request, x: Math.round(press.clientX * dpr), y: Math.round(press.clientY * dpr), button: press.button };
}

/**
 * The press outside the menus was let go: the menu closes and the click goes on to the window beneath (a
 * right-click on the page there opens the page's menu for it), as Chrome passes on a click outside its menus.
 * The layer took the whole click, so it's passed on whole.
 */
async function passOn() {
  const click = outside;
  outside = null;
  if (!click || menu?.request !== click.request || closing === click.request) return;
  closing = click.request;
  await invoke("browser_menu_repost", click).catch(() => {});
  if (menu?.request === click.request) set(null);
}

/**
 * How far a menu's shadow reaches past its box, in CSS pixels: --menu-shadow's 32px blur, 12px down (a 1px
 * ring as well in dark). The layer covers the box and this much round it, so the shadow is never cut off.
 */
const SHADOW = { top: 22, side: 34, bottom: 46 };

/** A menu's box and its shadow, in physical pixels of the layer: what the layer covers for it. */
function areaOf(el: Element) {
  const r = el.getBoundingClientRect();
  const dpr = window.devicePixelRatio;
  const [left, top] = [Math.floor((r.left - SHADOW.side) * dpr), Math.floor((r.top - SHADOW.top) * dpr)];
  const [right, bottom] = [Math.ceil((r.right + SHADOW.side) * dpr), Math.ceil((r.bottom + SHADOW.bottom) * dpr)];
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * A menu's box in physical pixels of the layer (which is Relay's client area), and the radius of the round
 * corner its frost is cut to. The menus' corners are superellipses (corner-shape), fuller than a circle: a
 * round corner that meets the drawn one on the diagonal stays inside it everywhere but a sliver under the
 * rim, so the frost never shows past the menu and leaves no clear wedge in its corners.
 */
function frameOf(el: Element) {
  const r = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  const radius = Math.min(parseFloat(style.borderTopLeftRadius) || 0, r.width / 2, r.height / 2);
  // corner-shape: superellipse(k) is |x|^(2^k) + |y|^(2^k) = 1 in the corner's box; round is k = 1. On the
  // diagonal its curve is radius·(1 − 2^(−1/2^k)) in from the corner, a circle's radius·(1 − 1/√2).
  const shape = style.getPropertyValue("corner-top-left-shape");
  const k = shape === "squircle" ? 2 : Number(/superellipse\(([-\d.]+)\)/.exec(shape)?.[1] ?? 1);
  const round = (radius * (1 - 2 ** (-1 / 2 ** k))) / (1 - Math.SQRT1_2);
  const dpr = window.devicePixelRatio;
  return { x: r.left * dpr, y: r.top * dpr, width: r.width * dpr, height: r.height * dpr, radius: round * dpr };
}

/** Every menu showing (the menu and any open submenu) once Radix has placed it. */
const placedMenus = () => [...document.querySelectorAll(PAGE_MENU)].filter((m) => m.hasAttribute("data-side"));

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
 * (the page, Relay) makes it lose the keyboard, which closes the menu; a click on a menu's shadow closes it
 * and is passed on (`passOn`); so does leaving the window (Alt+Tab).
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
    const up = () => void passOn();
    window.addEventListener("blur", away);
    window.addEventListener("pointerdown", pressOutside, true);
    window.addEventListener("pointerup", up, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("blur", away);
      window.removeEventListener("pointerdown", pressOutside, true);
      window.removeEventListener("pointerup", up, true);
    };
  }, []);

  // Opens Relay's context menu at the click, as a right-click there would.
  useLayoutEffect(() => {
    if (!open || !trigger.current) return;
    const dpr = window.devicePixelRatio;
    trigger.current.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: open.x / dpr, clientY: open.y / dpr }));
  }, [open?.request]);

  // Shown once drawn (two frames after Radix has placed it); then the frost and the area covered follow
  // the menus. A submenu shows once the layer covers it (`data-covered`), so none is ever cut off.
  useEffect(() => {
    if (!open) return;
    const request = open.request;
    let revealed = false;
    let last = "";
    let frame = 0;
    const send = () => {
      const menus = placedMenus();
      if (!menus.length || closing === request) return;
      const frames = menus.map(frameOf);
      const region = menus.map(areaOf);
      const key = JSON.stringify(frames);
      const covered = () => menus.forEach((m) => m.setAttribute("data-covered", ""));
      if (key === last) return covered();
      last = key;
      if (!revealed) {
        revealed = true;
        void invoke("browser_menu_reveal", { request, frames, region }).then(covered, covered);
      } else {
        void invoke("browser_menu_frost", { frames, region }).then(covered, covered);
      }
    };
    const changed = () => {
      cancelAnimationFrame(frame);
      const wait = (n: number) => (frame = requestAnimationFrame(() => (n > 1 ? wait(n - 1) : send())));
      wait(revealed ? 1 : 2);
    };
    const observer = new MutationObserver(changed);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "data-state", "data-side"] });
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
      {/* Opened only by `browser-menu` (an untrusted event, from the effect above): a real right-click
          on a shadow is passed on (`pressOutside`), and Radix would otherwise move the menu to it. */}
      <ContextMenuTrigger asChild onContextMenu={(e) => e.isTrusted && e.preventDefault()}>
        <div ref={trigger} className="fixed inset-0" />
      </ContextMenuTrigger>
      <ContextMenuContent forceMount={opened === open.request || undefined} data-page-menu="">
        {save && (
          <>
            <ContextMenuItem
              onSelect={() => {
                closeMenu(null);
                void emitTo("main", "browser-save-image", save);
              }}
            >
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
