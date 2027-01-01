//! Native requests are denied unless the foreground document receives a matching
//! answer from the main UI (Allow or Block, kept for the site: Relay's site settings show and change it). Never send a URL with a query or path to the prompt.
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::*;
use windows::core::{Interface, BOOL};

use super::imp::{self, read};

enum Action {
    Permission(ICoreWebView2PermissionRequestedEventArgs),
    External(ICoreWebView2LaunchingExternalUriSchemeEventArgs),
}

struct Request {
    app: AppHandle,
    id: u32,
    tab: u32,
    generation: u32,
    action: Action,
    deferral: ICoreWebView2Deferral,
}

impl Drop for Request {
    fn drop(&mut self) {
        let _ = self.app.emit_to("main", "browser-prompt-closed", self.id);
        let _ = self.app.emit_to(crate::menu_layer::LABEL, "browser-prompt-closed", self.id);
        unsafe {
            let _ = self.deferral.Complete();
        }
    }
}

thread_local! {
    static PENDING: RefCell<Option<Request>> = const { RefCell::new(None) };
}

pub fn cancel(tab: Option<u32>) {
    let pending = PENDING.with(|p| p.borrow_mut().take_if(|r| tab.is_none_or(|tab| tab == r.tab)));
    drop(pending);
}

// Tests save to a folder of their own, never the real Downloads.
#[cfg(test)]
thread_local! {
    static TEST_DESTINATION: RefCell<Option<std::path::PathBuf>> = const { RefCell::new(None) };
}

#[cfg(test)]
pub(super) fn test_destination(path: Option<std::path::PathBuf>) {
    TEST_DESTINATION.with(|d| *d.borrow_mut() = path);
}

/// `remember`: the answer was the person's own, so a permission's is kept for the site (a timeout or a
/// tab change answers without remembering).
pub fn answer(id: u32, allow: bool, remember: bool) -> crate::error::Result<()> {
    let Some(request) = PENDING.with(|p| p.borrow_mut().take_if(|r| r.id == id)) else { return Ok(()) };
    let allowed = allow && imp::foreground(request.tab, request.generation, true);
    unsafe {
        match &request.action {
            Action::Permission(a) => {
                if remember && allowed == allow {
                    if let Ok(options) = a.cast::<ICoreWebView2PermissionRequestedEventArgs3>() {
                        options.SetSavesInProfile(true).map_err(|e| crate::error::msg(e.to_string()))?;
                    }
                }
                a.SetState(if allowed { COREWEBVIEW2_PERMISSION_STATE_ALLOW } else { COREWEBVIEW2_PERMISSION_STATE_DENY })
            }
            Action::External(a) if allowed => a.SetCancel(false),
            Action::External(_) => Ok(()),
        }
    }
    .map_err(|e| crate::error::msg(e.to_string()))
}

fn ask(app: &AppHandle, tab: u32, generation: u32, origin: String, description: String, action: Action, deferral: ICoreWebView2Deferral) {
    static NEXT: AtomicU32 = AtomicU32::new(1);
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let request = Request { app: app.clone(), id, tab, generation, action, deferral };
    if !imp::foreground(tab, generation, false) || PENDING.with(|p| p.borrow().is_some()) {
        return;
    }
    PENDING.with(|p| p.replace(Some(request)));
    if app.emit_to("main", "browser-prompt", (id, tab, origin, description)).is_err() {
        let _ = answer(id, false, false);
        return;
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(45)).await;
        let _ = imp::run(&handle, move |_| answer(id, false, false));
    });
}

fn origin(url: &str) -> Option<String> {
    super::web_url(url).ok().map(|u| u.origin().ascii_serialization())
}

/// Whether two addresses are on the same host (the scheme can differ: http is often turned into https on the way).
pub(super) fn same_host(a: &str, b: &str) -> bool {
    let host = |url: &str| super::web_url(url).ok().and_then(|u| u.host_str().map(str::to_owned));
    host(a).is_some_and(|a| Some(a) == host(b))
}

/// Whether the person may open a page whose certificate has this problem. Not a revoked one, nor a problem not listed.
fn can_proceed(status: COREWEBVIEW2_WEB_ERROR_STATUS) -> bool {
    status == COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED
        || status == COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT
        || status == COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID
}

/// A load that failed for the site's certificate.
pub(super) fn certificate_error(status: COREWEBVIEW2_WEB_ERROR_STATUS) -> bool {
    can_proceed(status) || status == COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED
}

/// Certificates the person opened a site in spite of: each only for its own host (any port, as WebView2 has it).
/// By host, the certificates and what's wrong with each, the last one allowed at the end.
#[derive(Default)]
pub(super) struct Exceptions {
    allowed: HashMap<String, Vec<(String, String)>>,
    /// Hosts the engine refuses all the same: they insist on a secure connection (HSTS), which it only tells by refusing.
    secure_only: HashSet<String>,
}

fn host_of(url: &str) -> Option<String> {
    super::web_url(url).ok().filter(|u| u.scheme() == "https").and_then(|u| u.host_str().map(str::to_owned))
}

impl Exceptions {
    fn of(&self, url: &str) -> &[(String, String)] {
        host_of(url).and_then(|h| self.allowed.get(&h)).map_or(&[], Vec::as_slice)
    }

    pub fn add(&mut self, url: &str, certificate: String, problem: String) {
        let Some(host) = host_of(url) else { return };
        let of = self.allowed.entry(host).or_default();
        of.retain(|(c, _)| *c != certificate);
        of.push((certificate, problem));
    }

    pub fn refuse(&mut self, url: &str) {
        if let Some(host) = host_of(url) {
            self.allowed.remove(&host);
            self.secure_only.insert(host);
        }
    }

    pub fn secure_only(&self, url: &str) -> bool {
        host_of(url).is_some_and(|h| self.secure_only.contains(&h))
    }

    pub fn allows(&self, url: &str, certificate: &str) -> bool {
        self.of(url).iter().any(|(c, _)| c == certificate)
    }

    /// What's wrong with the certificate of `url`'s site, if it's one of these. WebView2 no longer reports an allowed
    /// one, so the site counts as not secure until Relay restarts.
    pub fn problem(&self, url: &str) -> Option<String> {
        self.of(url).last().map(|(_, problem)| problem.clone())
    }
}

// Only standard web documents, controlled blank windows and known handoffs may
// replace the top-level document. Browser-generated error pages stay native.
pub(super) fn can_navigate(uri: &str) -> bool {
    let Ok(url) = url::Url::parse(uri) else { return false };
    match url.scheme() {
        "https" | "http" => super::web_url(uri).is_ok(),
        "about" => url.path() == "blank",
        "blob" => matches!(url.origin(), url::Origin::Tuple(ref scheme, _, _) if scheme == "https" || scheme == "http"),
        _ => external(uri).is_some(),
    }
}

fn external(uri: &str) -> Option<String> {
    let url = url::Url::parse(uri).ok()?;
    match url.scheme() {
        "mailto" | "tel" | "sms" | "zoommtg" | "msteams" | "tg" | "relay-bookmark" | "slack" | "discord" | "spotify" => {
            Some(format!("open another app using the {} protocol", url.scheme()))
        }
        _ => None,
    }
}

pub unsafe fn wire(app: &AppHandle, tab: u32, generation: u32, webview: &ICoreWebView2) -> windows::core::Result<()> {
    let mut token = 0;
    let handle = app.clone();
    webview.add_PermissionRequested(
        &PermissionRequestedEventHandler::create(Box::new(move |_, a| {
            let Some(a) = a else { return Ok(()) };
            let Ok(options) = a.cast::<ICoreWebView2PermissionRequestedEventArgs3>() else {
                return a.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY);
            };
            options.SetSavesInProfile(false)?;
            // One the person already answered for this site (Relay's site settings) is left as it is.
            let mut saved = COREWEBVIEW2_PERMISSION_STATE::default();
            a.State(&mut saved)?;
            if saved != COREWEBVIEW2_PERMISSION_STATE_DEFAULT {
                return Ok(());
            }
            a.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
            let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
            a.PermissionKind(&mut kind)?;
            let description = match kind {
                COREWEBVIEW2_PERMISSION_KIND_CAMERA => "use your camera",
                COREWEBVIEW2_PERMISSION_KIND_MICROPHONE => "use your microphone",
                COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION => "access your location",
                COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS => "send notifications",
                COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ => "read your clipboard",
                COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS => "download more than one file",
                COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY => return a.SetState(COREWEBVIEW2_PERMISSION_STATE_DEFAULT),
                _ => return Ok(()),
            };
            let Some(origin) = origin(&read(|s| a.Uri(s))) else { return Ok(()) };
            if !origin.starts_with("https://") {
                return Ok(());
            }
            ask(&handle, tab, generation, origin, description.into(), Action::Permission(a.clone()), a.GetDeferral()?);
            Ok(())
        })),
        &mut token,
    )?;

    let handle = app.clone();
    webview.cast::<ICoreWebView2_18>()?.add_LaunchingExternalUriScheme(
        &LaunchingExternalUriSchemeEventHandler::create(Box::new(move |_, a| {
            let Some(a) = a else { return Ok(()) };
            a.SetCancel(true)?;
            let mut clicked = BOOL::default();
            a.IsUserInitiated(&mut clicked)?;
            if !clicked.as_bool() {
                return Ok(());
            }
            let Some(origin) = origin(&read(|s| a.InitiatingOrigin(s))) else { return Ok(()) };
            let Some(description) = external(&read(|s| a.Uri(s))) else { return Ok(()) };
            ask(&handle, tab, generation, origin, description, Action::External(a.clone()), a.GetDeferral()?);
            Ok(())
        })),
        &mut token,
    )?;

    let handle = app.clone();
    webview.cast::<ICoreWebView2_4>()?.add_DownloadStarting(
        &DownloadStartingEventHandler::create(Box::new(move |w, a| {
            let Some(a) = a else { return Ok(()) };
            a.SetCancel(true)?;
            let Some(w) = w else { return Ok(()) };
            // A download from a web page starts at once, with no prompt: Windows marks the file as downloaded
            // from the internet and scans it, and opening a file that can run code asks first (downloads.rs).
            // It stays cancelled for a tab that has since been replaced, or a page that is not a web address.
            if origin(&read(|s| w.Source(s))).is_none() || !imp::current(tab, generation) {
                return Ok(());
            }
            let path = read(|s| a.ResultFilePath(s));
            #[cfg(test)]
            let path = match TEST_DESTINATION.with(|d| d.borrow().clone()) {
                Some(p) => {
                    a.SetResultFilePath(&windows::core::HSTRING::from(p.as_os_str()))?;
                    p.to_string_lossy().into_owned()
                }
                None => path,
            };
            // Relay shows the download in its own sidebar card and Library, so WebView2's flyout stays hidden.
            // Handled also means nothing renames a clashing file for us: pick a free name here.
            let free = super::downloads::unique_path(&path);
            let mut path = path;
            if free.as_os_str() != std::ffi::OsStr::new(&path) {
                // A failed rename must not cancel the download: it would only look like nothing happened.
                match a.SetResultFilePath(&windows::core::HSTRING::from(free.as_os_str())) {
                    Ok(()) => path = free.to_string_lossy().into_owned(),
                    Err(e) => eprintln!("Download: keeping {path}: {e}"),
                }
            }
            let _ = a.SetHandled(true);
            if let Ok(operation) = a.DownloadOperation() {
                super::downloads::track(&handle, operation.clone(), path);
                imp::track_download(&handle, tab, operation, &w);
                a.SetCancel(false)?;
            }
            Ok(())
        })),
        &mut token,
    )?;

    let handle = app.clone();
    webview.cast::<ICoreWebView2_14>()?.add_ServerCertificateErrorDetected(
        &ServerCertificateErrorDetectedEventHandler::create(Box::new(move |_, a| {
            if let Some(a) = a {
                a.SetAction(COREWEBVIEW2_SERVER_CERTIFICATE_ERROR_ACTION_CANCEL)?;
                let uri = read(|s| a.RequestUri(s));
                if let Some(site) = origin(&uri) {
                    let mut status = COREWEBVIEW2_WEB_ERROR_STATUS::default();
                    let _ = a.ErrorStatus(&mut status);
                    let served = a.ServerCertificate().ok();
                    let certificate = served.as_ref().map(|c| read(|s| c.ToPemEncoding(s))).filter(|c| !c.is_empty() && can_proceed(status));
                    if certificate.as_ref().is_some_and(|c| imp::certificate_allowed(&uri, c)) {
                        return a.SetAction(COREWEBVIEW2_SERVER_CERTIFICATE_ERROR_ACTION_ALWAYS_ALLOW);
                    }
                    let (certificate, problem) = if imp::secure_only(&uri) {
                        (None, super::site::secure_only_problem(status))
                    } else {
                        (certificate, super::site::certificate_problem(status).into())
                    };
                    // A page's own certificate has a warning in the page's place; anything a page uses, a toast.
                    if !imp::refuse_certificate(tab, generation, uri, problem, certificate, served.as_ref().map(|c| super::site::certificate_details(c))) {
                        let _ = handle.emit_to("main", "browser-certificate-error", (tab, site));
                    }
                }
            }
            Ok(())
        })),
        &mut token,
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refused_certificate_is_the_pages_only_on_its_own_host() {
        assert!(same_host("https://example.org/", "http://example.org/path?q"));
        assert!(!same_host("https://cdn.example.org/a.png", "https://example.org/"));
        assert!(!same_host("about:blank", "about:blank"));
    }

    #[test]
    fn an_exception_is_for_one_certificate_on_one_host() {
        let mut exceptions = Exceptions::default();
        assert!(!exceptions.allows("https://example.org/", "a"));
        exceptions.add("https://example.org/path", "a".into(), "Expired.".into());
        assert!(exceptions.allows("https://example.org:8443/other", "a"));
        assert!(!exceptions.allows("https://example.org/", "b"));
        assert!(!exceptions.allows("https://www.example.org/", "a"));
        assert_eq!(exceptions.problem("https://example.org/").as_deref(), Some("Expired."));
        assert!(exceptions.problem("http://example.org/").is_none());
        exceptions.refuse("https://example.org/");
        assert!(exceptions.secure_only("https://example.org/a") && !exceptions.secure_only("https://www.example.org/"));
        assert!(exceptions.problem("https://example.org/").is_none());
        assert!(!can_proceed(COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED));
        assert!(!can_proceed(COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN));
    }

    #[test]
    fn decisions_only_show_origins_and_supported_external_schemes() {
        assert_eq!(origin("https://www.example.org:8888/path?secret#section").as_deref(), Some("https://www.example.org:8888"));
        assert!(origin("about:blank").is_none());
        assert!(external("mailto:demo@example.org").is_some());
        assert!(external("file:///demo").is_none());
        assert!(external("ms-settings:display").is_none());
        for uri in ["about:blank", "https://example.org", "blob:https://example.org/id", "mailto:user@example.org"] {
            assert!(can_navigate(uri), "{uri}");
        }
        for uri in ["file:///demo", "about:settings", "https://user:pass@example.org", "data:text/html,test", "relay-frame://frame"] {
            assert!(!can_navigate(uri), "{uri}");
        }
    }
}
