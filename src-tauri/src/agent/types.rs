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
    /// Started outside Relay (the Claude app or the CLI). Its history is read from the file Claude
    /// Code saved, which also has anything said in it since, in either app.
    pub from_claude: bool,
    /// You renamed it in Relay, so its title wins over the one Claude Code saved.
    #[serde(skip)]
    pub renamed: bool,
    /// You deleted it in Relay. Claude Code's file stays, so it's only left out of the list.
    #[serde(skip)]
    pub hidden: bool,
    /// Not stored: found in Claude Code's files but not used in Relay yet. Sending a message
    /// brings it in.
    pub external: bool,
    /// Not stored: "Claude app" or "Claude Code", for one started outside Relay.
    pub origin: Option<String>,
    /// The session that started this one with its `start_session` tool, if any.
    pub parent_session_id: Option<String>,
    /// Not stored: the Claude app's own id for it (`local_…`), which its replies link to.
    pub local_id: Option<String>,
}

/// An entry in a conversation, in order of `seq`. Not stored: read from Claude Code's file, or from
/// the live output while Claude is running in Relay.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub session_id: String,
    /// Position in the conversation. 0 until stored; the store assigns it.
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
        /// Pictures attached to it (in the Claude app), as data URLs.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        images: Option<Vec<String>>,
    },
    /// Claude's reply text, as Markdown. `streaming` while it's still arriving.
    #[serde(rename_all = "camelCase")]
    Text { text: String, streaming: bool },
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
    },
    /// The end of a turn.
    #[serde(rename_all = "camelCase")]
    TurnEnd {
        outcome: Outcome,
        cost_usd: f64,
        duration_ms: i64,
        detail: Option<String>,
    },
    /// Something Relay itself has to say (Claude stopped unexpectedly, a session resumed).
    #[serde(rename_all = "camelCase")]
    Notice { text: String, error: bool },
    /// This session started a child session (shown as a card that opens it).
    #[serde(rename_all = "camelCase")]
    ChildStart { child_id: String },
    /// A child's report to this session, once its turn ended.
    #[serde(rename_all = "camelCase")]
    ChildMessage {
        child_id: String,
        text: String,
        /// The child's name, for a child that isn't in Relay's list.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        /// The Claude app's id for the child (`local_…`), which links in replies name.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        local_id: Option<String>,
    },
    /// A message another session sent this one ("Received message from <title>").
    #[serde(rename_all = "camelCase")]
    Received {
        text: String,
        /// The sender's name, and its Claude app id (`local_…`) for the link.
        title: String,
        local_id: Option<String>,
    },
    /// The nudge Relay sent this session to report back; `text` is what Claude was told.
    #[serde(rename_all = "camelCase")]
    ReportBack { text: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Outcome {
    Completed,
    Stopped,
    Error,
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

/// Whether the `claude` CLI was found, for the Code page's setup state.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliStatus {
    pub found: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    pub error: Option<String>,
}
