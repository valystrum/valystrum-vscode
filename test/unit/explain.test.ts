import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { IdeApi } from "../../src/core/api.ts";
import { EXPLAIN_NOTICE, escapeHtml, explanationHtml, explanationText, registerIdOf } from "../../src/core/explain.ts";
import { explainData, supports } from "../../src/core/phase2.ts";
import { SessionManager } from "../../src/core/session.ts";
import { mockHttp, ok, refusal, reply } from "./helpers.ts";

const answer = { explanation: "This builds a query from user input.\n\nUse a parameterised query.", provider: "Mistral (EU)", generatedAt: "2026-12-11T10:00:00.000Z" };
const api = (http: ReturnType<typeof mockHttp>) => new IdeApi({
  baseUrl: "https://v.test", http, clientVersion: "0.1.0",
  session: new SessionManager({ http, store: { read: async () => ({ baseUrl: "https://v.test", clientId: "c", signedInAt: 0, tokens: { accessToken: "vsi_a", refreshToken: "vsir_r", accessExpiresAt: Date.now() + 3_600_000 } }), write: async () => {}, clear: async () => {} }, lock: { run: (fn) => fn() } }),
});
const body = (http: ReturnType<typeof mockHttp>) => JSON.parse(http.calls[0]!.body!) as Record<string, unknown>;

describe("Explain, pinned to the contract of the brief", () => {
  it("posts { findingId, remote } to /api/ide/explain and reads { explanation, provider, generatedAt }", async () => {
    const http = mockHttp(() => ok(answer));
    const r = await api(http).explain({ remote: "https://github.com/acme/web.git" }, "f1");
    assert.deepEqual(r, { ok: true, data: answer, etag: undefined });
    const c = http.calls[0]!;
    assert.equal(c.method, "POST");
    assert.equal(c.url, "https://v.test/api/ide/explain");
    assert.deepEqual(body(http), { findingId: "f1", remote: "https://github.com/acme/web.git" });
    assert.equal(c.headers!["Valystrum-Ide-Contract"], "1");
    assert.equal(c.timeoutMs, 45_000);
  });
  it("accepts the repository by name too, as the contract allows", async () => {
    const http = mockHttp(() => ok(answer));
    await api(http).explain({ repo: "acme/web" }, "f1");
    assert.deepEqual(body(http), { findingId: "f1", repo: "acme/web" });
  });
  it("refuses an answer of another shape rather than showing it", async () => {
    const r = await api(mockHttp(() => ok({ explanation: 5 }))).explain({ remote: "https://x.test/a/b" }, "f1");
    assert.equal(r.ok, false);
    assert.throws(() => explainData({ explanation: "x" }, "data"));
  });
  it("409 ai_not_configured says the organisation has no AI provider, in the server's words", async () => {
    const r = await api(mockHttp(() => refusal(409, "ai_not_configured", "Your organisation has no AI provider set up."))).explain({ remote: "https://x.test/a/b" }, "f1");
    assert.deepEqual(r.ok ? null : [r.failure.kind, r.failure.message, r.failure.status], ["not_configured", "Your organisation has no AI provider set up.", 409]);
  });
  it("404 with the contract's code is a finding that is not this repository's; 404 with no body is an older Valystrum", async () => {
    const a = api(mockHttp(() => refusal(404, "unknown_finding", "That finding is not a finding of this repository in your organisation.")));
    const r1 = await a.explain({ remote: "https://x.test/a/b" }, "f1");
    assert.equal(r1.ok ? null : r1.failure.kind, "invalid");
    assert.equal(supports(a, "explain"), true, "a refusal of the finding does not switch the feature off");
    const b = api(mockHttp(() => reply(404, "")));
    const r2 = await b.explain({ remote: "https://x.test/a/b" }, "f1");
    assert.equal(r2.ok ? null : r2.failure.kind, "feature_unavailable");
    assert.equal(supports(b, "explain"), false, "an older Valystrum switches Explain off");
    assert.equal(supports(b, "bom"), true, "and nothing else");
  });
  it("429 is a wait, with the server's sentence and time", async () => {
    const r = await api(mockHttp(() => refusal(429, "rate_limited", "Too many explanations. Try again in 40 seconds.", 40))).explain({ remote: "https://x.test/a/b" }, "f1");
    assert.deepEqual(r.ok ? null : [r.failure.kind, r.failure.retryAfterSec], ["rate_limited", 40]);
  });
  it("is off while the contract version is unknown to the server", () => {
    assert.equal(supports({ contract: () => null }, "explain"), false);
    assert.equal(supports({ contract: () => 1 }, "explain"), true);
  });
});

describe("the explanation is shown as text, never as markup", () => {
  const hostile = { explanation: "<script>alert(1)</script> **bold** [click](https://evil.test) ![x](https://evil.test/p.png) <img src=x onerror=alert(2)>", provider: "<b>p</b>", generatedAt: "now\"onmouseover=\"x" };
  const subject = { title: "<svg onload=alert(3)>", file: "src/<a>.ts", line: 3 };

  it("escapes every character of the answer, the title, the path and the provider", () => {
    const html = explanationHtml(subject, hostile);
    for (const raw of ["<script", "<img", "<svg", "<b>", "<a>", "onmouseover=\"x"]) assert.ok(!html.includes(raw), `${raw} is not in the page`);
    assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
    assert.ok(html.includes("**bold** [click](https://evil.test)"), "markdown stays as typed");
    assert.equal((html.match(/<script/gi) ?? []).length, 0);
    assert.equal((html.match(/<a[\s>]/gi) ?? []).length, 0);
    assert.equal((html.match(/<img/gi) ?? []).length, 0);
  });
  it("forbids scripts and every outside load by policy", () => {
    const html = explanationHtml(subject, hostile);
    assert.match(html, /Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';"/);
  });
  it("carries the notice that it was generated and may be wrong, first", () => {
    assert.equal(EXPLAIN_NOTICE, "Generated by your organisation's AI provider and may be wrong");
    assert.ok(explanationHtml(subject, answer).indexOf(escapeHtml(EXPLAIN_NOTICE)) < explanationHtml(subject, answer).indexOf("builds a query"));
    assert.ok(explanationText(subject, answer).startsWith(EXPLAIN_NOTICE));
  });
  it("escapes the five characters that matter", () => assert.equal(escapeHtml(`&<>"'`), "&amp;&lt;&gt;&quot;&#39;"));
});

describe("which findings can be explained or closed from the editor", () => {
  it("only those in the register: the id the platform knows them by", () => {
    assert.deepEqual(registerIdOf({ kind: "sast", register: { id: "f1", number: 1, status: "open", reason: "", reviewAt: null, deadline: null, overdue: false, url: "u" } }), { ok: true, id: "f1" });
    const no = registerIdOf({ kind: "sast", register: null });
    assert.equal(no.ok, false);
    assert.match((no as { message: string }).message, /not in Valystrum's register yet/);
  });
});
