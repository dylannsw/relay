// Find in page, from Relay's window: opens the bar (find-bar.tsx, in the layer above the page) for the page in front,
// and keeps it at the bottom of that page, in the middle, while it's up. The search itself is Rust's (src-tauri/src/browser/find.rs).

import { api } from "@/api";
import { browserState, pageInFront } from "./store";

/** What the layer is told: the page's middle, bottom edge and width, and whether to put the cursor in the bar (or it only moved). */
export type FindRequest = { tab: number; x: number; bottom: number; room: number; focus: boolean };

let listening = false;
let stopFollowing: (() => void) | undefined;

const pageBox = (tab: number) =>
  document.querySelector(`[data-pane="${tab}"] .pane-page`) ?? document.querySelector(".pane-page");

async function show(tab: number, focus: boolean): Promise<boolean> {
  const box = pageBox(tab)?.getBoundingClientRect();
  if (!box) return false;
  const at = { x: box.left + box.width / 2, bottom: box.bottom, room: box.width };
  return api.browser.layer.show("find", { tab, ...at, focus } satisfies FindRequest, true).catch(() => false);
}

/** The window, the sidebar or a split changed size: the bar goes where the page went. */
function follow(tab: number) {
  stopFollowing?.();
  let frame = 0;
  const move = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => void show(tab, false));
  };
  // (It reports once as it starts, which only says where the bar already is.)
  const sizes = new ResizeObserver(move);
  const page = pageBox(tab);
  if (page) sizes.observe(page);
  window.addEventListener("resize", move);
  stopFollowing = () => {
    cancelAnimationFrame(frame);
    sizes.disconnect();
    window.removeEventListener("resize", move);
    stopFollowing = undefined;
  };
}

/** Opens the bar for the page in front; if it's already up, its text is selected. */
export function openFind() {
  const page = pageInFront(browserState());
  if (!page) return;
  if (!listening) {
    listening = true;
    void api.browser.layer.onClosed((surface) => { if (surface === "find") stopFollowing?.(); });
  }
  void show(page.id, true).then((shown) => { if (shown) follow(page.id); });
}
