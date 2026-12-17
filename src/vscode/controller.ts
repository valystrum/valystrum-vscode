import * as vscode from "vscode";
import { AdviceBook, adviceHtml } from "../core/advice.ts";
import { assistantPrompt, chatTargets, promptCode, type ChatTarget, type CodeWindow } from "../core/assistant.ts";
import { IdeApi, type Failure } from "../core/api.ts";
import { readSnapshot, type Snapshot } from "../core/cache.ts";
import { FEEDBACK_REASONS, IDE_BETA, LIMITS, type FeedbackReason, type IdeAdvice, type IdeControls, type IdeGate, type IdeSession } from "../core/contract.ts";
import { controlLine, controlsOf } from "../core/controls.ts";
import { checkNote, FEEDBACK_LABEL } from "../core/feedback.ts";
import { AiInventory } from "../core/ai-inventory.ts";
import { CryptoInventory } from "../core/crypto-inventory.ts";
import { checkReason, ExceptionRequests, KIND_LABEL, requestFor, type ExceptionKind } from "../core/exceptions.ts";
import { explainRefusal, explanationHtml, registerIdOf } from "../core/explain.ts";
import { describeFixCheck, fixCheckOf, notCheckedWhy } from "../core/fix-check.ts";
import { versionFix } from "../core/fix-version.ts";
import { describeVerdict, fileCheck, gateAfterRead, gateVerdict, NOTHING_TO_CHECK, textHash, type FileCheck, type Verdict } from "../core/gate.ts";
import { AGENT_CHECKS, AgentBudget, agentAnswer, type AgentFile } from "../core/agent-check.ts";
import { fetchHttp, type Http } from "../core/http.ts";
import { isQuiet, noticeText, plainLabel, resolveFinding, since, type Context, type Finding } from "../core/model.ts";
import { PackageChecker, isMalicious, licenceNote, packageShown, worstSeverity } from "../core/package-checker.ts";
import { isManifest, linesNotRead, lockedRanges, packageKey, readPackages, type PackageRef } from "../core/packages.ts";
import { HEAD_BYTES, inExcludedFolder, inNestedRepository, isSecretFileName, packagesMayGo, savedText, skipBeforeRead, skipByName, skipReason, type Skip } from "../core/paths.ts";
import { sessionStale, supports, type Phase2Feature } from "../core/phase2.ts";
import { credentialsSentence, isCommitId } from "../core/repo.ts";
import { RepoController } from "../core/repo-controller.ts";
import { ScanController, type ScanState } from "../core/scan.ts";
import { PROVIDER_ID, readSignInAnswer, SIGN_IN_COMMANDS, tokenSource, type SignInPart } from "../core/hand-out.ts";
import { endLegacySession } from "../core/session.ts";
import { anchorProblem, checkSuppressionReason, markerFor, placeSuppression, type PlaceResult } from "../core/suppress.ts";
import { FolderChanges } from "./changes.ts";
import { changedFiles, discoverGit, firstBytes, fromRelative, isIgnored, otherPath, refreshStatus, relativeTo, textAt, watchGit, type GitInfo } from "./git.ts";
import { registerMcp, type McpRegistration } from "./mcp.ts";
import { BomTree } from "./bom-tree.ts";
import { showPage, type ExplainPanel } from "./explain-panel.ts";
import { diagnosticSeverity, hoverFor, packageMessage, safeLink, toDiagnostic } from "./present.ts";
import { readSettings, type Settings } from "./settings.ts";
import { StatusView } from "./status.ts";
import { FindingsTree } from "./tree.ts";

export const HELP_CONNECT_CI = "https://help.valystrum.io/api/connect-ci-with-a-repository-key/";
export const HELP_EXTENSION = "https://help.valystrum.io/developers/switch-on-the-editor-extension/";

const POLL_MS = 5 * 60_000;

// Every notification goes through these: the text is made plain first, so no text can carry a link that runs a command.
const info = (text: string, ...items: string[]) => vscode.window.showInformationMessage(noticeText(text), ...items);
const warn = (text: string) => vscode.window.showWarningMessage(noticeText(text));
const error = (text: string) => vscode.window.showErrorMessage(noticeText(text));
export const MAX_CHANGED_FILES = 25;
/** What a click on Scan changed files sends, said before the click. */
export const SCAN_CHANGED_SENDS = `A click sends up to ${MAX_CHANGED_FILES} changed files to Valystrum to be checked: what git says changed and what your branch changed against the default branch, including what others committed to the branch, as saved on disk.`;
/** Why a file is not sent, as the end of a sentence. */
const SKIP_WHY: Record<Skip, string> = { secret_name: "it is a secrets file by its name", bad_path: "its path is not inside the repository", excluded_folder: "it is in an excluded folder", not_scannable: "Valystrum has no rules for this kind of file", too_large: `it is over ${LIMITS.fileBytes.toLocaleString("en-GB")} bytes`, binary: "it is not a text file", generated: "it is generated", empty: "it is empty" };
/** A check answered after a sign-out or another sign-in: what it found is not for who is signed in now. */
const LATE_ANSWER = "You signed out or changed account while it ran, so its answer was dropped.";
/** The argument the how-to-fix page's button passes: the finding the page shows. */
const FROM_PANEL = "panel";
/** The how-to-fix page's button and its thumbs-down link: the only commands that page may run. */
const ASSISTANT_COMMAND = "valystrum.fixWithAssistant";
const ASSISTANT_HREF = `command:${ASSISTANT_COMMAND}?${encodeURIComponent(JSON.stringify([{ from: FROM_PANEL }]))}`;
const FEEDBACK_COMMAND = "valystrum.thumbsDown";
const FEEDBACK_HREF = `command:${FEEDBACK_COMMAND}?${encodeURIComponent(JSON.stringify([{ from: FROM_PANEL }]))}`;
const NOT_OFFERED = "This Valystrum does not offer this to the editor yet. Ask an owner to update Valystrum.";
/** A branch that changed more files than this is not judged: reading them all on every change would slow the editor. */
const GATE_MAX_FILES = 300;
/** A calm note in the status bar, for what follows a person's own click. */
const note = (text: string) => vscode.window.setStatusBarMessage(noticeText(text), 8000);
/** Where 0.1.1 and before kept the session, in this extension's own secret storage. Now only the sign-in part keeps one. */
const LEGACY_SESSION_KEY = "valystrum.session.v1";

/**
 * The sign-in part (Valystrum Sign-in), which runs on the person's own machine: the session through the editor's
 * authentication API (access token only), a renewal through its command (no token in the answer).
 */
const signInPart: SignInPart & { allow: SignInPart["session"] } = {
  session: (baseUrl) => Promise.resolve(vscode.authentication.getSession(PROVIDER_ID, [baseUrl], { silent: true })),
  // The editor asks the person, once, whether this extension may use the sign-in.
  allow: (baseUrl) => Promise.resolve(vscode.authentication.getSession(PROVIDER_ID, [baseUrl], { createIfNone: true })),
  renew: (baseUrl, refused) => Promise.resolve(vscode.commands.executeCommand(SIGN_IN_COMMANDS.renew, { baseUrl, refused })),
};
const NO_SIGN_IN_PART = "Valystrum: the sign-in part (Valystrum Sign-in) is not installed or cannot run in this editor. Install it from the Extensions view; a browser editor is not supported.";

/** What the folder shows and what is going on with it. */
export interface FolderState {
  folder: vscode.WorkspaceFolder;
  git: GitInfo | null;
  repo: RepoController;
  scan: ScanController;
  /** The person's own requests to close a finding of this repository (ADR-0222). */
  requests: ExceptionRequests;
  /** The AI this repository uses (ADR-0221), read only. */
  inventory: AiInventory;
  crypto: CryptoInventory;
  scanState: ScanState;
  shown: Set<string>;
  lastRead: number;
  /** The editor's git could not say whether the last saved file is ignored, so it was not sent: the panel says why. */
  gitUnknown: boolean;
  /** What the branch changed against the default branch: which findings are shown by default, and what the gate reads. */
  changes: FolderChanges;
  /** The repository's gate rule (docs/preflight-contract.md), the last one read; null when none was or it is not offered. */
  gate: IdeGate | null;
  /** Why the gate could not be read, when none was read before. */
  gateProblem: string | null;
  /** "Will my PR pass?", or null when there is nothing to say (the gate is not offered). */
  verdict: Verdict | null;
  /** Each changed file's place for the gate, by its text: kept until the text or the list changes. */
  checks: Map<string, { key: string; skip: { kind: string; why: string } | null; hash: string }>;
  gitWatch: vscode.Disposable | null;
}

export type Phase = "signed_out" | "ready" | "scanning" | "delayed" | "offline" | "blocked" | "no_repository" | "remote_credentials" | "unknown_repository" | "idle";

/** What a person is asked, for the request to close a finding. A seam so a test can answer without a dialog. */
export interface Prompts {
  pickKind(findingTitle: string): Thenable<ExceptionKind | undefined>;
  askReason(validate: (v: string) => string | undefined, value?: string): Thenable<string | undefined>;
  /** Why the finding is not a problem here, for the comment. Required. */
  notAProblemReason(validate: (v: string) => string | undefined): Thenable<string | undefined>;
  /** After the comment: also ask an assessor to close the finding in Valystrum? A clear No. */
  offerAskToClose(): Thenable<boolean>;
  /** Which chat client gets the prompt, or "copy". */
  pickAssistant(targets: ChatTarget[]): Thenable<ChatTarget | "copy" | undefined>;
  /** Why a finding or its advice is wrong, for the thumbs-down. */
  pickFeedbackReason(): Thenable<FeedbackReason | undefined>;
  /** The thumbs-down's optional note; empty is no note. */
  feedbackNote(validate: (v: string) => string | undefined, value?: string): Thenable<string | undefined>;
}

const defaultPrompts: Prompts = {
  async pickKind(title) {
    const pick = await vscode.window.showQuickPick(
      [
        { label: "False positive", description: "The finding is not a real problem. One assessor decides.", value: "false_positive" as const },
        { label: "Accepted risk", description: "The problem is real and the team accepts it. Two assessors decide.", value: "accepted_risk" as const },
      ],
      { title: `Valystrum: ask to close "${plainLabel(title, 60)}"`, placeHolder: "What should it be closed as?", ignoreFocusOut: true },
    );
    return pick?.value;
  },
  askReason: (validate, value) => vscode.window.showInputBox({
    title: "Valystrum: why should it be closed?",
    prompt: "An assessor decides on your reason. Write it in your own words, up to 2,000 characters. Do not paste code or secrets: no code is sent for this.",
    value,
    ignoreFocusOut: true,
    validateInput: validate,
  }),
  notAProblemReason: (validate) => vscode.window.showInputBox({
    title: "Valystrum: why is this not a problem here?",
    prompt: "Your reason goes in a comment above the line, which the pipeline's scan reads as a suppression. Required, one line.",
    ignoreFocusOut: true,
    validateInput: validate,
  }),
  async offerAskToClose() {
    const pick = await vscode.window.showQuickPick(
      [
        { label: "No, only the comment", value: false },
        { label: "Also ask an assessor to close it in Valystrum", description: "as a false positive or an accepted risk", value: true },
      ],
      { title: "Valystrum: the comment is added", placeHolder: "Also ask to close the finding in Valystrum?", ignoreFocusOut: true },
    );
    return pick?.value === true;
  },
  async pickAssistant(targets) {
    const pick = await vscode.window.showQuickPick(
      [
        ...targets.map((t) => ({ label: t.label, description: t.takesText ? "the prompt goes in its input; you send it" : "opens it, with the prompt copied to paste", value: t as ChatTarget | "copy" })),
        { label: "Copy prompt", description: "puts it on the clipboard, to paste in any assistant", value: "copy" as const },
      ],
      { title: "Valystrum: fix with my assistant", placeHolder: targets.length ? "Which assistant gets the finding and the advice?" : "No chat client here takes the prompt. Copy it to the clipboard?" },
    );
    return pick?.value;
  },
  async pickFeedbackReason() {
    const pick = await vscode.window.showQuickPick(FEEDBACK_REASONS.map((value) => ({ label: FEEDBACK_LABEL[value], value })), { title: "Valystrum: this finding or its advice is wrong", placeHolder: "What is wrong?", ignoreFocusOut: true });
    return pick?.value;
  },
  feedbackNote: (validate, value) => vscode.window.showInputBox({
    title: "Valystrum: a short note (optional)",
    prompt: `At most ${LIMITS.feedbackNoteChars} characters. Never paste code, a file's name or a secret.`,
    value,
    ignoreFocusOut: true,
    validateInput: validate,
  }),
};

export class Controller implements vscode.Disposable {
  readonly folders = new Map<string, FolderState>();
  readonly diagnostics = vscode.languages.createDiagnosticCollection("valystrum");
  readonly packageDiagnostics = vscode.languages.createDiagnosticCollection("valystrum-packages");
  readonly onDidChange = new vscode.EventEmitter<void>();
  settings: Settings = readSettings();
  signedIn = false;
  /** The id of the session the sign-in part hands out (made at sign-in), or null when signed out. */
  private sessionId: string | null = null;
  /** The organisation the token belongs to (GET /api/ide/session), once read. */
  organisation: IdeSession["organisation"] | null = null;
  /** The organisation's controls table (GET /api/ide/controls), when the session lists it and it was read. */
  controls: IdeControls | null = null;
  prompts: Prompts = defaultPrompts;
  /** A sentence about why the editor is not working (shown in the panel and the status bar), when it is not. */
  problem: Failure | null = null;
  openExternal: (uri: vscode.Uri) => Thenable<boolean> = (uri) => vscode.env.openExternal(uri);
  /** Puts a prompt on the clipboard. A seam: a test window that is not focused cannot reach the system clipboard. */
  copy: (text: string) => Thenable<void> = (text) => vscode.env.clipboard.writeText(text);

  private readonly context: vscode.ExtensionContext;
  private readonly http: Http;
  private api: IdeApi | null = null;
  private packages: PackageChecker | null = null;
  private readonly status: StatusView;
  private readonly tree: FindingsTree;
  private readonly bom: BomTree;
  private readonly mcp: McpRegistration;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly packageChecks = new Map<string, AbortController>();
  private readonly packageRetry = new Map<string, NodeJS.Timeout>();
  private readonly savedThisSession = new Map<string, vscode.Uri>();
  private renderTimer: NodeJS.Timeout | undefined;
  private pollTimer: NodeJS.Timeout | undefined;
  private told = new Set<string>();
  private explainPanel: ExplainPanel | null = null;
  private advicePanel: ExplainPanel | null = null;
  private adviceBook: AdviceBook | null = null;
  /** The last finding asked about: a slower, older answer does not replace it. */
  private adviceTurn = 0;
  private sessionReadAt = 0;
  private lastContext = new Map<string, boolean>();
  /** The finding the how-to-fix panel shows, for its button. */
  private adviceShown: { f: FolderState; finding: Finding } | null = null;
  private rendering: Promise<void> | null = null;
  private renderAgain = false;
  /** The agent tool's checks: one at a time, a few in ten minutes (the scanner is shared by the whole platform). */
  private agentBudget = new AgentBudget();

  constructor(context: vscode.ExtensionContext, http: Http = fetchHttp) {
    this.context = context;
    this.http = http;
    this.status = new StatusView(this);
    this.tree = new FindingsTree(this);
    this.bom = new BomTree(this);
    this.mcp = registerMcp(context, () => this.settings.baseUrl);
    this.disposables.push(this.diagnostics, this.packageDiagnostics, this.onDidChange, this.status, this.tree, this.bom, this.mcp);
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
      // A file opened later is marked again with its own text, so a column is converted to the editor's units.
      vscode.workspace.onDidOpenTextDocument((doc) => { if (doc.uri.scheme === "file") this.scheduleRender(); void this.checkPackagesOf(doc); }),
      vscode.workspace.onDidChangeTextDocument((e) => this.onEdit(e)),
      vscode.window.onDidChangeWindowState((s) => { if (s.focused) void this.refreshAll(false); }),
      vscode.window.onDidChangeVisibleTextEditors((es) => { for (const e of es) void this.checkPackagesOf(e.document); }),
      vscode.window.onDidChangeActiveTextEditor(() => this.changed()),
      vscode.authentication.onDidChangeSessions((e) => { if (e.provider.id === PROVIDER_ID) void this.onSessionsChanged(); }),
      vscode.languages.registerHoverProvider({ scheme: "file" }, { provideHover: (doc, pos) => this.hover(doc, pos) }),
      vscode.languages.registerCodeActionsProvider({ scheme: "file" }, { provideCodeActions: (doc, _range, ctx) => this.codeActions(doc, ctx) }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
    );
    this.pollTimer = setInterval(() => { if (vscode.window.state.focused) void this.refreshAll(false); }, POLL_MS);
    this.pollTimer.unref?.();
    await this.endLegacySession();
    await this.onSessionsChanged();
    // Copies kept from a session that ended while this workspace was closed.
    if (!this.signedIn) this.dropSnapshots();
    await this.syncFolders();
    for (const e of vscode.window.visibleTextEditors) void this.checkPackagesOf(e.document);
  }

  /** Builds what depends on the server address and the session. */
  private rebuild(): void {
    const base = this.settings.baseUrl;
    for (const fs_ of this.folders.values()) { fs_.scan.dispose(); fs_.repo.dispose(); fs_.requests.dispose(); fs_.inventory.dispose(); fs_.crypto.dispose(); fs_.gitWatch?.dispose(); }
    this.folders.clear();
    this.diagnostics.clear();
    this.packageDiagnostics.clear();
    this.packages?.forget();
    this.api = null;
    this.packages = null;
    this.adviceBook = null;
    this.organisation = null;
    this.controls = null;
    if (!base) return;
    this.api = new IdeApi({ baseUrl: base, http: this.http, session: tokenSource(base, signInPart), clientVersion: String(this.context.extension.packageJSON.version ?? "0.0.0") });
    this.packages = new PackageChecker(this.api);
    const api = this.api;
    this.adviceBook = new AdviceBook((rule) => api.advice(rule));
  }

  private async onSettings(): Promise<void> {
    const before = this.settings;
    this.settings = readSettings();
    if (before.baseUrl !== this.settings.baseUrl) {
      this.rebuild();
      await this.onSessionsChanged();
      await this.syncFolders();
    } else {
      // Checking on save switched off: what waits to be sent (after a pause, or a busy server) is not sent.
      if (before.scanOnSave && !this.settings.scanOnSave) for (const f of this.folders.values()) f.scan.clear();
      this.scheduleRender();
      for (const e of vscode.window.visibleTextEditors) void this.checkPackagesOf(e.document);
    }
    this.changed();
  }

  private async onSessionsChanged(): Promise<void> {
    const base = this.settings.baseUrl;
    const s = base ? await signInPart.session(base).catch(() => undefined) : undefined;
    const was = this.signedIn;
    const before = this.sessionId;
    this.signedIn = s !== undefined;
    this.sessionId = s ? s.id : null;
    await vscode.commands.executeCommand("setContext", "valystrum.signedIn", this.signedIn);
    if (this.signedIn && was && this.sessionId !== before) {
      // Signed in again without signing out (another account or organisation): nothing of the last one stays.
      this.clearAll();
      void this.refreshAll(true);
    } else if (this.signedIn && !was) { this.problem = null; void this.refreshAll(true); }
    if (!this.signedIn && was) this.clearAll();
    this.updatePhase2();
    this.changed();
  }

  /** 0.1.1 and before kept the session here: it is ended on its server and forgotten, and the person signs in once more. */
  private async endLegacySession(): Promise<void> {
    const raw = await this.context.secrets.get(LEGACY_SESSION_KEY);
    if (raw === undefined) return;
    await endLegacySession(raw, this.http);
    await this.context.secrets.delete(LEGACY_SESSION_KEY);
    for (const k of this.context.globalState.keys()) if (k.startsWith("valystrum.client")) await this.context.globalState.update(k, undefined);
  }

  // ── Folders ────────────────────────────────────────────────────────────────

  private async syncFolders(): Promise<void> {
    if (!this.api) return;
    const wanted = (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === "file");
    for (const [key, fstate] of this.folders) {
      if (!wanted.some((f) => f.uri.toString() === key)) { fstate.scan.dispose(); fstate.repo.dispose(); fstate.requests.dispose(); fstate.inventory.dispose(); fstate.crypto.dispose(); fstate.gitWatch?.dispose(); this.folders.delete(key); }
    }
    for (const folder of wanted) if (!this.folders.has(folder.uri.toString())) await this.addFolder(folder);
    this.changed();
  }

  private async addFolder(folder: vscode.WorkspaceFolder): Promise<void> {
    const api = this.api!;
    const key = folder.uri.toString();
    const snapKey = `valystrum.snapshot:${key}`;
    const requests = new ExceptionRequests({
      list: (ref, signal) => api.exceptionRequests(ref, signal),
      create: (ref, body, signal) => api.askToClose(ref, body, signal),
      onChange: () => { this.updatePhase2(); this.changed(); },
    });
    const inventory = new AiInventory({ read: (ref, signal) => api.aiInventory(ref, signal), onChange: () => { this.updatePhase2(); this.changed(); } });
    const crypto = new CryptoInventory({ read: (ref, signal) => api.cryptoInventory(ref, signal), onChange: () => { this.updatePhase2(); this.changed(); } });
    const repo: RepoController = new RepoController({
      baseUrl: this.settings.baseUrl!,
      session: () => this.sessionId,
      findings: (ref, branch, etag, signal) => api.findings(ref, branch, etag, signal),
      earlierText: (commit, path) => textAt(fstate.git?.root ?? folder.uri, commit, path),
      store: {
        load: (): Snapshot | null => readSnapshot(this.context.workspaceState.get(snapKey)),
        save: (s) => { void this.context.workspaceState.update(snapKey, s); },
      },
      onChange: () => { this.scheduleRender(); this.updatePhase2(); },
    });
    const scan: ScanController = new ScanController({
      scan: (body, signal) => api.scan(body, signal),
      target: () => (this.signedIn ? repo.target : null),
      onState: (s) => { fstate.scanState = s; if (s.kind === "blocked") this.blocked(s.failure); this.scheduleRender(); },
      onResults: (files) => { void repo.applyPreview(files); },
      onUnread: (paths) => repo.markUnread(paths),
      allow: (path) => vscode.workspace.isTrusted && this.signedIn && !inExcludedFolder(path, this.settings.excludedFolders),
    });
    const fstate: FolderState = { folder, git: null, repo, scan, requests, inventory, crypto, scanState: { kind: "idle" }, shown: new Set(), lastRead: 0, gitUnknown: false, changes: new FolderChanges(), gate: null, gateProblem: null, verdict: null, checks: new Map(), gitWatch: null };
    this.folders.set(key, fstate);
    await this.bind(fstate);
  }

  /** Another repository or branch in the folder: nothing read or chosen for the one before is used for it. */
  private sourceChanged(f: FolderState): void {
    if (this.adviceShown?.f === f) this.adviceShown = null;
    f.gate = null; f.gateProblem = null; f.verdict = null; f.checks.clear();
  }

  /** Read the folder's git remote and branch, and (when signed in) the repository's findings. */
  private async bind(f: FolderState): Promise<void> {
    f.git = await discoverGit(f.folder.uri);
    this.sourceChanged(f);
    await this.watch(f);
    if (!this.signedIn) { this.changed(); return; }
    await f.repo.setSource(f.git?.source ?? null, f.git?.remoteProblem ?? null);
    f.lastRead = Date.now();
    await this.loadRequests(f);
    await this.loadInventory(f); await this.loadCrypto(f); await this.loadGate(f);
  }

  /** git's own changes (a commit, a checkout, a save, staging) make the folder's changed lines and files be read again. */
  private async watch(f: FolderState): Promise<void> {
    f.gitWatch?.dispose();
    f.gitWatch = null;
    f.changes.markStale();
    if (!f.git) return;
    const watching = await watchGit(f.git.root, () => { f.changes.markStale(); this.scheduleRender(300); });
    if (this.folders.get(f.folder.uri.toString()) === f) f.gitWatch = watching; else watching.dispose();
  }

  /** The repository's gate rule, when this Valystrum offers it (the session lists "gate") and knows the repository. */
  private async loadGate(f: FolderState): Promise<void> {
    const remote = f.git?.source?.remote;
    if (!this.api || !this.signedIn || !remote || !supports(this.api, "gate") || f.repo.state.kind === "unknown_repository") { f.gate = null; f.gateProblem = null; return; }
    const r = await this.api.gate({ remote });
    // Another remote meanwhile: this answer is not for it, and its own read follows.
    if (f.git?.source?.remote !== remote) return;
    const held = gateAfterRead({ gate: f.gate, problem: f.gateProblem }, r, supports(this.api, "gate"));
    f.gate = held.gate; f.gateProblem = held.problem;
    if (!r.ok && r.failure.kind === "signed_out") void this.onSessionsChanged();
    this.scheduleRender();
  }

  /** The organisation this token is for, for the status bar and the panel. A failure leaves it unknown: nothing else depends on it. */
  private async loadSession(): Promise<void> {
    const api = this.api;
    if (!api || !this.signedIn) return;
    this.sessionReadAt = Date.now();
    const r = await api.session();
    // A read that fails keeps what was known: signing out is what forgets it.
    if (r.ok && "data" in r) this.organisation = { ...r.data.organisation, name: plainLabel(r.data.organisation.name) };
    this.updatePhase2();
    // The session's list of features says what to show: drop what it no longer lists (the loads that follow read only what it does).
    for (const f of this.folders.values()) {
      if (!supports(api, "exceptionRequests")) f.requests.reset();
      if (!supports(api, "aiInventory")) f.inventory.reset();
      if (!supports(api, "cryptoInventory")) f.crypto.reset();
      if (!supports(api, "gate")) { f.gate = null; f.gateProblem = null; }
    }
    this.changed();
    await this.loadControls();
  }

  /** The organisation's controls table, when the session lists it. A failed read keeps the last table. */
  private async loadControls(): Promise<void> {
    const api = this.api;
    if (!api || !this.signedIn || !supports(api, "controls")) { this.controls = null; return; }
    const r = await api.controls();
    // Another server or a sign-out meanwhile: this answer is not for it.
    if (this.api !== api || !this.signedIn) return;
    if (!r.ok && r.failure.kind === "signed_out") void this.onSessionsChanged();
    if (!r.ok || !("data" in r)) return;
    this.controls = r.data;
    this.changed();
    // A package's underline names its control too.
    for (const e of vscode.window.visibleTextEditors) void this.checkPackagesOf(e.document);
  }

  /** A finding's Control line from the organisation's table (null for none), or undefined without a table: the repository's list. */
  controlOf(x: { kind: "sast" | "iac" | "secret" | "package"; ruleId: string; cwe: string | null }, ctx: Context | null): string | null | undefined {
    return this.controls ? controlLine(controlsOf(this.controls, x), ctx?.controls ?? []) : undefined;
  }

  /** The person's own requests for the folder's repository, when this Valystrum has them. */
  private async loadRequests(f: FolderState): Promise<void> {
    if (!this.api || !this.signedIn || !f.git?.source || !supports(this.api, "exceptionRequests") || f.repo.state.kind === "unknown_repository") { f.requests.reset(); return; }
    await f.requests.refresh(f.git.source.remote);
    this.updatePhase2();
  }

  /** The repository's AI inventory, when this Valystrum offers it (the session lists "ai-inventory") and knows the repository. */
  private async loadInventory(f: FolderState): Promise<void> {
    if (!this.api || !this.signedIn || !f.git?.source || !supports(this.api, "aiInventory") || f.repo.state.kind === "unknown_repository") { f.inventory.reset(); return; }
    await f.inventory.refresh(f.git.source.remote);
  }

  /** The repository's cryptography, when this Valystrum offers it (the session lists "crypto-inventory") and knows the repository. */
  private async loadCrypto(f: FolderState): Promise<void> {
    if (!this.api || !this.signedIn || !f.git?.source || !supports(this.api, "cryptoInventory") || f.repo.state.kind === "unknown_repository") { f.crypto.reset(); return; }
    await f.crypto.refresh(f.git.source.remote);
  }

  /** On focus, a push, the poll or a command: read the findings again. At most every five minutes unless forced. */
  async refreshAll(force: boolean): Promise<void> {
    if (!this.signedIn || !vscode.workspace.isTrusted) return;
    // A person's own refresh asks again what this Valystrum offers: it may have been updated since a route answered "no such route".
    if (force) { this.api?.reprobe(); this.adviceBook?.forget(); await this.loadSession(); }
    else if (this.api && sessionStale(this.api.features, this.sessionReadAt)) await this.loadSession();
    for (const f of this.folders.values()) {
      if (!force && Date.now() - f.lastRead < POLL_MS) continue;
      f.lastRead = Date.now();
      const key = (g: GitInfo | null) => (g?.source ? `${g.source.remote}\n${g.source.branch ?? ""}` : g?.remoteProblem ?? "");
      const before = key(f.git);
      const root = f.git?.root.toString();
      f.git = await discoverGit(f.folder.uri);
      if (f.git?.root.toString() !== root) await this.watch(f);
      f.changes.markStale();
      if (key(f.git) !== before) { this.sourceChanged(f); await f.repo.setSource(f.git?.source ?? null, f.git?.remoteProblem ?? null); }
      else if (force && !f.repo.name) { await f.repo.setSource(null); await f.repo.setSource(f.git?.source ?? null, f.git?.remoteProblem ?? null); }
      else await f.repo.refresh();
      await this.loadRequests(f);
      await this.loadInventory(f); await this.loadCrypto(f); await this.loadGate(f);
    }
    this.scheduleRender();
  }

  private clearAll(): void {
    this.organisation = null;
    this.controls = null;
    this.api?.forgetSession();
    for (const f of this.folders.values()) { f.scan.clear(); f.repo.reset(); f.requests.reset(); f.inventory.reset(); f.crypto.reset(); f.gate = null; f.gateProblem = null; f.verdict = null; }
    this.dropSnapshots();
    this.diagnostics.clear();
    this.packageDiagnostics.clear();
    this.packages?.forget();
    this.adviceBook?.forget();
    // What the previous sign-in read or asked for: an open explanation or advice, and package checks under way.
    for (const t of this.packageRetry.values()) clearTimeout(t);
    for (const a of this.packageChecks.values()) a.abort();
    this.explainPanel?.panel.dispose(); this.advicePanel?.panel.dispose();
    this.explainPanel = null; this.advicePanel = null; this.adviceShown = null;
    this.problem = null;
  }

  /** Every offline copy of findings this workspace keeps, for a folder that is open now or not. */
  private dropSnapshots(): void {
    for (const k of this.context.workspaceState.keys()) if (k.startsWith("valystrum.snapshot:")) void this.context.workspaceState.update(k, undefined);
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
    if (!this.settings.baseUrl || !this.api) { void error("Valystrum: the server address in the settings must be https (or a loopback address while developing)."); return; }
    const base = this.settings.baseUrl;
    // The sign-in runs in the sign-in part, on the person's own machine and in their own browser; its answer holds no token.
    let answer: unknown;
    try { answer = await vscode.commands.executeCommand(SIGN_IN_COMMANDS.signIn, { baseUrl: base, organisation: this.settings.organisation }); }
    catch { void error(NO_SIGN_IN_PART); return; }
    const result = readSignInAnswer(answer);
    if (!result.ok) { if (!result.cancelled) void warn(`Valystrum: ${result.message}`); return; }
    const s = await signInPart.allow(base).catch(() => undefined);
    if (!s) { void warn("Valystrum: the editor did not let this extension use the sign-in, so nothing is read. Sign in again and choose Allow."); return; }
    await this.onSessionsChanged();
    await this.syncFolders();
    for (const f of this.folders.values()) await this.bind(f);
    // Said once, at the first sign-in: the same sentence the consent page and Settings use.
    if (!this.context.globalState.get("valystrum.betaTold")) {
      await this.context.globalState.update("valystrum.betaTold", true);
      void info(`Valystrum is connected. ${IDE_BETA}`);
    }
  }

  async signOut(): Promise<void> {
    // The sign-in part ends the grant on the server it was made for and forgets the tokens, on the person's own machine.
    await Promise.resolve(vscode.commands.executeCommand(SIGN_IN_COMMANDS.signOut)).then(undefined, () => { void error(NO_SIGN_IN_PART); });
    // Signed in at an address that has since changed, this window counted as signed out: its copies go all the same.
    this.dropSnapshots();
    await this.onSessionsChanged();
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
    if (!doc) { void info("Valystrum: open a file to scan it."); return; }
    const hit = this.folderOf(doc.uri);
    if (!hit) { void info("Valystrum: this file is not in a git repository that Valystrum knows."); return; }
    const reason = await this.skip(hit.f, doc.uri, hit.rel, () => doc.getText());
    if (reason) { void info(`Valystrum does not scan this file: ${reason.why}`); return; }
    hit.f.scan.enqueueNow([{ path: hit.rel, content: doc.getText() }]);
  }

  async scanChanged(): Promise<void> {
    if (!this.guard()) return;
    const picked: Array<{ f: FolderState; rel: string; uri: vscode.Uri }> = [];
    for (const f of this.folders.values()) {
      const root = f.git?.root ?? f.folder.uri;
      const uris = (await changedFiles(root)) ?? [...this.savedThisSession.values()];
      // And what the branch changed against the default branch, committed or not: the files the gate reads.
      const seen = new Set<string>();
      for (const uri of [...uris, ...f.changes.changedPaths().map((rel) => fromRelative(root, rel))]) {
        const hit = this.folderOf(uri);
        if (hit?.f === f && !seen.has(hit.rel)) { seen.add(hit.rel); picked.push({ f, rel: hit.rel, uri }); }
      }
    }
    const files: Array<{ f: FolderState; path: string; content: string }> = [];
    let skipped = 0, current = 0;
    // The files it leaves out that hold back a pass, with why: the same reasons the verdict gives.
    const unsent: string[] = [];
    const leaveOut = (rel: string, s: { kind: string; why: string }) => { if (!NOTHING_TO_CHECK.has(s.kind)) unsent.push(`${plainLabel(rel, 80)} (${s.why})`); };
    for (const p of picked) {
      if (files.length >= MAX_CHANGED_FILES) { skipped++; continue; }
      let text: string | null = null;
      const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === p.uri.toString());
      // What is typed and not saved is sent only by Scan this file, never by this command.
      const read = async () => text ??= await savedText(open, async () => new TextDecoder().decode(await vscode.workspace.fs.readFile(p.uri)));
      // The name checks come first and do not read the file: a file its name rules out is never read, one without an extension only for its #! line.
      const pre = await this.skipBeforeRead(p.uri, p.rel, open);
      if (pre) { leaveOut(p.rel, { kind: pre, why: SKIP_WHY[pre] }); continue; }
      try { await read(); } catch {
        // A folder git lists as a whole (another repository inside this one) is not a file of this one.
        if (!((await Promise.resolve(vscode.workspace.fs.stat(p.uri)).then((st) => st.type, () => 0)) & vscode.FileType.Directory)) leaveOut(p.rel, { kind: "unreadable", why: "the editor could not read it" });
        continue;
      }
      const reason = await this.skip(p.f, p.uri, p.rel, () => text ?? "");
      if (reason) { leaveOut(p.rel, reason); continue; }
      if (p.f.repo.checkedAs(p.rel, textHash(text ?? ""))) { current++; continue; }
      files.push({ f: p.f, path: p.rel, content: text ?? "" });
    }
    const notSent = unsent.length ? ` Not sent: ${unsent.slice(0, 3).join(", ")}${unsent.length > 3 ? ` and ${unsent.length - 3} more` : ""}.` : "";
    if (files.length === 0 && current > 0) { note(`Valystrum: ${current === 1 ? "the changed file is" : `all ${current} changed files it can send are`} already checked as ${current === 1 ? "it is" : "they are"} now.${notSent}`); return; }
    if (files.length === 0) { void info(unsent.length ? `Valystrum: none of the changed files can be sent.${notSent}` : "Valystrum: there are no changed files to scan (only JavaScript, TypeScript, Python, Java, Go, C#, Scala, PHP, Terraform, YAML and Docker files are checked)."); return; }
    for (const f of this.folders.values()) f.scan.enqueueNow(files.filter((x) => x.f === f).map((x) => ({ path: x.path, content: x.content })));
    if (skipped) void info(`Valystrum: scanning the first ${MAX_CHANGED_FILES} changed files; ${skipped} more were left out. Run it again for the rest.${notSent}`);
    else if (notSent) note(`Valystrum: scanning ${files.length === 1 ? "1 changed file" : `${files.length} changed files`}.${notSent}`);
  }

  /** The one-click registration of the organisation's MCP server for the editor's AI assistant. Returns what to tell the person. */
  async addMcpServer(): Promise<string> {
    const r = await this.mcp.enable();
    if (r === "no_server") return "Valystrum: the server address in the settings is not usable.";
    if (r === "unavailable") return "This editor cannot add an MCP server for you. The address is copied: add it in your AI assistant's MCP settings. Your assistant asks for its own approval when it connects.";
    return "Valystrum was added to the editor's AI assistant. The editor asks you to approve it, and your owner must have AI assistants switched on for your organisation.";
  }

  /** A finding's page in Valystrum, or any address on the server the person signed in to (a request's finding). */
  async openFinding(f: Finding | undefined, url?: string): Promise<void> {
    const link = safeLink(url ?? f?.register?.url, this.settings.baseUrl);
    if (link) await this.openExternal(link);
  }

  // ── Requests to close a finding, and Explain (the extension only asks; an assessor decides in Valystrum) ──────

  /** The finding a command was given (a tree node, a code action) or, from the palette, the one under the cursor. */
  private findingFrom(arg: unknown): { f: FolderState; finding: Finding } | null {
    const given = arg && typeof arg === "object" && "finding" in arg ? (arg as { f?: FolderState; finding: Finding }) : null;
    const wanted = given ?? this.findingAtCursor();
    if (!wanted) return null;
    // The folder it was chosen in first: two checkouts of one repository hold the same finding.
    const folders = [...this.folders.values()];
    for (const f of wanted.f ? [wanted.f, ...folders] : folders) {
      if (folders.includes(f) && f.repo.all("low", true).some((x) => x.key === wanted.finding.key)) return { f, finding: wanted.finding };
    }
    return null;
  }

  private findingAtCursor(): { f: FolderState; finding: Finding } | null {
    const ed = vscode.window.activeTextEditor;
    const hit = ed ? this.folderOf(ed.document.uri) : null;
    if (!ed || !hit) return null;
    const line = ed.selection.active.line;
    const finding = hit.f.repo.forFile(hit.rel, "low", true).find((x) => Math.max(0, x.line - 1) <= line && line <= Math.max(0, (x.endLine ?? x.line) - 1));
    return finding ? { f: hit.f, finding } : null;
  }

  /** Why a finding cannot be asked about or explained from here, or null. */
  private whyNot(feature: Phase2Feature, finding: Finding): string | null {
    if (!this.api || !supports(this.api, feature)) return NOT_OFFERED;
    const id = registerIdOf(finding);
    return id.ok ? null : id.message;
  }

  /** "Ask to close this finding": the kind, the reason, and one request. The editor never decides it. */
  async askToClose(arg?: unknown, reasonSoFar?: string): Promise<void> {
    if (!this.guard()) return;
    const hit = this.findingFrom(arg);
    if (!hit) { void info("Valystrum: choose a finding in the Valystrum view, or put the cursor on a line it marks."); return; }
    const { f, finding } = hit;
    const why = this.whyNot("exceptionRequests", finding);
    if (why) { void info(`Valystrum: ${why}`); return; }
    if (isQuiet(finding)) { void info("Valystrum: this finding is already closed or decided. Only an open finding can be asked to close."); return; }
    const id = finding.register!.id;
    const waiting = requestFor(f.requests.requests, id);
    if (waiting?.state === "pending") { void info(`Valystrum: a request to close this finding as ${KIND_LABEL[waiting.kind]} is already waiting for an assessor. You can follow it under "Requests to close".`); return; }
    const remote = f.git?.source?.remote;
    if (!remote) { void info("Valystrum: this folder has no git remote that Valystrum can use."); return; }

    const kind = await this.prompts.pickKind(finding.title || finding.ruleId);
    if (!kind) return;
    const reason = await this.prompts.askReason((v) => { const c = checkReason(v); return c.ok ? undefined : c.message; }, reasonSoFar);
    if (reason === undefined) return;
    const r = await f.requests.ask(remote, { findingId: id, kind, reason });
    this.updatePhase2();
    if (r.ok) { note(`Valystrum: your request to close this finding as ${KIND_LABEL[kind]} is waiting for an assessor. Follow it under "Requests to close" in the Valystrum view.`); return; }
    if (r.failure?.kind === "signed_out") void this.onSessionsChanged();
    void warn(`Valystrum: ${r.message}`);
  }

  /** "Explain": the organisation's AI provider says what the finding means. Shown as plain text in a read-only panel. */
  async explain(arg?: unknown): Promise<void> {
    if (!this.guard()) return;
    const hit = this.findingFrom(arg);
    if (!hit) { void info("Valystrum: choose a finding in the Valystrum view, or put the cursor on a line it marks."); return; }
    const why = this.whyNot("explain", hit.finding);
    if (why) { void info(`Valystrum: ${why}`); return; }
    const remote = hit.f.git?.source?.remote;
    if (!remote) { void info("Valystrum: this folder has no git remote that Valystrum can use."); return; }
    const api = this.api!;
    const r = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "Valystrum: asking your organisation's AI provider to explain this finding", cancellable: true },
      (_p, token) => { const ac = new AbortController(); token.onCancellationRequested(() => ac.abort()); return api.explain({ remote }, hit.finding.register!.id, ac.signal); },
    );
    this.updatePhase2();
    if (r.ok && "data" in r) {
      const subject = { title: hit.finding.title || hit.finding.ruleId, file: hit.finding.file, line: hit.finding.line };
      this.explainPanel = showPage(this.explainPanel, { viewType: "valystrum.explain", title: "Valystrum: explanation" }, explanationHtml(subject, r.data));
      return;
    }
    if (!r.ok && r.failure.kind === "cancelled") return;
    if (!r.ok && r.failure.kind === "signed_out") void this.onSessionsChanged();
    void warn(`Valystrum: ${r.ok ? "Valystrum did not answer." : explainRefusal(r.failure)}`);
  }

  /**
   * "How to fix this finding": what was found and how to fix it, beside the file. From the side panel the finding's line
   * is opened first. A server without the advice feature, or with none for the rule, leaves what the finding already says.
   */
  async howToFix(arg?: unknown): Promise<void> {
    if (!this.guard()) return;
    const hit = this.findingFrom(arg);
    if (!hit) { void info("Valystrum: choose a finding in the Valystrum view, or put the cursor on a line it marks."); return; }
    const { f, finding } = hit;
    const turn = ++this.adviceTurn;
    if (arg && typeof arg === "object" && "t" in arg) {
      const line = Math.max(0, finding.line - 1);
      await vscode.commands.executeCommand("vscode.open", fromRelative(f.git?.root ?? f.folder.uri, finding.file), { selection: new vscode.Range(line, 0, line, 0) });
    }
    let advice: IdeAdvice | null = null;
    let note: string | null = null;
    if (this.api && this.adviceBook && supports(this.api, "advice")) {
      const r = await this.adviceBook.of(finding.ruleId);
      advice = r.advice;
      if (r.failure?.kind === "signed_out") void this.onSessionsChanged();
      if (r.failure) note = `Valystrum's advice for this rule could not be read. ${r.failure.message}`;
      else if (!advice) note = "Valystrum has no further advice for this rule.";
    } else note = "No fix advice from this Valystrum, so only what the finding itself says is shown. The extension asks again in a few minutes, or use Refresh findings.";
    if (turn !== this.adviceTurn || !this.signedIn) return;
    const link = safeLink(finding.register?.url, this.settings.baseUrl)?.toString() ?? null;
    this.adviceShown = { f, finding };
    const feedback = this.offers("feedback");
    this.advicePanel = showPage(
      this.advicePanel,
      { viewType: "valystrum.advice", title: "Valystrum: how to fix", commands: feedback ? [ASSISTANT_COMMAND, FEEDBACK_COMMAND] : [ASSISTANT_COMMAND] },
      adviceHtml(finding, advice, { note, link, assistant: ASSISTANT_HREF, ...(feedback ? { feedback: FEEDBACK_HREF } : {}) }),
    );
  }

  /** The finding the How to fix page shows, found again as it is now: its file may have been checked again or edited since. */
  private shownFinding(): { f: FolderState; finding: Finding } | null {
    const shown = this.adviceShown && [...this.folders.values()].includes(this.adviceShown.f) ? this.adviceShown : null;
    return shown && { f: shown.f, finding: resolveFinding(shown.f.repo.forFile(shown.finding.file, "low", true), shown.finding) ?? shown.finding };
  }

  /**
   * Thumbs-down: a reason and an optional short note that a finding or its advice is wrong, sent with the finding's rule
   * only: never code, a file's name or a line. Returns what it says.
   */
  async thumbsDown(arg?: unknown): Promise<string | undefined> {
    if (!this.guard()) return;
    const fromPanel = !!arg && typeof arg === "object" && (arg as { from?: unknown }).from === FROM_PANEL;
    const hit = fromPanel ? this.shownFinding() : this.findingFrom(arg);
    if (!hit) { void info("Valystrum: choose a finding in the Valystrum view, or put the cursor on a line it marks."); return; }
    const api = this.api;
    if (!api || !supports(api, "feedback")) { const said = `Valystrum: ${NOT_OFFERED}`; void info(said); return said; }
    const rule = hit.finding.ruleId;
    const reason = await this.prompts.pickFeedbackReason();
    if (!reason) return;
    let text: string | undefined;
    for (;;) {
      // A note refused as a secret is offered again with its text, to take the secret out; the reason is kept.
      text = await this.prompts.feedbackNote(checkNote, text);
      if (text === undefined) return;
      const words = text.trim();
      const r = await api.feedback({ rule, reason, ...(words ? { note: words } : {}) });
      this.updatePhase2();
      if (r.ok) { const said = "Valystrum: thank you. Sent: the rule, the reason and your words, never code or a file name."; note(said); return said; }
      if (r.failure.kind === "signed_out") void this.onSessionsChanged();
      void warn(`Valystrum: ${r.failure.message}`);
      if (r.failure.code !== "secret_in_note") return;
    }
  }

  /**
   * "Not a problem here": a comment above the finding's line that the pipeline's scan reads as a suppression
   * (`nosemgrep: <rule> -- <reason>`, or Trivy's `trivy:ignore:<id>` in infrastructure code), with the developer's reason.
   * Nothing is sent for it. Then, only on a clear yes, the request to close the finding in Valystrum as well.
   */
  async notAProblem(arg?: unknown): Promise<void> {
    if (!this.guard()) return;
    const hit = this.findingFrom(arg);
    if (!hit) { void info("Valystrum: choose a finding in the Valystrum view, or put the cursor on a line it marks."); return; }
    const { f } = hit;
    const marker = markerFor(hit.finding);
    if (!marker.ok) { void info(`Valystrum: ${marker.message}`); return; }
    const uri = fromRelative(f.git?.root ?? f.folder.uri, hit.finding.file);
    let doc: vscode.TextDocument;
    try { doc = await vscode.workspace.openTextDocument(uri); } catch { void warn(`Valystrum: ${plainLabel(hit.finding.file, 80)} could not be opened, so no comment was added.`); return; }
    // Where it would go is worked out before the reason is asked for, and again after: the file may change meanwhile.
    const before = await this.placeFor(f, doc, hit.finding, marker.marker, "x");
    if (!before.ok) { void info(`Valystrum: ${before.message}`); return; }
    const reason = await this.prompts.notAProblemReason(checkSuppressionReason);
    if (reason === undefined) return;
    const finding = resolveFinding(f.repo.forFile(hit.finding.file, "low", true), hit.finding);
    if (!finding) { void info("Valystrum: the finding is no longer in this file as Valystrum last checked it, so nothing was added."); return; }
    const placed = await this.placeFor(f, doc, finding, marker.marker, reason);
    if (!placed.ok) { void info(`Valystrum: ${placed.message}`); return; }
    const { line, replace, text, how } = placed.edit;
    const edit = new vscode.WorkspaceEdit();
    if (replace) edit.replace(uri, doc.lineAt(line).range, text); else edit.insert(uri, new vscode.Position(line, 0), text);
    if (!(await vscode.workspace.applyEdit(edit))) { void warn("Valystrum: the comment could not be added. The file may be read-only or changed meanwhile."); return; }
    await vscode.window.showTextDocument(doc, { selection: new vscode.Range(line, 0, line, 0) });
    const where = how === "combined" ? "added to the nosemgrep comment above the line" : how === "inline" ? "added at the end of the line, so the directive above it stays where it works" : "added";
    note(`Valystrum: the comment is ${where}. Save the file and the finding is checked again; commit it and the pipeline reads it too.`);
    const canAsk = finding.register !== null && !this.whyNot("exceptionRequests", finding) && !isQuiet(finding) && requestFor(f.requests.requests, finding.register.id)?.state !== "pending";
    if (canAsk && (await this.prompts.offerAskToClose())) await this.askToClose({ f, finding }, reason);
  }

  /**
   * Where "Not a problem here" writes for this finding in the document as it is now (core/suppress.ts), after checking that
   * the finding's line is still the line it was found on. The CI text is read first; the document's lines are taken last,
   * with no wait between them and the edit that follows.
   */
  private async placeFor(f: FolderState, doc: vscode.TextDocument, finding: Finding, marker: string, reason: string): Promise<PlaceResult> {
    let ciLines: string[] | null | undefined;
    if (finding.provenance.kind === "ci") {
      const commit = finding.provenance.commitSha;
      const text = isCommitId(commit) && f.git ? await textAt(f.git.root, commit, finding.file).catch(() => null) : null;
      ciLines = text === null ? null : text.split(/\r?\n/);
    }
    const lines = Array.from({ length: doc.lineCount }, (_, i) => doc.lineAt(i).text);
    const problem = anchorProblem({ finding, lines, ciLines });
    if (problem) return { ok: false, message: problem };
    return placeSuppression({ languageId: doc.languageId, lines, at: finding.line - 1, marker, reason, eol: doc.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n" });
  }

  /**
   * "Fix with my assistant": the finding, its rule, the advice and a few lines around it, as one prompt for the chat client
   * the developer picks (the editor's own chat gets it in its input, unsent; another is opened with it on the clipboard), or
   * copied. The code comes only from a file the extension would send, and never a line with a secret Valystrum found.
   */
  async fixWithAssistant(arg?: unknown): Promise<void> {
    if (!this.guard()) return;
    const fromPanel = !!arg && typeof arg === "object" && (arg as { from?: unknown }).from === FROM_PANEL;
    // The page's button means the finding the page shows, as it is now: its file may have been checked again (a new key)
    // or edited (a new line) since the page opened. Found again by rule and file at the nearest line, else as the page has it.
    const hit = fromPanel ? this.shownFinding() : this.findingFrom(arg);
    if (!hit) { void info("Valystrum: choose a finding in the Valystrum view, or put the cursor on a line it marks."); return; }
    const { f, finding } = hit;
    let advice: IdeAdvice | null = null;
    if (this.api && this.adviceBook && supports(this.api, "advice")) advice = (await this.adviceBook.of(finding.ruleId)).advice;
    const prompt = assistantPrompt({ finding, advice, code: await this.codeFor(f, finding) });
    const targets = chatTargets(await vscode.commands.getCommands(true));
    // Always asked, so nothing goes to the clipboard unasked: with no chat client the one choice is Copy prompt.
    let pick = await this.prompts.pickAssistant(targets);
    if (!pick) return;
    if (pick !== "copy" && pick.takesText) {
      try { await vscode.commands.executeCommand(pick.command, { query: prompt, isPartialQuery: true }); return; } catch {
        // The chat did not take it: asked again, with Copy prompt only.
        pick = await this.prompts.pickAssistant([]);
        if (pick !== "copy") return;
      }
    }
    await this.copy(prompt);
    if (pick === "copy") { note(`Valystrum: the prompt is copied. Paste it in your assistant.${targets.length ? "" : " No chat client was found in this editor."}`); return; }
    try { await vscode.commands.executeCommand(pick.command); } catch { /* the prompt is copied all the same */ }
    note(`Valystrum: the prompt is copied. Paste it in ${pick.label}.`);
  }

  /**
   * "Check the fix": the finding's file as it is in the editor, checked once (no queue, no retry), and whether the same
   * rule still fires there. It sends what Scan this file sends and closes nothing in Valystrum. Returns what it says.
   */
  async checkFix(arg?: unknown): Promise<string | undefined> {
    if (!this.guard()) return;
    const hit = this.findingFrom(arg);
    if (!hit) { void info("Valystrum: choose a finding in the Valystrum view, or put the cursor on a line it marks."); return; }
    const { f, finding } = hit;
    const api = this.api;
    const session = this.sessionId;
    const target = f.repo.target;
    if (!api || !target) { void info("Valystrum: Valystrum has not said which repository this folder is yet."); return; }
    const uri = fromRelative(f.git?.root ?? f.folder.uri, finding.file);
    let doc: vscode.TextDocument;
    try { doc = await vscode.workspace.openTextDocument(uri); } catch { void warn(`Valystrum: ${plainLabel(finding.file, 80)} could not be opened, so nothing was checked.`); return; }
    const content = doc.getText();
    const reason = await this.skip(f, uri, finding.file, () => content);
    if (reason) { void info(`Valystrum does not check this file: ${reason.why}`); return; }
    const r = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "Valystrum: checking the fix", cancellable: true },
      (_p, token) => { const ac = new AbortController(); token.onCancellationRequested(() => ac.abort()); return api.scan({ repo: target.repo, ...(target.branch ? { branch: target.branch } : {}), files: [{ path: finding.file, content }] }, ac.signal); },
    );
    if (!r.ok && r.failure.kind === "cancelled") return;
    if (!r.ok && r.failure.kind === "signed_out") void this.onSessionsChanged();
    const late = this.api !== api || this.sessionId !== session;
    const c = late ? { kind: "not_checked" as const, why: LATE_ANSWER } : fixCheckOf(finding, r, finding.file);
    // The file's findings become what the check read, unless it says nothing of this finding (a secret may hide it there).
    const read = c.kind !== "not_checked" && r.ok && "data" in r ? r.data.files.find((x) => x.path === finding.file && x.scanned) : undefined;
    if (read) await f.repo.applyPreview([{ path: read.path, cached: read.cached, findings: read.findings, content }]);
    const said = describeFixCheck(c, finding.ruleId, finding.file);
    note(said);
    return said;
  }

  /**
   * The agent tool (agent-tool.ts): files of the workspace named by path, sent as a save sends them (the saved text, and
   * never a file a save would not send), one request per folder; their findings and the merge gate's verdict as text.
   * A busy or unread answer is "not checked", and the verdict is never "pass" unless every file asked was checked.
   */
  async checkForAgent(paths: readonly string[], token: vscode.CancellationToken): Promise<string> {
    if (!vscode.workspace.isTrusted) return "Not checked: the workspace is not trusted.";
    const api = this.api;
    const session = this.sessionId;
    const late = () => this.api !== api || this.sessionId !== session;
    if (!api || !this.signedIn) return "Not checked: sign in to Valystrum in the editor first.";
    if (paths.length === 0) return "Not checked: give at least one path of a file in the workspace.";
    if (paths.length > AGENT_CHECKS.maxPaths) return `Not checked: at most ${AGENT_CHECKS.maxPaths} paths in one check.`;
    const taken = this.agentBudget.take();
    if (!taken.ok) return `Not checked: ${taken.why}`;
    const ac = new AbortController();
    const cancel = token.onCancellationRequested(() => ac.abort());
    if (token.isCancellationRequested) ac.abort();
    try {
      const files: AgentFile[] = [];
      const send = new Map<FolderState, Array<{ file: AgentFile; content: string }>>();
      const touched = new Set<FolderState>();
      const seen = new Set<string>();
      for (const path of paths) {
        const uri = await this.agentUri(path);
        const hit = uri && vscode.workspace.getWorkspaceFolder(uri) ? this.folderOf(uri) : null;
        if (!uri || !hit) { files.push({ path, state: "not_sent", why: "not in the workspace", findings: [] }); continue; }
        if (seen.has(uri.toString())) continue;
        seen.add(uri.toString());
        touched.add(hit.f);
        const file: AgentFile = { path: hit.rel, state: "not_sent", findings: [] };
        files.push(file);
        // As Scan changed files: the name and folder first (and a script's first bytes), then the saved text, then every rule a save follows.
        const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
        const before = await this.skipBeforeRead(uri, hit.rel, open);
        if (before) { file.why = SKIP_WHY[before]; continue; }
        // Before anything is read: the size on disk, and that the path is the file's own (never read a secret by another name).
        let size: number;
        try { size = (await vscode.workspace.fs.stat(uri)).size; } catch { file.why = "the editor could not read it"; continue; }
        const other = await otherPath(hit.f.git?.root ?? hit.f.folder.uri, uri, hit.rel);
        if (other) { file.why = other; continue; }
        // Read from disk, a file over the limit is not read at all (3 bytes: a byte order mark is not sent).
        if ((!open || open.isDirty) && size > LIMITS.fileBytes + 3) { file.why = SKIP_WHY.too_large; continue; }
        let text: string;
        try { text = await savedText(open, async () => new TextDecoder().decode(await vscode.workspace.fs.readFile(uri))); } catch { file.why = "the editor could not read it"; continue; }
        const skip = await this.skip(hit.f, uri, hit.rel, () => text);
        if (skip) { file.why = skip.why; continue; }
        if (!hit.f.repo.target) { file.why = "Valystrum has not said which repository this folder is yet"; continue; }
        send.set(hit.f, [...(send.get(hit.f) ?? []), { file, content: text }]);
      }
      // One request per folder, in turn: the scanner is shared, so they do not race each other.
      for (const [f, list] of send) {
        const target = f.repo.target;
        const r = target ? await api.scan({ repo: target.repo, ...(target.branch ? { branch: target.branch } : {}), files: list.map((x) => ({ path: x.file.path, content: x.content })) }, ac.signal) : null;
        if (r && !r.ok && r.failure.kind === "signed_out") void this.onSessionsChanged();
        if (late()) return `Not checked: ${LATE_ANSWER}`;
        const answered: Parameters<RepoController["applyPreview"]>[0] = [];
        for (const { file, content } of list) {
          const got = r?.ok && "data" in r ? r.data.files.find((x) => x.path === file.path && x.scanned) : undefined;
          if (!got) {
            file.state = "not_checked";
            file.why = !r ? "Valystrum has not said which repository this folder is yet" : !r.ok && r.failure.kind === "cancelled" ? "the check was cancelled" : (notCheckedWhy(r, file.path) ?? "Valystrum could not read this file to the end.");
            continue;
          }
          file.state = "checked";
          file.findings = got.findings.map((x) => ({ severity: x.severity, title: x.title, ruleId: x.ruleId, line: x.line, suppressed: x.suppressed }));
          answered.push({ path: got.path, cached: got.cached, findings: got.findings, content });
        }
        if (answered.length) await f.repo.applyPreview(answered);
      }
      // A file written a moment ago may not be in the list of changes yet: it is read again before the verdict.
      for (const f of touched) { if (f.git) await refreshStatus(f.git.root); f.changes.markStale(); }
      await this.renderNow();
      if (late()) return `Not checked: ${LATE_ANSWER}`;
      return agentAnswer(files, supports(api, "gate") ? this.agentVerdict(touched) : null);
    } finally {
      cancel.dispose();
      taken.release();
    }
  }

  /** A path an agent gave: absolute, or relative to a folder of the workspace (the first that has the file). */
  private async agentUri(path: string): Promise<vscode.Uri | null> {
    if (/^([a-zA-Z]:)?[\\/]/.test(path)) return vscode.Uri.file(path);
    const tries = (vscode.workspace.workspaceFolders ?? []).map((w) => vscode.Uri.joinPath(w.uri, ...path.split(/[\\/]/)));
    for (const uri of tries) if (await Promise.resolve(vscode.workspace.fs.stat(uri)).then(() => true, () => false)) return uri;
    return tries[0] ?? null;
  }

  /**
   * The worst verdict of the folders a check touched: blocked, then not checked (a folder with no verdict yet counts as
   * not checked), then report only, no gate set, pass. Never one folder's pass while another's is worse.
   */
  private agentVerdict(folders: Iterable<FolderState>): { kind: string; label: string; detail: string } {
    const rank = (v: Verdict | null) => (v === null ? 3 : { pass: 0, no_gate: 1, report: 2, not_checked: 4, blocked: 5 }[v.kind]);
    let worst: FolderState | null = null;
    for (const f of folders) if (!worst || rank(f.verdict) > rank(worst.verdict)) worst = f;
    const v = worst?.verdict;
    return v && worst ? { kind: v.kind, ...describeVerdict(v, worst.changes.defaultBranch) } : { kind: "not_checked", label: "not checked", detail: "" };
  }

  /**
   * The lines around a finding that may go in a prompt (core/assistant.ts: promptCode): only from the saved text a check
   * answered for. The name comes first, then that it is a plain file (a link can point anywhere) without unsaved changes.
   */
  private async codeFor(f: FolderState, finding: Finding): Promise<CodeWindow | null> {
    const uri = fromRelative(f.git?.root ?? f.folder.uri, finding.file);
    const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    let saved: string | null = null;
    const plain = () => Promise.resolve(vscode.workspace.fs.stat(uri)).then((s) => !(s.type & vscode.FileType.SymbolicLink) && !!(s.type & vscode.FileType.File), () => false);
    if (finding.kind !== "secret" && !(await this.skipBeforeRead(uri, finding.file, open)) && !open?.isDirty && (await plain())) {
      try { saved = await savedText(open, async () => new TextDecoder().decode(await vscode.workspace.fs.readFile(uri))); } catch { saved = null; }
      if (saved !== null && (await this.skip(f, uri, finding.file, () => saved!))) saved = null;
    }
    return promptCode({ finding, saved, checked: (hash) => f.repo.checkedAs(finding.file, hash), current: f.repo.forFile(finding.file, "low", true) });
  }

  /**
   * The quick fixes of a marked line. On a finding: how to fix it, and, for one in the register and where the server offers
   * it, explain it and ask to close it. On a vulnerable package of a manifest: change to the fixed version, when one is safe.
   */
  private async codeActions(doc: vscode.TextDocument, ctx: vscode.CodeActionContext): Promise<vscode.CodeAction[]> {
    if (!this.signedIn || !this.api) return [];
    const out: vscode.CodeAction[] = await this.versionActions(doc, ctx);
    const hit = this.folderOf(doc.uri);
    if (!hit) return out;
    const seen = new Set<string>();
    for (const d of ctx.diagnostics) {
      if (d.source !== "Valystrum") continue;
      const rule = typeof d.code === "object" ? String(d.code.value) : String(d.code ?? "");
      const finding = hit.f.repo.forFile(hit.rel, "low", true).find((x) => x.ruleId === rule && Math.max(0, x.line - 1) === d.range.start.line);
      if (!finding || seen.has(finding.key)) continue;
      seen.add(finding.key);
      out.push(this.action("Valystrum: how to fix this", "valystrum.howToFix", hit.f, finding, d));
      out.push(this.action("Valystrum: fix with my assistant", ASSISTANT_COMMAND, hit.f, finding, d));
      out.push(this.action("Valystrum: check the fix", "valystrum.checkFix", hit.f, finding, d));
      if (finding.kind !== "secret" && !isQuiet(finding)) out.push(this.action("Valystrum: not a problem here (add a comment)", "valystrum.notAProblem", hit.f, finding, d));
      if (!finding.register) continue;
      if (supports(this.api, "explain")) out.push(this.action("Valystrum: explain this finding", "valystrum.explain", hit.f, finding, d));
      if (supports(this.api, "exceptionRequests") && !isQuiet(finding)) out.push(this.action("Valystrum: ask to close this finding", "valystrum.askToClose", hit.f, finding, d));
    }
    return out;
  }

  /** An edit of the manifest's text to the version that fixes its advisories (core/fix-version.ts). Nothing is installed. */
  private async versionActions(doc: vscode.TextDocument, ctx: vscode.CodeActionContext): Promise<vscode.CodeAction[]> {
    const marked = ctx.diagnostics.filter((d) => d.source === "Valystrum packages" && d.code);
    if (!marked.length || !this.packages) return [];
    const text = doc.getText();
    const refs = await this.refsOf(doc.uri, text);
    const out: vscode.CodeAction[] = [];
    for (const d of marked) {
      // The package still where it was underlined: once it moved, no fix is offered until the file is checked again.
      const ref = refs.find((r) => r.line === d.range.start.line && r.start === d.range.start.character && r.end === d.range.end.character);
      const fix = ref && versionFix(doc.uri.path, text, ref, (this.packages?.advisoriesOf(ref) ?? []).map((a) => a.fixedVersion));
      if (!ref || !fix) continue;
      const after = `${fix.newMajor ? " (a new major version)" : ""}${ref.declared ? ", then run npm install" : ""}`;
      const a = new vscode.CodeAction(`Valystrum: change ${plainLabel(ref.name)} to ${fix.shown}${after}`, vscode.CodeActionKind.QuickFix);
      a.diagnostics = [d];
      a.edit = new vscode.WorkspaceEdit();
      a.edit.replace(doc.uri, new vscode.Range(fix.line, fix.start, fix.line, fix.end), fix.text);
      out.push(a);
    }
    return out;
  }

  private action(title: string, command: string, f: FolderState, finding: Finding, d: vscode.Diagnostic): vscode.CodeAction {
    const a = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
    a.diagnostics = [d];
    a.command = { command, title, arguments: [{ f, finding }] };
    return a;
  }

  private guard(): boolean {
    if (!vscode.workspace.isTrusted) { void info("Valystrum does nothing in a workspace you have not trusted."); return false; }
    if (!this.signedIn) { void info("Valystrum: sign in first.", "Sign in").then((p) => { if (p) void this.signIn(); }); return false; }
    return true;
  }

  // ── Events ─────────────────────────────────────────────────────────────────

  private onSave(doc: vscode.TextDocument): void {
    if (!vscode.workspace.isTrusted || !this.signedIn || doc.uri.scheme !== "file") return;
    const hit = this.folderOf(doc.uri);
    void this.checkPackagesOf(doc);
    if (!hit || !this.settings.scanOnSave) return;
    this.savedThisSession.set(doc.uri.toString(), doc.uri);
    // A file never sent by its name or folder is not read either.
    if (skipByName(hit.rel, this.settings.excludedFolders)) return;
    // The saved text, taken before the first wait: what is typed after the save is not sent with it.
    const text = doc.getText();
    void (async () => {
      if (await this.skip(hit.f, doc.uri, hit.rel, () => text)) return;
      hit.f.scan.enqueue(hit.rel, text);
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

  /** Whether a folder of the repository (relative to its top folder) has a `.git` of its own: another repository inside it. */
  private hasGit(f: FolderState): (relDir: string) => Promise<boolean> {
    const root = f.git?.root ?? f.folder.uri;
    return (dir) => Promise.resolve(vscode.workspace.fs.stat(vscode.Uri.joinPath(root, ...dir.split("/"), ".git"))).then(() => true, () => false);
  }

  /**
   * Why a file is not sent, before its whole text is read from disk (core/paths.ts: skipBeforeRead): a file without an
   * extension is read for its first bytes only, from the editor's copy when that has no unsaved changes.
   */
  private skipBeforeRead(uri: vscode.Uri, rel: string, open: vscode.TextDocument | undefined): Promise<Skip | null> {
    return skipBeforeRead(rel, this.settings.excludedFolders, async () => (open && !open.isDirty ? open.getText().slice(0, HEAD_BYTES) : firstBytes(uri, HEAD_BYTES)));
  }

  /**
   * Why this file is not sent (its kind, and the end of a sentence), or null. Names and sizes first; the file's text is
   * read only after those pass. Every send and the gate's verdict ask this, so they agree.
   */
  private async skip(f: FolderState, uri: vscode.Uri, rel: string, read: () => string): Promise<{ kind: Skip | "repository" | "other_path"; why: string } | null> {
    const kind = skipReason(rel, this.settings.excludedFolders, read);
    if (kind) return { kind, why: SKIP_WHY[kind] };
    const root = f.git?.root ?? f.folder.uri;
    const other = await otherPath(root, uri, rel);
    if (other) return { kind: "other_path", why: other };
    if (await inNestedRepository(rel, this.hasGit(f))) return { kind: "repository", why: "it belongs to another git repository inside this folder" };
    const ignored = await isIgnored(uri, root);
    if (f.gitUnknown !== (ignored === "unknown")) { f.gitUnknown = ignored === "unknown"; this.changed(); }
    if (ignored === "ignored") return { kind: "repository", why: "git ignores it" };
    if (ignored === "unknown") return { kind: "repository", why: "the editor's git has not opened this repository, so it cannot say whether git ignores the file" };
    return null;
  }

  // ── Rendering ──────────────────────────────────────────────────────────────

  private changed(): void { this.onDidChange.fire(); }

  private scheduleRender(delay = 40): void {
    clearTimeout(this.renderTimer);
    this.renderTimer = setTimeout(() => void this.renderNow(), delay);
  }

  /** Reads what changed (the branch's files and lines, the verdict), then shows it. One at a time; a call meanwhile runs it again. */
  private renderNow(): Promise<void> {
    if (this.rendering) { this.renderAgain = true; return this.rendering; }
    this.rendering = (async () => {
      do {
        this.renderAgain = false;
        for (const f of [...this.folders.values()]) await this.updateChanges(f).catch(() => { f.verdict = null; });
        this.render();
        this.changed();
      } while (this.renderAgain);
    })().finally(() => { this.rendering = null; });
    return this.rendering;
  }

  /** The branch's changed files and the changed lines of every file with a finding, then the gate's verdict. */
  private async updateChanges(f: FolderState): Promise<void> {
    const root = f.git?.root;
    if (!root || !this.signedIn) { f.verdict = null; return; }
    await f.changes.update(root, f.git?.remoteName ?? null, f.repo.data?.repository.defaultBranch ?? null);
    const commit = f.repo.data?.scan?.commitSha ?? null;
    for (const rel of new Set(f.repo.all("low", true).map((x) => x.file))) {
      const uri = fromRelative(root, rel);
      const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
      // A secrets file by its name is not read for this either: every finding in it is shown.
      const text = isSecretFileName(rel) ? () => Promise.resolve(null) : () => (open ? Promise.resolve(open.getText()) : this.textOf(uri));
      // CI's findings are numbered in the commit CI scanned; a check's in the text now.
      const ci = f.repo.hasPreview(rel) ? undefined : isCommitId(commit) ? commit : null;
      await f.changes.read(root, rel, f.repo.hasPreview(rel), open ? `v${open.version}` : null, text, ci);
    }
    f.verdict = await this.verdictOf(f);
  }

  /** "Will my PR pass?" for the folder: the gate rule on every finding of every changed file, as the pipeline judges. */
  private async verdictOf(f: FolderState): Promise<Verdict | null> {
    if (!f.gate && !f.gateProblem) return null;
    const paths = f.changes.problem ? [] : f.changes.changedPaths();
    let problem = f.changes.problem;
    if (paths.length > GATE_MAX_FILES) problem = `the branch changed ${paths.length.toLocaleString("en-GB")} files against ${plainLabel(f.changes.defaultBranch ?? "the default branch", 60)}, more than the ${GATE_MAX_FILES} the editor judges. The pipeline's own check is the answer here`;
    const files: FileCheck[] = [];
    if (!problem) for (const rel of paths) { const c = await this.checkOf(f, rel); if (c) files.push(c); }
    for (const rel of f.checks.keys()) if (!paths.includes(rel)) f.checks.delete(rel);
    const changed = new Set(paths);
    return gateVerdict({
      answer: f.gate, readProblem: f.gateProblem, repository: f.repo.name, problem, files,
      findings: f.repo.all("low", true).filter((x) => changed.has(x.file)),
      isOlder: (x) => !f.changes.isChanged(x),
    });
  }

  /**
   * Where a changed file stands for the gate, or null for a folder git lists as a whole (another repository inside this
   * one): not a file of this repository. Its saved text is read again only when the open file or the list changed.
   */
  private async checkOf(f: FolderState, rel: string): Promise<FileCheck | null> {
    const uri = fromRelative(f.git?.root ?? f.folder.uri, rel);
    const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    const key = `${open && !open.isDirty ? `v${open.version}` : `g${f.changes.listGeneration}`}\n${this.settings.excludedFolders.join("\n")}`;
    let c = f.checks.get(rel);
    if (c?.key !== key) {
      // The name and the folder first (and a script's first bytes): a file they rule out is not read for this either.
      const byName = await this.skipBeforeRead(uri, rel, open);
      let text: string | null = null;
      if (!byName) try { text = await savedText(open, async () => new TextDecoder().decode(await vscode.workspace.fs.readFile(uri))); } catch { text = null; }
      if (text === null && !byName && ((await Promise.resolve(vscode.workspace.fs.stat(uri)).then((st) => st.type, () => 0)) & vscode.FileType.Directory)) return null;
      // The same check Scan changed files makes, so the verdict says why a file it leaves out holds back a pass.
      const skip = byName ? { kind: byName, why: SKIP_WHY[byName] } : text === null ? { kind: "unreadable", why: "the editor could not read it" } : await this.skip(f, uri, rel, () => text!);
      c = { key, skip, hash: text === null ? "" : textHash(text) };
      f.checks.set(rel, c);
    }
    return fileCheck(rel, c.skip, f.scan.has(rel), f.repo.checkedAs(rel, c.hash));
  }

  /** The findings shown by default: those on lines the branch changed. All of them when the setting says so, or the changes cannot be read. */
  shownOf(f: FolderState, list: Finding[]): Finding[] {
    return this.settings.showOnlyChangedLines ? list.filter((x) => f.changes.isChanged(x)) : list;
  }

  /** The findings of a file on lines the branch did not change, which the default hides: the "older findings in this file". */
  olderOf(f: FolderState, rel: string): Finding[] {
    if (!this.settings.showOnlyChangedLines || f.changes.problem) return [];
    return f.repo.forFile(rel, this.settings.minimumSeverity).filter((x) => !f.changes.isChanged(x));
  }

  /** The folder and path of the file in the active editor, when it is in one. */
  activeFile(): { f: FolderState; rel: string } | null {
    const ed = vscode.window.activeTextEditor;
    return ed ? this.folderOf(ed.document.uri) : null;
  }

  /** The folder the gate's status bar item speaks for: the active file's, else the first with a verdict. */
  gateFolder(): FolderState | null {
    const active = this.activeFile()?.f;
    if (active?.verdict) return active;
    return [...this.folders.values()].find((f) => f.verdict) ?? null;
  }

  render(): void {
    const min = this.settings.minimumSeverity;
    const base = this.settings.baseUrl;
    for (const f of this.folders.values()) {
      const root = f.git?.root ?? f.folder.uri;
      const next = new Set<string>();
      for (const rel of new Set([...f.repo.files(min), ...f.repo.unreadPaths()])) {
        const uri = fromRelative(root, rel);
        const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
        const diags = this.shownOf(f, f.repo.forFile(rel, min)).map((x) => toDiagnostic(x, base, open));
        if (diags.length === 0 && !f.repo.isUnread(rel)) continue;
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
    const list = this.shownOf(hit.f, hit.f.repo.forFile(hit.rel, this.settings.minimumSeverity, true)).filter((x) => {
      const r = new vscode.Range(Math.max(0, x.line - 1), 0, Math.max(0, (x.endLine ?? x.line) - 1), 10_000);
      return r.contains(pos);
    });
    if (list.length === 0) return null;
    const ctx = hit.f.repo.context;
    return new vscode.Hover(list.map((x) => hoverFor(x, ctx, this.settings.baseUrl, this.controlOf(x, ctx))));
  }

  // ── Packages ───────────────────────────────────────────────────────────────

  private async checkPackagesOf(doc: vscode.TextDocument): Promise<void> {
    if (doc.uri.scheme !== "file" || !isManifest(doc.uri.path) || !this.packages) return;
    const key = doc.uri.toString();
    const at = this.folderOf(doc.uri);
    const where = at && { rel: at.rel, repository: at.f.git !== null, credentials: at.f.git?.remoteProblem === "credentials", nested: await inNestedRepository(at.rel, this.hasGit(at.f)) };
    if (!at || !this.signedIn || !this.settings.checkPackages || !vscode.workspace.isTrusted || !packagesMayGo(where, this.settings.excludedFolders)) { this.packageDiagnostics.delete(doc.uri); return; }
    this.packageChecks.get(key)?.abort();
    clearTimeout(this.packageRetry.get(key));
    const ac = new AbortController();
    this.packageChecks.set(key, ac);
    const text = doc.getText();
    const refs = await this.refsOf(doc.uri, text);
    const unread = linesNotRead(text);
    // With changed lines only, a vulnerable package is marked on a line the branch changed; a malicious one everywhere.
    // Only where the platform keeps a malware report's MAL- id: an older one may file it under its CVE, and so does not
    // list "controls" (both came in the same platform version).
    const git = at.f.git;
    const onlyChanged = this.settings.showOnlyChangedLines && git !== null && this.api !== null && supports(this.api, "controls");
    if (onlyChanged) {
      await at.f.changes.update(git.root, git.remoteName, at.f.repo.data?.repository.defaultBranch ?? null);
      // Compared with the merge base whatever the list says: the editor's git may not have seen this save yet.
      await at.f.changes.read(git.root, at.rel, true, textHash(text), () => Promise.resolve(text));
    }
    // Taken at once: a render meanwhile may read this file's lines again for its findings.
    const onChanged = new Set(refs.filter((r) => at.f.changes.isChanged({ file: at.rel, line: r.line + 1, endLine: null })));
    // Reading the lock file takes a moment: a newer check or a new server address may have come in between.
    if (ac.signal.aborted || !this.packages) return;
    if (refs.length === 0 && unread === 0) { this.packageDiagnostics.delete(doc.uri); return; }
    const result = await this.packages.check(refs, ac.signal);
    if (ac.signal.aborted) return;
    const hit = this.folderOf(doc.uri);
    const known = hit?.f.repo.data?.packages ?? [];
    const diags: vscode.Diagnostic[] = [];
    let hidden = 0;
    for (const r of refs) {
      const range = new vscode.Range(r.line, r.start, r.line, r.end);
      const bad = result.findings.find((x) => x.ref === r);
      if (bad && !packageShown(bad.advisories, onlyChanged, onChanged.has(r))) hidden++;
      else if (bad) {
        const message = packageMessage(r.name, r.version, bad.advisories);
        const text = r.declared ? `${message}. ${r.version} is what package-lock.json installs for ${r.declared}; after a change here, run npm install.` : message;
        const control = this.controlOf({ kind: "package", ruleId: bad.advisories[0]!.id, cwe: null }, at.f.repo.context);
        // A malicious package is an error whatever its advisory's severity says.
        const d = new vscode.Diagnostic(range, control ? `${text}${text.endsWith(".") ? "" : "."} ${control}` : text, diagnosticSeverity(bad.advisories.some(isMalicious) ? "critical" : worstSeverity(bad.advisories)));
        d.source = "Valystrum packages";
        d.code = bad.advisories[0]!.id;
        diags.push(d);
      }
      const note = licenceNote(known, r);
      if (note) { const d = new vscode.Diagnostic(range, note, vscode.DiagnosticSeverity.Warning); d.source = "Valystrum packages"; diags.push(d); }
    }
    const notes: string[] = [];
    if (hidden) notes.push(`${hidden === 1 ? "One vulnerable package on a line your branch did not change is" : `${hidden} vulnerable packages on lines your branch did not change are`} not marked. The setting Show only changed lines shows them all.`);
    if (result.unanswered.length) notes.push(`Valystrum has no advisory data for ${result.unanswered.join(", ")} packages yet, so they were not checked. This is not a clean result.`);
    if (result.skipped) notes.push(`Only the first 2,000 packages of this file were checked; ${result.skipped} were left out.`);
    if (unread) notes.push(`${unread === 1 ? "One line" : `${unread} lines`} of this file ${unread === 1 ? "is" : "are"} longer than 2,000 characters and ${unread === 1 ? "was" : "were"} not read, so a package on ${unread === 1 ? "it" : "them"} was not checked. This is not a clean result.`);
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

  /** The packages of a manifest's text; for package.json also its ranges, with what the lock file beside it installed. */
  private async refsOf(uri: vscode.Uri, text: string): Promise<PackageRef[]> {
    const refs = readPackages(uri.path, text);
    if (!uri.path.endsWith("/package.json")) return refs;
    const lock = await this.textOf(vscode.Uri.joinPath(uri, "..", "package-lock.json"));
    return lock === null ? refs : [...refs, ...lockedRanges(text, lock)];
  }

  /** A file's text, as the editor has it when it is open; null when it cannot be read. */
  private async textOf(uri: vscode.Uri): Promise<string | null> {
    const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    if (open) return open.getText();
    try { return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)); } catch { return null; }
  }

  /** A vulnerable package of the side panel: the manifest (before a lock file) that names this version, at its line. */
  async openPackage(f: FolderState, p: { ecosystem: string; name: string; version: string }): Promise<void> {
    const skip = [...new Set(["node_modules", ...this.settings.excludedFolders])].join(",");
    const found = await vscode.workspace.findFiles(
      new vscode.RelativePattern(f.git?.root ?? f.folder.uri, "**/{package.json,package-lock.json,npm-shrinkwrap.json,yarn.lock,pnpm-lock.yaml,requirements*.txt,poetry.lock,uv.lock,Cargo.lock,go.mod,Gemfile.lock,composer.lock,pom.xml,*.csproj}"),
      skip.includes(",") ? `**/{${skip}}/**` : `**/${skip}/**`,
      500,
    );
    const isLock = (u: vscode.Uri) => (/(lock\.(json|yaml)|\.lock|shrinkwrap\.json)$/i.test(u.path) ? 1 : 0);
    const depth = (u: vscode.Uri) => u.path.split("/").length;
    const wanted = (r: PackageRef) => r.ecosystem.toLowerCase() === p.ecosystem.toLowerCase() && packageKey({ ...r, ecosystem: "" }) === packageKey({ ...p, ecosystem: "" });
    for (const uri of found.sort((a, b) => isLock(a) - isLock(b) || depth(a) - depth(b) || a.path.localeCompare(b.path))) {
      const text = await this.textOf(uri);
      const ref = text === null ? undefined : (await this.refsOf(uri, text)).find(wanted);
      if (ref) { await vscode.commands.executeCommand("vscode.open", uri, { selection: new vscode.Range(ref.line, ref.start, ref.line, ref.end) }); return; }
    }
    void info(`Valystrum: ${plainLabel(`${p.name} ${p.version}`)} was not found in a manifest or lock file of this folder.`);
  }

  // ── Phase 2 seams ──────────────────────────────────────────────────────────

  /** The bill of materials view, the request and Explain appear only where the server offers them (core/phase2.ts: supports). */
  private updatePhase2(): void {
    const on = (f: Phase2Feature) => this.api !== null && this.signedIn && supports(this.api, f);
    const set = (key: string, value: boolean) => {
      if (this.lastContext.get(key) === value) return;
      this.lastContext.set(key, value);
      void vscode.commands.executeCommand("setContext", key, value);
    };
    set("valystrum.bomAvailable", on("bom"));
    set("valystrum.exceptionsAvailable", on("exceptionRequests"));
    set("valystrum.explainAvailable", on("explain"));
    set("valystrum.feedbackAvailable", on("feedback"));
  }

  /** What a view needs to know: is this feature offered here. */
  offers(feature: Phase2Feature): boolean { return this.api !== null && this.signedIn && supports(this.api, feature); }

  // ── What is wrong, said once ───────────────────────────────────────────────

  private blocked(failure: Failure): void {
    this.problem = failure;
    if (failure.kind === "signed_out") { void this.onSessionsChanged(); }
    const once = `${failure.kind}:${failure.message}`;
    if (this.told.has(once)) return;
    this.told.add(once);
    if (failure.kind === "update_required" || failure.kind === "server_older") void warn(`Valystrum: ${failure.message}`);
    else if (failure.kind === "refused" || failure.kind === "door_closed") void warn(`Valystrum: ${failure.message}`);
    else if (failure.kind === "signed_out") void info(`Valystrum: ${failure.message}`, "Sign in").then((p) => { if (p) void this.signIn(); });
  }

  /** Called by the findings read's own failures too (offline and refusals come through the repository's state). */
  phase(): { phase: Phase; text: string; tooltip: string } {
    const beta = IDE_BETA;
    const who = this.organisation ? `Signed in to ${this.organisation.name}.\n\n` : "";
    if (!this.settings.baseUrl) return { phase: "blocked", text: "$(warning) Valystrum", tooltip: "The server address in the Valystrum settings is not usable: it must be https." };
    if (!this.signedIn) return { phase: "signed_out", text: "$(shield) Valystrum: sign in", tooltip: `Sign in to see your organisation's findings. The approval page says "Unverified application": that is expected for an editor on your own computer.\n\n${beta}` };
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
    if (states.length > 0 && states.every((s) => s.repo.state.kind === "no_remote")) return { phase: "no_repository", text: "$(shield) Valystrum: no repository", tooltip: `${who}This folder has no git remote that Valystrum can match.\n\n${beta}` };
    if (states.length > 0 && states.every((s) => s.repo.state.kind === "remote_credentials")) return { phase: "remote_credentials", text: "$(warning) Valystrum: remote has credentials", tooltip: `${who}${credentialsSentence(states[0]!.git?.remoteName ?? null)}\n\n${beta}` };
    if (states.length > 0 && states.every((s) => s.repo.state.kind === "unknown_repository")) return { phase: "unknown_repository", text: "$(shield) Valystrum: repository unknown", tooltip: `${who}Valystrum holds no repository of this name for your organisation. A repository appears after its first pipeline scan.\n\n${beta}` };
    const total = states.reduce((n, s) => n + this.shownOf(s, s.repo.all(this.settings.minimumSeverity)).length, 0);
    const unread = states.find((s) => s.changes.problem);
    const scope = !this.settings.showOnlyChangedLines ? "" : unread ? ` Every finding is shown: ${unread.changes.problem}.` : " Only findings on lines your branch changed are counted; the setting Show only changed lines shows them all.";
    return { phase: "ready", text: total ? `$(shield) Valystrum: ${total}` : "$(shield) Valystrum", tooltip: `${who}${total} finding${total === 1 ? "" : "s"} shown.${scope}\n\n${beta}` };
  }

  // ── Test hooks (extension host tests only) ─────────────────────────────────

  testApi() {
    return {
      controller: this,
      folders: () => [...this.folders.values()],
      setOpenExternal: (fn: (uri: vscode.Uri) => Thenable<boolean>) => { this.openExternal = fn; },
      setCopy: (fn: (text: string) => Thenable<void>) => { this.copy = fn; },
      /** A test's answers in place of the dialogs; a prompt it leaves out stays the editor's own. */
      setPrompts: (p: Partial<Prompts>) => { this.prompts = { ...defaultPrompts, ...p }; },
      explanation: () => this.explainPanel?.lastHtml ?? null,
      recommendation: () => this.advicePanel?.lastHtml ?? null,
      /** Makes the last session read old, so a test sees the poll ask again. */
      ageSession: () => { this.sessionReadAt = 0; },
      organisation: () => this.organisation,
      flush: async () => { clearTimeout(this.renderTimer); await this.renderNow(); },
      verdict: (f: FolderState) => f.verdict,
      panel: () => this.tree,
      gateItem: () => this.status.gate,
      resetAgentBudget: () => { this.agentBudget = new AgentBudget(); },
      recommendationCommands: () => this.advicePanel?.panel.webview.options.enableCommandUris,
      /** What this extension keeps in its own secret storage: since the sign-in part, never a session. */
      ownSession: () => this.context.secrets.get(LEGACY_SESSION_KEY),
      /** A test run refuses the editor's consent dialog: the test hands the sign-in part's own answer in its place. */
      useSignInPart: (p: Pick<typeof signInPart, "session" | "allow">) => { Object.assign(signInPart, p); },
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
    for (const f of this.folders.values()) { f.scan.dispose(); f.repo.dispose(); f.requests.dispose(); f.gitWatch?.dispose(); }
    for (const t of this.packageRetry.values()) clearTimeout(t);
    for (const a of this.packageChecks.values()) a.abort();
    for (const d of this.disposables) d.dispose();
  }
}
