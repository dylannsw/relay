// The command bar also handles private links. Only ordinary text and explicit searches
// may go to a search engine. A rejected address must never fall through to search.
export function toUrl(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  const search = (q: string) => "https://www.google.com/search?q=" + encodeURIComponent(q);
  if (text.startsWith("? ")) return search(text.slice(2).trim());
  const explicit = /^https?:\/\//i.test(text);
  const head = text.split(/[/?#]/, 1)[0];
  const local = /^(localhost|127(?:\.\d+){3}|\[::1\])(:\d+)?$/i.test(head);
  const port = /:\d+$/.test(head);
  const host = head.replace(/:\d+$/, "");
  const address = local || port || host.includes(".") || host.startsWith("[");
  if (!explicit) {
    if (/^[a-z][a-z\d+.-]*:/i.test(text) && !port) return null;
    if (text.startsWith("//") || text.includes("\\") || head.includes("@")) return null;
    if (/\s/.test(head) || !address) {
      if (!/\s/.test(head) && /[/?#]/.test(text)) return null;
      return search(text);
    }
  }
  try {
    const url = new URL(explicit ? text : (local ? "http://" : "https://") + text);
    if (!url.hostname || url.username || url.password || !/^https?:$/.test(url.protocol)) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function pageLabel(url: string, title: string): { host: string; title: string; insecure: boolean } {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "blob:" && parsed.origin !== "null") return pageLabel(parsed.origin, title);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return { host: parsed.host, insecure: parsed.protocol === "http:", title: title !== url ? title : "" };
    }
  } catch { /* Controller still starting. */ }
  return { host: url === "about:blank" ? "about:blank" : "Loading page", insecure: false, title: "" };
}

/**
 * Where a typed address really goes, if the typing doesn't show it: letters that only look like a site's
 * ("аpple.com" with a Cyrillic а is xn--pple-43d.com). Null when it goes where it says.
 */
export function unlikeTyped(typed: string, url: string): string | null {
  const host = URL.parse(url)?.hostname;
  return !host || typed.toLowerCase().includes(host) ? null : host;
}

/** An address as the bar lists it: no scheme, `www.` or closing slash. */
/** The site an address is on, as people know it: its host without `www.`. */
export const siteHost = (url: string) => (URL.parse(url)?.hostname ?? url).replace(/^www\./, "");

export const siteLabel = (url: string) => url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
