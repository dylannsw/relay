//! What a tab is playing, for the sidebar's media card (src/components/browser/media-card.tsx), and the
//! card's buttons.
//!
//! Nothing is added to a page. Its player is read, and driven, by a one-off `Runtime.evaluate` (as the
//! unload check is), on the page's main `<video>` or `<audio>`. What that can't reach goes through Windows'
//! media session, which the engine keeps for the newest media it plays: the track buttons, whose handlers
//! only the browser holds, and sound a page plays with no element in it (SoundCloud) or in another site's
//! frame. There is one session for all the tabs, so it's a tab's only while it carries that tab's title.

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::error::{msg, Result};

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Media {
    title: String,
    artist: String,
    /// The largest artwork the page gives, by address.
    artwork: Option<String>,
    /// Seconds. No duration: a live stream, or one the page doesn't tell.
    position: f64,
    duration: Option<f64>,
    rate: f64,
    paused: bool,
    /// `None` when the page's player can't be muted from here.
    muted: Option<bool>,
    /// There's a video that can go picture in picture.
    pip: bool,
    next: bool,
    previous: bool,
    /// The player is an element Relay can drive; otherwise it goes through Windows' session.
    #[serde(skip_serializing)]
    element: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Play,
    Pause,
    Seek,
    Mute,
    Unmute,
    Pip,
    Next,
    Previous,
}

/// `player()`: the page's main player. The one being heard, else one that was and is paused, else one playing
/// muted, else one that has played. An ad or a preview, muted from the start or on a loop, comes after the
/// video you paused or muted. Among equals the longest, so a jingle doesn't win over the video.
const PLAYER: &str = r#"const player = () => {
    const rank = e => {
        const silent = e.muted || !e.volume;
        if (!e.paused && !e.ended) return !silent ? 5 : e.defaultMuted || e.loop ? 2 : 3;
        return !e.played.length ? 0 : silent || e.ended ? 1 : 4;
    };
    const length = e => e.duration === Infinity ? 1e9 : e.duration || 0;
    return [...document.querySelectorAll('video, audio')].filter(e => rank(e) > 0)
        .sort((a, b) => rank(b) - rank(a) || length(b) - length(a))[0];
};"#;

const READ: &str = r#"
    const e = player(), session = navigator.mediaSession, about = session?.metadata;
    if (!e && !about && (session?.playbackState ?? 'none') === 'none') return null;
    const area = a => Math.max(0, ...String(a.sizes || '').split(/\s+/).map(s => s.split('x').reduce((w, h) => (parseInt(w) || 0) * (parseInt(h) || 0))));
    const art = [...(about?.artwork ?? [])].filter(a => /^https?:/.test(a.src)).sort((a, b) => area(b) - area(a))[0];
    const text = s => String(s || '').trim().slice(0, 300);
    return {
        title: text(about?.title || document.title),
        artist: text(about?.artist || about?.album || location.hostname.replace(/^www\./, '')),
        artwork: art && art.src.length <= 2048 ? art.src : null,
        element: !!e,
        position: e ? e.currentTime : 0,
        duration: e && Number.isFinite(e.duration) && e.duration > 0 ? e.duration : null,
        rate: e ? e.playbackRate : 1,
        paused: e ? e.paused || e.ended : session?.playbackState !== 'playing',
        muted: e ? e.muted : null,
        pip: !!e && e.localName === 'video' && document.pictureInPictureEnabled && !e.disablePictureInPicture,
    };"#;

/// The script for an action on the page's own player; it answers whether there was one. `None` for the
/// track buttons, which only Windows' session has.
fn act(action: Action, at: f64) -> Option<String> {
    let body = match action {
        Action::Play => "e.play()?.catch(() => {});".into(),
        Action::Pause => "e.pause();".into(),
        // (`at` is a finite number: `browser_media_action` checks.)
        Action::Seek => format!("e.currentTime = {at};"),
        Action::Mute => "e.muted = true;".into(),
        // Muted by its volume, it would stay silent.
        Action::Unmute => "e.muted = false; if (!e.volume) e.volume = 1;".into(),
        Action::Pip => "(document.pictureInPictureElement ? document.exitPictureInPicture() : e.requestPictureInPicture()).catch(() => {});".into(),
        Action::Next | Action::Previous => return None,
    };
    Some(format!("(() => {{ {PLAYER} const e = player(); if (!e) return false; {body} return true; }})()"))
}

/// What `tab` is playing, or was; `None` when its page has nothing to play. An error when the page can't
/// say (asleep, or not answering): it isn't woken for this.
#[tauri::command]
pub async fn browser_media(app: AppHandle, tab: u32) -> Result<Option<Media>> {
    let Some(mut media) = read(&app, tab).await? else { return Ok(None) };
    let title = media.title.clone();
    if let Some(track) = session(move || windows_session::find(&title)?.map(|s| windows_session::track(&s)).transpose()).await {
        media.next = track.next;
        media.previous = track.previous;
        if !media.element {
            media.paused = track.paused;
            media.position = track.position;
            media.duration = track.duration;
        }
    }
    Ok(Some(media))
}

/// Does `action` in `tab`, waking it first if it's asleep; `at` is where to seek to, in seconds. False when
/// there was nothing to do it with.
#[tauri::command]
pub async fn browser_media_action(app: AppHandle, tab: u32, action: Action, at: Option<f64>) -> Result<bool> {
    let at = at.filter(|at| at.is_finite()).unwrap_or(0.0).max(0.0);
    super::imp::rouse(&app, tab).await?;
    if let Some(script) = act(action, at) {
        if super::imp::evaluate(&app, tab, script).await?.as_bool() == Some(true) {
            return Ok(true);
        }
    }
    let Some(media) = read(&app, tab).await? else { return Ok(false) };
    Ok(session(move || {
        let Some(s) = windows_session::find(&media.title)? else { return Ok(None) };
        windows_session::act(&s, action, at).map(Some)
    })
    .await
    .unwrap_or(false))
}

async fn read(app: &AppHandle, tab: u32) -> Result<Option<Media>> {
    let answer = super::imp::evaluate(app, tab, format!("(() => {{ {PLAYER} {READ} }})()")).await?;
    if answer.is_null() {
        return Ok(None);
    }
    serde_json::from_value(answer).map(Some).map_err(|e| msg(e.to_string()))
}

/// Windows' session calls block, so they run on their own thread. Any failure reads as no session.
async fn session<T: Send + 'static>(work: impl FnOnce() -> windows_session::Outcome<Option<T>> + Send + 'static) -> Option<T> {
    tauri::async_runtime::spawn_blocking(work).await.ok()?.ok()?
}

#[cfg(windows)]
mod windows_session {
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession as Session, GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    };

    use super::Action;

    pub type Outcome<T> = windows::core::Result<T>;

    pub struct Track {
        pub next: bool,
        pub previous: bool,
        pub paused: bool,
        pub position: f64,
        pub duration: Option<f64>,
    }

    /// Windows counts time in 100-nanosecond steps.
    const TICKS: f64 = 10_000_000.0;

    /// The engine's session, if it's for the media called `title`.
    pub fn find(title: &str) -> Outcome<Option<Session>> {
        if title.is_empty() {
            return Ok(None);
        }
        for s in Manager::RequestAsync()?.join()?.GetSessions()? {
            // The pages' engine, not another browser playing the same thing.
            if !s.SourceAppUserModelId()?.to_string().to_ascii_lowercase().contains("webview2") {
                continue;
            }
            let named = s.TryGetMediaPropertiesAsync()?.join()?.Title()?.to_string();
            // (The page's title is cut to 300 characters.)
            if named.trim().chars().take(300).eq(title.chars()) {
                return Ok(Some(s));
            }
        }
        Ok(None)
    }

    pub fn track(s: &Session) -> Outcome<Track> {
        let info = s.GetPlaybackInfo()?;
        let controls = info.Controls()?;
        let time = s.GetTimelineProperties()?;
        let length = time.EndTime()?.Duration as f64 / TICKS;
        Ok(Track {
            next: controls.IsNextEnabled()?,
            previous: controls.IsPreviousEnabled()?,
            paused: info.PlaybackStatus()? != Status::Playing,
            position: time.Position()?.Duration as f64 / TICKS,
            // (A live stream's is years long.)
            duration: (length > 0.0 && length < 900_000.0).then_some(length),
        })
    }

    pub fn act(s: &Session, action: Action, at: f64) -> Outcome<bool> {
        match action {
            Action::Play => s.TryPlayAsync()?,
            Action::Pause => s.TryPauseAsync()?,
            Action::Seek => s.TryChangePlaybackPositionAsync((at * TICKS) as i64)?,
            Action::Next => s.TrySkipNextAsync()?,
            Action::Previous => s.TrySkipPreviousAsync()?,
            Action::Mute | Action::Unmute | Action::Pip => return Ok(false),
        }
        .join()
    }
}

#[cfg(not(windows))]
mod windows_session {
    pub type Outcome<T> = std::result::Result<T, ()>;
    pub struct Session;
    pub struct Track {
        pub next: bool,
        pub previous: bool,
        pub paused: bool,
        pub position: f64,
        pub duration: Option<f64>,
    }
    pub fn find(_: &str) -> Outcome<Option<Session>> {
        Ok(None)
    }
    pub fn track(_: &Session) -> Outcome<Track> {
        Err(())
    }
    pub fn act(_: &Session, _: super::Action, _: f64) -> Outcome<bool> {
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_answer_becomes_media() {
        let answer = serde_json::json!({
            "title": "Song", "artist": "Band", "artwork": null, "element": true,
            "position": 12.5, "duration": null, "rate": 1, "paused": false, "muted": false, "pip": true,
        });
        let media: Media = serde_json::from_value(answer).unwrap();
        assert!(media.element && media.pip && !media.next);
        assert_eq!((media.position, media.duration, media.muted), (12.5, None, Some(false)));
        // How it's driven stays here.
        assert!(serde_json::to_value(&media).unwrap().get("element").is_none());
    }

    #[test]
    fn only_the_track_buttons_need_windows() {
        for action in [Action::Play, Action::Pause, Action::Mute, Action::Unmute, Action::Pip] {
            assert!(act(action, 0.0).is_some(), "{action:?}");
        }
        assert!(act(Action::Seek, 61.5).unwrap().contains("e.currentTime = 61.5;"));
        assert_eq!(act(Action::Next, 0.0), None);
        assert_eq!(act(Action::Previous, 0.0), None);
    }
}
