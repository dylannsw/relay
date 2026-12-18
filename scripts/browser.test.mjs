import test from "node:test";
import assert from "node:assert/strict";
import { toUrl, pageLabel } from "../src/browser/address.ts";
import { faviconSources } from "../src/browser/favicon.ts";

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

test("command bar opens new tabs without navigating the active tab", async () => {
  // Exercise the real store with a fake native API. Keep the test independent of WebView2.
  const { registerHooks } = await import("node:module");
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
    if (context.parentURL === storeUrl) {
      if (specifier === "@/api") return { url: apiModule, shortCircuit: true };
      if (specifier === "./address") return nextResolve("./address.ts", context);
    }
    return nextResolve(specifier, context);
  } });
  try {
    const { openTab, go, focusAddress, browserState, layoutPage } = await import(storeUrl);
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
  } finally {
    hooks.deregister();
    delete globalThis.__relayTestBrowserApi;
    if (oldStorage) Object.defineProperty(globalThis, "localStorage", oldStorage);
    else delete globalThis.localStorage;
  }
});
