//! Opt-in local smoke test: what a tab plays reaches Windows' media session, also out of sight, and a track
//! button pressed there reaches the page. The media card's Next and Previous rest on it (browser/media.rs).
#![cfg(windows)]

use std::sync::mpsc::{channel, Receiver};
use std::time::{Duration, Instant};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::*;
use windows::core::HSTRING;
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession as Session, GlobalSystemMediaTransportControlsSessionManager as Manager,
};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
use windows_sys::Win32::UI::WindowsAndMessaging::*;

const LIMIT: Duration = Duration::from_secs(20);

fn turn() {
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
fn pump<T>(rx: Receiver<T>) -> T {
    let start = Instant::now();
    loop {
        if let Ok(r) = rx.try_recv() {
            return r;
        }
        assert!(start.elapsed() < LIMIT, "WebView2 callback timed out");
        turn();
    }
}
/// Asks again until there's an answer.
fn until<T>(what: &str, mut ask: impl FnMut() -> Option<T>) -> T {
    let start = Instant::now();
    loop {
        if let Some(answer) = ask() {
            return answer;
        }
        assert!(start.elapsed() < LIMIT, "timed out: {what}");
        let pause = Instant::now();
        while pause.elapsed() < Duration::from_millis(100) {
            turn();
        }
    }
}
/// Windows' media calls are waited for on a thread of their own: this one has the page's messages to handle.
fn aside<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> T {
    let (tx, rx) = channel();
    std::thread::spawn(move || tx.send(work()));
    pump(rx)
}
fn session(title: &'static str) -> Option<Session> {
    aside(move || {
        let sessions = Manager::RequestAsync().ok()?.join().ok()?.GetSessions().ok()?;
        sessions.into_iter().find(|s| {
            s.TryGetMediaPropertiesAsync().and_then(|p| p.join()).and_then(|p| p.Title()).is_ok_and(|t| t == title)
        })
    })
}
fn evaluate(w: &ICoreWebView2, js: &str) -> String {
    let (tx, rx) = channel();
    let params = serde_json::json!({ "expression": js, "returnByValue": true, "userGesture": true, "awaitPromise": true });
    unsafe {
        w.CallDevToolsProtocolMethod(
            &HSTRING::from("Runtime.evaluate"),
            &HSTRING::from(params.to_string()),
            &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |_, answer| {
                let _ = tx.send(answer);
                Ok(())
            })),
        )
        .unwrap();
    }
    let answer: serde_json::Value = serde_json::from_str(&pump(rx)).unwrap();
    answer["result"]["value"].as_str().unwrap_or_default().to_owned()
}

/// Forty seconds of a very quiet tone, and a handler for the next track.
const PAGE: &str = r#"<title>Relay smoke test</title><body><script>
const rate = 8000, n = rate * 40, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
const s = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
s(0,'RIFF'); v.setUint32(4, 36 + n*2, true); s(8,'WAVEfmt '); v.setUint32(16,16,true); v.setUint16(20,1,true); v.setUint16(22,1,true);
v.setUint32(24,rate,true); v.setUint32(28,rate*2,true); v.setUint16(32,2,true); v.setUint16(34,16,true); s(36,'data'); v.setUint32(40,n*2,true);
for (let i = 0; i < n; i++) v.setInt16(44 + i*2, Math.sin(i / 6) * 60, true);
const a = document.createElement('audio'); a.src = URL.createObjectURL(new Blob([buf], {type:'audio/wav'})); document.body.append(a);
navigator.mediaSession.metadata = new MediaMetadata({title: 'Relay smoke test', artist: 'Relay'});
navigator.mediaSession.setActionHandler('nexttrack', () => { document.title = 'skipped'; });
</script>"#;

#[test]
#[ignore = "requires a Windows desktop, sound and Evergreen runtime"]
fn a_tabs_media_reaches_windows_and_its_buttons_the_page() {
    const TITLE: &str = "Relay smoke test";
    let profile = tempfile::tempdir().unwrap();
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().unwrap();
        let (tx, rx) = channel();
        CreateCoreWebView2EnvironmentWithOptions(
            None,
            &HSTRING::from(profile.path().as_os_str()),
            None,
            &CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |s, e| {
                let _ = tx.send(s.map(|_| e));
                Ok(())
            })),
        )
        .unwrap();
        let env = pump(rx).unwrap().unwrap();
        let class = windows::core::w!("STATIC");
        let (none, instance) = (std::ptr::null_mut(), std::ptr::null_mut());
        let host = CreateWindowExW(0, class.as_ptr(), class.as_ptr(), WS_POPUP, 0, 0, 800, 600, none, none, instance, std::ptr::null());
        let (tx, rx) = channel();
        env.CreateCoreWebView2Controller(
            HWND(host.cast()),
            &CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |s, c| {
                let _ = tx.send(s.map(|_| c));
                Ok(())
            })),
        )
        .unwrap();
        let controller = pump(rx).unwrap().unwrap();
        let page = controller.CoreWebView2().unwrap();
        let (tx, rx) = channel();
        let mut token = 0;
        page.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |_, _| {
                let _ = tx.send(());
                Ok(())
            })),
            &mut token,
        )
        .unwrap();
        page.NavigateToString(&HSTRING::from(PAGE)).unwrap();
        pump(rx);

        // (A page that has never been on screen doesn't start playing.)
        controller.SetIsVisible(true).unwrap();
        assert_eq!(evaluate(&page, "document.querySelector('audio').play().then(() => 'playing', String)"), "playing");
        until("a session for the page", || session(TITLE));
        controller.SetIsVisible(false).unwrap();
        let hidden = until("a session out of sight", || session(TITLE));
        let controls = hidden.GetPlaybackInfo().unwrap().Controls().unwrap();
        assert!(controls.IsNextEnabled().unwrap(), "the page handles the next track");
        assert!(!controls.IsPreviousEnabled().unwrap(), "the page doesn't handle the previous one");
        assert!(aside(move || hidden.TrySkipNextAsync().unwrap().join().unwrap()));
        until("the page's next track", || (evaluate(&page, "document.title") == "skipped").then_some(()));

        controller.Close().unwrap();
        DestroyWindow(host);
    }
}
