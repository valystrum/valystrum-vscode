import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, promises, readdirSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { LockUnavailable, SessionManager, type StoredSession } from "../../src/core/session.ts";
import { FileRefreshLock } from "../../src/signin/lock.ts";
import { mockHttp, reply } from "./helpers.ts";

const dir = () => mkdtempSync(join(tmpdir(), "valystrum-lock-"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The real file system, except that making the lock file fails with `code` the first `times` times. */
const failing = (code: string, times: number) => {
  let tries = 0;
  const writeFile: typeof promises.writeFile = (file, data, options) => {
    if (String(file).endsWith("refresh.lock") && ++tries <= times) return Promise.reject(Object.assign(new Error(code), { code }));
    return promises.writeFile(file, data, options);
  };
  return { fs: { ...promises, writeFile }, get tries() { return tries; } };
};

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
  it("a holder that stalled past the stale age leaves the lock of the window that took over", async () => {
    const d = dir();
    const file = join(d, "refresh.lock");
    let bIn = false, overlap = false;
    // The first window never touches its lock, as one that stalled (a suspended process) would not.
    const a = new FileRefreshLock(d, { staleMs: 150, beatMs: 60_000 }).run(() => sleep(500));
    await sleep(20);
    const b = new FileRefreshLock(d, { staleMs: 150, beatMs: 30 }).run(async () => { bIn = true; await sleep(700); bIn = false; });
    await a;
    assert.ok(bIn, "the second window took over while the first one stalled");
    assert.ok(existsSync(file), "the stalled window deleted the lock of the window that took over");
    const c = new FileRefreshLock(d, { staleMs: 150, beatMs: 30 }).run(async () => { overlap = bIn; });
    await Promise.all([b, c]);
    assert.equal(overlap, false, "a third window went in while the second one held the lock");
    assert.deepEqual(readdirSync(d), [], "nothing is left behind");
  });
  it("windows that find one stale lock at the same moment go in one at a time, and none deletes another's fresh lock", async () => {
    for (let round = 0; round < 5; round++) {
      const d = dir();
      writeFileSync(join(d, "refresh.lock"), "a window that died");
      const old = new Date(Date.now() - 60_000);
      utimesSync(join(d, "refresh.lock"), old, old);
      let inside = 0, most = 0;
      const work = async () => { inside++; most = Math.max(most, inside); await sleep(40); inside--; };
      await Promise.all(Array.from({ length: 8 }, () => new FileRefreshLock(d, { staleMs: 1_000, beatMs: 20 }).run(work)));
      assert.equal(most, 1, `round ${round}: two windows held the lock at once`);
      assert.deepEqual(readdirSync(d), [], `round ${round}: nothing is left behind`);
    }
  });
  it("a lock file kept busy for a moment (EBUSY) is tried again after a pause, and the work runs once under it", async () => {
    const d = dir();
    const f = failing("EBUSY", 3);
    let runs = 0;
    const t0 = Date.now();
    assert.equal(await new FileRefreshLock(d, { fs: f.fs }).run(async () => { runs++; assert.ok(existsSync(join(d, "refresh.lock")), "it ran without the lock"); return "ran"; }), "ran");
    assert.equal(runs, 1);
    assert.equal(f.tries, 4);
    assert.ok(Date.now() - t0 >= 140, "it tried again without a pause");
    assert.deepEqual(readdirSync(d), []);
  });
  it("a lock that cannot be made (EPERM) is tried for a while, then the work does not run without it", async () => {
    const f = failing("EPERM", Infinity);
    let ran = false;
    const t0 = Date.now();
    await assert.rejects(new FileRefreshLock(dir(), { fs: f.fs }).run(async () => { ran = true; }), LockUnavailable);
    assert.equal(ran, false, "the work ran without the lock");
    assert.equal(f.tries, 20);
    assert.ok(Date.now() - t0 >= 19 * 45, "it tried again without a pause");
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
