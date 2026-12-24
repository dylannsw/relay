// The tooltips of the window strip (title-bar.tsx): Relay's own, as far below their button as any other
// (ui/tooltip.tsx). A live page covers what Relay's window draws there, so over one the layer draws them (LayerTip, in
// menu.html; src/browser/layer.ts), the same box in the same place.

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement, type Ref } from "react";
import { createPortal } from "react-dom";
import { Tooltip as TooltipPrimitive } from "radix-ui";
import { api, isTauri } from "@/api";
import { leave, modalShowing, onShow } from "@/browser/layer";
import { ShortcutKbd } from "@/components/shortcut-kbd";
import { Tooltip, TOOLTIP_GAP, tooltipBox } from "@/components/ui/tooltip";
import { bindingOf, useShortcutBindings, type ShortcutId } from "@/shortcuts";

/** `center` and `top`: where it goes, CSS pixels of the window, between `min` and `max`. `edge`: the bottom of its button. */
type TipAt = { id: string; label: string; keys?: string; center: number; min: number; max: number; top: number; edge: number };

function placeOf(el: HTMLElement): Omit<TipAt, "id" | "label" | "keys"> | null {
  const bar = el.closest("[data-window-strip]");
  if (!bar) return null;
  const strip = bar.getBoundingClientRect();
  // It stays within the strip's padding, so the first button's lines up with its left side and the last one's with its right.
  const { paddingLeft, paddingRight } = getComputedStyle(bar);
  const r = el.getBoundingClientRect();
  // (At rest: under the pointer the button grows by up to a pixel, which `edge` allows for.)
  const bottom = r.top + (r.height + el.offsetHeight) / 2;
  return {
    center: r.left + r.width / 2,
    min: strip.left + parseFloat(paddingLeft),
    max: strip.right - parseFloat(paddingRight),
    top: bottom + TOOLTIP_GAP,
    edge: bottom + 1,
  };
}

// One message to the layer at a time, and only the latest: two sent together could arrive in either order.
let latest: TipAt | null = null;
let sent = Promise.resolve(false);
/** The layer was given one, and not yet told to take it away. */
let inLayer = false;

/** Has the layer show `tip` over the page, or none. False when no page is on screen, or the layer isn't up. */
function tellLayer(tip: TipAt | null): Promise<boolean> {
  latest = tip;
  sent = sent.then(async () => {
    if (tip !== latest || (!tip && !inLayer)) return false;
    const shown = await api.browser.layer.show("tooltip", tip, !!tip).catch(() => false);
    inLayer = !!tip && shown;
    return shown;
  });
  return sent;
}

function TipBox({ tip, open = true, layer, box, onGone }: {
  tip: TipAt;
  open?: boolean;
  /** Drawn in the layer, whose frost it comes and goes with. */
  layer?: boolean;
  box?: Ref<HTMLDivElement>;
  /** Its exit is over (in Relay's window). */
  onGone?: () => void;
}) {
  const place = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = place.current!;
    const width = el.offsetWidth;
    const left = Math.max(tip.min, Math.min(tip.center - width / 2, tip.max - width));
    // (On whole screen pixels, or its text blurs.)
    const px = (v: number) => `${Math.round(v * window.devicePixelRatio) / window.devicePixelRatio}px`;
    el.style.left = px(left);
    el.style.top = px(tip.top);
  }, [tip]);
  return (
    <div ref={place} className="pointer-events-none fixed top-0 left-0 z-50 flex w-max">
      <div ref={box} role="tooltip" data-slot="tooltip-content" data-side="bottom" data-state={open ? "open" : "closed"}
        // (The layer takes no clicks above `edge`, where its shadow would reach over the button it's for.)
        {...(layer && { "data-layer": "", "data-layer-motion": "", "data-layer-top": tip.edge })}
        onAnimationEnd={() => { if (!open) onGone?.(); }}
        className={tooltipBox("origin-top whitespace-nowrap")}>
        <span>{tip.label}</span>
        <ShortcutKbd keys={tip.keys} />
      </div>
    </div>
  );
}

/** Relay's tooltip for a button in the window strip. `keys`: a fixed key, such as "alt+d". */
export function StripTip({ label, shortcut, keys, children }: {
  label: string;
  shortcut?: ShortcutId;
  keys?: string;
  children: ReactElement<{ disabled?: boolean }>;
}) {
  useShortcutBindings();
  const id = useId();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  /** The one Relay's window draws, until its exit is over. */
  const [own, setOwn] = useState<TipAt | null>(null);
  const key = shortcut ? bindingOf(shortcut) : keys;
  // (A button that's disabled under the pointer isn't told when it leaves.)
  const shown = open && !children.props.disabled;
  useEffect(() => {
    if (!shown) return;
    const place = placeOf(trigger.current!);
    if (!place) return;
    const tip = { id, label, keys: key || undefined, ...place };
    if (!isTauri) return setOwn(tip);
    let on = true;
    void tellLayer(tip).then((there) => { if (on && !there) setOwn(tip); });
    return () => {
      on = false;
      void tellLayer(null);
    };
  }, [shown, id, label, key]);
  return (
    <>
      <Tooltip open={shown} onOpenChange={setOpen}>
        <TooltipPrimitive.Trigger
          asChild
          ref={trigger}
          // Focus shows it only when it came from the keyboard, not from a menu or dialog closing.
          onFocus={(e) => {
            if (!e.currentTarget.matches(":focus-visible")) e.preventDefault();
          }}
        >
          {children}
        </TooltipPrimitive.Trigger>
      </Tooltip>
      {own && createPortal(<TipBox tip={own} open={shown} onGone={() => setOwn(null)} />, document.body)}
    </>
  );
}

/** Rendered in menu.html, above live pages. */
export function LayerTip() {
  const [shown, setShown] = useState<{ tip: TipAt; key: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    /** What's up and not on its way out. */
    let up: TipAt | null = null;
    // Each showing is a new element, with its own entrance; only one whose words change stays.
    let key = 0;
    return onShow<TipAt | null>("tooltip", (tip) => {
      if (tip) {
        if (modalShowing()) return;
        if (up?.id !== tip.id) key++;
        up = tip;
        return setShown({ tip, key });
      }
      up = null;
      const going = key;
      void leave(box.current).then(() => setShown((s) => (s?.key === going ? null : s)));
    });
  }, []);
  return shown && <TipBox key={shown.key} tip={shown.tip} layer box={box} />;
}
