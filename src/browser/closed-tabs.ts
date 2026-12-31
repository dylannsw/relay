// The tabs closed last, for opening them again (store.ts's reopenTab). Kept on this device, so they outlive a restart;
// clearing history or browser data forgets them.

import { siteHost } from "./address";
import { validSessionUrl } from "./session";

const KEY = "relay.browser.closed.v1";
/** How many are kept. */
export const CLOSED_LIMIT = 25;
/** `index`: where it was in the sidebar. `at`: when it was closed. */
export type ClosedTab = { url: string; title: string; index: number; at: number };

/** Oldest first. (Read each time: it's short, and only closing and reopening ask.) */
function read(): ClosedTab[] {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(rows)) return [];
    return rows.filter((r): r is ClosedTab => !!r && validSessionUrl(r.url) && typeof r.title === "string" &&
      Number.isInteger(r.index) && r.index >= 0 && Number.isFinite(r.at));
  } catch { return []; }
}

function write(rows: ClosedTab[]) {
  try {
    if (rows.length) localStorage.setItem(KEY, JSON.stringify(rows));
    else localStorage.removeItem(KEY);
  } catch { /* Storage failure must not interrupt browsing. */ }
}

export function keepClosed(tab: { url: string; title: string }, index: number, at = Date.now()) {
  if (validSessionUrl(tab.url)) write([...read(), { url: tab.url, title: tab.title, index, at }].slice(-CLOSED_LIMIT));
}

/** The one closed last, which is then no longer kept. */
export function takeClosed(): ClosedTab | undefined {
  const rows = read();
  const last = rows.pop();
  if (last) write(rows);
  return last;
}

export const hasClosed = () => read().length > 0;

/** Forgets those on a site (siteHost). */
export const forgetClosedSite = (site: string) => write(read().filter((r) => siteHost(r.url) !== site));

/** Forgets those closed from `since` (milliseconds since 1970) on; null forgets them all. */
export const forgetClosed = (since: number | null) => write(since === null ? [] : read().filter((r) => r.at < since));
