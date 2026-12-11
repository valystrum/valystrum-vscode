import * as vscode from "vscode";
import { IdeApi, type Failure } from "../core/api.ts";
import { readSnapshot, type Snapshot } from "../core/cache.ts";
import { IDE_BETA, LIMITS } from "../core/contract.ts";
import { fetchHttp, type Http } from "../core/http.ts";
import { since, type Finding } from "../core/model.ts";
import { PackageChecker, licenceNote, worstSeverity } from "../core/package-checker.ts";
import { isManifest, readPackages } from "../core/packages.ts";
import { skipReason } from "../core/paths.ts";
import { supports } from "../core/phase2.ts";
import { RepoController } from "../core/repo-controller.ts";
import { ScanController, type ScanState } from "../core/scan.ts";
import { SessionManager } from "../core/session.ts";
import { signIn, signOut } from "./auth.ts";
import { changedFiles, discoverGit, fromRelative, isIgnored, relativeTo, type GitInfo } from "./git.ts";
import { registerMcp, type McpRegistration } from "./mcp.ts";
import { diagnosticSeverity, hoverFor, packageMessage, safeLink, toDiagnostic } from "./present.ts";
import { FileRefreshLock, SecretSessionStore } from "./session-store.ts";
import { readSettings, type Settings } from "./settings.ts";
import { StatusView } from "./status.ts";
import { FindingsTree } from "./tree.ts";

export const HELP_CONNECT_CI = "https://help.valystrum.io/api/connect-ci-with-a-repository-key/";
export const HELP_EXTENSION = "https://help.valystrum.io/developers/switch-on-the-editor-extension/";

const POLL_MS = 5 * 60_000;
const MAX_CHANGED_FILES = 25;

/** What the folder shows and what is going on with it. */
export interface FolderState {
  folder: vscode.WorkspaceFolder;
  git: GitInfo | null;
  repo: RepoController;
  scan: ScanController;
  scanState: ScanState;
  shown: Set<string>;
  lastRead: number;
}

export type Phase = "signed_out" | "ready" | "scanning" | "delayed" | "offline" | "blocked" | "no_repository" | "unknown_repository" | "idle";

export class Controller implements vscode.Disposable {
  readonly folders = new Map<string, FolderState>();
  readonly diagnostics = vscode.languages.createDiagnosticCollection("valystrum");
  readonly packageDiagnostics = vscode.languages.createDiagnosticCollection("valystrum-packages");
  readonly onDidChange = new vscode.EventEmitter<void>();
  settings: Settings = readSettings();
  signedIn = false;
  /** A sentence about why the editor is not working (shown in the panel and the status bar), when it is not. */
  problem: Failure | null = null;
  openExternal: (uri: vscode.Uri) => Thenable<boolean> = (uri) => vscode.env.openExternal(uri);

  private readonly context: vscode.ExtensionContext;
  private readonly http: Http;
  private store: SecretSessionStore;
  private session!: SessionManager;
  private api: IdeApi | null = null;
  private packages: PackageChecker | null = null;
  private readonly status: StatusView;
  private readonly tree: FindingsTree;
  private readonly mcp: McpRegistration;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly packageChecks = new Map<string, AbortController>();
  private readonly packageRetry = new Map<string, NodeJS.Timeout>();
  private readonly savedThisSession = new Map<string, vscode.Uri>();
  private renderTimer: NodeJS.Timeout | undefined;
  private pollTimer: NodeJS.Timeout | undefined;
  private told = new Set<string>();
  private signingIn: vscode.CancellationTokenSource | null = null;

  constructor(context: vscode.ExtensionContext, http: Http = fetchHttp) {
    this.context = context;
    this.http = http;
    this.store = new SecretSessionStore(context.secrets, () => this.settings.baseUrl);
    this.status = new StatusView(this);
    this.tree = new FindingsTree(this);
    this.mcp = registerMcp(context, () => this.settings.baseUrl);
    this.disposables.push(this.diagnostics, this.packageDiagnostics, this.onDidChange, this.status, this.tree, this.mcp);
  }

  // ── Start ──────────────────────────────────────────────────────────────────

  async start(): Promise<void> {
    this.settings = readSettings();
    this.rebuild();
    const d = this.disposables;
    d.push(
      vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration("valystrum")) void this.onSettings(); }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => void this.syncFolders()),
      vscode.workspace.onDidSaveTextDocument((doc) => this.onSave(doc)),
      vscode.workspace.onDidOpenTextDocument((doc) => void this.checkPackagesOf(doc)),
      vscode.workspace.onDidChangeTextDocument((e) => this.onEdit(e)),
      vscode.window.onDidChangeWindowState((s) => { if (s.focused) void this.refreshAll(false); }),
      vscode.window.onDidChangeVisibleTextEditors((es) => { for (const e of es) void this.checkPackagesOf(e.document); }),
      this.context.secrets.onDidChange((e) => { if (e.key.startsWith("valystrum.")) void this.onSecretsChanged(); }),
      vscode.languages.registerHoverProvider({ scheme: "file" }, { provideHover: (doc, pos) => this.hover(doc, pos) }),
    );
    this.pollTimer = setInterval(() => { if (vscode.window.state.focused) void this.refreshAll(false); }, POLL_MS);
    this.pollTimer.unref?.();
    await this.onSecretsChanged();
    await this.syncFolders();
    for (const e of vscode.window.visibleTextEditors) void this.checkPackagesOf(e.document);
  }

  /** Builds what depends on the server address and the session. */
  private rebuild(): void {
    const base = this.settings.baseUrl;
    for (const fs_ of this.folders.values()) { fs_.scan.dispose(); fs_.repo.dispose(); }
    this.folders.clear();
    this.diagnostics.clear();
    this.packageDiagnostics.clear();
    this.packages?.forget();
    this.api = null;
    this.packages = null;
    if (!base) return;
    this.store = new SecretSessionStore(this.context.secrets, () => this.settings.baseUrl);
    this.session = new SessionManager({
      http: this.http,
      store: this.store,
      lock: new FileRefreshLock(this.context.globalStorageUri.fsPath),
      onSignedOut: (why) => void this.sessionEnded(why),
    });
    this.api = new IdeApi({ baseUrl: base, http: this.http, session: this.session, clientVersion: String(this.context.extension.packageJSON.version ?? "0.0.0") });
    this.packages = new PackageChecker(this.api);
  }

  private async onSettings(): Promise<void> {
    const before = this.settings;
    this.settings = readSettings();
    if (before.baseUrl !== this.settings.baseUrl) {
      this.rebuild();
      await this.onSecretsChanged();
      await this.syncFolders();
    } else {
      this.scheduleRender();
      for (const e of vscode.window.visibleTextEditors) void this.checkPackagesOf(e.document);
    }
    this.changed();
  }

  private async onSecretsChanged(): Promise<void> {
    const was = this.signedIn;
    this.signedIn = (await this.store.read()) !== null;
    await vscode.commands.executeCommand("setContext", "valystrum.signedIn", this.signedIn);
    if (this.signedIn && !was) { this.problem = null; void this.refreshAll(true); }
    if (!this.signedIn && was) this.clearAll();
    this.changed();
  }

  private async sessionEnded(why: "ended" | "unregistered"): Promise<void> {
    if (why === "unregistered") await this.context.globalState.update(`valystrum.client:${this.settings.baseUrl}`, undefined);
    await this.onSecretsChanged();
    const pick = await vscode.window.showInformationMessage("Your Valystrum connection has ended. Sign in again to see your findings.", "Sign in");
    if (pick) void this.signIn();
  }

  // ── Folders ────────────────────────────────────────────────────────────────

  private async syncFolders(): Promise<void> {
    if (!this.api) return;
    const wanted = (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === "file");
    for (const [key, fstate] of this.folders) {
      if (!wanted.some((f) => f.uri.toString() === key)) { fstate.scan.dispose(); fstate.repo.dispose(); this.folders.delete(key); }
    }
    for (const folder of wanted) if (!this.folders.has(folder.uri.toString())) await this.addFolder(folder);
    this.changed();
  }

  private async addFolder(folder: vscode.WorkspaceFolder): Promise<void> {
    const api = this.api!;
    const key = folder.uri.toString();
    const snapKey = `valystrum.snapshot:${key}`;
    const repo: RepoController = new RepoController({
      baseUrl: this.settings.baseUrl!,
      findings: (name, branch, etag, signal) => api.findings(name, branch, etag, signal),
      store: {
        load: (): Snapshot | null => readSnapshot(this.context.workspaceState.get(snapKey)),
        save: (s) => { void this.context.workspaceState.update(snapKey, s); },
      },
      onChange: () => { this.scheduleRender(); this.updatePhase2(); },
    });
    const scan: ScanController = new ScanController({
      scan: (body, signal) => api.scan(body, signal),
      target: () => (this.signedIn ? repo.target : null),
      onState: (s) => { fstate.scanState = s; if (s.kind === "blocked") this.blocked(s.failure); this.changed(); },
      onResults: (files) => repo.applyPreview(files),
      onUnread: (paths) => repo.markUnread(paths),
    });
    const fstate: FolderState = { folder, git: null, repo, scan, scanState: { kind: "idle" }, shown: new Set(), lastRead: 0 };
    this.folders.set(key, fstate);
    await this.bind(fstate);
  }

  /** Read the folder's git remote and branch, and (when signed in) the repository's findings. */
  private async bind(f: FolderState): Promise<void> {
    f.git = await discoverGit(f.folder.uri);
    if (!this.signedIn) { this.changed(); return; }
    await f.repo.setSource(f.git?.source ?? null);
    f.lastRead = Date.now();
  }

  /** On focus, a push, the poll or a command: read the findings again. At most every five minutes unless forced. */
  async refreshAll(force: boolean): Promise<void> {
    if (!this.signedIn || !vscode.workspace.isTrusted) return;
    for (const f of this.folders.values()) {
      if (!force && Date.now() - f.lastRead < POLL_MS) continue;
      f.lastRead = Date.now();
      const before = f.git?.source?.branch;
      f.git = await discoverGit(f.folder.uri);
      if (f.git?.source?.branch !== before) await f.repo.setSource(f.git?.source ?? null);
      else if (force && !f.repo.name && f.git?.source) { await f.repo.setSource(null); await f.repo.setSource(f.git.source); }
      else await f.repo.refresh();
    }
    this.changed();
  }

  private clearAll(): void {
    for (const f of this.folders.values()) { f.scan.clear(); f.repo.reset(); void this.context.workspaceState.update(`valystrum.snapshot:${f.folder.uri.toString()}`, undefined); }
    this.diagnostics.clear();
    this.packageDiagnostics.clear();
    this.packages?.forget();
    this.problem = null;
  }

  folderOf(uri: vscode.Uri): { f: FolderState; rel: string } | null {
    let best: { f: FolderState; rel: string; len: number } | null = null;
    for (const f of this.folders.values()) {
      const root = f.git?.root ?? f.folder.uri;
      const rel = relativeTo(root, uri);
      if (rel !== null && (!best || root.path.length > best.len)) best = { f, rel, len: root.path.length };
    }
    return best;
  }

  // ── Commands ───────────────────────────────────────────────────────────────

  async signIn(): Promise<void> {
    if (!this.settings.baseUrl || !this.api) { void vscode.window.showErrorMessage("Valystrum: the server address in the settings must be https (or a loopback address while developing)."); return; }
    if (this.signingIn) { this.signingIn.cancel(); }
    const cts = new vscode.CancellationTokenSource();
    this.signingIn = cts;
    const base = this.settings.baseUrl;
    const result = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "Valystrum: finish signing in in your browser", cancellable: true },
      (_p, token) => {
        token.onCancellationRequested(() => cts.cancel());
        return signIn({ context: this.context, http: this.http, baseUrl: base, organisation: this.settings.organisation, store: this.store, cancel: cts.token, openExternal: (u) => this.openExternal(u) });
      },
    );
    if (this.signingIn === cts) this.signingIn = null;
    if (!result.ok) { if (!result.cancelled) void vscode.window.showWarningMessage(`Valystrum: ${result.message}`); return; }
    await this.onSecretsChanged();
    await this.syncFolders();
    for (const f of this.folders.values()) await this.bind(f);
    // Said once, at the first sign-in: the same sentence the consent page and Settings use.
    if (!this.context.globalState.get("valystrum.betaTold")) {
      await this.context.globalState.update("valystrum.betaTold", true);
      void vscode.window.showInformationMessage(`Valystrum is connected. ${IDE_BETA}`);
    }
  }

  async signOut(): Promise<void> {
    this.signingIn?.cancel();
    await signOut({ http: this.http, store: this.store });
    await this.onSecretsChanged();
  }

  async chooseOrganisation(): Promise<void> {
    const value = await vscode.window.showInputBox({
      title: "Valystrum: choose organisation",
      prompt: "The short name (slug) of the organisation to connect to, as in its Valystrum address. Leave empty to use the organisation your browser is signed in to.",
      value: this.settings.organisation,
      validateInput: (v) => (v === "" || /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(v.trim()) ? undefined : "Letters, digits, hyphens and underscores only."),
    });
    if (value === undefined) return;
    await vscode.workspace.getConfiguration("valystrum").update("organisation", value.trim(), vscode.ConfigurationTarget.Global);
    this.settings = readSettings();
    if (this.signedIn) await this.signOut(); // a connection is one person in one organisation: end this one, make the next
    await this.signIn();
  }

  async scanDocument(doc: vscode.TextDocument | undefined): Promise<void> {
    if (!this.guard()) return;
    if (!doc) { void vscode.window.showInformationMessage("Valystrum: open a file to scan it."); return; }
    const hit = this.folderOf(doc.uri);
    if (!hit) { void vscode.window.showInformationMessage("Valystrum: this file is not in a git repository that Valystrum knows."); return; }
    const reason = await this.skip(doc.uri, hit.rel, () => doc.getText());
    if (reason) { void vscode.window.showInformationMessage(`Valystrum does not scan this file: ${reason}`); return; }
    hit.f.scan.enqueueNow([{ path: hit.rel, content: doc.getText() }]);
  }

  async scanChanged(): Promise<void> {
    if (!this.guard()) return;
    const picked: Array<{ f: FolderState; rel: string; uri: vscode.Uri }> = [];
    for (const f of this.folders.values()) {
      const uris = (await changedFiles(f.git?.root ?? f.folder.uri)) ?? [...this.savedThisSession.values()];
      for (const uri of uris) { const hit = this.folderOf(uri); if (hit?.f === f) picked.push({ f, rel: hit.rel, uri }); }
    }
    const files: Array<{ f: FolderState; path: string; content: string }> = [];
    let skipped = 0;
    for (const p of picked) {
      if (files.length >= MAX_CHANGED_FILES) { skipped++; continue; }
      let text: string | null = null;
      const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === p.uri.toString());
      const read = async () => text ??= open ? open.getText() : new TextDecoder().decode(await vscode.workspace.fs.readFile(p.uri));
      try {
        // The name and size checks come first and do not read the file; a file that is not sent is never read.
        const pre = skipReason(p.rel, this.settings.excludedFolders, () => "x");
        if (pre) continue;
        await read();
      } catch { continue; }
      const reason = await this.skip(p.uri, p.rel, () => text ?? "");
      if (!reason) files.push({ f: p.f, path: p.rel, content: text ?? "" });
    }
    if (files.length === 0) { void vscode.window.showInformationMessage("Valystrum: there are no changed files to scan (only JavaScript, TypeScript, Python, Java, Go, C#, Scala, Terraform, YAML and Docker files are checked)."); return; }
    for (const f of this.folders.values()) f.scan.enqueueNow(files.filter((x) => x.f === f).map((x) => ({ path: x.path, content: x.content })));
    if (skipped) void vscode.window.showInformationMessage(`Valystrum: scanning the first ${MAX_CHANGED_FILES} changed files; ${skipped} more were left out. Run it again for the rest.`);
  }

  /** The one-click registration of the organisation's MCP server for the editor's AI assistant. Returns what to tell the person. */
  async addMcpServer(): Promise<string> {
    const r = await this.mcp.enable();
    if (r === "no_server") return "Valystrum: the server address in the settings is not usable.";
    if (r === "unavailable") return "This editor cannot add an MCP server for you. The address is copied: add it in your AI assistant's MCP settings. Your assistant asks for its own approval when it connects.";
    return "Valystrum was added to the editor's AI assistant. The editor asks you to approve it, and your owner must have AI assistants switched on for your organisation.";
  }

  async openFinding(f: Finding | undefined): Promise<void> {
    const link = safeLink(f?.register?.url, this.settings.baseUrl);
    if (link) await this.openExternal(link);
  }

  private guard(): boolean {
    if (!vscode.workspace.isTrusted) { void vscode.window.showInformationMessage("Valystrum does nothing in a workspace you have not trusted."); return false; }
    if (!this.signedIn) { void vscode.window.showInformationMessage("Valystrum: sign in first.", "Sign in").then((p) => { if (p) void this.signIn(); }); return false; }
    return true;
  }

  // ── Events ─────────────────────────────────────────────────────────────────

  private onSave(doc: vscode.TextDocument): void {
    if (!vscode.workspace.isTrusted || !this.signedIn || doc.uri.scheme !== "file") return;
    const hit = this.folderOf(doc.uri);
    void this.checkPackagesOf(doc);
    if (!hit || !this.settings.scanOnSave) return;
    this.savedThisSession.set(doc.uri.toString(), doc.uri);
    void (async () => {
      if (await this.skip(doc.uri, hit.rel, () => doc.getText())) return;
      hit.f.scan.enqueue(hit.rel, doc.getText());
    })();
  }

  private onEdit(e: vscode.TextDocumentChangeEvent): void {
    if (e.document.uri.scheme !== "file" || e.contentChanges.length === 0) return;
    const hit = this.folderOf(e.document.uri);
    if (!hit) return;
    // Applied from the last change to the first, as the editor orders them, so earlier lines stay right.
    for (const c of [...e.contentChanges].sort((a, b) => b.range.start.compareTo(a.range.start))) {
      hit.f.repo.applyEdit(hit.rel, { startLine: c.range.start.line + 1, startChar: c.range.start.character, endLine: c.range.end.line + 1, endChar: c.range.end.character, text: c.text });
    }
  }

  /** Why this file is not sent, as a sentence, or null. Names and sizes first; the file's text is read only after those pass. */
  private async skip(uri: vscode.Uri, rel: string, read: () => string): Promise<string | null> {
    const why = skipReason(rel, this.settings.excludedFolders, read);
    if (why) {
      return ({ secret_name: "it is a secrets file by its name", bad_path: "its path is not inside the repository", excluded_folder: "it is in an excluded folder", not_scannable: "Valystrum has no rules for this kind of file", too_large: `it is over ${LIMITS.fileBytes.toLocaleString("en-GB")} bytes`, binary: "it is not a text file", generated: "it is generated", empty: "it is empty" } as const)[why];
    }
    if (await isIgnored(uri)) return "git ignores it";
    return null;
  }

  // ── Rendering ──────────────────────────────────────────────────────────────

  private changed(): void { this.onDidChange.fire(); }

  private scheduleRender(): void {
    clearTimeout(this.renderTimer);
    this.renderTimer = setTimeout(() => { this.render(); this.changed(); }, 40);
  }

  render(): void {
    const min = this.settings.minimumSeverity;
    const base = this.settings.baseUrl;
    for (const f of this.folders.values()) {
      const root = f.git?.root ?? f.folder.uri;
      const next = new Set<string>();
      for (const rel of new Set([...f.repo.files(min), ...f.repo.unreadPaths()])) {
        const uri = fromRelative(root, rel);
        const diags = f.repo.forFile(rel, min).map((x) => toDiagnostic(x, base));
        if (f.repo.isUnread(rel)) diags.push(new vscode.Diagnostic(new vscode.Range(0, 0, 0, 0), "Valystrum could not read this file to the end, so it was not checked. This is not a clean result.", vscode.DiagnosticSeverity.Information));
        this.diagnostics.set(uri, diags);
        next.add(uri.toString());
      }
      for (const old of f.shown) if (!next.has(old)) this.diagnostics.delete(vscode.Uri.parse(old));
      f.shown = next;
    }
  }

  private hover(doc: vscode.TextDocument, pos: vscode.Position): vscode.Hover | null {
    const hit = this.folderOf(doc.uri);
    if (!hit) return null;
    const list = hit.f.repo.forFile(hit.rel, this.settings.minimumSeverity, true).filter((x) => {
      const r = new vscode.Range(Math.max(0, x.line - 1), 0, Math.max(0, (x.endLine ?? x.line) - 1), 10_000);
      return r.contains(pos);
    });
    if (list.length === 0) return null;
    return new vscode.Hover(list.map((x) => hoverFor(x, hit.f.repo.context, this.settings.baseUrl)));
  }

  // ── Packages ───────────────────────────────────────────────────────────────

  private async checkPackagesOf(doc: vscode.TextDocument): Promise<void> {
    if (doc.uri.scheme !== "file" || !isManifest(doc.uri.path) || !this.packages) return;
    const key = doc.uri.toString();
    if (!this.signedIn || !this.settings.checkPackages || !vscode.workspace.isTrusted) { this.packageDiagnostics.delete(doc.uri); return; }
    this.packageChecks.get(key)?.abort();
    clearTimeout(this.packageRetry.get(key));
    const ac = new AbortController();
    this.packageChecks.set(key, ac);
    const refs = readPackages(doc.uri.path, doc.getText());
    if (refs.length === 0) { this.packageDiagnostics.delete(doc.uri); return; }
    const result = await this.packages.check(refs, ac.signal);
    if (ac.signal.aborted) return;
    const hit = this.folderOf(doc.uri);
    const known = hit?.f.repo.data?.packages ?? [];
    const diags: vscode.Diagnostic[] = [];
    for (const r of refs) {
      const range = new vscode.Range(r.line, r.start, r.line, r.end);
      const bad = result.findings.find((x) => x.ref === r);
      if (bad) {
        const d = new vscode.Diagnostic(range, packageMessage(r.name, r.version, bad.advisories), diagnosticSeverity(worstSeverity(bad.advisories)));
        d.source = "Valystrum packages";
        d.code = bad.advisories[0]!.id;
        diags.push(d);
      }
      const note = licenceNote(known, r);
      if (note) { const d = new vscode.Diagnostic(range, note, vscode.DiagnosticSeverity.Warning); d.source = "Valystrum packages"; diags.push(d); }
    }
    const notes: string[] = [];
    if (result.unanswered.length) notes.push(`Valystrum has no advisory data for ${result.unanswered.join(", ")} packages yet, so they were not checked. This is not a clean result.`);
    if (result.skipped) notes.push(`Only the first 2,000 packages of this file were checked; ${result.skipped} were left out.`);
    if (result.incomplete) notes.push(`${result.incomplete.message} Some packages were not checked yet.`);
    for (const n of notes) diags.push(Object.assign(new vscode.Diagnostic(new vscode.Range(0, 0, 0, 0), n, vscode.DiagnosticSeverity.Information), { source: "Valystrum packages" }));
    this.packageDiagnostics.set(doc.uri, diags);
    if (result.incomplete?.reason === "rate_limited") {
      const t = setTimeout(() => void this.checkPackagesOf(doc), Math.max(5, result.incomplete.retryAfterSec ?? 30) * 1000);
      t.unref?.();
      this.packageRetry.set(key, t);
    }
    this.changed();
  }

  // ── Phase 2 seams ──────────────────────────────────────────────────────────

  /** The bill of materials view appears only when the server speaks a contract that carries it (none does yet). */
  private updatePhase2(): void {
    const on = this.api !== null && this.signedIn && supports(this.api, "billOfMaterials");
    void vscode.commands.executeCommand("setContext", "valystrum.bomAvailable", on);
  }

  // ── What is wrong, said once ───────────────────────────────────────────────

  private blocked(failure: Failure): void {
    this.problem = failure;
    if (failure.kind === "signed_out") { void this.onSecretsChanged(); }
    const once = `${failure.kind}:${failure.message}`;
    if (this.told.has(once)) return;
    this.told.add(once);
    if (failure.kind === "update_required" || failure.kind === "server_older") void vscode.window.showWarningMessage(`Valystrum: ${failure.message}`);
    else if (failure.kind === "refused" || failure.kind === "door_closed") void vscode.window.showWarningMessage(`Valystrum: ${failure.message}`);
    else if (failure.kind === "signed_out") void vscode.window.showInformationMessage(`Valystrum: ${failure.message}`, "Sign in").then((p) => { if (p) void this.signIn(); });
  }

  /** Called by the findings read's own failures too (offline and refusals come through the repository's state). */
  phase(): { phase: Phase; text: string; tooltip: string } {
    const beta = IDE_BETA;
    if (!this.settings.baseUrl) return { phase: "blocked", text: "$(warning) Valystrum", tooltip: "The server address in the Valystrum settings is not usable: it must be https." };
    if (!this.signedIn) return { phase: "signed_out", text: "$(shield) Valystrum: sign in", tooltip: `Sign in to see your organisation's findings.\n\n${beta}` };
    const states = [...this.folders.values()];
    const scanning = states.find((s) => s.scanState.kind === "scanning");
    const delayed = states.find((s) => s.scanState.kind === "delayed");
    const blocked = states.find((s) => s.scanState.kind === "blocked" || s.repo.state.kind === "blocked");
    const offline = states.find((s) => s.repo.state.kind === "offline" || s.scanState.kind === "offline");
    if (blocked || this.problem) {
      const f = this.problem ?? (blocked?.repo.state.kind === "blocked" ? blocked.repo.state.failure : blocked?.scanState.kind === "blocked" ? blocked.scanState.failure : null);
      return { phase: "blocked", text: f?.kind === "update_required" ? "$(warning) Valystrum: update needed" : "$(warning) Valystrum: not available", tooltip: `${f?.message ?? "Valystrum is not available."}\n\n${beta}` };
    }
    if (scanning) return { phase: "scanning", text: "$(sync~spin) Valystrum: scanning", tooltip: `Checking a saved file. It answers in about 15 seconds.\n\n${beta}` };
    if (delayed) {
      const until = (delayed.scanState as { until: number }).until;
      return { phase: "delayed", text: "$(watch) Valystrum: scan delayed", tooltip: `Valystrum is busy or has asked to wait. The editor will try again ${until > Date.now() ? `in ${Math.max(1, Math.round((until - Date.now()) / 1000))} seconds` : "shortly"}. The findings shown are unchanged.\n\n${beta}` };
    }
    if (offline) {
      const st = offline.repo.state.kind === "offline" ? offline.repo.state : null;
      return { phase: "offline", text: "$(cloud-offline) Valystrum: offline", tooltip: `Valystrum cannot be reached. Showing the findings read ${st?.since ? since(st.since) : "earlier"}.\n\n${beta}` };
    }
    if (states.length > 0 && states.every((s) => s.repo.state.kind === "no_remote")) return { phase: "no_repository", text: "$(shield) Valystrum: no repository", tooltip: `This folder has no git remote that Valystrum can match.\n\n${beta}` };
    if (states.length > 0 && states.every((s) => s.repo.state.kind === "unknown_repository")) return { phase: "unknown_repository", text: "$(shield) Valystrum: repository unknown", tooltip: `Valystrum holds no repository of this name for your organisation. A repository appears after its first pipeline scan.\n\n${beta}` };
    const total = states.reduce((n, s) => n + s.repo.all(this.settings.minimumSeverity).length, 0);
    return { phase: "ready", text: total ? `$(shield) Valystrum: ${total}` : "$(shield) Valystrum", tooltip: `${total} finding${total === 1 ? "" : "s"} shown.\n\n${beta}` };
  }

  // ── Test hooks (extension host tests only) ─────────────────────────────────

  testApi() {
    return {
      controller: this,
      folders: () => [...this.folders.values()],
      setOpenExternal: (fn: (uri: vscode.Uri) => Thenable<boolean>) => { this.openExternal = fn; },
      flush: async () => { clearTimeout(this.renderTimer); this.render(); },
      session: () => this.store.read(),
      mcpAvailable: () => this.mcp.available,
      mcpEnabled: () => this.context.globalState.get<boolean>("valystrum.mcp.enabled") === true,
      /** Everything the extension keeps in the editor's plain storage, for a test that no token is in it. */
      stateDump: () => JSON.stringify({ g: this.context.globalState.keys().map((k) => [k, this.context.globalState.get(k)]), w: this.context.workspaceState.keys().map((k) => [k, this.context.workspaceState.get(k)]) }),
    };
  }

  // ── Done ───────────────────────────────────────────────────────────────────

  dispose(): void {
    clearInterval(this.pollTimer);
    clearTimeout(this.renderTimer);
    for (const f of this.folders.values()) { f.scan.dispose(); f.repo.dispose(); }
    for (const t of this.packageRetry.values()) clearTimeout(t);
    for (const a of this.packageChecks.values()) a.abort();
    for (const d of this.disposables) d.dispose();
  }
}
