import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { IdeApi } from "../../src/core/api.ts";
import { EXPLAIN_NOTICE, escapeHtml, explainRefusal, explanationHtml, explanationText, registerIdOf } from "../../src/core/explain.ts";
import { explainData } from "../../src/core/contract.ts";
import { supports } from "../../src/core/phase2.ts";
import { TIMEOUT_MS } from "../../src/core/contract.ts";
import { SessionManager } from "../../src/core/session.ts";
import { mockHttp, ok, refusal, reply } from "./helpers.ts";

const answer = { explanation: "This builds a query from user input.\n\nUse a parameterised query.\n\nWritten by AI (Mistral AI, model m) from what Valystrum holds about this finding, not from your code. It may be wrong: check it before you rely on it.", provider: "Mistral AI, model m", generatedAt: "2026-12-11T10:00:00.000Z" };
const api = (http: ReturnType<typeof mockHttp>) => new IdeApi({
  baseUrl: "https://v.test", http, clientVersion: "0.1.0",
  session: new SessionManager({ http, store: { read: async () => ({ baseUrl: "https://v.test", clientId: "c", signedInAt: 0, tokens: { accessToken: "vsi_a", refreshToken: "vsir_r", accessExpiresAt: Date.now() + 3_600_000 } }), write: async () => {}, clear: async () => {} }, lock: { run: (fn) => fn() } }),
});
const body = (http: ReturnType<typeof mockHttp>) => JSON.parse(http.calls[0]!.body!) as Record<string, unknown>;

describe("Explain, pinned to the platform's contract (ADR-0224)", () => {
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
  it("is refused with a clear sentence for every code the platform names, each by its own kind and never as an older Valystrum", async () => {
    const cases: Array<[number, string, string, string]> = [
      [400, "invalid_request", "Send { findingId, repo or remote } as JSON and nothing else.", "invalid"],
      [402, "ai_limit_reached", "Your organisation's AI limit for this month is used up.", "ai_limit"],
      [403, "network_not_allowed", "Your organisation only allows the editor from listed addresses.", "refused"],
      [404, "unknown_repository", "Valystrum holds no repository of this name for your organisation.", "unknown_repository"],
      [404, "unknown_finding", "That finding is not a finding of this repository in your organisation.", "invalid"],
      [409, "ai_not_configured", "Your organisation has no AI provider set up in Valystrum.", "not_configured"],
      [413, "too_large", "A request is at most 4 kB.", "invalid"],
      [426, "update_required", "This version of the Valystrum extension is no longer supported.", "update_required"],
      [503, "ai_unavailable", "The AI provider did not answer in time.", "ai_unavailable"],
      [503, "paused", "The editor door is paused.", "unavailable"],
    ];
    for (const [status, code, message, kind] of cases) {
      const a = api(mockHttp(() => refusal(status, code, message)));
      const r = await a.explain({ remote: "https://x.test/a/b" }, "f1");
      assert.deepEqual(r.ok ? null : [r.failure.kind, r.failure.status, r.failure.code, r.failure.message], [kind, status, code, message], code);
      assert.equal(supports(a, "explain"), true, `${code} (a body that names a code) does not switch Explain off`);
      const sentence = explainRefusal((r as { failure: Parameters<typeof explainRefusal>[0] }).failure);
      assert.ok(sentence.startsWith(message), `${code}: the platform's own sentence leads`);
      assert.doesNotMatch(sentence, /\u2014/);
    }
  });
  it("402 and 503 say what to do: an owner's limit, and a minute to wait", async () => {
    const say = async (status: number, code: string) => {
      const r = await api(mockHttp(() => refusal(status, code, "m."))).explain({ remote: "https://x.test/a/b" }, "f1");
      return explainRefusal((r as { failure: Parameters<typeof explainRefusal>[0] }).failure);
    };
    assert.match(await say(402, "ai_limit_reached"), /organisation's limit, not yours/);
    assert.match(await say(503, "ai_unavailable"), /Try again in a minute/);
    assert.match(await say(409, "ai_not_configured"), /organisation's own AI provider/);
  });
  it("a 404 WITH a JSON body is never read as 'no such route'; only a 404 or 405 without one is", async () => {
    for (const code of ["unknown_repository", "unknown_finding", "not_available"]) {
      const a = api(mockHttp(() => refusal(404, code, "m")));
      const r = await a.explain({ remote: "https://x.test/a/b" }, "f1");
      assert.notEqual(r.ok ? null : r.failure.kind, "feature_unavailable", code);
      assert.notEqual(r.ok ? null : r.failure.kind, "door_closed", code);
      assert.equal(supports(a, "explain"), true, code);
    }
    for (const status of [404, 405]) {
      const b = api(mockHttp(() => reply(status, "")));
      const r = await b.explain({ remote: "https://x.test/a/b" }, "f1");
      assert.equal(r.ok ? null : r.failure.kind, "feature_unavailable");
      assert.equal(supports(b, "explain"), false);
    }
  });
  it("403 not_on_plan switches Explain off for the session (the plan has no AI features for findings)", async () => {
    const a = api(mockHttp(() => refusal(403, "not_on_plan", "Your organisation's plan does not include the AI features for findings.")));
    const r = await a.explain({ remote: "https://x.test/a/b" }, "f1");
    assert.equal(r.ok ? null : r.failure.kind, "refused");
    assert.equal(supports(a, "explain"), false);
  });
  it("429 says how long to wait when the platform's sentence does not", () => {
    assert.equal(explainRefusal({ kind: "rate_limited", message: "Too many explanations this minute. Try again in 40 seconds.", retryAfterSec: 40 }), "Too many explanations this minute. Try again in 40 seconds.");
    assert.equal(explainRefusal({ kind: "rate_limited", message: "Slow down.", retryAfterSec: 12 }), "Slow down. Try again in 12 seconds.");
  });
  it("a timeout or a dropped connection is said as Explain's, not as findings", () => {
    assert.match(explainRefusal({ kind: "timeout", message: "x" }), /AI provider took too long/);
    assert.match(explainRefusal({ kind: "offline", message: "x" }), /could not be explained/);
  });
  it("waits up to 45 s, longer than the 40 s the platform allows its provider", () => {
    assert.equal(TIMEOUT_MS.explain, 45_000);
    assert.ok(TIMEOUT_MS.explain > 40_000);
  });
  it("sends nothing but the finding's id and the repository, and keeps to the platform's 4 kB", async () => {
    const http = mockHttp(() => ok(answer));
    await api(http).explain({ remote: "https://github.com/acme/web.git" }, "f1");
    assert.deepEqual(Object.keys(body(http)).sort(), ["findingId", "remote"]);
    assert.ok(http.calls[0]!.body!.length < 4_000);
  });
  it("is hidden when the session lists features without it, and offered when it lists it; a missing list probes as before", () => {
    const base = { contract: () => 1 as number | null };
    assert.equal(supports({ ...base, features: ["bom", "ai-inventory"] }, "explain"), false);
    assert.equal(supports({ ...base, features: ["bom", "explain"] }, "explain"), true);
    assert.equal(supports({ ...base, features: [] }, "bom"), false);
    assert.equal(supports({ ...base, features: null }, "explain"), true);
    assert.equal(supports({ ...base }, "explain"), true);
    assert.equal(supports({ ...base, features: ["exceptions"] }, "exceptionRequests"), true, "the platform calls the request to close 'exceptions'");
    assert.equal(supports({ ...base, features: ["explain"], unavailable: new Set(["explain" as const]) }, "explain"), false, "a listed feature that answered no such route is still off");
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
  it("shows the platform's closing sentence as the plain text it is, last in the answer", () => {
    const html = explanationHtml(subject, answer);
    assert.ok(html.includes("Written by AI (Mistral AI, model m) from what Valystrum holds about this finding, not from your code. It may be wrong: check it before you rely on it."));
    assert.ok(explanationText(subject, answer).includes(answer.explanation.trim()));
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
