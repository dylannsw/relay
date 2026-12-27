//! Settings > Browser: every YouTube video opens in theater mode. YouTube keeps its view choice in a session
//! cookie, `wide`, which its server reads from the page's request, so Relay sets that and no script runs in the
//! page. It's set as the setting changes, because a reload can send its request before a cookie set as it starts
//! is saved, and again as a tab starts loading YouTube, for a tab opened later or a cookie since changed.
//!
//! Leaving theater mode on the page rewrites the cookie: that lasts while videos open within the page, until
//! YouTube next loads in full.

use std::sync::atomic::{AtomicBool, Ordering};

use webview2_com::Microsoft::Web::WebView2::Win32::*;
use windows::core::{w, Interface};

/// The setting, as the interface last sent it.
static THEATER: AtomicBool = AtomicBool::new(false);
/// The cookie there now is Relay's, to be taken back once the setting is off. One YouTube set is left alone.
static OURS: AtomicBool = AtomicBool::new(false);

/// Keeps the setting, and saves or takes back the cookie now if a tab is open to do it through (they share one
/// profile); otherwise the next tab to load YouTube does.
///
/// # Safety
/// Main thread, as for every WebView2 call.
pub(super) unsafe fn set_theater(enabled: bool, tab: Option<&ICoreWebView2>) -> windows::core::Result<()> {
    THEATER.store(enabled, Ordering::Relaxed);
    tab.map_or(Ok(()), |webview| save(webview))
}

/// The main site only: Music, embedded players and the mobile site have no theater mode.
fn has_theater(uri: &str) -> bool {
    url::Url::parse(uri).is_ok_and(|u| u.scheme() == "https" && matches!(u.host_str(), Some("www.youtube.com" | "youtube.com")))
}

/// Called as a tab starts loading `uri`.
///
/// # Safety
/// Main thread, as for every WebView2 call.
pub(super) unsafe fn navigating(webview: &ICoreWebView2, uri: &str) -> windows::core::Result<()> {
    if has_theater(uri) { save(webview) } else { Ok(()) }
}

/// Sets the cookie, or takes Relay's back, as the setting says.
unsafe fn save(webview: &ICoreWebView2) -> windows::core::Result<()> {
    let on = THEATER.load(Ordering::Relaxed);
    if !(on || OURS.load(Ordering::Relaxed)) {
        return Ok(());
    }
    let cookies = webview.cast::<ICoreWebView2_2>()?.CookieManager()?;
    let cookie = cookies.CreateCookie(w!("wide"), w!("1"), w!(".youtube.com"), w!("/"))?;
    if on {
        cookie.SetIsSecure(true)?;
        cookies.AddOrUpdateCookie(&cookie)?;
    } else {
        cookies.DeleteCookie(&cookie)?;
    }
    OURS.store(on, Ordering::Relaxed);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::has_theater;

    #[test]
    fn only_the_main_site_has_theater_mode() {
        assert!(has_theater("https://www.youtube.com/watch?v=jNQXAC9IVRw"));
        assert!(has_theater("https://youtube.com/"));
        for other in ["https://music.youtube.com/", "https://m.youtube.com/watch?v=a", "https://www.youtube.com.example.com/", "https://example.com/?u=www.youtube.com", "http://www.youtube.com/", "about:blank"] {
            assert!(!has_theater(other), "{other}");
        }
    }
}
