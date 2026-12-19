# Relay browser · Stage 2 tab restoration

Implement steps 1–5 in order. Work from the repo root. Preserve unrelated edits. Reuse Relay's existing WebView2 lifecycle, sidebar and Sonner. No new dependencies or release build.

## 1. Save the session

- Add pure encode/decode helpers in `src/browser/session.ts`. Use main-window localStorage key `relay.browser.session.v1` with `{version:1, tabs:[{url,title}], activeIndex}`. Preserve duplicates and order. Use the last real selection during New Tab. Compute the index after filtering, falling back to the first valid row.
- Accept only absolute HTTP(S) URLs with a host and no credentials. Use `new URL`, never search conversion. Keep query and fragment. Skip invalid rows and transient blank popups. Treat malformed data or unknown versions as empty. Never persist IDs, pins, icons, prompts, history, scroll, form data or page contents. Never log URLs.
- In `src/browser/store.ts`, after hydration, save from `set` when tabs or selection change. Compare the serialized snapshot before writing. Write immediately on open, close, selection and committed URL/title changes. Keep the last valid URL through transient blank events. Remove the key on final close and successful full browser-data clear in `src/components/settings-dialog.tsx`. Leave it alone on permissions-only clear. Catch storage errors and keep browsing usable.

## 2. Restore once

- In store `start()`, register native listeners before activating anything. Queue hydration once via `ordered` ahead of opens. Suppress writes until complete. Never let initial empty state erase the snapshot.
- Call `api.browser.open(url)` per valid entry. Rust already reserves an unloaded ID. **Do not loop over openTab()**. Keep source indices across failures. Publish rows together using `blank` plus saved title, `loading:false`, `unloaded:true`. Keep failed reservations from aborting other rows. Avoid overwriting saved data if all reservations fail.
- Set `activeId` to the saved survivor or first survivor. Empty means `activeId:null, drafting:true`. Preserve Relay's startup view. On first Browser display in `src/components/browser/browser-page.tsx`, activate only the selected restored row without stealing focus. Use a one-shot pending ID, clear it on explicit selection/close, and respect the store's `selection` counter so newer user input wins. Never await nested `ordered` calls. Background rows load only on selection or explicit reload.

## 3. Share one safe unload path

- In `src-tauri/src/browser.rs`, add async `browser_unload(ids: Vec<u32>)` returning confirmed unloaded IDs. Register in `src-tauri/src/main.rs`, add the non-Windows stub and typed `src/api.ts` wrapper. Deduplicate IDs. Run controller operations on the UI thread. Await callbacks off that thread.
- Extract shared checks and discard logic from `sleep_idle` and `finish_idle`. Manual requests bypass only the timer, including Never. Skip active, visible, pinned, missing, already unloaded, navigating, busy, audible or downloading tabs. Require the manual page check `SAFE_TO_UNLOAD` to return true: it refuses changed fields that are on screen, design mode and playing media, but not iframes, canvases, rich-text boxes or undrawn fields (`SAFE_TO_DISCARD` refused nearly every real site). Skip on error or timeout. Never fall back to suspension for manual requests.
- Recheck `Idle::valid`, generation, navigation, active ID, audio and downloads immediately before discard outside the WebView2 callback. Validate the URL with `web_url`. Retire the controller, retain the same ID and URL in `unloaded`, emit `browser-unloaded` once. Clear pending checks on every exit. Ignore late callbacks. Preserve existing automatic sleep behavior.

## 4. Add the sidebar menu

Wrap `BrowserTabRow` in `src/components/app-sidebar.tsx` with Relay's `ui/context-menu` and `ContextMenuTrigger asChild`. Suppress `TabHoverCards` while open. Preserve row animation, middle-click, close button and keyboard access. Exclude New Tab. Right-click must leave selection unchanged. Recheck the clicked ID at dispatch. Use store actions in this order.

| Label | Action |
| --- | --- |
| Reload | Queue `api.browser.command(id,"reload")`. Wake an unloaded target in place. Keep background tabs in the background. |
| Unload | Request unload for this ID. Disable for selected, pinned, loading or unloaded rows. Toast if skipped. |
| Duplicate | Reserve a fresh ID for the same valid URL, insert immediately after the source, show Browser and select the copy. Reuse openTab's selection guard. Leave the source untouched. |
| Close Tab | After a separator, call existing `closeTab(id)`. Preserve right-then-left selection. |

## 5. Add Unload Other Tabs

- Register `unloadOtherTabs` under Browser in `src/shortcuts.ts`, default `ctrl+shift+x`. In `src/App.tsx` handle only in Browser with a real foreground tab. Respect dialog, recording, repeat and composition guards. Leave Telegram strikethrough intact.
- For page focus extend `shortcut` and the accelerator handler in Rust, `BrowserKey` in `src/api.ts` and store `onKey`. Sync the effective binding to Rust on startup, rebind, reset and unbind. Consume only the matching chord once. Both routes call the same store action.
- Snapshot all other loaded IDs, including sleeping tabs. Prevent overlapping batches. Keep the foreground page and focus. Use confirmed results for one Sonner toast, e.g. “Unloaded 3 tabs”, “Unloaded 1 tab · 2 skipped” or “No tabs to unload”. Report IPC failure separately. Verify visibility over native content. If obscured, position the browser toast within exposed Relay chrome without hiding the page.

## Verify before marking complete

1. Extend `scripts/browser.test.mjs` for round trips, duplicate URLs, invalid rows before selection, malformed storage and final close. Extend Rust lifecycle tests for lazy reservation, manual unload with timers off, protected tabs, stale callbacks, counts and reactivation.
2. Run the [browser plan verification commands](relay-browser.md#verification) on Windows. Record actual pass, fail or unrun results.
3. Restart with A/B/A and B selected. Confirm order, titles, B selected and only B loaded on Browser entry. Switch, navigate, restart, then close all and restart empty. Try opening a link during startup.
4. Exercise all four actions on foreground, background and unloaded rows. Check hover dismissal, menu targeting, focus and wake-up. Test the shortcut from sidebar and page, rebind and disable it, check zero/partial counts, pinned tabs, audio, edits, downloads and rapid switching. Verify Telegram formatting still works.
5. Update only the corresponding Stage 2 boxes, progress log and next step in `relay-browser.md`. Report any unverified behavior.
