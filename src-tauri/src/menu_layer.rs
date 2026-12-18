//! Where a browser tab's right-click menu shows: a window of its own above the page, as browsers show
//! theirs, so the page under the menu stays live (a video keeps playing) and the menu's frost is a blur
//! of what's on screen now.
//!
//! The menu layer (`LABEL`) is a transparent webview of Relay's own interface (menu.html), owned by
//! Relay's window (always above it, hidden while it's minimized) and laid over its client area.
//! - Idle, its window region is empty: nothing of it shows and every click goes to what's beneath.
//! - With a menu open, its region is the menus and their shadows, and it's in front with the keyboard.
//!   Everywhere else the page and Relay take clicks themselves, as beside a browser's own menu: a
//!   right-click on the page asks for the page's menu there, from the real click at the real pointer, and
//!   any click away from the layer makes it lose the keyboard, which closes the menu. A click on a menu's
//!   shadow closes it and is passed on to the window beneath (`repost`), as Chrome passes on a click
//!   outside its menus on Windows.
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
}

/// A rectangle the layer covers while a menu shows (a menu's box and its shadow), in physical pixels of
/// Relay's client area.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Area {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

/// The layer's page is listening for menus.
#[tauri::command]
pub async fn browser_menu_layer_ready() -> Result<()> {
    imp::set_ready();
    Ok(())
}

#[cfg(windows)]
pub use imp::{dismiss, ensure, frost, is_ready, repost, reveal, sync};

#[cfg(windows)]
mod imp {
    use std::cell::{Cell, RefCell};
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicBool, Ordering};

    use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
    use windows::core::Interface;
    use windows::System::{DispatcherQueue, DispatcherQueueController};
    use windows::UI::Composition::Desktop::DesktopWindowTarget;
    use windows::UI::Composition::{CompositionBrush, Compositor, ContainerVisual};
    use windows::Win32::System::WinRT::Composition::ICompositorDesktopInterop;
    use windows::Win32::System::WinRT::{CreateDispatcherQueueController, DispatcherQueueOptions, DQTAT_COM_NONE, DQTYPE_THREAD_CURRENT};
    use windows_numerics::{Vector2, Vector3};
    use windows_sys::Win32::Foundation::{HWND, POINT, RECT};
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_TRANSITIONS_FORCEDISABLED, DWMWA_USE_HOSTBACKDROPBRUSH, DWMWA_WINDOW_CORNER_PREFERENCE,
        DWMWCP_DONOTROUND,
    };
    use windows_sys::Win32::Graphics::Gdi::{ClientToScreen, CombineRgn, CreateRectRgn, DeleteObject, MapWindowPoints, SetWindowRgn, RGN_OR};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        ChildWindowFromPointEx, GetClientRect, GetForegroundWindow, GetWindowLongPtrW, PostMessageW, SetForegroundWindow,
        CWP_SKIPDISABLED, CWP_SKIPINVISIBLE,
        WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MBUTTONDOWN, WM_MBUTTONUP, WM_MOUSEMOVE, WM_RBUTTONDOWN, WM_RBUTTONUP, SetWindowLongPtrW, SetWindowPos, ShowWindow, GWL_EXSTYLE,
        GWL_STYLE, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SW_SHOWNOACTIVATE, WS_CAPTION, WS_EX_TOOLWINDOW,
        WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU, WS_THICKFRAME,
    };

    use super::{Area, Frame, LABEL};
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

    /// The button held, in a mouse message's wParam (MK_LBUTTON, MK_MBUTTON, MK_RBUTTON).
    const MK_LBUTTON: u32 = 0x1;
    const MK_MBUTTON: u32 = 0x10;
    const MK_RBUTTON: u32 = 0x2;

    /// The layer's window region: the rectangles given, joined.
    fn cover(layer: HWND, area: &[Area]) {
        // SAFETY: main thread; Relay's own window. The parts are combined into the first region, which the
        // window then owns; the parts are deleted.
        unsafe {
            let region = CreateRectRgn(0, 0, 0, 0);
            for a in area {
                let part = CreateRectRgn(a.x, a.y, a.x + a.width, a.y + a.height);
                CombineRgn(region, region, part, RGN_OR);
                DeleteObject(part);
            }
            SetWindowRgn(layer, region, 1);
        }
    }

    /// The menu has drawn in the layer: the frost goes under its boxes, the layer covers `area` (the menus
    /// and their shadows) and comes to the front, and takes the keyboard. (The webview takes it from the
    /// window by itself: moving it there as well made the tab's page take it back a frame later, which
    /// closed the menu.)
    pub fn reveal(frames: Vec<Frame>, area: Vec<Area>) {
        let (layer, owner) = (LAYER.get(), OWNER.get());
        if layer.is_null() {
            return;
        }
        place();
        draw_frost(&frames);
        cover(layer, &area);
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

    /// The menus' boxes changed (a submenu opened or closed): the frost and the area covered follow.
    pub fn frost(frames: Vec<Frame>, area: Vec<Area>) {
        if OPEN.get() {
            cover(LAYER.get(), &area);
            draw_frost(&frames);
        }
    }

    /// Passes a click in the layer outside its menus on to the window of Relay's beneath it at `x`, `y`
    /// (physical pixels of Relay's client area), as Chrome does on Windows: the button pressed and let go
    /// (`button` as in a DOM event: 0 left, 1 middle, 2 right; the layer took the whole click). The window
    /// is found among Relay's window's own (a page, Relay's interface), so the click goes nowhere else
    /// whatever is on screen.
    pub fn repost(x: i32, y: i32, button: u8) {
        let owner = OWNER.get();
        let (down, up, held) = match button {
            0 => (WM_LBUTTONDOWN, WM_LBUTTONUP, MK_LBUTTON),
            1 => (WM_MBUTTONDOWN, WM_MBUTTONUP, MK_MBUTTON),
            2 => (WM_RBUTTONDOWN, WM_RBUTTONUP, MK_RBUTTON),
            _ => return,
        };
        if owner.is_null() {
            return;
        }
        // SAFETY: main thread; walks down from Relay's window to the deepest shown window of its at the
        // point, and posts only to that.
        unsafe {
            let (mut under, mut at) = (owner, POINT { x, y });
            loop {
                let next = ChildWindowFromPointEx(under, at, CWP_SKIPINVISIBLE | CWP_SKIPDISABLED);
                if next.is_null() || next == under {
                    break;
                }
                MapWindowPoints(under, next, &mut at, 1);
                under = next;
            }
            let point = (((at.y as u32 & 0xFFFF) << 16) | (at.x as u32 & 0xFFFF)) as isize;
            PostMessageW(under, WM_MOUSEMOVE, 0, point);
            PostMessageW(under, down, held as usize, point);
            PostMessageW(under, up, 0, point);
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
            SetWindowRgn(layer, CreateRectRgn(0, 0, 0, 0), 1);
            if GetForegroundWindow() == layer {
                SetForegroundWindow(owner);
            }
        }
        draw_frost(&[]);
        true
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn set_ready() {}
}
