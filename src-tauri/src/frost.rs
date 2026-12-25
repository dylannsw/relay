//! The frost: the compositor's own live blur of what's behind a window (a host backdrop brush,
//! Windows.UI.Composition), drawn beneath the window's webview, which tints it wherever it's see-through.
//!
//! Two windows use it: Relay's own (here: the whole window, when Settings > Appearance has it on) and the layer
//! above a browser tab (menu_layer.rs: a piece per menu or card). Windows' ready-made materials (Acrylic, Mica)
//! aren't used for Relay's window: they go flat while a window isn't the active one, and the layer takes over as
//! that whenever a page's menu opens.

use crate::error::Result;

/// Turns Relay's window frost on or off, `blur` steps softer than Windows draws it (0 to 4). It can't be made any
/// sharper: what's behind a window reaches it already blurred. False when it was asked for and this Windows can't draw it (it needs
/// Windows 11): Relay's background then stays solid.
#[tauri::command]
pub async fn set_window_frost(app: tauri::AppHandle, on: bool, blur: u8) -> Result<bool> {
    #[cfg(windows)]
    {
        use crate::error::msg;
        let (done, wait) = tokio::sync::oneshot::channel();
        let handle = app.clone();
        app.run_on_main_thread(move || {
            let _ = done.send(imp::set_window(&handle, on, blur));
        })
        .map_err(|e| msg(e.to_string()))?;
        wait.await.map_err(|e| msg(e.to_string()))
    }
    #[cfg(not(windows))]
    {
        let _ = (app, on, blur);
        Ok(false)
    }
}

/// The frost is there before the interface first draws, so a frosted background never starts as a plain hole
/// onto the desktop. The interface, which has the setting, turns it off if it's not wanted (src/frost.ts).
pub fn start(app: &tauri::AppHandle) {
    #[cfg(windows)]
    imp::set_window(app, true, 0);
    #[cfg(not(windows))]
    let _ = app;
}

#[cfg(windows)]
pub use imp::{surface, Surface};

#[cfg(windows)]
mod imp {
    use std::cell::RefCell;
    use std::ffi::c_void;

    use tauri::{AppHandle, Manager};
    use windows::core::{h, implement, IInspectable, Interface, GUID, HSTRING, PCWSTR};
    use windows::Foundation::{IPropertyValue, PropertyValue};
    use windows::Graphics::Effects::{IGraphicsEffect, IGraphicsEffectSource, IGraphicsEffectSource_Impl, IGraphicsEffect_Impl};
    use windows::System::{DispatcherQueue, DispatcherQueueController};
    use windows::Win32::Foundation::{E_INVALIDARG, E_NOTIMPL};
    use windows::Win32::System::WinRT::Composition::ICompositorDesktopInterop;
    use windows::Win32::System::WinRT::Graphics::Direct2D::{
        IGraphicsEffectD2D1Interop, IGraphicsEffectD2D1Interop_Impl, GRAPHICS_EFFECT_PROPERTY_MAPPING,
    };
    use windows::Win32::System::WinRT::{CreateDispatcherQueueController, DispatcherQueueOptions, DQTAT_COM_NONE, DQTYPE_THREAD_CURRENT};
    use windows::UI::Composition::Desktop::DesktopWindowTarget;
    use windows::UI::Composition::{CompositionBrush, CompositionEffectSourceParameter, Compositor, SpriteVisual};
    use windows_numerics::Vector2;
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_USE_HOSTBACKDROPBRUSH};

    /// What draws frost on a window: its compositor, the target its visuals hang from and the blur itself.
    pub struct Surface {
        pub compositor: Compositor,
        /// Kept for as long as the frost is drawn: dropping it takes the visuals off the window.
        pub target: DesktopWindowTarget,
        pub brush: CompositionBrush,
    }

    thread_local! {
        /// The main thread's compositor, shared by every window's frost, and the dispatcher queue it needs, if
        /// Relay made that. Both stay for the app's life.
        static COMPOSITOR: RefCell<Option<(Compositor, Option<DispatcherQueueController>)>> = const { RefCell::new(None) };
        /// Relay's window's frost, once made. Turned off, it's hidden rather than dropped.
        static WINDOW: RefCell<Option<Whole>> = const { RefCell::new(None) };
    }

    struct Whole {
        surface: Surface,
        sprite: SpriteVisual,
        /// How much softer than Windows' own blur it's drawn (a standard deviation in physical pixels).
        softened: f32,
    }

    /// The steps of extra blur, in CSS pixels. The first leaves Windows' blur as it is, and costs nothing.
    const SOFTEN: [f32; 5] = [0.0, 24.0, 48.0, 80.0, 120.0];
    /// The most Direct2D's blur takes, in physical pixels.
    const MOST: f32 = 250.0;

    /// Direct2D's Gaussian blur, described for the compositor (which has no blur of its own to ask for).
    #[implement(IGraphicsEffect, IGraphicsEffectSource, IGraphicsEffectD2D1Interop)]
    struct Blur {
        deviation: f32,
        source: IGraphicsEffectSource,
    }

    impl IGraphicsEffectSource_Impl for Blur_Impl {}

    impl IGraphicsEffect_Impl for Blur_Impl {
        fn Name(&self) -> windows::core::Result<HSTRING> {
            Ok(h!("Blur").clone())
        }
        fn SetName(&self, _: &HSTRING) -> windows::core::Result<()> {
            Ok(())
        }
    }

    impl IGraphicsEffectD2D1Interop_Impl for Blur_Impl {
        fn GetEffectId(&self) -> windows::core::Result<GUID> {
            // CLSID_D2D1GaussianBlur
            Ok(GUID::from_u128(0x1feb6d69_2fe6_4ac9_8c58_1d7f93e7a6a5))
        }
        fn GetNamedPropertyMapping(&self, _: &PCWSTR, _: *mut u32, _: *mut GRAPHICS_EFFECT_PROPERTY_MAPPING) -> windows::core::Result<()> {
            // Only for properties that are animated: none are.
            Err(E_NOTIMPL.into())
        }
        fn GetPropertyCount(&self) -> windows::core::Result<u32> {
            Ok(3)
        }
        fn GetProperty(&self, index: u32) -> windows::core::Result<IPropertyValue> {
            let value: IInspectable = match index {
                0 => PropertyValue::CreateSingle(self.deviation)?,
                // D2D1_DIRECTIONALBLUR_OPTIMIZATION_BALANCED
                1 => PropertyValue::CreateUInt32(1)?,
                // D2D1_BORDER_MODE_HARD: the window's edges don't fade out.
                2 => PropertyValue::CreateUInt32(1)?,
                _ => return Err(E_INVALIDARG.into()),
            };
            value.cast()
        }
        fn GetSource(&self, index: u32) -> windows::core::Result<IGraphicsEffectSource> {
            if index == 0 { Ok(self.source.clone()) } else { Err(E_INVALIDARG.into()) }
        }
        fn GetSourceCount(&self) -> windows::core::Result<u32> {
            Ok(1)
        }
    }

    /// The window's blur, softened by a further one of `deviation` pixels.
    fn softened(surface: &Surface, deviation: f32) -> windows::core::Result<CompositionBrush> {
        if deviation <= 0.0 {
            return Ok(surface.brush.clone());
        }
        let source: IGraphicsEffectSource = CompositionEffectSourceParameter::Create(h!("behind"))?.cast()?;
        let effect: IGraphicsEffect = Blur { deviation, source }.into();
        let brush = surface.compositor.CreateEffectFactory(&effect)?.CreateBrush()?;
        brush.SetSourceParameter(h!("behind"), &surface.brush)?;
        brush.cast()
    }

    fn compositor() -> windows::core::Result<Compositor> {
        COMPOSITOR.with(|c| {
            let mut c = c.borrow_mut();
            if let Some((compositor, _)) = c.as_ref() {
                return Ok(compositor.clone());
            }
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
            *c = Some((compositor.clone(), queue));
            Ok(compositor)
        })
    }

    /// Readies a window for frost: its visuals draw beneath its webview (a target that isn't topmost draws under
    /// the window's child windows). Main thread; `window` is one of Relay's own, alive.
    pub fn surface(window: HWND) -> windows::core::Result<Surface> {
        let on: u32 = 1;
        // Lets the window's own visuals draw the blur of what's behind it. Refused before Windows 11.
        // SAFETY: a live window, and a value of the size given.
        let set = unsafe { DwmSetWindowAttribute(window, DWMWA_USE_HOSTBACKDROPBRUSH as u32, &on as *const u32 as *const c_void, 4) };
        windows::core::HRESULT(set).ok()?;
        let compositor = compositor()?;
        let interop: ICompositorDesktopInterop = compositor.cast()?;
        // SAFETY: a live window of this thread.
        let target = unsafe { interop.CreateDesktopWindowTarget(windows::Win32::Foundation::HWND(window), false)? };
        let brush: CompositionBrush = compositor.CreateHostBackdropBrush()?.cast()?;
        Ok(Surface { compositor, target, brush })
    }

    /// Shows or hides the frost behind all of Relay's window (main thread). False if it should show and can't.
    pub fn set_window(app: &AppHandle, on: bool, blur: u8) -> bool {
        WINDOW.with(|w| {
            let mut w = w.borrow_mut();
            if w.is_none() && !on {
                return true;
            }
            let shown = (|| -> Result<(), String> {
                let main = app.get_webview_window("main").ok_or("Relay's window isn't open")?;
                if w.is_none() {
                    let hwnd = main.hwnd().map_err(|e| e.to_string())?.0 as HWND;
                    *w = Some(whole(hwnd).map_err(|e| e.to_string())?);
                }
                let Some(whole) = w.as_mut() else { return Ok(()) };
                if on {
                    let scale = main.scale_factor().map_err(|e| e.to_string())? as f32;
                    // (A failure here leaves the blur as it was, which is still a frost.)
                    if let Err(e) = whole.soften(SOFTEN[usize::from(blur).min(SOFTEN.len() - 1)] * scale) {
                        eprintln!("frost: couldn't soften it: {e}");
                    }
                }
                whole.sprite.SetIsVisible(on).map_err(|e| e.to_string())
            })();
            if let Err(e) = &shown {
                eprintln!("frost: couldn't change it: {e}");
            }
            shown.is_ok()
        })
    }

    /// A frost as big as its window, whatever size that becomes.
    fn whole(window: HWND) -> windows::core::Result<Whole> {
        let surface = surface(window)?;
        let sprite = surface.compositor.CreateSpriteVisual()?;
        sprite.SetRelativeSizeAdjustment(Vector2 { X: 1.0, Y: 1.0 })?;
        sprite.SetBrush(&surface.brush)?;
        surface.target.SetRoot(&sprite)?;
        Ok(Whole { surface, sprite, softened: 0.0 })
    }

    impl Whole {
        fn soften(&mut self, deviation: f32) -> windows::core::Result<()> {
            let deviation = deviation.min(MOST);
            if self.softened != deviation {
                self.sprite.SetBrush(&softened(&self.surface, deviation)?)?;
                self.softened = deviation;
            }
            Ok(())
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use windows_sys::Win32::Foundation::RECT;
        use windows_sys::Win32::Graphics::Gdi::{
            BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, CreateSolidBrush, DeleteDC, DeleteObject, FillRect, GetDC, GetPixel,
            ReleaseDC, SelectObject, SRCCOPY,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, DispatchMessageW, PeekMessageW, ShowWindow, MSG, PM_REMOVE, SW_SHOWNOACTIVATE,
            WS_EX_NOACTIVATE, WS_EX_NOREDIRECTIONBITMAP, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
        };

        const W: i32 = 1000;
        const H: i32 = 60;

        unsafe fn popup(ex: u32) -> HWND {
            let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
            let ex = ex | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST;
            let window = CreateWindowExW(ex, class.as_ptr(), std::ptr::null(), WS_POPUP, 40, 40, W, H, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null());
            assert!(!window.is_null());
            ShowWindow(window, SW_SHOWNOACTIVATE);
            window
        }

        fn settle(ms: u64) {
            let until = std::time::Instant::now() + std::time::Duration::from_millis(ms);
            while std::time::Instant::now() < until {
                // SAFETY: this thread's own messages.
                unsafe {
                    let mut m: MSG = std::mem::zeroed();
                    while PeekMessageW(&mut m, std::ptr::null_mut(), 0, 0, PM_REMOVE) != 0 {
                        DispatchMessageW(&m);
                    }
                }
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
        }

        /// How many pixels a hard black to white edge behind the window takes to go from dark to light on screen.
        unsafe fn edge() -> usize {
            let screen = GetDC(std::ptr::null_mut());
            // (Copied off the screen first: each read of the screen itself waits for a frame.)
            let (copy, bitmap) = (CreateCompatibleDC(screen), CreateCompatibleBitmap(screen, W, 1));
            let before = SelectObject(copy, bitmap);
            BitBlt(copy, 0, 0, W, 1, screen, 40, 40 + H / 2, SRCCOPY);
            let row: Vec<u32> = (0..W).map(|x| GetPixel(copy, x, 0) & 0xFF).collect();
            SelectObject(copy, before);
            DeleteObject(bitmap);
            DeleteDC(copy);
            ReleaseDC(std::ptr::null_mut(), screen);
            let (low, high) = (row[5], row[W as usize - 6]);
            println!("edge from {low} to {high}");
            assert!(high > low + 60, "the frost shows what's behind it");
            let span = high - low;
            row.iter().filter(|v| **v > low + span / 10 && **v < high - span / 10).count()
        }

        /// Shows two small windows in the screen's corner for about two seconds (without taking the keyboard).
        #[test]
        #[ignore = "draws on the screen"]
        fn each_step_is_softer() {
            // SAFETY: this thread's own windows.
            unsafe {
                let behind = popup(0);
                settle(100);
                let dc = GetDC(behind);
                for (color, left, right) in [(0x00_0000, 0, W / 2), (0xFF_FFFF, W / 2, W)] {
                    let brush = CreateSolidBrush(color);
                    FillRect(dc, &RECT { left, top: 0, right, bottom: H }, brush);
                    DeleteObject(brush);
                }
                ReleaseDC(behind, dc);
                let front = popup(WS_EX_NOREDIRECTIONBITMAP);
                let mut frost = whole(front).unwrap();
                let mut widths = Vec::new();
                for step in SOFTEN {
                    frost.soften(step).unwrap();
                    settle(250);
                    widths.push(edge());
                }
                println!("edge widths by step: {widths:?}");
                drop(frost);
                DestroyWindow(front);
                DestroyWindow(behind);
                assert!(widths.windows(2).all(|w| w[1] > w[0]), "each step is softer than the last");
            }
        }
    }
}
