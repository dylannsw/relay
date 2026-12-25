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

#[derive(Debug, Serialize)]
pub struct DefaultBrowser {
    status: Status,
    /// The browser that opens web links now, when it isn't Relay and Windows can name it.
    current: Option<Browser>,
}

#[derive(Debug, Serialize)]
pub struct Browser {
    name: String,
    /// A PNG, as a data URL.
    icon: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Status {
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
    return windows_defaults::read();
    #[cfg(not(windows))]
    DefaultBrowser { status: Status::Unregistered, current: None }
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
    use std::ptr::{null, null_mut};

    use base64::{engine::general_purpose::STANDARD, Engine};
    use webview2_com::take_pwstr;
    use windows::core::{Result, HSTRING};
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
    use windows::Win32::UI::Shell::{
        ApplicationAssociationRegistration, IApplicationAssociationRegistration, AL_EFFECTIVE, AT_URLPROTOCOL,
    };
    use windows_sys::Win32::Graphics::Gdi::{
        CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
    };
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_SZ};
    use windows_sys::Win32::UI::Shell::{
        AssocQueryStringW, SHDefExtractIconW, ASSOCF_NONE, ASSOCSTR, ASSOCSTR_EXECUTABLE, ASSOCSTR_FRIENDLYAPPNAME,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, HICON, ICONINFO};

    use super::{Browser, DefaultBrowser, Status, APP, PROGID};

    /// Icons show at 44px, so this is sharp up to 200% scale.
    const ICON: i32 = 96;

    pub fn read() -> DefaultBrowser {
        let [http, https] = ["http", "https"].map(|scheme| opens(scheme).ok());
        let is_relay = |id: &Option<String>| id.as_deref() == Some(PROGID);
        let status = if !registered() {
            Status::Unregistered
        } else if is_relay(&http) && is_relay(&https) {
            Status::Relay
        } else {
            Status::Other
        };
        // With only one of the two on Relay, the browser that still has the other.
        let current = [https, http].into_iter().flatten().find(|id| id != PROGID).and_then(|id| browser(&id));
        DefaultBrowser { status, current }
    }

    /// The program behind a ProgID. The icon is the program's own: a ProgID's is often a document's.
    pub(super) fn browser(progid: &str) -> Option<Browser> {
        let name = about(progid, ASSOCSTR_FRIENDLYAPPNAME)?;
        let icon = about(progid, ASSOCSTR_EXECUTABLE).and_then(|exe| icon(&exe));
        Some(Browser { name, icon })
    }

    fn about(progid: &str, what: ASSOCSTR) -> Option<String> {
        let progid = HSTRING::from(progid);
        let mut text = [0u16; 1024];
        let mut len = text.len() as u32;
        let found = unsafe { AssocQueryStringW(ASSOCF_NONE, what, progid.as_ptr(), null(), text.as_mut_ptr(), &mut len) };
        // The length counts the closing zero.
        let text = String::from_utf16_lossy(&text[..(len as usize).saturating_sub(1).min(text.len())]);
        (found == 0 && !text.is_empty()).then_some(text)
    }

    fn icon(exe: &str) -> Option<String> {
        let exe = HSTRING::from(exe);
        let mut icon: HICON = null_mut();
        let pixels = unsafe {
            if SHDefExtractIconW(exe.as_ptr(), 0, 0, &mut icon, null_mut(), ICON as u32) != 0 || icon.is_null() {
                return None;
            }
            let pixels = rgba(icon);
            DestroyIcon(icon);
            pixels?
        };
        let mut png = std::io::Cursor::new(Vec::new());
        image::RgbaImage::from_raw(ICON as u32, ICON as u32, pixels)?.write_to(&mut png, image::ImageFormat::Png).ok()?;
        Some(format!("data:image/png;base64,{}", STANDARD.encode(png.into_inner())))
    }

    unsafe fn rgba(icon: HICON) -> Option<Vec<u8>> {
        let mut info: ICONINFO = std::mem::zeroed();
        if GetIconInfo(icon, &mut info) == 0 {
            return None;
        }
        let mut format: BITMAPINFO = std::mem::zeroed();
        format.bmiHeader = BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: ICON,
            // Negative: the top row first.
            biHeight: -ICON,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB,
            ..std::mem::zeroed()
        };
        let mut pixels = vec![0u8; (ICON * ICON * 4) as usize];
        let dc = CreateCompatibleDC(null_mut());
        let rows = GetDIBits(dc, info.hbmColor, 0, ICON as u32, pixels.as_mut_ptr().cast(), &mut format, DIB_RGB_COLORS);
        DeleteDC(dc);
        DeleteObject(info.hbmColor);
        DeleteObject(info.hbmMask);
        // Windows gives BGRA. An old icon with no transparency of its own would be invisible: none is shown.
        for px in pixels.as_chunks_mut::<4>().0 {
            px.swap(0, 2);
        }
        (rows == ICON && pixels.iter().skip(3).step_by(4).any(|a| *a > 0)).then_some(pixels)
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

        #[test]
        fn a_browser_has_its_name_and_icon() {
            // Edge comes with Windows.
            let edge = super::browser("MSEdgeHTM").expect("Edge");
            assert_eq!(edge.name, "Microsoft Edge");
            assert!(edge.icon.expect("Edge's icon").starts_with("data:image/png;base64,"));
            assert!(super::browser("RelayNoSuchBrowser").is_none());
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
