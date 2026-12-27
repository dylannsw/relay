import { IconWorld } from "@tabler/icons-react";
import type { ReactNode } from "react";
import type { BrowserTabInfo } from "@/api";
import { faviconSources } from "@/browser/favicon";
import { IconSwap } from "@/components/icon-swap";
import { useDensity } from "@/lib/density";

/** Same favicon treatment for the sidebar and media card. `fallback` stands in where there's no icon. */
export function BrowserFavicon({ page, fallback = <IconWorld className="size-4 shrink-0" /> }: { page?: Pick<BrowserTabInfo, "favicon" | "faviconVariants"> | null; fallback?: ReactNode }) {
  const sources = faviconSources(page, useDensity());
  return (
    <IconSwap>
      {sources ? <img {...sources} alt="" draggable={false} className="size-4 shrink-0 rounded-[2px] object-contain" /> : fallback}
    </IconSwap>
  );
}
