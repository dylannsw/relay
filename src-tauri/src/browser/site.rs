//! What the site card (the settings button at the end of the address bar) shows and changes for the page in
//! front of a tab: its saved permissions, its cookies, its connection and the tracking prevention level.
//!
//! Every command takes only the tab. The site is read here, from the tab's own address, never from the
//! interface, so a card left open over a page that has since moved on can't change another site's settings.
//! Cookie values never leave this file: the interface gets names of domains and counts, nothing a site
//! could be impersonated with. Only https sites have a card.

use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::rc::Rc;
use std::time::Duration;

use tauri::AppHandle;
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::*;
use windows::core::{Interface, HSTRING};

use super::imp::{self, read};
use super::{Certificate, SiteInfo};
use crate::error::{msg, Result};

/// The permissions a site can have a saved answer for, with the names the interface uses.
const PERMISSIONS: [(&str, COREWEBVIEW2_PERMISSION_KIND); 7] = [
    ("camera", COREWEBVIEW2_PERMISSION_KIND_CAMERA),
    ("microphone", COREWEBVIEW2_PERMISSION_KIND_MICROPHONE),
    ("location", COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION),
    ("notifications", COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS),
    ("clipboard", COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ),
    ("autoplay", COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY),
    ("downloads", COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS),
];

/// The tracking prevention levels WebView2 has, with the names the interface uses.
const LEVELS: [(&str, COREWEBVIEW2_TRACKING_PREVENTION_LEVEL); 4] = [
    ("off", COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_NONE),
    ("basic", COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_BASIC),
    ("balanced", COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_BALANCED),
    ("strict", COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_STRICT),
];

/// The tab's site: an https origin read from the tab's own address (no path or query). The tabs live on the main
/// thread, so the address is read there.
async fn site_of(app: &AppHandle, tab: u32) -> Result<String> {
    let source = imp::run_wait(app, move |_| Ok(imp::tab_source(tab))).await?.ok_or_else(|| msg("That tab isn't open."))?;
    let origin = super::web_url(&source).map(|u| u.origin().ascii_serialization()).map_err(|_| msg("Not a web address."))?;
    if origin.starts_with("https://") { Ok(origin) } else { Err(msg("Only secure sites have a site card.")) }
}

/// Starts one WebView2 call on the main thread and waits for the answer `start` hands to its sender.
async fn call<T: Send + 'static>(
    app: &AppHandle,
    what: &'static str,
    start: impl FnOnce(tokio::sync::oneshot::Sender<Result<T>>) -> Result<()> + Send + 'static,
) -> Result<T> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    imp::run_wait(app, move |_| start(tx)).await?;
    tokio::time::timeout(Duration::from_secs(10), rx)
        .await
        .map_err(|_| msg(format!("{what} timed out.")))?
        .map_err(|_| msg(format!("{what} failed.")))?
}

unsafe fn profile(tab: u32) -> Result<ICoreWebView2Profile> {
    let (_, webview) = imp::tab_parts(tab).ok_or_else(|| msg("That tab isn't open."))?;
    imp::tab_profile(&webview).map_err(|e| msg(e.to_string()))
}

async fn saved_permissions(app: &AppHandle, tab: u32, origin: String) -> Result<Vec<(String, String)>> {
    call(app, "Reading the site's permissions", move |tx| unsafe {
        profile(tab)?
            .cast::<ICoreWebView2Profile4>()
            .map_err(|e| msg(e.to_string()))?
            .GetNonDefaultPermissionSettings(&GetNonDefaultPermissionSettingsCompletedHandler::create(Box::new(move |result, view| {
                let found = (|| -> windows::core::Result<Vec<(String, String)>> {
                    result?;
                    let Some(view) = view else { return Ok(Vec::new()) };
                    let mut count = 0;
                    view.Count(&mut count)?;
                    let mut found = Vec::new();
                    for i in 0..count {
                        let setting = view.GetValueAtIndex(i)?;
                        if read(|p| setting.PermissionOrigin(p)).trim_end_matches('/') != origin {
                            continue;
                        }
                        let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                        setting.PermissionKind(&mut kind)?;
                        let mut state = COREWEBVIEW2_PERMISSION_STATE::default();
                        setting.PermissionState(&mut state)?;
                        let state = match state {
                            COREWEBVIEW2_PERMISSION_STATE_ALLOW => "allow",
                            COREWEBVIEW2_PERMISSION_STATE_DENY => "block",
                            _ => continue,
                        };
                        if let Some((name, _)) = PERMISSIONS.iter().find(|(_, k)| *k == kind) {
                            found.push((name.to_string(), state.to_string()));
                        }
                    }
                    Ok(found)
                })();
                let _ = tx.send(found.map_err(|e| msg(e.to_string())));
                Ok(())
            })))
            .map_err(|e| msg(e.to_string()))
    })
    .await
}

async fn set_permission(app: &AppHandle, tab: u32, origin: String, kind: COREWEBVIEW2_PERMISSION_KIND, state: COREWEBVIEW2_PERMISSION_STATE) -> Result<()> {
    call(app, "Setting the permission", move |tx| unsafe {
        profile(tab)?
            .cast::<ICoreWebView2Profile4>()
            .map_err(|e| msg(e.to_string()))?
            .SetPermissionState(kind, &HSTRING::from(origin), state, &SetPermissionStateCompletedHandler::create(Box::new(move |result| {
                let _ = tx.send(result.map_err(|e| msg(e.to_string())));
                Ok(())
            })))
            .map_err(|e| msg(e.to_string()))
    })
    .await
}

/// Sets one permission for the tab's site: `state` is "ask", "allow" or "block".
pub async fn set_site_permission(app: &AppHandle, tab: u32, kind: String, state: String) -> Result<()> {
    let origin = site_of(app, tab).await?;
    let kind = PERMISSIONS.iter().find(|(n, _)| *n == kind).map(|(_, k)| *k).ok_or_else(|| msg("Unknown permission."))?;
    let state = match state.as_str() {
        "ask" => COREWEBVIEW2_PERMISSION_STATE_DEFAULT,
        "allow" => COREWEBVIEW2_PERMISSION_STATE_ALLOW,
        "block" => COREWEBVIEW2_PERMISSION_STATE_DENY,
        _ => return Err(msg("Unknown permission state.")),
    };
    set_permission(app, tab, origin, kind, state).await
}

/// Puts every permission of the tab's site back to asking.
pub async fn reset_site_permissions(app: &AppHandle, tab: u32) -> Result<()> {
    let origin = site_of(app, tab).await?;
    for (_, kind) in PERMISSIONS {
        set_permission(app, tab, origin.clone(), kind, COREWEBVIEW2_PERMISSION_STATE_DEFAULT).await?;
    }
    Ok(())
}

/// The cookies the tab's address would send, from the tabs' profile. With `delete`, they're removed and
/// the count is of those removed. Values are never read.
async fn cookies(app: &AppHandle, tab: u32, origin: String, delete: bool) -> Result<Vec<(String, u32)>> {
    call(app, "Reading the site's cookies", move |tx| unsafe {
        let manager = profile(tab)?
            .cast::<ICoreWebView2Profile5>()
            .and_then(|p| p.CookieManager())
            .map_err(|e| msg(e.to_string()))?;
        let cleaner = manager.clone();
        manager
            .GetCookies(&HSTRING::from(origin), &GetCookiesCompletedHandler::create(Box::new(move |result, list| {
                let found = (|| -> windows::core::Result<Vec<(String, u32)>> {
                    result?;
                    let Some(list) = list else { return Ok(Vec::new()) };
                    let mut count = 0;
                    list.Count(&mut count)?;
                    let mut domains: BTreeMap<String, u32> = BTreeMap::new();
                    for i in 0..count {
                        let cookie = list.GetValueAtIndex(i)?;
                        let domain = read(|d| cookie.Domain(d));
                        *domains.entry(domain.trim_start_matches('.').to_string()).or_default() += 1;
                        if delete {
                            cleaner.DeleteCookie(&cookie)?;
                        }
                    }
                    Ok(domains.into_iter().collect())
                })();
                let _ = tx.send(found.map_err(|e| msg(e.to_string())));
                Ok(())
            })))
            .map_err(|e| msg(e.to_string()))
    })
    .await
}

/// Removes the cookies the tab's site is using.
pub async fn clear_site_cookies(app: &AppHandle, tab: u32) -> Result<()> {
    let origin = site_of(app, tab).await?;
    cookies(app, tab, origin, true).await.map(|_| ())
}

fn tracking_name(tab: u32) -> &'static str {
    // SAFETY: main thread (`run_wait` below).
    let level = unsafe {
        profile(tab)
            .and_then(|p| p.cast::<ICoreWebView2Profile3>().map_err(|e| msg(e.to_string())))
            .and_then(|p| {
                let mut level = COREWEBVIEW2_TRACKING_PREVENTION_LEVEL::default();
                p.PreferredTrackingPreventionLevel(&mut level).map_err(|e| msg(e.to_string()))?;
                Ok(level)
            })
    };
    level.ok().and_then(|l| LEVELS.iter().find(|(_, k)| *k == l).map(|(n, _)| *n)).unwrap_or("balanced")
}

/// The level WebView2 is set to for the tabs' profile (every site shares it).
pub fn tracking_level(name: &str) -> Result<COREWEBVIEW2_TRACKING_PREVENTION_LEVEL> {
    LEVELS.iter().find(|(n, _)| *n == name).map(|(_, l)| *l).ok_or_else(|| msg("Unknown tracking prevention level."))
}

/// Everything the card's first page shows. A part that can't be read shows as empty, not as a failure of the card.
pub async fn site_info(app: &AppHandle, tab: u32) -> Result<SiteInfo> {
    let origin = site_of(app, tab).await?;
    let (blocked, failed) = imp::run_wait(app, move |_| Ok((imp::blocked_problem(tab), imp::load_failed(tab)))).await?;
    // The page on screen is the one that failed only if the failed navigation was to this site: a navigation that
    // was refused (a bad certificate) can leave the page before it showing.
    let failed = failed.and_then(|uri| super::web_url(&uri).ok()).is_some_and(|u| u.origin().ascii_serialization() == origin);
    let exception = match blocked {
        None if !failed => {
            let origin = origin.clone();
            imp::run_wait(app, move |_| Ok(imp::exception_problem(&origin))).await?
        }
        _ => None,
    };
    let (permissions, cookies, tracking) = tokio::join!(
        saved_permissions(app, tab, origin.clone()),
        cookies(app, tab, origin.clone(), false),
        imp::run_wait(app, move |_| Ok(tracking_name(tab))),
    );
    Ok(SiteInfo {
        host: origin.trim_start_matches("https://").to_string(),
        connection: if blocked.is_some() { "blocked" } else if failed { "failed" } else if exception.is_some() { "unsafe" } else { "secure" },
        problem: blocked.or(exception),
        permissions: permissions.unwrap_or_default(),
        cookies: cookies.unwrap_or_default(),
        tracking: tracking.unwrap_or("balanced"),
    })
}

/// The certificate and protocol of the tab's page, from the DevTools security domain: WebView2 has no call for
/// the certificate of a connection that went through. Turning the domain on makes Chromium report the page's
/// current security state at once; it's turned off again after. None if it doesn't answer.
pub async fn site_certificate(app: &AppHandle, tab: u32) -> Result<Option<Certificate>> {
    site_of(app, tab).await?;
    // A blocked page's connection never went through: its certificate is the one Relay refused.
    if let Some(refused) = imp::run_wait(app, move |_| Ok(imp::blocked_certificate(tab))).await? {
        return Ok(Some(refused));
    }
    let found = call(app, "Reading the site's certificate", move |tx| unsafe {
        let (_, webview) = imp::tab_parts(tab).ok_or_else(|| msg("That tab isn't open."))?;
        let receiver = webview.GetDevToolsProtocolEventReceiver(&HSTRING::from("Security.visibleSecurityStateChanged")).map_err(|e| msg(e.to_string()))?;
        let token = Rc::new(Cell::new(0i64));
        let tx = Rc::new(RefCell::new(Some(tx)));
        let (done, own_token, own_receiver) = (tx.clone(), token.clone(), receiver.clone());
        let handler = DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let Some(tx) = done.borrow_mut().take() else { return Ok(()) };
            let json = read(|s| args.ParameterObjectAsJson(s));
            let _ = own_receiver.remove_DevToolsProtocolEventReceived(own_token.get());
            imp::devtools(tab, "Security.disable", serde_json::json!({}), |_| {});
            let _ = tx.send(Ok(certificate_of(&json)));
            Ok(())
        }));
        let mut registered = 0i64;
        receiver.add_DevToolsProtocolEventReceived(&handler, &mut registered).map_err(|e| msg(e.to_string()))?;
        token.set(registered);
        imp::devtools(tab, "Security.enable", serde_json::json!({}), move |answer| {
            // Not turned on: nothing will come, so say so now instead of waiting it out.
            if answer.is_none() {
                if let Some(tx) = tx.borrow_mut().take() {
                    let _ = receiver.remove_DevToolsProtocolEventReceived(token.get());
                    let _ = tx.send(Ok(None));
                }
            }
        });
        Ok(())
    })
    .await;
    // No answer is no details, not an error: the card still says the page loaded over https.
    Ok(found.unwrap_or(None))
}

/// The same, of a certificate Relay refused. (WebView2 gives no protocol for those.)
///
/// # Safety
/// On the thread the certificate came on.
pub unsafe fn certificate_details(certificate: &ICoreWebView2Certificate) -> Certificate {
    let text = |s: String| s.chars().take(256).collect::<String>();
    let (mut valid_from, mut valid_to) = (0.0, 0.0);
    let _ = certificate.ValidFrom(&mut valid_from);
    let _ = certificate.ValidTo(&mut valid_to);
    Certificate {
        issuer: text(read(|s| certificate.Issuer(s))),
        subject: text(read(|s| certificate.Subject(s))),
        valid_from,
        valid_to,
        ..Certificate::default()
    }
}

/// The certificate fields of a `Security.visibleSecurityStateChanged` event.
fn certificate_of(json: &str) -> Option<Certificate> {
    let state: serde_json::Value = serde_json::from_str(json).ok()?;
    let cert = state.get("visibleSecurityState")?.get("certificateSecurityState")?;
    let text = |key: &str| cert.get(key).and_then(|v| v.as_str()).unwrap_or_default().chars().take(256).collect::<String>();
    let number = |key: &str| cert.get(key).and_then(|v| v.as_f64()).unwrap_or_default();
    Some(Certificate {
        issuer: text("issuer"),
        subject: text("subjectName"),
        valid_from: number("validFrom"),
        valid_to: number("validTo"),
        protocol: text("protocol"),
        cipher: text("cipher"),
    })
}

/// Why a page can't be opened in spite of its certificate.
pub fn secure_only_problem(status: COREWEBVIEW2_WEB_ERROR_STATUS) -> String {
    format!("{} It only accepts secure connections, so it can't be opened anyway.", certificate_problem(status))
}

/// Why a certificate was refused, in a sentence for the card.
pub fn certificate_problem(status: COREWEBVIEW2_WEB_ERROR_STATUS) -> &'static str {
    match status {
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED => "The site's certificate has expired, or this PC's date is wrong.",
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT => "The certificate is for a different site.",
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED => "The site's certificate was revoked.",
        _ => "The site's certificate isn't trusted.",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_certificate_is_read_from_the_security_state_and_long_fields_are_cut() {
        let json = r#"{"visibleSecurityState":{"securityState":"secure","certificateSecurityState":{"protocol":"TLS 1.3","cipher":"AES_128_GCM","subjectName":"example.org","issuer":"Example CA","validFrom":1700000000,"validTo":1800000000}}}"#;
        let cert = certificate_of(json).unwrap();
        assert_eq!((cert.issuer.as_str(), cert.subject.as_str(), cert.protocol.as_str()), ("Example CA", "example.org", "TLS 1.3"));
        assert_eq!(cert.valid_to, 1_800_000_000.0);
        assert!(certificate_of("not json").is_none());
        assert!(certificate_of(r#"{"visibleSecurityState":{"securityState":"neutral"}}"#).is_none());
        let long = format!(r#"{{"visibleSecurityState":{{"certificateSecurityState":{{"issuer":"{}"}}}}}}"#, "a".repeat(1000));
        assert_eq!(certificate_of(&long).unwrap().issuer.len(), 256);
    }

    #[test]
    fn levels_and_permissions_have_unique_names() {
        for names in [PERMISSIONS.map(|(n, _)| n).to_vec(), LEVELS.map(|(n, _)| n).to_vec()] {
            let mut sorted = names.clone();
            sorted.sort();
            sorted.dedup();
            assert_eq!(sorted.len(), names.len());
        }
        assert!(tracking_level("balanced").is_ok());
        assert!(tracking_level("everything").is_err());
    }
}
