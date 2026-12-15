import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { LockUnavailable, parseSession, SessionManager, type StoredSession } from "../../src/core/session.ts";
import { IdeApi } from "../../src/core/api.ts";
import { mockHttp, reply, until } from "./helpers.ts";

const BASE = "https://app.example.test";
const session = (over: Partial<StoredSession["tokens"]> = {}): StoredSession => ({ baseUrl: BASE, clientId: "c", signedInAt: 0, tokens: { accessToken: "vsi_1", refreshToken: "vsir_1", accessExpiresAt: 1_000_000, ...over } });
const rotated = (n: number) => reply(200, { access_token: `vsi_${n}`, refresh_token: `vsir_${n}`, expires_in: 900 });

function make(initial: StoredSession | null, handler: Parameters<typeof mockHttp>[0], now = () => 0) {
  let stored = initial;
  const events: string[] = [];
  const lockWaiters: Array<() => void> = [];
  let locked = false;
  const http = mockHttp(handler);
  const sm = new SessionManager({
    http, now,
    store: { read: async () => stored, write: async (s) => { stored = s; }, clear: async () => { stored = null; } },
    // a real mutex, standing in for the file lock the editor layer uses across windows
    lock: { run: async (fn) => { while (locked) await new Promise<void>((r) => lockWaiters.push(r)); locked = true; try { return await fn(); } finally { locked = false; lockWaiters.shift()?.(); } } },
    onSignedOut: (why) => events.push(why),
  });
  return { sm, http, events, get stored() { return stored; }, set stored(v) { stored = v; } };
}

describe("the session", () => {
  it("hands out the stored token while it has more than a minute left, without any request", async () => {
    const t = make(session({ accessExpiresAt: 500_000 }), () => rotated(2), () => 0);
    assert.deepEqual(await t.sm.token(), { ok: true, token: "vsi_1" });
    assert.equal(t.http.calls.length, 0);
  });

  it("renews a token that is about to end and stores the rotated pair", async () => {
    const t = make(session({ accessExpiresAt: 30_000 }), () => rotated(2));
    assert.deepEqual(await t.sm.token(), { ok: true, token: "vsi_2" });
    assert.equal(t.stored?.tokens.refreshToken, "vsir_2");
  });

  it("renews once when many calls ask at once (single flight)", async () => {
    const t = make(session({ accessExpiresAt: 0 }), () => rotated(2));
    const answers = await Promise.all([t.sm.token(), t.sm.token(), t.sm.token()]);
    assert.ok(answers.every((a) => a.ok && a.token === "vsi_2"));
    assert.equal(t.http.calls.length, 1);
  });

  it("does not use a refresh token twice when another window renewed while this one waited for the lock", async () => {
    const t = make(session({ accessExpiresAt: 0 }), () => rotated(9));
    // another window rotates the stored session before this one gets the lock
    const original = t.stored!;
    t.stored = { ...original, tokens: { accessToken: "vsi_other", refreshToken: "vsir_other", accessExpiresAt: 800_000 } };
    assert.deepEqual(await t.sm.token("vsi_1"), { ok: true, token: "vsi_other" });
    assert.equal(t.http.calls.length, 0, "no refresh request: the other window's pair is already live");
  });

  it("two windows asking at once send one refresh between them", async () => {
    let n = 1;
    const shared = { stored: session({ accessExpiresAt: 0 }) as StoredSession | null };
    const mk = () => new SessionManager({
      http: mockHttp(() => rotated(++n)),
      store: { read: async () => shared.stored, write: async (s) => { shared.stored = s; }, clear: async () => { shared.stored = null; } },
      lock: lockShared,
    });
    let held = Promise.resolve();
    const lockShared = { run: <T>(fn: () => Promise<T>): Promise<T> => { const run = held.then(fn); held = run.then(() => undefined, () => undefined); return run; } };
    const a = mk(), b = mk();
    const [x, y] = await Promise.all([a.token(), b.token()]);
    assert.ok(x.ok && y.ok && x.token === y.token);
    assert.equal(n, 2, "one rotation only");
  });

  it("signs out when the grant has ended, and says so once", async () => {
    const t = make(session({ accessExpiresAt: 0 }), () => reply(400, { error: "invalid_grant" }));
    assert.deepEqual(await t.sm.token(), { ok: false, reason: "signed_out" });
    assert.equal(t.stored, null);
    assert.deepEqual(t.events, ["ended"]);
  });

  it("adopts the other window's session when its own refresh token was already rotated away", async () => {
    const t = make(session({ accessExpiresAt: 0 }), () => { t.stored = session({ accessToken: "vsi_win2", refreshToken: "vsir_win2", accessExpiresAt: 900_000 }); return reply(400, { error: "invalid_grant" }); });
    assert.deepEqual(await t.sm.token(), { ok: true, token: "vsi_win2" });
    assert.deepEqual(t.events, []);
  });

  it("an unknown client registration is a sign-out the editor can answer by registering again", async () => {
    const t = make(session({ accessExpiresAt: 0 }), () => reply(401, { error: "invalid_client" }));
    assert.deepEqual(await t.sm.token(), { ok: false, reason: "signed_out" });
    assert.deepEqual(t.events, ["unregistered"]);
  });

  it("keeps the session when Valystrum cannot be reached or asks to wait", async () => {
    const down = make(session({ accessExpiresAt: 0 }), () => { throw new Error("x"); });
    assert.deepEqual(await down.sm.token(), { ok: false, reason: "unreachable" });
    assert.ok(down.stored);
    const restarting = make(session({ accessExpiresAt: 0 }), () => reply(502, "<html>Bad gateway</html>"));
    assert.deepEqual(await restarting.sm.token(), { ok: false, reason: "unreachable" });
    assert.ok(restarting.stored, "one 502 while the platform restarts does not sign the person out");
    assert.deepEqual(restarting.events, []);
    for (const [status, body] of [[403, "<html>Request blocked</html>"], [404, "<html>Not found</html>"], [408, ""], [400, { error: "invalid_request" }], [400, { error: "invalid_target" }], [403, { error: "invalid_grant" }], [200, "{}"]] as const) {
      const t = make(session({ accessExpiresAt: 0 }), () => reply(status, body));
      assert.deepEqual(await t.sm.token(), { ok: false, reason: "unreachable" }, `${status} ${JSON.stringify(body)}`);
      assert.ok(t.stored, `${status} ${JSON.stringify(body)} keeps the session`);
      assert.deepEqual(t.events, []);
    }
    const busy = make(session({ accessExpiresAt: 0 }), () => reply(429, {}, { "retry-after": "12" }));
    assert.deepEqual(await busy.sm.token(), { ok: false, reason: "rate_limited", retryAfterSec: 12 });
    assert.ok(busy.stored);
  });

  it("signing out while a renewal waits for its answer leaves nothing stored, and ends the live token", async () => {
    let answer!: () => void;
    const t = make(session({ accessExpiresAt: 0 }), (req) => (req.url.endsWith("/token") ? new Promise((r) => { answer = () => r(rotated(2)); }) : reply(200, "")));
    const renewing = t.sm.token();
    await until(() => answer !== undefined);
    const out = t.sm.signOut();
    answer();
    await Promise.all([renewing, out]);
    assert.equal(t.stored, null, "the renewal's answer did not bring the session back");
    const revoked = t.http.calls.filter((c) => c.url.endsWith("/revoke")).map((c) => new URLSearchParams(c.body!).get("token"));
    assert.deepEqual(revoked, ["vsir_2"], "the token the server holds now is the one ended");
  });

  it("a renewal that answers after the session was cleared stores nothing and ends the grant it was given", async () => {
    const t = make(session({ accessExpiresAt: 0 }), (req) => { if (req.url.endsWith("/token")) { t.stored = null; return rotated(2); } return reply(200, ""); });
    assert.deepEqual(await t.sm.token(), { ok: false, reason: "signed_out" });
    assert.equal(t.stored, null);
    assert.deepEqual(t.http.calls.filter((c) => c.url.endsWith("/revoke")).map((c) => new URLSearchParams(c.body!).get("token")), ["vsir_2"]);
    assert.deepEqual(t.events, [], "the person signed out: no 'connection ended' notice");
  });

  it("a store made for one server never hands out another server's session, whatever the setting says later", async () => {
    const raw = JSON.stringify({ ...session(), baseUrl: "https://new.test", tokens: { accessToken: "NEW", refreshToken: "vsir_new", accessExpiresAt: Date.now() + 600_000 } });
    assert.equal(parseSession(raw, BASE), null);
    assert.equal(parseSession(raw, null), null, "no usable address: no session");
    assert.equal(parseSession(raw)?.tokens.accessToken, "NEW", "sign-out reads it whatever the address");
    for (const bad of [undefined, "", "null", "{", JSON.stringify({ baseUrl: BASE })]) assert.equal(parseSession(bad, BASE), null);
    // A request made for the old server (a dialog opened before the change) while the new server's session is stored.
    const http = mockHttp(() => reply(200, { ok: true, data: {} }));
    const sm = new SessionManager({ http, store: { read: async () => parseSession(raw, BASE), write: async () => {}, clear: async () => {} }, lock: { run: (fn) => fn() } });
    const r = await new IdeApi({ baseUrl: BASE, http, session: sm, clientVersion: "0.1.2" }).askToClose({ remote: "https://github.com/a/b" }, { findingId: "f", kind: "false_positive", reason: "r" });
    assert.equal(r.ok ? "sent" : r.failure.kind, "signed_out");
    assert.equal(http.calls.length, 0, "no request, so the new token went nowhere");
  });

  it("signing out after the address changed ends the session at the address it was made for", async () => {
    let stored: StoredSession | null = { ...session(), baseUrl: "https://old.test" };
    const http = mockHttp(() => reply(200, ""));
    const sm = new SessionManager({
      http, lock: { run: (fn) => fn() },
      store: { read: async () => (stored?.baseUrl === BASE ? stored : null), readAny: async () => stored, write: async () => {}, clear: async () => { stored = null; } },
    });
    await sm.signOut();
    assert.deepEqual(http.calls.map((c) => c.url), ["https://old.test/api/oauth/revoke"]);
    assert.equal(stored, null);
  });

  it("a sign-in cancelled or signed out of while its code was exchanged stores nothing and ends the grant it was given", async () => {
    const t = make(null, () => reply(200, ""));
    const next: StoredSession = { ...session({ accessToken: "vsi_new", refreshToken: "vsir_new" }), id: "s2" };
    assert.equal(await t.sm.replace(next, () => true), false);
    assert.equal(t.stored, null, "nothing is connected after Cancel or Sign out");
    assert.deepEqual(t.http.calls.map((c) => new URLSearchParams(c.body!).get("token")), ["vsir_new"]);
  });

  it("a cancel while the replaced session is being ended stores neither, and ends the new grant too", async () => {
    let cancelled = false;
    const t = make({ ...session(), id: "s1" }, (req) => { if (new URLSearchParams(req.body!).get("token") === "vsir_1") cancelled = true; return reply(200, ""); });
    const next: StoredSession = { ...session({ accessToken: "vsi_new", refreshToken: "vsir_new" }), id: "s2" };
    assert.equal(await t.sm.replace(next, () => cancelled), false);
    assert.equal(t.stored, null, "neither the new session nor the ended old one is kept");
    assert.deepEqual(t.http.calls.map((c) => new URLSearchParams(c.body!).get("token")), ["vsir_1", "vsir_new"]);
  });

  it("a new sign-in ends the session it replaces, at that session's own server, and is then stored", async () => {
    const t = make({ ...session(), baseUrl: "https://old.test", id: "s1" }, () => reply(200, ""));
    const next: StoredSession = { ...session({ accessToken: "vsi_new", refreshToken: "vsir_new" }), id: "s2" };
    assert.equal(await t.sm.replace(next, () => false), true);
    assert.equal(t.stored?.id, "s2");
    assert.deepEqual(t.http.calls.map((c) => [c.url, new URLSearchParams(c.body!).get("token")]), [["https://old.test/api/oauth/revoke", "vsir_1"]]);
  });

  it("without a lock no renewal is made and the session is kept; sign-out and a new sign-in still go on", async () => {
    let stored: StoredSession | null = session({ accessExpiresAt: 0 });
    const http = mockHttp(() => rotated(2));
    const sm = new SessionManager({
      http, now: () => 0,
      store: { read: async () => stored, write: async (s) => { stored = s; }, clear: async () => { stored = null; } },
      lock: { run: () => Promise.reject(new LockUnavailable("busy")) },
    });
    assert.deepEqual(await sm.token(), { ok: false, reason: "unreachable" });
    assert.equal(http.calls.length, 0, "a renewal was sent without the lock");
    const now = () => stored;
    assert.equal(now()?.tokens.refreshToken, "vsir_1");
    await sm.signOut();
    assert.equal(now(), null);
    assert.ok(http.calls.some((c) => c.url.endsWith("/api/oauth/revoke")), "sign-out ended the grant on the server");
    assert.equal(await sm.replace(session({ refreshToken: "vsir_9" }), () => false), true);
    assert.equal(now()?.tokens.refreshToken, "vsir_9");
  });

  it("is signed out when nothing is stored", async () => {
    assert.deepEqual(await make(null, () => rotated(2)).sm.token(), { ok: false, reason: "signed_out" });
  });
});
