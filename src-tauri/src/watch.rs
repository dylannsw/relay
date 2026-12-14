//! Runs a check when files change, without polling them: Windows tells Relay about changes
//! (ReadDirectoryChangesW, through `notify`). Each watcher asks again every few seconds which
//! paths to watch, since settings and project lists change, and also runs its check every
//! `fallback` in case a change went unreported (a network drive, a watch that failed).

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::{Duration, Instant};

pub use notify::RecursiveMode;
use notify::Watcher;

/// How often the list of paths is asked for again.
const ROOTS_EVERY: Duration = Duration::from_secs(3);
/// After a change, how long to wait for the rest of a burst (a save is often several events).
const SETTLE: Duration = Duration::from_millis(150);

/// A folder (or file) to watch, and whether its subfolders count.
pub type Root = (PathBuf, RecursiveMode);

/// Starts a thread that runs `check` once at the start, then whenever something under `roots`
/// changes, and at least every `fallback`.
pub fn spawn(
    roots: impl Fn() -> Vec<Root> + Send + 'static,
    fallback: Duration,
    mut check: impl FnMut() + Send + 'static,
) {
    std::thread::spawn(move || {
        let (tx, rx) = mpsc::channel();
        let mut watcher = match notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
            if event.is_ok() {
                let _ = tx.send(());
            }
        }) {
            Ok(w) => Some(w),
            Err(e) => {
                eprintln!("[watch] change notifications unavailable, checking every second: {e}");
                None
            }
        };
        // What's being watched now. A path that couldn't be watched (not there yet) is tried
        // again on the next look at the roots.
        let mut watching: HashMap<PathBuf, RecursiveMode> = HashMap::new();
        let mut wanted: Vec<Root> = Vec::new();
        let mut roots_at: Option<Instant> = None;
        let mut checked_at: Option<Instant> = None;
        let mut dirty = true;
        loop {
            if roots_at.is_none_or(|t| t.elapsed() >= ROOTS_EVERY) {
                roots_at = Some(Instant::now());
                let now = roots();
                if now != wanted {
                    dirty = true;
                    wanted = now;
                }
                if let Some(w) = watcher.as_mut() {
                    watching.retain(|path, mode| {
                        let keep = wanted.iter().any(|(p, m)| p == path && m == mode);
                        if !keep {
                            let _ = w.unwatch(path);
                        }
                        keep
                    });
                    for (path, mode) in &wanted {
                        if !watching.contains_key(path) && w.watch(path, *mode).is_ok() {
                            watching.insert(path.clone(), *mode);
                            // It may have changed while it wasn't watched.
                            dirty = true;
                        }
                    }
                }
            }
            let fallback = if watcher.is_some() { fallback } else { Duration::from_secs(1) };
            if dirty || checked_at.is_none_or(|t| t.elapsed() >= fallback) {
                dirty = false;
                checked_at = Some(Instant::now());
                check();
            }
            match rx.recv_timeout(Duration::from_secs(1)) {
                Ok(()) => {
                    while rx.recv_timeout(SETTLE).is_ok() {}
                    dirty = true;
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                // No watcher, so nothing ever sends: keep going on the timer.
                Err(mpsc::RecvTimeoutError::Disconnected) => std::thread::sleep(Duration::from_secs(1)),
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_at_start_and_when_a_file_changes() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_path_buf();
        let (tx, rx) = mpsc::channel();
        // A long fallback, so only a reported change can cause the second check.
        spawn(move || vec![(root.clone(), RecursiveMode::Recursive)], Duration::from_secs(600), move || {
            let _ = tx.send(());
        });
        rx.recv_timeout(Duration::from_secs(5)).expect("first check");
        // Watching starts after the first look at the roots, which may check once more.
        std::thread::sleep(Duration::from_millis(500));
        while rx.try_recv().is_ok() {}
        std::fs::create_dir(dir.path().join("sub")).unwrap();
        std::fs::write(dir.path().join("sub").join("note.md"), "hi").unwrap();
        rx.recv_timeout(Duration::from_secs(5)).expect("a check after the change");
    }
}
