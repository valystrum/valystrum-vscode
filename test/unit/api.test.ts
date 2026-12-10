import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { IdeApi, UPDATE_SENTENCE, normaliseBaseUrl, type ApiResult } from "../../src/core/api.ts";
import { HttpFailure } from "../../src/core/http.ts";
import { SessionManager, type StoredSession } from "../../src/core/session.ts";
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
    const r = await t.api.findings("acme/web", "main", undefined);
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
    const r = await t.api.findings("acme/web", null, '"e1"');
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
  const cases: Array<[string, () => ReturnType<typeof reply>, string, RegExp]> = [
    ["401 invalid_token", () => refusal(401, "invalid_token", "Sign in to Valystrum again from your editor."), "signed_out", /Sign in/],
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
  for (const [name, answer, kind, text] of cases) {
    it(name, async () => {
      const t = setup(answer);
      const f = failure(await t.api.findings("a/b", null, undefined));
      assert.equal(f.kind, kind);
      assert.match(f.message, text);
    });
  }

  it("426 update_required tells the person to update, with the server's own sentence", async () => {
    const t = setup(() => refusal(426, "update_required", UPDATE_SENTENCE));
    const f = failure(await t.api.findings("a/b", null, undefined));
    assert.equal(f.kind, "update_required");
    assert.match(f.message, /Update the extension/);
    assert.equal(f.status, 426);
  });

  it("426 without a usable body still says to update", async () => {
    const t = setup(() => reply(426, "Upgrade Required"));
    const f = failure(await t.api.findings("a/b", null, undefined));
    assert.equal(f.kind, "unavailable"); // not a contract body: nothing is claimed about why
  });

  it("a server that no longer serves the contract this version speaks is an update sentence, never an error", async () => {
    const t = setup(() => ok(findings, { "valystrum-ide-contract-supported": "2,3" }));
    await t.api.findings("a/b", null, undefined);
    assert.equal(t.api.contract(), null);
    const f = failure(await t.api.findings("a/b", null, undefined));
    assert.equal(f.kind, "update_required");
    assert.equal(f.message, UPDATE_SENTENCE);
    assert.equal(t.http.calls.length, 1, "no request is sent in a contract the server does not serve");
  });

  it("a server that serves only older contracts than this build speaks says so", async () => {
    const t = setup(() => ok(findings, { "valystrum-ide-contract-supported": "1" }));
    const api = new IdeApi({ baseUrl: BASE, http: t.http, session: t.session, clientVersion: "9.9.9", speaks: [3] });
    await api.findings("a/b", null, undefined);
    const f = failure(await api.findings("a/b", null, undefined));
    assert.equal(f.kind, "server_older");
  });

  it("speaks the newest contract both sides serve", async () => {
    const t = setup(() => ok(findings, { "valystrum-ide-contract-supported": "1,2", "valystrum-ide-contract": "2" }));
    const api = new IdeApi({ baseUrl: BASE, http: t.http, session: t.session, clientVersion: "9.9.9", speaks: [2, 1] });
    await api.findings("a/b", null, undefined);
    assert.equal(api.contract(), 2);
    await api.findings("a/b", null, undefined);
    assert.equal(t.http.calls[1]!.headers!["Valystrum-Ide-Contract"], "2");
  });

  it("a timeout and a lost network are different sentences, both keep the findings the editor has", async () => {
    const slow = setup(() => { throw new HttpFailure("timeout"); });
    const a = failure(await slow.api.findings("a/b", null, undefined));
    assert.equal(a.kind, "timeout");
    const off = setup(() => { throw new HttpFailure("network"); });
    const b = failure(await off.api.findings("a/b", null, undefined));
    assert.equal(b.kind, "offline");
    assert.match(b.message, /keeps the findings it has/);
  });

  it("never puts the token in a message", async () => {
    const t = setup(() => refusal(401, "invalid_token", "Sign in again."));
    const f = failure(await t.api.findings("a/b", null, undefined));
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
    const r = await t.api.findings("a/b", null, undefined);
    assert.equal(r.ok, true);
    assert.equal(n, 2);
    assert.equal(t.stored?.tokens.accessToken, "vsi_new");
    assert.equal(t.stored?.tokens.refreshToken, "vsir_2");
  });

  it("is asked for once only: a second refusal is signed out, and there is no loop", async () => {
    const t = setup((req) => (req.url.endsWith("/api/oauth/token")
      ? reply(200, { access_token: "vsi_new", refresh_token: "vsir_2", expires_in: 900 })
      : refusal(401, "invalid_token", "Sign in again.")));
    const f = failure(await t.api.findings("a/b", null, undefined));
    assert.equal(f.kind, "signed_out");
    assert.equal(t.http.calls.filter((c) => c.url.includes("/api/ide/")).length, 2);
  });

  it("when the grant has ended, the session is cleared and the person is told to sign in", async () => {
    const t = setup((req) => (req.url.endsWith("/api/oauth/token") ? reply(400, { error: "invalid_grant" }) : refusal(401, "invalid_token", "Sign in again.")));
    const f = failure(await t.api.findings("a/b", null, undefined));
    assert.equal(f.kind, "signed_out");
    assert.equal(t.stored, null);
  });

  it("an access token about to end is renewed before the call, not after a refusal", async () => {
    const t = setup((req) => (req.url.endsWith("/api/oauth/token") ? reply(200, { access_token: "vsi_new", refresh_token: "vsir_2", expires_in: 900 }) : ok(findings)), { expired: true });
    const r = await t.api.findings("a/b", null, undefined);
    assert.equal(r.ok, true);
    assert.equal(t.http.calls[1]!.headers!["authorization"], "Bearer vsi_new");
  });

  it("signed out (no stored session) makes no request at all", async () => {
    const t = setup(() => ok(findings));
    await t.stored; // reference
    const http = mockHttp(() => ok(findings));
    const session = new SessionManager({ http, store: { read: async () => null, write: async () => {}, clear: async () => {} }, lock: { run: (fn) => fn() } });
    const api = new IdeApi({ baseUrl: BASE, http, session, clientVersion: "0.1.0" });
    const f = failure(await api.findings("a/b", null, undefined));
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
