# Plan: Browsing inside Relay

**18 December 2026.** This hardening pass supersedes the earlier implementation notes. The release comparison and interactive desktop checks are still open.

### Current behaviour

- Opening a tab reserves its ID before creating a controller. The address label stays neutral during handoff. Only the selected live generation can take focus. Stale callbacks are ignored and failed tabs can retry.
- The address bar preserves host and port, identifies HTTP and handles IPs, queries and fragments. Prefix a deliberate search with `? ` for ambiguous internal links. Favicon bytes come from the tab. Bookmark previews use bounded, checked downloads. Media requests omit the referrer across origins and only send an origin on same-origin requests.
- The page menu uses one native deferral, one request ID and a rounded window region. Windows handles outside clicks. The optional image action stays in a fixed row and becomes available when the image lookup succeeds. The overlay has no click replay or general event emission.
- New camera, microphone, clipboard-read, location and notification grants are one-time decisions on HTTPS sites. Downloads and selected user-initiated app handoffs require confirmation. Unknown schemes and invalid certificates are blocked. Close all browser tabs before resetting site settings or clearing browser data. The latter also clears saved toolbar colours.
- Toolbar colour supports load-only, follow scrolling or off. Following scroll checks visible, uncovered pages every 160 ms, limits scrolling captures to two per second and schedules a trailing sample. Idle pages have no periodic screenshots. The capture path admits one image at a time and decodes it on a worker.
- Suspension defaults to five minutes. Relay checks the completion result and retries failed attempts on later passes. Unloading defaults to Never, with existing explicit timers preserved. The pin keeps a tab awake for this session. Automatic discard avoids detected edits, media, downloads and uncertain editing surfaces. Arbitrary web app state can still be lost. Discarding retains the URL and loses navigation history.

### Verification

Run from the repository root on Windows with WebView2 installed.

```powershell
npm.cmd run build
node --experimental-strip-types --test scripts/browser.test.mjs
cargo test --manifest-path src-tauri/Cargo.toml --locked
cargo test --manifest-path src-tauri/Cargo.toml --locked --bin relay native_tab_lifecycle -- --ignored --nocapture
$env:RELAY_SMOKE_TABS = "10"
cargo test --manifest-path src-tauri/Cargo.toml --locked --test browser_runtime -- --ignored --nocapture
```

The two opt-in tests create hidden windows with temporary profiles. The first uses Relay's controller manager, closes a pending tab, switches back before completion, verifies the foreground controller, skips a pinned tab, suspends the others and checks a changed text field. The second checks ten standalone local documents with the host bridge disabled. Both passed on 18 December. These fixtures do not measure production page performance.

## Progress log

| Date | Done |
| --- | --- |
| 2026-12-18 | Tab menu rows all get icons. The user's YouTube video menu had none on Loop, Show All Controls, Save Video as, Save Video Frame As..., Copy Link, Copy Video Frame and Picture in Picture. Rows Relay had no icon for were indented by an empty icon's width, and checkbox rows weren't, so the labels started at three different places. WebView2 documents no full list of row names, only that a name is the row's English label in lower camel case, and Edge adds and drops media and text rows. So `iconFor` looks a row up by its name, then by its label (rows named generically, like `other`), then by what it does (search rows, spelling suggestions). The map now covers page, text, link, picture, video and sound rows. Checkbox rows have their icon on the left and the tick on the right. A row still unknown keeps its label aligned with the rest, without an icon. Labels drop Edge's trailing "...", which it puts on some dialog rows and not others, and keep small words lowercase before it ("Save Video Frame as"). Checked in the test build's menu window with a sample of the user's video menu: every row has its icon, the checked row its tick, and every label starts 38px in. Not checked: Edge's real names for the video rows (the test page's video menu couldn't be opened; the labels match either way). |
| 2026-12-18 | Menu layer: clicks outside the menu reach the page and Relay directly, as beside Chrome's menus. The user found a right-click elsewhere while a menu was open sometimes opened Relay's menu at the previous spot, and saw two menus at once for a moment. Cause: the layer covered the whole window while a menu was open, so it took every outside click and re-sent right-clicks to the page over DevTools (`browser_menu_at`). Rust remembered that spot for a second (`MOVED`) to open the page's next menu there, and the old menu waited up to 400ms for it. When the page kept the click (YouTube's own menu), the spot stayed remembered, and the next real right-click within the second opened there. Now the layer's window region is only the menus and their shadows (`browser_menu_reveal`/`browser_menu_frost` send the area with the frost). A right-click on the page is a real one, and its menu opens at the real pointer. Any click away from the layer makes it lose the keyboard, which closes the menu, and the page or Relay gets the click as usual. A click on a menu's shadow, the only part of the layer outside the menus, is taken before Radix sees it and passed on whole to Relay's window beneath it (`browser_menu_repost`, found among Relay's own child windows, never another app's), as Chrome passes on a click outside its menus. A menu replaced by the next right-click empties the layer until the new one has drawn, and the old one's blur no longer closes the new one. Submenus show once the layer covers them. Gone: `browser_menu_at`, `MOVED`, the 400ms wait, the DevTools mouse input and `TabMenu.area`. Checked in an isolated test build with posted mouse messages: the layer covers only the menu and shadow (399×600 px for a 6-row menu); three right-clicks on the page while a menu was open each opened at the new spot within 250ms, with nothing at the old one; a right-click and a left-click on the shadow close the menu and reach the page at that point; the More Tools submenu shows at once, frost and shadows whole, page counter still running; Esc closes it and empties the layer. Not checked: a real mouse (the user was using another app). The close on a real click on the page is Windows activating Relay's window, which posted messages don't do. Also not checked: YouTube itself. |
| 2026-12-18 | Menu layer fixes, from the user's recording (maximized, YouTube). (1) A right-click while a tab's menu was open put the page's next menu (Relay's, or YouTube's own) further from the tab's corner, 25% further in the recording. `menu_at` turned the click into the page's CSS pixels with the screen's scale only; DevTools input is in the page's CSS pixels, which a zoomed page (Ctrl+scroll) makes smaller. Now it divides by the page's own `devicePixelRatio` (read over DevTools first), and the page's menu for that click opens at the click itself (`MOVED`), whatever the page reports. (2) A white border flashed round the whole window each time a menu opened: Tauri leaves an undecorated window its caption and sizing frame, and Windows painted that frame for one frame when the layer became active. The layer is now a bare popup (`WS_POPUP`, no caption, frame, system menu or min/max). (3) A real right-click on the layer no longer opens the old menu at the click (Radix's trigger takes only Relay's own, untrusted, event); the page's new menu replaces it. Checked in an isolated test build, maximized as the user's, with Relay in front: at 125% page zoom (a test-only setting, removed) the page got the moved click at exactly the point clicked (765,537 CSS px × 2.0625 = 2000,1200 physical) and the new menu opened there, also unmaximized; three menus opened in a 60fps screen recording with no bright frame at the edges (before: one at 1.40s on every edge); the layer still takes the keyboard. Not checked: YouTube itself, and real Ctrl+scroll zoom (the user's profile has no saved zoom, so the zoom in the recording is inferred from the 1.25× offset). |
| 2026-12-18 | Fix: right-clicking a YouTube video froze it (sound playing on) and left YouTube's own menu on screen under Relay's. Cause: the menu wasn't a window of its own. Relay's interface can't draw over a tab, so the menu went beneath the page and showed through a hole cut in it (`browser_clip`); once it settled, the page went beneath Relay with a still taken at the click in its place, and the frost blurred that still. A playing video stopped, YouTube's closed menu stayed in the picture, and the frost never matched the page. Rework, as browsers do it: the menu shows in a menu layer, `src-tauri/src/menu_layer.rs`, a transparent tool window (`page-menu`, menu.html, `src/menu-layer.tsx`) owned by Relay's window and laid over its client area. Idle, its region is empty (invisible, click-through); with a menu open it's whole, in front and has the keyboard, so Esc, outside clicks and the right-click that moves the menu (`browser_menu_at`) reach it. The frost is the compositor's live blur of what's behind the window (`CreateHostBackdropBrush` on a Windows.UI.Composition visual beneath the layer's webview), cut to each menu's rounded box (`browser_menu_reveal`, `browser_menu_frost`); the accent-policy blur was tried and dropped (it ignores the window's region and blurs everything). Tool windows don't count in Chromium's occlusion check, so the page keeps drawing. The layer has a capability of its own (`capabilities/menu-layer.json`: events and its five menu commands; `tests/security.rs` checks it), so it can't call the rest of Relay. Gone: the hole, the still and `browser-still`, `browser_clip`, `browser-page-focused`, the settle step; the main window's store no longer knows about page menus (Save Image to Bookmarks arrives as `browser-save-image`). Found on the way: moving WebView2 focus into the layer by hand (`MoveFocus`) made the tab's page take it back a frame later and closed the menu at once; the layer's webview takes focus on its own. Checked in an isolated test build (posted mouse messages, DevTools input on the layer): the page's frame counter keeps counting under an open menu (734 → 966 in about 1s), frost cut to the menu and to the More Tools submenu, shadow shows, dark theme, Esc, a left-click and a right-click on the sidebar close it, a right-click on the page moves it, Copy Image Link copies, Save Image to Bookmarks reaches the main window, the keyboard goes back to the page after a row, any other Relay command from the layer is refused. Not checked: a real mouse and keyboard, YouTube itself, and the user's own app. Post-mortem: `docs/postmortems/2026-12-18-page-menu.md`. |
| 2026-12-18 | Fix: the first tab after starting Relay showed blank until you left it and came back. A tab's window is made hidden at 0×0, and a WebView2 controller made in a hidden window doesn't draw until told it's visible again; the tab was recorded as visible (as a new controller reports), so its first showing never told it. Until the no-flash change, the bar covering the page hid and re-showed it, which hid the bug. Now a new controller is set hidden at once (`SetIsVisible(false)`, as its window is) and `apply` shows both together; reloaded (unloaded) tabs go the same way. Checked in a fresh test build: the first tab (Pinterest) and a second draw at once, and switching back works. |
| 2026-12-18 | Right-clicking elsewhere while a tab's menu is open moves the menu there, as in Chrome (before, it only closed). Once settled the page is beneath Relay, so the click lands on Relay: the menu's `onPointerDownOutside` takes a right-click inside the page's area, and `browser_menu_at` answers the old menu and right-clicks the page there over DevTools (`Input.dispatchMouseEvent`; works with the page beneath, nothing put in it). The old menu stays drawn, with the page beneath, until the page's new menu replaces it (`moveMenu`; gone after 400ms if the page keeps the click). Before it settles the page takes the right-click itself. `browser-page-focused` now names the menus open when the page took focus, and answering a menu hands the keyboard back to the page only if no other menu is open, so the new menu can't be closed by the old one's focus moves. Checked in a test build on Pinterest (frames recorded): settled, the new menu replaces the old in one frame with nothing between; before settling, the old closes and the new opens about 80ms later; position exact both ways; moving twice, Esc after, a sidebar right-click (just closes) and choosing Refresh in a moved menu all work. |
| 2026-12-18 | Tab right-click menu: lag and position. Causes, measured on Pinterest at 4K: (1) the menu waited on a picture lookup, a full-page JPEG still (`Page.captureScreenshot`, about 77ms, 390 KB), the event, React, decoding and two frames before the page could step aside: about 155ms from mouse-up, plus frames before the menu showed; (2) WebView2's `args.Location()` is in the page's CSS pixels, not physical pixels, so at 165% (150% display × 110% text size) the menu opened up and to the left of the click, and the picture lookup looked in the wrong place too. Rework: the menu is sent at once without a still (`browser-menu`; a picture lookup gets at most 120ms, `LOOK_FOR`, and WebView2's own picture report skips it). Relay draws it beneath the page and sends its outline, superellipse corners included (`browser_clip`); the tab's host window gets a region with that hole (`SetWindowRgn`), so the menu shows through. The still follows on its own (`browser-still`), fades in, and then the page goes beneath (`browser_cover` now answers once it has moved) and the hole closes in the same step; the menu then gets its shadow (`data-settled`). Closing before that clears the hole a frame before the menu unmounts (`forceMount`). The click point is the cursor's own position when it is over the tab, else Location × `RasterizationScale`. A click on the page while the menu shows closes it (`GotFocus` → `browser-page-focused`). Tried and dropped: a see-through Relay webview over the page (shows black). Checked in an isolated test build on Pinterest, with frames recorded by Windows Graphics Capture: menu on screen about 65ms after mouse-up (was about 155ms + frames), at the click's bottom right (within 1px), no white or blank frame on opening, settling, Esc, Esc before settling, clicking away; More Tools submenu, Copy Image and Save Image to Bookmarks work; the lookup finds the right Pinterest picture. Not checked: the cursor-position path with a real mouse (the test drove the page with posted messages), and the user's own app. |
| 2026-12-18 | No flash under Relay menus and dialogs. Cause: covering the page hid it (`SetIsVisible(false)` + `SW_HIDE`) from a layout effect, which runs before the browser paints, so the tab vanished a frame or more before the still was on screen; and a WebView2 shown again draws blank until it renders. Fix: covered (`browser_cover`), the tab goes beneath Relay's webview (`HWND_BOTTOM`) and stays shown and rendering; the interface covers only once the still is decoded and painted (two frames), and drops it only after the page is back on top. The keyboard goes to Relay while covered and back to the page after a menu row. Hiding is now only for leaving the Browser page or switching tabs. Not checked in the app (the user tests). |
| 2026-12-18 | A tab's right-click menu is Relay's own frosted menu (the user's rule: every new surface uses it, never a native one). WebView2's `ContextMenuRequested` is taken with a deferral: its rows (id, name, label, kind, shortcut, submenus) and the click point go to the interface as `browser-menu`, with a JPEG still of the page (`Page.captureScreenshot`). The page steps aside as for any menu and the still is drawn in its place; `browser-page` keeps it until the page is back, so nothing flashes. `browser-menu.tsx` draws the rows with `ContextMenu*` (Relay icons by row name, Title Case, "New Tab" for WebView2's "New window"), Save Image to Bookmarks first on web pictures; `browser_menu_choose` answers with the row chosen (`SetSelectedCommandId`) or none. If handing it over fails, WebView2's own menu shows. Checked: drawn in the interface preview with a sample menu; tests pass. Not checked: in the app (the user tests). |
| 2026-12-18 | Saving from a tab to Bookmarks (Bookmarks is a picture library, so pictures matter more than pages). A bookmark button beside reload and Ctrl+D (`browser-key` `bookmark`) open Add bookmark with the page's link (saved as pasting a link does: the post's media on X, Instagram, Threads, Pinterest, YouTube; else the page's preview image, else a full-page capture). A picture's right-click menu in a tab gets "Save Image to Bookmarks" (WebView2 `ContextMenuRequested` and a custom item; nothing put in the page; http pictures on http pages only), sending `browser-save-image` {image, page, link}. `src/browser/bookmark.ts`: a picture linking to a post (pin, tweet, Instagram, Threads, YouTube) saves that post; any other opens Add bookmark with the picture shown, the page as Source, and an x to save the page instead. Capture: `CaptureRequest.image` makes that picture the media (key from the picture, so several from one page are separate bookmarks), upgraded to full size on X (`name=orig`) and Pinterest (`/originals/`) with the shown copy as fallback (`sites::full_size`, tested); the page still gives the link, title and author, and a page that can't be read (sign-in) only adds a warning. Checked: the dialog's three cases in the interface preview; Rust tests pass. Not checked: the right-click menu itself and a real save, since the user's installed Relay was running (a dev copy can't share its data folder); the user tests these. |
| 2026-12-17 | Tab unloading and sleep times (user's call: before save-as-bookmark). Sleeping = suspended (`TrySuspend`, page kept, wakes where it was); unloaded = controller closed, only the address kept (`Browser::unloaded`), `browser-unloaded` sent, and showing, reloading or navigating it makes a new controller under the same id at that address (history is lost, as WebView2 can't restore it). The tab in front and tabs playing sound are never unloaded. Settings > Browser: "Put tabs to sleep after" (1/5/15/30 min, never; default 5) and "Unload tabs after" (15/30/60/120 min, never; default 30), per device (`tabSleepMinutes`, `tabUnloadMinutes`), sent with `browser_set_sleep`. Unloaded tabs are faded in the sidebar and keep their title and icon while they load again. Checked in the user's dev Relay with a 1-minute unload: the hidden tab unloaded after about 100s, showed faded, and loaded again on click. |
| 2026-12-17 | Links from Relay open in a tab. `src/browser/links.ts`: `openLink(url)` opens web links in a new Relay tab and brings the Browser page to the front (`showBrowser`, a `showSeq` in the browser store that App watches; the view you came from stays as it was), or in the default browser per Settings > Browser > "Open links in" (Relay by default, stored per device as `openLinksIn`). Used by mail (email-frame), Telegram messages, Code markdown, visuals and artifact cards, bookmarks, calendar (Google Calendar and Maps links) and the Telegram setup link. `mailto:` and Google Meet links stay with the default apps (Meet needs camera and mic). Checked in the user's dev Relay: a link opened a tab in front, and the Settings section shows. |
| 2026-12-17 | Security 1 and 5. Relay's commands are behind Tauri's ACL: `build.rs` reads `generate_handler!` in main.rs and registers every command in an app manifest plus a `relay-ui` set (generated into `src-tauri/permissions/autogenerated/`, gitignored); `capabilities/default.json` gives that set, and the plugins, to the `main` *webview* only (was the window). Tauri already refused remote origins. Strict CSP in tauri.conf.json (`script-src 'self'`, no eval, `object-src` and `base-uri` none); Vite's dev server sends the same policy (plus React Refresh's inline script and the HMR socket), so breakage shows in `npm run app` too. The Code page's previews and visuals moved from `srcdoc` (which inherits the CSP and would stop their scripts) to the `relay-frame` scheme (`src-tauri/src/frames.rs`: page in the URL, main webview only, frames still sandboxed). `src-tauri/tests/security.rs` guards all of it. Checked in a test build and in the user's dev Relay: no CSP violations, commands work, injected scripts blocked, sandboxed frames refused when calling Relay. |
| 2026-12-17 | Committed on `browser-tabs` (d3c88d6 feature, 30a1172 performance) and merged into main. Performance pass: components subscribe to just the browser state they use (`useBrowserSelect`, `usePageInFront`), repeated tab reports dropped, the site colour lives in the window strip (colour changes redraw only it), page position sent only when it moves, scroll watch idle unless a tab is on screen, memory level set only on front changes. Dependencies `image`/`zune-jpeg`/`zune-core` built optimised in dev. |
| 2026-12-17 | Site-coloured top bar, after the user's Zen theme (zia-urlbar.uc.js): the most common colour of the page's top 24px, read from first paint (DOMContentLoaded), on load, while scrolling (scroll position asked over DevTools every 50ms, nothing put in the page) and every 3s; colours remembered per site (200, localStorage); tab switches snap, other changes fade 0.15s; Zen's ink rules and hairline. Readings are full-viewport DevTools screenshots, never clipped (a clipped capture resizes the page). Both webviews run with `--force-color-profile=srgb` so the bar matches the page on wide-gamut screens. Ctrl+K from a page opens the bar. |
| 2026-12-17 | Plan written. Engine chosen (WebView2), DRM ruled out, Stage 0 checks agreed. |
| 2026-12-17 | One bar: the command bar is also the address bar, as Zen's floating bar (zen.urlbar.behavior float). Docked pill shows "site / title"; click, Ctrl+L or Ctrl+K on a page opens it with the URL selected (Enter navigates that tab); Ctrl+T opens it for a new tab; Ctrl+L closes it again; typed text kept 5 s. Back/forward/reload sit beside the sidebar button, only on a page. Page goes blank behind the bar (blurred snapshot: later). |
| 2026-12-17 | Tabs moved into the sidebar, Zen-style (layout only; Relay's own styling): Relay's screens on top with Mail folded into one item (Clean Up, groups, accounts inside), Chats top level, an engraved divider, then New Tab and a row per tab. The Browser page keeps only the toolbar. Pinned tabs and tab folders: later. |
| 2026-12-17 | Tabs drawn behind Relay's webview at first: each tab now sits in its own child window (`RelayBrowserTab`) raised to the top when shown. Google sign-in works in a tab (user-checked). |
| 2026-12-17 | Stage 1 core built: `src-tauri/src/browser.rs` (bare controllers, own environment in `<data dir>/browser`, user-clicked pop-ups only, opener kept, Relay shortcuts forwarded, background tabs on low memory and suspended after 5 min), `src/browser/store.ts`, `src/components/browser/browser-page.tsx`, Browser sidebar item. Menus over pages: option (a), the tab hides while a menu, dialog or the command bar is open. |

### Where to pick up

Check the signed build on a Windows desktop before release. Test rapid right-clicks on different targets, keyboard menus, modifiers, submenus, dismissal, Ctrl+K, focus transfer, site permission denial and approval, real downloads and OAuth popup sign-in. Use maximized and restored windows, multiple displays, 100/125/150% scale, Windows text size and 80/100/125% zoom. Record frame-by-frame transitions and check that the clicked element matches the menu target.

Compare identical ten-page workloads in release Relay, Edge and Zen. Record a zero-tab baseline, then the summed private memory of each process tree at load, after suspension and after discard. Record whether state survived. Compare CPU, GPU, input-to-paint and switching p50/p95 with each toolbar mode. Do not infer a memory advantage from controller count.

Keep the shared frosted menu and glass design for new surfaces.

## Goal

Relay replaces Zen as the user's everyday browser for about 10 tabs, next to mail, calendar,
Telegram, tasks and bookmarks.

The reason is memory. Measured on 2026-12-16: Zen used about 9.1 GB across 42 processes (36 tab
processes for about 10 visible tabs), and one tab process alone held 4.6 GB. The memory belongs to
the pages, not to Zen's frame, so a new frame on any engine doesn't shrink it by itself. Measure the effect of sleeping and optional unloading across the whole process tree.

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
- **Menus over pages:** a tab's own right-click menu shows in the menu layer, a transparent tool
  window over Relay's (`menu_layer.rs`), so the page stays live under it and the frost is the
  compositor's live blur. Its hit region follows the rounded menu boxes. The main command bar and
  dialogs lower the live tab behind the opaque Relay interface. No still is shown.
- **Menu coordinates.** Use the event location and controller rasterization scale. Verify the
  anchor at different display scales and browser zoom levels before release.
- **Shortcuts with page focus: work.** Ctrl+T/L/W/Tab/K/Shift+K and F6 come back through
  `AcceleratorKeyPressed`; ones that type move focus to Relay's webview, and Ctrl+K/Shift+K are
  replayed on `document.body` (not `window`: App's handler reads the target element).
- **Site colour.** Avoid clipped DevTools captures because they previously resized the viewport.
  Use the current sampling policy above. The menu and shell share launch arguments. Browser tabs
  and bookmark screenshots have separate data directories.
- Not yet measured: speed (Speedometer, heavy sites), 10-tab memory.
