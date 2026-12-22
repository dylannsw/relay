import { IconWorld } from "@tabler/icons-react";
import { useSyncExternalStore } from "react";
import type { BrowserTabInfo } from "@/api";
import { faviconSources } from "@/browser/favicon";

const density = () => window.devicePixelRatio || 1;
const densityListeners = new Set<() => void>();
let densityQuery: MediaQueryList | undefined;
const changeDensity = () => {
  densityQuery?.removeEventListener("change", changeDensity);
  densityQuery = window.matchMedia(`(resolution: ${density()}dppx)`);
  densityQuery.addEventListener("change", changeDensity);
  densityListeners.forEach(notify => notify());
};
const subscribeDensity = (notify: () => void) => {
  densityListeners.add(notify);
  if (!densityQuery) {
    densityQuery = window.matchMedia(`(resolution: ${density()}dppx)`);
    densityQuery.addEventListener("change", changeDensity);
  }
  return () => {
    densityListeners.delete(notify);
    if (!densityListeners.size) {
      densityQuery?.removeEventListener("change", changeDensity);
      densityQuery = undefined;
    }
  };
};

/** Same favicon treatment for the sidebar and address pill. */
export function BrowserFavicon({ page }: { page?: Pick<BrowserTabInfo, "favicon" | "faviconVariants"> | null }) {
  const dpr = useSyncExternalStore(subscribeDensity, density, () => 1);
  const sources = faviconSources(page, dpr);
  return sources
    ? <img {...sources} alt="" draggable={false} className="size-4 shrink-0 rounded-[2px] object-contain" />
    : <IconWorld className="size-4 shrink-0" />;
}
