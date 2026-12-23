import { createContext, useContext } from "react";
import { IconChevronRight, IconPalette } from "@tabler/icons-react";
import type { AgentItem, AgentToolItem } from "@/agent/types";
import { openLink } from "@/browser/links";
import { Tip } from "@/components/tip";

/**
 * Pages Claude publishes to claude.ai (artifacts), from the Claude app's artifacts server. A
 * publish shows as a card with the page's title and an Open button, as the Claude app shows it.
 */
const PUBLISH_TOOLS = new Set(["publish_files", "publish_version", "edit_version", "create_from_type", "copy_file"]);
const isPublishTool = (name: string) => name.startsWith("mcp__claude-artifacts__") && PUBLISH_TOOLS.has(name.split("__").pop() ?? "");

const URL_RE = /https:\/\/claude\.ai\/(?:code\/)?artifact\/[A-Za-z0-9_-]+/;
const field = (text: string, key: string) => new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(text)?.[1];
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** A successful publish's page: its link, slug and title (when the call or its answer gives one). */
export function artifactOf(it: AgentItem): { url: string; slug: string; title: string } | null {
  if (it.kind !== "tool" || it.isError || !isPublishTool(it.name) || !it.output) return null;
  const url = URL_RE.exec(it.output)?.[0];
  if (!url) return null;
  return { url, slug: str(it.input?.slug) || field(it.output, "slug") || "", title: str(it.input?.title) || field(it.output, "title") || "" };
}

/**
 * Which publishes get a card: in each turn, the last one of each page (a page is made, then
 * filled, then perhaps fixed: one card for it, at its latest). The rest stay plain tool rows.
 * Also each page's title, from whichever call named it.
 */
export function artifactCards(items: AgentItem[]) {
  const ids = new Set<string>();
  const titles = new Map<string, string>();
  let turn = new Map<string, string>();
  const close = () => turn.forEach((id) => ids.add(id));
  for (const it of items) {
    if (it.kind === "user") {
      close();
      turn = new Map();
    }
    const a = artifactOf(it);
    if (!a) continue;
    turn.set(a.url, it.id);
    if (a.title) {
      titles.set(a.url, a.title);
      if (a.slug) titles.set(a.slug, a.title);
    }
  }
  close();
  return { ids, titles };
}

export const ArtifactCards = createContext<ReturnType<typeof artifactCards>>({ ids: new Set(), titles: new Map() });

/** The page Claude published: its title, and Open, which shows it in your browser. */
export function ArtifactCard({ item }: { item: AgentToolItem }) {
  const { titles } = useContext(ArtifactCards);
  const a = artifactOf(item);
  if (!a) return null;
  const title = titles.get(a.url) || titles.get(a.slug) || a.title || "Artifact";
  const open = () => void openLink(a.url);
  return (
    // The menus' frosted glass, with the icon's purple glowing through from behind it. The icon and
    // the chevron sit the same 16px in from each side; the glow is centred on the icon (16px + half its 20px), so the title reads centred between them.
    <Tip label={a.url} align="start">
      <button
        type="button"
        onClick={open}
        data-variant="glass"
        className="menu-glass group/artifact relative flex w-full max-w-[420px] items-center gap-3 overflow-hidden rounded-[12px] px-4 py-[18px] text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <span aria-hidden className="pointer-events-none absolute top-1/2 left-[26px] size-6 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#8b7cf6]/45 blur-sm dark:bg-[#8b7cf6]/40" />
        <IconPalette aria-hidden className="relative size-5 shrink-0 text-[#7a68f0] dark:text-[#a99bff]" />
        <span className="relative min-w-0 flex-1 truncate text-sm font-medium text-foreground">{title}</span>
        <IconChevronRight aria-hidden className="relative size-5 shrink-0 text-muted-foreground transition-transform group-hover/artifact:translate-x-0.5" />
        <span className="sr-only">Open in your browser</span>
      </button>
    </Tip>
  );
}
