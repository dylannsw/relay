import { useLayoutEffect, useRef, useState, type ComponentType } from "react";
import {
  IconArrowLeft,
  IconArrowRight,
  IconBookmark,
  IconClipboard,
  IconCode,
  IconCopy,
  IconCut,
  IconDeviceFloppy,
  IconExternalLink,
  IconLink,
  IconMoodSmile,
  IconPhoto,
  IconPrinter,
  IconQrcode,
  IconRefresh,
  IconSelectAll,
  IconShare,
  IconTool,
  IconArrowBackUp,
  IconArrowForwardUp,
} from "@tabler/icons-react";
import type { BrowserMenuItem } from "@/api";
import { saveImage } from "@/browser/bookmark";
import { closeMenu, moveMenu, useBrowserSelect } from "@/browser/store";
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

/** Relay's icon for each of WebView2's own rows. */
const ICONS: Record<string, ComponentType> = {
  back: IconArrowLeft,
  forward: IconArrowRight,
  reload: IconRefresh,
  saveAs: IconDeviceFloppy,
  print: IconPrinter,
  createQrCode: IconQrcode,
  share: IconShare,
  inspectElement: IconCode,
  moreTools: IconTool,
  emoji: IconMoodSmile,
  undo: IconArrowBackUp,
  redo: IconArrowForwardUp,
  cut: IconCut,
  copy: IconCopy,
  paste: IconClipboard,
  pasteAndMatchStyle: IconClipboard,
  selectAll: IconSelectAll,
  openLinkInNewWindow: IconExternalLink,
  copyLinkLocation: IconLink,
  saveLinkAs: IconDeviceFloppy,
  copyImage: IconCopy,
  copyImageLocation: IconLink,
  saveImageAs: IconDeviceFloppy,
  openImageInNewWindow: IconPhoto,
};

/** WebView2's wording where Relay's differs: tabs, not windows. */
const LABELS: Record<string, string> = {
  openLinkInNewWindow: "Open Link in New Tab",
  openImageInNewWindow: "Open Image in New Tab",
};

/** Title Case, as Relay's menus are, with small words lowercase. */
const SMALL = new Set(["a", "an", "and", "as", "at", "by", "for", "in", "of", "on", "or", "the", "to", "with"]);
const titleCase = (label: string) =>
  label.replace(/\S+/g, (w, at: number) => (at > 0 && SMALL.has(w.toLowerCase()) ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1)));

/** WebView2 spells arrow keys out ("Alt+Left arrow"); Relay shows the arrow. */
const shortKeys = (keys: string) =>
  keys.replace(/(Left|Right|Up|Down) arrow/g, (_, d: string) => ({ Left: "←", Right: "→", Up: "↑", Down: "↓" })[d] ?? d);

/**
 * A right-click outside the menu, on the page's area, moves the menu there (as in Chrome) rather than
 * only closing it. Only reached once the page is beneath Relay: before, the page itself takes the click.
 */
type OutsideEvent = CustomEvent<{ originalEvent: PointerEvent }>;
function rightClickMoves(event: OutsideEvent) {
  const click = event.detail.originalEvent;
  if (click.button !== 2) return;
  const area = document.querySelector(PAGE_AREA)?.getBoundingClientRect();
  if (!area || click.clientX < area.left || click.clientX >= area.right || click.clientY < area.top || click.clientY >= area.bottom) return;
  event.preventDefault();
  const dpr = window.devicePixelRatio;
  moveMenu(Math.round(click.clientX * dpr), Math.round(click.clientY * dpr));
}
const PAGE_AREA = "[data-page-area]";

function Rows({ items, settled }: { items: BrowserMenuItem[]; settled: boolean }) {
  // No separator first, last, or twice in a row.
  const rows = items.filter((it, i, all) => it.kind !== "separator" || (i > 0 && i < all.length - 1 && all[i - 1].kind !== "separator"));
  return rows.map((it, i) => {
    const label = LABELS[it.name] ?? titleCase(it.label);
    const Icon = ICONS[it.name];
    if (it.kind === "separator") return <ContextMenuSeparator key={`s${i}`} />;
    if (it.kind === "submenu") {
      return (
        <ContextMenuSub key={it.id}>
          <ContextMenuSubTrigger inset={!Icon || undefined} disabled={!it.enabled}>{Icon && <Icon />}{label}</ContextMenuSubTrigger>
          <ContextMenuSubContent data-page-menu="" data-settled={settled || undefined} onPointerDownOutside={rightClickMoves}>
            <Rows items={it.children} settled={settled} />
          </ContextMenuSubContent>
        </ContextMenuSub>
      );
    }
    if (it.kind === "check" || it.kind === "radio") {
      return (
        <ContextMenuCheckboxItem key={it.id} checked={it.checked} disabled={!it.enabled} onSelect={() => closeMenu(it.id)}>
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
 * A page's right-click menu in Relay's own style. WebView2 hands its menu over (browser.rs); this draws
 * it at the pointer's tip, opening to its bottom right, and answers with the row chosen.
 *
 * It first shows over the live page, through a hole cut in the page in its shape (BrowserPage), so it
 * has no entrance or exit animation: the hole is the menu's full shape from its first frame. It stays
 * drawn after closing (`forceMount`) until the page is whole again, so the hole never shows empty.
 * `data-settled`: the page has gone beneath Relay, its still in its place, and the menu's shadow can show.
 */
export function BrowserMenu() {
  const menu = useBrowserSelect((s) => s.menu);
  const settled = useBrowserSelect((s) => s.beneath);
  const [opened, setOpened] = useState<number | null>(null);
  const trigger = useRef<HTMLDivElement>(null);
  // Opens Relay's context menu at the click, as a right-click on the page's area would.
  useLayoutEffect(() => {
    if (!menu || !trigger.current) return;
    const dpr = window.devicePixelRatio;
    trigger.current.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: menu.x / dpr, clientY: menu.y / dpr }));
  }, [menu?.request]);
  if (!menu) return null;
  const save = menu.saveImage;
  return (
    <ContextMenu
      key={menu.request}
      onOpenChange={(open) => (open ? setOpened(menu.request) : closeMenu(null))}
    >
      <ContextMenuTrigger asChild>
        <div ref={trigger} data-page-area="" className="absolute inset-0" />
      </ContextMenuTrigger>
      <ContextMenuContent
        forceMount={opened === menu.request || undefined}
        data-page-menu=""
        data-settled={settled || undefined}
        onPointerDownOutside={rightClickMoves}
      >
        {save && (
          <>
            <ContextMenuItem onSelect={() => { closeMenu(null); saveImage(save); }}>
              <IconBookmark />
              Save Image to Bookmarks
            </ContextMenuItem>
            <ContextMenuSeparator />
          </>
        )}
        <Rows items={menu.items} settled={settled} />
      </ContextMenuContent>
    </ContextMenu>
  );
}
