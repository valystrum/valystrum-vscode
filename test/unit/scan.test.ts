import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import type { ApiResult, Failure } from "../../src/core/api.ts";
import type { IdeScan, ScanRequest } from "../../src/core/contract.ts";
import { ScanController, type FileResult, type ScanState } from "../../src/core/scan.ts";
import { until } from "./helpers.ts";

const finding = { kind: "sast", ruleId: "r", title: "t", message: "m", severity: "high", line: 3, endLine: 3, column: 1, endColumn: 4, cwe: null, fix: "", suppressed: false, finding: null } as const;
const answer = (paths: string[], over: Partial<IdeScan> = {}): ApiResult<IdeScan> => ({ ok: true, data: { status: "ok", files: paths.map((p) => ({ path: p, scanned: true, cached: false, findings: [finding] })), rulesets: {}, ...over } });
const failure = (kind: Failure["kind"], more: Partial<Failure> = {}): ApiResult<IdeScan> => ({ ok: false, failure: { kind, message: kind, ...more } });

function rig(handler: (body: ScanRequest, signal: AbortSignal, n: number) => Promise<ApiResult<IdeScan>> | ApiResult<IdeScan>, opts: { target?: { repo: string; branch: string | null } | null; maxAttempts?: number; allow?: (path: string) => boolean } = {}) {
  const calls: ScanRequest[] = [];
  const states: ScanState[] = [];
  const results: FileResult[][] = [];
  const backoffs: Array<[number, number]> = [];
  const target = opts.target === undefined ? { repo: "acme/web", branch: "main" } : opts.target;
  const c = new ScanController({
    scan: async (body, signal) => { calls.push(body); return handler(body, signal, calls.length); },
    target: () => target,
    onState: (s) => states.push(s),
    onResults: (f) => results.push(f),
    debounceMs: 20,
    backoff: (a, s) => { backoffs.push([a, s]); return 15; },
    maxAttempts: opts.maxAttempts,
    allow: opts.allow,
  });
  return { c, calls, states, results, backoffs };
}

describe("scan on save", () => {
  it("waits for the next save before it scans, and sends the newest content of a file", async () => {
    const r = rig((b) => answer(b.files.map((f) => f.path)));
    r.c.enqueue("a.ts", "v1");
    r.c.enqueue("a.ts", "v2");
    assert.equal(r.calls.length, 0, "never at once");
    await until(() => r.calls.length === 1);
    assert.deepEqual(r.calls[0], { repo: "acme/web", branch: "main", files: [{ path: "a.ts", content: "v2" }] });
    await until(() => r.results.length === 1);
    assert.equal(r.states.at(-1)?.kind, "idle");
    r.c.dispose();
  });

  it("sends at most five files in a request and has one request in flight at a time", async () => {
    let inflight = 0, maxInflight = 0;
    const r = rig(async (b) => { inflight++; maxInflight = Math.max(maxInflight, inflight); await new Promise((x) => setTimeout(x, 25)); inflight--; return answer(b.files.map((f) => f.path)); });
    r.c.enqueueNow(Array.from({ length: 12 }, (_, i) => ({ path: `f${i}.ts`, content: "x" })));
    await until(() => r.results.flat().length === 12, 3000);
    assert.deepEqual(r.calls.map((c) => c.files.length), [5, 5, 2]);
    assert.equal(maxInflight, 1);
    r.c.dispose();
  });

  it("cancels the call in flight when a newer save replaces one of its files, and asks again with everything it carried", async () => {
    const signals: AbortSignal[] = [];
    const r = rig(async (b, signal, n) => {
      signals.push(signal);
      if (n === 1) await new Promise<void>((res) => signal.addEventListener("abort", () => res()));
      return n === 1 ? failure("cancelled") : answer(b.files.map((f) => f.path));
    });
    r.c.enqueueNow([{ path: "a.ts", content: "old" }, { path: "b.ts", content: "b" }]);
    await until(() => r.calls.length === 1);
    r.c.enqueue("a.ts", "new");
    await until(() => signals[0]!.aborted);
    await until(() => r.calls.length === 2);
    const second = r.calls[1]!.files.sort((x, y) => x.path.localeCompare(y.path));
    assert.deepEqual(second, [{ path: "a.ts", content: "new" }, { path: "b.ts", content: "b" }]);
    await until(() => r.results.length === 1);
    assert.equal(r.results.flat().length, 2, "the cancelled call's answer is never shown");
    r.c.dispose();
  });

  it("holds a file that arrives meanwhile until the call in flight is done", async () => {
    let release!: () => void;
    const r = rig(async (b, _s, n) => { if (n === 1) await new Promise<void>((x) => { release = x; }); return answer(b.files.map((f) => f.path)); });
    r.c.enqueueNow([{ path: "a.ts", content: "a" }]);
    await until(() => r.calls.length === 1);
    r.c.enqueue("b.ts", "b");
    await new Promise((x) => setTimeout(x, 60));
    assert.equal(r.calls.length, 1, "one scan in flight per window");
    release();
    await until(() => r.calls.length === 2);
    assert.equal(r.calls[1]!.files[0]!.path, "b.ts");
    r.c.dispose();
  });

  it("scans nothing when the workspace is not a known repository", async () => {
    const r = rig(() => answer([]), { target: null });
    r.c.enqueue("a.ts", "x");
    await new Promise((x) => setTimeout(x, 60));
    assert.equal(r.calls.length, 0);
    r.c.dispose();
  });

  it("leaves out the branch when HEAD is detached", async () => {
    const r = rig((b) => answer(b.files.map((f) => f.path)), { target: { repo: "a/b", branch: null } });
    r.c.enqueueNow([{ path: "a.ts", content: "x" }]);
    await until(() => r.calls.length === 1);
    assert.ok(!("branch" in r.calls[0]!));
    r.c.dispose();
  });
});

describe("busy, slow and unreachable", () => {
  it("a rate limit waits at least what the server said, backs off with the attempt number, shows delayed, and then succeeds", async () => {
    const r = rig((b, _s, n) => (n < 3 ? failure("rate_limited", { retryAfterSec: 40 }) : answer(b.files.map((f) => f.path))));
    r.c.enqueueNow([{ path: "a.ts", content: "x" }]);
    await until(() => r.results.length === 1);
    assert.equal(r.calls.length, 3);
    assert.deepEqual(r.backoffs, [[0, 40], [1, 40]]);
    const delayed = r.states.filter((s) => s.kind === "delayed");
    assert.equal(delayed.length, 2);
    assert.equal((delayed[0] as { reason: string }).reason, "rate_limited");
    assert.equal(r.states.at(-1)?.kind, "idle");
    r.c.dispose();
  });

  it("the lane busy (200 delayed) keeps the files it could not answer, answers the ones it could, and asks again later", async () => {
    const r = rig((b, _s, n) => n === 1
      ? { ok: true, data: { status: "delayed", retryAfter: 10, rulesets: {}, files: [{ path: "a.ts", scanned: true, cached: true, findings: [finding] }, { path: "b.ts", scanned: false, cached: false, findings: [] }] } }
      : answer(b.files.map((f) => f.path)));
    r.c.enqueueNow([{ path: "a.ts", content: "a" }, { path: "b.ts", content: "b" }]);
    await until(() => r.results.flat().length === 2);
    assert.deepEqual(r.results[0]!.map((f) => f.path), ["a.ts"]);
    assert.deepEqual(r.calls[1]!.files.map((f) => f.path), ["b.ts"]);
    assert.deepEqual(r.backoffs, [[0, 10]]);
    r.c.dispose();
  });

  it("lane unavailable is delayed with a backoff and the editor keeps what it shows", async () => {
    const r = rig(() => ({ ok: true, data: { status: "unavailable", rulesets: {}, files: [{ path: "a.ts", scanned: false, cached: false, findings: [] }] } }), { maxAttempts: 2 });
    r.c.enqueueNow([{ path: "a.ts", content: "a" }]);
    await until(() => r.calls.length === 3 && r.states.at(-1)?.kind === "idle");
    assert.equal(r.results.length, 0);
    assert.equal(r.states.filter((s) => s.kind === "delayed").length, 2);
    assert.deepEqual(r.backoffs.map((b) => b[0]), [0, 1]);
    r.c.dispose();
  });

  it("offline and timeouts back off, say offline, and give up after the attempts (the next save asks again)", async () => {
    const r = rig(() => failure("offline"), { maxAttempts: 3 });
    r.c.enqueueNow([{ path: "a.ts", content: "a" }]);
    await until(() => r.calls.length === 4);
    await until(() => r.states.at(-1)?.kind === "offline");
    await new Promise((x) => setTimeout(x, 80));
    assert.equal(r.calls.length, 4, "no retry storm");
    r.c.enqueue("a.ts", "again");
    await until(() => r.calls.length === 5);
    r.c.dispose();
  });

  it("a file the engine could not read to the end is reported as not checked, never as clean", async () => {
    const unread: string[][] = [];
    const calls: number[] = [];
    const c = new ScanController({
      scan: async () => { calls.push(1); return { ok: true, data: { status: "ok", rulesets: {}, files: [{ path: "bad.ts", scanned: false, cached: false, findings: [] }] } }; },
      target: () => ({ repo: "a/b", branch: null }), onState: () => {}, onResults: () => assert.fail("no results for an unread file"), onUnread: (p) => unread.push(p), debounceMs: 5,
    });
    c.enqueueNow([{ path: "bad.ts", content: "(" }]);
    await until(() => unread.length === 1);
    assert.deepEqual(unread[0], ["bad.ts"]);
    assert.equal(calls.length, 1);
    c.dispose();
  });
});

describe("a refusal stops the queue and is not retried", () => {
  for (const kind of ["signed_out", "update_required", "refused", "door_closed"] as const) {
    it(kind, async () => {
      const r = rig(() => failure(kind));
      r.c.enqueueNow([{ path: "a.ts", content: "a" }, { path: "b.ts", content: "b" }]);
      await until(() => r.states.some((s) => s.kind === "blocked"));
      await new Promise((x) => setTimeout(x, 60));
      assert.equal(r.calls.length, 1);
      assert.equal(r.backoffs.length, 0);
      r.c.dispose();
    });
  }
});

describe("a file the person stopped", () => {
  it("is asked about again in the moment before it is sent, and left out when it may no longer go", async () => {
    let excluded = false;
    const r = rig((b) => answer(b.files.map((f) => f.path)), { allow: (p) => !(excluded && p.startsWith("private/")) });
    r.c.enqueue("private/a.ts", "SECRET");
    r.c.enqueue("b.ts", "b");
    excluded = true; // the folder is excluded during the pause
    await until(() => r.calls.length === 1);
    assert.deepEqual(r.calls[0]!.files.map((f) => f.path), ["b.ts"]);
    r.c.dispose();
  });

  it("waiting after a busy answer is not sent once it may no longer go", async () => {
    let allowed = true;
    const r = rig(() => failure("rate_limited", { retryAfterSec: 1 }), { allow: () => allowed });
    r.c.enqueueNow([{ path: "a.ts", content: "a" }]);
    await until(() => r.calls.length === 1 && r.states.at(-1)?.kind === "delayed");
    allowed = false;
    await new Promise((x) => setTimeout(x, 80));
    assert.equal(r.calls.length, 1, "nothing more was sent");
    assert.equal(r.states.at(-1)?.kind, "idle");
    r.c.dispose();
  });

  it("is never sent once the queue is cleared, also when it waited after a busy answer, and nothing says it is delayed", async () => {
    const r = rig(() => failure("rate_limited", { retryAfterSec: 1 }));
    r.c.enqueueNow([{ path: "a.ts", content: "a" }]);
    await until(() => r.calls.length === 1 && r.states.at(-1)?.kind === "delayed");
    r.c.clear(); // checking on save switched off
    assert.equal(r.states.at(-1)?.kind, "idle", "the status bar no longer says a check is delayed");
    await new Promise((x) => setTimeout(x, 80));
    assert.equal(r.calls.length, 1);
    assert.equal(r.states.at(-1)?.kind, "idle");
    r.c.dispose();
  });
});

describe("clearing", () => {
  it("forgets what is waiting and cancels the call in flight (signed out, workspace closed)", async () => {
    let signal!: AbortSignal;
    const r = rig(async (_b, s) => { signal = s; await new Promise((x) => setTimeout(x, 50)); return failure("cancelled"); });
    r.c.enqueueNow([{ path: "a.ts", content: "a" }]);
    await until(() => r.calls.length === 1);
    r.c.clear();
    assert.equal(signal.aborted, true);
    await new Promise((x) => setTimeout(x, 100));
    assert.equal(r.calls.length, 1);
    r.c.dispose();
  });
});
