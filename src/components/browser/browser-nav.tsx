import { IconArrowLeft, IconArrowRight, IconBookmark, IconPin, IconRefresh, IconX } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { stripButton } from "@/components/title-bar";
import { command, keepLoaded, usePageInFront } from "@/browser/store";
import { bookmarkPage } from "@/browser/bookmark";

/**
 * Back, forward, reload (stop while loading) and bookmark, beside the sidebar button in the window strip.
 * Shown only while a page is in front; the address is the bar in the middle of the strip.
 */
export function BrowserNav({ className }: { className?: string }) {
  const page = usePageInFront();
  if (!page) return null;
  return (
    <div className={cn("flex items-center gap-1.5", className)}>
      <Button variant="ghost" size="icon-sm" tabIndex={-1} data-strip-button="" className={stripButton()} aria-label="Back" disabled={!page.canGoBack} onClick={() => command("back")}>
        <IconArrowLeft className="size-4.5" stroke={2.25} />
      </Button>
      <Button variant="ghost" size="icon-sm" tabIndex={-1} data-strip-button="" className={stripButton()} aria-label="Forward" disabled={!page.canGoForward} onClick={() => command("forward")}>
        <IconArrowRight className="size-4.5" stroke={2.25} />
      </Button>
      <Button variant="ghost" size="icon-sm" tabIndex={-1} data-strip-button="" className={stripButton()} aria-label={page.loading ? "Stop" : "Reload"} onClick={() => command(page.loading ? "stop" : "reload")}>
        {page.loading ? <IconX className="size-4.5" stroke={2.25} /> : <IconRefresh className="size-4.5" stroke={2.25} />}
      </Button>
      <Button variant="ghost" size="icon-sm" tabIndex={-1} data-strip-button="" className={stripButton()} aria-label="Bookmark this page (Ctrl+D)" title="Bookmark this page (Ctrl+D)" onClick={bookmarkPage}>
        <IconBookmark className="size-4.5" stroke={2.25} />
      </Button>
      <Button variant="ghost" size="icon-sm" data-strip-button="" className={stripButton()} aria-label="Keep tab loaded" aria-pressed={!!page.keepLoaded}
        disabled={page.failed} title={page.keepLoaded ? "Allow tab to sleep and unload" : "Keep tab loaded"}
        onClick={() => keepLoaded(page.id, !page.keepLoaded)}>
        <IconPin className="size-4.5" fill={page.keepLoaded ? "currentColor" : "none"} />
      </Button>
    </div>
  );
}
