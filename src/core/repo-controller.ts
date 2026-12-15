/**
 * One repository's findings in the editor: which Valystrum repository the workspace is, the findings read from it, the
 * previews of saved files that replace them, the ETag poll, and what is shown when Valystrum cannot be reached.
 *
 * It owns no editor object: the editor layer asks it for what to show and tells it what happened.
 */
import type { ApiResult, Failure } from "./api.ts";
import { backoffDelay } from "./backoff.ts";
import type { IdeFindings, IdeScan, RepoRef } from "./contract.ts";
import { toSnapshot, type Snapshot } from "./cache.ts";
import { textHash } from "./gate.ts";
import { isRepositoryPath } from "./paths.ts";
import { isCommitId } from "./repo.ts";
import {
  atLeast, ciFindings, lineSpan, previewFindings, shiftFinding, isQuiet, compareSeverity, type Context, type Edit, type Finding, type Severity,
} from "./model.ts";

export type RepoState =
  | { kind: "loading" }
  | { kind: "ready" }
  /** No git remote that reads as a repository address. */
  | { kind: "no_remote" }
  /** The remote's address carries a password or a token: it is not sent, and the person is told to take it out. */
  | { kind: "remote_credentials" }
  /** Valystrum holds no repository for this remote in the caller's organisation (or none the caller may see). */
  | { kind: "unknown_repository" }
  /** Cannot read now: the findings of the last good read (if any) stay, with the time of that read. */
  | { kind: "offline"; since: number | null; message: string }
  /** The server refused this editor: sign in, update, or an owner's switch. */
  | { kind: "blocked"; failure: Failure };

export interface SnapshotStore {
  load(): Snapshot | null;
  save(s: Snapshot): void;
}

export interface RepoSource {
  /** The folder's git remote as it may be sent: https, no user name, no password (repo.ts: sanitiseRemote). */
  remote: string;
  branch: string | null;
}

export interface RepoControllerDeps {
  baseUrl: string;
  /** The id of the sign-in now (null or "" when there is none to tie a snapshot to): a snapshot is used only under its own. */
  session(): string | null;
  findings(ref: RepoRef, branch: string | null, etag: string | undefined, signal?: AbortSignal): Promise<ApiResult<IdeFindings>>;
  store: SnapshotStore;
  /** A file's text in a commit (the editor's git), to match a saved file's findings to CI's by their line's text; null when git cannot say. */
  earlierText?(commit: string, path: string): Promise<string | null>;
  onChange(): void;
  now?: () => number;
  backoff?: (attempt: number, retryAfterSec: number) => number;
  /** Failures in a row before the controller stops retrying on its own (a focus or the poll starts it again). */
  maxAttempts?: number;
}

export class RepoController {
  state: RepoState = { kind: "loading" };
  /** The repository's name as Valystrum knows it (`fullName`), once found. */
  name: string | null = null;
  data: IdeFindings | null = null;
  /** When the data on screen was read from Valystrum. */
  readAt: number | null = null;
  private etag: string | undefined;
  private source: RepoSource | null = null;
  private ci: Finding[] = [];
  /** A saved file's check: its findings, and a fingerprint of the text that was checked (null when it was not given). */
  private readonly previews = new Map<string, { at: number; findings: Finding[]; checked: string | null }>();
  private readonly unreadFiles = new Set<string>();
  /** Findings the server gave a path that is not inside the repository: never shown or opened, only counted. */
  private leftOutCi = 0;
  private readonly leftOutPreviews = new Map<string, number>();
  /** Previews are applied in the order they came, and one that waited past a change of repository is dropped. */
  private previewing: Promise<void> = Promise.resolve();
  private generation = 0;
  private inflight: AbortController | null = null;
  private timer: NodeJS.Timeout | undefined;
  private attempt = 0;
  private disposed = false;
  private readonly d: RepoControllerDeps;

  constructor(d: RepoControllerDeps) { this.d = d; }

  private now() { return (this.d.now ?? Date.now)(); }

  /** How many findings were left out because their path is not inside the repository. */
  get leftOut(): number { return (this.data ? this.leftOutCi : 0) + [...this.leftOutPreviews.values()].reduce((a, b) => a + b, 0); }

  get context(): Context | null { return this.data ? { asset: this.data.asset, controls: this.data.controls } : null; }

  /** Where a scan's files belong. Null until the repository is known. */
  get target(): { repo: string; branch: string | null } | null {
    return this.name ? { repo: this.name, branch: this.source?.branch ?? null } : null;
  }

  /** The workspace's repository or branch changed (or this is the first time). Reads at once. */
  async setSource(src: RepoSource | null, problem: "credentials" | null = null): Promise<void> {
    const same = this.source && src && this.source.branch === src.branch && this.source.remote === src.remote;
    this.source = src;
    if (same) return;
    this.name = null; this.etag = undefined; this.forgetPreviews();
    if (!src) { this.state = problem === "credentials" ? { kind: "remote_credentials" } : { kind: "no_remote" }; this.data = null; this.ci = []; this.d.onChange(); return; }
    const snap = this.d.store.load();
    const session = this.d.session();
    if (snap && session && snap.session === session && snap.baseUrl === this.d.baseUrl && snap.remote === src.remote && snap.branch === src.branch) {
      this.useData(snap.data, snap.savedAt);
      this.name = snap.repo;
    } else { this.data = null; this.ci = []; this.readAt = null; }
    this.state = this.data ? { kind: "offline", since: this.readAt, message: "Reading from Valystrum." } : { kind: "loading" };
    this.d.onChange();
    await this.refresh();
  }

  /** Read the findings now (a focus, a push, the poll, the command). An unchanged answer costs a 304. */
  async refresh(): Promise<void> {
    if (this.disposed || !this.source) return;
    this.inflight?.abort();
    const ac = new AbortController();
    this.inflight = ac;
    clearTimeout(this.timer);
    const r = await this.d.findings({ remote: this.source.remote }, this.source.branch, this.name ? this.etag : undefined, ac.signal);
    if (this.disposed || ac.signal.aborted) return;
    if (this.inflight === ac) this.inflight = null;
    if (r.ok) {
      this.attempt = 0;
      if ("notModified" in r) { this.readAt = this.now(); this.state = { kind: "ready" }; this.d.onChange(); return; }
      this.name = r.data.repository.fullName;
      this.etag = r.etag;
      this.useData(r.data, this.now());
      const session = this.d.session();
      if (session) this.d.store.save(toSnapshot({ baseUrl: this.d.baseUrl, session, remote: this.source.remote, repo: this.name, branch: this.source.branch, data: this.data!, now: this.now() }));
      this.state = { kind: "ready" };
      this.d.onChange();
      return;
    }
    this.failed(r.failure);
  }

  private failed(f: Failure): void {
    if (f.kind === "cancelled") return;
    if (f.kind === "unknown_repository") {
      this.state = { kind: "unknown_repository" }; this.data = null; this.ci = []; this.name = null; this.forgetPreviews(); this.d.onChange(); return;
    }
    if (f.kind === "offline" || f.kind === "timeout" || f.kind === "unavailable" || f.kind === "rate_limited") {
      this.state = { kind: "offline", since: this.readAt, message: f.message };
      this.d.onChange();
      if (this.attempt < (this.d.maxAttempts ?? 6)) {
        const ms = (this.d.backoff ?? ((a, s) => backoffDelay(a, s)))(this.attempt++, f.retryAfterSec ?? 0);
        this.timer = setTimeout(() => { void this.refresh(); }, ms);
        this.timer.unref?.();
      }
      return;
    }
    // signed_out, update_required, refused, door_closed, invalid: what is on screen stays, the sentence says why.
    this.state = { kind: "blocked", failure: f };
    this.d.onChange();
  }

  private useData(data: IdeFindings, at: number) {
    const findings = data.findings.filter((s) => isRepositoryPath(s.file));
    const secrets = data.secrets.filter((s) => isRepositoryPath(s.file));
    this.leftOutCi = data.findings.length - findings.length + data.secrets.length - secrets.length;
    this.data = this.leftOutCi ? { ...data, findings, secrets } : data; this.readAt = at;
    this.ci = ciFindings(this.data);
  }

  // ── What the editor shows ──────────────────────────────────────────────────

  /** The findings of one file (repository-relative path): its preview when it has one, else the last CI scan's. */
  forFile(path: string, min: Severity = "low", includeQuiet = false): Finding[] {
    const p = this.previews.get(path);
    const list = p ? p.findings : this.ci.filter((f) => f.file === path);
    return list.filter((f) => atLeast(f.severity, min) && (includeQuiet || !isQuiet(f)));
  }

  /** Every file that has something to show. */
  files(min: Severity = "low"): string[] {
    const out = new Set<string>(this.ci.filter((f) => atLeast(f.severity, min) && !isQuiet(f)).map((f) => f.file));
    for (const [path, p] of this.previews) { if (p.findings.some((f) => atLeast(f.severity, min) && !isQuiet(f))) out.add(path); else out.delete(path); }
    return [...out].sort();
  }

  /** All shown findings, worst first, for the side panel. */
  all(min: Severity = "low", includeQuiet = false): Finding[] {
    const paths = new Set<string>([...this.ci.map((f) => f.file), ...this.previews.keys()]);
    return [...paths].flatMap((p) => this.forFile(p, min, includeQuiet)).sort((a, b) => compareSeverity(a.severity, b.severity) || a.file.localeCompare(b.file) || a.line - b.line);
  }

  isUnread(path: string) { return this.unreadFiles.has(path); }

  /** Whether a check of the saved file answered for exactly the text with this fingerprint (gate.ts: textHash), and could read it to the end. */
  checkedAs(path: string, hash: string): boolean {
    const p = this.previews.get(path);
    return !!p?.checked && !this.unreadFiles.has(path) && p.checked === hash;
  }

  /** Whether a saved file of this path was checked at all in this session (its findings replace CI's). */
  hasPreview(path: string): boolean { return this.previews.has(path); }
  unreadPaths(): string[] { return [...this.unreadFiles]; }

  private forgetPreviews(): void { this.previews.clear(); this.leftOutPreviews.clear(); this.unreadFiles.clear(); this.generation++; }

  /**
   * Preview results: they replace the CI findings of those files, matched by rule and line text so the platform's context
   * stays (model.ts: previewFindings). `content` is the text that was checked.
   */
  applyPreview(files: Array<{ path: string; cached: boolean; findings: IdeScan["files"][number]["findings"]; content?: string }>): Promise<void> {
    return (this.previewing = this.previewing.then(() => this.preview(files)));
  }

  private async preview(files: Parameters<RepoController["applyPreview"]>[0]): Promise<void> {
    const at = this.now();
    const gen = this.generation;
    const ciCommit = this.data?.scan?.commitSha || null;
    const earlier = new Map<string, string[]>();
    for (const f of files) {
      // CI's commit comes from the server: only a full commit id is asked of git, never a ref, a range or an option.
      if (!isCommitId(ciCommit) || !this.d.earlierText || !isRepositoryPath(f.path) || !this.ci.some((c) => c.file === f.path)) continue;
      const text = await this.d.earlierText(ciCommit, f.path).catch(() => null);
      if (text !== null) earlier.set(f.path, text.split(/\r?\n/));
    }
    if (this.disposed || gen !== this.generation) return;
    // CI's own lines of each finding (the editor moves them with edits), and only while the same commit is on screen.
    const scanned = (this.data?.scan?.commitSha || null) === ciCommit && this.data ? new Map(ciFindings(this.data).map((c) => [c.key, c])) : new Map<string, Finding>();
    for (const f of files) {
      if (!isRepositoryPath(f.path)) { this.leftOutPreviews.set(f.path, f.findings.length); continue; }
      this.unreadFiles.delete(f.path);
      // CI's text is known only from the commit it scanned, read through git. Without it (a pull request's merge commit is
      // never on this machine) the editor carries no CI status over and such a finding is shown as new: the editor's own
      // copy of the line cannot say what CI scanned. A finding the server matched itself (p.finding) keeps its status.
      const lines = earlier.get(f.path);
      const text = (c: Finding) => { const s = scanned.get(c.key); return lines && s ? lineSpan(lines, s.line, s.endLine) : undefined; };
      const findings = previewFindings({ path: f.path, findings: f.findings, text: f.content }, at, f.cached, this.ci, ciCommit, text);
      this.previews.set(f.path, { at, findings, checked: f.content === undefined ? null : textHash(f.content) });
    }
    this.d.onChange();
  }

  /** Files the engine could not read to the end; a path from the server that is not inside the repository is left out. */
  markUnread(paths: string[]): void { for (const p of paths) if (isRepositoryPath(p)) this.unreadFiles.add(p); this.d.onChange(); }

  /** The file was edited (not saved): lines move with the edit, and an edited line is marked as a guess. */
  applyEdit(path: string, e: Edit): void {
    const move = (f: Finding) => (f.file === path ? shiftFinding(f, e) : f);
    this.ci = this.ci.map(move);
    const p = this.previews.get(path);
    if (p) p.findings = p.findings.map(move);
    this.d.onChange();
  }

  /** Forget everything (signed out). The stored snapshot is the caller's to delete. */
  reset(): void {
    this.inflight?.abort(); clearTimeout(this.timer);
    this.data = null; this.ci = []; this.name = null; this.etag = undefined; this.readAt = null; this.forgetPreviews(); this.source = null; this.attempt = 0;
    this.state = { kind: "loading" };
    this.d.onChange();
  }

  dispose(): void { this.disposed = true; this.inflight?.abort(); clearTimeout(this.timer); }
}
