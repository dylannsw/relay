//! Projects and sessions, in their own SQLite file (`agent.db`) so a busy session never waits on
//! mail sync for the database. Only each session's settings are kept here. Its history is read from
//! the file Claude Code saves, the same one the Claude app and the CLI read, so a conversation looks
//! the same everywhere and goes when Claude Code cleans it up.

use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};

use super::types::{Item, ItemBody, Mode, Project, Provider, Session};
use crate::error::Result;

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS projects (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    path       TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    id         TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title      TEXT NOT NULL,
    mode       TEXT NOT NULL,
    plan       INTEGER NOT NULL,
    started    INTEGER NOT NULL,
    model      TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    from_claude INTEGER NOT NULL DEFAULT 0,
    renamed    INTEGER NOT NULL DEFAULT 0,
    hidden     INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS turn_changes (
    id         TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    files      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS turn_changes_by_session ON turn_changes(session_id, created_at);
CREATE INDEX IF NOT EXISTS sessions_by_project ON sessions(project_id, updated_at DESC);
"#;

pub fn open(path: &Path) -> Result<Connection> {
    let conn = Connection::open(path)?;
    conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;")?;
    conn.execute_batch(SCHEMA)?;
    // Columns added since the first agent.db.
    // Which agent runs it, and Codex's id for its thread.
    for (column, kind) in [("provider", "TEXT NOT NULL DEFAULT 'claude'"), ("thread_id", "TEXT")] {
        let has: bool = conn.prepare("SELECT 1 FROM pragma_table_info('sessions') WHERE name = ?1")?.exists([column])?;
        if !has {
            conn.execute_batch(&format!("ALTER TABLE sessions ADD COLUMN {column} {kind};"))?;
        }
    }
    for column in ["from_claude", "renamed", "hidden"] {
        let has: bool = conn.prepare("SELECT 1 FROM pragma_table_info('sessions') WHERE name = ?1")?.exists([column])?;
        if !has {
            conn.execute_batch(&format!("ALTER TABLE sessions ADD COLUMN {column} INTEGER NOT NULL DEFAULT 0;"))?;
        }
    }
    // `added`: the project is in Relay's list, because you added its folder or imported a chat that
    // ran there. It stays in it even with no sessions left.
    // `removed_at`: when you removed it from the list. Only `list_project` puts it back.
    for (column, kind) in [("added", "INTEGER NOT NULL DEFAULT 0"), ("removed_at", "INTEGER")] {
        let has: bool = conn.prepare("SELECT 1 FROM pragma_table_info('projects') WHERE name = ?1")?.exists([column])?;
        if !has {
            conn.execute_batch(&format!("ALTER TABLE projects ADD COLUMN {column} {kind};"))?;
        }
    }
    // The project before and after each turn, as git trees (git::Snapshots).
    for column in ["from_tree", "to_tree"] {
        let has: bool = conn.prepare("SELECT 1 FROM pragma_table_info('turn_changes') WHERE name = ?1")?.exists([column])?;
        if !has {
            conn.execute_batch(&format!("ALTER TABLE turn_changes ADD COLUMN {column} TEXT;"))?;
        }
    }
    // Relay's own copy of each conversation, from before history was read from Claude Code's files.
    conn.execute_batch("DROP TABLE IF EXISTS items;")?;
    Ok(conn)
}

pub fn projects(conn: &Connection) -> Result<Vec<Project>> {
    let mut stmt = conn.prepare("SELECT id, name, path, created_at FROM projects ORDER BY name COLLATE NOCASE")?;
    let rows = stmt.query_map([], |r| {
        Ok(Project { id: r.get(0)?, name: r.get(1)?, path: r.get(2)?, created_at: r.get(3)? })
    })?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

pub fn project(conn: &Connection, id: &str) -> Result<Project> {
    Ok(conn.query_row("SELECT id, name, path, created_at FROM projects WHERE id = ?1", [id], |r| {
        Ok(Project { id: r.get(0)?, name: r.get(1)?, path: r.get(2)?, created_at: r.get(3)? })
    })?)
}

pub fn project_by_path(conn: &Connection, path: &str) -> Result<Option<Project>> {
    Ok(conn
        .query_row("SELECT id, name, path, created_at FROM projects WHERE path = ?1", [path], |r| {
            Ok(Project { id: r.get(0)?, name: r.get(1)?, path: r.get(2)?, created_at: r.get(3)? })
        })
        .optional()?)
}

pub fn insert_project(conn: &Connection, p: &Project) -> Result<()> {
    conn.execute(
        "INSERT INTO projects (id, name, path, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![p.id, p.name, p.path, p.created_at],
    )?;
    Ok(())
}

/// Puts a project in Relay's list (again, if you had removed it).
pub fn list_project(conn: &Connection, id: &str) -> Result<()> {
    conn.execute("UPDATE projects SET added = 1, removed_at = NULL WHERE id = ?1", [id])?;
    Ok(())
}

/// Takes a project off the list, keeping its row (and its sessions' settings) in case it's added
/// again.
pub fn remove_project(conn: &Connection, id: &str, at: i64) -> Result<()> {
    conn.execute("UPDATE projects SET removed_at = ?2 WHERE id = ?1", params![id, at])?;
    Ok(())
}

/// Each project's place in the list: (listed, removed at).
pub fn project_states(conn: &Connection) -> Result<std::collections::HashMap<String, (bool, Option<i64>)>> {
    let mut stmt = conn.prepare("SELECT id, added, removed_at FROM projects")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, (r.get::<_, bool>(1)?, r.get::<_, Option<i64>>(2)?))))?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

/// Whether the one-time move to folders you add (dropping those unused for 30 days) has run.
pub fn pruned_projects(conn: &Connection) -> Result<bool> {
    Ok(conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? >= 1)
}

pub fn mark_pruned_projects(conn: &Connection) -> Result<()> {
    conn.execute_batch("PRAGMA user_version = 1;")?;
    Ok(())
}

/// Once (version 2): forgets every session Relay had, its own and the Claude app's it listed or
/// hid, so Relay starts from only what's started or imported after. The conversations themselves
/// are Claude Code's and Codex's files, untouched.
pub fn clear_sessions_once(conn: &Connection) -> Result<()> {
    if conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? >= 2 {
        return Ok(());
    }
    conn.execute_batch("DELETE FROM sessions; DELETE FROM turn_changes; PRAGMA user_version = 2;")?;
    Ok(())
}

fn session_row(r: &rusqlite::Row) -> rusqlite::Result<Session> {
    Ok(Session {
        id: r.get(0)?,
        project_id: r.get(1)?,
        title: r.get(2)?,
        mode: Mode::parse(&r.get::<_, String>(3)?),
        plan: r.get(4)?,
        started: r.get(5)?,
        model: r.get(6)?,
        effort: None,
        created_at: r.get(7)?,
        updated_at: r.get(8)?,
        from_claude: r.get(9)?,
        renamed: r.get(10)?,
        hidden: r.get(11)?,
        provider: Provider::parse(&r.get::<_, String>(12)?),
        thread_id: r.get(13)?,
        live: false,
        running: false,
        waiting: 0, busy_elsewhere: false, reading_changes: false, context: None,
       
        origin: None,
    })
}

const SESSION_COLS: &str = "id, project_id, title, mode, plan, started, model, created_at, updated_at, from_claude, renamed, hidden, provider, thread_id";

pub fn sessions(conn: &Connection) -> Result<Vec<Session>> {
    let mut stmt = conn.prepare(&format!("SELECT {SESSION_COLS} FROM sessions ORDER BY updated_at DESC"))?;
    let rows = stmt.query_map([], session_row)?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

pub fn session(conn: &Connection, id: &str) -> Result<Session> {
    Ok(conn.query_row(&format!("SELECT {SESSION_COLS} FROM sessions WHERE id = ?1"), [id], session_row)?)
}

pub fn save_session(conn: &Connection, s: &Session) -> Result<()> {
    conn.execute(
        "INSERT INTO sessions (id, project_id, title, mode, plan, started, model, created_at, updated_at, from_claude, renamed, hidden, provider, thread_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
         ON CONFLICT(id) DO UPDATE SET title = ?3, mode = ?4, plan = ?5, started = ?6, model = ?7, updated_at = ?9,
           renamed = ?11, hidden = ?12, provider = ?13, thread_id = ?14",
        params![
            s.id, s.project_id, s.title, s.mode.as_str(), s.plan, s.started, s.model, s.created_at, s.updated_at, s.from_claude,
            s.renamed, s.hidden, s.provider.as_str(), s.thread_id
        ],
    )?;
    Ok(())
}

pub fn delete_session(conn: &Connection, id: &str) -> Result<()> {
    conn.execute("DELETE FROM turn_changes WHERE session_id = ?1", [id])?;
    conn.execute("DELETE FROM sessions WHERE id = ?1", [id])?;
    Ok(())
}

/// A turn's changed files (an `ItemBody::Changes` item), kept because Claude Code's file doesn't
/// have them.
pub fn save_changes(conn: &Connection, item: &Item) -> Result<()> {
    let ItemBody::Changes { files, snapshots } = &item.body else { return Ok(()) };
    let (from, to) = snapshots.as_ref().map(|s| (&s.from, &s.to)).unzip();
    conn.execute(
        "INSERT OR REPLACE INTO turn_changes (id, session_id, created_at, files, from_tree, to_tree) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        rusqlite::params![item.id, item.session_id, item.created_at, serde_json::to_string(files).unwrap_or_default(), from, to],
    )?;
    Ok(())
}

/// Forgets the changed-files cards from `since` (ms) on, after the conversation is rewound past them.
pub fn delete_changes_since(conn: &Connection, session_id: &str, since: i64) -> Result<()> {
    conn.execute("DELETE FROM turn_changes WHERE session_id = ?1 AND created_at >= ?2", rusqlite::params![session_id, since])?;
    Ok(())
}

pub fn changes(conn: &Connection, session_id: &str) -> Result<Vec<Item>> {
    let mut st = conn.prepare("SELECT id, created_at, files, from_tree, to_tree FROM turn_changes WHERE session_id = ?1 ORDER BY created_at")?;
    let rows = st.query_map([session_id], |r| {
        let trees = r.get::<_, Option<String>>(3)?.zip(r.get::<_, Option<String>>(4)?);
        Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?, trees))
    })?;
    Ok(rows
        .filter_map(|r| r.ok())
        .filter_map(|(id, created_at, files, trees)| {
            let files = serde_json::from_str(&files).ok()?;
            let snapshots = trees.map(|(from, to)| super::git::Snapshots { from, to });
            Some(Item { id, session_id: session_id.into(), seq: 0, created_at, body: ItemBody::Changes { files, snapshots } })
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::super::git::Snapshots;
    use super::*;

    /// A turn's snapshots are kept with its files. Turns saved before Relay kept them still open.
    #[test]
    fn turns_keep_their_snapshots() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("agent.db");
        let old = Connection::open(&path).unwrap();
        old.execute_batch(
            "CREATE TABLE turn_changes (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, created_at INTEGER NOT NULL, files TEXT NOT NULL);
             INSERT INTO turn_changes VALUES ('old', 's', 1, '[]');",
        )
        .unwrap();
        drop(old);

        let conn = open(&path).unwrap();
        let turn = Snapshots { from: "a".repeat(40), to: "b".repeat(40) };
        let body = ItemBody::Changes { files: vec![], snapshots: Some(turn.clone()) };
        save_changes(&conn, &Item { id: "new".into(), session_id: "s".into(), seq: 0, created_at: 2, body }).unwrap();
        drop(conn);

        let kept: Vec<_> = changes(&open(&path).unwrap(), "s")
            .unwrap()
            .into_iter()
            .map(|i| match i.body {
                ItemBody::Changes { snapshots, .. } => (i.id, snapshots),
                _ => unreachable!(),
            })
            .collect();
        assert_eq!(kept, [("old".to_string(), None), ("new".to_string(), Some(turn))]);
    }
}
