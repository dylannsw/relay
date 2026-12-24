// Split tabs: two tabs shown side by side, or one above the other. The two are always neighbours in the tab list, the
// left or top page's first, so the list's order is the one place that says which is where.

import type { BrowserTabInfo } from "@/api";

export type Side = "left" | "right" | "top" | "bottom";
export const OPPOSITE = { left: "right", right: "left", top: "bottom", bottom: "top" } as const satisfies Record<Side, Side>;
/** `stacked`: one above the other. */
export interface Split { readonly tabs: readonly [first: number, second: number]; readonly stacked: boolean }

const isFirst = (side: Side) => side === "left" || side === "top";
/** Where `id`'s page is in its split. */
export function sideOf(split: Split, id: number): Side {
  const first = split.tabs[0] === id;
  return split.stacked ? (first ? "top" : "bottom") : first ? "left" : "right";
}

export const splitOf = (splits: readonly Split[], id: number | null): Split | undefined =>
  id === null ? undefined : splits.find((s) => s.tabs.includes(id));

/** The splits that still stand with the tabs in this order: one whose tabs were parted or closed is over, and one whose tabs changed places has its pages changed over. The same array if nothing did. */
export function settleSplits(tabs: readonly BrowserTabInfo[], splits: readonly Split[]): readonly Split[] {
  const at = (id: number) => tabs.findIndex((t) => t.id === id);
  const next = splits.flatMap((s): Split[] => {
    const [first, second] = [at(s.tabs[0]), at(s.tabs[1])];
    if (first < 0 || second < 0 || Math.abs(first - second) !== 1) return [];
    return [first < second ? s : { ...s, tabs: [s.tabs[1], s.tabs[0]] }];
  });
  return next.length === splits.length && next.every((s, i) => s === splits[i]) ? splits : next;
}

/** Puts `id` beside `other`, on its `side`. Either one leaves the split it was in. */
export function joinTabs(tabs: readonly BrowserTabInfo[], splits: readonly Split[], id: number, other: number, side: Side) {
  const tab = tabs.find((t) => t.id === id);
  const next = tabs.filter((t) => t.id !== id);
  const at = next.findIndex((t) => t.id === other);
  if (!tab || at < 0) return null;
  next.splice(isFirst(side) ? at : at + 1, 0, tab);
  const split: Split = { tabs: isFirst(side) ? [id, other] : [other, id], stacked: side === "top" || side === "bottom" };
  return { tabs: next, splits: [...splits.filter((s) => !s.tabs.includes(id) && !s.tabs.includes(other)), split] };
}

/**
 * The tab that stays where it is when `id` is put on `side` of what's on screen: the page there, or the one on the
 * other side of a split. `id` already in that split changes places with the page beside it. Undefined when `id` is
 * the only page on screen: there's nothing to put it beside.
 */
export function besideOnSide(shown: readonly number[], id: number, side: Side): number | undefined {
  if (shown.includes(id)) return shown.find((t) => t !== id);
  return isFirst(side) ? shown.at(-1) : shown[0];
}

/** The tab to split `id` with, and its side: the next one below, or else above. One already split with another is passed over. */
export function splitPartner(tabs: readonly BrowserTabInfo[], splits: readonly Split[], id: number): { id: number; side: Side } | undefined {
  const at = tabs.findIndex((t) => t.id === id);
  const free = (t: BrowserTabInfo) => !splitOf(splits, t.id);
  const below = tabs.slice(at + 1).find(free);
  const other = below ?? tabs.slice(0, at).filter(free).at(-1);
  return other && { id: other.id, side: below ? "right" : "left" };
}

/** Where a tab opened from `id` goes in the list: right after it, and not between the two of a split. */
export function afterTab(tabs: readonly BrowserTabInfo[], splits: readonly Split[], id: number): number {
  const at = tabs.findIndex((t) => t.id === id);
  if (at < 0) return tabs.length;
  return splitOf(splits, id)?.tabs[0] === id ? at + 2 : at + 1;
}

/** `before` for a tab moved in the list, kept from landing between two others that are split. */
export function clearOfSplits(tabs: readonly BrowserTabInfo[], splits: readonly Split[], id: number, before: number | null): number | null {
  const split = splitOf(splits, before);
  if (!split || split.tabs[1] !== before || split.tabs[0] === id) return before;
  const rest = tabs.filter((t) => t.id !== id);
  return rest[rest.findIndex((t) => t.id === before) + 1]?.id ?? null;
}
