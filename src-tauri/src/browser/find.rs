//! Find in page: WebView2 searches, highlights and scrolls the page itself, with its own find box kept hidden, and
//! Relay's bar (find-bar.tsx, in the menu layer) shows in its place. One search at a time, in a page on screen.
//! The bar hears `browser-find-count` (tab, the match it's at, how many there are) and `browser-find-closed`
//! (tab), sent when the page goes away beneath it: another page loaded, tab shown, or Relay over it (`settle`).
use std::cell::RefCell;

use tauri::{AppHandle, Emitter};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::*;
use windows::core::{Interface, HSTRING};

use super::imp;
use crate::error::{msg, Result};
use crate::menu_layer;

struct Session {
    app: AppHandle,
    tab: u32,
    generation: u32,
    find: ICoreWebView2Find,
    /// The two change events' tokens: the match it's at, and how many there are.
    tokens: (i64, i64),
    searching: bool,
}

impl Drop for Session {
    fn drop(&mut self) {
        // SAFETY: main thread. (Its page may be gone, and then there's nothing to stop.)
        unsafe {
            let _ = self.find.remove_ActiveMatchIndexChanged(self.tokens.0);
            let _ = self.find.remove_MatchCountChanged(self.tokens.1);
            let _ = self.find.Stop();
        }
    }
}

thread_local! {
    static SESSION: RefCell<Option<Session>> = const { RefCell::new(None) };
}

fn tell(app: &AppHandle, tab: u32, find: &ICoreWebView2Find) {
    let (mut at, mut count) = (0, 0);
    // SAFETY: main thread.
    let read = unsafe { find.ActiveMatchIndex(&mut at).and_then(|()| find.MatchCount(&mut count)) };
    if read.is_ok() {
        let _ = app.emit_to(menu_layer::LABEL, "browser-find-count", (tab, at.max(0), count.max(0)));
    }
}

fn start(app: &AppHandle, tab: u32) -> Result<Session> {
    let generation = imp::on_screen_generation(tab).ok_or_else(|| msg("That page isn't showing."))?;
    let (_, webview) = imp::tab_parts(tab).ok_or_else(|| msg("That tab is closed."))?;
    // SAFETY: main thread.
    let started = || -> windows::core::Result<Session> { unsafe {
        let find = webview.cast::<ICoreWebView2_28>()?.Find()?;
        let mut tokens = (0, 0);
        let handle = app.clone();
        find.add_ActiveMatchIndexChanged(
            &FindActiveMatchIndexChangedEventHandler::create(Box::new(move |find, _| {
                if let Some(find) = find { tell(&handle, tab, &find); }
                Ok(())
            })),
            &mut tokens.0,
        )?;
        let handle = app.clone();
        find.add_MatchCountChanged(
            &FindMatchCountChangedEventHandler::create(Box::new(move |find, _| {
                if let Some(find) = find { tell(&handle, tab, &find); }
                Ok(())
            })),
            &mut tokens.1,
        )?;
        Ok(Session { app: app.clone(), tab, generation, find, tokens, searching: false })
    } };
    started().map_err(|e| msg(e.to_string()))
}

/// Searches tab `tab`'s page for `text`; with none, the bar has just opened or been emptied: nothing is highlighted.
pub fn search(app: &AppHandle, tab: u32, text: &str) -> Result<()> {
    let same = SESSION.with(|s| s.borrow().as_ref().is_some_and(|s| s.tab == tab && imp::current(tab, s.generation)));
    if !same {
        let before = SESSION.with(|s| s.borrow_mut().take());
        drop(before);
        let session = start(app, tab)?;
        SESSION.with(|s| *s.borrow_mut() = Some(session));
    }
    let find = SESSION.with(|s| {
        let mut s = s.borrow_mut();
        let s = s.as_mut()?;
        s.searching = !text.is_empty();
        Some(s.find.clone())
    });
    let (Some(find), Some(env)) = (find, imp::environment()) else { return Ok(()) };
    // SAFETY: main thread.
    let begun = || -> windows::core::Result<()> { unsafe {
        if text.is_empty() {
            return find.Stop();
        }
        let options = env.cast::<ICoreWebView2Environment15>()?.CreateFindOptions()?;
        options.SetFindTerm(&HSTRING::from(text))?;
        options.SetShouldHighlightAllMatches(true)?;
        options.SetSuppressDefaultFindDialog(true)?;
        let (handle, found) = (app.clone(), find.clone());
        // (Told once it has started too: a search with as many matches as the last changes nothing.)
        find.Start(&options, &FindStartCompletedHandler::create(Box::new(move |_| {
            tell(&handle, tab, &found);
            Ok(())
        })))
    } };
    begun().map_err(|e| msg(e.to_string()))
}

/// Goes to the next match, or the one before. `tab`: only in that one. False when nothing is being searched for.
pub fn step(tab: Option<u32>, back: bool) -> bool {
    let find = SESSION.with(|s| s.borrow().as_ref().filter(|s| s.searching && tab.is_none_or(|t| t == s.tab)).map(|s| s.find.clone()));
    let Some(find) = find else { return false };
    // SAFETY: main thread.
    let _ = unsafe { if back { find.FindPrevious() } else { find.FindNext() } };
    true
}

/// The bar closes itself: the highlights go and the page has the keyboard.
pub fn close(tab: u32) {
    let ended = SESSION.with(|s| s.borrow_mut().take_if(|s| s.tab == tab));
    if ended.is_some() {
        drop(ended);
        menu_layer::release();
        imp::focus_page(tab);
    }
}

/// Ends the search in `tab` (any, with none), and takes the bar away.
pub fn cancel(tab: Option<u32>) {
    let ended = SESSION.with(|s| s.borrow_mut().take_if(|s| tab.is_none_or(|t| t == s.tab)));
    if let Some(s) = ended {
        let _ = s.app.emit_to(menu_layer::LABEL, "browser-find-closed", s.tab);
    }
}

/// What's on screen changed: a search whose page is no longer there, is covered or has gone fullscreen ends.
pub fn settle() {
    let Some((tab, generation)) = SESSION.with(|s| s.borrow().as_ref().map(|s| (s.tab, s.generation))) else { return };
    if imp::in_fullscreen() || !imp::foreground(tab, generation, false) {
        cancel(None);
    }
}
