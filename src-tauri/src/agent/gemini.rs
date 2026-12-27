//! Gemini sessions, run by Antigravity CLI (`agy acp`) with your Google login: the Agent Client
//! Protocol, JSON-RPC 2.0 as one object per line on stdio, the protocol Zed and JetBrains use to run
//! it. This file knows ACP's side and turns it into the same items and actions as `claude.rs` and
//! `codex.rs`, so the rest of Relay runs all three alike.
//!
//! Google retired Gemini CLI for personal accounts in June 2026; Antigravity CLI replaced it, with
//! the same `~/.gemini` home. Each Gemini session gets its own `agy acp` while it runs; a separate
//! long-lived one (`Reader`) lists conversations and reads their history (`session/load` replays a
//! conversation as the same updates a live turn sends).

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant, SystemTime};

use serde_json::{json, Value};

use super::claude::{now, summarize, Action};
use super::codex::Model;
use super::types::{Approval, ApprovalState, ContextPart, ContextUsage, Item, ItemBody, Mode, Outcome, UsageWindow};
use crate::error::{msg, Result};

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub const NOT_INSTALLED: &str =
    "Antigravity CLI isn't installed, or Relay can't find it. Install it from antigravity.google, run `agy` once to sign in, then try again.";

/// The `agy` program: `RELAY_AGY`, then one on PATH, then where its installer puts it.
pub fn find_cli() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("RELAY_AGY") {
        let p = PathBuf::from(p);
        return p.is_file().then_some(p);
    }
    let name = if cfg!(windows) { "agy.exe" } else { "agy" };
    if let Some(p) = std::env::var_os("PATH").and_then(|p| std::env::split_paths(&p).map(|d| d.join(name)).find(|p| p.is_file())) {
        return Some(p);
    }
    let local = std::env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join("agy").join("bin").join(name));
    local.filter(|p| p.is_file())
}

fn command(exe: &Path) -> Command {
    let mut cmd = Command::new(exe);
    cmd.stdin(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

/// The arguments for a session's `agy acp`: Full access skips every approval, which ACP can only
/// ask for as the process starts.
pub fn args(mode: Mode) -> Vec<&'static str> {
    let mut out = vec!["acp"];
    if mode == Mode::FullAccess {
        out.push("--dangerously-skip-permissions");
    }
    out
}

/// How a Relay mode maps onto Antigravity's session modes.
pub fn mode_id(mode: Mode) -> &'static str {
    match mode {
        // Asks before edits and commands.
        Mode::Supervised => "default",
        Mode::AcceptEdits => "accept-edits",
        // Approves edits and safe commands; asks before irreversible ones (like Claude's auto mode).
        Mode::Auto | Mode::FullAccess => "auto",
    }
}

/// Antigravity's home: `~/.gemini/antigravity-cli`.
pub fn home() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(|h| PathBuf::from(h).join(".gemini").join("antigravity-cli"))
}

/// Where each conversation is saved, one `<id>.db` apiece: watched for chats used anywhere.
pub fn conversations_dir() -> Option<PathBuf> {
    home().map(|h| h.join("conversations"))
}

/// Whether Antigravity still has a conversation's file.
pub fn has_conversation(id: &str) -> bool {
    // With no home to look in there's no telling, so it isn't called gone.
    conversations_dir().is_none_or(|dir| dir.join(format!("{id}.db")).is_file())
}

/// What changes when a conversation is added or used anywhere: checked before listing again.
pub fn index_stamp() -> Option<Vec<(u64, SystemTime)>> {
    let dir = conversations_dir()?;
    let mut stamp: Vec<(u64, SystemTime)> = std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .filter_map(|e| e.metadata().ok())
        .map(|m| (m.len(), m.modified().unwrap_or(std::time::UNIX_EPOCH)))
        .collect();
    stamp.sort();
    Some(stamp)
}

/// A path as Antigravity sometimes writes it (`/C:/Users/...`), as Windows does.
pub fn plain_path(p: &str) -> String {
    let b = p.as_bytes();
    let p = if b.len() > 2 && b[0] == b'/' && b[2] == b':' { &p[1..] } else { p };
    if cfg!(windows) && p.len() > 1 && p.as_bytes()[1] == b':' {
        p.replace('/', "\\")
    } else {
        p.to_string()
    }
}

/// One of your Gemini conversations, as `session/list` gives it.
#[derive(Debug, Clone)]
pub struct Thread {
    pub id: String,
    pub cwd: String,
    pub title: String,
    pub updated_at: i64,
}

pub fn thread_of(v: &Value) -> Option<Thread> {
    let updated = v["updatedAt"].as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map_or(0, |t| t.timestamp_millis());
    Some(Thread {
        id: v["sessionId"].as_str()?.into(),
        cwd: plain_path(v["cwd"].as_str()?),
        title: v["title"].as_str().unwrap_or("").trim().chars().take(80).collect(),
        updated_at: updated,
    })
}

/// The thinking levels a model is listed at, in Relay's names (Antigravity's "xhigh" is Extra).
const LEVELS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];

/// `agy models`' list (`<id>\t<label>` a line), each model once with its thinking levels: the CLI
/// lists `gemini-helium-high`, `gemini-helium-low`... as one model at several levels.
pub fn models_of(text: &str) -> Vec<Model> {
    let mut out: Vec<Model> = vec![];
    for line in text.lines() {
        let Some((id, label)) = line.split_once('\t') else { continue };
        let (id, label) = (id.trim(), label.trim());
        let (base, level) = match id.rsplit_once('-') {
            Some((b, l)) if LEVELS.contains(&l) => (b, Some(l)),
            _ => (id, None),
        };
        let label = label.split(" (").next().unwrap_or(label).to_string();
        let i = match out.iter().position(|m| m.id == base) {
            Some(i) => i,
            None => {
                out.push(Model { id: base.into(), label, efforts: vec![], default_effort: None, is_default: out.is_empty() });
                out.len() - 1
            }
        };
        if let Some(l) = level {
            out[i].efforts.push(l.into());
        }
    }
    for m in &mut out {
        m.efforts.sort_by_key(|e| LEVELS.iter().position(|l| l == e));
        m.default_effort = m.efforts.iter().any(|e| e == "high").then(|| "high".into());
    }
    out
}

/// `agy usage --json`: each quota bucket as a limit, used = what's no longer remaining.
pub fn limits_of(v: &Value) -> Vec<UsageWindow> {
    let groups = v["command"]["data"]["groups"].as_array().cloned().unwrap_or_default();
    let several = groups.len() > 1;
    let mut out = vec![];
    for g in &groups {
        for b in g["buckets"].as_array().into_iter().flatten() {
            let Some(left) = b["remaining_fraction"].as_f64() else { continue };
            let minutes = match b["window"].as_str() {
                Some("weekly") => 10080,
                Some("daily") => 1440,
                Some("hourly") => 60,
                _ => 10080,
            };
            let resets = b["reset_time"].as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|t| t.timestamp());
            let model = several.then(|| g["name"].as_str().unwrap_or("")).filter(|n| !n.is_empty());
            out.push(UsageWindow::new(minutes, model, (1.0 - left) * 100.0, resets));
        }
    }
    out.sort_by_key(|w| w.minutes);
    out
}

/// The Google account Antigravity signed in with (`~/.gemini/google_accounts.json`).
pub fn account() -> Option<String> {
    let path = home()?.parent()?.join("google_accounts.json");
    let v: Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    v["active"].as_str().filter(|a| !a.is_empty()).map(String::from)
}

/// Runs `agy <args>` and returns what it printed, or why it couldn't.
fn run(exe: &Path, args: &[&str], timeout: Duration) -> Result<String> {
    let mut child = command(exe).args(args).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|e| msg(format!("Couldn't run Antigravity CLI: {e}")))?;
    let mut stdout = child.stdout.take().expect("piped stdout");
    let reader = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = std::io::Read::read_to_string(&mut stdout, &mut s);
        s
    });
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let out = reader.join().unwrap_or_default();
                return if status.success() { Ok(out) } else { Err(msg(format!("`agy {}` failed: {}", args.join(" "), out.trim()))) };
            }
            Ok(None) if start.elapsed() < timeout => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                return Err(msg(format!("`agy {}` took too long to answer.", args.join(" "))));
            }
        }
    }
}

pub fn version(exe: &Path) -> Option<String> {
    run(exe, &["--version"], Duration::from_secs(10)).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

pub fn models(exe: &Path) -> Result<Vec<Model>> {
    Ok(models_of(&run(exe, &["models"], Duration::from_secs(30))?))
}

/// Your quota: Err when signed out (it can't be read without an account).
pub fn usage(exe: &Path) -> Result<Vec<UsageWindow>> {
    let out = run(exe, &["usage", "--json"], Duration::from_secs(30))?;
    let v: Value = serde_json::from_str(out.trim()).map_err(|_| msg("Antigravity CLI didn't report your usage."))?;
    if v["status"].as_str() != Some("SUCCESS") {
        return Err(msg(v["response"].as_str().unwrap_or("Antigravity CLI didn't report your usage.").trim().to_string()));
    }
    Ok(limits_of(&v))
}

// ---------------------------------------------------------------------------------------------
// Items: ACP's tool calls as Relay's, the same live and from history.

/// A unified diff's hunks from a file's text before and after: one hunk for the changed stretch,
/// with up to 3 unchanged lines around it, as the diff views draw.
pub fn hunks(old: Option<&str>, new: &str) -> Value {
    let old: Vec<&str> = old.map(|o| o.lines().collect()).unwrap_or_default();
    let new: Vec<&str> = new.lines().collect();
    let head = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
    let tail = old[head..].iter().rev().zip(new[head..].iter().rev()).take_while(|(a, b)| a == b).count();
    let (old_end, new_end) = (old.len() - tail, new.len() - tail);
    if head == old_end && head == new_end {
        return json!([]);
    }
    let start = head.saturating_sub(3);
    let after = tail.min(3);
    let mut lines: Vec<String> = old[start..head].iter().map(|l| format!(" {l}")).collect();
    lines.extend(old[head..old_end].iter().map(|l| format!("-{l}")));
    lines.extend(new[head..new_end].iter().map(|l| format!("+{l}")));
    lines.extend(old[old_end..old_end + after].iter().map(|l| format!(" {l}")));
    let old_lines = old_end + after - start;
    let new_lines = new_end + after - start;
    json!([{
        "oldStart": if old.is_empty() { 0 } else { start + 1 }, "oldLines": old_lines,
        "newStart": start + 1, "newLines": new_lines, "lines": lines,
    }])
}

fn text_of(content: &Value) -> String {
    content
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|c| c["content"]["text"].as_str().or(c["text"].as_str()))
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default()
}

/// A tool call (with its updates merged in) as a Relay tool item, named as Claude names its tools
/// so the conversation draws it the same way.
pub fn tool_of(call: &Value) -> ItemBody {
    let raw = if call["rawInput"].is_object() { &call["rawInput"] } else { &call["args"] };
    let title = call["title"].as_str().unwrap_or("").to_string();
    let status = call["status"].as_str().unwrap_or("");
    let mut is_error = status == "failed";
    let location = call["locations"][0]["path"].as_str().map(plain_path);
    let diff = call["content"].as_array().and_then(|a| a.iter().find(|c| c["type"] == "diff")).cloned();
    let output = call["rawOutput"]["output"].as_str().map(String::from).or_else(|| Some(text_of(&call["content"]))).filter(|t| !t.is_empty());
    if call["rawOutput"]["exit_code"].as_i64().is_some_and(|c| c != 0) {
        is_error = true;
    }
    let pick = |keys: &[&str]| keys.iter().find_map(|k| raw[*k].as_str()).map(String::from);
    let (name, input, patch) = match call["kind"].as_str().unwrap_or("") {
        "execute" => {
            let mut input = json!({ "command": pick(&["CommandLine", "command"]).unwrap_or_else(|| title.clone()) });
            if let Some(d) = pick(&["toolSummary"]) {
                input["description"] = json!(d);
            }
            ("Bash".to_string(), input, None)
        }
        "edit" | "delete" | "move" => {
            let path = diff.as_ref().and_then(|d| d["path"].as_str()).map(plain_path).or(location).or_else(|| pick(&["Path", "TargetFile", "path"])).unwrap_or_default();
            let patch = diff.as_ref().map(|d| hunks(d["oldText"].as_str(), d["newText"].as_str().unwrap_or("")));
            let created = diff.as_ref().is_some_and(|d| d["oldText"].is_null());
            ((if created { "Write" } else { "Edit" }).to_string(), json!({ "file_path": path }), patch)
        }
        "read" => {
            let path = location.or_else(|| pick(&["AbsolutePath", "Path", "path", "File"])).unwrap_or_else(|| title.clone());
            ("Read".to_string(), json!({ "file_path": path }), None)
        }
        "search" => ("Grep".to_string(), json!({ "pattern": pick(&["Query", "Pattern", "query", "pattern"]).unwrap_or_else(|| title.clone()) }), None),
        "fetch" => match pick(&["Url", "url"]) {
            Some(url) => ("WebFetch".to_string(), json!({ "url": url }), None),
            None => ("WebSearch".to_string(), json!({ "query": pick(&["Query", "query"]).unwrap_or_else(|| title.clone()) }), None),
        },
        _ => {
            let name = call["name"].as_str().filter(|n| !n.is_empty()).unwrap_or("Tool").to_string();
            let mut input = if raw.is_object() { raw.clone() } else { json!({}) };
            if input.get("description").is_none() && !title.is_empty() {
                input["description"] = json!(title);
            }
            (name, input, None)
        }
    };
    ItemBody::Tool { summary: summarize(&name, &input), name, input, output, is_error, approval: None, patch, images: None, files: None }
}

/// Merges a `tool_call_update` into what's known of the call: only the fields it carries change.
fn merge(into: &mut Value, update: &Value) {
    if let (Some(a), Some(b)) = (into.as_object_mut(), update.as_object()) {
        for (k, v) in b {
            if !v.is_null() {
                a.insert(k.clone(), v.clone());
            }
        }
    }
}

fn item(session_id: &str, id: String, created_at: i64, body: ItemBody) -> Item {
    Item { id, session_id: session_id.into(), seq: 0, created_at, body }
}

/// A conversation's history, as `session/load` replays it, as Relay items. ACP gives no times or
/// turn ends, so each turn is closed (`turn:<n>`, the n-th message you sent) with no duration, and
/// everything carries `at`: Relay's own turn ends, kept as they happened, replace these.
pub fn read_history(updates: &[Value], session_id: &str, at: i64) -> Vec<Item> {
    let mut a = Adapter::new(session_id, None, "", Mode::Supervised, None, None, 0);
    a.replay = true;
    let mut out: Vec<Item> = vec![];
    let mut turn = 0usize;
    let mut user: Option<String> = None;
    let close_turn = |out: &mut Vec<Item>, turn: usize| {
        if turn > 0 {
            let body = ItemBody::TurnEnd { outcome: Outcome::Completed, cost_usd: 0.0, duration_ms: 0, detail: None };
            out.push(item(session_id, format!("turn:{}", turn - 1), at, body));
        }
    };
    for u in updates {
        if u["sessionUpdate"] == "user_message_chunk" {
            if user.is_none() {
                out.extend(a.flush());
                close_turn(&mut out, turn);
                turn += 1;
            }
            user.get_or_insert_with(String::new).push_str(u["content"]["text"].as_str().unwrap_or(""));
            continue;
        }
        if let Some(text) = user.take() {
            out.push(item(session_id, format!("user:{}", turn - 1), at, ItemBody::User { text: text.trim().to_string(), images: None }));
        }
        for action in a.update(u) {
            if let Action::Upsert(i) = action {
                match out.iter_mut().find(|x| x.id == i.id) {
                    Some(old) => *old = i,
                    None => out.push(i),
                }
            }
        }
    }
    if let Some(text) = user.take() {
        out.push(item(session_id, format!("user:{}", turn - 1), at, ItemBody::User { text: text.trim().to_string(), images: None }));
    }
    out.extend(a.flush());
    close_turn(&mut out, turn);
    for i in &mut out {
        i.created_at = at;
    }
    out
}

// ---------------------------------------------------------------------------------------------
// A running session.

enum Call {
    Initialize,
    Session,
    Config,
    Prompt,
}

/// A permission request from Antigravity waiting for your answer.
struct Pending {
    rpc_id: Value,
    tool_id: String,
    /// Its choices: (optionId, kind), kind being allow_once, allow_always, reject_once...
    options: Vec<(String, String)>,
}

/// One Gemini session's reading state, for one `agy acp` process.
pub struct Adapter {
    session_id: String,
    /// Antigravity's conversation id: set when resuming, or from `session/new`.
    acp_id: Option<String>,
    cwd: String,
    mode: Mode,
    model: Option<String>,
    effort: Option<String>,
    next: u64,
    calls: HashMap<u64, Call>,
    /// Settings sent after the session opened and not answered yet: turns wait for them.
    configuring: usize,
    ready: bool,
    /// Started while you type: the conversation opens with your first message, so typing and then not
    /// sending leaves nothing behind.
    held: bool,
    /// The handshake is answered.
    greeted: bool,
    queued: Vec<Value>,
    /// Turns sent in this conversation before this process (so turn ends keep history's numbers).
    turns: usize,
    turn_started: i64,
    running: bool,
    /// The text being written: its item id and everything so far.
    text: Option<(String, String)>,
    texts: u64,
    /// Each tool call as Antigravity has described it so far, by its id.
    calls_raw: HashMap<String, Value>,
    tools: HashMap<String, Item>,
    pending: HashMap<String, Pending>,
    stopping: bool,
    /// Reading history: no streaming, no deltas.
    replay: bool,
}

impl Adapter {
    pub fn new(session_id: &str, acp_id: Option<String>, cwd: &str, mode: Mode, model: Option<String>, effort: Option<String>, turns: usize) -> Self {
        Self {
            session_id: session_id.into(),
            acp_id,
            cwd: cwd.into(),
            mode,
            model,
            effort,
            next: 0,
            calls: HashMap::new(),
            configuring: 0,
            ready: false,
            held: false,
            greeted: false,
            queued: vec![],
            turns,
            turn_started: 0,
            running: false,
            text: None,
            texts: 0,
            calls_raw: HashMap::new(),
            tools: HashMap::new(),
            pending: HashMap::new(),
            stopping: false,
            replay: false,
        }
    }

    fn request(&mut self, call: Call, method: &str, params: Value) -> String {
        self.next += 1;
        self.calls.insert(self.next, call);
        json!({ "jsonrpc": "2.0", "id": self.next, "method": method, "params": params }).to_string() + "\n"
    }

    /// Leaves the conversation unopened until the first turn (see `held`).
    pub fn hold(&mut self) {
        self.held = true;
    }

    /// The first line to send: the handshake. The session opens once Antigravity answers it.
    pub fn start(&mut self) -> String {
        let params = json!({
            "protocolVersion": 1,
            // Relay doesn't offer its own file or terminal access: Antigravity uses its own.
            "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false },
            "clientInfo": { "name": "relay", "title": "Relay", "version": env!("CARGO_PKG_VERSION") },
        });
        self.request(Call::Initialize, "initialize", params)
    }

    fn open_session(&mut self) -> String {
        match self.acp_id.clone() {
            // Its history is already shown: resume doesn't replay it, as load would.
            Some(id) => self.request(Call::Session, "session/resume", json!({ "sessionId": id, "cwd": self.cwd, "mcpServers": [] })),
            None => self.request(Call::Session, "session/new", json!({ "cwd": self.cwd, "mcpServers": [] })),
        }
    }

    fn prompt_line(&mut self, mut params: Value) -> String {
        params["sessionId"] = json!(self.acp_id.clone().unwrap_or_default());
        self.running = true;
        self.turn_started = now();
        self.request(Call::Prompt, "session/prompt", params)
    }

    /// Lines that send your message as a new turn: now, or once the session is ready.
    pub fn turn(&mut self, text: &str, images: &[String]) -> Vec<String> {
        let mut prompt = vec![json!({ "type": "text", "text": text })];
        for url in images {
            // data:<mime>;base64,<data>
            if let Some((head, data)) = url.strip_prefix("data:").and_then(|u| u.split_once(";base64,")) {
                prompt.push(json!({ "type": "image", "mimeType": head, "data": data }));
            }
        }
        let params = json!({ "prompt": prompt });
        if !self.ready || self.configuring > 0 {
            self.queued.push(params);
            let open = std::mem::take(&mut self.held) && self.greeted;
            return if open { vec![self.open_session()] } else { vec![] };
        }
        vec![self.prompt_line(params)]
    }

    /// You pressed Stop: ACP's cancel, a notification. The turn then ends as cancelled.
    pub fn interrupt(&mut self) -> Option<String> {
        self.stopping = true;
        let id = self.acp_id.clone()?;
        Some(json!({ "jsonrpc": "2.0", "method": "session/cancel", "params": { "sessionId": id } }).to_string() + "\n")
    }

    pub fn request_input(&self, request_id: &str) -> Option<(String, Value)> {
        let p = self.pending.get(request_id)?;
        match &self.tools.get(&p.tool_id)?.body {
            ItemBody::Tool { name, input, .. } => Some((name.clone(), input.clone())),
            _ => None,
        }
    }

    /// Your answer: the line for Antigravity, and the tool card with it recorded.
    pub fn answer(&mut self, request_id: &str, allow: bool, message: Option<String>) -> Option<(String, Option<Item>)> {
        let p = self.pending.remove(request_id)?;
        let wanted: &[&str] = if allow { &["allow_once", "allow_always"] } else { &["reject_once", "reject_always"] };
        let option = wanted
            .iter()
            .find_map(|k| p.options.iter().find(|(_, kind)| kind == k))
            .or_else(|| p.options.iter().find(|(id, _)| id == if allow { "allow" } else { "deny" }))
            .map(|(id, _)| id.clone());
        let outcome = match option {
            Some(id) => json!({ "outcome": "selected", "optionId": id }),
            None => json!({ "outcome": "cancelled" }),
        };
        let line = json!({ "jsonrpc": "2.0", "id": p.rpc_id, "result": { "outcome": outcome } }).to_string() + "\n";
        let item = self.set_approval(&p.tool_id, |a| {
            a.state = if allow { ApprovalState::Allowed } else { ApprovalState::Denied };
            a.message = message;
        });
        Some((line, item))
    }

    pub fn cancel_pending(&mut self) -> Vec<Item> {
        let ids: Vec<String> = self.pending.drain().map(|(_, p)| p.tool_id).collect();
        ids.iter().filter_map(|t| self.set_approval(t, |a| a.state = ApprovalState::Cancelled)).collect()
    }

    pub fn has_pending(&self) -> bool {
        !self.pending.is_empty()
    }

    pub fn pending_count(&self) -> usize {
        self.pending.len()
    }

    fn set_approval(&mut self, tool_id: &str, f: impl FnOnce(&mut Approval)) -> Option<Item> {
        let item = self.tools.get_mut(tool_id)?;
        if let ItemBody::Tool { approval: Some(a), .. } = &mut item.body {
            f(a);
            return Some(item.clone());
        }
        None
    }

    /// The text being written ends (a tool call or the turn's end came): its finished item.
    fn flush(&mut self) -> Vec<Item> {
        match self.text.take() {
            Some((id, text)) if !text.trim().is_empty() => vec![item(&self.session_id, id, now(), ItemBody::Text { text, streaming: false })],
            _ => vec![],
        }
    }

    fn flush_actions(&mut self) -> Vec<Action> {
        self.flush().into_iter().map(Action::Upsert).collect()
    }

    /// A tool call or its update: the tool item, kept so approvals and results update it.
    fn upsert_tool(&mut self, update: &Value) -> Option<Item> {
        let id = update["toolCallId"].as_str()?.to_string();
        let raw = self.calls_raw.entry(id.clone()).or_insert_with(|| json!({}));
        merge(raw, update);
        let mut body = tool_of(raw);
        let created = match self.tools.get(&id) {
            Some(old) => {
                if let (ItemBody::Tool { approval, .. }, ItemBody::Tool { approval: was, .. }) = (&mut body, &old.body) {
                    *approval = was.clone();
                }
                old.created_at
            }
            None => now(),
        };
        let it = item(&self.session_id, id.clone(), created, body);
        self.tools.insert(id, it.clone());
        Some(it)
    }

    /// One `session/update`.
    fn update(&mut self, u: &Value) -> Vec<Action> {
        match u["sessionUpdate"].as_str().unwrap_or("") {
            "agent_message_chunk" => {
                let chunk = u["content"]["text"].as_str().unwrap_or("");
                if chunk.is_empty() {
                    return vec![];
                }
                let mut out = vec![];
                if self.text.is_none() {
                    self.texts += 1;
                    let id = format!("text:{}:{}", self.turns, self.texts);
                    self.text = Some((id.clone(), String::new()));
                    if !self.replay {
                        out.push(Action::Upsert(self.new_item(id, ItemBody::Text { text: String::new(), streaming: true })));
                    }
                }
                let (id, all) = self.text.as_mut().unwrap();
                all.push_str(chunk);
                if !self.replay {
                    out.push(Action::Delta { item_id: id.clone(), text: chunk.into() });
                }
                out
            }
            "tool_call" | "tool_call_update" => {
                let mut out = self.flush_actions();
                out.extend(self.upsert_tool(u).map(Action::Upsert));
                out
            }
            "usage_update" => match (u["used"].as_u64(), u["size"].as_u64()) {
                (Some(used), Some(total)) if total > 0 && !self.replay => {
                    let parts = if used > 0 { vec![ContextPart { id: "used".into(), label: "Used".into(), tokens: used, buffer: false, deferred: false }] } else { vec![] };
                    vec![Action::Context(ContextUsage { used, total, parts, at: now(), default_for: None, live: None })]
                }
                _ => vec![],
            },
            // Thoughts, plans, modes, commands, titles: nothing Relay shows.
            _ => vec![],
        }
    }

    fn new_item(&self, id: String, body: ItemBody) -> Item {
        item(&self.session_id, id, now(), body)
    }

    /// One line from Antigravity.
    pub fn handle(&mut self, v: &Value) -> Vec<Action> {
        match (v["method"].as_str(), v.get("id").filter(|i| !i.is_null())) {
            (Some(m), Some(id)) => self.server_request(m, id.clone(), &v["params"]),
            (Some("session/update"), None) => self.update(&v["params"]["update"]),
            (Some(_), None) => vec![],
            (None, Some(id)) => self.response(id, v),
            _ => vec![],
        }
    }

    fn response(&mut self, id: &Value, v: &Value) -> Vec<Action> {
        let Some(call) = id.as_u64().and_then(|id| self.calls.remove(&id)) else { return vec![] };
        if let Some(err) = v.get("error") {
            let text = err["message"].as_str().unwrap_or("Antigravity refused the request.").to_string();
            return match call {
                Call::Initialize | Call::Session | Call::Prompt => self.failed(text),
                // A setting it didn't take: the turn still goes, on its default.
                Call::Config => self.configured(),

            };
        }
        let r = &v["result"];
        match call {
            Call::Initialize => {
                self.greeted = true;
                if self.held { vec![] } else { vec![Action::Reply(self.open_session())] }
            }
            Call::Session => {
                if let Some(id) = r["sessionId"].as_str() {
                    self.acp_id = Some(id.into());
                }
                self.ready = true;
                let id = self.acp_id.clone().unwrap_or_default();
                let current = r["configOptions"].as_array().and_then(|o| o.iter().find(|c| c["id"] == "model")).and_then(|c| c["currentValue"].as_str()).map(String::from);
                let mut out = vec![Action::Started { model: self.model.clone().or(current), thread: self.acp_id.clone() }];
                let mut lines = vec![self.request(Call::Config, "session/set_mode", json!({ "sessionId": id, "modeId": mode_id(self.mode) }))];
                if let Some(m) = self.model.clone() {
                    lines.push(self.request(Call::Config, "session/set_config_option", json!({ "sessionId": id, "configId": "model", "value": m })));
                }
                if let Some(e) = self.effort.clone() {
                    lines.push(self.request(Call::Config, "session/set_config_option", json!({ "sessionId": id, "configId": "thought_level", "value": e })));
                }
                self.configuring = lines.len();
                out.extend(lines.into_iter().map(Action::Reply));
                out
            }
            Call::Config => self.configured(),
            Call::Prompt => self.turn_ended(r["stopReason"].as_str().unwrap_or("end_turn"), None),

        }
    }

    /// One setting answered: once they all are, the turns sent meanwhile go.
    fn configured(&mut self) -> Vec<Action> {
        self.configuring = self.configuring.saturating_sub(1);
        if self.configuring > 0 {
            return vec![];
        }
        let queued = std::mem::take(&mut self.queued);
        queued.into_iter().map(|p| Action::Reply(self.prompt_line(p))).collect()
    }

    fn turn_ended(&mut self, stop: &str, error: Option<String>) -> Vec<Action> {
        let mut outcome = match stop {
            "cancelled" => Outcome::Stopped,
            "refusal" => Outcome::Error,
            _ if error.is_some() => Outcome::Error,
            _ => Outcome::Completed,
        };
        if self.stopping && outcome == Outcome::Error {
            outcome = Outcome::Stopped;
        }
        let detail = error.or_else(|| match stop {
            "max_tokens" => Some("Gemini hit its output limit.".into()),
            "max_turn_requests" => Some("Gemini hit its limit of steps for one turn.".into()),
            "refusal" => Some("Gemini declined to continue.".into()),
            _ => None,
        });
        self.stopping = false;
        let mut out = self.flush_actions();
        out.extend(self.cancel_pending().into_iter().map(Action::Upsert));
        let duration_ms = if self.running { now() - self.turn_started } else { 0 };
        self.running = false;
        let body = ItemBody::TurnEnd { outcome, cost_usd: 0.0, duration_ms, detail };
        out.push(Action::Upsert(self.new_item(format!("turn:{}", self.turns), body)));
        self.turns += 1;
        self.texts = 0;
        out.push(Action::TurnEnded { outcome });
        out
    }

    /// Antigravity couldn't start the session or the turn: the turn ends with the reason.
    fn failed(&mut self, text: String) -> Vec<Action> {
        self.queued.clear();
        self.turn_ended("error", Some(text))
    }

    fn server_request(&mut self, method: &str, rpc_id: Value, p: &Value) -> Vec<Action> {
        if method != "session/request_permission" {
            // Relay offered no file or terminal access of its own.
            let reply = json!({ "jsonrpc": "2.0", "id": rpc_id, "error": { "code": -32601, "message": "Relay doesn't support this request." } });
            return vec![Action::Reply(reply.to_string() + "\n")];
        }
        let request_id = match &rpc_id {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        };
        let mut out = self.flush_actions();
        let Some(_) = self.upsert_tool(&p["toolCall"]) else {
            let reply = json!({ "jsonrpc": "2.0", "id": rpc_id, "result": { "outcome": { "outcome": "cancelled" } } });
            return vec![Action::Reply(reply.to_string() + "\n")];
        };
        let tool_id = p["toolCall"]["toolCallId"].as_str().unwrap_or("").to_string();
        let options = p["options"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|o| Some((o["optionId"].as_str()?.to_string(), o["kind"].as_str().unwrap_or("").to_string())))
            .collect();
        let approval = Approval { request_id: request_id.clone(), state: ApprovalState::Pending, answers: None, message: None };
        if let Some(ItemBody::Tool { approval: a, .. }) = self.tools.get_mut(&tool_id).map(|t| &mut t.body) {
            *a = Some(approval);
        }
        self.pending.insert(request_id.clone(), Pending { rpc_id, tool_id: tool_id.clone(), options });
        out.push(Action::Upsert(self.tools[&tool_id].clone()));
        out.push(Action::Waiting { request_id, tool_use_id: tool_id });
        out
    }
}

// ---------------------------------------------------------------------------------------------
// The reader: one `agy acp` kept for listing conversations and reading their history.

pub struct Reader {
    child: Child,
    stdin: ChildStdin,
    rx: mpsc::Receiver<Value>,
    next: u64,
}

impl Reader {
    pub fn start(exe: &Path) -> Result<Self> {
        let mut cmd = command(exe);
        // Each conversation from its own worker, which `session/close` ends: a single process keeps
        // a conversation it loaded in memory and replays that copy again, missing turns taken since
        // in Relay's session processes or the terminal.
        cmd.args(["acp", "--process-per-session"]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        let mut child = cmd.spawn().map_err(|e| msg(format!("Couldn't start Antigravity CLI ({}): {e}", exe.display())))?;
        let stdin = child.stdin.take().expect("piped stdin");
        let stdout = child.stdout.take().expect("piped stdout");
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(|l| l.ok()) {
                if let Ok(v) = serde_json::from_str::<Value>(&line) {
                    if tx.send(v).is_err() {
                        break;
                    }
                }
            }
        });
        let mut r = Self { child, stdin, rx, next: 0 };
        r.call("initialize", json!({ "protocolVersion": 1, "clientCapabilities": {} }), &mut |_| {})?;
        Ok(r)
    }

    fn send(&mut self, v: &Value) -> Result<()> {
        writeln!(self.stdin, "{v}").and_then(|_| self.stdin.flush()).map_err(|e| msg(format!("Antigravity CLI stopped answering: {e}")))
    }

    /// Asks and waits for the answer; `updates` sees each session update meanwhile.
    fn call(&mut self, method: &str, params: Value, updates: &mut dyn FnMut(&Value)) -> Result<Value> {
        self.next += 1;
        let id = self.next;
        self.send(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))?;
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            let v = self.rx.recv_timeout(left).map_err(|_| msg("Antigravity CLI took too long to answer."))?;
            if v["id"].as_u64() == Some(id) && v.get("method").is_none() {
                if let Some(e) = v.get("error") {
                    return Err(msg(e["message"].as_str().unwrap_or("Antigravity refused the request.").to_string()));
                }
                return Ok(v["result"].clone());
            }
            if v["method"] == "session/update" {
                updates(&v["params"]["update"]);
            } else if v.get("method").is_some() && v.get("id").is_some() {
                // The reader runs no turns, so nothing should ask it anything: refuse.
                let _ = self.send(&json!({ "jsonrpc": "2.0", "id": v["id"], "error": { "code": -32601, "message": "Not supported." } }));
            }
        }
    }

    /// Your conversations, newest first.
    pub fn threads(&mut self) -> Result<Vec<Thread>> {
        let mut out = vec![];
        let mut cursor = Value::Null;
        for _ in 0..20 {
            let params = if cursor.is_null() { json!({}) } else { json!({ "cursor": cursor }) };
            let r = self.call("session/list", params, &mut |_| {})?;
            out.extend(r["sessions"].as_array().into_iter().flatten().filter_map(thread_of));
            cursor = r["nextCursor"].clone();
            if cursor.is_null() {
                break;
            }
        }
        out.sort_by_key(|t| std::cmp::Reverse(t.updated_at));
        Ok(out)
    }

    /// A conversation's history, as the updates `session/load` replays. Closed again after, so the
    /// reader doesn't hold it open while a session runs it.
    pub fn read(&mut self, thread: &Thread) -> Result<Vec<Value>> {
        let mut updates = vec![];
        let params = json!({ "sessionId": thread.id, "cwd": thread.cwd, "mcpServers": [] });
        self.call("session/load", params, &mut |u| updates.push(u.clone()))?;
        let _ = self.call("session/close", json!({ "sessionId": thread.id }), &mut |_| {});
        Ok(updates)
    }

    pub fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }
}

impl Drop for Reader {
    fn drop(&mut self) {
        // With its worker process, which would outlive it.
        super::kill_tree(self.child.id());
        let _ = self.child.kill();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn actions(a: &mut Adapter, lines: &[Value]) -> Vec<Action> {
        lines.iter().flat_map(|v| a.handle(v)).collect()
    }

    fn replies(out: &[Action]) -> Vec<Value> {
        out.iter().filter_map(|x| match x { Action::Reply(l) => serde_json::from_str(l).ok(), _ => None }).collect()
    }

    #[test]
    fn models_group_their_levels() {
        let text = "Fetching available models...\ngemini-helium-high\tGemini Helium (High)\ngemini-helium-xhigh\tGemini Helium (XHigh)\ngemini-helium-low\tGemini Helium (Low)\ngemini-4-hydrogen-medium\tGemini Hydrogen (Medium)\n";
        let m = models_of(text);
        assert_eq!(m.iter().map(|m| (m.id.as_str(), m.label.as_str(), m.is_default)).collect::<Vec<_>>(), [("gemini-helium", "Gemini Helium", true), ("gemini-4-hydrogen", "Gemini Hydrogen", false)]);
        assert_eq!(m[0].efforts, ["low", "high", "xhigh"]);
        assert_eq!(m[0].default_effort.as_deref(), Some("high"));
        assert_eq!(m[1].default_effort, None);
    }

    #[test]
    fn usage_and_sessions_from_the_cli() {
        let v = json!({ "status": "SUCCESS", "command": { "data": { "groups": [{ "name": "Gemini Models", "buckets": [
            { "window": "weekly", "remaining_fraction": 0.75, "reset_time": "2026-12-27T19:35:00Z" }] }] } } });
        let w = limits_of(&v);
        assert_eq!((w[0].label.as_str(), w[0].used), ("Weekly limit", 25.0));
        assert_eq!(w[0].resets_at, Some(1798400100000));
        let t = thread_of(&json!({ "sessionId": "c1", "cwd": "C:\\Users\\me", "title": "Agy Version Check", "updatedAt": "2026-12-20T19:35:01Z" })).unwrap();
        assert_eq!((t.id.as_str(), t.title.as_str(), t.updated_at), ("c1", "Agy Version Check", 1797795301000));
        assert_eq!(plain_path("/C:/Users/me/a.txt"), if cfg!(windows) { r"C:\Users\me\a.txt" } else { "C:/Users/me/a.txt" });
    }

    #[test]
    fn modes_map_to_antigravity() {
        assert_eq!(mode_id(Mode::Supervised), "default");
        assert_eq!(mode_id(Mode::AcceptEdits), "accept-edits");
        assert_eq!(args(Mode::FullAccess), ["acp", "--dangerously-skip-permissions"]);
        assert_eq!(args(Mode::Auto), ["acp"]);
    }

    #[test]
    fn hunks_cover_the_changed_lines() {
        let h = hunks(Some("a\nb\nc\nd\ne\nf\ng\nh"), "a\nb\nc\nd\nX\nf\ng\nh");
        assert_eq!(h[0]["lines"], json!([" b", " c", " d", "-e", "+X", " f", " g", " h"]));
        assert_eq!((h[0]["oldStart"].as_u64(), h[0]["newLines"].as_u64()), (Some(2), Some(7)));
        let new = hunks(None, "hi\nthere");
        assert_eq!(new[0]["lines"], json!(["+hi", "+there"]));
    }

    /// A new session: handshake, session, its settings, then the turn sent meanwhile; a reply
    /// streams, a command asks first and is answered, and the turn ends.
    #[test]
    fn a_session_starts_streams_asks_and_ends() {
        let mut a = Adapter::new("s", None, r"C:\w", Mode::Auto, Some("gemini-helium".into()), Some("low".into()), 0);
        let init: Value = serde_json::from_str(&a.start()).unwrap();
        assert_eq!(init["method"], "initialize");
        assert!(a.turn("hello", &["data:image/png;base64,AA".into()]).is_empty(), "held until the session is ready");
        let out = actions(&mut a, &[json!({ "jsonrpc": "2.0", "id": init["id"], "result": { "protocolVersion": 1 } })]);
        let new = &replies(&out)[0];
        assert_eq!(new["method"], "session/new");
        let out = actions(&mut a, &[json!({ "jsonrpc": "2.0", "id": new["id"], "result": { "sessionId": "acp1" } })]);
        assert!(matches!(&out[0], Action::Started { thread: Some(t), model: Some(m) } if t == "acp1" && m == "gemini-helium"));
        let config = replies(&out);
        assert_eq!(config.iter().map(|c| c["method"].as_str().unwrap()).collect::<Vec<_>>(), ["session/set_mode", "session/set_config_option", "session/set_config_option"]);
        assert_eq!((config[0]["params"]["modeId"].as_str(), config[2]["params"]["value"].as_str()), (Some("auto"), Some("low")));
        let mut prompt = vec![];
        for c in &config {
            prompt.extend(replies(&actions(&mut a, &[json!({ "jsonrpc": "2.0", "id": c["id"], "result": {} })])));
        }
        assert_eq!(prompt.len(), 1, "the turn goes once every setting is answered");
        assert_eq!((prompt[0]["method"].as_str(), prompt[0]["params"]["sessionId"].as_str()), (Some("session/prompt"), Some("acp1")));
        assert_eq!(prompt[0]["params"]["prompt"][1], json!({ "type": "image", "mimeType": "image/png", "data": "AA" }));

        let up = |u: Value| json!({ "jsonrpc": "2.0", "method": "session/update", "params": { "sessionId": "acp1", "update": u } });
        let out = actions(&mut a, &[
            up(json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "Hi " } })),
            up(json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "there" } })),
            up(json!({ "sessionUpdate": "tool_call", "toolCallId": "c1", "kind": "execute", "title": "dir", "status": "in_progress", "rawInput": { "CommandLine": "dir" } })),
            json!({ "jsonrpc": "2.0", "id": "1", "method": "session/request_permission", "params": { "sessionId": "acp1",
                "toolCall": { "toolCallId": "c1", "status": "pending" },
                "options": [{ "optionId": "allow", "name": "Allow", "kind": "allow_once" }, { "optionId": "deny", "name": "Deny", "kind": "reject_once" }] } }),
        ]);
        assert!(out.iter().any(|x| matches!(x, Action::Delta { text, .. } if text == "there")));
        assert!(out.iter().any(|x| matches!(x, Action::Upsert(Item { body: ItemBody::Text { text, streaming: false }, .. }) if text == "Hi there")));
        assert!(out.iter().any(|x| matches!(x, Action::Waiting { request_id, tool_use_id } if request_id == "1" && tool_use_id == "c1")));
        assert_eq!(a.request_input("1").unwrap(), ("Bash".to_string(), json!({ "command": "dir" })));
        let (line, item) = a.answer("1", true, None).unwrap();
        let reply: Value = serde_json::from_str(&line).unwrap();
        assert_eq!((reply["id"].as_str(), reply["result"]["outcome"]["optionId"].as_str()), (Some("1"), Some("allow")));
        assert!(matches!(item.unwrap().body, ItemBody::Tool { approval: Some(Approval { state: ApprovalState::Allowed, .. }), .. }));

        let out = actions(&mut a, &[
            up(json!({ "sessionUpdate": "tool_call_update", "toolCallId": "c1", "status": "completed", "rawOutput": { "output": "1 file", "exit_code": 0 } })),
            up(json!({ "sessionUpdate": "usage_update", "used": 14000, "size": 1048576 })),
        ]);
        assert!(out.iter().any(|x| matches!(x, Action::Upsert(Item { body: ItemBody::Tool { output: Some(o), approval: Some(_), .. }, .. }) if o == "1 file")));
        assert!(out.iter().any(|x| matches!(x, Action::Context(c) if c.used == 14000 && c.total == 1048576)));
        // Stop: cancel, then the turn ends as stopped.
        let stop: Value = serde_json::from_str(&a.interrupt().unwrap()).unwrap();
        assert_eq!((stop["method"].as_str(), stop.get("id")), (Some("session/cancel"), None));
        let out = actions(&mut a, &[json!({ "jsonrpc": "2.0", "id": prompt[0]["id"], "result": { "stopReason": "cancelled" } })]);
        assert!(out.iter().any(|x| matches!(x, Action::Upsert(Item { id, .. }) if id == "turn:0")));
        assert!(matches!(out.last(), Some(Action::TurnEnded { outcome: Outcome::Stopped })));
    }

    /// Started while you type, it shakes hands but opens no conversation until there's a message.
    #[test]
    fn held_opens_with_the_first_message() {
        for typed_first in [true, false] {
            let mut a = Adapter::new("s", None, r"C:\w", Mode::Auto, None, None, 0);
            a.hold();
            let init: Value = serde_json::from_str(&a.start()).unwrap();
            let greeting = json!({ "jsonrpc": "2.0", "id": init["id"], "result": { "protocolVersion": 1 } });
            if typed_first {
                assert!(actions(&mut a, &[greeting]).is_empty());
                let open: Value = serde_json::from_str(&a.turn("hello", &[])[0]).unwrap();
                assert_eq!(open["method"], "session/new");
            } else {
                assert!(a.turn("hello", &[]).is_empty());
                assert_eq!(replies(&actions(&mut a, &[greeting]))[0]["method"], "session/new");
            }
            assert_eq!(a.queued.len(), 1, "the message waits for the conversation");
        }
    }

    /// Resuming: no replay, and turn ends carry on from the turns already had.
    #[test]
    fn a_resumed_session_numbers_its_turns_on() {
        let mut a = Adapter::new("s", Some("acp1".into()), r"C:\w", Mode::Supervised, None, None, 3);
        let init: Value = serde_json::from_str(&a.start()).unwrap();
        let open = replies(&actions(&mut a, &[json!({ "id": init["id"], "result": {} })]));
        assert_eq!((open[0]["method"].as_str(), open[0]["params"]["sessionId"].as_str()), (Some("session/resume"), Some("acp1")));
        let out = actions(&mut a, &[json!({ "id": open[0]["id"], "result": { "configOptions": [{ "id": "model", "currentValue": "gemini-helium" }] } })]);
        assert!(matches!(&out[0], Action::Started { model: Some(m), .. } if m == "gemini-helium"));
        let mode = &replies(&out)[0];
        actions(&mut a, &[json!({ "id": mode["id"], "result": {} })]);
        let p: Value = serde_json::from_str(&a.turn("again", &[])[0]).unwrap();
        let out = actions(&mut a, &[json!({ "id": p["id"], "result": { "stopReason": "end_turn" } })]);
        assert!(out.iter().any(|x| matches!(x, Action::Upsert(Item { id, .. }) if id == "turn:3")));
    }

    /// History, as `session/load` replays it: your messages, replies, tools (edits with their
    /// hunks), each turn closed with the number a live turn end would have.
    #[test]
    fn history_reads_as_relay_items() {
        let updates = [
            json!({ "sessionUpdate": "user_message_chunk", "content": { "type": "text", "text": "make a file" } }),
            json!({ "sessionUpdate": "tool_call", "toolCallId": "w1", "kind": "edit", "status": "completed", "title": "File a.txt",
                "content": [{ "type": "diff", "path": "/C:/w/a.txt", "newText": "hi" }] }),
            json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "Done." } }),
            json!({ "sessionUpdate": "user_message_chunk", "content": { "type": "text", "text": "run it" } }),
            json!({ "sessionUpdate": "tool_call", "toolCallId": "c1", "kind": "execute", "status": "completed", "title": "dir",
                "rawInput": { "CommandLine": "dir" }, "rawOutput": { "output": "boom", "exit_code": 1 } }),
        ];
        let items = read_history(&updates, "s", 42);
        let kinds: Vec<String> = items.iter().map(|i| match &i.body {
            ItemBody::User { text, .. } => format!("user:{text}"),
            ItemBody::Text { text, .. } => format!("text:{text}"),
            ItemBody::Tool { name, is_error, patch, .. } => format!("{name}:{is_error}:{}", patch.as_ref().map_or(0, |p| p[0]["lines"].as_array().unwrap().len())),
            ItemBody::TurnEnd { .. } => format!("end:{}", i.id),
            other => format!("{other:?}"),
        }).collect();
        assert_eq!(kinds, ["user:make a file", "Write:false:1", "text:Done.", "end:turn:0", "user:run it", "Bash:true:0", "end:turn:1"]);
        assert!(items.iter().all(|i| i.created_at == 42));
    }

    /// The real thing, on this PC: list conversations, read one, list models. Starts no turns.
    #[test]
    #[ignore]
    fn live_reader() {
        let exe = find_cli().expect("Antigravity CLI installed");
        println!("version {:?}, account {:?}", version(&exe), account());
        let mut r = Reader::start(&exe).unwrap();
        let threads = r.threads().unwrap();
        println!("{} conversations", threads.len());
        if let Some(t) = threads.first() {
            let items = read_history(&r.read(t).unwrap(), &t.id, t.updated_at);
            println!("{} items in {}", items.len(), t.title);
        }
        println!("{:?}", models(&exe).unwrap().iter().map(|m| (&m.id, &m.efforts)).collect::<Vec<_>>());
        println!("{:?}", usage(&exe));
    }
}
