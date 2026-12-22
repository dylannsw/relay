import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/**
 * Relay's CSP (tauri.conf.json), which Tauri only applies to built assets, also served by the dev
 * server so a page that breaks it shows up in `npm run app`. Dev adds what Vite itself needs:
 * React Refresh's inline preamble and the hot-reload socket.
 */
function devCsp(): string {
  const conf = JSON.parse(readFileSync(new URL("./src-tauri/tauri.conf.json", import.meta.url), "utf8"));
  const csp: Record<string, string> = { ...conf.app.security.csp };
  csp["script-src"] += " 'unsafe-inline'";
  csp["connect-src"] += " ws://localhost:1420";
  return Object.entries(csp).map(([k, v]) => `${k} ${v}`).join("; ");
}

// Tauri expects a fixed dev-server port and doesn't want Vite clearing the terminal.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**"] },
    headers: { "Content-Security-Policy": devCsp() },
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: {
    target: "es2022",
    outDir: "dist",
    // Assets load from local disk inside the desktop app, so one larger bundle is fine.
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      // Relay's interface, and the menu layer's own small page (the menus, cards and toasts shown
      // over a browser tab: src-tauri/src/menu_layer.rs).
      input: { main: "index.html", menu: "menu.html" },
    },
  },
});
