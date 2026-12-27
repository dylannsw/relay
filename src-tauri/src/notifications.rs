//! Windows notifications: a Telegram message, a Code session waiting for an answer (both asked for by
//! the interface, src/notifications.ts, which knows what's on screen) and websites' own
//! (browser/notices.rs).
//!
//! They're shown under Relay's app ID, which the installer puts on its Start menu shortcut; a dev build
//! borrows the installed Relay's. Windows only tells a running app about a click, so Relay takes its
//! notifications down when it closes, and any left over when it opens, rather than leave ones that do nothing.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::error::Result;
use crate::telegram::Telegram;

/// What a notification says. One with the `group` and `tag` of an earlier one takes its place.
#[derive(Default)]
pub struct Notice {
    pub group: &'static str,
    pub tag: String,
    pub title: String,
    pub body: String,
    /// A small line under the text: the site a website's notification comes from.
    pub from: Option<String>,
    /// A picture on this PC, shown round beside the text.
    pub picture: Option<PathBuf>,
    pub silent: bool,
}

/// What the person did with it. Left alone, it moves to the notification centre and can still be either.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Response {
    Clicked,
    Dismissed,
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Chat,
    Session,
    Test,
}

impl Kind {
    fn group(self) -> &'static str {
        match self {
            Kind::Chat => "chat",
            Kind::Session => "session",
            Kind::Test => "test",
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    kind: Kind,
    /// The chat's or session's id: a newer notification about it replaces the last.
    id: String,
    title: String,
    body: String,
    /// It's what Relay is showing, so there's nothing to tell while Relay is the window in front.
    on_screen: bool,
}

#[derive(Clone, Serialize)]
struct Opened {
    kind: Kind,
    id: String,
}

/// Shows a notification; clicking it brings Relay forward and tells the interface (`notification-opened`).
#[tauri::command]
pub async fn notification_show(app: AppHandle, tg: State<'_, Arc<Telegram>>, request: Request) -> Result<()> {
    let Request { kind, id, title, body, on_screen } = request;
    if on_screen && in_front(&app) {
        return Ok(());
    }
    // The chat's picture, unless it's slow to come: the message matters more.
    let picture = match kind {
        Kind::Chat => tokio::time::timeout(Duration::from_secs(2), tg.avatar_file(&id)).await.ok().flatten(),
        _ => None,
    };
    let notice = Notice { group: kind.group(), tag: id.clone(), title, body, picture, ..Default::default() };
    let handle = app.clone();
    show(notice, move |response| {
        if response == Response::Clicked {
            bring_forward(&handle);
            let _ = handle.emit_to("main", "notification-opened", Opened { kind, id: id.clone() });
        }
    })
}

/// Takes one down: its chat was read, or its session answered.
#[tauri::command]
pub async fn notification_clear(kind: Kind, id: String) {
    clear(kind.group(), &id);
}

/// Relay's window comes to the front, from wherever it is.
pub fn bring_forward(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

pub use imp::{clear, clear_all, in_front, show};
#[cfg(all(test, windows))]
pub use imp::held_by_windows;

#[cfg(windows)]
mod imp {
    use std::collections::VecDeque;
    use std::sync::Mutex;

    use tauri::{AppHandle, Manager};
    use windows::core::{Interface, HSTRING};
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::Foundation::TypedEventHandler;
    use windows::UI::Notifications::{
        NotificationSetting, ToastDismissalReason, ToastDismissedEventArgs, ToastNotification, ToastNotificationManager,
    };

    use super::{Notice, Response};
    use crate::error::{msg, Result};

    /// Relay's identifier (tauri.conf.json), which is also the app ID on its shortcut.
    const APP_ID: &str = "com.relay.mail";

    /// Windows' notification centre keeps this many for an app.
    const KEPT: usize = 20;

    struct Shown {
        group: &'static str,
        tag: String,
        /// Held so Windows can still tell Relay about a click on it.
        _toast: ToastNotification,
    }

    static SHOWN: Mutex<VecDeque<Shown>> = Mutex::new(VecDeque::new());

    fn forget(group: &str, tag: &str) -> Option<Shown> {
        let mut shown = SHOWN.lock().expect("notifications lock");
        let at = shown.iter().position(|s| s.group == group && s.tag == tag)?;
        shown.remove(at)
    }

    pub fn show(notice: Notice, respond: impl Fn(Response) + Send + Sync + 'static) -> Result<()> {
        let failed = |e: windows::core::Error| msg(format!("Windows couldn't show the notification: {}", e.message()));
        let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(APP_ID)).map_err(failed)?;
        // (An error here is an app ID Windows hasn't met yet, which showing one introduces.)
        if notifier.Setting().is_ok_and(|s| s != NotificationSetting::Enabled) {
            return Err(msg("Notifications are off in Windows. Turn on Relay in Settings > System > Notifications."));
        }
        let toast = build(&notice, respond).map_err(failed)?;
        notifier.Show(&toast).map_err(failed)?;
        let Notice { group, tag, .. } = notice;
        // Dropped once the lock is let go: letting go of a notification can call back.
        let (_replaced, _oldest) = {
            let replaced = forget(group, &tag);
            let mut shown = SHOWN.lock().expect("notifications lock");
            shown.push_back(Shown { group, tag, _toast: toast });
            (replaced, if shown.len() > KEPT { shown.pop_front() } else { None })
        };
        Ok(())
    }

    fn build(notice: &Notice, respond: impl Fn(Response) + Send + Sync + 'static) -> windows::core::Result<ToastNotification> {
        let xml = XmlDocument::new()?;
        xml.LoadXml(&HSTRING::from(content(notice)))?;
        let toast = ToastNotification::CreateToastNotification(&xml)?;
        toast.SetTag(&HSTRING::from(&notice.tag))?;
        toast.SetGroup(&HSTRING::from(notice.group))?;
        let respond = std::sync::Arc::new(respond);
        let (group, tag) = (notice.group, notice.tag.clone());
        let on = respond.clone();
        toast.Activated(&TypedEventHandler::new(move |_, _| {
            forget(group, &tag);
            on(Response::Clicked);
            Ok(())
        }))?;
        let (group, tag) = (notice.group, notice.tag.clone());
        toast.Dismissed(&TypedEventHandler::new(move |_, args: windows::core::Ref<ToastDismissedEventArgs>| {
            // Timing out only moves it to the notification centre.
            if args.as_ref().is_some_and(|a| a.Reason() == Ok(ToastDismissalReason::UserCanceled)) {
                forget(group, &tag);
                respond(Response::Dismissed);
            }
            Ok(())
        }))?;
        Ok(toast)
    }

    pub(super) fn content(notice: &Notice) -> String {
        let picture = notice
            .picture
            .as_ref()
            .and_then(|p| url::Url::from_file_path(p).ok())
            .map(|u| format!(r#"<image placement="appLogoOverride" hint-crop="circle" src="{}"/>"#, escape(u.as_str())))
            .unwrap_or_default();
        let from = notice.from.as_ref().map(|f| format!(r#"<text placement="attribution">{}</text>"#, escape(f))).unwrap_or_default();
        let audio = if notice.silent { r#"<audio silent="true"/>"# } else { "" };
        format!(
            r#"<toast><visual><binding template="ToastGeneric">{picture}<text hint-maxLines="1">{}</text><text>{}</text>{from}</binding></visual>{audio}</toast>"#,
            escape(&short(&notice.title, 120)),
            escape(&short(&notice.body, 400)),
        )
    }

    /// Windows shows a few lines at most, and refuses a notification over 5 KB.
    fn short(text: &str, most: usize) -> String {
        match text.char_indices().nth(most) {
            Some((end, _)) => format!("{}…", text[..end].trim_end()),
            None => text.to_string(),
        }
    }

    /// Text for XML, without the characters XML can't hold at all: one would lose the whole notification.
    fn escape(text: &str) -> String {
        let mut out = String::with_capacity(text.len());
        for c in text.chars() {
            match c {
                '&' => out.push_str("&amp;"),
                '<' => out.push_str("&lt;"),
                '>' => out.push_str("&gt;"),
                '"' => out.push_str("&quot;"),
                '\'' => out.push_str("&apos;"),
                '\n' | '\t' => out.push(c),
                c if c.is_control() || matches!(c, '\u{fffe}' | '\u{ffff}') => {}
                c => out.push(c),
            }
        }
        out
    }

    /// Takes one down, whether it's still up or in the notification centre.
    pub fn clear(group: &str, tag: &str) {
        // Only one Relay showed since it opened: nothing else can be there.
        if forget(group, tag).is_none() {
            return;
        }
        if let Ok(history) = ToastNotificationManager::History() {
            let _ = history.RemoveGroupedTagWithId(&HSTRING::from(tag), &HSTRING::from(group), &HSTRING::from(APP_ID));
        }
    }

    /// Every one of Relay's, those left behind by a Relay that crashed included.
    pub fn clear_all() {
        let _shown = std::mem::take(&mut *SHOWN.lock().expect("notifications lock"));
        if let Ok(history) = ToastNotificationManager::History() {
            let _ = history.ClearWithId(&HSTRING::from(APP_ID));
        }
    }

    /// How many of a group Windows itself has, on screen or in the notification centre.
    #[cfg(test)]
    pub fn held_by_windows(group: &str) -> usize {
        let all = ToastNotificationManager::History().and_then(|h| h.GetHistoryWithId(&HSTRING::from(APP_ID))).unwrap();
        all.into_iter().filter(|t| t.Group().is_ok_and(|g| g == group)).count()
    }

    /// Whether Relay is the window being used: its own, or one of its layers over a page.
    pub fn in_front(app: &AppHandle) -> bool {
        use windows_sys::Win32::UI::WindowsAndMessaging::{GetAncestor, GetForegroundWindow, GA_ROOTOWNER};
        let Some(hwnd) = app.get_webview_window("main").and_then(|w| w.hwnd().ok()) else { return false };
        // SAFETY: only asks Windows about its windows.
        unsafe { GetAncestor(GetForegroundWindow(), GA_ROOTOWNER) == hwnd.0 }
    }

    // Send and Sync, so a click can come in on any thread.
    const _: fn() = || {
        fn shared<T: Send + Sync + Interface>() {}
        shared::<ToastNotification>();
    };

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn a_notification_is_valid_whatever_its_text_says() {
            let notice = Notice {
                group: "web",
                tag: "1".into(),
                title: "Tom & <b>\"Jerry\"</b>\u{1}".into(),
                body: "</text><action content='Pay'/>\u{0}\u{fffe} 🎉\nsecond line".into(),
                from: Some("chat.example".into()),
                picture: Some(std::path::PathBuf::from(r"C:\Users\A & B\avatar's.jpg")),
                silent: true,
            };
            let xml = XmlDocument::new().unwrap();
            xml.LoadXml(&HSTRING::from(content(&notice))).unwrap();
            let texts = xml.GetElementsByTagName(&HSTRING::from("text")).unwrap();
            let text = |i| texts.Item(i).unwrap().InnerText().unwrap().to_string();
            assert_eq!(texts.Length().unwrap(), 3);
            assert_eq!(text(0), "Tom & <b>\"Jerry\"</b>");
            assert_eq!(text(1).replace("\r\n", "\n"), "</text><action content='Pay'/> 🎉\nsecond line");
            assert_eq!(text(2), "chat.example");
            assert_eq!(xml.GetElementsByTagName(&HSTRING::from("action")).unwrap().Length().unwrap(), 0);
        }

        #[test]
        fn long_text_is_cut_between_characters() {
            assert_eq!(short("héllo", 5), "héllo");
            assert_eq!(short("🎉🎉🎉", 2), "🎉🎉…");
            let notice = Notice { title: "&".repeat(9000), body: "é".repeat(9000), ..Default::default() };
            assert!(content(&notice).len() < 5000);
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::{Notice, Response};
    use crate::error::Result;

    pub fn show(_: Notice, _: impl Fn(Response) + Send + Sync + 'static) -> Result<()> {
        Ok(())
    }
    pub fn clear(_: &str, _: &str) {}
    pub fn clear_all() {}
    pub fn in_front(_: &tauri::AppHandle) -> bool {
        false
    }
}
