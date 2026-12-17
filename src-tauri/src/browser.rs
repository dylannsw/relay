//! Browser tabs: bare WebView2 controllers placed over the Browser page's content area.
//!
//! Each tab is a WebView2 controller made straight from `webview2-com`, not a Tauri webview, so a
//! page has no IPC channel to Relay's commands. Tabs share their own WebView2 environment with its
//! own data folder (`<data dir>/browser`), apart from Relay's interface: cookies, logins and cache
//! never mix with Relay's.
//!
//! WebView2 objects belong to the window's thread, so every tab lives in a thread-local on the
//! main thread and commands hop there with `run_on_main_thread`.
//!
//! Events to the interface: `browser-tab` (a tab's title, address, icon, loading and history),
//! `browser-opened` (a page opened a new tab), `browser-closed` (a page closed itself) and
//! `browser-key` (a Relay shortcut pressed while a page had focus) and `browser-unloaded` (a tab out of
//! sight long enough was unloaded; showing it again reloads its page).

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::error::Result;

/// Where the active tab goes, in physical pixels of the window's client area.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Bounds {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TabInfo {
    pub id: u32,
    pub url: String,
    pub title: String,
    pub favicon: Option<String>,
    pub loading: bool,
    pub can_go_back: bool,
    pub can_go_forward: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    pub id: u32,
    pub opener: u32,
}

/// Only web addresses: no `file:`, `javascript:`, `data:` or app schemes from Relay's side.
fn web_url(url: &str) -> Result<url::Url> {
    let parsed = url::Url::parse(url).map_err(|_| crate::error::msg("That isn't a web address."))?;
    match parsed.scheme() {
        "http" | "https" => Ok(parsed),
        _ => Err(crate::error::msg("Only http and https addresses open in a tab.")),
    }
}

/// Opens `url` in a new tab and returns its id. `active`: shown at once (otherwise it loads
/// behind the current tab).
#[tauri::command]
pub async fn browser_open(app: AppHandle, url: String, active: bool) -> Result<u32> {
    let url = web_url(&url)?;
    imp::open(&app, url.as_str(), active)
}

#[tauri::command]
pub async fn browser_navigate(app: AppHandle, id: u32, url: String) -> Result<()> {
    let url = web_url(&url)?;
    imp::run(&app, move |app| imp::navigate(app, id, url.as_str()))
}

/// `back`, `forward`, `reload` or `stop`.
#[tauri::command]
pub async fn browser_command(app: AppHandle, id: u32, action: String) -> Result<()> {
    imp::run(&app, move |app| imp::command(app, id, &action))
}

/// Makes `id` the tab that shows; `focus` moves keyboard focus into the page.
#[tauri::command]
pub async fn browser_activate(app: AppHandle, id: u32, focus: bool) -> Result<()> {
    imp::run(&app, move |app| imp::activate(app, id, focus))
}

#[tauri::command]
pub async fn browser_close(app: AppHandle, id: u32) -> Result<()> {
    imp::run(&app, move |_| imp::close(id))
}

/// Where the active tab shows, or `None` to hide it (the Browser page isn't open, or a menu or
/// dialog is over it).
#[tauri::command]
pub async fn browser_layout(app: AppHandle, bounds: Option<Bounds>) -> Result<()> {
    imp::run(&app, move |_| imp::layout(bounds))
}

/// Relay's own webview's launch arguments (tauri.conf.json's `additionalBrowserArgs`, wry's defaults plus
/// one): every window on Relay's webview data must start with the same ones, or WebView2 won't open it.
/// `--force-color-profile=srgb` draws colours as they are, not converted for the screen's colour profile,
/// as Firefox does and as web pages in tabs show: on a wide-gamut screen the window strip in a site's
/// colour then matches the site.
pub const WEBVIEW_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --force-color-profile=srgb";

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

/// How long a tab out of sight waits before it's put to sleep (suspended) and before it's unloaded,
/// in minutes; `None` for never (Settings > Browser).
#[tauri::command]
pub async fn browser_set_sleep(app: AppHandle, sleep_minutes: Option<u32>, unload_minutes: Option<u32>) -> Result<()> {
    imp::run(&app, move |_| imp::set_sleep(sleep_minutes, unload_minutes))
}

/// The window moved: pages' own pop-ups (a `<select>`'s list) follow it.
pub fn window_moved(app: &AppHandle) {
    let _ = imp::run(app, |_| imp::moved());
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

/// Watches the visible tab's scroll position every 50ms and reports a change (`browser-scrolled`), so
/// the window strip can follow the page's colour as it scrolls, as Zen's page helper lets it. Asked
/// over DevTools (`Page.getLayoutMetrics`, about 0.3ms): nothing is put in the page, and the page can't
/// tell. A script reporting scrolls would need DevTools' Runtime domain on, which sites' bot checks
/// can detect. Only while a tab is on screen: otherwise it doesn't wake the main thread.
pub fn spawn_scroll_watch(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_millis(50));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tick.tick().await;
            if TAB_SHOWN.load(std::sync::atomic::Ordering::Relaxed) {
                let _ = imp::run(&app, |app| imp::watch_scroll(app));
            }
        }
    });
}

/// Whether a tab is on screen (kept by `apply`), read off the main thread by the scroll watch.
static TAB_SHOWN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(windows)]
mod imp {
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::time::{Duration, Instant};

    use tauri::{AppHandle, Emitter, Manager};
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::*;
    use windows::core::{Interface, BOOL, HSTRING, PWSTR};
    use windows::Win32::Foundation::{E_POINTER, HWND, RECT};

    use super::{Bounds, Opened, TabInfo};
    use crate::error::{msg, Result};

    /// Until Settings says otherwise: a tab out of sight 5 minutes is suspended (its scripts stop and
    /// most of its memory is freed; clicking it wakes it where it was), and after 30 minutes it's
    /// unloaded (only its address kept; clicking it loads the page again).
    const SLEEP_AFTER: Duration = Duration::from_secs(5 * 60);
    const UNLOAD_AFTER: Duration = Duration::from_secs(30 * 60);

    static NEXT_ID: AtomicU32 = AtomicU32::new(1);

    struct Tab {
        /// The tab's own child window: raised above Relay's webview when it shows, since a
        /// controller made straight in the main window lands beneath Relay's interface.
        host: HWND,
        controller: ICoreWebView2Controller,
        webview: ICoreWebView2,
        visible: bool,
        /// The tab in front (even behind a menu): its memory level is set when this changes.
        foreground: bool,
        /// When it was last hidden, while it's out of sight.
        hidden_since: Option<Instant>,
        /// Suspended, until it shows again.
        asleep: bool,
    }

    type Pending = Box<dyn FnOnce(&AppHandle, &ICoreWebView2Environment)>;

    #[derive(Default)]
    struct Browser {
        env: Option<ICoreWebView2Environment>,
        /// Work waiting for the environment, which is made once, on the first tab.
        waiting: Option<Vec<Pending>>,
        tabs: HashMap<u32, Tab>,
        active: Option<u32>,
        bounds: Option<Bounds>,
        /// Unloaded tabs: their page is gone and only the address is kept, to load again on showing.
        unloaded: HashMap<u32, String>,
        /// Settings > Browser; `None` before Relay's interface sends them (then the defaults).
        sleep_after: Option<Option<Duration>>,
        unload_after: Option<Option<Duration>>,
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

    fn with<R>(f: impl FnOnce(&mut Browser) -> R) -> R {
        BROWSER.with(|b| f(&mut b.borrow_mut()))
    }

    fn tab_parts(id: u32) -> Option<(ICoreWebView2Controller, ICoreWebView2)> {
        with(|b| b.tabs.get(&id).map(|t| (t.controller.clone(), t.webview.clone())))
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
            Next::Create => create_env(app),
        }
    }

    fn create_env(app: &AppHandle) -> Result<()> {
        let state = app.state::<std::sync::Arc<crate::state::AppState>>();
        let folder = state.data_dir().join("browser");
        std::fs::create_dir_all(&folder)?;
        let handle = app.clone();
        let handler = CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |code, env| {
            let env = code.and_then(|_| env.ok_or_else(|| E_POINTER.into()));
            let waiting = with(|b| {
                if let Ok(env) = &env {
                    b.env = Some(env.clone());
                }
                b.waiting.take().unwrap_or_default()
            });
            match env {
                Ok(env) => waiting.into_iter().for_each(|f| f(&handle, &env)),
                Err(e) => eprintln!("browser: couldn't start WebView2: {e}"),
            }
            Ok(())
        }));
        // Unlike Relay's own webview, SmartScreen stays on for web pages. Colours as they are, as in
        // Relay's window (WEBVIEW_ARGS), so the strip matches the page.
        let options = CoreWebView2EnvironmentOptions::default();
        // SAFETY: plain setter on an options object we own.
        unsafe { options.set_additional_browser_arguments("--force-color-profile=srgb".to_string()) };
        let options: ICoreWebView2EnvironmentOptions = options.into();
        // SAFETY: on the main thread; the handler runs later on this same thread.
        unsafe {
            CreateCoreWebView2EnvironmentWithOptions(None, &HSTRING::from(folder.as_os_str()), &options, &handler)
                .map_err(|e| msg(format!("Couldn't start the browser: {e}")))
        }
    }

    fn main_hwnd(app: &AppHandle) -> Result<HWND> {
        let window = app.get_webview_window("main").ok_or_else(|| msg("Relay's window isn't open."))?;
        let hwnd = window.hwnd().map_err(|e| msg(e.to_string()))?;
        Ok(HWND(hwnd.0 as _))
    }

    /// A hidden child window of Relay's window for one tab to live in.
    fn create_host(parent: HWND) -> Result<HWND> {
        use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DefWindowProcW, RegisterClassW, WNDCLASSW, WS_CHILD, WS_CLIPCHILDREN, WS_CLIPSIBLINGS,
        };
        let class: Vec<u16> = "RelayBrowserTab\0".encode_utf16().collect();
        // SAFETY: main thread; registering twice just fails, which is fine.
        unsafe {
            let instance = GetModuleHandleW(std::ptr::null());
            let wc = WNDCLASSW { lpfnWndProc: Some(DefWindowProcW), hInstance: instance, lpszClassName: class.as_ptr(), ..std::mem::zeroed() };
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

    pub fn open(app: &AppHandle, url: &str, active: bool) -> Result<u32> {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let url = url.to_string();
        run(app, move |app| {
            create_tab(app, id, active, move |_, webview| {
                // SAFETY: main thread.
                unsafe { webview.Navigate(&HSTRING::from(url)) }
            })
        })?;
        Ok(id)
    }

    /// Makes tab `id` and, once its page exists, calls `ready` with it.
    fn create_tab(
        app: &AppHandle,
        id: u32,
        active: bool,
        ready: impl FnOnce(&AppHandle, &ICoreWebView2) -> windows::core::Result<()> + 'static,
    ) -> Result<()> {
        let hwnd = create_host(main_hwnd(app)?)?;
        with_env(
            app,
            Box::new(move |app, env| {
                let handle = app.clone();
                let handler = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |code, controller| {
                    code?;
                    let controller = controller.ok_or(windows::core::Error::from(E_POINTER))?;
                    // SAFETY: main thread, inside WebView2's own callback.
                    let webview = unsafe { controller.CoreWebView2()? };
                    unsafe { wire(&handle, id, &controller, &webview)? };
                    with(|b| {
                        b.tabs.insert(id, Tab { host: hwnd, controller, webview: webview.clone(), visible: true, foreground: false, hidden_since: None, asleep: false });
                        if active || b.active.is_none() {
                            b.active = Some(id);
                        }
                    });
                    // A new controller starts visible at 0×0: `apply` places it or hides it.
                    apply();
                    ready(&handle, &webview)?;
                    report(&handle, id, &webview);
                    Ok(())
                }));
                // SAFETY: main thread; the window outlives its tabs.
                if let Err(e) = unsafe { env.CreateCoreWebView2Controller(hwnd, &handler) } {
                    eprintln!("browser: couldn't open a tab: {e}");
                    // SAFETY: main thread; nothing else holds the host yet.
                    unsafe { windows_sys::Win32::UI::WindowsAndMessaging::DestroyWindow(hwnd.0 as _) };
                }
            }),
        )
    }

    /// Hooks up a new tab's events.
    unsafe fn wire(app: &AppHandle, id: u32, controller: &ICoreWebView2Controller, webview: &ICoreWebView2) -> windows::core::Result<()> {
        let mut token = 0i64;

        let changed = |app: &AppHandle| {
            let app = app.clone();
            move |webview: Option<ICoreWebView2>| {
                if let Some(webview) = webview {
                    report(&app, id, &webview);
                }
            }
        };
        let on = changed(app);
        webview.add_DocumentTitleChanged(&DocumentTitleChangedEventHandler::create(Box::new(move |w, _| Ok(on(w)))), &mut token)?;
        let on = changed(app);
        webview.add_SourceChanged(&SourceChangedEventHandler::create(Box::new(move |w, _| Ok(on(w)))), &mut token)?;
        let on = changed(app);
        webview.add_HistoryChanged(&HistoryChangedEventHandler::create(Box::new(move |w, _| Ok(on(w)))), &mut token)?;
        let on = changed(app);
        webview.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |w, _| {
                set_loading(id, true);
                Ok(on(w))
            })),
            &mut token,
        )?;
        let on = changed(app);
        webview.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |w, _| {
                set_loading(id, false);
                Ok(on(w))
            })),
            &mut token,
        )?;
        // The page's first paint (DOMContentLoaded, as Zen's page helper reports it): the strip reads
        // its colour from here, long before every image and script has loaded.
        if let Ok(w2) = webview.cast::<ICoreWebView2_2>() {
            let handle = app.clone();
            w2.add_DOMContentLoaded(
                &DOMContentLoadedEventHandler::create(Box::new(move |_, _| {
                    let _ = handle.emit("browser-painted", id);
                    Ok(())
                })),
                &mut token,
            )?;
        }
        if let Ok(w15) = webview.cast::<ICoreWebView2_15>() {
            let on = changed(app);
            w15.add_FaviconChanged(&FaviconChangedEventHandler::create(Box::new(move |w, _| Ok(on(w)))), &mut token)?;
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
                let deferral = args.GetDeferral()?;
                let new_id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
                let opened = handle.clone();
                let made = create_tab(&handle, new_id, true, move |_, webview| {
                    let result = args.SetNewWindow(webview);
                    deferral.Complete()?;
                    let _ = opened.emit("browser-opened", Opened { id: new_id, opener: id });
                    result
                });
                if let Err(e) = made {
                    eprintln!("browser: couldn't open the new tab: {e}");
                }
                Ok(())
            })),
            &mut token,
        )?;

        // window.close(): the interface drops the tab.
        let handle = app.clone();
        webview.add_WindowCloseRequested(
            &WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
                let _ = handle.emit("browser-closed", id);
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
                if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN {
                    return Ok(());
                }
                let mut key = 0u32;
                args.VirtualKey(&mut key)?;
                let Some(action) = shortcut(key) else { return Ok(()) };
                args.SetHandled(true)?;
                // Shortcuts that type into Relay take the keyboard back from the page.
                if matches!(action, "newTab" | "address" | "commandBar" | "addTask") {
                    if let Some(main) = handle.get_webview_window("main") {
                        let _ = main.with_webview(|w| {
                            // SAFETY: on the webview's own thread, as `with_webview` guarantees.
                            let _ = unsafe { w.controller().MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC) };
                        });
                    }
                }
                let _ = handle.emit("browser-key", action);
                Ok(())
            })),
            &mut token,
        )?;
        Ok(())
    }

    /// The Relay action for a key pressed in a page, if it's one of Relay's.
    fn shortcut(key: u32) -> Option<&'static str> {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_F6, VK_MENU, VK_SHIFT, VK_TAB};
        // SAFETY: reads the keyboard state of this thread's current message.
        let down = |vk: u16| unsafe { GetKeyState(vk as i32) } < 0;
        let (ctrl, shift, alt) = (down(VK_CONTROL), down(VK_SHIFT), down(VK_MENU));
        if alt {
            return None;
        }
        if key == VK_F6 as u32 && !ctrl && !shift {
            return Some("address");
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
            (k, false) if k == b'K' as u32 => "commandBar",
            (k, true) if k == b'K' as u32 => "addTask",
            _ => return None,
        })
    }

    fn read(f: impl FnOnce(&mut PWSTR) -> windows::core::Result<()>) -> String {
        let mut s = PWSTR::null();
        match f(&mut s) {
            Ok(()) => take_pwstr(s),
            Err(_) => String::new(),
        }
    }

    /// Sends tab `id`'s current state to the interface.
    fn report(app: &AppHandle, id: u32, webview: &ICoreWebView2) {
        // SAFETY: main thread.
        let info = unsafe {
            let mut back = BOOL::default();
            let mut forward = BOOL::default();
            let _ = webview.CanGoBack(&mut back);
            let _ = webview.CanGoForward(&mut forward);
            let favicon = webview
                .cast::<ICoreWebView2_15>()
                .ok()
                .map(|w| read(|s| w.FaviconUri(s)))
                .filter(|s| s.starts_with("http"));
            // WebView2 has no "is loading" property: a navigation is in flight until it completes.
            let loading = LOADING.with(|l| l.borrow().contains(&id));
            TabInfo {
                id,
                url: read(|s| webview.Source(s)),
                title: read(|s| webview.DocumentTitle(s)),
                favicon,
                loading,
                can_go_back: back.as_bool(),
                can_go_forward: forward.as_bool(),
            }
        };
        let _ = app.emit("browser-tab", info);
    }

    thread_local! {
        /// Tabs with a navigation in flight.
        static LOADING: RefCell<std::collections::HashSet<u32>> = RefCell::default();
    }

    fn set_loading(id: u32, loading: bool) {
        LOADING.with(|l| {
            let mut l = l.borrow_mut();
            if loading {
                l.insert(id);
            } else {
                l.remove(&id);
            }
        });
    }

    pub fn navigate(app: &AppHandle, id: u32, url: &str) -> Result<()> {
        if with(|b| b.unloaded.contains_key(&id)) {
            return wake(app, id, Some(url.to_string()), false);
        }
        let (_, webview) = tab_parts(id).ok_or_else(|| msg("That tab is closed."))?;
        // SAFETY: main thread.
        unsafe { webview.Navigate(&HSTRING::from(url)) }.map_err(|e| msg(e.to_string()))
    }

    pub fn command(app: &AppHandle, id: u32, action: &str) -> Result<()> {
        // An unloaded tab has no history to go through: reload brings its page back, the rest wait.
        if with(|b| b.unloaded.contains_key(&id)) {
            return if action == "reload" { wake(app, id, None, false) } else { Ok(()) };
        }
        let (_, webview) = tab_parts(id).ok_or_else(|| msg("That tab is closed."))?;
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

    pub fn activate(app: &AppHandle, id: u32, focus: bool) -> Result<()> {
        if with(|b| b.unloaded.contains_key(&id)) {
            with(|b| b.active = Some(id));
            return wake(app, id, None, focus);
        }
        with(|b| b.active = Some(id));
        apply();
        if focus {
            if let Some((controller, _)) = tab_parts(id) {
                // SAFETY: main thread.
                let _ = unsafe { controller.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC) };
            }
        }
        Ok(())
    }

    pub fn close(id: u32) -> Result<()> {
        let tab = with(|b| {
            if b.active == Some(id) {
                b.active = None;
            }
            b.unloaded.remove(&id);
            b.tabs.remove(&id)
        });
        set_loading(id, false);
        if let Some(tab) = tab {
            // SAFETY: main thread.
            unsafe {
                let _ = tab.controller.Close();
                windows_sys::Win32::UI::WindowsAndMessaging::DestroyWindow(tab.host.0 as _);
            }
        }
        Ok(())
    }

    pub fn layout(bounds: Option<Bounds>) -> Result<()> {
        with(|b| b.bounds = bounds);
        apply();
        Ok(())
    }

    /// Shows the active tab where the interface asked and hides the rest.
    fn apply() {
        let (bounds, changes) = with(|b| {
            let bounds = b.bounds;
            let active = b.active;
            let changes: Vec<_> = b
                .tabs
                .iter_mut()
                .filter_map(|(id, tab)| {
                    let show = bounds.is_some() && active == Some(*id);
                    let foreground = active == Some(*id);
                    let changed = show != tab.visible;
                    let to_front = foreground != tab.foreground;
                    tab.visible = show;
                    tab.foreground = foreground;
                    if show {
                        tab.hidden_since = None;
                        tab.asleep = false;
                    } else if changed {
                        tab.hidden_since = Some(Instant::now());
                    }
                    (changed || show || to_front)
                        .then(|| (tab.host, tab.controller.clone(), tab.webview.clone(), show, changed, to_front.then_some(foreground)))
                })
                .collect();
            super::TAB_SHOWN.store(b.tabs.values().any(|t| t.visible), Ordering::Relaxed);
            (bounds, changes)
        });
        use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowPos, ShowWindow, HWND_TOP, SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_HIDE};
        for (host, controller, webview, show, changed, to_front) in changes {
            // SAFETY: main thread.
            unsafe {
                if let (true, Some(r)) = (show, bounds) {
                    // On top of Relay's webview, every time: nothing else keeps it there.
                    SetWindowPos(host.0 as _, HWND_TOP, r.x, r.y, r.width, r.height, SWP_NOACTIVATE | SWP_SHOWWINDOW);
                    let _ = controller.SetBounds(RECT { left: 0, top: 0, right: r.width, bottom: r.height });
                }
                if changed {
                    let _ = controller.SetIsVisible(show);
                    if !show {
                        ShowWindow(host.0 as _, SW_HIDE);
                    }
                }
                // Background tabs give memory back; the one in front (even behind a menu) doesn't.
                if let (Some(foreground), Ok(w19)) = (to_front, webview.cast::<ICoreWebView2_19>()) {
                    let level = if foreground { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW };
                    let _ = w19.SetMemoryUsageTargetLevel(level);
                }
            }
        }
    }

    pub fn moved() -> Result<()> {
        let controllers: Vec<_> = with(|b| b.tabs.values().map(|t| t.controller.clone()).collect());
        for c in controllers {
            // SAFETY: main thread.
            let _ = unsafe { c.NotifyParentWindowPositionChanged() };
        }
        Ok(())
    }

    /// Calls a DevTools method on tab `id` and hands its JSON answer (or None) to `done`, once.
    fn devtools(id: u32, method: &'static str, params: serde_json::Value, done: impl FnOnce(Option<serde_json::Value>) + 'static) {
        use std::rc::Rc;
        let done: Rc<RefCell<Option<Box<dyn FnOnce(Option<serde_json::Value>)>>>> = Rc::new(RefCell::new(Some(Box::new(done))));
        let finish = {
            let done = done.clone();
            move |v: Option<serde_json::Value>| {
                if let Some(f) = done.borrow_mut().take() {
                    f(v);
                }
            }
        };
        let Some((_, webview)) = tab_parts(id) else { return finish(None) };
        let answer = finish.clone();
        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, json| {
            answer(result.ok().and_then(|()| serde_json::from_str(&json).ok()));
            Ok(())
        }));
        // SAFETY: main thread.
        let sent = unsafe { webview.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from(params.to_string()), &handler) };
        if sent.is_err() {
            finish(None);
        }
    }

    /// Tabs with a colour reading in flight: one at a time per tab.
    static READING: std::sync::Mutex<Vec<u32>> = std::sync::Mutex::new(Vec::new());

    pub async fn top_color(app: &AppHandle, id: u32) -> Result<Option<super::TopColor>> {
        use base64::{engine::general_purpose::STANDARD, Engine};
        {
            let mut reading = READING.lock().unwrap();
            if reading.contains(&id) {
                return Ok(None);
            }
            reading.push(id);
        }
        let result = async {
            let (tx, rx) = tokio::sync::oneshot::channel::<Option<String>>();
            // A plain picture of what's on screen. Never a `clip`: for one, Chromium resizes the page's
            // viewport to the clip and back, and an interrupted or overlapping capture leaves the page
            // shrunk to a strip.
            run(app, move |_| {
                // (optimizeForSpeed: a faster encode; quality 80 keeps strong colours from drifting.)
                let params = serde_json::json!({ "format": "jpeg", "quality": 80, "optimizeForSpeed": true });
                devtools(id, "Page.captureScreenshot", params, move |shot| {
                    // (Taken out of the answer, not copied: it's the whole picture.)
                    let data = match shot {
                        Some(serde_json::Value::Object(mut answer)) => match answer.remove("data") {
                            Some(serde_json::Value::String(data)) => Some(data),
                            _ => None,
                        },
                        _ => None,
                    };
                    let _ = tx.send(data);
                });
                Ok(())
            })?;
            let Ok(Ok(Some(data))) = tokio::time::timeout(Duration::from_secs(3), rx).await else { return Ok(None) };
            let picture = STANDARD.decode(data).map_err(|e| msg(e.to_string()))?;
            // The top 24 CSS pixels: 48 rows at 200% scaling (a little more at 100%, which is fine).
            Ok(super::common_color(&picture, 48))
        }
        .await;
        READING.lock().unwrap().retain(|&r| r != id);
        result
    }

    thread_local! {
        /// The watched tab and its last scroll position, and whether a check is under way.
        static SCROLL: RefCell<(Option<(u32, f64, f64)>, bool)> = const { RefCell::new((None, false)) };
    }

    pub fn watch_scroll(app: &AppHandle) -> Result<()> {
        let shown = with(|b| b.active.filter(|id| b.tabs.get(id).is_some_and(|t| t.visible)));
        let Some(id) = shown else {
            SCROLL.with(|s| s.borrow_mut().0 = None);
            return Ok(());
        };
        let minimized = main_hwnd(app).is_ok_and(|h| unsafe { windows_sys::Win32::UI::WindowsAndMessaging::IsIconic(h.0 as _) } != 0);
        if minimized || SCROLL.with(|s| std::mem::replace(&mut s.borrow_mut().1, true)) {
            return Ok(());
        }
        let handle = app.clone();
        devtools(id, "Page.getLayoutMetrics", serde_json::json!({}), move |metrics| {
            let view = metrics.as_ref().and_then(|m| m.get("cssVisualViewport"));
            let num = |k: &str| view.and_then(|v| v.get(k)).and_then(|v| v.as_f64());
            let moved = SCROLL.with(|s| {
                let mut s = s.borrow_mut();
                s.1 = false;
                let (Some(x), Some(y)) = (num("pageX"), num("pageY")) else { return false };
                let last = s.0.replace((id, x, y));
                // (A tab newly watched only sets its starting point.)
                matches!(last, Some((was, lx, ly)) if was == id && ((lx - x).abs() >= 1.0 || (ly - y).abs() >= 1.0))
            });
            if moved {
                let _ = handle.emit("browser-scrolled", id);
            }
        });
        Ok(())
    }

    pub fn set_sleep(sleep_minutes: Option<u32>, unload_minutes: Option<u32>) -> Result<()> {
        let minutes = |m: Option<u32>| m.map(|m| Duration::from_secs(u64::from(m.max(1)) * 60));
        with(|b| {
            b.sleep_after = Some(minutes(sleep_minutes));
            b.unload_after = Some(minutes(unload_minutes));
        });
        Ok(())
    }

    /// Whether a tab's page is playing sound: it's never unloaded then (nor can it be suspended).
    fn playing_audio(webview: &ICoreWebView2) -> bool {
        let mut playing = BOOL::default();
        // SAFETY: main thread.
        webview.cast::<ICoreWebView2_8>().is_ok_and(|w| unsafe { w.IsDocumentPlayingAudio(&mut playing) }.is_ok() && playing.as_bool())
    }

    /// Tabs out of sight past the sleep time are suspended; past the unload time, unloaded. The tab in
    /// front is never unloaded (it shows the moment you're back on the Browser page), nor one playing
    /// sound.
    pub fn sleep_idle(app: &AppHandle) -> Result<()> {
        let (sleep_after, unload_after, active) = with(|b| {
            (b.sleep_after.unwrap_or(Some(SLEEP_AFTER)), b.unload_after.unwrap_or(Some(UNLOAD_AFTER)), b.active)
        });
        let mut sleepy = Vec::new();
        let mut unload = Vec::new();
        with(|b| {
            for (id, t) in b.tabs.iter_mut() {
                let Some(hidden) = t.hidden_since.map(|at| at.elapsed()) else { continue };
                if unload_after.is_some_and(|after| hidden >= after) && active != Some(*id) {
                    unload.push((*id, t.webview.clone()));
                } else if !t.asleep && sleep_after.is_some_and(|after| hidden >= after) {
                    // Asked once; showing the tab again wakes it and restarts the clock.
                    t.asleep = true;
                    sleepy.push(t.webview.clone());
                }
            }
        });
        for webview in sleepy {
            if let Ok(w3) = webview.cast::<ICoreWebView2_3>() {
                let done = TrySuspendCompletedHandler::create(Box::new(|_, _| Ok(())));
                // SAFETY: main thread; the tab is hidden, as TrySuspend requires.
                let _ = unsafe { w3.TrySuspend(&done) };
            }
        }
        for (id, webview) in unload {
            if playing_audio(&webview) {
                continue;
            }
            // SAFETY: main thread.
            let url = read(|s| unsafe { webview.Source(s) });
            if !url.starts_with("http") {
                continue;
            }
            let tab = with(|b| {
                b.unloaded.insert(id, url);
                b.tabs.remove(&id)
            });
            set_loading(id, false);
            if let Some(tab) = tab {
                // SAFETY: main thread.
                unsafe {
                    let _ = tab.controller.Close();
                    windows_sys::Win32::UI::WindowsAndMessaging::DestroyWindow(tab.host.0 as _);
                }
            }
            let _ = app.emit("browser-unloaded", id);
        }
        Ok(())
    }

    /// Loads an unloaded tab again, at its own address or at `url`, under the same id.
    fn wake(app: &AppHandle, id: u32, url: Option<String>, focus: bool) -> Result<()> {
        let Some(kept) = with(|b| b.unloaded.remove(&id)) else { return Ok(()) };
        let url = url.unwrap_or(kept);
        let active = with(|b| b.active == Some(id));
        create_tab(app, id, active, move |_, webview| {
            // SAFETY: main thread.
            unsafe { webview.Navigate(&HSTRING::from(url))? };
            if focus {
                if let Some((controller, _)) = tab_parts(id) {
                    // SAFETY: main thread.
                    let _ = unsafe { controller.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC) };
                }
            }
            Ok(())
        })
    }
}

#[cfg(not(windows))]
mod imp {
    use super::Bounds;
    use crate::error::{msg, Result};
    use tauri::AppHandle;

    pub fn run(_: &AppHandle, _: impl FnOnce(&AppHandle) -> Result<()> + Send + 'static) -> Result<()> {
        Err(msg("The browser is only available on Windows."))
    }
    pub fn open(_: &AppHandle, _: &str, _: bool) -> Result<u32> {
        Err(msg("The browser is only available on Windows."))
    }
    pub fn navigate(_: &AppHandle, _: u32, _: &str) -> Result<()> { Ok(()) }
    pub fn command(_: &AppHandle, _: u32, _: &str) -> Result<()> { Ok(()) }
    pub fn activate(_: &AppHandle, _: u32, _: bool) -> Result<()> { Ok(()) }
    pub fn set_sleep(_: Option<u32>, _: Option<u32>) -> Result<()> { Ok(()) }
    pub fn close(_: u32) -> Result<()> { Ok(()) }
    pub fn layout(_: Option<Bounds>) -> Result<()> { Ok(()) }
    pub fn moved() -> Result<()> { Ok(()) }
    pub fn sleep_idle(_: &AppHandle) -> Result<()> { Ok(()) }
    pub fn watch_scroll(_: &AppHandle) -> Result<()> { Ok(()) }
    pub async fn top_color(_: &AppHandle, _: u32) -> Result<Option<super::TopColor>> { Ok(None) }
}
