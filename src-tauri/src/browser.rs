//! Browser tabs: bare WebView2 controllers placed over the Browser page's content area.
//!
//! Each tab is a WebView2 controller made straight from `webview2-com`, not a Tauri webview, so a
//! page has no IPC channel to Relay's commands. Tabs run in the same WebView2 engine as Relay's
//! interface but in a profile of their own (`PROFILE`), so cookies, logins and cache never mix with
//! Relay's.
//!
//! WebView2 objects belong to the window's thread, so every tab lives in a thread-local on the
//! main thread and commands hop there with `run_on_main_thread`.
//!
//! Events to the interface: `browser-tab` (a tab's title, address, icon, loading and history),
//! `browser-opened` (a page opened a new tab), `browser-closed` (a page closed itself) and
//! `browser-key` (a Relay shortcut pressed while a page had focus), `browser-notification-opened` (a tab's
//! notification was clicked: see browser/notices.rs), `browser-menu` (a page's right-click
//! menu, to the menu layer only, which draws it in Relay's style: see menu_layer.rs) and `browser-unloaded`
//! (a tab out of sight long enough was unloaded; showing it again reloads its page).

#[cfg(windows)]
mod alt_keys;
mod find;
#[cfg(windows)]
mod notices;
#[cfg(windows)]
mod policy;
#[cfg(windows)]
pub mod site;
pub mod downloads;
mod zoom;
#[cfg(windows)]
mod youtube;
pub mod media;
#[cfg(windows)]
mod favicon;
#[cfg(all(test, windows))]
mod test_keys;
#[cfg(all(test, windows))]
#[path = "../tests/support/favicon_fixture.rs"]
mod favicon_fixture;

#[tauri::command]
pub async fn browser_clear(app: AppHandle, permissions_only: bool) -> Result<()> {
    #[cfg(windows)]
    return imp::clear(&app, permissions_only).await;
    #[cfg(not(windows))]
    Err(crate::error::msg("Browser unavailable"))
}

// The site card (site.rs). Each takes the tab only: the site is the one the tab is showing now.

/// What the card's first page shows for the tab's site.
#[tauri::command]
pub async fn browser_site_info(app: AppHandle, tab: u32) -> Result<SiteInfo> {
    #[cfg(windows)]
    return site::site_info(&app, tab).await;
    #[cfg(not(windows))]
    { let _ = (app, tab); Err(crate::error::msg("Browser unavailable")) }
}

/// The certificate behind the tab's connection, when Chromium reports it.
#[tauri::command]
pub async fn browser_site_certificate(app: AppHandle, tab: u32) -> Result<Option<Certificate>> {
    #[cfg(windows)]
    return site::site_certificate(&app, tab).await;
    #[cfg(not(windows))]
    { let _ = (app, tab); Err(crate::error::msg("Browser unavailable")) }
}

/// Sets one permission for the tab's site: `state` is "ask", "allow" or "block".
#[tauri::command]
pub async fn browser_set_site_permission(app: AppHandle, tab: u32, kind: String, state: String) -> Result<()> {
    #[cfg(windows)]
    return site::set_site_permission(&app, tab, kind, state).await;
    #[cfg(not(windows))]
    { let _ = (app, tab, kind, state); Err(crate::error::msg("Browser unavailable")) }
}

/// Puts every permission of the tab's site back to asking.
#[tauri::command]
pub async fn browser_reset_site_permissions(app: AppHandle, tab: u32) -> Result<()> {
    #[cfg(windows)]
    return site::reset_site_permissions(&app, tab).await;
    #[cfg(not(windows))]
    { let _ = (app, tab); Err(crate::error::msg("Browser unavailable")) }
}

/// Removes the cookies the tab's site is using.
#[tauri::command]
pub async fn browser_clear_site_cookies(app: AppHandle, tab: u32) -> Result<()> {
    #[cfg(windows)]
    return site::clear_site_cookies(&app, tab).await;
    #[cfg(not(windows))]
    { let _ = (app, tab); Err(crate::error::msg("Browser unavailable")) }
}

/// Settings > Browser: the tracking prevention level of every tab ("off", "basic", "balanced" or "strict").
#[tauri::command]
pub async fn browser_set_tracking_prevention(app: AppHandle, level: String) -> Result<()> {
    #[cfg(windows)]
    {
        let level = site::tracking_level(&level)?;
        return imp::run_wait(&app, move |_| imp::set_tracking(level)).await;
    }
    #[cfg(not(windows))]
    { let _ = (app, level); Err(crate::error::msg("Browser unavailable")) }
}

/// Settings > Browser: whether YouTube videos always open in theater mode.
#[tauri::command]
pub async fn browser_set_youtube_theater(app: AppHandle, enabled: bool) -> Result<()> {
    #[cfg(windows)]
    return imp::run_wait(&app, move |_| imp::set_youtube_theater(enabled)).await;
    #[cfg(not(windows))]
    { let _ = (app, enabled); Err(crate::error::msg("Browser unavailable")) }
}

#[tauri::command]
pub async fn browser_decide(app: AppHandle, request: u32, allow: bool, remember: Option<bool>) -> Result<()> {
    #[cfg(windows)]
    return imp::run_wait(&app, move |_| policy::answer(request, allow, remember.unwrap_or(true))).await;
    #[cfg(not(windows))]
    Err(crate::error::msg("Browser unavailable"))
}

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::error::Result;

/// Where a page goes, in physical pixels of the window's client area.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Bounds {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    #[serde(default)]
    pub radius: i32,
}

/// A gap in a page's top edge with rounded bottom corners, in physical pixels of the page.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Notch {
    pub x: i32,
    pub width: i32,
    pub height: i32,
    pub radius: i32,
}

impl Notch {
    /// How far in from each side its row `y` starts: up to and with every pixel its corner touches, so that the smooth
    /// line Relay draws round it is never cut into. (GDI's own rounded regions take off part of the line.)
    fn inset(&self, y: i32) -> i32 {
        let radius = self.radius.clamp(0, self.height.min(self.width / 2));
        // Of the row's two edges, the corner is widest at the upper one.
        let down = f64::from((y - (self.height - radius)).max(0));
        let radius = f64::from(radius);
        (radius - (radius * radius - down * down).max(0.0).sqrt()).floor() as i32
    }
}

/// A page on screen, and where: one, or two side by side (split tabs).
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Pane {
    pub tab: u32,
    #[serde(flatten)]
    pub bounds: Bounds,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TabInfo {
    pub id: u32,
    pub url: String,
    pub title: String,
    pub favicon: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub favicon_variants: Option<FaviconVariants>,
    pub loading: bool,
    pub can_go_back: bool,
    pub can_go_forward: bool,
    /// Why Relay blocked the page at `url` (its certificate), while the warning is up in its place.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocked: Option<String>,
    /// The warning can offer to open the page anyway.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub can_proceed: bool,
    /// The page's site is one the person opened in spite of its certificate.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub not_secure: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FaviconVariants {
    pub native: String,
    pub native_size: u32,
    pub original_size: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteInfo {
    pub host: String,
    /// "secure"; "blocked" when Relay stopped this site's certificate, "unsafe" when the person opened the site in
    /// spite of it (then `problem` says what's wrong with it); "failed" when the
    /// page didn't load at all, so there's no connection to vouch for.
    pub connection: &'static str,
    pub problem: Option<String>,
    /// Saved answers only: ("camera", "allow" | "block").
    pub permissions: Vec<(String, String)>,
    /// Cookies the page's address would send, grouped: (domain, how many).
    pub cookies: Vec<(String, u32)>,
    pub tracking: &'static str,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Certificate {
    pub issuer: String,
    pub subject: String,
    /// Seconds since 1970.
    pub valid_from: f64,
    pub valid_to: f64,
    pub protocol: String,
    pub cipher: String,
}

/// One row of a page's right-click menu, as WebView2 offers it (Back, Copy image, Inspect...).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MenuItem {
    pub id: i32,
    /// WebView2's name for the row (`back`, `copyImage`...): Relay picks its icon from it.
    pub name: String,
    pub label: String,
    /// `command`, `check`, `radio`, `separator` or `submenu`.
    pub kind: &'static str,
    pub enabled: bool,
    pub checked: bool,
    pub shortcut: String,
    pub children: Vec<MenuItem>,
}

/// A row of one of Relay's own row menus (a sidebar tab's, a Library row's), as the interface lists it.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MenuRow {
    pub id: i32,
    pub name: String,
    pub label: String,
    pub enabled: bool,
    #[serde(default)]
    pub separator: bool,
    /// Not empty: the row opens a submenu of these.
    #[serde(default)]
    pub children: Vec<MenuRow>,
}

impl From<MenuRow> for MenuItem {
    fn from(r: MenuRow) -> Self {
        let kind = if r.separator {
            "separator"
        } else if r.children.is_empty() {
            "command"
        } else {
            "submenu"
        };
        let children = r.children.into_iter().map(MenuItem::from).collect();
        Self { id: r.id, name: r.name, label: r.label, kind, enabled: r.enabled, checked: false, shortcut: String::new(), children }
    }
}

/// A page's right-click menu, for the menu layer to draw in Relay's own style, in a window above the
/// live page (menu_layer.rs): the page is never covered or swapped for a picture while it's open.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TabMenu {
    pub request: u32,
    /// Where it was asked for, in physical pixels of the window's client area: the pointer's tip for a
    /// right-click, so the menu opens to its bottom right.
    pub x: i32,
    pub y: i32,
    pub items: Vec<MenuItem>,
    /// Set on a picture with a web address: Save Image to Bookmarks.
    pub save_image: Option<SaveImage>,
    /// A row's menu in the sidebar (Relay's rows), not the page's: chosen rows go back to the interface.
    pub sidebar: bool,
}

/// The layer has just come up: a page already in fullscreen is named in it.
pub fn layer_ready(app: &AppHandle) {
    let _ = imp::run(app, |app| imp::notice_fullscreen(app));
}

/// A page is on screen: what Relay draws in its own window would be hidden beneath it (menu_layer.rs
/// `browser_layer_show` asks this for things that only need the layer over a page).
pub fn page_shown() -> bool {
    TAB_SHOWN.load(std::sync::atomic::Ordering::Relaxed)
}

/// The right-click menu of a row in the sidebar (a tab's, or with no `tab` a Library row's), drawn in the same
/// layer as a page's, so the page beneath stays live and uncovered. False when the layer isn't ready: the
/// interface draws the menu itself. A chosen row comes back to the main window as `browser-row-menu`
/// (`key`, row id). A tab's menu goes when its tab does.
#[tauri::command]
pub async fn browser_row_menu(app: AppHandle, key: u32, tab: Option<u32>, x: i32, y: i32, rows: Vec<MenuRow>) -> Result<bool> {
    imp::run_wait(&app, move |app| imp::row_menu(app, key, tab, x, y, rows)).await
}

/// Deletes what the site `url` is on has stored: its cookies, and its local storage, databases and workers.
#[tauri::command]
pub async fn browser_forget_site(app: AppHandle, url: String) -> Result<()> {
    #[cfg(windows)]
    return imp::forget_site(&app, &url).await;
    #[cfg(not(windows))]
    { let _ = (app, url); Err(crate::error::msg("Browser unavailable")) }
}

/// The origins a page's site can have stored things under: http and https, with and without `www.`.
#[cfg_attr(not(windows), allow(dead_code))]
fn site_origins(url: &str) -> Result<Vec<String>> {
    let url = web_url(url)?;
    let host = url.host_str().ok_or_else(|| crate::error::msg("Not a web address."))?;
    let port = url.port().map(|p| format!(":{p}")).unwrap_or_default();
    let mut hosts = vec![host.strip_prefix("www.").unwrap_or(host).to_string()];
    if url.domain().is_some_and(|d| d.contains('.')) {
        hosts.push(format!("www.{}", hosts[0]));
    }
    Ok(hosts.iter().flat_map(|h| ["https", "http"].map(|scheme| format!("{scheme}://{h}{port}"))).collect())
}

/// The interface's answer to `browser-menu`: the row chosen, or `None` when the menu closed. The layer's page
/// plays the menu's exit and takes it off the layer itself (menu_layer.rs `browser_layer_frames`).
#[tauri::command]
pub async fn browser_menu_choose(app: AppHandle, request: u32, command: Option<i32>, save: bool, restore: bool) -> Result<()> {
    imp::run_wait(&app, move |app| imp::menu_choose(app, request, command, save, restore)).await
}

#[cfg(windows)]
pub fn cancel_layer() {
    imp::cancel_menu(None);
}

/// The menu layer has drawn menu `request` (it's on screen, over the page): from now on only the long
/// timeout can cancel it.
#[tauri::command]
pub async fn browser_menu_shown(app: AppHandle, request: u32) -> Result<()> {
    imp::run_wait(&app, move |_| imp::menu_shown(request)).await
}

/// Save Image to Bookmarks, chosen on a picture in a page: the picture, the page it's on, and where
/// the picture links to (a post in a feed), if anywhere.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveImage {
    pub image: String,
    pub page: String,
    pub link: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    pub id: u32,
    pub opener: u32,
    /// Opened with a middle click, which Settings can have open behind the page.
    pub middle: bool,
}

/// Only web addresses: no `file:`, `javascript:`, `data:` or app schemes from Relay's side.
pub(crate) fn web_url(url: &str) -> Result<url::Url> {
    let parsed = url::Url::parse(url).map_err(|_| crate::error::msg("That isn't a web address."))?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(crate::error::msg("Remove credentials from the web address."));
    }
    match parsed.scheme() {
        "http" | "https" => Ok(parsed),
        _ => Err(crate::error::msg("Only http and https addresses open in a tab.")),
    }
}

/// Reserve the ID before starting WebView2, so the UI can register the tab first.
#[tauri::command]
pub async fn browser_open(app: AppHandle, url: String) -> Result<u32> {
    let url = web_url(&url)?;
    imp::open(&app, url.as_str()).await
}

#[tauri::command]
pub async fn browser_unload(app: AppHandle, ids: Vec<u32>) -> Result<Vec<u32>> {
    imp::unload(&app, ids).await
}

#[tauri::command]
pub async fn browser_shortcuts(app: AppHandle, bindings: std::collections::HashMap<String, String>) -> Result<()> {
    imp::run_wait(&app, move |_| imp::set_shortcuts(bindings)).await
}


#[tauri::command]
pub async fn browser_navigate(app: AppHandle, id: u32, url: String) -> Result<()> {
    let url = web_url(&url)?;
    imp::run_wait(&app, move |app| imp::navigate(app, id, url.as_str())).await
}

/// `back`, `forward`, `reload`, `stop`, or `proceed` (from a certificate warning, to the page anyway).
#[tauri::command]
pub async fn browser_command(app: AppHandle, id: u32, action: String) -> Result<()> {
    imp::run_wait(&app, move |app| imp::command(app, id, &action)).await
}

/// `in`, `out` or `reset` for the tab's page zoom, which its site remembers.
#[tauri::command]
pub async fn browser_zoom(app: AppHandle, id: u32, action: String) -> Result<()> {
    imp::run_wait(&app, move |app| imp::zoom(app, id, &action)).await
}

/// Searches the page of `tab`, on screen, for `text` (browser/find.rs). Sent by the find bar as it opens, with
/// no text, and as it's typed in.
#[tauri::command]
pub async fn browser_find(app: AppHandle, tab: u32, text: String) -> Result<()> {
    #[cfg(windows)]
    return imp::run_wait(&app, move |app| find::search(app, tab, &text)).await;
    #[cfg(not(windows))]
    {
        let _ = (app, tab, text);
        Ok(())
    }
}

/// The next match in `tab`'s page, or the one before (`back`).
#[tauri::command]
pub async fn browser_find_step(app: AppHandle, tab: u32, back: bool) -> Result<()> {
    #[cfg(windows)]
    return imp::run_wait(&app, move |_| {
        find::step(Some(tab), back);
        Ok(())
    })
    .await;
    #[cfg(not(windows))]
    {
        let _ = (app, tab, back);
        Ok(())
    }
}

/// The find bar was closed: the keyboard goes back to the page.
#[tauri::command]
pub async fn browser_find_close(app: AppHandle, tab: u32) -> Result<()> {
    #[cfg(windows)]
    return imp::run_wait(&app, move |_| {
        find::close(tab);
        Ok(())
    })
    .await;
    #[cfg(not(windows))]
    {
        let _ = (app, tab);
        Ok(())
    }
}

/// Relay's shortcuts work in the menu layer too, while something in it has the keyboard (the find bar).
#[cfg(windows)]
pub fn layer_keys(app: &AppHandle, window: &tauri::WebviewWindow) {
    let app = app.clone();
    let _ = window.with_webview(move |w| imp::layer_keys(&app, &w.controller()));
}

/// Makes `id` the tab in front; `focus` moves keyboard focus into the page. `alone`: it isn't half of a
/// split. `background` is the page area's colour, which a tab shows until its first page has loaded.
#[tauri::command]
pub async fn browser_activate(app: AppHandle, id: u32, focus: bool, alone: bool, background: Option<[u8; 3]>) -> Result<()> {
    imp::run_wait(&app, move |app| {
        if let Some(rgb) = background {
            imp::set_loading_background(rgb);
        }
        imp::activate(app, id, focus, alone)
    })
    .await
}

/// Loads `id`'s page if it's unloaded, without bringing it to the front: the other half of a split.
#[tauri::command]
pub async fn browser_wake(app: AppHandle, id: u32, background: Option<[u8; 3]>) -> Result<()> {
    imp::run_wait(&app, move |app| {
        if let Some(rgb) = background {
            imp::set_loading_background(rgb);
        }
        imp::wake(app, id, None, false)
    })
    .await
}

#[tauri::command]
pub async fn browser_close(app: AppHandle, id: u32) -> Result<()> {
    imp::run_wait(&app, move |_| imp::close(id)).await
}

/// The pages on screen and where; none hides them. Position samples can arrive out of order. Hides are
/// serialized by the shell.
#[tauri::command]
pub async fn browser_layout(app: AppHandle, panes: Vec<Pane>, sequence: Option<u64>) -> Result<()> {
    imp::run_wait(&app, move |_| imp::layout(panes, sequence)).await
}

/// Cuts a notch in the top edge of tab `id`'s page, or fills it in: what Relay draws there shows, and takes the mouse.
#[tauri::command]
pub async fn browser_notch(app: AppHandle, id: u32, notch: Option<Notch>) -> Result<()> {
    imp::run_wait(&app, move |_| imp::notch(id, notch)).await
}

/// Relay's own webview's launch arguments (tauri.conf.json's `additionalBrowserArgs`, wry's defaults plus
/// one): every window on Relay's webview data must start with the same ones, or WebView2 won't open it.
/// Browser tabs run in this same engine (their own profile), so they start with these too; SmartScreen,
/// which wry's defaults turn off, stays on.
/// `--force-color-profile=srgb` draws colours as they are, not converted for the screen's colour profile,
/// as Firefox does and as web pages in tabs show: on a wide-gamut screen the window strip in a site's
/// colour then matches the site.
/// `SpareRendererForSitePerProcess` keeps one page process started and waiting, as Edge does and WebView2
/// doesn't by itself: a page on another site needs a process of its own, and otherwise waits for it to start
/// (about 35ms to first paint, for about 15 MB). Not documented for WebView2; one that ignores it is only slower.
pub const WEBVIEW_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI --enable-features=SpareRendererForSitePerProcess --force-color-profile=srgb";

/// Relay's engine's scroll bars (tauri.conf.json's `scrollBarStyle`), which every window on it must
/// match like WEBVIEW_ARGS: pages' bars float over the page, thin until pointed at, instead of taking
/// ~17px of its width. Relay's own CSS bars draw on top. Older runtimes keep the classic bars.
pub const SCROLL_BAR_STYLE: tauri::webview::ScrollBarStyle = tauri::webview::ScrollBarStyle::FluentOverlay;

/// A colour reading: the most common colour and how much of the strip it covers (0–1).
#[derive(Serialize)]
pub struct TopColor {
    rgb: [u8; 3],
    share: f32,
}

/// The most common colour along the top of tab `id`'s visible page (a 24px strip), for the window strip
/// to take on as Zen does; `None` when it can't be read (a hidden or closed tab).
#[tauri::command]
pub async fn browser_top_color(app: AppHandle, id: u32) -> Result<Option<TopColor>> {
    imp::top_color(&app, id).await
}

/// A picture (JPEG) of tab `id`'s page as it is on screen, for Relay to show in its place while something of
/// Relay's covers it. Empty when the page isn't showing, or takes too long to answer to wait for.
#[tauri::command]
pub async fn browser_still(app: AppHandle, id: u32) -> Result<tauri::ipc::Response> {
    Ok(tauri::ipc::Response::new(imp::still(&app, id).await?))
}

/// Sends tab `id`'s page to `frames` as it changes (JPEGs), so what moves on it keeps moving in its picture
/// while it's covered. Runs until `browser_live_stop` is given the channel's id.
#[tauri::command]
pub async fn browser_live(app: AppHandle, id: u32, frames: tauri::ipc::Channel<tauri::ipc::Response>) -> Result<()> {
    imp::run_wait(&app, move |app| imp::live(app, id, frames)).await
}

#[tauri::command]
pub async fn browser_live_stop(app: AppHandle, stream: u32) -> Result<()> {
    imp::run_wait(&app, move |_| imp::live_stop(stream)).await
}

/// The most common colour along the top `rows` of an image, bucketed to 5 bits a channel and averaged
/// within the bucket (Zen's `commonColor`), so anti-aliasing and noise don't pull it off the page's
/// real colour, and its share. Every other pixel across is plenty.
pub(crate) fn common_color(picture: &[u8], rows: u32) -> Option<TopColor> {
    let img = image::load_from_memory(picture).ok()?.into_rgb8();
    // One slot per 15-bit colour: count and channel sums.
    let mut buckets = vec![[0u32; 4]; 1 << 15];
    let mut total = 0u32;
    for y in 0..rows.min(img.height()) {
        for x in (0..img.width()).step_by(2) {
            let [r, g, b] = img.get_pixel(x, y).0;
            let e = &mut buckets[((r as usize >> 3) << 10) | ((g as usize >> 3) << 5) | (b as usize >> 3)];
            e[0] += 1;
            e[1] += r as u32;
            e[2] += g as u32;
            e[3] += b as u32;
            total += 1;
        }
    }
    let [n, r, g, b] = buckets.into_iter().max_by_key(|e| e[0]).filter(|e| e[0] > 0)?;
    Some(TopColor { rgb: [(r / n) as u8, (g / n) as u8, (b / n) as u8], share: n as f32 / total as f32 })
}

/// Something of Relay's own (a dialog, the command bar, one of Relay's menus) is over the page, or no
/// longer is. The page then goes beneath Relay's webview rather than being hidden: it stays rendered, so
/// it comes back without a blank frame. Answers once the page has moved. (A page's own right-click menu
/// never covers it: it shows in the menu layer, above the page.)
#[tauri::command]
pub async fn browser_cover(app: AppHandle, covered: bool) -> Result<()> {
    imp::run_wait(&app, move |app| imp::cover(app, covered)).await
}

/// How long a tab out of sight waits before it's put to sleep (suspended) and before it's unloaded,
/// in minutes; `None` for never (Settings > Browser).
#[tauri::command]
pub async fn browser_set_sleep(app: AppHandle, sleep_minutes: Option<u32>, unload_minutes: Option<u32>) -> Result<()> {
    imp::run_wait(&app, move |_| imp::set_sleep(sleep_minutes, unload_minutes)).await
}

/// The window moved or changed size: pages' own pop-ups (a `<select>`'s list) follow it, and so does the
/// idle menu layer.
pub fn window_moved(app: &AppHandle) {
    let _ = imp::run(app, |_| imp::moved());
}

/// The window is asked to close. True when a page is in fullscreen: that ends first and the window closes
/// after it, so the size and place saved for the next launch (at close) are Relay's own, not the monitor's.
pub fn close_after_fullscreen(app: &AppHandle) -> bool {
    if !imp::in_fullscreen() {
        return false;
    }
    let app = app.clone();
    // (Not from inside the window's own close event.)
    tauri::async_runtime::spawn(async move {
        let _ = imp::run_wait(&app, |_| imp::end_fullscreen()).await;
        if let Some(window) = tauri::Manager::get_webview_window(&app, "main") {
            let _ = window.close();
        }
    });
    true
}

/// Relay's interface started loading a document (a reload too, before any of its scripts run): the
/// tabs of the one before are closed (`imp::reset`).
pub fn interface_loading(app: &AppHandle) {
    let _ = imp::run(app, |_| {
        imp::reset();
        Ok(())
    });
}

/// Puts tabs that have been out of sight for a while to sleep, or unloads them, every minute.
pub fn spawn_sleeper(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(60));
        loop {
            tick.tick().await;
            let _ = imp::run(&app, |app| imp::sleep_idle(app));
        }
    });
}

/// Gets the first blank tab ready (`imp::prepare_blank`) once Relay's own start is out of the way.
pub fn spawn_blank(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(4)).await;
        let _ = imp::run(&app, imp::prepare_blank);
    });
}

static FOLLOW_SCROLL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
pub fn browser_watch_scroll(enabled: bool) {
    FOLLOW_SCROLL.store(enabled, std::sync::atomic::Ordering::Relaxed);
}

pub fn spawn_scroll_watch(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_millis(160));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tick.tick().await;
            if FOLLOW_SCROLL.load(std::sync::atomic::Ordering::Relaxed) && TAB_SHOWN.load(std::sync::atomic::Ordering::Relaxed) {
                let _ = imp::run(&app, |app| imp::watch_scroll(app));
            }
        }
    });
}

/// Tells the interface when the pointer is just under a split page's strip (`browser-near-strip`, the tab or null): it's
/// over the page there, whose mouse events never reach Relay. Looks only while a split is on screen.
pub fn spawn_near_strip_watch(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            let split = SPLIT_SHOWN.load(std::sync::atomic::Ordering::Relaxed);
            let _ = imp::watch_near_strip(&app, split);
            tokio::time::sleep(std::time::Duration::from_millis(if split { 40 } else { 400 })).await;
        }
    });
}

/// How far under its strip counts, in CSS pixels: a little past the grip.
const NEAR_STRIP: f64 = 28.0;

/// The page whose top `reach` pixels the point is in.
fn near_strip(panes: &[Pane], reach: i32, x: i32, y: i32) -> Option<u32> {
    let within = |b: Bounds| (b.x..b.x + b.width).contains(&x) && (b.y..b.y + reach.min(b.height)).contains(&y);
    panes.iter().find(|p| within(p.bounds)).map(|p| p.tab)
}

/// Whether two pages side by side are on screen (kept by `apply`).
static SPLIT_SHOWN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Whether a tab is on screen (kept by `apply`), read off the main thread by the scroll watch.
static TAB_SHOWN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(windows)]
mod imp {
    use std::cell::RefCell;
    use std::collections::{HashMap, VecDeque};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicI64, AtomicU32, Ordering};
    use std::time::{Duration, Instant};

    use tauri::{AppHandle, Emitter, Manager};
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::*;
    use windows::core::{Interface, BOOL, HSTRING, PWSTR};
    use windows::Win32::Foundation::{E_ACCESSDENIED, E_POINTER, HWND, RECT};

    use super::{favicon, Bounds, MenuItem, Pane, Opened, SaveImage, TabInfo, TabMenu};
    use crate::error::{msg, Result};

    const SLEEP_AFTER: Duration = Duration::from_secs(5 * 60);

    static NEXT_ID: AtomicU32 = AtomicU32::new(1);

    struct Tab {
        /// The tab's own child window: raised above Relay's webview when it shows, since a
        /// controller made straight in the main window lands beneath Relay's interface.
        host: HWND,
        shape: Option<(i32, i32, i32)>,
        notch: Option<super::Notch>,
        controller: ICoreWebView2Controller,
        webview: ICoreWebView2,
        visible: bool,
        /// Asked to use less memory, until it shows again (see `spare_memory`).
        low_memory: bool,
        /// When it was last hidden, while it's out of sight.
        hidden_since: Option<Instant>,
        /// Suspended, until it shows again.
        asleep: bool,
        checking: bool,
        safe_at_sleep: bool,
        /// Its page has an element in fullscreen (a video, as a rule).
        fullscreen: bool,
    }

    /// A page's element in fullscreen. WebView2 makes the element fill its tab and leaves the rest to the
    /// app: Relay's own window goes fullscreen, and the tab covers all of it. Only ever the page in front:
    /// anything that takes it from there ends it (`leave_fullscreen`). The page beside it is hidden meanwhile.
    struct Fullscreen {
        tab: u32,
        window: tauri::WebviewWindow,
        /// Where the page is meanwhile: the window's whole client area.
        area: Bounds,
        /// Where the pages sat before, and go back to at once; the interface's own answer follows.
        before: Vec<Pane>,
    }

    /// A controller made before any tab needs it, so a new tab doesn't wait for one: hidden, on about:blank,
    /// with no id and none of a tab's events until `create_tab` takes it. Let go once nobody has browsed for
    /// `SLEEP_AFTER` (`release_blank`); the next page to load gets another ready.
    struct Blank {
        serial: u32,
        host: HWND,
        controller: ICoreWebView2Controller,
        webview: ICoreWebView2,
        background: COREWEBVIEW2_COLOR,
    }

    impl Blank {
        fn close(self) {
            // SAFETY: main thread, and no tab has this controller or its host.
            unsafe {
                let _ = self.controller.Close();
                windows_sys::Win32::UI::WindowsAndMessaging::DestroyWindow(self.host.0 as _);
            }
        }
    }

    /// Short-lived candidate from the controller's own network response stream.
    struct IconResponse {
        uri: String,
        response: Option<ICoreWebView2WebResourceResponseView>,
        expires: Option<Instant>,
        seen: Instant,
    }

    /// One entry for each live or starting controller. The generation survives navigations
    /// but changes on every wake. Dropping this entry invalidates all its callbacks.
    struct Instance {
        generation: u32,
        url: String,
        navigation: Option<u64>,
        /// Where the navigation in flight is headed (its last redirect): a download from there ends it.
        navigation_uri: String,
        queued: Option<String>,
        icon: Option<Arc<favicon::Icon>>,
        icon_native: Option<Arc<favicon::Icon>>,
        /// What the tab showed before, still shown while its new icon is read, so the icon never blinks away between the two.
        icon_kept: Option<(String, Option<super::FaviconVariants>)>,
        icon_version: u32,
        icon_uri: String,
        icon_site: String,
        icon_selected: bool,
        icon_requested: bool,
        icon_recovery: bool,
        icon_recovery_reading: bool,
        icon_original_verified: bool,
        icon_cached: bool,
        icon_cache_until: Option<Instant>,
        icon_responses: VecDeque<IconResponse>,
        downloads: Vec<ICoreWebView2DownloadOperation>,
        /// The site whose zoom the page shows now: changes made before the page has its site's zoom are
        /// the browser's own reset on a new site, not the user's.
        zoom_host: String,
        /// That site's zoom as last seen, to tell which way a change went.
        zoom_last: f64,
        /// The page whose certificate Relay refused during the navigation in flight.
        refused: Option<Refused>,
        /// What the last page's certificate Relay refused says, for the warning's View Certificate.
        refused_certificate: Option<super::Certificate>,
        /// The page Relay blocked for its certificate, until another one loads or the person goes back.
        /// WebView2 leaves the page before it in place (or nothing, in a new tab): the warning shows over that.
        blocked: Option<Refused>,
        /// Where the last navigation was headed when it failed (no connection, a name that doesn't resolve...), until the next one starts.
        load_failed: Option<String>,
        /// The tab still shows `loading_background`, not white, behind its page.
        loading_background: bool,
    }

    impl Instance {
        fn complete(&mut self, navigation: u64) {
            if self.navigation == Some(navigation) {
                self.navigation = None;
            }
        }

        fn reset_icon_navigation(&mut self) {
            // Invalidate work from the previous document but leave its displayed
            // icon until the browser identifies the new document's favicon.
            self.icon_version = self.icon_version.wrapping_add(1);
            self.icon_uri.clear();
            self.icon_site.clear();
            self.icon_selected = false;
            self.icon_requested = false;
            self.icon_recovery = false;
            self.icon_recovery_reading = false;
            self.icon_original_verified = false;
            self.icon_cached = false;
            self.icon_cache_until = None;
            self.icon_responses.clear();
        }

        fn original_icon_response(&mut self) -> Option<(Option<ICoreWebView2WebResourceResponseView>, bool)> {
            if self.icon_uri.is_empty() || self.icon_requested { return None; }
            self.prune_icon_responses();
            let index = self.icon_responses.iter().rposition(|response| response.uri == self.icon_uri)?;
            self.icon_requested = true;
            let candidate = self.icon_responses.remove(index)?;
            self.icon_cache_until = candidate.expires;
            // A new observed response overrides any previously remembered frame,
            // even if the URI or smaller raster happens to be identical.
            favicon::forget_original(&self.icon_site, &self.icon_uri);
            let invalidated = self.icon_cached;
            if invalidated {
                self.icon = self.icon_native.clone();
                self.icon_cached = false;
            }
            Some((candidate.response, invalidated))
        }

        fn prune_icon_responses(&mut self) {
            self.icon_responses.retain(|r| r.seen.elapsed() < Duration::from_secs(10));
        }

        /// The icon the interface shows, and its variants.
        fn shown_icon(&self) -> Option<(String, Option<super::FaviconVariants>)> {
            self.icon.as_ref().map(|icon| (icon.data.clone(), self.icon_variants())).or_else(|| self.icon_kept.clone())
        }

        /// Drops the last icon to make way for a new one, which is still to be read.
        fn replace_icon(&mut self) {
            self.icon_kept = self.shown_icon();
            self.icon = None;
            self.icon_native = None;
        }

        fn icon_variants(&self) -> Option<super::FaviconVariants> {
            let best = self.icon.as_ref()?;
            let native = self.icon_native.as_ref()?;
            (native.size >= 16 && native.size < best.size).then(|| super::FaviconVariants {
                native: native.data.clone(), native_size: native.size, original_size: best.size,
            })
        }
    }

    type Pending = Box<dyn FnOnce(&AppHandle, &ICoreWebView2Environment)>;

    /// A page whose certificate Relay refused.
    #[derive(Clone)]
    struct Refused {
        url: String,
        problem: String,
        /// The certificate, if the person may open the page in spite of it.
        certificate: Option<String>,
        /// The engine's own error page took the place of the page before (it refused even what the person allowed).
        replaced: bool,
    }

    #[derive(Default)]
    struct Browser {
        env: Option<ICoreWebView2Environment>,
        /// Work waiting for the environment, which is made once, on the first tab.
        waiting: Option<Vec<Pending>>,
        tabs: HashMap<u32, Tab>,
        /// The next new tab's controller, and whether one is being made.
        blank: Option<Blank>,
        making_blank: bool,
        /// When a tab was last opened or brought to the front, or the page in front last loaded.
        browsed: Option<Instant>,
        instances: HashMap<u32, Instance>,
        /// The tab in front: of two side by side, the one last clicked in or chosen.
        active: Option<u32>,
        /// Certificates the person chose to open a site in spite of. Never saved: Relay blocks them again once restarted,
        /// as WebView2 does (it keeps the same answers, for as long as its own process runs).
        exceptions: super::policy::Exceptions,
        focus: Option<u32>,
        /// The pages the interface shows and where, or none. In fullscreen it's otherwise: see `on_screen`.
        panes: Vec<Pane>,
        layout_sequence: u64,
        fullscreen: Option<Fullscreen>,
        /// Something of Relay's is over the page: it sits beneath Relay's webview (`cover`).
        covered: bool,
        /// Unloaded tabs: their page is gone and only the address is kept, to load again on showing.
        unloaded: HashMap<u32, String>,
        /// The rebindable shortcuts that work with a page in focus (`REBINDABLE`), as the interface last sent them.
        shortcuts: Vec<(&'static str, String)>,
        /// Settings > Browser; `None` before Relay's interface sends them (then the defaults).
        sleep_after: Option<Option<Duration>>,
        /// As `sleep_after`, but never by default: unloading loses a tab's history and may lose work.
        unload_after: Option<Option<Duration>>,
        /// Settings > Browser: the tracking prevention level for every tab, once the interface has sent it.
        tracking: Option<COREWEBVIEW2_TRACKING_PREVENTION_LEVEL>,
        /// What a new tab shows until its first page has loaded: the page area's colour, as last sent.
        loading_background: Option<COREWEBVIEW2_COLOR>,
    }

    /// WebView2's own default, which pages that set no background are written for.
    const PAGE_WHITE: COREWEBVIEW2_COLOR = COREWEBVIEW2_COLOR { A: 255, R: 255, G: 255, B: 255 };

    impl Browser {
        fn start(&mut self, id: u32, url: String) -> u32 {
            static NEXT: AtomicU32 = AtomicU32::new(1);
            let generation = NEXT.fetch_add(1, Ordering::Relaxed);
            self.instances.insert(
                id,
                Instance { generation, url, navigation: None, navigation_uri: String::new(), queued: None, icon: None, icon_native: None, icon_kept: None, icon_version: 0, icon_uri: String::new(), icon_site: String::new(), icon_selected: false, icon_requested: false, icon_recovery: false, icon_recovery_reading: false, icon_original_verified: false, icon_cached: false, icon_cache_until: None, icon_responses: VecDeque::new(), downloads: Vec::new(), zoom_host: String::new(), zoom_last: 1.0, refused: None, refused_certificate: None, blocked: None, load_failed: None, loading_background: false },
            );
            generation
        }

        fn current(&self, id: u32, generation: u32) -> bool {
            self.instances.get(&id).is_some_and(|i| i.generation == generation)
        }

        /// The pages on screen and where. A page in fullscreen covers the window, so it's the only one.
        fn on_screen(&self) -> Vec<Pane> {
            match &self.fullscreen {
                Some(f) if self.panes.iter().any(|p| p.tab == f.tab) => vec![Pane { tab: f.tab, bounds: f.area }],
                _ => self.panes.clone(),
            }
        }

        /// Where tab `id`'s page is, if it's on screen.
        fn placed(&self, id: u32) -> Option<Bounds> {
            self.on_screen().iter().find(|p| p.tab == id).map(|p| p.bounds)
        }

        fn retire(&mut self, id: u32) -> Option<Tab> {
            if self.active == Some(id) {
                self.active = None;
                self.focus = None;
            }
            self.instances.remove(&id);
            self.unloaded.remove(&id);
            self.tabs.remove(&id)
        }
    }

    thread_local! {
        static BROWSER: RefCell<Browser> = RefCell::new(Browser::default());
    }

    /// Runs `f` on the main thread, where the tabs live.
    pub fn run(app: &AppHandle, f: impl FnOnce(&AppHandle) -> Result<()> + Send + 'static) -> Result<()> {
        let handle = app.clone();
        app.run_on_main_thread(move || {
            if let Err(e) = f(&handle) {
                eprintln!("browser: {e}");
            }
        })
        .map_err(|e| msg(e.to_string()))
    }

    /// Runs `f` on the main thread and waits for it: for changes the interface times its drawing by.
    pub async fn run_wait<T: Send + 'static>(app: &AppHandle, f: impl FnOnce(&AppHandle) -> Result<T> + Send + 'static) -> Result<T> {
        let (done, wait) = tokio::sync::oneshot::channel();
        let handle = app.clone();
        app.run_on_main_thread(move || {
            let _ = done.send(f(&handle));
        })
        .map_err(|e| msg(e.to_string()))?;
        wait.await.map_err(|e| msg(e.to_string()))?
    }

    fn with<R>(f: impl FnOnce(&mut Browser) -> R) -> R {
        BROWSER.with(|b| f(&mut b.borrow_mut()))
    }

    pub(super) fn tab_parts(id: u32) -> Option<(ICoreWebView2Controller, ICoreWebView2)> {
        with(|b| b.tabs.get(&id).map(|t| (t.controller.clone(), t.webview.clone())))
    }

    pub(super) fn environment() -> Option<ICoreWebView2Environment> {
        with(|b| b.env.clone())
    }

    /// The generation of tab `id`'s page, if it's on screen with nothing over it.
    pub(super) fn on_screen_generation(id: u32) -> Option<u32> {
        let generation = with(|b| b.instances.get(&id).map(|i| i.generation))?;
        foreground(id, generation, false).then_some(generation)
    }

    /// Gives the keyboard to tab `id`'s page.
    pub(super) fn focus_page(id: u32) {
        if let Some((controller, _)) = tab_parts(id) {
            // SAFETY: main thread.
            let _ = unsafe { controller.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC) };
        }
    }

    /// Calls `then` with the tabs' environment, making it first if need be.
    fn with_env(app: &AppHandle, then: Pending) -> Result<()> {
        enum Next {
            Ready(ICoreWebView2Environment),
            Queued,
            Create,
        }
        let mut then = Some(then);
        let next = with(|b| {
            if let Some(env) = &b.env {
                Next::Ready(env.clone())
            } else if let Some(waiting) = &mut b.waiting {
                waiting.push(then.take().unwrap());
                Next::Queued
            } else {
                b.waiting = Some(vec![then.take().unwrap()]);
                Next::Create
            }
        });
        match next {
            Next::Ready(env) => {
                (then.take().unwrap())(app, &env);
                Ok(())
            }
            Next::Queued => Ok(()),
            Next::Create => {
                let result = create_env(app);
                if result.is_err() {
                    let pending = with(|b| b.waiting.take());
                    drop(pending);
                }
                result
            }
        }
    }

    /// The tabs' profile inside Relay's own WebView2 engine. One engine (one manager, GPU, network
    /// and storage process) runs Relay's interface and every tab; this profile keeps the tabs'
    /// cookies, logins, cache, permissions and downloads apart from the interface's own profile, and
    /// clearing browser data clears only it.
    const PROFILE: &str = "browser";

    /// Takes Relay's own engine from the main window's webview, for the tabs. Tauri made it with
    /// Relay's launch arguments (WEBVIEW_ARGS: SmartScreen stays on) and floating scroll bars.
    /// Tauri's IPC, init scripts and custom schemes belong to its own webviews, not the engine, so a
    /// controller made here gets none of them.
    fn create_env(app: &AppHandle) -> Result<()> {
        let window = app.get_webview_window("main").ok_or_else(|| msg("Relay's window isn't open."))?;
        let handle = app.clone();
        window
            .with_webview(move |w| {
                // SAFETY: on the webview's own thread, as `with_webview` guarantees.
                let env = unsafe { w.controller().CoreWebView2().and_then(|v| v.cast::<ICoreWebView2_2>()).and_then(|v| v.Environment()) };
                let waiting = with(|b| {
                    if let Ok(env) = &env {
                        b.env = Some(env.clone());
                    }
                    b.waiting.take().unwrap_or_default()
                });
                match env {
                    Ok(env) => waiting.into_iter().for_each(|f| f(&handle, &env)),
                    Err(e) => {
                        eprintln!("browser: couldn't reach WebView2: {e}");
                        // Dropped outside `with`: each one's guard reports its tab as failed.
                        drop(waiting);
                    }
                }
            })
            .map_err(|e| msg(format!("Couldn't start the browser: {e}")))
    }

    /// Makes a controller in the tabs' profile, never Relay's own. A runtime too old for named
    /// profiles refuses here instead of falling back to Relay's profile. `background` is set before the
    /// controller exists: set afterwards, its first frame can still be white.
    unsafe fn create_controller(
        env: &ICoreWebView2Environment,
        hwnd: HWND,
        background: Option<COREWEBVIEW2_COLOR>,
        handler: &ICoreWebView2CreateCoreWebView2ControllerCompletedHandler,
    ) -> windows::core::Result<()> {
        let env = env.cast::<ICoreWebView2Environment10>()?;
        let options = env.CreateCoreWebView2ControllerOptions()?;
        options.SetProfileName(&HSTRING::from(PROFILE))?;
        options.SetIsInPrivateModeEnabled(false)?;
        if let (Some(color), Ok(options)) = (background, options.cast::<ICoreWebView2ControllerOptions3>()) {
            options.SetDefaultBackgroundColor(color)?;
        }
        env.CreateCoreWebView2ControllerWithOptions(hwnd, &options, handler)
    }

    /// The webview's profile, checked to be the tabs' one before anything uses it.
    pub(super) unsafe fn tab_profile(webview: &ICoreWebView2) -> windows::core::Result<ICoreWebView2Profile> {
        let profile = webview.cast::<ICoreWebView2_13>()?.Profile()?;
        let mut name = PWSTR::null();
        profile.ProfileName(&mut name)?;
        let mut private = BOOL::default();
        profile.IsInPrivateModeEnabled(&mut private)?;
        if take_pwstr(name) != PROFILE || private.as_bool() {
            return Err(E_ACCESSDENIED.into());
        }
        Ok(profile)
    }

    fn main_hwnd(app: &AppHandle) -> Result<HWND> {
        let window = app.get_webview_window("main").ok_or_else(|| msg("Relay's window isn't open."))?;
        let hwnd = window.hwnd().map_err(|e| msg(e.to_string()))?;
        Ok(HWND(hwnd.0 as _))
    }

    thread_local! {
        /// When the middle button was pressed on a page, if no other has been since.
        static MIDDLE_PRESS: std::cell::Cell<Option<Instant>> = const { std::cell::Cell::new(None) };
    }

    /// A tab's window. WebView2 doesn't say which button opened a link, but Windows tells a window of each
    /// button pressed in the windows inside it, and so in the page.
    unsafe extern "system" fn host_proc(hwnd: windows_sys::Win32::Foundation::HWND, message: u32, w: usize, l: isize) -> isize {
        use windows_sys::Win32::UI::WindowsAndMessaging::{DefWindowProcW, WM_CREATE, WM_DESTROY, WM_HOTKEY, WM_MBUTTONDOWN, WM_PARENTNOTIFY};
        match message {
            // (It's told of windows made and destroyed in it too.)
            WM_PARENTNOTIFY => match w as u32 & 0xffff {
                WM_CREATE | WM_DESTROY => {}
                pressed => MIDDLE_PRESS.set((pressed == WM_MBUTTONDOWN).then(Instant::now)),
            },
            WM_HOTKEY => super::alt_keys::pressed(hwnd, w),
            WM_DESTROY => super::alt_keys::window_gone(hwnd),
            _ => {}
        }
        DefWindowProcW(hwnd, message, w, l)
    }

    /// Whether the tab a page is opening now comes from a middle click. Each click counts once, and not for long:
    /// a link opened with the keyboard later on isn't one.
    fn middle_clicked() -> bool {
        MIDDLE_PRESS.take().is_some_and(|at| at.elapsed() < Duration::from_secs(5))
    }

    /// A hidden child window of Relay's window for one tab to live in.
    fn create_host(parent: HWND) -> Result<HWND> {
        use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, RegisterClassW, WNDCLASSW, WS_CHILD, WS_CLIPCHILDREN, WS_CLIPSIBLINGS,
        };
        let class: Vec<u16> = "RelayBrowserTab\0".encode_utf16().collect();
        // SAFETY: main thread; registering twice just fails, which is fine.
        unsafe {
            let instance = GetModuleHandleW(std::ptr::null());
            let wc =
                WNDCLASSW { lpfnWndProc: Some(host_proc), hInstance: instance, lpszClassName: class.as_ptr(), ..std::mem::zeroed() };
            RegisterClassW(&wc);
            let host = CreateWindowExW(
                0,
                class.as_ptr(),
                std::ptr::null(),
                WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
                0,
                0,
                0,
                0,
                parent.0 as _,
                std::ptr::null_mut(),
                instance,
                std::ptr::null(),
            );
            if host.is_null() {
                return Err(msg("Couldn't make a window for the tab."));
            }
            Ok(HWND(host as _))
        }
    }

    /// A blank controller nobody sees, for work on the tabs' profile that belongs to no tab. Closed when dropped,
    /// which mustn't happen inside one of its own callbacks: that crashes WebView2.
    struct Hidden(HWND, Option<ICoreWebView2Controller>);

    thread_local! {
        /// The hidden controllers at work, by the number `with_hidden` gave each.
        static HIDDEN: RefCell<HashMap<u32, Hidden>> = RefCell::new(HashMap::new());
    }
    static NEXT_HIDDEN: AtomicU32 = AtomicU32::new(1);

    impl Drop for Hidden {
        fn drop(&mut self) {
            unsafe {
                if let Some(c) = self.1.take() {
                    let _ = c.Close();
                }
                windows_sys::Win32::UI::WindowsAndMessaging::DestroyWindow(self.0 .0 as _);
            }
        }
    }

    /// Runs `work` with a hidden controller on the browser environment, and waits for what it sends; the controller
    /// goes after that, or when it took too long. This works even immediately after startup, without ever touching
    /// Tauri's own profile.
    async fn with_hidden(
        app: &AppHandle,
        what: &'static str,
        work: impl FnOnce(ICoreWebView2, tokio::sync::oneshot::Sender<Result<()>>) -> windows::core::Result<()> + Send + 'static,
    ) -> Result<()> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let serial = NEXT_HIDDEN.fetch_add(1, Ordering::Relaxed);
        run_wait(app, move |app| {
            with_env(
                app,
                Box::new(move |app, env| {
                    let Ok(hwnd) = main_hwnd(app).and_then(create_host) else { return };
                    let hidden = Hidden(hwnd, None);
                    let handler = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |result, controller| {
                        let mut guard = hidden;
                        result?;
                        let Some(controller) = controller else { return Err(E_POINTER.into()) };
                        guard.1 = Some(controller.clone());
                        let webview = unsafe {
                            controller.SetIsVisible(false)?;
                            controller.CoreWebView2()?
                        };
                        HIDDEN.with(|h| h.borrow_mut().insert(serial, guard));
                        work(webview, tx)
                    }));
                    if let Err(e) = unsafe { create_controller(env, hwnd, None, &handler) } {
                        eprintln!("browser: couldn't open the browser profile: {e}");
                    }
                }),
            )
        })
        .await?;
        let done = tokio::time::timeout(Duration::from_secs(60), rx).await;
        run_wait(app, move |_| {
            let hidden = HIDDEN.with(|h| h.borrow_mut().remove(&serial));
            drop(hidden);
            Ok(())
        })
        .await?;
        done.map_err(|_| msg(format!("{what} timed out.")))?.map_err(|_| msg(format!("{what} failed.")))?
    }

    pub async fn clear(app: &AppHandle, permissions_only: bool) -> Result<()> {
        run_wait(app, |_| {
            if with(|b| !b.instances.is_empty() || !b.unloaded.is_empty()) {
                return Err(msg("Close your browser tabs first."));
            }
            Ok(())
        })
        .await?;
        with_hidden(app, "Clearing the browser profile", move |webview, tx| unsafe {
            let kinds = if permissions_only { COREWEBVIEW2_BROWSING_DATA_KINDS_SETTINGS } else { COREWEBVIEW2_BROWSING_DATA_KINDS_ALL_PROFILE };
            tab_profile(&webview)?.cast::<ICoreWebView2Profile2>()?.ClearBrowsingData(
                kinds,
                &ClearBrowsingDataCompletedHandler::create(Box::new(move |result| {
                    if result.is_ok() && !permissions_only { favicon::clear_cache(); }
                    let _ = tx.send(result.map_err(|e| msg(e.to_string())));
                    Ok(())
                })),
            )
        })
        .await
    }

    /// Deletes a site's cookies and stored data, whether or not a tab is open on it: over http and https, with
    /// and without `www.`. Its answers to permission prompts stay, as they're the user's own.
    pub async fn forget_site(app: &AppHandle, url: &str) -> Result<()> {
        let origins = super::site_origins(url)?;
        with_hidden(app, "Forgetting the site", move |webview, tx| unsafe {
            let cookies = tab_profile(&webview)?.cast::<ICoreWebView2Profile5>()?.CookieManager()?;
            // Every answer holds a share of this: the last one to go tells how it went.
            struct Job {
                sender: Option<tokio::sync::oneshot::Sender<Result<()>>>,
                failed: RefCell<Option<String>>,
            }
            impl Drop for Job {
                fn drop(&mut self) {
                    if let Some(tx) = self.sender.take() {
                        let _ = tx.send(self.failed.take().map_or(Ok(()), |e| Err(msg(e))));
                    }
                }
            }
            let job = std::rc::Rc::new(Job { sender: Some(tx), failed: RefCell::new(None) });
            for origin in origins {
                // The cookies the site would be sent, a parent domain's among them, which DevTools leaves.
                let (share, cleaner) = (job.clone(), cookies.clone());
                let started = cookies.GetCookies(&HSTRING::from(origin.as_str()), &GetCookiesCompletedHandler::create(Box::new(move |result, list| {
                    let deleted = result.and_then(|_| {
                        let Some(list) = list else { return Ok(()) };
                        let mut count = 0;
                        list.Count(&mut count)?;
                        (0..count).try_for_each(|i| cleaner.DeleteCookie(&list.GetValueAtIndex(i)?))
                    });
                    if let Err(e) = deleted {
                        share.failed.replace(Some(e.to_string()));
                    }
                    Ok(())
                })));
                let share = job.clone();
                let params = serde_json::json!({ "origin": origin, "storageTypes": "all" }).to_string();
                let started = started.and_then(|_| webview.CallDevToolsProtocolMethod(
                    &HSTRING::from("Storage.clearDataForOrigin"),
                    &HSTRING::from(params),
                    &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, _| {
                        if let Err(e) = result {
                            share.failed.replace(Some(e.to_string()));
                        }
                        Ok(())
                    })),
                ));
                if let Err(e) = started {
                    job.failed.replace(Some(e.to_string()));
                }
            }
            Ok(())
        })
        .await
    }

    pub async fn open(app: &AppHandle, url: &str) -> Result<u32> {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let url = url.to_string();
        run_wait(app, move |_| {
            with(|b| b.unloaded.insert(id, url));
            Ok(())
        })
        .await?;
        Ok(id)
    }

    /// Own the hidden child until a live tab takes it. Failure also covers a discarded
    /// environment queue, a failed COM callback and a close during creation.
    struct Creating {
        app: AppHandle,
        id: u32,
        generation: u32,
        host: Option<HWND>,
        accepted: bool,
    }

    impl Drop for Creating {
        fn drop(&mut self) {
            if self.accepted {
                return;
            }
            if let Some(host) = self.host.take() {
                unsafe {
                    windows_sys::Win32::UI::WindowsAndMessaging::DestroyWindow(host.0 as _);
                }
            }
            failed(&self.app, self.id, self.generation);
        }
    }

    fn failed(app: &AppHandle, id: u32, generation: u32) {
        let Some(url) = with(|b| {
            if !b.current(id, generation) {
                return None;
            }
            let instance = b.instances.get(&id)?;
            Some(instance.queued.clone().unwrap_or_else(|| instance.url.clone()))
        }) else {
            return;
        };
        let selected = with(|b| b.active == Some(id));
        let _ = close(id);
        with(|b| {
            if selected {
                b.active = Some(id);
            }
            b.unloaded.insert(id, if super::web_url(&url).is_ok() { url.clone() } else { "about:blank".into() });
        });
        let _ = app.emit_to("main", "browser-failed", (id, url));
    }

    struct Popup(ICoreWebView2NewWindowRequestedEventArgs, ICoreWebView2Deferral);
    impl Drop for Popup {
        fn drop(&mut self) {
            unsafe {
                let _ = self.1.Complete();
            }
        }
    }

    /// The blank tab being made. However that ends, another can be tried after it.
    struct MakingBlank(Option<HWND>);
    impl Drop for MakingBlank {
        fn drop(&mut self) {
            with(|b| b.making_blank = false);
            if let Some(host) = self.0.take() {
                // SAFETY: main thread; nothing took the host.
                unsafe { windows_sys::Win32::UI::WindowsAndMessaging::DestroyWindow(host.0 as _) };
            }
        }
    }

    /// Makes the next new tab's controller, unless there is one.
    pub fn prepare_blank(app: &AppHandle) -> Result<()> {
        static NEXT: AtomicU32 = AtomicU32::new(1);
        if with(|b| {
            b.browsed.get_or_insert_with(Instant::now);
            b.blank.is_some() || std::mem::replace(&mut b.making_blank, true)
        }) {
            return Ok(());
        }
        let mut making = MakingBlank(None);
        with_env(
            app,
            Box::new(move |app, env| {
                let Ok(host) = main_hwnd(app).and_then(create_host) else { return };
                making.0 = Some(host);
                let background = with(|b| b.loading_background).unwrap_or(PAGE_WHITE);
                let handle = app.clone();
                let handler = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |code, controller| {
                    let mut making = making;
                    code?;
                    let Some(controller) = controller else { return Err(E_POINTER.into()) };
                    let serial = NEXT.fetch_add(1, Ordering::Relaxed);
                    let made = unsafe { controller.SetIsVisible(false).and_then(|_| controller.CoreWebView2()).and_then(|w| watch_blank(&handle, serial, &w).map(|_| w)) };
                    match made {
                        Ok(webview) => {
                            making.0 = None;
                            with(|b| b.blank = Some(Blank { serial, host, controller, webview, background }));
                            Ok(())
                        }
                        Err(e) => {
                            let _ = unsafe { controller.Close() };
                            Err(e)
                        }
                    }
                }));
                if let Err(e) = unsafe { create_controller(env, host, Some(background), &handler) } {
                    eprintln!("browser: couldn't get a blank tab ready: {e}");
                }
            }),
        )
    }

    /// Closes the blank tab, for its memory, when nobody has browsed for a while.
    fn release_blank() {
        let idle = with(|b| {
            let idle = b.browsed.is_none_or(|at| at.elapsed() >= SLEEP_AFTER);
            b.blank.take_if(|_| idle)
        });
        if let Some(blank) = idle {
            blank.close();
        }
    }

    /// Lets go of the blank tab if its process goes. Once a tab has taken it, the tab's own handler answers.
    unsafe fn watch_blank(app: &AppHandle, serial: u32, webview: &ICoreWebView2) -> windows::core::Result<()> {
        let handle = app.clone();
        webview.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                args.ProcessFailedKind(&mut kind)?;
                let all = kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED;
                if all || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                    let app = handle.clone();
                    // Leave the COM event before closing the controller.
                    tauri::async_runtime::spawn(async move {
                        let _ = run(&app, move |_| {
                            let gone = with(|b| {
                                let blank = b.blank.take_if(|k| k.serial == serial)?;
                                if all {
                                    b.env = None;
                                }
                                Some(blank)
                            });
                            if let Some(blank) = gone {
                                blank.close();
                            }
                            Ok(())
                        });
                    });
                }
                Ok(())
            })),
            &mut 0i64,
        )
    }

    /// The blank tab, if one is ready, in the colour the new tab starts with.
    fn take_blank(background: COREWEBVIEW2_COLOR) -> Option<Blank> {
        let blank = with(|b| b.blank.take())?;
        // SAFETY: main thread. Asking for the process fails if it has gone and word of that hasn't come yet.
        let ready = unsafe {
            blank.webview.BrowserProcessId(&mut 0).and_then(|_| {
                if blank.background == background {
                    return Ok(());
                }
                blank.controller.cast::<ICoreWebView2Controller2>()?.SetDefaultBackgroundColor(background)
            })
        };
        if ready.is_err() {
            blank.close();
            return None;
        }
        Some(blank)
    }

    fn create_tab(app: &AppHandle, id: u32, url: String, popup: Option<Popup>) -> Result<()> {
        let generation = with(|b| {
            b.browsed = Some(Instant::now());
            b.start(id, url.clone())
        });
        let mut creating = Creating { app: app.clone(), id, generation, host: None, accepted: false };
        if !cfg!(test) {
            crate::menu_layer::ensure(app);
        }
        // A pop-up with no address may never load a page: its opener writes into the blank one.
        let loading_background = move |popup: bool, url: &str| with(|b| {
            let background = b.loading_background.filter(|_| !popup || super::web_url(url).is_ok());
            if let Some(i) = b.instances.get_mut(&id) { i.loading_background = background.is_some() }
            background
        });
        if with(|b| b.blank.is_some()) {
            let background = loading_background(popup.is_some(), &url);
            if let Some(blank) = take_blank(background.unwrap_or(PAGE_WHITE)) {
                creating.host = Some(blank.host);
                // SAFETY: main thread.
                return unsafe { settle(creating, blank.controller, url, popup) }.map_err(|e| msg(e.to_string()));
            }
        }
        with_env(
            app,
            Box::new(move |app, env| {
                if !with(|b| b.current(id, generation)) {
                    return;
                }
                let Ok(hwnd) = main_hwnd(app).and_then(create_host) else { return };
                creating.host = Some(hwnd);
                let background = loading_background(popup.is_some(), &url);
                let handler = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |code, controller| {
                    let creating = creating;
                    code?;
                    let Some(controller) = controller else { return Err(E_POINTER.into()) };
                    // SAFETY: WebView2 answers on the main thread.
                    unsafe { settle(creating, controller, url, popup) }
                }));
                if let Err(e) = unsafe { create_controller(env, hwnd, background, &handler) } {
                    eprintln!("browser: couldn't open a tab: {e}");
                }
            }),
        )
    }

    /// Makes `controller`, new or the blank tab's, the tab `creating` is for, and loads its page.
    unsafe fn settle(mut creating: Creating, controller: ICoreWebView2Controller, url: String, popup: Option<Popup>) -> windows::core::Result<()> {
        let (app, id, generation) = (creating.app.clone(), creating.id, creating.generation);
        if !with(|b| b.current(id, generation)) {
            return controller.Close();
        }
        let Some(host) = creating.host else { return Err(E_POINTER.into()) };
        let setup = controller.SetIsVisible(false).and_then(|_| controller.CoreWebView2()).and_then(|webview| {
            wire(&app, id, generation, &controller, &webview)?;
            Ok(webview)
        });
        let webview = match setup {
            Ok(w) => w,
            Err(e) => {
                let _ = controller.Close();
                return Err(e);
            }
        };
        let queued = with(|b| {
            let queued = b.instances.get_mut(&id).and_then(|i| i.queued.take());
            let tab = Tab {
                host,
                shape: None,
                notch: None,
                controller,
                webview: webview.clone(),
                visible: false,
                low_memory: false,
                hidden_since: Some(Instant::now()),
                asleep: false,
                checking: false,
                safe_at_sleep: false,
                fullscreen: false,
            };
            b.tabs.insert(id, tab);
            queued
        });
        creating.host = None;
        if let Some(popup) = popup {
            popup.0.SetNewWindow(&webview)?;
            drop(popup);
            if let Some(url) = queued {
                webview.Navigate(&HSTRING::from(url))?;
            }
        } else {
            webview.Navigate(&HSTRING::from(queued.unwrap_or(url)))?;
        }
        creating.accepted = true;
        apply();
        report(&app, id, &webview);
        Ok(())
    }

    /// Hooks up a new tab's events.
    unsafe fn wire(
        app: &AppHandle,
        id: u32,
        generation: u32,
        controller: &ICoreWebView2Controller,
        webview: &ICoreWebView2,
    ) -> windows::core::Result<()> {
        let mut token = 0i64;

        // Only ever wire a tab that is in the tabs' profile.
        let profile = tab_profile(webview)?;
        if let (Some(level), Ok(profile)) = (with(|b| b.tracking), profile.cast::<ICoreWebView2Profile3>()) {
            profile.SetPreferredTrackingPreventionLevel(level)?;
        }
        let settings = webview.Settings()?;
        settings.SetAreHostObjectsAllowed(false)?;
        settings.SetIsWebMessageEnabled(false)?;
        super::policy::wire(app, id, generation, webview)?;
        super::notices::wire(app, id, generation, webview);
        let handle = app.clone();
        webview.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                args.ProcessFailedKind(&mut kind)?;
                let all = kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED;
                if all || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                    let app = handle.clone();
                    // Leave the COM event before closing controllers.
                    tauri::async_runtime::spawn(async move {
                        let _ = run(&app, move |app| {
                            let lost = with(|b| {
                                if !b.current(id, generation) {
                                    return Vec::new();
                                }
                                if !all {
                                    return vec![(id, generation)];
                                }
                                b.env = None;
                                b.instances.iter().map(|(&k, i)| (k, i.generation)).collect()
                            });
                            for (tab, instance) in lost {
                                failed(app, tab, instance);
                            }
                            Ok(())
                        });
                    });
                }
                Ok(())
            })),
            &mut token,
        )?;

        let changed = |app: &AppHandle| {
            let app = app.clone();
            move |webview: Option<ICoreWebView2>| {
                if !with(|b| b.current(id, generation)) {
                    return;
                }
                if let Some(webview) = webview {
                    report(&app, id, &webview);
                }
            }
        };
        let on = changed(app);
        let handle_title = app.clone();
        webview.add_DocumentTitleChanged(
            &DocumentTitleChangedEventHandler::create(Box::new(move |w, _| {
                // The title usually arrives after the page has loaded: keep it with the history entry.
                if let Some(w) = &w {
                    if with(|b| b.current(id, generation)) {
                        crate::history::title_changed(&handle_title, read(|s| w.Source(s)), read(|s| w.DocumentTitle(s)));
                    }
                }
                Ok(on(w))
            })),
            &mut token,
        )?;
        let on = changed(app);
        let handle_zoom = app.clone();
        webview.add_SourceChanged(
            &SourceChangedEventHandler::create(Box::new(move |w, _| {
                if with(|b| b.current(id, generation)) {
                    cancel_menu(Some(id));
                    show_site_zoom(&handle_zoom, id, generation);
                }
                Ok(on(w))
            })),
            &mut token,
        )?;
        // Zoom (Ctrl+scroll, Ctrl+plus/minus/0 in the page, the menu): remembered for the site.
        let handle_zoom = app.clone();
        controller.add_ZoomFactorChanged(
            &ZoomFactorChangedEventHandler::create(Box::new(move |_, _| {
                if with(|b| b.current(id, generation)) {
                    zoom_changed(&handle_zoom, id, generation, None);
                }
                Ok(())
            })),
            &mut token,
        )?;
        let on = changed(app);
        webview.add_HistoryChanged(&HistoryChangedEventHandler::create(Box::new(move |w, _| Ok(on(w)))), &mut token)?;
        let on = changed(app);
        webview.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |w, args| {
                let Some(args) = args else { return Ok(()) };
                if !with(|b| b.current(id, generation)) || !super::policy::can_navigate(&read(|s| args.Uri(s))) {
                    return args.SetCancel(true);
                }
                let mut nav = 0;
                args.NavigationId(&mut nav)?;
                let uri = read(|s| args.Uri(s));
                if let Some(Err(e)) = w.as_ref().map(|w| super::youtube::navigating(w, &uri)) {
                    eprintln!("browser: couldn't set YouTube's theater mode: {e}");
                }
                super::policy::cancel(Some(id));
                super::find::cancel(Some(id));
                cancel_menu(Some(id));
                with(|b| {
                    if let Some(i) = b.instances.get_mut(&id) {
                        if i.navigation != Some(nav) {
                            i.reset_icon_navigation();
                            i.refused = None;
                        }
                        i.navigation = Some(nav);
                        i.navigation_uri = uri;
                    }
                    if let Some(t) = b.tabs.get_mut(&id) {
                        t.safe_at_sleep = false;
                    }
                });
                Ok(on(w))
            })),
            &mut token,
        )?;
        // Another page took the blocked one's place (an error page too).
        let on = changed(app);
        webview.add_ContentLoading(
            &ContentLoadingEventHandler::create(Box::new(move |w, _| {
                let was = with(|b| b.instances.get_mut(&id).filter(|i| i.generation == generation).and_then(|i| i.blocked.take()));
                if was.is_some() {
                    on(w);
                }
                Ok(())
            })),
            &mut token,
        )?;
        if let Ok(w2) = webview.cast::<ICoreWebView2_2>() {
            let handle_ready = app.clone();
            w2.add_DOMContentLoaded(
                &DOMContentLoadedEventHandler::create(Box::new(move |w, _| {
                    page_arrived(id, generation);
                    // The window strip can take a new site's colour now, before the rest of the page loads.
                    if let Some(w) = w.filter(|_| with(|b| b.current(id, generation) && b.placed(id).is_some())) {
                        let _ = handle_ready.emit_to("main", "browser-ready", (id, read(|s| w.Source(s))));
                    }
                    Ok(())
                })),
                &mut token,
            )?;
        }
        let on = changed(app);
        let handle_favicon = app.clone();
        webview.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |w, args| {
                let Some(args) = args else { return Ok(()) };
                if !with(|b| b.current(id, generation)) {
                    return Ok(());
                }
                let mut nav = 0;
                args.NavigationId(&mut nav)?;
                with(|b| {
                    if let Some(i) = b.instances.get_mut(&id) {
                        i.complete(nav);
                    }
                });
                // One that ended without a page (a download, a failed load) has no document to wait for.
                if with(|b| b.instances.get(&id).is_some_and(|i| i.navigation.is_none())) {
                    page_arrived(id, generation);
                }
                let mut ok = BOOL::default();
                let _ = args.IsSuccess(&mut ok);
                if !ok.as_bool() {
                    // A navigation the person stopped or replaced leaves the page as it was; any other failure is an error page.
                    let mut status = COREWEBVIEW2_WEB_ERROR_STATUS::default();
                    let _ = args.WebErrorStatus(&mut status);
                    with(|b| {
                        let Some(i) = b.instances.get_mut(&id) else { return };
                        if let Some(refused) = i.refused.take() {
                            // Blocked, not a page that failed to load: the warning takes its place.
                            // (An error page already there stays there.)
                            let replaced = i.blocked.as_ref().is_some_and(|r| r.replaced);
                            i.blocked = Some(Refused { replaced, ..refused });
                        } else if super::policy::certificate_error(status) {
                            // Allowed by the person, and refused by the engine: the site insists on a secure connection.
                            b.exceptions.refuse(&i.navigation_uri);
                            i.blocked = Some(Refused {
                                url: i.navigation_uri.clone(),
                                problem: super::site::secure_only_problem(status),
                                certificate: None,
                                replaced: true,
                            });
                        } else if status != COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED {
                            i.load_failed = Some(i.navigation_uri.clone());
                        }
                    });
                }
                if ok.as_bool() {
                    // A new page is on screen: what the site card said about the one before no longer applies.
                    with(|b| if let Some(i) = b.instances.get_mut(&id) { i.load_failed = None; });
                }
                if let (true, Some(webview)) = (ok.as_bool(), &w) {
                    crate::history::page_loaded(&handle_favicon, read(|s| webview.Source(s)), read(|s| webview.DocumentTitle(s)));
                }
                // A navigation can keep the previous favicon URI without a
                // FaviconChanged event (e.g. two pages of the same site).
                if let Some(webview) = &w {
                    if with(|b| b.instances.get(&id).is_some_and(|i| i.navigation.is_none() && !i.icon_selected)) {
                        if let Ok(core) = webview.cast::<ICoreWebView2_15>() {
                            let _ = refresh_favicon(&handle_favicon, id, generation, &core);
                        }
                    }
                }
                schedule_icon_recovery(&handle_favicon, id, generation);
                // The page is in: get the next new tab's controller ready, if this one took it. A page out of
                // sight that keeps reloading itself isn't browsing, so it doesn't bring one back.
                let browsing = with(|b| {
                    if b.active == Some(id) || b.placed(id).is_some() {
                        b.browsed = Some(Instant::now());
                    }
                    b.browsed.is_some_and(|at| at.elapsed() < SLEEP_AFTER)
                });
                if browsing {
                    let _ = run(&handle_favicon, prepare_blank);
                }
                Ok(on(w))
            })),
            &mut token,
        )?;
        // Sound starting or stopping in the page: the sidebar's media card goes by it (media.rs).
        if let Ok(w8) = webview.cast::<ICoreWebView2_8>() {
            let handle = app.clone();
            w8.add_IsDocumentPlayingAudioChanged(
                &IsDocumentPlayingAudioChangedEventHandler::create(Box::new(move |w, _| {
                    if let Some(w) = w.filter(|_| with(|b| b.current(id, generation))) {
                        let _ = handle.emit_to("main", "browser-audio", (id, playing_audio(&w)));
                    }
                    Ok(())
                })),
                &mut token,
            )?;
        }
        if let Ok(w15) = webview.cast::<ICoreWebView2_15>() {
            // Keep a small rolling set of eligible response *handles*, not image
            // bodies. Only read the exact URI selected by WebView2 as a favicon.
            if let Ok(w2) = webview.cast::<ICoreWebView2_2>() {
                let handle = app.clone();
                w2.add_WebResourceResponseReceived(
                    &WebResourceResponseReceivedEventHandler::create(Box::new(move |_, args| {
                        if let Some(args) = args { observe_icon_response(&handle, id, generation, &args); }
                        Ok(())
                    })),
                    &mut token,
                )?;
            }
            let handle = app.clone();
            w15.add_FaviconChanged(
                &FaviconChangedEventHandler::create(Box::new(move |w, _| {
                    let Some(w) = w else { return Ok(()) };
                    refresh_favicon(&handle, id, generation, &w.cast::<ICoreWebView2_15>()?)
                })),
                &mut token,
            )?;
        }

        // window.open and target=_blank: a new tab, with `window.opener` kept so sign-in pop-ups
        // work. Only when the user clicked; other pop-ups are dropped.
        let handle = app.clone();
        webview.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut clicked = BOOL::default();
                args.IsUserInitiated(&mut clicked)?;
                if !clicked.as_bool() {
                    return args.SetHandled(true);
                }
                args.SetHandled(true)?;
                if !foreground(id, generation, false) {
                    return Ok(());
                }
                let url = read(|s| args.Uri(s));
                if !url.is_empty() && url != "about:blank" && super::web_url(&url).is_err() {
                    return Ok(());
                }
                let middle = middle_clicked();
                let popup = Popup(args.clone(), args.GetDeferral()?);
                let new_id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
                if handle.emit_to("main", "browser-opened", Opened { id: new_id, opener: id, middle }).is_ok() {
                    let _ = create_tab(&handle, new_id, url, Some(popup));
                }
                Ok(())
            })),
            &mut token,
        )?;

        // The page's right-click menu is drawn by Relay, in its own style, with Save Image to Bookmarks
        // on pictures, in the menu layer above the page. Read from WebView2's own menu event: nothing is
        // put in the page.
        if let Ok(w11) = webview.cast::<ICoreWebView2_11>() {
            let handle = app.clone();
            w11.add_ContextMenuRequested(
                &ContextMenuRequestedEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else { return Ok(()) };
                    if !with(|b| b.current(id, generation)) {
                        return args.SetHandled(true);
                    }
                    // Never loses the menu: if Relay can't take it, WebView2's own one shows.
                    if let Err(e) = hand_menu(&handle, id, &args) {
                        eprintln!("browser: couldn't show the page's menu in Relay's style: {e}");
                    }
                    Ok(())
                })),
                &mut token,
            )?;
        }

        // A video's fullscreen button, and Escape or the button again to leave.
        let handle = app.clone();
        webview.add_ContainsFullScreenElementChanged(
            &ContainsFullScreenElementChangedEventHandler::create(Box::new(move |w, _| {
                let Some(w) = w.filter(|_| with(|b| b.current(id, generation))) else { return Ok(()) };
                let mut fullscreen = BOOL::default();
                w.ContainsFullScreenElement(&mut fullscreen)?;
                fullscreen_changed(&handle, id, fullscreen.as_bool());
                Ok(())
            })),
            &mut token,
        )?;

        // window.close(): the interface drops the tab.
        let handle = app.clone();
        webview.add_WindowCloseRequested(
            &WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
                if with(|b| b.current(id, generation)) {
                    let _ = handle.emit_to("main", "browser-closed", id);
                }
                Ok(())
            })),
            &mut token,
        )?;

        // Of two pages side by side, the one given the keyboard (by a click in it, usually) comes to the front.
        let handle = app.clone();
        controller.add_GotFocus(
            &FocusChangedEventHandler::create(Box::new(move |_, _| {
                if let Some(host) = with(|b| b.current(id, generation).then(|| b.tabs.get(&id).map(|t| t.host)).flatten()) {
                    super::alt_keys::hold(&handle, id, generation, host.0 as _);
                }
                if foreground(id, generation, false) && with(|b| b.active != Some(id)) {
                    let _ = handle.emit_to("main", "browser-focused", id);
                }
                Ok(())
            })),
            &mut token,
        )?;
        controller.add_LostFocus(
            &FocusChangedEventHandler::create(Box::new(move |_, _| {
                super::alt_keys::release(id);
                Ok(())
            })),
            &mut token,
        )?;

        // Relay's shortcuts keep working while a page has focus.
        let handle = app.clone();
        controller.add_AcceleratorKeyPressed(
            &AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
                args.KeyEventKind(&mut kind)?;
                // Windows calls a key held with Alt alone a system key.
                if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN && kind != COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN {
                    return Ok(());
                }
                let mut key = 0u32;
                args.VirtualKey(&mut key)?;
                // Escape always ends fullscreen, as the notice says: a page can ask to be given the key itself
                // (navigator.keyboard.lock), and could then pass for the whole screen with no way out.
                if key == windows_sys::Win32::UI::Input::KeyboardAndMouse::VK_ESCAPE as u32 && with(|b| b.fullscreen.as_ref().is_some_and(|f| f.tab == id)) {
                    args.SetHandled(true)?;
                    let _ = end_fullscreen();
                    return Ok(());
                }
                let Some(action) = shortcut(key) else { return Ok(()) };
                if matches!(action, "unloadOtherTabs" | "splitTabs" | "unsplitTabs" | "copyLink" | "reopenTab" | "history" | "downloads" | "reload" | "find") {
                    let mut status = COREWEBVIEW2_PHYSICAL_KEY_STATUS::default();
                    if args.PhysicalKeyStatus(&mut status).is_err() { return Ok(()); }
                    if status.WasKeyDown.as_bool() { args.SetHandled(true)?; return Ok(()); }
                }
                if !foreground(id, generation, false) {
                    return Ok(());
                }
                args.SetHandled(true)?;
                run_shortcut(&handle, id, action);
                Ok(())
            })),
            &mut token,
        )?;
        Ok(())
    }

    /// Does what one of Relay's shortcuts, pressed in tab `id`'s page, is for.
    pub(super) fn run_shortcut(app: &AppHandle, id: u32, action: &'static str) {
        let action = match action {
            "findNext" | "findPrevious" if super::find::step(Some(id), action == "findPrevious") => return,
            // With nothing searched for yet, they open the bar.
            "findNext" | "findPrevious" => "find",
            _ => action,
        };
        // Shortcuts that type into Relay take the keyboard back from the page.
        if matches!(action, "newTab" | "address" | "commandBar" | "addTask" | "history" | "downloads") {
            focus_relay(app);
        }
        let _ = app.emit("browser-key", action);
    }

    /// The keys pressed in the menu layer that are Relay's. Something modal there (a menu) has every key to itself.
    pub fn layer_keys(app: &AppHandle, controller: &ICoreWebView2Controller) {
        let handle = app.clone();
        let mut token = 0i64;
        let pressed = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            // SAFETY: main thread, within the event.
            unsafe {
                let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
                args.KeyEventKind(&mut kind)?;
                if crate::menu_layer::is_modal() || (kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN && kind != COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN) {
                    return Ok(());
                }
                let mut key = 0u32;
                args.VirtualKey(&mut key)?;
                let Some(action) = shortcut(key) else { return Ok(()) };
                args.SetHandled(true)?;
                if matches!(action, "findNext" | "findPrevious") {
                    super::find::step(None, action == "findPrevious");
                    return Ok(());
                }
                let mut status = COREWEBVIEW2_PHYSICAL_KEY_STATUS::default();
                args.PhysicalKeyStatus(&mut status)?;
                if status.WasKeyDown.as_bool() {
                    return Ok(());
                }
                if matches!(action, "newTab" | "address" | "commandBar" | "addTask" | "history" | "downloads") {
                    crate::menu_layer::release();
                    focus_relay(&handle);
                }
                let _ = handle.emit_to("main", "browser-key", action);
            }
            Ok(())
        }));
        // SAFETY: main thread; the layer's own webview.
        if let Err(e) = unsafe { controller.add_AcceleratorKeyPressed(&pressed, &mut token) } {
            eprintln!("layer: no shortcuts: {e}");
        }
    }

    pub fn set_loading_background([r, g, b]: [u8; 3]) {
        with(|browser| browser.loading_background = Some(COREWEBVIEW2_COLOR { A: 255, R: r, G: g, B: b }));
    }

    /// The tab's first page is in: what's behind it goes back to white, or a page that sets no background
    /// would have its black text on Relay's dark one. Later pages keep white: the one before stays up until
    /// the next has something to draw.
    fn page_arrived(id: u32, generation: u32) {
        let controller = with(|b| {
            let i = b.instances.get_mut(&id).filter(|i| i.generation == generation)?;
            if !std::mem::take(&mut i.loading_background) {
                return None;
            }
            b.tabs.get(&id).map(|t| t.controller.clone())
        });
        if let Some(controller) = controller.and_then(|c| c.cast::<ICoreWebView2Controller2>().ok()) {
            // SAFETY: main thread.
            let _ = unsafe { controller.SetDefaultBackgroundColor(PAGE_WHITE) };
        }
    }

    fn valid_url(text: &str) -> bool {
        text.len() <= 8192 && super::web_url(text).is_ok()
    }

    /// The picture a right-click was on, when it has a web address on a web page (a data: or blob:
    /// picture can't be fetched again).
    unsafe fn picture(args: &ICoreWebView2ContextMenuRequestedEventArgs) -> windows::core::Result<Option<SaveImage>> {
        let target = args.ContextMenuTarget()?;
        let mut kind = COREWEBVIEW2_CONTEXT_MENU_TARGET_KIND::default();
        target.Kind(&mut kind)?;
        if kind != COREWEBVIEW2_CONTEXT_MENU_TARGET_KIND_IMAGE {
            return Ok(None);
        }
        let mut has_source = BOOL::default();
        target.HasSourceUri(&mut has_source)?;
        let image = if has_source.as_bool() { read(|s| target.SourceUri(s)) } else { String::new() };
        let page = read(|s| target.PageUri(s));
        if !valid_url(&image) || !valid_url(&page) {
            let scheme = |u: &str| u.split(':').next().unwrap_or("").to_string();
            eprintln!("browser: no Save Image to Bookmarks for a {} picture on a {} page", scheme(&image), scheme(&page));
            return Ok(None);
        }
        let mut has_link = BOOL::default();
        let link =
            (target.HasLinkUri(&mut has_link).is_ok() && has_link.as_bool()).then(|| read(|s| target.LinkUri(s))).filter(|l| valid_url(l));
        Ok(Some(SaveImage { image, page, link }))
    }

    /// The rows of a WebView2 menu (and their submenus), with the mnemonic `&`s taken out.
    unsafe fn menu_items(list: &ICoreWebView2ContextMenuItemCollection) -> windows::core::Result<Vec<MenuItem>> {
        let mut count = 0u32;
        list.Count(&mut count)?;
        let mut items = Vec::with_capacity(count as usize);
        for i in 0..count {
            let item = list.GetValueAtIndex(i)?;
            let mut kind = COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND::default();
            item.Kind(&mut kind)?;
            let (mut id, mut enabled, mut checked) = (0i32, BOOL::default(), BOOL::default());
            item.CommandId(&mut id)?;
            item.IsEnabled(&mut enabled)?;
            item.IsChecked(&mut checked)?;
            let label = read(|s| item.Label(s)).replace("&&", "\u{0}").replace('&', "").replace('\u{0}', "&");
            let kind = match kind {
                COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR => "separator",
                COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SUBMENU => "submenu",
                COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_CHECK_BOX => "check",
                COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_RADIO => "radio",
                _ => "command",
            };
            let children = if kind == "submenu" { menu_items(&item.Children()?)? } else { Vec::new() };
            items.push(MenuItem {
                id,
                name: read(|s| item.Name(s)),
                label,
                kind,
                enabled: enabled.as_bool(),
                checked: checked.as_bool(),
                shortcut: read(|s| item.ShortcutKeyDescription(s)),
                children,
            });
        }
        Ok(items)
    }

    struct PageMenu {
        request: u32,
        /// The page or tab it's for, which it goes with; `None` for a Library row's.
        tab: Option<u32>,
        /// What the interface knows a sidebar row's menu by.
        key: u32,
        /// The page's own request, held open until answered; `None` for a sidebar row's menu.
        native: Option<(ICoreWebView2ContextMenuRequestedEventArgs, ICoreWebView2Deferral)>,
        image: Option<SaveImage>,
        revealed: bool,
        lifetime: Option<tokio::sync::oneshot::Sender<()>>,
    }

    impl Drop for PageMenu {
        fn drop(&mut self) {
            self.lifetime.take();
            // Complete on cancellation, delivery failure and successful selection alike.
            if let Some((_, deferral)) = &self.native {
                unsafe {
                    let _ = deferral.Complete();
                }
            }
        }
    }

    thread_local! {
        static MENU: RefCell<Option<PageMenu>> = const { RefCell::new(None) };
    }
    static NEXT_MENU: AtomicU32 = AtomicU32::new(1);

    fn current_menu(request: u32) -> bool {
        MENU.with(|m| m.borrow().as_ref().is_some_and(|p| p.request == request))
    }

    /// The menu goes at once, unanswered (its tab closed, navigated or went out of sight): the layer's page drops it.
    pub(super) fn cancel_menu(tab: Option<u32>) {
        let old = MENU.with(|m| m.borrow_mut().take_if(|p| tab.is_none_or(|id| p.tab == Some(id))));
        if let Some(p) = &old {
            crate::menu_layer::cancel_menu(p.request);
        }
        drop(old);
    }

    unsafe fn hand_menu(app: &AppHandle, tab: u32, args: &ICoreWebView2ContextMenuRequestedEventArgs) -> windows::core::Result<()> {
        let Some(bounds) = with(|b| b.placed(tab).filter(|_| !b.covered)) else {
            return args.SetHandled(true);
        };
        if !crate::menu_layer::is_ready() {
            return Ok(());
        }
        let items = menu_items(&args.MenuItems()?)?;
        let save_image = picture(args).unwrap_or(None);
        let (x, y) = click_point(tab, bounds, args)?;
        cancel_menu(None);
        let request = NEXT_MENU.fetch_add(1, Ordering::Relaxed);
        let (lifetime, mut closed) = tokio::sync::oneshot::channel();
        let pending = PageMenu {
            lifetime: Some(lifetime),
            request,
            tab: Some(tab),
            key: 0,
            native: Some((args.clone(), args.GetDeferral()?)),
            image: save_image.clone(),
            revealed: false,
        };
        args.SetHandled(true)?;
        MENU.with(|m| m.replace(Some(pending)));
        let menu = TabMenu { request, x, y, items, save_image, sidebar: false };
        if app.emit_to(crate::menu_layer::LABEL, "browser-menu", &menu).is_err() {
            let _ = args.SetHandled(false);
            cancel_menu(Some(tab));
            return Ok(());
        }
        // A broken or reloading layer must never hold a native deferral indefinitely.
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            for (seconds, force) in [(3, false), (117, true)] {
                if tokio::time::timeout(Duration::from_secs(seconds), &mut closed).await.is_ok() {
                    return;
                }
                let _ = run(&handle, move |_| {
                    if MENU.with(|m| m.borrow().as_ref().is_some_and(|p| p.request == request && (force || !p.revealed))) {
                        cancel_menu(Some(tab));
                        // A layer that never drew it, or never let it go, mustn't keep anything on screen.
                        crate::menu_layer::clear();
                    }
                    Ok(())
                });
            }
        });
        if menu.save_image.is_some() {
            return Ok(());
        }
        // The optional image row is already laid out. Only enable it after validating the
        // result against the native document and still-open menu.
        let Some((_, w)) = tab_parts(tab) else { return Ok(()) };
        let page = read(|s| w.Source(s));
        if !valid_url(&page) {
            return Ok(());
        }
        let params = serde_json::json!({ "expression": under_click(x - bounds.x, y - bounds.y), "returnByValue": true });
        let handle = app.clone();
        devtools(tab, "Runtime.evaluate", params, move |found| {
            if !current_menu(request) {
                return;
            }
            let Some((_, w)) = tab_parts(tab) else { return };
            if read(|s| w.Source(s)) != page {
                return;
            }
            let value = found.as_ref().and_then(|f| f.pointer("/result/value"));
            let text = |k: &str| value?.get(k)?.as_str().filter(|u| valid_url(u)).map(str::to_owned);
            let Some(image) = text("image") else { return };
            let save = SaveImage { image, page, link: text("link") };
            MENU.with(|m| {
                if let Some(p) = m.borrow_mut().as_mut() {
                    p.image = Some(save.clone());
                }
            });
            let _ = handle.emit_to(crate::menu_layer::LABEL, "browser-menu-image", (request, save));
        });
        Ok(())
    }

    // Use the event anchor, including keyboard invocations. Never sample the pointer
    // after the event. RasterizationScale includes Windows text and display scaling.
    unsafe fn click_point(
        tab: u32,
        bounds: Bounds,
        args: &ICoreWebView2ContextMenuRequestedEventArgs,
    ) -> windows::core::Result<(i32, i32)> {
        let Some((controller, _)) = tab_parts(tab) else { return Err(E_POINTER.into()) };
        let mut at = windows::Win32::Foundation::POINT::default();
        args.Location(&mut at)?;
        let mut scale = 1.0;
        controller.cast::<ICoreWebView2Controller3>()?.RasterizationScale(&mut scale)?;
        Ok((bounds.x + (at.x as f64 * scale).round() as i32, bounds.y + (at.y as f64 * scale).round() as i32))
    }

    /// A script for the page: the topmost picture (an <img> or a CSS background) at a point in the
    /// tab's physical pixels, and the link it sits in or under. Reads only; returns null if none.
    fn under_click(x: i32, y: i32) -> String {
        format!(
            r#"(() => {{
  const r = window.devicePixelRatio || 1, stack = document.elementsFromPoint({x} / r, {y} / r);
  const link = (el) => (el.closest("a[href]") || stack.find((e) => e.closest("a[href]"))?.closest("a[href]"))?.href || null;
  for (const el of stack) {{
    if (el instanceof HTMLImageElement && /^https?:/.test(el.currentSrc || el.src)) return {{ image: el.currentSrc || el.src, page: location.href, link: link(el) }};
    const bg = /url\(["']?(https?:[^"')]+)/.exec(getComputedStyle(el).backgroundImage);
    if (bg && el !== document.body && el !== document.documentElement) return {{ image: bg[1], page: location.href, link: link(el) }};
  }}
  return null;
}})()"#
        )
    }

    /// Answers the menu. The layer's page plays its exit, then takes it off the layer.
    pub fn menu_choose(app: &AppHandle, request: u32, command: Option<i32>, save: bool, restore: bool) -> Result<()> {
        let Some(p) = MENU.with(|m| m.borrow_mut().take_if(|p| p.request == request)) else { return Ok(()) };
        let tab = p.tab;
        if save {
            if let Some(image) = &p.image {
                let _ = app.emit_to("main", "browser-save-image", image);
            }
        } else if let Some(command) = command {
            match &p.native {
                Some((args, _)) => unsafe { args.SetSelectedCommandId(command) }.map_err(|e| msg(e.to_string()))?,
                None => {
                    let _ = app.emit_to("main", "browser-row-menu", (p.key, command));
                }
            }
        }
        drop(p);
        let Some(tab) = tab.filter(|_| restore) else { return Ok(()) };
        if with(|b| !b.covered && b.placed(tab).is_some()) {
            if let Some((controller, _)) = tab_parts(tab) {
                let _ = unsafe { controller.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC) };
            }
        }
        Ok(())
    }

    /// Opens a sidebar row's menu in the layer, at a point in physical pixels of the window's client area.
    pub fn row_menu(app: &AppHandle, key: u32, tab: Option<u32>, x: i32, y: i32, rows: Vec<super::MenuRow>) -> Result<bool> {
        let gone = |b: &Browser| tab.is_some_and(|id| !b.instances.contains_key(&id) && !b.unloaded.contains_key(&id));
        if !crate::menu_layer::is_ready() || with(|b| b.covered || gone(b)) {
            return Ok(false);
        }
        let items = rows.into_iter().map(MenuItem::from).collect();
        cancel_menu(None);
        let request = NEXT_MENU.fetch_add(1, Ordering::Relaxed);
        let (lifetime, mut closed) = tokio::sync::oneshot::channel();
        MENU.with(|m| m.replace(Some(PageMenu { request, tab, key, native: None, image: None, revealed: false, lifetime: Some(lifetime) })));
        let menu = TabMenu { request, x, y, items, save_image: None, sidebar: true };
        if app.emit_to(crate::menu_layer::LABEL, "browser-menu", &menu).is_err() {
            cancel_menu(None);
            return Ok(false);
        }
        // A layer that never draws it must not leave a menu pending.
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            if tokio::time::timeout(Duration::from_secs(3), &mut closed).await.is_ok() {
                return;
            }
            let _ = run(&handle, move |_| {
                if MENU.with(|m| m.borrow().as_ref().is_some_and(|p| p.request == request && !p.revealed)) {
                    cancel_menu(None);
                }
                Ok(())
            });
        });
        Ok(true)
    }

    pub fn menu_shown(request: u32) -> Result<()> {
        MENU.with(|m| {
            if let Some(p) = m.borrow_mut().as_mut().filter(|p| p.request == request) {
                p.revealed = true;
            }
        });
        Ok(())
    }

    /// Relay's shortcuts that work with a page in focus and can be rebound in Settings (shortcuts.ts's
    /// `PAGE_SHORTCUTS`). The browser's own keys in `shortcut` are fixed.
    const REBINDABLE: [&str; 10] = ["find", "unloadOtherTabs", "splitTabs", "unsplitTabs", "commandBar", "addTask", "history", "downloads", "copyLink", "reopenTab"];

    /// The Relay action for a key pressed in a page, if it's one of Relay's.
    fn shortcut(key: u32) -> Option<&'static str> {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_F3, VK_F5, VK_F6, VK_MENU, VK_SHIFT, VK_TAB};
        // SAFETY: reads the keyboard state of this thread's current message.
        let down = |vk: u16| unsafe { GetKeyState(vk as i32) } < 0;
        let (ctrl, shift, alt) = (down(VK_CONTROL), down(VK_SHIFT), down(VK_MENU));
        let bound = with(|b| b.shortcuts.iter().find(|(_, binding)| shortcut_matches(binding, key, ctrl, shift, alt)).map(|(id, _)| *id));
        if bound.is_some() {
            return bound;
        }
        if alt {
            return None;
        }
        if key == VK_F6 as u32 && !ctrl && !shift {
            return Some("address");
        }
        // Reload goes through Relay, the same as with Relay's interface in focus (where these keys would
        // reload the interface itself), so the tab's loading state follows.
        if key == VK_F5 as u32 || (ctrl && key == b'R' as u32) {
            return Some("reload");
        }
        // The browser's own keys for these would bring up its own find box.
        if (key == VK_F3 as u32 && !ctrl) || (ctrl && key == b'G' as u32) {
            return Some(if shift { "findPrevious" } else { "findNext" });
        }
        if !ctrl {
            return None;
        }
        Some(match (key, shift) {
            (k, false) if k == b'T' as u32 => "newTab",
            (k, false) if k == b'L' as u32 => "address",
            (k, false) if k == b'W' as u32 => "close",
            (k, false) if k == VK_TAB as u32 => "nextTab",
            (k, true) if k == VK_TAB as u32 => "prevTab",
            _ => return None,
        })
    }

    /// Relay's shortcuts held with Alt and not Ctrl: the action, whether Shift is held too, and the key.
    pub(super) fn alt_shortcuts() -> Vec<(&'static str, bool, u32)> {
        with(|b| {
            b.shortcuts.iter().filter_map(|(id, binding)| match chord(binding)? {
                Chord { ctrl: false, alt: true, shift, key } => Some((*id, shift, key)),
                _ => None,
            }).collect()
        })
    }

    /// A shortcut's keys.
    #[derive(PartialEq)]
    struct Chord { ctrl: bool, shift: bool, alt: bool, key: u32 }

    /// Whether a key press is `binding`.
    fn shortcut_matches(binding: &str, key: u32, ctrl: bool, shift: bool, alt: bool) -> bool {
        chord(binding) == Some(Chord { ctrl, shift, alt, key })
    }

    /// The keys of `binding`, written as the interface writes it (shortcuts.ts's `eventToKey`).
    fn chord(binding: &str) -> Option<Chord> {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::VkKeyScanW;
        // The key after the last "+", which may itself be "+".
        let (mods, name) = match binding.strip_suffix("++") {
            Some(mods) => (mods, "+"),
            None => binding.rsplit_once('+').unwrap_or(("", binding)),
        };
        let function_key = name.len() > 1 && name.starts_with('F');
        let held = |name: &str| mods.split('+').any(|m| m == name);
        let (ctrl, alt) = (held("ctrl"), held("alt"));
        // A key on its own belongs to the page: it types, moves or deletes there.
        if !ctrl && !alt && !function_key { return None; }
        // A symbol's binding is the character typed, so Shift is part of the character and not written.
        let mut units = name.encode_utf16();
        if let (Some(unit), None, false) = (units.next(), units.next(), name.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)) {
            // SAFETY: reads the current keyboard layout.
            let scan = unsafe { VkKeyScanW(unit) };
            return (scan != -1).then_some(Chord { ctrl, shift: scan & 0x100 != 0, alt, key: (scan & 0xff) as u32 });
        }
        let key = match name {
            "Space" => 0x20, "Enter" => 0x0d, "Backspace" => 0x08, "Delete" => 0x2e,
            "ArrowLeft" => 0x25, "ArrowUp" => 0x26, "ArrowRight" => 0x27, "ArrowDown" => 0x28,
            "Home" => 0x24, "End" => 0x23, "PageUp" => 0x21, "PageDown" => 0x22,
            s if s.len() == 1 && s.as_bytes()[0].is_ascii_alphabetic() => s.as_bytes()[0].to_ascii_uppercase() as u32,
            s if s.starts_with('F') => match s[1..].parse::<u32>() { Ok(n @ 1..=24) => 0x6f + n, _ => return None },
            _ => return None,
        };
        Some(Chord { ctrl, shift: held("shift"), alt, key })
    }

    pub fn set_shortcuts(mut bindings: HashMap<String, String>) -> Result<()> {
        let shortcuts = REBINDABLE.iter().filter_map(|id| Some((*id, bindings.remove(*id)?))).collect();
        with(|b| b.shortcuts = shortcuts);
        super::alt_keys::rebind();
        Ok(())
    }

    /// Whether this page is on screen (either one, of two side by side).
    pub(super) fn foreground(id: u32, generation: u32, allow_cover: bool) -> bool {
        with(|b| b.current(id, generation) && b.placed(id).is_some() && (allow_cover || !b.covered))
    }

    /// Whether this is still the tab's current page (not one since closed or replaced).
    pub(super) fn current(id: u32, generation: u32) -> bool {
        with(|b| b.current(id, generation))
    }

    /// A download started in tab `id`. If the tab's navigation in flight is what turned into it, that
    /// navigation is over: the page stays as it was, and WebView2 may never say the navigation completed,
    /// which would leave the tab loading (and the address bar's glow running).
    pub(super) fn track_download(app: &AppHandle, id: u32, operation: ICoreWebView2DownloadOperation, webview: &ICoreWebView2) {
        // SAFETY: main thread.
        let uri = read(|s| unsafe { operation.Uri(s) });
        let ended = with(|b| {
            let Some(i) = b.instances.get_mut(&id) else { return false };
            i.downloads.push(operation);
            let ended = i.navigation.is_some() && !uri.is_empty() && i.navigation_uri == uri;
            if ended {
                i.navigation = None;
                i.navigation_uri.clear();
            }
            ended
        });
        if ended {
            report(app, id, webview);
        }
    }

    pub(super) fn read(f: impl FnOnce(&mut PWSTR) -> windows::core::Result<()>) -> String {
        let mut s = PWSTR::null();
        match f(&mut s) {
            Ok(()) => take_pwstr(s),
            Err(_) => String::new(),
        }
    }

    const ICON_RESPONSE_LIMIT: usize = 32;
    // Don't let a page changing its icon repeatedly queue arbitrary numbers of
    // response reads or image decodes. The browser-supplied PNG remains usable.
    static ICON_JOBS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);

    fn icon_http_uri(uri: &str) -> bool {
        uri.len() <= 4096 && (uri.starts_with("https://") || uri.starts_with("http://"))
    }

    // WebView2 splits comma-separated headers into separate values; GetHeader
    // returns only the first. Read every value so no-store/private directives
    // and content encodings cannot be missed.
    unsafe fn icon_header(headers: &ICoreWebView2HttpResponseHeaders, name: windows::core::PCWSTR) -> Option<String> {
        let mut present = BOOL::default();
        headers.Contains(name, &mut present).ok()?;
        if !present.as_bool() { return Some(String::new()); }
        let values = headers.GetHeaders(name).ok()?;
        let mut current = BOOL::default();
        values.HasCurrentHeader(&mut current).ok()?;
        let mut result = String::new();
        for _ in 0..32 {
            if !current.as_bool() { return Some(result); }
            let (mut key, mut value) = (PWSTR::null(), PWSTR::null());
            values.GetCurrentHeader(&mut key, &mut value).ok()?;
            let _ = take_pwstr(key);
            let value = take_pwstr(value);
            if result.len() + value.len() > 4096 { return None; }
            if !result.is_empty() { result.push(','); }
            result.push_str(&value);
            values.MoveNext(&mut current).ok()?;
        }
        (!current.as_bool()).then_some(result)
    }

    unsafe fn observe_icon_response(app: &AppHandle, id: u32, generation: u32, args: &ICoreWebView2WebResourceResponseReceivedEventArgs) {
        if !with(|b| b.current(id, generation)) { return; }
        let Ok(response) = args.Response() else { return };
        let mut status = 0;
        if response.StatusCode(&mut status).is_err() || status != 200 { return; }
        let Ok(headers) = response.Headers() else { return };
        let mime = read(|s| headers.GetHeader(windows::core::w!("Content-Type"), s));
        let mime = mime.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
        if !mime.starts_with("image/") && mime != "application/octet-stream" { return; }
        let raster = matches!(mime.as_str(), "image/png" | "image/x-icon" | "image/vnd.microsoft.icon" | "image/ico" | "image/jpeg" | "image/gif" | "image/webp" | "image/bmp" | "image/x-ms-bmp" | "application/octet-stream");
        // GetContent can materialize a response before we can read its stream.
        // Only consider small declared bodies; unknown/large lengths use the fallback.
        let length = icon_header(&headers, windows::core::w!("Content-Length"));
        let encoding = icon_header(&headers, windows::core::w!("Content-Encoding"));
        let eligible = raster && length.is_some_and(|s| s.trim().parse::<usize>().is_ok_and(|n| n > 0 && n <= favicon::MAX_SOURCE))
            && encoding.is_some_and(|s| s.trim().is_empty() || s.trim().eq_ignore_ascii_case("identity"));
        let expires = if eligible || mime == "image/svg+xml" {
            (|| favicon::cache_expiry(&icon_header(&headers, windows::core::w!("Cache-Control"))?,
                &icon_header(&headers, windows::core::w!("Age"))?, &icon_header(&headers, windows::core::w!("Vary"))?))()
        } else { None };
        let Ok(request) = args.Request() else { return };
        let uri = read(|s| request.Uri(s));
        if !icon_http_uri(&uri) { return; }
        let original = with(|b| {
            let i = b.instances.get_mut(&id).filter(|i| i.generation == generation)?;
            if i.icon_requested && i.icon_uri == uri {
                if i.icon_recovery_reading { i.icon_cache_until = expires; }
                return None;
            }
            i.prune_icon_responses();
            i.icon_responses.retain(|r| r.uri != uri);
            if i.icon_responses.len() >= ICON_RESPONSE_LIMIT { i.icon_responses.pop_front(); }
            i.icon_responses.push_back(IconResponse { uri, response: eligible.then_some(response), expires, seen: Instant::now() });
            i.original_icon_response().map(|(r, invalidated)| (i.icon_version, r, invalidated))
        });
        if let Some((version, response, invalidated)) = original {
            if invalidated { if let Some((_, w)) = tab_parts(id) { report(app, id, &w); } }
            if let Some(response) = response { read_original_icon(app, id, generation, version, response); }
        }
    }

    unsafe fn bounded_icon_stream(stream: &windows::Win32::System::Com::IStream, limit: usize) -> Option<Vec<u8>> {
        let mut bytes = vec![0; limit + 1];
        let mut offset = 0;
        while offset < bytes.len() {
            let mut n = 0;
            stream.Read(bytes[offset..].as_mut_ptr().cast(), (bytes.len() - offset) as u32, Some(&mut n)).ok().ok()?;
            if n == 0 { break; }
            offset += n as usize;
            if offset > limit { return None; }
        }
        bytes.truncate(offset);
        Some(bytes)
    }

    fn publish_icon(app: &AppHandle, id: u32, generation: u32, version: u32, icon: Option<Arc<favicon::Icon>>, native: bool) {
        let updated = with(|b| {
            let Some(i) = b.instances.get_mut(&id).filter(|i| i.generation == generation && i.icon_version == version) else { return false };
            // The new icon is in, or the page turned out to have none.
            i.icon_kept = None;
            if !native && icon.is_some() { i.icon_original_verified = true; }
            // An asynchronous native fallback must never replace an already
            // published higher-resolution original, or vice versa.
            if native {
                i.icon_native = icon.clone();
                // If Chromium didn't expose an original body (its own favicon
                // cache hit), only restore a frame whose native PNG matches.
                if !i.icon_requested {
                    if let Some(cached) = icon.as_ref().and_then(|n| favicon::cached_original(&i.icon_site, &i.icon_uri, n)) {
                        i.icon = Some(cached);
                        i.icon_cached = true;
                        return true;
                    }
                }
            }
            if i.icon.as_ref().is_some_and(|old| icon.as_ref().is_none_or(|new| new.size <= old.size)) {
                if native {
                    if let (Some(n), Some(best), Some(expires)) = (&i.icon_native, &i.icon, i.icon_cache_until) {
                        favicon::remember_original(&i.icon_site, &i.icon_uri, n, best, expires);
                    }
                }
                return native && icon.is_some();
            }
            i.icon = icon;
            if let (Some(n), Some(best), Some(expires)) = (&i.icon_native, &i.icon, i.icon_cache_until) {
                favicon::remember_original(&i.icon_site, &i.icon_uri, n, best, expires);
            }
            true
        });
        if updated {
            if let Some((_, w)) = tab_parts(id) { report(app, id, &w); }
            // The site's icon goes to history too, so the address bar can show it beside suggestions.
            let kept = with(|b| b.instances.get(&id).map(|i| (i.url.clone(), i.icon_native.as_ref().or(i.icon.as_ref()).map(|icon| icon.data.clone()))));
            if let Some((url, Some(data))) = kept { crate::history::icon_seen(app, url, data); }
        }
    }

    unsafe fn read_original_icon(app: &AppHandle, id: u32, generation: u32, version: u32, response: ICoreWebView2WebResourceResponseView) {
        let Ok(permit) = ICON_JOBS.try_acquire() else { return };
        let epoch = favicon::cache_epoch();
        let app = app.clone();
        let _ = response.GetContent(&WebResourceResponseViewGetContentCompletedHandler::create(Box::new(move |result, stream| {
            if !with(|b| b.instances.get(&id).is_some_and(|i| i.generation == generation && i.icon_version == version)) { return Ok(()); }
            let Some(stream) = stream.filter(|_| result.is_ok()) else { return Ok(()) };
            // Marshal the response stream, not the controller. Reading its
            // content may block; both the bounded read and decode run off UI.
            let Ok(stream) = windows::core::AgileReference::new(&stream) else { return Ok(()) };
            tauri::async_runtime::spawn_blocking(move || {
                use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};
                let bytes = unsafe {
                    if CoInitializeEx(None, COINIT_MULTITHREADED).is_ok() {
                        let bytes = stream.resolve().ok().and_then(|s| bounded_icon_stream(&s, favicon::MAX_SOURCE));
                        CoUninitialize();
                        bytes
                    } else { None }
                };
                let icon = bytes.as_deref().and_then(|bytes| favicon::decode_for_epoch(bytes, epoch));
                let _ = run(&app, move |app| {
                    if icon.is_some() { publish_icon(app, id, generation, version, icon, false); }
                    Ok(())
                });
                drop(permit);
            });
            Ok(())
        })));
    }

    static ICON_RECOVERY_JOBS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);

    fn schedule_icon_recovery(app: &AppHandle, id: u32, generation: u32) {
        let version = with(|b| {
            let i = b.instances.get_mut(&id).filter(|i| i.generation == generation)?;
            if i.navigation.is_some() || i.icon_recovery || i.icon_original_verified || i.icon_uri.is_empty()
                || i.icon.as_ref().is_none_or(|icon| icon.size >= 32) { return None; }
            i.icon_recovery = true;
            Some(i.icon_version)
        });
        let Some(version) = version else { return };
        let app = app.clone();
        // Give the normal response/decoder path a chance first. Most new
        // navigations already have their original pixels and need no recovery.
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(350)).await;
            let _ = run(&app, move |app| {
                recover_icon(app, id, generation, version);
                Ok(())
            });
        });
    }

    fn recover_icon(app: &AppHandle, id: u32, generation: u32, version: u32) {
        let valid = move || with(|b| b.instances.get(&id).is_some_and(|i| i.generation == generation
            && i.icon_version == version && i.navigation.is_none() && !i.icon_original_verified
            && i.icon.as_ref().is_some_and(|icon| icon.size < 32)));
        if !valid() { return; }
        let Some((uri, site)) = with(|b| b.instances.get(&id).map(|i| (i.icon_uri.clone(), i.icon_site.clone()))) else { return };
        if site.is_empty() || super::web_url(&uri).is_err() { return; }
        let Ok(permit) = ICON_RECOVERY_JOBS.try_acquire() else { return };
        let app = app.clone();
        // Only the tab's own renderer can load a cached original. A fresh
        // isolated world has no page-overridden builtins and no Relay IPC.
        devtools(id, "Page.getFrameTree", serde_json::json!({}), move |tree| {
            if !valid() { return; }
            let Some(frame) = tree.as_ref().and_then(|tree| tree.pointer("/frameTree/frame")) else { return };
            let Some(frame_id) = frame.get("id").and_then(|v| v.as_str()) else { return };
            let origin = frame.get("url").and_then(|v| v.as_str()).and_then(|url| super::web_url(url).ok()).map(|u| u.origin().ascii_serialization());
            if origin.as_deref() != Some(site.as_str()) { return; }
            devtools(id, "Page.createIsolatedWorld", serde_json::json!({"frameId": frame_id, "worldName": "RelayFavicon"}), move |world| {
                if !valid() { return; }
                let Some(context) = world.as_ref().and_then(|v| v.get("executionContextId")).and_then(|v| v.as_i64()) else { return };
                // Exact selected URL only; no universal access, no raw remote
                // URLs or bytes passed into the privileged app webview.
                let expression = format!("({})({})", include_str!("browser/favicon_recovery.js"), serde_json::to_string(&uri).unwrap());
                with(|b| {
                    if let Some(i) = b.instances.get_mut(&id) { i.icon_requested = true; i.icon_recovery_reading = true; }
                });
                devtools(id, "Runtime.evaluate", serde_json::json!({"expression": expression, "contextId": context, "awaitPromise": true, "returnByValue": true}), move |result| {
                    use base64::{engine::general_purpose::STANDARD, Engine};
                    with(|b| {
                        if let Some(i) = b.instances.get_mut(&id).filter(|i| i.generation == generation && i.icon_version == version) {
                            i.icon_recovery_reading = false;
                        }
                    });
                    if valid() {
                        let icon = result.as_ref().and_then(|v| v.pointer("/result/value")).and_then(|v| v.as_str())
                            .and_then(|s| s.strip_prefix("data:image/png;base64,")).filter(|s| s.len() <= 32768)
                            .and_then(|s| STANDARD.decode(s).ok()).and_then(|bytes| favicon::native_png(&bytes))
                            .filter(|icon| icon.size <= 64);
                        if icon.is_some() { publish_icon(&app, id, generation, version, icon, false); }
                    }
                    drop(permit);
                });
            });
        });
    }

    unsafe fn refresh_favicon(app: &AppHandle, id: u32, generation: u32, core: &ICoreWebView2_15) -> windows::core::Result<()> {
        // The browser-selected URI is never exposed to Relay's privileged UI.
        // A low-resolution cache hit can recover it inside the tab's own sandbox.
        let uri = read(|s| core.FaviconUri(s));
        let site = core.cast::<ICoreWebView2>().ok().and_then(|w| super::web_url(&read(|s| w.Source(s))).ok())
            .map(|u| u.origin().ascii_serialization()).unwrap_or_default();
        let Some((version, original)) = with(|b| {
            let i = b.instances.get_mut(&id).filter(|i| i.generation == generation)?;
            // NavigationCompleted can race FaviconChanged for the same icon.
            // Avoid discarding a finished or in-flight enhancement in that case.
            if i.icon_selected && !i.icon_uri.is_empty() && i.icon_uri == uri { return None; }
            i.replace_icon();
            i.icon_uri = if icon_http_uri(&uri) { uri } else { String::new() };
            i.icon_site = site;
            i.icon_selected = true;
            i.icon_requested = false;
            i.icon_recovery = false;
            i.icon_recovery_reading = false;
            i.icon_original_verified = false;
            i.icon_cached = false;
            i.icon_cache_until = None;
            i.icon_version = i.icon_version.wrapping_add(1);
            Some((i.icon_version, i.original_icon_response()))
        }) else { return Ok(()) };
        let handle = app.clone();
        let fallback = core.GetFavicon(COREWEBVIEW2_FAVICON_IMAGE_FORMAT_PNG, &GetFaviconCompletedHandler::create(Box::new(move |result, stream| {
            let icon = stream.filter(|_| result.is_ok()).and_then(|s| bounded_icon_stream(&s, 65536)).and_then(|bytes| favicon::native_png(&bytes));
            publish_icon(&handle, id, generation, version, icon, true);
            schedule_icon_recovery(&handle, id, generation);
            Ok(())
        })));
        if let Some((Some(response), _)) = original { read_original_icon(app, id, generation, version, response); }
        if fallback.is_err() {
            with(|b| if let Some(i) = b.instances.get_mut(&id).filter(|i| i.generation == generation && i.icon_version == version) { i.icon_kept = None; });
        }
        fallback
    }

    /// Sends tab `id`'s current state to the interface.
    fn report(app: &AppHandle, id: u32, webview: &ICoreWebView2) {
        // SAFETY: main thread.
        let info = unsafe {
            let mut back = BOOL::default();
            let mut forward = BOOL::default();
            let _ = webview.CanGoBack(&mut back);
            let _ = webview.CanGoForward(&mut forward);
            let (favicon, favicon_variants) = with(|b| b.instances.get(&id).and_then(|i| i.shown_icon())).map_or((None, None), |(icon, variants)| (Some(icon), variants));
            // WebView2 has no "is loading" property: a navigation is in flight until it completes.
            let source = read(|s| webview.Source(s));
            let blocked = with(|b| b.instances.get(&id).and_then(|i| i.blocked.clone()));
            // A blocked page shows as itself. Going back from it is to the page it leaves in place, if there's one.
            let (url, blocked, can_proceed) = match blocked {
                Some(Refused { url, problem, certificate, replaced }) => {
                    if !replaced {
                        back = super::web_url(&source).is_ok().into();
                    }
                    forward = false.into();
                    (url, Some(problem), certificate.is_some())
                }
                None => (source, None, false),
            };
            let not_secure = blocked.is_none() && with(|b| b.exceptions.problem(&url).is_some());
            let (favicon, favicon_variants) = if blocked.is_some() { (None, None) } else { (favicon, favicon_variants) };
            let loading = with(|b| {
                let Some(i) = b.instances.get_mut(&id) else { return false };
                if super::web_url(&url).is_ok() {
                    i.url = url.clone();
                }
                i.navigation.is_some()
            });
            TabInfo {
                id,
                url,
                title: if blocked.is_some() { String::new() } else { read(|s| webview.DocumentTitle(s)) },
                favicon,
                favicon_variants,
                loading,
                can_go_back: back.as_bool(),
                can_go_forward: forward.as_bool(),
                blocked,
                can_proceed,
                not_secure,
            }
        };
        let _ = app.emit_to("main", "browser-tab", info);
    }

    pub fn navigate(app: &AppHandle, id: u32, url: &str) -> Result<()> {
        if with(|b| b.unloaded.contains_key(&id)) {
            return wake(app, id, Some(url.to_string()), false);
        }
        let Some((_, webview)) = tab_parts(id) else {
            return with(|b| {
                let i = b.instances.get_mut(&id).ok_or_else(|| msg("That tab is closed."))?;
                i.queued = Some(url.to_string());
                Ok(())
            });
        };
        // SAFETY: main thread.
        unsafe { webview.Navigate(&HSTRING::from(url)) }.map_err(|e| msg(e.to_string()))
    }

    pub fn command(app: &AppHandle, id: u32, action: &str) -> Result<()> {
        // An unloaded tab has no history to go through: reload brings its page back, the rest wait.
        if with(|b| b.unloaded.contains_key(&id)) {
            return if action == "reload" { wake(app, id, None, false) } else { Ok(()) };
        }
        let (_, webview) = tab_parts(id).ok_or_else(|| msg("That tab is closed."))?;
        // A blocked page never became the tab's page: back is to the one still in place, and reload tries it again.
        if let Some(Refused { url, problem, certificate, replaced }) = with(|b| b.instances.get(&id).and_then(|i| i.blocked.clone())) {
            match action {
                "back" if replaced => {}
                // SAFETY: main thread.
                "back" if super::web_url(&read(|s| unsafe { webview.Source(s) })).is_ok() => {
                    // Another try still under way stops, or it would end in the warning again.
                    let trying = with(|b| b.instances.get_mut(&id).is_some_and(|i| {
                        i.blocked = None;
                        i.refused = None;
                        i.navigation.is_some()
                    }));
                    if trying {
                        // SAFETY: main thread.
                        let _ = unsafe { webview.Stop() };
                    }
                    report(app, id, &webview);
                    return Ok(());
                }
                "back" | "forward" => return Ok(()),
                "reload" => return navigate(app, id, &url),
                "proceed" => {
                    let certificate = certificate.ok_or_else(|| msg("This page can't be opened."))?;
                    with(|b| b.exceptions.add(&url, certificate, problem));
                    return navigate(app, id, &url);
                }
                _ => {}
            }
        }
        // SAFETY: main thread.
        unsafe {
            match action {
                "back" => webview.GoBack(),
                "forward" => webview.GoForward(),
                "reload" => webview.Reload(),
                "stop" => webview.Stop(),
                _ => return Err(msg("Unknown browser command.")),
            }
        }
        .map_err(|e| msg(e.to_string()))
    }

    /// A page showing a site it hasn't shown yet takes that site's remembered zoom (100% if none).
    unsafe fn show_site_zoom(app: &AppHandle, id: u32, generation: u32) {
        let Some((controller, webview)) = tab_parts(id) else { return };
        let Some(host) = super::zoom::host_of(&read(|s| webview.Source(s))) else { return };
        let new_site = with(|b| match b.instances.get_mut(&id) {
            Some(i) if i.generation == generation && i.zoom_host != host => {
                i.zoom_host = host.clone();
                i.zoom_last = super::zoom::get(app, &host);
                true
            }
            _ => false,
        });
        if !new_site {
            return;
        }
        let want = super::zoom::get(app, &host);
        let mut have = 1.0;
        let _ = controller.ZoomFactor(&mut have);
        if (have - want).abs() > 0.005 {
            let _ = controller.SetZoomFactor(want);
        }
        let _ = app.emit_to("main", "browser-zoom", (id, want));
    }

    /// The zoom changed while a page of its site was showing: the site remembers it and the site's other
    /// tabs follow. (Changes before the page has its site's zoom are the browser's own reset: ignored.)
    unsafe fn zoom_changed(app: &AppHandle, id: u32, generation: u32, known: Option<f64>) {
        let Some((controller, webview)) = tab_parts(id) else { return };
        let Some(host) = super::zoom::host_of(&read(|s| webview.Source(s))) else { return };
        let mut factor = 1.0;
        match known {
            Some(f) => factor = f,
            None if controller.ZoomFactor(&mut factor).is_err() => return,
            None => {}
        }
        if !with(|b| b.instances.get(&id).is_some_and(|i| i.generation == generation && i.zoom_host == host)) {
            return;
        }
        // The page's own zoom keys and Ctrl+scroll step by 25% or more above 100%: go to the next step of ours instead.
        let last = with(|b| b.instances.get(&id).map_or(1.0, |i| i.zoom_last));
        if !super::zoom::is_step(factor) && (factor - last).abs() > 0.005 {
            factor = super::zoom::step(last, factor > last);
            let _ = controller.SetZoomFactor(factor);
        }
        with(|b| if let Some(i) = b.instances.get_mut(&id) { i.zoom_last = factor });
        super::zoom::set(app, &host, factor);
        let others: Vec<(u32, ICoreWebView2Controller)> = with(|b| {
            b.tabs.iter()
                .filter(|(t, _)| **t != id && b.instances.get(*t).is_some_and(|i| i.zoom_host == host))
                .map(|(t, tab)| (*t, tab.controller.clone()))
                .collect()
        });
        for (t, c) in others {
            let mut other = 1.0;
            let _ = c.ZoomFactor(&mut other);
            if (other - factor).abs() > 0.005 {
                let _ = c.SetZoomFactor(factor);
            }
            let _ = app.emit_to("main", "browser-zoom", (t, factor));
        }
        let _ = app.emit_to("main", "browser-zoom", (id, factor));
    }

    /// `in`, `out` or `reset` for tab `id`'s page.
    pub fn zoom(app: &AppHandle, id: u32, action: &str) -> Result<()> {
        if with(|b| b.unloaded.contains_key(&id)) {
            return Ok(());
        }
        let (controller, _) = tab_parts(id).ok_or_else(|| msg("That tab is closed."))?;
        // SAFETY: main thread.
        unsafe {
            let mut now = 1.0;
            controller.ZoomFactor(&mut now).map_err(|e| msg(e.to_string()))?;
            let next = match action {
                "in" => super::zoom::step(now, true),
                "out" => super::zoom::step(now, false),
                "reset" => 1.0,
                _ => return Err(msg("Unknown zoom action.")),
            };
            controller.SetZoomFactor(next).map_err(|e| msg(e.to_string()))?;
            // Report the level now rather than wait for the browser's change event, which a reset can miss.
            if let Some(generation) = with(|b| b.instances.get(&id).map(|i| i.generation)) {
                zoom_changed(app, id, generation, Some(next));
            }
            Ok(())
        }
    }

    pub fn activate(app: &AppHandle, id: u32, focus: bool, alone: bool) -> Result<()> {
        // (Going from one side of a split to the other leaves what either page has open.)
        if with(|b| b.active != Some(id) && b.placed(id).is_none()) {
            super::policy::cancel(None);
            cancel_menu(None);
        }
        with(|b| {
            if !b.instances.contains_key(&id) && !b.unloaded.contains_key(&id) {
                return Err(msg("That tab is closed."));
            }
            // One page takes another's place at once, where it sat. To or from two side by side, nothing on
            // screen changes until `layout` places them, so neither is drawn at the wrong width first.
            if let (true, None, [pane]) = (alone, b.placed(id), &mut b.panes[..]) {
                pane.tab = id;
            }
            b.active = Some(id);
            b.browsed = Some(Instant::now());
            b.focus = focus.then_some(id);
            Ok(())
        })?;
        apply();
        if with(|b| b.unloaded.contains_key(&id)) {
            wake(app, id, None, focus)?;
        }
        Ok(())
    }

    pub fn close(id: u32) -> Result<()> {
        super::policy::cancel(Some(id));
        super::notices::cancel(Some(id));
        cancel_menu(Some(id));
        let tab = with(|b| b.retire(id));
        if let Some(tab) = tab {
            // SAFETY: main thread.
            unsafe {
                let _ = tab.controller.Close();
                windows_sys::Win32::UI::WindowsAndMessaging::DestroyWindow(tab.host.0 as _);
            }
        }
        apply();
        Ok(())
    }

    /// Relay's interface loaded a new document (its first, or a reload): the tabs, the page in front and
    /// where it sat belonged to the one before, which can't close them or hide the page any more. They all
    /// go; the new interface opens its tabs again from the saved session.
    pub fn reset() {
        super::policy::cancel(None);
        super::notices::cancel(None);
        cancel_menu(None);
        let tabs: Vec<Tab> = with(|b| {
            let ids: std::collections::HashSet<u32> =
                b.tabs.keys().chain(b.instances.keys()).chain(b.unloaded.keys()).copied().collect();
            let tabs = ids.into_iter().filter_map(|id| b.retire(id)).collect();
            b.active = None;
            b.focus = None;
            b.panes.clear();
            b.covered = false;
            tabs
        });
        for tab in tabs {
            // SAFETY: main thread.
            unsafe {
                let _ = tab.controller.Close();
                windows_sys::Win32::UI::WindowsAndMessaging::DestroyWindow(tab.host.0 as _);
            }
        }
        apply();
    }

    pub fn layout(panes: Vec<Pane>, sequence: Option<u64>) -> Result<()> {
        if let Some(sequence) = sequence {
            let stale = with(|b| {
                if sequence <= b.layout_sequence {
                    return true;
                }
                b.layout_sequence = sequence;
                false
            });
            if stale {
                return Ok(());
            }
        }
        // A translation leaves the viewport, clipping region, stacking and tab state intact.
        let moved = with(|b| {
            if panes.is_empty() || b.fullscreen.is_some() || b.focus.is_some() || b.panes.len() != panes.len() {
                return None;
            }
            let hosts = b
                .panes
                .iter()
                .zip(&panes)
                .map(|(old, new)| {
                    let tab = b.tabs.get(&new.tab).filter(|t| t.visible && old.tab == new.tab)?;
                    (shape(old.bounds) == shape(new.bounds)).then_some((tab.host, new.bounds))
                })
                .collect::<Option<Vec<_>>>()?;
            b.panes.clone_from(&panes);
            Some(hosts)
        });
        if let Some(hosts) = moved {
            use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowPos, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER};
            // SAFETY: the visible tabs own these hosts on the current UI thread.
            let placed = hosts.into_iter().all(|(host, r)| unsafe {
                SetWindowPos(host.0 as _, std::ptr::null_mut(), r.x, r.y, 0, 0, SWP_NOACTIVATE | SWP_NOSIZE | SWP_NOZORDER) != 0
            });
            if placed {
                return Ok(());
            }
        }
        if panes.is_empty() {
            super::policy::cancel(None);
            cancel_menu(None);
        }
        // Hidden is hidden: the next showing starts uncovered (the interface covers it again if needed).
        with(|b| {
            b.covered &= !panes.is_empty();
            b.panes = panes;
        });
        apply();
        Ok(())
    }

    /// What a host is clipped and its page sized by.
    fn shape(r: Bounds) -> (i32, i32, i32) {
        (r.width, r.height, r.radius)
    }

    pub fn notch(id: u32, notch: Option<super::Notch>) -> Result<()> {
        let clip = with(|b| {
            let tab = b.tabs.get_mut(&id)?;
            (std::mem::replace(&mut tab.notch, notch) != notch).then_some((tab.host, tab.shape?))
        });
        if let Some((host, shape)) = clip {
            clip_host(host, shape, notch);
        }
        Ok(())
    }

    pub fn cover(app: &AppHandle, covered: bool) -> Result<()> {
        if covered {
            cancel_menu(None);
        }
        if with(|b| std::mem::replace(&mut b.covered, covered)) == covered {
            return Ok(());
        }
        apply();
        // The keyboard follows, to Relay's menu or dialog (the page beneath would otherwise keep it).
        if covered {
            focus_relay(app);
        }
        Ok(())
    }

    /// Gives the keyboard to Relay's own webview.
    fn focus_relay(app: &AppHandle) {
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.with_webview(|w| {
                // SAFETY: on the webview's own thread, as `with_webview` guarantees.
                let _ = unsafe { w.controller().MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC) };
            });
        }
    }

    // The host is a sibling of Relay's webview, outside the CSS clip. Extend the rounded
    // region above the host so the seam against the caption strip stays square. (In fullscreen it has no corners,
    // nor a notch.)
    fn clip_host(host: HWND, (width, height, radius): (i32, i32, i32), notch: Option<super::Notch>) {
        use windows_sys::Win32::Graphics::Gdi::{
            CombineRgn, CreateRectRgn, CreateRoundRectRgn, DeleteObject, SetWindowRgn, RGN_DIFF,
        };
        let radius = radius.max(0).min(width / 2).min(height);
        // SAFETY: main thread, live child HWND. Windows owns the region on success.
        unsafe {
            if radius <= 0 {
                SetWindowRgn(host.0 as _, std::ptr::null_mut(), 1);
                return;
            }
            let diameter = radius * 2;
            let region = CreateRoundRectRgn(0, -radius, width + 1, height + 1, diameter, diameter);
            if let Some(n) = notch.filter(|n| n.width > 0 && n.height > 0) {
                for y in 0..n.height {
                    let inset = n.inset(y);
                    let row = CreateRectRgn(n.x + inset, y, n.x + n.width - inset, y + 1);
                    CombineRgn(region, region, row, RGN_DIFF);
                    DeleteObject(row);
                }
            }
            if !region.is_null() && SetWindowRgn(host.0 as _, region, 1) == 0 {
                DeleteObject(region);
            }
        }
    }

    fn set_memory_level(webview: &ICoreWebView2, level: COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL) {
        if let Ok(w19) = webview.cast::<ICoreWebView2_19>() {
            // SAFETY: main thread.
            let _ = unsafe { w19.SetMemoryUsageTargetLevel(level) };
        }
    }

    /// With sleeping turned off, asks tabs that have been out of sight for a while to use less memory.
    /// (A tab put to sleep does so by itself, and stops when it wakes.) Never as a tab is switched away
    /// from: its memory can be moved to disk, which makes going straight back to it slow.
    fn spare_memory() {
        let idle: Vec<_> = with(|b| {
            if b.sleep_after != Some(None) {
                return Vec::new();
            }
            b.tabs
                .values_mut()
                .filter(|t| !t.low_memory && t.hidden_since.is_some_and(|since| since.elapsed() >= SLEEP_AFTER))
                .map(|t| {
                    t.low_memory = true;
                    t.webview.clone()
                })
                .collect()
        });
        for webview in idle {
            set_memory_level(&webview, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW);
        }
    }

    /// Relay's window's whole client area; `None` while it's minimized.
    fn client_area(window: &tauri::WebviewWindow) -> Option<Bounds> {
        let hwnd = window.hwnd().ok()?;
        let mut area = windows_sys::Win32::Foundation::RECT { left: 0, top: 0, right: 0, bottom: 0 };
        // SAFETY: main thread; Relay's own window.
        let read = unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetClientRect(hwnd.0 as _, &mut area) } != 0;
        (read && area.right > 0 && area.bottom > 0).then_some(Bounds { x: 0, y: 0, width: area.right, height: area.bottom, radius: 0 })
    }

    /// Tab `id`'s page put an element in fullscreen, or took it out.
    fn fullscreen_changed(app: &AppHandle, id: u32, fullscreen: bool) {
        with(|b| {
            if let Some(tab) = b.tabs.get_mut(&id) {
                tab.fullscreen = fullscreen;
            }
        });
        if fullscreen {
            enter_fullscreen(app, id);
        }
        apply();
    }

    fn enter_fullscreen(app: &AppHandle, id: u32) {
        if with(|b| b.fullscreen.as_ref().is_some_and(|f| f.tab == id)) {
            return;
        }
        // Either page of a split can: it takes the whole window, and the other is hidden until it's back.
        let before = with(|b| (!b.covered && b.placed(id).is_some()).then(|| b.panes.clone()));
        let entered = before.zip(app.get_webview_window("main")).and_then(|(before, window)| {
            // Over the taskbar and without its frame, on the monitor it's on; Tauri keeps the size, place and
            // maximized state it had. On this thread it's done on return, so its client area is the new one.
            window.set_fullscreen(true).ok()?;
            let area = client_area(&window).or_else(|| before.iter().find(|p| p.tab == id).map(|p| p.bounds))?;
            Some(Fullscreen { tab: id, window, area, before })
        });
        match entered {
            // The window's change can leave the keyboard with Relay's interface; Escape is the page's.
            Some(fullscreen) => {
                with(|b| {
                    b.fullscreen = Some(fullscreen);
                    b.active = Some(id);
                    b.focus = Some(id);
                });
                let _ = notice_fullscreen(app);
            }
            // Out of sight, or beneath something of Relay's: it stays as it was.
            None => exit_page_fullscreen(id),
        }
    }

    /// Says in the layer which site has the whole screen and how to leave it, for a few seconds
    /// (fullscreen-notice.tsx). With nothing in fullscreen, takes it away.
    pub fn notice_fullscreen(app: &AppHandle) -> Result<()> {
        let site = with(|b| {
            let tab = b.fullscreen.as_ref()?.tab;
            Some(b.instances.get(&tab).and_then(|i| super::zoom::host_of(&i.url)).unwrap_or_default())
        });
        crate::menu_layer::send(app, "fullscreen", serde_json::json!(site));
        Ok(())
    }

    /// Takes the page's element out of fullscreen (one in a frame too).
    fn exit_page_fullscreen(id: u32) {
        with(|b| {
            if let Some(tab) = b.tabs.get_mut(&id) {
                tab.fullscreen = false;
            }
        });
        let params = serde_json::json!({ "expression": "document.fullscreenElement && void document.exitFullscreen()" });
        devtools(id, "Runtime.evaluate", params, |_| {});
    }

    /// Ends fullscreen once its page has left it or is no longer in front (another tab or page of Relay's,
    /// the command bar, the tab closed): Relay's window goes back to how it was.
    fn leave_fullscreen() {
        let ended = with(|b| {
            let f = b.fullscreen.as_ref()?;
            let page = b.tabs.get(&f.tab).is_some_and(|t| t.fullscreen);
            if page && b.active == Some(f.tab) && b.panes.iter().any(|p| p.tab == f.tab) && !b.covered {
                return None;
            }
            let f = b.fullscreen.take()?;
            // The interface has since laid itself out for the whole monitor.
            if b.panes.len() == f.before.len() {
                for (pane, before) in b.panes.iter_mut().zip(&f.before) {
                    pane.bounds = before.bounds;
                }
            }
            Some((f, page))
        });
        let Some((f, page)) = ended else { return };
        if page {
            exit_page_fullscreen(f.tab);
        }
        if let Err(e) = f.window.set_fullscreen(false) {
            eprintln!("browser: couldn't leave fullscreen: {e}");
        }
        let _ = notice_fullscreen(f.window.app_handle());
    }

    pub fn in_fullscreen() -> bool {
        with(|b| b.fullscreen.is_some())
    }

    pub fn end_fullscreen() -> Result<()> {
        if let Some(id) = with(|b| b.fullscreen.as_ref().map(|f| f.tab)) {
            exit_page_fullscreen(id);
            apply();
        }
        Ok(())
    }

    /// Shows the pages on screen where the interface asked, or one over the whole window in fullscreen, and
    /// hides the rest.
    fn apply() {
        leave_fullscreen();
        let (covered, changes) = with(|b| {
            let covered = b.covered;
            let panes = b.on_screen();
            let changes: Vec<_> = b
                .tabs
                .iter_mut()
                .filter_map(|(id, tab)| {
                    let bounds = panes.iter().find(|p| p.tab == *id).map(|p| p.bounds);
                    let show = bounds.is_some();
                    let changed = show != tab.visible;
                    let reshape = bounds.is_some_and(|r| tab.shape.replace(shape(r)) != Some(shape(r)));
                    let restore = show && std::mem::take(&mut tab.low_memory);
                    tab.visible = show;
                    if show {
                        tab.hidden_since = None;
                        tab.asleep = false;
                        tab.checking = false;
                        tab.safe_at_sleep = false;
                    } else if changed {
                        tab.hidden_since = Some(Instant::now());
                    }
                    (changed || show).then(|| (tab.host, tab.controller.clone(), bounds, changed, reshape.then_some(tab.notch), restore.then(|| tab.webview.clone())))
                })
                .collect();
            super::TAB_SHOWN.store(!covered && b.tabs.values().any(|t| t.visible), Ordering::Relaxed);
            super::SPLIT_SHOWN.store(!covered && panes.len() > 1, Ordering::Relaxed);
            (covered, changes)
        });
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, ShowWindow, HWND_BOTTOM, HWND_TOP, SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_HIDE,
        };
        for (host, controller, bounds, changed, reshape, restore) in changes {
            let show = bounds.is_some();
            // SAFETY: main thread.
            unsafe {
                if let Some(webview) = restore {
                    set_memory_level(&webview, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL);
                }
                if let Some(r) = bounds {
                    // On top of Relay's webview, every time: nothing else keeps it there. Covered, it goes
                    // beneath instead, still shown and rendering, so raising it again is instant.
                    let place = if covered { HWND_BOTTOM } else { HWND_TOP };
                    SetWindowPos(host.0 as _, place, r.x, r.y, r.width, r.height, SWP_NOACTIVATE | SWP_SHOWWINDOW);
                    if let Some(notch) = reshape {
                        clip_host(host, shape(r), notch);
                        let _ = controller.SetBounds(RECT { left: 0, top: 0, right: r.width, bottom: r.height });
                    }
                }
                if changed {
                    let _ = controller.SetIsVisible(show);
                    if !show {
                        ShowWindow(host.0 as _, SW_HIDE);
                    }
                }
            }
        }
        super::find::settle();
        let focus = with(|b| {
            if b.covered {
                return None;
            }
            let id = b.focus?;
            let tab = b.tabs.get(&id)?;
            if !tab.visible {
                return None;
            }
            b.focus = None;
            Some(tab.controller.clone())
        });
        if let Some(controller) = focus {
            let _ = unsafe { controller.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC) };
        }
    }

    pub fn moved() -> Result<()> {
        crate::menu_layer::sync();
        // In fullscreen the page follows the window itself (another monitor, a new resolution).
        let window = with(|b| b.fullscreen.as_ref().map(|f| f.window.clone()));
        if let Some(area) = window.as_ref().and_then(client_area) {
            with(|b| {
                if let Some(f) = &mut b.fullscreen {
                    f.area = area;
                }
            });
            apply();
        }
        let controllers: Vec<_> = with(|b| b.tabs.values().map(|t| t.controller.clone()).collect());
        for c in controllers {
            // SAFETY: main thread.
            let _ = unsafe { c.NotifyParentWindowPositionChanged() };
        }
        Ok(())
    }

    /// Calls a DevTools method on tab `id` and hands its JSON answer (or None) to `done`, once.
    pub(super) fn devtools(id: u32, method: &'static str, params: serde_json::Value, done: impl FnOnce(Option<serde_json::Value>) + 'static) {
        devtools_raw(id, method, params, move |raw| done(raw.and_then(|s| serde_json::from_str(&s).ok())));
    }

    fn devtools_raw(id: u32, method: &'static str, params: serde_json::Value, done: impl FnOnce(Option<String>) + 'static) {
        use std::rc::Rc;
        let done: Rc<RefCell<Option<Box<dyn FnOnce(Option<String>)>>>> = Rc::new(RefCell::new(Some(Box::new(done))));
        let finish = {
            let done = done.clone();
            move |v: Option<String>| {
                if let Some(f) = done.borrow_mut().take() {
                    f(v);
                }
            }
        };
        let Some((_, webview)) = tab_parts(id) else { return finish(None) };
        let answer = finish.clone();
        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, json| {
            answer(result.ok().map(|_| json));
            Ok(())
        }));
        // SAFETY: main thread.
        let sent = unsafe { webview.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from(params.to_string()), &handler) };
        if sent.is_err() {
            finish(None);
        }
    }

    // Limit the entire app to one screenshot/decode, even during rapid tab changes. Each strip asks for one at a
    // time, so at most the two of a split wait their turn (and a page gone by then isn't pictured).
    static READING: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

    async fn capture(app: &AppHandle, id: u32, limit: Duration, in_fullscreen: bool) -> Result<Option<(String, u32)>> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        run(app, move |app| {
            let visible = with(|b| !b.covered && (in_fullscreen || b.fullscreen.is_none()) && b.tabs.get(&id).is_some_and(|t| t.visible));
            if !visible || unsafe { windows_sys::Win32::UI::WindowsAndMessaging::IsIconic(main_hwnd(app)?.0 as _) != 0 } {
                return Ok(());
            }
            let Some((controller, _)) = tab_parts(id) else { return Ok(()) };
            let mut scale = 1.0;
            let mut zoom = 1.0;
            unsafe {
                if let Ok(c) = controller.cast::<ICoreWebView2Controller3>() {
                    let _ = c.RasterizationScale(&mut scale);
                }
                let _ = controller.ZoomFactor(&mut zoom);
            }
            let rows = (24.0 * scale * zoom).round().max(1.0) as u32;
            // Chromium resizes the viewport for clipped captures. Keep it intact.
            let params = serde_json::json!({ "format": "jpeg", "quality": 80, "optimizeForSpeed": true });
            devtools_raw(id, "Page.captureScreenshot", params, move |shot| {
                let _ = tx.send((shot, rows));
            });
            Ok(())
        })?;
        let Ok(Ok((Some(json), rows))) = tokio::time::timeout(limit, rx).await else { return Ok(None) };
        Ok(Some((json, rows)))
    }

    #[derive(serde::Deserialize)]
    struct Shot<'a> {
        data: &'a str,
    }

    pub async fn top_color(app: &AppHandle, id: u32) -> Result<Option<super::TopColor>> {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let Ok(permit) = READING.acquire().await else { return Ok(None) };
        // (Not in fullscreen: that's the video's colour, not the site's.)
        let Some((json, rows)) = capture(app, id, Duration::from_secs(3), false).await? else { return Ok(None) };
        tauri::async_runtime::spawn_blocking(move || {
            let _permit = permit;
            let shot = serde_json::from_str::<Shot>(&json).ok()?;
            let picture = STANDARD.decode(shot.data).ok()?;
            super::common_color(&picture, rows)
        })
        .await
        .map_err(|e| msg(e.to_string()))
    }

    /// How long a menu or the command bar waits for the page's picture before opening without it.
    const STILL_LIMIT: Duration = Duration::from_millis(300);

    pub async fn still(app: &AppHandle, id: u32) -> Result<Vec<u8>> {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let Some((json, _)) = capture(app, id, STILL_LIMIT, true).await? else { return Ok(Vec::new()) };
        tauri::async_runtime::spawn_blocking(move || {
            serde_json::from_str::<Shot>(&json).ok().and_then(|shot| STANDARD.decode(shot.data).ok()).unwrap_or_default()
        })
        .await
        .map_err(|e| msg(e.to_string()))
    }

    /// A page's frames on their way to Relay: the channel's id, the tab, and the event registration.
    struct Live {
        stream: u32,
        tab: u32,
        receiver: ICoreWebView2DevToolsProtocolEventReceiver,
        token: i64,
    }

    thread_local! {
        /// At most one for each page on screen.
        static LIVE: RefCell<Vec<Live>> = const { RefCell::new(Vec::new()) };
    }

    #[derive(serde::Deserialize)]
    struct LiveFrame<'a> {
        data: &'a str,
        #[serde(rename = "sessionId")]
        session: i64,
    }

    pub fn live(app: &AppHandle, id: u32, frames: tauri::ipc::Channel<tauri::ipc::Response>) -> Result<()> {
        stop_live(|l| l.tab == id);
        let Some((_, webview)) = tab_parts(id) else { return Ok(()) };
        let stream = frames.id();
        let handle = app.clone();
        let handler = DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            // SAFETY: main thread.
            let json = read(|s| unsafe { args.ParameterObjectAsJson(s) });
            let (app, frames) = (handle.clone(), frames.clone());
            tauri::async_runtime::spawn_blocking(move || {
                use base64::{engine::general_purpose::STANDARD, Engine};
                let Ok(frame) = serde_json::from_str::<LiveFrame>(&json) else { return };
                if let Ok(picture) = STANDARD.decode(frame.data) {
                    let _ = frames.send(tauri::ipc::Response::new(picture));
                }
                // Answered only once it's sent: Chromium holds back new frames meanwhile, so they can't pile up.
                let session = frame.session;
                let _ = run(&app, move |_| {
                    if LIVE.with(|l| l.borrow().iter().any(|l| l.stream == stream)) {
                        devtools_raw(id, "Page.screencastFrameAck", serde_json::json!({ "sessionId": session }), |_| {});
                    }
                    Ok(())
                });
            });
            Ok(())
        }));
        let mut token = 0i64;
        // SAFETY: main thread.
        let receiver = unsafe {
            let receiver = webview
                .GetDevToolsProtocolEventReceiver(&HSTRING::from("Page.screencastFrame"))
                .map_err(|e| msg(e.to_string()))?;
            receiver.add_DevToolsProtocolEventReceived(&handler, &mut token).map_err(|e| msg(e.to_string()))?;
            receiver
        };
        LIVE.with(|l| l.borrow_mut().push(Live { stream, tab: id, receiver, token }));
        devtools_raw(id, "Page.enable", serde_json::json!({}), |_| {});
        // Every other frame: plenty for a video, and half the work while Relay is animating over it.
        let params = serde_json::json!({ "format": "jpeg", "quality": 75, "maxWidth": 2560, "maxHeight": 1600, "everyNthFrame": 2 });
        devtools_raw(id, "Page.startScreencast", params, |_| {});
        Ok(())
    }

    /// Stops the stream with this channel id, if it's running.
    pub fn live_stop(stream: u32) -> Result<()> {
        stop_live(|l| l.stream == stream);
        Ok(())
    }

    fn stop_live(which: impl Fn(&Live) -> bool) {
        let ended: Vec<Live> = LIVE.with(|l| {
            let mut l = l.borrow_mut();
            let (ended, kept) = std::mem::take(&mut *l).into_iter().partition(which);
            *l = kept;
            ended
        });
        for live in ended {
            // SAFETY: main thread.
            let _ = unsafe { live.receiver.remove_DevToolsProtocolEventReceived(live.token) };
            devtools_raw(live.tab, "Page.stopScreencast", serde_json::json!({}), |_| {});
            devtools_raw(live.tab, "Page.disable", serde_json::json!({}), |_| {});
        }
    }

    /// A watched page's last scroll position, and whether a check is under way.
    #[derive(Default)]
    struct Scroll {
        at: Option<(f64, f64)>,
        checking: bool,
    }

    thread_local! {
        static SCROLL: RefCell<HashMap<u32, Scroll>> = RefCell::new(HashMap::new());
    }

    /// Tells the interface which of the pages on screen have scrolled since it last looked.
    pub fn watch_scroll(app: &AppHandle) -> Result<()> {
        let shown: Vec<u32> =
            with(|b| if b.covered || b.fullscreen.is_some() { Vec::new() } else { b.tabs.iter().filter(|(_, t)| t.visible).map(|(id, _)| *id).collect() });
        SCROLL.with(|s| s.borrow_mut().retain(|id, _| shown.contains(id)));
        if main_hwnd(app).is_ok_and(|h| unsafe { windows_sys::Win32::UI::WindowsAndMessaging::IsIconic(h.0 as _) } != 0) {
            return Ok(());
        }
        for id in shown {
            if SCROLL.with(|s| std::mem::replace(&mut s.borrow_mut().entry(id).or_default().checking, true)) {
                continue;
            }
            let handle = app.clone();
            devtools(id, "Page.getLayoutMetrics", serde_json::json!({}), move |metrics| {
                let view = metrics.as_ref().and_then(|m| m.get("cssVisualViewport"));
                let num = |k: &str| view.and_then(|v| v.get(k)).and_then(|v| v.as_f64());
                let moved = SCROLL.with(|s| {
                    let mut s = s.borrow_mut();
                    let Some(page) = s.get_mut(&id) else { return false };
                    page.checking = false;
                    let (Some(x), Some(y)) = (num("pageX"), num("pageY")) else { return false };
                    // (A page newly watched only sets its starting point.)
                    page.at.replace((x, y)).is_some_and(|(lx, ly)| (lx - x).abs() >= 1.0 || (ly - y).abs() >= 1.0)
                });
                if moved {
                    let _ = handle.emit("browser-scrolled", id);
                }
            });
        }
        Ok(())
    }

    /// One look at the pointer (off the main thread: only a move while there's a `split` goes to it).
    pub fn watch_near_strip(app: &AppHandle, split: bool) -> Result<()> {
        use windows_sys::Win32::{Foundation::POINT, UI::WindowsAndMessaging::GetCursorPos};
        /// Where the pointer was at the last look, and the tab last told of (0 for none).
        static AT: AtomicI64 = AtomicI64::new(i64::MIN);
        static NEAR: AtomicU32 = AtomicU32::new(0);
        let mut p = POINT { x: 0, y: 0 };
        if split {
            // SAFETY: a plain read (it fails while the screen is locked).
            if unsafe { GetCursorPos(&mut p) } == 0 {
                return Ok(());
            }
            let at = (i64::from(p.x) << 32) | i64::from(p.y as u32);
            if AT.swap(at, Ordering::Relaxed) == at {
                return Ok(());
            }
        } else {
            AT.store(i64::MIN, Ordering::Relaxed);
            if NEAR.load(Ordering::Relaxed) == 0 {
                return Ok(());
            }
        }
        run(app, move |app| {
            use windows_sys::Win32::{
                Graphics::Gdi::ScreenToClient,
                UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON},
                UI::WindowsAndMessaging::{GetAncestor, WindowFromPoint, GA_ROOT},
            };
            let near = split
                .then(|| {
                    let main = main_hwnd(app).ok()?;
                    let scale = app.get_webview_window("main")?.scale_factor().ok()?;
                    // SAFETY: main thread; plain reads.
                    let (over, held) = unsafe { (GetAncestor(WindowFromPoint(p), GA_ROOT) == main.0 as _, GetAsyncKeyState(VK_LBUTTON.into()) < 0) };
                    // (Not under another window, nor while something's being dragged or selected on the page.)
                    if !over || held {
                        return None;
                    }
                    let mut at = p;
                    unsafe { ScreenToClient(main.0 as _, &mut at) };
                    with(|b| if b.covered { None } else { super::near_strip(&b.on_screen(), (super::NEAR_STRIP * scale).round() as i32, at.x, at.y) })
                })
                .flatten();
            if NEAR.swap(near.unwrap_or(0), Ordering::Relaxed) != near.unwrap_or(0) {
                let _ = app.emit("browser-near-strip", near);
            }
            Ok(())
        })
    }

    pub fn set_sleep(sleep_minutes: Option<u32>, unload_minutes: Option<u32>) -> Result<()> {
        let minutes = |m: Option<u32>| m.map(|m| Duration::from_secs(u64::from(m.max(1)) * 60));
        with(|b| {
            b.sleep_after = Some(minutes(sleep_minutes));
            b.unload_after = Some(minutes(unload_minutes));
        });
        Ok(())
    }

    /// Settings > Browser: the tracking prevention level. The tabs share one profile, so one tab's webview sets it
    /// for all of them, and tabs made later are given it as they're wired.
    pub fn set_tracking(level: COREWEBVIEW2_TRACKING_PREVENTION_LEVEL) -> Result<()> {
        with(|b| b.tracking = Some(level));
        if let Some(webview) = with(|b| b.tabs.values().next().map(|t| t.webview.clone())) {
            // SAFETY: main thread.
            unsafe { tab_profile(&webview).and_then(|p| p.cast::<ICoreWebView2Profile3>()).and_then(|p| p.SetPreferredTrackingPreventionLevel(level)) }
                .map_err(|e| msg(e.to_string()))?;
        }
        Ok(())
    }

    /// Settings > Browser: YouTube's theater mode, through any one tab (see youtube.rs).
    pub fn set_youtube_theater(enabled: bool) -> Result<()> {
        let webview = with(|b| b.tabs.values().next().map(|t| t.webview.clone()));
        // SAFETY: main thread.
        unsafe { super::youtube::set_theater(enabled, webview.as_ref()) }.map_err(|e| msg(e.to_string()))
    }

    /// The address a tab shows now (main thread): a blocked page's while its warning is up.
    pub(super) fn tab_source(id: u32) -> Option<String> {
        if let Some(page) = with(|b| b.instances.get(&id).and_then(|i| i.blocked.clone())) {
            return Some(page.url);
        }
        let (_, webview) = tab_parts(id)?;
        // SAFETY: main thread.
        Some(read(|s| unsafe { webview.Source(s) }))
    }

    /// Why the page a tab shows was blocked, if it was.
    pub(super) fn blocked_problem(id: u32) -> Option<String> {
        with(|b| b.instances.get(&id).and_then(|i| i.blocked.as_ref().map(|r| r.problem.clone())))
    }

    /// The certificate of the page a tab shows a warning for.
    pub(super) fn blocked_certificate(id: u32) -> Option<super::Certificate> {
        with(|b| b.instances.get(&id).filter(|i| i.blocked.is_some()).and_then(|i| i.refused_certificate.clone()))
    }

    /// What's wrong with the certificate of `url`'s site, if the person opened it anyway.
    pub(super) fn exception_problem(url: &str) -> Option<String> {
        with(|b| b.exceptions.problem(url))
    }

    /// Whether the engine refused `url`'s site even when the person allowed its certificate.
    pub(super) fn secure_only(url: &str) -> bool {
        with(|b| b.exceptions.secure_only(url))
    }

    pub(super) fn certificate_allowed(url: &str, certificate: &str) -> bool {
        with(|b| b.exceptions.allows(url, certificate))
    }

    /// Where the tab's last navigation was headed if it failed.
    pub(super) fn load_failed(id: u32) -> Option<String> {
        with(|b| b.instances.get(&id).and_then(|i| i.load_failed.clone()))
    }

    /// Relay refused `uri`'s certificate. True when it's the page the tab was going to, which is then blocked,
    /// rather than something a page uses (a picture).
    pub(super) fn refuse_certificate(id: u32, generation: u32, uri: String, problem: String, certificate: Option<String>, details: Option<super::Certificate>) -> bool {
        with(|b| {
            let Some(i) = b.instances.get_mut(&id).filter(|i| i.generation == generation) else { return false };
            let page = i.navigation.is_some() && super::policy::same_host(&uri, &i.navigation_uri);
            if page {
                i.refused = Some(Refused { url: uri, problem, certificate, replaced: false });
                i.refused_certificate = details;
            }
            page
        })
    }

    /// Whether a tab's page is playing sound: it's never unloaded then (nor can it be suspended).
    fn playing_audio(webview: &ICoreWebView2) -> bool {
        let mut playing = BOOL::default();
        // SAFETY: main thread.
        webview.cast::<ICoreWebView2_8>().is_ok_and(|w| unsafe { w.IsDocumentPlayingAudio(&mut playing) }.is_ok() && playing.as_bool())
    }

    /// Runs a one-off script in a tab's page, as if the person had just clicked there, and gives its answer. An
    /// error when the tab is asleep or unloaded, or its page doesn't answer in time.
    pub(super) async fn evaluate(app: &AppHandle, id: u32, script: String) -> Result<serde_json::Value> {
        let (answer, wait) = tokio::sync::oneshot::channel();
        run_wait(app, move |_| {
            if !with(|b| b.tabs.get(&id).is_some_and(|t| !t.asleep)) {
                return Err(msg("That tab isn't running."));
            }
            devtools(id, "Runtime.evaluate", serde_json::json!({"expression": script, "returnByValue": true, "userGesture": true}), move |result| {
                let _ = answer.send(result.and_then(|mut r| r.pointer_mut("/result/value").map(serde_json::Value::take)));
            });
            Ok(())
        })
        .await?;
        tokio::time::timeout(Duration::from_secs(2), wait).await.ok().and_then(|r| r.ok()).flatten().ok_or_else(|| msg("The page didn't answer."))
    }

    /// Wakes a sleeping tab without showing it, and gives it as long again before it sleeps.
    pub(super) async fn rouse(app: &AppHandle, id: u32) -> Result<()> {
        run_wait(app, move |_| {
            let asleep = with(|b| {
                let t = b.tabs.get_mut(&id).filter(|t| !t.visible)?;
                t.hidden_since = Some(Instant::now());
                t.checking = false;
                t.safe_at_sleep = false;
                std::mem::take(&mut t.asleep).then(|| t.webview.clone())
            });
            if let Some(w3) = asleep.and_then(|w| w.cast::<ICoreWebView2_3>().ok()) {
                // SAFETY: main thread.
                unsafe { w3.Resume() }.map_err(|e| msg(e.to_string()))?;
            }
            Ok(())
        })
        .await
    }

    // Only a boolean crosses the page boundary. Treat unknown or inaccessible
    // editing surfaces conservatively. No general test can recognize every SPA draft.
    const SAFE_TO_DISCARD: &str = r#"(() => {
        if (document.designMode === "on" || document.querySelector('iframe, [contenteditable]:not([contenteditable="false"]), [role="textbox"], canvas')) return false;
        for (const e of document.querySelectorAll('input, textarea, select')) {
            if (e instanceof HTMLSelectElement) {
                if ([...e.options].some(o => o.selected !== o.defaultSelected)) return false;
            } else if (e.type !== 'hidden' && (e.value !== e.defaultValue || e.checked !== e.defaultChecked)) return false;
        }
        return ![...document.querySelectorAll('audio, video')].some(e => !e.paused && !e.ended);
    })()"#;

    /// For an unload the user asked for (the tab menu, Unload Other Tabs): only what would really be lost,
    /// typed text and playing media. A text field or text area on screen whose text differs from what the
    /// page gave it, a page in design mode, or media playing keeps the tab. An iframe, canvas or rich-text
    /// box alone doesn't (nearly every site has one, so the automatic check above refuses almost every tab),
    /// and neither do checkboxes, radios and selects, which sites set from their own code (YouTube ticks a
    /// hidden checkbox, Wikipedia's appearance settings are radios) and whose loss costs nothing. Audio and
    /// downloads are checked natively as well.
    const SAFE_TO_UNLOAD: &str = r#"(() => {
        if (document.designMode === "on") return false;
        const text = /^(|text|search|email|url|tel|number|password)$/;
        for (const e of document.querySelectorAll('input, textarea')) {
            if (!e.getClientRects().length) continue;
            if ((e instanceof HTMLTextAreaElement || text.test(e.type)) && e.value !== e.defaultValue) return false;
        }
        return ![...document.querySelectorAll('audio, video')].some(e => !e.paused && !e.ended);
    })()"#;

    /// A site you've let send notifications: asleep or unloaded it couldn't, so its tab stays awake out of sight.
    const NOTIFIES: &str = "'Notification' in window && Notification.permission === 'granted'";

    #[derive(Clone, Copy)]
    struct Idle {
        id: u32,
        generation: u32,
        since: Instant,
    }

    impl Idle {
        fn valid(self, b: &Browser) -> bool {
            b.current(self.id, self.generation)
                && b.instances[&self.id].navigation.is_none()
                && b.tabs.get(&self.id).is_some_and(|t| !t.visible && t.hidden_since == Some(self.since))
        }
    }

    fn downloading(id: u32) -> bool {
        let mut downloads = with(|b| b.instances.get_mut(&id).map(|i| std::mem::take(&mut i.downloads)).unwrap_or_default());
        downloads.retain(|op| {
            let mut state = COREWEBVIEW2_DOWNLOAD_STATE::default();
            let mut reason = COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON::default();
            unsafe {
                (op.State(&mut state).is_ok() && state == COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS)
                    || (op.InterruptReason(&mut reason).is_ok() && reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_PAUSED)
            }
        });
        let busy = !downloads.is_empty();
        with(|b| {
            if let Some(i) = b.instances.get_mut(&id) {
                i.downloads.extend(downloads);
            }
        });
        busy
    }

    // Called outside WebView2 callbacks. Validate again immediately before retiring the controller,
    // since a tab can have been selected or navigated while its safety check was pending.
    fn discard_idle(app: &AppHandle, idle: Idle) -> bool {
        let id = idle.id;
        if !with(|b| idle.valid(b) && b.active != Some(id)) {
            return false;
        }
        let Some((_, w)) = tab_parts(id) else { return false };
        if playing_audio(&w) || downloading(id) {
            return false;
        }
        let url = read(|s| unsafe { w.Source(s) });
        if super::web_url(&url).is_err() || !with(|b| idle.valid(b) && b.active != Some(id)) {
            return false;
        }
        if close(id).is_err() {
            return false;
        }
        with(|b| b.unloaded.insert(id, url));
        let _ = app.emit_to("main", "browser-unloaded", id);
        true
    }

    pub async fn unload(app: &AppHandle, ids: Vec<u32>) -> Result<Vec<u32>> {
        let mut seen = std::collections::HashSet::new();
        let mut unloaded = Vec::new();
        for id in ids.into_iter().filter(|id| seen.insert(*id)) {
            let (started, start_rx) = tokio::sync::oneshot::channel();
            let (answer, answer_rx) = tokio::sync::oneshot::channel();
            run_wait(app, move |_| {
                let idle = with(|b| {
                    let t = b.tabs.get(&id)?;
                    let since = t.hidden_since?;
                    let i = b.instances.get(&id)?;
                    let idle = Idle { id, generation: i.generation, since };
                    if t.checking || b.active == Some(id) || !idle.valid(b) { return None; }
                    b.tabs.get_mut(&id)?.checking = true;
                    Some(idle)
                });
                let _ = started.send(idle);
                if idle.is_some() {
                    devtools(id, "Runtime.evaluate", serde_json::json!({"expression": SAFE_TO_UNLOAD, "returnByValue": true}), move |result| {
                        let safe = result.as_ref().and_then(|v| v.pointer("/result/value")).and_then(|v| v.as_bool()) == Some(true);
                        let _ = answer.send(safe);
                    });
                }
                Ok(())
            }).await?;
            let Some(idle) = start_rx.await.ok().flatten() else { continue };
            let safe = tokio::time::timeout(Duration::from_secs(2), answer_rx).await.ok().and_then(|v| v.ok()) == Some(true);
            let (done, done_rx) = tokio::sync::oneshot::channel();
            run_wait(app, move |app| {
                let result = safe && discard_idle(app, idle);
                with(|b| {
                    if b.current(id, idle.generation) {
                        if let Some(t) = b.tabs.get_mut(&id).filter(|t| t.hidden_since == Some(idle.since)) { t.checking = false; }
                    }
                });
                let _ = done.send(result);
                Ok(())
            }).await?;
            if done_rx.await.unwrap_or(false) { unloaded.push(id); }
        }
        Ok(unloaded)
    }


    fn finish_idle(app: &AppHandle, idle: Idle, safe: bool) {
        let id = idle.id;
        let (unload, suspend) = with(|b| {
            if !idle.valid(b) {
                if let Some(t) = b.tabs.get_mut(&id).filter(|t| t.hidden_since == Some(idle.since)) {
                    t.checking = false;
                }
                return (false, false);
            }
            let t = b.tabs.get_mut(&id).unwrap();
            t.checking = false;
            let elapsed = idle.since.elapsed();
            let unload = safe && b.active != Some(id) && b.unload_after.flatten().is_some_and(|n| elapsed >= n);
            let sleep = !t.asleep && b.sleep_after.unwrap_or(Some(SLEEP_AFTER)).is_some_and(|n| elapsed >= n);
            (unload, sleep)
        });
        if !unload && !suspend {
            return;
        }
        if unload {
            discard_idle(app, idle);
        } else if suspend {
            let Some((_, w)) = tab_parts(id) else { return };
            if playing_audio(&w) || downloading(id) { return; }
            if let Ok(w3) = w.cast::<ICoreWebView2_3>() {
                let done = TrySuspendCompletedHandler::create(Box::new(move |result, success| {
                    with(|b| {
                        if idle.valid(b) {
                            let t = b.tabs.get_mut(&id).unwrap();
                            t.checking = false;
                            t.asleep = result.is_ok() && success;
                            t.safe_at_sleep = t.asleep && safe;
                        } else if let Some(t) = b.tabs.get_mut(&id).filter(|t| t.hidden_since == Some(idle.since)) {
                            t.checking = false;
                        }
                    });
                    Ok(())
                }));
                with(|b| {
                    if let Some(t) = b.tabs.get_mut(&id) {
                        t.checking = true;
                    }
                });
                if unsafe { w3.TrySuspend(&done) }.is_err() {
                    with(|b| {
                        if let Some(t) = b.tabs.get_mut(&id) {
                            t.checking = false;
                        }
                    });
                }
            }
        }
    }

    pub fn sleep_idle(app: &AppHandle) -> Result<()> {
        spare_memory();
        release_blank();
        let jobs = with(|b| {
            // Release short-lived response references even on pages that go
            // quiet, without adding a separate polling timer.
            for i in b.instances.values_mut() { i.prune_icon_responses(); }
            let sleep = b.sleep_after.unwrap_or(Some(SLEEP_AFTER));
            let unload = b.unload_after.flatten();
            b.tabs
                .iter_mut()
                .filter_map(|(&id, t)| {
                    let since = t.hidden_since?;
                    let i = b.instances.get(&id)?;
                    if t.checking || i.navigation.is_some() {
                        return None;
                    }
                    let discard = b.active != Some(id) && unload.is_some_and(|d| since.elapsed() >= d);
                    let suspend = !t.asleep && sleep.is_some_and(|d| since.elapsed() >= d);
                    if !(discard || suspend) {
                        return None;
                    }
                    t.checking = true;
                    Some((Idle { id, generation: i.generation, since }, t.asleep, t.safe_at_sleep, unload.is_some()))
                })
                .collect::<Vec<_>>()
        });
        for (idle, asleep, safe, check) in jobs {
            if asleep {
                finish_idle(app, idle, safe);
                continue;
            }
            let handle = app.clone();
            // Whether it's safe to unload only matters when tabs are unloaded at all.
            let safe = if check { SAFE_TO_DISCARD } else { "false" };
            devtools(
                idle.id,
                "Runtime.evaluate",
                serde_json::json!({"expression": format!("[{NOTIFIES}, {safe}]"), "returnByValue": true}),
                move |result| {
                    let told = |i: usize| result.as_ref().and_then(|r| r.pointer(&format!("/result/value/{i}"))).and_then(|v| v.as_bool()) == Some(true);
                    if told(0) {
                        with(|b| if let Some(t) = b.tabs.get_mut(&idle.id).filter(|t| t.hidden_since == Some(idle.since)) { t.checking = false; });
                        return;
                    }
                    let safe = told(1);
                    // Do not close a controller inside its own WebView2 callback.
                    tauri::async_runtime::spawn(async move {
                        let _ = run(&handle, move |app| {
                            finish_idle(app, idle, safe);
                            Ok(())
                        });
                    });
                },
            );
        }
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn a_notch_opens_every_pixel_its_corners_touch_and_no_more() {
            for (width, height, radius) in [(48, 20, 10), (60, 25, 13), (72, 30, 15), (79, 33, 16), (79, 33, 17), (96, 40, 20)] {
                let n = crate::browser::Notch { x: 0, width, height, radius };
                for y in 0..height {
                    // The nearest point of a pixel to the corner's centre is its lower or upper right.
                    let touched = |x: i32| {
                        let (across, down) = (f64::from((radius - x - 1).max(0)), f64::from((y - (height - radius)).max(0)));
                        across.hypot(down) < f64::from(radius)
                    };
                    let first = (0..radius).find(|&x| touched(x)).unwrap_or(radius);
                    assert_eq!(n.inset(y), first, "{width}x{height} r{radius}, row {y}");
                }
            }
        }

        #[test]
        fn only_the_last_press_makes_a_middle_click_and_only_once() {
            use windows_sys::Win32::UI::WindowsAndMessaging::{WM_CREATE, WM_LBUTTONDOWN, WM_MBUTTONDOWN, WM_PARENTNOTIFY};
            // SAFETY: with no window, Windows' own part does nothing.
            let told = |what: u32| unsafe { host_proc(std::ptr::null_mut(), WM_PARENTNOTIFY, what as usize, 0) };
            assert!(!middle_clicked());
            told(WM_MBUTTONDOWN);
            told(WM_CREATE);
            assert!(middle_clicked());
            assert!(!middle_clicked());
            told(WM_MBUTTONDOWN);
            told(WM_LBUTTONDOWN);
            assert!(!middle_clicked());
        }

        #[test]
        fn the_pointer_is_near_a_strip_only_in_the_top_of_its_page() {
            let pane = |tab, x| Pane { tab, bounds: Bounds { x, y: 60, width: 400, height: 500, radius: 10 } };
            let near = |x, y| crate::browser::near_strip(&[pane(3, 100), pane(5, 512)], 40, x, y);
            assert_eq!([near(100, 60), near(499, 99), near(512, 60)], [Some(3), Some(3), Some(5)]);
            // Above it, below its reach, and in the gap between the two.
            assert_eq!([near(200, 59), near(200, 100), near(505, 70), near(912, 70)], [None; 4]);
        }

        #[test]
        #[ignore = "requires a Windows desktop and WebView2"]
        #[allow(deprecated)]
        fn native_tab_lifecycle() {
            use tauri::{WebviewUrl, WebviewWindowBuilder};
            let dir = tempfile::tempdir().unwrap();
            let mut ctx = tauri::generate_context!();
            ctx.config_mut().app.windows.clear();
            ctx.config_mut().identifier = format!("com.relay.test.{}", uuid::Uuid::new_v4().simple());
            let mut app = tauri::Builder::default().any_thread().build(ctx).unwrap();
            // Navigation callbacks record history, even in this isolated WebView2 fixture.
            let state = crate::state::AppState::init_in(dir.path().join("data"), dir.path().join("config"), dir.path().join("documents")).unwrap();
            app.manage(std::sync::Arc::new(state));
            let window = WebviewWindowBuilder::new(&app, "main", WebviewUrl::External("about:blank".parse().unwrap()))
                .visible(false)
                .focused(false)
                .data_directory(dir.path().join("shell"))
                .additional_browser_args(super::super::WEBVIEW_ARGS)
                .build()
                .unwrap();
            let handle = app.handle().clone();
            let pump = |app: &mut tauri::App, ready: &dyn Fn() -> bool| {
                let start = Instant::now();
                while !ready() {
                    assert!(start.elapsed() < Duration::from_secs(15), "native tab timed out");
                    app.run_iteration(|_, _| {});
                    std::thread::sleep(Duration::from_millis(2));
                }
            };
            create_env(&handle).unwrap();
            pump(&mut app, &|| with(|b| b.env.is_some()));
            let whole = Bounds { x: 0, y: 0, width: 800, height: 600, radius: 10 };
            layout(vec![Pane { tab: 1, bounds: whole }], None).unwrap();
            let start = Instant::now();
            for id in 1..=11 {
                create_tab(&handle, id, "about:blank".into(), None).unwrap();
                activate(&handle, id, false, true).unwrap();
                if id == 2 {
                    close(id).unwrap();
                }
            }
            activate(&handle, 1, false, true).unwrap();
            pump(&mut app, &|| with(|b| b.tabs.len() == 10));
            println!("Ten Relay controllers ready after {:?}", start.elapsed());
            // A Library slide moves the host without resizing its viewport or losing its clip.
            for (sequence, x) in [(2, 256), (4, 418), (6, 0)] {
                let bounds = Bounds { x, y: 0, width: 800, height: 600, radius: 10 };
                layout(vec![Pane { tab: 1, bounds }], Some(sequence)).unwrap();
                layout(vec![Pane { tab: 1, bounds: Bounds { x: 99, ..bounds } }], Some(sequence - 1)).unwrap();
                assert_eq!(with(|b| b.placed(1).unwrap().x), x);
                let (host, controller) = with(|b| (b.tabs[&1].host, b.tabs[&1].controller.clone()));
                use windows_sys::Win32::{
                    Foundation::POINT,
                    Graphics::Gdi::{ClientToScreen, CreateRectRgn, DeleteObject, GetWindowRgn, PtInRegion},
                    UI::WindowsAndMessaging::GetParent,
                };
                unsafe {
                    let mut parent_origin = POINT { x: 0, y: 0 };
                    let mut host_origin = parent_origin;
                    assert_ne!(ClientToScreen(GetParent(host.0 as _), &mut parent_origin), 0);
                    assert_ne!(ClientToScreen(host.0 as _, &mut host_origin), 0);
                    assert_eq!(host_origin.x - parent_origin.x, x);
                    let mut rect = RECT::default();
                    controller.Bounds(&mut rect).unwrap();
                    assert_eq!((rect.right, rect.bottom), (800, 600));
                    let region = CreateRectRgn(0, 0, 0, 0);
                    assert_ne!(GetWindowRgn(host.0 as _, region), 0);
                    for edge in [0, 799] {
                        assert_ne!(PtInRegion(region, edge, 0), 0);
                        assert_eq!(PtInRegion(region, edge, 599), 0);
                    }
                    assert_ne!(PtInRegion(region, 400, 599), 0);
                    DeleteObject(region);
                }
            }
            with(|b| {
                assert_eq!(b.active, Some(1));
                assert!(!b.tabs.contains_key(&2));
                assert_eq!(b.tabs.values().filter(|t| t.visible).count(), 1);
                assert!(b.tabs[&1].visible);
            });
            // A notch opens in the page's top edge alone, stays through a resize, and closes.
            let at = |x, y| {
                use windows_sys::Win32::Graphics::Gdi::{CreateRectRgn, DeleteObject, GetWindowRgn, PtInRegion};
                let host = with(|b| b.tabs[&1].host);
                unsafe {
                    let region = CreateRectRgn(0, 0, 0, 0);
                    assert_ne!(GetWindowRgn(host.0 as _, region), 0);
                    let inside = PtInRegion(region, x, y) != 0;
                    DeleteObject(region);
                    inside
                }
            };
            notch(1, Some(crate::browser::Notch { x: 370, width: 60, height: 30, radius: 10 })).unwrap();
            assert_eq!([at(370, 12), at(400, 29), at(429, 12)], [false; 3]);
            assert_eq!([at(369, 12), at(430, 12), at(400, 30), at(370, 29)], [true; 4]);
            // It meets the edge square.
            assert_eq!([at(369, 0), at(370, 0), at(429, 0), at(430, 0)], [true, false, false, true]);
            layout(vec![Pane { tab: 1, bounds: Bounds { height: 500, ..whole } }], None).unwrap();
            assert!(!at(400, 10) && at(400, 499) && !at(400, 500));
            notch(1, None).unwrap();
            assert!(at(400, 10));
            layout(vec![Pane { tab: 1, bounds: whole }], None).unwrap();
            // Side by side: nothing changes on screen until both are placed, then both show, and going from one to
            // the other moves neither. One page alone again is placed the same way.
            let half = |x| Bounds { x, y: 0, width: 396, height: 600, radius: 10 };
            let shown = || with(|b| { let mut ids: Vec<_> = b.tabs.iter().filter(|(_, t)| t.visible).map(|(id, _)| *id).collect(); ids.sort(); ids });
            activate(&handle, 3, false, false).unwrap();
            assert_eq!(shown(), [1]);
            layout(vec![Pane { tab: 1, bounds: half(0) }, Pane { tab: 3, bounds: half(404) }], Some(7)).unwrap();
            assert_eq!(shown(), [1, 3]);
            for (id, x) in [(1, 0), (3, 404)] {
                let mut rect = RECT::default();
                unsafe { with(|b| b.tabs[&id].controller.clone()).Bounds(&mut rect).unwrap() };
                assert_eq!((rect.right, rect.bottom, with(|b| b.placed(id).unwrap().x)), (396, 600, x));
            }
            activate(&handle, 1, false, false).unwrap();
            assert_eq!((shown(), with(|b| b.placed(3))), (vec![1, 3], Some(half(404))));
            assert!(foreground(3, with(|b| b.instances[&3].generation), false), "the page beside the one in front is on screen too");
            activate(&handle, 4, false, true).unwrap();
            assert_eq!(shown(), [1, 3]);
            layout(vec![Pane { tab: 4, bounds: whole }], Some(8)).unwrap();
            assert_eq!(shown(), [4]);
            activate(&handle, 1, false, true).unwrap();
            assert_eq!(shown(), [1]);
            set_sleep(Some(1), None).unwrap();
            with(|b| {
                for tab in b.tabs.values_mut().filter(|t| !t.visible) {
                    tab.hidden_since = Some(Instant::now() - Duration::from_secs(90));
                }
            });
            let retry = std::cell::Cell::new(Instant::now());
            sleep_idle(&handle).unwrap();
            pump(&mut app, &|| {
                if retry.get().elapsed() > Duration::from_millis(300) {
                    retry.set(Instant::now());
                    // A navigation may still be finishing on the first pass.
                    sleep_idle(&handle).unwrap();
                }
                with(|b| b.tabs.values().filter(|t| t.asleep).count() == 9)
            });
            activate(&handle, 3, false, true).unwrap();
            assert!(!with(|b| b.tabs[&3].asleep));
            activate(&handle, 4, false, true).unwrap();
            assert!(with(|b| b.tabs[&4].visible && !b.tabs[&4].asleep));
            // With sleeping off, a tab long out of sight uses less memory until it shows; one just left doesn't.
            let level = |id: u32| {
                let (_, w) = tab_parts(id).unwrap();
                let mut level = COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL::default();
                unsafe { w.cast::<ICoreWebView2_19>().unwrap().MemoryUsageTargetLevel(&mut level).unwrap() };
                level
            };
            set_sleep(None, None).unwrap();
            with(|b| {
                b.tabs.get_mut(&3).unwrap().hidden_since = Some(Instant::now() - SLEEP_AFTER);
                b.tabs.get_mut(&1).unwrap().hidden_since = Some(Instant::now());
            });
            spare_memory();
            assert_eq!(level(3), COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW);
            assert!(!with(|b| b.tabs[&1].low_memory || b.tabs[&4].low_memory));
            activate(&handle, 3, false, true).unwrap();
            assert_eq!(level(3), COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL);
            activate(&handle, 4, false, true).unwrap();
            assert_eq!(level(3), COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL, "switching away leaves it as it is");
            assert_eq!(level(4), COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL, "woken from sleep");
            set_sleep(Some(1), None).unwrap();
            // Exercise the actual page check without exporting any field values.
            let verify = |app: &mut tauri::App, expression: &str| {
                let answer = std::rc::Rc::new(std::cell::Cell::new(None));
                let result = answer.clone();
                devtools(4, "Runtime.evaluate", serde_json::json!({"expression": expression, "returnByValue": true}), move |value| {
                    result.set(value.and_then(|v| v.pointer("/result/value").and_then(|n| n.as_bool())));
                });
                pump(app, &|| answer.get().is_some());
                answer.get().unwrap()
            };
            assert!(verify(&mut app, SAFE_TO_DISCARD));
            assert!(verify(&mut app, "document.body.innerHTML = '<textarea></textarea>'; document.body.firstChild.value = 'draft'; true"));
            assert!(!verify(&mut app, SAFE_TO_DISCARD));
            assert!(!verify(&mut app, SAFE_TO_UNLOAD), "a visible edited field keeps the tab when asked too");
            // What nearly every site has (an iframe, checkboxes and radios the page sets itself) blocks only
            // the automatic unload.
            assert!(verify(&mut app, "document.body.innerHTML = '<iframe></iframe><input type=checkbox hidden><input type=radio>'; document.body.children[1].checked = true; document.body.children[2].checked = true; true"));
            assert!(!verify(&mut app, SAFE_TO_DISCARD));
            assert!(verify(&mut app, SAFE_TO_UNLOAD));
            for id in 1..=11 {
                close(id).unwrap();
            }
            // Covered by Relay, a page that moves (a video, say) goes on sending its frames, until stopped.
            // (Covered while it may still be loading, as when the command bar opens on a page just opened. The page
            // moves by itself: one drawn on from here could be replaced by the document still loading.)
            let moving = super::super::favicon_fixture::Site::start();
            create_tab(&handle, 20, format!("{}moving", moving.url), None).unwrap();
            activate(&handle, 20, false, true).unwrap();
            pump(&mut app, &|| with(|b| b.tabs.get(&20).is_some_and(|t| t.visible)));
            cover(&handle, true).unwrap();
            let sizes = Arc::new(std::sync::Mutex::new(Vec::new()));
            let got = sizes.clone();
            let frames = tauri::ipc::Channel::new(move |body| {
                if let tauri::ipc::InvokeResponseBody::Raw(picture) = body {
                    let image = image::load_from_memory(&picture).unwrap();
                    got.lock().unwrap().push((image.width(), image.height()));
                }
                Ok(())
            });
            let stream = frames.id();
            live(&handle, 20, frames).unwrap();
            let wait = |app: &mut tauri::App, ms: u64| {
                let until = Instant::now() + Duration::from_millis(ms);
                pump(app, &|| Instant::now() >= until);
            };
            wait(&mut app, 1800);
            let (count, last) = { let sizes = sizes.lock().unwrap(); (sizes.len(), sizes.last().copied()) };
            println!("A covered page sent {count} frames in 1.8s, the last {last:?}");
            assert!(count > 18, "a covered page must keep moving");
            live_stop(stream).unwrap();
            wait(&mut app, 200);
            let stopped = sizes.lock().unwrap().len();
            wait(&mut app, 400);
            assert_eq!(sizes.lock().unwrap().len(), stopped, "no frames once stopped");
            cover(&handle, false).unwrap();
            close(20).unwrap();
            // A real local HTTP favicon is returned by GetFavicon at a much
            // smaller resolution than its original network payload. Verify the
            // production controller pipeline publishes the full 64px instead.
            let site = super::super::favicon_fixture::Site::start();
            create_tab(&handle, 12, site.url.clone(), None).unwrap();
            activate(&handle, 12, false, true).unwrap();
            pump(&mut app, &|| with(|b| b.instances[&12].icon.as_ref().is_some_and(|i| i.size == 64) && b.instances[&12].icon_native.is_some()));
            let (high, version, generation) = with(|b| {
                let i = &b.instances[&12];
                (i.icon.clone().unwrap(), i.icon_version, i.generation)
            });
            assert_eq!(site.hits(), 1, "Relay must not make a second request for the original icon");
            // The browser can use the native 1x frame at 100% scaling and the
            // original higher-density image instead on high-DPI monitors.
            if with(|b| b.instances[&12].icon_native.as_ref().unwrap().size) == 16 {
                let variants = with(|b| b.instances[&12].icon_variants().unwrap());
                assert_eq!((variants.native_size, variants.original_size), (16, 64));
            }
            println!("Relay preserved the original {}px favicon with one browser request", high.size);
            create_tab(&handle, 13, site.url.clone(), None).unwrap();
            activate(&handle, 13, false, true).unwrap();
            pump(&mut app, &|| with(|b| b.instances[&13].icon.is_some() && b.instances[&13].navigation.is_none()));
            pump(&mut app, &|| with(|b| b.instances[&13].icon.as_ref().is_some_and(|i| i.size == 64)));
            assert!(with(|b| Arc::ptr_eq(&high, b.instances[&13].icon.as_ref().unwrap())), "identical observed content should share the cached icon");
            close(13).unwrap();
            // Simulate restarting Relay while WebView2 retains its disk cache.
            favicon::clear_cache();
            create_tab(&handle, 14, site.url.clone(), None).unwrap();
            activate(&handle, 14, false, true).unwrap();
            pump(&mut app, &|| with(|b| b.instances[&14].icon.as_ref().is_some_and(|i| i.size == 64)));
            println!("Existing WebView2 favicon cache recovered at 64px ({} browser requests)", site.hits());
            close(14).unwrap();
            activate(&handle, 12, false, true).unwrap();
            navigate(&handle, 12, &format!("{}low", site.url)).unwrap();
            pump(&mut app, &|| with(|b| b.instances[&12].icon.as_ref().is_some_and(|i| i.size == 16) && b.instances[&12].navigation.is_none()));
            publish_icon(&handle, 12, generation, version, Some(high), false);
            assert_eq!(with(|b| b.instances[&12].icon.as_ref().unwrap().size), 16, "stale original cannot overwrite a newer navigation");
            navigate(&handle, 12, &format!("{}fallback", site.url)).unwrap();
            pump(&mut app, &|| with(|b| {
                let i = &b.instances[&12];
                i.icon_uri.ends_with("/unknown.png") && i.icon.is_some() && i.navigation.is_none()
            }));
            assert!(with(|b| b.instances[&12].icon_cache_until.is_none() && !b.instances[&12].icon_cached), "unbounded response must use the browser PNG fallback");
            pump(&mut app, &|| with(|b| b.instances[&12].icon.as_ref().is_some_and(|i| i.size == 64)));
            navigate(&handle, 12, &format!("{}vector", site.url)).unwrap();
            pump(&mut app, &|| with(|b| {
                let i = &b.instances[&12];
                i.icon_uri.ends_with("/vector.svg") && i.icon.as_ref().is_some_and(|i| i.size == 64) && i.navigation.is_none()
            }));
            println!("Unbounded PNG and vector favicon recovered through the sandboxed renderer");
            // The isolated recovery world must not bypass CORS. Exercise the
            // exact recovery script from this document against another origin
            // whose image response has no Access-Control-Allow-Origin header.
            let foreign = super::super::favicon_fixture::Site::start();
            let answer = std::rc::Rc::new(RefCell::new(None));
            let result = answer.clone();
            let uri = format!("{}icon.png", foreign.url);
            devtools(12, "Page.getFrameTree", serde_json::json!({}), move |tree| {
                let frame = tree.unwrap().pointer("/frameTree/frame/id").unwrap().as_str().unwrap().to_string();
                devtools(12, "Page.createIsolatedWorld", serde_json::json!({"frameId":frame,"worldName":"RelayFavicon"}), move |world| {
                    let context = world.unwrap()["executionContextId"].as_i64().unwrap();
                    let expression = format!("({})({})", include_str!("browser/favicon_recovery.js"), serde_json::to_string(&uri).unwrap());
                    devtools(12, "Runtime.evaluate", serde_json::json!({"expression":expression,"contextId":context,"awaitPromise":true,"returnByValue":true}), move |value| {
                        *result.borrow_mut() = Some(value);
                    });
                });
            });
            pump(&mut app, &|| answer.borrow().is_some());
            assert_eq!(answer.borrow_mut().take().unwrap().unwrap().pointer("/result/value"), Some(&serde_json::Value::Null), "recovery must respect CORS");

            let dest = dir.path().join("sample.txt");
            super::super::policy::test_destination(Some(dest.clone()));
            navigate(&handle, 12, &format!("{}download", site.url)).unwrap();
            let status = || handle.state::<Arc<crate::state::AppState>>().db(|c| {
                Ok(c.query_row("SELECT status FROM browser_downloads ORDER BY started DESC LIMIT 1", [], |r| r.get::<_, String>(0)).unwrap_or_default())
            }).unwrap();
            pump(&mut app, &|| status() == "active");
            assert!(downloading(12));
            let control = |action| {
                let id: String = handle.state::<Arc<crate::state::AppState>>().db(|c| {
                    Ok(c.query_row("SELECT id FROM browser_downloads ORDER BY started DESC LIMIT 1", [], |r| r.get(0))?)
                }).unwrap();
                super::super::downloads::control(&id, action).unwrap();
            };
            control("pause");
            pump(&mut app, &|| status() == "paused");
            assert!(downloading(12));
            control("resume");
            pump(&mut app, &|| status() == "completed");
            assert_eq!(std::fs::metadata(dest).unwrap().len(), 1048576);
            println!("Approved download paused, resumed and saved");
            let canceled = dir.path().join("cancel.txt");
            super::super::policy::test_destination(Some(canceled.clone()));
            navigate(&handle, 12, &format!("{}download", site.url)).unwrap();
            pump(&mut app, &|| status() == "active");
            control("cancel");
            pump(&mut app, &|| status() == "canceled");
            assert!(!downloading(12));
            assert!(!canceled.exists());

            // Manual unload (the tab menu, Unload Other Tabs) with the timers off: a duplicate id is
            // tried once; the tab in front and a missing one are skipped.
            set_sleep(None, None).unwrap();
            for id in [20, 21, 22] {
                create_tab(&handle, id, site.url.clone(), None).unwrap();
                activate(&handle, id, false, true).unwrap();
                pump(&mut app, &|| with(|b| b.tabs.get(&id).is_some_and(|t| t.visible) && b.instances[&id].navigation.is_none()));
            }
            // (A tab still navigating is skipped by design: wait until all three are idle.)
            pump(&mut app, &|| with(|b| [20, 21, 22].iter().all(|id| b.instances[id].navigation.is_none())));
            let manual = |app: &mut tauri::App, ids: Vec<u32>| {
                let (tx, rx) = std::sync::mpsc::channel();
                let h = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let _ = tx.send(unload(&h, ids).await);
                });
                let result = RefCell::new(None);
                pump(app, &|| {
                    if let Ok(r) = rx.try_recv() {
                        *result.borrow_mut() = Some(r);
                    }
                    result.borrow().is_some()
                });
                result.into_inner().unwrap().unwrap()
            };
            assert_eq!(manual(&mut app, vec![20, 20, 21, 22, 99]), vec![20, 21]);
            with(|b| {
                assert!(!b.tabs.contains_key(&20) && !b.instances.contains_key(&20));
                assert!(b.unloaded.get(&20).is_some_and(|u| u.starts_with(site.url.trim_end_matches('/'))), "keeps the same id and address");
                assert!(!b.tabs.contains_key(&21) && b.tabs.contains_key(&22));
            });
            assert_eq!(manual(&mut app, vec![20]), Vec::<u32>::new(), "already unloaded");
            // Selecting it loads it again under the same id.
            activate(&handle, 20, false, true).unwrap();
            pump(&mut app, &|| with(|b| b.tabs.get(&20).is_some_and(|t| t.visible) && !b.unloaded.contains_key(&20)));
            println!("Manual unload: 2 of 5 requests unloaded, one reloaded under the same id");
            for id in [20, 21, 22] {
                close(id).unwrap();
            }
            // A new tab shows the page area's colour until its page is in, then white behind it again.
            set_loading_background([17, 17, 17]);
            create_tab(&handle, 30, site.url.clone(), None).unwrap();
            let behind = || with(|b| {
                let controller = b.tabs.get(&30)?.controller.cast::<ICoreWebView2Controller2>().unwrap();
                let mut color = COREWEBVIEW2_COLOR::default();
                unsafe { controller.DefaultBackgroundColor(&mut color).unwrap() };
                Some((color.A, color.R, color.G, color.B))
            });
            let first = std::cell::Cell::new(None);
            pump(&mut app, &|| { first.set(behind()); first.get().is_some() });
            assert_eq!(first.get(), Some((255, 17, 17, 17)));
            pump(&mut app, &|| behind() == Some((255, 255, 255, 255)));
            println!("A loading tab showed Relay's colour, then white behind its page");
            close(30).unwrap();
            // A new tab takes the blank one made ahead of it, and its page starts sooner than one that has to
            // wait for a controller; once its page is in, another is ready.
            let blank = || with(|b| b.blank.as_ref().map(|k| k.host.0 as usize));
            // (The tab before took it, and closed before its page was in.)
            prepare_blank(&handle).unwrap();
            let mut times = [Vec::new(), Vec::new()];
            for round in 0..6 {
                pump(&mut app, &|| blank().is_some());
                let ahead = blank();
                let with_blank = round % 2 == 0;
                if !with_blank {
                    with(|b| b.blank.take()).unwrap().close();
                }
                let start = Instant::now();
                create_tab(&handle, 40, site.url.clone(), None).unwrap();
                activate(&handle, 40, false, true).unwrap();
                pump(&mut app, &|| with(|b| !b.instances[&40].navigation_uri.is_empty()));
                times[usize::from(with_blank)].push(start.elapsed());
                assert_eq!(with(|b| Some(b.tabs[&40].host.0 as usize) == ahead), with_blank);
                pump(&mut app, &|| with(|b| b.tabs[&40].visible && b.instances[&40].navigation.is_none()));
                pump(&mut app, &|| blank().is_some());
                if round < 5 {
                    close(40).unwrap();
                }
            }
            println!("A new tab's page started after {:?} with a blank tab ready, {:?} without", times[1], times[0]);
            // So does a link that opens a tab, which keeps its opener.
            let ahead = blank();
            devtools(40, "Runtime.evaluate", serde_json::json!({"expression": "void window.open(location.href + 'low')", "userGesture": true}), |_| {});
            let opened = || with(|b| b.tabs.iter().find(|(&id, _)| id != 40 && id != 12).map(|(&id, t)| (id, t.host.0 as usize)));
            pump(&mut app, &|| opened().is_some());
            let (popup, host) = opened().unwrap();
            assert_eq!(Some(host), ahead);
            pump(&mut app, &|| with(|b| b.instances[&popup].url.ends_with("low") && b.instances[&popup].navigation.is_none()));
            let opener = std::rc::Rc::new(std::cell::Cell::new(None));
            let result = opener.clone();
            devtools(popup, "Runtime.evaluate", serde_json::json!({"expression": "!!window.opener", "returnByValue": true}), move |v| {
                result.set(v.and_then(|v| v.pointer("/result/value").and_then(|b| b.as_bool())));
            });
            pump(&mut app, &|| opener.get().is_some());
            assert_eq!(opener.get(), Some(true));
            close(popup).unwrap();
            // Kept while someone is browsing, let go once nobody has for a while.
            activate(&handle, 40, false, true).unwrap();
            prepare_blank(&handle).unwrap();
            pump(&mut app, &|| blank().is_some());
            sleep_idle(&handle).unwrap();
            assert!(blank().is_some());
            with(|b| b.browsed = Some(Instant::now() - SLEEP_AFTER));
            sleep_idle(&handle).unwrap();
            assert!(blank().is_none());
            navigate(&handle, 12, &format!("{}low", site.url)).unwrap();
            pump(&mut app, &|| with(|b| b.instances[&12].url.ends_with("low") && b.instances[&12].navigation.is_none()));
            assert!(with(|b| b.blank.is_none() && !b.making_blank), "a page out of sight doesn't bring it back");
            navigate(&handle, 40, &format!("{}low", site.url)).unwrap();
            pump(&mut app, &|| blank().is_some());
            with(|b| b.blank.take()).unwrap().close();
            println!("The blank tab served a link's new tab too, and was let go when idle");
            close(40).unwrap();
            close(12).unwrap();
            assert!(with(|b| b.tabs.is_empty() && b.instances.is_empty() && b.blank.is_none() && !b.making_blank));
            with(|b| b.env = None);
            window.destroy().unwrap();
        }

        /// Searches a real page: the count, going round the matches, and everything that ends it.
        #[test]
        #[ignore = "requires a Windows desktop and WebView2"]
        #[allow(deprecated)]
        fn native_find() {
            use super::super::find;
            use tauri::{Listener, WebviewUrl, WebviewWindowBuilder};
            let dir = tempfile::tempdir().unwrap();
            let mut ctx = tauri::generate_context!();
            ctx.config_mut().app.windows.clear();
            ctx.config_mut().identifier = format!("com.relay.test.{}", uuid::Uuid::new_v4().simple());
            let mut app = tauri::Builder::default().any_thread().build(ctx).unwrap();
            let state = crate::state::AppState::init_in(dir.path().join("data"), dir.path().join("config"), dir.path().join("documents")).unwrap();
            app.manage(std::sync::Arc::new(state));
            let window = WebviewWindowBuilder::new(&app, "main", WebviewUrl::External("about:blank".parse().unwrap()))
                .visible(false)
                .focused(false)
                .data_directory(dir.path().join("shell"))
                .additional_browser_args(super::super::WEBVIEW_ARGS)
                .build()
                .unwrap();
            let handle = app.handle().clone();
            let told = Arc::new(std::sync::Mutex::new((0u32, 0i32, 0i32)));
            let closed = Arc::new(std::sync::Mutex::new(Vec::<u32>::new()));
            let (t, c) = (told.clone(), closed.clone());
            app.listen_any("browser-find-count", move |e| *t.lock().unwrap() = serde_json::from_str(e.payload()).unwrap());
            app.listen_any("browser-find-closed", move |e| c.lock().unwrap().push(serde_json::from_str(e.payload()).unwrap()));
            let pump = |app: &mut tauri::App, what: &str, ready: &dyn Fn() -> bool| {
                let start = Instant::now();
                while !ready() {
                    assert!(start.elapsed() < Duration::from_secs(10), "timed out: {what}, last told {:?}", told.lock().unwrap());
                    app.run_iteration(|_, _| {});
                    std::thread::sleep(Duration::from_millis(2));
                }
            };
            create_env(&handle).unwrap();
            pump(&mut app, "environment", &|| with(|b| b.env.is_some()));
            let whole = Bounds { x: 0, y: 0, width: 800, height: 600, radius: 10 };
            for id in [1, 2] {
                create_tab(&handle, id, "about:blank".into(), None).unwrap();
                pump(&mut app, "tab", &|| with(|b| b.tabs.contains_key(&id) && b.instances[&id].navigation.is_none()));
            }
            layout(vec![Pane { tab: 1, bounds: whole }], None).unwrap();
            activate(&handle, 1, false, true).unwrap();
            let filled = std::rc::Rc::new(std::cell::Cell::new(false));
            let done = filled.clone();
            devtools(1, "Runtime.evaluate", serde_json::json!({ "expression": "document.body.innerHTML = '<p>Apple pear</p><p>apple</p><p>plum APPLE</p>'; 1" }), move |_| done.set(true));
            pump(&mut app, "page", &|| filled.get());
            let at = |app: &mut tauri::App, what: &str, wanted: (u32, i32, i32)| pump(app, &format!("{what} {wanted:?}"), &|| *told.lock().unwrap() == wanted);

            assert!(find::search(&handle, 2, "").is_err(), "a page out of sight");
            find::search(&handle, 1, "").unwrap();
            assert!(!find::step(Some(1), false), "nothing searched for yet");
            find::search(&handle, 1, "apple").unwrap();
            at(&mut app, "found", (1, 1, 3));
            for (back, to) in [(false, 2), (false, 3), (false, 1), (true, 3)] {
                assert!(find::step(Some(1), back));
                at(&mut app, "stepped", (1, to, 3));
            }
            find::search(&handle, 1, "applex").unwrap();
            at(&mut app, "none", (1, 0, 0));
            find::search(&handle, 1, "pear").unwrap();
            at(&mut app, "another", (1, 1, 1));

            // Covered by the command bar, another tab shown, another page loaded: each ends it, and says so once.
            cover(&handle, true).unwrap();
            pump(&mut app, "covered", &|| closed.lock().unwrap().len() == 1);
            cover(&handle, false).unwrap();
            find::search(&handle, 1, "pear").unwrap();
            activate(&handle, 2, false, true).unwrap();
            pump(&mut app, "switched", &|| closed.lock().unwrap().len() == 2);
            activate(&handle, 1, false, true).unwrap();
            find::search(&handle, 1, "pear").unwrap();
            command(&handle, 1, "reload").unwrap();
            pump(&mut app, "reloaded", &|| closed.lock().unwrap().len() == 3);
            // Closed by its own bar, it isn't told again.
            pump(&mut app, "settled", &|| with(|b| b.instances[&1].navigation.is_none()));
            find::search(&handle, 1, "").unwrap();
            find::close(1);
            assert!(!find::step(None, false));
            assert_eq!(*closed.lock().unwrap(), [1, 1, 1]);
            close(1).unwrap();
            close(2).unwrap();
            with(|b| b.env = None);
            window.destroy().unwrap();
        }

        /// Opens a page in spite of its certificate. It needs a local server with a self-signed one for any name, on the
        /// port in RELAY_BAD_CERT_PORT.
        #[test]
        #[ignore = "requires a Windows desktop, WebView2 and a server with a bad certificate"]
        #[allow(deprecated)]
        fn native_certificate() {
            use tauri::{WebviewUrl, WebviewWindowBuilder};
            let port = std::env::var("RELAY_BAD_CERT_PORT").expect("RELAY_BAD_CERT_PORT");
            let dir = tempfile::tempdir().unwrap();
            let mut ctx = tauri::generate_context!();
            ctx.config_mut().app.windows.clear();
            ctx.config_mut().identifier = format!("com.relay.test.{}", uuid::Uuid::new_v4().simple());
            let mut app = tauri::Builder::default().any_thread().build(ctx).unwrap();
            let state = crate::state::AppState::init_in(dir.path().join("data"), dir.path().join("config"), dir.path().join("documents")).unwrap();
            app.manage(std::sync::Arc::new(state));
            let window = WebviewWindowBuilder::new(&app, "main", WebviewUrl::External("about:blank".parse().unwrap()))
                .visible(false)
                .focused(false)
                .data_directory(dir.path().join("shell"))
                .additional_browser_args(&format!("{} --host-resolver-rules=\"MAP *:443 127.0.0.1:{port}\"", super::super::WEBVIEW_ARGS))
                .build()
                .unwrap();
            let handle = app.handle().clone();
            let pump = |app: &mut tauri::App, what: &str, ready: &dyn Fn() -> bool| {
                let start = Instant::now();
                while !ready() {
                    assert!(start.elapsed() < Duration::from_secs(10), "timed out: {what}");
                    app.run_iteration(|_, _| {});
                    std::thread::sleep(Duration::from_millis(2));
                }
            };
            let refused = |id: u32| with(|b| b.instances.get(&id).and_then(|i| i.blocked.clone()));
            let open = |app: &mut tauri::App, id: u32, url: &str| {
                create_tab(&handle, id, url.into(), None).unwrap();
                pump(app, url, &|| tab_source(id).as_deref() == Some(url) && with(|b| b.instances[&id].navigation.is_none()));
            };
            create_env(&handle).unwrap();
            pump(&mut app, "environment", &|| with(|b| b.env.is_some()));
            open(&mut app, 1, "https://shop.example.com/");
            assert!(refused(1).is_some_and(|r| r.certificate.is_some()), "blocked first");
            let shown = blocked_certificate(1).expect("its certificate");
            assert!(shown.subject.contains("shop.example.com") && shown.valid_to > shown.valid_from && shown.valid_from > 0.0, "{shown:?}");
            command(&handle, 1, "proceed").unwrap();
            pump(&mut app, "opened anyway", &|| refused(1).is_none() && with(|b| b.instances[&1].navigation.is_none()));
            assert_eq!(tab_source(1).as_deref(), Some("https://shop.example.com/"));
            assert!(exception_problem("https://shop.example.com/a").is_some());
            assert!(command(&handle, 1, "proceed").is_err(), "nothing to open anyway");
            assert!(blocked_certificate(1).is_none());
            // The same site again, without asking; another with the same certificate is still blocked.
            open(&mut app, 2, "https://shop.example.com/again");
            assert!(refused(2).is_none());
            open(&mut app, 3, "https://bank.example.com/");
            assert!(refused(3).is_some());
            // A site known to insist on a secure connection.
            open(&mut app, 4, "https://accounts.google.com/");
            // WebView2 says nothing of that until it's tried, and then refuses it all the same.
            assert!(refused(4).is_some_and(|r| r.certificate.is_some()));
            for action in ["proceed", "reload"] {
                command(&handle, 4, action).unwrap();
                pump(&mut app, action, &|| with(|b| b.instances[&4].navigation.is_some()));
                pump(&mut app, action, &|| with(|b| b.instances[&4].navigation.is_none()));
                let page = refused(4).expect("still blocked");
                assert!(page.certificate.is_none() && page.replaced, "{}", page.problem);
                assert!(blocked_certificate(4).is_some());
                assert!(exception_problem("https://accounts.google.com/").is_none());
                assert!(command(&handle, 4, "proceed").is_err());
            }
            for id in 1..=4 {
                close(id).unwrap();
            }
            with(|b| b.env = None);
            window.destroy().unwrap();
        }

        /// Forgets one site's cookies and stored data, with a page of it open, and leaves another's alone.
        #[test]
        #[ignore = "requires a Windows desktop and WebView2"]
        #[allow(deprecated)]
        fn native_forget_site() {
            use std::io::{Read, Write};
            use tauri::{WebviewUrl, WebviewWindowBuilder};
            let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let port = server.local_addr().unwrap().port();
            std::thread::spawn(move || {
                for stream in server.incoming() {
                    let Ok(mut stream) = stream else { return };
                    std::thread::spawn(move || {
                        let _ = stream.read(&mut [0u8; 4096]);
                        let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 2\r\nConnection: close\r\n\r\nhi");
                    });
                }
            });
            let dir = tempfile::tempdir().unwrap();
            let mut ctx = tauri::generate_context!();
            ctx.config_mut().app.windows.clear();
            ctx.config_mut().identifier = format!("com.relay.test.{}", uuid::Uuid::new_v4().simple());
            let mut app = tauri::Builder::default().any_thread().build(ctx).unwrap();
            let state = crate::state::AppState::init_in(dir.path().join("data"), dir.path().join("config"), dir.path().join("documents")).unwrap();
            app.manage(std::sync::Arc::new(state));
            let window = WebviewWindowBuilder::new(&app, "main", WebviewUrl::External("about:blank".parse().unwrap()))
                .visible(false)
                .focused(false)
                .data_directory(dir.path().join("shell"))
                .additional_browser_args(super::super::WEBVIEW_ARGS)
                .build()
                .unwrap();
            let handle = app.handle().clone();
            let pump = |app: &mut tauri::App, what: &str, ready: &dyn Fn() -> bool| {
                let start = Instant::now();
                while !ready() {
                    assert!(start.elapsed() < Duration::from_secs(15), "timed out: {what}");
                    app.run_iteration(|_, _| {});
                    std::thread::sleep(Duration::from_millis(2));
                }
            };
            create_env(&handle).unwrap();
            pump(&mut app, "environment", &|| with(|b| b.env.is_some()));
            // The two names are two sites, both served from here.
            let sites = [(1, format!("http://localhost:{port}/")), (2, format!("http://127.0.0.1:{port}/"))];
            let ask = |app: &mut tauri::App, id: u32, script: &str| -> String {
                let answer = std::rc::Rc::new(RefCell::new(None));
                let told = answer.clone();
                devtools(id, "Runtime.evaluate", serde_json::json!({ "expression": script, "returnByValue": true }), move |v| {
                    told.replace(Some(v.and_then(|v| v.pointer("/result/value").and_then(|v| v.as_str()).map(str::to_owned)).unwrap_or_default()));
                });
                pump(app, script, &|| answer.borrow().is_some());
                let text = answer.take().unwrap();
                text
            };
            // The page is there, and isn't the one marked before a reload.
            let loaded = |app: &mut tauri::App, id: u32, url: &str| {
                let start = Instant::now();
                while ask(app, id, "document.readyState === 'complete' && !window.old ? location.href : ''") != url {
                    assert!(start.elapsed() < Duration::from_secs(15), "timed out: {url}");
                    std::thread::sleep(Duration::from_millis(20));
                }
            };
            let kept = "document.cookie + '|' + (localStorage.getItem('kept') || '')";
            for (id, url) in &sites {
                create_tab(&handle, *id, url.clone(), None).unwrap();
                pump(&mut app, "tab", &|| with(|b| b.tabs.contains_key(id)));
                loaded(&mut app, *id, url);
                ask(&mut app, *id, "document.cookie = 'a=1; max-age=1000'; localStorage.setItem('kept', 'yes'); ''");
                assert_eq!(ask(&mut app, *id, kept), "a=1|yes");
            }
            let done = Arc::new(std::sync::Mutex::new(None));
            let (told, asked, url) = (done.clone(), handle.clone(), sites[0].1.clone());
            tauri::async_runtime::spawn(async move {
                let result = forget_site(&asked, &url).await.map_err(|e| e.to_string());
                told.lock().unwrap().replace(result);
            });
            pump(&mut app, "forgotten", &|| done.lock().unwrap().is_some());
            assert_eq!(done.lock().unwrap().take().unwrap(), Ok(()));
            ask(&mut app, 1, "window.old = true; ''");
            command(&handle, 1, "reload").unwrap();
            loaded(&mut app, 1, &sites[0].1);
            assert_eq!(ask(&mut app, 1, kept), "|");
            assert_eq!(ask(&mut app, 2, kept), "a=1|yes");
            close(1).unwrap();
            close(2).unwrap();
            with(|b| b.env = None);
            window.destroy().unwrap();
        }

        /// Shows two of Relay's notifications for a moment, and takes them down again.
        #[test]
        #[ignore = "requires a Windows desktop and WebView2"]
        #[allow(deprecated)]
        fn native_notifications() {
            use super::super::notices;
            use tauri::{WebviewUrl, WebviewWindowBuilder};
            let dir = tempfile::tempdir().unwrap();
            let mut ctx = tauri::generate_context!();
            ctx.config_mut().app.windows.clear();
            ctx.config_mut().identifier = format!("com.relay.test.{}", uuid::Uuid::new_v4().simple());
            let mut app = tauri::Builder::default().any_thread().build(ctx).unwrap();
            let state = crate::state::AppState::init_in(dir.path().join("data"), dir.path().join("config"), dir.path().join("documents")).unwrap();
            app.manage(std::sync::Arc::new(state));
            let window = WebviewWindowBuilder::new(&app, "main", WebviewUrl::External("about:blank".parse().unwrap()))
                .visible(false)
                .focused(false)
                .data_directory(dir.path().join("shell"))
                .additional_browser_args(super::super::WEBVIEW_ARGS)
                .build()
                .unwrap();
            let handle = app.handle().clone();
            let pump = |app: &mut tauri::App, what: &str, ready: &dyn Fn() -> bool| {
                let start = Instant::now();
                while !ready() {
                    assert!(start.elapsed() < Duration::from_secs(15), "timed out: {what}");
                    app.run_iteration(|_, _| {});
                    std::thread::sleep(Duration::from_millis(2));
                }
            };
            create_env(&handle).unwrap();
            pump(&mut app, "environment", &|| with(|b| b.env.is_some()));
            let site = super::super::favicon_fixture::Site::start();
            for id in [1, 2] {
                create_tab(&handle, id, format!("{}low", site.url), None).unwrap();
                pump(&mut app, "tab", &|| with(|b| b.tabs.contains_key(&id) && b.instances[&id].navigation.is_none() && b.instances[&id].url.ends_with("low")));
            }
            let script = |app: &mut tauri::App, tab: u32, expression: &str| {
                let answer = std::rc::Rc::new(RefCell::new(None));
                let result = answer.clone();
                devtools(tab, "Runtime.evaluate", serde_json::json!({ "expression": expression, "returnByValue": true }), move |v| {
                    *result.borrow_mut() = Some(v.and_then(|v| v.pointer("/result/value").cloned()).unwrap_or_default());
                });
                pump(app, "script", &|| answer.borrow().is_some());
                let value = answer.borrow_mut().take().unwrap();
                value
            };
            let allow = |app: &mut tauri::App, state| {
                let origin = url::Url::parse(&site.url).unwrap().origin().ascii_serialization();
                let done = std::rc::Rc::new(std::cell::Cell::new(false));
                let set = done.clone();
                let (_, w) = tab_parts(1).unwrap();
                unsafe {
                    tab_profile(&w).unwrap().cast::<ICoreWebView2Profile4>().unwrap().SetPermissionState(
                        COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS,
                        &HSTRING::from(origin),
                        state,
                        &SetPermissionStateCompletedHandler::create(Box::new(move |result| { set.set(result.is_ok()); Ok(()) })),
                    )
                }
                .unwrap();
                pump(app, "permission", &|| done.get());
            };
            allow(&mut app, COREWEBVIEW2_PERMISSION_STATE_ALLOW);
            assert_eq!(script(&mut app, 1, NOTIFIES), true);
            let send = "globalThis.told = []; globalThis.n = new Notification('Relay test', { body: 'From a page', tag: 'chat' }); \
                for (const e of ['show', 'click', 'close', 'error']) n['on' + e] = () => told.push(e); 1";
            let told = |app: &mut tauri::App, tab: u32, wanted: &str| {
                let start = Instant::now();
                loop {
                    let now = script(app, tab, "told.join()");
                    if now == wanted { return; }
                    assert!(start.elapsed() < Duration::from_secs(5), "the page was told {now}, not {wanted}");
                }
            };

            crate::notifications::clear_all();
            // Shown by Relay and really with Windows; the click reaches the page.
            script(&mut app, 1, send);
            told(&mut app, 1, "show");
            assert_eq!(notices::showing(), [1]);
            pump(&mut app, "Windows has it", &|| crate::notifications::held_by_windows("web") == 1);
            notices::click(&handle, 1);
            told(&mut app, 1, "show,click");
            assert!(notices::showing().is_empty());

            // The same tag takes the last one's place, in the same tab or the site's other, and closing it takes it down.
            script(&mut app, 1, send);
            told(&mut app, 1, "close,show");
            script(&mut app, 1, send);
            told(&mut app, 1, "close,show");
            assert_eq!(notices::showing(), [1]);
            script(&mut app, 2, send);
            told(&mut app, 2, "show");
            assert_eq!(notices::showing(), [2]);
            pump(&mut app, "one at a time", &|| crate::notifications::held_by_windows("web") == 1);
            script(&mut app, 2, "n.close(); 1");
            pump(&mut app, "closed by the page", &|| notices::showing().is_empty());
            pump(&mut app, "taken down", &|| crate::notifications::held_by_windows("web") == 0);

            // A site that may notify stays awake out of sight; once it may not, it sleeps like any other.
            set_sleep(Some(1), None).unwrap();
            let sleep = || {
                with(|b| b.tabs.values_mut().for_each(|t| t.hidden_since = Some(Instant::now() - Duration::from_secs(90))));
                sleep_idle(&handle).unwrap();
            };
            sleep();
            pump(&mut app, "checked", &|| with(|b| b.tabs.values().all(|t| !t.checking)));
            assert!(with(|b| b.tabs.values().all(|t| !t.asleep)));
            allow(&mut app, COREWEBVIEW2_PERMISSION_STATE_DENY);
            sleep();
            pump(&mut app, "asleep", &|| with(|b| b.tabs.values().all(|t| t.asleep)));

            close(1).unwrap();
            close(2).unwrap();
            with(|b| b.env = None);
            window.destroy().unwrap();
        }

        /// The window is cloaked: Windows treats it as shown, but nothing of it is on screen. It does take the
        /// keyboard for a few seconds: only a page in the active window may go fullscreen.
        #[test]
        #[ignore = "requires a Windows desktop and WebView2"]
        #[allow(deprecated)]
        fn native_fullscreen() {
            use tauri::{WebviewUrl, WebviewWindowBuilder};
            use windows_sys::Win32::Foundation::RECT as Rect;
            use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_CLOAK};
            use windows_sys::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
            use windows_sys::Win32::UI::WindowsAndMessaging::{GetWindowRect, IsZoomed};
            let dir = tempfile::tempdir().unwrap();
            let mut ctx = tauri::generate_context!();
            ctx.config_mut().app.windows.clear();
            ctx.config_mut().identifier = format!("com.relay.test.{}", uuid::Uuid::new_v4().simple());
            let mut app = tauri::Builder::default().any_thread().build(ctx).unwrap();
            let state = crate::state::AppState::init_in(dir.path().join("data"), dir.path().join("config"), dir.path().join("documents")).unwrap();
            app.manage(std::sync::Arc::new(state));
            let window = WebviewWindowBuilder::new(&app, "main", WebviewUrl::External("about:blank".parse().unwrap()))
                .visible(false)
                .focused(false)
                .decorations(false)
                .inner_size(700.0, 450.0)
                .data_directory(dir.path().join("shell"))
                .additional_browser_args(super::super::WEBVIEW_ARGS)
                .build()
                .unwrap();
            let handle = app.handle().clone();
            let hwnd = window.hwnd().unwrap().0 as windows_sys::Win32::Foundation::HWND;
            let cloak = 1u32;
            assert_eq!(unsafe { DwmSetWindowAttribute(hwnd, DWMWA_CLOAK as u32, &cloak as *const u32 as _, 4) }, 0);
            window.show().unwrap();
            let pump = |app: &mut tauri::App, what: &str, ready: &dyn Fn() -> bool| {
                let start = Instant::now();
                while !ready() {
                    assert!(start.elapsed() < Duration::from_secs(15), "timed out: {what}");
                    app.run_iteration(|_, _| {});
                    std::thread::sleep(Duration::from_millis(2));
                }
            };
            let rect = |of: windows_sys::Win32::Foundation::HWND| unsafe {
                let mut r: Rect = std::mem::zeroed();
                GetWindowRect(of, &mut r);
                (r.left, r.top, r.right, r.bottom)
            };
            create_env(&handle).unwrap();
            pump(&mut app, "environment", &|| with(|b| b.env.is_some()));
            let site = super::super::favicon_fixture::Site::start();
            let page = Bounds { x: 200, y: 40, width: 400, height: 300, radius: 10 };
            layout(vec![Pane { tab: 1, bounds: page }], None).unwrap();
            create_tab(&handle, 1, format!("{}low", site.url), None).unwrap();
            activate(&handle, 1, false, true).unwrap();
            pump(&mut app, "tab", &|| with(|b| b.tabs.contains_key(&1) && b.instances[&1].navigation.is_none() && b.instances[&1].url.ends_with("low")));
            let host = with(|b| b.tabs[&1].host.0 as windows_sys::Win32::Foundation::HWND);
            // A click's worth of permission, which going fullscreen needs.
            let script = |expression: &str| {
                devtools(1, "Runtime.evaluate", serde_json::json!({ "expression": expression, "userGesture": true }), |_| {});
            };
            let focused = std::rc::Rc::new(std::cell::Cell::new(false));
            let monitors = window.available_monitors().unwrap();
            for on in &monitors {
                window.unmaximize().unwrap();
                window.set_position(tauri::PhysicalPosition::new(on.position().x + 60, on.position().y + 60)).unwrap();
                let monitor = unsafe {
                    let mut info: MONITORINFO = std::mem::zeroed();
                    info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
                    assert_ne!(GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mut info), 0);
                    let r = info.rcMonitor;
                    (r.left, r.top, r.right, r.bottom)
                };
                assert_eq!((monitor.0, monitor.1), (on.position().x, on.position().y));
                for maximized in [false, true] {
                    if maximized {
                        window.maximize().unwrap();
                        pump(&mut app, "maximized", &|| unsafe { IsZoomed(hwnd) } != 0);
                    }
                    let (window_before, page_before) = (rect(hwnd), rect(host));
                    assert_ne!(window_before, monitor);
                    for ending in ["page", "escape", "locked escape", "covered", "hidden", "closing"] {
                        window.set_focus().unwrap();
                        with(|b| b.focus = Some(1));
                        apply();
                        script("void document.documentElement.requestFullscreen()");
                        pump(&mut app, "fullscreen", &|| in_fullscreen());
                        assert_eq!((rect(hwnd), rect(host)), (monitor, monitor), "maximized {maximized}, {ending}");
                        assert_eq!(with(|b| b.tabs[&1].shape), Some((monitor.2 - monitor.0, monitor.3 - monitor.1, 0)));
                        // The page has the keyboard, so Escape reaches it.
                        focused.set(false);
                        pump(&mut app, "page focused", &|| {
                            devtools(1, "Runtime.evaluate", serde_json::json!({ "expression": "document.hasFocus()" }), {
                                let focused = focused.clone();
                                move |v| focused.set(v.and_then(|v| v.pointer("/result/value")?.as_bool()) == Some(true))
                            });
                            focused.get()
                        });
                        // The interface answers its own window's new size; the page stays over all of it.
                        layout(vec![Pane { tab: 1, bounds: Bounds { width: 900, height: 700, ..page } }], None).unwrap();
                        assert_eq!(rect(host), monitor);
                        match ending {
                            "page" => script("void document.exitFullscreen()"),
                            "escape" => super::super::test_keys::press_escape(hwnd),
                            // A page may ask to be given Escape itself; it still ends fullscreen.
                            "locked escape" => {
                                let locked = std::rc::Rc::new(std::cell::Cell::new(false));
                                let lock = serde_json::json!({ "expression": "navigator.keyboard.lock(['Escape']).then(() => true)", "awaitPromise": true });
                                devtools(1, "Runtime.evaluate", lock, {
                                    let locked = locked.clone();
                                    move |v| locked.set(v.and_then(|v| v.pointer("/result/value")?.as_bool()) == Some(true))
                                });
                                pump(&mut app, "keyboard locked", &|| locked.get());
                                super::super::test_keys::press_escape(hwnd);
                            }
                            "covered" => cover(&handle, true).unwrap(),
                            "hidden" => layout(Vec::new(), None).unwrap(),
                            _ => end_fullscreen().unwrap(),
                        }
                        pump(&mut app, &format!("left fullscreen: {ending}"), &|| !in_fullscreen());
                        assert_eq!((rect(hwnd), unsafe { IsZoomed(hwnd) } != 0), (window_before, maximized), "after {ending}");
                        cover(&handle, false).unwrap();
                        layout(vec![Pane { tab: 1, bounds: page }], None).unwrap();
                        assert_eq!(rect(host), page_before, "after {ending}");
                        // The page was told too, or it couldn't go fullscreen again.
                        let webview = with(|b| b.tabs[&1].webview.clone());
                        pump(&mut app, "page out of fullscreen", &|| {
                            let mut on = BOOL::default();
                            unsafe { webview.ContainsFullScreenElement(&mut on) }.unwrap();
                            !on.as_bool()
                        });
                    }
                }
            }
            // One of two side by side covers the window alone, and both come back where they were.
            let beside = Bounds { x: 0, width: 190, ..page };
            create_tab(&handle, 2, format!("{}low", site.url), None).unwrap();
            pump(&mut app, "second tab", &|| with(|b| b.tabs.contains_key(&2)));
            layout(vec![Pane { tab: 2, bounds: beside }, Pane { tab: 1, bounds: page }], None).unwrap();
            let shown = || with(|b| (b.tabs[&1].visible, b.tabs[&2].visible));
            assert_eq!(shown(), (true, true));
            let split_before = rect(host);
            window.set_focus().unwrap();
            with(|b| b.focus = Some(1));
            apply();
            script("void document.documentElement.requestFullscreen()");
            pump(&mut app, "fullscreen from a split", &|| in_fullscreen());
            assert_eq!((rect(host), shown()), (rect(hwnd), (true, false)));
            script("void document.exitFullscreen()");
            pump(&mut app, "back to the split", &|| !in_fullscreen());
            assert_eq!((rect(host), shown(), with(|b| b.placed(2))), (split_before, (true, true), Some(beside)));
            close(2).unwrap();
            println!("Fullscreen covered {} monitor(s), at scales {:?}", monitors.len(), monitors.iter().map(|m| m.scale_factor()).collect::<Vec<_>>());
            close(1).unwrap();
            with(|b| b.env = None);
            window.destroy().unwrap();
        }

        #[test]
        fn retired_controllers_cannot_rejoin_or_select_a_tab() {
            let mut b = Browser::default();
            b.active = Some(1);
            let first = b.start(2, String::new());
            b.retire(2);
            assert!(!b.current(2, first));
            let second = b.start(2, String::new());
            assert!(!b.current(2, first));
            assert!(b.current(2, second));
            assert_eq!(b.active, Some(1));
        }

        #[test]
        fn shortcut_matches_only_its_own_chord() {
            let x = 'X' as u32;
            assert!(shortcut_matches("ctrl+shift+x", x, true, true, false));
            assert!(!shortcut_matches("ctrl+shift+x", x, true, false, false));
            assert!(!shortcut_matches("ctrl+shift+x", x, true, true, true));
            assert!(!shortcut_matches("ctrl+shift+x", 'Y' as u32, true, true, false));
            assert!(!shortcut_matches("", x, true, true, false), "unbound");
            assert!(shortcut_matches("alt+F4", 0x73, false, false, true));
            assert!(shortcut_matches("alt+shift+x", x, false, true, true));
            assert!(!shortcut_matches("alt+shift+x", x, true, true, false));
            assert!(!shortcut_matches("ctrl+F25", 0x88, true, false, false));
            assert!(shortcut_matches("ctrl+alt+d", 'D' as u32, true, false, true));
            assert!(!shortcut_matches("ctrl+alt+d", 'D' as u32, false, false, true));
            assert!(shortcut_matches("F8", 0x77, false, false, false));
            assert!(!shortcut_matches("Delete", 0x2e, false, false, false), "a key on its own is the page's");
            assert!(!shortcut_matches("k", 'K' as u32, false, false, false), "a key on its own is the page's");
        }

        #[test]
        fn only_alt_shortcuts_are_taken_from_the_page() {
            let bindings = [("splitTabs", "alt+shift+x"), ("find", "ctrl+f"), ("commandBar", "ctrl+alt+d"), ("history", "alt+h"), ("downloads", "")];
            set_shortcuts(bindings.map(|(id, key)| (id.to_string(), key.to_string())).into()).unwrap();
            let taken = alt_shortcuts();
            with(|b| b.shortcuts.clear());
            assert_eq!(taken, [("splitTabs", true, 'X' as u32), ("history", false, 'H' as u32)]);
        }

        #[test]
        fn rebound_shortcuts_replace_the_defaults() {
            let bindings = [("commandBar", "ctrl+alt+d"), ("history", ""), ("compose", "ctrl+n")];
            set_shortcuts(bindings.map(|(id, key)| (id.to_string(), key.to_string())).into()).unwrap();
            let kept = with(|b| std::mem::take(&mut b.shortcuts));
            assert_eq!(kept, [("commandBar", "ctrl+alt+d".to_string()), ("history", String::new())]);
        }

        #[test]
        fn a_tab_keeps_its_icon_while_the_next_one_is_read() {
            let icon = |data: &str, size| Some(Arc::new(favicon::Icon { data: data.into(), size }));
            let mut b = Browser::default();
            b.start(1, String::new());
            let i = b.instances.get_mut(&1).unwrap();
            assert!(i.shown_icon().is_none());
            i.icon = icon("best", 64);
            i.icon_native = icon("native", 16);
            i.replace_icon();
            // A second change before the first icon is in still shows the last one.
            i.replace_icon();
            let (shown, variants) = i.shown_icon().unwrap();
            assert_eq!((shown.as_str(), variants.unwrap().native.as_str()), ("best", "native"));
            i.icon = icon("next", 32);
            assert_eq!(i.shown_icon().unwrap().0, "next");
        }

        #[test]
        fn stale_navigation_completion_cannot_stop_a_new_load() {
            let mut b = Browser::default();
            b.start(1, String::new());
            let i = b.instances.get_mut(&1).unwrap();
            i.navigation = Some(20);
            i.complete(19);
            assert_eq!(i.navigation, Some(20));
            i.complete(20);
            assert_eq!(i.navigation, None);
        }
    }

    /// Loads an unloaded tab again, at its own address or at `url`, under the same id.
    pub fn wake(app: &AppHandle, id: u32, url: Option<String>, focus: bool) -> Result<()> {
        let Some(kept) = with(|b| b.unloaded.remove(&id)) else { return Ok(()) };
        let url = url.unwrap_or(kept);
        if focus {
            with(|b| b.focus = Some(id));
        }
        create_tab(app, id, url, None)
    }
}

#[cfg(not(windows))]
mod imp {
    use super::Pane;
    use crate::error::{msg, Result};
    use tauri::AppHandle;

    pub async fn run_wait<T: Default>(_: &AppHandle, _: impl FnOnce(&AppHandle) -> Result<T> + Send + 'static) -> Result<T> {
        Ok(T::default())
    }
    pub fn run(_: &AppHandle, _: impl FnOnce(&AppHandle) -> Result<()> + Send + 'static) -> Result<()> {
        Err(msg("The browser is only available on Windows."))
    }
    pub async fn open(_: &AppHandle, _: &str) -> Result<u32> {
        Err(msg("The browser is only available on Windows."))
    }
    pub async fn unload(_: &AppHandle, _: Vec<u32>) -> Result<Vec<u32>> {
        Err(msg("The browser is only available on Windows."))
    }
    pub fn navigate(_: &AppHandle, _: u32, _: &str) -> Result<()> {
        Ok(())
    }
    pub fn command(_: &AppHandle, _: u32, _: &str) -> Result<()> {
        Ok(())
    }
    pub fn activate(_: &AppHandle, _: u32, _: bool, _: bool) -> Result<()> {
        Ok(())
    }
    pub fn wake(_: &AppHandle, _: u32, _: Option<String>, _: bool) -> Result<()> {
        Ok(())
    }
    pub fn set_loading_background(_: [u8; 3]) {}
    pub fn reset() {}
    pub fn zoom(_: &AppHandle, _: u32, _: &str) -> Result<()> {
        Ok(())
    }
    pub fn set_sleep(_: Option<u32>, _: Option<u32>) -> Result<()> {
        Ok(())
    }
    pub fn set_shortcuts(_: std::collections::HashMap<String, String>) -> Result<()> { Ok(()) }
    pub fn menu_choose(_: &AppHandle, _: u32, _: Option<i32>, _: bool, _: bool) -> Result<()> {
        Ok(())
    }
    pub fn row_menu(_: &AppHandle, _: u32, _: Option<u32>, _: i32, _: i32, _: Vec<super::MenuRow>) -> Result<bool> {
        Ok(false)
    }
    pub fn menu_shown(_: u32) -> Result<()> {
        Ok(())
    }
    pub fn cover(_: &AppHandle, _: bool) -> Result<()> {
        Ok(())
    }
    pub fn close(_: u32) -> Result<()> {
        Ok(())
    }
    pub fn layout(_: Vec<Pane>, _: Option<u64>) -> Result<()> {
        Ok(())
    }
    pub fn moved() -> Result<()> {
        Ok(())
    }
    pub fn in_fullscreen() -> bool {
        false
    }
    pub fn end_fullscreen() -> Result<()> {
        Ok(())
    }
    pub fn notice_fullscreen(_: &AppHandle) -> Result<()> {
        Ok(())
    }
    pub fn sleep_idle(_: &AppHandle) -> Result<()> {
        Ok(())
    }
    pub fn prepare_blank(_: &AppHandle) -> Result<()> {
        Ok(())
    }
    pub fn watch_scroll(_: &AppHandle) -> Result<()> {
        Ok(())
    }
    pub fn watch_near_strip(_: &AppHandle, _: bool) -> Result<()> {
        Ok(())
    }
    pub async fn evaluate(_: &AppHandle, _: u32, _: String) -> Result<serde_json::Value> {
        Ok(serde_json::Value::Null)
    }
    pub async fn rouse(_: &AppHandle, _: u32) -> Result<()> {
        Ok(())
    }
    pub async fn top_color(_: &AppHandle, _: u32) -> Result<Option<super::TopColor>> {
        Ok(None)
    }
    pub async fn still(_: &AppHandle, _: u32) -> Result<Vec<u8>> {
        Ok(Vec::new())
    }
    pub fn live(_: &AppHandle, _: u32, _: tauri::ipc::Channel<tauri::ipc::Response>) -> Result<()> {
        Ok(())
    }
    pub fn notch(_: u32, _: Option<super::Notch>) -> Result<()> {
        Ok(())
    }
    pub fn live_stop(_: u32) -> Result<()> {
        Ok(())
    }
}
