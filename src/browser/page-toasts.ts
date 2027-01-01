// Relay's toasts while a page is on screen. The page is a native window above Relay's own, so its toasts would
// be hidden beneath it: the layer above the page draws them instead (components/browser/layer-toasts.tsx).
//
// Relay's window stays the one that has them: `toast()` is called as anywhere, and its Toaster, unseen meanwhile
// (`data-toasts-in-layer`, styles.css), keeps their timers and callbacks. The layer is sent what they show, whole,
// each time it changes, and sends back what's done to them there: its action pressed, swiped away, pointed at.

import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { toast, useSonner, type Action, type ToastT } from "sonner";
import { api, isTauri } from "@/api";
import { hasPage, shownTabs, useBrowserSelect } from "@/browser/store";

/** A toast as the layer draws it. */
export interface ToastRow {
  id: string;
  type: "default" | "success" | "info" | "warning" | "error" | "loading";
  title: string;
  description?: string;
  /** Its button's label. */
  action?: string;
  dismissible: boolean;
}

/** All the toasts, newest first. `instant`: they were already showing in Relay's window, or go on showing there. */
export interface ToastRows {
  toasts: ToastRow[];
  instant: boolean;
}

export type ToastEvent = "action" | "dismiss" | "enter" | "leave";

const TYPES = new Set<string>(["success", "info", "warning", "error", "loading"]);
const text = (value: unknown) => {
  const v = typeof value === "function" ? value() : value;
  return typeof v === "string" || typeof v === "number" ? String(v) : "";
};
const actionOf = (t: ToastT) => (t.action && typeof t.action === "object" && "onClick" in t.action ? (t.action as Action) : undefined);

const rowOf = (t: ToastT): ToastRow => ({
  id: String(t.id),
  type: t.type && TYPES.has(t.type) ? (t.type as ToastRow["type"]) : "default",
  title: text(t.title),
  description: text(t.description) || undefined,
  action: text(actionOf(t)?.label) || undefined,
  dismissible: t.dismissible !== false,
});

const active = () => toast.getToasts().filter((t): t is ToastT => !("dismiss" in t));

// One message at a time, always the latest: two sent together could arrive in either order.
let wanted: ToastT[] | null = null;
let sending = false;
let again = false;
/** The layer has the toasts, so Relay's own are out of sight. */
let inLayer = false;

function setInLayer(on: boolean) {
  inLayer = on;
  document.documentElement.toggleAttribute("data-toasts-in-layer", on);
}

async function send() {
  if (sending) {
    again = true;
    return;
  }
  sending = true;
  do {
    again = false;
    const toasts = wanted;
    if (toasts) {
      const shown = await api.browser.layer.show("toasts", { toasts: toasts.map(rowOf), instant: !inLayer } satisfies ToastRows).catch(() => false);
      // (Not up yet: Relay's own show, and the layer asks for them when it is.)
      setInLayer(shown);
    } else if (inLayer) {
      setInLayer(false);
      await api.browser.layer.show("toasts", { toasts: [], instant: true } satisfies ToastRows).catch(() => false);
    }
  } while (again);
  sending = false;
}

/** The pointer is over the toasts in the layer: Relay's hold their timers, as they do under the pointer. */
function hover(on: boolean) {
  document.querySelector("[data-sonner-toaster]")?.dispatchEvent(new MouseEvent(on ? "mousemove" : "mouseout", { bubbles: true }));
}

function onEvent(id: string, action: ToastEvent) {
  if (action === "enter" || action === "leave") return hover(action === "enter");
  const t = active().find((x) => String(x.id) === id);
  if (!t) return;
  if (action === "action") {
    // As Sonner's own button does: the action can keep its toast by preventing the click.
    const click = new MouseEvent("click", { cancelable: true });
    actionOf(t)?.onClick(click as unknown as Parameters<Action["onClick"]>[0]);
    if (click.defaultPrevented) return;
  }
  toast.dismiss(t.id);
}

/** Keeps the toasts in the layer while the Browser page (`browsing`) has a page on screen, covered or not. */
export function PageToasts({ browsing }: { browsing: boolean }) {
  const over = useBrowserSelect((s) => isTauri && browsing && shownTabs(s).some((id) => hasPage(s.tabs.find((t) => t.id === id))));
  const { toasts } = useSonner();

  useEffect(() => {
    // (Sonner's hook only knows of toasts made since it was mounted; the list has them all.)
    wanted = over ? active().reverse() : null;
    void send();
  }, [over, toasts]);

  useEffect(() => {
    if (!isTauri) return;
    const offs = [
      listen<{ id: string; action: ToastEvent }>("relay-toast-event", ({ payload }) => onEvent(payload.id, payload.action)),
      // The layer is up (or its page loaded again, with nothing in it).
      listen("relay-layer-ready", () => {
        setInLayer(false);
        void send();
      }),
    ];
    return () => offs.forEach((off) => void off.then((fn) => fn()));
  }, []);
  return null;
}
