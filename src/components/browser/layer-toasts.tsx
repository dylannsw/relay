// The browser's own messages (Unloaded 3 tabs...) while a page is on screen: Relay's toasts are beneath
// the page then, so they show here, in the menu layer above it (browser_toast). The layer shows only the
// toasts' boxes and their shadows' reach, with the frost under the boxes (browser_toast_frames), and stays click-through elsewhere.

import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { toast } from "sonner";
import { Toaster } from "@/components/ui/sonner";
import { frameOf, SHADOW_REACH } from "@/browser/layer-frame";

export function LayerToasts() {
  useEffect(() => {
    const off = listen<{ message: string; kind: "message" | "error" }>("relay-toast", ({ payload }) =>
      void (payload.kind === "error" ? toast.error(payload.message) : toast(payload.message)));
    // Follows the toasts frame by frame while any is up (they slide in, stack and fade), one update at a time.
    let frame = 0, last = "[]", busy = false;
    const track = () => {
      frame = 0;
      const toasts = [...document.querySelectorAll("[data-sonner-toast]")];
      const frames = toasts.map((t) => frameOf(t, SHADOW_REACH)).filter((f) => f.width > 0 && f.height > 0);
      const key = JSON.stringify(frames);
      if (key !== last && !busy) {
        last = key;
        busy = true;
        void invoke("browser_toast_frames", { frames }).catch(() => { last = ""; }).finally(() => { busy = false; });
      }
      if (toasts.length || last !== "[]") frame = requestAnimationFrame(track);
    };
    const observer = new MutationObserver(() => { if (!frame) frame = requestAnimationFrame(track); });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      void off.then((fn) => fn());
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  return <Toaster />;
}
