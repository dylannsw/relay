# Plan: Browsing inside Relay

Status: planned 2026-12-17, nothing built. Next: Stage 0 test.

## Progress log

| Date | Done |
| --- | --- |
| 2026-12-17 | Plan written. Engine chosen (WebView2), DRM ruled out, Stage 0 checks agreed. |

### Where to pick up

Start Stage 0. Run `git status --short --branch` first and leave unrelated working-tree changes alone
(other work may be uncommitted on `main`). Stage 0 is throwaway: build it on its own branch, write
the findings into this file, then delete the code.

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

(Stage 0 results go here.)
