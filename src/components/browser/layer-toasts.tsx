// Relay's toasts while a page is on screen: its own are beneath the page then, so they show here, in the layer
// above it (src/browser/page-toasts.ts sends them, whole, as "toasts"). Relay's window keeps their timers and
// callbacks: these stay until it takes them away, and tell it what's done to them. Sonner's toasts are layer
// surfaces as they are (src/browser/layer.ts): the layer follows them as they slide in, stack and fade, and stays
// click-through elsewhere. A new download's icon flies here too while a page is on screen ("fly"), for the same
// reason.

import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "sonner";
import { Toaster } from "@/components/ui/sonner";
import { onShow } from "@/browser/layer";
import type { ToastEvent, ToastRow, ToastRows } from "@/browser/page-toasts";
import { flyIcon } from "@/downloads/fly";

const tell = (id: string, action: ToastEvent) => void invoke("browser_toast_event", { id, action }).catch(() => {});

export function LayerToasts() {
  const box = useRef<HTMLDivElement>(null);
  /**
   * The toasts showing, by id: as each was last drawn, and its id here. That one is new each time a toast comes
   * back, or it would be taken for the one before, still on its way out.
   */
  const up = useRef(new Map<string, { as: string; key: number }>());
  const nextKey = useRef(1);

  useEffect(() => {
    let settle = 0;
    const draw = (row: ToastRow) => {
      const as = JSON.stringify(row);
      const was = up.current.get(row.id);
      if (was?.as === as) return;
      const key = was?.key ?? nextKey.current++;
      up.current.set(row.id, { as, key });
      (row.type === "default" ? toast : toast[row.type])(row.title, {
        id: key,
        description: row.description,
        dismissible: row.dismissible,
        duration: Infinity,
        action: row.action ? { label: row.action, onClick: () => tell(row.id, "action") } : undefined,
        // Swiped away here (one Relay's window took away is no longer in the list).
        onDismiss: () => {
          if (up.current.get(row.id)?.key !== key) return;
          up.current.delete(row.id);
          tell(row.id, "dismiss");
        },
      });
    };
    const offToasts = onShow<ToastRows>("toasts", ({ toasts, instant }) => {
      if (instant) {
        // Handed over from Relay's window, or back to it, where they're already in place: no entrance or exit.
        if (!toasts.length) box.current?.querySelectorAll("[data-sonner-toast]").forEach((el) => el.setAttribute("data-layer-gone", ""));
        box.current?.setAttribute("data-instant", "");
        clearTimeout(settle);
        settle = window.setTimeout(() => box.current?.removeAttribute("data-instant"), 150);
      }
      const ids = new Set(toasts.map((t) => t.id));
      for (const [id, { key }] of [...up.current]) {
        if (ids.has(id)) continue;
        up.current.delete(id);
        toast.dismiss(key);
      }
      // Oldest first, so the newest ends up in front.
      [...toasts].reverse().forEach(draw);
    });
    const offFly = onShow<{ start: { x: number; y: number }; end: { x: number; y: number } }>("fly", ({ start, end }) => flyIcon(start, end));
    return () => {
      clearTimeout(settle);
      offToasts();
      offFly();
    };
  }, []);

  return (
    <div ref={box} data-layer-toasts="" onMouseEnter={() => tell("", "enter")} onMouseLeave={() => tell("", "leave")}>
      <Toaster />
    </div>
  );
}
