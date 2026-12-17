import { convertFileSrc } from "@tauri-apps/api/core";
import { isTauri } from "@/api";

/**
 * Where a sandboxed frame gets its page. Inside Relay, from the `relay-frame` scheme
 * (src-tauri/src/frames.rs): a `srcdoc` frame would inherit Relay's strict CSP and stop the page's
 * own scripts. Keep `sandbox` without `allow-same-origin` on the frame either way.
 */
export function framePage(html: string): { src: string } | { srcDoc: string } {
  return isTauri ? { src: `${convertFileSrc("page", "relay-frame")}?h=${encodeURIComponent(html)}` } : { srcDoc: html };
}
