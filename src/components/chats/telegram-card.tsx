import { useState } from "react";
import { IconArrowRight, IconBrandTelegram, IconLogout } from "@tabler/icons-react";
import { toast } from "sonner";
import { api, errorText } from "@/api";
import { appIconSrc } from "@/app-icon";
import { useAppearance } from "@/appearance";
import { PictureCard, PictureCardFrame } from "@/components/picture-card";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { GradientButton } from "@/components/ui/gradient-button";
import { setStatus, useTelegram } from "@/telegram/store";
import macDark from "../../assets/telegram/mac-dark.webp";
import macLight from "../../assets/telegram/mac-light.webp";

/** An old computer saying hello, in the same dots as the lake. */
const COMPUTER = { dark: macDark, light: macLight };

/** Telegram's logo on its blue, at the size of an app icon. */
export function TelegramMark() {
  return (
    <span aria-hidden className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-[#2aabee] text-white">
      <IconBrandTelegram className="size-6" />
    </span>
  );
}

/** Settings > Chats: the Telegram account. Signing in has steps of its own, on the Chats page (`onConnect`). */
export function TelegramCard({ onConnect }: { onConnect: () => void }) {
  const { status } = useTelegram();
  const relayIcon = appIconSrc(useAppearance().appIcon);
  const [busy, setBusy] = useState(false);
  if (!status) return <PictureCardFrame picture={COMPUTER} />;

  const run = async (step: () => ReturnType<typeof api.telegram.signOut>) => {
    setBusy(true);
    try {
      setStatus(await step());
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (status.stage === "ready") {
    const { me } = status;
    const handle = me && (me.username ? `@${me.username}` : me.phone);
    return (
      <PictureCard
        picture={COMPUTER}
        icons={<TelegramMark />}
        title={me ? `Signed in as ${me.name}` : "Signed in to Telegram"}
        text={`${handle ? `Telegram is connected as ${handle}.` : "Telegram is connected."} Signing out keeps your chats in Telegram.`}
        action={<SignOut busy={busy} onSignOut={() => void run(() => api.telegram.signOut())} />}
      />
    );
  }
  const offline = status.stage === "offline";
  return (
    <PictureCard
      picture={COMPUTER}
      icons={
        <>
          <TelegramMark />
          <IconArrowRight aria-hidden className="size-4 text-muted-foreground" />
          <img src={relayIcon} alt="" draggable={false} className="size-11" />
        </>
      }
      title={offline ? "Relay can't reach Telegram" : "Connect Telegram to Relay"}
      text={
        offline ? "Check your internet connection, then try again. Your chats come back once it connects."
          : "Your Telegram chats and folders will show up on the Chats page, where you sign in."
      }
      action={
        offline
          ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => api.telegram.reconnect())}>{busy ? "Connecting…" : "Try again"}</Button>
          : <GradientButton size="sm" onClick={onConnect}>Connect</GradientButton>
      }
    />
  );
}

function SignOut({ busy, onSignOut }: { busy: boolean; onSignOut: () => void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="outline" size="sm" disabled={busy}>
          <IconLogout />
          Sign Out
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>Sign out of Telegram?</AlertDialogTitle>
          <AlertDialogDescription>
            Relay is removed from your Telegram devices and forgets its copy of your chats. Your chats stay in
            Telegram, and your API ID is kept so signing in again only needs your phone number.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onSignOut}>
            Sign out
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
