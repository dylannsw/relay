import { IconArrowLeft, IconArrowRight, IconRefresh, IconX } from "@tabler/icons-react";
import { IconSwap } from "@/components/icon-swap";
import { Button } from "@/components/ui/button";
import { stripButton } from "@/components/title-bar";
import { StripTip } from "@/components/strip-tip";
import { command, usePageInFront, useTab } from "@/browser/store";

/**
 * Back, forward and reload (stop while loading), beside the sidebar button in the window strip.
 * Shown only while a page is in front; the address is the bar in the middle of the strip.
 * `tab`: for that page, one of a split, rather than the one in front.
 */
export function BrowserNav({ tab }: { tab?: number }) {
  const front = usePageInFront(tab === undefined);
  const own = useTab(tab);
  const page = own ?? front;
  if (!page) return null;
  return (
    <div className="flex items-center gap-1.5">
      <StripTip label="Back">
        <Button variant="ghost" size="icon-sm" tabIndex={-1} data-strip-button="" className={stripButton()} aria-label="Back" disabled={!page.canGoBack} onClick={() => command("back", page.id)}>
          <IconArrowLeft className="size-4.5" stroke={2.25} />
        </Button>
      </StripTip>
      <StripTip label="Forward">
        <Button variant="ghost" size="icon-sm" tabIndex={-1} data-strip-button="" className={stripButton()} aria-label="Forward" disabled={!page.canGoForward} onClick={() => command("forward", page.id)}>
          <IconArrowRight className="size-4.5" stroke={2.25} />
        </Button>
      </StripTip>
      <StripTip label={page.loading ? "Stop" : "Reload"} keys={page.loading ? undefined : "ctrl+r"}>
        <Button variant="ghost" size="icon-sm" tabIndex={-1} data-strip-button="" className={stripButton()} aria-label={page.loading ? "Stop" : "Reload"} onClick={() => command(page.loading ? "stop" : "reload", page.id)}>
          <IconSwap>{page.loading ? <IconX className="size-4.5" stroke={2.25} /> : <IconRefresh className="size-4.5" stroke={2.25} />}</IconSwap>
        </Button>
      </StripTip>
    </div>
  );
}
