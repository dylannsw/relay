import { IconArrowRight } from "@tabler/icons-react";
import { toast } from "sonner";
import { api, errorText } from "@/api";
import { appIconSrc } from "@/app-icon";
import { useAppearance } from "@/appearance";
import { PictureCard, PictureCardFrame } from "@/components/picture-card";
import { Button } from "@/components/ui/button";
import { GradientButton } from "@/components/ui/gradient-button";
import type { DefaultBrowser } from "@/types";

/** Settings > Browser: the browser links from other apps open in, and the switch to Relay. */
export function DefaultBrowserCard({ browser }: { browser: DefaultBrowser | undefined }) {
  const relayIcon = appIconSrc(useAppearance().appIcon);
  if (!browser) return <PictureCardFrame />;
  const { status, current } = browser;
  const isDefault = status === "relay";
  const openSettings = () => void api.openDefaultBrowserSettings().catch((e) => toast.error(errorText(e)));
  return (
    <PictureCard
      icons={
        <>
          {!isDefault && current?.icon && (
            <>
              <img src={current.icon} alt="" draggable={false} className="size-11" />
              <IconArrowRight aria-hidden className="size-4 text-muted-foreground" />
            </>
          )}
          <img src={relayIcon} alt="" draggable={false} className="size-11" />
        </>
      }
      title={isDefault ? "Relay is your default browser" : current ? `Switch from ${current.name} to Relay` : "Make Relay your default browser"}
      text={
        isDefault ? "Links from your other apps open here. You can change this in Windows Settings."
          : status === "unregistered" ? "Windows doesn't list Relay as a browser yet. Installing the latest version adds it."
          : "Links from your other apps will open here. You confirm it in Windows Settings."
      }
      action={
        isDefault
          ? <Button size="sm" variant="outline" onClick={openSettings}>Change</Button>
          : <GradientButton size="sm" disabled={status === "unregistered"} onClick={openSettings}>Set as default</GradientButton>
      }
    />
  );
}
