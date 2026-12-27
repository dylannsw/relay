//! Codex sessions, run by `codex app-server` with your ChatGPT login: JSON-RPC as one JSON object
//! per line on stdio, the protocol the Codex app and T3 Code use. This file knows Codex's side and
//! turns it into the same items and actions as `claude.rs`, so the rest of Relay runs both alike.
//!
//! Relay finds the `codex.exe` the Codex desktop app bundles (or one on PATH). Each Codex session
//! gets its own app-server while it runs, as a Claude session gets its own `claude`; a separate
//! long-lived one (`Reader`) lists threads and reads their history. `codex app-server
//! generate-ts` writes the exact protocol of the installed version.

use std::collections::{BTreeMap, HashMap};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};

use super::claude::{now, summarize, Action};
use super::types::{plan_name, Approval, ApprovalState, ContextPart, ContextUsage, Item, ItemBody, Mode, Outcome, UpdatedBy, UsageWindow};
use crate::error::{msg, Result};

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub const NOT_INSTALLED: &str =
    "Codex isn't installed, or Relay can't find it. Install the Codex app (or the codex CLI), sign in once, then try again.";

/// Where the Codex desktop app was installed, asked once: its folder is versioned and changes with
/// every update, so it's asked again if the file has gone.
static APPX: Mutex<Option<PathBuf>> = Mutex::new(None);

/// The `codex` program: `RELAY_CODEX`, then one on PATH, then where OpenAI's installer puts it (a
/// PATH from before the install lacks it), then the one inside the Codex app.
pub fn find_cli() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("RELAY_CODEX") {
        let p = PathBuf::from(p);
        return p.is_file().then_some(p);
    }
    let name = if cfg!(windows) { "codex.exe" } else { "codex" };
    if let Some(p) = std::env::var_os("PATH").and_then(|p| std::env::split_paths(&p).map(|d| d.join(name)).find(|p| p.is_file())) {
        return Some(p);
    }
    if !cfg!(windows) {
        return None;
    }
    let installed = std::env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join("Programs").join("OpenAI").join("Codex").join("bin").join(name));
    if let Some(p) = installed.filter(|p| p.is_file()) {
        return Some(p);
    }
    let mut cached = APPX.lock().unwrap();
    if let Some(p) = cached.as_ref().filter(|p| p.is_file()) {
        return Some(p.clone());
    }
    let mut cmd = Command::new("powershell");
    cmd.args(["-NoProfile", "-NonInteractive", "-Command", "(Get-AppxPackage -Name OpenAI.Codex).InstallLocation"]);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = cmd.output().ok()?;
    let root = String::from_utf8_lossy(&out.stdout).lines().next().unwrap_or("").trim().to_string();
    let exe = Path::new(&root).join("app").join("resources").join("codex.exe");
    if root.is_empty() || !exe.is_file() {
        return None;
    }
    *cached = Some(exe.clone());
    Some(exe)
}

/// Who updates the `codex` at `exe`. `codex update` only works on the copy OpenAI's installer made,
/// whose folder on PATH links into `packages/standalone`; the Codex app's copy comes with the app.
pub fn updated_by(exe: &Path) -> UpdatedBy {
    updated_by_path(&std::fs::canonicalize(exe).unwrap_or_else(|_| exe.to_path_buf()))
}

fn updated_by_path(real: &Path) -> UpdatedBy {
    let path = real.to_string_lossy().replace('\\', "/").to_lowercase();
    if path.contains("/packages/standalone/") {
        UpdatedBy::Relay
    } else if path.contains("/windowsapps/openai.codex_") {
        UpdatedBy::App
    } else {
        UpdatedBy::You
    }
}

/// The version in a release's tag: "rust-v0.180.0" → "0.180.0".
pub fn release_version(release: &Value) -> Option<String> {
    release.get("tag_name")?.as_str()?.strip_prefix("rust-v").map(str::to_string)
}

/// How a Relay mode maps onto Codex's approval policy, sandbox and approval reviewer.
pub fn policy(mode: Mode) -> (&'static str, &'static str, &'static str) {
    match mode {
        // Asks before anything it doesn't know to be safe.
        Mode::Supervised => ("untrusted", "workspace-write", "user"),
        // Works inside the project freely; asks to go outside it.
        Mode::AcceptEdits => ("on-request", "workspace-write", "user"),
        // The same, with Codex's own reviewer deciding (like Claude's auto mode).
        Mode::Auto => ("on-request", "workspace-write", "auto_review"),
        Mode::FullAccess => ("never", "danger-full-access", "user"),
    }
}

/// Drops the `\\?\` that Codex puts before Windows paths.
pub fn plain_path(p: &str) -> String {
    p.strip_prefix(r"\\?\").unwrap_or(p).to_string()
}

/// One of your Codex threads, as `thread/list` gives it.
#[derive(Debug, Clone)]
pub struct Thread {
    pub id: String,
    pub cwd: String,
    pub title: String,
    /// The title is the thread's name (from Codex or a rename), not its first message's opening.
    pub named: bool,
    pub updated_at: i64,
    pub model: Option<String>,
    pub effort: Option<String>,
    /// Codex's saved history of it (its rollout file), where its token counts are.
    pub path: Option<String>,
}

pub fn thread_of(v: &Value) -> Option<Thread> {
    let named = v["name"].as_str().is_some_and(|n| !n.trim().is_empty());
    let title = [&v["name"], &v["preview"]]
        .iter()
        .find_map(|t| t.as_str().map(str::trim).filter(|t| !t.is_empty()))
        .map(|t| t.lines().next().unwrap_or("").chars().take(80).collect())
        .unwrap_or_default();
    Some(Thread {
        id: v["id"].as_str()?.into(),
        cwd: plain_path(v["cwd"].as_str()?),
        title,
        named,
        // Seconds in the protocol.
        updated_at: v["updatedAt"].as_i64().unwrap_or(0) * 1000,
        model: v["model"].as_str().map(String::from),
        effort: v["reasoningEffort"].as_str().map(String::from),
        path: v["path"].as_str().filter(|p| !p.is_empty()).map(String::from),
    })
}

/// How full a thread's context window is, from the token counts of its latest model call (`last`,
/// in the protocol's camelCase or the rollout file's snake_case) and the model's window. Codex
/// doesn't say what fills it, so it's one "Used" part. None without a window.
pub fn context_of(last: &Value, window: Option<u64>) -> Option<ContextUsage> {
    let total = window.filter(|w| *w > 0)?;
    let used = last["totalTokens"].as_u64().or_else(|| last["total_tokens"].as_u64())?;
    let parts = if used > 0 { vec![ContextPart { id: "used".into(), label: "Used".into(), tokens: used, buffer: false, deferred: false }] } else { vec![] };
    Some(ContextUsage { used, total, parts, at: now(), default_for: None, live: None })
}

/// A thread's rollout file, for one `thread/list` hasn't given a path for: Codex saves each in
/// `sessions/<year>/<month>/<day>/` under its home, named after the thread's id.
pub fn find_rollout(thread_id: &str) -> Option<PathBuf> {
    let suffix = format!("{thread_id}.jsonl");
    find_file(home()?.join("sessions"), |name| name.ends_with(&suffix))
}

/// Whether Codex (its home at `home`) still has a thread's rollout file: archived ones move to
/// `archived_sessions/`, and older ones are compressed (`.jsonl.zst`), so it goes by the id alone.
pub fn has_rollout(home: &Path, thread_id: &str) -> bool {
    ["sessions", "archived_sessions"].iter().any(|dir| find_file(home.join(dir), |name| name.contains(thread_id)).is_some())
}

/// The first file under `root`, at any depth, whose name `matches`.
fn find_file(root: PathBuf, matches: impl Fn(&str) -> bool) -> Option<PathBuf> {
    let mut dirs = vec![root];
    while let Some(dir) = dirs.pop() {
        for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.is_dir() {
                dirs.push(path);
            } else if path.file_name().is_some_and(|n| matches(&n.to_string_lossy())) {
                return Some(path);
            }
        }
    }
    None
}

/// How full a thread's context window was when it last ran, from its rollout file: the last
/// `token_count` event Codex saved. None if it has none (no reply yet).
pub fn context_from_rollout(path: &Path) -> Option<ContextUsage> {
    let file = std::fs::File::open(path).ok()?;
    let mut last = None;
    for line in BufReader::new(file).lines().map_while(std::result::Result::ok) {
        // Only token counts matter; most lines are skipped without parsing.
        if line.contains("\"token_count\"") {
            last = Some(line);
        }
    }
    let v: Value = serde_json::from_str(&last?).ok()?;
    let info = &v["payload"]["info"];
    context_of(&info["last_token_usage"], info["model_context_window"].as_u64())
}

/// A model you can pick, as its agent's CLI lists it: Codex's `model/list` here, and the same shape
/// for Claude Code's and Antigravity's.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub id: String,
    pub label: String,
    pub efforts: Vec<String>,
    pub default_effort: Option<String>,
    pub is_default: bool,
}

pub fn models_of(result: &Value) -> Vec<Model> {
    let list = result["data"].as_array().or_else(|| result["models"].as_array()).cloned().unwrap_or_default();
    list.iter()
        .filter(|m| !m["hidden"].as_bool().unwrap_or(false))
        .filter_map(|m| {
            Some(Model {
                id: m["id"].as_str()?.into(),
                label: m["displayName"].as_str().or(m["id"].as_str())?.into(),
                efforts: m["supportedReasoningEfforts"]
                    .as_array()
                    .map(|a| a.iter().filter_map(|e| e["reasoningEffort"].as_str().or(e.as_str()).map(String::from)).collect())
                    .unwrap_or_default(),
                default_effort: m["defaultReasoningEffort"].as_str().map(String::from),
                is_default: m["isDefault"].as_bool().unwrap_or(false),
            })
        })
        .collect()
}

// ---------------------------------------------------------------------------------------------
// Items: Codex's thread items as Relay's, the same live and from history.

/// The command a step ran, as you'd type it: Codex runs each through a shell, which its
/// `commandActions` leave out.
fn command_text(item: &Value) -> String {
    let actions: Vec<&str> = item["commandActions"]
        .as_array()
        .map(|a| a.iter().filter_map(|x| x["command"].as_str()).collect())
        .unwrap_or_default();
    if actions.is_empty() {
        item["command"].as_str().unwrap_or("").to_string()
    } else {
        actions.join("; ")
    }
}

/// A unified diff's hunks in Claude Code's `structuredPatch` form, which the diff views draw.
pub fn hunks(diff: &str) -> Value {
    let mut out: Vec<Value> = vec![];
    for line in diff.lines() {
        if let Some(head) = line.strip_prefix("@@ ") {
            let nums: Vec<(i64, i64)> = head
                .split_whitespace()
                .take(2)
                .map(|r| {
                    let r = r.trim_start_matches(['-', '+']);
                    let mut p = r.split(',');
                    let start = p.next().and_then(|n| n.parse().ok()).unwrap_or(0);
                    let len = p.next().and_then(|n| n.parse().ok()).unwrap_or(1);
                    (start, len)
                })
                .collect();
            let (old, new) = (nums.first().copied().unwrap_or((0, 0)), nums.get(1).copied().unwrap_or((0, 0)));
            out.push(json!({ "oldStart": old.0, "oldLines": old.1, "newStart": new.0, "newLines": new.1, "lines": [] }));
        } else if line.starts_with("---") || line.starts_with("+++") || line.starts_with("diff ") || line.starts_with("index ") {
            continue;
        } else if let Some(h) = out.last_mut() {
            if line.starts_with(['+', '-', ' ']) {
                h["lines"].as_array_mut().unwrap().push(json!(line));
            }
        }
    }
    // A new file's diff may come without a hunk header: every line added.
    if out.is_empty() && !diff.is_empty() {
        let lines: Vec<Value> = diff.lines().map(|l| json!(if l.starts_with('+') { l.to_string() } else { format!("+{l}") })).collect();
        out.push(json!({ "oldStart": 0, "oldLines": 0, "newStart": 1, "newLines": lines.len(), "lines": lines }));
    }
    json!(out)
}

fn tool(name: &str, input: Value, output: Option<String>, is_error: bool, patch: Option<Value>) -> ItemBody {
    ItemBody::Tool { summary: summarize(name, &input), name: name.into(), input, output, is_error, approval: None, patch, images: None, files: None }
}

fn text_of(content: &Value) -> String {
    content
        .as_array()
        .map(|a| a.iter().filter_map(|c| c["text"].as_str()).collect::<Vec<_>>().join("\n"))
        .unwrap_or_default()
}

/// A Codex thread item as Relay items, by id: most are one, a file change is one per file.
/// None for what Relay doesn't show (reasoning, which comes encrypted; hooks; compaction).
pub fn items_of(item: &Value) -> Vec<(String, ItemBody)> {
    let id = item["id"].as_str().unwrap_or("").to_string();
    let status = item["status"].as_str().unwrap_or("");
    let failed = matches!(status, "failed" | "declined");
    match item["type"].as_str().unwrap_or("") {
        "userMessage" => {
            let content = item["content"].as_array().cloned().unwrap_or_default();
            let text = content.iter().filter_map(|c| c["text"].as_str()).collect::<Vec<_>>().join("\n");
            let images: Vec<String> = content.iter().filter_map(|c| c["url"].as_str().map(String::from)).collect();
            vec![(id, ItemBody::User { text: text.trim().to_string(), images: (!images.is_empty()).then_some(images) })]
        }
        "agentMessage" => {
            let text = item["text"].as_str().unwrap_or("").to_string();
            if text.trim().is_empty() {
                return vec![];
            }
            vec![(id, ItemBody::Text { text, streaming: false })]
        }
        "commandExecution" => {
            let exit = item["exitCode"].as_i64();
            let output = item["aggregatedOutput"].as_str().map(String::from);
            let is_error = failed || exit.is_some_and(|c| c != 0);
            vec![(id, tool("Bash", json!({ "command": command_text(item) }), output, is_error, None))]
        }
        "fileChange" => {
            let changes = item["changes"].as_array().cloned().unwrap_or_default();
            changes
                .iter()
                .enumerate()
                .map(|(i, c)| {
                    let path = plain_path(c["path"].as_str().unwrap_or(""));
                    let diff = c["diff"].as_str().unwrap_or("");
                    let name = if c["kind"]["type"] == "add" { "Write" } else { "Edit" };
                    let tid = if i == 0 { id.clone() } else { format!("{id}#{i}") };
                    (tid, tool(name, json!({ "file_path": path }), None, failed, Some(hunks(diff))))
                })
                .collect()
        }
        "mcpToolCall" => {
            let name = format!("mcp__{}__{}", item["server"].as_str().unwrap_or("codex"), item["tool"].as_str().unwrap_or("tool"));
            let output = match item["error"]["message"].as_str() {
                Some(e) => Some(e.to_string()),
                None => Some(text_of(&item["result"]["content"])).filter(|t| !t.is_empty()),
            };
            vec![(id, tool(&name, item["arguments"].clone(), output, status == "failed", None))]
        }
        "dynamicToolCall" => {
            let output = Some(text_of(&item["contentItems"])).filter(|t| !t.is_empty());
            let failed = failed || item["success"] == json!(false);
            vec![(id, tool(item["tool"].as_str().unwrap_or("tool"), item["arguments"].clone(), output, failed, None))]
        }
        "webSearch" => vec![(id, tool("WebSearch", json!({ "query": item["query"].as_str().unwrap_or("") }), None, false, None))],
        _ => vec![],
    }
}

fn item(session_id: &str, id: String, created_at: i64, body: ItemBody) -> Item {
    Item { id, session_id: session_id.into(), seq: 0, created_at, body }
}

fn outcome_of(status: &str) -> Outcome {
    match status {
        "interrupted" => Outcome::Stopped,
        "failed" => Outcome::Error,
        _ => Outcome::Completed,
    }
}

/// A thread's history (`thread/read` with turns) as Relay items, each turn closed by its end.
pub fn read_thread(thread: &Value, session_id: &str) -> Vec<Item> {
    let mut out = vec![];
    for turn in thread["turns"].as_array().into_iter().flatten() {
        let start = turn["startedAt"].as_i64().unwrap_or(0) * 1000;
        let mut at = start;
        for it in turn["items"].as_array().into_iter().flatten() {
            at = it["startedAtMs"].as_i64().unwrap_or(at).max(at);
            for (id, body) in items_of(it) {
                out.push(item(session_id, id, at, body));
            }
        }
        let status = turn["status"].as_str().unwrap_or("");
        if status != "inProgress" {
            let end = turn["completedAt"].as_i64().map(|s| s * 1000).unwrap_or(at).max(at);
            let body = ItemBody::TurnEnd {
                outcome: outcome_of(status),
                cost_usd: 0.0,
                duration_ms: turn["durationMs"].as_i64().unwrap_or(0),
                detail: turn["error"]["message"].as_str().map(String::from),
            };
            out.push(item(session_id, format!("turn:{}", turn["id"].as_str().unwrap_or("")), end, body));
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------
// A running session.

/// What Relay asks Codex for a guess at your next message (T3 Code's wording): Codex has no
/// suggestions of its own, so it's a side question on the thread, which leaves the thread as it is.
const SUGGESTION_PROMPT: &str = "Predict the next message the user will send in this conversation. Reply with only that message, written as the user would type it, in under 20 words. Do not use tools. If there is no clear next step, reply with nothing.";

enum Call {
    Initialize,
    Thread,
    Turn,
    /// `thread/sample`: a suggested next message.
    Sample,
    Other,
}

/// A request from Codex waiting for your answer.
struct Pending {
    /// The JSON-RPC id to answer.
    rpc_id: Value,
    method: String,
    tool_id: String,
}

/// One Codex session's reading state, for one app-server process.
pub struct Adapter {
    session_id: String,
    /// Codex's thread: set when resuming, or from `thread/start`.
    thread_id: Option<String>,
    cwd: String,
    mode: Mode,
    model: Option<String>,
    effort: Option<String>,
    next: u64,
    calls: HashMap<String, Call>,
    /// The thread is started or resumed, so turns can go.
    ready: bool,
    /// Started while you type: the thread opens with your first message, so typing and then not
    /// sending leaves nothing behind.
    held: bool,
    /// The handshake is answered.
    greeted: bool,
    /// Turns sent before the thread was ready.
    queued: Vec<String>,
    turn_id: Option<String>,
    tools: HashMap<String, Item>,
    pending: HashMap<String, Pending>,
    stopping: bool,
}

impl Adapter {
    pub fn new(session_id: &str, thread_id: Option<String>, cwd: &str, mode: Mode, model: Option<String>, effort: Option<String>) -> Self {
        Self {
            session_id: session_id.into(),
            thread_id,
            cwd: cwd.into(),
            mode,
            model,
            effort,
            next: 0,
            calls: HashMap::new(),
            ready: false,
            held: false,
            greeted: false,
            queued: vec![],
            turn_id: None,
            tools: HashMap::new(),
            pending: HashMap::new(),
            stopping: false,
        }
    }

    fn request(&mut self, call: Call, method: &str, params: Value) -> String {
        self.next += 1;
        let id = format!("relay-{}", self.next);
        self.calls.insert(id.clone(), call);
        json!({ "id": id, "method": method, "params": params }).to_string() + "\n"
    }

    /// Leaves the conversation unopened until the first turn (see `held`).
    pub fn hold(&mut self) {
        self.held = true;
    }

    /// The first line to send: the handshake. The thread starts once Codex answers it.
    pub fn start(&mut self) -> String {
        // experimentalApi: for `thread/sample`.
        let info = json!({ "clientInfo": { "name": "relay", "title": "Relay", "version": env!("CARGO_PKG_VERSION") }, "capabilities": { "experimentalApi": true } });
        self.request(Call::Initialize, "initialize", info)
    }

    fn open_thread(&mut self) -> String {
        let (approval, sandbox, reviewer) = policy(self.mode);
        let mut params = json!({ "cwd": self.cwd, "approvalPolicy": approval, "sandbox": sandbox, "approvalsReviewer": reviewer });
        if let Some(m) = &self.model {
            params["model"] = json!(m);
        }
        match self.thread_id.clone() {
            Some(id) => {
                params["threadId"] = json!(id);
                params["excludeTurns"] = json!(true);
                self.request(Call::Thread, "thread/resume", params)
            }
            None => self.request(Call::Thread, "thread/start", params),
        }
    }

    /// Lines that send your message as a new turn: now, or once the thread is ready.
    pub fn turn(&mut self, text: &str, images: &[String]) -> Vec<String> {
        let mut input = vec![json!({ "type": "text", "text": text, "text_elements": [] })];
        input.extend(images.iter().map(|url| json!({ "type": "image", "url": url })));
        let (approval, _, reviewer) = policy(self.mode);
        let mut params = json!({ "threadId": "", "input": input, "approvalPolicy": approval, "approvalsReviewer": reviewer });
        if let Some(m) = &self.model {
            params["model"] = json!(m);
        }
        if let Some(e) = &self.effort {
            params["effort"] = json!(e);
        }
        if !self.ready {
            self.queued.push(params.to_string());
            let open = std::mem::take(&mut self.held) && self.greeted;
            return if open { vec![self.open_thread()] } else { vec![] };
        }
        params["threadId"] = json!(self.thread_id.clone().unwrap_or_default());
        vec![self.request(Call::Turn, "turn/start", params)]
    }

    /// You pressed Stop: the line that interrupts the turn, if one is going.
    pub fn interrupt(&mut self) -> Option<String> {
        self.stopping = true;
        let (thread, turn) = (self.thread_id.clone()?, self.turn_id.clone()?);
        Some(self.request(Call::Other, "turn/interrupt", json!({ "threadId": thread, "turnId": turn })))
    }

    /// The tool a pending request is about, for answering it.
    pub fn request_input(&self, request_id: &str) -> Option<(String, Value)> {
        let p = self.pending.get(request_id)?;
        match &self.tools.get(&p.tool_id)?.body {
            ItemBody::Tool { name, input, .. } => Some((name.clone(), input.clone())),
            _ => None,
        }
    }

    /// Your answer: the line for Codex, and the tool card with it recorded.
    pub fn answer(&mut self, request_id: &str, allow: bool, answers: Option<BTreeMap<String, String>>, message: Option<String>) -> Option<(String, Option<Item>)> {
        let p = self.pending.remove(request_id)?;
        let result = if p.method == "item/tool/requestUserInput" {
            // Your answers by question text, back to Codex's question ids.
            let questions = match self.tools.get(&p.tool_id).map(|t| &t.body) {
                Some(ItemBody::Tool { input, .. }) => input["questions"].as_array().cloned().unwrap_or_default(),
                _ => vec![],
            };
            let mut out = serde_json::Map::new();
            if allow {
                for q in &questions {
                    let (Some(qid), Some(text)) = (q["id"].as_str(), q["question"].as_str()) else { continue };
                    if let Some(a) = answers.as_ref().and_then(|a| a.get(text)) {
                        out.insert(qid.into(), json!({ "answers": [a] }));
                    }
                }
            }
            json!({ "answers": out })
        } else {
            json!({ "decision": if allow { "accept" } else { "decline" } })
        };
        let line = json!({ "id": p.rpc_id, "result": result }).to_string() + "\n";
        let item = self.set_approval(&p.tool_id, |a| {
            a.state = if allow { ApprovalState::Allowed } else { ApprovalState::Denied };
            a.answers = answers;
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

    fn new_item(&self, id: String, body: ItemBody) -> Item {
        item(&self.session_id, id, now(), body)
    }

    /// Items from a thread item, keeping tool items so approvals and results update them.
    fn upsert(&mut self, it: &Value, streaming: bool) -> Vec<Action> {
        let mut out = vec![];
        for (id, mut body) in items_of(it) {
            match &mut body {
                // Your message is already shown, as you sent it.
                ItemBody::User { .. } => continue,
                ItemBody::Text { streaming: s, .. } => *s = streaming,
                ItemBody::Tool { approval, .. } => {
                    // Keep an answer already given.
                    if let Some(ItemBody::Tool { approval: old, .. }) = self.tools.get(&id).map(|t| &t.body) {
                        *approval = old.clone();
                    }
                }
                _ => {}
            }
            let created = self.tools.get(&id).map_or_else(now, |t| t.created_at);
            let item = item(&self.session_id, id.clone(), created, body);
            if matches!(item.body, ItemBody::Tool { .. }) {
                self.tools.insert(id, item.clone());
            }
            out.push(Action::Upsert(item));
        }
        out
    }

    /// One line from Codex.
    pub fn handle(&mut self, v: &Value) -> Vec<Action> {
        let method = v["method"].as_str();
        match (method, v.get("id")) {
            (Some(m), Some(id)) => self.server_request(m, id.clone(), &v["params"]),
            (Some(m), None) => self.notification(m, &v["params"]),
            (None, Some(id)) => self.response(id, v),
            _ => vec![],
        }
    }

    fn response(&mut self, id: &Value, v: &Value) -> Vec<Action> {
        let Some(call) = id.as_str().and_then(|id| self.calls.remove(id)) else { return vec![] };
        if let Some(err) = v.get("error") {
            let text = err["message"].as_str().unwrap_or("Codex refused the request.").to_string();
            return match call {
                Call::Thread | Call::Turn | Call::Initialize => self.failed(text),
                // Older Codex has no thread/sample; a suggestion is only ever a nicety.
                Call::Sample | Call::Other => vec![],
            };
        }
        let r = &v["result"];
        match call {
            Call::Initialize => {
                let mut out = vec![Action::Reply(json!({ "method": "initialized" }).to_string() + "\n")];
                self.greeted = true;
                if !self.held {
                    out.push(Action::Reply(self.open_thread()));
                }
                out
            }
            Call::Thread => {
                let thread = r["thread"]["id"].as_str().map(String::from);
                self.thread_id = thread.clone().or(self.thread_id.take());
                self.ready = true;
                let mut out = vec![Action::Started { model: r["model"].as_str().map(String::from), thread }];
                for params in std::mem::take(&mut self.queued) {
                    let mut p: Value = serde_json::from_str(&params).unwrap_or_default();
                    p["threadId"] = json!(self.thread_id.clone().unwrap_or_default());
                    out.push(Action::Reply(self.request(Call::Turn, "turn/start", p)));
                }
                out
            }
            Call::Turn => {
                if let Some(t) = r["turn"]["id"].as_str() {
                    self.turn_id = Some(t.into());
                }
                vec![]
            }
            Call::Sample => match r["text"].as_str().map(str::trim) {
                Some(s) if !s.is_empty() => vec![Action::Suggestion(s.into())],
                _ => vec![],
            },
            Call::Other => vec![],
        }
    }

    /// Codex couldn't start the thread or turn: the turn ends with the reason.
    fn failed(&mut self, text: String) -> Vec<Action> {
        let mut out: Vec<Action> = self.cancel_pending().into_iter().map(Action::Upsert).collect();
        let body = ItemBody::TurnEnd { outcome: Outcome::Error, cost_usd: 0.0, duration_ms: 0, detail: Some(text) };
        out.push(Action::Upsert(self.new_item(format!("turn:failed:{}", now()), body)));
        out.push(Action::TurnEnded { outcome: Outcome::Error });
        out
    }

    fn notification(&mut self, method: &str, p: &Value) -> Vec<Action> {
        match method {
            "turn/started" => {
                self.turn_id = p["turn"]["id"].as_str().map(String::from);
                vec![]
            }
            "item/started" => self.upsert(&p["item"], true),
            "item/completed" => self.upsert(&p["item"], false),
            "item/agentMessage/delta" => match (p["itemId"].as_str(), p["delta"].as_str()) {
                (Some(id), Some(d)) => vec![Action::Delta { item_id: id.into(), text: d.into() }],
                _ => vec![],
            },
            "serverRequest/resolved" => {
                // Answered without you (Codex's reviewer, or the turn ended).
                let rid = p["requestId"].to_string();
                let key = self.pending.keys().find(|k| **k == rid || json!(k) == rid).cloned();
                match key.and_then(|k| self.pending.remove(&k).map(|x| (k, x))) {
                    Some((k, x)) => {
                        let mut out = vec![Action::Cancelled { request_id: k }];
                        if let Some(item) = self.set_approval(&x.tool_id, |a| a.state = ApprovalState::Cancelled) {
                            out.push(Action::Upsert(item));
                        }
                        out
                    }
                    None => vec![],
                }
            }
            "error" => {
                if p["willRetry"].as_bool().unwrap_or(false) {
                    return vec![];
                }
                let text = p["error"]["message"].as_str().unwrap_or("Codex reported an error.").to_string();
                vec![Action::Upsert(self.new_item(format!("error:{}", now()), ItemBody::Notice { text, error: true }))]
            }
            // After each model call: how full the context is now.
            "thread/tokenUsage/updated" => {
                context_of(&p["tokenUsage"]["last"], p["tokenUsage"]["modelContextWindow"].as_u64()).map(Action::Context).into_iter().collect()
            }
            "turn/completed" => {
                let turn = &p["turn"];
                let status = turn["status"].as_str().unwrap_or("completed");
                let mut outcome = outcome_of(status);
                if self.stopping && outcome == Outcome::Error {
                    outcome = Outcome::Stopped;
                }
                self.stopping = false;
                self.turn_id = None;
                let mut out: Vec<Action> = self.cancel_pending().into_iter().map(Action::Upsert).collect();
                let body = ItemBody::TurnEnd {
                    outcome,
                    cost_usd: 0.0,
                    duration_ms: turn["durationMs"].as_i64().unwrap_or(0),
                    detail: turn["error"]["message"].as_str().map(String::from),
                };
                out.push(Action::Upsert(self.new_item(format!("turn:{}", turn["id"].as_str().unwrap_or("")), body)));
                out.push(Action::TurnEnded { outcome });
                if let (Outcome::Completed, Some(thread), Some(turn_id)) = (outcome, self.thread_id.clone(), turn["id"].as_str()) {
                    let params = json!({ "threadId": thread, "expectedTurnId": turn_id, "prompt": SUGGESTION_PROMPT, "effort": "low" });
                    out.push(Action::Reply(self.request(Call::Sample, "thread/sample", params)));
                }
                out
            }
            _ => vec![],
        }
    }

    fn server_request(&mut self, method: &str, rpc_id: Value, p: &Value) -> Vec<Action> {
        let request_id = match &rpc_id {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        };
        let item_id = p["itemId"].as_str().unwrap_or(&request_id).to_string();
        let (tool_id, name, input) = match method {
            "item/commandExecution/requestApproval" | "execCommandApproval" => {
                let command = p["command"].as_str().map(String::from).unwrap_or_else(|| command_text(p));
                let mut input = json!({ "command": command });
                if let Some(r) = p["reason"].as_str() {
                    input["description"] = json!(r);
                }
                (item_id, "Bash", input)
            }
            "item/fileChange/requestApproval" | "applyPatchApproval" => {
                let input = match self.tools.get(&item_id).map(|t| &t.body) {
                    Some(ItemBody::Tool { input, .. }) => input.clone(),
                    _ => json!({ "file_path": p["grantRoot"].as_str().unwrap_or("") }),
                };
                (item_id, "Edit", input)
            }
            "item/tool/requestUserInput" => {
                let questions: Vec<Value> = p["questions"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|q| {
                        json!({
                            "id": q["id"], "question": q["question"], "header": q["header"], "multiSelect": false,
                            "options": q["options"].as_array().cloned().unwrap_or_default(),
                        })
                    })
                    .collect();
                (format!("ask:{request_id}"), "AskUserQuestion", json!({ "questions": questions }))
            }
            _ => {
                // Nothing Relay can answer (sign-in refreshes, MCP forms, extra permissions).
                let reply = json!({ "id": rpc_id, "error": { "code": -32601, "message": "Relay doesn't support this request." } });
                return vec![Action::Reply(reply.to_string() + "\n")];
            }
        };
        if !self.tools.contains_key(&tool_id) {
            let item = self.new_item(tool_id.clone(), tool(name, input, None, false, None));
            self.tools.insert(tool_id.clone(), item);
        }
        let approval = Approval { request_id: request_id.clone(), state: ApprovalState::Pending, answers: None, message: None };
        if let Some(ItemBody::Tool { approval: a, .. }) = self.tools.get_mut(&tool_id).map(|t| &mut t.body) {
            *a = Some(approval);
        }
        self.pending.insert(request_id.clone(), Pending { rpc_id, method: method.into(), tool_id: tool_id.clone() });
        let item = self.tools[&tool_id].clone();
        vec![Action::Upsert(item), Action::Waiting { request_id, tool_use_id: tool_id }]
    }
}

// ---------------------------------------------------------------------------------------------
// The reader: one app-server kept for listing threads, reading history and the model list.

pub struct Reader {
    child: Child,
    stdin: ChildStdin,
    rx: mpsc::Receiver<Value>,
    next: u64,
}

impl Reader {
    pub fn start(exe: &Path) -> Result<Self> {
        let mut cmd = Command::new(exe);
        cmd.arg("app-server").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        let mut child = cmd.spawn().map_err(|e| msg(format!("Couldn't start Codex ({}): {e}", exe.display())))?;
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
        let info = json!({ "clientInfo": { "name": "relay", "title": "Relay", "version": env!("CARGO_PKG_VERSION") }, "capabilities": null });
        r.call("initialize", info)?;
        r.send(&json!({ "method": "initialized" }))?;
        Ok(r)
    }

    fn send(&mut self, v: &Value) -> Result<()> {
        writeln!(self.stdin, "{v}").and_then(|_| self.stdin.flush()).map_err(|e| msg(format!("Codex stopped answering: {e}")))
    }

    pub fn call(&mut self, method: &str, params: Value) -> Result<Value> {
        self.next += 1;
        let id = format!("read-{}", self.next);
        self.send(&json!({ "id": id, "method": method, "params": params }))?;
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        loop {
            let left = deadline.saturating_duration_since(std::time::Instant::now());
            let v = self.rx.recv_timeout(left).map_err(|_| msg("Codex took too long to answer."))?;
            if v["id"].as_str() == Some(id.as_str()) {
                if let Some(e) = v.get("error") {
                    return Err(msg(e["message"].as_str().unwrap_or("Codex refused the request.").to_string()));
                }
                return Ok(v["result"].clone());
            }
            // A request to the reader (it starts no turns, so none is expected): refuse it.
            if v.get("method").is_some() && v.get("id").is_some() {
                let _ = self.send(&json!({ "id": v["id"], "error": { "code": -32601, "message": "Not supported." } }));
            }
        }
    }

    /// Your threads, newest first, archived ones and Codex's own sub-threads left out.
    pub fn threads(&mut self) -> Result<Vec<Thread>> {
        let mut out = vec![];
        let mut cursor = Value::Null;
        for _ in 0..20 {
            let mut params = json!({ "limit": 100, "archived": false });
            if !cursor.is_null() {
                params["cursor"] = cursor.clone();
            }
            let r = self.call("thread/list", params)?;
            out.extend(r["data"].as_array().into_iter().flatten().filter_map(thread_of));
            cursor = r["nextCursor"].clone();
            if cursor.is_null() {
                break;
            }
        }
        Ok(out)
    }

    pub fn read(&mut self, thread_id: &str) -> Result<Value> {
        Ok(self.call("thread/read", json!({ "threadId": thread_id, "includeTurns": true }))?["thread"].clone())
    }

    pub fn models(&mut self) -> Result<Vec<Model>> {
        Ok(models_of(&self.call("model/list", json!({}))?))
    }

    /// The login Codex uses: (signed in, email, plan).
    pub fn account(&mut self) -> Result<(bool, Option<String>, Option<String>)> {
        Ok(account_of(&self.call("account/read", json!({ "refreshToken": false }))?))
    }

    /// Your usage limits, as Codex's /status shows them.
    pub fn limits(&mut self) -> Result<Vec<UsageWindow>> {
        Ok(limits_of(&self.call("account/rateLimits/read", Value::Null)?))
    }

    pub fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }
}

impl Drop for Reader {
    fn drop(&mut self) {
        let _ = self.child.kill();
    }
}

/// `account/read`'s answer: (signed in, email, plan). An API key counts as signed in.
pub fn account_of(r: &Value) -> (bool, Option<String>, Option<String>) {
    let a = &r["account"];
    match a["type"].as_str() {
        None => (false, None, None),
        Some("chatgpt") => (true, a["email"].as_str().map(String::from), a["planType"].as_str().filter(|p| *p != "unknown").map(plan_name)),
        Some("apiKey") => (true, None, Some("API key".into())),
        Some(other) => (true, None, Some(plan_name(other))),
    }
}

/// `account/rateLimits/read`'s answer: its primary (5-hour) and secondary (weekly) windows.
pub fn limits_of(r: &Value) -> Vec<UsageWindow> {
    let limits = &r["rateLimits"];
    let mut out: Vec<UsageWindow> = ["primary", "secondary"]
        .iter()
        .filter_map(|k| {
            let w = &limits[*k];
            Some(UsageWindow::new(w["windowDurationMins"].as_i64()?, None, w["usedPercent"].as_f64()?, w["resetsAt"].as_i64()))
        })
        .collect();
    out.sort_by_key(|w| w.minutes);
    out
}

/// Codex's home: `CODEX_HOME`, else `~/.codex`.
pub fn home() -> Option<PathBuf> {
    if let Some(h) = std::env::var_os("CODEX_HOME") {
        return Some(PathBuf::from(h));
    }
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(|h| PathBuf::from(h).join(".codex"))
}

/// What changes when a thread is added, renamed or used anywhere: checked before listing again.
pub fn index_stamp() -> Option<Vec<(u64, std::time::SystemTime)>> {
    let home = home()?;
    let stamp = ["session_index.jsonl", "state_5.sqlite-wal", "state_5.sqlite"]
        .iter()
        .filter_map(|f| std::fs::metadata(home.join(f)).ok())
        .map(|m| (m.len(), m.modified().unwrap_or(std::time::UNIX_EPOCH)))
        .collect::<Vec<_>>();
    (!stamp.is_empty()).then_some(stamp)
}

/// The folders the Codex app makes for chats that aren't about a project
/// (`Documents\Codex\<date>\<first words>`): left out of Relay's projects.
pub fn scratch_folder(cwd: &str) -> bool {
    let Some(home) = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }) else { return false };
    let root = PathBuf::from(home).join("Documents").join("Codex");
    let norm = |p: &Path| p.to_string_lossy().replace('/', "\\").trim_end_matches('\\').to_lowercase();
    let (cwd, root) = (norm(Path::new(cwd)), norm(&root));
    cwd == root || cwd.starts_with(&format!("{root}\\"))
}

/// A folder in the system temp folder: a throwaway run's, never one of your projects.
pub fn temp_folder(cwd: &str) -> bool {
    let norm = |p: &Path| p.to_string_lossy().replace('/', "\\").trim_end_matches('\\').to_lowercase();
    let (cwd, root) = (norm(Path::new(cwd)), norm(&std::env::temp_dir()));
    cwd.starts_with(&format!("{root}\\"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn actions(a: &mut Adapter, lines: &[Value]) -> Vec<Action> {
        lines.iter().flat_map(|v| a.handle(v)).collect()
    }

    #[test]
    fn finds_archived_and_compressed_rollouts() {
        let home = tempfile::tempdir().unwrap();
        let day = home.path().join("sessions/2026/12/25");
        let archived = home.path().join("archived_sessions");
        std::fs::create_dir_all(&day).unwrap();
        std::fs::create_dir_all(&archived).unwrap();
        std::fs::write(day.join("rollout-2026-12-25T10-00-00-aaa.jsonl"), "").unwrap();
        std::fs::write(day.join("rollout-2026-12-25T10-00-00-bbb.jsonl.zst"), "").unwrap();
        std::fs::write(archived.join("rollout-2026-12-25T10-00-00-ccc.jsonl.zst"), "").unwrap();
        for id in ["aaa", "bbb", "ccc"] {
            assert!(has_rollout(home.path(), id), "{id}");
        }
        assert!(!has_rollout(home.path(), "ddd"));
    }

    #[test]
    fn context_from_token_usage() {
        let mut a = Adapter::new("s1", Some("th1".into()), "C:/p", Mode::Supervised, None, None);
        let usage = json!({ "method": "thread/tokenUsage/updated", "params": { "threadId": "th1", "turnId": "tu1", "tokenUsage": {
            "last": { "inputTokens": 17140, "cachedInputTokens": 11648, "outputTokens": 7, "reasoningOutputTokens": 0, "totalTokens": 17147 },
            "total": { "inputTokens": 1, "cachedInputTokens": 0, "outputTokens": 0, "reasoningOutputTokens": 0, "totalTokens": 1 },
            "modelContextWindow": 475000 } } });
        let out = actions(&mut a, &[usage]);
        assert!(matches!(&out[..], [Action::Context(c)] if c.used == 17147 && c.total == 475000 && c.parts.len() == 1 && c.parts[0].label == "Used"));

        // Not running: the last count Codex saved in the rollout file.
        let path = std::env::temp_dir().join(format!("relay-rollout-{}.jsonl", now()));
        let count = |n: u64| json!({ "type": "event_msg", "payload": { "type": "token_count", "info": {
            "last_token_usage": { "total_tokens": n }, "model_context_window": 475000 } } }).to_string();
        std::fs::write(&path, [count(10), r#"{"type":"response_item"}"#.into(), count(20900)].join("\n")).unwrap();
        let c = context_from_rollout(&path).unwrap();
        let _ = std::fs::remove_file(&path);
        assert_eq!((c.used, c.total), (20900, 475000));
        assert!(context_of(&json!({ "totalTokens": 5 }), None).is_none());
    }

    #[test]
    fn only_the_installers_copy_is_updated_by_relay() {
        let by = |p: &str| updated_by_path(Path::new(p));
        assert_eq!(by(r"\\?\C:\Users\me\.codex\packages\standalone\releases\0.180.0-x86_64-pc-windows-msvc\bin\codex.exe"), UpdatedBy::Relay);
        assert_eq!(by(r"C:\Program Files\WindowsApps\OpenAI.Codex_26.1218.5643.0_x64__2p2nqsd0c76g0\app\resources\codex.exe"), UpdatedBy::App);
        assert_eq!(by(r"C:\tools\codex.exe"), UpdatedBy::You);
    }

    #[test]
    fn release_version_from_the_tag() {
        assert_eq!(release_version(&json!({ "tag_name": "rust-v0.180.0" })).as_deref(), Some("0.180.0"));
        assert_eq!(release_version(&json!({ "tag_name": "other" })), None);
    }

    #[test]
    fn modes_map_to_codex_policies() {
        assert_eq!(policy(Mode::Supervised), ("untrusted", "workspace-write", "user"));
        assert_eq!(policy(Mode::Auto).2, "auto_review");
        assert_eq!(policy(Mode::FullAccess), ("never", "danger-full-access", "user"));
    }

    #[test]
    fn scratch_folders_are_recognised() {
        let home = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).unwrap();
        assert!(scratch_folder(&format!(r"{home}\Documents\Codex\2026-12-03\referenced-chatgpt-conversation")));
        assert!(!scratch_folder(&format!(r"{home}\Documents\GitHub\relay")));
        assert!(!scratch_folder(&format!(r"{home}\Documents\CodexStuff")));
    }

    #[test]
    fn account_and_limits_from_the_protocol() {
        let r = json!({ "account": { "type": "chatgpt", "email": "me@example.com", "planType": "plus" }, "requiresOpenaiAuth": true });
        assert_eq!(account_of(&r), (true, Some("me@example.com".into()), Some("Plus".into())));
        assert_eq!(account_of(&json!({ "account": null, "requiresOpenaiAuth": true })), (false, None, None));
        let r = json!({ "rateLimits": {
            "secondary": { "usedPercent": 12, "windowDurationMins": 10080, "resetsAt": 1797699975 },
            "primary": { "usedPercent": 40.5, "windowDurationMins": 300, "resetsAt": 1797161890 },
        } });
        let w = limits_of(&r);
        assert_eq!(w.iter().map(|w| (w.label.as_str(), w.used)).collect::<Vec<_>>(), [("5-hour limit", 40.5), ("Weekly limit", 12.0)]);
        assert_eq!(w[0].resets_at, Some(1797161890000));
    }

    #[test]
    fn temp_folders_are_recognised() {
        let tmp = std::env::temp_dir();
        assert!(temp_folder(&tmp.join(".tmpA9zmUI").display().to_string()));
        assert!(!temp_folder(&tmp.display().to_string()));
        let home = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).unwrap();
        assert!(!temp_folder(&format!(r"{home}\Documents\GitHub\relay")));
    }

    #[test]
    fn threads_and_models_from_the_protocol() {
        let t = thread_of(&json!({ "id": "t1", "cwd": r"\\?\C:\work\relay", "name": null, "preview": "Fix the sidebar\nmore", "updatedAt": 5, "model": "gpt-6.2-sol" })).unwrap();
        assert_eq!((t.cwd.as_str(), t.title.as_str(), t.updated_at), (r"C:\work\relay", "Fix the sidebar", 5000));
        let m = models_of(&json!({ "data": [
            { "id": "gpt-6.2-sol", "displayName": "GPT-6.2 Sol", "hidden": false, "isDefault": true, "defaultReasoningEffort": "low",
              "supportedReasoningEfforts": [{ "reasoningEffort": "low" }, { "reasoningEffort": "ultra" }] },
            { "id": "secret", "displayName": "x", "hidden": true, "supportedReasoningEfforts": [] }
        ] }));
        assert_eq!(m.len(), 1);
        assert_eq!((m[0].efforts.clone(), m[0].is_default), (vec!["low".to_string(), "ultra".to_string()], true));
    }

    /// Codex's items read as Relay's: commands without their shell wrapper, file changes as edits
    /// with their hunks, replies as text, and each finished turn closed.
    #[test]
    fn history_reads_as_relay_items() {
        let thread = json!({ "turns": [{
            "id": "turn1", "status": "completed", "startedAt": 10, "completedAt": 20, "durationMs": 9000, "error": null,
            "items": [
                { "type": "userMessage", "id": "u1", "content": [{ "type": "text", "text": "fix it\n" }], "startedAtMs": 10000 },
                { "type": "reasoning", "id": "r1", "summary": [], "content": [] },
                { "type": "agentMessage", "id": "m1", "text": "Looking.", "phase": "commentary" },
                { "type": "commandExecution", "id": "c1", "command": "\"pwsh.exe\" -Command \"rg x\"", "status": "completed",
                  "commandActions": [{ "type": "unknown", "command": "rg x" }], "aggregatedOutput": "a.rs:1", "exitCode": 1 },
                { "type": "fileChange", "id": "f1", "status": "completed", "changes": [
                    { "path": r"C:\w\a.rs", "kind": { "type": "update", "move_path": null }, "diff": "@@ -1,2 +1,2 @@\n-old\n+new\n same\n" },
                    { "path": r"C:\w\b.rs", "kind": { "type": "add" }, "diff": "one\ntwo\n" } ] },
                { "type": "mcpToolCall", "id": "t1", "server": "cua", "tool": "js", "status": "failed", "arguments": { "code": "x" },
                  "result": null, "error": { "message": "timed out" } },
                { "type": "agentMessage", "id": "m2", "text": "Done.", "phase": "final_answer" }
            ] }, { "id": "turn2", "status": "inProgress", "startedAt": 30, "items": [] }] });
        let items = read_thread(&thread, "s");
        let kinds: Vec<String> = items.iter().map(|i| match &i.body {
            ItemBody::User { text, .. } => format!("user:{text}"),
            ItemBody::Text { text, .. } => format!("text:{text}"),
            ItemBody::Tool { name, input, is_error, patch, output, .. } => format!(
                "{name}:{}:{}:{}:{}", input["command"].as_str().or(input["file_path"].as_str()).unwrap_or(""), is_error,
                patch.as_ref().map_or(0, |p| p[0]["lines"].as_array().unwrap().len()), output.clone().unwrap_or_default()),
            ItemBody::TurnEnd { outcome, duration_ms, .. } => format!("end:{outcome:?}:{duration_ms}"),
            other => format!("{other:?}"),
        }).collect();
        assert_eq!(kinds, [
            "user:fix it", "text:Looking.", "Bash:rg x:true:0:a.rs:1", r"Edit:C:\w\a.rs:false:3:", r"Write:C:\w\b.rs:false:2:",
            "mcp__cua__js::true:0:timed out", "text:Done.", "end:Completed:9000",
        ]);
        assert_eq!(items[4].id, "f1#1");
        assert_eq!(items.last().unwrap().created_at, 20_000);
    }

    /// Starting: handshake, then the thread, then the turn you sent while it started.
    #[test]
    fn a_new_thread_starts_then_sends_your_turn() {
        let mut a = Adapter::new("s", None, r"C:\w", Mode::Auto, Some("gpt-6.2-sol".into()), Some("high".into()));
        let init: Value = serde_json::from_str(&a.start()).unwrap();
        assert_eq!(init["method"], "initialize");
        assert!(a.turn("hello", &[]).is_empty(), "held until the thread is ready");
        let out = actions(&mut a, &[json!({ "id": init["id"], "result": {} })]);
        let lines: Vec<Value> = out.iter().filter_map(|x| match x { Action::Reply(l) => serde_json::from_str(l).ok(), _ => None }).collect();
        assert_eq!(lines[0]["method"], "initialized");
        assert_eq!((lines[1]["method"].as_str(), lines[1]["params"]["approvalsReviewer"].as_str()), (Some("thread/start"), Some("auto_review")));
        let out = actions(&mut a, &[json!({ "id": lines[1]["id"], "result": { "thread": { "id": "th1" }, "model": "gpt-6.2-sol" } })]);
        assert!(matches!(&out[0], Action::Started { thread: Some(t), .. } if t == "th1"));
        let turn: Value = match &out[1] { Action::Reply(l) => serde_json::from_str(l).unwrap(), other => panic!("{other:?}") };
        assert_eq!((turn["method"].as_str(), turn["params"]["threadId"].as_str(), turn["params"]["effort"].as_str()), (Some("turn/start"), Some("th1"), Some("high")));
        assert_eq!(turn["params"]["input"][0]["text"], "hello");
        // Later turns go at once.
        assert_eq!(a.turn("again", &["data:image/png;base64,AA".into()]).len(), 1);
    }

    /// Started while you type, it shakes hands but opens no thread until there's a message, whichever
    /// of the two comes first.
    #[test]
    fn held_opens_with_the_first_message() {
        let replies = |out: &[Action]| -> Vec<String> {
            out.iter().filter_map(|x| match x { Action::Reply(l) => serde_json::from_str::<Value>(l).ok()?["method"].as_str().map(String::from), _ => None }).collect()
        };
        for typed_first in [true, false] {
            let mut a = Adapter::new("s", Some("th1".into()), r"C:\w", Mode::Auto, None, None);
            a.hold();
            let init: Value = serde_json::from_str(&a.start()).unwrap();
            let greeting = json!({ "id": init["id"], "result": {} });
            if typed_first {
                assert_eq!(replies(&actions(&mut a, &[greeting])), ["initialized"]);
                let open: Value = serde_json::from_str(&a.turn("hello", &[])[0]).unwrap();
                assert_eq!((open["method"].as_str(), open["params"]["threadId"].as_str()), (Some("thread/resume"), Some("th1")));
            } else {
                assert!(a.turn("hello", &[]).is_empty());
                assert_eq!(replies(&actions(&mut a, &[greeting])), ["initialized", "thread/resume"]);
            }
            assert_eq!(a.queued.len(), 1, "the message waits for the thread");
        }
    }

    /// A reply streams, a command asks first and is answered, and the turn ends.
    #[test]
    fn a_turn_streams_asks_and_ends() {
        let mut a = Adapter::new("s", Some("th1".into()), r"C:\w", Mode::Supervised, None, None);
        a.ready = true;
        let out = actions(&mut a, &[
            json!({ "method": "turn/started", "params": { "turn": { "id": "tu1" } } }),
            json!({ "method": "item/started", "params": { "item": { "type": "agentMessage", "id": "m1", "text": "" } } }),
            json!({ "method": "item/agentMessage/delta", "params": { "itemId": "m1", "delta": "Hi" } }),
            json!({ "method": "item/started", "params": { "item": { "type": "commandExecution", "id": "c1", "command": "npm test", "status": "inProgress", "commandActions": [] } } }),
            json!({ "id": 7, "method": "item/commandExecution/requestApproval", "params": { "itemId": "c1", "command": "npm test", "reason": "Run tests" } }),
        ]);
        assert!(out.iter().any(|x| matches!(x, Action::Delta { item_id, text } if item_id == "m1" && text == "Hi")));
        assert!(out.iter().any(|x| matches!(x, Action::Waiting { request_id, tool_use_id } if request_id == "7" && tool_use_id == "c1")));
        assert_eq!(a.pending_count(), 1);
        assert_eq!(a.request_input("7").unwrap().0, "Bash");
        let (line, item) = a.answer("7", true, None, None).unwrap();
        let reply: Value = serde_json::from_str(&line).unwrap();
        assert_eq!((reply["id"].clone(), reply["result"]["decision"].as_str()), (json!(7), Some("accept")));
        assert!(matches!(item.unwrap().body, ItemBody::Tool { approval: Some(Approval { state: ApprovalState::Allowed, .. }), .. }));
        // Stop: the interrupted turn ends as stopped.
        let stop: Value = serde_json::from_str(&a.interrupt().unwrap()).unwrap();
        assert_eq!((stop["method"].as_str(), stop["params"]["turnId"].as_str()), (Some("turn/interrupt"), Some("tu1")));
        let out = actions(&mut a, &[json!({ "method": "turn/completed", "params": { "turn": { "id": "tu1", "status": "interrupted", "durationMs": 5 } } })]);
        assert!(matches!(out.last(), Some(Action::TurnEnded { outcome: Outcome::Stopped })));
    }

    /// Codex's questions use the question dock; the answers go back by question id.
    #[test]
    fn questions_are_answered_by_id() {
        let mut a = Adapter::new("s", Some("th1".into()), r"C:\w", Mode::Supervised, None, None);
        let out = actions(&mut a, &[json!({ "id": "q9", "method": "item/tool/requestUserInput", "params": { "itemId": "i1", "isBlocking": true,
            "questions": [{ "id": "color", "header": "Colour", "question": "Which colour?", "isOther": false, "isSecret": false,
                "options": [{ "label": "Red", "description": "" }, { "label": "Blue", "description": "" }] }] } })]);
        assert!(out.iter().any(|x| matches!(x, Action::Waiting { tool_use_id, .. } if tool_use_id == "ask:q9")));
        assert_eq!(a.request_input("q9").unwrap().0, "AskUserQuestion");
        let answers = BTreeMap::from([("Which colour?".to_string(), "Blue".to_string())]);
        let (line, _) = a.answer("q9", true, Some(answers), None).unwrap();
        let reply: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(reply["result"]["answers"]["color"]["answers"][0], "Blue");
        // Anything else is refused rather than left hanging.
        let out = actions(&mut a, &[json!({ "id": 3, "method": "mcpServer/elicitation/request", "params": {} })]);
        assert!(matches!(&out[..], [Action::Reply(l)] if l.contains("\"error\"")));
    }

    /// The real thing, on this PC: list threads, read one, list models. Starts no turns.
    #[test]
    #[ignore]
    fn live_reader() {
        let exe = find_cli().expect("Codex installed");
        let mut r = Reader::start(&exe).unwrap();
        let threads = r.threads().unwrap();
        println!("{} threads", threads.len());
        for t in threads.iter().take(5) {
            println!("{t:?} scratch={}", scratch_folder(&t.cwd));
        }
        if let Some(t) = threads.first() {
            let items = read_thread(&r.read(&t.id).unwrap(), &t.id);
            println!("{} items in {}", items.len(), t.title);
        }
        println!("{:?}", r.models().unwrap().iter().map(|m| &m.id).collect::<Vec<_>>());
    }
}
