//! Page zoom, remembered per site (the host), as Chrome, Edge and Firefox do: zoom one page of a site and
//! every page of it, in any tab, follows. A site at 100% has no entry. Kept in `browser-zoom.json`.
use std::{collections::HashMap, path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Manager};

/// Chrome's steps below 100%, then every 10% up to 500%.
fn steps() -> Vec<f64> {
    let mut all = vec![0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1.0];
    all.extend((11..=50).map(|n| n as f64 / 10.0));
    all
}

/// Whether `factor` is one of the steps (the browser's own zoom keys use other ones above 100%).
pub fn is_step(factor: f64) -> bool {
    steps().iter().any(|&f| (f - factor).abs() < 0.005)
}

struct Store {
    path: PathBuf,
    sites: HashMap<String, f64>,
}

static STORE: Mutex<Option<Store>> = Mutex::new(None);

fn with<R>(app: &AppHandle, f: impl FnOnce(&mut Store) -> R) -> Option<R> {
    let mut guard = STORE.lock().ok()?;
    if guard.is_none() {
        let path = app.path().app_data_dir().ok()?.join("browser-zoom.json");
        let sites = std::fs::read_to_string(&path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        *guard = Some(Store { path, sites });
    }
    guard.as_mut().map(f)
}

/// The site a page belongs to; `None` for pages that aren't on the web (a blank page).
pub fn host_of(url: &str) -> Option<String> {
    let url = super::web_url(url).ok()?;
    url.host_str().map(|h| h.trim_start_matches("www.").to_ascii_lowercase())
}

/// The remembered zoom for a site (1 when it has none).
pub fn get(app: &AppHandle, host: &str) -> f64 {
    with(app, |s| s.sites.get(host).copied()).flatten().unwrap_or(1.0)
}

/// Remembers a site's zoom; 100% forgets it. Returns false when nothing changed.
pub fn set(app: &AppHandle, host: &str, factor: f64) -> bool {
    with(app, |s| {
        let factor = (factor * 100.0).round() / 100.0;
        let before = s.sites.get(host).copied().unwrap_or(1.0);
        if (before - factor).abs() < 0.005 {
            return false;
        }
        if (factor - 1.0).abs() < 0.005 {
            s.sites.remove(host);
        } else {
            s.sites.insert(host.to_string(), factor);
        }
        if let Ok(json) = serde_json::to_string(&s.sites) {
            let _ = std::fs::write(&s.path, json);
        }
        true
    })
    .unwrap_or(false)
}

/// The step after (`up`) or before `current`.
pub fn step(current: f64, up: bool) -> f64 {
    let steps = steps();
    let last = steps[steps.len() - 1];
    if up {
        steps.iter().copied().find(|&f| f > current + 0.005).unwrap_or(last)
    } else {
        steps.iter().copied().rev().find(|&f| f < current - 0.005).unwrap_or(steps[0])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn steps_follow_the_browsers_list() {
        assert_eq!(step(1.0, true), 1.1);
        assert_eq!(step(1.0, false), 0.9);
        assert_eq!(step(1.1, true), 1.2);
        assert_eq!(step(1.5, true), 1.6);
        assert_eq!(step(5.0, true), 5.0);
        assert_eq!(step(0.25, false), 0.25);
        assert_eq!(step(1.25, true), 1.3);
        assert_eq!(step(1.25, false), 1.2);
        assert!(is_step(1.7) && !is_step(1.75));
    }

    #[test]
    fn a_site_is_its_host_without_www() {
        assert_eq!(host_of("https://www.Example.com/a?b=1").as_deref(), Some("example.com"));
        assert_eq!(host_of("about:blank"), None);
    }
}
