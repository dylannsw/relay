// How the Claude app words a step, so Relay's lines and group summaries read the same. Claude Code's
// saved file only has the tool's name and input ("mcp__Claude_Browser__computer", {action:
// "screenshot"}); the app turns them into "Captured page" itself. These are its words, taken from
// its own label table (the desktop app's bundle), for the tools it words specially: its browser
// and computer tools, which any MCP server can offer under the same names, and loading tools.

import type { AgentToolItem } from "@/agent/types";

/** A step's words in each state, plus what it acted on ("to 1300 x 850", "on localhost"). */
export type Label = {
  running: string;
  done: string;
  failed: string;
  object?: string;
  /** In a group's summary: the done words without the object, lowercase ("captured page"). */
  word: string;
};

const str = (v: unknown) => (typeof v === "string" ? v : "");

const label = (running: string, done: string, failed: string, object?: string, word?: string): Label => ({
  running,
  done,
  failed,
  object,
  word: (word ?? done).charAt(0).toLowerCase() + (word ?? done).slice(1),
});

const hostOf = (url: string) => {
  try {
    return new URL(/^[a-z]+:\/\//i.test(url) ? url : `https://${url}`).hostname || null;
  } catch {
    return null;
  }
};

/** The page a browser tool ran on, from the tab list the browser tools add to their result. */
const tabHost = (output: string | null) => {
  const url = /Executed on tabId[\s\S]*?\("(https?:\/\/[^"]+)"\)/.exec(output ?? "")?.[1];
  return url ? hostOf(url) : null;
};

/** Text shown in quotes, cut short as the app does. */
const clip = (s: string, max = 24) => (s.length > max ? `${s.slice(0, max)}…` : s);

/** The tool's own name, without its server: "computer" from "mcp__Claude_Browser__computer". */
export const shortName = (name: string) => (name.startsWith("mcp__") ? (name.split("__").pop() ?? name) : name);

/** One browser or computer action (a tool call, or one action of a batch). */
export function actionLabel(tool: string, input: Record<string, unknown>, output: string | null): Label | null {
  const action = tool === "computer" ? str(input.action) : tool;
  switch (action) {
    case "screenshot":
      return label("Capturing page", "Captured page", "Couldn’t capture page");
    case "left_click":
    case "right_click":
    case "double_click":
    case "triple_click":
    case "middle_click":
    case "click":
      return label("Clicking", "Clicked", "Click failed");
    case "type": {
      const text = str(input.text);
      return label(text ? `Typing “${clip(text)}”` : "Typing", "Typed", "Couldn’t type");
    }
    case "key": {
      const keys = str(input.text);
      if (!keys) return label("Pressing key", "Pressed key", "Couldn’t press key");
      return keys.length > 24
        ? label(`Pressing “${keys.slice(0, 24)}...”`, `Pressed “${keys.slice(0, 24)}...”`, `Couldn’t press “${keys.slice(0, 24)}...”`, undefined, "Pressed key")
        : label(`Pressing ${keys}`, `Pressed ${keys}`, `Couldn’t press ${keys}`, undefined, "Pressed key");
    }
    case "scroll": {
      const dir = str(input.scroll_direction);
      return dir
        ? label(`Scrolling ${dir}`, `Scrolled ${dir}`, "Couldn’t scroll")
        : label("Scrolling", "Scrolled", "Couldn’t scroll");
    }
    case "scroll_to":
      return label("Scrolling to element", "Scrolled to element", "Couldn’t scroll to element");
    case "wait": {
      const n = Number(input.duration);
      if (!n) return label("Waiting", "Waited", "Couldn’t wait");
      const secs = `${n} ${n === 1 ? "second" : "seconds"}`;
      return label(`Waiting ${secs}`, `Waited ${secs}`, "Couldn’t wait", undefined, "Waited");
    }
    case "left_click_drag":
      return label("Dragging", "Dragged", "Couldn’t drag");
    case "zoom":
      return label("Zooming in", "Zoomed in", "Couldn’t zoom in");
    case "hover":
      return label("Hovering", "Hovered", "Couldn’t hover");
    case "find": {
      const q = str(input.query);
      return q ? label(`Finding “${clip(q)}”`, `Found “${clip(q)}”`, `Couldn’t find “${clip(q)}”`, undefined, "Found") : label("Finding", "Found", "Couldn’t find");
    }
    case "read_page":
      return input.filter === "interactive"
        ? label("Reading page (interactive)", "Read page (interactive)", "Couldn’t read page")
        : label("Reading page", "Read page", "Couldn’t read page");
    case "get_page_text":
      return label("Reading page text", "Read page text", "Couldn’t read page text");
    case "form_input":
      return label("Filling in a field", "Filled in a field", "Couldn’t fill in a field");
    case "navigate": {
      const url = str(input.url).toLowerCase();
      if (url === "back") return label("Going back", "Went back", "Couldn’t go back");
      if (url === "forward") return label("Going forward", "Went forward", "Couldn’t go forward");
      const host = hostOf(str(input.url));
      return host ? label(`Opening ${host}`, `Opened ${host}`, `Couldn’t open ${host}`, undefined, "Opened browser") : label("Opening a page", "Opened a page", "Couldn’t open the page");
    }
    case "preview_start": {
      const host = input.url && !input.name ? hostOf(str(input.url)) : null;
      return host
        ? label(`Opening ${host}`, `Opened ${host}`, `Couldn’t open ${host}`, undefined, "Opened browser")
        : label("Starting preview", "Started preview", "Couldn’t start preview");
    }
    case "javascript_tool": {
      const host = tabHost(output);
      return label("Running page script", "Ran page script", "Page script failed", host ? `on ${host}` : undefined);
    }
    case "read_console_messages":
      return label("Reading console", "Read console", "Couldn’t read console");
    case "read_network_requests":
      return label("Reading network activity", "Read network activity", "Couldn’t read network activity");
    case "resize_window": {
      const w = Number(input.width);
      const h = Number(input.height);
      const to = w && h ? `to ${w} x ${h}` : str(input.preset) ? `to ${str(input.preset)}` : undefined;
      return label("Resizing browser", "Resized browser", "Couldn’t resize browser", to);
    }
    case "tabs_context":
    case "tabs_context_mcp":
      return label("Checking tabs", "Checked tabs", "Couldn’t check tabs");
    case "tabs_create":
    case "tabs_create_mcp":
      return label("Opening tab", "Opened tab", "Couldn’t open tab");
    case "tabs_select":
      return label("Switching tabs", "Switched tabs", "Couldn’t switch tabs");
    case "tabs_close":
    case "tabs_close_mcp":
      return label("Closing tab", "Closed tab", "Couldn’t close tab");
    case "upload_image":
      return label("Uploading image", "Uploaded image", "Couldn’t upload image");
    case "file_upload":
      return label("Uploading file", "Uploaded file", "Couldn’t upload file");
    case "gif_creator":
      return label("Creating GIF", "Created GIF", "Couldn’t create GIF");
  }
  return null;
}

const BATCHES = new Set(["browser_batch", "computer_batch", "batch"]);

/** A batch's actions, each as its tool and input. */
export function batchActions(item: AgentToolItem): { name: string; input: Record<string, unknown> }[] | null {
  if (!item.name.startsWith("mcp__") || !BATCHES.has(shortName(item.name))) return null;
  const actions = item.input?.actions;
  if (!Array.isArray(actions)) return null;
  return actions.map((a) => ({ name: str(a?.name), input: (a?.input ?? {}) as Record<string, unknown> }));
}

// Commands, as the Claude app words them: never the whole command on the line (it shows when the
// step opens). Claude's own description of it when there is one, its first word turned to
// "-ing" and past ("Show working tree status" → "Showing working tree status"); otherwise the
// command's first plain words ("Running git status", "Ran grep … items.tsx"), or a lone program
// that goes on past them as "a “node” command".

/** Verbs a description can start with, and their past where it isn't just "-ed". */
const VERB_PAST: Record<string, string> = {
  add: "", apply: "", build: "built", bump: "", call: "", capture: "", check: "", clean: "", clear: "", clone: "",
  close: "", commit: "", compare: "", compile: "", configure: "", convert: "", copy: "", count: "", create: "",
  decode: "", delete: "", deploy: "", diff: "", disable: "", download: "", drop: "", dump: "", enable: "",
  encode: "", export: "", extract: "", fetch: "", filter: "", find: "found", fix: "", format: "", generate: "",
  get: "got", grep: "", import: "", inspect: "", install: "", kill: "", launch: "", lint: "", list: "", load: "",
  locate: "", look: "", make: "made", measure: "", merge: "", move: "", open: "", parse: "", peek: "", ping: "",
  print: "", probe: "", pull: "", push: "", query: "", read: "read", rebase: "", rebuild: "rebuilt", record: "",
  reload: "", remove: "", rename: "", render: "", reset: "reset", restart: "", restore: "", revert: "", run: "ran",
  save: "", scan: "", search: "", see: "saw", send: "sent", set: "set", show: "", sort: "", stage: "", start: "",
  stash: "", stop: "", switch: "", sync: "", tag: "", take: "took", test: "", touch: "", trace: "", try: "",
  type: "", uninstall: "", unzip: "", update: "", upgrade: "", upload: "", validate: "", verify: "", view: "",
  wait: "", watch: "", write: "wrote", zip: "",
};
/** Verbs that double their last letter: "running", "stopped". */
const DOUBLES = new Set(["run", "stop", "get", "set", "drop", "commit", "bump", "zip", "unzip", "tag", "ship", "plan", "grep", "diff"]);

const ing = (v: string) =>
  v.endsWith("ie") ? `${v.slice(0, -2)}ying`
  : /[^aeiouy]e$/.test(v) || v.endsWith("ue") ? `${v.slice(0, -1)}ing`
  : DOUBLES.has(v) && !v.endsWith("ff") ? `${v}${v.at(-1)}ing`
  : `${v}ing`;
const past = (v: string) =>
  VERB_PAST[v] ? VERB_PAST[v]
  : v.endsWith("e") ? `${v}d`
  : /[^aeiou]y$/.test(v) ? `${v.slice(0, -1)}ied`
  : DOUBLES.has(v) && !v.endsWith("ff") ? `${v}${v.at(-1)}ed`
  : `${v}ed`;

/** A description in both tenses, when its first word is a verb we know ("Type-check" too). */
function describe(text: string): { running: string; done: string; base: string } | null {
  const m = /^(\S+)([\s\S]*)$/.exec(text.trim());
  if (!m) return null;
  const [, word, rest] = m;
  const parts = word.split("-");
  const verb = parts[parts.length - 1].toLowerCase();
  if (!(verb in VERB_PAST) || /^\s+of\s/.test(rest)) return null;
  const head = parts.slice(0, -1).join("-");
  const form = (v: string) => {
    const w = head ? `${head}-${v}` : v;
    return /^[A-Z]/.test(word) ? w.charAt(0).toUpperCase() + w.slice(1) : w;
  };
  return { running: form(ing(verb)) + rest, done: form(past(verb)) + rest, base: word.toLowerCase() + rest };
}

/** Programs a command line reads as "a “node” command" when it goes on past its name. */
const PROGRAMS = new Set([
  "node", "npm", "npx", "pnpm", "yarn", "bun", "deno", "python", "python3", "py", "pip", "cargo", "rustc", "go",
  "git", "gh", "tsc", "vite", "curl", "wget", "powershell", "pwsh", "cmd", "bash", "sh", "ffmpeg", "ffprobe",
  "docker", "make", "java", "dotnet", "awk", "sed", "eslint", "rg", "ls", "rm", "mv",
]);
/** Programs whose line names the file they look at: "grep … items.tsx". */
const NAMES_FILE = new Set(["grep", "rg", "cat", "head", "tail", "sed", "awk", "wc", "less"]);
const PLAIN = /^[\w./:@=+,%~]+$/;

/** A command's line words, without its flags, quotes or later lines. */
function commandWords(command: string): { verb: string; meta: string } {
  const lines = command.trim().split("\n");
  const line = lines[0].replace(/^(?:cd +(?:'[^']*'|"[^"]*"|[\w./~:+,%\\-]+) *(?:&&|;) *)+(?=\S)/, "");
  const words = line.split(/ +/).filter(Boolean);
  const shown: string[] = [];
  for (const w of words) {
    if (shown.length === 4 || !PLAIN.test(w)) break;
    shown.push(w);
  }
  if (!shown.length) return { verb: "command", meta: "a command" };
  const cut = shown.length < words.length || lines.length > 1;
  if (!cut) return { verb: "", meta: shown.join(" ") };
  const program = shown[0];
  // One command (no pipes or chains outside quotes) that runs on past its program's name.
  const single = !/[|;&]/.test(line.replace(/'[^']*'|"[^"]*"/g, "")) && lines.length === 1;
  if (shown.length === 1 && PROGRAMS.has(program) && single) {
    const an = /^(?:awk|eslint|ls|mv|npm|npx|rg|rm)$/.test(program) ? "an" : "a";
    return { verb: "", meta: `${an} “${program}” command` };
  }
  if (NAMES_FILE.has(program) && lines.length === 1) {
    const first = line.split(/ *[|;&]+ */)[0].split(/ +/);
    const file = [...first].reverse().find((w) => /^[\w./\\~-]+\.\w+$/.test(w) && !w.startsWith("-"));
    if (file) return { verb: "", meta: `${shown.join(" ")} … ${file.split(/[\\/]/).pop()}` };
  }
  return { verb: "", meta: `${shown.join(" ")}…` };
}

/** A Bash or PowerShell step's words. */
function commandLabel(input: Record<string, unknown>): Label {
  const description = str(input.description).trim();
  if (description) {
    const d = describe(description);
    return d
      ? { running: d.running, done: d.done, failed: `Failed to ${d.base}`, word: "ran a command" }
      : { running: description, done: description, failed: `Failed: ${description}`, word: "ran a command" };
  }
  const { meta } = commandWords(str(input.command));
  return { running: `Running ${meta}`, done: `Ran ${meta}`, failed: `Failed to run ${meta}`, word: "ran a command" };
}

/** The Claude app's words for this step, or null for a tool it doesn't word specially. */
export function appLabel(item: AgentToolItem): Label | null {
  if (item.name === "ToolSearch") return label("Loading tools", "Loaded tools", "Couldn’t load tools");
  // The Claude app's visuals read their style guide first.
  if (item.name === "mcp__visualize__read_me") return label("Reading visual guidelines", "Read visual guidelines", "Couldn’t read visual guidelines");
  if (item.name === "Bash" || item.name === "PowerShell") return commandLabel(item.input ?? {});
  if (!item.name.startsWith("mcp__")) return null;
  const actions = batchActions(item);
  if (actions) {
    // Each action once, as the app lists a batch: "Clicked, typed in 2 steps".
    const words = summaryText(summarize(actions.map((a) => ({ words: actionLabel(a.name, a.input, null)?.word ?? "used a tool", times: 1, n: 1, failed: 0 }))));
    const steps = `in ${actions.length} ${actions.length === 1 ? "step" : "steps"}`;
    return words
      ? label(`${words} ${steps}`, `${words} ${steps}`, "Couldn’t perform browser actions")
      : label("Performing browser actions", "Performed browser actions", "Couldn’t perform browser actions");
  }
  return actionLabel(shortName(item.name), item.input ?? {}, item.output);
}

/**
 * One kind of step in a group's summary: its words ("ran 3 commands", "edited"), the files it
 * touched when they're few enough to name (in place of "2 files"), how many times it was done when its
 * words don't count (repeats say "N times"), the steps it covers, and how many failed.
 */
export type Part = { words: string; files?: string[]; times: number; n: number; failed: number };

/** A piece of a summary; a file's name shows brighter, as in the Claude app. */
export type Segment = { text: string; file?: boolean };

/**
 * A run of steps in the app's words: each kind once, in the order it first came; past four kinds,
 * the first three and "and N more actions" (N counting steps, not kinds). A kind with failures
 * says so in brackets: "ran 6 commands (1 failed)".
 */
export function summarize(parts: Part[]): Segment[] {
  const shown = parts.length >= 5 ? [...parts.slice(0, 3).map(phrase), [{ text: `and ${more(parts.slice(3))}` }]] : parts.map(phrase);
  const out = shown.flatMap((segs, i) => (i ? [{ text: ", " }, ...segs] : segs));
  if (out[0]) out[0] = { ...out[0], text: out[0].text.charAt(0).toUpperCase() + out[0].text.slice(1) };
  return out;
}

/** A summary as plain text. */
export const summaryText = (segs: Segment[]) => segs.map((s) => s.text).join("");

const more = (rest: Part[]) => {
  const n = rest.reduce((s, p) => s + p.n, 0);
  const failed = rest.reduce((s, p) => s + p.failed, 0);
  return `${n} more ${n === 1 ? "action" : "actions"}${failed ? ` (${failed} failed)` : ""}`;
};

function phrase(p: Part): Segment[] {
  const tail = (p.times > 1 ? ` ${p.times} times` : "") + (p.failed ? ` (${p.failed} failed)` : "");
  return p.files
    ? [{ text: `${p.words} ` }, ...p.files.flatMap((f, i) => [...(i ? [{ text: " and " }] : []), { text: f, file: true }]), ...(tail ? [{ text: tail }] : [])]
    : [{ text: p.words + tail }];
}
