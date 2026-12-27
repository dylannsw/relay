//! The Code page's backend: Claude Code, Codex and Gemini sessions, run by the `claude`, `codex`
//! and `agy` (Antigravity) CLIs installed on this PC with their own logins. One process per open
//! session. `claude.rs`, `codex.rs` and `gemini.rs` know each one's format; this file runs the
//! processes and tells the UI. Relay's projects and sessions are kept in agent.db (`store.rs`);
//! chats started in the Claude app, Codex or Antigravity join the list only when imported.
//!
//! History comes from the file each CLI saves for a conversation, the same one its desktop app
//! reads and writes, so a conversation looks the same in both. While a session runs in Relay, it
//! is shown from the live output instead, then read from the file again once the process ends. A
//! watcher notices when one of Relay's sessions changes elsewhere.
//!
//! A process ends 2 minutes after its last turn (each one holds about 240 MB) and the next message
//! starts it again with `--resume`. All of them end when Relay quits.

mod claude;
mod codex;
mod gemini;
pub mod git;
mod store;
mod types;

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use rusqlite::Connection;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::mpsc;

use crate::error::{msg, Result};
use claude::{Action, Adapter, DesktopSession, TranscriptInfo};
use types::{AgentConnection, Answer, Approval, Cli, CliStatus, ContextUsage, Conversation, Item, ItemBody, Mode, Project, Provider, Session, UpdatedBy, Usage};

pub const SESSION_EVENT: &str = "agent-session";
pub const ITEM_EVENT: &str = "agent-item";
pub const DELTA_EVENT: &str = "agent-delta";
/// A conversation's items in full, replacing what the UI has (after a process ends).
pub const ITEMS_EVENT: &str = "agent-items";
/// A saved conversation changed outside Relay, or one appeared or went.
pub const TRANSCRIPT_EVENT: &str = "agent-transcript";
/// A guess at your next message, after a turn (Claude's prompt suggestion, or Codex's sample).
pub const SUGGESTION_EVENT: &str = "agent-suggestion";

/// How long the Codex and Gemini readers stay up after they were last needed (closed by the watcher's
/// next look, so up to `WATCH_FALLBACK` later).
const HELPER_IDLE: Duration = Duration::from_secs(120);

/// How often the watcher looks at the saved conversations even when no change was reported.
const WATCH_FALLBACK: Duration = Duration::from_secs(30);

/// How long after its file last changed a conversation that ends mid-turn still counts as working
/// in another app: long enough for a slow build, short enough that a turn cut off clears itself.
const BUSY_ELSEWHERE_FOR: Duration = Duration::from_secs(10 * 60);

/// A chat in the Claude app, Codex or Antigravity that could be imported into Relay.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Importable {
    pub id: String,
    pub provider: Provider,
    pub title: String,
    /// The folder it ran in, where it continues.
    pub folder: String,
    pub updated_at: i64,
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

/// Whether a conversation Relay isn't running, last written at `updated`, is being worked on in
/// another app: it ends mid-turn and was still changing recently. A file that went quiet before
/// Relay started is a turn cut off by Relay quitting (a restart, an update), not another app's.
fn working_elsewhere(mid_turn: bool, updated: i64, now: i64, relay_started: i64) -> bool {
    mid_turn && updated >= relay_started && now - updated < BUSY_ELSEWHERE_FOR.as_millis() as i64
}

/// How long a session's process stays up after its last turn.
#[cfg(not(test))]
const IDLE: Duration = Duration::from_secs(120);
#[cfg(test)]
const IDLE: Duration = Duration::from_secs(3);
/// How many of Claude's last stderr lines to keep for an error notice.
const STDERR_LINES: usize = 20;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Sends an event to the UI: `app.emit` in Relay, nothing in tests.
pub type Emit = Box<dyn Fn(&str, Value) + Send + Sync>;

/// Files already read, by path, with the modified time and size they had then (None: unreadable).
type FileCache<T> = Mutex<HashMap<PathBuf, (SystemTime, u64, Option<T>)>>;
/// A project as `git::snapshot` took it: its folder and the snapshot.
type Snapshot = (PathBuf, String);

pub struct Agent {
    emit: Emit,
    /// When Relay started (ms): a turn whose file went quiet before then was cut off by Relay.
    started_at: i64,
    db: Mutex<Connection>,
    live: Mutex<HashMap<String, Arc<Live>>>,
    /// Held while a process starts, so typing and sending together can't start two for one session.
    starting: Mutex<()>,
    /// The session you're writing the first message of, its process started and nothing saved yet:
    /// `agent_new_session` takes it over.
    prepared: Mutex<Option<Session>>,
    generations: AtomicU64,
    /// Saved conversations already read, by file, with the modified time and size they had then.
    transcripts: FileCache<TranscriptInfo>,
    /// What Relay knows about a conversation that Claude Code's file doesn't, by session, for as
    /// long as Relay runs.
    extras: Mutex<HashMap<String, Extras>>,
    /// The watcher's last look: each saved conversation's modified time and size.
    seen: Mutex<Option<HashMap<PathBuf, (SystemTime, u64)>>>,
    /// Where the Claude desktop app lists its Code sessions: what Relay offers to import, and the
    /// titles and archiving of the ones it has.
    desktop_dirs: Vec<PathBuf>,
    /// The desktop app's session files already read, like `transcripts`.
    desktop: FileCache<DesktopSession>,
    /// Codex: the reader process and your threads as last listed.
    codex: Mutex<CodexState>,
    /// Gemini (Antigravity): the reader process and your conversations as last listed.
    gemini: Mutex<GeminiState>,
    /// Claude's usage limits as its last reply in Relay reported them, kept in `usage_file`.
    claude_usage: Mutex<Option<Usage>>,
    usage_file: PathBuf,
    /// How full each session's context window is, as last read, for as long as Relay runs.
    context: Mutex<HashMap<String, ContextUsage>>,
    /// Sessions whose context is being read for the first time, so opening one twice asks once.
    reading_context: Mutex<HashSet<String>>,
    /// The one-time moves in agent.db (`discover_projects`) have been checked since Relay started.
    migrated: AtomicBool,
}

/// What Relay knows of Codex outside the sessions it runs: your threads, listed again only when
/// Codex's index changes, by an app-server for reading: started when needed, closed when idle.
#[derive(Default)]
struct CodexState {
    /// Off in tests, which mustn't start the real Codex.
    enabled: bool,
    reader: Option<codex::Reader>,
    /// When you last needed the reader: it closes once that's `HELPER_IDLE` ago.
    used: Option<Instant>,
    stamp: Option<Vec<(u64, SystemTime)>>,
    threads: Vec<codex::Thread>,
}

/// What Relay knows of Gemini outside the sessions it runs, as for Codex: your conversations,
/// listed again only when one changes, by an `agy acp` for reading: started when needed, closed when idle.
#[derive(Default)]
struct GeminiState {
    /// Off in tests, which mustn't start the real Antigravity.
    enabled: bool,
    reader: Option<gemini::Reader>,
    /// When you last needed the reader: it closes once that's `HELPER_IDLE` ago.
    used: Option<Instant>,
    stamp: Option<Vec<(u64, SystemTime)>>,
    threads: Vec<gemini::Thread>,
}

/// A live session's adapter: Claude's, Codex's or Gemini's. All give the same actions.
enum Driver {
    Claude(Adapter),
    Codex(codex::Adapter),
    Gemini(gemini::Adapter),
}

impl Driver {
    fn handle(&mut self, v: &Value) -> Vec<Action> {
        match self {
            Driver::Claude(a) => a.handle(v),
            Driver::Codex(a) => a.handle(v),
            Driver::Gemini(a) => a.handle(v),
        }
    }
    fn has_pending(&self) -> bool {
        match self {
            Driver::Claude(a) => a.has_pending(),
            Driver::Codex(a) => a.has_pending(),
            Driver::Gemini(a) => a.has_pending(),
        }
    }
    fn pending_count(&self) -> usize {
        match self {
            Driver::Claude(a) => a.pending_count(),
            Driver::Codex(a) => a.pending_count(),
            Driver::Gemini(a) => a.pending_count(),
        }
    }
    fn cancel_pending(&mut self) -> Vec<Item> {
        match self {
            Driver::Claude(a) => a.cancel_pending(),
            Driver::Codex(a) => a.cancel_pending(),
            Driver::Gemini(a) => a.cancel_pending(),
        }
    }
    fn request_input(&self, request_id: &str) -> Option<(String, Value)> {
        match self {
            Driver::Claude(a) => a.request_input(request_id),
            Driver::Codex(a) => a.request_input(request_id),
            Driver::Gemini(a) => a.request_input(request_id),
        }
    }
    /// The agent's name, for messages.
    fn name(&self) -> &'static str {
        match self {
            Driver::Claude(_) => "Claude Code",
            Driver::Codex(_) => "Codex",
            Driver::Gemini(_) => "Antigravity CLI",
        }
    }
}

/// Shown on top of a conversation read from its file: Relay's notices and turn ends, and how you
/// answered approvals. Not stored, so gone after a restart, when the file alone is shown.
#[derive(Default)]
struct Extras {
    items: Vec<Item>,
    approvals: HashMap<String, Approval>,
}

/// One session's running process: `claude`, Codex's app-server or Antigravity's `agy acp`.
struct Live {
    generation: u64,
    pid: u32,
    /// What this process was started with, so a different pick restarts it.
    model: Option<String>,
    effort: Option<String>,
    /// Lines for Claude's stdin. Taking it closes stdin, which ends the session cleanly.
    tx: Mutex<Option<mpsc::UnboundedSender<String>>>,
    adapter: Mutex<Driver>,
    /// The mode it was started in: a Codex process takes it only as it starts.
    mode: Mode,
    running: AtomicBool,
    idle_since: Mutex<Instant>,
    stderr: Mutex<VecDeque<String>>,
    /// Set when the process has ended.
    exited: AtomicBool,
    /// The conversation as shown while this process runs: the file as it was at the start, then
    /// the live output.
    items: Mutex<Vec<Item>>,
    /// The project as it was when you last sent (git::snapshot), being taken: compared with how it
    /// is when the turn ends, for the turn's changed-files card.
    turn_start: Mutex<Option<tauri::async_runtime::JoinHandle<Option<Snapshot>>>>,
    /// A turn has ended and `record_changes` is still comparing the two.
    reading_changes: AtomicBool,
    /// Set while it's only been started because you're typing (`warm`): nothing is sent yet, so the
    /// session shows as if it weren't running. Your message takes it.
    warm: Mutex<Option<Warm>>,
}

impl Live {
    fn is_warm(&self) -> bool {
        self.warm.lock().unwrap().is_some()
    }
}

/// A process started ahead of your message.
struct Warm {
    /// The end of the saved conversation as it started (`Agent::mark`): if another app has added to it
    /// since, this process doesn't know, and your message starts another.
    mark: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ItemsEvent<'a> {
    session_id: &'a str,
    items: &'a [Item],
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TranscriptEvent<'a> {
    session_id: &'a str,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ItemEvent<'a> {
    session_id: &'a str,
    item: &'a Item,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DeltaEvent<'a> {
    session_id: &'a str,
    item_id: &'a str,
    text: &'a str,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SuggestionEvent<'a> {
    session_id: &'a str,
    text: &'a str,
}

fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// A folder as Claude Code names it, ignoring case, to match the same folder written two ways.
fn folder_key(path: &str) -> String {
    claude::project_slug(path).to_ascii_lowercase()
}

impl Agent {
    /// The agent for Relay's window.
    pub fn for_app(app: AppHandle, data_dir: &Path) -> Result<Self> {
        Self::new(
            Box::new(move |event, payload| {
                let _ = app.emit(event, payload);
            }),
            data_dir,
        )
    }

    pub fn new(emit: Emit, data_dir: &Path) -> Result<Self> {
        Ok(Self {
            emit,
            started_at: now_ms(),
            db: Mutex::new(store::open(&data_dir.join("agent.db"))?),
            live: Mutex::new(HashMap::new()),
            starting: Mutex::new(()),
            prepared: Mutex::new(None),
            generations: AtomicU64::new(0),
            transcripts: Mutex::new(HashMap::new()),
            extras: Mutex::new(HashMap::new()),
            seen: Mutex::new(None),
            desktop_dirs: claude::desktop_session_dirs(),
            desktop: Mutex::new(HashMap::new()),
            codex: Mutex::new(CodexState { enabled: cfg!(not(test)), ..Default::default() }),
            gemini: Mutex::new(GeminiState { enabled: cfg!(not(test)), ..Default::default() }),
            claude_usage: Mutex::new(std::fs::read(data_dir.join("claude-usage.json")).ok().and_then(|b| serde_json::from_slice(&b).ok())),
            usage_file: data_dir.join("claude-usage.json"),
            context: Mutex::new(HashMap::new()),
            reading_context: Mutex::new(HashSet::new()),
            migrated: AtomicBool::new(false),
        })
    }

    /// Watches Claude Code's saved conversations, the Claude app's session list and Codex's index,
    /// so a session used in another app updates here too. Their folders are checked (modified times
    /// and sizes only) when Windows reports a change in one.
    pub fn watch(self: &Arc<Self>) {
        use crate::watch::RecursiveMode::NonRecursive;
        let agent = Arc::downgrade(self);
        let roots = {
            let agent = agent.clone();
            move || {
                let Some(agent) = agent.upgrade() else { return vec![] };
                let projects = agent.db(store::projects).unwrap_or_default();
                let mut roots: Vec<_> = projects.iter().filter_map(Self::transcript_dir).map(|d| (d, NonRecursive)).collect();
                roots.extend(agent.desktop_dirs.iter().map(|d| (d.clone(), NonRecursive)));
                roots.extend(codex::home().map(|d| (d, NonRecursive)));
                roots.extend(gemini::conversations_dir().map(|d| (d, NonRecursive)));
                roots
            }
        };
        crate::watch::spawn(roots, WATCH_FALLBACK, move || {
            if let Some(agent) = agent.upgrade() {
                agent.check_files();
            }
        });
    }

    fn check_files(&self) {
        self.close_idle_readers(HELPER_IDLE);
        let Ok(projects) = self.db(store::projects) else { return };
        let mut now: HashMap<PathBuf, (SystemTime, u64)> = HashMap::new();
        for project in &projects {
            let Some(dir) = Self::transcript_dir(project) else { continue };
            let Ok(entries) = std::fs::read_dir(&dir) else { continue };
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                    continue;
                }
                if let Ok(meta) = entry.metadata() {
                    now.insert(path, (meta.modified().unwrap_or(SystemTime::UNIX_EPOCH), meta.len()));
                }
            }
        }
        // The desktop app's list: a session started, renamed or archived there.
        for path in self.desktop_files() {
            if let Ok(meta) = std::fs::metadata(&path) {
                now.insert(path, (meta.modified().unwrap_or(SystemTime::UNIX_EPOCH), meta.len()));
            }
        }
        let changed: Vec<PathBuf> = {
            let mut seen = self.seen.lock().unwrap();
            let changed = match seen.as_ref() {
                None => vec![],
                Some(before) => now
                    .iter()
                    .filter(|(p, v)| before.get(*p) != Some(*v))
                    .map(|(p, _)| p.clone())
                    .chain(before.keys().filter(|p| !now.contains_key(*p)).cloned())
                    .collect(),
            };
            *seen = Some(now);
            changed
        };
        // Only while each is already up for something else: this must not start them, nor keep them up.
        let mut threads = vec![];
        if self.codex_running() {
            threads.extend(self.codex_refresh(false));
        }
        if self.gemini_running() {
            threads.extend(self.gemini_refresh(false));
        }
        if changed.is_empty() && threads.is_empty() {
            return;
        }
        // Only Relay's sessions are news to the UI: the folders also hold the CLI's and the Claude
        // app's other chats, which change all the time and which Relay doesn't list.
        let stored = self.db(store::sessions).unwrap_or_default();
        let notify = |id: &str| {
            // Relay's own process writes it as it goes, and its live output is already shown.
            let Some(s) = stored.iter().find(|s| s.id == id) else { return };
            let news = match self.live_for(id) {
                None => true,
                // One started while you type writes a line or two of its own, which isn't news.
                Some(live) => live.warm.lock().unwrap().as_ref().is_some_and(|w| w.mark != self.mark(s)),
            };
            if news {
                self.send_event(TRANSCRIPT_EVENT, &TranscriptEvent { session_id: id });
            }
        };
        for path in changed {
            if path.extension().and_then(|e| e.to_str()) == Some("json") {
                // The desktop app's record of a chat (renamed or archived there) names its conversation.
                let id = claude::read_desktop_session(&path).map(|d| d.id).or_else(|| {
                    self.desktop.lock().unwrap().get(&path).and_then(|(_, _, d)| d.as_ref().map(|d| d.id.clone()))
                });
                if let Some(id) = id {
                    notify(&id);
                }
            } else if let Some(id) = path.file_stem().and_then(|s| s.to_str()) {
                notify(id);
            }
        }
        // Codex threads and Gemini conversations used or added anywhere, by the session that shows each.
        for thread in threads {
            if let Some(s) = stored.iter().find(|s| s.thread_id.as_deref() == Some(thread.as_str()) || s.id == thread) {
                notify(&s.id);
            }
        }
    }

    /// Keeps the usage limits a Claude reply reported, for Settings.
    fn note_claude_usage(&self, v: &Value) {
        let Some(windows) = claude::usage_of(v) else { return };
        let usage = Usage { windows, at: now_ms() };
        if let Ok(json) = serde_json::to_vec(&usage) {
            let _ = std::fs::write(&self.usage_file, json);
        }
        *self.claude_usage.lock().unwrap() = Some(usage);
    }

    /// Codex as Settings shows it: the CLI, its login and usage limits, asked of Codex now.
    fn codex_connection(&self) -> AgentConnection {
        let mut c = AgentConnection { provider: Provider::Codex, path: None, version: None, signed_in: false, account: None, plan: None, usage: None, error: None };
        let Some(path) = codex::find_cli() else {
            c.error = Some(codex::NOT_INSTALLED.into());
            return c;
        };
        let mut cmd = std::process::Command::new(&path);
        cmd.arg("--version").stdin(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        c.version = cmd.output().ok().filter(|o| o.status.success()).map(|o| {
            let v = String::from_utf8_lossy(&o.stdout).trim().to_string();
            v.strip_prefix("codex-cli ").map(String::from).unwrap_or(v)
        });
        c.path = Some(path.display().to_string());
        match self.codex_read(|r| r.account()) {
            Some(Ok((signed_in, account, plan))) => (c.signed_in, c.account, c.plan) = (signed_in, account, plan),
            Some(Err(e)) => c.error = Some(e.to_string()),
            None => {}
        }
        if c.signed_in {
            match self.codex_read(|r| r.limits()) {
                Some(Ok(windows)) if !windows.is_empty() => c.usage = Some(Usage { windows, at: now_ms() }),
                Some(Err(e)) => c.error = Some(format!("Couldn't read your Codex usage: {e}")),
                _ => {}
            }
        }
        c
    }

    /// Runs `f` with the Codex reader, starting it (again) if needed, and keeps it up for
    /// `HELPER_IDLE` after. None when Codex isn't
    /// installed, or in tests.
    fn codex_read<T>(&self, f: impl FnOnce(&mut codex::Reader) -> Result<T>) -> Option<Result<T>> {
        self.codex_run(true, f)
    }

    /// As `codex_read`; a background check (`in_use` false) doesn't keep the reader up longer.
    fn codex_run<T>(&self, in_use: bool, f: impl FnOnce(&mut codex::Reader) -> Result<T>) -> Option<Result<T>> {
        let mut st = self.codex.lock().unwrap();
        if !st.enabled {
            return None;
        }
        if !st.reader.as_mut().is_some_and(|r| r.alive()) {
            let exe = codex::find_cli()?;
            match codex::Reader::start(&exe) {
                Ok(r) => st.reader = Some(r),
                Err(e) => return Some(Err(e)),
            }
            st.used = Some(Instant::now());
        }
        let out = f(st.reader.as_mut().unwrap());
        if in_use {
            st.used = Some(Instant::now());
        }
        Some(out)
    }

    /// Lists your Codex threads again if Codex's index changed. Returns the threads that are new or
    /// changed since the last list (none the first time).
    fn codex_refresh(&self, in_use: bool) -> Vec<String> {
        let stamp = codex::index_stamp();
        {
            let st = self.codex.lock().unwrap();
            if !st.enabled || stamp.is_none() || (st.stamp == stamp && st.stamp.is_some()) {
                return vec![];
            }
        }
        let Some(listed) = self.codex_run(in_use, |r| r.threads()) else { return vec![] };
        let threads = match listed {
            Ok(t) => t,
            Err(e) => {
                eprintln!("[agent] couldn't list Codex threads: {e}");
                return vec![];
            }
        };
        let mut st = self.codex.lock().unwrap();
        let first = st.stamp.is_none();
        let before: HashMap<&str, i64> = st.threads.iter().map(|t| (t.id.as_str(), t.updated_at)).collect();
        let changed = if first {
            vec![]
        } else {
            threads.iter().filter(|t| before.get(t.id.as_str()) != Some(&t.updated_at)).map(|t| t.id.clone()).collect()
        };
        st.stamp = stamp;
        st.threads = threads;
        changed
    }

    /// Your Codex threads in project folders (the Codex app's own scratch folders left out).
    fn codex_threads(&self) -> Vec<codex::Thread> {
        self.codex_refresh(true);
        self.codex.lock().unwrap().threads.iter().filter(|t| !codex::scratch_folder(&t.cwd)).cloned().collect()
    }

    /// Gemini as Settings shows it: Antigravity CLI, its Google login and its quota. Antigravity has
    /// no sign-in check of its own: reading the quota needs an account, so it's what says signed in.
    fn gemini_connection(&self) -> AgentConnection {
        let mut c = AgentConnection { provider: Provider::Gemini, path: None, version: None, signed_in: false, account: None, plan: None, usage: None, error: None };
        let Some(path) = gemini::find_cli() else {
            c.error = Some(gemini::NOT_INSTALLED.into());
            return c;
        };
        c.version = gemini::version(&path);
        c.path = Some(path.display().to_string());
        match gemini::usage(&path) {
            Ok(windows) => {
                c.signed_in = true;
                c.account = gemini::account();
                c.usage = (!windows.is_empty()).then(|| Usage { windows, at: now_ms() });
            }
            Err(e) => c.error = Some(e.to_string()),
        }
        c
    }

    /// Runs `f` with the Gemini reader, starting it (again) if needed, and keeps it up for
    /// `HELPER_IDLE` after. None when Antigravity CLI
    /// isn't installed, or in tests.
    fn gemini_read<T>(&self, f: impl FnOnce(&mut gemini::Reader) -> Result<T>) -> Option<Result<T>> {
        self.gemini_run(true, f)
    }

    /// As `gemini_read`; a background check (`in_use` false) doesn't keep the reader up longer.
    fn gemini_run<T>(&self, in_use: bool, f: impl FnOnce(&mut gemini::Reader) -> Result<T>) -> Option<Result<T>> {
        let mut st = self.gemini.lock().unwrap();
        if !st.enabled {
            return None;
        }
        if !st.reader.as_mut().is_some_and(|r| r.alive()) {
            let exe = gemini::find_cli()?;
            match gemini::Reader::start(&exe) {
                Ok(r) => st.reader = Some(r),
                Err(e) => return Some(Err(e)),
            }
            st.used = Some(Instant::now());
        }
        let out = f(st.reader.as_mut().unwrap());
        if in_use {
            st.used = Some(Instant::now());
        }
        Some(out)
    }

    /// Lists your Gemini conversations again if one was added or used. Returns the ones that are
    /// new or changed since the last list (none the first time).
    fn gemini_refresh(&self, in_use: bool) -> Vec<String> {
        let stamp = gemini::index_stamp();
        {
            let st = self.gemini.lock().unwrap();
            if !st.enabled || stamp.is_none() || (st.stamp == stamp && st.stamp.is_some()) {
                return vec![];
            }
        }
        let threads = match self.gemini_run(in_use, |r| r.threads()) {
            Some(Ok(t)) => t,
            Some(Err(e)) => {
                eprintln!("[agent] couldn't list Gemini conversations: {e}");
                return vec![];
            }
            None => return vec![],
        };
        let mut st = self.gemini.lock().unwrap();
        let first = st.stamp.is_none();
        let before: HashMap<&str, i64> = st.threads.iter().map(|t| (t.id.as_str(), t.updated_at)).collect();
        let changed = if first {
            vec![]
        } else {
            threads.iter().filter(|t| before.get(t.id.as_str()) != Some(&t.updated_at)).map(|t| t.id.clone()).collect()
        };
        st.stamp = stamp;
        st.threads = threads;
        changed
    }

    /// Whether the Codex reader is up (as `gemini_running`).
    fn codex_running(&self) -> bool {
        self.codex.lock().unwrap().reader.as_mut().is_some_and(|r| r.alive())
    }

    /// Ends the Codex and Gemini readers that haven't been needed for `idle`. The next read starts one again.
    fn close_idle_readers(&self, idle: Duration) {
        let due = |used: Option<Instant>| used.is_none_or(|t| t.elapsed() >= idle);
        let codex = {
            let mut st = self.codex.lock().unwrap();
            if due(st.used) { st.reader.take() } else { None }
        };
        let gemini = {
            let mut st = self.gemini.lock().unwrap();
            if due(st.used) { st.reader.take() } else { None }
        };
        // Ended here, once nothing is locked.
        drop((codex, gemini));
    }

    /// Whether the Gemini reader is up. Background checks refresh only then, so Antigravity starts
    /// when you use Gemini (open a Gemini session, or the import list), not when Relay opens.
    fn gemini_running(&self) -> bool {
        self.gemini.lock().unwrap().reader.as_mut().is_some_and(|r| r.alive())
    }

    fn gemini_threads(&self) -> Vec<gemini::Thread> {
        self.gemini_refresh(true);
        self.gemini.lock().unwrap().threads.clone()
    }

    fn db<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        let conn = self.db.lock().map_err(|_| msg("Agent database lock poisoned"))?;
        f(&conn)
    }

    fn live_for(&self, id: &str) -> Option<Arc<Live>> {
        self.live.lock().unwrap().get(id).cloned()
    }

    /// The session's process once it has a message of yours; one only started while you type doesn't
    /// count, so the session shows as it did.
    fn shown_live(&self, id: &str) -> Option<Arc<Live>> {
        self.live_for(id).filter(|l| !l.is_warm())
    }

    /// Where a session's saved conversation ends, whichever app wrote it. None before its first message.
    fn mark(&self, s: &Session) -> Option<String> {
        let thread = || s.thread_id.clone().or_else(|| s.started.then(|| s.id.clone()));
        let stamp = |path: &Path| std::fs::metadata(path).ok().map(|m| format!("{}:{:?}", m.len(), m.modified().ok()));
        match s.provider {
            Provider::Claude => self.find_transcript(&s.id).and_then(|(_, path)| self.transcript_info(&path)).and_then(|(info, _)| info.last),
            Provider::Codex => codex::find_rollout(&thread()?).and_then(|p| stamp(&p)),
            Provider::Gemini => {
                let (dir, id) = (gemini::conversations_dir()?, thread()?);
                // SQLite writes to the `-wal` file first.
                Some(format!("{:?} {:?}", stamp(&dir.join(format!("{id}.db"))), stamp(&dir.join(format!("{id}.db-wal")))))
            }
        }
    }

    /// A session with its live state filled in, and its title, last activity and origin from
    /// Claude Code's saved file. Never call it inside `db`: it reads the database itself.
    fn view(&self, mut s: Session) -> Session {
        if let Some(live) = self.shown_live(&s.id) {
            s.live = true;
            s.running = live.running.load(Ordering::SeqCst);
            s.reading_changes = live.reading_changes.load(Ordering::SeqCst);
            s.waiting = live.adapter.lock().unwrap().pending_count();
        }
        s.context = self.context.lock().unwrap().get(&s.id).cloned();
        let path = self
            .db(|c| store::project(c, &s.project_id))
            .ok()
            .and_then(|p| Self::transcript_dir(&p))
            .map(|d| d.join(format!("{}.jsonl", s.id)));
        if let Some((info, updated)) = path.filter(|p| p.is_file()).and_then(|p| self.transcript_info(&p)) {
            // Mid-turn in another app. A turn cut off (the app quit, the PC slept) also ends
            // mid-turn, so only while the file is still changing, allowing for a long command.
            if !s.live && working_elsewhere(info.mid_turn, updated, now_ms(), self.started_at) {
                s.busy_elsewhere = true;
            }
            // The file's own name for it wins; its first message, cut short, only fills in a blank,
            // so it doesn't undo the name Relay asked Haiku for.
            if !s.renamed && !info.title.is_empty() && (info.named || s.title.is_empty()) {
                s.title = info.title;
            }
            s.updated_at = s.updated_at.max(info.last_at.unwrap_or(updated));
            // The file is what every app writes to, so its latest reply says what the conversation
            // is running on now, even if the last turn was in the Claude app or the CLI.
            if info.model.is_some() {
                s.model = info.model;
            }
            s.effort = info.effort;
            if s.from_claude {
                s.origin = Some(info.origin);
            }
        }
        // An imported Codex chat keeps Codex's thread id as its own.
        if s.provider == Provider::Codex && s.thread_id.as_deref() == Some(s.id.as_str()) {
            s.origin = Some("Codex app".into());
        }
        if s.provider == Provider::Gemini && s.thread_id.as_deref() == Some(s.id.as_str()) {
            s.origin = Some("Antigravity".into());
        }
        s.context = s.context.take().map(|c| Self::as_app_shows(&s, c));
        s
    }

    /// With nothing set, a chat shows the Claude app's window ("Auto"), not the model's full one
    /// Claude Code reports when asked from outside a run: a chat from the app compacts there, and
    /// one Relay runs is started with the same window (`claude::launch_window`). Only a chat from
    /// the Claude CLI keeps the model's: the CLI compacts there, and so does Relay when it runs one.
    fn as_app_shows(s: &Session, mut c: ContextUsage) -> ContextUsage {
        if Self::compacts_as_app(s) {
            if let Some(window) = c.default_for.as_deref().and_then(claude::app_window) {
                c.total = window;
            }
        }
        c
    }

    /// Whether a chat compacts at the Claude app's window: one started in Relay or the app, not one
    /// from the Claude CLI. `s` is a view, so its origin is known. Starting and showing a chat both
    /// ask this, so a CLI chat run here doesn't show the model's window while compacting at the app's.
    fn compacts_as_app(s: &Session) -> bool {
        !s.from_claude || s.origin.as_deref() == Some("Claude app")
    }

    fn send_event(&self, event: &str, payload: &impl Serialize) {
        if let Ok(v) = serde_json::to_value(payload) {
            (self.emit)(event, v);
        }
    }

    fn emit_session(&self, id: &str) {
        if let Ok(s) = self.db(|c| store::session(c, id)) {
            self.send_event(SESSION_EVENT, &self.view(s));
        }
    }

    /// An item from the live output: shown now, and kept in `extras` if the file won't have it.
    fn save_item(&self, item: &Item) {
        self.remember(item);
        let Some(live) = self.live_for(&item.session_id) else {
            self.emit_items(&item.session_id);
            return;
        };
        let stored = {
            let mut list = live.items.lock().unwrap();
            let mut item = item.clone();
            match list.iter_mut().find(|x| x.id == item.id) {
                Some(old) => {
                    item.seq = old.seq;
                    *old = item.clone();
                }
                None => {
                    item.seq = list.last().map_or(0, |x| x.seq) + 1;
                    list.push(item.clone());
                }
            }
            item
        };
        self.send_event(ITEM_EVENT, &ItemEvent { session_id: &stored.session_id, item: &stored });
    }

    /// Keeps what Claude Code's file won't have: Relay's notices, turn ends and your answers.
    fn remember(&self, item: &Item) {
        let mut extras = self.extras.lock().unwrap();
        let x = extras.entry(item.session_id.clone()).or_default();
        match &item.body {
            ItemBody::Notice { .. } | ItemBody::TurnEnd { .. } => match x.items.iter_mut().find(|i| i.id == item.id) {
                Some(old) => *old = item.clone(),
                None => x.items.push(item.clone()),
            },
            ItemBody::Tool { approval: Some(a), .. } => {
                x.approvals.insert(item.id.clone(), a.clone());
            }
            _ => {}
        }
    }

    fn emit_items(&self, id: &str) {
        match self.items(id) {
            Ok(items) => self.send_event(ITEMS_EVENT, &ItemsEvent { session_id: id, items: &items }),
            Err(e) => eprintln!("[agent] couldn't read a conversation: {e}"),
        }
    }

    fn write(&self, live: &Live, line: String) -> Result<()> {
        let tx = live.tx.lock().unwrap();
        tx.as_ref()
            .and_then(|tx| tx.send(line).ok())
            .ok_or_else(|| msg("Claude isn't running for this session. Send a message to start it again."))
    }

    /// The session's process, started (or resumed) if it isn't running, with the model and reasoning
    /// effort picked under the composer. An idle process started with others is replaced: Claude
    /// Code reads both only as it starts, and resuming picks the conversation up again.
    fn ensure_live(self: &Arc<Self>, id: &str, model: Option<String>, effort: Option<String>) -> Result<Arc<Live>> {
        let session = self.db(|c| store::session(c, id))?;
        self.ensure_live_for(session, model, effort, false)
    }

    /// As `ensure_live`, for a session that may not be saved yet. `warm`: only because you're typing.
    fn ensure_live_for(self: &Arc<Self>, session: Session, model: Option<String>, effort: Option<String>, warm: bool) -> Result<Arc<Live>> {
        let _starting = self.starting.lock().unwrap_or_else(|e| e.into_inner());
        let id = session.id.as_str();
        let (model, effort) = (model.filter(|m| !m.is_empty()), effort.filter(|e| !e.is_empty()));
        if let Some(live) = self.live_for(id) {
            let idle = !live.running.load(Ordering::SeqCst) && !live.adapter.lock().unwrap().has_pending();
            let same_mode = matches!(&*live.adapter.lock().unwrap(), Driver::Claude(_)) || live.mode == session.mode;
            if !idle || (live.model == model && live.effort == effort && same_mode) {
                return Ok(live);
            }
            self.stop_session_process(id);
        }
        let warm = warm.then(|| Warm { mark: self.mark(&session) });
        match session.provider {
            Provider::Codex => return self.start_codex(session, model, effort, warm),
            Provider::Gemini => return self.start_gemini(session, model, effort, warm),
            Provider::Claude => {}
        }
        let project = self.db(|c| store::project(c, &session.project_id))?;
        if !Path::new(&project.path).is_dir() {
            return Err(msg(format!("The project folder {} doesn't exist any more.", project.path)));
        }
        let cli = claude::find_cli().ok_or_else(|| msg(NOT_INSTALLED))?;

        // Tauri runs plain commands on the main thread, outside any Tokio runtime, and Tokio's
        // process pipes need one: enter Tauri's.
        let runtime = tauri::async_runtime::handle();
        let _guard = runtime.inner().enter();
        let mut cmd = tokio::process::Command::new(&cli);
        cmd.args(claude::args(&session.id, session.started, session.mode, session.plan, model.as_deref(), effort.as_deref()))
            .current_dir(&project.path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .env(claude::CHECKPOINTS_ENV, "true")
            .kill_on_drop(true);
        // Compacts where the Claude app would. The window stays as started until Claude Code restarts.
        let window = model
            .as_deref()
            .or(session.model.as_deref())
            .filter(|_| Self::compacts_as_app(&self.view(session.clone())))
            .and_then(|m| claude::launch_window(m, Path::new(&project.path)));
        if let Some(w) = window {
            cmd.args(["--settings", &serde_json::json!({ "autoCompactWindow": w }).to_string()]);
        }
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        // The live tests use the cheapest model.
        #[cfg(test)]
        cmd.args(["--model", "haiku"]);
        let first = claude::initialize(&new_id());
        self.run_process(&session, cmd, Driver::Claude(Adapter::new(&session.id)), first, model, effort, warm)
    }

    /// Starts `cmd` (Claude Code or Codex's app-server) for `session`, with the adapter for its
    /// output, and sends it `first` (the handshake).
    fn run_process(
        self: &Arc<Self>,
        session: &Session,
        mut cmd: tokio::process::Command,
        driver: Driver,
        first: String,
        model: Option<String>,
        effort: Option<String>,
        warm: Option<Warm>,
    ) -> Result<Arc<Live>> {
        let items = self.saved_items(&session.id)?;
        let runtime = tauri::async_runtime::handle();
        let _guard = runtime.inner().enter();
        let mut child = cmd.spawn().map_err(|e| msg(format!("Couldn't start {}: {e}", driver.name())))?;

        let (tx, mut rx) = mpsc::unbounded_channel::<String>();
        let live = Arc::new(Live {
            generation: self.generations.fetch_add(1, Ordering::SeqCst),
            pid: child.id().unwrap_or(0),
            model,
            effort,
            tx: Mutex::new(Some(tx)),
            adapter: Mutex::new(driver),
            mode: session.mode,
            running: AtomicBool::new(false),
            idle_since: Mutex::new(Instant::now()),
            stderr: Mutex::new(VecDeque::new()),
            exited: AtomicBool::new(false),
            items: Mutex::new(items),
            turn_start: Mutex::new(None),
            reading_changes: AtomicBool::new(false),
            warm: Mutex::new(warm),
        });
        self.live.lock().unwrap().insert(session.id.clone(), live.clone());

        // stdin: lines from `tx`, until it's dropped.
        let mut stdin = child.stdin.take().expect("piped stdin");
        tauri::async_runtime::spawn(async move {
            while let Some(line) = rx.recv().await {
                if stdin.write_all(line.as_bytes()).await.is_err() || stdin.flush().await.is_err() {
                    break;
                }
            }
        });

        // stderr: the last lines, for the notice if Claude stops unexpectedly.
        let stderr = child.stderr.take().expect("piped stderr");
        let err_live = live.clone();
        tauri::async_runtime::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(l)) = lines.next_line().await {
                let mut buf = err_live.stderr.lock().unwrap();
                if buf.len() == STDERR_LINES {
                    buf.pop_front();
                }
                buf.push_back(l);
            }
        });

        // stdout: every line through the adapter, then cleanup when the process ends.
        let stdout = child.stdout.take().expect("piped stdout");
        let agent = self.clone();
        let out_live = live.clone();
        let sid = session.id.clone();
        tauri::async_runtime::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(l)) = lines.next_line().await {
                match serde_json::from_str::<Value>(&l) {
                    Ok(v) => {
                        if v["type"] == "rate_limit_event" {
                            agent.note_claude_usage(&v);
                        }
                        agent.on_line(&sid, &out_live, &v)
                    }
                    Err(_) => eprintln!("[agent] not JSON: {l}"),
                }
            }
            let status = child.wait().await;
            agent.on_exit(&sid, &out_live, status.ok().and_then(|s| s.code()));
        });

        self.write(&live, first)?;
        self.emit_session(&session.id);
        Ok(live)
    }

    /// A Codex session's app-server, started in its project with the session's mode: a new thread,
    /// or the one it has.
    fn start_codex(self: &Arc<Self>, session: Session, model: Option<String>, effort: Option<String>, warm: Option<Warm>) -> Result<Arc<Live>> {
        let project = self.db(|c| store::project(c, &session.project_id))?;
        if !Path::new(&project.path).is_dir() {
            return Err(msg(format!("The project folder {} doesn't exist any more.", project.path)));
        }
        let cli = codex::find_cli().ok_or_else(|| msg(codex::NOT_INSTALLED))?;
        let runtime = tauri::async_runtime::handle();
        let _guard = runtime.inner().enter();
        let mut cmd = tokio::process::Command::new(&cli);
        cmd.arg("app-server")
            .current_dir(&project.path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        let thread = session.thread_id.clone().or_else(|| session.started.then(|| session.id.clone()));
        let mut adapter = codex::Adapter::new(&session.id, thread, &project.path, session.mode, model.clone(), effort.clone());
        if warm.is_some() {
            adapter.hold();
        }
        let first = adapter.start();
        self.run_process(&session, cmd, Driver::Codex(adapter), first, model, effort, warm)
    }

    /// A Gemini session's `agy acp`, started in its project: a new conversation, or the one it has,
    /// resumed. Full access is a flag it takes only as it starts, like Codex's mode.
    fn start_gemini(self: &Arc<Self>, session: Session, model: Option<String>, effort: Option<String>, warm: Option<Warm>) -> Result<Arc<Live>> {
        let project = self.db(|c| store::project(c, &session.project_id))?;
        if !Path::new(&project.path).is_dir() {
            return Err(msg(format!("The project folder {} doesn't exist any more.", project.path)));
        }
        let cli = gemini::find_cli().ok_or_else(|| msg(gemini::NOT_INSTALLED))?;
        // Turn ends are numbered by the messages you've sent, as history numbers them.
        let turns = self.saved_items(&session.id)?.iter().filter(|i| matches!(i.body, ItemBody::User { .. })).count();
        let runtime = tauri::async_runtime::handle();
        let _guard = runtime.inner().enter();
        let mut cmd = tokio::process::Command::new(&cli);
        cmd.args(gemini::args(session.mode))
            .current_dir(&project.path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        let acp_id = session.thread_id.clone().or_else(|| session.started.then(|| session.id.clone()));
        let mut adapter = gemini::Adapter::new(&session.id, acp_id, &project.path, session.mode, model.clone(), effort.clone(), turns);
        if warm.is_some() {
            adapter.hold();
        }
        let first = adapter.start();
        self.run_process(&session, cmd, Driver::Gemini(adapter), first, model, effort, warm)
    }

    fn on_line(self: &Arc<Self>, id: &str, live: &Arc<Live>, v: &Value) {
        // Held until the line is dealt with, so your message can't arrive halfway through one.
        let warm = live.warm.lock().unwrap();
        let actions = live.adapter.lock().unwrap().handle(v);
        if warm.is_some() {
            // Nothing of yours is in it yet, so there's nothing to show. One that can't start goes
            // quietly: your message starts another, and says what's wrong if that fails too.
            for action in actions {
                match action {
                    Action::Reply(line) => {
                        let _ = self.write(live, line);
                    }
                    Action::TurnEnded { .. } => self.drop_process(id, live),
                    _ => {}
                }
            }
            return;
        }
        drop(warm);
        for action in actions {
            match action {
                Action::Upsert(item) => self.save_item(&item),
                Action::Delta { item_id, text } => {
                    // Kept as it arrives, so opening the conversation mid-reply shows all of it.
                    if let Some(Item { body: ItemBody::Text { text: all, .. }, .. }) =
                        live.items.lock().unwrap().iter_mut().find(|x| x.id == item_id)
                    {
                        all.push_str(&text);
                    }
                    self.send_event(DELTA_EVENT, &DeltaEvent { session_id: id, item_id: &item_id, text: &text });
                }
                Action::Started { model, thread } => {
                    let _ = self.db(|c| {
                        let mut s = store::session(c, id)?;
                        if !s.started || s.model != model || (thread.is_some() && s.thread_id != thread) {
                            s.started = true;
                            s.model = model;
                            if thread.is_some() {
                                s.thread_id = thread;
                            }
                            store::save_session(c, &s)?;
                        }
                        Ok(())
                    });
                    self.emit_session(id);
                }
                Action::Waiting { .. } | Action::Cancelled { .. } => self.emit_session(id),
                Action::TurnEnded { .. } => {
                    live.reading_changes.store(live.turn_start.lock().unwrap().is_some(), Ordering::SeqCst);
                    live.running.store(false, Ordering::SeqCst);
                    *live.idle_since.lock().unwrap() = Instant::now();
                    self.touch(id);
                    self.emit_session(id);
                    self.schedule_idle(id, live);
                    self.record_changes(id, live);
                }
                Action::Reply(line) => {
                    let _ = self.write(live, line);
                }
                Action::Suggestion(text) => self.send_event(SUGGESTION_EVENT, &SuggestionEvent { session_id: id, text: &text }),
                Action::Context(usage) => {
                    self.context.lock().unwrap().insert(id.to_string(), usage);
                    self.emit_session(id);
                }
                // Mid-turn: shown against the last reading, as "Added since update".
                Action::LiveTokens(n) => {
                    let changed = self.context.lock().unwrap().get_mut(id).is_some_and(|c| c.live.replace(n) != Some(n));
                    if changed {
                        self.emit_session(id);
                    }
                }
            }
        }
    }

    fn on_exit(&self, id: &str, live: &Arc<Live>, code: Option<i32>) {
        live.exited.store(true, Ordering::SeqCst);
        {
            let mut map = self.live.lock().unwrap();
            if map.get(id).is_some_and(|l| l.generation == live.generation) {
                map.remove(id);
            }
        }
        // It never showed as running, so nothing changes.
        if live.is_warm() {
            return;
        }
        let cancelled = live.adapter.lock().unwrap().cancel_pending();
        for item in &cancelled {
            self.remember(item);
        }
        // Mid-turn means it didn't stop because we asked it to.
        if live.running.swap(false, Ordering::SeqCst) {
            let tail: Vec<String> = live.stderr.lock().unwrap().iter().cloned().collect();
            let who = if matches!(&*live.adapter.lock().unwrap(), Driver::Gemini(_)) { "Gemini" } else { "Claude" };
            let mut text = format!("{who} stopped unexpectedly (exit code {}).", code.map_or("unknown".into(), |c| c.to_string()));
            if !tail.is_empty() {
                text.push_str("\n\n");
                text.push_str(&tail.join("\n"));
            }
            self.remember(&Item {
                id: new_id(),
                session_id: id.into(),
                seq: 0,
                created_at: claude::now(),
                body: ItemBody::Notice { text, error: true },
            });
        }
        // From now on the conversation is read from Claude Code's file, which has everything.
        self.emit_items(id);
        self.emit_session(id);
    }

    /// Ends the process if it's still idle when the time is up.
    fn schedule_idle(self: &Arc<Self>, id: &str, live: &Arc<Live>) {
        let agent = self.clone();
        let live = live.clone();
        let id = id.to_string();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(IDLE).await;
            let still_current = agent.live_for(&id).is_some_and(|l| l.generation == live.generation);
            let idle = !live.running.load(Ordering::SeqCst)
                && !live.adapter.lock().unwrap().has_pending()
                && live.idle_since.lock().unwrap().elapsed() >= IDLE;
            if still_current && idle {
                // With nothing said there's nothing to finish, and Claude Code would write to the
                // conversation's file as it closed.
                if live.is_warm() {
                    agent.drop_process(&id, &live);
                } else {
                    close(&live).await;
                }
            }
        });
    }

    /// Starts a session's process ahead of your message, because you're typing one, so sending
    /// doesn't wait for it: all three agents take a moment to start. It closes again if you don't
    /// send. Not while the conversation is in use in another app.
    pub fn warm(self: &Arc<Self>, session: Session, model: Option<String>, effort: Option<String>) -> Result<()> {
        let session = self.view(session);
        if session.running || session.waiting > 0 || session.busy_elsewhere {
            return Ok(());
        }
        let id = session.id.clone();
        let live = self.ensure_live_for(session, model, effort, true)?;
        *live.idle_since.lock().unwrap() = Instant::now();
        self.schedule_idle(&id, &live);
        Ok(())
    }

    /// As `warm`, for a session you haven't sent the first message of, so it isn't saved yet.
    pub fn warm_new(self: &Arc<Self>, new: Session, model: Option<String>, effort: Option<String>) -> Result<()> {
        let (session, left) = {
            let mut prepared = self.prepared.lock().unwrap();
            match prepared.take() {
                Some(s) if same_start(&s, &new) => (prepared.insert(s).clone(), None),
                other => (prepared.insert(new).clone(), other),
            }
        };
        if let Some(left) = left {
            self.stop_session_process(&left.id);
        }
        self.warm(session, model, effort)
    }

    /// A new session, saved: the one its process was started for while you typed, if it's the same.
    pub fn new_session(&self, mut new: Session) -> Result<Session> {
        let prepared = self.prepared.lock().unwrap().take();
        match prepared {
            Some(s) if same_start(&s, &new) => new.id = s.id,
            Some(s) => self.stop_session_process(&s.id),
            None => {}
        }
        self.db(|c| store::save_session(c, &new))?;
        Ok(new)
    }

    fn touch(&self, id: &str) {
        let _ = self.db(|c| {
            let mut s = store::session(c, id)?;
            s.updated_at = claude::now();
            store::save_session(c, &s)
        });
    }


    // -----------------------------------------------------------------------------------------
    // Conversations from the Claude app (or the CLI), read from the files Claude Code saves

    fn transcript_dir(project: &Project) -> Option<PathBuf> {
        Some(claude::projects_dir()?.join(claude::project_slug(&project.path)))
    }

    /// The desktop app's session files.
    fn desktop_files(&self) -> Vec<PathBuf> {
        let mut files = vec![];
        for dir in &self.desktop_dirs {
            let Ok(entries) = std::fs::read_dir(dir) else { continue };
            files.extend(entries.flatten().map(|e| e.path()).filter(|p| {
                p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("local_") && n.ends_with(".json"))
            }));
        }
        files
    }

    /// Every Code session the Claude desktop app has, archived ones included. Each file is read
    /// again only when it changed.
    fn desktop_sessions(&self) -> Vec<DesktopSession> {
        let files = self.desktop_files();
        let mut cache = self.desktop.lock().unwrap();
        cache.retain(|p, _| files.contains(p));
        let mut out = vec![];
        for path in files {
            let Ok(meta) = std::fs::metadata(&path) else { continue };
            let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
            let fresh = matches!(cache.get(&path), Some((m, len, _)) if *m == modified && *len == meta.len());
            if !fresh {
                cache.insert(path.clone(), (modified, meta.len(), claude::read_desktop_session(&path)));
            }
            if let Some((_, _, Some(s))) = cache.get(&path) {
                out.push(s.clone());
            }
        }
        out
    }

    /// The folders chats ran in outside Relay (the Claude app's, archived ones left out, and
    /// Codex's), with when each was last used. Only the one-time prune of old projects reads it.
    fn session_folders(&self) -> Vec<(String, i64)> {
        let mut out: Vec<(String, i64)> = self.desktop_sessions().into_iter().filter(|d| !d.archived).map(|d| (d.cwd, d.updated_at)).collect();
        // A thread in a temp folder (a throwaway run, like Relay's own live test) makes no project.
        out.extend(self.codex_threads().into_iter().filter(|t| !codex::temp_folder(&t.cwd)).map(|t| (t.cwd, t.updated_at)));
        // Antigravity's conversations only count once you use Gemini in Relay: the prune mustn't
        // be what starts it.
        if self.db(store::sessions).is_ok_and(|all| all.iter().any(|s| s.provider == Provider::Gemini)) {
            out.extend(self.gemini_threads().into_iter().filter(|t| !codex::temp_folder(&t.cwd)).map(|t| (t.cwd, t.updated_at)));
        }
        out
    }

    /// Relay's list of projects, kept in agent.db: folders you added, or started a session in from
    /// Relay (which picks one you added). Chats from the Claude app or Codex show under the folder
    /// they ran in, but never add one to the list, as in T3 Code; a removed folder stays removed
    /// until you add it again.
    fn discover_projects(&self) -> Result<Vec<Project>> {
        if !self.migrated.load(Ordering::Relaxed) {
            self.prune_stale_projects_once()?;
            // Then, once, a clean slate: Relay keeps only sessions started (or imported) from here on.
            self.db(store::clear_sessions_once)?;
            self.migrated.store(true, Ordering::Relaxed);
        }
        let mut projects = self.db(store::projects)?;
        let states = self.db(store::project_states)?;
        projects.retain(|p| matches!(states.get(&p.id), Some((true, None))));
        projects.sort_by_key(|p| p.name.to_lowercase());
        Ok(projects)
    }

    /// Once, on moving from the old list (where any Claude app or Codex chat added its folder):
    /// keeps the folders with a session, here or there, in the last 30 days, and removes the rest.
    fn prune_stale_projects_once(&self) -> Result<()> {
        if self.db(store::pruned_projects)? {
            return Ok(());
        }
        let now = claude::now();
        let cutoff = now - 30 * 24 * 60 * 60 * 1000;
        let projects = self.db(store::projects)?;
        let by_folder: HashMap<String, String> = projects.iter().map(|p| (folder_key(&p.path), p.id.clone())).collect();
        let mut recent: HashSet<String> = HashSet::new();
        for s in self.db(store::sessions)?.iter().filter(|s| !s.hidden && s.updated_at >= cutoff) {
            recent.insert(s.project_id.clone());
        }
        for (cwd, at) in self.session_folders() {
            if at >= cutoff {
                if let Some(id) = by_folder.get(&folder_key(&cwd)) {
                    recent.insert(id.clone());
                }
            }
        }
        let states = self.db(store::project_states)?;
        self.db(|c| {
            for p in &projects {
                if matches!(states.get(&p.id), Some((true, None))) && !recent.contains(&p.id) {
                    store::remove_project(c, &p.id, now)?;
                }
            }
            store::mark_pruned_projects(c)
        })
    }

    /// A saved conversation's title and origin, read again only when the file changed.
    fn transcript_info(&self, path: &Path) -> Option<(TranscriptInfo, i64)> {
        let meta = std::fs::metadata(path).ok()?;
        let modified = meta.modified().ok()?;
        let updated = modified.duration_since(SystemTime::UNIX_EPOCH).ok()?.as_millis() as i64;
        let mut cache = self.transcripts.lock().unwrap();
        if let Some((m, len, info)) = cache.get(path) {
            if *m == modified && *len == meta.len() {
                return info.clone().map(|i| (i, updated));
            }
        }
        let info = claude::scan_transcript(path);
        cache.insert(path.to_path_buf(), (modified, meta.len(), info.clone()));
        info.map(|i| (i, updated))
    }

    /// The project and file of a saved conversation.
    fn find_transcript(&self, session_id: &str) -> Option<(Project, PathBuf)> {
        let projects = self.db(store::projects).ok()?;
        projects.into_iter().find_map(|p| {
            let path = Self::transcript_dir(&p)?.join(format!("{session_id}.jsonl"));
            path.is_file().then_some((p, path))
        })
    }

    /// Relay's sessions: the ones started here and the ones you imported, in folders on the list.
    /// The Claude app's and Codex's other chats stay theirs until you import one (`importable`).
    fn all_sessions(&self) -> Result<Vec<Session>> {
        // Folders first: it runs the one-time moves (dropping stale folders, then old sessions).
        let listed: HashSet<String> = self.discover_projects()?.into_iter().map(|p| p.id).collect();
        let mut out: Vec<Session> = self
            .db(store::sessions)?
            .into_iter()
            .filter(|s| !s.hidden && listed.contains(&s.project_id))
            .map(|s| self.view(s))
            .collect();
        // A Codex session shows its thread's latest: title, model and effort.
        // Without one, listing sessions mustn't start Codex.
        let threads = if out.iter().any(|s| s.provider == Provider::Codex) { self.codex_threads() } else { vec![] };
        let by_thread: HashMap<&str, &codex::Thread> = threads.iter().map(|t| (t.id.as_str(), t)).collect();
        for s in out.iter_mut().filter(|s| s.provider == Provider::Codex) {
            if let Some(t) = s.thread_id.as_deref().and_then(|id| by_thread.get(id)) {
                s.updated_at = s.updated_at.max(t.updated_at);
                if t.model.is_some() {
                    s.model = t.model.clone();
                }
                s.effort = t.effort.clone();
                // As for Claude: a name wins, the first message's opening only fills in a blank.
                if !s.renamed && !t.title.is_empty() && (t.named || s.title.is_empty()) {
                    s.title = t.title.clone();
                }
            }
        }
        // A Gemini session shows its conversation's latest activity, and Antigravity's title for it
        // where it has no name of its own yet.
        if out.iter().any(|s| s.provider == Provider::Gemini) {
            // From the last list, if Antigravity is up: listing sessions mustn't start it.
            let threads = if self.gemini_running() { self.gemini_threads() } else { self.gemini.lock().unwrap().threads.clone() };
            for s in out.iter_mut().filter(|s| s.provider == Provider::Gemini) {
                if let Some(t) = threads.iter().find(|t| s.thread_id.as_deref() == Some(t.id.as_str())) {
                    s.updated_at = s.updated_at.max(t.updated_at);
                    if !s.renamed && !t.title.is_empty() && s.title.is_empty() {
                        s.title = t.title.clone();
                    }
                }
            }
        }
        out.sort_by_key(|s| std::cmp::Reverse(s.updated_at));
        Ok(out)
    }

    /// Chats in the Claude app, Codex and Antigravity you could import, newest first: not archived
    /// there, not in Relay already (one you archived here imports again as a restore).
    fn importable(&self) -> Result<Vec<Importable>> {
        let taken: HashSet<String> = self.db(store::sessions)?.into_iter().filter(|s| !s.hidden).map(|s| s.id).collect();
        let mut out = vec![];
        for d in self.desktop_sessions() {
            // Throwaway runs in the temp folder (like Relay's own live tests) aren't worth importing.
            if d.archived || taken.contains(&d.id) || codex::temp_folder(&d.cwd) {
                continue;
            }
            let file = claude::projects_dir().map(|dir| dir.join(claude::project_slug(&d.cwd)).join(format!("{}.jsonl", d.id)));
            let Some((info, updated)) = file.filter(|f| f.is_file()).and_then(|f| self.transcript_info(&f)) else { continue };
            let title = if d.title.is_empty() { info.title } else { d.title };
            out.push(Importable { id: d.id, provider: Provider::Claude, title, folder: d.cwd, updated_at: d.updated_at.max(updated) });
        }
        for t in self.codex_threads() {
            if taken.contains(&t.id) || codex::temp_folder(&t.cwd) {
                continue;
            }
            out.push(Importable { id: t.id, provider: Provider::Codex, title: t.title, folder: t.cwd, updated_at: t.updated_at });
        }
        // Relay's own Gemini sessions keep Antigravity's id as their thread, so they aren't offered.
        let threads: HashSet<String> = self.db(store::sessions)?.into_iter().filter_map(|s| s.thread_id).collect();
        for t in self.gemini_threads() {
            if taken.contains(&t.id) || threads.contains(&t.id) || codex::temp_folder(&t.cwd) {
                continue;
            }
            out.push(Importable { id: t.id, provider: Provider::Gemini, title: t.title, folder: t.cwd, updated_at: t.updated_at });
        }
        out.sort_by_key(|s| std::cmp::Reverse(s.updated_at));
        Ok(out)
    }

    /// Imports a chat from the Claude app, Codex or Antigravity: its folder joins the list if it
    /// isn't on it (Claude can only continue a chat where it started), and the chat becomes a Relay
    /// session, its history still read from the other app's file. One you'd archived here comes back.
    fn import(&self, session_id: &str) -> Result<Session> {
        let found = self.importable()?.into_iter().find(|i| i.id == session_id).ok_or(crate::error::Error::NotFound)?;
        let key = folder_key(&found.folder);
        let project = match self.db(store::projects)?.into_iter().find(|p| folder_key(&p.path) == key) {
            Some(p) => p,
            None => {
                let dir = PathBuf::from(&found.folder);
                let name = dir.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| found.folder.clone());
                let p = Project { id: new_id(), name, path: found.folder.clone(), created_at: claude::now() };
                self.db(|c| store::insert_project(c, &p))?;
                p
            }
        };
        self.db(|c| store::list_project(c, &project.id))?;
        match self.db(|c| store::session(c, session_id)) {
            Ok(mut s) => {
                s.hidden = false;
                self.db(|c| store::save_session(c, &s))?;
            }
            Err(_) => self.adopt(session_id)?,
        }
        if found.provider == Provider::Codex {
            self.codex_archive(session_id, false);
        }
        Ok(self.view(self.db(|c| store::session(c, session_id))?))
    }

    /// Archives a session, or with `forever` deletes it and Claude Code's saved conversation.
    fn delete(&self, session_id: &str, forever: bool) -> Result<()> {
        self.stop_session_process(session_id);
        self.extras.lock().unwrap().remove(session_id);
        // Only a session Relay has goes further: the file of one it doesn't is another app's.
        let session = self.db(|c| store::session(c, session_id))?;
        // A chat imported from another app is theirs, not Relay's: it can't be archived, and
        // deleting it only drops it from Relay (it can be imported again). Their saved
        // conversation and Codex thread are never touched.
        if session.is_imported() {
            if !forever {
                return Err(msg("An imported chat can't be archived. Delete it to take it out of Relay."));
            }
            return self.db(|c| store::delete_session(c, session_id));
        }
        if forever {
            if let Some((_, path)) = self.find_transcript(session_id) {
                // Its subagents' conversations sit in a folder of the same name beside it.
                let _ = std::fs::remove_dir_all(path.with_extension(""));
                std::fs::remove_file(&path)?;
            }
        }
        self.db(|c| {
            let mut s = store::session(c, session_id)?;
            // Deleted for good, or never run: the row goes, so it isn't in Archived.
            if forever || !s.started {
                return store::delete_session(c, session_id);
            }
            s.hidden = true;
            store::save_session(c, &s)
        })
    }

    /// Archives (or with `archived` false, unarchives) an imported Codex chat in Codex too. Only
    /// one Codex started: Relay's own Codex sessions have a thread id of their own.
    fn codex_archive(&self, session_id: &str, archived: bool) -> Option<Result<()>> {
        let s = self.db(|c| store::session(c, session_id)).ok()?;
        if s.provider != Provider::Codex || s.thread_id.as_deref() != Some(session_id) {
            return None;
        }
        let method = if archived { "thread/archive" } else { "thread/unarchive" };
        let done = self.codex_read(|r| r.call(method, serde_json::json!({ "threadId": session_id })).map(|_| ()))?;
        Some(done)
    }

    /// The Codex thread a session shows, if it's a Codex session: Some(None) for one that hasn't
    /// started its thread yet.
    fn codex_thread_for(&self, session_id: &str) -> Option<Option<String>> {
        match self.db(|c| store::session(c, session_id)) {
            Ok(s) if s.provider == Provider::Codex => Some(s.thread_id.or_else(|| s.started.then(|| s.id.clone()))),
            Ok(_) => None,
            Err(_) => self.codex.lock().unwrap().threads.iter().any(|t| t.id == session_id).then(|| Some(session_id.to_string())),
        }
    }

    /// How full a session's context window is. A live process reports it after each turn; for one
    /// that isn't running it's read now, and again once the conversation has moved on (a turn in the
    /// Claude app, say): Claude Code resumes it without sending anything, Codex's rollout file has
    /// its last token counts. Sends the session again when it has been read. None if it can't be
    /// (nothing said in it yet, or the CLI missing). `force` reads it again even if it's known.
    pub async fn read_context(self: &Arc<Self>, session_id: &str, force: bool) -> Result<Option<ContextUsage>> {
        let s = self.view(self.db(|c| store::session(c, session_id))?);
        let live = self.shown_live(session_id);
        if let Some(known) = s.context.as_ref().filter(|c| !force && (live.is_some() || c.at >= s.updated_at)) {
            return Ok(Some(known.clone()));
        }
        if !self.reading_context.lock().unwrap().insert(session_id.to_string()) {
            return Ok(None);
        }
        let read = self.read_context_now(&s, live).await;
        self.reading_context.lock().unwrap().remove(session_id);
        let Some(usage) = read else { return Ok(s.context) };
        self.context.lock().unwrap().insert(session_id.to_string(), usage.clone());
        self.emit_session(session_id);
        Ok(Some(Self::as_app_shows(&s, usage)))
    }

    async fn read_context_now(self: &Arc<Self>, s: &Session, live: Option<Arc<Live>>) -> Option<ContextUsage> {
        // Antigravity reports it only while a session runs, after each model call.
        if s.provider == Provider::Gemini {
            return None;
        }
        if s.provider == Provider::Codex {
            let thread = s.thread_id.clone().or_else(|| s.started.then(|| s.id.clone()))?;
            let listed = self.codex.lock().unwrap().threads.iter().find(|t| t.id == thread).and_then(|t| t.path.clone());
            return tauri::async_runtime::spawn_blocking(move || {
                let path = listed.map(PathBuf::from).or_else(|| codex::find_rollout(&thread))?;
                codex::context_from_rollout(&path)
            })
            .await
            .ok()
            .flatten();
        }
        // Running here: it answers between turns, and the answer comes back as an action.
        if let Some(live) = live {
            if !live.running.load(Ordering::SeqCst) {
                let _ = self.write(&live, claude::context_request());
            }
            return None;
        }
        let (project, _) = self.find_transcript(&s.id)?;
        let cli = claude::find_cli()?;
        claude::read_context(&cli, Path::new(&project.path), &s.id, s.model.as_deref()).await
    }

    /// A conversation's items: the live output while Claude runs here, otherwise Claude Code's
    /// saved file, which has anything said in it in the Claude app or the CLI too.
    pub fn items(&self, session_id: &str) -> Result<Vec<Item>> {
        if let Some(live) = self.shown_live(session_id) {
            return Ok(live.items.lock().unwrap().clone());
        }
        self.saved_items(session_id)
    }

    /// A conversation as it opens: its items, and whether the app it was imported from has deleted it.
    pub fn conversation(&self, session_id: &str) -> Result<Conversation> {
        let items = self.items(session_id)?;
        // Read first: a chat that still gives its messages is there, wherever its app keeps it now.
        // One that gives none may only have failed to read (Codex didn't start), so its file decides.
        let missing = !items.iter().any(|i| matches!(i.body, ItemBody::User { .. })) && self.deleted_elsewhere(session_id);
        Ok(Conversation { items, missing })
    }

    /// Whether this is an imported chat its own app has deleted.
    fn deleted_elsewhere(&self, session_id: &str) -> bool {
        self.shown_live(session_id).is_none()
            && self.db(|c| store::session(c, session_id)).is_ok_and(|s| s.is_imported() && !self.still_saved(&s))
    }

    /// Whether the app an imported chat came from still has its file. When there's no telling where
    /// that would be, it counts as there.
    fn still_saved(&self, s: &Session) -> bool {
        match s.provider {
            Provider::Claude => claude::projects_dir().is_none() || self.find_transcript(&s.id).is_some(),
            Provider::Codex => codex::home().is_none_or(|home| codex::has_rollout(&home, &s.id)),
            Provider::Gemini => gemini::has_conversation(&s.id),
        }
    }

    /// Claude Code's saved file, with what Relay knows on top. Empty before the first message.
    fn saved_items(&self, session_id: &str) -> Result<Vec<Item>> {
        if let Some(thread) = self.gemini_thread_for(session_id) {
            return self.gemini_items(session_id, thread);
        }
        let mut items = match self.codex_thread_for(session_id) {
            Some(Some(thread)) => match self.codex_read(|r| r.read(&thread)) {
                Some(Ok(t)) => codex::read_thread(&t, session_id),
                Some(Err(e)) => {
                    // A thread with no turns yet can't be read: nothing to show.
                    eprintln!("[agent] couldn't read Codex thread {thread}: {e}");
                    vec![]
                }
                None => vec![],
            },
            Some(None) => vec![],
            None => match self.find_transcript(session_id) {
                Some((_, path)) => claude::read_transcript(&path, session_id)?,
                None => vec![],
            },
        };
        if let Some(x) = self.extras.lock().unwrap().get(session_id) {
            for item in &mut items {
                if let ItemBody::Tool { approval, .. } = &mut item.body {
                    if let Some(a) = x.approvals.get(&item.id) {
                        *approval = Some(a.clone());
                    }
                }
            }
            // Codex keeps its own turn ends, with the ids Relay gave them: one of each.
            for extra in &x.items {
                if items.iter().any(|i| i.id == extra.id) {
                    continue;
                }
                let at = items.partition_point(|i| i.created_at <= extra.created_at);
                items.insert(at, extra.clone());
            }
        }
        for extra in self.db(|c| store::changes(c, session_id)).unwrap_or_default() {
            let at = items.partition_point(|i| i.created_at <= extra.created_at);
            items.insert(at, extra);
        }
        for (i, item) in items.iter_mut().enumerate() {
            item.seq = i as i64 + 1;
        }
        Ok(items)
    }

    /// The Gemini conversation a session shows, if it's a Gemini session: Some(None) for one that
    /// hasn't started its conversation yet.
    fn gemini_thread_for(&self, session_id: &str) -> Option<Option<gemini::Thread>> {
        let find = |id: &str| self.gemini.lock().unwrap().threads.iter().find(|t| t.id == id).cloned();
        match self.db(|c| store::session(c, session_id)) {
            Ok(s) if s.provider == Provider::Gemini => {
                let Some(id) = s.thread_id.or_else(|| s.started.then(|| s.id.clone())) else { return Some(None) };
                // One just started may not be listed yet: list again, then fall back to its folder.
                let thread = find(&id).or_else(|| {
                    self.gemini_refresh(true);
                    find(&id)
                });
                let thread = thread.or_else(|| {
                    let project = self.db(|c| store::project(c, &s.project_id)).ok()?;
                    Some(gemini::Thread { id, cwd: project.path, title: String::new(), updated_at: s.updated_at })
                });
                Some(thread)
            }
            Ok(_) => None,
            Err(_) => find(session_id).map(Some),
        }
    }

    /// A Gemini conversation's history, replayed by Antigravity, with what Relay knows on top. Its
    /// history has no times, so Relay's own turn ends (with their times and lengths) stand in for
    /// the ones it makes, and each turn's changed-files card follows the turn it was recorded for.
    fn gemini_items(&self, session_id: &str, thread: Option<gemini::Thread>) -> Result<Vec<Item>> {
        let mut items = match thread {
            Some(t) => match self.gemini_read(|r| r.read(&t)) {
                Some(Ok(updates)) => gemini::read_history(&updates, session_id, t.updated_at),
                Some(Err(e)) => {
                    eprintln!("[agent] couldn't read Gemini conversation {}: {e}", t.id);
                    vec![]
                }
                None => vec![],
            },
            None => vec![],
        };
        let mut rest: Vec<Item> = vec![];
        if let Some(x) = self.extras.lock().unwrap().get(session_id) {
            for item in &mut items {
                if let ItemBody::Tool { approval, .. } = &mut item.body {
                    if let Some(a) = x.approvals.get(&item.id) {
                        *approval = Some(a.clone());
                    }
                }
            }
            for extra in &x.items {
                match items.iter_mut().find(|i| i.id == extra.id) {
                    Some(old) => *old = extra.clone(),
                    None => rest.push(extra.clone()),
                }
            }
        }
        // Times run forward: each item takes the earliest time of a turn end after it.
        let mut at = i64::MAX;
        for item in items.iter_mut().rev() {
            at = at.min(item.created_at);
            item.created_at = at;
        }
        for change in self.db(|c| store::changes(c, session_id)).unwrap_or_default() {
            let after = change.id.split_once('@').map(|(_, turn)| turn.to_string());
            match after.and_then(|turn| items.iter().position(|i| i.id == turn)) {
                Some(i) => {
                    let mut change = change;
                    change.created_at = items[i].created_at;
                    items.insert(i + 1, change);
                }
                None => rest.push(change),
            }
        }
        for extra in rest {
            let at = items.partition_point(|i| i.created_at <= extra.created_at);
            items.insert(at, extra);
        }
        for (i, item) in items.iter_mut().enumerate() {
            item.seq = i as i64 + 1;
        }
        Ok(items)
    }

    /// Saves another app's chat as a Relay session, for `import`. Only its settings are kept: its
    /// history stays where that app has it.
    fn adopt(&self, session_id: &str) -> Result<()> {
        let gemini_thread = self.gemini.lock().unwrap().threads.iter().find(|t| t.id == session_id).cloned();
        if let Some(t) = gemini_thread {
            let project = self.db(store::projects)?.into_iter().find(|p| folder_key(&p.path) == folder_key(&t.cwd)).ok_or(crate::error::Error::NotFound)?;
            let mode = self.db(store::sessions)?.first().map(|s| s.mode).unwrap_or(Mode::Supervised);
            let session = Session {
                id: t.id.clone(),
                project_id: project.id,
                title: t.title,
                mode,
                plan: false,
                started: true,
                model: None,
                effort: None,
                created_at: t.updated_at,
                updated_at: t.updated_at,
                from_claude: false,
                renamed: false,
                hidden: false,
                live: false,
                running: false,
                waiting: 0,
                busy_elsewhere: false, reading_changes: false,
                context: None,
                origin: Some("Antigravity".into()),
                provider: Provider::Gemini,
                thread_id: Some(t.id),
            };
            return self.db(|c| store::save_session(c, &session));
        }
        let thread = self.codex.lock().unwrap().threads.iter().find(|t| t.id == session_id).cloned();
        if let Some(t) = thread {
            let project = self.db(store::projects)?.into_iter().find(|p| folder_key(&p.path) == folder_key(&t.cwd)).ok_or(crate::error::Error::NotFound)?;
            let mode = self.db(store::sessions)?.first().map(|s| s.mode).unwrap_or(Mode::Supervised);
            let session = Session {
                id: t.id.clone(),
                project_id: project.id,
                title: t.title,
                mode,
                plan: false,
                started: true,
                model: t.model,
                effort: None,
                created_at: t.updated_at,
                updated_at: t.updated_at,
                from_claude: false,
                renamed: false,
                hidden: false,
                live: false,
                running: false,
                waiting: 0,
                busy_elsewhere: false, reading_changes: false, context: None,
               
                origin: Some("Codex app".into()),
                provider: Provider::Codex,
                thread_id: Some(t.id),
            };
            return self.db(|c| store::save_session(c, &session));
        }
        let (project, path) = self.find_transcript(session_id).ok_or(crate::error::Error::NotFound)?;
        let (info, updated) = self.transcript_info(&path).ok_or_else(|| msg("That conversation's file can't be read."))?;
        let mode = self.db(store::sessions)?.first().map(|s| s.mode).unwrap_or(Mode::Supervised);
        let session = Session {
            id: session_id.into(),
            project_id: project.id,
            title: info.title,
            mode,
            plan: false,
            started: true,
            model: None,
            effort: None,
            created_at: updated,
            updated_at: updated,
            from_claude: true,
            renamed: false,
            hidden: false,
            live: false,
            running: false,
            waiting: 0, busy_elsewhere: false, reading_changes: false, context: None,
           
            origin: Some(info.origin),
            provider: Provider::Claude,
            thread_id: None,
            
        };
        self.db(|c| store::save_session(c, &session))
    }
    /// Sends a message, starting (or resuming) the session's process if needed. Relay itself sends
    /// through `send_with_images`; the live tests use this.
    #[cfg(test)]
    pub fn send(self: &Arc<Self>, session_id: &str, text: &str, model: Option<String>, effort: Option<String>) -> Result<()> {
        self.send_with_images(session_id, text, &[], model, effort)
    }

    /// As `send`, with pictures attached (data URLs) that go to Claude as image blocks.
    pub fn send_with_images(self: &Arc<Self>, session_id: &str, text: &str, images: &[String], model: Option<String>, effort: Option<String>) -> Result<()> {
        let text = text.trim().to_string();
        if text.is_empty() && images.is_empty() {
            return Ok(());
        }
        let shown = ItemBody::User { text: text.clone(), images: (!images.is_empty()).then(|| images.to_vec()) };
        self.send_as(session_id, &text, images, shown, model, effort)
    }

    /// Sends `text` to Claude, showing `shown` in the conversation.
    fn send_as(self: &Arc<Self>, session_id: &str, text: &str, images: &[String], shown: ItemBody, model: Option<String>, effort: Option<String>) -> Result<()> {
        let mut live = self.ensure_live(session_id, model.clone(), effort.clone())?;
        let warm = live.warm.lock().unwrap().take();
        if let Some(warm) = warm {
            // Started as you typed: used if it's still up and has the whole conversation.
            let session = self.db(|c| store::session(c, session_id))?;
            if live.exited.load(Ordering::SeqCst) || self.live_for(session_id).is_none_or(|l| l.generation != live.generation) || warm.mark != self.mark(&session) {
                self.drop_process(session_id, &live);
                live = self.ensure_live(session_id, model, effort)?;
            }
        }
        if live.running.load(Ordering::SeqCst) {
            return Err(msg("Claude is still working. Stop it first, or wait for it to finish."));
        }
        // Claude Code saves the message under this id too, which is what rewinding to it names.
        let uuid = new_id();
        self.save_item(&Item {
            id: format!("t:{uuid}"),
            session_id: session_id.into(),
            seq: 0,
            created_at: claude::now(),
            body: shown,
        });
        let first = self.db(|c| {
            let mut s = store::session(c, session_id)?;
            let first = s.title.is_empty();
            if first {
                s.title = title_from(text);
            }
            s.updated_at = claude::now();
            store::save_session(c, &s)?;
            Ok(first.then_some(s.title))
        })?;
        // Your first message's opening line stands in until Haiku names it, as the Claude app does.
        if let Some(placeholder) = first.filter(|_| !text.is_empty()) {
            self.name_session(session_id, text, placeholder);
        }
        live.running.store(true, Ordering::SeqCst);
        // Taken alongside Claude's first answer rather than before it, so sending isn't held up;
        // Claude can't change a file before the model has answered.
        if let Ok(project) = self.db(|c| store::session(c, session_id).and_then(|s| store::project(c, &s.project_id))) {
            let dir = PathBuf::from(project.path);
            *live.turn_start.lock().unwrap() = Some(tauri::async_runtime::spawn(async move { git::snapshot(&dir).await }));
        }
        let lines = match &mut *live.adapter.lock().unwrap() {
            Driver::Claude(_) => vec![claude::user_message_with(text, images, &uuid)],
            Driver::Codex(a) => a.turn(text, images),
            Driver::Gemini(a) => a.turn(text, images),
        };
        for line in lines {
            if let Err(e) = self.write(&live, line) {
                live.running.store(false, Ordering::SeqCst);
                return Err(e);
            }
        }
        self.emit_session(session_id);
        Ok(())
    }

    /// Asks Haiku for a short title for a new session from its first message, in the background,
    /// and uses it unless the title changed meanwhile (you renamed it, or the Claude app named it).
    /// Needs Claude Code even for a Codex session; without it the first line stays.
    fn name_session(self: &Arc<Self>, session_id: &str, message: &str, placeholder: String) {
        #[cfg(test)]
        if std::env::var_os("RELAY_LIVE_TITLES").is_none() {
            return;
        }
        let Some(cli) = claude::find_cli() else { return };
        let (agent, id, message) = (self.clone(), session_id.to_string(), message.to_string());
        tauri::async_runtime::spawn(async move {
            let Some(title) = claude::suggest_title(&cli, &message).await else { return };
            let changed = agent.db(|c| {
                let mut s = store::session(c, &id)?;
                if s.renamed || s.title != placeholder {
                    return Ok(false);
                }
                s.title = title;
                store::save_session(c, &s)?;
                Ok(true)
            });
            if matches!(changed, Ok(true)) {
                agent.emit_session(&id);
            }
        });
    }

    /// A turn ended: what changed in the project since you sent, from git, becomes the turn's
    /// changed-files card. Counted from the files themselves, so changes made by commands count
    /// too, and a file whose line endings alone changed doesn't.
    fn record_changes(self: &Arc<Self>, id: &str, live: &Arc<Live>) {
        let Some(start) = live.turn_start.lock().unwrap().take() else { return };
        // Placed at the turn's end even if your next message has gone out by the time git answers.
        let ended = claude::now();
        // Gemini's history has no times, so its card names the turn it follows (`changes:<id>@turn:<n>`).
        let turn = matches!(&*live.adapter.lock().unwrap(), Driver::Gemini(_))
            .then(|| live.items.lock().unwrap().iter().rev().find(|i| matches!(i.body, ItemBody::TurnEnd { .. })).map(|i| format!("@{}", i.id)))
            .flatten()
            .unwrap_or_default();
        let agent = self.clone();
        let live = live.clone();
        let id = id.to_string();
        tauri::async_runtime::spawn(async move {
            let read = async {
                let Ok(Some((root, from))) = start.await else { return None };
                let (_, to) = git::snapshot(&root).await?;
                match git::changes(&root, &from, &to).await {
                    Ok(files) => Some(ItemBody::Changes { files, snapshots: Some(git::Snapshots { from, to }) }),
                    Err(e) => {
                        eprintln!("[agent] couldn't read a turn's changes: {e}");
                        None
                    }
                }
            };
            if let Some(body) = read.await {
                let item = Item { id: format!("changes:{}{turn}", new_id()), session_id: id.clone(), seq: 0, created_at: ended, body };
                if let Err(e) = agent.db(|c| store::save_changes(c, &item)) {
                    eprintln!("[agent] couldn't keep a turn's changes: {e}");
                }
                agent.insert_changes(item);
            }
            live.reading_changes.store(false, Ordering::SeqCst);
            agent.emit_session(&id);
        });
    }

    /// Puts a turn's changes in the conversation at its time: in the live list while Claude runs
    /// (read from the database otherwise), then sends the whole list, since it may land before
    /// your next message rather than at the end.
    fn insert_changes(&self, item: Item) {
        if let Some(live) = self.live_for(&item.session_id) {
            let mut list = live.items.lock().unwrap();
            let at = list.partition_point(|i| i.created_at <= item.created_at);
            list.insert(at, item.clone());
            for (i, x) in list.iter_mut().enumerate() {
                x.seq = i as i64 + 1;
            }
        }
        self.emit_items(&item.session_id);
    }

    /// Your answer to an approval, a question or a plan.
    pub fn answer(&self, session_id: &str, request_id: &str, answer: Answer) -> Result<()> {
        let live = self
            .live_for(session_id)
            .ok_or_else(|| msg("This request expired: Claude isn't running for this session any more."))?;
        let (name, input) = live
            .adapter
            .lock()
            .unwrap()
            .request_input(request_id)
            .ok_or_else(|| msg("This request was already answered or has expired."))?;
        let codex = match &mut *live.adapter.lock().unwrap() {
            Driver::Codex(a) => Some(a.answer(request_id, answer.allow, answer.answers.clone(), answer.message.clone())),
            Driver::Gemini(a) => Some(a.answer(request_id, answer.allow, answer.message.clone())),
            Driver::Claude(_) => None,
        };
        if let Some(answered) = codex {
            let (line, item) = answered.ok_or_else(|| msg("This request was already answered or has expired."))?;
            self.write(&live, line)?;
            if let Some(item) = item {
                self.save_item(&item);
            }
            self.emit_session(session_id);
            return Ok(());
        }
        let input = match &answer.answers {
            Some(a) if name == "AskUserQuestion" => claude::with_answers(&input, a),
            _ => input,
        };
        self.write(&live, claude::permission_reply(request_id, answer.allow, &input, answer.message.as_deref()))?;
        let item = match &mut *live.adapter.lock().unwrap() {
            Driver::Claude(a) => a.answered(request_id, answer.allow, answer.answers, answer.message),
            Driver::Codex(_) | Driver::Gemini(_) => None,
        };
        if let Some(item) = item {
            self.save_item(&item);
        }
        // An approved plan ends plan mode; Claude carries on in the session's mode.
        if name == "ExitPlanMode" && answer.allow {
            let mode = self.db(|c| {
                let mut s = store::session(c, session_id)?;
                s.plan = false;
                store::save_session(c, &s)?;
                Ok(s.mode)
            })?;
            self.write(&live, claude::set_mode(&new_id(), mode, false))?;
        }
        self.emit_session(session_id);
        Ok(())
    }

    /// Relay is quitting: end every session's process now.
    pub fn shutdown(&self) {
        let all: Vec<Arc<Live>> = self.live.lock().unwrap().drain().map(|(_, l)| l).collect();
        for live in all {
            live.tx.lock().unwrap().take();
            kill_tree(live.pid);
        }
    }

    /// As `stop_session_process`, unless the session has another process by now.
    fn drop_process(&self, id: &str, live: &Arc<Live>) {
        if self.live_for(id).is_some_and(|l| l.generation == live.generation) {
            self.stop_session_process(id);
        }
    }

    fn stop_session_process(&self, id: &str) {
        if let Some(live) = self.live.lock().unwrap().remove(id) {
            live.tx.lock().unwrap().take();
            kill_tree(live.pid);
        }
    }

    /// Takes a Claude session back to just before your message `item_id` (`t:{uuid}`), as Claude
    /// Code's /rewind does. `code` puts the project's files back as they were then, from Claude
    /// Code's checkpoints; `conversation` cuts that message and everything after it. With both, a
    /// message without a checkpoint (sent before Relay kept them) still has its conversation
    /// rewound. Returns whether the files were put back.
    pub async fn rewind(self: &Arc<Self>, session_id: &str, item_id: &str, conversation: bool, code: bool) -> Result<bool> {
        let uuid = item_id.strip_prefix("t:").ok_or_else(|| msg("That message can't be rewound to."))?;
        let session = self.view(self.db(|c| store::session(c, session_id))?);
        if session.provider != Provider::Claude {
            return Err(msg("Only Claude sessions can be rewound."));
        }
        if session.running {
            return Err(msg("Claude is still working. Stop it first, or wait for it to finish."));
        }
        if session.busy_elsewhere {
            return Err(msg("This conversation is being worked on in another app."));
        }
        let (project, path) = self.find_transcript(session_id).ok_or_else(|| msg("This conversation's file can't be found."))?;
        let target = self
            .saved_items(session_id)?
            .into_iter()
            .find(|i| i.id == item_id)
            .ok_or_else(|| msg("That message isn't in the conversation any more."))?;
        // The idle process holds the conversation as it was: it's resumed from the file next time.
        self.stop_session_process(session_id);

        // Files first: the message's checkpoint is saved after it, so cutting it would lose it.
        let code = code && claude::has_checkpoint(&path, uuid);
        if !code && !conversation {
            return Err(msg("There's no checkpoint of the files for this message: it was sent before Relay kept them."));
        }
        if code {
            let cli = claude::find_cli().ok_or_else(|| msg(NOT_INSTALLED))?;
            let mut cmd = tokio::process::Command::new(&cli);
            cmd.args(claude::rewind_files_args(session_id, uuid))
                .current_dir(&project.path)
                .env(claude::CHECKPOINTS_ENV, "true")
                .stdin(Stdio::null())
                .kill_on_drop(true);
            #[cfg(windows)]
            cmd.creation_flags(CREATE_NO_WINDOW);
            let out = tokio::time::timeout(Duration::from_secs(60), cmd.output())
                .await
                .map_err(|_| msg("Claude Code took too long to restore the files."))?
                .map_err(|e| msg(format!("Couldn't start Claude Code: {e}")))?;
            if !out.status.success() {
                let why = [&out.stderr, &out.stdout].map(|b| String::from_utf8_lossy(b).trim().to_string()).into_iter().find(|s| !s.is_empty());
                return Err(msg(format!("Couldn't restore the files: {}", why.unwrap_or_else(|| "Claude Code gave no reason.".into()))));
            }
        }
        if conversation {
            // Killing the process can leave the file open a moment longer on Windows.
            let mut tries = 0;
            loop {
                match claude::cut_transcript(&path, uuid) {
                    Ok(true) => break,
                    Ok(false) => return Err(msg("That message isn't in the conversation's file.")),
                    Err(e) if tries < 5 => {
                        eprintln!("[agent] rewind: couldn't cut the conversation yet: {e}");
                        tries += 1;
                        tokio::time::sleep(Duration::from_millis(200)).await;
                    }
                    Err(e) => return Err(msg(format!("Couldn't rewind the conversation: {e}"))),
                }
            }
            self.db(|c| store::delete_changes_since(c, session_id, target.created_at))?;
            if let Some(x) = self.extras.lock().unwrap().get_mut(session_id) {
                x.items.retain(|i| i.created_at < target.created_at);
            }
            self.emit_items(session_id);
        }
        self.emit_session(session_id);
        Ok(code)
    }
}

/// Closes stdin so Claude exits on its own, and kills it if it hasn't after 10 seconds.
async fn close(live: &Arc<Live>) {
    live.tx.lock().unwrap().take();
    tokio::time::sleep(Duration::from_secs(10)).await;
    if !live.exited.load(Ordering::SeqCst) {
        kill_tree(live.pid);
    }
}

/// Ends a process and everything it started (Claude's shell commands too).
fn kill_tree(pid: u32) {
    if pid == 0 {
        return;
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new("kill").arg(pid.to_string()).status();
    }
}

const NOT_INSTALLED: &str =
    "Claude Code isn't installed, or Relay can't find it. Install it, run `claude` once in a terminal to sign in, then try again.";

fn title_from(text: &str) -> String {
    let line = text.lines().find(|l| !l.trim().is_empty()).unwrap_or("").trim();
    let mut t: String = line.chars().take(60).collect();
    if line.chars().count() > 60 {
        t.push('…');
    }
    t
}

// ---------------------------------------------------------------------------------------------
// Commands

type Ag<'a> = State<'a, Arc<Agent>>;

impl Cli {
    fn name(self) -> &'static str {
        match self {
            Cli::Claude => "Claude Code",
            Cli::Codex => "Codex",
        }
    }

    /// The command as typed in a terminal.
    fn program(self) -> &'static str {
        match self {
            Cli::Claude => "claude",
            Cli::Codex => "codex",
        }
    }

    fn not_installed(self) -> &'static str {
        match self {
            Cli::Claude => NOT_INSTALLED,
            Cli::Codex => codex::NOT_INSTALLED,
        }
    }

    async fn find(self) -> Option<PathBuf> {
        match self {
            Cli::Claude => claude::find_cli(),
            // Finding the Codex app asks PowerShell, which takes a moment.
            Cli::Codex => tauri::async_runtime::spawn_blocking(codex::find_cli).await.ok().flatten(),
        }
    }
}

#[tauri::command]
pub async fn agent_cli_status(cli: Cli) -> CliStatus {
    let Some(path) = cli.find().await else {
        return CliStatus { found: false, path: None, version: None, updated_by: UpdatedBy::You, error: Some(cli.not_installed().into()) };
    };
    let mut cmd = tokio::process::Command::new(&path);
    cmd.arg("--version").stdin(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let version = match tokio::time::timeout(Duration::from_secs(15), cmd.output()).await {
        Ok(Ok(out)) if out.status.success() => Some(String::from_utf8_lossy(&out.stdout).trim().to_string()),
        _ => None,
    };
    CliStatus {
        found: true,
        updated_by: match cli {
            Cli::Claude => UpdatedBy::Relay,
            Cli::Codex => codex::updated_by(&path),
        },
        path: Some(path.display().to_string()),
        error: version.is_none().then(|| format!("{} was found but didn't answer `{} --version`.", cli.name(), cli.program())),
        version,
    }
}

/// The newest version published. Neither CLI's `update` has a check-only mode, so Relay asks where
/// they look: npm's `latest` tag for Claude Code (its native installer's default channel follows
/// it), OpenAI's release channel for Codex (which can lag npm).
#[tauri::command]
pub async fn agent_cli_latest(cli: Cli) -> Result<String> {
    let url = match cli {
        Cli::Claude => "https://registry.npmjs.org/@anthropic-ai/claude-code/latest",
        Cli::Codex => "https://releases.openai.com/codex/channels/latest",
    };
    let body: Value = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()?
        .get(url)
        .header("accept", "application/json")
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    match cli {
        Cli::Claude => body.get("version").and_then(Value::as_str).map(str::to_string),
        Cli::Codex => codex::release_version(&body),
    }
    .ok_or_else(|| msg(format!("Couldn't tell which {} version is newest.", cli.name())))
}

/// Runs the CLI's own `update`, then reports what `--version` says afterwards. Sessions already
/// running keep the old version until they restart.
#[tauri::command]
pub async fn agent_cli_update(agent: Ag<'_>, cli: Cli) -> Result<CliStatus> {
    let program = cli.program();
    let Some(path) = cli.find().await else {
        return Err(msg(cli.not_installed()));
    };
    if cli == Cli::Codex && codex::updated_by(&path) != UpdatedBy::Relay {
        return Err(msg("Relay can only update a Codex CLI installed with OpenAI's installer."));
    }
    let mut cmd = tokio::process::Command::new(&path);
    cmd.arg("update").stdin(Stdio::null()).kill_on_drop(true);
    if cli == Cli::Codex {
        // Its installer asks questions otherwise, which nobody here could answer.
        cmd.env("CODEX_NON_INTERACTIVE", "1");
    }
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = tokio::time::timeout(Duration::from_secs(300), cmd.output())
        .await
        .map_err(|_| msg(format!("`{program} update` took more than five minutes, so Relay stopped waiting.")))?
        .map_err(|e| msg(format!("Couldn't run `{program} update`: {e}")))?;
    if !out.status.success() {
        let text = String::from_utf8_lossy(&out.stderr);
        let text = if text.trim().is_empty() { String::from_utf8_lossy(&out.stdout) } else { text };
        return Err(msg(format!("`{program} update` failed: {}", text.trim())));
    }
    if cli == Cli::Codex {
        // The reader is still the old version; the next read starts the new one. Closing it can wait
        // on a read in progress, so not on this thread.
        let agent = agent.inner().clone();
        let _ = tauri::async_runtime::spawn_blocking(move || agent.codex.lock().unwrap().reader = None).await;
    }
    Ok(agent_cli_status(cli).await)
}

#[tauri::command]
pub async fn agent_projects(agent: Ag<'_>) -> Result<Vec<Project>> {
    let agent = agent.inner().clone();
    tauri::async_runtime::spawn_blocking(move || agent.discover_projects())
        .await
        .map_err(|e| msg(e.to_string()))?
}

#[tauri::command(async)]
pub fn agent_add_project(agent: Ag<'_>, path: String) -> Result<Project> {
    let dir = PathBuf::from(&path);
    if !dir.is_dir() {
        return Err(msg("That isn't a folder."));
    }
    let path = dir.display().to_string();
    if let Some(p) = agent.db(|c| store::project_by_path(c, &path))? {
        agent.db(|c| store::list_project(c, &p.id))?;
        return Ok(p);
    }
    let name = dir.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| path.clone());
    let p = Project { id: new_id(), name, path, created_at: claude::now() };
    agent.db(|c| store::insert_project(c, &p).and_then(|_| store::list_project(c, &p.id)))?;
    Ok(p)
}

/// Takes the project off Relay's list. Its folder, Claude Code's files and its sessions' settings
/// stay; it comes back only when you add it again or import a chat that ran there.
#[tauri::command(async)]
pub fn agent_remove_project(agent: Ag<'_>, id: String) -> Result<()> {
    let sessions = agent.db(store::sessions)?;
    for s in sessions.iter().filter(|s| s.project_id == id) {
        agent.stop_session_process(&s.id);
    }
    agent.db(|c| store::remove_project(c, &id, claude::now()))
}

/// Relay's sessions: the ones started here and the ones you imported. Reading their saved files can
/// take a moment, so it runs off the main thread.
#[tauri::command]
pub async fn agent_sessions(agent: Ag<'_>) -> Result<Vec<Session>> {
    let agent = agent.inner().clone();
    tauri::async_runtime::spawn_blocking(move || agent.all_sessions())
        .await
        .map_err(|e| msg(e.to_string()))?
}

/// A session as it is before its first message.
fn blank_session(project_id: String, mode: Mode, plan: bool, provider: Provider) -> Session {
    let now = claude::now();
    Session {
        id: new_id(),
        project_id,
        title: String::new(),
        mode,
        plan,
        started: false,
        model: None,
        effort: None,
        created_at: now,
        updated_at: now,
        live: false,
        running: false,
        waiting: 0, busy_elsewhere: false, reading_changes: false, context: None,
        from_claude: false,
        renamed: false,
        hidden: false,
        origin: None,
        provider,
        thread_id: None,
    }
}

/// Whether an agent started for one of these new sessions can serve the other.
fn same_start(a: &Session, b: &Session) -> bool {
    a.project_id == b.project_id && a.mode == b.mode && a.plan == b.plan && a.provider == b.provider
}

#[tauri::command(async)]
pub fn agent_new_session(agent: Ag<'_>, project_id: String, mode: Mode, plan: bool, provider: Option<Provider>) -> Result<Session> {
    agent.db(|c| store::project(c, &project_id))?;
    agent.new_session(blank_session(project_id, mode, plan, provider.unwrap_or_default()))
}

/// You're typing in a session: its agent starts now, so your message doesn't wait for it.
#[tauri::command(async)]
pub fn agent_warm(agent: Ag<'_>, session_id: String, model: Option<String>, effort: Option<String>) -> Result<()> {
    let s = agent.db(|c| store::session(c, &session_id))?;
    agent.warm(s, model, effort)
}

/// As `agent_warm`, on the New session page.
#[tauri::command(async)]
pub fn agent_warm_new(agent: Ag<'_>, project_id: String, mode: Mode, plan: bool, provider: Provider, model: Option<String>, effort: Option<String>) -> Result<()> {
    agent.warm_new(blank_session(project_id, mode, plan, provider), model, effort)
}

/// Picks the agent for a session that hasn't started: after that it keeps the one it has.
#[tauri::command(async)]
pub fn agent_set_provider(agent: Ag<'_>, session_id: String, provider: Provider) -> Result<Session> {
    let s = agent.db(|c| {
        let mut s = store::session(c, &session_id)?;
        if s.started && s.provider != provider {
            return Err(msg("A session keeps the agent it started with."));
        }
        s.provider = provider;
        // Plan mode is Claude's alone for now.
        if provider != Provider::Claude {
            s.plan = false;
        }
        store::save_session(c, &s)?;
        Ok(s)
    })?;
    agent.stop_session_process(&session_id);
    agent.emit_session(&session_id);
    Ok(agent.view(s))
}

/// Sends a short-lived Claude Code control requests and returns its answer to the one with id
/// `want`. No message is sent, so nothing is billed. None if it doesn't answer.
async fn ask_claude(path: &std::path::Path, requests: String, want: &str) -> Option<Value> {
    let mut cmd = tokio::process::Command::new(path);
    cmd.args(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let mut child = cmd.spawn().ok()?;
    let mut stdin = child.stdin.take()?;
    stdin.write_all(requests.as_bytes()).await.ok()?;
    let mut lines = BufReader::new(child.stdout.take()?).lines();
    let read = async {
        while let Ok(Some(line)) = lines.next_line().await {
            let Ok(mut v) = serde_json::from_str::<Value>(&line) else { continue };
            if v["type"] == "control_response" && v["response"]["request_id"] == want {
                return Some(v["response"]["response"].take());
            }
        }
        None
    };
    let out = tokio::time::timeout(Duration::from_secs(20), read).await.ok().flatten();
    drop(stdin);
    let _ = child.kill().await;
    out
}

/// Your usage limits now, as /usage asks for them: `initialize`, then a `get_usage` request.
async fn read_claude_usage(path: &str) -> Option<Vec<types::UsageWindow>> {
    let ask = claude::initialize("init") + &claude::control_request("usage", serde_json::json!({ "subtype": "get_usage", "skip_behaviors": true }));
    claude::usage_report_of(&ask_claude(path.as_ref(), ask, "usage").await?)
}

/// How Relay reaches Claude, Codex and Gemini: each CLI, the login it uses and its usage limits.
#[tauri::command]
pub async fn agent_connections(agent: Ag<'_>) -> Result<Vec<AgentConnection>> {
    let agent = agent.inner().clone();
    let reader = agent.clone();
    let codex = tauri::async_runtime::spawn_blocking(move || reader.codex_connection());
    let reader = agent.clone();
    let gemini = tauri::async_runtime::spawn_blocking(move || reader.gemini_connection());

    let cli = agent_cli_status(Cli::Claude).await;
    let mut claude = AgentConnection {
        provider: Provider::Claude,
        version: cli.version.map(|v| v.trim_end_matches("(Claude Code)").trim().to_string()),
        path: cli.path.clone(),
        signed_in: false,
        account: None,
        plan: None,
        usage: agent.claude_usage.lock().unwrap().clone(),
        error: cli.error,
    };
    if let Some(path) = cli.path {
        let mut cmd = tokio::process::Command::new(&path);
        cmd.args(["auth", "status"]).stdin(Stdio::null()).kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        // It prints JSON either way; signed out, it exits with an error.
        match tokio::time::timeout(Duration::from_secs(15), cmd.output()).await {
            Ok(Ok(out)) => match serde_json::from_slice::<Value>(&out.stdout) {
                Ok(v) => (claude.signed_in, claude.account, claude.plan) = claude::auth_of(&v),
                Err(_) => claude.error = Some("Claude Code didn't answer `claude auth status`.".into()),
            },
            _ => claude.error = Some("Claude Code didn't answer `claude auth status`.".into()),
        }
        if claude.signed_in {
            if let Some(windows) = read_claude_usage(&path).await {
                let usage = Usage { windows, at: now_ms() };
                if let Ok(json) = serde_json::to_vec(&usage) {
                    let _ = std::fs::write(&agent.usage_file, json);
                }
                *agent.claude_usage.lock().unwrap() = Some(usage.clone());
                claude.usage = Some(usage);
            }
        }
    }
    let codex = codex.await.map_err(|e| msg(e.to_string()))?;
    let gemini = gemini.await.map_err(|e| msg(e.to_string()))?;
    Ok(vec![claude, codex, gemini])
}

/// The Gemini models Antigravity offers you, with each one's thinking levels. Empty without it.
#[tauri::command]
pub async fn agent_gemini_models() -> Result<Vec<codex::Model>> {
    tauri::async_runtime::spawn_blocking(|| match gemini::find_cli() {
        Some(exe) => gemini::models(&exe),
        None => Ok(vec![]),
    })
    .await
    .map_err(|e| msg(e.to_string()))?
}

/// The models Claude Code offers you, with each one's effort steps: its answer to `initialize`
/// lists them. Empty without Claude Code.
#[tauri::command]
pub async fn agent_claude_models() -> Result<Vec<codex::Model>> {
    let Some(path) = claude::find_cli() else { return Ok(vec![]) };
    let answer = ask_claude(&path, claude::initialize("init"), "init").await;
    answer.map(|v| claude::models_of(&v)).ok_or_else(|| msg("Claude Code didn't say which models it has."))
}

/// The models Codex offers you, with each one's effort steps. Empty without Codex.
#[tauri::command]
pub async fn agent_codex_models(agent: Ag<'_>) -> Result<Vec<codex::Model>> {
    let agent = agent.inner().clone();
    tauri::async_runtime::spawn_blocking(move || agent.codex_read(|r| r.models()).unwrap_or(Ok(vec![])))
        .await
        .map_err(|e| msg(e.to_string()))?
}

/// Which of these sessions are imported chats their own app has deleted. Only looks for their files,
/// so it's quick enough to ask before a dialog opens.
#[tauri::command]
pub async fn agent_deleted_elsewhere(agent: Ag<'_>, session_ids: Vec<String>) -> Result<Vec<String>> {
    let agent = agent.inner().clone();
    tauri::async_runtime::spawn_blocking(move || session_ids.into_iter().filter(|id| agent.deleted_elsewhere(id)).collect())
        .await
        .map_err(|e| msg(e.to_string()))
}

#[tauri::command]
pub async fn agent_items(agent: Ag<'_>, session_id: String) -> Result<Conversation> {
    let agent = agent.inner().clone();
    tauri::async_runtime::spawn_blocking(move || agent.conversation(&session_id))
        .await
        .map_err(|e| msg(e.to_string()))?
}

#[tauri::command(async)]
pub fn agent_send(agent: Ag<'_>, session_id: String, text: String, images: Option<Vec<String>>, model: Option<String>, effort: Option<String>) -> Result<()> {
    agent.inner().send_with_images(&session_id, &text, &images.unwrap_or_default(), model, effort)
}

#[tauri::command(async)]
pub fn agent_stop(agent: Ag<'_>, session_id: String) -> Result<()> {
    let Some(live) = agent.live_for(&session_id) else { return Ok(()) };
    if live.running.load(Ordering::SeqCst) {
        let line = match &mut *live.adapter.lock().unwrap() {
            Driver::Claude(a) => {
                a.interrupted();
                Some(claude::interrupt(&new_id()))
            }
            Driver::Codex(a) => a.interrupt(),
            Driver::Gemini(a) => a.interrupt(),
        };
        if let Some(line) = line {
            agent.write(&live, line)?;
        }
    }
    Ok(())
}

/// Your answer to an approval, a question or a plan.
#[tauri::command(async)]
pub fn agent_answer(agent: Ag<'_>, session_id: String, request_id: String, answer: Answer) -> Result<()> {
    agent.answer(&session_id, &request_id, answer)
}

#[tauri::command(async)]
pub fn agent_set_mode(agent: Ag<'_>, session_id: String, mode: Mode, plan: bool) -> Result<Session> {
    let s = agent.db(|c| {
        let mut s = store::session(c, &session_id)?;
        s.mode = mode;
        s.plan = plan;
        store::save_session(c, &s)?;
        Ok(s)
    })?;
    // Codex takes the mode as its process starts: the next message restarts an idle one.
    if let Some(live) = agent.live_for(&session_id).filter(|_| s.provider == Provider::Claude) {
        agent.write(&live, claude::set_mode(&new_id(), mode, plan))?;
    }
    agent.emit_session(&session_id);
    Ok(agent.view(s))
}

/// How full a session's context window is, for the session rail. See `Agent::read_context`.
#[tauri::command]
pub async fn agent_session_context(agent: Ag<'_>, session_id: String, force: Option<bool>) -> Result<Option<ContextUsage>> {
    agent.inner().clone().read_context(&session_id, force.unwrap_or(false)).await
}

/// The Claude app's "Allow bypass permissions mode": Bypass permissions is offered only while it's on.
#[tauri::command(async)]
pub fn agent_bypass_allowed() -> bool {
    claude::bypass_allowed()
}

/// Turns the Claude app's "Allow bypass permissions mode" on or off from Relay's settings.
#[tauri::command(async)]
pub fn agent_set_bypass_allowed(on: bool) -> Result<bool> {
    let changed = claude::set_bypass_allowed(on).map_err(|e| msg(format!("Couldn't change the Claude app's setting: {e}")))?;
    if changed == 0 {
        return Err(msg("Couldn't find the Claude app's settings. Is the Claude app installed and signed in?"));
    }
    Ok(claude::bypass_allowed())
}

#[tauri::command(async)]
pub fn agent_rename_session(agent: Ag<'_>, session_id: String, title: String) -> Result<()> {
    agent.db(|c| {
        let mut s = store::session(c, &session_id)?;
        s.title = title.trim().to_string();
        s.renamed = true;
        store::save_session(c, &s)
    })?;
    agent.emit_session(&session_id);
    Ok(())
}

/// Takes a session back to just before one of your messages: its files, its conversation, or both.
/// Returns whether the files were put back.
#[tauri::command]
pub async fn agent_rewind(agent: Ag<'_>, session_id: String, item_id: String, conversation: bool, code: bool) -> Result<bool> {
    let agent = agent.inner().clone();
    agent.rewind(&session_id, &item_id, conversation, code).await
}

/// Archives a session: Relay stops showing it, and Claude Code's saved conversation stays, so the
/// Claude app still has it. With `forever`, that saved conversation is deleted too.
#[tauri::command]
pub fn agent_delete_session(agent: Ag<'_>, session_id: String, forever: Option<bool>) -> Result<()> {
    agent.delete(&session_id, forever.unwrap_or(false))
}

/// Sessions you archived in Relay, most recent first, in folders still on the list and with a
/// title: the Archived menu above Settings, where each can be restored.
#[tauri::command(async)]
pub fn agent_archived_sessions(agent: Ag<'_>) -> Result<Vec<Session>> {
    let listed: HashSet<String> = agent.discover_projects()?.into_iter().map(|p| p.id).collect();
    let mut out: Vec<Session> = agent
        .db(store::sessions)?
        .into_iter()
        .filter(|s| s.hidden && !s.is_imported() && listed.contains(&s.project_id))
        .map(|s| agent.view(s))
        // Untitled ones are Claude Code's background and CLI runs an older Relay listed, archived
        // in bulk: nothing you'd bring back. They stay hidden, not deleted.
        .filter(|s| !s.title.trim().is_empty())
        .collect();
    out.sort_by_key(|s| std::cmp::Reverse(s.updated_at));
    Ok(out)
}

/// Brings an archived session back into Relay's list, with its history.
#[tauri::command(async)]
pub fn agent_restore_session(agent: Ag<'_>, session_id: String) -> Result<()> {
    agent.db(|c| {
        let mut s = store::session(c, &session_id)?;
        s.hidden = false;
        store::save_session(c, &s)
    })?;
    agent.emit_session(&session_id);
    if let Some(Err(e)) = agent.codex_archive(&session_id, false) {
        return Err(msg(format!("Restored in Relay, but Codex didn't unarchive it: {e}")));
    }
    Ok(())
}

/// Chats in the Claude app, Codex and Antigravity you could import into Relay, newest first.
#[tauri::command]
pub async fn agent_importable(agent: Ag<'_>) -> Result<Vec<Importable>> {
    let agent = agent.inner().clone();
    tauri::async_runtime::spawn_blocking(move || agent.importable()).await.map_err(|e| msg(e.to_string()))?
}

/// Imports one of them as a Relay session, in its own folder.
#[tauri::command]
pub async fn agent_import(agent: Ag<'_>, session_id: String) -> Result<Session> {
    let agent = agent.inner().clone();
    tauri::async_runtime::spawn_blocking(move || agent.import(&session_id)).await.map_err(|e| msg(e.to_string()))?
}

/// Tests that use Claude Code's folder take turns: one points CLAUDE_CONFIG_DIR elsewhere, and the
/// `claude` processes the live tests start would inherit it.
#[cfg(test)]
static CLAUDE_DIR: Mutex<()> = Mutex::new(());

#[cfg(test)]
mod tests {
    use super::*;

    fn wait_until(agent: &Arc<Agent>, id: &str, what: &str, done: impl Fn(&Session) -> bool) -> Session {
        let start = Instant::now();
        loop {
            let s = agent.view(agent.db(|c| store::session(c, id)).unwrap());
            if done(&s) {
                return s;
            }
            assert!(start.elapsed() < Duration::from_secs(120), "timed out waiting for {what}");
            std::thread::sleep(Duration::from_millis(200));
        }
    }

    fn texts(agent: &Agent, id: &str) -> String {
        agent.items(id).unwrap().iter().filter_map(|i| match &i.body {
            ItemBody::Text { text, .. } => Some(text.clone()),
            _ => None,
        }).collect::<Vec<_>>().join("\n")
    }

    /// Moving to folders you add: once, the listed folders with no session in 30 days go; the
    /// rest stay, and nothing is pruned again after that.
    #[test]
    fn prunes_folders_unused_for_30_days_once() {
        let data = tempfile::tempdir().unwrap();
        let mut agent = Agent::new(Box::new(|_, _| {}), data.path()).unwrap();
        agent.desktop_dirs = vec![];
        agent.codex.lock().unwrap().enabled = false;
        let day = 24 * 60 * 60 * 1000;
        let listed = |name: &str, used: i64| {
            let p = Project { id: new_id(), name: name.into(), path: format!("/work/{name}"), created_at: 0 };
            agent.db(|c| store::insert_project(c, &p).and_then(|_| store::list_project(c, &p.id))).unwrap();
            let s = Session {
                id: new_id(), project_id: p.id.clone(), title: "t".into(), mode: Mode::Supervised, plan: false,
                started: true, model: None, effort: None, created_at: used, updated_at: used, live: false, running: false, waiting: 0, busy_elsewhere: false, reading_changes: false, context: None,
                from_claude: false, renamed: false, hidden: false, origin: None, provider: Provider::Claude, thread_id: None,
            };
            agent.db(|c| store::save_session(c, &s)).unwrap();
            p
        };
        let fresh = listed("fresh", claude::now() - 2 * day);
        listed("stale", claude::now() - 40 * day);
        let names = |a: &Agent| a.discover_projects().unwrap().into_iter().map(|p| p.name).collect::<Vec<_>>();
        assert_eq!(names(&agent), ["fresh"]);
        // Later, an old folder you add yourself stays.
        listed("added later", claude::now() - 90 * day);
        assert_eq!(names(&agent), ["added later", "fresh"]);
        assert!(agent.discover_projects().unwrap().iter().any(|p| p.id == fresh.id));
        // The clean slate: the sessions from before went, the one saved since stays.
        assert_eq!(agent.db(store::sessions).unwrap().len(), 1);
    }

    /// History comes from Claude Code's file, with Relay's extras on top, and the watcher notices
    /// when the file changes elsewhere. No CLI needed.
    #[test]
    fn history_from_claude_codes_file() {
        let _turn = super::CLAUDE_DIR.lock().unwrap_or_else(|e| e.into_inner());
        let config = tempfile::tempdir().unwrap();
        std::env::set_var("CLAUDE_CONFIG_DIR", config.path());
        let data = tempfile::tempdir().unwrap();
        let events: Arc<Mutex<Vec<(String, Value)>>> = Arc::default();
        let log = events.clone();
        let desktop = tempfile::tempdir().unwrap();
        let mut agent = Agent::new(Box::new(move |e, v| log.lock().unwrap().push((e.into(), v))), data.path()).unwrap();
        agent.desktop_dirs = vec![desktop.path().to_path_buf()];
        let agent = Arc::new(agent);
        // Outside the temp folder, which the import list leaves out.
        let work = tempfile::tempdir_in(concat!(env!("CARGO_MANIFEST_DIR"), "/target")).unwrap();
        let cwd = work.path().display().to_string();

        let dir = claude::projects_dir().unwrap().join(claude::project_slug(&cwd));
        std::fs::create_dir_all(&dir).unwrap();
        let id = "0a6c6b1e-1111-4222-8333-944455556666";
        let path = dir.join(format!("{id}.jsonl"));
        // The desktop app's own record of it, and of an archived one in a scratch folder.
        let record = |archived: bool, cli: &str, folder: &str| {
            serde_json::json!({ "cliSessionId": cli, "cwd": folder, "title": "", "isArchived": archived, "lastActivityAt": 1 }).to_string()
        };
        std::fs::write(desktop.path().join("local_a.json"), record(false, id, &cwd)).unwrap();
        let scratch = tempfile::tempdir().unwrap();
        std::fs::write(desktop.path().join("local_b.json"), record(true, "0a6c6b1e-2222-4222-8333-944455556666", &scratch.path().display().to_string())).unwrap();
        // A conversation from the CLI alone, which the desktop app doesn't list.
        std::fs::write(dir.join("0a6c6b1e-3333-4222-8333-944455556666.jsonl"), r#"{"type":"user","message":{"role":"user","content":"From the CLI"}}"#).unwrap();
        let mut lines = vec![
            r#"{"type":"user","message":{"role":"user","content":"Fix the sync bug"},"uuid":"u1","entrypoint":"claude-desktop","timestamp":"2026-11-23T10:00:00.000Z"}"#.to_string(),
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"tu1","name":"Bash","input":{"command":"cargo test"}}]},"uuid":"a1","timestamp":"2026-11-23T10:00:01.000Z"}"#.to_string(),
            r#"{"type":"ai-title","aiTitle":"Calendar sync fix"}"#.to_string(),
        ];
        std::fs::write(&path, lines.join("\n")).unwrap();

        // A chat in the Claude app adds no folder and isn't Relay's: it's offered to import,
        // titled from its file. The CLI's conversation alone isn't offered.
        assert!(agent.discover_projects().unwrap().is_empty());
        assert!(agent.all_sessions().unwrap().is_empty());
        let offered = agent.importable().unwrap();
        assert_eq!(offered.iter().map(|i| (i.id.as_str(), i.title.as_str())).collect::<Vec<_>>(), [(id, "Calendar sync fix")]);
        // Imported, its folder joins the list and it's a Relay session from the Claude app.
        let s = agent.import(id).unwrap();
        assert_eq!((s.title.as_str(), s.origin.as_deref()), ("Calendar sync fix", Some("Claude app")));
        let project = agent.discover_projects().unwrap().into_iter().find(|p| p.path == cwd).unwrap();
        assert_eq!(s.project_id, project.id);
        assert!(agent.importable().unwrap().is_empty());
        let mine = tempfile::tempdir().unwrap();
        let added = Project { id: new_id(), name: "mine".into(), path: mine.path().display().to_string(), created_at: 0 };
        agent.db(|c| store::insert_project(c, &added).and_then(|_| store::list_project(c, &added.id))).unwrap();
        assert_eq!(agent.discover_projects().unwrap().len(), 2);

        let listed = agent.all_sessions().unwrap();
        assert_eq!(listed.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), [id]);

        // Your answer to an approval, which the file doesn't have, shows on its tool card.
        agent.remember(&Item {
            id: "tu1".into(), session_id: id.into(), seq: 0, created_at: 0,
            body: ItemBody::Tool {
                name: "Bash".into(), input: Value::Null, summary: String::new(), output: None, is_error: false, patch: None, images: None, files: None,
                approval: Some(Approval { request_id: "r1".into(), state: types::ApprovalState::Allowed, answers: None, message: None }),
            },
        });
        let items = agent.items(id).unwrap();
        assert_eq!(items.len(), 2);
        assert!(matches!(&items[1].body, ItemBody::Tool { approval: Some(a), .. } if a.state == types::ApprovalState::Allowed));
        assert_eq!(items.iter().map(|i| i.seq).collect::<Vec<_>>(), [1, 2]);

        // Used in the Claude app: the watcher tells the UI, and the next read has the new message.
        agent.check_files();
        lines.push(r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Fixed it."}]},"uuid":"a2","timestamp":"2026-11-23T10:05:00.000Z"}"#.into());
        std::thread::sleep(Duration::from_millis(20));
        std::fs::write(&path, lines.join("\n")).unwrap();
        agent.check_files();
        assert!(events.lock().unwrap().iter().any(|(e, v)| e == TRANSCRIPT_EVENT && v["sessionId"] == id));
        assert!(matches!(&agent.items(id).unwrap()[2].body, ItemBody::Text { text, .. } if text == "Fixed it."));
        // Another chat in the same folder that Relay doesn't list isn't news.
        std::fs::write(path.with_file_name("not-relays.jsonl"), &lines[0]).unwrap();
        agent.check_files();
        assert!(!events.lock().unwrap().iter().any(|(e, v)| e == TRANSCRIPT_EVENT && v["sessionId"] == "not-relays"));

        // A rename in Relay wins over the file's title; removing it hides it rather than letting it
        // come back as one from the Claude app.
        agent.db(|c| {
            let mut s = store::session(c, id)?;
            s.title = "Mine".into();
            s.renamed = true;
            store::save_session(c, &s)
        }).unwrap();
        assert!(agent.all_sessions().unwrap().iter().any(|s| s.id == id && s.title == "Mine"));

        // Archived in the desktop app, it stays in Relay: once imported, it's Relay's.
        std::thread::sleep(Duration::from_millis(20));
        std::fs::write(desktop.path().join("local_a.json"), record(true, id, &cwd)).unwrap();
        assert!(agent.all_sessions().unwrap().iter().any(|s| s.id == id));
        assert!(agent.discover_projects().unwrap().iter().any(|p| p.id == project.id));
        // Removed by you, it stays off the list, however recent its chats...
        agent.db(|c| store::remove_project(c, &project.id, 0)).unwrap();
        std::fs::write(desktop.path().join("local_a.json"), record(false, id, &cwd)).unwrap();
        assert!(!agent.discover_projects().unwrap().iter().any(|p| p.id == project.id));
        // ...until you add it again.
        agent.db(|c| store::list_project(c, &project.id)).unwrap();
        assert!(agent.discover_projects().unwrap().iter().any(|p| p.id == project.id));

        agent.db(|c| {
            let mut s = store::session(c, id)?;
            s.hidden = true;
            store::save_session(c, &s)
        }).unwrap();
        assert!(!agent.all_sessions().unwrap().iter().any(|s| s.id == id));
        // Its last session deleted, the project is still listed.
        assert!(agent.discover_projects().unwrap().iter().any(|p| p.id == project.id));

        // Its file deleted by the other app, it's missing rather than an empty chat, and the UI is
        // told. A card Relay kept for it doesn't make it look alive. Back again, it opens as before.
        assert!(!agent.conversation(id).unwrap().missing);
        assert!(!agent.deleted_elsewhere(id));
        agent.check_files();
        let saved = std::fs::read(&path).unwrap();
        std::fs::remove_file(&path).unwrap();
        events.lock().unwrap().clear();
        agent.check_files();
        assert!(events.lock().unwrap().iter().any(|(e, v)| e == TRANSCRIPT_EVENT && v["sessionId"] == id));
        let changes = Item { id: "ch1".into(), session_id: id.into(), seq: 0, created_at: 1, body: ItemBody::Changes { files: vec![], snapshots: None } };
        agent.db(|c| store::save_changes(c, &changes)).unwrap();
        assert!(agent.conversation(id).unwrap().missing);
        assert!(agent.deleted_elsewhere(id));
        std::fs::write(&path, saved).unwrap();
        assert!(!agent.conversation(id).unwrap().missing);

        // An imported chat is the other app's: it can't be archived, and deleting it only takes it
        // out of Relay. Told to again once it's gone, Relay leaves the other app's file alone.
        assert!(agent.delete(id, false).is_err());
        agent.delete(id, true).unwrap();
        assert!(agent.db(|c| store::session(c, id)).is_err());
        assert!(path.is_file());
        assert!(agent.delete(id, true).is_err());
        assert!(path.is_file(), "the Claude app's conversation is still there");
        // Nor does sending in a chat that's gone from Relay bring it back.
        assert!(agent.send(id, "Still there?", None, None).is_err());
        assert!(agent.db(|c| store::session(c, id)).is_err());
        assert!(agent.importable().unwrap().iter().any(|i| i.id == id), "it can be imported again");
        std::env::remove_var("CLAUDE_CONFIG_DIR");
    }

    /// The real Codex and Antigravity readers: neither starts with the session list or the background
    /// check, both start when read, close whole (Antigravity's worker too) once idle, and start again.
    /// Lists chats only: sends nothing. `cargo test live_readers_close -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn live_readers_close_when_idle() {
        let data = tempfile::tempdir().unwrap();
        let mut agent = Agent::new(Box::new(|_, _| {}), data.path()).unwrap();
        agent.desktop_dirs = vec![];
        agent.codex.lock().unwrap().enabled = true;
        agent.gemini.lock().unwrap().enabled = true;
        // Past the one-time prune, which does list Codex's threads.
        agent.discover_projects().unwrap();
        agent.close_idle_readers(Duration::ZERO);
        agent.all_sessions().unwrap();
        agent.check_files();
        assert!(!agent.codex_running() && !agent.gemini_running(), "nothing needs them yet");
        // Processes of these CLIs that this test started, directly or through one it started.
        let ours = || {
            let script = format!("$a=Get-CimInstance Win32_Process; $i=@({}); do{{$n=$i.Count; $i+=@($a|?{{$i -contains $_.ParentProcessId -and $i -notcontains $_.ProcessId}}|%{{$_.ProcessId}})}}while($i.Count -gt $n); ($a|?{{$i -contains $_.ProcessId -and $_.Name -in 'agy.exe','codex.exe'}}|%{{$_.ProcessId}}) -join ','", std::process::id());
            let out = std::process::Command::new("powershell").args(["-NoProfile", "-Command", &script]).output().unwrap();
            String::from_utf8_lossy(&out.stdout).trim().split(',').filter_map(|p| p.parse::<u32>().ok()).collect::<Vec<_>>()
        };
        for round in 1..=3 {
            let t = Instant::now();
            agent.codex_read(|r| r.threads()).unwrap().unwrap();
            let codex = t.elapsed();
            let t = Instant::now();
            agent.codex_read(|r| r.threads()).unwrap().unwrap();
            let codex_warm = t.elapsed();
            let t = Instant::now();
            agent.gemini_read(|r| r.threads()).unwrap().unwrap();
            let gemini = t.elapsed();
            let t = Instant::now();
            agent.gemini_read(|r| r.threads()).unwrap().unwrap();
            println!("round {round}: Codex {codex:?} starting, {codex_warm:?} up; Gemini {gemini:?} starting, {:?} up", t.elapsed());
            let pids = ours();
            assert!(pids.len() >= 2, "both up: {pids:?}");
            agent.close_idle_readers(HELPER_IDLE);
            assert!(agent.codex_running() && agent.gemini_running(), "just used");
            // A background check doesn't count as use.
            let used = (agent.codex.lock().unwrap().used, agent.gemini.lock().unwrap().used);
            agent.codex.lock().unwrap().stamp = None;
            agent.gemini.lock().unwrap().stamp = None;
            agent.check_files();
            assert_eq!(used, (agent.codex.lock().unwrap().used, agent.gemini.lock().unwrap().used));
            agent.close_idle_readers(Duration::ZERO);
            agent.check_files();
            assert!(!agent.codex_running() && !agent.gemini_running());
            std::thread::sleep(Duration::from_millis(500));
            let out = std::process::Command::new("tasklist").args(["/FO", "CSV", "/NH"]).output().unwrap();
            let list = String::from_utf8_lossy(&out.stdout).to_string();
            let left: Vec<_> = pids.iter().filter(|p| list.lines().any(|l| (l.starts_with("\"agy.exe") || l.starts_with("\"codex.exe")) && l.contains(&format!("\"{p}\"")))).collect();
            assert!(left.is_empty(), "still running: {left:?} of {pids:?}");
            println!("  closed all {} processes", pids.len());
        }
    }

    /// One real Codex thread through the manager: a reply, a resume after the process ends, an
    /// approval, then its history read back from Codex and the thread listed in its project. It
    /// leaves one thread (in a deleted temp folder) in your Codex history: archive it there.
    /// `cargo test agent::tests::live_codex -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn live_codex() {
        let data = tempfile::tempdir().unwrap();
        let work = tempfile::tempdir().unwrap();
        let mut agent = Agent::new(Box::new(|_, _| {}), data.path()).unwrap();
        agent.desktop_dirs = vec![];
        agent.codex.lock().unwrap().enabled = true;
        let agent = Arc::new(agent);
        let project = Project { id: new_id(), name: "work".into(), path: work.path().display().to_string(), created_at: 0 };
        agent.db(|c| store::insert_project(c, &project)).unwrap();
        let s = Session {
            id: new_id(), project_id: project.id.clone(), title: String::new(), mode: Mode::Supervised, plan: false,
            started: false, model: None, effort: None, created_at: 0, updated_at: 0, live: false, running: false, waiting: 0, busy_elsewhere: false, reading_changes: false, context: None,
            from_claude: false, renamed: false, hidden: false, origin: None, provider: Provider::Codex, thread_id: None,
        };
        agent.db(|c| store::save_session(c, &s)).unwrap();
        let pick = || (Some("gpt-6-luna".to_string()), Some("low".to_string()));

        let (m, e) = pick();
        agent.send(&s.id, "Reply with just the word: pineapple", m, e).unwrap();
        let after = wait_until(&agent, &s.id, "first reply", |x| !x.running);
        let thread = agent.db(|c| store::session(c, &s.id)).unwrap().thread_id.expect("the thread's id is kept");
        println!("thread {thread}");
        assert!(after.started && after.live, "{after:?}");
        assert!(texts(&agent, &s.id).to_lowercase().contains("pineapple"), "{}", texts(&agent, &s.id));

        // The process ends; the next message resumes the same thread.
        agent.shutdown();
        wait_until(&agent, &s.id, "process to end", |x| !x.live);
        let (m, e) = pick();
        agent.send(&s.id, "Which word did I ask you to reply with? Reply with just that word.", m, e).unwrap();
        wait_until(&agent, &s.id, "resumed reply", |x| !x.running);
        let all = texts(&agent, &s.id).to_lowercase();
        assert_eq!(all.matches("pineapple").count(), 2, "{all}");

        // An approval: Manual asks before a command that writes.
        let (m, e) = pick();
        agent.send(&s.id, "Run this shell command exactly: echo hi > hi.txt   Then reply with just: done", m, e).unwrap();
        wait_until(&agent, &s.id, "approval request", |x| x.waiting > 0 || !x.running);
        let request = agent.items(&s.id).unwrap().into_iter().find_map(|i| match i.body {
            ItemBody::Tool { approval: Some(a), .. } if a.state == types::ApprovalState::Pending => Some(a.request_id),
            _ => None,
        }).unwrap_or_else(|| panic!("a pending approval item: {:#?}", agent.items(&s.id).unwrap().iter().rev().take(4).collect::<Vec<_>>()));
        agent.answer(&s.id, &request, Answer { allow: true, message: None, answers: None }).unwrap();
        wait_until(&agent, &s.id, "turn after approval", |x| !x.running);
        assert!(work.path().join("hi.txt").exists());

        let kinds = |items: &[Item]| -> Vec<&'static str> { items.iter().map(|i| match i.body {
            ItemBody::User { .. } => "user", ItemBody::Text { .. } => "text", ItemBody::Thinking { .. } => "thinking", ItemBody::Tool { .. } => "tool",
            ItemBody::TurnEnd { .. } => "turnEnd", ItemBody::Notice { .. } => "notice", ItemBody::Changes { .. } => "changes",
        }).collect() };
        let live = kinds(&agent.items(&s.id).unwrap());
        println!("live {live:?}");
        for i in agent.items(&s.id).unwrap().iter().filter(|i| matches!(i.body, ItemBody::TurnEnd { .. })) { println!("{} {:?}", i.id, i.body); }
        assert_eq!(live.iter().filter(|k| **k == "turnEnd").count(), 3);

        // Once it ends, the history comes from Codex itself, and the thread is in its project.
        let s = wait_until(&agent, &s.id, "idle shutdown", |x| !x.live);
        let saved = kinds(&agent.items(&s.id).unwrap());
        println!("saved {saved:?}");
        assert_eq!(saved.iter().filter(|k| **k == "user").count(), 3, "{saved:?}");
        assert!(saved.contains(&"tool"), "{saved:?}");
        let listed = agent.all_sessions().unwrap();
        assert!(listed.iter().any(|x| x.id == s.id && x.provider == Provider::Codex), "{listed:?}");
        assert!(!listed.iter().any(|x| x.id == thread), "the thread shows once, as Relay's session");
    }

    /// One real Gemini conversation through the manager, as `live_codex`: a reply, a resume after
    /// the process ends, an approval, then its history replayed by Antigravity with Relay's turn ends
    /// kept. It leaves one conversation (in a deleted temp folder) in Antigravity's history.
    /// `cargo test agent::tests::live_gemini -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn live_gemini() {
        let data = tempfile::tempdir().unwrap();
        let work = tempfile::tempdir().unwrap();
        let mut agent = Agent::new(Box::new(|_, _| {}), data.path()).unwrap();
        agent.desktop_dirs = vec![];
        agent.gemini.lock().unwrap().enabled = true;
        let agent = Arc::new(agent);
        // The one-time moves in agent.db first: they'd clear the session made below.
        agent.discover_projects().unwrap();
        let project = Project { id: new_id(), name: "work".into(), path: work.path().display().to_string(), created_at: 0 };
        agent.db(|c| store::insert_project(c, &project).and_then(|_| store::list_project(c, &project.id))).unwrap();
        let s = Session {
            id: new_id(), project_id: project.id.clone(), title: String::new(), mode: Mode::Supervised, plan: false,
            started: false, model: None, effort: None, created_at: 0, updated_at: 0, live: false, running: false, waiting: 0, busy_elsewhere: false, reading_changes: false, context: None,
            from_claude: false, renamed: false, hidden: false, origin: None, provider: Provider::Gemini, thread_id: None,
        };
        agent.db(|c| store::save_session(c, &s)).unwrap();
        let pick = || (Some("gemini-helium".to_string()), Some("low".to_string()));

        let (m, e) = pick();
        agent.send(&s.id, "Reply with just the word: pineapple", m, e).unwrap();
        let after = wait_until(&agent, &s.id, "first reply", |x| !x.running);
        let thread = agent.db(|c| store::session(c, &s.id)).unwrap().thread_id.expect("the conversation's id is kept");
        println!("conversation {thread}");
        assert!(after.started && after.live, "{after:?}");
        assert!(texts(&agent, &s.id).to_lowercase().contains("pineapple"), "{}", texts(&agent, &s.id));
        assert!(after.context.is_some_and(|c| c.used > 0), "context from usage updates");

        // The process ends; the next message resumes the same conversation.
        agent.shutdown();
        wait_until(&agent, &s.id, "process to end", |x| !x.live);
        let (m, e) = pick();
        agent.send(&s.id, "Which word did I ask you to reply with? Reply with just that word.", m, e).unwrap();
        wait_until(&agent, &s.id, "resumed reply", |x| !x.running);
        let all = texts(&agent, &s.id).to_lowercase();
        assert_eq!(all.matches("pineapple").count(), 2, "{all}");

        // An approval: Manual asks before a command.
        let (m, e) = pick();
        agent.send(&s.id, "Run this shell command exactly: echo hi > hi.txt   Then reply with just: done", m, e).unwrap();
        wait_until(&agent, &s.id, "approval request", |x| x.waiting > 0 || !x.running);
        let request = agent.items(&s.id).unwrap().into_iter().find_map(|i| match i.body {
            ItemBody::Tool { approval: Some(a), .. } if a.state == types::ApprovalState::Pending => Some(a.request_id),
            _ => None,
        }).unwrap_or_else(|| panic!("a pending approval item: {:#?}", agent.items(&s.id).unwrap().iter().rev().take(4).collect::<Vec<_>>()));
        agent.answer(&s.id, &request, Answer { allow: true, message: None, answers: None }).unwrap();
        wait_until(&agent, &s.id, "turn after approval", |x| !x.running);
        assert!(work.path().join("hi.txt").exists());

        let kinds = |items: &[Item]| -> Vec<&'static str> { items.iter().map(|i| match i.body {
            ItemBody::User { .. } => "user", ItemBody::Text { .. } => "text", ItemBody::Thinking { .. } => "thinking", ItemBody::Tool { .. } => "tool",
            ItemBody::TurnEnd { .. } => "turnEnd", ItemBody::Notice { .. } => "notice", ItemBody::Changes { .. } => "changes",
        }).collect() };
        let live = kinds(&agent.items(&s.id).unwrap());
        println!("live {live:?}");
        assert_eq!(live.iter().filter(|k| **k == "turnEnd").count(), 3);

        // Once it ends, the history is Antigravity's replay, with Relay's turn ends (and their lengths) in it.
        let s = wait_until(&agent, &s.id, "idle shutdown", |x| !x.live);
        let items = agent.items(&s.id).unwrap();
        let saved = kinds(&items);
        println!("saved {saved:?}");
        assert_eq!(saved.iter().filter(|k| **k == "user").count(), 3, "{saved:?}");
        assert_eq!(saved.iter().filter(|k| **k == "turnEnd").count(), 3, "{saved:?}");
        assert!(saved.contains(&"tool"), "{saved:?}");
        assert!(items.iter().any(|i| matches!(i.body, ItemBody::TurnEnd { duration_ms, .. } if duration_ms > 0)), "Relay's turn ends kept");
        assert!(items.windows(2).all(|w| w[0].created_at <= w[1].created_at), "times run forward");
        let listed = agent.all_sessions().unwrap();
        assert!(listed.iter().any(|x| x.id == s.id && x.provider == Provider::Gemini), "{listed:?}");
        assert!(!agent.importable().unwrap().iter().any(|x| x.id == thread), "Relay's own conversation isn't offered for import");
    }

    /// Starting ahead of your message, with all three real CLIs and nothing sent: it shows nowhere, the
    /// new session takes it over, and it closes by itself. Then with Claude (Haiku), a message goes to
    /// the process already up, and to a fresh one if another app has added to the conversation.
    /// `cargo test agent::tests::live_warm -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn live_warm() {
        let _turn = super::CLAUDE_DIR.lock().unwrap_or_else(|e| e.into_inner());
        let data = tempfile::tempdir().unwrap();
        let work = tempfile::tempdir().unwrap();
        let events = Arc::new(Mutex::new(0));
        let count = events.clone();
        let mut agent = Agent::new(Box::new(move |_, _| *count.lock().unwrap() += 1), data.path()).unwrap();
        agent.desktop_dirs = vec![];
        let agent = Arc::new(agent);
        let project = Project { id: new_id(), name: "work".into(), path: work.path().display().to_string(), created_at: 0 };
        agent.db(|c| store::insert_project(c, &project)).unwrap();
        let blank = |p| blank_session(project.id.clone(), Mode::Supervised, false, p);

        for provider in [Provider::Claude, Provider::Codex, Provider::Gemini] {
            agent.warm_new(blank(provider), None, None).unwrap();
            let id = agent.prepared.lock().unwrap().as_ref().unwrap().id.clone();
            let first = agent.live_for(&id).unwrap();
            // Typing on keeps the same one.
            agent.warm_new(blank(provider), None, None).unwrap();
            assert_eq!(agent.live_for(&id).unwrap().generation, first.generation);
            std::thread::sleep(Duration::from_millis(1500));
            assert!(!first.exited.load(Ordering::SeqCst), "{provider:?} stays up");
            assert_eq!(*events.lock().unwrap(), 0, "{provider:?} shows nothing");
            assert!(agent.db(store::sessions).unwrap().iter().all(|s| s.id != id), "nor is it saved");
            let s = agent.new_session(blank(provider)).unwrap();
            assert_eq!(s.id, id, "the new session takes it over");
            let shown = agent.view(s);
            assert!(!shown.live && !shown.started && shown.thread_id.is_none(), "{shown:?}");
            let start = Instant::now();
            while agent.live_for(&id).is_some() {
                assert!(start.elapsed() < Duration::from_secs(10), "{provider:?} closes by itself");
                std::thread::sleep(Duration::from_millis(100));
            }
            assert_eq!(*events.lock().unwrap(), 0, "{provider:?} goes quietly");
        }

        // Another folder, mode or agent isn't the same session.
        agent.warm_new(blank(Provider::Codex), None, None).unwrap();
        let left = agent.prepared.lock().unwrap().as_ref().unwrap().id.clone();
        let s = agent.new_session(blank(Provider::Claude)).unwrap();
        assert!(s.id != left && agent.live_for(&left).is_none());

        agent.warm(s.clone(), None, None).unwrap();
        let first = agent.live_for(&s.id).unwrap().generation;
        agent.send(&s.id, "Reply with just the word: pineapple", None, None).unwrap();
        assert_eq!(agent.live_for(&s.id).unwrap().generation, first, "sent to the one already up");
        wait_until(&agent, &s.id, "first reply", |x| !x.running);
        assert!(texts(&agent, &s.id).to_lowercase().contains("pineapple"));
        let before = wait_until(&agent, &s.id, "idle shutdown", |x| !x.live);
        let (_, path) = agent.find_transcript(&s.id).unwrap();
        wait_until(&agent, &s.id, "the file to settle", |_| std::fs::metadata(&path).unwrap().modified().unwrap().elapsed().is_ok_and(|t| t.as_millis() > 500));

        // Resumed while you type: Claude Code writes to the file, but the session stays put in the list.
        let len = std::fs::metadata(&path).unwrap().len();
        let row = || agent.db(|c| store::session(c, &s.id)).unwrap();
        agent.warm(row(), None, None).unwrap();
        std::thread::sleep(Duration::from_millis(1000));
        println!("the file grew by {} bytes", std::fs::metadata(&path).unwrap().len() - len);
        let after = agent.view(row());
        assert!(!after.live && after.updated_at == before.updated_at, "{before:?} {after:?}");
        // Another app adds a message: the one that's up doesn't have it.
        let old = agent.live_for(&s.id).unwrap().generation;
        // Replies to whatever the conversation ends with, which may be an attachment of Claude Code's.
        let last = std::fs::read_to_string(&path).unwrap().lines().rev().find_map(|l| serde_json::from_str::<Value>(l).ok()?["uuid"].as_str().map(String::from)).unwrap();
        let mut file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        let line = serde_json::json!({ "parentUuid": last, "isSidechain": false, "userType": "external", "cwd": project.path, "sessionId": s.id, "version": "2.1.0", "type": "user",
            "message": { "role": "user", "content": "The other word is mango." }, "uuid": new_id(), "timestamp": chrono::Utc::now().to_rfc3339() });
        std::io::Write::write_all(&mut file, format!("{line}\n").as_bytes()).unwrap();
        agent.send(&s.id, "Reply with just the other word.", None, None).unwrap();
        assert!(agent.live_for(&s.id).unwrap().generation != old, "a fresh one, with all of it");
        wait_until(&agent, &s.id, "second reply", |x| !x.running);
        assert!(texts(&agent, &s.id).to_lowercase().contains("mango"), "{}", texts(&agent, &s.id));
        agent.shutdown();
        std::thread::sleep(Duration::from_millis(500));
        agent.delete(&s.id, true).unwrap();
        let _ = std::fs::remove_dir(path.parent().unwrap()); // only if empty
    }

    /// The session manager against the real `claude` CLI (Haiku): a reply is stored, the session
    /// resumes after its process ends, and an approval goes through.
    /// `cargo test agent::tests::live_session -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn live_session() {
        let _turn = super::CLAUDE_DIR.lock().unwrap_or_else(|e| e.into_inner());
        let data = tempfile::tempdir().unwrap();
        let work = tempfile::tempdir().unwrap();
        let desktop = tempfile::tempdir().unwrap();
        let mut agent = Agent::new(Box::new(|_, _| {}), data.path()).unwrap();
        agent.desktop_dirs = vec![desktop.path().to_path_buf()];
        let agent = Arc::new(agent);
        let project = Project { id: new_id(), name: "work".into(), path: work.path().display().to_string(), created_at: 0 };
        agent.db(|c| store::insert_project(c, &project)).unwrap();
        let s = Session {
            id: new_id(), project_id: project.id.clone(), title: String::new(), mode: Mode::Supervised, plan: false,
            started: false, model: None, effort: None, created_at: 0, updated_at: 0, live: false, running: false, waiting: 0, busy_elsewhere: false, reading_changes: false, context: None,
            from_claude: false, renamed: false, hidden: false, origin: None, provider: Provider::Claude, thread_id: None,
        };
        agent.db(|c| store::save_session(c, &s)).unwrap();

        agent.send(&s.id, "Reply with just the word: pineapple", None, None).unwrap();
        let after = wait_until(&agent, &s.id, "first reply", |x| !x.running);
        assert!(after.started && after.live, "{after:?}");
        assert_eq!(after.title, "Reply with just the word: pineapple");
        assert!(texts(&agent, &s.id).to_lowercase().contains("pineapple"), "{}", texts(&agent, &s.id));

        // The process ends (as after 2 idle minutes or a Relay restart); the next message resumes.
        agent.shutdown();
        wait_until(&agent, &s.id, "process to end", |x| !x.live);
        agent.send(&s.id, "Which word did I ask you to reply with? Reply with just that word.", None, None).unwrap();
        wait_until(&agent, &s.id, "resumed reply", |x| !x.running);
        let all = texts(&agent, &s.id).to_lowercase();
        assert_eq!(all.matches("pineapple").count(), 2, "{all}");

        // An approval through the manager.
        agent.send(&s.id, "Use the Bash tool to run exactly: echo hi > hi.txt   Then reply with just: done", None, None).unwrap();
        wait_until(&agent, &s.id, "approval request", |x| x.waiting > 0);
        let request = agent.items(&s.id).unwrap().into_iter().find_map(|i| match i.body {
            ItemBody::Tool { approval: Some(a), .. } if a.state == types::ApprovalState::Pending => Some(a.request_id),
            _ => None,
        }).expect("a pending approval item");
        agent.answer(&s.id, &request, Answer { allow: true, message: None, answers: None }).unwrap();
        wait_until(&agent, &s.id, "turn after approval", |x| !x.running);
        assert!(work.path().join("hi.txt").exists());

        let items = agent.items(&s.id).unwrap();
        let kinds: Vec<&str> = items.iter().map(|i| match i.body {
            ItemBody::User { .. } => "user", ItemBody::Text { .. } => "text", ItemBody::Thinking { .. } => "thinking", ItemBody::Tool { .. } => "tool",
            ItemBody::TurnEnd { .. } => "turnEnd", ItemBody::Notice { .. } => "notice", ItemBody::Changes { .. } => "changes",
        }).collect();
        println!("{kinds:?}");
        assert_eq!(kinds.iter().filter(|k| **k == "turnEnd").count(), 3);
        assert!(!kinds.contains(&"notice"), "no unexpected-stop notices: {kinds:?}");

        // Left idle, the process ends by itself (IDLE is 3 s in tests).
        let s = wait_until(&agent, &s.id, "idle shutdown", |x| !x.live);
        assert!(!s.running && s.waiting == 0);

        // A conversation started outside Relay (as the Claude app does) can be imported, reads,
        // and continues here with its memory.
        let outside = new_id();
        let ran = std::process::Command::new(claude::find_cli().unwrap())
            .args(["-p", "Reply with just the word: mango", "--model", "haiku", "--session-id", &outside])
            .current_dir(work.path())
            .output()
            .unwrap();
        assert!(ran.status.success(), "{}", String::from_utf8_lossy(&ran.stderr));
        // As the desktop app lists it. Relay leaves it out until it's imported.
        let record = serde_json::json!({ "cliSessionId": outside, "cwd": project.path, "title": "", "lastActivityAt": 1 });
        std::fs::write(desktop.path().join("local_outside.json"), record.to_string()).unwrap();
        assert!(!agent.all_sessions().unwrap().iter().any(|x| x.id == outside), "not listed before importing");
        assert!(agent.importable().unwrap().iter().any(|i| i.id == outside), "offered for import");
        let ext = agent.import(&outside).unwrap();
        assert!(ext.from_claude && ext.title.contains("mango"), "{ext:?}");
        let listed = agent.all_sessions().unwrap();
        assert_eq!(listed.iter().filter(|x| x.id == outside).count(), 1, "listed once after importing");
        let history = agent.items(&outside).unwrap();
        assert!(history.iter().any(|i| matches!(&i.body, ItemBody::Text { text, .. } if text.to_lowercase().contains("mango"))));
        agent.send(&outside, "Which fruit did I ask you to say? Reply with just that word.", None, None).unwrap();
        wait_until(&agent, &outside, "reply in the adopted conversation", |x| !x.running);
        let adopted = agent.db(|c| store::session(c, &outside)).unwrap();
        assert!(adopted.from_claude);
        assert_eq!(texts(&agent, &outside).to_lowercase().matches("mango").count(), 2, "{}", texts(&agent, &outside));
        agent.shutdown();
        wait_until(&agent, &outside, "process to end", |x| !x.live);
        // Re-read from the file once it isn't running: everything is still there.
        let reread = agent.items(&outside).unwrap();
        assert_eq!(reread.iter().filter(|i| matches!(i.body, ItemBody::User { .. })).count(), 2);

        // Claude Code's saved files for the temporary folder.
        let _ = std::fs::remove_dir_all(claude::projects_dir().unwrap().join(claude::project_slug(&project.path)));
    }
}
