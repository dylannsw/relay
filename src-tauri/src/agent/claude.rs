//! Everything specific to Claude Code: finding the CLI, the arguments it runs with, and turning
//! its stream-json output into Relay's items. When the CLI's format changes, this is the file
//! that changes. The message shapes follow the Claude Agent SDK's `sdk.d.ts`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use super::git::FileChange;
use super::types::{plan_name, Approval, ApprovalState, ContextPart, ContextUsage, FileEdit, Item, ItemBody, Mode, Outcome, UsageWindow};

// ---------------------------------------------------------------------------------------------
// Finding the CLI

/// Where `claude` is installed. Rust can't start `.cmd` shims on Windows, and npm and WinGet only
/// put a shim on PATH, so a shim is followed to the real `claude.exe` beside it. The native
/// installer's `~/.local/bin` is checked too: GUI apps don't always get the PATH a terminal has.
/// (Lookup rules from T3 Code's `ClaudeExecutable.ts`.)
pub fn find_cli() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("RELAY_CLAUDE") {
        let p = PathBuf::from(p);
        return p.is_file().then_some(p);
    }
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    if let Some(home) = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }) {
        dirs.push(PathBuf::from(home).join(".local").join("bin"));
    }
    if !cfg!(windows) {
        return dirs.iter().map(|d| d.join("claude")).find(|p| p.is_file());
    }
    for d in &dirs {
        let exe = d.join("claude.exe");
        if exe.is_file() {
            return Some(exe);
        }
        let shim = d.join("claude.cmd");
        if shim.is_file() {
            if let Some(real) = behind_shim(d) {
                return Some(real);
            }
        }
    }
    None
}

/// The executable a `claude.cmd` shim in `dir` forwards to.
fn behind_shim(dir: &Path) -> Option<PathBuf> {
    [
        // npm: new packages ship bin/claude.exe.
        dir.join("node_modules").join("@anthropic-ai").join("claude-code").join("bin").join("claude.exe"),
        // WinGet: Links\claude.cmd forwards into ..\Packages.
        dir.join("..")
            .join("Packages")
            .join("Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe")
            .join("claude.exe"),
    ]
    .into_iter()
    .find(|p| p.is_file())
}

// ---------------------------------------------------------------------------------------------
// Running it

/// The CLI's name for a mode. Plan mode wins while it's on.
pub fn permission_mode(mode: Mode, plan: bool) -> &'static str {
    if plan {
        return "plan";
    }
    match mode {
        Mode::Supervised => "default",
        Mode::Auto => "auto",
        Mode::AcceptEdits => "acceptEdits",
        Mode::FullAccess => "bypassPermissions",
    }
}

/// Added to Claude's instructions in every session Relay runs, as the Claude app adds its own: keep
/// a task list for most jobs, so the Code page's task box shows as often as the app's does (plain
/// Claude Code only makes one for bigger multi-step work); and draw mockups and diagrams in the
/// fences Relay previews (markdown.tsx, preview-block.tsx) rather than as ASCII art.
const APPENDED_PROMPT: &str = "The user follows your progress through your task list, shown above your live status line. \
For every request that edits files or runs more than one command, first make a task list with your task tools \
(TaskCreate, or TodoWrite if that's what you have): the whole plan in order, short imperative steps of a few words. \
Mark a step in_progress as you start it and completed as soon as it's done, keeping exactly one in progress. \
If the plan changes, update the list. Skip the list for a question, a quick read-and-explain, or a single command.\n\n\
The user's app shows some code fences in your replies as live previews. For a mockup, wireframe or UI sketch, reply \
with one self-contained ```html block: a whole page with inline CSS (and inline JS only if it needs interaction), \
no outside files, fonts or CDNs. For a flowchart, sequence, state or entity diagram, use a ```mermaid block. For an \
icon or simple illustration, use an ```svg block. Don't draw these as ASCII art, and don't also write them to a file \
unless asked.";

/// Arguments for one session's process. A new session gets its id with `--session-id`, so Relay's
/// id and Claude's are the same; a started one is resumed. `model` and `effort` are the ones picked
/// under the composer; without one, Claude Code uses its own default.
pub fn args(session_id: &str, started: bool, mode: Mode, plan: bool, model: Option<&str>, effort: Option<&str>) -> Vec<String> {
    let mut a: Vec<String> = [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        // Approvals come to Relay over stdio. Without --permission-prompt-tool=stdio anything that
        // would ask is denied silently.
        "--permission-prompts",
        "host",
        "--permission-prompt-tool=stdio",
        // Lets Full access be switched on mid-session.
        "--allow-dangerously-skip-permissions",
        "--permission-mode",
        permission_mode(mode, plan),
    ]
    .map(String::from)
    .to_vec();
    a.push("--append-system-prompt".into());
    a.push(APPENDED_PROMPT.into());
    a.push(if started { "--resume" } else { "--session-id" }.into());
    a.push(session_id.into());
    for (flag, value) in [("--model", model), ("--effort", effort)] {
        if let Some(v) = value.filter(|v| !v.is_empty()) {
            a.push(flag.into());
            a.push(v.into());
        }
    }
    a
}

/// A line to send on stdin.
pub fn line(v: Value) -> String {
    let mut s = v.to_string();
    s.push('\n');
    s
}

/// A message with pictures (data URLs) attached: image blocks first, then the text. Anything that
/// isn't a base64 data URL is skipped. `uuid` becomes its id in the saved conversation, so it can
/// be rewound to later; Relay shows it as `t:{uuid}`, as `read_transcript` does.
pub fn user_message_with(text: &str, images: &[String], uuid: &str) -> String {
    let blocks: Vec<Value> = images
        .iter()
        .filter_map(|u| {
            let (head, data) = u.strip_prefix("data:")?.split_once(";base64,")?;
            Some(json!({ "type": "image", "source": { "type": "base64", "media_type": head, "data": data } }))
        })
        .collect();
    let content = if blocks.is_empty() {
        json!(text)
    } else {
        let mut all = blocks;
        if !text.is_empty() {
            all.push(json!({ "type": "text", "text": text }));
        }
        json!(all)
    };
    line(json!({
        "type": "user",
        "uuid": uuid,
        "message": { "role": "user", "content": content },
        "parent_tool_use_id": null
    }))
}

pub fn control_request(id: &str, request: Value) -> String {
    line(json!({ "type": "control_request", "request_id": id, "request": request }))
}

pub fn initialize(id: &str) -> String {
    // promptSuggestions: after each turn Claude predicts your next message (`prompt_suggestion`),
    // as Claude Code's own box shows it. Off on the first turn and in plan mode, by Claude's rules.
    control_request(id, json!({ "subtype": "initialize", "promptSuggestions": true }))
}

/// The models in Claude Code's answer to `initialize`, its default first. It lists aliases ("opus",
/// "default"); saved conversations name the model itself, so that's the id, and each is kept once.
/// The label is left as the id: the UI names Claude models from theirs.
pub fn models_of(answer: &Value) -> Vec<super::codex::Model> {
    let mut out: Vec<super::codex::Model> = Vec::new();
    for m in answer["models"].as_array().into_iter().flatten() {
        let Some(id) = m["resolvedModel"].as_str() else { continue };
        if out.iter().any(|x| x.id == id) {
            continue;
        }
        out.push(super::codex::Model {
            id: id.into(),
            label: id.into(),
            efforts: m["supportedEffortLevels"].as_array().map(|a| a.iter().filter_map(|e| e.as_str().map(String::from)).collect()).unwrap_or_default(),
            default_effort: None,
            is_default: m["value"] == "default",
        });
    }
    out
}

pub fn interrupt(id: &str) -> String {
    control_request(id, json!({ "subtype": "interrupt" }))
}

pub fn set_mode(id: &str, mode: Mode, plan: bool) -> String {
    control_request(id, json!({ "subtype": "set_permission_mode", "mode": permission_mode(mode, plan) }))
}

/// The answer to a `can_use_tool` request. `input` is the tool's input, with your answers added
/// for AskUserQuestion.
pub fn permission_reply(request_id: &str, allow: bool, input: &Value, message: Option<&str>) -> String {
    let decision = if allow {
        json!({ "behavior": "allow", "updatedInput": input })
    } else {
        json!({ "behavior": "deny", "message": message.unwrap_or("The user declined this in Relay.") })
    };
    line(json!({
        "type": "control_response",
        "response": { "subtype": "success", "request_id": request_id, "response": decision }
    }))
}

/// AskUserQuestion's input with your answers, as the CLI reads them back.
pub fn with_answers(input: &Value, answers: &BTreeMap<String, String>) -> Value {
    let mut v = input.clone();
    if let Some(o) = v.as_object_mut() {
        o.insert("answers".into(), json!(answers));
    }
    v
}

fn unsupported(request_id: &str, subtype: &str) -> String {
    line(json!({
        "type": "control_response",
        "response": {
            "subtype": "error",
            "request_id": request_id,
            "error": format!("Relay doesn't support {subtype} yet.")
        }
    }))
}

// ---------------------------------------------------------------------------------------------
// Reading it

/// What the session manager should do with one line of Claude's output.
#[derive(Debug)]
#[allow(dead_code)] // the ids and outcome are read by the tests; the manager only needs the kind
pub enum Action {
    /// Store this item (new or changed) and show it.
    Upsert(Item),
    /// More text for a streaming text item. Shown, not stored: the item is stored when it ends.
    Delta { item_id: String, text: String },
    /// The CLI started (or resumed) the session. `thread`: Codex's id for a thread it just started.
    Started { model: Option<String>, thread: Option<String> },
    /// Claude wants an answer: an approval, a question or a plan.
    Waiting { request_id: String, tool_use_id: String },
    /// A request Claude no longer needs answered.
    Cancelled { request_id: String },
    TurnEnded { outcome: Outcome },
    /// A guess at your next message, for the empty box. Shown, not stored.
    Suggestion(String),
    /// Write this to Claude's stdin.
    Reply(String),
    /// How full the context window is now.
    Context(ContextUsage),
    /// Tokens in the context as of the reply just in, mid-turn: everything it was sent, and wrote.
    LiveTokens(u64),
}

/// One session's reading state. A fresh one per process: everything here lives within a turn.
pub struct Adapter {
    session_id: String,
    /// The API message the current stream events belong to.
    message_id: String,
    /// Streaming text items by "message:index".
    streaming: HashMap<String, Item>,
    /// Messages whose text arrived as stream events, so the full message doesn't repeat it.
    streamed: HashSet<String>,
    /// Tool items of this process, so results and approvals update them.
    tools: HashMap<String, Item>,
    /// Pending approval request id to tool_use_id.
    pending: HashMap<String, String>,
    /// Set by `interrupted()`: the next aborted turn is a stop, not an error.
    stopping: bool,
}

pub fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// The usage limits in a `rate_limit_event`, which Claude Code sends with each reply: the 5-hour
/// and weekly windows, and a model's own weekly one (`seven_day_opus`) when the plan has it.
pub fn usage_of(v: &Value) -> Option<Vec<UsageWindow>> {
    let windows = v["rate_limit_info"]["unifiedWindows"].as_object()?;
    let mut out: Vec<UsageWindow> = windows
        .iter()
        .filter_map(|(k, w)| {
            let (minutes, rest) = match (k.strip_prefix("five_hour"), k.strip_prefix("seven_day")) {
                (Some(r), _) => (300, r),
                (_, Some(r)) => (10080, r),
                _ => return None,
            };
            let model = rest.strip_prefix('_').map(plan_name);
            // `utilization` is a fraction of the limit.
            Some(UsageWindow::new(minutes, model.as_deref(), w["utilization"].as_f64()? * 100.0, w["resetsAt"].as_i64()))
        })
        .collect();
    out.sort_by(|a, b| a.minutes.cmp(&b.minutes).then(a.label.cmp(&b.label)));
    (!out.is_empty()).then_some(out)
}

/// The usage limits in the answer to a `get_usage` control request, which reads them from the
/// account right now (what /usage shows). `utilization` here is already 0–100.
pub fn usage_report_of(r: &Value) -> Option<Vec<UsageWindow>> {
    let limits = r["rate_limits"].as_object()?;
    let window = |minutes, model: Option<String>, w: &Value| {
        let used = w["utilization_precise"].as_f64().or(w["utilization"].as_f64())?;
        let resets = w["resets_at"].as_str().and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok()).map(|d| d.timestamp());
        Some(UsageWindow::new(minutes, model.as_deref(), used, resets))
    };
    let mut out: Vec<UsageWindow> = limits
        .iter()
        .filter_map(|(k, w)| match k.as_str() {
            "five_hour" => window(300, None, w),
            "seven_day" => window(10080, None, w),
            "seven_day_opus" | "seven_day_sonnet" => window(10080, Some(plan_name(&k["seven_day_".len()..])), w),
            _ => None,
        })
        .collect();
    for w in limits.get("model_scoped").and_then(|m| m.as_array()).into_iter().flatten() {
        out.extend(window(10080, w["display_name"].as_str().map(String::from), w));
    }
    out.sort_by(|a, b| a.minutes.cmp(&b.minutes).then(a.label.cmp(&b.label)));
    (!out.is_empty()).then_some(out)
}

/// `claude auth status`'s answer: (signed in, email, plan).
pub fn auth_of(v: &Value) -> (bool, Option<String>, Option<String>) {
    if !v["loggedIn"].as_bool().unwrap_or(false) {
        return (false, None, None);
    }
    let plan = match v["subscriptionType"].as_str() {
        Some(p) => Some(plan_name(p)),
        None if v["authMethod"].as_str().is_some_and(|m| m.contains("key")) => Some("API key".into()),
        None => None,
    };
    (true, v["email"].as_str().map(String::from), plan)
}

impl Adapter {
    pub fn new(session_id: &str) -> Self {
        Self {
            session_id: session_id.into(),
            message_id: String::new(),
            streaming: HashMap::new(),
            streamed: HashSet::new(),
            tools: HashMap::new(),
            pending: HashMap::new(),
            stopping: false,
        }
    }

    /// You pressed Stop.
    pub fn interrupted(&mut self) {
        self.stopping = true;
    }

    /// The input of the tool a pending request is about, for answering it.
    pub fn request_input(&self, request_id: &str) -> Option<(String, Value)> {
        let tool_id = self.pending.get(request_id)?;
        match &self.tools.get(tool_id)?.body {
            ItemBody::Tool { name, input, .. } => Some((name.clone(), input.clone())),
            _ => None,
        }
    }

    /// You answered a request: record it on the tool card.
    pub fn answered(&mut self, request_id: &str, allow: bool, answers: Option<BTreeMap<String, String>>, message: Option<String>) -> Option<Item> {
        let tool_id = self.pending.remove(request_id)?;
        self.set_approval(&tool_id, |a| {
            a.state = if allow { ApprovalState::Allowed } else { ApprovalState::Denied };
            a.answers = answers;
            a.message = message;
        })
    }

    /// The process ended or the turn finished: nothing pending can be answered any more.
    pub fn cancel_pending(&mut self) -> Vec<Item> {
        let ids: Vec<String> = self.pending.drain().map(|(_, tool)| tool).collect();
        ids.iter()
            .filter_map(|t| self.set_approval(t, |a| a.state = ApprovalState::Cancelled))
            .collect()
    }

    pub fn has_pending(&self) -> bool {
        !self.pending.is_empty()
    }

    pub fn pending_count(&self) -> usize {
        self.pending.len()
    }

    fn item(&self, id: String, body: ItemBody) -> Item {
        Item { id, session_id: self.session_id.clone(), seq: 0, created_at: now(), body }
    }

    fn set_approval(&mut self, tool_id: &str, f: impl FnOnce(&mut Approval)) -> Option<Item> {
        let item = self.tools.get_mut(tool_id)?;
        if let ItemBody::Tool { approval: Some(a), .. } = &mut item.body {
            f(a);
            return Some(item.clone());
        }
        None
    }

    /// The tool item for `id`, made from `name` and `input` if this is the first we hear of it.
    fn tool(&mut self, id: &str, name: &str, input: &Value) -> &mut Item {
        if !self.tools.contains_key(id) {
            let item = self.item(
                id.into(),
                ItemBody::Tool {
                    name: name.into(),
                    input: input.clone(),
                    summary: summarize(name, input),
                    output: None,
                    is_error: false,
                    approval: None,
                    patch: None,
                    images: None,
                    files: None,
                },
            );
            self.tools.insert(id.into(), item);
        }
        self.tools.get_mut(id).unwrap()
    }

    pub fn handle(&mut self, v: &Value) -> Vec<Action> {
        let ty = v["type"].as_str().unwrap_or("");
        let sub = v["subtype"].as_str().unwrap_or("");
        // Subagents' own text and tool calls stay out of the conversation for now (phase 2 shows
        // them inside the Agent card). Their approvals still come through as control requests.
        let nested = !v["parent_tool_use_id"].is_null() && v.get("parent_tool_use_id").is_some();
        match ty {
            "system" if sub == "init" => vec![Action::Started { model: v["model"].as_str().map(String::from), thread: None }],
            "system" if sub == "permission_denied" => self.denied(v),
            "stream_event" if !nested => self.stream(&v["event"]),
            "assistant" if !nested => self.assistant(v),
            "user" if !nested => self.tool_results(v),
            "control_request" => self.control_request(v),
            "control_cancel_request" => {
                let id = v["request_id"].as_str().unwrap_or("").to_string();
                match self.pending.remove(&id) {
                    Some(tool) => {
                        let mut out = vec![Action::Cancelled { request_id: id }];
                        if let Some(item) = self.set_approval(&tool, |a| a.state = ApprovalState::Cancelled) {
                            out.push(Action::Upsert(item));
                        }
                        out
                    }
                    None => vec![],
                }
            }
            "result" => self.result(v),
            "control_response" if v["response"]["request_id"] == CONTEXT_REQUEST => {
                context_of(&v["response"]["response"]).map(Action::Context).into_iter().collect()
            }
            "prompt_suggestion" => match v["suggestion"].as_str().map(str::trim) {
                Some(s) if !s.is_empty() => vec![Action::Suggestion(s.into())],
                _ => vec![],
            },
            _ => vec![],
        }
    }

    fn stream(&mut self, ev: &Value) -> Vec<Action> {
        let index = ev["index"].as_i64().unwrap_or(0);
        let key = format!("{}:{index}", self.message_id);
        match ev["type"].as_str().unwrap_or("") {
            "message_start" => {
                self.message_id = ev["message"]["id"].as_str().unwrap_or("").to_string();
                vec![]
            }
            "content_block_start" if ev["content_block"]["type"] == "text" => {
                self.streamed.insert(self.message_id.clone());
                let item = self.item(key.clone(), ItemBody::Text { text: String::new(), streaming: true });
                self.streaming.insert(key, item.clone());
                vec![Action::Upsert(item)]
            }
            "content_block_delta" if ev["delta"]["type"] == "text_delta" => {
                let text = ev["delta"]["text"].as_str().unwrap_or("").to_string();
                match self.streaming.get_mut(&key) {
                    Some(Item { body: ItemBody::Text { text: all, .. }, .. }) => {
                        all.push_str(&text);
                        vec![Action::Delta { item_id: key, text }]
                    }
                    _ => vec![],
                }
            }
            "content_block_stop" => match self.streaming.remove(&key) {
                Some(mut item) => {
                    if let ItemBody::Text { streaming, .. } = &mut item.body {
                        *streaming = false;
                    }
                    vec![Action::Upsert(item)]
                }
                None => vec![],
            },
            _ => vec![],
        }
    }

    fn assistant(&mut self, v: &Value) -> Vec<Action> {
        let msg = &v["message"];
        let msg_id = msg["id"].as_str().unwrap_or("").to_string();
        let mut out = vec![];
        for (i, block) in msg["content"].as_array().into_iter().flatten().enumerate() {
            match block["type"].as_str().unwrap_or("") {
                // Text normally streamed already; this is the fallback when it didn't.
                "text" if !self.streamed.contains(&msg_id) => {
                    let text = block["text"].as_str().unwrap_or("").to_string();
                    if !text.trim().is_empty() {
                        out.push(Action::Upsert(
                            self.item(format!("{msg_id}:full{i}"), ItemBody::Text { text, streaming: false }),
                        ));
                    }
                }
                // Each block comes in a message of its own with the same message id, so its id is the
                // line's.
                "thinking" => {
                    if let Some(body) = thought(block) {
                        out.push(Action::Upsert(self.item(format!("{}:thinking{i}", v["uuid"].as_str().unwrap_or(&msg_id)), body)));
                    }
                }
                "tool_use" => {
                    let id = block["id"].as_str().unwrap_or("").to_string();
                    let name = block["name"].as_str().unwrap_or("");
                    let item = self.tool(&id, name, &block["input"]);
                    // The full input replaces whatever an approval request carried first.
                    if let ItemBody::Tool { input, summary, .. } = &mut item.body {
                        *input = block["input"].clone();
                        *summary = summarize(name, input);
                    }
                    out.push(Action::Upsert(item.clone()));
                }
                _ => {}
            }
        }
        if let Some(n) = live_tokens(&msg["usage"]) {
            out.push(Action::LiveTokens(n));
        }
        out
    }

    fn tool_results(&mut self, v: &Value) -> Vec<Action> {
        let mut out = vec![];
        let patch = patch_of(v, &v["message"]["content"]);
        let edited = shell_edits(v, &v["message"]["content"]);
        for block in v["message"]["content"].as_array().into_iter().flatten() {
            if block["type"] != "tool_result" {
                continue;
            }
            let id = block["tool_use_id"].as_str().unwrap_or("");
            let Some(item) = self.tools.get_mut(id) else { continue };
            if let ItemBody::Tool { output, is_error, patch: p, images, files, .. } = &mut item.body {
                *output = Some(clip(&result_text(&block["content"]), 20_000));
                *images = result_images(&block["content"]);
                *is_error = block["is_error"].as_bool().unwrap_or(false);
                if patch.is_some() {
                    *p = patch.clone();
                }
                if edited.is_some() {
                    *files = edited.clone();
                }
            }
            out.push(Action::Upsert(item.clone()));
        }
        out
    }

    /// Claude refused a tool on its own (its mode or your rules), without asking.
    fn denied(&mut self, v: &Value) -> Vec<Action> {
        let id = v["tool_use_id"].as_str().unwrap_or("");
        let name = v["tool_name"].as_str().unwrap_or("");
        let message = v["message"].as_str().map(String::from);
        let item = self.tool(id, name, &Value::Null);
        if let ItemBody::Tool { approval, .. } = &mut item.body {
            *approval = Some(Approval { request_id: String::new(), state: ApprovalState::Denied, answers: None, message });
        }
        vec![Action::Upsert(item.clone())]
    }

    fn control_request(&mut self, v: &Value) -> Vec<Action> {
        let request_id = v["request_id"].as_str().unwrap_or("").to_string();
        let req = &v["request"];
        let subtype = req["subtype"].as_str().unwrap_or("");
        if subtype != "can_use_tool" {
            // Anything else would leave Claude waiting for an answer that never comes.
            return vec![Action::Reply(unsupported(&request_id, subtype))];
        }
        let tool_id = req["tool_use_id"].as_str().unwrap_or(&request_id).to_string();
        let name = req["tool_name"].as_str().unwrap_or("");
        let item = self.tool(&tool_id, name, &req["input"]);
        if let ItemBody::Tool { approval, input, .. } = &mut item.body {
            // The request's input is what will run (ExitPlanMode's carries the plan).
            *input = req["input"].clone();
            *approval = Some(Approval { request_id: request_id.clone(), state: ApprovalState::Pending, answers: None, message: None });
        }
        let item = item.clone();
        self.pending.insert(request_id.clone(), tool_id.clone());
        vec![Action::Upsert(item), Action::Waiting { request_id, tool_use_id: tool_id }]
    }

    fn result(&mut self, v: &Value) -> Vec<Action> {
        let sub = v["subtype"].as_str().unwrap_or("");
        let reason = v["terminal_reason"].as_str().unwrap_or("");
        let outcome = if sub == "success" {
            Outcome::Completed
        } else if self.stopping || reason == "aborted_streaming" || reason.starts_with("abort") {
            Outcome::Stopped
        } else {
            Outcome::Error
        };
        self.stopping = false;
        let detail = match outcome {
            Outcome::Error => Some(error_detail(v)),
            _ => None,
        };
        let mut out: Vec<Action> = self.cancel_pending().into_iter().map(Action::Upsert).collect();
        // Text that never got its stop event is finished now.
        for (_, mut item) in self.streaming.drain() {
            if let ItemBody::Text { streaming, .. } = &mut item.body {
                *streaming = false;
            }
            out.push(Action::Upsert(item));
        }
        let id = format!("turn:{}", v["uuid"].as_str().map(String::from).unwrap_or_else(|| now().to_string()));
        out.push(Action::Upsert(self.item(
            id,
            ItemBody::TurnEnd {
                outcome,
                cost_usd: v["total_cost_usd"].as_f64().unwrap_or(0.0),
                duration_ms: v["duration_ms"].as_i64().unwrap_or(0),
                detail,
            },
        )));
        out.push(Action::TurnEnded { outcome });
        // How full the context is now that the turn's messages are in it (/context, as a summary).
        out.push(Action::Reply(context_request()));
        out
    }
}

/// The request id of `context_request`, to know its answer.
pub const CONTEXT_REQUEST: &str = "relay-context";

/// Asks Claude Code what fills its context window, as /context shows it. Nothing is sent to the
/// model, so nothing is billed.
pub fn context_request() -> String {
    control_request(CONTEXT_REQUEST, json!({ "subtype": "get_context_usage", "detail": "summary" }))
}

/// The answer to `context_request`: each category that's used, and the autocompact buffer. Deferred
/// tools aren't loaded and free space is what's left, so both are left out. None without a window.
pub fn context_of(r: &Value) -> Option<ContextUsage> {
    let total = r["maxTokens"].as_u64().filter(|t| *t > 0)?;
    let parts: Vec<ContextPart> = r["categories"]
        .as_array()?
        .iter()
        .filter_map(|c| {
            let kind = c["kind"].as_str().unwrap_or("used");
            let tokens = c["tokens"].as_u64()?;
            // Deferred tools aren't in the context, but the Claude app lists them under the rest.
            (matches!(kind, "used" | "buffer" | "deferred") && tokens > 0).then(|| ContextPart {
                id: c["id"].as_str().unwrap_or("").to_string(),
                label: c["name"].as_str().unwrap_or("").to_string(),
                tokens,
                buffer: kind == "buffer",
                deferred: kind == "deferred",
            })
        })
        .collect();
    let used = r["totalTokens"].as_u64().unwrap_or_else(|| parts.iter().filter(|p| !p.buffer && !p.deferred).map(|p| p.tokens).sum());
    let default_for = (r["autocompactSource"] == "model-default").then(|| r["model"].as_str().map(String::from)).flatten();
    Some(ContextUsage { used, total, parts, at: now(), default_for, live: None })
}

/// Tokens in the context as a reply's usage counts them: what it was sent (fresh, cache written and
/// cache read) and what it wrote. After an advisor call the totals count the context twice, so the
/// last real request's own counts are used. None for a reply without usage.
pub fn live_tokens(usage: &Value) -> Option<u64> {
    let sample = usage["iterations"].as_array().and_then(|i| i.iter().rev().find(|x| x["type"] == "message")).unwrap_or(usage);
    let n: u64 = ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens"]
        .iter()
        .filter_map(|k| sample[k].as_u64())
        .sum();
    (n > 0).then_some(n)
}

/// The window the Claude app gives a model when nothing is set: its "Auto". Anthropic serves it
/// per model, and Claude Code caches it in `~/.claude.json` (`tengu_glimmering_blanket`), but only
/// the app uses it, so Claude Code run by Relay reports the model's full window instead. Re-read
/// only when the file changes.
pub fn app_window(model: &str) -> Option<u64> {
    static CACHE: std::sync::Mutex<Option<(std::time::SystemTime, Value)>> = std::sync::Mutex::new(None);
    let path = match std::env::var_os("CLAUDE_CONFIG_DIR") {
        Some(dir) => PathBuf::from(dir).join(".claude.json"),
        None => PathBuf::from(std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })?).join(".claude.json"),
    };
    let modified = std::fs::metadata(&path).and_then(|m| m.modified()).ok()?;
    let mut cache = CACHE.lock().unwrap();
    if cache.as_ref().map(|c| c.0) != Some(modified) {
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&path).ok()?).ok()?;
        *cache = Some((modified, v["cachedGrowthBookFeatures"]["tengu_glimmering_blanket"]["windows"].clone()));
    }
    // "claude-opus-5-5[1m]" is listed as "claude-opus-5-5".
    let model = model.split('[').next().unwrap_or(model);
    cache.as_ref()?.1[model].as_u64().filter(|w| *w > 0)
}

/// The window to start Claude Code with, so a chat Relay runs compacts where the Claude app's do:
/// the app's for `model`. None when you've set one yourself (/autocompact, the app's menu, a
/// settings file or the env var), since a window given at launch would override yours.
pub fn launch_window(model: &str, project: &Path) -> Option<u64> {
    if std::env::var_os("CLAUDE_CODE_AUTO_COMPACT_WINDOW").is_some() {
        return None;
    }
    let config = match std::env::var_os("CLAUDE_CONFIG_DIR") {
        Some(dir) => PathBuf::from(dir),
        None => PathBuf::from(std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })?).join(".claude"),
    };
    let base = model.split('[').next().unwrap_or(model);
    let files = [config.join("settings.json"), project.join(".claude/settings.json"), project.join(".claude/settings.local.json")];
    let set = files.iter().filter_map(|f| serde_json::from_str::<Value>(&std::fs::read_to_string(f).ok()?).ok()).any(|v| {
        [&v["autoCompactWindow"], &v["modelSettings"][model]["autoCompactWindow"], &v["modelSettings"][base]["autoCompactWindow"]]
            .iter()
            .any(|w| !w.is_null())
    });
    if set {
        return None;
    }
    app_window(model)
}

fn error_detail(v: &Value) -> String {
    if let Some(errors) = v["errors"].as_array() {
        let text: Vec<&str> = errors.iter().filter_map(|e| e.as_str()).collect();
        if !text.is_empty() {
            return text.join("\n");
        }
    }
    v["result"].as_str().filter(|s| !s.is_empty()).map(String::from).unwrap_or_else(|| {
        format!("The turn ended with {}.", v["subtype"].as_str().unwrap_or("an error"))
    })
}

// ---------------------------------------------------------------------------------------------
// Conversations Claude Code saved (from the Claude app, the CLI, or Relay)

/// Where Claude Code keeps its conversations: `~/.claude/projects` (or under CLAUDE_CONFIG_DIR).
pub fn projects_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("CLAUDE_CONFIG_DIR") {
        return Some(PathBuf::from(dir).join("projects"));
    }
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })?;
    Some(PathBuf::from(home).join(".claude").join("projects"))
}

/// The folder name Claude Code uses for a project: every character other than a letter or digit
/// becomes "-" (`C:\Users\me\relay` is `C--Users-me-relay`).
pub fn project_slug(path: &str) -> String {
    path.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
}

/// The folders where the Claude desktop app keeps its list of Code sessions, one per account and
/// organisation: `claude-code-sessions/<account>/<org>/` under its data folder (`Claude-Data\<package>`
/// in LOCALAPPDATA for the Store build, `Claude` in APPDATA or Application Support otherwise).
pub fn desktop_session_dirs() -> Vec<PathBuf> {
    let mut dirs = vec![];
    for base in desktop_data_dirs() {
        let Ok(accounts) = std::fs::read_dir(base.join("claude-code-sessions")) else { continue };
        for account in accounts.flatten() {
            let Ok(orgs) = std::fs::read_dir(account.path()) else { continue };
            dirs.extend(orgs.flatten().map(|o| o.path()).filter(|p| p.is_dir()));
        }
    }
    dirs
}

/// The Claude desktop app's data folders: `Claude-Data\<package>` in LOCALAPPDATA for the Store
/// build, `Claude` in APPDATA or Application Support otherwise.
fn desktop_data_dirs() -> Vec<PathBuf> {
    let mut bases = vec![];
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        if let Ok(entries) = std::fs::read_dir(PathBuf::from(local).join("Claude-Data")) {
            bases.extend(entries.flatten().map(|e| e.path()));
        }
    }
    if let Some(roaming) = std::env::var_os("APPDATA") {
        bases.push(PathBuf::from(roaming).join("Claude"));
    }
    if let Some(home) = std::env::var_os("HOME").filter(|_| cfg!(target_os = "macos")) {
        bases.push(PathBuf::from(home).join("Library/Application Support/Claude"));
    }
    bases
}

/// Where the Claude app keeps "Allow bypass permissions mode" (its Settings, Claude Code), per
/// account, in its `claude_desktop_config.json`.
const BYPASS_OPT_IN: &str = "/preferences/bypassPermissionsOptInByAccount";

/// Whether the Claude app allows Bypass permissions: on for any account in any of its data folders.
pub fn bypass_allowed() -> bool {
    desktop_data_dirs().iter().any(|dir| {
        let Ok(text) = std::fs::read_to_string(dir.join("claude_desktop_config.json")) else { return false };
        let Ok(v) = serde_json::from_str::<Value>(&text) else { return false };
        v.pointer(BYPASS_OPT_IN).and_then(Value::as_object).is_some_and(|m| m.values().any(|x| x == true))
    })
}

/// Turns the Claude app's "Allow bypass permissions mode" on or off, as its own switch does: for
/// every account it already lists there and every account with Code sessions in that folder. The
/// rest of the file is kept as it was (same keys, same order, 2-space indent) and replaced in one
/// step. Returns how many config files it changed.
pub fn set_bypass_allowed(on: bool) -> std::io::Result<usize> {
    let mut changed = 0;
    for dir in desktop_data_dirs() {
        let path = dir.join("claude_desktop_config.json");
        let Ok(text) = std::fs::read_to_string(&path) else { continue };
        let Ok(mut v) = serde_json::from_str::<Value>(&text) else { continue };
        if set_bypass_in(&mut v, &dir, on) == 0 {
            continue;
        }
        let tmp = path.with_extension("json.relay-tmp");
        std::fs::write(&tmp, serde_json::to_string_pretty(&v)?)?;
        std::fs::rename(&tmp, &path)?;
        changed += 1;
    }
    Ok(changed)
}

/// Sets the opt-in in one config for its accounts (see `set_bypass_allowed`); how many it set.
fn set_bypass_in(v: &mut Value, dir: &Path, on: bool) -> usize {
    let mut accounts: Vec<String> =
        v.pointer(BYPASS_OPT_IN).and_then(Value::as_object).map(|m| m.keys().cloned().collect()).unwrap_or_default();
    if let Ok(entries) = std::fs::read_dir(dir.join("claude-code-sessions")) {
        for name in entries.flatten().filter_map(|e| e.file_name().into_string().ok()) {
            if !accounts.contains(&name) {
                accounts.push(name);
            }
        }
    }
    let Some(root) = v.as_object_mut() else { return 0 };
    let Some(prefs) = root.entry("preferences").or_insert_with(|| Value::Object(Default::default())).as_object_mut() else { return 0 };
    let Some(map) = prefs
        .entry("bypassPermissionsOptInByAccount")
        .or_insert_with(|| Value::Object(Default::default()))
        .as_object_mut()
    else {
        return 0;
    };
    for a in &accounts {
        map.insert(a.clone(), Value::Bool(on));
    }
    accounts.len()
}

/// A Code session as the Claude desktop app lists it.
#[derive(Debug, Clone)]
pub struct DesktopSession {
    /// Claude Code's id for it, which names its saved conversation.
    pub id: String,
    /// The folder it runs in.
    pub cwd: String,
    pub title: String,
    pub archived: bool,
    pub updated_at: i64,
}

/// Reads one of the desktop app's session files (`local_<id>.json`). None for anything else or a
/// file caught mid-write.
pub fn read_desktop_session(path: &Path) -> Option<DesktopSession> {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Record {
        cli_session_id: Option<String>,
        cwd: Option<String>,
        #[serde(default)]
        title: String,
        #[serde(default)]
        is_archived: bool,
        last_activity_at: Option<i64>,
        created_at: Option<i64>,
    }
    let name = path.file_name()?.to_str()?;
    if !name.starts_with("local_") || !name.ends_with(".json") {
        return None;
    }
    let file = std::fs::File::open(path).ok()?;
    let r: Record = serde_json::from_reader(std::io::BufReader::new(file)).ok()?;
    Some(DesktopSession {
        id: r.cli_session_id?,
        cwd: r.cwd?,
        title: r.title,
        archived: r.is_archived,
        updated_at: r.last_activity_at.or(r.created_at).unwrap_or(0),
    })
}

/// A saved conversation, as the session list needs it.
#[derive(Debug, Clone)]
pub struct TranscriptInfo {
    pub title: String,
    /// The title was given (a rename, or the Claude app's or Claude Code's own name for it), not
    /// just the first message cut short.
    pub named: bool,
    /// Which app wrote it, for its label ("Claude app" or "Claude Code").
    pub origin: String,
    /// The model and reasoning effort of the latest reply, whichever app asked for it.
    pub model: Option<String>,
    pub effort: Option<String>,
    /// Its last message isn't a finished reply: a turn is still going (or was cut off).
    pub mid_turn: bool,
    /// That message's id, and when it was sent (ms). Claude Code also writes to the file as it only
    /// resumes a conversation, so the file's own time isn't when something was last said.
    pub last: Option<String>,
    pub last_at: Option<i64>,
}

/// How the Claude app names a session: a short title for what your first message asks, written
/// once, before the first reply. Asked of Haiku in one quick run that saves nothing and loads no
/// settings, tools or MCP servers, in a scratch folder so no project's CLAUDE.md steers it. None if
/// it fails or gives nothing usable; the message's first line stays the title then.
pub async fn suggest_title(cli: &Path, message: &str) -> Option<String> {
    use tokio::io::AsyncWriteExt;
    const ASK: &str = "Write a short title for the coding session this message starts. Reply with the title only: \
        2 to 6 words, sentence case, no quotes, no colons, no punctuation at the end. Name the task, like \
        'Calendar sync recurring events fix' or 'Dark mode toggle'.";
    let mut cmd = tokio::process::Command::new(cli);
    cmd.args(["-p", "--model", "haiku", "--no-session-persistence", "--tools", "", "--strict-mcp-config", "--setting-sources", ""])
        .args(["--system-prompt", ASK])
        .current_dir(std::env::temp_dir())
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let mut child = cmd.spawn().ok()?;
    // A long first message is cut: its opening says what it's about.
    let text: String = message.chars().take(2000).collect();
    let mut stdin = child.stdin.take()?;
    stdin.write_all(text.as_bytes()).await.ok()?;
    drop(stdin);
    let out = tokio::time::timeout(std::time::Duration::from_secs(60), child.wait_with_output()).await.ok()?.ok()?;
    if !out.status.success() {
        return None;
    }
    clean_title(&String::from_utf8_lossy(&out.stdout))
}

/// What fills a saved conversation's context window, for one that isn't running: a short-lived
/// Claude Code resumes it in its folder (so the same CLAUDE.md, skills and MCP servers count) and
/// answers `context_request`. No message is sent and nothing is saved, so the file is left as it is
/// and nothing is billed. None if it doesn't answer.
pub async fn read_context(cli: &Path, cwd: &Path, session_id: &str, model: Option<&str>) -> Option<ContextUsage> {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let mut cmd = tokio::process::Command::new(cli);
    cmd.args(["-p", "--resume", session_id, "--no-session-persistence"])
        .args(["--input-format", "stream-json", "--output-format", "stream-json", "--verbose"])
        .current_dir(cwd)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    // The window is the model's, so it's asked with the one the conversation runs on.
    if let Some(m) = model {
        cmd.args(["--model", m]);
    }
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let mut child = cmd.spawn().ok()?;
    let mut stdin = child.stdin.take()?;
    // MCP servers connect a moment after start, and the connectors after that: asked straight away,
    // the answer has no MCP tools or instructions in it. So ask how the connections are going first,
    // and read the context once none is pending.
    const MCP_STATUS: &str = "relay-mcp-status";
    let status = || control_request(MCP_STATUS, json!({ "subtype": "mcp_status" }));
    stdin.write_all((initialize("init") + &status()).as_bytes()).await.ok()?;
    let mut lines = BufReader::new(child.stdout.take()?).lines();
    let mut waited = 0;
    let read = async {
        while let Ok(Some(line)) = lines.next_line().await {
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            if v["type"] != "control_response" {
                continue;
            }
            match v["response"]["request_id"].as_str() {
                Some(CONTEXT_REQUEST) => return context_of(&v["response"]["response"]),
                Some(MCP_STATUS) => {
                    let r = &v["response"]["response"];
                    let pending = r["connectorsPending"] == true || r["mcpServers"].as_array().is_some_and(|s| s.iter().any(|m| m["status"] == "pending"));
                    // A server that never answers doesn't hold the reading up for more than ~8 seconds.
                    waited += 1;
                    let next = if pending && waited < 16 {
                        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
                        status()
                    } else {
                        context_request()
                    };
                    stdin.write_all(next.as_bytes()).await.ok()?;
                }
                _ => {}
            }
        }
        None
    };
    let out = tokio::time::timeout(std::time::Duration::from_secs(45), read).await.ok().flatten();
    drop(stdin);
    let _ = child.kill().await;
    out
}

/// The model's reply as a title: its first line, without quotes or a closing full stop. None if
/// that leaves nothing, or more than a title's worth.
fn clean_title(reply: &str) -> Option<String> {
    let line = reply.lines().map(str::trim).find(|l| !l.is_empty())?;
    let t = line.trim_matches(|c: char| matches!(c, '"' | '\'' | '`' | '*' | '\u{201C}' | '\u{201D}')).trim_end_matches('.').trim();
    (!t.is_empty() && t.chars().count() <= 80).then(|| t.to_string())
}

/// Reads a saved conversation's title, origin, and the model and effort of its latest reply. None
/// for one with no messages. Only lines that can matter are parsed, so a 7 MB conversation takes
/// milliseconds.
pub fn scan_transcript(path: &Path) -> Option<TranscriptInfo> {
    use std::io::BufRead;
    let id = path.file_stem()?.to_str()?.to_string();
    uuid::Uuid::parse_str(&id).ok()?;
    let file = std::fs::File::open(path).ok()?;
    let (mut custom, mut ai, mut first, mut entry) = (None::<String>, None::<String>, None::<String>, None::<String>);
    // The latest reply's line, kept raw and parsed once at the end (a subagent's has isSidechain set).
    let mut last_reply: Option<String> = None;
    // The last message of the conversation itself, yours or Claude's, to tell whether a turn is still going.
    let mut last_msg: Option<String> = None;
    for line in std::io::BufReader::new(file).lines() {
        let Ok(line) = line else { break };
        if (line.contains("\"type\":\"assistant\"") || line.contains("\"type\":\"user\""))
            && !line.contains("\"isSidechain\":true")
            && !line.contains("\"isMeta\":true")
        {
            last_msg = Some(line.clone());
        }
        if line.contains("\"type\":\"assistant\"") && !line.contains("\"isSidechain\":true") {
            // A reply Claude Code made up itself (an interrupted turn) doesn't say what ran.
            if last_reply.is_none() || !line.contains("<synthetic>") {
                last_reply = Some(line);
            }
            continue;
        }
        let wanted = line.contains("\"custom-title\"")
            || line.contains("\"ai-title\"")
            || (first.is_none() && line.contains("\"type\":\"user\""));
        if !wanted {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
        match v["type"].as_str().unwrap_or("") {
            "custom-title" => custom = v["customTitle"].as_str().map(String::from).or(custom),
            "ai-title" => ai = v["aiTitle"].as_str().map(String::from).or(ai),
            "user" if first.is_none() && !v["isSidechain"].as_bool().unwrap_or(false) && !v["isMeta"].as_bool().unwrap_or(false) => {
                if let Some(text) = user_text(&v["message"]["content"]) {
                    first = Some(text);
                    entry = v["entrypoint"].as_str().map(String::from);
                }
            }
            _ => {}
        }
    }
    if last_reply.is_none() && first.is_none() {
        return None;
    }
    let reply = last_reply.and_then(|l| serde_json::from_str::<Value>(&l).ok());
    let text = |v: &Value| v.as_str().filter(|s| !s.is_empty() && !s.starts_with('<')).map(String::from);
    let model = reply.as_ref().and_then(|r| text(&r["message"]["model"]));
    let effort = reply.as_ref().and_then(|r| text(&r["effort"]));
    let named = custom.is_some() || ai.is_some();
    let title = custom.or(ai).or_else(|| first.map(|t| clip(t.lines().next().unwrap_or(""), 60))).unwrap_or_default();
    let origin = match entry.as_deref() {
        Some(e) if e.contains("desktop") => "Claude app",
        _ => "Claude Code",
    };
    let last_msg = last_msg.and_then(|l| serde_json::from_str::<Value>(&l).ok());
    Some(TranscriptInfo {
        title,
        named,
        origin: origin.into(),
        model,
        effort,
        mid_turn: last_msg.as_ref().is_some_and(mid_turn),
        last: last_msg.as_ref().and_then(|m| m["uuid"].as_str()).map(String::from),
        last_at: last_msg.as_ref().filter(|m| m["timestamp"].is_string()).map(timestamp),
    })
}

/// Whether a conversation whose last message is `m` is mid-turn. A turn ends with Claude's reply
/// marked `end_turn`, or with one Claude Code made up itself (`<synthetic>`: an error or a stop);
/// a tool call, a tool's result or your message means Claude is still at it. A stopped turn ends
/// with "[Request interrupted…]" from you, which isn't one.
fn mid_turn(m: &Value) -> bool {
    match m["type"].as_str() {
        Some("assistant") => m["message"]["stop_reason"].as_str() != Some("end_turn") && m["message"]["model"].as_str() != Some("<synthetic>"),
        Some("user") => !m["message"]["content"].to_string().contains("[Request interrupted"),
        _ => false,
    }
}

/// Blocks Claude Code and the Claude app add to what you sent, for Claude and not for you to read:
/// reminders (memory, linked sessions, hooks), context from the app, events it reports (a
/// background task finishing) and messages between its sessions. The Claude app hides them, so
/// Relay does.
const HIDDEN_BLOCKS: [&str; 9] = [
    "system-reminder",
    "artifact-view-context",
    "recent-project-folders",
    "side-sessions-event",
    "cross-session-message",
    "task-notification",
    "ci-monitor-event",
    "ide_opened_file",
    "ide_selection",
];

/// What you typed, without those blocks. Text you pasted arrives wrapped in `<pasted_content id="…">`
/// tags; the text inside is yours, so only the tags go.
fn without_reminders(text: &str) -> String {
    static RES: std::sync::OnceLock<Vec<regex::Regex>> = std::sync::OnceLock::new();
    static PASTED: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let res = RES.get_or_init(|| {
        HIDDEN_BLOCKS.iter().map(|t| regex::Regex::new(&format!(r"(?s)<{t}[^>]*>.*?</{t}>")).unwrap()).collect()
    });
    let mut out = text.to_string();
    for re in res {
        out = re.replace_all(&out, "").into_owned();
    }
    let pasted = PASTED.get_or_init(|| regex::Regex::new(r"</?pasted_content[^>]*>").unwrap());
    pasted.replace_all(&out, "").trim().to_string()
}

/// The most pictures shown with one message.
const USER_IMAGES: usize = 8;

/// Pictures attached to what you sent, as data URLs.
fn user_images(content: &Value) -> Option<Vec<String>> {
    let images: Vec<String> = content
        .as_array()
        .into_iter()
        .flatten()
        .filter(|p| p["type"] == "image" && p["source"]["type"] == "base64")
        .filter_map(|p| Some(format!("data:{};base64,{}", p["source"]["media_type"].as_str()?, p["source"]["data"].as_str()?)))
        .take(USER_IMAGES)
        .collect();
    (!images.is_empty()).then_some(images)
}

/// What you typed in a user message, or None for one that's only tool results or Claude Code's
/// own bookkeeping (a command's output). A slash command shows as the command.
fn user_text(content: &Value) -> Option<String> {
    let text = match content {
        Value::String(s) => without_reminders(s),
        Value::Array(parts) => {
            let mut out: Vec<String> = parts
                .iter()
                .filter_map(|p| p["text"].as_str().map(without_reminders))
                .filter(|t| !t.is_empty())
                .collect();
            // Pictures show as thumbnails (user_images); anything else attached (a PDF) as a count.
            let files = parts.iter().filter(|p| !matches!(p["type"].as_str(), Some("text" | "image" | "tool_result"))).count();
            if files > 0 {
                out.push(format!("[{files} file{} attached]", if files == 1 { "" } else { "s" }));
            }
            // Pictures past the ones shown.
            let hidden = parts.iter().filter(|p| p["type"] == "image").count().saturating_sub(USER_IMAGES);
            if hidden > 0 {
                out.push(format!("[+{hidden} more image{}]", if hidden == 1 { "" } else { "s" }));
            }
            out.join("\n")
        }
        _ => return None,
    };
    let text = text.trim();
    if text.is_empty() || text.starts_with("<local-command-stdout>") || text.starts_with("<local-command-caveat>") {
        return None;
    }
    if let Some(rest) = text.strip_prefix("<command-name>") {
        let name = rest.split("</command-name>").next().unwrap_or("").trim();
        let args = text
            .split("<command-args>")
            .nth(1)
            .and_then(|a| a.split("</command-args>").next())
            .unwrap_or("")
            .trim();
        return Some(if args.is_empty() { name.to_string() } else { format!("{name} {args}") });
    }
    Some(text.to_string())
}

fn timestamp(v: &Value) -> i64 {
    v["timestamp"]
        .as_str()
        .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
        .map(|t| t.timestamp_millis())
        .unwrap_or(0)
}

/// A saved conversation as Relay's items: your messages, Claude's replies and thinking, and its tool
/// calls with their results. Subagents' own work and Claude Code's bookkeeping are left out.
pub fn read_transcript(path: &Path, session_id: &str) -> std::io::Result<Vec<Item>> {
    use std::io::BufRead;
    let file = std::fs::File::open(path)?;
    let mut items: Vec<Item> = vec![];
    let mut tools: HashMap<String, usize> = HashMap::new();
    let item = |id: String, at: i64, body: ItemBody| Item { id, session_id: session_id.into(), seq: 0, created_at: at, body };
    for line in std::io::BufReader::new(file).lines() {
        let line = line?;
        let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
        if v["isSidechain"].as_bool().unwrap_or(false) {
            continue;
        }
        let uuid = v["uuid"].as_str().unwrap_or("").to_string();
        let at = timestamp(&v);
        match v["type"].as_str().unwrap_or("") {
            "user" => {
                let content = &v["message"]["content"];
                if v["isCompactSummary"].as_bool().unwrap_or(false) {
                    items.push(item(format!("t:{uuid}"), at, ItemBody::Notice { text: "Earlier messages were summarized to save space.".into(), error: false }));
                    continue;
                }
                let patch = patch_of(&v, content);
                let edited = shell_edits(&v, content);
                for block in content.as_array().into_iter().flatten().filter(|b| b["type"] == "tool_result") {
                    let Some(&i) = block["tool_use_id"].as_str().and_then(|id| tools.get(id)) else { continue };
                    if let ItemBody::Tool { name, output, is_error, patch: p, images, files, approval, .. } = &mut items[i].body {
                        *output = Some(clip(&result_text(&block["content"]), 20_000));
                        *images = result_images(&block["content"]);
                        *is_error = block["is_error"].as_bool().unwrap_or(false);
                        if patch.is_some() {
                            *p = patch.clone();
                        }
                        if edited.is_some() {
                            *files = edited.clone();
                        }
                        if name == "AskUserQuestion" {
                            *approval = saved_answers(&v);
                        }
                    }
                }
                if v["isMeta"].as_bool().unwrap_or(false) {
                    continue;
                }
                let images = user_images(content);
                let text = user_text(content);
                // A message of only pictures has no text but is still shown.
                if text.is_some() || images.is_some() {
                    items.push(item(format!("t:{uuid}"), at, ItemBody::User { text: text.unwrap_or_default(), images }));
                }
            }
            "assistant" => {
                for (i, block) in v["message"]["content"].as_array().into_iter().flatten().enumerate() {
                    match block["type"].as_str().unwrap_or("") {
                        "text" => {
                            let text = block["text"].as_str().unwrap_or("").to_string();
                            if !text.trim().is_empty() {
                                items.push(item(format!("t:{uuid}:{i}"), at, ItemBody::Text { text, streaming: false }));
                            }
                        }
                        "thinking" => {
                            if let Some(body) = thought(block) {
                                items.push(item(format!("t:{uuid}:{i}"), at, body));
                            }
                        }
                        "tool_use" => {
                            let id = block["id"].as_str().unwrap_or("").to_string();
                            let name = block["name"].as_str().unwrap_or("").to_string();
                            let input = block["input"].clone();
                            tools.insert(id.clone(), items.len());
                            items.push(item(
                                id,
                                at,
                                ItemBody::Tool { summary: summarize(&name, &input), name, input, output: None, is_error: false, approval: None, patch: None, images: None, files: None },
                            ));
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    Ok(items)
}

/// Lines of a saved conversation that aren't part of it, kept when it's cut: its names.
const KEEP_AFTER_CUT: [&str; 2] = ["custom-title", "agent-name"];

/// Cuts a saved conversation back to just before your message `uuid`, as Claude Code's rewind does:
/// that message and everything after it go, but for the conversation's names. The queue lines
/// just before it (its own) go too. Written to a new file and moved over the old one, so a failure
/// leaves the conversation as it was. False when the message isn't in the file.
pub fn cut_transcript(path: &Path, uuid: &str) -> std::io::Result<bool> {
    let text = std::fs::read_to_string(path)?;
    let lines: Vec<&str> = text.lines().collect();
    let kind = |l: &str| serde_json::from_str::<Value>(l).ok().map(|v| (v["type"].as_str().unwrap_or("").to_string(), v["uuid"].as_str().map(String::from)));
    let Some(mut cut) = lines.iter().position(|l| kind(l).is_some_and(|(t, u)| t == "user" && u.as_deref() == Some(uuid))) else {
        return Ok(false);
    };
    while cut > 0 && kind(lines[cut - 1]).is_some_and(|(t, _)| t == "queue-operation") {
        cut -= 1;
    }
    let mut out = String::with_capacity(text.len());
    for (n, l) in lines.iter().enumerate() {
        if n < cut || kind(l).is_some_and(|(t, _)| KEEP_AFTER_CUT.contains(&t.as_str())) {
            out.push_str(l);
            out.push('\n');
        }
    }
    let tmp = path.with_extension("jsonl.relay-rewind");
    std::fs::write(&tmp, out)?;
    std::fs::rename(&tmp, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })?;
    Ok(true)
}

/// Whether Claude Code kept a checkpoint of the files for your message `uuid`: only messages sent
/// with `CHECKPOINTS_ENV` on (or in the Claude app) have one.
pub fn has_checkpoint(path: &Path, uuid: &str) -> bool {
    let Ok(text) = std::fs::read_to_string(path) else { return false };
    text.lines()
        .filter(|l| l.contains("file-history-snapshot") && l.contains(uuid))
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .any(|v| v["type"] == "file-history-snapshot" && v["messageId"] == uuid)
}

/// Arguments that put a project's files back as they were just before your message `uuid`, from
/// Claude Code's checkpoints (`CHECKPOINTS_ENV`), and exit.
pub fn rewind_files_args(session_id: &str, uuid: &str) -> Vec<String> {
    ["-p", "--resume", session_id, "--rewind-files", uuid].map(String::from).to_vec()
}

/// Makes Claude Code keep a checkpoint of the files before each of your messages, as the Claude
/// app has it do, so `rewind_files_args` can restore them.
pub const CHECKPOINTS_ENV: &str = "CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING";

/// The one line a tool card shows.
pub fn summarize(name: &str, input: &Value) -> String {
    let pick = |keys: &[&str]| keys.iter().find_map(|k| input[*k].as_str()).map(String::from);
    let s = match name {
        "Bash" => pick(&["command"]),
        "Read" | "Write" | "Edit" | "MultiEdit" | "NotebookEdit" => pick(&["file_path", "notebook_path"]),
        "Glob" | "Grep" => pick(&["pattern"]),
        "WebFetch" => pick(&["url"]),
        "WebSearch" => pick(&["query"]),
        "Agent" | "Task" => pick(&["description"]),
        "AskUserQuestion" => input["questions"][0]["question"].as_str().map(String::from),
        "ExitPlanMode" => Some("Plan ready for review".into()),
        _ => pick(&["description", "command", "file_path", "path", "pattern", "url", "query"]),
    };
    clip(&s.unwrap_or_default().replace('\n', " "), 160)
}

/// What a thinking block shows as: a narration line is a reply, as in the Claude app; the rest is
/// Claude's thinking. None when it has no text (Claude Code can leave it out).
fn thought(block: &Value) -> Option<ItemBody> {
    if let Some(text) = narration(block) {
        return Some(ItemBody::Text { text, streaming: false });
    }
    let text = block["thinking"].as_str()?.trim();
    (!text.is_empty()).then(|| ItemBody::Thinking { text: text.to_string(), streaming: false, duration_ms: None })
}

/// The text of a narration block: a thinking block Claude writes as a short line to you while it
/// works ("Found the table…"), which the Claude app shows as a reply. Its signature says which
/// kind it is (an encoded "narration" near its start; plain thinking says "thinking" there).
fn narration(block: &Value) -> Option<String> {
    use base64::Engine;
    let text = block["thinking"].as_str()?.trim();
    let sig = block["signature"].as_str()?;
    let head = &sig[..sig.len().min(64) / 4 * 4];
    let bytes = base64::engine::general_purpose::STANDARD.decode(head).ok()?;
    let marked = bytes.windows(9).any(|w| w == b"narration");
    (marked && !text.is_empty()).then(|| text.to_string())
}

/// A file change's hunks (`structuredPatch`), which Claude Code puts beside a tool result: as
/// `tool_use_result` when it streams, `toolUseResult` in its files. It's for the message as a
/// whole, so it's only taken when the message carries one tool result.
fn patch_of(v: &Value, content: &Value) -> Option<Value> {
    only_result(v, content)?["structuredPatch"].as_array().filter(|h| !h.is_empty()).map(|h| Value::Array(h.clone()))
}

/// What Claude Code keeps beside a tool result, when the message carries only that one.
fn only_result<'a>(v: &'a Value, content: &Value) -> Option<&'a Value> {
    let results = content.as_array().into_iter().flatten().filter(|b| b["type"] == "tool_result").count();
    (results == 1).then(|| if v["tool_use_result"].is_object() { &v["tool_use_result"] } else { &v["toolUseResult"] })
}

/// The files a shell command changed (`bashEditDiff`, beside its result). `changedFiles` names every
/// one, with its counts in `changedLines` in newer versions; `files` has the hunks, but only of the
/// first few.
fn shell_edits(v: &Value, content: &Value) -> Option<Vec<FileEdit>> {
    let diff = &only_result(v, content)?["bashEditDiff"];
    let shown = diff["files"].as_array().map(Vec::as_slice).unwrap_or_default();
    let listed = |key: &str, path: &str| diff[key].as_array().is_some_and(|l| l.iter().any(|p| p == path));
    let edits: Vec<FileEdit> = diff["changedFiles"]
        .as_array()?
        .iter()
        .enumerate()
        .filter_map(|(i, path)| {
            let path = path.as_str()?;
            let file = shown.iter().find(|f| f["filePath"] == path).unwrap_or(&Value::Null);
            let patch = file["hunks"].as_array().filter(|h| !h.is_empty()).map(|h| without_returns(h));
            let counted = |sign: char| {
                let hunks = patch.as_ref()?.as_array()?;
                let lines = hunks.iter().flat_map(|h| h["lines"].as_array().into_iter().flatten());
                Some(lines.filter(|l| l.as_str().is_some_and(|l| l.starts_with(sign))).count() as u64)
            };
            let lines = &diff["changedLines"][i];
            let change = FileChange {
                path: path.to_string(),
                added: lines["added"].as_u64().or_else(|| counted('+')),
                removed: lines["removed"].as_u64().or_else(|| counted('-')),
                created: file["created"].as_bool().unwrap_or(false) || listed("createdFiles", path),
            };
            Some(FileEdit { change, patch })
        })
        .collect();
    (!edits.is_empty()).then_some(edits)
}

/// Hunks without the `\r` a Windows file's lines end in, as an edit's own hunks come.
fn without_returns(hunks: &[Value]) -> Value {
    let mut hunks = hunks.to_vec();
    for line in hunks.iter_mut().filter_map(|h| h["lines"].as_array_mut()).flatten() {
        if let Some(cut) = line.as_str().and_then(|l| l.strip_suffix('\r')) {
            *line = json!(cut);
        }
    }
    Value::Array(hunks)
}

/// Your answers to a question asked in another app, from beside its result. None when you skipped it.
fn saved_answers(v: &Value) -> Option<Approval> {
    let answers = v["toolUseResult"]["answers"].as_object()?;
    let answers = answers.iter().filter_map(|(q, a)| Some((q.clone(), a.as_str()?.to_string()))).collect();
    Some(Approval { request_id: String::new(), state: ApprovalState::Allowed, answers: Some(answers), message: None })
}

fn result_text(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts
            .iter()
            .filter_map(|p| p["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n"),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// Pictures a tool sent back (a screenshot), as data URLs: at most four, so a long session of
/// screenshots stays a reasonable size to send to the page.
fn result_images(content: &Value) -> Option<Vec<String>> {
    let images: Vec<String> = content
        .as_array()
        .into_iter()
        .flatten()
        .filter(|p| p["type"] == "image" && p["source"]["type"] == "base64")
        .filter_map(|p| Some(format!("data:{};base64,{}", p["source"]["media_type"].as_str()?, p["source"]["data"].as_str()?)))
        .take(4)
        .collect();
    (!images.is_empty()).then_some(images)
}

fn clip(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max).collect();
    out.push('…');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn feed(a: &mut Adapter, lines: &[&str]) -> Vec<Action> {
        lines.iter().flat_map(|l| a.handle(&serde_json::from_str(l).unwrap())).collect()
    }

    #[test]
    fn reads_a_desktop_session_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("local_1.json");
        let record = serde_json::json!({
            "sessionId": "local_1", "cliSessionId": "abc", "cwd": "C:\\work\\relay", "title": "Fix sync",
            "isArchived": true, "createdAt": 5, "lastActivityAt": 9, "model": "x", "other": {"nested": [1, 2]},
        });
        std::fs::write(&path, record.to_string()).unwrap();
        let s = read_desktop_session(&path).unwrap();
        assert_eq!((s.id.as_str(), s.cwd.as_str(), s.title.as_str(), s.archived, s.updated_at), ("abc", "C:\\work\\relay", "Fix sync", true, 9));
        // Other files in the folder, and one caught mid-write, are skipped.
        std::fs::write(dir.path().join("archived-sessions.idx"), "{}").unwrap();
        assert!(read_desktop_session(&dir.path().join("archived-sessions.idx")).is_none());
        std::fs::write(&path, "{\"cliSessionId\": \"ab").unwrap();
        assert!(read_desktop_session(&path).is_none());
    }

    #[test]
    fn streams_text_then_finishes_it() {
        let mut a = Adapter::new("s");
        let out = feed(
            &mut a,
            &[
                r#"{"type":"stream_event","event":{"type":"message_start","message":{"id":"m1"}},"parent_tool_use_id":null}"#,
                r#"{"type":"stream_event","event":{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}},"parent_tool_use_id":null}"#,
                r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hel"}},"parent_tool_use_id":null}"#,
                r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"lo"}},"parent_tool_use_id":null}"#,
                r#"{"type":"stream_event","event":{"type":"content_block_stop","index":0},"parent_tool_use_id":null}"#,
                r#"{"type":"assistant","message":{"id":"m1","content":[{"type":"text","text":"Hello"}]},"parent_tool_use_id":null}"#,
            ],
        );
        let deltas: String = out.iter().filter_map(|a| if let Action::Delta { text, .. } = a { Some(text.as_str()) } else { None }).collect();
        assert_eq!(deltas, "Hello");
        // Started, then finished; the full assistant message doesn't add a second copy.
        let texts: Vec<_> = out.iter().filter_map(|a| match a {
            Action::Upsert(Item { body: ItemBody::Text { text, streaming }, .. }) => Some((text.clone(), *streaming)),
            _ => None,
        }).collect();
        assert_eq!(texts, vec![(String::new(), true), ("Hello".into(), false)]);
    }

    #[test]
    fn approval_round_trip() {
        let mut a = Adapter::new("s");
        let out = feed(
            &mut a,
            &[
                r#"{"type":"assistant","message":{"id":"m1","content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"ls -la"}}]},"parent_tool_use_id":null}"#,
                r#"{"type":"control_request","request_id":"r1","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"ls -la"},"tool_use_id":"t1"}}"#,
            ],
        );
        assert!(matches!(out.last(), Some(Action::Waiting { request_id, tool_use_id }) if request_id == "r1" && tool_use_id == "t1"));
        assert!(a.has_pending());
        let (name, input) = a.request_input("r1").unwrap();
        assert_eq!((name.as_str(), input["command"].as_str()), ("Bash", Some("ls -la")));
        let item = a.answered("r1", true, None, None).unwrap();
        assert!(matches!(item.body, ItemBody::Tool { approval: Some(Approval { state: ApprovalState::Allowed, .. }), .. }));
        let out = feed(&mut a, &[r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"a\nb","is_error":false}]},"parent_tool_use_id":null}"#]);
        assert!(matches!(&out[..], [Action::Upsert(Item { body: ItemBody::Tool { output: Some(o), .. }, .. })] if o == "a\nb"));
    }

    #[test]
    fn narration_shows_as_a_reply_but_thinking_does_not() {
        let narr = json!({"type": "thinking", "thinking": "Found the table.

", "signature": "CAQSwwYKEQgUGAI4AUIJbmFycmF0aW9uEgw8iZwQyuS06PUwsmwaDJZdyKi93EN0"});
        let plain = json!({"type": "thinking", "thinking": "hm", "signature": "CAQShj4KEAgUGAI4AUIIdGhpbmtpbmcSDK14AXQ//7MBlvNwChoMBqSrM0PC0zdy"});
        assert_eq!(narration(&narr).as_deref(), Some("Found the table."));
        assert_eq!(narration(&plain), None);
    }

    #[test]
    fn thinking_shows_only_with_text() {
        let mut a = Adapter::new("s");
        let line = |uuid: &str, text: &str| json!({"type": "assistant", "uuid": uuid, "message": {"id": "m1", "content": [{"type": "thinking", "thinking": text}]}}).to_string();
        let out = feed(&mut a, &[&line("a1", ""), &line("a2", "First."), &line("a3", "Second.")]);
        let shown: Vec<_> = out
            .iter()
            .filter_map(|x| match x {
                Action::Upsert(Item { id, body: ItemBody::Thinking { text, .. }, .. }) => Some((id.as_str(), text.as_str())),
                _ => None,
            })
            .collect();
        // Two thoughts in one reply are two items, not one written over the other.
        assert_eq!(shown, [("a2:thinking0", "First."), ("a3:thinking0", "Second.")]);
    }

    #[test]
    fn a_shell_command_keeps_the_files_it_changed() {
        let content = json!([{"type": "tool_result", "tool_use_id": "t1", "content": "ok"}]);
        let of = |diff: Value| shell_edits(&json!({"toolUseResult": {"stdout": "", "bashEditDiff": diff}}), &content);
        let hunk = json!({"oldStart": 1, "oldLines": 2, "newStart": 1, "newLines": 2, "lines": [" a\r", "-b\r", "+c\r"]});
        let edits = of(json!({
            "files": [{"filePath": "a.ts", "hunks": [hunk]}],
            "changedFiles": ["a.ts", "b.ts", "c.ts"],
            "changedLines": [{"added": 1, "removed": 1}, {"added": 7, "removed": 0}],
            "createdFiles": ["b.ts"],
            "moreFiles": 2
        }))
        .unwrap();
        let shown: Vec<_> = edits.iter().map(|e| (e.change.path.as_str(), e.change.added, e.change.removed, e.change.created)).collect();
        assert_eq!(shown, [("a.ts", Some(1), Some(1), false), ("b.ts", Some(7), Some(0), true), ("c.ts", None, None, false)]);
        assert_eq!(edits[0].patch.as_ref().unwrap()[0]["lines"], json!([" a", "-b", "+c"]));
        assert!(edits[1].patch.is_none());
        // Older versions have no counts: they come from the hunks.
        let old = of(json!({"files": [{"filePath": "a.ts", "hunks": [hunk], "created": true}], "changedFiles": ["a.ts"], "moreFiles": 0})).unwrap();
        assert_eq!((old[0].change.added, old[0].change.removed, old[0].change.created), (Some(1), Some(1), true));
        assert!(of(json!({"files": [], "moreFiles": 0, "unavailable": true})).is_none());
        assert!(of(json!({"files": [], "changedFiles": [], "moreFiles": 0})).is_none());
    }

    #[test]
    fn saved_answers_are_not_skipped_questions() {
        let a = saved_answers(&json!({"toolUseResult": {"questions": [], "answers": {"Which?": "The first"}}})).unwrap();
        assert_eq!((a.state, a.answers.unwrap()["Which?"].as_str()), (ApprovalState::Allowed, "The first"));
        assert!(saved_answers(&json!({"toolUseResult": "User rejected tool use"})).is_none());
    }

    #[test]
    fn tool_result_pictures_become_data_urls() {
        let content = json!([
            {"type": "text", "text": "Took a screenshot"},
            {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "AAAA"}}
        ]);
        assert_eq!(result_images(&content), Some(vec!["data:image/png;base64,AAAA".to_string()]));
        assert_eq!(result_images(&json!("just text")), None);
    }

    #[test]
    fn edit_keeps_its_patch() {
        let mut a = Adapter::new("s");
        let out = feed(
            &mut a,
            &[
                r#"{"type":"assistant","message":{"id":"m1","content":[{"type":"tool_use","id":"t1","name":"Edit","input":{"file_path":"a.ts","old_string":"x","new_string":"y"}}]},"parent_tool_use_id":null}"#,
                r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"ok","is_error":false}]},"tool_use_result":{"structuredPatch":[{"oldStart":12,"oldLines":1,"newStart":12,"newLines":1,"lines":["-x","+y"]}]},"parent_tool_use_id":null}"#,
            ],
        );
        let patch = out.iter().find_map(|x| match x {
            Action::Upsert(Item { body: ItemBody::Tool { patch: Some(p), .. }, .. }) => Some(p.clone()),
            _ => None,
        });
        assert_eq!(patch.unwrap()[0]["oldStart"], 12);
    }

    #[test]
    fn unknown_control_requests_get_an_error_reply() {
        let mut a = Adapter::new("s");
        let out = feed(&mut a, &[r#"{"type":"control_request","request_id":"r9","request":{"subtype":"elicitation"}}"#]);
        match &out[..] {
            [Action::Reply(line)] => {
                let v: Value = serde_json::from_str(line).unwrap();
                assert_eq!(v["response"]["subtype"], "error");
                assert_eq!(v["response"]["request_id"], "r9");
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn system_reminders_are_not_shown_as_what_you_said() {
        let only = json!([{ "type": "text", "text": "<system-reminder>
linked
</system-reminder>" }]);
        assert_eq!(user_text(&only), None);
        let mixed = json!([{ "type": "text", "text": "<system-reminder>
a
</system-reminder>

fix the sidebar" }, { "type": "text", "text": "<system-reminder>b</system-reminder>" }]);
        assert_eq!(user_text(&mixed).as_deref(), Some("fix the sidebar"));
        assert_eq!(user_text(&json!("hi <system-reminder>x</system-reminder>")).as_deref(), Some("hi"));
    }

    #[test]
    fn pasted_text_keeps_its_words_and_events_are_hidden() {
        let pasted = json!("fix this

<pasted_content id=\"e4bd\">
the error
</pasted_content id=\"e4bd\">");
        assert_eq!(user_text(&pasted).as_deref(), Some("fix this


the error"));
        // Messages between the Claude app's sessions, and its events, aren't what you said.
        let wrapped = json!("<cross-session-message from=\"local_z\" from-name=\"Boss\">\nDo it\n</cross-session-message>\n\nnote");
        assert_eq!(user_text(&wrapped).as_deref(), Some("note"));
        let event = json!("<side-sessions-event>a session finished</side-sessions-event>");
        assert_eq!(user_text(&event), None);
        let done = json!("<task-notification><summary>Tests passed</summary></task-notification>");
        assert_eq!(user_text(&done), None);
        let task = json!("<task-notification>
<task-id>1</task-id>
</task-notification>");
        assert_eq!(user_text(&task), None);
    }

    #[test]
    fn attachments_show_pictures_as_thumbnails_and_other_files_as_a_count() {
        let img = |d: &str| json!({ "type": "image", "source": { "type": "base64", "media_type": "image/png", "data": d } });
        let doc = json!({ "type": "document", "source": { "type": "base64", "media_type": "application/pdf", "data": "x" } });
        // Two pictures and a PDF with a caption.
        let c = json!([{ "type": "text", "text": "look" }, img("a"), img("b"), doc]);
        assert_eq!(user_images(&c), Some(vec!["data:image/png;base64,a".to_string(), "data:image/png;base64,b".to_string()]));
        assert_eq!(user_text(&c).as_deref(), Some("look\n[1 file attached]"));
        // Pictures only: no text, still shown by the reader.
        let only = json!([img("a")]);
        assert_eq!(user_text(&only), None);
        assert!(user_images(&only).is_some());
        // More than the limit: the extra ones are counted.
        let many = Value::Array((0..10).map(|i| img(&i.to_string())).collect());
        assert_eq!(user_images(&many).unwrap().len(), USER_IMAGES);
        assert_eq!(user_text(&many).as_deref(), Some("[+2 more images]"));
    }

    #[test]
    fn stop_ends_the_turn_as_stopped_and_cancels_pending() {
        let mut a = Adapter::new("s");
        feed(&mut a, &[r#"{"type":"control_request","request_id":"r1","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"x"},"tool_use_id":"t1"}}"#]);
        a.interrupted();
        let out = feed(&mut a, &[r#"{"type":"result","subtype":"error_during_execution","terminal_reason":"aborted_streaming","uuid":"u1"}"#]);
        assert!(out.iter().any(|x| matches!(x, Action::TurnEnded { outcome: Outcome::Stopped })));
        assert!(out.iter().any(|x| matches!(x, Action::Upsert(Item { body: ItemBody::Tool { approval: Some(Approval { state: ApprovalState::Cancelled, .. }), .. }, .. }))));
        assert!(!a.has_pending());
    }

    /// Drives the real `claude` CLI (with Haiku, to keep it cheap): an approved command, an
    /// answered question, and a plan approved out of plan mode. Not run by default:
    /// `cargo test agent::claude::tests::live_cli -- --ignored --nocapture`.
    #[tokio::test(flavor = "current_thread")]
    #[ignore]
    async fn live_cli() {
        let _turn = super::super::CLAUDE_DIR.lock().unwrap_or_else(|e| e.into_inner());
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        let cli = find_cli().expect("claude CLI");
        let dir = tempfile::tempdir().unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let mut child = tokio::process::Command::new(cli)
            .args(args(&id, false, Mode::Supervised, true, None, None))
            .args(["--model", "haiku"])
            .current_dir(dir.path())
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let mut a = Adapter::new(&id);
        stdin.write_all(initialize("i1").as_bytes()).await.unwrap();

        // Runs one turn, answering each request with `answer(tool name, input)`.
        async fn turn(
            a: &mut Adapter,
            stdin: &mut tokio::process::ChildStdin,
            lines: &mut tokio::io::Lines<BufReader<tokio::process::ChildStdout>>,
            prompt: &str,
            answer: &dyn Fn(&str, &Value) -> (bool, Value),
        ) -> (String, Vec<String>) {
            stdin.write_all(user_message_with(prompt, &[], &uuid::Uuid::new_v4().to_string()).as_bytes()).await.unwrap();
            let (mut text, mut tools) = (String::new(), vec![]);
            while let Some(l) = lines.next_line().await.unwrap() {
                let v: Value = serde_json::from_str(&l).unwrap();
                for act in a.handle(&v) {
                    match act {
                        Action::Delta { text: t, .. } => text.push_str(&t),
                        Action::Waiting { request_id, .. } => {
                            let (name, input) = a.request_input(&request_id).unwrap();
                            println!("[request] {name}: {input}");
                            tools.push(name.clone());
                            let (allow, input) = answer(&name, &input);
                            stdin.write_all(permission_reply(&request_id, allow, &input, None).as_bytes()).await.unwrap();
                            a.answered(&request_id, allow, None, None);
                            if name == "ExitPlanMode" && allow {
                                stdin.write_all(set_mode("m1", Mode::Supervised, false).as_bytes()).await.unwrap();
                            }
                        }
                        Action::Reply(r) => stdin.write_all(r.as_bytes()).await.unwrap(),
                        Action::TurnEnded { outcome } => {
                            println!("[turn] {outcome:?}: {text}");
                            return (text, tools);
                        }
                        _ => {}
                    }
                }
            }
            panic!("claude exited mid-turn");
        }

        // ExitPlanMode's plan file, removed at the end with the conversation's saved files.
        let plan_file = std::sync::Mutex::new(None::<String>);
        let allow = |name: &str, input: &Value| {
            if name == "ExitPlanMode" {
                *plan_file.lock().unwrap() = input["planFilePath"].as_str().map(String::from);
            }
            (true, input.clone())
        };
        let pick_blue = |name: &str, input: &Value| {
            if name != "AskUserQuestion" {
                return (true, input.clone());
            }
            let q = input["questions"][0]["question"].as_str().unwrap().to_string();
            (true, with_answers(input, &BTreeMap::from([(q, "Blue".to_string())])))
        };

        // Plan mode first: Claude plans, asks to exit plan mode, then does it.
        let (_, tools) = turn(&mut a, &mut stdin, &mut lines,
            "Create a file named plan.txt containing the word ok. Make a one-line plan, call ExitPlanMode, then do it.", &allow).await;
        assert!(tools.iter().any(|t| t == "ExitPlanMode"), "{tools:?}");
        assert!(dir.path().join("plan.txt").exists(), "plan.txt after the approved plan");

        let (text, tools) = turn(&mut a, &mut stdin, &mut lines,
            "Use the AskUserQuestion tool to ask me whether I prefer Red or Blue (two options). Then reply with only the colour I picked.", &pick_blue).await;
        assert!(tools.iter().any(|t| t == "AskUserQuestion"), "{tools:?}");
        assert!(text.contains("Blue"), "{text}");

        let (_, tools) = turn(&mut a, &mut stdin, &mut lines,
            "Use the Bash tool to run exactly: echo hi > bash.txt   Then reply with just done.", &allow).await;
        assert!(tools.iter().any(|t| t == "Bash"), "{tools:?}");
        assert!(dir.path().join("bash.txt").exists());

        drop(stdin);
        let _ = child.wait().await;
        if let Some(f) = plan_file.lock().unwrap().take() {
            let _ = std::fs::remove_file(f);
        }
        let _ = std::fs::remove_dir_all(projects_dir().unwrap().join(project_slug(&dir.path().display().to_string())));
    }

    #[test]
    fn usage_read_on_demand() {
        let r = json!({ "rate_limits": {
            "five_hour": { "utilization": 80, "utilization_precise": 79.4, "resets_at": "2026-12-13T10:29:59.811589+00:00" },
            "seven_day": { "utilization": 16, "resets_at": "2026-12-19T14:59:59+00:00" },
            "seven_day_opus": null,
            "model_scoped": [{ "display_name": "Fable", "utilization": 5, "resets_at": null }]
        }});
        let w = usage_report_of(&r).unwrap();
        assert_eq!(w.iter().map(|w| w.label.as_str()).collect::<Vec<_>>(), ["5-hour limit", "Weekly limit", "Weekly limit (Fable)"]);
        assert_eq!(w[0].used, 79.4);
        assert_eq!(w[1].resets_at, Some(1_797_692_399_000));
        assert!(usage_report_of(&json!({ "rate_limits": null })).is_none());
    }

    #[test]
    fn models_from_initialize() {
        let m = models_of(&json!({ "models": [
            { "value": "default", "resolvedModel": "claude-opus-5-6", "supportedEffortLevels": ["low", "high"] },
            { "value": "opus", "resolvedModel": "claude-opus-5-6", "supportedEffortLevels": ["low", "high"] },
            { "value": "sonnet", "resolvedModel": "claude-sonnet-5-6" },
            { "value": "odd" },
        ] }));
        assert_eq!(m.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["claude-opus-5-6", "claude-sonnet-5-6"]);
        assert_eq!(m[0].efforts, ["low", "high"]);
        assert!(m[0].is_default && !m[1].is_default);
        assert!(models_of(&json!({})).is_empty());
    }

    /// The real thing, on this PC: which models the installed CLI has. Sends no message.
    #[tokio::test]
    #[ignore]
    async fn live_models() {
        let m = super::super::agent_claude_models().await.unwrap();
        println!("{:?}", m.iter().map(|m| (&m.id, &m.efforts)).collect::<Vec<_>>());
        assert!(!m.is_empty());
    }

    #[test]
    fn usage_and_login_from_the_cli() {
        let v = json!({ "type": "rate_limit_event", "rate_limit_info": { "status": "allowed", "unifiedWindows": {
            "seven_day": { "utilization": 0.14, "resetsAt": 1797692400, "status": "allowed" },
            "five_hour": { "utilization": 0.71, "resetsAt": 1797157800, "status": "allowed" },
            "seven_day_opus": { "utilization": 0.5, "resetsAt": 1797692400 },
        } } });
        let w = usage_of(&v).unwrap();
        assert_eq!(w.iter().map(|w| w.label.as_str()).collect::<Vec<_>>(), ["5-hour limit", "Weekly limit", "Weekly limit (Opus)"]);
        assert!((w[0].used - 71.0).abs() < 1e-9);
        assert_eq!(w[0].resets_at, Some(1797157800000));
        assert!(usage_of(&json!({ "type": "rate_limit_event", "rate_limit_info": {} })).is_none());

        let auth = json!({ "loggedIn": true, "authMethod": "claude.ai", "email": "me@example.com", "subscriptionType": "pro" });
        assert_eq!(auth_of(&auth), (true, Some("me@example.com".into()), Some("Pro".into())));
        assert_eq!(auth_of(&json!({ "loggedIn": false })), (false, None, None));
    }

    #[test]
    fn reads_a_saved_conversation() {
        let dir = tempfile::tempdir().unwrap();
        let id = "0a6c6b1e-1111-4222-8333-944455556666";
        let path = dir.path().join(format!("{id}.jsonl"));
        let lines = [
            r#"{"type":"user","isMeta":true,"message":{"role":"user","content":"<local-command-caveat>ignore</local-command-caveat>"},"uuid":"u0"}"#,
            r#"{"type":"user","message":{"role":"user","content":"Fix the sync bug"},"uuid":"u1","entrypoint":"claude-desktop","timestamp":"2026-11-23T10:00:00.000Z"}"#,
            r#"{"type":"assistant","effort":"high","message":{"model":"claude-sonnet-5-5","content":[{"type":"thinking","thinking":"hm"},{"type":"text","text":"Looking."},{"type":"tool_use","id":"tu1","name":"Bash","input":{"command":"cargo test"}}]},"uuid":"a1"}"#,
            r#"{"type":"assistant","isSidechain":true,"effort":"low","message":{"model":"claude-haiku-5-5","content":[{"type":"text","text":"subagent noise"}]},"uuid":"s1"}"#,
            r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu1","content":"ok","is_error":false}]},"uuid":"u2"}"#,
            r#"{"type":"user","message":{"role":"user","content":"<command-name>/model</command-name>\n<command-args>opus</command-args>"},"uuid":"u3"}"#,
            r#"{"type":"user","message":{"role":"user","content":"<local-command-stdout>Set model</local-command-stdout>"},"uuid":"u4"}"#,
            r#"{"type":"assistant","message":{"model":"<synthetic>","content":[]},"uuid":"a2"}"#,
            r#"{"type":"ai-title","aiTitle":"Old title"}"#,
            r#"{"type":"ai-title","aiTitle":"Calendar sync fix"}"#,
        ];
        std::fs::write(&path, lines.join("\n")).unwrap();

        let info = scan_transcript(&path).unwrap();
        assert_eq!((info.title.as_str(), info.origin.as_str()), ("Calendar sync fix", "Claude app"));
        // The latest real reply's model and effort: not the subagent's, not the made-up one's.
        assert_eq!((info.model.as_deref(), info.effort.as_deref()), (Some("claude-sonnet-5-5"), Some("high")));

        let items = read_transcript(&path, id).unwrap();
        let shown: Vec<String> = items.iter().map(|i| match &i.body {
            ItemBody::User { text, .. } => format!("user:{text}"),
            ItemBody::Text { text, .. } => format!("text:{text}"),
            ItemBody::Thinking { text, .. } => format!("thinking:{text}"),
            ItemBody::Tool { name, output, .. } => format!("tool:{name}:{}", output.clone().unwrap_or_default()),
            other => format!("{other:?}"),
        }).collect();
        assert_eq!(shown, ["user:Fix the sync bug", "thinking:hm", "text:Looking.", "tool:Bash:ok", "user:/model opus"]);
        assert_eq!(project_slug(r"C:\Users\dnsw9\Documents\GitHub\relay"), "C--Users-dnsw9-Documents-GitHub-relay");
    }

    /// Reads a real saved conversation: `RELAY_TRANSCRIPT=path cargo test read_real -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn read_real_transcript() {
        let Ok(path) = std::env::var("RELAY_TRANSCRIPT") else { return };
        let path = PathBuf::from(path);
        let t = std::time::Instant::now();
        let info = scan_transcript(&path).unwrap();
        let scanned = t.elapsed();
        let items = read_transcript(&path, path.file_stem().unwrap().to_str().unwrap()).unwrap();
        println!("{info:?}\nscan {scanned:?}, read {:?}, {} items", t.elapsed(), items.len());
        for i in items.iter().take(6) {
            println!("{:?}", i.body);
        }
    }

    #[test]
    fn tells_a_turn_still_going() {
        let m = |v: Value| mid_turn(&v);
        // Claude's last word was a tool call, or a tool's result is in: still working.
        assert!(m(json!({"type": "assistant", "message": {"model": "claude-opus-5-5", "stop_reason": "tool_use", "content": []}})));
        assert!(m(json!({"type": "user", "message": {"content": [{"type": "tool_result", "content": "ok"}]}})));
        // You just sent it.
        assert!(m(json!({"type": "user", "message": {"content": "Fix the build"}})));
        // A finished reply, an error or stop Claude Code wrote itself, or a stop from you: done.
        assert!(!m(json!({"type": "assistant", "message": {"model": "claude-opus-5-5", "stop_reason": "end_turn", "content": []}})));
        assert!(!m(json!({"type": "assistant", "message": {"model": "<synthetic>", "stop_reason": "stop_sequence", "content": []}})));
        assert!(!m(json!({"type": "user", "message": {"content": [{"type": "text", "text": "[Request interrupted by user]"}]}})));
    }

    #[test]
    fn args_start_or_resume() {
        let new = args("abc", false, Mode::Supervised, false, None, None);
        assert!(new.windows(2).any(|w| w == ["--session-id", "abc"]));
        assert!(new.windows(2).any(|w| w == ["--permission-mode", "default"]));
        assert!(new.windows(2).any(|w| w[0] == "--append-system-prompt" && w[1] == APPENDED_PROMPT));
        let resumed = args("abc", true, Mode::FullAccess, true, Some("opus"), Some("high"));
        assert!(resumed.windows(2).any(|w| w == ["--resume", "abc"]));
        assert!(resumed.windows(2).any(|w| w == ["--permission-mode", "plan"]));
        assert!(resumed.windows(2).any(|w| w == ["--model", "opus"]));
        assert!(resumed.windows(2).any(|w| w == ["--effort", "high"]));
        assert!(!new.iter().any(|a| a == "--model" || a == "--effort"));
        assert_eq!(permission_mode(Mode::Auto, false), "auto");
    }

    #[test]
    fn bypass_opt_in_keeps_the_rest_of_the_config() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("claude-code-sessions/acct-b/org")).unwrap();
        let mut v: Value = serde_json::from_str(
            r#"{"globalShortcut":"x","preferences":{"zeta":1,"bypassPermissionsOptInByAccount":{"acct-a":false},"alpha":2}}"#,
        )
        .unwrap();
        assert_eq!(set_bypass_in(&mut v, dir.path(), true), 2);
        assert_eq!(v.pointer(BYPASS_OPT_IN).unwrap(), &json!({"acct-a": true, "acct-b": true}));
        // Keys stay where they were.
        let keys: Vec<_> = v["preferences"].as_object().unwrap().keys().cloned().collect();
        assert_eq!(keys, ["zeta", "bypassPermissionsOptInByAccount", "alpha"]);
        assert_eq!(v["globalShortcut"], "x");
        assert_eq!(Mode::parse(Mode::Auto.as_str()), Mode::Auto);
    }

    #[test]
    fn context_from_get_context_usage() {
        let r = json!({ "categories": [
            { "id": "system_prompt", "name": "System prompt", "tokens": 2977, "kind": "used" },
            { "id": "system_tools_deferred", "name": "System tools (deferred)", "tokens": 25038, "kind": "deferred" },
            { "id": "messages", "name": "Messages", "tokens": 1549, "kind": "used" },
            { "id": "memory_files", "name": "Memory files", "tokens": 0, "kind": "used" },
            { "id": "autocompact_buffer", "name": "Autocompact buffer", "tokens": 33000, "kind": "buffer" },
            { "id": "free_space", "name": "Free space", "tokens": 962474, "kind": "free" }
        ], "totalTokens": 4526, "maxTokens": 1000000 });
        let c = context_of(&r).unwrap();
        assert_eq!((c.used, c.total), (4526, 1_000_000));
        let ids: Vec<(&str, bool, bool)> = c.parts.iter().map(|p| (p.id.as_str(), p.buffer, p.deferred)).collect();
        assert_eq!(
            ids,
            [
                ("system_prompt", false, false),
                ("system_tools_deferred", false, true),
                ("messages", false, false),
                ("autocompact_buffer", true, false)
            ]
        );
        // Each reply mid-turn says how full the context is now: the last real request's counts.
        let usage = json!({ "input_tokens": 9, "cache_creation_input_tokens": 9, "cache_read_input_tokens": 9, "output_tokens": 9,
            "iterations": [{ "type": "message", "input_tokens": 2, "cache_creation_input_tokens": 5554, "cache_read_input_tokens": 206837, "output_tokens": 1644 }] });
        assert_eq!(live_tokens(&usage), Some(214_037));
        assert_eq!(live_tokens(&json!({ "input_tokens": 3, "output_tokens": 4 })), Some(7));
        assert_eq!(live_tokens(&Value::Null), None);
        assert!(context_of(&json!({ "categories": [] })).is_none());
        // Asked after every turn, answered as an action.
        let mut a = Adapter::new("s1");
        let out = a.handle(&json!({ "type": "result", "subtype": "success" }));
        assert!(out.iter().any(|x| matches!(x, Action::Reply(l) if l.contains("get_context_usage"))));
        let out = a.handle(&json!({ "type": "control_response", "response": { "request_id": CONTEXT_REQUEST, "subtype": "success", "response": r } }));
        assert!(matches!(&out[..], [Action::Context(c)] if c.used == 4526));
    }

    #[test]
    fn cutting_a_transcript_keeps_what_came_before_and_its_names() {
        let dir = std::env::temp_dir().join(format!("relay-cut-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("s.jsonl");
        let lines = [
            r#"{"type":"user","message":{"role":"user","content":"one"},"uuid":"u1"}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"ok"}]},"uuid":"a1"}"#,
            r#"{"type":"queue-operation","operation":"enqueue"}"#,
            r#"{"type":"user","message":{"role":"user","content":"two"},"uuid":"u2"}"#,
            r#"{"type":"file-history-snapshot","messageId":"u2"}"#,
            r#"{"type":"custom-title","customTitle":"Named"}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"done"}]},"uuid":"a2"}"#,
        ];
        std::fs::write(&path, lines.join("\n") + "\n").unwrap();
        assert!(!cut_transcript(&path, "nope").unwrap());
        assert!(cut_transcript(&path, "u2").unwrap());
        let kept = std::fs::read_to_string(&path).unwrap();
        assert_eq!(kept, [lines[0], lines[1], lines[5]].join("\n") + "\n");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn titles_are_cleaned_up() {
        assert_eq!(clean_title("\n  \"Dark mode toggle.\"  \nextra").as_deref(), Some("Dark mode toggle"));
        assert_eq!(clean_title("**Sidebar rows**").as_deref(), Some("Sidebar rows"));
        assert_eq!(clean_title("  \n"), None);
        assert_eq!(clean_title(&"word ".repeat(30)), None);
    }

    /// Reads the context window of the newest saved conversation in `RELAY_CONTEXT_DIR`'s folder
    /// with the real CLI. Not run by default:
    /// `RELAY_CONTEXT_DIR=C:/path cargo test live_context -- --ignored --nocapture`.
    #[tokio::test(flavor = "current_thread")]
    #[ignore]
    async fn live_context() {
        let dir = std::env::var("RELAY_CONTEXT_DIR").expect("RELAY_CONTEXT_DIR");
        let saved = projects_dir().unwrap().join(project_slug(&dir));
        let newest = std::fs::read_dir(&saved).unwrap().flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "jsonl")).max_by_key(|p| p.metadata().unwrap().modified().unwrap()).unwrap();
        let id = newest.file_stem().unwrap().to_string_lossy().to_string();
        let before = newest.metadata().unwrap().len();
        let c = read_context(&find_cli().unwrap(), Path::new(&dir), &id, None).await.expect("context");
        println!("{c:#?}");
        assert!(c.used > 0 && c.total >= c.used && !c.parts.is_empty());
        assert_eq!(newest.metadata().unwrap().len(), before, "the conversation's file is left as it was");
    }

    /// Asks the real CLI for a title. Not run by default:
    /// `cargo test agent::claude::tests::live_title -- --ignored --nocapture`.
    #[tokio::test(flavor = "current_thread")]
    #[ignore]
    async fn live_title() {
        let cli = find_cli().expect("claude CLI");
        let t = suggest_title(&cli, "the calendar skips recurring events when it syncs, can you fix it").await.expect("a title");
        println!("{t}");
        assert!((1..=8).contains(&t.split_whitespace().count()), "{t}");
    }
}
