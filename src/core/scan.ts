/**
 * Scan on save, as a queue that never blocks the editor (plan S1 and S5).
 *
 * - A save does not scan at once: it waits 1.5 s for the next one, and the newest content of a file replaces the older.
 * - One scan in flight per window. Files that arrive meanwhile wait; a newer save of a file that is in flight cancels that
 *   call and sends the file again with its new content (the old answer would describe a file that no longer exists).
 * - Busy, rate limited, slow or unreachable: the files go back in the queue and are asked again after 2 s, doubling to
 *   60 s, with jitter, never sooner than the server said. The state says so ("delayed", "offline").
 * - Nothing here waits on the editor: callers get callbacks, and every wait is a timer.
 */
import type { ApiResult, Failure } from "./api.ts";
import { backoffDelay, serverWait } from "./backoff.ts";
import { LIMITS, type IdePreviewFinding, type IdeScan, type ScanRequest } from "./contract.ts";

export type ScanState =
  | { kind: "idle" }
  | { kind: "scanning"; files: number }
  | { kind: "delayed"; until: number; reason: "busy" | "rate_limited" | "unavailable" }
  | { kind: "offline" }
  /** The server said this editor cannot scan (signed out, update needed, switched off): nothing is retried. */
  | { kind: "blocked"; failure: Failure };

/** One checked file: `content` is the text that was sent, so a finding's line can be read. */
export interface FileResult { path: string; cached: boolean; findings: IdePreviewFinding[]; content?: string }

export interface ScanDeps {
  scan(body: ScanRequest, signal: AbortSignal): Promise<ApiResult<IdeScan>>;
  /** The repository and branch the files belong to; null when this workspace is not a known repository. */
  target(): { repo: string; branch: string | null } | null;
  onState(s: ScanState): void;
  /** Files that were checked now (their findings replace what the editor showed for them). */
  onResults(files: FileResult[], rulesets: IdeScan["rulesets"]): void;
  /** Files the engine could not read to the end: shown as not checked, never as clean. */
  onUnread?(paths: string[]): void;
  /** Whether a queued file may still be sent, asked in the moment before it is: a person may have excluded its folder since. */
  allow?(path: string): boolean;
  debounceMs?: number;
  /** The wait before retry `attempt`, at least `retryAfterSec`. Default: 2 s doubling to 60 s with jitter. */
  backoff?: (attempt: number, retryAfterSec: number) => number;
  /** Retries of one batch before it is dropped until the next save. */
  maxAttempts?: number;
}

export class ScanController {
  private pending = new Map<string, string>();
  private inflight: { paths: Set<string>; contents: Map<string, string>; abort: AbortController } | null = null;
  private timer: NodeJS.Timeout | undefined;
  private attempt = 0;
  private blocked: Failure | null = null;
  private disposed = false;

  private readonly d: ScanDeps;
  constructor(d: ScanDeps) { this.d = d; }

  get isScanning() { return this.inflight !== null; }

  /** Whether this file waits to be sent or is being checked now. */
  has(path: string): boolean { return this.pending.has(path) || (this.inflight?.paths.has(path) ?? false); }

  /** Queue a saved file. Returns at once. */
  enqueue(path: string, content: string): void {
    if (this.disposed) return;
    this.blocked = null;
    this.pending.set(path, content);
    if (this.inflight?.paths.has(path)) {
      // The call in flight describes an older file: drop it, and ask again with everything it carried.
      for (const [p, c] of this.inflight.contents) if (!this.pending.has(p)) this.pending.set(p, c);
      this.inflight.abort.abort();
    }
    this.schedule(this.d.debounceMs ?? 1_500);
  }

  /** Scan these files without the wait (the commands). */
  enqueueNow(files: Array<{ path: string; content: string }>): void {
    if (this.disposed) return;
    this.blocked = null;
    for (const f of files) this.pending.set(f.path, f.content);
    this.attempt = 0;
    this.schedule(0);
  }

  /** Forget what is waiting (signed out, checking switched off, workspace closed): nothing is delayed or checking any more. */
  clear(): void {
    clearTimeout(this.timer);
    this.pending.clear();
    this.inflight?.abort.abort();
    this.attempt = 0;
    if (!this.disposed) this.d.onState({ kind: "idle" });
  }

  dispose(): void {
    this.disposed = true;
    this.clear();
  }

  private schedule(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.pump(); }, ms);
    this.timer.unref?.();
  }

  private async pump(): Promise<void> {
    if (this.disposed || this.inflight || this.pending.size === 0) return;
    const target = this.d.target();
    if (!target) { this.pending.clear(); this.d.onState({ kind: "idle" }); return; }
    for (const p of [...this.pending.keys()]) if (this.d.allow && !this.d.allow(p)) this.pending.delete(p);
    if (this.pending.size === 0) { this.d.onState({ kind: "idle" }); return; }

    const take = [...this.pending].slice(0, LIMITS.files);
    for (const [p] of take) this.pending.delete(p);
    const batch = { paths: new Set(take.map(([p]) => p)), contents: new Map(take), abort: new AbortController() };
    this.inflight = batch;
    this.d.onState({ kind: "scanning", files: take.length });

    let result: ApiResult<IdeScan>;
    try {
      result = await this.d.scan({ repo: target.repo, ...(target.branch ? { branch: target.branch } : {}), files: take.map(([path, content]) => ({ path, content })) }, batch.abort.signal);
    } finally {
      this.inflight = null;
    }
    if (this.disposed) return;
    this.settle(batch, result);
  }

  private settle(batch: NonNullable<ScanController["inflight"]>, r: ApiResult<IdeScan>): void {
    const wait = (attempt: number, retryAfterSec: number) => (this.d.backoff ?? ((a, s) => backoffDelay(a, s)))(attempt, retryAfterSec);
    const requeue = (paths: Iterable<string>) => { for (const p of paths) if (!this.pending.has(p)) this.pending.set(p, batch.contents.get(p)!); };
    const retryLater = (why: "busy" | "rate_limited" | "unavailable" | "offline", retryAfterSec: number, paths: Iterable<string>) => {
      const paths2 = [...paths];
      if (this.attempt >= (this.d.maxAttempts ?? 5)) {
        // Enough: the next save asks again. The findings already shown stay.
        this.attempt = 0;
        this.d.onState(why === "offline" ? { kind: "offline" } : { kind: "idle" });
        return;
      }
      requeue(paths2);
      const ms = wait(this.attempt++, retryAfterSec);
      this.d.onState(why === "offline" ? { kind: "offline" } : { kind: "delayed", until: Date.now() + ms, reason: why });
      this.schedule(ms);
    };

    if (!r.ok) {
      const f = r.failure;
      switch (f.kind) {
        case "cancelled": this.d.onState(this.pending.size ? { kind: "scanning", files: this.pending.size } : { kind: "idle" }); return; // a newer save replaced it; its timer is set
        case "rate_limited": return retryLater("rate_limited", f.retryAfterSec ?? 10, batch.paths);
        case "offline": case "timeout": return retryLater("offline", 0, batch.paths);
        case "unavailable": return retryLater("unavailable", f.retryAfterSec ?? 0, batch.paths);
        case "invalid": case "unknown_repository": this.attempt = 0; this.d.onState({ kind: "blocked", failure: f }); return;
        default: this.blocked = f; this.pending.clear(); this.attempt = 0; this.d.onState({ kind: "blocked", failure: f }); return;
      }
    }
    if ("notModified" in r) { this.d.onState({ kind: "idle" }); return; }

    const data = r.data;
    const answered = data.files.filter((f) => f.scanned);
    const unread = data.files.filter((f) => !f.scanned).map((f) => f.path);
    if (answered.length) this.d.onResults(answered.map((f) => ({ path: f.path, cached: f.cached, findings: f.findings, content: batch.contents.get(f.path) })), data.rulesets);

    if (data.status === "ok") {
      this.attempt = 0;
      if (unread.length) this.d.onUnread?.(unread);
      // A file the server did not name at all is asked again with the next save, not in a loop.
      this.d.onState(this.pending.size ? { kind: "scanning", files: this.pending.size } : { kind: "idle" });
      if (this.pending.size) this.schedule(0);
      return;
    }
    // delayed or unavailable: what the cache could not answer waits, and is asked again.
    const answeredPaths = new Set(answered.map((f) => f.path));
    const left = [...batch.paths].filter((p) => !answeredPaths.has(p));
    if (left.length === 0) { this.attempt = 0; this.d.onState({ kind: "idle" }); return; }
    retryLater(data.status === "delayed" ? "busy" : "unavailable", serverWait(data.retryAfter ?? 0), left);
  }
}
