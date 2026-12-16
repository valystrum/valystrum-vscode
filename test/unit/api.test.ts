import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { IdeApi, UPDATE_SENTENCE, normaliseBaseUrl, type ApiResult } from "../../src/core/api.ts";
import { HttpFailure } from "../../src/core/http.ts";
import { SessionManager, type StoredSession } from "../../src/core/session.ts";
import { supports } from "../../src/core/phase2.ts";
import { TIMEOUT_MS } from "../../src/core/contract.ts";
import { mockHttp, ok, refusal, reply } from "./helpers.ts";

const BASE = "https://app.example.test";
const findings = {
  repository: { id: "r1", provider: "github", fullName: "acme/web", defaultBranch: "main" },
  scan: { id: "s1", branch: "main", commitSha: "abc1234def", scannedAt: "2026-12-10T10:00:00Z", passed: false, url: "https://app.example.test/x" },
  otherBranch: false, asset: null, controls: [], findings: [], secrets: [], packages: [], more: { findings: 0, secrets: 0, packages: 0 },
};

function setup(handler: Parameters<typeof mockHttp>[0], opts: { expired?: boolean } = {}) {
  const http = mockHttp(handler);
  let stored: StoredSession | null = { baseUrl: BASE, clientId: "c1", signedInAt: 0, tokens: { accessToken: "vsi_good", accessExpiresAt: Date.now() + (opts.expired ? -1000 : 600_000), refreshToken: "vsir_1" } };
  const session = new SessionManager({
    http,
    store: { read: async () => stored, write: async (s) => { stored = s; }, clear: async () => { stored = null; } },
    lock: { run: (fn) => fn() },
  });
  const api = new IdeApi({ baseUrl: BASE, http, session, clientVersion: "0.1.0" });
  return { api, http, session, get stored() { return stored; } };
}

const failure = (r: ApiResult<unknown>) => { assert.equal(r.ok, false); return (r as { ok: false; failure: import("../../src/core/api.ts").Failure }).failure; };

describe("a request", () => {
  it("carries the token, the contract version and the client name, and uses the read timeout for findings", async () => {
    const t = setup(() => ok(findings, { etag: '"e1"' }));
    const r = await t.api.findings({ repo: "acme/web" }, "main", undefined);
    assert.equal(r.ok, true);
    const req = t.http.calls[0]!;
    assert.equal(req.headers!["authorization"], "Bearer vsi_good");
    assert.equal(req.headers!["Valystrum-Ide-Contract"], "1");
    assert.equal(req.headers!["Valystrum-Ide-Client"], "valystrum-vscode/0.1.0");
    assert.equal(req.timeoutMs, TIMEOUT_MS.read);
    assert.equal(req.url, `${BASE}/api/ide/findings?repo=acme%2Fweb&branch=main`);
    assert.equal((r as { etag?: string }).etag, '"e1"');
  });

  it("gives a scan 25 seconds and a package check 5", async () => {
    const t = setup((req) => (req.url.endsWith("/scan") ? ok({ status: "ok", files: [], rulesets: {} }) : ok({ vulnerable: [], unanswered: [] })));
    await t.api.scan({ repo: "acme/web", files: [{ path: "a.ts", content: "x" }] });
    await t.api.packages({ packages: [{ ecosystem: "npm", name: "a", version: "1.0.0" }] });
    assert.deepEqual(t.http.calls.map((c) => c.timeoutMs), [25_000, 5_000]);
    assert.equal(t.http.calls[0]!.headers!["content-type"], "application/json");
  });

  it("sends the saved ETag and reads 304 as unchanged", async () => {
    const t = setup(() => reply(304, ""));
    const r = await t.api.findings({ repo: "acme/web" }, null, '"e1"');
    assert.deepEqual(r, { ok: true, notModified: true });
    assert.equal(t.http.calls[0]!.headers!["if-none-match"], '"e1"');
    assert.ok(!t.http.calls[0]!.url.includes("branch="));
  });

  it("passes the caller's cancel signal to the HTTP layer and reports a cancel as cancelled, not as an error", async () => {
    const t = setup(() => { throw new HttpFailure("cancelled"); });
    const ac = new AbortController();
    const f = failure(await t.api.scan({ repo: "a/b", files: [{ path: "a.ts", content: "x" }] }, ac.signal));
    assert.equal(f.kind, "cancelled");
    assert.equal(t.http.calls[0]!.signal, ac.signal);
  });
});

describe("what goes wrong, in a sentence a person can read", () => {
  const cases: Array<[string, (req: { url: string }) => ReturnType<typeof reply>, string, RegExp]> = [
    // The access token is refused, and the renewal is refused as the token endpoint does when the grant has ended.
    ["401 invalid_token", (req) => (req.url.endsWith("/api/oauth/token") ? reply(400, { error: "invalid_grant" }) : refusal(401, "invalid_token", "Sign in to Valystrum again from your editor.")), "signed_out", /Sign in/],
    // The renewal meets a firewall's page instead: that says nothing about the grant, so the person is not signed out.
    ["401 invalid_token, and a renewal that gets no OAuth answer", (req) => (req.url.endsWith("/api/oauth/token") ? reply(403, "<html>Blocked</html>") : refusal(401, "invalid_token", "Sign in to Valystrum again from your editor.")), "offline", /./],
    ["403 switched_off", () => refusal(403, "switched_off", "The editor extension is switched off for Acme. An owner can switch it on."), "refused", /switched off/],
    ["403 not_on_plan", () => refusal(403, "not_on_plan", "Your plan does not include the Dev pipeline."), "refused", /plan/],
    ["403 second_factor_required", () => refusal(403, "second_factor_required", "Your account has no second factor."), "refused", /second factor/],
    ["404 unknown_repository", () => refusal(404, "unknown_repository", "Valystrum holds no repository of this name."), "unknown_repository", /no repository/],
    ["422 secret_file", () => refusal(422, "secret_file", "files[0] is a secrets file by its name."), "invalid", /secrets file/],
    ["429 rate_limited with Retry-After", () => refusal(429, "rate_limited", "Too many checks this minute. Try again in 40 seconds.", 40, { "retry-after": "40" }), "rate_limited", /Too many/],
    ["500 internal_error", () => refusal(500, "internal_error", "Valystrum could not answer just now."), "unavailable", /could not answer/],
    ["503 paused", () => refusal(503, "paused", "Paused by Valystrum."), "unavailable", /Paused/],
    ["an HTML error page from a proxy", () => reply(502, "<html>Bad gateway</html>"), "unavailable", /could not answer just now/],
    ["404 with no body (the door does not exist)", () => reply(404, ""), "door_closed", /no editor door/],
    ["a 200 that is not the contract's envelope", () => reply(200, "<html>captive portal</html>"), "unavailable", /Update the extension/],
    ["a 200 whose data has lost a field", () => ok({ ...findings, repository: undefined }), "unavailable", /Update the extension/],
  ];
  it("a wait the server asks for is taken up to 15 minutes", async () => {
    const t = setup(() => refusal(429, "rate_limited", "Too many checks.", 1e12, { "retry-after": "1e12" }));
    assert.equal(failure(await t.api.findings({ repo: "a/b" }, null, undefined)).retryAfterSec, 900);
  });
  for (const [name, answer, kind, text] of cases) {
    it(name, async () => {
      const t = setup(answer);
      const f = failure(await t.api.findings({ repo: "a/b" }, null, undefined));
      assert.equal(f.kind, kind);
      assert.match(f.message, text);
    });
  }

  it("426 update_required tells the person to update, with the server's own sentence", async () => {
    const t = setup(() => refusal(426, "update_required", UPDATE_SENTENCE));
    const f = failure(await t.api.findings({ repo: "a/b" }, null, undefined));
    assert.equal(f.kind, "update_required");
    assert.match(f.message, /Update the extension/);
    assert.equal(f.status, 426);
  });

  it("426 without a usable body still says to update", async () => {
    const t = setup(() => reply(426, "Upgrade Required"));
    const f = failure(await t.api.findings({ repo: "a/b" }, null, undefined));
    assert.equal(f.kind, "unavailable"); // not a contract body: nothing is claimed about why
  });

  it("a server that no longer serves the contract this version speaks is an update sentence, never an error", async () => {
    const t = setup(() => ok(findings, { "valystrum-ide-contract-supported": "2,3" }));
    await t.api.findings({ repo: "a/b" }, null, undefined);
    assert.equal(t.api.contract(), null);
    const f = failure(await t.api.findings({ repo: "a/b" }, null, undefined));
    assert.equal(f.kind, "update_required");
    assert.equal(f.message, UPDATE_SENTENCE);
    assert.equal(t.http.calls.length, 1, "no request is sent in a contract the server does not serve");
  });

  it("asks again after a refresh, so one wrong answer about the versions does not block the editor until it is reloaded", async () => {
    let served = "2";
    const t = setup(() => ok(findings, { "valystrum-ide-contract-supported": served }));
    await t.api.findings({ repo: "a/b" }, null, undefined);
    assert.equal(failure(await t.api.findings({ repo: "a/b" }, null, undefined)).kind, "update_required");
    served = "1";
    t.api.reprobe();
    assert.equal((await t.api.findings({ repo: "a/b" }, null, undefined)).ok, true);
    assert.equal(t.http.calls.length, 2);
    assert.equal(t.api.contract(), 1);
  });

  it("a server that serves only older contracts than this build speaks says so", async () => {
    const t = setup(() => ok(findings, { "valystrum-ide-contract-supported": "1" }));
    const api = new IdeApi({ baseUrl: BASE, http: t.http, session: t.session, clientVersion: "9.9.9", speaks: [3] });
    await api.findings({ repo: "a/b" }, null, undefined);
    const f = failure(await api.findings({ repo: "a/b" }, null, undefined));
    assert.equal(f.kind, "server_older");
  });

  it("speaks the newest contract both sides serve", async () => {
    const t = setup(() => ok(findings, { "valystrum-ide-contract-supported": "1,2", "valystrum-ide-contract": "2" }));
    const api = new IdeApi({ baseUrl: BASE, http: t.http, session: t.session, clientVersion: "9.9.9", speaks: [2, 1] });
    await api.findings({ repo: "a/b" }, null, undefined);
    assert.equal(api.contract(), 2);
    await api.findings({ repo: "a/b" }, null, undefined);
    assert.equal(t.http.calls[1]!.headers!["Valystrum-Ide-Contract"], "2");
  });

  it("a timeout and a lost network are different sentences, both keep the findings the editor has", async () => {
    const slow = setup(() => { throw new HttpFailure("timeout"); });
    const a = failure(await slow.api.findings({ repo: "a/b" }, null, undefined));
    assert.equal(a.kind, "timeout");
    const off = setup(() => { throw new HttpFailure("network"); });
    const b = failure(await off.api.findings({ repo: "a/b" }, null, undefined));
    assert.equal(b.kind, "offline");
    assert.match(b.message, /keeps the findings it has/);
  });

  it("never puts the token in a message", async () => {
    const t = setup(() => refusal(401, "invalid_token", "Sign in again."));
    const f = failure(await t.api.findings({ repo: "a/b" }, null, undefined));
    assert.ok(!JSON.stringify(f).includes("vsi_"));
  });
});

describe("a refused token", () => {
  it("is renewed once and the call asked again with the new token", async () => {
    let n = 0;
    const t = setup((req) => {
      if (req.url.endsWith("/api/oauth/token")) return reply(200, { access_token: "vsi_new", refresh_token: "vsir_2", expires_in: 900, token_type: "Bearer", scope: "ide" });
      n++;
      return req.headers!["authorization"] === "Bearer vsi_good" ? refusal(401, "invalid_token", "Sign in again.") : ok(findings);
    });
    const r = await t.api.findings({ repo: "a/b" }, null, undefined);
    assert.equal(r.ok, true);
    assert.equal(n, 2);
    assert.equal(t.stored?.tokens.accessToken, "vsi_new");
    assert.equal(t.stored?.tokens.refreshToken, "vsir_2");
  });

  it("is asked for once only: a second refusal is signed out, and there is no loop", async () => {
    const t = setup((req) => (req.url.endsWith("/api/oauth/token")
      ? reply(200, { access_token: "vsi_new", refresh_token: "vsir_2", expires_in: 900 })
      : refusal(401, "invalid_token", "Sign in again.")));
    const f = failure(await t.api.findings({ repo: "a/b" }, null, undefined));
    assert.equal(f.kind, "signed_out");
    assert.equal(t.http.calls.filter((c) => c.url.includes("/api/ide/")).length, 2);
  });

  it("when the grant has ended, the session is cleared and the person is told to sign in", async () => {
    const t = setup((req) => (req.url.endsWith("/api/oauth/token") ? reply(400, { error: "invalid_grant" }) : refusal(401, "invalid_token", "Sign in again.")));
    const f = failure(await t.api.findings({ repo: "a/b" }, null, undefined));
    assert.equal(f.kind, "signed_out");
    assert.equal(t.stored, null);
  });

  it("an access token about to end is renewed before the call, not after a refusal", async () => {
    const t = setup((req) => (req.url.endsWith("/api/oauth/token") ? reply(200, { access_token: "vsi_new", refresh_token: "vsir_2", expires_in: 900 }) : ok(findings)), { expired: true });
    const r = await t.api.findings({ repo: "a/b" }, null, undefined);
    assert.equal(r.ok, true);
    assert.equal(t.http.calls[1]!.headers!["authorization"], "Bearer vsi_new");
  });

  it("signed out (no stored session) makes no request at all", async () => {
    const t = setup(() => ok(findings));
    await t.stored; // reference
    const http = mockHttp(() => ok(findings));
    const session = new SessionManager({ http, store: { read: async () => null, write: async () => {}, clear: async () => {} }, lock: { run: (fn) => fn() } });
    const api = new IdeApi({ baseUrl: BASE, http, session, clientVersion: "0.1.0" });
    const f = failure(await api.findings({ repo: "a/b" }, null, undefined));
    assert.equal(f.kind, "signed_out");
    assert.equal(http.calls.length, 0);
  });
});

describe("the server address", () => {
  it("is https, or http on a loopback address only, with nothing after the host", () => {
    assert.equal(normaliseBaseUrl("https://app.valystrum.io"), "https://app.valystrum.io");
    assert.equal(normaliseBaseUrl("https://app.valystrum.io/"), "https://app.valystrum.io");
    assert.equal(normaliseBaseUrl("http://127.0.0.1:3000"), "http://127.0.0.1:3000");
    assert.equal(normaliseBaseUrl("http://localhost:3000"), "http://localhost:3000");
    for (const bad of ["http://app.valystrum.io", "https://user:pw@app.valystrum.io", "https://app.valystrum.io/path", "https://app.valystrum.io?x=1", "ftp://x", "not a url", "javascript:alert(1)"]) {
      assert.equal(normaliseBaseUrl(bad), null, bad);
    }
  });
});

describe("the platform of v0.56.0: the session, the remote, the requests to close a finding", () => {
  const exc = { id: "q1", findingId: "f1", finding: { number: 41, status: "open", url: "https://app.example.test/f" }, kind: "false_positive", reason: "Test data", reviewAt: null, state: "pending", createdAt: "2026-12-11T10:00:00Z", expiresAt: "2027-01-10T10:00:00Z", needsSecond: false, approvalsLeft: 1, decisions: [] };

  it("reads the organisation the token belongs to, with no query and no body", async () => {
    const t = setup(() => ok({ organisation: { id: "o1", slug: "acme", name: "Acme BV" } }));
    const r = await t.api.session();
    assert.deepEqual(r.ok && "data" in r ? r.data : null, { organisation: { id: "o1", slug: "acme", name: "Acme BV" } });
    assert.equal(t.http.calls[0]!.url, `${BASE}/api/ide/session`);
    assert.equal(t.http.calls[0]!.method, "GET");
    assert.equal(t.http.calls[0]!.body, undefined);
  });

  it("keeps the features the session lists, and forgets them on sign-out; an older Valystrum sends none", async () => {
    const org = { id: "o1", slug: "acme", name: "Acme BV" };
    const t = setup(() => ok({ organisation: org, features: ["bom", "explain", "later"] }));
    assert.equal(t.api.features, null, "nothing read yet");
    await t.api.session();
    assert.deepEqual(t.api.features, ["bom", "explain"]);
    t.api.forgetSession();
    assert.equal(t.api.features, null);
    const older = setup(() => ok({ organisation: org }));
    await older.api.session();
    assert.equal(older.api.features, null);
  });

  it("reads the AI inventory by the folder's remote, validates it and takes a 404 with no body as an older Valystrum", async () => {
    const inv = { repository: { id: "r1", fullName: "acme/web" }, items: [{ kind: "model_file", name: "w.pkl", provider: null, review: "unreviewed", format: "pickle" }], truncated: true };
    const t = setup(() => ok(inv));
    const r = await t.api.aiInventory({ remote: "https://github.com/acme/web.git" });
    assert.deepEqual(r.ok && "data" in r ? r.data : null, inv);
    const u = new URL(t.http.calls[0]!.url);
    assert.equal(u.pathname, "/api/ide/ai-inventory");
    assert.equal(u.searchParams.get("remote"), "https://github.com/acme/web.git");
    assert.equal(t.http.calls[0]!.method, "GET");
    assert.equal(t.http.calls[0]!.body, undefined);
    const bad = setup(() => ok({ ...inv, items: [{ ...inv.items[0], review: "maybe" }] }));
    assert.equal(failure(await bad.api.aiInventory({ repo: "acme/web" })).kind, "unavailable");
    const old = setup(() => reply(404, ""));
    assert.equal(failure(await old.api.aiInventory({ repo: "acme/web" })).kind, "feature_unavailable");
    assert.ok(old.api.unavailable.has("aiInventory"));
    const unknown = setup(() => refusal(404, "unknown_repository", "Valystrum holds no repository of this name."));
    assert.equal(failure(await unknown.api.aiInventory({ repo: "acme/web" })).kind, "unknown_repository");
    assert.ok(!unknown.api.unavailable.has("aiInventory"), "a body that names a code is not 'no such route'");
  });

  it("reads the cryptography inventory by the folder's remote alone, validates it and takes a bare 404 as an older Valystrum", async () => {
    const inv = { repository: { id: "r1", fullName: "acme/web" }, items: [{ kind: "protocol", name: "TLS 1.0", pqClass: "broken", weak: "TLS 1.0 is deprecated", review: "unreviewed", expires: null }], truncated: false };
    const t = setup(() => ok(inv));
    const r = await t.api.cryptoInventory({ remote: "https://github.com/acme/web.git" });
    assert.deepEqual(r.ok && "data" in r ? r.data : null, inv);
    const u = new URL(t.http.calls[0]!.url);
    assert.deepEqual([u.pathname, [...u.searchParams.keys()], t.http.calls[0]!.method, t.http.calls[0]!.body], ["/api/ide/crypto-inventory", ["remote"], "GET", undefined]);
    const bad = setup(() => ok({ ...inv, items: [{ ...inv.items[0], pqClass: "safe" }] }));
    assert.equal(failure(await bad.api.cryptoInventory({ repo: "acme/web" })).kind, "unavailable");
    const old = setup(() => reply(404, ""));
    assert.equal(failure(await old.api.cryptoInventory({ repo: "acme/web" })).kind, "feature_unavailable");
    assert.ok(old.api.unavailable.has("cryptoInventory"));
  });

  it("asks for a repository by the folder's remote, encoded, and never by a typed name", async () => {
    const t = setup(() => ok(findings));
    await t.api.findings({ remote: "https://github.com/acme/web.git" }, "main", undefined);
    const u = new URL(t.http.calls[0]!.url);
    assert.equal(u.pathname, "/api/ide/findings");
    assert.equal(u.searchParams.get("remote"), "https://github.com/acme/web.git");
    assert.equal(u.searchParams.get("repo"), null);
    assert.equal(u.searchParams.get("branch"), "main");
  });

  it("sends the client header as <name>/<semver>, cutting a pre-release suffix and never sending a bad one", async () => {
    for (const [version, sent] of [["0.1.0", "valystrum-vscode/0.1.0"], ["1.2.3-pre.4", "valystrum-vscode/1.2.3"], ["12.0.1+build", "valystrum-vscode/12.0.1"], ["junk", "valystrum-vscode/0.0.0"], ["", "valystrum-vscode/0.0.0"]] as const) {
      const http = mockHttp(() => ok(findings));
      const session = new SessionManager({ http, store: { read: async () => ({ baseUrl: BASE, clientId: "c", signedInAt: 0, tokens: { accessToken: "vsi_g", accessExpiresAt: Date.now() + 600_000, refreshToken: "vsir_1" } }), write: async () => {}, clear: async () => {} }, lock: { run: (fn) => fn() } });
      await new IdeApi({ baseUrl: BASE, http, session, clientVersion: version }).session();
      assert.equal(http.calls[0]!.headers!["Valystrum-Ide-Client"], sent, version);
    }
  });

  it("lists the person's own requests of a repository by remote", async () => {
    const t = setup(() => ok({ repository: { id: "r1", fullName: "acme/web" }, requests: [exc], more: 0 }));
    const r = await t.api.exceptionRequests({ remote: "https://github.com/acme/web.git" });
    assert.equal(r.ok && "data" in r ? r.data.requests[0]!.state : null, "pending");
    assert.equal(new URL(t.http.calls[0]!.url).searchParams.get("remote"), "https://github.com/acme/web.git");
  });

  it("posts a request with the remote in the body, and reads the request back", async () => {
    const t = setup(() => ok({ request: exc }));
    const r = await t.api.askToClose({ remote: "https://github.com/acme/web.git" }, { findingId: "f1", kind: "false_positive", reason: "Test data" });
    assert.equal(r.ok && "data" in r ? r.data.id : null, "q1");
    const c = t.http.calls[0]!;
    assert.equal(c.method, "POST");
    assert.equal(c.url, `${BASE}/api/ide/exception-requests`);
    assert.deepEqual(JSON.parse(c.body!), { remote: "https://github.com/acme/web.git", findingId: "f1", kind: "false_positive", reason: "Test data" });
    assert.equal(c.timeoutMs, TIMEOUT_MS.write);
  });

  it("turns the new refusals into sentences: no such finding, a request already waits, the finding is not open", async () => {
    for (const [status, code, message] of [[404, "unknown_finding", "That finding is not a finding of this repository in your organisation."], [409, "request_exists", "A request of this kind already waits for this finding."], [422, "finding_not_open", "Only an open finding can be asked to close."]] as const) {
      const t = setup(() => refusal(status, code, message));
      const f = failure(await t.api.askToClose({ remote: "https://x.test/a/b" }, { findingId: "f1", kind: "false_positive", reason: "r" }));
      assert.deepEqual([f.kind, f.code, f.message], ["invalid", code, message]);
    }
  });

  it("an older Valystrum (404 with no body) switches the three features off, only the one asked", async () => {
    const t = setup(() => reply(404, ""));
    assert.equal(failure(await t.api.exceptionRequests({ remote: "https://x.test/a/b" })).kind, "feature_unavailable");
    assert.deepEqual([...t.api.unavailable], ["exceptionRequests"]);
    // Findings keep their own reading of a 404 with no body: the whole door is closed.
    assert.equal(failure(await t.api.findings({ remote: "https://x.test/a/b" }, null, undefined)).kind, "door_closed");
    assert.deepEqual([...t.api.unavailable], ["exceptionRequests"]);
  });

  it("a plan without the findings register (403 not_on_plan) switches requests off for the session, with the server's sentence for the one call", async () => {
    const t = setup(() => refusal(403, "not_on_plan", "Your organisation's plan does not include the findings register."));
    const f = failure(await t.api.exceptionRequests({ remote: "https://x.test/a/b" }));
    assert.deepEqual([f.kind, f.code], ["refused", "not_on_plan"]);
    assert.deepEqual([...t.api.unavailable], ["exceptionRequests"]);
    // The first three reads are not features of this kind: a plan refusal there is the door's own.
    const g = setup(() => refusal(403, "not_on_plan", "no"));
    await g.api.findings({ remote: "https://x.test/a/b" }, null, undefined);
    assert.deepEqual([...g.api.unavailable], []);
  });

  it("a 400 for a remote the platform cannot read is the request's fault, not the door's", async () => {
    const t = setup(() => refusal(400, "invalid_request", "remote is not the address of a git repository: use the https or ssh address of the remote."));
    assert.equal(failure(await t.api.findings({ remote: "https://x.test/a/b" }, null, undefined)).kind, "invalid");
  });
});

describe("controls and feedback (platform v0.62.0)", () => {
  const org = { id: "o", slug: "s", name: "n" };

  it("are asked only when the session lists them", async () => {
    const at = async (features: string[] | undefined) => {
      const t = setup(() => ok({ organisation: org, ...(features ? { features } : {}) }));
      await t.api.session();
      return [supports(t.api, "controls"), supports(t.api, "feedback")];
    };
    assert.deepEqual(await at(["gate", "controls", "feedback"]), [true, true]);
    assert.deepEqual(await at(["gate"]), [false, false]);
    assert.deepEqual(await at(undefined), [false, false], "an older Valystrum sends no list: never probed");
  });

  it("reads the controls table with no parameter, under the read timeout", async () => {
    const t = setup(() => ok({ rows: [] }));
    assert.deepEqual(await t.api.controls(), { ok: true, data: { rows: [] }, etag: undefined });
    assert.equal(t.http.calls[0]!.url, `${BASE}/api/ide/controls`);
    assert.equal(t.http.calls[0]!.timeoutMs, TIMEOUT_MS.read);
  });

  it("sends a note as rule, reason and note, nothing else", async () => {
    const t = setup(() => ok({}));
    const r = await t.api.feedback({ rule: "SAST-eval", reason: "advice_unclear", note: "Which call?" });
    assert.equal(r.ok, true);
    const req = t.http.calls[0]!;
    assert.equal(req.method, "POST");
    assert.equal(req.url, `${BASE}/api/ide/feedback`);
    assert.equal(req.timeoutMs, TIMEOUT_MS.write);
    assert.deepEqual(JSON.parse(req.body as string), { rule: "SAST-eval", reason: "advice_unclear", note: "Which call?" });
  });

  it("gives the server's sentence for a note that holds a secret, as a fault of the request", async () => {
    const t = setup(() => refusal(422, "secret_in_note", "This note looks like it holds a secret."));
    const f = failure(await t.api.feedback({ rule: "r", reason: "other" }));
    assert.deepEqual([f.kind, f.code, f.message], ["invalid", "secret_in_note", "This note looks like it holds a secret."]);
    assert.equal(t.api.unavailable.size, 0, "the feature stays on");
  });

  it("switches off the one feature an older Valystrum answers no route for", async () => {
    const t = setup(() => reply(404, ""));
    assert.equal(failure(await t.api.controls()).kind, "feature_unavailable");
    assert.deepEqual([...t.api.unavailable], ["controls"]);
    await t.api.feedback({ rule: "r", reason: "other" });
    assert.deepEqual([...t.api.unavailable], ["controls", "feedback"]);
  });
});
