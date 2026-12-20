//! WebView2 owns the transfer. Only approved downloads enter the Library.
use crate::{
    error::{msg, Result},
    state::AppState,
};
use rusqlite::{params, Connection};
use std::{path::Path, sync::Arc};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_opener::OpenerExt;

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS browser_downloads (
    id TEXT PRIMARY KEY, started INTEGER NOT NULL, path TEXT NOT NULL, url TEXT NOT NULL,
    status TEXT NOT NULL, received INTEGER NOT NULL, total INTEGER NOT NULL
);";

#[derive(Clone, serde::Serialize)]
pub struct Download {
    id: String,
    started: i64,
    name: String,
    host: String,
    status: String,
    received: i64,
    total: i64,
    speed: i64,
    retryable: bool,
}

fn save(c: &Connection, row: &Download, path: &str, url: &str) -> Result<()> {
    c.execute(
        "INSERT INTO browser_downloads(id,started,path,url,status,received,total)
        VALUES (?1,?2,?3,?4,?5,?6,?7)
        ON CONFLICT(id) DO UPDATE SET path=excluded.path,status=excluded.status,
        received=excluded.received,total=excluded.total",
        params![
            row.id,
            row.started,
            path,
            url,
            row.status,
            row.received,
            row.total
        ],
    )?;
    Ok(())
}

fn describe(
    id: String,
    started: i64,
    path: &str,
    url: &str,
    status: String,
    received: i64,
    total: i64,
) -> Download {
    let name = Path::new(path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Download")
        .to_string();
    let source = super::web_url(url).ok();
    let host = source
        .as_ref()
        .and_then(|u| u.host_str())
        .unwrap_or_default()
        .to_string();
    Download {
        id,
        started,
        name,
        host,
        status,
        received,
        total,
        speed: 0,
        retryable: source.is_some(),
    }
}

fn list(c: &Connection) -> Result<Vec<Download>> {
    let mut stmt = c.prepare("SELECT id,started,path,url,status,received,total FROM browser_downloads ORDER BY started DESC")?;
    let rows = stmt.query_map([], |r| {
        Ok(describe(
            r.get(0)?,
            r.get(1)?,
            &r.get::<_, String>(2)?,
            &r.get::<_, String>(3)?,
            r.get(4)?,
            r.get(5)?,
            r.get(6)?,
        ))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[tauri::command]
pub async fn download_list(app: AppHandle) -> Result<Vec<Download>> {
    let mut rows = app.state::<Arc<AppState>>().db(list)?;
    #[cfg(windows)]
    {
        let active = super::imp::run_wait(&app, |_| Ok(native::snapshots())).await?;
        for row in &mut rows {
            if let Some(live) = active.get(&row.id) {
                *row = live.clone();
            }
        }
    }
    Ok(rows)
}

#[tauri::command]
pub async fn download_action(app: AppHandle, id: String, action: String) -> Result<Option<String>> {
    #[cfg(windows)]
    if matches!(action.as_str(), "pause" | "resume" | "cancel") {
        super::imp::run_wait(&app, move |_| native::control(&id, &action)).await?;
        return Ok(None);
    }
    // Resolve paths from the approved operation, never a path supplied by the frontend.
    let state = app.state::<Arc<AppState>>();
    if action == "remove" {
        state.db(|c| {
            c.execute(
                "DELETE FROM browser_downloads WHERE id=?1 AND status NOT IN ('active','paused')",
                [&id],
            )?;
            Ok(())
        })?;
        return Ok(None);
    }
    let (path, url, status): (String, String, String) = state.db(|c| {
        Ok(c.query_row(
            "SELECT path,url,status FROM browser_downloads WHERE id=?1",
            [&id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?)
    })?;
    if action == "retry" && matches!(status.as_str(), "failed" | "canceled") {
        return Ok(Some(super::web_url(&url)?.into()));
    }
    let file = Path::new(&path);
    if status != "completed" || !file.is_absolute() || !file.is_file() {
        return Err(msg("File unavailable. It may have been moved or deleted."));
    }
    match action.as_str() {
        "reveal" => app.opener().reveal_item_in_dir(file),
        "open" => app.opener().open_path(path, None::<&str>),
        _ => return Err(msg("Unknown download action")),
    }
    .map_err(|e| msg(e.to_string()))?;
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn download_history_survives_restart_without_stale_transfers() {
        let dir = tempfile::tempdir().unwrap();
        let start = || AppState::init_in(dir.path().join("data"), dir.path().join("config")).unwrap();
        let path = dir.path().join("notes.txt");
        let path = path.to_str().unwrap();
        let url = "https://example.org/notes.txt";
        start().db(|c| {
            let mut row = describe("a".into(), 1, path, url, "active".into(), 0, 120);
            save(c, &row, path, url)?;
            row.status = "completed".into();
            row.received = 120;
            save(c, &row, path, url)?;
            let paused = describe("b".into(), 2, path, "", "paused".into(), 40, 120);
            save(c, &paused, path, "")
        }).unwrap();
        let rows = start().db(list).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].status, "failed");
        assert!(!rows[0].retryable);
        assert_eq!(rows[1].status, "completed");
        assert_eq!(rows[1].received, 120);
        assert_eq!(rows[1].host, "example.org");
    }
}

#[cfg(windows)]
pub(super) use native::track;
#[cfg(all(windows, test))]
pub(super) use native::control;

#[cfg(windows)]
mod native {
    use super::super::imp::{read, run_wait};
    use super::*;
    use std::{
        cell::RefCell,
        collections::HashMap,
        time::{Duration, Instant},
    };
    use webview2_com::Microsoft::Web::WebView2::Win32::*;

    type Operation = ICoreWebView2DownloadOperation;
    thread_local! {
        static ACTIVE: RefCell<HashMap<String,(Operation,Download)>> = RefCell::new(HashMap::new());
    }

    pub fn snapshots() -> HashMap<String, Download> {
        ACTIVE.with(|m| {
            m.borrow()
                .iter()
                .map(|(id, (_, r))| (id.clone(), r.clone()))
                .collect()
        })
    }

    fn operation(id: &str) -> Result<Operation> {
        ACTIVE
            .with(|m| m.borrow().get(id).map(|(op, _)| op.clone()))
            .ok_or_else(|| msg("Download is no longer active"))
    }

    pub fn control(id: &str, action: &str) -> Result<()> {
        let op = operation(id)?;
        unsafe {
            match action {
                "pause" => op.Pause(),
                "resume" => op.Resume(),
                "cancel" => op.Cancel(),
                _ => return Err(msg("Unknown download action")),
            }
        }
        .map_err(|e| msg(e.to_string()))
    }

    fn sample(id: &str) -> Result<(String, i64, i64, String)> {
        let op = operation(id)?;
        let (mut state, mut reason, mut received, mut total) =
            (Default::default(), Default::default(), 0, -1);
        unsafe {
            op.State(&mut state).map_err(|e| msg(e.to_string()))?;
            let _ = op.BytesReceived(&mut received);
            let _ = op.TotalBytesToReceive(&mut total);
            let _ = op.InterruptReason(&mut reason);
            let status = if state == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED {
                "completed"
            } else if reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_PAUSED {
                "paused"
            } else if state == COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS {
                "active"
            } else if reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_CANCELED {
                "canceled"
            } else {
                "failed"
            };
            Ok((
                status.into(),
                received,
                total,
                read(|s| op.ResultFilePath(s)),
            ))
        }
    }

    pub fn track(app: &AppHandle, op: Operation, mut path: String) {
        let app = app.clone();
        let uri = unsafe { read(|s| op.Uri(s)) };
        let url = if uri.len() <= 8192 && super::super::web_url(&uri).is_ok() {
            uri
        } else {
            String::new()
        };
        let mut row = describe(
            uuid::Uuid::new_v4().to_string(),
            chrono::Utc::now().timestamp_millis(),
            &path,
            &url,
            "active".into(),
            0,
            -1,
        );
        ACTIVE.with(|m| m.borrow_mut().insert(row.id.clone(), (op, row.clone())));
        // WebView2 handles stay on the window thread. Poll only while a transfer exists;
        // persist status changes off that thread and send live progress to Relay.
        tauri::async_runtime::spawn(async move {
            let mut previous = String::new();
            let mut last = (Instant::now(), 0);
            loop {
                let id = row.id.clone();
                let (status, received, total, dest) = run_wait(&app, move |_| sample(&id))
                    .await
                    .unwrap_or_else(|_| ("failed".into(), row.received, row.total, String::new()));
                if !dest.is_empty() && dest != path {
                    path = dest;
                    row.name = Path::new(&path)
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned();
                }
                let done = !matches!(status.as_str(), "active" | "paused");
                let elapsed = last.0.elapsed().as_secs_f64();
                if status != "active" || status != previous || elapsed >= 0.8 {
                    row.speed = if status == "active" && previous == status {
                        ((received - last.1).max(0) as f64 / elapsed) as i64
                    } else {
                        0
                    };
                    last = (Instant::now(), received);
                }
                if status == "paused" && previous == status && received == row.received {
                    tokio::time::sleep(Duration::from_millis(400)).await;
                    continue;
                }
                row.status = status;
                row.received = received;
                row.total = total;
                if previous != row.status {
                    if let Err(e) = app
                        .state::<Arc<AppState>>()
                        .db(|c| save(c, &row, &path, &url))
                    {
                        eprintln!("Saving download: {e}");
                    } else {
                        previous = row.status.clone();
                    }
                }
                let snapshot = row.clone();
                if run_wait(&app, move |_| {
                    ACTIVE.with(|m| {
                        let mut live = m.borrow_mut();
                        if done {
                            live.remove(&snapshot.id);
                        } else if let Some((_, r)) = live.get_mut(&snapshot.id) {
                            *r = snapshot;
                        }
                    });
                    Ok(())
                })
                .await
                .is_err()
                {
                    break;
                }
                let _ = app.emit_to("main", "download-changed", &row);
                if done {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(400)).await;
            }
        });
    }
}
