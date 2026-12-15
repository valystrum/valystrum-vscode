import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { readRenewAnswer, readSignInAnswer, TokenDesk, tokenSource } from "../../src/core/hand-out.ts";
import { IdeApi } from "../../src/core/api.ts";
import { endLegacySession, SessionManager, type StoredSession } from "../../src/core/session.ts";
import { mockHttp, reply } from "./helpers.ts";

const BASE = "https://app.example.test";
const stored = (over: Partial<StoredSession["tokens"]> = {}): StoredSession => ({ id: "s1", baseUrl: BASE, clientId: "c", signedInAt: 0, tokens: { accessToken: "vsi_1", refreshToken: "vsir_1", accessExpiresAt: 1_000_000, ...over } });
const rotated = (n: number) => reply(200, { access_token: `vsi_${n}`, refresh_token: `vsir_${n}`, expires_in: 900 });

function desk(initial: StoredSession | null, handler: Parameters<typeof mockHttp>[0] = () => rotated(2), address: string | null = BASE) {
  let s = initial;
  const http = mockHttp(handler);
  const manager = new SessionManager({
    http, now: () => 0,
    store: { read: async () => s, write: async (v) => { s = v; }, clear: async () => { s = null; } },
    lock: { run: (fn) => fn() },
  });
  const d = new TokenDesk({ address: () => address, manager: () => manager, read: async () => s });
  return { d, http, get stored() { return s; } };
}

describe("the sign-in part hands out a session", () => {
  it("with the access token only: the refresh token never leaves it", async () => {
    const t = desk(stored());
    const out = await t.d.sessions([BASE]);
    assert.deepEqual(out, [{ id: "s1", accessToken: "vsi_1", account: { id: BASE, label: "app.example.test" }, scopes: [BASE] }]);
    assert.ok(!JSON.stringify(out).includes("vsir_"));
  });
  it("renews an access token that is about to end before it hands it out", async () => {
    const t = desk(stored({ accessExpiresAt: 0 }));
    assert.equal((await t.d.sessions([BASE]))[0]!.accessToken, "vsi_2");
    assert.equal(t.stored!.tokens.refreshToken, "vsir_2", "the rotated refresh token stays in the sign-in part's store");
  });
  it("only for the address this machine's settings name, never one another extension asks for", async () => {
    const t = desk(stored());
    assert.deepEqual(await t.d.sessions(["https://elsewhere.test"]), []);
    assert.deepEqual(await t.d.sessions([BASE, "https://elsewhere.test"]), []);
    assert.deepEqual(await desk(stored(), undefined, null).d.sessions([BASE]), [], "no usable address in the settings");
    assert.equal(t.http.calls.length, 0);
  });
  it("hands out nothing when signed out", async () => {
    assert.deepEqual(await desk(null).d.sessions([BASE]), []);
  });
  it("hands out the token there is when a renewal cannot be made now, so the request says why", async () => {
    const t = desk(stored({ accessExpiresAt: 0 }), () => { throw new Error("network"); });
    assert.equal((await t.d.sessions([BASE]))[0]!.accessToken, "vsi_1");
  });
});

describe("a renewal asked for after a refused token", () => {
  it("renews when the refused token is the one handed out, and answers without a token", async () => {
    const t = desk(stored());
    const r = await t.d.renew({ baseUrl: BASE, refused: "vsi_1" });
    assert.deepEqual(r, { ok: true });
    assert.equal(t.stored!.tokens.accessToken, "vsi_2");
  });
  it("does not renew for a token that is not the one handed out (another extension guessing)", async () => {
    const t = desk(stored());
    assert.deepEqual(await t.d.renew({ baseUrl: BASE, refused: "anything" }), { ok: true });
    assert.equal(t.http.calls.length, 0);
  });
  it("refuses another address or a malformed request", async () => {
    const t = desk(stored());
    for (const bad of [{ baseUrl: "https://elsewhere.test", refused: "vsi_1" }, { baseUrl: BASE }, null, "x"]) assert.deepEqual(await t.d.renew(bad), { ok: false, reason: "signed_out" });
    assert.equal(t.http.calls.length, 0);
  });
  it("says why it could not", async () => {
    const t = desk(stored(), () => reply(429, {}, { "retry-after": "30" }));
    assert.deepEqual(await t.d.renew({ baseUrl: BASE, refused: "vsi_1" }), { ok: false, reason: "rate_limited", retryAfterSec: 30 });
  });
});

describe("the workspace part's token source", () => {
  const part = (session: { id: string; accessToken: string } | undefined, renew: unknown = { ok: true }) => {
    const asked: string[] = [];
    return { asked, p: { session: async () => session, renew: async (_b: string, refused: string) => { asked.push(refused); return renew; } } };
  };
  it("takes the access token of the session the editor hands it", async () => {
    const x = part({ id: "s1", accessToken: "vsi_7" });
    assert.deepEqual(await tokenSource(BASE, x.p).token(), { ok: true, token: "vsi_7" });
    assert.deepEqual(x.asked, []);
  });
  it("after a refusal asks the sign-in part to renew, then takes the session again", async () => {
    const x = part({ id: "s1", accessToken: "vsi_8" });
    assert.deepEqual(await tokenSource(BASE, x.p).token("vsi_7"), { ok: true, token: "vsi_8" });
    assert.deepEqual(x.asked, ["vsi_7"]);
  });
  it("is signed out when there is no session, and says why a renewal failed", async () => {
    assert.deepEqual(await tokenSource(BASE, part(undefined).p).token(), { ok: false, reason: "signed_out" });
    assert.deepEqual(await tokenSource(BASE, part({ id: "s1", accessToken: "x" }, { ok: false, reason: "rate_limited", retryAfterSec: 12 }).p).token("x"), { ok: false, reason: "rate_limited", retryAfterSec: 12 });
  });
  it("reads an answer it does not know, or none (the sign-in part missing), as not reachable", async () => {
    assert.deepEqual(readRenewAnswer(undefined), { ok: false, reason: "unreachable" });
    assert.deepEqual(readRenewAnswer({ ok: "yes" }), { ok: false, reason: "unreachable" });
    const failing = { session: async () => { throw new Error("no provider"); }, renew: async () => { throw new Error("command not found"); } };
    assert.deepEqual(await tokenSource(BASE, failing).token(), { ok: false, reason: "signed_out" });
    assert.deepEqual(await tokenSource(BASE, failing).token("x"), { ok: false, reason: "unreachable" });
  });
});

describe("a wait Valystrum asks for on the token endpoint (429)", () => {
  // Both parts over one clock, as in one editor: the sign-in part's desk and the workspace part's token source.
  function wired(retryAfter: string) {
    let clock = 0, s: StoredSession | null = stored({ accessExpiresAt: 0 });
    const http = mockHttp((req) => (req.url.endsWith("/api/oauth/token") ? reply(429, {}, { "retry-after": retryAfter }) : reply(401, { ok: false, error: { code: "invalid_token", message: "Expired." } })));
    const manager = new SessionManager({ http, now: () => clock, store: { read: async () => s, write: async (v) => { s = v; }, clear: async () => { s = null; } }, lock: { run: (fn) => fn() } });
    const d = new TokenDesk({ address: () => BASE, manager: () => manager, read: async () => s });
    const source = tokenSource(BASE, { session: async () => (await d.sessions([BASE]))[0], renew: (baseUrl, refused) => d.renew({ baseUrl, refused }) }, () => clock);
    const api = new IdeApi({ baseUrl: BASE, http, session: source, clientVersion: "0.1.2" });
    const tokenCalls = () => http.calls.filter((c) => c.url.endsWith("/api/oauth/token")).length;
    return { api, d, http, tokenCalls, at: (ms: number) => { clock = ms; } };
  }
  it("is remembered: a request makes one token call, and none is made, nor a token sent, until the wait ends", async () => {
    const w = wired("30");
    const first = await w.api.session();
    assert.equal(first.ok, false);
    assert.equal(w.tokenCalls(), 1, "the renewal after the refused token asked the token endpoint again");
    assert.equal(w.http.calls.length, 2, "one token call and the request the editor's session could not hold back");
    w.at(29_000);
    const second = await w.api.session();
    assert.equal(!second.ok && second.failure.kind, "rate_limited");
    assert.equal(w.http.calls.length, 2, "a request in the wait sent something");
    w.at(31_000);
    await w.api.session();
    assert.equal(w.tokenCalls(), 2, "after the wait the renewal is tried again");
  });
  it("is held for at most 15 minutes, whatever the server asks", async () => {
    const w = wired("100000");
    await w.d.sessions([BASE]);
    w.at(899_000);
    await w.d.sessions([BASE]);
    assert.equal(w.tokenCalls(), 1);
    w.at(901_000);
    await w.d.sessions([BASE]);
    assert.equal(w.tokenCalls(), 2);
  });
});

describe("the answer of a sign-in", () => {
  it("is read as it came back, and never carries more than whether it worked and why not", () => {
    assert.deepEqual(readSignInAnswer({ ok: true, token: "vsi_x" }), { ok: true });
    assert.deepEqual(readSignInAnswer({ ok: false, message: "Sign-in cancelled.", cancelled: true }), { ok: false, message: "Sign-in cancelled.", cancelled: true });
    assert.deepEqual(readSignInAnswer(undefined), { ok: false, message: "The sign-in did not finish." });
  });
});

describe("the session of 0.1.1, kept by the main extension", () => {
  it("is ended on the server it was made for", async () => {
    const http = mockHttp(() => reply(200, {}));
    assert.equal(await endLegacySession(JSON.stringify(stored()), http), true);
    assert.equal(http.calls.length, 1);
    assert.equal(http.calls[0]!.url, `${BASE}/api/oauth/revoke`);
    assert.match(String(http.calls[0]!.body), /vsir_1/);
  });
  it("asks nothing when there is none or it is damaged, and a failed revoke does not stop the update", async () => {
    const http = mockHttp(() => { throw new Error("network"); });
    assert.equal(await endLegacySession(undefined, http), false);
    assert.equal(await endLegacySession("{not json", http), false);
    assert.equal(http.calls.length, 0);
    assert.equal(await endLegacySession(JSON.stringify(stored()), http), true);
  });
});
