import test from "node:test";
import assert from "node:assert/strict";
import { toUrl, pageLabel } from "../src/browser/address.ts";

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
