import { useRef, type ReactElement } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, isTauri } from "@/api";
import type { MenuRow } from "@/browser/row-menu";
import { iconFor } from "@/components/browser/menu-icons";
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuSub, ContextMenuSubContent,
  ContextMenuSubTrigger, ContextMenuTrigger,
} from "@/components/ui/context-menu";

/** The menu showing, or shown last: what a chosen row is for. */
let shown = { key: 0, run: (_row: number) => {} };
let heard: Promise<unknown> | undefined;

/** Opens the menu at a point in the window. `tab`: the tab it's for, which it goes with. False when the layer can't show it. */
async function showRowMenu(x: number, y: number, rows: MenuRow[], run: (row: number) => void, tab?: number): Promise<boolean> {
  const key = shown.key + 1;
  shown = { key, run };
  const dpr = window.devicePixelRatio;
  try {
    await (heard ??= listen<[number, number]>("browser-row-menu", ({ payload: [from, row] }) => {
      if (from === shown.key) shown.run(row);
    }));
    return await api.browser.rowMenu(key, tab ?? null, Math.round(x * dpr), Math.round(y * dpr), rows);
  } catch { return false; }
}

/**
 * A sidebar row's right-click menu. It opens in the menu layer, above the live page, as a page's own menu does
 * (browser-menu.tsx): a menu in Relay's own HTML would put the page beneath Relay while it's open, and the focus
 * that moves with it closes the menu again. Relay draws it itself only where there's no layer. `rows` is asked as it opens, so
 * they're for the thing as it is then. `tab`: the tab it's for. `onOpenChange` tells of the one Relay draws.
 */
export function RowMenu({ rows, run, tab, onOpenChange, children }: {
  rows: () => MenuRow[];
  run: (row: number) => void;
  tab?: number;
  onOpenChange?: (open: boolean) => void;
  children: ReactElement;
}) {
  /** Set for the one click that Relay draws the menu for itself. */
  const drawn = useRef(false);
  const onMenu = (e: React.MouseEvent<HTMLElement>) => {
    if (!isTauri || drawn.current) return void (drawn.current = false);
    e.preventDefault();
    const target = e.currentTarget;
    const { clientX, clientY } = e;
    void showRowMenu(clientX, clientY, rows(), run, tab).then((shown) => {
      if (shown || !target.isConnected) return;
      drawn.current = true;
      target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX, clientY }));
    });
  };
  return (
    <ContextMenu onOpenChange={onOpenChange}>
      <ContextMenuTrigger asChild onContextMenu={onMenu}>{children}</ContextMenuTrigger>
      <ContextMenuContent><Items rows={rows} run={run} /></ContextMenuContent>
    </ContextMenu>
  );
}

const Items = ({ rows, run }: { rows: () => MenuRow[]; run: (row: number) => void }) => rows().map((r, i, all) => {
  if (r.separator) return <ContextMenuSeparator key={`s${i}`} />;
  const Icon = iconFor(r);
  const inset = (!Icon && all.some(iconFor)) || undefined;
  const { children } = r;
  return children ? (
    <ContextMenuSub key={r.id}>
      <ContextMenuSubTrigger disabled={!r.enabled} inset={inset}>{Icon && <Icon />}{r.label}</ContextMenuSubTrigger>
      <ContextMenuSubContent><Items rows={() => children} run={run} /></ContextMenuSubContent>
    </ContextMenuSub>
  ) : (
    <ContextMenuItem key={r.id} disabled={!r.enabled} inset={inset} onSelect={() => run(r.id)}>{Icon && <Icon />}{r.label}</ContextMenuItem>
  );
});
