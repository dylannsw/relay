import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// The app's source leaves ".ts" off its relative imports, as Vite and TypeScript allow; Node needs it.
registerHooks({ resolve(specifier, context, nextResolve) {
  const parent = context.parentURL ?? "";
  if (specifier === "@/shortcuts") return nextResolve(new URL("../src/shortcuts.ts", import.meta.url).href, context);
  const bare = /^\.{1,2}\//.test(specifier) && !/\.[a-z]+$/i.test(specifier);
  return nextResolve(bare && parent.includes("/src/") && !parent.includes("/node_modules/") ? `${specifier}.ts` : specifier, context);
} });
const { toUrl, pageLabel, unlikeTyped } = await import("../src/browser/address.ts");
const { faviconSources } = await import("../src/browser/favicon.ts");
const { encodeSession, decodeSession } = await import("../src/browser/session.ts");

test("a shortcut's binding replays as the key press it came from", async () => {
  const hooks = registerHooks({ resolve: (specifier, context, nextResolve) => specifier === "@/api"
    ? { url: "data:text/javascript,export const api = {};", shortCircuit: true } : nextResolve(specifier, context) });
  try {
    const { eventToKey, keyToEvent } = await import("../src/shortcuts.ts");
    for (const key of ["ctrl+k", "ctrl+shift+k", "ctrl+alt+d", "alt+F4", "ctrl+Space", "ctrl+,", "ctrl++", "ctrl+shift+Tab"]) {
      assert.equal(eventToKey(keyToEvent(key)), key);
    }
  } finally {
    hooks.deregister();
  }
});

test("a key shared by two pages' shortcuts goes to the page showing", async () => {
  const hooks = registerHooks({ resolve: (specifier, context, nextResolve) => specifier === "@/api"
    ? { url: "data:text/javascript,export const api = {};", shortCircuit: true } : nextResolve(specifier, context) });
  const oldWindow = globalThis.window;
  globalThis.window = {};
  try {
    const { bindingProblem, keyToEvent, loadShortcuts, matchShortcut } = await import("../src/shortcuts.ts");
    const press = (page) => matchShortcut(keyToEvent("ctrl+shift+c"), "list", page);
    assert.deepEqual([press("browser"), press("tasks"), press("home"), press()], ["copyLink", "copyTasks", null, null]);
    for (const page of ["browser", "tasks", "home"]) assert.equal(matchShortcut(keyToEvent("ctrl+shift+t"), "list", page), "reopenTab");
    assert.equal(bindingProblem("reopenTab", "ctrl+shift+t"), null);
    assert.equal(bindingProblem("copyLink", "ctrl+shift+c"), null);
    assert.equal(bindingProblem("copyTasks", "ctrl+shift+c"), null);
    assert.match(bindingProblem("copyLink", "ctrl+shift+x"), /Unload other tabs/);
    assert.match(bindingProblem("archive", "ctrl+shift+c"), /Copy page link/);
    // Someone's own binding still wins over a default, wherever it works.
    loadShortcuts({ compose: "ctrl+shift+c" });
    assert.equal(press("browser"), "compose");
    loadShortcuts({});
  } finally {
    globalThis.window = oldWindow;
    hooks.deregister();
  }
});

test("sessions preserve duplicates, selection, queries and fragments", () => {
  const tabs = [
    { url: "https://example.org/a?q=1#x", title: "A" },
    { url: "https://example.org/b", title: "B" },
    { url: "https://example.org/a?q=1#x", title: "A again" },
  ];
  assert.deepEqual(decodeSession(encodeSession(tabs, 1)), { version: 1, tabs, activeIndex: 1 });
});

test("sessions filter invalid URLs before computing selection and reject malformed storage", () => {
  const raw = JSON.stringify({ version: 1, activeIndex: 2, tabs: [
    { url: "about:blank", title: "" }, { url: "https://user:pass@example.org/", title: "bad" },
    { url: "https://example.org/", title: "valid" },
  ] });
  assert.deepEqual(decodeSession(raw), { version: 1, activeIndex: 0, tabs: [{ url: "https://example.org/", title: "valid" }] });
  for (const value of [null, "{", "{}", '{"version":2,"tabs":[]}']) assert.equal(decodeSession(value), null);
  assert.equal(encodeSession([], 0), null);
});

test("favicon candidates are local PNGs and use native and high-density frames", () => {
  const hi = "data:image/png;base64,YWJj";
  const lo = "data:image/png;base64,ZGVm";
  const faviconVariants = { native: lo, nativeSize: 16, originalSize: 64 };
  assert.deepEqual(faviconSources({ favicon: hi, faviconVariants }, 1), { src: lo });
  for (const dpr of [1.1, 1.25, 1.5, 2, 3]) assert.deepEqual(faviconSources({ favicon: hi, faviconVariants }, dpr), { src: hi });
  assert.deepEqual(faviconSources({ favicon: hi }), { src: hi });
  assert.equal(faviconSources({ favicon: "https://example.org/favicon.ico" }), null);
  assert.equal(faviconSources({ favicon: hi, faviconVariants: { ...faviconVariants, native: `${lo} 1x, https://example.org/a` } }).src, hi);
});

test("private addresses, ports and fragments never fall through to search", () => {
  for (const [input, expected] of [
    ["192.168.1.10:3000/project", "https://192.168.1.10:3000/project"],
    ["[::1]:8080", "http://[::1]:8080/"],
    ["example.org#demo", "https://example.org/#demo"],
    ["example.org?key=demo", "https://example.org/?key=demo"],
    ["localhost:1420/", "http://localhost:1420/"],
    ["read later", "https://www.google.com/search?q=read%20later"],
    ["? intranet/demo", "https://www.google.com/search?q=intranet%2Fdemo"],
  ]) assert.equal(toUrl(input), expected);
  for (const input of ["file:///demo", "about:blank", "intranet/demo", "http://user:pass@example.org", "example.net:99999", "name@example.org"])
    assert.equal(toUrl(input), null, input);
});

test("the Library's filter counts whole days, and knows files by their extension", async () => {
  const { sinceOf, fileKind } = await import("../src/library/filter.ts");
  const now = new Date(2026, 11, 30, 15, 20).getTime();
  assert.equal(sinceOf(null, now), null);
  assert.equal(sinceOf("today", now), new Date(2026, 11, 30).getTime());
  assert.equal(sinceOf("week", now), new Date(2026, 11, 24).getTime());
  assert.equal(sinceOf("month", now), new Date(2026, 11, 1).getTime());
  assert.deepEqual(["Scan.PDF", "a.tar.gz", "setup.exe", "clip.mp4", "README", "x.unknown", ".zip"].map(fileKind),
    ["documents", "archives", "apps", "video", undefined, undefined, "archives"]);
});

test("identity distinguishes ports, subdomains, HTTP and internationalized hosts", () => {
  assert.deepEqual(pageLabel("http://www.example.org:8080/", "Page"), {host:"www.example.org:8080", insecure:true, title:"Page"});
  assert.equal(pageLabel("https://b\u00fccher.example", "").host, "xn--bcher-kva.example");
});

test("web documents use their own origin and invalid schemes stay local", () => {
  assert.equal(pageLabel("blob:https://example.org/id", "Document").host, "example.org");
  assert.equal(pageLabel("about:blank", "Title").host, "about:blank");
  assert.equal(toUrl("https://example.org/?key=demo#section"), "https://example.org/?key=demo#section");
  assert.equal(toUrl("javascript:void(0)"), null);
  assert.equal(toUrl("demo.local:9000/path"), "https://demo.local:9000/path");
});

test("command bar opens new tabs, or navigates the tab whose address is edited", async () => {
  // Exercise the real store with a fake native API. Keep the test independent of WebView2.
  const calls = [];
  let nextId = 0;
  const mockedApi = { browser: {
    open: async url => { calls.push(["open", url]); return ++nextId; },
    activate: async (id, focus) => { calls.push(["activate", id, focus]); },
    navigate: async (id, url) => { calls.push(["navigate", id, url]); },
    layout: async () => {},
  } };
  const apiModule = "data:text/javascript," + encodeURIComponent("export const api = globalThis.__relayTestBrowserApi; export const errorText = String;");
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  globalThis.__relayTestBrowserApi = mockedApi;
  const storeUrl = new URL("../src/browser/store.ts", import.meta.url).href;
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    if (context.parentURL === storeUrl || context.parentURL?.endsWith("/src/shortcuts.ts")) {
      if (specifier === "@/api") return { url: apiModule, shortCircuit: true };
      if (specifier === "@/lib/toast-error") return { url: "data:text/javascript,export const toastError = () => {};", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  } });
  try {
    const { openTab, go, newTab, barClosed, focusAddress, pageInFront, browserState, layoutPage } = await import(storeUrl);
    await openTab("https://example.org/");
    focusAddress();
    go("example.com");
    await layoutPage(null); // waits behind the store's ordered native calls
    go("search terms");
    await layoutPage(null);
    assert.deepEqual(browserState().tabs.map(t => t.url), [
      "https://example.org/", "https://example.com/", "https://www.google.com/search?q=search%20terms",
    ]);
    assert.equal(browserState().activeId, 3);
    assert.equal(calls.filter(([action]) => action === "navigate").length, 0);

    // Editing a page's address goes there in its own tab.
    focusAddress();
    assert.equal(browserState().barRequest, "address");
    go("example.net", 3);
    await layoutPage(null);
    assert.deepEqual(calls.filter(([action]) => action === "navigate"), [["navigate", 3, "https://example.net/"]]);
    assert.equal(browserState().tabs.length, 3);
    barClosed(true);
    assert.equal(browserState().barRequest, null);

    // New Tab over a page keeps it in front; from a Relay page the new tab page shows until the bar closes.
    newTab(true);
    assert.equal(pageInFront(browserState())?.id, 3);
    barClosed(false);
    newTab(false);
    assert.equal(pageInFront(browserState()), undefined);
    barClosed(false);
    assert.equal(pageInFront(browserState())?.id, 3);
    await layoutPage(null);
  } finally {
    hooks.deregister();
    delete globalThis.__relayTestBrowserApi;
    if (oldStorage) Object.defineProperty(globalThis, "localStorage", oldStorage);
    else delete globalThis.localStorage;
  }
});

test("restore, tab menu rows and final close go through the real store", async () => {
  const calls = [];
  let nextId = 0;
  const noop = async () => () => {};
  const mockedApi = { browser: {
    open: async url => { calls.push(["open", url]); return ++nextId; },
    activate: async (id, focus) => { calls.push(["activate", id, focus]); },
    close: async id => { calls.push(["close", id]); },
    command: async (id, action) => { calls.push(["command", id, action]); },
    unload: async ids => { calls.push(["unload", ids]); return ids; },
    wake: async id => { calls.push(["wake", id]); },
    layout: async () => {}, setSleep: async () => {},
    onTab: noop, onZoom: noop, onUnloaded: noop, onOpened: noop, onClosed: noop, onKey: noop,
  }, getConfig: async () => ({}) };
  const storage = new Map([["relay.browser.session.v1", JSON.stringify({ version: 1, activeIndex: 2, tabs: [
    { url: "javascript:alert(1)", title: "dropped" },
    { url: "https://a.example/", title: "A" }, { url: "https://b.example/?q=1#x", title: "B" }, { url: "https://a.example/", title: "A again" },
  ] })]]);
  const toasts = [];
  globalThis.__relayTestRestoreApi = mockedApi;
  globalThis.__relayTestToasts = toasts;
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k),
  } });
  globalThis.window = { __TAURI_INTERNALS__: {}, devicePixelRatio: 1 };
  const apiModule = "data:text/javascript," + encodeURIComponent("export const api = globalThis.__relayTestRestoreApi; export const errorText = String;");
  const eventModule = "data:text/javascript," + encodeURIComponent("export const listen = async () => () => {};");
  const sonnerModule = "data:text/javascript," + encodeURIComponent("export const toast = Object.assign(m => globalThis.__relayTestToasts.push(m), { error: m => globalThis.__relayTestToasts.push(m) });");
  const toastErrorModule = "data:text/javascript," + encodeURIComponent("export const toastError = m => globalThis.__relayTestToasts.push(m);");
  const storeUrl = new URL("../src/browser/store.ts", import.meta.url).href;
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(storeUrl) || context.parentURL?.endsWith("/src/shortcuts.ts")) {
      if (specifier === "@/api") return { url: apiModule, shortCircuit: true };
      if (specifier === "@tauri-apps/api/event") return { url: eventModule, shortCircuit: true };
      if (specifier === "sonner") return { url: sonnerModule, shortCircuit: true };
      if (specifier === "@/lib/toast-error") return { url: toastErrorModule, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  } });
  try {
    const store = await import(storeUrl + "?restore");
    const { browserState, layoutPage, activateRestored, tabMenuRows, runTabMenu, closeTab, moveTab, openTab, reopenTab } = store;
    // A link opened while Relay starts: the restore is queued first, and the newer choice wins.
    await openTab("https://c.example/");
    await layoutPage(null);

    // Order, duplicates and titles survive, unloaded; the invalid row is dropped.
    const s = browserState();
    assert.deepEqual(s.tabs.map(t => [t.url, t.title, !!t.unloaded]), [
      ["https://a.example/", "A", true], ["https://b.example/?q=1#x", "B", true], ["https://a.example/", "A again", true],
      ["https://c.example/", "", false],
    ]);
    assert.deepEqual(calls.filter(([c]) => c === "open").map(([, u]) => u), ["https://a.example/", "https://b.example/?q=1#x", "https://a.example/", "https://c.example/"]);
    assert.equal(s.activeId, s.tabs[3].id);
    activateRestored(); // the saved selection lost to the link: nothing restored is loaded
    await layoutPage(null);
    assert.deepEqual(calls.filter(([c]) => c === "activate").map(([, id]) => id), [s.tabs[3].id]);
    assert.equal(JSON.parse(storage.get("relay.browser.session.v1")).activeIndex, 3);

    // The selected tab can't be unloaded; others can. A stale id runs nothing.
    const [a] = s.tabs;
    assert.equal(tabMenuRows(s.activeId).find(r => r.name === "unload").enabled, false); // selected
    assert.equal(tabMenuRows(a.id).find(r => r.name === "unload").enabled, false); // already unloaded
    runTabMenu(999, 4);
    runTabMenu(a.id, 1);
    await layoutPage(null);
    assert.deepEqual(calls.filter(([c]) => c === "command"), [["command", a.id, "reload"]]);

    // Duplicate goes right after its source and is selected.
    runTabMenu(a.id, 3);
    await layoutPage(null);
    const dup = browserState().tabs;
    assert.equal(dup.length, 5);
    assert.equal(dup[1].url, "https://a.example/");
    assert.equal(browserState().activeId, dup[1].id);
    assert.equal(JSON.parse(storage.get("relay.browser.session.v1")).activeIndex, 1);

    // A dragged tab goes before another or last; the saved order and the tab in front follow it.
    const ids = () => browserState().tabs.map(t => t.id);
    const [t1, t2, t3, t4, t5] = ids();
    moveTab(t2, t5);
    assert.deepEqual(ids(), [t1, t3, t4, t2, t5]);
    assert.equal(browserState().activeId, t2);
    assert.equal(JSON.parse(storage.get("relay.browser.session.v1")).activeIndex, 3);
    moveTab(t1, null);
    assert.deepEqual(ids(), [t3, t4, t2, t5, t1]);
    const settled = browserState().tabs;
    for (const [id, before] of [[t4, t4], [t4, t2], [t1, null], [999, t3], [t4, 999]]) moveTab(id, before);
    assert.equal(browserState().tabs, settled); // nowhere new to go: nothing redrawn

    // Closing every tab forgets the session.
    const open = () => browserState().tabs.map(t => t.url);
    const before = open();
    closeTab(browserState().tabs[1].id, false); // its page closed itself: not one to reopen
    const kept = open();
    for (const t of [...browserState().tabs]) closeTab(t.id);
    await layoutPage(null);
    assert.equal(storage.has("relay.browser.session.v1"), false);
    assert.equal(before.length, kept.length + 1);

    // They reopen last closed first, each in front and with its title; two at once bring back two.
    reopenTab(); await layoutPage(null);
    assert.deepEqual(open(), [kept.at(-1)]);
    assert.deepEqual([browserState().drafting, browserState().activeId, calls.at(-1)], [false, browserState().tabs[0].id, ["activate", browserState().tabs[0].id, true]]);
    assert.equal(browserState().tabs[0].title, "A");
    reopenTab(); reopenTab(); await layoutPage(null);
    assert.equal(open().length, 3);
    assert.equal(browserState().activeId, browserState().tabs[0].id);
    reopenTab(); await layoutPage(null);
    assert.deepEqual(open(), kept);
    toasts.length = 0;
    assert.equal(tabMenuRows(browserState().activeId).find(r => r.name === "reopenTab").enabled, false);
    reopenTab(); await layoutPage(null);
    assert.deepEqual([open(), toasts], [kept, ["No closed tabs to reopen"]]);

    // Back where it was in the list.
    closeTab(browserState().tabs[2].id); reopenTab(); await layoutPage(null);
    assert.deepEqual(open(), kept);

    // A page opened behind loads at once, and the one in front stays there.
    const { openBehind } = store;
    const front = browserState().activeId;
    toasts.length = calls.length = 0;
    await openBehind("https://behind.example/");
    const behind = browserState().tabs.at(-1);
    assert.deepEqual([behind.url, behind.loading, !!behind.unloaded, browserState().activeId], ["https://behind.example/", true, false, front]);
    assert.deepEqual([calls, toasts], [[["open", behind.url], ["wake", behind.id]], ["Opened in a background tab"]]);
    // With no tab open it's the next one shown, and waits for that.
    for (const t of [...browserState().tabs]) closeTab(t.id);
    await layoutPage(null);
    calls.length = 0;
    await openBehind("https://first.example/");
    const only = browserState();
    assert.deepEqual([only.tabs.length, only.tabs[0].unloaded, only.activeId, calls.map(([c]) => c)], [1, true, only.tabs[0].id, ["open"]]);

    // The last 25 are kept, and those closed since a time or on a site can be forgotten.
    const { keepClosed, takeClosed, forgetClosed, forgetClosedSite, CLOSED_LIMIT } = await import("../src/browser/closed-tabs.ts");
    for (let i = 0; i < 30; i++) keepClosed({ url: `https://${i}.example/`, title: "" }, 0, i);
    keepClosed({ url: "about:blank", title: "" }, 0);
    forgetClosed(28);
    forgetClosedSite("20.example");
    const left = [];
    for (let t; (t = takeClosed());) left.push(t.at);
    assert.deepEqual([CLOSED_LIMIT, left.length, left[0], left.at(-1), left.includes(20)], [25, 22, 27, 5, false]);
  } finally {
    hooks.deregister();
    delete globalThis.__relayTestRestoreApi;
    delete globalThis.__relayTestToasts;
    delete globalThis.window;
    if (oldStorage) Object.defineProperty(globalThis, "localStorage", oldStorage);
    else delete globalThis.localStorage;
  }
});

test("sessions keep the splits whose two tabs are both kept", () => {
  const tab = (n) => ({ url: `https://${n}.example/`, title: n });
  const tabs = [{ url: "about:blank", title: "" }, tab("a"), tab("b"), tab("c"), tab("d")];
  assert.deepEqual(decodeSession(encodeSession(tabs, 1, [1, 3])).splits, [0, 2]);
  assert.equal(decodeSession(encodeSession(tabs, 1, [0])).splits, undefined); // its left tab isn't saved
  const stored = (splits) => decodeSession(JSON.stringify({ version: 1, activeIndex: 0, tabs: tabs.slice(1), splits })).splits;
  assert.deepEqual(stored([0, 1, 0, 3, -1, "x", null]), [0]); // overlapping, doubled, with no right tab, or nonsense
  assert.equal(stored("0"), undefined);
  // Which are one above the other is kept with them, and only for a split that is.
  const both = decodeSession(encodeSession(tabs, 1, [1, 3], [3]));
  assert.deepEqual([both.splits, both.stacked], [[0, 2], [2]]);
  assert.equal(decodeSession(encodeSession(tabs, 1, [1], [3])).stacked, undefined);
  assert.equal(decodeSession(encodeSession(tabs, 1, [1])).stacked, undefined);
});

test("split tabs stay a pair of neighbours through choosing, moving, opening and closing", async () => {
  const calls = [];
  let nextId = 0;
  const noop = async () => () => {};
  const events = {};
  globalThis.__relayTestSplitApi = { browser: {
    open: async () => ++nextId,
    activate: async (id, _focus, alone) => { calls.push(["activate", id, alone]); },
    wake: async id => { calls.push(["wake", id]); },
    unload: async ids => { calls.push(["unload", ids]); return ids; },
    close: async () => {}, command: async (id, action) => { calls.push(["command", id, action]); },
    layout: async () => {}, setSleep: async () => {},
    onTab: noop, onZoom: noop, onUnloaded: noop, onOpened: noop, onClosed: noop, onKey: noop,
  }, getConfig: async () => ({}) };
  globalThis.__relayTestSplitEvents = events;
  const storage = new Map([["relay.browser.session.v1", JSON.stringify({ version: 1, activeIndex: 1, splits: [1],
    tabs: ["a", "b", "c", "d"].map(n => ({ url: `https://${n}.example/`, title: n })) })]]);
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k),
  } });
  globalThis.window = { __TAURI_INTERNALS__: {}, devicePixelRatio: 1 };
  const stub = (code) => ({ url: "data:text/javascript," + encodeURIComponent(code), shortCircuit: true });
  const stubs = {
    "@/api": stub("export const api = globalThis.__relayTestSplitApi; export const errorText = String;"),
    "@tauri-apps/api/event": stub("export const listen = async (name, fn) => { globalThis.__relayTestSplitEvents[name] = fn; return () => {}; };"),
    sonner: stub("export const toast = Object.assign(() => {}, { error: () => {} });"),
    "@/lib/toast-error": stub("export const toastError = () => {};"),
  };
  const storeUrl = new URL("../src/browser/store.ts", import.meta.url).href;
  const hooks = registerHooks({ resolve: (specifier, context, nextResolve) =>
    (context.parentURL?.startsWith(storeUrl) || context.parentURL?.endsWith("/src/shortcuts.ts")) && stubs[specifier] || nextResolve(specifier, context) });
  try {
    Object.assign(globalThis.window, { setTimeout, clearTimeout });
    const store = await import(storeUrl + "?split");
    const { browserState, layoutPage, activate, splitTab, unsplitTab, focusPane, moveTab, closeTab, openTab, go, newTab, barClosed, command, dragPane, endPaneDrag, wakePane, shownTabs, tabMenuRows, runTabMenu, unloadOtherTabs, splitWithNeighbour, unsplitInFront } = store;
    const settle = () => layoutPage(null);
    const letter = (id) => /^https:..(\w)/.exec(browserState().tabs.find(t => t.id === id).url)[1];
    const names = () => browserState().tabs.map(t => letter(t.id)).join("");
    const pairs = () => browserState().splits.map(s => s.tabs.map(letter).join(s.stacked ? "/" : ""));
    const front = () => letter(browserState().activeId);
    const id = (name) => browserState().tabs[names().indexOf(name)].id;
    const row = (tab, name) => tabMenuRows(tab).find(r => r.name === name);

    // The pair comes back from the last session, unloaded; only a page on screen is woken.
    await openTab("https://x.example/"); await settle();
    const [a, b, c, d] = [..."abcd"].map(id);
    assert.deepEqual([names(), pairs()], ["abcdx", ["bc"]]);
    wakePane(c); await settle();
    assert.equal(calls.some(([k]) => k === "wake"), false);
    closeTab(id("x"));

    // Choosing either brings both; the other is loaded, and neither can be unloaded.
    activate(b); await settle();
    assert.deepEqual(shownTabs(browserState()), [b, c]);
    assert.deepEqual(calls.filter(([k]) => k === "activate").at(-1), ["activate", b, false]);
    wakePane(c); await settle();
    assert.deepEqual(calls.filter(([k]) => k === "wake"), [["wake", c]]);
    browserState().tabs.forEach(t => { t.loading = false; });
    assert.equal(row(c, "unload").enabled, false);
    unloadOtherTabs(); await settle();
    assert.equal(calls.filter(([k]) => k === "unload").flatMap(([, ids]) => ids).some(t => t === b || t === c), false);

    // A click in the other page brings it to the front, with nothing switching on screen. Pages off screen can't.
    events["browser-focused"]({ payload: c });
    assert.deepEqual([front(), browserState().switching], ["c", false]);
    focusPane(d);
    assert.equal(front(), "c");
    command("reload", b); command("reload", d); await settle();
    assert.deepEqual(calls.filter(([k]) => k === "command"), [["command", b, "reload"]]);

    // Dropped on a side, a tab takes that page's place; the pair's own tabs change places.
    splitTab(d, "right");
    assert.deepEqual([names(), pairs(), front()], ["abdc", ["bd"], "d"]);
    splitTab(d, "left");
    assert.deepEqual([names(), pairs()], ["adbc", ["db"]]);

    // Dragged by its grip: it goes where it was to, above or below the other too, or the two change over; let go elsewhere, it stays.
    dragPane(d, "bottom"); endPaneDrag(false);
    assert.deepEqual([names(), pairs(), browserState().paneDrag], ["adbc", ["db"], { tab: d, to: null, phase: "back" }]);
    dragPane(d, "bottom"); endPaneDrag(true); await settle();
    assert.deepEqual([names(), pairs(), browserState().paneDrag.phase], ["abdc", ["b/d"], "landed"]);
    const saved = JSON.parse(storage.get("relay.browser.session.v1"));
    assert.deepEqual([saved.splits, saved.stacked], [[1], [1]]);
    moveTab(d, b);
    assert.deepEqual([names(), pairs()], ["adbc", ["d/b"]]);
    dragPane(d, "swap"); endPaneDrag(true); await settle();
    assert.deepEqual([names(), pairs()], ["abdc", ["b/d"]]);
    dragPane(d, null); endPaneDrag(true);
    assert.deepEqual([pairs(), browserState().paneDrag.phase], [["b/d"], "back"]);
    dragPane(d, "left"); endPaneDrag(true); await settle();
    assert.deepEqual([names(), pairs()], ["adbc", ["db"]]);

    // In the sidebar: nothing lands inside a pair, passing the one beside changes sides, and leaving ends it.
    moveTab(c, b);
    assert.deepEqual([names(), pairs()], ["adbc", ["db"]]);
    moveTab(a, b);
    assert.deepEqual([names(), pairs()], ["dbac", ["db"]]);
    moveTab(b, d);
    assert.deepEqual([names(), pairs()], ["bdac", ["bd"]]);
    moveTab(b, null);
    assert.deepEqual([names(), pairs()], ["dacb", []]);

    // From the menu: joined, then on their own again.
    activate(a); await settle();
    assert.equal(row(c, "unsplitTabs"), undefined);
    runTabMenu(c, row(c, "splitTabs").id);
    assert.deepEqual([names(), pairs(), front()], ["dacb", ["ac"], "c"]);
    runTabMenu(c, row(c, "unsplitTabs").id);
    assert.deepEqual([names(), pairs(), shownTabs(browserState())], ["dacb", [], [c]]);

    // From the keyboard: with the tab below, or the one above for the last, and the tab in front stays there.
    activate(a); await settle();
    splitWithNeighbour(); await settle();
    assert.deepEqual([names(), pairs(), front()], ["dacb", ["ac"], "a"]);
    splitWithNeighbour();
    assert.deepEqual(pairs(), ["ac"], "already split");
    // (A tab that's in another split is passed over.)
    activate(d); await settle();
    splitWithNeighbour(); await settle();
    assert.deepEqual([names(), pairs(), front()], ["dbac", ["ac", "db"], "d"]);
    unsplitInFront();
    assert.deepEqual([names(), pairs(), shownTabs(browserState())], ["dbac", ["ac"], [d]]);
    unsplitInFront();
    assert.deepEqual(pairs(), ["ac"], "only the two on screen");
    activate(a); await settle(); unsplitInFront();
    activate(c); await settle();
    splitWithNeighbour(); await settle();
    assert.deepEqual([names(), pairs(), front()], ["dbac", ["ac"], "c"]);
    unsplitInFront(); moveTab(b, null);
    assert.deepEqual([names(), pairs()], ["dacb", []]);

    // A duplicate goes after the pair, not between the two.
    splitTab(a, "left"); await settle();
    runTabMenu(a, row(a, "duplicate").id); await settle();
    assert.deepEqual([names(), pairs()], ["dacab", ["ac"]]);
    closeTab(browserState().tabs[3].id);

    // Closing one of the two leaves the other in front, on its own.
    activate(a); await settle();
    closeTab(a); await settle();
    assert.deepEqual([names(), pairs(), front()], ["dcb", [], "c"]);

    // The only page on screen, dropped on a side, gets a new tab beside it once the bar has its address.
    splitTab(c, "left");
    assert.deepEqual(pairs(), []);
    go("https://e.example/"); barClosed(true); await settle();
    assert.deepEqual([names(), pairs(), front()], ["dceb", ["ce"], "e"]);
    unsplitTab(c);
    // Closing the bar without one forgets it.
    splitTab(id("e"), "left"); barClosed(false); newTab();
    go("https://f.example/"); barClosed(true); await settle();
    assert.deepEqual([names(), pairs()], ["dcebf", []]);

    // The saved session has the pair, and a tab opened from it shows on its own.
    splitTab(d, "left"); await settle();
    assert.deepEqual([names(), pairs(), JSON.parse(storage.get("relay.browser.session.v1")).splits], ["cebdf", ["df"], [3]]);
    await openTab("https://g.example/");
    assert.deepEqual([names(), pairs(), shownTabs(browserState()).length], ["cebdfg", ["df"], 1]);
  } finally {
    hooks.deregister();
    delete globalThis.__relayTestSplitApi;
    delete globalThis.__relayTestSplitEvents;
    delete globalThis.window;
    if (oldStorage) Object.defineProperty(globalThis, "localStorage", oldStorage);
    else delete globalThis.localStorage;
  }
});

/** Loads the media card's modules with the backend, the tabs and React stood in for. */
async function withMedia(run) {
  const stub = (code) => ({ url: "data:text/javascript," + encodeURIComponent(code), shortCircuit: true });
  const stubs = {
    "@/api": stub("export const isTauri = true; export const api = globalThis.__relayTestMedia.api;"),
    "@/browser/store": stub("export const onTabRemoved = (fn) => { globalThis.__relayTestMedia.removed = fn; };"),
    react: stub("export const useSyncExternalStore = (subscribe, get) => { subscribe(() => {}); return get(); };"),
  };
  const calls = [];
  const pages = new Map();
  const test = globalThis.__relayTestMedia = { calls, pages, api: { browser: {
    media: async (tab) => { const page = pages.get(tab); if (page instanceof Error) throw page; return page ?? null; },
    mediaAction: async (tab, action, at) => { calls.push([tab, action, at]); return true; },
    onAudio: async (fn) => { test.audio = fn; },
    onUnloaded: async (fn) => { test.unloaded = fn; },
  } } };
  const hooks = registerHooks({ resolve: (specifier, context, nextResolve) => stubs[specifier] ?? nextResolve(specifier, context) });
  try {
    await run(await import("../src/browser/media.ts"), await import("../src/browser/media-art.ts"), test);
  } finally {
    hooks.deregister();
    delete globalThis.__relayTestMedia;
  }
}

test("the media card follows the newest media playing in a tab that isn't in front", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await withMedia(async (media, art, { calls, pages, ...test }) => {
    const song = (title) => ({ title, artist: "", artwork: null, position: 10, duration: 100, rate: 1, paused: false, muted: false, pip: false, next: false, previous: false });
    const answers = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
    const later = async (ms) => { t.mock.timers.tick(ms); await answers(); };
    const shown = (front = null, up = null) => media.useMediaElsewhere(front, undefined, up)?.title;
    const card = (up) => media.useMediaElsewhere(null, undefined, up);
    assert.equal(shown(), undefined);
    const { audio, unloaded, removed } = globalThis.__relayTestMedia;

    // A ping is no music; sound that lasts a second is.
    pages.set(1, song("One"));
    audio(1, true); await later(900); audio(1, false); await later(2000);
    assert.equal(shown(), undefined);
    audio(1, true); await later(1000);
    assert.equal(shown(), "One");
    assert.equal(shown(1), undefined); // the tab you're looking at
    assert.equal(shown(2), "One");

    // The newest comes first. What's paused has no card, unless it's up already, and comes first again once it plays.
    pages.set(2, song("Two"));
    audio(2, true); await later(1000);
    assert.equal(shown(), "Two");
    assert.equal(shown(2), "One");
    pages.set(1, { ...song("One"), paused: true });
    audio(1, false); await answers();
    assert.equal(shown(2), undefined);
    assert.equal(shown(2, 1), "One");
    assert.equal(shown(1, 1), "Two"); // never for the tab you're looking at
    assert.ok(!media.useMediaElsewhere(2, undefined, 1).held);
    pages.set(1, song("One"));
    audio(1, true); await answers();
    assert.equal(shown(), "One");

    // The buttons show at once and tell the page; the next reading has the last word.
    // Paused from its card, it's held there until it plays.
    media.toggleMedia(card(1));
    assert.ok(card(1).paused && card(1).held);
    pages.set(1, { ...song("One"), paused: true });
    await media.refreshMedia(1);
    assert.ok(card(1).paused && card(1).held);
    pages.set(1, song("One"));
    media.seekMedia(card(1), 500);
    assert.equal(card(1).position, 100);
    media.muteMedia(card(1));
    assert.deepEqual(calls, [[1, "pause", undefined], [1, "seek", 100], [1, "mute", undefined]]);
    await answers(); await later(300);
    assert.equal(card(1).position, 10);
    assert.ok(!card(1).paused && !card(1).held);

    // A page that doesn't answer is paused once it's silent; one with nothing left to play loses it.
    pages.set(1, new Error("asleep"));
    audio(1, false); await answers();
    assert.equal(shown(), "Two");
    assert.ok(card(1).paused && !card(1).held);
    pages.delete(1);
    await media.refreshMedia(1);
    assert.equal(card(1).title, "Two");

    // Closing a card pauses its page, and it comes back with the sound. Closed and unloaded tabs lose theirs.
    calls.length = 0;
    media.closeMedia(media.useMediaElsewhere(null));
    assert.equal(shown(), undefined);
    assert.deepEqual(calls, [[2, "pause", undefined]]);
    audio(2, false); audio(2, true); await later(1000);
    assert.equal(shown(), "Two");
    removed(2);
    assert.equal(shown(), undefined);
    audio(2, true); await later(1000);
    unloaded(2);
    assert.equal(shown(), undefined);

    // The seconds between two readings.
    const at = { position: 10, duration: 100, rate: 2, paused: false, at: 0 };
    assert.equal(media.positionNow(at, 5000), 20);
    assert.equal(media.positionNow(at, 500000), 100);
    assert.equal(media.positionNow({ ...at, duration: null }, 500000), 1010);
    assert.equal(media.positionNow({ ...at, paused: true }, 5000), 10);

    // Artwork.
    for (const [url, id] of [["https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3", "dQw4w9WgXcQ"], ["https://m.youtube.com/shorts/abc-_1?x", "abc-_1"],
      ["https://www.youtube.com/live/abc", "abc"]]) assert.equal(art.youTubeThumbnail(url), `https://i.ytimg.com/vi/${id}/mqdefault.jpg`);
    for (const url of ["https://www.youtube.com/", "https://youtube.com.example.org/watch?v=abc", "https://www.youtube.com/watch?v=../a", "nonsense"])
      assert.equal(art.youTubeThumbnail(url), null, url);
    // Left half red, right half blue, each made more vivid; see-through pixels don't count.
    const [red, blue, clear] = [[200, 100, 100, 255], [100, 100, 200, 255], [0, 255, 0, 0]];
    assert.deepEqual(art.glowOf([red, blue, clear, blue].flat(), 2), ["rgb(240 80 80)", "rgb(80 80 240)"]);
    assert.deepEqual(art.glowOf([red, clear, red, clear].flat(), 2), ["rgb(240 80 80)", "rgb(240 80 80)"]);
    assert.equal(art.glowOf([clear, clear].flat(), 2), null);
  });
});

test("the media card keeps to the player you listen to", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../src-tauri/src/browser/media.rs", import.meta.url), "utf8");
  const script = source.match(/const PLAYER: &str = r#"([\s\S]*?)"#;/)[1];
  const player = (elements) => new Function("document", script + "return player();")({ querySelectorAll: () => elements })?.name;
  const video = (name, state) => ({ name, paused: false, ended: false, muted: false, volume: 1, played: { length: 1 }, duration: 60, ...state });
  const preview = video("preview", { muted: true, loop: true, duration: 90 });
  assert.equal(player([preview, video("main")]), "main");
  assert.equal(player([preview, video("main", { paused: true })]), "main"); // paused, and still the one Play is for
  assert.equal(player([preview, video("main", { muted: true })]), "main"); // muted, and the one Unmute is for
  assert.equal(player([{ ...preview, loop: false, defaultMuted: true }, video("main", { muted: true })]), "main");
  assert.equal(player([video("jingle", { duration: 3 }), video("main")]), "main");
  assert.equal(player([video("jingle", { duration: 3, ended: true }), video("main", { muted: true })]), "main");
  assert.equal(player([video("live", { duration: Infinity }), video("main")]), "live");
  assert.equal(player([video("unplayed", { paused: true, played: { length: 0 } })]), undefined);
});

test("a history search's @ commands set its order and leave its words", async () => {
  const { commandAt, readSearch } = await import("../src/library/filter.ts");
  const read = (text) => { const { words, sort } = readSearch(text); return [words, sort]; };
  assert.deepEqual(read(""), ["", "date"]);
  assert.deepEqual(read(" git  hub "), ["git hub", "date"]);
  assert.deepEqual(read("@site"), ["", "site"]);
  assert.deepEqual(read("@MostVisit git"), ["git", "visits"]);
  assert.deepEqual(read("git @recent"), ["git", "lastVisited"]);
  assert.deepEqual(read("@site @most"), ["", "visits"]);
  // Not finished: neither an order nor a word.
  assert.deepEqual(read("git @mo"), ["git", "date"]);
  assert.deepEqual(read("@"), ["", "date"]);
  // Not commands: a channel's name, an address, more than a command's name.
  assert.deepEqual(read("@veritasium"), ["@veritasium", "date"]);
  assert.deepEqual(read("me@site"), ["me@site", "date"]);
  assert.deepEqual(read("@sites"), ["@sites", "date"]);
  assert.deepEqual(commandAt("git @mo", 7), { start: 4, name: "mo" });
  assert.deepEqual(commandAt("@ git", 1), { start: 0, name: "" });
  assert.equal(commandAt("@site git", 9), null);
  assert.equal(commandAt("me@s", 4), null);
});

test("look-alike addresses show where they really go", () => {
  const host = (typed) => pageLabel(toUrl(typed), "").host;
  // Cyrillic and small-capital letters, a slash and a full stop that aren't.
  for (const [typed, real] of [
    ["\u0430pple.com", "xn--pple-43d.com"],
    ["\u0262oogle.com", "xn--oogle-wmc.com"],
    ["google.com\u2215login.evil.example", "google.xn--comlogin-0f7d.evil.example"],
    ["google.com\u3002evil.example", "google.com.evil.example"],
  ]) {
    assert.equal(host(typed), real);
    assert.equal(unlikeTyped(typed, toUrl(typed)), real);
  }
  for (const typed of ["example.com", "Example.COM/path", "https://www.example.com", "localhost:1420", "http://[::1]:80/"]) {
    assert.equal(unlikeTyped(typed, toUrl(typed)), null, typed);
  }
  // A name before an @ isn't the site, and text that reads backwards isn't an address.
  for (const typed of ["paypal.com@evil.example", "https://paypal.com@evil.example", "google.com\u202Emoc.live"]) assert.equal(toUrl(typed), null, typed);
});
