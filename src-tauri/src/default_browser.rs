//! Relay as Windows' default browser. The installer registers it (windows/installer-hooks.nsh); Windows
//! then starts Relay with the address of each link opened in another app. Addresses wait here until the
//! interface can open them in tabs.

use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;

use crate::error::{msg, Result};

/// The installer's names for Relay: under RegisteredApplications, and for the web addresses it opens.
#[cfg(windows)]
const APP: &str = "Relay";
#[cfg(windows)]
const PROGID: &str = "RelayURL";
/// Links opened faster than the interface takes them, or before it has started.
const MAX_PENDING: usize = 32;

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum WebLink {
    Open { url: String },
    Invalid,
}

#[derive(Default)]
pub struct PendingLinks(Mutex<Vec<WebLink>>);

impl PendingLinks {
    fn push(&self, link: WebLink) {
        let mut pending = self.0.lock().expect("web links lock");
        if pending.len() < MAX_PENDING {
            pending.push(link);
        }
    }
}

/// The link in a command line, program name first: it must be the only argument, as Windows passes it.
/// None for anything else Relay is started with, such as a Raycast handoff.
fn parse<S: AsRef<str>>(args: impl IntoIterator<Item = S>) -> Option<WebLink> {
    let mut args = args.into_iter().skip(1);
    let raw = args.next()?;
    let raw = raw.as_ref();
    if args.next().is_some() {
        return None;
    }
    let (scheme, _) = raw.split_once(':')?;
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return None;
    }
    Some(crate::browser::web_url(raw).map_or(WebLink::Invalid, |url| WebLink::Open { url: url.into() }))
}

/// Takes the link Relay was started with, or that a second start handed to this one.
pub fn receive<S: AsRef<str>>(app: &AppHandle, args: impl IntoIterator<Item = S>) {
    let Some(link) = parse(args) else { return };
    app.state::<PendingLinks>().push(link);
    // The signal carries no address: an interface that starts later still finds the link waiting.
    let _ = app.emit("web-link-queued", ());
}

#[tauri::command]
pub fn take_web_links(state: State<'_, PendingLinks>) -> Vec<WebLink> {
    std::mem::take(&mut *state.0.lock().expect("web links lock"))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DefaultBrowser {
    /// Relay opens both http and https links.
    Relay,
    /// Another browser opens at least one of them.
    Other,
    /// Windows doesn't list Relay: only its installer registers it.
    Unregistered,
}

/// Not `async`: it runs on the main thread, where COM is ready.
#[tauri::command]
pub fn default_browser() -> DefaultBrowser {
    #[cfg(windows)]
    return windows_defaults::status();
    #[cfg(not(windows))]
    DefaultBrowser::Unregistered
}

/// Opens Relay's page in Windows Settings > Default apps. Only the person can make the choice there.
#[tauri::command(async)]
pub fn open_default_browser_settings(app: AppHandle) -> Result<()> {
    app.opener()
        .open_url("ms-settings:defaultapps?registeredAppUser=Relay", None::<&str>)
        .map_err(|e| msg(format!("Couldn't open Windows Settings: {e}")))
}

#[cfg(windows)]
mod windows_defaults {
    use webview2_com::take_pwstr;
    use windows::core::{Result, HSTRING};
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
    use windows::Win32::UI::Shell::{
        ApplicationAssociationRegistration, IApplicationAssociationRegistration, AL_EFFECTIVE, AT_URLPROTOCOL,
    };
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_SZ};

    use super::{DefaultBrowser, APP, PROGID};

    pub fn status() -> DefaultBrowser {
        if !registered() {
            DefaultBrowser::Unregistered
        } else if ["http", "https"].iter().all(|scheme| opens(scheme).is_ok_and(|id| id == PROGID)) {
            DefaultBrowser::Relay
        } else {
            DefaultBrowser::Other
        }
    }

    /// The ProgID that opens `scheme`. Asked of Windows, as where it keeps the choice has changed between versions.
    fn opens(scheme: &str) -> Result<String> {
        unsafe {
            let defaults: IApplicationAssociationRegistration =
                CoCreateInstance(&ApplicationAssociationRegistration, None, CLSCTX_INPROC_SERVER)?;
            defaults.QueryCurrentDefault(&HSTRING::from(scheme), AT_URLPROTOCOL, AL_EFFECTIVE).map(take_pwstr)
        }
    }

    fn registered() -> bool {
        let (key, value) = (HSTRING::from("Software\\RegisteredApplications"), HSTRING::from(APP));
        unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER, key.as_ptr(), value.as_ptr(), RRF_RT_REG_SZ,
                std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(),
            ) == 0
        }
    }

    #[cfg(test)]
    mod tests {
        use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};

        #[test]
        fn windows_says_what_opens_web_links() {
            unsafe {
                assert!(CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok());
                assert!(!super::opens("https").expect("a default for https").is_empty());
                CoUninitialize();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn open(url: &str) -> Option<WebLink> {
        Some(WebLink::Open { url: url.into() })
    }

    #[test]
    fn takes_only_a_single_web_address() {
        assert_eq!(parse(["relay.exe", "https://example.test/a?q=one%20two&b=x|y#top"]), open("https://example.test/a?q=one%20two&b=x|y#top"));
        assert_eq!(parse(["relay.exe", "HTTP://example.test"]), open("http://example.test/"));
        for args in [
            &["relay.exe"][..],
            &["relay.exe", ""],
            &["relay.exe", "example.test"],
            &["relay.exe", "relay-bookmark://save?url=https%3A%2F%2Fexample.test"],
            &["relay.exe", "file:///C:/demo.html"],
            &["relay.exe", "javascript:alert(1)"],
            &["relay.exe", "--flag=https://example.test"],
            &["relay.exe", "https://example.test", "--flag"],
        ] {
            assert_eq!(parse(args), None, "{args:?}");
        }
        for bad in ["https://", "https://user:pass@example.test"] {
            assert_eq!(parse(["relay.exe", bad]), Some(WebLink::Invalid), "{bad}");
        }
    }

    #[test]
    fn the_installer_registers_the_names_used_here() {
        let hooks = include_str!("../windows/installer-hooks.nsh");
        assert!(hooks.contains(&format!("\"Software\\RegisteredApplications\" \"{APP}\"")));
        for scheme in ["http", "https"] {
            assert!(hooks.contains(&format!("URLAssociations\" \"{scheme}\" \"{PROGID}\"")), "{scheme}");
        }
        // The deep-link plugin's installer step would take over Software\Classes\http.
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(conf["plugins"]["deep-link"]["desktop"]["schemes"], serde_json::json!(["relay-bookmark"]));
    }
}
