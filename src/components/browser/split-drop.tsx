// The two cards over the page while a tab is dragged across it (tab-drag.tsx), after the user's Zen theme (its
// zia-split.uc.js): one by each side, growing as the pointer nears it and leaning after it. Dropping the tab there
// splits it with the page.

import type { Ref } from "react";
import { createPortal } from "react-dom";
import { IconLayoutSidebarFilled, IconLayoutSidebarRightFilled } from "@tabler/icons-react";
import type { Side } from "@/browser/split";

/** The part of the page's width, from each side, that is that side's. */
const SHARE = 0.32;
/** The cards' place from the page's sides, their size when picked (styles.css has the others), and how much of the pointer's distance they follow. */
const EDGE = 44;
const WIDTH = 350;
const HEIGHT = 580;
const PULL = { x: 0.55, y: 0.35 };

/** The side the pointer is over: null for the middle, undefined when it isn't over the page. */
export function sideAt(area: DOMRect, x: number, y: number): Side | null | undefined {
  if (x < area.left || x > area.right || y < area.top || y > area.bottom) return undefined;
  const across = (x - area.left) / area.width;
  return across < SHARE ? "left" : across > 1 - SHARE ? "right" : null;
}

const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v));

/** Leans the picked card towards the pointer, within its half of the page. */
export function pullCards(cards: HTMLElement | null, area: DOMRect, side: Side | null, x: number, y: number) {
  for (const card of cards?.querySelectorAll<HTMLElement>("[data-split-card]") ?? []) {
    let pull = [0, 0];
    if (card.dataset.splitCard === side) {
      const width = Math.min(WIDTH, area.width * 0.45);
      const inward = Math.max(0, area.width / 2 - EDGE - width);
      const centre = side === "left" ? area.left + EDGE + width / 2 : area.right - EDGE - width / 2;
      const room = Math.max(0, (area.height - Math.min(HEIGHT, area.height * 0.86)) / 2 - 8);
      const lean = (x - centre) * PULL.x;
      pull = [
        side === "left" ? clamp(lean, 8 - EDGE, inward) : clamp(lean, -inward, EDGE - 8),
        clamp((y - area.top - area.height / 2) * PULL.y, -room, room),
      ];
    }
    card.style.setProperty("--pull-x", `${pull[0].toFixed(1)}px`);
    card.style.setProperty("--pull-y", `${pull[1].toFixed(1)}px`);
  }
}

/** (A layer below the tab in hand, which passes over them.) */
export function SplitCards({ area, side, ref }: { area: DOMRect; side: Side | null; ref: Ref<HTMLDivElement> }) {
  return createPortal(
    <div ref={ref} aria-hidden className="split-cards pointer-events-none fixed z-(--z-floating)" data-side={side ?? undefined}
      style={{ left: area.left, top: area.top, width: area.width, height: area.height }}>
      {(["left", "right"] as const).map((s) => (
        <div key={s} data-split-card={s} data-kind="split" data-active={s === side ? "" : undefined} className="split-card drop-zone menu-glass rounded-2xl">
          <div className="drop-zone-line flex-col">
            {s === "left" ? <IconLayoutSidebarFilled className="size-5" /> : <IconLayoutSidebarRightFilled className="size-5" />}
            <span className="drop-zone-label">Add {s} split</span>
          </div>
        </div>
      ))}
    </div>,
    document.body,
  );
}
