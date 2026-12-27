//! Websites' notifications, for sites allowed to send them (policy.rs asks, site.rs changes the answer).
//! WebView2 would show its own, which know nothing of Relay's tabs: a click couldn't bring the right one
//! forward. So Relay shows them as it does its own, naming the site, and tells the page what became of each.
//!
//! WebView2 only hands over the ones a page shows while it's open. Push messages, which reach a site's
//! service worker with no page open, aren't something it supports.

use std::cell::RefCell;
use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::atomic::{AtomicU64, Ordering};

use tauri::{AppHandle, Emitter};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::*;
use windows::core::{Interface, BOOL};

use super::imp::{self, read};
use crate::notifications::{self, Notice, Response};

const GROUP: &str = "web";

struct Live {
    /// Which showing of this tag it is, so the end of a replaced one isn't taken for its successor's.
    serial: u64,
    tab: u32,
    generation: u32,
    notification: ICoreWebView2Notification,
}

thread_local! {
    /// The ones on show, by their tag. WebView2's objects stay on the main thread.
    static LIVE: RefCell<HashMap<String, Live>> = RefCell::new(HashMap::new());
}

fn take(tag: &str, serial: u64) -> Option<Live> {
    LIVE.with(|l| {
        let mut live = l.borrow_mut();
        if live.get(tag)?.serial != serial {
            return None;
        }
        live.remove(tag)
    })
}

/// The name Windows knows it by (64 characters at most). A page's own tag replaces that site's earlier
/// notification with the same one; without a tag each stands alone.
fn tag_of(origin: &str, tag: &str, serial: u64) -> String {
    if tag.is_empty() {
        return format!("n{serial}");
    }
    let mut hash = DefaultHasher::new();
    (origin, tag).hash(&mut hash);
    format!("t{:016x}", hash.finish())
}

pub fn wire(app: &AppHandle, tab: u32, generation: u32, webview: &ICoreWebView2) {
    // An older WebView2 without this shows them itself.
    let Ok(webview) = webview.cast::<ICoreWebView2_24>() else { return };
    let handle = app.clone();
    let received = NotificationReceivedEventHandler::create(Box::new(move |_, args| {
        let Some(args) = args else { return Ok(()) };
        // SAFETY: main thread, in WebView2's event.
        unsafe { receive(&handle, tab, generation, &args) }
    }));
    let mut token = 0;
    // SAFETY: main thread.
    if let Err(e) = unsafe { webview.add_NotificationReceived(&received, &mut token) } {
        eprintln!("browser: website notifications: {e}");
    }
}

unsafe fn receive(app: &AppHandle, tab: u32, generation: u32, args: &ICoreWebView2NotificationReceivedEventArgs) -> windows::core::Result<()> {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let origin = read(|s| args.SenderOrigin(s));
    let notification = args.Notification()?;
    // From here it's Relay's to show: the page's script waits until this returns, so nothing here is slow.
    args.SetHandled(true)?;
    if !imp::current(tab, generation) {
        return Ok(());
    }
    let mut silent = BOOL::default();
    let _ = notification.IsSilent(&mut silent);
    let serial = NEXT.fetch_add(1, Ordering::Relaxed);
    let tag = tag_of(&origin, &read(|s| notification.Tag(s)), serial);
    let notice = Notice {
        group: GROUP,
        tag: tag.clone(),
        title: read(|s| notification.Title(s)),
        body: read(|s| notification.Body(s)),
        from: Some(site_name(&origin)),
        picture: None,
        silent: silent.as_bool(),
    };
    let (handle, shown_as) = (app.clone(), tag.clone());
    let shown = notifications::show(notice, move |response| {
        let (tag, app) = (shown_as.clone(), handle.clone());
        let _ = imp::run(&handle, move |_| {
            respond(&app, &tag, serial, response);
            Ok(())
        });
    });
    if let Err(e) = shown {
        eprintln!("browser: website notification: {e}");
        return Ok(());
    }
    // The page closed it itself.
    let closing = tag.clone();
    let mut token = 0;
    let _ = notification.add_CloseRequested(
        &NotificationCloseRequestedEventHandler::create(Box::new(move |_, _| {
            if take(&closing, serial).is_some() {
                notifications::clear(GROUP, &closing);
            }
            Ok(())
        })),
        &mut token,
    );
    let _ = notification.ReportShown();
    // One this replaces isn't reported closed: WebView2 knows both by the site and tag, so it would close this one.
    // (It has already closed the page's own earlier one by itself.)
    let _replaced = LIVE.with(|l| l.borrow_mut().insert(tag, Live { serial, tab, generation, notification }));
    Ok(())
}

fn respond(app: &AppHandle, tag: &str, serial: u64, response: Response) {
    if response == Response::Clicked {
        notifications::bring_forward(app);
    }
    let Some(live) = take(tag, serial) else { return };
    // SAFETY: main thread (imp::run).
    unsafe {
        if response == Response::Clicked {
            if imp::current(live.tab, live.generation) {
                let _ = app.emit_to("main", "browser-notification-opened", live.tab);
            }
            let _ = live.notification.ReportClicked();
        } else {
            let _ = live.notification.ReportClosed();
        }
    }
}

/// A tab's page has gone (closed, unloaded; None: every tab's), and what it had on show goes with it: nothing is
/// left to answer a click.
pub fn cancel(tab: Option<u32>) {
    let gone: Vec<String> = LIVE.with(|l| {
        let mut live = l.borrow_mut();
        let tags: Vec<String> = live.iter().filter(|(_, n)| tab.is_none_or(|tab| n.tab == tab)).map(|(tag, _)| tag.clone()).collect();
        tags.iter().for_each(|tag| drop(live.remove(tag)));
        tags
    });
    for tag in gone {
        notifications::clear(GROUP, &tag);
    }
}

/// "chat.example" for "https://chat.example/".
fn site_name(origin: &str) -> String {
    url::Url::parse(origin).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_else(|| origin.to_string())
}

/// The tabs with one on show, for browser.rs's native test.
#[cfg(test)]
pub fn showing() -> Vec<u32> {
    LIVE.with(|l| l.borrow().values().map(|n| n.tab).collect())
}

/// As if `tab`'s was clicked.
#[cfg(test)]
pub fn click(app: &AppHandle, tab: u32) {
    let (tag, serial) = LIVE.with(|l| l.borrow().iter().find(|(_, n)| n.tab == tab).map(|(tag, n)| (tag.clone(), n.serial))).unwrap();
    respond(app, &tag, serial, Response::Clicked);
    notifications::clear(GROUP, &tag);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tag_replaces_only_the_same_sites() {
        let (a, b) = ("https://a.example/", "https://b.example/");
        assert_eq!(tag_of(a, "chat-1", 1), tag_of(a, "chat-1", 2));
        assert_ne!(tag_of(a, "chat-1", 1), tag_of(b, "chat-1", 1));
        assert_ne!(tag_of(a, "", 1), tag_of(a, "", 2));
        assert!(tag_of(a, &"x".repeat(500), 1).len() <= 64);
        assert_eq!(site_name("https://chat.example/"), "chat.example");
    }
}
