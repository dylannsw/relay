# Codex in Relay, and one chat that runs the others

Sketch, 2026-12-13. Status (2026-12-14): Codex shipped (section 1); outside chats come in through an Import dialog rather than a tab of their own (section 2); the orchestrator (section 3) was dropped and removed on 2026-12-13.

## What we want

1. Run Codex sessions in Relay next to Claude ones, each on its own subscription (Claude login for
   `claude`, ChatGPT login for `codex`).
2. The session list shows only the sessions Relay started. Conversations from the Claude app (and
   later the Codex app) move to their own tab.
3. One chat acts as the orchestrator: it starts other chats (Claude or Codex), gets their reports,
   and can follow up with them.

We are **not** registering Relay's sessions with the Claude desktop app (decided 2026-12-13: its
format is private and two apps running one session can corrupt it).

## What Relay already has

- `agent/claude.rs` + `agent/mod.rs`: one `claude -p` process per open session, stream-json over
  stdio, history read from Claude Code's own `.jsonl` file.
- Nested sessions already work for Claude: Relay offers a `start_session` tool to every session (as
  an SDK MCP server over the same stdio link, `RELAY_SERVER`). A child's last reply goes back to its
  parent, and the parent is woken once all its children are idle (`start_child`, `report_to_parent`,
  `wake` in `mod.rs`). `sessions.parent_session_id` records the link.
- The session list mixes Relay's sessions with the Claude app's (`from_claude`, `external`,
  `DesktopSession` read from `claude-code-sessions/…/local_*.json`).

So item 3 is mostly there. The work is making it cross-provider and giving the parent more control.

## 1. Codex as a second provider

**How to talk to it:** `codex app-server`, JSON-RPC over stdio. One process serves many threads
(unlike Claude's one process per session). Methods T3 Code uses: `thread/start`, `thread/resume`,
`thread/read`, `turn/start`, `turn/steer`, `turn/interrupt`, `thread/archive`, `thread/name/set`;
notifications `turn/started`, `turn/completed`, `turn/plan/updated`, `turn/diff/updated`,
`thread/tokenUsage/updated`, item events; approvals arrive as server requests. Check them against
the installed version (`codex app-server generate-json-schema` or similar) before writing code.

**Where the binary is:** `codex` is not on PATH here. The Codex desktop app (Microsoft Store,
`OpenAI.Codex_…` under `C:\Program Files\WindowsApps`) bundles one, but WindowsApps executables may
not run from outside the app. Plan: look on PATH, then settings; if missing, tell the user to
`npm i -g @openai/codex` and `codex login`. `~/.codex` already holds a login, so it should be shared.

**Shape in Rust:**

- Split `agent/mod.rs` so the process handling sits behind a small `Provider` trait: start, resume,
  send turn, steer, interrupt, answer approval, read history. `claude.rs` becomes one implementation.
  `codex.rs` is the other, with one shared app-server process for all Codex sessions.
- Both map their events into the existing `Item` / `ItemBody`, so the UI barely changes.
- History: Codex writes `~/.codex/sessions/YYYY/MM/DD/rollout-*-<thread id>.jsonl` (plus
  `state_5.sqlite`). Read it the way we read Claude's `.jsonl`: the provider's file stays the real
  copy. Possible bonus to test: Relay's Codex threads may then show up in the Codex app on their own,
  since that app reads the same store.
- Store: add `sessions.provider` (`claude` | `codex`, default `claude`). Codex picks its own thread
  id on `thread/start`, so Relay keeps its id and saves Codex's next to it (`native_id`).

**UI:** the model picker lists Claude and Codex models. Usage and limits per provider can come later.

**Switching provider mid-chat: not in v1.** A session stays on its provider; you switch models
within it. Mixing happens through the orchestrator instead (a Claude chat starts a Codex child or the
other way round). A T3-style handoff (new session on the other provider, seeded with a trimmed copy
of the conversation) can come later if it's missed.

## 2. Outside sessions get their own tab

- Code sidebar: **Relay** (sessions Relay started, including nested ones) and **Claude app** (the
  desktop app's sessions, read live as now). Later **Codex app**, read from `~/.codex`.
- An outside session opens read-only at first, with **Continue in Relay**. That button resumes it in
  Relay and moves it to the Relay tab. Keep the existing busy-elsewhere guard, so a session open in
  the Claude app isn't run twice.
- Mostly a front-end change: the data already has `from_claude` / `external` / `origin`.

## 3. The orchestrator

Today a parent can only start a child and wait for its final reply. Give it the rest of the loop,
the same tools in both providers:

| Tool | Does |
|---|---|
| `start_session` | title, prompt, **provider**, model; returns the child's id at once |
| `send_message` | follow up with a child (queued if it's busy) |
| `read_session` | a child's recent messages, when the report isn't enough |
| `list_sessions` | its children and their state (running, waiting on you, done) |
| `stop_session` | stop a child |

- **Claude parent:** add these to `relay_tools()`. They go over the SDK MCP link we already have.
- **Codex parent:** the app-server supports dynamic tools (T3 Code uses them), so the same tool
  list can be given at `thread/start`. Fallback: a small stdio MCP shim (`relay.exe --mcp`) that
  forwards to Relay over a local pipe, which both providers can load.
- Approvals in a child still come to you, shown on the child and as a badge on the parent.
- UI: the parent's chat shows each child as a card (title, provider icon, state, last line) that
  opens the child. `session-rail.tsx` may already cover part of this.

## Order

Reordered 2026-12-13, after reading how T3 Code does it (`orchestrationInstructions.ts`: a T3 tool
server plus a page of rules added to every session).

1. **Orchestrator, Claude only.** Most of the value for the least work. Done 2026-12-13: the rules,
   the report format and the four tools (`ORCHESTRATOR_PROMPT` / `NESTED_PROMPT` in `claude.rs`).
   Still open: worktrees, which need each session to carry its own folder (the transcript lookup,
   watcher and diff panel all assume the project folder), and child cards.
   - Rules in the system prompt: use Claude's own `Agent` tool for quick helpers on the same model;
     use `start_session` for another model, a separate worktree, or work you'll follow up on. Don't
     poll children. A child does its own work and starts no children unless told to.
   - `start_session` gets `worktree: true` (build on `agent/git.rs`).
   - Children end with a short, fixed report: what changed, files, what's left, risks.
   - New tools: `send_message`, `read_session`, `list_sessions`, `stop_session`.
   - Child cards in the parent's chat (check `session-rail.tsx` first).
2. **Outside-sessions tab.** Small, front end, can be done at any point.
3. **Codex provider.** The big one: `Provider` split, `codex.rs`, history reader, model picker.
   Only after step 1 has been used for real, so the tools are settled before a second provider.
4. `provider` argument on `start_session`, and the tools for Codex parents.

Not planned: switching provider mid-chat (handoff), workflows, T3's remote/mobile/browser layers.

## Open questions

- Does Relay need to launch a Codex binary itself, or can it count on `npm i -g @openai/codex`?
- Should a child run in its own git worktree by default, so parallel children don't edit the same
  files? (Claude's desktop app offers this.) Relay has `agent/git.rs` to build on.
- Should the orchestrator be a special kind of session, or can any session start children (as now)?
