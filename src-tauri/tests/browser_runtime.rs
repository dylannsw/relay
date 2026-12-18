//! Opt-in local smoke test. No Relay account, normal browser profile or external page.
#![cfg(windows)]

use std::sync::mpsc::{channel, Receiver};
use std::time::{Duration, Instant};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    CreateCoreWebView2ControllerCompletedHandler, CreateCoreWebView2EnvironmentCompletedHandler, ExecuteScriptCompletedHandler,
    FaviconChangedEventHandler, GetFaviconCompletedHandler, NavigationCompletedEventHandler, TrySuspendCompletedHandler,
    WebResourceResponseReceivedEventHandler, WebResourceResponseViewGetContentCompletedHandler, take_pwstr,
};
use windows::core::{Interface, HSTRING, PWSTR};
#[path = "support/favicon_fixture.rs"]
mod favicon_fixture;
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

/// Exercise the actual WebView2 favicon API with a known, high-resolution source.
unsafe fn favicon_probe(w: &ICoreWebView2) -> windows::core::Result<()> {
    let site = favicon_fixture::Site::start();
    let core = w.cast::<ICoreWebView2_15>()?;
    let mut token = 0;
    let (tx, rx) = channel();
    core.add_FaviconChanged(&FaviconChangedEventHandler::create(Box::new(move |w, _| {
        let Some(w) = w else { return Ok(()) };
        let core = w.cast::<ICoreWebView2_15>()?;
        let tx = tx.clone();
        core.GetFavicon(COREWEBVIEW2_FAVICON_IMAGE_FORMAT_PNG, &GetFaviconCompletedHandler::create(Box::new(move |result, stream| {
            if let Some(s) = stream.filter(|_| result.is_ok()) {
                let mut bytes = vec![0u8; 65537];
                let mut n = 0;
                if s.Read(bytes.as_mut_ptr().cast(), bytes.len() as u32, Some(&mut n)).is_ok() {
                    if let Ok(img) = image::load_from_memory(&bytes[..n as usize]) {
                        let _ = tx.send((img.width(), img.height()));
                    }
                }
            }
            Ok(())
        })))
    })), &mut token)?;
    // Find out whether the existing browser network session exposes the original icon response.
    let w2 = w.cast::<ICoreWebView2_2>()?;
    let mut response_token = 0;
    let (original_tx, original_rx) = channel();
    w2.add_WebResourceResponseReceived(&WebResourceResponseReceivedEventHandler::create(Box::new(move |_, args| {
        let Some(args) = args else { return Ok(()) };
        let mut uri = PWSTR::null();
        args.Request()?.Uri(&mut uri)?;
        if !take_pwstr(uri).ends_with("/icon.png") { return Ok(()) }
        let tx = original_tx.clone();
        args.Response()?.GetContent(&WebResourceResponseViewGetContentCompletedHandler::create(Box::new(move |result, stream| {
            if let Some(s) = stream.filter(|_| result.is_ok()) {
                let mut bytes = vec![0u8; 65537];
                let mut n = 0;
                if s.Read(bytes.as_mut_ptr().cast(), bytes.len() as u32, Some(&mut n)).is_ok() {
                    if let Ok(img) = image::load_from_memory(&bytes[..n as usize]) {
                        let _ = tx.send((img.width(), img.height()));
                    }
                }
            }
            Ok(())
        })))
    })), &mut response_token)?;
    w.Navigate(&HSTRING::from(site.url.as_str()))?;
    let size = pump(rx);
    let original = pump(original_rx);
    assert_eq!(original, (64, 64));
    assert_eq!(site.hits(), 1);
    println!("WebView2 GetFavicon: {size:?}; original response: {original:?}");
    core.remove_FaviconChanged(token)?;
    w2.remove_WebResourceResponseReceived(response_token)?;
    Ok(())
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
            if i == 0 { favicon_probe(&w)?; }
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
