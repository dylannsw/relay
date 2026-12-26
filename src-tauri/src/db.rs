//! Local SQLite cache. The UI always reads from here, so the inbox is instant
//! and works offline; sync keeps it up to date with Gmail.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use rusqlite::{params, params_from_iter, types::Value, Connection, OptionalExtension, Row};

use crate::error::{Error, Result};
use crate::models::{
    Account, Address, Attachment, FetchedBody, Folder, ListQuery, MessageDetail, MessageSummary,
    SavedDraft,
};
use crate::senders::SenderRow;

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS accounts (
    id            TEXT PRIMARY KEY,
    provider      TEXT NOT NULL,
    email         TEXT NOT NULL,
    display_name  TEXT NOT NULL DEFAULT '',
    label         TEXT NOT NULL DEFAULT 'Personal',
    color         TEXT NOT NULL,
    refresh_token BLOB,
    sync_state    TEXT,
    last_sync     INTEGER,
    last_error    TEXT,
    created_at    INTEGER NOT NULL,
    scopes         TEXT,
    calendar_sync  INTEGER,
    calendar_error TEXT,
    UNIQUE(provider, email)
);

CREATE TABLE IF NOT EXISTS messages (
    id              TEXT PRIMARY KEY,
    account_id      TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    remote_id       TEXT NOT NULL,
    thread_id       TEXT,
    from_name       TEXT NOT NULL DEFAULT '',
    from_email      TEXT NOT NULL DEFAULT '',
    to_list         TEXT NOT NULL DEFAULT '[]',
    cc_list         TEXT NOT NULL DEFAULT '[]',
    reply_to        TEXT NOT NULL DEFAULT '[]',
    subject         TEXT NOT NULL DEFAULT '',
    snippet         TEXT NOT NULL DEFAULT '',
    date            INTEGER NOT NULL,
    is_read         INTEGER NOT NULL DEFAULT 0,
    is_starred      INTEGER NOT NULL DEFAULT 0,
    has_attachments INTEGER NOT NULL DEFAULT 0,
    message_id_hdr  TEXT,
    references_hdr  TEXT,
    body_html       TEXT,
    body_text       TEXT,
    attachments     TEXT,
    folder          TEXT NOT NULL DEFAULT 'inbox'
);


CREATE TABLE IF NOT EXISTS calendars (
    id           TEXT PRIMARY KEY,
    account_id   TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    remote_id    TEXT NOT NULL,
    name         TEXT NOT NULL DEFAULT '',
    google_color TEXT NOT NULL DEFAULT '',
    access_role  TEXT NOT NULL DEFAULT 'reader',
    is_primary   INTEGER NOT NULL DEFAULT 0,
    time_zone    TEXT NOT NULL DEFAULT '',
    position     INTEGER NOT NULL DEFAULT 0,
    last_error   TEXT
);

CREATE TABLE IF NOT EXISTS events (
    id                 TEXT PRIMARY KEY,
    calendar_id        TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
    remote_id          TEXT NOT NULL,
    recurring_event_id TEXT,
    ical_uid           TEXT NOT NULL DEFAULT '',
    title              TEXT NOT NULL DEFAULT '',
    location           TEXT NOT NULL DEFAULT '',
    description        TEXT NOT NULL DEFAULT '',
    start_ms           INTEGER NOT NULL,
    end_ms             INTEGER NOT NULL,
    all_day            INTEGER NOT NULL DEFAULT 0,
    start_date         TEXT,
    end_date           TEXT,
    status             TEXT NOT NULL DEFAULT 'confirmed',
    my_response        TEXT,
    organizer          TEXT,
    attendees          TEXT NOT NULL DEFAULT '[]',
    html_link          TEXT NOT NULL DEFAULT '',
    meet_link          TEXT,
    can_edit           INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_events_time ON events(start_ms, end_ms);
CREATE INDEX IF NOT EXISTS idx_events_calendar ON events(calendar_id);

-- Calendars subscribed by URL (.ics feeds). `url` is encrypted like a refresh token.
CREATE TABLE IF NOT EXISTS feeds (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL DEFAULT '',
    url        BLOB NOT NULL,
    color      TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    last_sync  INTEGER,
    last_try   INTEGER,
    last_error TEXT
);

-- Same columns as events; feeds aren't accounts' calendars, so they get their own table.
CREATE TABLE IF NOT EXISTS feed_events (
    id                 TEXT PRIMARY KEY,
    calendar_id        TEXT NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
    remote_id          TEXT NOT NULL,
    recurring_event_id TEXT,
    ical_uid           TEXT NOT NULL DEFAULT '',
    title              TEXT NOT NULL DEFAULT '',
    location           TEXT NOT NULL DEFAULT '',
    description        TEXT NOT NULL DEFAULT '',
    start_ms           INTEGER NOT NULL,
    end_ms             INTEGER NOT NULL,
    all_day            INTEGER NOT NULL DEFAULT 0,
    start_date         TEXT,
    end_date           TEXT,
    status             TEXT NOT NULL DEFAULT 'confirmed',
    my_response        TEXT,
    organizer          TEXT,
    attendees          TEXT NOT NULL DEFAULT '[]',
    html_link          TEXT NOT NULL DEFAULT '',
    meet_link          TEXT,
    can_edit           INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_feed_events_time ON feed_events(start_ms, end_ms);
CREATE INDEX IF NOT EXISTS idx_feed_events_calendar ON feed_events(calendar_id);

-- Messages being written, kept on this PC only. `data` is the SavedDraft as JSON.
CREATE TABLE IF NOT EXISTS drafts (
    id         TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    updated_at INTEGER NOT NULL,
    data       TEXT NOT NULL
);
"#;

pub fn open(path: &Path) -> Result<Connection> {
    let conn = Connection::open(path)?;
    init(&conn)?;
    Ok(conn)
}

pub fn init(conn: &Connection) -> Result<()> {
    conn.query_row("PRAGMA journal_mode=WAL", [], |_| Ok(()))?;
    conn.execute_batch("PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL;")?;
    migrate_calendar_columns(conn)?;
    conn.execute_batch(SCHEMA)?;
    conn.execute_batch(crate::history::SCHEMA)?;
    conn.execute_batch(crate::browser::downloads::SCHEMA)?;
    migrate_folders(conn)?;
    remove_microsoft_accounts(conn)?;
    // Accounts still on a color from the original default palette move to the nearest
    // color in the current one. Colors picked by hand in Settings are left alone. Runs once.
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version < 1 {
        conn.execute_batch(
            "UPDATE accounts SET color = CASE lower(color)
                WHEN '#2563eb' THEN '#008dff' WHEN '#0891b2' THEN '#008dff'
                WHEN '#16a34a' THEN '#33c759' WHEN '#7c3aed' THEN '#6a42e1'
                WHEN '#ea580c' THEN '#df9147' WHEN '#ca8a04' THEN '#cf9943'
                WHEN '#db2777' THEN '#ee665a' WHEN '#dc2626' THEN '#ee665a'
             END
             WHERE lower(color) IN ('#2563eb','#0891b2','#16a34a','#7c3aed','#ea580c','#ca8a04','#db2777','#dc2626');
             PRAGMA user_version = 1;",
        )?;
    }
    Ok(())
}

/// Relay no longer supports Microsoft accounts. Deletes any an older version saved; their mail and
/// drafts go with them (ON DELETE CASCADE, so foreign keys must be on).
fn remove_microsoft_accounts(conn: &Connection) -> Result<()> {
    conn.execute("DELETE FROM accounts WHERE provider = 'microsoft'", [])?;
    Ok(())
}

/// Caches created before folders existed only hold inbox mail. Add the column and
/// forget each account's Gmail history position so the next sync is a full one that
/// also fills Archive, Trash and Spam.
fn migrate_folders(conn: &Connection) -> Result<()> {
    let has_folder: bool = conn
        .prepare("SELECT 1 FROM pragma_table_info('messages') WHERE name = 'folder'")?
        .exists([])?;
    if !has_folder {
        conn.execute_batch(
            "ALTER TABLE messages ADD COLUMN folder TEXT NOT NULL DEFAULT 'inbox';
             UPDATE accounts SET sync_state = NULL;",
        )?;
    }
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_messages_folder ON messages(account_id, folder, date DESC);
         -- All Inboxes and every other cross-account list: one folder, newest first, without
         -- walking the whole mailbox by date to find that folder's messages.
         CREATE INDEX IF NOT EXISTS idx_messages_folder_date ON messages(folder, date DESC);
         -- Sync finds, flags and prunes messages by the provider's id.
         CREATE INDEX IF NOT EXISTS idx_messages_remote ON messages(account_id, remote_id);
         -- Every list filters by folder, which the indexes above cover; these only slowed writes.
         DROP INDEX IF EXISTS idx_messages_date;
         DROP INDEX IF EXISTS idx_messages_account;",
    )?;
    Ok(())
}

/// Accounts tables from before Calendar lack the scope and calendar-sync columns. Runs
/// before SCHEMA, so on a fresh database the table doesn't exist yet and SCHEMA makes it whole.
fn migrate_calendar_columns(conn: &Connection) -> Result<()> {
    let has_table: bool = conn
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'accounts'")?
        .exists([])?;
    if !has_table {
        return Ok(());
    }
    for (col, ty) in [("scopes", "TEXT"), ("calendar_sync", "INTEGER"), ("calendar_error", "TEXT")] {
        let has: bool = conn
            .prepare("SELECT 1 FROM pragma_table_info('accounts') WHERE name = ?1")?
            .exists([col])?;
        if !has {
            conn.execute_batch(&format!("ALTER TABLE accounts ADD COLUMN {col} {ty};"))?;
        }
    }
    Ok(())
}

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

// ---------- accounts ----------

const ACCOUNT_COLS: &str = "a.id, a.email, a.display_name, a.label, a.color, a.last_sync, a.last_error,
     (SELECT COUNT(*) FROM messages m WHERE m.account_id = a.id AND m.folder = 'inbox' AND m.is_read = 0),
     a.scopes, a.calendar_sync, a.calendar_error";

fn row_to_account(r: &Row) -> rusqlite::Result<Account> {
    let last_error: Option<String> = r.get(6)?;
    Ok(Account {
        id: r.get(0)?,
        email: r.get(1)?,
        display_name: r.get(2)?,
        label: r.get(3)?,
        color: r.get(4)?,
        last_sync: r.get(5)?,
        signed_out: last_error.as_deref() == Some(Error::ReauthRequired.to_string().as_str()),
        last_error,
        unread_count: r.get(7)?,
        calendar_access: r
            .get::<_, Option<String>>(8)?
            .is_some_and(|s| crate::oauth::has_calendar_scopes(&s)),
        calendar_sync: r.get(9)?,
        calendar_error: r.get(10)?,
    })
}

pub fn list_accounts(c: &Connection) -> Result<Vec<Account>> {
    let mut stmt =
        c.prepare(&format!("SELECT {ACCOUNT_COLS} FROM accounts a ORDER BY a.created_at"))?;
    let rows = stmt.query_map([], row_to_account)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn get_account(c: &Connection, id: &str) -> Result<Account> {
    Ok(c.query_row(
        &format!("SELECT {ACCOUNT_COLS} FROM accounts a WHERE a.id = ?1"),
        [id],
        row_to_account,
    )?)
}

pub fn find_account(c: &Connection, email: &str) -> Result<Option<String>> {
    Ok(c.query_row(
        "SELECT id FROM accounts WHERE lower(email) = lower(?1)",
        [email],
        |r| r.get(0),
    )
    .optional()?)
}

pub fn account_count(c: &Connection) -> Result<usize> {
    let n: i64 = c.query_row("SELECT COUNT(*) FROM accounts", [], |r| r.get(0))?;
    Ok(n as usize)
}

pub fn insert_account(c: &Connection, a: &Account, refresh_token: &[u8]) -> Result<()> {
    c.execute(
        "INSERT INTO accounts (id, provider, email, display_name, label, color, refresh_token, created_at)
         VALUES (?1, 'google', ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            a.id,
            a.email,
            a.display_name,
            a.label,
            a.color,
            refresh_token,
            now_ms()
        ],
    )?;
    Ok(())
}

pub fn update_account_meta(c: &Connection, id: &str, label: &str, color: &str) -> Result<()> {
    c.execute(
        "UPDATE accounts SET label = ?2, color = ?3 WHERE id = ?1",
        params![id, label, color],
    )?;
    Ok(())
}

pub fn delete_account(c: &Connection, id: &str) -> Result<()> {
    c.execute("DELETE FROM messages WHERE account_id = ?1", [id])?;
    c.execute("DELETE FROM accounts WHERE id = ?1", [id])?;
    Ok(())
}

pub fn get_refresh_token(c: &Connection, id: &str) -> Result<Option<Vec<u8>>> {
    Ok(c.query_row(
        "SELECT refresh_token FROM accounts WHERE id = ?1",
        [id],
        |r| r.get(0),
    )?)
}

pub fn set_refresh_token(c: &Connection, id: &str, token: &[u8]) -> Result<()> {
    c.execute(
        "UPDATE accounts SET refresh_token = ?2 WHERE id = ?1",
        params![id, token],
    )?;
    Ok(())
}

/// After signing in again: what mail and the calendars couldn't do with the old sign-in no longer applies.
pub fn clear_errors(c: &Connection, id: &str) -> Result<()> {
    set_sync_result(c, id, None)?;
    c.execute("UPDATE accounts SET calendar_error = NULL WHERE id = ?1", [id])?;
    Ok(())
}

pub fn set_scopes(c: &Connection, id: &str, scopes: &str) -> Result<()> {
    c.execute("UPDATE accounts SET scopes = ?2 WHERE id = ?1", params![id, scopes])?;
    Ok(())
}

pub fn get_sync_state(c: &Connection, id: &str) -> Result<Option<String>> {
    Ok(c.query_row("SELECT sync_state FROM accounts WHERE id = ?1", [id], |r| r.get(0))?)
}

pub fn set_sync_state(c: &Connection, id: &str, state: Option<&str>) -> Result<()> {
    c.execute(
        "UPDATE accounts SET sync_state = ?2 WHERE id = ?1",
        params![id, state],
    )?;
    Ok(())
}

pub fn set_sync_result(c: &Connection, id: &str, error: Option<&str>) -> Result<()> {
    if error.is_none() {
        c.execute(
            "UPDATE accounts SET last_sync = ?2, last_error = NULL WHERE id = ?1",
            params![id, now_ms()],
        )?;
    } else {
        c.execute(
            "UPDATE accounts SET last_error = ?2 WHERE id = ?1",
            params![id, error],
        )?;
    }
    Ok(())
}

// ---------- messages ----------

const SUMMARY_COLS: &str = "id, account_id, remote_id, thread_id, from_name, from_email, to_list, cc_list,
     reply_to, subject, snippet, date, is_read, is_starred, has_attachments, message_id_hdr, references_hdr, folder";

fn addrs_to_json(list: &[Address]) -> String {
    serde_json::to_string(list).unwrap_or_else(|_| "[]".into())
}

fn addrs_from_json(s: &str) -> Vec<Address> {
    serde_json::from_str(s).unwrap_or_default()
}

fn row_to_summary(r: &Row) -> rusqlite::Result<MessageSummary> {
    Ok(MessageSummary {
        id: r.get(0)?,
        account_id: r.get(1)?,
        remote_id: r.get(2)?,
        thread_id: r.get(3)?,
        from: Address {
            name: r.get(4)?,
            email: r.get(5)?,
        },
        to: addrs_from_json(&r.get::<_, String>(6)?),
        cc: addrs_from_json(&r.get::<_, String>(7)?),
        reply_to: addrs_from_json(&r.get::<_, String>(8)?),
        subject: r.get(9)?,
        snippet: r.get(10)?,
        date: r.get(11)?,
        is_read: r.get(12)?,
        is_starred: r.get(13)?,
        has_attachments: r.get(14)?,
        message_id_hdr: r.get(15)?,
        references_hdr: r.get(16)?,
        folder: Folder::parse(&r.get::<_, String>(17)?),
    })
}

/// What `upsert_messages` did.
#[derive(Debug, Default)]
pub struct Upserted {
    /// Ids that weren't cached before.
    pub new: Vec<String>,
    /// Rows inserted or actually changed (an unchanged message isn't rewritten).
    pub changed: usize,
}

/// Inserts or refreshes message metadata (bodies are kept).
pub fn upsert_messages(c: &Connection, msgs: &[MessageSummary]) -> Result<Upserted> {
    let mut out = Upserted::default();
    let tx = c.unchecked_transaction()?;
    {
        let mut exists = tx.prepare_cached("SELECT 1 FROM messages WHERE id = ?1")?;
        let mut upsert = tx.prepare_cached(
            "INSERT INTO messages (id, account_id, remote_id, thread_id, from_name, from_email, to_list,
                 cc_list, reply_to, subject, snippet, date, is_read, is_starred, has_attachments,
                 message_id_hdr, references_hdr, folder)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
             ON CONFLICT(id) DO UPDATE SET
                 thread_id = excluded.thread_id, from_name = excluded.from_name,
                 from_email = excluded.from_email, to_list = excluded.to_list,
                 cc_list = excluded.cc_list, reply_to = excluded.reply_to,
                 subject = excluded.subject, snippet = excluded.snippet, date = excluded.date,
                 is_read = excluded.is_read, is_starred = excluded.is_starred,
                 has_attachments = excluded.has_attachments,
                 message_id_hdr = excluded.message_id_hdr, references_hdr = excluded.references_hdr,
                 folder = excluded.folder
             WHERE (thread_id, from_name, from_email, to_list, cc_list, reply_to, subject, snippet, date,
                    is_read, is_starred, has_attachments, message_id_hdr, references_hdr, folder)
                IS NOT (excluded.thread_id, excluded.from_name, excluded.from_email, excluded.to_list,
                    excluded.cc_list, excluded.reply_to, excluded.subject, excluded.snippet, excluded.date,
                    excluded.is_read, excluded.is_starred, excluded.has_attachments,
                    excluded.message_id_hdr, excluded.references_hdr, excluded.folder)",
        )?;
        for m in msgs {
            if !exists.exists([&m.id])? {
                out.new.push(m.id.clone());
            }
            out.changed += upsert.execute(params![
                m.id,
                m.account_id,
                m.remote_id,
                m.thread_id,
                m.from.name,
                m.from.email,
                addrs_to_json(&m.to),
                addrs_to_json(&m.cc),
                addrs_to_json(&m.reply_to),
                m.subject,
                m.snippet,
                m.date,
                m.is_read,
                m.is_starred,
                m.has_attachments,
                m.message_id_hdr,
                m.references_hdr,
                m.folder.as_str(),
            ])?;
        }
    }
    tx.commit()?;
    Ok(out)
}

/// Removes cached messages of an account whose remote id isn't in `keep`.
pub fn retain_messages(
    c: &Connection,
    account_id: &str,
    keep: &HashSet<String>,
) -> Result<usize> {
    let existing: Vec<String> = {
        let mut stmt = c.prepare(
            "SELECT remote_id FROM messages WHERE account_id = ?1",
        )?;
        let rows = stmt.query_map([account_id], |r| r.get(0))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let tx = c.unchecked_transaction()?;
    let mut removed = 0;
    {
        let mut del =
            tx.prepare_cached("DELETE FROM messages WHERE account_id = ?1 AND remote_id = ?2")?;
        for rid in existing.iter().filter(|r| !keep.contains(*r)) {
            removed += del.execute(params![account_id, rid])?;
        }
    }
    tx.commit()?;
    Ok(removed)
}

/// Folder, read and starred state of every cached message of an account, by remote id.
pub fn message_index(c: &Connection, account_id: &str) -> Result<HashMap<String, (Folder, bool, bool)>> {
    let mut stmt =
        c.prepare("SELECT remote_id, folder, is_read, is_starred FROM messages WHERE account_id = ?1")?;
    let rows = stmt.query_map([account_id], |r| {
        Ok((r.get::<_, String>(0)?, (Folder::parse(&r.get::<_, String>(1)?), r.get(2)?, r.get(3)?)))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Sets read and starred state by remote id: (remote id, read, starred). Returns rows changed.
pub fn set_flags(c: &Connection, account_id: &str, flags: &[(String, bool, bool)]) -> Result<usize> {
    let tx = c.unchecked_transaction()?;
    let mut changed = 0;
    {
        let mut upd = tx.prepare_cached(
            "UPDATE messages SET is_read = ?3, is_starred = ?4 WHERE account_id = ?1 AND remote_id = ?2",
        )?;
        for (rid, read, starred) in flags {
            changed += upd.execute(params![account_id, rid, read, starred])?;
        }
    }
    tx.commit()?;
    Ok(changed)
}

pub fn remote_exists(c: &Connection, account_id: &str, remote_id: &str) -> Result<bool> {
    let mut stmt =
        c.prepare_cached("SELECT 1 FROM messages WHERE account_id = ?1 AND remote_id = ?2")?;
    Ok(stmt.exists(params![account_id, remote_id])?)
}

/// Returns how many rows went (0 or 1).
pub fn delete_by_remote(c: &Connection, account_id: &str, remote_id: &str) -> Result<usize> {
    Ok(c.execute(
        "DELETE FROM messages WHERE account_id = ?1 AND remote_id = ?2",
        params![account_id, remote_id],
    )?)
}

/// Records a move to another folder.
pub fn set_folder(c: &Connection, id: &str, folder: Folder) -> Result<()> {
    c.execute("UPDATE messages SET folder = ?2 WHERE id = ?1", params![id, folder.as_str()])?;
    Ok(())
}

pub fn set_read(c: &Connection, id: &str, read: bool) -> Result<()> {
    c.execute("UPDATE messages SET is_read = ?2 WHERE id = ?1", params![id, read])?;
    Ok(())
}

pub fn set_starred(c: &Connection, id: &str, starred: bool) -> Result<()> {
    c.execute(
        "UPDATE messages SET is_starred = ?2 WHERE id = ?1",
        params![id, starred],
    )?;
    Ok(())
}

/// The WHERE clause shared by the message list and the sender groups. `None` means the
/// query can match nothing (an empty account or sender list).
fn message_filter(q: &ListQuery) -> Option<(String, Vec<Value>)> {
    let mut sql = String::from(" WHERE folder = ?");
    let mut args: Vec<Value> = vec![Value::Text(q.folder.as_str().into())];

    if let Some(ids) = &q.account_ids {
        if ids.is_empty() {
            return None;
        }
        sql.push_str(" AND account_id IN (");
        sql.push_str(&vec!["?"; ids.len()].join(","));
        sql.push(')');
        args.extend(ids.iter().cloned().map(Value::Text));
    }
    if let Some(emails) = &q.from_emails {
        if emails.is_empty() {
            return None;
        }
        sql.push_str(" AND lower(from_email) IN (");
        sql.push_str(&vec!["?"; emails.len()].join(","));
        sql.push(')');
        args.extend(emails.iter().map(|e| Value::Text(e.to_lowercase())));
    }
    if q.unread_only {
        sql.push_str(" AND is_read = 0");
    }
    if q.starred_only {
        sql.push_str(" AND is_starred = 1");
    }
    if let Some(term) = q.search.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let escaped = term
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        let pattern = format!("%{escaped}%");
        sql.push_str(
            " AND (subject LIKE ? ESCAPE '\\' OR from_name LIKE ? ESCAPE '\\'
                  OR from_email LIKE ? ESCAPE '\\' OR snippet LIKE ? ESCAPE '\\'
                  OR to_list LIKE ? ESCAPE '\\')",
        );
        for _ in 0..5 {
            args.push(Value::Text(pattern.clone()));
        }
    }
    Some((sql, args))
}

pub fn list_messages(c: &Connection, q: &ListQuery) -> Result<Vec<MessageSummary>> {
    let Some((filter, mut args)) = message_filter(q) else {
        return Ok(Vec::new());
    };
    let sql = format!("SELECT {SUMMARY_COLS} FROM messages{filter} ORDER BY date DESC LIMIT ? OFFSET ?");
    // No upper bound: the list is virtualized and loads 200 at a time as it scrolls, and a
    // refresh asks for exactly as many rows as are already loaded.
    args.push(Value::Integer(q.limit.unwrap_or(200) as i64));
    args.push(Value::Integer(q.offset.unwrap_or(0) as i64));

    let mut stmt = c.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(args), row_to_summary)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// How many synced messages the query matches in all (its limit and offset are ignored).
pub fn count_messages(c: &Connection, q: &ListQuery) -> Result<u64> {
    let Some((filter, args)) = message_filter(q) else {
        return Ok(0);
    };
    let sql = format!("SELECT COUNT(*) FROM messages{filter}");
    Ok(c.query_row(&sql, params_from_iter(args), |r| r.get::<_, i64>(0))? as u64)
}

/// What the Senders view groups: sender and subject of every synced message matching the
/// query (its limit is ignored), newest first.
pub fn sender_rows(c: &Connection, q: &ListQuery) -> Result<Vec<SenderRow>> {
    let Some((filter, args)) = message_filter(q) else {
        return Ok(Vec::new());
    };
    let sql = format!(
        "SELECT from_name, from_email, subject, date, is_read FROM messages{filter} ORDER BY date DESC"
    );
    let mut stmt = c.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(args), |r| {
        Ok(SenderRow {
            name: r.get(0)?,
            email: r.get(1)?,
            subject: r.get(2)?,
            date: r.get(3)?,
            is_read: r.get(4)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Email addresses of every account, to tell the user's own domains from outside senders.
pub fn account_emails(c: &Connection) -> Result<Vec<String>> {
    let mut stmt = c.prepare("SELECT email FROM accounts")?;
    let rows = stmt.query_map([], |r| r.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn get_summary(c: &Connection, id: &str) -> Result<MessageSummary> {
    Ok(c.query_row(
        &format!("SELECT {SUMMARY_COLS} FROM messages WHERE id = ?1"),
        [id],
        row_to_summary,
    )?)
}

pub fn get_detail(c: &Connection, id: &str) -> Result<MessageDetail> {
    let summary = get_summary(c, id)?;
    let (body_html, body_text, attachments): (Option<String>, Option<String>, Option<String>) = c
        .query_row(
            "SELECT body_html, body_text, attachments FROM messages WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
    let attachments: Vec<Attachment> = attachments
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    Ok(MessageDetail {
        summary,
        body_html,
        body_text,
        attachments,
    })
}

pub fn set_body(c: &Connection, id: &str, body: &FetchedBody) -> Result<()> {
    // Store an empty string rather than NULL so we don't refetch empty messages.
    let text = match (&body.html, &body.text) {
        (None, None) => Some(String::new()),
        _ => body.text.clone(),
    };
    c.execute(
        "UPDATE messages SET body_html = ?2, body_text = ?3, attachments = ?4 WHERE id = ?1",
        params![
            id,
            body.html,
            text,
            serde_json::to_string(&body.attachments)?
        ],
    )?;
    Ok(())
}

// ---------- drafts ----------

/// Every saved draft, most recently edited first.
pub fn list_drafts(c: &Connection) -> Result<Vec<SavedDraft>> {
    let mut stmt = c.prepare("SELECT data FROM drafts ORDER BY updated_at DESC")?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
    let mut out = Vec::new();
    for data in rows {
        // A row that no longer parses (an older shape) is skipped rather than failing the list.
        if let Ok(d) = serde_json::from_str::<SavedDraft>(&data?) {
            out.push(d);
        }
    }
    Ok(out)
}

/// Inserts or replaces a draft; a new one (empty id) gets an id. Returns it as saved.
pub fn save_draft(c: &Connection, mut d: SavedDraft) -> Result<SavedDraft> {
    if d.id.is_empty() {
        d.id = uuid::Uuid::new_v4().to_string();
    }
    d.updated_at = now_ms();
    c.execute(
        "INSERT INTO drafts (id, account_id, updated_at, data) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(id) DO UPDATE SET account_id = excluded.account_id,
             updated_at = excluded.updated_at, data = excluded.data",
        params![d.id, d.account_id, d.updated_at, serde_json::to_string(&d)?],
    )?;
    Ok(d)
}

pub fn delete_draft(c: &Connection, id: &str) -> Result<()> {
    c.execute("DELETE FROM drafts WHERE id = ?1", params![id])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        c.execute_batch(SCHEMA).unwrap();
        c
    }

    fn account(id: &str, email: &str) -> Account {
        Account {
            id: id.into(),
            email: email.into(),
            display_name: String::new(),
            label: "Personal".into(),
            color: "#2563eb".into(),
            unread_count: 0,
            last_sync: None,
            last_error: None,
            signed_out: false,
            calendar_access: false,
            calendar_sync: None,
            calendar_error: None,
        }
    }

    #[test]
    fn only_an_expired_sign_in_counts_as_signed_out() {
        let c = test_db();
        insert_account(&c, &account("a1", "me@gmail.com"), b"x").unwrap();
        let signed_out = |error: Option<&str>| {
            set_sync_result(&c, "a1", error).unwrap();
            get_account(&c, "a1").unwrap().signed_out
        };
        assert!(signed_out(Some(&Error::ReauthRequired.to_string())));
        assert!(!signed_out(Some("Network error: timed out")));
        assert!(!signed_out(None));
    }

    #[test]
    fn signing_in_again_clears_both_errors() {
        let c = test_db();
        insert_account(&c, &account("a1", "me@gmail.com"), b"x").unwrap();
        c.execute("UPDATE accounts SET last_error = 'expired', calendar_error = 'expired' WHERE id = 'a1'", []).unwrap();
        clear_errors(&c, "a1").unwrap();
        let a = get_account(&c, "a1").unwrap();
        assert!(a.last_error.is_none() && a.calendar_error.is_none());
    }

    #[test]
    fn indexes_and_sets_flags_by_remote_id() {
        let c = test_db();
        insert_account(&c, &account("a1", "me@gmail.com"), b"x").unwrap();
        upsert_messages(&c, &[msg("a1", "m1", 1, false, "One"), msg("a1", "m2", 2, true, "Two")]).unwrap();
        set_flags(&c, "a1", &[("m1".into(), true, true)]).unwrap();
        let idx = message_index(&c, "a1").unwrap();
        assert_eq!(idx["m1"], (Folder::Inbox, true, true));
        assert_eq!(idx["m2"], (Folder::Inbox, true, false));
    }

    fn msg(account_id: &str, remote: &str, date: i64, read: bool, subject: &str) -> MessageSummary {
        MessageSummary {
            id: crate::models::local_id(account_id, remote),
            account_id: account_id.into(),
            remote_id: remote.into(),
            subject: subject.into(),
            from: Address {
                name: "Ann".into(),
                email: "ann@example.com".into(),
            },
            date,
            is_read: read,
            ..Default::default()
        }
    }

    #[test]
    fn unified_listing_filters_and_counts() {
        let c = test_db();
        insert_account(&c, &account("a1", "me@gmail.com"), b"x").unwrap();
        insert_account(&c, &account("a2", "me@school.edu"), b"y").unwrap();

        let new = upsert_messages(
            &c,
            &[
                msg("a1", "m1", 100, false, "Lunch?"),
                msg("a2", "m2", 300, true, "Exam schedule"),
                msg("a1", "m3", 200, true, "100% off_sale"),
            ],
        )
        .unwrap();
        assert_eq!(new.new.len(), 3);
        assert_eq!(new.changed, 3);

        // Re-upserting reports nothing new and keeps a single row.
        let again = upsert_messages(&c, &[msg("a1", "m1", 100, true, "Lunch?")]).unwrap();
        assert!(again.new.is_empty());
        assert_eq!(again.changed, 1, "read state changed");
        // The same message again leaves the row alone.
        let same = upsert_messages(&c, &[msg("a1", "m1", 100, true, "Lunch?")]).unwrap();
        assert_eq!(same.changed, 0);

        let all = list_messages(&c, &ListQuery::default()).unwrap();
        assert_eq!(
            all.iter().map(|m| m.remote_id.as_str()).collect::<Vec<_>>(),
            vec!["m2", "m3", "m1"],
            "sorted newest first across accounts"
        );
        assert!(all.iter().find(|m| m.remote_id == "m1").unwrap().is_read);

        let only_a2 = list_messages(
            &c,
            &ListQuery {
                account_ids: Some(vec!["a2".into()]),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(only_a2.len(), 1);

        let search = list_messages(
            &c,
            &ListQuery {
                search: Some("100%".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(search.len(), 1, "LIKE wildcards in the search term are escaped");

        set_read(&c, "a2:m2", false).unwrap();
        let accts = list_accounts(&c).unwrap();
        assert_eq!(accts.iter().find(|a| a.id == "a2").unwrap().unread_count, 1);

        let keep: HashSet<String> = ["m3".to_string()].into_iter().collect();
        assert_eq!(retain_messages(&c, "a1", &keep).unwrap(), 1);
        assert_eq!(list_messages(&c, &ListQuery::default()).unwrap().len(), 2);

        delete_account(&c, "a1").unwrap();
        assert_eq!(list_messages(&c, &ListQuery::default()).unwrap().len(), 1);
    }

    #[test]
    fn folders() {
        let c = test_db();
        insert_account(&c, &account("a1", "me@gmail.com"), b"x").unwrap();
        upsert_messages(&c, &[msg("a1", "m1", 1, false, "One"), msg("a1", "m2", 2, false, "Two")]).unwrap();
        let in_folder = |f: Folder| {
            list_messages(&c, &ListQuery { folder: f, ..Default::default() })
                .unwrap()
                .into_iter()
                .map(|m| m.id)
                .collect::<Vec<_>>()
        };
        assert_eq!(in_folder(Folder::Inbox).len(), 2);
        // The count ignores paging: it's the whole folder, however few rows are loaded.
        let one_row = ListQuery { limit: Some(1), ..Default::default() };
        assert_eq!(list_messages(&c, &one_row).unwrap().len(), 1);
        assert_eq!(count_messages(&c, &one_row).unwrap(), 2);
        assert_eq!(count_messages(&c, &ListQuery { folder: Folder::Spam, ..Default::default() }).unwrap(), 0);

        // A move keeps the id and changes the folder. Unread counts only cover the inbox.
        set_folder(&c, "a1:m1", Folder::Archive).unwrap();
        assert_eq!(in_folder(Folder::Inbox), vec!["a1:m2"]);
        assert_eq!(in_folder(Folder::Archive), vec!["a1:m1"]);
        assert_eq!(list_accounts(&c).unwrap()[0].unread_count, 1);

    }

    #[test]
    fn removes_microsoft_accounts_and_their_mail() {
        let c = test_db();
        insert_account(&c, &account("a1", "me@gmail.com"), b"x").unwrap();
        insert_account(&c, &account("a2", "me@outlook.com"), b"x").unwrap();
        c.execute("UPDATE accounts SET provider = 'microsoft' WHERE id = 'a2'", []).unwrap();
        upsert_messages(&c, &[msg("a1", "m1", 1, false, "One"), msg("a2", "m2", 2, false, "Two")]).unwrap();
        c.execute("INSERT INTO drafts (id, account_id, updated_at, data) VALUES ('d1', 'a1', 1, '{}'), ('d2', 'a2', 1, '{}')", [])
            .unwrap();

        // Twice: it runs at every start.
        init(&c).unwrap();
        init(&c).unwrap();
        let ids = |sql: &str| -> Vec<String> {
            c.prepare(sql).unwrap().query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect()
        };
        assert_eq!(ids("SELECT id FROM accounts"), vec!["a1"]);
        assert_eq!(ids("SELECT id FROM messages"), vec!["a1:m1"]);
        assert_eq!(ids("SELECT id FROM drafts"), vec!["d1"]);
    }

    #[test]
    fn upgrades_cache_without_folders() {
        let c = Connection::open_in_memory().unwrap();
        // The pre-folder schema: no folder column, and a saved Gmail history position.
        let old = SCHEMA.replace(",\n    folder          TEXT NOT NULL DEFAULT 'inbox'", "");
        assert!(!old.contains("folder"));
        c.execute_batch(&old).unwrap();
        insert_account(&c, &account("a1", "me@gmail.com"), b"x").unwrap();
        set_sync_state(&c, "a1", Some("12345")).unwrap();
        c.execute(
            "INSERT INTO messages (id, account_id, remote_id, date) VALUES ('a1:m1', 'a1', 'm1', 1)",
            [],
        )
        .unwrap();

        init(&c).unwrap();
        let inbox = list_messages(&c, &ListQuery::default()).unwrap();
        assert_eq!(inbox.len(), 1);
        assert_eq!(inbox[0].folder, Folder::Inbox);
        assert_eq!(get_sync_state(&c, "a1").unwrap(), None, "forces a full sync");
        init(&c).unwrap(); // running again is harmless
    }

    #[test]
    fn body_is_cached() {
        let c = test_db();
        insert_account(&c, &account("a1", "me@gmail.com"), b"x").unwrap();
        upsert_messages(&c, &[msg("a1", "m1", 1, false, "Hi")]).unwrap();
        assert!(!get_detail(&c, "a1:m1").unwrap().has_body());
        set_body(
            &c,
            "a1:m1",
            &FetchedBody {
                html: Some("<p>hi</p>".into()),
                text: None,
                attachments: vec![Attachment {
                    id: "att".into(),
                    name: "a.pdf".into(),
                    mime_type: "application/pdf".into(),
                    size: 10,
                }],
            },
        )
        .unwrap();
        let d = get_detail(&c, "a1:m1").unwrap();
        assert_eq!(d.body_html.as_deref(), Some("<p>hi</p>"));
        assert_eq!(d.attachments.len(), 1);
    }
}
