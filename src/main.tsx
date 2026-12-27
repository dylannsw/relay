import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { MotionConfig } from "motion/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import App from "./App";
import { initAppearance } from "./appearance";
import { initFrost } from "./frost";
import { initCaretGlide } from "./lib/caret-glide";
import { initDevicePixel } from "./lib/device-pixel";
import "./styles.css";

// Accent colour, font and frosted background, before the first paint.
initDevicePixel();
initAppearance();
initFrost();
initCaretGlide();

// No browser menu (Save As, Print, Inspect…) on right-click: only the app's own menus open. Text fields
// keep theirs for cut/copy/paste and spelling suggestions. App menus (Radix) cancel the event before it
// reaches the window, so anything still uncancelled here has no menu of its own.
window.addEventListener("contextmenu", (ev) => {
  const t = ev.target as HTMLElement | null;
  if (t?.closest?.("input, textarea, [contenteditable]:not([contenteditable='false'])")) return;
  ev.preventDefault();
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <MotionConfig reducedMotion="user">
      <TooltipProvider>
        <App />
        <Toaster />
      </TooltipProvider>
    </MotionConfig>
  </StrictMode>,
);
