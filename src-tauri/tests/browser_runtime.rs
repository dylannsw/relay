//! Opt-in local smoke test. No Relay account, normal browser profile or external page.
#![cfg(windows)]

use std::sync::mpsc::{channel, Receiver};
use std::time::{Duration, Instant};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    CreateCoreWebView2ControllerCompletedHandler, CreateCoreWebView2EnvironmentCompletedHandler, ExecuteScriptCompletedHandler,
    NavigationCompletedEventHandler, TrySuspendCompletedHandler,
};
use windows::core::{Interface, HSTRING};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
use windows_sys::Win32::UI::WindowsAndMessaging::*;

fn pump<T>(rx: Receiver<T>) -> T {
    let start = Instant::now();
    loop {
        if let Ok(result) = rx.try_recv() {
            return result;
        }
        assert!(start.elapsed() < Duration::from_secs(20), "WebView2 callback timed out");
        unsafe {
            let mut msg = std::mem::zeroed();
            if PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, PM_REMOVE) != 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            } else {
                std::thread::sleep(Duration::from_millis(1));
            }
        }
    }
}

#[test]
#[ignore = "requires a Windows desktop and Evergreen runtime"]
fn isolated_webview_controllers() -> windows::core::Result<()> {
    let profile = tempfile::tempdir().unwrap();
    let count: usize = std::env::var("RELAY_SMOKE_TABS").ok().and_then(|v| v.parse().ok()).unwrap_or(2).clamp(1, 10);
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let start = Instant::now();
        let (tx, rx) = channel();
        let handler = CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |status, env| {
            tx.send(status.map(|_| env)).unwrap();
            Ok(())
        }));
        CreateCoreWebView2EnvironmentWithOptions(None, &HSTRING::from(profile.path().as_os_str()), None, &handler)?;
        let env = pump(rx)?.expect("WebView2 environment");
        let mut tabs = Vec::new();
        for i in 0..count {
            let class = windows::core::w!("STATIC");
            let host = CreateWindowExW(
                0,
                class.as_ptr(),
                class.as_ptr(),
                WS_POPUP,
                0,
                0,
                800,
                600,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            );
            assert!(!host.is_null(), "hidden window");
            let (tx, rx) = channel();
            env.CreateCoreWebView2Controller(
                HWND(host.cast()),
                &CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |status, c| {
                    tx.send(status.map(|_| c)).unwrap();
                    Ok(())
                })),
            )?;
            let c = pump(rx)?.expect("WebView2 controller");
            let w = c.CoreWebView2()?;
            let settings = w.Settings()?;
            settings.SetAreHostObjectsAllowed(false)?;
            settings.SetIsWebMessageEnabled(false)?;
            w.cast::<ICoreWebView2_18>()?;
            let (tx, rx) = channel();
            let mut token = 0;
            w.add_NavigationCompleted(
                &NavigationCompletedEventHandler::create(Box::new(move |_, _| {
                    let _ = tx.send(());
                    Ok(())
                })),
                &mut token,
            )?;
            w.NavigateToString(&HSTRING::from(format!("<title>Tab {i}</title><input value='draft'>")))?;
            pump(rx);
            w.remove_NavigationCompleted(token)?;
            let (tx, rx) = channel();
            w.ExecuteScript(
                windows::core::w!("typeof window.__TAURI_INTERNALS__ === 'undefined' && document.querySelector('input').value === 'draft'"),
                &ExecuteScriptCompletedHandler::create(Box::new(move |status, value| {
                    tx.send(status.map(|_| value)).unwrap();
                    Ok(())
                })),
            )?;
            assert_eq!(pump(rx)?, "true");
            c.SetIsVisible(false)?;
            let (tx, rx) = channel();
            let core = w.cast::<ICoreWebView2_3>()?;
            core.TrySuspend(&TrySuspendCompletedHandler::create(Box::new(move |status, success| {
                tx.send(status.map(|_| success)).unwrap();
                Ok(())
            })))?;
            assert!(pump(rx)?);
            tabs.push((c, host, core));
            println!("{} local controllers loaded and suspended in {:?}", i + 1, start.elapsed());
        }
        for (c, host, core) in tabs {
            core.Resume()?;
            c.Close()?;
            DestroyWindow(host);
        }
        drop(env);
        drop(handler);
        CoUninitialize();
    }
    Ok(())
}
