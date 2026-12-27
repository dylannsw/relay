// Sample Code page data for the browser preview (`npm run dev`), where there's no Claude CLI.
// Replies stream in word by word, and approvals, questions and plans can be answered.

import type { AgentEvent } from "@/api";
import type { AgentAnswer, AgentCli, AgentCliStatus, AgentImportable, AgentItem, AgentMode, AgentProject, AgentSession } from "./types";
import { MOCK_DIFF, MOCK_TURN_DIFF, MOCK_FILES } from "./mock-git";

const now = Date.now();
const min = 60_000;

const projects: AgentProject[] = [
  { id: "p1", name: "relay", path: "C:\\Users\\you\\Projects\\relay", createdAt: now - 30 * 24 * 60 * min },
  { id: "p2", name: "zen-theme", path: "C:\\Users\\you\\Projects\\zen-theme", createdAt: now - 20 * 24 * 60 * min },
];

const session = (id: string, projectId: string, title: string, ago: number, extra: Partial<AgentSession> = {}): AgentSession => ({
  id, projectId, title, mode: "supervised", plan: false, started: true, model: "claude-opus-5-5", effort: "high",
  createdAt: now - ago - 10 * min, updatedAt: now - ago, live: false, running: false, waiting: 0, busyElsewhere: false,
  fromClaude: false, origin: null, provider: "claude", ...extra,
});

const sessions: AgentSession[] = [
  session("s10", "p1", "Preview samples: mockup, diagram, icon", 0),
  session("s6", "p1", "Styling sample: every element", 1 * min, { live: true, waiting: 3 }),
  session("s1", "p1", "Add an unread count to the Chats tab", 4 * min),
  session("s2", "p1", "Fix calendar sync skipping recurring events", 12 * min, { live: true, waiting: 1 }),
  session("s3", "p2", "Pick an accent colour for the sidebar", 50 * min, { live: true, waiting: 1, mode: "acceptEdits" }),
  session("s4", "p1", "Plan worktree support", 3 * 60 * min, { live: true, waiting: 1, plan: true }),
  // Imported, then deleted in the app they came from (GONE).
  session("s11", "p1", "Tidy up the release notes", 6 * 60 * min, { fromClaude: true }),
  session("s12", "p2", "Explore tab groups", 7 * 60 * min, { provider: "codex", model: "gpt-6.2-sol", effort: "medium", origin: "Codex app" }),
  session("s9", "p1", "Speed up the Telegram sticker grid", 5 * 60 * min, { provider: "codex", model: "gpt-6.2-sol", effort: "medium" }),
];
const GONE = ["s11", "s12"];
/** Chats in the Claude app and Codex, offered by Import Chat. */
const importable: AgentImportable[] = [
  { id: "s5", provider: "claude", title: "Bookmark video player controls", folder: "C:\\Users\\you\\Projects\\relay", updatedAt: now - 26 * 60 * min },
  { id: "c1", provider: "codex", title: "Speed up the Telegram sticker grid", folder: "C:\\Users\\you\\Projects\\relay", updatedAt: now - 2 * 24 * 60 * min },
  { id: "c2", provider: "codex", title: "Shopify section schema cleanup", folder: "C:\\Users\\you\\Projects\\dontbonk-shopify-theme", updatedAt: now - 5 * 24 * 60 * min },
];
/** Sessions archived in Relay, for the Archived menu. */
const archived: AgentSession[] = [
  session("s7", "p1", "Try a denser inbox layout", 3 * 24 * 60 * min),
  session("s8", "p2", "Port the theme to Shopify 2.0", 9 * 24 * 60 * min, { fromClaude: true, origin: "Claude app" }),
];

/** A session's context window as the backend reads it: Claude's /context breakdown, or Codex's single total. */
function mockContext(s: AgentSession) {
  const p = (id: string, label: string, tokens: number, buffer = false, deferred = false) => ({ id, label, tokens, buffer, deferred });
  if (s.provider === "codex") return { used: 118_400, total: 475_000, at: Date.now(), parts: [p("used", "Used", 118_400)] };
  return { used: 210_852, total: 1_000_000, at: Date.now(), parts: [
    p("system_prompt", "System prompt", 11_261), p("system_tools", "System tools", 26_760), p("mcp_tools", "MCP tools", 11_100),
    p("memory_files", "Memory files", 1_184), p("skills", "Skills", 9_974), p("messages", "Messages", 150_573),
    p("autocompact_buffer", "Autocompact buffer", 33_000, true),
    p("mcp_tools_deferred", "MCP tools (deferred)", 167_563, false, true), p("system_tools_deferred", "System tools (deferred)", 26_260, false, true),
    // s2 is mid-turn: a reply since the reading has added to it, shown as Added since update.
  ], live: s.id === "s2" ? 224_300 : null };
}

let seq = 0;
const item = (sessionId: string, body: Record<string, unknown>, id = `i${++seq}`): AgentItem =>
  ({ id, sessionId, seq: ++seq, createdAt: now - (100 - seq) * 20_000, ...body }) as AgentItem;
const tool = (sessionId: string, name: string, input: Record<string, unknown>, summary: string, output: string | null, approval: Record<string, unknown> | null = null) =>
  item(sessionId, { kind: "tool", name, input, summary, output, isError: false, approval });


const ok = { requestId: "r-ok", state: "allowed", answers: null, message: null };

/** A made-up screenshot: a window with a sidebar and a few lines of text. */
const SAMPLE_SHOT = `data:image/svg+xml;utf8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#f4f4f5"/><rect width="80" height="200" fill="#18181b"/><rect x="100" y="24" width="160" height="10" rx="3" fill="#a1a1aa"/><rect x="100" y="48" width="200" height="8" rx="3" fill="#d4d4d8"/><rect x="100" y="64" width="180" height="8" rx="3" fill="#d4d4d8"/><rect x="100" y="150" width="200" height="30" rx="6" fill="#fff" stroke="#d4d4d8"/></svg>',
)}`;

/** Every element the Code page draws, for checking the restyle in one place. */
function styleSample(): AgentItem[] {
  const s = "s6";
  const t = (name: string, input: Record<string, unknown>, summary: string, output: string | null, extra: Record<string, unknown> = {}) =>
    item(s, { kind: "tool", name, input, summary, output, isError: false, approval: null, ...extra });
  return [
    item(s, { kind: "user", text: "Show me every element the Code page can draw, so I can check the restyle." }),
    item(s, {
      kind: "thinking", streaming: false, durationMs: 6_400,
      text: "The user wants a tour of every element. I'll start with a few reads and searches so there's a **tool group**, then an edit with a diff, a failing command, a reply with every kind of Markdown, and finally the things that wait for an answer.\n\nOrder matters less than coverage, so I'll keep each step short.",
    }),
    item(s, { kind: "text", streaming: false, text: "I'll look around the project first." }),
    t("Grep", { pattern: "SidebarMenuBadge" }, "SidebarMenuBadge", "src/components/app-sidebar.tsx:327\nsrc/components/ui/sidebar.tsx:612"),
    t("Read", { file_path: "src/components/app-sidebar.tsx" }, "src/components/app-sidebar.tsx", "(412 lines)"),
    t("Glob", { pattern: "src/**/*.test.ts" }, "src/**/*.test.ts", "src/agent/store.test.ts\nsrc/lib/dates.test.ts"),
    t("WebFetch", { url: "https://ui.shadcn.com/docs/components/radix/trace", prompt: "What does Trace do?" }, "ui.shadcn.com/docs/components/radix/trace", "Trace is a list of lines. Each line has an icon, a title, and an optional description and status."),
    item(s, { kind: "text", streaming: false, text: "Adding the badge:" }),
    t("Edit", {
      file_path: "src/components/app-sidebar.tsx",
      old_string: "    All chats",
      new_string: "    <span>All chats</span>\n    {allUnread > 0 && <SidebarMenuBadge>{allUnread}</SidebarMenuBadge>}",
    }, "src/components/app-sidebar.tsx", "Edited", {
      approval: ok,
      // What Claude Code sends once an edit has run: the hunk with real line numbers and context.
      patch: [{
        oldStart: 325, oldLines: 6, newStart: 325, newLines: 7,
        lines: [
          " <SidebarMenuItem>",
          "   <SidebarMenuButton onClick={() => go(\"chats\")}>",
          "     <IconMessage />",
          "-    All chats",
          "+    <span>All chats</span>",
          "+    {allUnread > 0 && <SidebarMenuBadge>{allUnread}</SidebarMenuBadge>}",
          "   </SidebarMenuButton>",
          " </SidebarMenuItem>",
        ],
      }],
    }),
    item(s, { kind: "text", streaming: false, text: "And a helper for the count:" }),
    t("Write", {
      file_path: "src/lib/unread.ts",
      content: "import type { TgChat } from \"@/telegram/types\";\n\n/** Unread chats, leaving out muted ones as Telegram does. */\nexport function unreadChats(chats: TgChat[], folder: number | null) {\n  return chats.filter((c) => !c.muted && c.unread > 0 && (folder === null || c.folders.includes(folder))).length;\n}\n",
    }, "src/lib/unread.ts", "Wrote", { approval: ok }),
    item(s, { kind: "text", streaming: false, text: "Two more places use the old count:" }),
    item(s, { kind: "thinking", streaming: false, durationMs: null, text: "Both are one-line changes, so one command can do them together. I'll check that nothing else reads the old count first, since a missed place would show a different number." }),
    t("Bash", { command: "sed -i 's/allUnread/unread/' src/App.tsx src/api.ts\ngit diff --stat", description: "Rename the old count in both files" }, "sed", " 2 files changed", {
      approval: ok,
      files: [
        { path: "src/App.tsx", added: 1, removed: 1, created: false, patch: [{ oldStart: 40, oldLines: 3, newStart: 40, newLines: 3, lines: [" const tg = useTelegram();", "-const n = allUnread;", "+const n = unread;", " "] }] },
        { path: "src/api.ts", added: 2, removed: 0, created: false, patch: [{ oldStart: 12, oldLines: 1, newStart: 12, newLines: 3, lines: [" export const api = {", "+  unread: () => call<number>(\"unread\"),", "+"] }] },
      ],
    }),
    item(s, { kind: "text", streaming: false, text: "Checking it:" }),
    t("Bash", { command: "npm run typecheck", description: "Type-check the frontend" }, "npm run typecheck", "> relay@2.3.0 typecheck\n> tsc --noEmit\n\n\u001b[32m✓\u001b[0m No errors", { approval: ok }),
    t("Bash", { command: "npm test -- unread" }, "npm test -- unread", "FAIL src/lib/unread.test.ts\n  ● unreadChats › skips muted chats\n    Expected: 2\n    Received: 3", { isError: true, approval: ok }),
    item(s, {
      kind: "text", streaming: false,
      text: [
        "## What changed",
        "",
        "**All chats** now shows an unread badge, and *muted* chats don't count. The count comes from `unreadChats(tg.chats, null)`; see the [Trace docs](https://ui.shadcn.com/docs/components/radix/trace) for the line style.",
        "",
        "- Folders already had counts, so nothing changed there.",
        "- The badge hides at zero.",
        "  - Nested: it uses the same `SidebarMenuBadge` as Tasks.",
        "",
        "1. Read the sidebar.",
        "2. Added `unreadChats` in `src/lib/unread.ts`.",
        "3. Ran the type check and tests.",
        "",
        "> One test fails because a muted fixture is counted. I'll fix the fixture next.",
        "",
        "| Place | Before | After |",
        "| --- | --- | --- |",
        "| All chats | No count | Unread count |",
        "| Folders | Unread count | Unchanged |",
        "",
        "```tsx",
        "export function unreadChats(chats: TgChat[], folder: number | null) {",
        "  return chats.filter((c) => !c.muted && c.unread > 0).length;",
        "}",
        "```",
        "",
        "```rust",
        "fn unread(chats: &[Chat]) -> usize {",
        "    chats.iter().filter(|c| !c.muted && c.unread > 0).count()",
        "}",
        "```",
        "",
        "---",
        "",
        "Type check passes; one test still fails.",
      ].join("\n"),
    }),
    t("mcp__github__create_issue", { owner: "you", repo: "relay", title: "Muted fixture counted as unread", labels: ["test"] }, "Muted fixture counted as unread", "{\n  \"number\": 128,\n  \"url\": \"https://github.com/you/relay/issues/128\"\n}"),
    item(s, { kind: "text", streaming: false, text: "Pushing the branch:" }),
    t("Bash", { command: "git push --force" }, "git push --force", null, { approval: { requestId: "r-d", state: "denied", answers: null, message: "Don't force-push; open a PR instead" } }),
    t("AskUserQuestion", {
      questions: [
        { question: "Should muted chats count in folders too?", header: "Muted", options: [{ label: "No", description: "Same as All chats" }, { label: "Yes" }] },
        { question: "Which folders should show a count?", header: "Folders", multiSelect: true, options: [{ label: "Work" }, { label: "Friends" }, { label: "Army" }] },
      ],
    }, "Should muted chats count in folders too?", null,
      { approval: { requestId: "r-q", state: "allowed", answers: { "Should muted chats count in folders too?": "No", "Which folders should show a count?": "Work, Friends" }, message: null } }),
    item(s, { kind: "notice", text: "Context compacted: earlier messages were summarized.", error: false }),
    item(s, { kind: "notice", text: "API Error: 529 Overloaded. Retrying in 4s.", error: true }),
    item(s, { kind: "turnEnd", outcome: "stopped", costUsd: 0.12, durationMs: 9_000, detail: null }),
    item(s, { kind: "user", text: "Carry on: fix the fixture, and ask me anything you need." }),
    item(s, { kind: "turnEnd", outcome: "error", costUsd: 0, durationMs: 1_000, detail: "Claude Code exited unexpectedly (code 1)." }),
    item(s, { kind: "user", text: "Try again." }),
    t("Bash", { command: "npm test -- unread", description: "Run the unread tests" }, "npm test -- unread", null, { approval: { requestId: "r6a", state: "pending", answers: null, message: null } }),
    t("AskUserQuestion", {
      questions: [
        {
          question: "Which accent should the unread badge use?", header: "Accent", multiSelect: false,
          options: [
            { label: "Warm", description: "Amber or coral: friendly, stands out on grey" },
            { label: "Cool", description: "Teal or blue: calm, matches the mail colours" },
            { label: "Neutral", description: "Near-black in light mode, near-white in dark" },
          ],
        },
        {
          question: "Where else should unread counts show?", header: "Places", multiSelect: true,
          options: [{ label: "Window title" }, { label: "Taskbar icon" }, { label: "Command bar" }],
        },
      ],
    }, "Which accent should the unread badge use?", null, { approval: { requestId: "r6b", state: "pending", answers: null, message: null } }),
    t("ExitPlanMode", {
      plan: "## Fix the unread tests\n\n1. Mark the third fixture chat as **muted**.\n2. Add a test for a muted chat inside a folder.\n3. Run `npm test -- unread`.\n\nNo app code changes.",
    }, "Plan ready for review", null, { approval: { requestId: "r6c", state: "pending", answers: null, message: null } }),
  ];
}

/** Replies with the fences Relay previews (preview-block.tsx): a mockup, a diagram, an icon. */
const PREVIEW_MOCKUP = `<!doctype html>
<html>
<head>
<style>
  * { box-sizing: border-box; margin: 0; }
  body { font: 14px/1.4 system-ui, sans-serif; background: #eef0f3; padding: 32px; color: #1d1f23; }
  .card { width: 340px; margin: 0 auto; background: #fff; border: 1px solid #d9dce1; border-radius: 12px; padding: 8px; box-shadow: 0 8px 24px rgb(0 0 0 / .08); }
  h2 { font-size: 13px; font-weight: 600; color: #6b7079; padding: 8px 10px 6px; }
  button.row { all: unset; display: flex; justify-content: space-between; width: 100%; padding: 9px 10px; border-radius: 7px; cursor: pointer; box-sizing: border-box; }
  button.row:hover, button.row.on { background: #f0f2f5; }
  .row span:last-child { color: #6b7079; }
  hr { border: 0; border-top: 1px solid #e6e8eb; margin: 6px 4px; }
  .foot { display: flex; justify-content: flex-end; gap: 8px; padding: 8px 6px 4px; }
  .btn { border: 1px solid #d9dce1; background: #fff; border-radius: 8px; padding: 7px 12px; font: inherit; cursor: pointer; }
  .btn.primary { background: #1d1f23; border-color: #1d1f23; color: #fff; }
</style>
</head>
<body>
  <div class="card">
    <h2>Snooze until…</h2>
    <button class="row on"><span>Later today</span><span>6:00 PM</span></button>
    <button class="row"><span>Tomorrow</span><span>Tue 8:00 AM</span></button>
    <button class="row"><span>This weekend</span><span>Sat 9:00 AM</span></button>
    <button class="row"><span>Next week</span><span>Mon 8:00 AM</span></button>
    <hr>
    <button class="row"><span>Pick date &amp; time</span><span>›</span></button>
    <div class="foot"><button class="btn">Cancel</button><button class="btn primary">Snooze</button></div>
  </div>
  <script>
    document.querySelectorAll(".row").forEach((r) => r.addEventListener("click", () => {
      document.querySelectorAll(".row").forEach((x) => x.classList.remove("on"));
      r.classList.add("on");
    }));
  </script>
</body>
</html>`;

const PREVIEW_DIAGRAM = `flowchart LR
  A[New mail arrives] --> B{Sender muted?}
  B -- Yes --> C[Archive quietly]
  B -- No --> D{Snoozed thread?}
  D -- Yes --> E[Hold until snooze ends]
  D -- No --> F[Show in Inbox]
  F --> G[Badge + notification]`;

const PREVIEW_ICON = `<svg viewBox="0 0 64 64" width="96" height="96" fill="none" stroke="#2563eb" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
  <rect x="8" y="14" width="48" height="36" rx="6" fill="#dbeafe"/>
  <path d="M8 20l24 16 24-16"/>
  <circle cx="50" cy="16" r="8" fill="#ef4444" stroke="#fff"/>
</svg>`;

function previewSample(): AgentItem[] {
  const s = "s10";
  const fence = (lang: string, body: string) => "```" + lang + "\n" + body + "\n```";
  return [
    item(s, { kind: "user", text: "Mock up a snooze picker for the inbox." }),
    item(s, { kind: "text", streaming: false, text: `Here's a compact picker: presets first, a custom date last. Click a row to select it.\n\n${fence("html", PREVIEW_MOCKUP)}\n\nUse the code button at the top right of the card to see its HTML.` }),
    item(s, { kind: "turnEnd", outcome: "completed", costUsd: 0.08, durationMs: 14_000, detail: null }),
    item(s, { kind: "user", text: "How should incoming mail be routed with muting and snooze?" }),
    item(s, { kind: "text", streaming: false, text: `Muting is checked first, so a muted sender never reaches snooze:\n\n${fence("mermaid", PREVIEW_DIAGRAM)}` }),
    item(s, { kind: "turnEnd", outcome: "completed", costUsd: 0.04, durationMs: 9_000, detail: null }),
    item(s, { kind: "user", text: "And an icon for unread mail?" }),
    item(s, { kind: "text", streaming: false, text: `An envelope with a red dot:\n\n${fence("svg", PREVIEW_ICON)}` }),
    item(s, { kind: "turnEnd", outcome: "completed", costUsd: 0.02, durationMs: 6_000, detail: null }),
    // A visual made in the Claude app: its show_widget call, drawn in place.
    item(s, { kind: "user", text: "Draw how mail reaches the inbox, and mock up the inbox." }),
    item(s, { kind: "tool", name: "mcp__visualize__read_me", input: { modules: ["diagram", "mockup"] }, summary: "", output: "(guidelines)", isError: false, approval: null }),
    item(s, { kind: "text", streaming: false, text: "Two visuals follow: the flow, then the inbox." }),
    item(s, { kind: "tool", name: "mcp__visualize__show_widget", input: { title: "relay_account_flow_svg", widget_code: VISUAL_SVG }, summary: "", output: "Added to the conversation.", isError: false, approval: null }),
    item(s, { kind: "tool", name: "mcp__visualize__show_widget", input: { title: "relay_inbox_mockup", widget_code: VISUAL_MOCKUP }, summary: "", output: "Added to the conversation.", isError: false, approval: null }),
    item(s, { kind: "tool", name: "mcp__visualize__show_widget", input: { title: "relay_send_flow_mermaid", widget_code: VISUAL_MERMAID }, summary: "", output: "Added to the conversation.", isError: false, approval: null }),
    item(s, { kind: "text", streaming: false, text: "All three are drawn above." }),
    item(s, { kind: "turnEnd", outcome: "completed", costUsd: 0.05, durationMs: 21_000, detail: null }),
    // A page published to claude.ai: made, then filled; one card, with the title from the first call.
    item(s, { kind: "user", text: "Make it a clickable prototype I can open." }),
    item(s, { kind: "tool", name: "mcp__claude-artifacts__create_from_type", input: { slug: "type-1", title: "Relay snooze flow prototype" }, summary: "", output: '{"slug":"art-1","title":"Relay snooze flow prototype","url":"https://claude.ai/artifact/VkyWQTabugmb3LZy5iJmub","version":"v1"}', isError: false, approval: null }),
    item(s, { kind: "tool", name: "mcp__claude-artifacts__publish_files", input: { slug: "art-1", base_version: "v1", files: [] }, summary: "", output: '{"slug":"art-1","url":"https://claude.ai/artifact/VkyWQTabugmb3LZy5iJmub","version":"v2"}', isError: false, approval: null }),
    item(s, { kind: "text", streaming: false, text: "It's published: open it to click through the snooze flow." }),
    item(s, { kind: "turnEnd", outcome: "completed", costUsd: 0.09, durationMs: 48_000, detail: null }),
  ];
}

const VISUAL_SVG = `<svg width="100%" viewBox="0 0 680 260" role="img"><title>How mail reaches the Relay inbox</title><desc>Gmail and Microsoft feed sync, which feeds the inbox.</desc>
<defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M2 1L8 5L2 9" fill="none" stroke="context-stroke" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></marker></defs>
<g class="c-coral"><rect x="40" y="50" width="170" height="56" rx="8" stroke-width="0.5"/><text class="th" x="125" y="70" text-anchor="middle" dominant-baseline="central">Gmail</text><text class="ts" x="125" y="90" text-anchor="middle" dominant-baseline="central">Google API</text></g>
<g class="c-blue"><rect x="40" y="150" width="170" height="56" rx="8" stroke-width="0.5"/><text class="th" x="125" y="170" text-anchor="middle" dominant-baseline="central">Microsoft</text><text class="ts" x="125" y="190" text-anchor="middle" dominant-baseline="central">School and work</text></g>
<g class="c-purple"><rect x="280" y="100" width="150" height="56" rx="8" stroke-width="0.5"/><text class="th" x="355" y="120" text-anchor="middle" dominant-baseline="central">Relay sync</text><text class="ts" x="355" y="140" text-anchor="middle" dominant-baseline="central">Tauri backend</text></g>
<g class="c-teal"><rect x="500" y="100" width="140" height="56" rx="8" stroke-width="0.5"/><text class="th" x="570" y="120" text-anchor="middle" dominant-baseline="central">Unified inbox</text><text class="ts" x="570" y="140" text-anchor="middle" dominant-baseline="central">React UI</text></g>
<path d="M210 78 L245 78 L245 118 L278 118" class="arr" fill="none" marker-end="url(#arrow)"/>
<path d="M210 178 L245 178 L245 138 L278 138" class="arr" fill="none" marker-end="url(#arrow)"/>
<line x1="430" y1="128" x2="498" y2="128" class="arr" marker-end="url(#arrow)"/>
</svg>`;

const VISUAL_MERMAID = `<div id="mm"></div>
<script type="module">
import mermaid from 'https://esm.sh/mermaid@11/dist/mermaid.esm.min.mjs';
const dark = document.documentElement.dataset.mode === 'dark';
mermaid.initialize({ startOnLoad: false, theme: 'base', themeVariables: { darkMode: dark, fontSize: '13px', lineColor: dark ? '#9a9a9a' : '#727272', textColor: dark ? '#c0c0c0' : '#3d3d3d' } });
const { svg } = await mermaid.render('mm-svg', \`flowchart LR
  A[Open message] --> B{Needs reply?}
  B -->|Yes| C[Draft reply]
  B -->|No| D[Archive]
  C --> E[Send]\`);
document.getElementById('mm').innerHTML = svg;
</script>`;

const VISUAL_MOCKUP = `<h2 class="sr-only">Inbox mockup</h2>
<div style="background: var(--bg-neutral); border-radius: 12px; padding: 16px;">
  <div style="background: var(--surface-2); border: 0.5px solid var(--border); border-radius: 12px; overflow: hidden;">
    <div style="display:flex; align-items:center; gap:8px; padding: 12px 16px; border-bottom: 0.5px solid var(--border);">
      <i class="ti ti-inbox" style="font-size:18px" aria-hidden="true"></i>
      <span style="font-weight:500; font-size:15px;">Inbox</span>
      <span style="margin-left:auto; font-size:12px; padding:2px 8px; border-radius:var(--radius); background:var(--bg-accent); color:var(--text-accent);">2 unread</span>
    </div>
    <div style="display:flex; flex-direction:column; gap:4px; padding:8px;">
      <div style="display:flex; gap:12px; align-items:center; padding:10px 12px; border-radius:10px; background:var(--fill-ghost-selected);">
        <div style="width:32px;height:32px;border-radius:50%;background:var(--bg-accent);color:var(--text-accent);display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:500;">MR</div>
        <div style="flex:1;min-width:0;"><div style="font-size:14px;font-weight:500;">Maya Rodriguez</div><div style="font-size:13px;color:var(--text-secondary);">Design review moved to Thursday</div></div>
        <span style="font-size:12px;color:var(--text-muted);">9:41</span>
      </div>
      <div style="display:flex; gap:12px; align-items:center; padding:10px 12px; border-radius:10px;">
        <div style="width:32px;height:32px;border-radius:50%;background:var(--bg-success);color:var(--text-success);display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:500;">CS</div>
        <div style="flex:1;min-width:0;"><div style="font-size:14px;font-weight:500;">Course staff</div><div style="font-size:13px;color:var(--text-secondary);">Assignment 4 grades are posted</div></div>
        <span style="font-size:12px;color:var(--text-muted);">Yesterday</span>
      </div>
    </div>
    <div style="display:flex; gap:8px; padding:12px 16px; border-top:0.5px solid var(--border);">
      <button><i class="ti ti-arrow-back-up" aria-hidden="true"></i> Reply</button>
      <button><i class="ti ti-archive" aria-hidden="true"></i> Archive</button>
    </div>
  </div>
</div>`;

/** The Claude app's "Allow bypass permissions mode", off as it starts. */
let bypassAllowed = false;

const items: Record<string, AgentItem[]> = {
  s10: previewSample(),
  s6: styleSample(),
  s1: [
    item("s1", { kind: "user", text: "The Chats tab in the sidebar should show how many unread chats there are, like Tasks does." }),
    item("s1", { kind: "text", streaming: false, text: "I'll look at how the Tasks badge works first, then add the same for Chats." }),
    tool("s1", "Grep", { pattern: "SidebarMenuBadge" }, "SidebarMenuBadge", "src/components/app-sidebar.tsx:327\nsrc/components/ui/sidebar.tsx:612"),
    tool("s1", "Read", { file_path: "src/components/app-sidebar.tsx" }, "src/components/app-sidebar.tsx", "(412 lines)"),
    tool("s1", "Edit", { file_path: "src/components/app-sidebar.tsx", old_string: "<span>All chats</span>", new_string: "<span>All chats</span>\n{allUnread > 0 && <SidebarMenuBadge>{allUnread}</SidebarMenuBadge>}" }, "src/components/app-sidebar.tsx", "Edited", { requestId: "r0", state: "allowed", answers: null, message: null }),
    tool("s1", "Bash", { command: "npm run typecheck" }, "npm run typecheck", "> relay@2.1.0 typecheck\n> tsc --noEmit\n", { requestId: "r00", state: "allowed", answers: null, message: null }),
    item("s1", { kind: "text", streaming: false, text: "Checking it in the browser:" }),
    // Browser steps, worded as the Claude app words them; the screenshot shows as a thumbnail.
    tool("s1", "mcp__Claude_Browser__resize_window", { width: 1300, height: 850 }, "", "Viewport set to 1300x850 on this tab."),
    tool("s1", "mcp__Claude_Browser__javascript_tool", { action: "javascript_exec", text: "document.title" }, "", '"Relay"\n\nTab Context:\n- Executed on tabId: seed\n- Available tabs:\n  • tabId seed: "Relay" ("http://localhost:1420/")'),
    item("s1", { kind: "tool", name: "mcp__Claude_Browser__computer", input: { action: "screenshot" }, summary: "", output: "", isError: false, approval: null, images: [SAMPLE_SHOT] }),
    item("s1", {
      kind: "tool", name: "mcp__ccd_turn__wrap_up", summary: "", output: "", isError: false, approval: null,
      input: {
        recap: "The Chats tab shows an unread badge, and muted chats don't count. Type check passes; nothing is committed.",
        ask: "Commit it now?",
        actions: [{ action: "commit" }, { label: "Not yet" }],
      },
    }),
    item("s1", {
      kind: "text", streaming: false,
      text: "Done. **All chats** now shows a badge with the unread count:\n\n- It uses `unreadChats(tg.chats, null)`, so muted chats don't count, as in Telegram.\n- Folders already had counts, so nothing changed there.\n\n```tsx\n{allUnread > 0 && <SidebarMenuBadge>{allUnread}</SidebarMenuBadge>}\n```\n\nType check passes.",
    }),
    item("s1", { kind: "turnEnd", outcome: "completed", costUsd: 0.42, durationMs: 48_000, detail: null }),
    item("s1", {
      kind: "changes", snapshots: { from: "a".repeat(40), to: "b".repeat(40) },
      files: [
        { path: "src/components/app-sidebar.tsx", added: 5, removed: 2 },
        { path: "src/lib/unread.ts", added: 6, removed: 0, created: true },
      ],
    }),
  ],
  s2: [
    item("s2", { kind: "user", text: "Calendar sync skips recurring events that were moved. Can you find out why?" }),
    item("s2", { kind: "text", streaming: false, text: "Let me check how moved occurrences are stored, and run the calendar tests." }),
    tool("s2", "Read", { file_path: "src-tauri/src/calendar.rs" }, "src-tauri/src/calendar.rs", "(689 lines)"),
    tool("s2", "Bash", { command: "cd src-tauri && cargo test calendar", description: "Run the calendar tests" }, "cd src-tauri && cargo test calendar", null,
      { requestId: "r2", state: "pending", answers: null, message: null }),
  ],
  s3: [
    item("s3", { kind: "user", text: "Help me choose an accent colour for the sidebar's active item." }),
    tool("s3", "AskUserQuestion", {
      questions: [{
        question: "Which direction should the accent go?", header: "Accent", multiSelect: false,
        options: [
          { label: "Warm", description: "Amber or coral: friendly, stands out on grey" },
          { label: "Cool", description: "Teal or blue: calm, matches the mail colours" },
          { label: "Neutral", description: "Near-black in light mode, near-white in dark" },
        ],
      }],
    }, "Which direction should the accent go?", null, { requestId: "r3", state: "pending", answers: null, message: null }),
  ],
  s5: [
    item("s5", { kind: "user", text: "The video player in Bookmarks needs a floating control bar." }),
    item("s5", { kind: "text", streaming: false, text: "Added a control bar that fades in on hover, with play, scrub and mute." }),
    // Then, still working on it in the Claude app (busyElsewhere): its own task list, and a command under way.
    item("s5", { kind: "user", text: "Now add keyboard shortcuts for it." }),
    tool("s5", "mcp__ccd_turn__update_plan", { items: [
      { content: "Find the player's key handling", status: "completed" },
      { content: "Add Space, J/K/L and M", status: "in_progress" },
      { content: "Check it in the preview", status: "pending" },
    ], scope: "continuation" }, "", "Plan shown (3 steps)."),
    tool("s5", "Edit", { file_path: "src/components/bookmarks/video-player.tsx", old_string: "onKeyDown={undefined}", new_string: "onKeyDown={onKey}" }, "src/components/bookmarks/video-player.tsx", null),
  ],
  s4: [
    item("s4", { kind: "user", text: "Plan how sessions could each run in their own git worktree." }),
    tool("s4", "Read", { file_path: "docs/plans/claude-in-relay.md" }, "docs/plans/claude-in-relay.md", "(170 lines)"),
    tool("s4", "ExitPlanMode", {
      plan: "## Worktrees per session\n\n1. **New session dialog** gets a *Work on a new branch* switch.\n2. On start, run `git worktree add ../relay-worktrees/<slug> -b claude/<slug>`.\n3. The session's process runs in that folder.\n4. **Changes panel** lists `git status` and diffs for it.\n5. Deleting the session offers to remove the worktree.\n\nRisk: `node_modules` isn't shared, so each worktree needs `npm ci` once.",
    }, "Plan ready for review", null, { requestId: "r4", state: "pending", answers: null, message: null }),
  ],
};

const subs = new Set<(e: AgentEvent) => void>();
const emit = (e: AgentEvent) => subs.forEach((cb) => cb(e));

export function mockAgentEvents(cb: (e: AgentEvent) => void): () => void {
  subs.add(cb);
  return () => void subs.delete(cb);
}

const find = (id: unknown) => sessions.find((s) => s.id === id)!;
const patch = (id: string, p: Partial<AgentSession>) => {
  const s = find(id);
  Object.assign(s, p, { updatedAt: Date.now() });
  emit({ type: "session", session: { ...s } });
};
const push = (sessionId: string, body: Record<string, unknown>, id?: string) => {
  const it = item(sessionId, body, id);
  (items[sessionId] ??= []).push(it);
  emit({ type: "item", sessionId, item: { ...it } });
  return it;
};
const replace = (sessionId: string, it: AgentItem) => {
  const list = items[sessionId];
  const i = list.findIndex((x) => x.id === it.id);
  if (i >= 0) list[i] = it;
  emit({ type: "item", sessionId, item: { ...it } });
};

const timers = new Map<string, number>();

/** Streams `text` in word by word as item `msg`, then calls `done`. */
function stream(sessionId: string, msg: AgentItem, text: string, done: () => void, wait = 600) {
  const words = text.split(/(?<= )/);
  let n = 0;
  const tick = () => {
    if (n < words.length) {
      const word = words[n++];
      (msg as { text: string }).text += word;
      emit({ type: "delta", sessionId, itemId: msg.id, text: word });
      timers.set(sessionId, window.setTimeout(tick, 45));
      return;
    }
    done();
  };
  timers.set(sessionId, window.setTimeout(tick, wait));
}

/** A finished task-list call (Claude Code's TaskCreate / TaskUpdate), as the real backend sends one. */
const taskCall = (sessionId: string, name: string, input: Record<string, unknown>, output: string) =>
  push(sessionId, { kind: "tool", name, input, summary: "", output, isError: false, approval: null });
let taskIds = 0;

/** A task list, then thinking that streams in and folds away, a command that runs, then the reply. */
function replyWithThinking(sessionId: string, text: string) {
  patch(sessionId, { live: true, running: true });
  const tasks = [
    ["Read the request", "Reading the request"],
    ["Run the type check", "Running the type check"],
    ["Write the reply", "Writing the reply"],
  ].map(([subject, activeForm]) => {
    const id = String(++taskIds);
    taskCall(sessionId, "TaskCreate", { subject, description: subject, activeForm }, `Task #${id} created successfully: ${subject}`);
    return id;
  });
  const set = (i: number, status: string) => taskCall(sessionId, "TaskUpdate", { taskId: tasks[i], status }, `Updated task #${tasks[i]} status`);
  set(0, "in_progress");
  const started = Date.now();
  const thought = push(sessionId, { kind: "thinking", text: "", streaming: true, durationMs: null });
  const thinking =
    "This is the browser preview, so there's no Claude to send this to. I'll show what a real turn looks like instead: my thinking streams in here, then I run a command, then the reply streams in below.";
  stream(sessionId, thought, thinking, () => {
    replace(sessionId, { ...thought, streaming: false, durationMs: Date.now() - started } as AgentItem);
    set(0, "completed");
    set(1, "in_progress");
    // A moment between steps, where the live line shows the task Claude is on.
    timers.set(sessionId, window.setTimeout(() => {
      const cmd = push(sessionId, { kind: "tool", name: "Bash", input: { command: "npm run typecheck" }, summary: "npm run typecheck", output: null, isError: false, approval: null });
      timers.set(sessionId, window.setTimeout(() => {
        replace(sessionId, { ...cmd, output: "> tsc --noEmit\n\n\u001b[32m✓\u001b[0m No errors" } as AgentItem);
        set(1, "completed");
        set(2, "in_progress");
        reply(sessionId, text, () => set(2, "completed"));
      }, 1800));
    }, 1500));
  }, 400);
}

/** Streams `text` in as a reply, then ends the turn. */
function reply(sessionId: string, text: string, done?: () => void) {
  patch(sessionId, { live: true, running: true });
  const msg = push(sessionId, { kind: "text", text: "", streaming: true });
  const words = text.split(/(?<= )/);
  let n = 0;
  const tick = () => {
    if (n < words.length) {
      const word = words[n++];
      // Kept on the stored copy too, so Stop keeps what has arrived, as the real backend does.
      (msg as { text: string }).text += word;
      emit({ type: "delta", sessionId, itemId: msg.id, text: word });
      timers.set(sessionId, window.setTimeout(tick, 45));
      return;
    }
    replace(sessionId, { ...msg, text, streaming: false } as AgentItem);
    done?.();
    push(sessionId, { kind: "turnEnd", outcome: "completed", costUsd: 0.03, durationMs: words.length * 45, detail: null });
    patch(sessionId, { running: false });
  };
  timers.set(sessionId, window.setTimeout(tick, 600));
}

const delay = <T,>(v: T, ms = 80) => new Promise<T>((r) => setTimeout(() => r(v), ms));

const mockCli = (cli: AgentCli, updated: boolean): AgentCliStatus =>
  cli === "codex"
    ? { found: true, path: "C:\\Users\\you\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe", version: `codex-cli ${updated ? "0.180.0" : "0.179.0"}`, updatedBy: "relay", error: null }
    : { found: true, path: "C:\\Users\\you\\.local\\bin\\claude.exe", version: `${updated ? "2.1.332" : "2.1.330"} (Claude Code)`, updatedBy: "relay", error: null };

export async function mockAgent<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const sid = args.sessionId as string;
  switch (cmd) {
    case "agent_cli_status":
      return delay(mockCli(args.cli as AgentCli, false)) as Promise<T>;
    case "agent_cli_latest":
      return delay(args.cli === "codex" ? "0.180.0" : "2.1.332", 800) as Promise<T>;
    case "agent_cli_update":
      return delay(mockCli(args.cli as AgentCli, true), 2000) as Promise<T>;
    case "agent_projects":
      return delay([...projects]) as Promise<T>;
    case "agent_add_project": {
      const path = String(args.path);
      const p = { id: `p${projects.length + 1}`, name: path.split(/[\\/]/).pop() || path, path, createdAt: Date.now() };
      projects.push(p);
      return delay(p) as Promise<T>;
    }
    case "agent_remove_project": {
      const i = projects.findIndex((p) => p.id === args.id);
      if (i >= 0) projects.splice(i, 1);
      return delay(undefined) as Promise<T>;
    }
    case "agent_sessions":
      return delay(sessions.map((s) => ({ ...s }))) as Promise<T>;
    case "agent_new_session": {
      const s = session(`s${sessions.length + 1}-${Date.now()}`, args.projectId as string, "", 0, {
        started: false, mode: args.mode as AgentMode, plan: Boolean(args.plan), model: null, effort: null,
        provider: args.provider === "codex" || args.provider === "gemini" ? args.provider : "claude",
      });
      sessions.unshift(s);
      items[s.id] = [];
      return delay({ ...s }) as Promise<T>;
    }
    case "agent_warm":
    case "agent_warm_new":
      return delay(undefined) as Promise<T>;
    case "agent_set_provider": {
      const s = sessions.find((x) => x.id === sid);
      if (!s) throw new Error("No such session.");
      s.provider = args.provider === "codex" || args.provider === "gemini" ? args.provider : "claude";
      if (s.provider !== "claude") s.plan = false;
      return delay({ ...s }) as Promise<T>;
    }
    case "agent_session_context": {
      // A Claude session's /context breakdown, or Codex's single total; read after a moment, as the backend does.
      const s = sessions.find((x) => x.id === sid);
      if (!s || !s.started) return delay(null) as Promise<T>;
      const context = mockContext(s);
      s.context = context;
      return delay(context, 900) as Promise<T>;
    }
    case "agent_connections": {
      const at = Date.now();
      const h = 3_600_000;
      return delay([
        { provider: "claude", path: "C:\\Users\\you\\.local\\bin\\claude.exe", version: "2.1.330", signedIn: true, account: "you@example.com", plan: "Pro", error: null,
          usage: { at: at - 12 * 60_000, windows: [
            { label: "5-hour limit", used: 71, resetsAt: at + 2.2 * h },
            { label: "Weekly limit", used: 14, resetsAt: at + 4.5 * 24 * h },
          ] } },
        { provider: "codex", path: "C:\\Program Files\\WindowsApps\\OpenAI.Codex\\app\\resources\\codex.exe", version: "0.177.0-alpha.2.1", signedIn: true, account: "you@example.com", plan: "Plus", error: null,
          usage: { at, windows: [
            { label: "5-hour limit", used: 86, resetsAt: at + 0.9 * h },
            { label: "Weekly limit", used: 3, resetsAt: at + 6 * 24 * h },
          ] } },
        { provider: "gemini", path: "C:\\Users\\you\\AppData\\Local\\agy\\bin\\agy.exe", version: "1.6.1", signedIn: true, account: "you@gmail.com", plan: null, error: null,
          usage: { at, windows: [{ label: "Weekly limit", used: 3, resetsAt: at + 6 * 24 * h }] } },
      ], 700) as Promise<T>;
    }
    case "agent_claude_models": {
      const m = (id: string, isDefault = false) => ({ id, label: id, efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: null, isDefault });
      return delay([m("claude-opus-5-6", true), m("claude-fable-5-2"), m("claude-sonnet-5-6"), m("claude-haiku-5-5")]) as Promise<T>;
    }
    case "agent_gemini_models": {
      const steps = ["low", "medium", "high", "xhigh"];
      const m = (id: string, label: string, isDefault = false) => ({ id, label, efforts: steps, defaultEffort: "high", isDefault });
      return delay([m("gemini-helium", "Gemini Helium", true), m("gemini-4-hydrogen", "Gemini Hydrogen")]) as Promise<T>;
    }
    case "agent_codex_models": {
      const steps = ["low", "medium", "high", "xhigh", "max", "ultra"];
      const m = (id: string, label: string, efforts = steps, isDefault = false) => ({ id, label, efforts, defaultEffort: "medium", isDefault });
      return delay([m("gpt-6.2-sol", "GPT-6.2 Sol", steps, true), m("gpt-6.2-astra", "GPT-6.2 Astra"), m("gpt-6-luna", "GPT-6 Luna", steps.slice(0, 5))]) as Promise<T>;
    }
    case "agent_items":
      return delay({ items: (items[sid] ?? []).map((x) => ({ ...x })), missing: GONE.includes(sid) }) as Promise<T>;
    case "agent_deleted_elsewhere":
      return delay((args.sessionIds as string[]).filter((id) => GONE.includes(id))) as Promise<T>;
    case "agent_send": {
      const text = String(args.text);
      const images = (args.images as string[] | null) ?? null;
      push(sid, { kind: "user", text, images });
      const s = find(sid);
      if (!s.title) patch(sid, { title: text.split("\n")[0].slice(0, 60) });
      replyWithThinking(sid, "This is the browser preview, so no Claude is running here. In the desktop app (`npm run app`) this message goes to Claude Code on your PC, and its reply streams in **just like this**.");
      return delay(undefined) as Promise<T>;
    }
    case "agent_stop": {
      clearTimeout(timers.get(sid));
      const list = items[sid] ?? [];
      const last = list[list.length - 1];
      if (last?.kind === "text" && last.streaming) replace(sid, { ...last, streaming: false });
      push(sid, { kind: "turnEnd", outcome: "stopped", costUsd: 0.01, durationMs: 900, detail: null });
      patch(sid, { running: false });
      return delay(undefined) as Promise<T>;
    }
    case "agent_answer": {
      const answer = args.answer as AgentAnswer;
      const it = (items[sid] ?? []).find((x) => x.kind === "tool" && x.approval?.requestId === args.requestId);
      if (it && it.kind === "tool" && it.approval) {
        replace(sid, {
          ...it,
          approval: { ...it.approval, state: answer.allow ? "allowed" : "denied", answers: answer.answers ?? null, message: answer.message ?? null },
          output: answer.allow && it.name === "Bash" ? "running 4 tests\ntest result: ok. 4 passed; 0 failed" : it.output,
        });
        const s = find(sid);
        patch(sid, { waiting: Math.max(0, s.waiting - 1), ...(it.name === "ExitPlanMode" && answer.allow ? { plan: false } : {}) });
        const picked = answer.answers ? Object.values(answer.answers).join(", ") : "";
        reply(sid, !answer.allow
          ? `Understood, I won't do that.${answer.message ? ` You said: "${answer.message}".` : ""}`
          : it.name === "AskUserQuestion" ? `Going with **${picked}**. I'll try two shades of it in light and dark mode.`
          : it.name === "ExitPlanMode" ? "Plan approved. Starting with the new session dialog." : "All 4 calendar tests pass, so the bug is outside them. Next I'll add a test for a moved occurrence.");
      }
      return delay(undefined) as Promise<T>;
    }
    case "agent_set_mode": {
      patch(sid, { mode: args.mode as AgentMode, plan: Boolean(args.plan) });
      return delay({ ...find(sid) }) as Promise<T>;
    }
    case "agent_bypass_allowed":
      return delay(bypassAllowed) as Promise<T>;
    case "agent_set_bypass_allowed":
      bypassAllowed = Boolean(args.on);
      return delay(bypassAllowed) as Promise<T>;
    case "agent_rename_session":
      patch(sid, { title: String(args.title) });
      return delay(undefined) as Promise<T>;
    case "agent_git_diff":
      if (args.turn) return delay({ branch: null, diff: MOCK_TURN_DIFF, folders: [] }) as Promise<T>;
      return delay({ branch: "main", diff: MOCK_DIFF, folders: [{ path: "src-tauri/debug", files: 4886 }] }) as Promise<T>;
    case "agent_read_file":
      return delay(MOCK_FILES[String(args.path)] ?? "") as Promise<T>;
    case "agent_rewind": {
      const list = items[sid] ?? [];
      const at = list.findIndex((x) => x.id === args.itemId);
      if (at < 0) return Promise.reject("That message isn't in the conversation any more.");
      if (args.conversation) {
        list.splice(at);
        emit({ type: "items", sessionId: sid, items: list.map((x) => ({ ...x })) });
      }
      return delay(!!args.code) as Promise<T>;
    }
    case "agent_delete_session": {
      const i = sessions.findIndex((s) => s.id === sid);
      if (i >= 0) {
        const [gone] = sessions.splice(i, 1);
        if (!args.forever) archived.unshift(gone);
      }
      return delay(undefined) as Promise<T>;
    }
    case "agent_importable":
      return delay(importable.map((c) => ({ ...c }))) as Promise<T>;
    case "agent_import": {
      const i = importable.findIndex((c) => c.id === sid);
      if (i < 0) return Promise.reject("That chat isn't there anymore.");
      const [c] = importable.splice(i, 1);
      let p = projects.find((x) => x.path === c.folder);
      if (!p) {
        p = { id: `p${projects.length + 1}`, name: c.folder.split("\\").pop()!, path: c.folder, createdAt: now };
        projects.push(p);
      }
      const s = session(c.id, p.id, c.title, Date.now() - c.updatedAt, {
        provider: c.provider,
        fromClaude: c.provider === "claude",
        origin: c.provider === "codex" ? "Codex app" : "Claude app",
      });
      sessions.push(s);
      return delay({ ...s }) as Promise<T>;
    }
    case "agent_archived_sessions":
      return delay(archived.map((s) => ({ ...s }))) as Promise<T>;
    case "agent_restore_session": {
      const i = archived.findIndex((s) => s.id === sid);
      if (i >= 0) sessions.push(...archived.splice(i, 1));
      return delay(undefined) as Promise<T>;
    }
    default:
      return Promise.reject(`mock: unknown command ${cmd}`);
  }
}
