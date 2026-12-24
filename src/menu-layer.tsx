// The layer's page (menu.html): the transparent window above a browser tab where Relay draws what would
// otherwise be hidden beneath the page (src-tauri/src/menu_layer.rs). Its own small page, apart from Relay's
// interface: only those surfaces, their theme and appearance. A surface is any element marked `data-layer`
// (src/browser/layer.ts); what Relay's window sends it arrives through `onShow`.

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "next-themes";
import { NativeTabHoverCard } from "@/components/browser/tab-card";
import { PageMenu } from "@/components/browser/browser-menu";
import { PermissionCard } from "@/components/browser/permission-card";
import { SiteSettings } from "@/components/browser/site-settings";
import { LayerToasts } from "@/components/browser/layer-toasts";
import { initAppearance } from "./appearance";
import { LayerTip } from "@/components/strip-tip";
import "./styles.css";

initAppearance();
// Accent and font chosen in Relay's window reach this page through storage (the theme does on its own).
window.addEventListener("storage", (e) => {
  if (e.key === null || e.key === "relay.appearance") initAppearance();
});
// No browser menu of its own: a right-click here is outside the menu (it moves or closes it).
window.addEventListener("contextmenu", (e) => e.preventDefault());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider attribute="class" themes={["light", "dark", "mixed"]} defaultTheme="mixed" enableSystem={false} disableTransitionOnChange>
      <NativeTabHoverCard />
      <PageMenu />
      <PermissionCard />
      <SiteSettings />
      <LayerToasts />
      <LayerTip />
    </ThemeProvider>
  </StrictMode>,
);
