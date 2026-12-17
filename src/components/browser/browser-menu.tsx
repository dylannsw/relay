import { useLayoutEffect, useRef, type ComponentType } from "react";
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
import { closeMenu, useBrowserSelect } from "@/browser/store";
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

function Rows({ items }: { items: BrowserMenuItem[] }) {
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
          <ContextMenuSubContent><Rows items={it.children} /></ContextMenuSubContent>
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
 * it where the page was right-clicked, over a still of the page, and answers with the row chosen.
 */
export function BrowserMenu() {
  const menu = useBrowserSelect((s) => s.menu);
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
    <ContextMenu key={menu.request} onOpenChange={(open) => !open && closeMenu(null)}>
      <ContextMenuTrigger asChild>
        <div ref={trigger} className="absolute inset-0" />
      </ContextMenuTrigger>
      <ContextMenuContent>
        {save && (
          <>
            <ContextMenuItem onSelect={() => { closeMenu(null); saveImage(save); }}>
              <IconBookmark />
              Save Image to Bookmarks
            </ContextMenuItem>
            <ContextMenuSeparator />
          </>
        )}
        <Rows items={menu.items} />
      </ContextMenuContent>
    </ContextMenu>
  );
}
