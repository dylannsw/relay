// The browser's own messages (Unloaded 3 tabs...) while a page is on screen: Relay's toasts are beneath
// the page then, so they show here, in the menu layer above it (browser_toast). The layer shows only the
// toasts' boxes and their shadows' reach, with the frost under the boxes (browser_toast_frames), and stays click-through elsewhere.
// A new download's icon flies here too while a page is on screen (browser_fly), for the same reason.

import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { toast } from "sonner";
import { Toaster } from "@/components/ui/sonner";
import { frameOf, motionOf, SHADOW_REACH, type Reach } from "@/browser/layer-frame";
import { flyIcon } from "@/downloads/fly";

/** Room round a flying download icon: its shadow at 1.8x, and a frame or two of travel. */
const FLY_REACH: Reach = { left: 48, top: 48, right: 48, bottom: 48 };

export function LayerToasts() {
  useEffect(() => {
    const off = listen<{ message: string; kind: "message" | "error" }>("relay-toast", ({ payload }) =>
      void (payload.kind === "error" ? toast.error(payload.message) : toast(payload.message)));
    const offFly = listen<{ start: [number, number]; end: [number, number] }>("relay-fly", ({ payload }) =>
      flyIcon({ x: payload.start[0], y: payload.start[1] }, { x: payload.end[0], y: payload.end[1] }));
    // Follows the toasts (and flying download icons) frame by frame while any is up (they slide in, stack
    // and fade), one update at a time.
    let frame = 0, last = "[]", busy = false;
    const track = () => {
      frame = 0;
      // (The permission card is shown the same way as a toast: its box, with its shadow and frost; its wrapper is
      // the box it ends up in. It animates in and out: the frost's entrance and exit are played by the compositor
      // (motionOf), sent once with its box, and the card's own CSS animation begins when they have: held at its
      // start until `data-covered`, and on the way out asked for with `data-leaving` and begun as `data-closing`.)
      const toasts = [...document.querySelectorAll("[data-sonner-toast]")];
      const cards = [...document.querySelectorAll<HTMLElement>("[data-permission-card]")];
      const flights = [...document.querySelectorAll("[data-download-fly]")];
      const frames = [
        ...toasts.map((t) => frameOf(t, SHADOW_REACH)),
        ...cards.map((c) => {
          const box = frameOf(c.parentElement ?? c, SHADOW_REACH);
          const out = c.hasAttribute("data-leaving");
          return out || !c.hasAttribute("data-covered") ? { ...box, motion: motionOf(c, out) } : box;
        }),
        // A flying icon moves fast and the layer follows a frame or two behind: a wide margin keeps it in
        // view, and no frost, which would trail behind it.
        ...flights.map((f) => ({ ...frameOf(f, FLY_REACH), clear: true })),
      ].filter((f) => f.width > 0 && f.height > 0);
      // (A motion is sent once, with the box: the key has only whether a card is on its way out.)
      const key = JSON.stringify(frames.map((f) => { const { motion, ...box } = f as typeof f & { motion?: { out: boolean } }; return [box, motion?.out ?? false]; }));
      if (key !== last && !busy) {
        last = key;
        busy = true;
        void invoke("browser_toast_frames", { frames }).catch(() => { last = ""; }).finally(() => {
          busy = false;
          cards.forEach((c) => c.setAttribute(c.hasAttribute("data-leaving") ? "data-closing" : "data-covered", ""));
        });
      }
      if (toasts.length || cards.length || flights.length || last !== "[]") frame = requestAnimationFrame(track);
    };
    const observer = new MutationObserver(() => { if (!frame) frame = requestAnimationFrame(track); });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      void off.then((fn) => fn());
      void offFly.then((fn) => fn());
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  return <Toaster />;
}
