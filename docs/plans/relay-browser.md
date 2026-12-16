# Plan: Browsing inside Relay

Status: Stage 1 core done and merged into main 2026-12-17 (commits d3c88d6, 30a1172; Stage 0 folded in). Google sign-in passed. Next: rest of Stage 1 (security work first).

## Progress log

| Date | Done |
| --- | --- |
| 2026-12-17 | Committed on `browser-tabs` (d3c88d6 feature, 30a1172 performance) and merged into main. Performance pass: components subscribe to just the browser state they use (`useBrowserSelect`, `usePageInFront`), repeated tab reports dropped, the site colour lives in the window strip (colour changes redraw only it), page position sent only when it moves, scroll watch idle unless a tab is on screen, memory level set only on front changes. Dependencies `image`/`zune-jpeg`/`zune-core` built optimised in dev. |
| 2026-12-17 | Site-coloured top bar, after the user's Zen theme (zia-urlbar.uc.js): the most common colour of the page's top 24px, read from first paint (DOMContentLoaded), on load, while scrolling (scroll position asked over DevTools every 50ms, nothing put in the page) and every 3s; colours remembered per site (200, localStorage); tab switches snap, other changes fade 0.15s; Zen's ink rules and hairline. Readings are full-viewport DevTools screenshots, never clipped (a clipped capture resizes the page). Both webviews run with `--force-color-profile=srgb` so the bar matches the page on wide-gamut screens. Ctrl+K from a page opens the bar. |
| 2026-12-17 | Plan written. Engine chosen (WebView2), DRM ruled out, Stage 0 checks agreed. |
| 2026-12-17 | One bar: the command bar is also the address bar, as Zen's floating bar (zen.urlbar.behavior float). Docked pill shows "site / title"; click, Ctrl+L or Ctrl+K on a page opens it with the URL selected (Enter navigates that tab); Ctrl+T opens it for a new tab; Ctrl+L closes it again; typed text kept 5 s. Back/forward/reload sit beside the sidebar button, only on a page. Page goes blank behind the bar (blurred snapshot: later). |
| 2026-12-17 | Tabs moved into the sidebar, Zen-style (layout only; Relay's own styling): Relay's screens on top with Mail folded into one item (Clean Up, groups, accounts inside), Chats top level, an engraved divider, then New Tab and a row per tab. The Browser page keeps only the toolbar. Pinned tabs and tab folders: later. |
| 2026-12-17 | Tabs drawn behind Relay's webview at first: each tab now sits in its own child window (`RelayBrowserTab`) raised to the top when shown. Google sign-in works in a tab (user-checked). |
| 2026-12-17 | Stage 1 core built: `src-tauri/src/browser.rs` (bare controllers, own environment in `<data dir>/browser`, user-clicked pop-ups only, opener kept, Relay shortcuts forwarded, background tabs on low memory and suspended after 5 min), `src/browser/store.ts`, `src/components/browser/browser-page.tsx`, Browser sidebar item. Menus over pages: option (a), the tab hides while a menu, dialog or the command bar is open. |

### Where to pick up

Everything so far is on main. The tab UI, one bar and site-coloured strip are done and user-checked.
Rest of Stage 1, in order: **security work first** (CSP, command caller check, capability narrowing,
the test: Security 1 and 5); links from Relay opening in a tab plus the setting; save tab as
bookmark; closing long-asleep tabs (URL and title kept, reloaded on click); sleep times in Settings.
Later, agreed: blurred page snapshot behind the open bar; pinned tabs and tab folders. Remaining
Stage 0 checks (speed, 10-tab memory) can run whenever. Run `git status --short --branch` first and
leave unrelated changes alone.

## Goal

Relay replaces Zen as the user's everyday browser for about 10 tabs, next to mail, calendar,
Telegram, tasks and bookmarks.

The reason is memory. Measured on 2026-12-16: Zen used about 9.1 GB across 42 processes (36 tab
processes for about 10 visible tabs), and one tab process alone held 4.6 GB. The memory belongs to
the pages, not to Zen's frame, so a new frame on any engine doesn't shrink it by itself. **The win
has to come from tab sleeping** (Stage 1), which keeps memory flat however many tabs are open.

Relay itself used about 850 MB at the same time: `relay.exe` 30 MB, its WebView2 interface
renderer 468 MB, GPU 286 MB. Tabs will add to the WebView2 total; they don't replace it.

## Decisions

- **Engine: WebView2** (Edge's Chromium, Evergreen runtime). It's the fastest engine on Windows,
  ships with Windows 11, and updates itself through Edge Update even though the user doesn't use
  Edge. Checked 2026-12-17: runtime 159.0.4402.55, installed automatically on 2026-12-16.
  - Not CEF (bundle and patch Chromium ourselves), not Electron (rewrite, second Chromium, more
    memory), not Gecko (no supported way to embed it), not Servo or Ladybird (not ready).
- **Tabs are bare WebView2 controllers made through `webview2-com`, not Tauri webviews.** A Tauri
  webview carries Relay's messaging channel; a bare controller gives a page nothing to call. We
  need `webview2-com` anyway for suspend, memory targets, downloads, permissions and new-window
  requests, which Tauri doesn't expose. Precedent for reaching the raw WebView2 from Rust:
  `src-tauri/src/bookmarks/capture/screenshot.rs` (`with_webview`, `CoreWebView2()`).
- **No DRM.** Netflix, Spotify and other protected video or music are out of scope.
- **Lean first** (see the user's preference on scope). Each stage ends in something usable, so the
  user can stop after any of them.
- **UI from stock shadcn components**, like the rest of Relay. Context menus Title Case; popovers
  use the shared frosted glass; new sidebar item needs `{...stop(view)}` (see
  `src/components/app-sidebar.tsx`).

## Security

Relay holds the keys to the user's Gmail, Microsoft and Telegram accounts, so the first rule is
that a web page can never reach them.

1. **No route from pages to Relay.**
   - Tabs are bare WebView2 controllers with no Tauri IPC (see Decisions).
   - Relay's sensitive commands (send, delete, Telegram, settings, OAuth) refuse any caller that
     isn't Relay's own interface webview. Today `src-tauri/capabilities/default.json` is scoped
     to the `main` *window*; narrow it to the interface *webview*.
   - A test proves both, so a later change can't quietly open a route.
2. **Separate data.** Tabs use their own WebView2 user data folder (cookies, logins, cache), apart
   from Relay's interface. Account tokens stay on the Rust side and never reach any webview.
3. **The engine (Microsoft's job).** Chromium sandbox and site isolation; Evergreen updates;
   SmartScreen for phishing pages and downloads. Keep SmartScreen on.
4. **The browser frame (our job), with strict defaults:**
   - Address bar always shows the real origin; internationalised look-alike domains shown as
     punycode (`xn--`); pages can't change it.
   - Certificate errors: WebView2's own error page, no easy "continue anyway".
   - Pop-ups and new windows: blocked unless the user clicked (`NewWindowRequested`).
   - Permissions (camera, mic, location, notifications, clipboard read): denied until allowed per
     site, remembered, revocable (`PermissionRequested`).
   - Downloads: never opened automatically; Mark-of-the-Web kept so Windows warns before running.
   - External schemes (`mailto:`, `ms-settings:`, Relay's own `relay-bookmark:`): ask before
     handing off; pages can't fire them silently.
   - Full screen: shows an exit hint so a page can't pose as Windows.
5. **Harden Relay's interface first.** `tauri.conf.json` has `"csp": null`. Set a strict CSP
   before tabs ship. Email display is already safe: `src/components/email-frame.tsx` sandboxes
   emails without `allow-scripts`.

Remaining risk: bugs in our address bar, permission or pop-up code are our security bugs. Keep that
code small and the defaults strict. Never let an AI agent read page content without treating it as
untrusted (prompt injection).

## Stage 0: Test whether it's worth building (about 1 session)

A rough, throwaway tab inside Relay's window: one bare WebView2 controller positioned over a
region of the main window, plus a plain text box to type a URL. No styling.

Check, and record results in this file:

1. **Google sign-in.** Sign in on google.com and YouTube inside the tab. Google blocks OAuth in
   embedded browsers and some WebView2 apps report "This browser or app may not be secure".
   **If blocked, stop** and bring it to the user: a browser that can't sign into Google may not be
   worth Stages 1–2. Don't spoof the user agent to get around it (fragile, against Google's
   policy).
2. **Menus over pages.** A native controller draws above all HTML, so Relay's menus, popovers and
   command bar (Ctrl+K) disappear behind the page. Try: (a) hide or shrink the tab while a menu
   is open, (b) a separate transparent layer for menus. Pick one and note why.
3. **Shortcuts with page focus.** Ctrl+T, Ctrl+L, Ctrl+W, Ctrl+Tab and Relay's own shortcuts
   (`src/shortcuts.ts`) while a page has focus. WebView2's `AcceleratorKeyPressed` is the likely
   hook.
4. **Speed.** [Speedometer 3.1](https://www.browserbench.org/Speedometer3.1/) in Relay's tab, Edge
   and Zen on the same PC; two heavy sites the user uses; time to first tab after Relay starts;
   window resize and snap smoothness with a tab open. Also: memory of 10 tabs in Relay vs Zen.

Output: a short findings section below, with numbers, and a go or no-go.

## Stage 1: Basic version (about 2–4 sessions)

- **Security work first:** CSP, command caller check, capability narrowed, the test (Security 1
  and 5).
- **Rust:** a `browser` module in `src-tauri/src/` that owns the tabs: create, navigate, show and
  hide, move and resize with the window, close. Events back to the interface: title, URL,
  favicon, loading, can-go-back/forward.
- **Interface:** a "Browser" item in the sidebar; tab strip, address bar, back/forward/reload,
  loading indicator.
- **Links from Relay open in a tab.** Today they go to the system browser through
  `api.openExternal` (`src/api.ts`), used by mail, Telegram (`src/components/chats/message-text.tsx`),
  calendar and bookmarks. Add a setting: open in Relay or in the default browser.
- **Save tab as bookmark**, through the existing bookmarks code.
- **Tab sleeping:** background tabs suspended after a few minutes (`TrySuspendAsync`,
  `MemoryUsageTargetLevel = Low`), closed after longer with their URL and title kept, reloaded
  on click. Times in Settings.
- **Separate data folder** for tabs (Security 2).

## Stage 2: Daily-driver version (about 1–2 weeks of sessions)

History with search; downloads list; per-site permission prompts and a place to revoke them;
pop-up blocking; find in page; zoom; tabs restored after restart; crash recovery
(`ProcessFailed`); certificate and look-alike-domain warnings (Security 4); register Relay as a
default-browser candidate (the user picks it in Windows Settings).

## Stage 3: Extras (when wanted)

Unpacked extensions (`AddBrowserExtensionAsync`): uBlock Origin Lite, Bitwarden. Toolbar icons and
popups don't show in WebView2, so check each one is usable. Private tabs (InPrivate profile),
reader mode, tracking prevention set to strict.

## Out of scope

DRM; Chrome Web Store; sync with Chrome or Edge; macOS (Tauri uses WKWebView there, a different
engine with no extensions).

## Risks

- **Google sign-in blocked** in WebView2. Decides Stage 0.
- **Menus over pages.** Native layers sit above HTML; the workaround may feel clunky.
- **Window resize flicker** with native tabs moving in step with the window.
- **WebView2 lacks preloading** (no preconnect while typing, no prerender), so pages may start a
  little later than in Chrome or Edge. Page speed itself matches Edge.
- **Never finished.** A browser can grow forever; keep to the stages.
- **Relay's interface renderer already uses 468 MB.** Worth profiling separately; not part of
  this plan.

## Findings

- **Google sign-in: works** (2026-12-17, google.com in a tab, no user-agent changes). Go.
- **Stacking:** a controller made straight in Relay's window lands beneath Relay's own webview
  (`WRY_WEBVIEW`). Fixed by hosting each tab in its own child window, raised with
  `SetWindowPos(HWND_TOP)` whenever it's placed.
- **Menus over pages:** option (a), hiding the tab while a menu, dialog or the command bar is open.
  Not yet judged in use.
- **Shortcuts with page focus: work.** Ctrl+T/L/W/Tab/K/Shift+K and F6 come back through
  `AcceleratorKeyPressed`; ones that type move focus to Relay's webview, and Ctrl+K/Shift+K are
  replayed on `document.body` (not `window`: App's handler reads the target element).
- **Site colour (Zen's zia-urlbar.uc.js):** a clipped `Page.captureScreenshot` resizes the page's
  viewport to the clip, and an overlapping one leaves it shrunk: always capture the full viewport,
  one reading at a time per tab. Scroll can't be reported from the page without DevTools'
  `Runtime` domain (bot checks detect it), so Rust polls `Page.getLayoutMetrics` (about 0.3ms)
  every 50ms while a tab shows. Relay's webview converted colours for the wide-gamut screen while
  pages didn't: both now run `--force-color-profile=srgb`; any window on Relay's webview data must
  use `browser::WEBVIEW_ARGS` (the bookmark capture window does) or WebView2 won't open it.
- Not yet measured: speed (Speedometer, heavy sites), 10-tab memory.
