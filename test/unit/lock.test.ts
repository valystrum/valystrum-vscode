import { strict as assert } from "node:assert";
import { mkdtempSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { SessionManager, type StoredSession } from "../../src/core/session.ts";
import { FileRefreshLock } from "../../src/signin/lock.ts";
import { mockHttp, reply } from "./helpers.ts";

const dir = () => mkdtempSync(join(tmpdir(), "valystrum-lock-"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("the renewal lock", () => {
  it("lets one window at a time through, two locks on one folder being two windows", async () => {
    const d = dir();
    const spans: Array<[number, number]> = [];
    const hold = (ms: number) => async () => { const a = Date.now(); await sleep(ms); spans.push([a, Date.now()]); };
    await Promise.all([new FileRefreshLock(d).run(hold(150)), new FileRefreshLock(d).run(hold(150)), new FileRefreshLock(d).run(hold(150))]);
    spans.sort((x, y) => x[0] - y[0]);
    for (let i = 1; i < spans.length; i++) assert.ok(spans[i]![0] >= spans[i - 1]![1], `runs overlap: ${JSON.stringify(spans)}`);
  });
  it("takes over a lock left by a window that died", async () => {
    const d = dir();
    writeFileSync(join(d, "refresh.lock"), "");
    const old = new Date(Date.now() - 60_000);
    utimesSync(join(d, "refresh.lock"), old, old);
    const t0 = Date.now();
    assert.equal(await new FileRefreshLock(d).run(async () => "ran"), "ran");
    assert.ok(Date.now() - t0 < 2000);
  });
  it("waits for a live holder however long it works, so two renewals never run at once", async () => {
    const d = dir();
    const timing = { staleMs: 200, beatMs: 50 };
    let inside = 0, most = 0;
    const work = async () => { inside++; most = Math.max(most, inside); await sleep(600); inside--; };
    await Promise.all([new FileRefreshLock(d, timing).run(work), sleep(20).then(() => new FileRefreshLock(d, timing).run(work))]);
    assert.equal(most, 1, "the holder outlived the stale age but kept its lock alive");
  });
  it("two windows (a local one and a remote one) renewing at once send one refresh between them", async () => {
    const d = dir();
    let s: StoredSession | null = { id: "s1", baseUrl: "https://app.example.test", clientId: "c", signedInAt: 0, tokens: { accessToken: "vsi_1", refreshToken: "vsir_1", accessExpiresAt: 0 } };
    let n = 1;
    const http = mockHttp(async () => { await sleep(100); n++; return reply(200, { access_token: `vsi_${n}`, refresh_token: `vsir_${n}`, expires_in: 900 }); });
    // Each window has its own session manager, over the one stored session and the one lock folder of this machine.
    const store = { read: async () => s, write: async (v: StoredSession) => { s = v; }, clear: async () => { s = null; } };
    const windowA = new SessionManager({ http, store, lock: new FileRefreshLock(d), now: () => 1 });
    const windowB = new SessionManager({ http, store, lock: new FileRefreshLock(d), now: () => 1 });
    const [a, b] = await Promise.all([windowA.token(), windowB.token()]);
    assert.deepEqual(a, { ok: true, token: "vsi_2" });
    assert.deepEqual(b, { ok: true, token: "vsi_2" });
    assert.equal(http.calls.length, 1, "the second window found the renewed session under the lock and sent nothing");
  });
});
