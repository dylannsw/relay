//! Browsing history: every page a tab finishes loading, kept in Relay's own database.
//!
//! `history_pages` holds one row per address and `history_visits` one row per visit, so the
//! address bar can rank by frecency (how often and how recently) and a future History page can
//! group by day. Suggestions and autofill read from here; nothing leaves the device.

use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::error::Result;
use crate::state::AppState;

type St<'a> = tauri::State<'a, Arc<AppState>>;

pub const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS history_pages (
    id          INTEGER PRIMARY KEY,
    url         TEXT NOT NULL UNIQUE,
    host        TEXT NOT NULL,
    title       TEXT NOT NULL DEFAULT '',
    last_visit  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_history_host ON history_pages(host);
CREATE INDEX IF NOT EXISTS idx_history_last ON history_pages(last_visit);

CREATE TABLE IF NOT EXISTS history_visits (
    id      INTEGER PRIMARY KEY,
    page_id INTEGER NOT NULL REFERENCES history_pages(id) ON DELETE CASCADE,
    at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_history_visits_page ON history_visits(page_id, at DESC);
CREATE INDEX IF NOT EXISTS idx_history_visits_at ON history_visits(at);

-- A site's icon, kept per host so suggestions can show it.
CREATE TABLE IF NOT EXISTS history_icons (
    host TEXT PRIMARY KEY,
    icon TEXT NOT NULL
);
"#;

/// Settings > Browser > History. Saved on its own with `save_history_config`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct HistoryConfig {
    /// Remember the pages you visit. Off: nothing new is recorded (what's kept stays until cleared).
    pub remember: bool,
    /// Forget visits older than this many days (0 = keep them forever).
    pub keep_days: u32,
    /// Suggest visited pages while typing in the address bar.
    pub suggest: bool,
    /// Complete a site's address inside the bar as you type.
    pub autofill: bool,
}

impl Default for HistoryConfig {
    fn default() -> Self {
        Self { remember: true, keep_days: 0, suggest: true, autofill: true }
    }
}

impl HistoryConfig {
    pub fn normalized(mut self) -> Self {
        // Only the lengths Settings offers; anything else (a hand-edited file) means forever.
        if !matches!(self.keep_days, 0 | 7 | 30 | 90 | 365) {
            self.keep_days = 0;
        }
        self
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Suggestion {
    pub url: String,
    pub title: String,
    pub host: String,
    /// The site's icon (a PNG data URI), when one was seen.
    pub icon: Option<String>,
}

/// One row of the History panel: a page and the last time it was visited on one day.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Visit {
    pub url: String,
    pub title: String,
    pub host: String,
    pub icon: Option<String>,
    /// When it was visited (milliseconds since 1970).
    pub at: i64,
}

const DAY_MS: i64 = 86_400_000;
const MIN_MS: i64 = 60_000;
/// A page visited again within this long isn't counted twice (reloads, restored and woken tabs).
const SAME_VISIT_MS: i64 = 10 * MIN_MS;
const MAX_URL: usize = 2048;
const MAX_ICON: usize = 40_000;

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// What gets remembered: ordinary web pages, without a fragment, credentials or an overlong address.
fn clean(url: &str) -> Option<(String, String)> {
    let mut parsed = url::Url::parse(url).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") || !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    parsed.set_fragment(None);
    let url = parsed.to_string();
    (url.len() <= MAX_URL).then_some((url, host))
}

/// The address as typed, without its scheme and `www.`: what the bar matches and completes against.
fn bare(url: &str) -> String {
    let lower = url.to_ascii_lowercase();
    let rest = lower.strip_prefix("https://").or_else(|| lower.strip_prefix("http://")).unwrap_or(&lower);
    rest.strip_prefix("www.").unwrap_or(rest).to_string()
}

/// Escapes `%`, `_` and `\` for a `LIKE ... ESCAPE '\'` pattern.
fn like(text: &str) -> String {
    text.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")
}

/// How often and how recently a page was visited: its latest ten visits, newer ones counting more.
const FRECENCY: &str = "(SELECT COALESCE(SUM(CASE
        WHEN ?1 - at < 4 * 86400000 THEN 100 WHEN ?1 - at < 14 * 86400000 THEN 70
        WHEN ?1 - at < 31 * 86400000 THEN 50 WHEN ?1 - at < 90 * 86400000 THEN 30 ELSE 10 END), 0)
     FROM (SELECT at FROM history_visits WHERE page_id = p.id ORDER BY at DESC LIMIT 10))";

pub fn record_visit(c: &Connection, url: &str, title: &str, at: i64) -> Result<()> {
    let Some((url, host)) = clean(url) else { return Ok(()) };
    let existing: Option<(i64, i64)> =
        c.query_row("SELECT id, last_visit FROM history_pages WHERE url = ?1", [&url], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
    let page = match existing {
        Some((id, last)) => {
            if !title.is_empty() {
                c.execute("UPDATE history_pages SET title = ?2 WHERE id = ?1", params![id, title])?;
            }
            if at - last < SAME_VISIT_MS {
                return Ok(());
            }
            c.execute("UPDATE history_pages SET last_visit = ?2 WHERE id = ?1", params![id, at])?;
            id
        }
        None => {
            c.execute(
                "INSERT INTO history_pages (url, host, title, last_visit) VALUES (?1, ?2, ?3, ?4)",
                params![url, host, title, at],
            )?;
            c.last_insert_rowid()
        }
    };
    c.execute("INSERT INTO history_visits (page_id, at) VALUES (?1, ?2)", params![page, at])?;
    Ok(())
}

/// A page's title often arrives after the page has loaded.
pub fn set_title(c: &Connection, url: &str, title: &str) -> Result<()> {
    let Some((url, _)) = clean(url) else { return Ok(()) };
    if !title.is_empty() {
        c.execute("UPDATE history_pages SET title = ?2 WHERE url = ?1", params![url, title])?;
    }
    Ok(())
}

pub fn set_icon(c: &Connection, host: &str, icon: &str) -> Result<()> {
    if icon.len() <= MAX_ICON {
        c.execute("INSERT OR REPLACE INTO history_icons (host, icon) VALUES (?1, ?2)", params![host.to_ascii_lowercase(), icon])?;
    }
    Ok(())
}

/// Pages matching every word typed, best first. A word matches the address (without its scheme) or the title.
pub fn suggest(c: &Connection, query: &str, limit: usize, now: i64) -> Result<Vec<Suggestion>> {
    let words: Vec<String> = query.to_lowercase().split_whitespace().map(like).collect();
    if words.is_empty() {
        return Ok(Vec::new());
    }
    let mut sql = format!(
        "SELECT p.url, p.title, p.host, i.icon, {FRECENCY} AS score,
                CASE WHEN p.host LIKE ?2 ESCAPE '\\' OR p.host LIKE ?3 ESCAPE '\\' THEN 1 ELSE 0 END AS lead
         FROM history_pages p LEFT JOIN history_icons i ON i.host = p.host WHERE 1 = 1"
    );
    // ?1 is `now`, ?2 and ?3 the first word as a host start (with and without www.).
    let mut args: Vec<rusqlite::types::Value> = vec![
        now.into(),
        format!("{}%", words[0]).into(),
        format!("www.{}%", words[0]).into(),
    ];
    for w in &words {
        args.push(format!("%{w}%").into());
        let n = args.len();
        sql += &format!(" AND (p.url LIKE ?{n} ESCAPE '\\' OR p.title LIKE ?{n} ESCAPE '\\')");
    }
    sql += &format!(" ORDER BY lead DESC, score DESC, p.last_visit DESC LIMIT {}", limit * 3);
    let mut stmt = c.prepare(&sql)?;
    let rows = stmt.query_map(rusqlite::params_from_iter(args), |r| {
        Ok(Suggestion { url: r.get(0)?, title: r.get(1)?, host: r.get(2)?, icon: r.get(3)? })
    })?;
    // One row per address as the bar shows it: http/https and a trailing slash are the same page.
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for s in rows {
        let s = s?;
        if seen.insert(bare(&s.url).trim_end_matches('/').to_string()) {
            out.push(s);
            if out.len() == limit {
                break;
            }
        }
    }
    Ok(out)
}

/// Visits newest first, a page once per day (its latest visit that day), for the History panel.
/// Every word of `query` must match the address or the title. `before` (the `at` of the last row
/// already shown) pages on, and `tz_ms` is how far the user's clock is ahead of UTC, so a day ends at
/// their midnight and not Greenwich's.
pub fn list(c: &Connection, query: &str, before: Option<i64>, tz_ms: i64, limit: usize) -> Result<Vec<Visit>> {
    let mut sql = String::from(
        "SELECT p.url, p.title, p.host, i.icon, MAX(v.at) AS at
         FROM history_visits v JOIN history_pages p ON p.id = v.page_id LEFT JOIN history_icons i ON i.host = p.host WHERE 1 = 1",
    );
    let mut args: Vec<rusqlite::types::Value> = vec![tz_ms.into(), before.unwrap_or(i64::MAX).into()];
    for w in query.to_lowercase().split_whitespace().map(like) {
        args.push(format!("%{w}%").into());
        let n = args.len();
        sql += &format!(" AND (p.url LIKE ?{n} ESCAPE '\\' OR p.title LIKE ?{n} ESCAPE '\\')");
    }
    // HAVING, not WHERE, for the cursor: a page's day row is whole, never split between two pages of results.
    sql += &format!(" GROUP BY p.id, (v.at + ?1) / {DAY_MS} HAVING MAX(v.at) < ?2 ORDER BY at DESC LIMIT {limit}");
    let mut stmt = c.prepare(&sql)?;
    let rows = stmt.query_map(rusqlite::params_from_iter(args), |r| {
        Ok(Visit { url: r.get(0)?, title: r.get(1)?, host: r.get(2)?, icon: r.get(3)?, at: r.get(4)? })
    })?;
    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

/// The sites visited most, one row each (a site's home page when it's in history, else its best page).
/// What the address bar lists before anything is typed.
pub fn top_sites(c: &Connection, limit: usize, now: i64) -> Result<Vec<Suggestion>> {
    let sql = format!(
        "SELECT CASE WHEN p.host LIKE 'www.%' THEN substr(p.host, 5) ELSE p.host END AS site, SUM({FRECENCY}) AS score
         FROM history_pages p GROUP BY site ORDER BY score DESC, MAX(p.last_visit) DESC LIMIT {limit}"
    );
    let sites = c.prepare(&sql)?.query_map([now], |r| r.get::<_, String>(0))?.collect::<std::result::Result<Vec<_>, _>>()?;
    let page_sql = format!(
        "SELECT p.url, p.title, p.host, i.icon FROM history_pages p LEFT JOIN history_icons i ON i.host = p.host
         WHERE p.host = ?2 OR p.host = 'www.' || ?2
         ORDER BY (p.url IN ('https://' || p.host || '/', 'http://' || p.host || '/')) DESC, {FRECENCY} DESC LIMIT 1"
    );
    let mut out = Vec::new();
    for site in sites {
        let page = c
            .query_row(&page_sql, params![now, site], |r| Ok(Suggestion { url: r.get(0)?, title: r.get(1)?, host: r.get(2)?, icon: r.get(3)? }))
            .optional()?;
        out.extend(page);
    }
    Ok(out)
}

/// What to add after `typed` to finish an address in history, as the bar completes it: a site
/// (`git` -> `hub.com/`) while only a site is being typed, a full page address once there's a path.
pub fn autofill(c: &Connection, typed: &str, now: i64) -> Result<Option<String>> {
    let typed_bare = bare(typed);
    if typed_bare.is_empty() || typed.chars().any(char::is_whitespace) || typed_bare.contains(['?', '#']) {
        return Ok(None);
    }
    let pick = |rows: Vec<(String, i64)>| rows.into_iter().max_by_key(|(_, s)| *s).map(|(t, _)| t);
    if !typed_bare.contains('/') {
        // The site with the most visits whose name starts with what's typed.
        let sql = format!(
            "SELECT p.host, SUM({FRECENCY}) FROM history_pages p
             WHERE p.host LIKE ?2 ESCAPE '\\' OR p.host LIKE ?3 ESCAPE '\\'
             GROUP BY p.host ORDER BY 2 DESC LIMIT 20"
        );
        let like_start = format!("{}%", like(&typed_bare));
        let rows = c
            .prepare(&sql)?
            .query_map(params![now, like_start, format!("www.{like_start}")], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        // A host's own spelling decides whether `www.` was typed.
        let lower = typed.to_ascii_lowercase();
        let shown = lower.trim_start_matches("https://").trim_start_matches("http://");
        let typed_www = shown.starts_with("www.");
        let best = pick(
            rows.into_iter()
                .filter_map(|(host, score)| {
                    let name = if typed_www { host.clone() } else { host.strip_prefix("www.").unwrap_or(&host).to_string() };
                    name.starts_with(shown).then(|| (format!("{}/", &name[shown.len()..]), score))
                })
                .collect(),
        );
        return Ok(best);
    }
    // A page: its address without scheme or www, starting with what's typed.
    let sql = format!(
        "SELECT p.url, {FRECENCY} FROM history_pages p
         WHERE p.url LIKE ?2 ESCAPE '\\' OR p.url LIKE ?3 ESCAPE '\\' OR p.url LIKE ?4 ESCAPE '\\' OR p.url LIKE ?5 ESCAPE '\\'
         ORDER BY 2 DESC LIMIT 20"
    );
    let start = like(&typed_bare);
    let rows = c
        .prepare(&sql)?
        .query_map(
            params![now, format!("https://{start}%"), format!("http://{start}%"), format!("https://www.{start}%"), format!("http://www.{start}%")],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
        )?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let best = pick(
        rows.into_iter()
            .filter_map(|(url, score)| {
                let b = bare(&url);
                b.starts_with(&typed_bare).then(|| (b[typed_bare.len()..].to_string(), score))
            })
            .collect(),
    );
    Ok(best.filter(|rest| !rest.is_empty()))
}

pub fn forget(c: &Connection, url: &str) -> Result<()> {
    // The same page under either scheme, with or without www and a closing slash, is one row to the user.
    let target = bare(url);
    let target = target.trim_end_matches('/');
    for (id, page) in c.prepare("SELECT id, url FROM history_pages WHERE host LIKE ?1 ESCAPE '\\'")?
        .query_map([format!("%{}%", like(target.split('/').next().unwrap_or(target)))], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?
        .collect::<std::result::Result<Vec<_>, _>>()?
    {
        if bare(&page).trim_end_matches('/') == target {
            c.execute("DELETE FROM history_pages WHERE id = ?1", [id])?;
        }
    }
    Ok(())
}

/// Forgets visits since `since` (all of them when `None`), and any page left with none.
pub fn clear(c: &Connection, since: Option<i64>) -> Result<()> {
    match since {
        None => {
            c.execute_batch("DELETE FROM history_visits; DELETE FROM history_pages; DELETE FROM history_icons;")?;
        }
        Some(since) => {
            c.execute("DELETE FROM history_visits WHERE at >= ?1", [since])?;
            tidy(c)?;
        }
    }
    Ok(())
}

/// Drops visits older than `keep_days` (0 = forever) and pages and icons nothing refers to.
pub fn prune(c: &Connection, keep_days: u32, now: i64) -> Result<()> {
    if keep_days > 0 {
        c.execute("DELETE FROM history_visits WHERE at < ?1", [now - keep_days as i64 * DAY_MS])?;
        tidy(c)?;
    }
    Ok(())
}

/// Pages with no visit left go, their last-visit time follows what remains, and unused icons go.
fn tidy(c: &Connection) -> Result<()> {
    c.execute_batch(
        "DELETE FROM history_pages WHERE id NOT IN (SELECT DISTINCT page_id FROM history_visits);
         UPDATE history_pages SET last_visit = (SELECT MAX(at) FROM history_visits WHERE page_id = history_pages.id);
         DELETE FROM history_icons WHERE host NOT IN (SELECT DISTINCT host FROM history_pages);",
    )?;
    Ok(())
}

// ---------- the browser's side: called when a tab loads a page ----------

fn config_of(app: &AppHandle) -> HistoryConfig {
    app.state::<Arc<AppState>>().config().history
}

/// A tab finished loading `url`. Written off the main thread: the page must never wait on the database.
pub fn page_loaded(app: &AppHandle, url: String, title: String) {
    if !config_of(app).remember {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = app.state::<Arc<AppState>>().db(|c| record_visit(c, &url, &title, now_ms()));
    });
}

pub fn title_changed(app: &AppHandle, url: String, title: String) {
    if !config_of(app).remember {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = app.state::<Arc<AppState>>().db(|c| set_title(c, &url, &title));
    });
}

/// A page's icon, for the sites already in history (icons of pages never kept aren't stored).
pub fn icon_seen(app: &AppHandle, url: String, icon: String) {
    if !config_of(app).remember {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = app.state::<Arc<AppState>>().db(|c| match clean(&url) {
            Some((_, host)) => set_icon(c, &host, &icon),
            None => Ok(()),
        });
    });
}

/// At startup: forget what's older than the chosen time.
pub fn prune_on_start(app: &AppHandle) {
    let keep = config_of(app).keep_days;
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = app.state::<Arc<AppState>>().db(|c| prune(c, keep, now_ms()));
    });
}

// ---------- commands ----------

#[tauri::command(async)]
pub fn history_suggest(state: St<'_>, query: String, limit: u32) -> Result<Vec<Suggestion>> {
    if !state.config().history.suggest {
        return Ok(Vec::new());
    }
    state.db(|c| suggest(c, &query, limit.clamp(1, 20) as usize, now_ms()))
}

/// The History panel's list, a page of it at a time. It lists what's kept even with suggestions off.
#[tauri::command(async)]
pub fn history_list(state: St<'_>, query: String, before_ms: Option<i64>, tz_offset_ms: i64, limit: u32) -> Result<Vec<Visit>> {
    state.db(|c| list(c, &query, before_ms, tz_offset_ms.clamp(-DAY_MS, DAY_MS), limit.clamp(1, 200) as usize))
}

#[tauri::command(async)]
pub fn history_top(state: St<'_>, limit: u32) -> Result<Vec<Suggestion>> {
    if !state.config().history.suggest {
        return Ok(Vec::new());
    }
    state.db(|c| top_sites(c, limit.clamp(1, 20) as usize, now_ms()))
}

#[tauri::command(async)]
pub fn history_autofill(state: St<'_>, typed: String) -> Result<Option<String>> {
    if !state.config().history.autofill {
        return Ok(None);
    }
    state.db(|c| autofill(c, &typed, now_ms()))
}

#[tauri::command(async)]
pub fn history_forget(state: St<'_>, url: String) -> Result<()> {
    state.db(|c| forget(c, &url))
}

/// Clears history from `since_ms` on, or all of it.
#[tauri::command(async)]
pub fn history_clear(state: St<'_>, since_ms: Option<i64>) -> Result<()> {
    state.db(|c| clear(c, since_ms))
}

#[tauri::command(async)]
pub fn history_count(state: St<'_>) -> Result<u64> {
    state.db(|c| Ok(c.query_row("SELECT COUNT(*) FROM history_pages", [], |r| r.get::<_, i64>(0))? as u64))
}

#[tauri::command(async)]
pub fn save_history_config(state: St<'_>, history: HistoryConfig) -> Result<crate::config::Config> {
    let cfg = state.save_history_config(history)?;
    let keep = cfg.history.keep_days;
    state.db(|c| prune(c, keep, now_ms()))?;
    Ok(cfg)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        c.execute_batch(SCHEMA).unwrap();
        c
    }

    const NOW: i64 = 2_000_000_000_000;

    fn visit(c: &Connection, url: &str, title: &str, ago: i64) {
        record_visit(c, url, title, NOW - ago).unwrap();
    }

    #[test]
    fn the_panel_lists_a_page_once_a_day_newest_first_and_pages_on() {
        let c = db();
        // Two visits to one page on one day, 11 minutes apart (so both count), another page the day before.
        visit(&c, "https://example.com/a", "Alpha", 2 * DAY_MS);
        visit(&c, "https://example.com/b", "Beta", DAY_MS);
        visit(&c, "https://example.com/a", "Alpha", 30 * MIN_MS);
        visit(&c, "https://example.com/a", "Alpha", 19 * MIN_MS);
        let all = list(&c, "", None, 0, 50).unwrap();
        let shown: Vec<(&str, i64)> = all.iter().map(|v| (v.title.as_str(), NOW - v.at)).collect();
        assert_eq!(shown, [("Alpha", 19 * MIN_MS), ("Beta", DAY_MS), ("Alpha", 2 * DAY_MS)]);
        // The next page starts after the last row of this one.
        let next = list(&c, "", Some(all[0].at), 0, 50).unwrap();
        assert_eq!(next.len(), 2);
        assert_eq!(list(&c, "bet", None, 0, 50).unwrap().len(), 1);
        assert!(list(&c, "nothing", None, 0, 50).unwrap().is_empty());
    }

    #[test]
    fn only_ordinary_pages_are_kept() {
        let c = db();
        for url in ["about:blank", "file:///C:/x.html", "https://user:pw@example.com/", "javascript:alert(1)"] {
            visit(&c, url, "", 0);
        }
        visit(&c, "https://example.com/page#section", "Page", 0);
        let urls: Vec<String> = c.prepare("SELECT url FROM history_pages").unwrap().query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
        assert_eq!(urls, ["https://example.com/page"]);
    }

    #[test]
    fn a_quick_revisit_is_one_visit_and_a_later_one_is_another() {
        let c = db();
        visit(&c, "https://example.com/", "Example", 3 * DAY_MS);
        visit(&c, "https://example.com/", "Example", 3 * DAY_MS - MIN_MS);
        visit(&c, "https://example.com/", "Example", 0);
        let n: i64 = c.query_row("SELECT COUNT(*) FROM history_visits", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 2);
    }

    #[test]
    fn suggestions_need_every_word_and_favour_often_visited_sites() {
        let c = db();
        visit(&c, "https://github.com/", "GitHub", 0);
        visit(&c, "https://github.com/", "GitHub", 20 * DAY_MS);
        visit(&c, "https://gitlab.com/", "GitLab", 0);
        visit(&c, "https://news.example.com/git-tips", "Git tips", 0);
        let hits: Vec<_> = suggest(&c, "git", 5, NOW).unwrap().into_iter().map(|s| s.host).collect();
        assert_eq!(hits[0], "github.com", "the most visited site starting with the word is first");
        assert!(hits.contains(&"news.example.com".to_string()));
        assert!(suggest(&c, "git hub", 5, NOW).unwrap().iter().all(|s| s.host == "github.com"));
        assert!(suggest(&c, "100%", 5, NOW).unwrap().is_empty(), "% is a character, not a wildcard");
    }

    #[test]
    fn most_visited_is_one_row_per_site_led_by_its_home_page() {
        let c = db();
        visit(&c, "https://www.youtube.com/watch?v=1", "Video", DAY_MS);
        visit(&c, "https://www.youtube.com/", "YouTube", 2 * DAY_MS);
        visit(&c, "https://youtube.com/feed", "Feed", 3 * DAY_MS);
        visit(&c, "https://github.com/rust-lang/rust", "rust", 0);
        visit(&c, "https://old.example/", "Old", 200 * DAY_MS);
        let top = top_sites(&c, 2, NOW).unwrap();
        assert_eq!(top.iter().map(|s| s.url.as_str()).collect::<Vec<_>>(), ["https://www.youtube.com/", "https://github.com/rust-lang/rust"]);
        assert_eq!(top_sites(&c, 10, NOW).unwrap().len(), 3);
    }

    #[test]
    fn autofill_finishes_a_site_then_a_page() {
        let c = db();
        visit(&c, "https://www.youtube.com/watch?v=1", "Video", 0);
        visit(&c, "https://www.youtube.com/", "YouTube", 0);
        visit(&c, "https://yahoo.com/", "Yahoo", 20 * DAY_MS);
        assert_eq!(autofill(&c, "you", NOW).unwrap().as_deref(), Some("tube.com/"));
        assert_eq!(autofill(&c, "www.you", NOW).unwrap().as_deref(), Some("tube.com/"));
        assert_eq!(autofill(&c, "https://y", NOW).unwrap().as_deref(), Some("outube.com/"));
        assert_eq!(autofill(&c, "youtube.com/wa", NOW).unwrap().as_deref(), Some("tch?v=1"));
        assert_eq!(autofill(&c, "zzz", NOW).unwrap(), None);
        assert_eq!(autofill(&c, "you tube", NOW).unwrap(), None);
    }

    #[test]
    fn clearing_and_forgetting() {
        let c = db();
        visit(&c, "https://old.example/", "Old", 5 * DAY_MS);
        visit(&c, "https://new.example/", "New", MIN_MS);
        set_icon(&c, "new.example", "data:image/png;base64,AAAA").unwrap();
        clear(&c, Some(NOW - 60 * MIN_MS)).unwrap();
        let hosts: Vec<String> = c.prepare("SELECT host FROM history_pages").unwrap().query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
        assert_eq!(hosts, ["old.example"]);
        assert_eq!(c.query_row::<i64, _, _>("SELECT COUNT(*) FROM history_icons", [], |r| r.get(0)).unwrap(), 0);
        forget(&c, "http://www.old.example").unwrap();
        assert_eq!(c.query_row::<i64, _, _>("SELECT COUNT(*) FROM history_pages", [], |r| r.get(0)).unwrap(), 0);
    }

    #[test]
    fn retention_drops_old_visits_only() {
        let c = db();
        visit(&c, "https://old.example/", "Old", 40 * DAY_MS);
        visit(&c, "https://new.example/", "New", DAY_MS);
        prune(&c, 30, NOW).unwrap();
        let n: i64 = c.query_row("SELECT COUNT(*) FROM history_pages", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
        prune(&c, 0, NOW).unwrap();
        assert_eq!(c.query_row::<i64, _, _>("SELECT COUNT(*) FROM history_pages", [], |r| r.get(0)).unwrap(), 1);
    }
}
