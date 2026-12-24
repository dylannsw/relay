import { localPng } from "./favicon";

export const SESSION_KEY = "relay.browser.session.v1";
export type SessionRow = { url: string; title: string; favicon?: string };
/** `splits`: the first tab of each split; the one after it is its second. `stacked`: those of them shown one above the other. */
export type Session = { version: 1; tabs: SessionRow[]; activeIndex: number; splits?: number[]; stacked?: number[] };
// Saved favicons are the backend's small local PNGs. Tabs on one site share an entry, and the table
// stops growing well inside localStorage's quota; a tab past it shows the globe until it loads.
const ICON_BUDGET = 1_000_000;

export function validSessionUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && !!url.hostname && !url.username && !url.password;
  } catch { return false; }
}

export function encodeSession(tabs: { url: string; title: string; favicon?: string | null }[], activeIndex: number, splits: number[] = [], stacked: number[] = []): string | null {
  const valid = tabs.flatMap((tab, index) => validSessionUrl(tab.url) ? [{ tab, index }] : []);
  if (!valid.length) return null;
  const selected = valid.findIndex(row => row.index === activeIndex);
  const icons: string[] = [];
  const slots = new Map<string, number>();
  let used = 0;
  const rows = valid.map(({ tab }) => {
    const row: { url: string; title: string; icon?: number } = { url: tab.url, title: typeof tab.title === "string" ? tab.title : "" };
    const src = tab.favicon;
    if (localPng(src)) {
      let slot = slots.get(src);
      if (slot === undefined && used + src.length <= ICON_BUDGET) {
        slot = icons.push(src) - 1;
        slots.set(src, slot);
        used += src.length;
      }
      if (slot !== undefined) row.icon = slot;
    }
    return row;
  });
  return JSON.stringify({ version: 1, tabs: rows, ...(icons.length && { icons }), activeIndex: selected < 0 ? 0 : selected, ...keptSplits(splits, stacked, valid) });
}

/** Each split whose two tabs are both kept, by where its first one now is. */
function keptSplits(splits: unknown[], stacked: unknown[], valid: { index: number }[]): Pick<Session, "splits" | "stacked"> {
  const kept: number[] = [];
  const upright: number[] = [];
  for (const first of splits) {
    const at = valid.findIndex((v) => v.index === first);
    if (at < 0 || valid[at + 1]?.index !== (first as number) + 1 || kept.includes(at) || kept.includes(at - 1) || kept.includes(at + 1)) continue;
    kept.push(at);
    if (stacked.includes(first)) upright.push(at);
  }
  return { ...(kept.length && { splits: kept }), ...(upright.length && { stacked: upright }) };
}

export function decodeSession(raw: string | null): Session | null {
  try {
    const value = JSON.parse(raw ?? "null");
    if (!value || value.version !== 1 || !Array.isArray(value.tabs)) return null;
    const icons: unknown[] = Array.isArray(value.icons) ? value.icons : [];
    const rows = value.tabs.map((tab: unknown) => {
      if (!tab || typeof tab !== "object") return { url: "", title: "" };
      const row = tab as Record<string, unknown>;
      const icon = Number.isInteger(row.icon) ? icons[row.icon as number] : undefined;
      return { url: typeof row.url === "string" ? row.url : "", title: typeof row.title === "string" ? row.title : "",
        ...(typeof icon === "string" && localPng(icon) && { favicon: icon }) };
    });
    const activeIndex = Number.isInteger(value.activeIndex) ? value.activeIndex : 0;
    const valid = rows.flatMap((row: SessionRow, index: number) => validSessionUrl(row.url) ? [{ row, index }] : []);
    if (!valid.length) return null;
    const selected = valid.findIndex((v: { index: number }) => v.index === activeIndex);
    const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
    return { version: 1, tabs: valid.map((v: { row: SessionRow }) => v.row), activeIndex: selected < 0 ? 0 : selected, ...keptSplits(list(value.splits), list(value.stacked), valid) };
  } catch { return null; }
}

export function clearBrowserSession() {
  try { localStorage.removeItem(SESSION_KEY); } catch { /* storage may be unavailable */ }
}
