//! What the Code page shows: projects, sessions, and the items of a conversation. These are
//! Relay's own shapes, the same for any agent; `claude.rs` turns Claude's events into them.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// A folder sessions run in.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub path: String,
    pub created_at: i64,
}

/// Which agent runs a session. Fixed for the session's life: no switching or handoffs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Provider {
    /// Claude Code (`claude`), with your Claude login.
    #[default]
    Claude,
    /// Codex (`codex app-server`), with your ChatGPT login.
    Codex,
    /// Gemini, through Antigravity CLI (`agy acp`), with your Google login.
    Gemini,
}

impl Provider {
    pub fn as_str(self) -> &'static str {
        match self {
            Provider::Claude => "claude",
            Provider::Codex => "codex",
            Provider::Gemini => "gemini",
        }
    }

    pub fn parse(s: &str) -> Provider {
        match s {
            "codex" => Provider::Codex,
            "gemini" => Provider::Gemini,
            _ => Provider::Claude,
        }
    }

    /// Codex and Gemini keep their own id for a conversation (`Session::thread_id`), and their own
    /// history, read through their CLI; Claude's is Relay's id and Claude Code's file.
    pub fn threaded(self) -> bool {
        self != Provider::Claude
    }
}

/// How much Claude may do without asking.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    /// Asks before commands and file edits ("Manual" in the menu, as in the Claude app).
    Supervised,
    /// Claude Code decides what needs asking (the CLI's `auto` mode).
    Auto,
    /// Edits files without asking; still asks before other actions.
    AcceptEdits,
    /// Never asks.
    FullAccess,
}

impl Mode {
    pub fn as_str(self) -> &'static str {
        match self {
            Mode::Supervised => "supervised",
            Mode::Auto => "auto",
            Mode::AcceptEdits => "acceptEdits",
            Mode::FullAccess => "fullAccess",
        }
    }

    pub fn parse(s: &str) -> Mode {
        match s {
            "auto" => Mode::Auto,
            "acceptEdits" => Mode::AcceptEdits,
            "fullAccess" => Mode::FullAccess,
            _ => Mode::Supervised,
        }
    }
}

/// One conversation. Its id is also Claude's session id, so `--resume <id>` finds it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub mode: Mode,
    /// Plan mode: Claude only reads and plans until you approve its plan.
    pub plan: bool,
    /// Claude has created this session, so the next start resumes it rather than starting fresh.
    pub started: bool,
    /// The model of its latest reply, read from Claude Code's saved file (so a turn in the Claude app
    /// or the CLI shows here), else the one its process reported.
    pub model: Option<String>,
    /// Not stored: the reasoning effort of its latest reply, read from the same file.
    pub effort: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    /// Not stored: a Claude process is running for this session right now.
    pub live: bool,
    /// Not stored: a turn is in progress.
    pub running: bool,
    /// Not stored: approvals, questions or plans waiting for an answer.
    pub waiting: usize,
    /// Not stored: Claude is mid-turn in this conversation in another app (the Claude app or the
    /// CLI), as read from the file it saves: its last message isn't a finished reply, and the file
    /// changed in the last few minutes. Relay can only watch that turn, not stop or answer it.
    pub busy_elsewhere: bool,
    /// Not stored: the last turn has ended and git is still reading what it changed.
    pub reading_changes: bool,
    /// Started outside Relay (the Claude app or the CLI). Its history is read from the file Claude
    /// Code saved, which also has anything said in it since, in either app.
    pub from_claude: bool,
    /// You renamed it in Relay, so its title wins over the one Claude Code saved.
    #[serde(skip)]
    pub renamed: bool,
    /// You deleted it in Relay. Claude Code's file stays, so it's only left out of the list.
    #[serde(skip)]
    pub hidden: bool,
    /// Not stored: "Claude app", "Claude Code", "Codex app" or "Antigravity", for one started
    /// outside Relay.
    pub origin: Option<String>,
    pub provider: Provider,
    /// Codex's own id for the thread, once it has one. A Codex thread found outside Relay keeps it
    /// as the session id too; one started in Relay gets it from `thread/start`. Claude sessions use
    /// the session id itself.
    #[serde(skip)]
    pub thread_id: Option<String>,
    /// Not stored: how full its context window is, as last read (a live process reports it after
    /// each turn; one that isn't running is read once when you open it).
    pub context: Option<ContextUsage>,
}

/// A conversation as it opens.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
    pub items: Vec<Item>,
    /// An imported chat its own app no longer has: deleted there, so there's nothing to show or
    /// continue.
    pub missing: bool,
}

/// An entry in a conversation, in order of `seq`. Not stored: read from Claude Code's file, or from
/// the live output while Claude is running in Relay.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub session_id: String,
    /// Position in the conversation: 0 until the item joins the session's list, which numbers it.
    #[serde(default)]
    pub seq: i64,
    pub created_at: i64,
    #[serde(flatten)]
    pub body: ItemBody,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ItemBody {
    /// What you sent.
    #[serde(rename_all = "camelCase")]
    User {
        text: String,
        /// Pictures attached to it, as data URLs.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        images: Option<Vec<String>>,
    },
    /// Claude's reply text, as Markdown. `streaming` while it's still arriving.
    #[serde(rename_all = "camelCase")]
    Text { text: String, streaming: bool },
    /// Claude's thinking, as the summary the Claude app shows. `duration_ms` when it's known.
    #[serde(rename_all = "camelCase")]
    Thinking { text: String, streaming: bool, duration_ms: Option<i64> },
    /// A tool call. AskUserQuestion and ExitPlanMode are tool calls too: the UI shows them as a
    /// question or a plan to approve.
    #[serde(rename_all = "camelCase")]
    Tool {
        name: String,
        input: Value,
        /// One line for the card: the command, path or pattern.
        summary: String,
        output: Option<String>,
        is_error: bool,
        approval: Option<Approval>,
        /// A file change's hunks with real line numbers (Claude Code's `structuredPatch`: oldStart,
        /// newStart, and lines starting " ", "+" or "-"), once the edit has run.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        patch: Option<Value>,
        /// Pictures the tool sent back (a screenshot), as data URLs.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        images: Option<Vec<String>>,
        /// The files a shell command changed, which Claude Code works out itself.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        files: Option<Vec<FileEdit>>,
    },
    /// The end of a turn.
    #[serde(rename_all = "camelCase")]
    TurnEnd {
        outcome: Outcome,
        cost_usd: f64,
        duration_ms: i64,
        detail: Option<String>,
    },
    /// The files a turn changed, read from git when it ended (see git::snapshot): what the
    /// changed-files card shows. Only for turns run in Relay inside a git repository. A turn that
    /// changed nothing has one too, with no files. `snapshots` is absent in turns saved before it was
    /// kept.
    Changes {
        files: Vec<super::git::FileChange>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        snapshots: Option<super::git::Snapshots>,
    },
    /// Something Relay itself has to say (Claude stopped unexpectedly, a session resumed).
    #[serde(rename_all = "camelCase")]
    Notice { text: String, error: bool },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Outcome {
    Completed,
    Stopped,
    Error,
}

/// A file a shell command changed.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEdit {
    #[serde(flatten)]
    pub change: super::git::FileChange,
    /// Its hunks, as a Tool's `patch`. Claude Code leaves them out for some files.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub patch: Option<Value>,
}

/// Claude asking before a tool runs, and what you answered.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Approval {
    /// The control request to answer ("" when Claude denied it on its own, by its mode or rules).
    pub request_id: String,
    pub state: ApprovalState,
    /// Your answers to AskUserQuestion, question text to answer.
    pub answers: Option<BTreeMap<String, String>>,
    /// Why it was denied: your note, or Claude's reason for a denial it made itself.
    pub message: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ApprovalState {
    Pending,
    Allowed,
    Denied,
    /// The turn or the process ended before an answer.
    Cancelled,
}

/// Your answer to an approval, a question or a plan.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    pub allow: bool,
    /// Sent to Claude with a denial ("Keep planning: ..." or why not).
    pub message: Option<String>,
    /// AskUserQuestion: question text to the chosen label(s), comma-separated for several.
    pub answers: Option<BTreeMap<String, String>>,
}

/// The CLIs Relay checks for updates (Settings > Code > Agents). Antigravity isn't one: it updates itself.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Cli {
    Claude,
    Codex,
}

/// Who brings a CLI up to date.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdatedBy {
    /// Its own `update` command, which Relay runs.
    Relay,
    /// The desktop app it came inside.
    App,
    /// However you installed it.
    You,
}

/// Whether a CLI was found, for the Code page's setup state and Settings > Code > Agents.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliStatus {
    pub found: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    pub updated_by: UpdatedBy,
    pub error: Option<String>,
}

/// How Relay reaches one agent, for Settings: the CLI, the login it uses, and its usage limits.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentConnection {
    pub provider: Provider,
    /// Where the CLI is, and what it says its version is.
    pub path: Option<String>,
    pub version: Option<String>,
    pub signed_in: bool,
    /// The login's email and plan ("Pro", "Plus"), as the CLI reports them.
    pub account: Option<String>,
    pub plan: Option<String>,
    pub usage: Option<Usage>,
    /// Why something above couldn't be read.
    pub error: Option<String>,
}

/// Usage limits at one moment.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub windows: Vec<UsageWindow>,
    /// When it was read (ms). Both are asked when Settings opens; Claude replies also update its copy.
    pub at: i64,
}

/// One limit: how much of it is used and when it starts over.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageWindow {
    /// "5-hour limit", "Weekly limit", or one model's own weekly limit.
    pub label: String,
    /// 0–100.
    pub used: f64,
    /// When it resets (ms), if known.
    pub resets_at: Option<i64>,
    /// The window's length in minutes (300, 10080), to order the windows.
    #[serde(skip)]
    pub minutes: i64,
}

impl UsageWindow {
    /// A window `minutes` long; `model` names one model's own limit. `resets` is in seconds.
    pub fn new(minutes: i64, model: Option<&str>, used: f64, resets: Option<i64>) -> Self {
        let span = match minutes {
            300 => "5-hour limit".to_string(),
            10080 => "Weekly limit".to_string(),
            m if m % 1440 == 0 => format!("{}-day limit", m / 1440),
            m if m % 60 == 0 => format!("{}-hour limit", m / 60),
            m => format!("{m}-minute limit"),
        };
        let label = match model {
            Some(m) => format!("{span} ({m})"),
            None => span,
        };
        Self { label, used: used.clamp(0.0, 100.0), resets_at: resets.map(|s| s * 1000), minutes }
    }
}

/// A plan's name as its service shows it: "plus" → "Plus", "edu_pro" → "Edu Pro".
pub fn plan_name(plan: &str) -> String {
    plan.split(['_', ' '])
        .filter(|w| !w.is_empty())
        .map(|w| {
            let mut c = w.chars();
            c.next().map(|f| f.to_uppercase().chain(c).collect::<String>()).unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// How full a session's context window is, the same for Claude and Codex. Claude Code splits it by
/// what fills it (/context); Codex only reports a total, so its `parts` is one "Used" part.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextUsage {
    /// Tokens in the context now: the sum of `parts` that aren't the buffer.
    pub used: u64,
    /// The model's context window.
    pub total: u64,
    pub parts: Vec<ContextPart>,
    /// When it was read (ms).
    pub at: i64,
    /// The model, when `total` is only its default window (nothing set). A chat from the Claude app
    /// then shows the app's own window instead: see `claude::app_window`.
    #[serde(skip)]
    pub default_for: Option<String>,
    /// Tokens in the context as of the latest reply mid-turn, when that's newer than this reading:
    /// the Claude app shows the difference as "Added since update". None once the turn's reading is in.
    #[serde(default)]
    pub live: Option<u64>,
}

/// One thing in the context window: the system prompt, tools, messages, or the space kept free for
/// compacting (`buffer`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextPart {
    /// Claude Code's own id ("messages", "system_tools", "mcp_tools"...), or "used" for Codex.
    pub id: String,
    pub label: String,
    pub tokens: u64,
    /// The autocompact buffer: reserved, not used.
    pub buffer: bool,
    /// Tools whose definitions load only when searched for: listed, but not in the context.
    #[serde(default)]
    pub deferred: bool,
}

impl Session {
    /// Brought in from the Claude app, the CLI or Codex rather than started in Relay.
    pub fn is_imported(&self) -> bool {
        self.from_claude || (self.provider.threaded() && self.thread_id.as_deref() == Some(self.id.as_str()))
    }
}
