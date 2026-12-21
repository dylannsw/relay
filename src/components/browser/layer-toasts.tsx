// The browser's own messages (Unloaded 3 tabs...) while a page is on screen: Relay's toasts are beneath
// the page then, so they show here, in the layer above it ("toast"). Sonner's toasts are layer surfaces as they
// are (src/browser/layer.ts): the layer follows them as they slide in, stack and fade, and stays click-through
// elsewhere. A new download's icon flies here too while a page is on screen ("fly"), for the same reason.

import { useEffect } from "react";
import { toast } from "sonner";
import { Toaster } from "@/components/ui/sonner";
import { onShow } from "@/browser/layer";
import { flyIcon } from "@/downloads/fly";

export function LayerToasts() {
  useEffect(() => {
    const offToast = onShow<{ message: string; kind: "message" | "error" }>("toast", ({ message, kind }) =>
      void (kind === "error" ? toast.error(message) : toast(message)));
    const offFly = onShow<{ start: { x: number; y: number }; end: { x: number; y: number } }>("fly", ({ start, end }) => flyIcon(start, end));
    return () => {
      offToast();
      offFly();
    };
  }, []);
  return <Toaster />;
}
