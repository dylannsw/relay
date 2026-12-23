import { IconArrowLeft, IconArrowRight, IconBookmark, IconRefresh, IconX } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { stripButton } from "@/components/title-bar";
import { command, usePageInFront } from "@/browser/store";
import { bookmarkPage } from "@/browser/bookmark";

/**
 * Back, forward, reload (stop while loading) and bookmark, beside the sidebar button in the window strip.
 * Their tooltips are the system's: Relay's own would open beneath the page.
 * Shown only while a page is in front; the address is the bar in the middle of the strip.
 */
export function BrowserNav({ className }: { className?: string }) {
  const page = usePageInFront();
  if (!page) return null;
  return (
    <div className={cn("flex items-center gap-1.5", className)}>
      <Button variant="ghost" size="icon-sm" tabIndex={-1} data-strip-button="" className={stripButton()} aria-label="Back" title="Back" disabled={!page.canGoBack} onClick={() => command("back")}>
        <IconArrowLeft className="size-4.5" stroke={2.25} />
      </Button>
      <Button variant="ghost" size="icon-sm" tabIndex={-1} data-strip-button="" className={stripButton()} aria-label="Forward" title="Forward" disabled={!page.canGoForward} onClick={() => command("forward")}>
        <IconArrowRight className="size-4.5" stroke={2.25} />
      </Button>
      <Button variant="ghost" size="icon-sm" tabIndex={-1} data-strip-button="" className={stripButton()} aria-label={page.loading ? "Stop" : "Reload"} title={page.loading ? "Stop" : "Reload (Ctrl+R)"} onClick={() => command(page.loading ? "stop" : "reload")}>
        {page.loading ? <IconX className="size-4.5" stroke={2.25} /> : <IconRefresh className="size-4.5" stroke={2.25} />}
      </Button>
      <Button variant="ghost" size="icon-sm" tabIndex={-1} data-strip-button="" className={stripButton()} aria-label="Bookmark this page (Ctrl+D)" title="Bookmark this page (Ctrl+D)" onClick={bookmarkPage}>
        <IconBookmark className="size-4.5" stroke={2.25} />
      </Button>
    </div>
  );
}
