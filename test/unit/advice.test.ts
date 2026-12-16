import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { AdviceBook, adviceHtml } from "../../src/core/advice.ts";
import { IdeApi } from "../../src/core/api.ts";
import type { Finding } from "../../src/core/model.ts";
import { SESSION_REREAD_MS, sessionStale, supports } from "../../src/core/phase2.ts";
import { SessionManager } from "../../src/core/session.ts";
import { mockHttp, ok, reply } from "./helpers.ts";

const advice = { what: "W <img src=x>", why: "Y", fix: "F", bad: "bad()\n", good: "[run](command:x) </pre><script>1</script>" };
const api = (http: ReturnType<typeof mockHttp>) => new IdeApi({
  baseUrl: "https://v.test", http, clientVersion: "0.1.0",
  session: new SessionManager({ http, store: { read: async () => ({ baseUrl: "https://v.test", clientId: "c", signedInAt: 0, tokens: { accessToken: "vsi_a", refreshToken: "vsir_r", accessExpiresAt: Date.now() + 3_600_000 } }), write: async () => {}, clear: async () => {} }, lock: { run: (fn) => fn() } }),
});
const finding: Finding = {
  key: "k", kind: "sast", ruleId: "SAST-x", title: "T <i>", message: "M", severity: "high", file: "src/a.ts", line: 3, endLine: null, column: null, endColumn: null,
  cwe: "CWE-89", fix: "F", suppressed: false, register: null, moved: false, provenance: { kind: "preview", at: 0, cached: false, ciCommit: null },
};

describe("advice for a rule", () => {
  it("is a GET with the rule id and nothing else, read once per rule", async () => {
    const http = mockHttp(() => ok({ rule: "a b&c", advice }));
    const a = api(http);
    const book = new AdviceBook((rule) => a.advice(rule));
    assert.deepEqual(await book.of("a b&c"), { advice });
    assert.deepEqual(await book.of("a b&c"), { advice });
    assert.equal(http.calls.length, 1);
    assert.equal(http.calls[0]!.method, "GET");
    assert.equal(http.calls[0]!.url, "https://v.test/api/ide/advice?rule=a+b%26c");
    assert.equal(http.calls[0]!.body, undefined);
    book.forget();
    await book.of("a b&c");
    assert.equal(http.calls.length, 2);
  });
  it("keeps 'no advice', and does not keep a failure", async () => {
    const none = mockHttp(() => ok({ rule: "r", advice: null }));
    const a = api(none);
    const book = new AdviceBook((rule) => a.advice(rule));
    await book.of("r");
    assert.deepEqual(await book.of("r"), { advice: null });
    assert.equal(none.calls.length, 1);
    const down = mockHttp(() => reply(500, ""));
    const b = api(down);
    const other = new AdviceBook((rule) => b.advice(rule));
    assert.equal((await other.of("r")).failure?.kind, "unavailable");
    await other.of("r");
    assert.equal(down.calls.length, 2);
  });
  it("is asked only when the session lists it: a missing list is not a yes", () => {
    const at = (features: Parameters<typeof supports>[0]["features"]) => supports({ contract: () => 1, features }, "advice");
    assert.equal(at(null), false);
    assert.equal(at(["explain"]), false);
    assert.equal(at(["advice"]), true);
  });
});

describe("reading the session again", () => {
  it("is due while the list is missing or lacks advice, at most once an interval", () => {
    assert.equal(sessionStale(null, 0, SESSION_REREAD_MS), true);
    assert.equal(sessionStale(["explain"], 0, SESSION_REREAD_MS), true);
    assert.equal(sessionStale(["explain"], 1, SESSION_REREAD_MS), false);
    assert.equal(sessionStale(["advice"], 0, SESSION_REREAD_MS), false);
  });
});

describe("the how-to-fix page", () => {
  it("does not present the scanner's generic hint as the fix", () => {
    const html = adviceHtml({ ...finding, fix: "Review the flagged expression against the rule guidance." }, null, { note: "no advice", link: null });
    assert.ok(!html.includes("How to fix it") && !html.includes("rule guidance") && html.includes("no advice"));
  });
  it("shows every text escaped, with no script and no link but the one given", () => {
    const html = adviceHtml(finding, advice, { note: null, link: "https://v.test/next/findings/f1" });
    for (const want of ["What was found", "Why it matters", "How to fix it", "Bad example", "Good example", "CWE-89", "T &lt;i&gt;", "W &lt;img src=x&gt;", "[run](command:x) &lt;/pre&gt;&lt;script&gt;", "default-src 'none'"]) assert.ok(html.includes(want), want);
    assert.ok(!/<script|<img|<i>/i.test(html));
    assert.deepEqual(html.match(/href="[^"]*"/g), ['href="https://v.test/next/findings/f1"']);
    assert.equal(html.split("<pre>F</pre>").length, 2, "the same fix is said once");
  });
  it("has the assistant button only when given, as the one command link the page may follow", () => {
    const href = "command:valystrum.fixWithAssistant?%5B%7B%22from%22%3A%22panel%22%7D%5D";
    const html = adviceHtml(finding, advice, { note: null, link: null, assistant: href });
    assert.deepEqual(html.match(/href="[^"]*"/g), [`href="${href}"`]);
    assert.ok(html.includes(">Fix with my assistant</a>"));
  });
  it("has the thumbs-down link only when given, after the assistant button", () => {
    const assistant = "command:valystrum.fixWithAssistant?x";
    const feedback = "command:valystrum.thumbsDown?%5B%7B%22from%22%3A%22panel%22%7D%5D";
    const html = adviceHtml(finding, advice, { note: null, link: null, assistant, feedback });
    assert.deepEqual(html.match(/href="[^"]*"/g), [`href="${assistant}"`, `href="${feedback}"`]);
    assert.ok(html.includes(">This finding or its advice is wrong</a>"));
    assert.ok(!adviceHtml(finding, advice, { note: null, link: null, assistant }).includes("thumbsDown"));
  });
  it("without advice shows what the finding has", () => {
    const html = adviceHtml(finding, null, { note: "none", link: null });
    assert.ok(html.includes("<pre>M</pre>") && html.includes("<pre>F</pre>") && html.includes("none"));
    assert.ok(!html.includes("Why it matters") && !html.includes("example") && !html.includes("href"));
  });
});
