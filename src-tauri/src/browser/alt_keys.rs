//! Relay's Alt shortcuts (split view's, or any rebound to Alt) while a page has the keyboard. Marking a key handled
//! in `AcceleratorKeyPressed` stops the key press but not the character Windows makes of it, and with Alt held that
//! character is a site's own access key: Alt+Shift+X split the view and also sent Wikipedia to a random article.
//! So Windows is asked for those keys while a page has the keyboard: the press comes to the tab's window
//! (`WM_HOTKEY`, in `host_proc`) and the page never hears of it. They're given back as soon as the page loses the
//! keyboard, so they're never taken from another app. Main thread only.
use std::cell::RefCell;

use tauri::AppHandle;
use windows_sys::Win32::Foundation::HWND;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_NOREPEAT, MOD_SHIFT};
use windows_sys::Win32::UI::WindowsAndMessaging::{GetAncestor, GetForegroundWindow, GA_ROOT};

use super::imp;

struct Held {
    app: AppHandle,
    tab: u32,
    generation: u32,
    host: HWND,
    /// Each key's action; its place here is its id with Windows.
    actions: Vec<&'static str>,
}

impl Drop for Held {
    fn drop(&mut self) {
        for id in 0..self.actions.len() {
            // SAFETY: main thread, which asked for them. (One that Windows refused just fails.)
            unsafe { UnregisterHotKey(self.host, id as i32) };
        }
    }
}

thread_local! {
    static HELD: RefCell<Option<Held>> = const { RefCell::new(None) };
}

/// Tab `tab`'s page, in window `host`, has the keyboard.
pub(super) fn hold(app: &AppHandle, tab: u32, generation: u32, host: HWND) {
    // The last page's go first: two windows can't have the same key.
    HELD.take();
    let mut actions = Vec::new();
    for (action, shift, key) in imp::alt_shortcuts() {
        let mods = MOD_ALT | MOD_NOREPEAT | if shift { MOD_SHIFT } else { 0 };
        // SAFETY: main thread; the tab's own window. If another app has the key, `AcceleratorKeyPressed` still gets it.
        unsafe { RegisterHotKey(host, actions.len() as i32, mods, key) };
        actions.push(action);
    }
    HELD.set(Some(Held { app: app.clone(), tab, generation, host, actions }));
}

/// Tab `tab`'s page lost the keyboard. (Another may have it already, and keeps its keys.)
pub(super) fn release(tab: u32) {
    let held = HELD.with_borrow_mut(|h| h.take_if(|h| h.tab == tab));
    drop(held);
}

/// The window of a tab is going.
pub(super) fn window_gone(host: HWND) {
    let held = HELD.with_borrow_mut(|h| h.take_if(|h| h.host == host));
    drop(held);
}

/// The shortcuts changed in Settings.
pub(super) fn rebind() {
    if let Some((app, tab, generation, host)) = HELD.with_borrow(|h| h.as_ref().map(|h| (h.app.clone(), h.tab, h.generation, h.host))) {
        hold(&app, tab, generation, host);
    }
}

/// Windows sent one of them to `host`.
pub(super) fn pressed(host: HWND, id: usize) {
    let found = HELD.with_borrow(|h| {
        let h = h.as_ref().filter(|h| h.host == host)?;
        Some((h.app.clone(), h.tab, h.generation, *h.actions.get(id)?))
    });
    let Some((app, tab, generation, action)) = found else { return };
    // SAFETY: reads which window is in front.
    if unsafe { GetForegroundWindow() != GetAncestor(host, GA_ROOT) } {
        return release(tab);
    }
    if imp::foreground(tab, generation, false) {
        imp::run_shortcut(&app, tab, action);
    }
}
