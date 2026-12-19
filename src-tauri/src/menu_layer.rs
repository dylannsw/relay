//! Where a browser tab's right-click menu shows: a window of its own above the page, as browsers show
//! theirs, so the page under the menu stays live (a video keeps playing) and the menu's frost is a blur
//! of what's on screen now.
//!
//! The menu layer (`LABEL`) is a transparent webview of Relay's own interface (menu.html), owned by
//! Relay's window (always above it, hidden while it's minimized) and laid over its client area.
//! - Idle, its window region is empty: nothing of it shows and every click goes to what's beneath.
//! - With a menu open, its region is the menus, and it's in front with the keyboard.
//! - A sidebar hover card uses the same clipped window, without taking keyboard focus.
//!   Everywhere else the page and Relay take clicks themselves, as beside a browser's own menu: a
//!   right-click on the page asks for the page's menu there, from the real click at the real pointer, and
//!   any click away closes the menu through focus loss. Windows owns all outside input.
//! - The frost: beneath the webview, in the same window, the compositor's own blur of what's behind the
//!   window (a host backdrop brush, Windows.UI.Composition), cut to each menu's rounded box. The menu's
//!   tint draws over it from the webview. Windows' older blur for a whole window (the accent policy)
//!   ignores a window's region, so it can't be cut to a menu's shape.
//!
//! It's a tool window: Chromium leaves those out when it works out whether a window is covered, so the
//! page beneath never counts as hidden and keeps drawing. It has none of the compositor's rounded corners,
//! border or show and hide animations: its shapes are Relay's.
//!
//! It's made when the first tab is (`ensure`), so a menu never waits on it; until its page says it's
//! listening (`ready`), a page's menu is WebView2's own.

use serde::Deserialize;

use crate::error::Result;

/// The menu layer's window and webview.
pub const LABEL: &str = "page-menu";

/// A menu's box, in physical pixels of Relay's client area (which is the layer's own too), with the
/// radius of the round corner its frost is cut to.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Frame {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub radius: f32,
    /// How far its shadow reaches past the box (the layer shows that much round it), if it has one.
    #[serde(default)]
    pub reach: Option<Shadow>,
}

/// How far a menu's shadow reaches past its box on each side, in physical pixels. The layer shows that
/// much round each menu, so the menu's own anti-aliased edge and shadow are drawn by its webview, as in
/// Relay's window; the frost stays cut to the box.
#[derive(Debug, Clone, Copy, Default, Deserialize)]
pub struct Shadow {
    pub left: f32,
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
}

/// The layer's page is listening for menus.
#[tauri::command]
pub async fn browser_menu_layer_ready() -> Result<()> {
    imp::set_ready();
    Ok(())
}

/// The trusted main webview sends tab details to the layer only when its native window and listener
/// are ready. Returning false lets the hovered row try again while the layer is starting.
#[derive(Debug, Clone, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HoverCard {
    id: u32,
    title: String,
    url: String,
    keep_loaded: bool,
    failed: bool,
    x: f32,
    edge: f32,
    center: f32,
    width: f32,
    dpr: f32,
}

#[tauri::command]
pub async fn browser_hover_card_show(app: tauri::AppHandle, card: Option<HoverCard>) -> Result<bool> {
    #[cfg(windows)]
    {
        use tauri::Emitter;
        let handle = app.clone();
        let (done, wait) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || {
            let result = if imp::is_ready() && (card.is_none() || imp::hover_available()) {
                handle.emit_to(LABEL, "relay-tab-hover-card", &card)
                    .map(|_| true).map_err(|e| crate::error::msg(e.to_string()))
            } else {
                if card.is_some() && !imp::is_ready() { imp::ensure(&handle); }
                Ok(card.is_none())
            };
            let _ = done.send(result);
        }).map_err(|e| crate::error::msg(e.to_string()))?;
        return wait.await.map_err(|e| crate::error::msg(e.to_string()))?;
    }
    #[cfg(not(windows))]
    { let _ = (app, card); Ok(false) }
}

/// A sidebar hover card is drawn in the same native layer, without taking focus or covering the page.
#[tauri::command]
pub async fn browser_hover_card_frame(app: tauri::AppHandle, frame: Option<Frame>) -> Result<()> {
    #[cfg(windows)]
    {
        let (done, wait) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || { imp::hover_card(frame); let _ = done.send(()); })
            .map_err(|e| crate::error::msg(e.to_string()))?;
        wait.await.map_err(|e| crate::error::msg(e.to_string()))?;
    }
    #[cfg(not(windows))]
    let _ = (app, frame);
    Ok(())
}

/// Only the card's three interaction events go back to the main interface.
#[tauri::command]
pub async fn browser_hover_card_event(app: tauri::AppHandle, id: u32, action: String, keep: Option<bool>) -> Result<()> {
    use tauri::Emitter;
    if !matches!(action.as_str(), "enter" | "leave" | "pin") { return Err(crate::error::msg("Invalid hover card action")); }
    app.emit_to("main", "relay-tab-hover-event", serde_json::json!({ "id": id, "action": action, "keep": keep }))
        .map_err(|e| crate::error::msg(e.to_string()))
}

/// Where the layer's toasts are drawn now (none when they're gone): the layer shows them, with their
/// frost, and stays click-through everywhere else. From the layer's own page.
#[tauri::command]
pub async fn browser_toast_frames(app: tauri::AppHandle, frames: Vec<Frame>) -> Result<()> {
    #[cfg(windows)]
    {
        let (done, wait) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || { imp::toasts(frames); let _ = done.send(()); })
            .map_err(|e| crate::error::msg(e.to_string()))?;
        wait.await.map_err(|e| crate::error::msg(e.to_string()))?;
    }
    #[cfg(not(windows))]
    let _ = (app, frames);
    Ok(())
}

#[cfg(windows)]
pub use imp::{dismiss, ensure, frost, is_ready, reveal, sync};

#[cfg(windows)]
mod imp {
    use std::cell::{Cell, RefCell};
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicBool, Ordering};

    use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
    use windows::core::Interface;
    use windows::System::{DispatcherQueue, DispatcherQueueController};
    use windows::Win32::System::WinRT::Composition::ICompositorDesktopInterop;
    use windows::Win32::System::WinRT::{CreateDispatcherQueueController, DispatcherQueueOptions, DQTAT_COM_NONE, DQTYPE_THREAD_CURRENT};
    use windows::UI::Composition::Desktop::DesktopWindowTarget;
    use windows::UI::Composition::{CompositionBrush, Compositor, ContainerVisual};
    use windows_numerics::{Vector2, Vector3};
    use windows_sys::Win32::Foundation::{HWND, POINT, RECT};
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_TRANSITIONS_FORCEDISABLED, DWMWA_USE_HOSTBACKDROPBRUSH,
        DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND,
    };
    use windows_sys::Win32::Graphics::Gdi::{
        ClientToScreen, CombineRgn, CreateRectRgn, CreateRoundRectRgn, DeleteObject, SetWindowRgn, RGN_OR,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetClientRect, GetForegroundWindow, GetWindowLongPtrW, SetForegroundWindow, SetWindowLongPtrW, SetWindowPos, ShowWindow,
        GWL_EXSTYLE, GWL_STYLE, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SW_SHOWNOACTIVATE, WS_CAPTION,
        WS_EX_TOOLWINDOW, WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU, WS_THICKFRAME,
    };

    use super::{Frame, LABEL};
    use crate::error::{msg, Result};

    /// The layer is being made, or is made.
    static MADE: AtomicBool = AtomicBool::new(false);
    /// The layer's page is listening for menus.
    static READY: AtomicBool = AtomicBool::new(false);

    /// The frost's compositor objects (main thread).
    struct Frost {
        compositor: Compositor,
        /// Kept for as long as the frost is drawn: dropping it takes the visuals off the window.
        _target: DesktopWindowTarget,
        root: ContainerVisual,
        brush: CompositionBrush,
        /// The main thread's dispatcher queue, if Relay made it (the compositor needs one).
        _queue: Option<DispatcherQueueController>,
    }

    thread_local! {
        /// The layer and Relay's window, once made (on the main thread, where they're used).
        static LAYER: Cell<HWND> = const { Cell::new(std::ptr::null_mut()) };
        static OWNER: Cell<HWND> = const { Cell::new(std::ptr::null_mut()) };
        static FROST: RefCell<Option<Frost>> = const { RefCell::new(None) };
        /// A menu is showing: the layer is whole and in front.
        static OPEN: Cell<bool> = const { Cell::new(false) };
        static HOVER: Cell<bool> = const { Cell::new(false) };
        /// What shows while no menu is open: the hover card, if any, and the toasts.
        static HOVER_FRAME: Cell<Option<Frame>> = const { Cell::new(None) };
        static TOASTS: RefCell<Vec<Frame>> = const { RefCell::new(Vec::new()) };
    }

    /// No menu open: the layer shows the hover card and the toasts, and nothing else.
    fn show_idle() {
        let layer = LAYER.get();
        if layer.is_null() || OPEN.get() { return; }
        let mut frames: Vec<Frame> = HOVER_FRAME.get().into_iter().collect();
        TOASTS.with(|t| frames.extend(t.borrow().iter().copied()));
        cover(layer, &frames);
        draw_frost(&frames);
    }

    /// The toasts drawn in the layer moved, came or went.
    pub fn toasts(frames: Vec<Frame>) {
        let frames: Vec<Frame> = frames
            .into_iter()
            .filter(|f| [f.x, f.y, f.width, f.height, f.radius].iter().all(|v| v.is_finite()) && f.width > 0.0 && f.height > 0.0 && f.radius >= 0.0)
            .take(8)
            .collect();
        if !frames.is_empty() && TOASTS.with(|t| t.borrow().is_empty()) && !HOVER.get() && !OPEN.get() {
            place();
        }
        TOASTS.with(|t| *t.borrow_mut() = frames);
        show_idle();
    }

    /// Makes the layer, once, in the background.
    pub fn ensure(app: &AppHandle) {
        if MADE.swap(true, Ordering::SeqCst) {
            return;
        }
        let app = app.clone();
        // (Windows are built off the main thread: built on it, the builder waits on the thread it holds.)
        tauri::async_runtime::spawn(async move {
            if let Err(e) = build(&app) {
                eprintln!("menu layer: couldn't make it: {e}");
                MADE.store(false, Ordering::SeqCst);
            }
        });
    }

    fn build(app: &AppHandle) -> Result<()> {
        let main = app.get_webview_window("main").ok_or_else(|| msg("Relay's window isn't open."))?;
        let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("menu.html".into()))
            .title("Relay")
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .resizable(false)
            .skip_taskbar(true)
            .visible(false)
            .focused(false)
            .owner(&main)
            .map_err(|e| msg(e.to_string()))?
            // Every webview on Relay's own data must start with the same arguments.
            .additional_browser_args(crate::browser::WEBVIEW_ARGS)
            .build()
            .map_err(|e| msg(e.to_string()))?;
        let handle = app.clone();
        window.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                READY.store(false, Ordering::SeqCst);
                MADE.store(false, Ordering::SeqCst);
                let _ = handle.run_on_main_thread(|| {
                    OPEN.set(false);
                    HOVER.set(false);
                    LAYER.set(std::ptr::null_mut());
                    FROST.with(|f| f.borrow_mut().take());
                    crate::browser::cancel_layer();
                });
            }
        });
        let layer = window.hwnd().map_err(|e| msg(e.to_string()))?.0 as usize;
        let owner = main.hwnd().map_err(|e| msg(e.to_string()))?.0 as usize;
        app.run_on_main_thread(move || {
            // SAFETY: main thread; both windows are Relay's own and alive.
            unsafe { setup(layer as HWND, owner as HWND) }
        })
        .map_err(|e| msg(e.to_string()))
    }

    /// Styles the layer, sets up its frost and shows it, idle, over Relay's client area.
    unsafe fn setup(layer: HWND, owner: HWND) {
        // A bare popup: Tauri leaves an undecorated window its caption and sizing frame (for snapping and
        // the compositor's animations), and Windows painted that frame, a title bar and border round the
        // whole layer, for a frame each time the layer was made active. Nothing of it is wanted here.
        let style = GetWindowLongPtrW(layer, GWL_STYLE) as u32;
        let frame = WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX;
        SetWindowLongPtrW(layer, GWL_STYLE, ((style & !frame) | WS_POPUP) as isize);
        let ex = GetWindowLongPtrW(layer, GWL_EXSTYLE);
        SetWindowLongPtrW(layer, GWL_EXSTYLE, ex | WS_EX_TOOLWINDOW as isize);
        SetWindowPos(layer, std::ptr::null_mut(), 0, 0, 0, 0, SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
        let set = |attribute: i32, value: u32| {
            DwmSetWindowAttribute(layer, attribute as u32, &value as *const u32 as *const c_void, 4);
        };
        // No rounded corners, border (DWMWA_COLOR_NONE) or show and hide animations from the compositor.
        set(DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND as u32);
        set(DWMWA_BORDER_COLOR, 0xFFFF_FFFE);
        set(DWMWA_TRANSITIONS_FORCEDISABLED, 1);
        // Lets the window's own visuals draw the blur of what's behind it (the frost).
        set(DWMWA_USE_HOSTBACKDROPBRUSH, 1);
        SetWindowRgn(layer, CreateRectRgn(0, 0, 0, 0), 1);
        LAYER.set(layer);
        OWNER.set(owner);
        match make_frost(layer) {
            Ok(frost) => FROST.with(|f| *f.borrow_mut() = Some(frost)),
            Err(e) => eprintln!("menu layer: no frost: {e}"),
        }
        place();
        ShowWindow(layer, SW_SHOWNOACTIVATE);
    }

    /// The compositor's visual tree on the layer, beneath its webview (a target that isn't topmost draws
    /// under the window's child windows), and the one brush every menu's frost shares.
    fn make_frost(layer: HWND) -> windows::core::Result<Frost> {
        let queue = match DispatcherQueue::GetForCurrentThread() {
            Ok(_) => None,
            Err(_) => {
                let options = DispatcherQueueOptions {
                    dwSize: std::mem::size_of::<DispatcherQueueOptions>() as u32,
                    threadType: DQTYPE_THREAD_CURRENT,
                    apartmentType: DQTAT_COM_NONE,
                };
                // SAFETY: plain call on the main thread, which keeps it for the app's life.
                Some(unsafe { CreateDispatcherQueueController(options)? })
            }
        };
        let compositor = Compositor::new()?;
        let interop: ICompositorDesktopInterop = compositor.cast()?;
        // SAFETY: the layer is a live window of this thread.
        let target = unsafe { interop.CreateDesktopWindowTarget(windows::Win32::Foundation::HWND(layer), false)? };
        let root = compositor.CreateContainerVisual()?;
        target.SetRoot(&root)?;
        let brush: CompositionBrush = compositor.CreateHostBackdropBrush()?.cast()?;
        Ok(Frost { compositor, _target: target, root, brush, _queue: queue })
    }

    /// Lays the layer over Relay's client area.
    fn place() {
        let (layer, owner) = (LAYER.get(), OWNER.get());
        if layer.is_null() {
            return;
        }
        // SAFETY: main thread; Relay's own windows.
        unsafe {
            let mut area = RECT { left: 0, top: 0, right: 0, bottom: 0 };
            let mut at = POINT { x: 0, y: 0 };
            if GetClientRect(owner, &mut area) == 0 || ClientToScreen(owner, &mut at) == 0 {
                return;
            }
            SetWindowPos(layer, std::ptr::null_mut(), at.x, at.y, area.right, area.bottom, SWP_NOACTIVATE | SWP_NOZORDER);
        }
    }

    pub fn set_ready() {
        READY.store(true, Ordering::SeqCst);
    }

    /// Whether a menu can show in the layer (main thread).
    pub fn is_ready() -> bool {
        READY.load(Ordering::SeqCst) && !LAYER.get().is_null()
    }

    pub fn hover_available() -> bool { !OPEN.get() }

    /// Relay's window moved or changed size: the idle layer follows, ready for the next menu.
    pub fn sync() {
        if !OPEN.get() {
            place();
        }
    }

    /// The frost under each of the menus' boxes: the live blur, cut to its rounded box.
    fn draw_frost(frames: &[Frame]) {
        FROST.with(|f| {
            let Some(frost) = &*f.borrow() else { return };
            let drawn = (|| -> windows::core::Result<()> {
                let children = frost.root.Children()?;
                children.RemoveAll()?;
                for frame in frames {
                    let size = Vector2 { X: frame.width, Y: frame.height };
                    let shape = frost.compositor.CreateRoundedRectangleGeometry()?;
                    shape.SetSize(size)?;
                    shape.SetCornerRadius(Vector2 { X: frame.radius, Y: frame.radius })?;
                    let sprite = frost.compositor.CreateSpriteVisual()?;
                    sprite.SetBrush(&frost.brush)?;
                    sprite.SetSize(size)?;
                    sprite.SetOffset(Vector3 { X: frame.x, Y: frame.y, Z: 0.0 })?;
                    sprite.SetClip(&frost.compositor.CreateGeometricClipWithGeometry(&shape)?)?;
                    children.InsertAtTop(&sprite)?;
                }
                Ok(())
            })();
            if let Err(e) = drawn {
                eprintln!("menu layer: couldn't draw the frost: {e}");
            }
        });
    }

    /// Use the same geometry for frost and input. Decorative pixels outside the
    /// rounded boxes never receive a click or require synthetic input.
    fn cover(layer: HWND, frames: &[Frame]) {
        cover_with(layer, frames, None);
    }

    /// With a shadow, each part is the box grown by the shadow (a plain rectangle: the webview draws the
    /// shape and its edge); without, the rounded box itself.
    fn cover_with(layer: HWND, frames: &[Frame], shadow: Option<super::Shadow>) {
        unsafe {
            let region = CreateRectRgn(0, 0, 0, 0);
            if region.is_null() {
                return;
            }
            for f in frames {
                if let Some(s) = shadow.or(f.reach).map(valid_shadow) {
                    let part = CreateRectRgn(
                        (f.x - s.left).floor() as i32,
                        (f.y - s.top).floor() as i32,
                        (f.x + f.width + s.right).ceil() as i32,
                        (f.y + f.height + s.bottom).ceil() as i32,
                    );
                    if !part.is_null() {
                        CombineRgn(region, region, part, RGN_OR);
                        DeleteObject(part);
                    }
                    continue;
                }
                let diameter = (2.0 * f.radius).round() as i32;
                let part = CreateRoundRectRgn(
                    f.x.round() as i32,
                    f.y.round() as i32,
                    (f.x + f.width).round() as i32,
                    (f.y + f.height).round() as i32,
                    diameter,
                    diameter,
                );
                if !part.is_null() {
                    CombineRgn(region, region, part, RGN_OR);
                    DeleteObject(part);
                }
            }
            if SetWindowRgn(layer, region, 1) == 0 {
                DeleteObject(region);
            }
        }
    }

    /// The hover card uses only its animated visible rectangle for the native hit region.
    /// A real context menu always takes priority. No focus transfer on hover.
    pub fn hover_card(frame: Option<Frame>) {
        let (layer, owner) = (LAYER.get(), OWNER.get());
        if layer.is_null() || OPEN.get() { return; }
        if let Some(mut f) = frame {
            if ![f.x, f.y, f.width, f.height, f.radius].iter().all(|v| v.is_finite())
                || f.width <= 0.0 || f.height <= 0.0 || f.radius < 0.0 { return; }
            let mut area = RECT { left: 0, top: 0, right: 0, bottom: 0 };
            if unsafe { GetClientRect(owner, &mut area) } == 0 { return; }
            // The animated card can overshoot its final bounds by a pixel or two. Clip it
            // to the owner client area instead of dropping the entire frame.
            let right = (f.x + f.width).min(area.right as f32);
            let bottom = (f.y + f.height).min(area.bottom as f32);
            f.x = f.x.max(0.0); f.y = f.y.max(0.0);
            f.width = right - f.x; f.height = bottom - f.y;
            if f.width <= 0.0 || f.height <= 0.0 { return; }
            f.radius = f.radius.min(f.width / 2.0).min(f.height / 2.0);
            if !HOVER.replace(true) && TOASTS.with(|t| t.borrow().is_empty()) { place(); }
            HOVER_FRAME.set(Some(f));
            show_idle();
        } else if HOVER.replace(false) {
            HOVER_FRAME.set(None);
            show_idle();
            unsafe {
                if GetForegroundWindow() == layer { SetForegroundWindow(owner); }
            }
        }
    }

    /// The menu has drawn in the layer: the frost goes under its boxes, the layer covers the boxes
    /// and comes to the front, and takes the keyboard. (The webview takes it from the
    /// window by itself: moving it there as well made the tab's page take it back a frame later, which
    /// closed the menu.)
    pub fn reveal(frames: Vec<Frame>, shadow: Option<super::Shadow>) {
        let (layer, owner) = (LAYER.get(), OWNER.get());
        if layer.is_null() {
            return;
        }
        HOVER.set(false);
        HOVER_FRAME.set(None);
        place();
        draw_frost(&frames);
        cover_with(layer, &frames, shadow);
        // SAFETY: main thread; Relay's own windows.
        unsafe {
            OPEN.set(true);
            // Relay's window is in front (it was just right-clicked), so it may hand that on.
            let front = GetForegroundWindow();
            if front == owner || front == layer {
                SetForegroundWindow(layer);
            }
        }
    }

    /// A shadow's reach, kept to something sane (at most 200 physical pixels a side).
    fn valid_shadow(s: super::Shadow) -> super::Shadow {
        let clamp = |v: f32| if v.is_finite() { v.clamp(0.0, 200.0) } else { 0.0 };
        super::Shadow { left: clamp(s.left), top: clamp(s.top), right: clamp(s.right), bottom: clamp(s.bottom) }
    }

    /// The menus' boxes changed (a submenu opened or closed): the frost and the area covered follow.
    pub fn frost(frames: Vec<Frame>, shadow: Option<super::Shadow>) {
        if OPEN.get() {
            cover_with(LAYER.get(), &frames, shadow);
            draw_frost(&frames);
        }
    }

    /// The menu closed: the layer is empty again, and the keyboard goes back to Relay's window if the layer
    /// still had it. True if a menu was showing.
    pub fn dismiss() -> bool {
        if !OPEN.replace(false) {
            return false;
        }
        let (layer, owner) = (LAYER.get(), OWNER.get());
        // SAFETY: main thread; Relay's own windows.
        unsafe {
            if GetForegroundWindow() == layer {
                SetForegroundWindow(owner);
            }
        }
        // Back to what shows without a menu (toasts still up), else nothing.
        show_idle();
        true
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn set_ready() {}
}
