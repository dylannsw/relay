//! The layer: where Relay draws things over a browser tab (a page's right-click menu, a sidebar tab's menu and
//! hover card, toasts, the permission and site cards), in a window of its own above the page, as browsers show
//! their menus, so the page beneath stays live (a video keeps playing) and the frost is a blur of what's on
//! screen now. A tab is a native window, so Relay's own window can't draw over it.
//!
//! The layer (`LABEL`) is a transparent webview of Relay's own interface (menu.html), owned by Relay's window
//! (always above it, hidden while it's minimized) and laid over its client area.
//!
//! One way in and one way to draw, for everything it shows:
//! - In: Relay's window hands the layer what to show (`browser_layer_show`: a surface's name and its data).
//! - Drawn: the layer's page tells Rust every box it shows (`browser_layer_frames`, src/browser/layer.ts),
//!   with each box's shadow reach and the frost's entrance or exit, and whether any of them is modal.
//!   - Its window region is those boxes and their shadows: nothing else of it shows, and every other click goes
//!     to what's beneath. Empty, it's invisible and click-through.
//!   - Modal (a menu, the site card): the layer comes to the front with the keyboard, and a click away closes
//!     the thing by focus loss, as beside Chrome's menus. Windows owns all outside input.
//! - The frost: beneath the webview, in the same window, the compositor's own blur of what's behind the window
//!   (a host backdrop brush, frost.rs), one sprite per box, cut to its rounded corner, and played
//!   in and out by the compositor. The tint draws over it from the webview. (Windows' older blur for a whole
//!   window, the accent policy, ignores a window's region, so it can't be cut to a shape.)
//!
//! It's a tool window: Chromium leaves those out when it works out whether a window is covered, so the page
//! beneath never counts as hidden and keeps drawing. It has none of the compositor's rounded corners, border or
//! show and hide animations: its shapes are Relay's.
//!
//! It's made when the first tab is (`ensure`), so nothing waits on it; until its page says it's listening
//! (`browser_layer_ready`), a page's menu is WebView2's own and Relay's window shows everything else itself.

use serde::Deserialize;

use crate::error::Result;

/// The layer's window and webview.
pub const LABEL: &str = "page-menu";

/// A box the layer shows, in physical pixels of Relay's client area (which is the layer's own too), with the
/// radius of the round corner its frost is cut to.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Frame {
    /// Which thing it is, for as long as it's shown (its frost is kept, and not drawn again, while its box stays).
    pub id: u32,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub radius: f32,
    /// How far its shadow reaches past the box (the layer shows that much round it), if it has one.
    #[serde(default)]
    pub reach: Option<Shadow>,
    /// Shown without frost (a flying download icon, which is opaque and moves too fast for it).
    #[serde(default)]
    pub clear: bool,
    /// How its frost comes or goes, sent once as it starts to. The box above stays what the layer covers (the
    /// final box), so the thing is never cut off as it grows.
    #[serde(default)]
    pub motion: Option<Motion>,
}

impl Frame {
    fn same_box(&self, other: &Frame) -> bool {
        (self.x, self.y, self.width, self.height, self.radius) == (other.x, other.y, other.width, other.height, other.radius)
    }
}

/// An entrance or exit of a frost, played by the compositor itself (so it keeps time with nothing the interface
/// has to send frame by frame): from or to a scaled, moved and transparent frost, about a point in its box.
/// Physical pixels, except `scale` and the origin (a fraction of the box).
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Motion {
    /// An exit; otherwise an entrance.
    pub out: bool,
    /// Whether it fades as it goes (or comes); one that slides off the window's edge doesn't.
    #[serde(default = "fades")]
    pub fade: bool,
    pub scale: f32,
    pub dx: f32,
    pub dy: f32,
    pub origin_x: f32,
    pub origin_y: f32,
    pub ms: u32,
}

fn fades() -> bool {
    true
}

impl Motion {
    #[cfg_attr(not(windows), allow(dead_code))]
    fn valid(self) -> bool {
        [self.scale, self.dx, self.dy, self.origin_x, self.origin_y].iter().all(|v| v.is_finite())
            && (0.1..=2.0).contains(&self.scale)
            && self.dx.abs() <= 400.0
            && self.dy.abs() <= 400.0
            && (0.0..=1.0).contains(&self.origin_x)
            && (0.0..=1.0).contains(&self.origin_y)
            && (1..=1000).contains(&self.ms)
    }
}

/// How far a box's shadow reaches past it on each side, in physical pixels. The layer shows that much round
/// it, so the thing's own anti-aliased edge and shadow are drawn by its webview, as in Relay's window; the
/// frost stays cut to the box.
#[derive(Debug, Clone, Copy, Default, Deserialize)]
pub struct Shadow {
    pub left: f32,
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
}

/// A surface name: what the layer's page knows to draw ("permission", "site-settings", ...).
fn valid_surface(surface: &str) -> bool {
    (1..=32).contains(&surface.len()) && surface.bytes().all(|b| b.is_ascii_lowercase() || b == b'-')
}

/// The layer's page is listening. Relay's window hears it as `relay-layer-ready`, and sends what should be up.
#[tauri::command]
pub async fn browser_layer_ready(app: tauri::AppHandle) -> Result<()> {
    use tauri::Emitter;
    imp::set_ready();
    crate::browser::layer_ready(&app);
    app.emit_to("main", "relay-layer-ready", ()).map_err(|e| crate::error::msg(e.to_string()))
}

/// Shows something in the layer, from Relay's window: `surface` names it and `data` is what it shows. With
/// `over_page`, only while a page is on screen (otherwise Relay's window shows it itself). True once the
/// layer has it; false if it isn't up yet (it's being made) or no page is showing: Relay's window shows it.
#[tauri::command]
pub async fn browser_layer_show(app: tauri::AppHandle, surface: String, data: serde_json::Value, over_page: Option<bool>) -> Result<bool> {
    if !valid_surface(&surface) {
        return Err(crate::error::msg("Invalid layer surface"));
    }
    #[cfg(windows)]
    {
        if over_page.unwrap_or(false) && !crate::browser::page_shown() {
            return Ok(false);
        }
        let handle = app.clone();
        let (done, wait) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || {
            let _ = done.send(send(&handle, &surface, data));
        })
        .map_err(|e| crate::error::msg(e.to_string()))?;
        return wait.await.map_err(|e| crate::error::msg(e.to_string()));
    }
    #[cfg(not(windows))]
    {
        let _ = (app, data, over_page);
        Ok(false)
    }
}

/// Gives the layer's page something to show under `surface` (main thread). False if it isn't up yet: it's made.
#[cfg(windows)]
pub fn send(app: &tauri::AppHandle, surface: &str, data: serde_json::Value) -> bool {
    use tauri::Emitter;
    if !imp::is_ready() {
        imp::ensure(app);
        return false;
    }
    app.emit_to(LABEL, "relay-layer-show", serde_json::json!({ "surface": surface, "data": data })).is_ok()
}

/// Something in the layer that isn't modal wants the keyboard (the find bar, to be typed in). It keeps it until
/// a click elsewhere, or until the layer has nothing left to show.
#[tauri::command]
pub async fn browser_layer_focus(app: tauri::AppHandle) -> Result<()> {
    #[cfg(windows)]
    app.run_on_main_thread(imp::focus).map_err(|e| crate::error::msg(e.to_string()))?;
    #[cfg(not(windows))]
    let _ = app;
    Ok(())
}

/// Everything the layer shows now, from its own page, and whether any of it is modal. Sent as it changes.
#[tauri::command]
pub async fn browser_layer_frames(app: tauri::AppHandle, frames: Vec<Frame>, modal: bool) -> Result<()> {
    #[cfg(windows)]
    {
        let (done, wait) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || {
            imp::show(frames, modal);
            let _ = done.send(());
        })
        .map_err(|e| crate::error::msg(e.to_string()))?;
        wait.await.map_err(|e| crate::error::msg(e.to_string()))?;
    }
    #[cfg(not(windows))]
    let _ = (app, frames, modal);
    Ok(())
}

/// A surface the layer showed has gone (its exit is over): Relay's window hears it as `relay-layer-closed`.
#[tauri::command]
pub async fn browser_layer_closed(app: tauri::AppHandle, surface: String) -> Result<()> {
    use tauri::Emitter;
    if !valid_surface(&surface) {
        return Err(crate::error::msg("Invalid layer surface"));
    }
    app.emit_to("main", "relay-layer-closed", surface).map_err(|e| crate::error::msg(e.to_string()))
}

/// Only the hover card's two interaction events go back to the main interface.
#[tauri::command]
pub async fn browser_hover_card_event(app: tauri::AppHandle, id: u32, action: String) -> Result<()> {
    use tauri::Emitter;
    if !matches!(action.as_str(), "enter" | "leave") { return Err(crate::error::msg("Invalid hover card action")); }
    app.emit_to("main", "relay-tab-hover-event", serde_json::json!({ "id": id, "action": action }))
        .map_err(|e| crate::error::msg(e.to_string()))
}

/// What's done to a toast in the layer goes back to Relay's window, which has the toasts (page-toasts.ts): its
/// action pressed, swiped away, or the pointer over them (which holds their timers; no toast is named then).
#[tauri::command]
pub async fn browser_toast_event(app: tauri::AppHandle, id: String, action: String) -> Result<()> {
    use tauri::Emitter;
    if id.len() > 64 || !matches!(action.as_str(), "action" | "dismiss" | "enter" | "leave") {
        return Err(crate::error::msg("Invalid toast action"));
    }
    app.emit_to("main", "relay-toast-event", serde_json::json!({ "id": id, "action": action }))
        .map_err(|e| crate::error::msg(e.to_string()))
}

#[cfg(windows)]
pub use imp::{cancel_menu, clear, ensure, is_modal, is_ready, release, sync};

#[cfg(windows)]
mod imp {
    use std::cell::{Cell, RefCell};
    use std::collections::HashMap;
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::OnceLock;

    use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
    use windows::core::Interface;
    use windows::UI::Composition::Desktop::DesktopWindowTarget;
    use windows::UI::Composition::{
        CompositionAnimation, CompositionBrush, CompositionRoundedRectangleGeometry, Compositor, ContainerVisual, SpriteVisual,
    };
    use windows_numerics::{Vector2, Vector3};
    use windows_sys::Win32::Foundation::{HWND, POINT, RECT};
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_TRANSITIONS_FORCEDISABLED, DWMWA_WINDOW_CORNER_PREFERENCE,
        DWMWCP_DONOTROUND,
    };
    use windows_sys::Win32::Graphics::Gdi::{
        ClientToScreen, CombineRgn, CreateRectRgn, CreateRoundRectRgn, DeleteObject, SetWindowRgn, RGN_OR,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetClientRect, GetForegroundWindow, GetWindowLongPtrW, SetForegroundWindow, SetWindowLongPtrW, SetWindowPos, ShowWindow,
        GWL_EXSTYLE, GWL_STYLE, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SW_SHOWNOACTIVATE, WS_CAPTION,
        WS_EX_TOOLWINDOW, WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU, WS_THICKFRAME,
    };

    use super::{Frame, Motion, Shadow, LABEL};
    use crate::error::{msg, Result};
    use crate::frost::{surface, Surface};

    /// The layer is being made, or is made.
    static MADE: AtomicBool = AtomicBool::new(false);
    /// The layer's page is listening.
    static READY: AtomicBool = AtomicBool::new(false);
    /// Relay, for telling the layer's page a menu was cancelled.
    static APP: OnceLock<AppHandle> = OnceLock::new();
    /// The most boxes the layer shows at once.
    const MOST: usize = 16;

    /// The frost's compositor objects (main thread).
    struct Frost {
        compositor: Compositor,
        /// Kept for as long as the frost is drawn: dropping it takes the visuals off the window.
        _target: DesktopWindowTarget,
        root: ContainerVisual,
        brush: CompositionBrush,
        /// Each box's frost, by the box's id, with the box it was last drawn at.
        sprites: HashMap<u32, (SpriteVisual, CompositionRoundedRectangleGeometry, Frame)>,
    }

    thread_local! {
        /// The layer and Relay's window, once made (on the main thread, where they're used).
        static LAYER: Cell<HWND> = const { Cell::new(std::ptr::null_mut()) };
        static OWNER: Cell<HWND> = const { Cell::new(std::ptr::null_mut()) };
        static FROST: RefCell<Option<Frost>> = const { RefCell::new(None) };
        /// Something modal is showing: the layer is in front with the keyboard.
        static MODAL: Cell<bool> = const { Cell::new(false) };
        /// Nothing is showing.
        static EMPTY: Cell<bool> = const { Cell::new(true) };
    }

    /// Makes the layer, once, in the background.
    pub fn ensure(app: &AppHandle) {
        let _ = APP.set(app.clone());
        if MADE.swap(true, Ordering::SeqCst) {
            return;
        }
        let app = app.clone();
        // (Windows are built off the main thread: built on it, the builder waits on the thread it holds.)
        tauri::async_runtime::spawn(async move {
            if let Err(e) = build(&app) {
                eprintln!("layer: couldn't make it: {e}");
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
            .scroll_bar_style(crate::browser::SCROLL_BAR_STYLE)
            .build()
            .map_err(|e| msg(e.to_string()))?;
        let handle = app.clone();
        window.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                READY.store(false, Ordering::SeqCst);
                MADE.store(false, Ordering::SeqCst);
                let _ = handle.run_on_main_thread(|| {
                    MODAL.set(false);
                    EMPTY.set(true);
                    LAYER.set(std::ptr::null_mut());
                    FROST.with(|f| f.borrow_mut().take());
                    crate::browser::cancel_layer();
                });
            }
        });
        crate::browser::layer_keys(app, &window);
        let layer = window.hwnd().map_err(|e| msg(e.to_string()))?.0 as usize;
        let owner = main.hwnd().map_err(|e| msg(e.to_string()))?.0 as usize;
        app.run_on_main_thread(move || {
            // SAFETY: main thread; both windows are Relay's own and alive.
            unsafe { setup(layer as HWND, owner as HWND) }
        })
        .map_err(|e| msg(e.to_string()))
    }

    /// Styles the layer, sets up its frost and shows it, empty, over Relay's client area.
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
        SetWindowRgn(layer, CreateRectRgn(0, 0, 0, 0), 1);
        LAYER.set(layer);
        OWNER.set(owner);
        match make_frost(layer) {
            Ok(frost) => FROST.with(|f| *f.borrow_mut() = Some(frost)),
            Err(e) => eprintln!("layer: no frost: {e}"),
        }
        place();
        ShowWindow(layer, SW_SHOWNOACTIVATE);
    }

    /// The compositor's visual tree on the layer, beneath its webview, and the one brush every frost shares.
    fn make_frost(layer: HWND) -> windows::core::Result<Frost> {
        let Surface { compositor, target, brush } = surface(layer)?;
        let root = compositor.CreateContainerVisual()?;
        target.SetRoot(&root)?;
        Ok(Frost { compositor, _target: target, root, brush, sprites: HashMap::new() })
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

    /// Whether the layer can show things (main thread).
    pub fn is_ready() -> bool {
        READY.load(Ordering::SeqCst) && !LAYER.get().is_null()
    }

    /// Whether something modal has the keyboard (main thread).
    pub fn is_modal() -> bool {
        MODAL.get()
    }

    /// Gives the layer the keyboard, if Relay has it.
    pub fn focus() {
        let (layer, owner) = (LAYER.get(), OWNER.get());
        // SAFETY: main thread; Relay's own windows.
        unsafe {
            if !layer.is_null() && GetForegroundWindow() == owner {
                SetForegroundWindow(layer);
            }
        }
    }

    /// Gives the keyboard back to Relay's window, if the layer has it.
    pub fn release() {
        let (layer, owner) = (LAYER.get(), OWNER.get());
        // SAFETY: main thread; Relay's own windows.
        unsafe {
            if !layer.is_null() && GetForegroundWindow() == layer {
                SetForegroundWindow(owner);
            }
        }
    }

    /// Relay's window moved or changed size: the layer follows, unless something modal holds it where it is.
    pub fn sync() {
        if !MODAL.get() {
            place();
        }
    }

    /// Tells the layer's page a menu was cancelled (its tab closed or went out of sight): it drops it at once.
    pub fn cancel_menu(request: u32) {
        if let Some(app) = APP.get() {
            let _ = app.emit_to(LABEL, "browser-menu-cancel", request);
        }
    }

    /// Takes everything off the layer (its page stopped answering).
    pub fn clear() {
        show(Vec::new(), false);
    }

    /// The boxes the layer's page shows, kept to sane ones inside Relay's window. (A box that animates can
    /// overshoot the window by a pixel or two: it's cut to the window rather than dropped.)
    fn valid(frames: Vec<Frame>, owner: HWND) -> Vec<Frame> {
        let mut area = RECT { left: 0, top: 0, right: 0, bottom: 0 };
        // SAFETY: main thread; Relay's own window.
        if unsafe { GetClientRect(owner, &mut area) } == 0 {
            return Vec::new();
        }
        let clamp = |v: f32| if v.is_finite() { v.clamp(0.0, 200.0) } else { 0.0 };
        frames
            .into_iter()
            .filter(|f| [f.x, f.y, f.width, f.height, f.radius].iter().all(|v| v.is_finite()) && f.radius >= 0.0)
            .filter_map(|mut f| {
                let (right, bottom) = ((f.x + f.width).min(area.right as f32), (f.y + f.height).min(area.bottom as f32));
                f.x = f.x.max(0.0);
                f.y = f.y.max(0.0);
                f.width = right - f.x;
                f.height = bottom - f.y;
                if f.width <= 0.0 || f.height <= 0.0 {
                    return None;
                }
                f.radius = f.radius.min(f.width / 2.0).min(f.height / 2.0);
                f.reach = f.reach.map(|s| Shadow { left: clamp(s.left), top: clamp(s.top), right: clamp(s.right), bottom: clamp(s.bottom) });
                f.motion = f.motion.filter(|m| m.valid());
                Some(f)
            })
            .take(MOST)
            .collect()
    }

    /// What the layer shows now: its region is the boxes and their shadows, the frost goes under the boxes,
    /// and while anything modal is up the layer is in front with the keyboard. When the modal thing goes, or
    /// everything does, the keyboard goes back to Relay's window if the layer had it.
    pub fn show(frames: Vec<Frame>, modal: bool) {
        let (layer, owner) = (LAYER.get(), OWNER.get());
        if layer.is_null() {
            return;
        }
        let frames = valid(frames, owner);
        let empty = frames.is_empty();
        let modal = modal && !empty;
        let was_modal = MODAL.replace(modal);
        let was_empty = EMPTY.replace(empty);
        if (was_empty && !empty) || (modal && !was_modal) {
            place();
        }
        draw_frost(&frames);
        cover(layer, &frames);
        // SAFETY: main thread; Relay's own windows.
        unsafe {
            let front = GetForegroundWindow();
            if modal && !was_modal {
                // Relay's window or the page is in front (it was just clicked), so it may hand that on. (The
                // webview takes the keyboard from the window by itself: moving it there as well made the tab's
                // page take it back a frame later, which closed the menu.)
                if front == owner || front == layer {
                    SetForegroundWindow(layer);
                }
            } else if !modal && (was_modal || empty) && front == layer {
                SetForegroundWindow(owner);
            }
        }
    }

    /// The frost under each box: the live blur, cut to its rounded box. A box's frost is kept while its box
    /// stays, so one thing changing never restarts another's entrance or exit.
    fn draw_frost(frames: &[Frame]) {
        FROST.with(|f| {
            let mut f = f.borrow_mut();
            let Some(frost) = f.as_mut() else { return };
            let drawn = (|| -> windows::core::Result<()> {
                let children = frost.root.Children()?;
                let shown: std::collections::HashSet<u32> = frames.iter().filter(|f| !f.clear).map(|f| f.id).collect();
                let gone: Vec<u32> = frost.sprites.keys().filter(|id| !shown.contains(id)).copied().collect();
                for id in gone {
                    if let Some((sprite, _, _)) = frost.sprites.remove(&id) {
                        children.Remove(&sprite)?;
                    }
                }
                for frame in frames.iter().filter(|f| !f.clear) {
                    if let Some((sprite, shape, last)) = frost.sprites.get_mut(&frame.id) {
                        if frame.motion.is_none() && last.same_box(frame) {
                            continue;
                        }
                        if frame.motion.is_none() {
                            // Moved or resized: it rests at the new box (whatever it was playing is over).
                            for property in ["Offset", "Scale", "Opacity"] {
                                sprite.StopAnimation(&property.into())?;
                            }
                            sprite.SetScale(Vector3 { X: 1.0, Y: 1.0, Z: 1.0 })?;
                            sprite.SetOpacity(1.0)?;
                        }
                        set_box(sprite, shape, frame)?;
                        if let Some(motion) = frame.motion {
                            animate(&frost.compositor, sprite, frame, motion)?;
                        }
                        *last = *frame;
                        continue;
                    }
                    let shape = frost.compositor.CreateRoundedRectangleGeometry()?;
                    let sprite = frost.compositor.CreateSpriteVisual()?;
                    sprite.SetBrush(&frost.brush)?;
                    sprite.SetClip(&frost.compositor.CreateGeometricClipWithGeometry(&shape)?)?;
                    set_box(&sprite, &shape, frame)?;
                    if let Some(motion) = frame.motion {
                        animate(&frost.compositor, &sprite, frame, motion)?;
                    }
                    children.InsertAtTop(&sprite)?;
                    frost.sprites.insert(frame.id, (sprite, shape, *frame));
                }
                Ok(())
            })();
            if let Err(e) = drawn {
                eprintln!("layer: couldn't draw the frost: {e}");
            }
        });
    }

    fn set_box(sprite: &SpriteVisual, shape: &CompositionRoundedRectangleGeometry, frame: &Frame) -> windows::core::Result<()> {
        let size = Vector2 { X: frame.width, Y: frame.height };
        shape.SetSize(size)?;
        shape.SetCornerRadius(Vector2 { X: frame.radius, Y: frame.radius })?;
        sprite.SetSize(size)?;
        sprite.SetOffset(Vector3 { X: frame.x, Y: frame.y, Z: 0.0 })
    }

    /// Plays a frost's entrance or exit in the compositor. The sprite is set to where it ends up first, so it stays
    /// there when the animation is over (an exit ends transparent, or past the edge); the animation then runs from the start.
    fn animate(compositor: &Compositor, sprite: &SpriteVisual, frame: &Frame, motion: Motion) -> windows::core::Result<()> {
        let rest = Vector3 { X: frame.x, Y: frame.y, Z: 0.0 };
        let moved = Vector3 { X: frame.x + motion.dx, Y: frame.y + motion.dy, Z: 0.0 };
        let (full, small) = (Vector3 { X: 1.0, Y: 1.0, Z: 1.0 }, Vector3 { X: motion.scale, Y: motion.scale, Z: 1.0 });
        let away = if motion.fade { 0.0 } else { 1.0 };
        let (from, to) = if motion.out { ((rest, full, 1.0), (moved, small, away)) } else { ((moved, small, away), (rest, full, 1.0)) };
        sprite.SetCenterPoint(Vector3 { X: motion.origin_x * frame.width, Y: motion.origin_y * frame.height, Z: 0.0 })?;
        sprite.SetOffset(to.0)?;
        sprite.SetScale(to.1)?;
        sprite.SetOpacity(to.2)?;
        // CSS `ease`, as the cards and menus use on their own side.
        let ease = compositor.CreateCubicBezierEasingFunction(Vector2 { X: 0.25, Y: 0.1 }, Vector2 { X: 0.25, Y: 1.0 })?;
        let duration = windows::Foundation::TimeSpan { Duration: i64::from(motion.ms) * 10_000 };
        let offset = compositor.CreateVector3KeyFrameAnimation()?;
        offset.InsertKeyFrame(0.0, from.0)?;
        offset.InsertKeyFrameWithEasingFunction(1.0, to.0, &ease)?;
        offset.SetDuration(duration)?;
        let scale = compositor.CreateVector3KeyFrameAnimation()?;
        scale.InsertKeyFrame(0.0, from.1)?;
        scale.InsertKeyFrameWithEasingFunction(1.0, to.1, &ease)?;
        scale.SetDuration(duration)?;
        let opacity = compositor.CreateScalarKeyFrameAnimation()?;
        opacity.InsertKeyFrame(0.0, from.2)?;
        opacity.InsertKeyFrameWithEasingFunction(1.0, to.2, &ease)?;
        opacity.SetDuration(duration)?;
        sprite.StartAnimation(&"Offset".into(), &offset.cast::<CompositionAnimation>()?)?;
        sprite.StartAnimation(&"Scale".into(), &scale.cast::<CompositionAnimation>()?)?;
        sprite.StartAnimation(&"Opacity".into(), &opacity.cast::<CompositionAnimation>()?)?;
        Ok(())
    }

    /// The layer's region: each box grown by its shadow's reach (a plain rectangle: the webview draws the shape
    /// and its edge), or without a shadow the rounded box itself.
    fn cover(layer: HWND, frames: &[Frame]) {
        // SAFETY: main thread; the layer is Relay's own window, and every region made here is handed on or freed.
        unsafe {
            let region = CreateRectRgn(0, 0, 0, 0);
            if region.is_null() {
                return;
            }
            for f in frames {
                let part = match f.reach {
                    Some(s) => CreateRectRgn(
                        (f.x - s.left).floor() as i32,
                        (f.y - s.top).floor() as i32,
                        (f.x + f.width + s.right).ceil() as i32,
                        (f.y + f.height + s.bottom).ceil() as i32,
                    ),
                    None => {
                        let diameter = (2.0 * f.radius).round() as i32;
                        CreateRoundRectRgn(
                            f.x.round() as i32,
                            f.y.round() as i32,
                            (f.x + f.width).round() as i32,
                            (f.y + f.height).round() as i32,
                            diameter,
                            diameter,
                        )
                    }
                };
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
}

#[cfg(not(windows))]
mod imp {
    pub fn set_ready() {}
}
