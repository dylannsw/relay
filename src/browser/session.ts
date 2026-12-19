export const SESSION_KEY = "relay.browser.session.v1";
export type SessionRow = { url: string; title: string };
export type Session = { version: 1; tabs: SessionRow[]; activeIndex: number };

export function validSessionUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && !!url.hostname && !url.username && !url.password;
  } catch { return false; }
}

export function encodeSession(tabs: { url: string; title: string }[], activeIndex: number): string | null {
  const valid = tabs.flatMap((tab, index) => validSessionUrl(tab.url) ? [{ tab: { url: tab.url, title: typeof tab.title === "string" ? tab.title : "" }, index }] : []);
  if (!valid.length) return null;
  const selected = valid.findIndex(row => row.index === activeIndex);
  return JSON.stringify({ version: 1, tabs: valid.map(row => row.tab), activeIndex: selected < 0 ? 0 : selected });
}

export function decodeSession(raw: string | null): Session | null {
  try {
    const value = JSON.parse(raw ?? "null");
    if (!value || value.version !== 1 || !Array.isArray(value.tabs)) return null;
    const rows = value.tabs.map((tab: unknown) => {
      if (!tab || typeof tab !== "object") return { url: "", title: "" };
      const row = tab as Record<string, unknown>;
      return { url: typeof row.url === "string" ? row.url : "", title: typeof row.title === "string" ? row.title : "" };
    });
    const encoded = encodeSession(rows, Number.isInteger(value.activeIndex) ? value.activeIndex : 0);
    return encoded ? JSON.parse(encoded) as Session : null;
  } catch { return null; }
}

export function clearBrowserSession() {
  try { localStorage.removeItem(SESSION_KEY); } catch { /* storage may be unavailable */ }
}
