import * as vscode from "vscode";
import { promises as fsp } from "node:fs";
import { relative, sep } from "node:path";
import { ignoreAnswer, sameFolder, type IgnoreAnswer } from "../core/paths.ts";
import { branchChanges, isBranchName, type FileChange } from "../core/changed-lines.ts";
import { chooseRemote, isCommitId, parseGitConfig, parseHead } from "../core/repo.ts";
import type { RepoSource } from "../core/repo-controller.ts";

export interface GitInfo {
  /** The repository's top folder: paths sent to Valystrum are relative to it, as CI's are. */
  root: vscode.Uri;
  /** The remote and branch to ask Valystrum about: the remote has no user name or password (core/repo.ts: sanitiseRemote). */
  source: RepoSource | null;
  /** Why there is no source though a remote exists: its address carries a password or token, which is never sent. */
  remoteProblem: "credentials" | null;
  /** The git name of the remote that was chosen ("origin"), for the sentence that says what to fix. */
  remoteName: string | null;
  headSha: string | null;
}

const td = new TextDecoder();

async function read(uri: vscode.Uri): Promise<string | null> {
  try { return td.decode(await vscode.workspace.fs.readFile(uri)); } catch { return null; }
}
async function stat(uri: vscode.Uri): Promise<vscode.FileStat | null> {
  try { return await vscode.workspace.fs.stat(uri); } catch { return null; }
}

/**
 * Finds the git repository of a folder by reading its files: `.git/config` for the remote and `.git/HEAD` for the branch.
 * No git program is run and no workspace code is executed. A worktree or submodule (`.git` is a file naming the real
 * folder) is followed.
 */
export async function discoverGit(folder: vscode.Uri): Promise<GitInfo | null> {
  let dir = folder;
  for (let i = 0; i < 8; i++) {
    const dot = vscode.Uri.joinPath(dir, ".git");
    const st = await stat(dot);
    if (st) {
      let gitDir = dot;
      if (st.type & vscode.FileType.File) {
        const m = /^gitdir:\s*(.+)$/m.exec((await read(dot)) ?? "");
        if (!m) return null;
        const target = m[1]!.trim();
        gitDir = /^([A-Za-z]:|\/)/.test(target) ? vscode.Uri.file(target) : vscode.Uri.joinPath(dir, target);
      }
      let commonDir = gitDir;
      const common = (await read(vscode.Uri.joinPath(gitDir, "commondir")))?.trim();
      if (common) commonDir = /^([A-Za-z]:|\/)/.test(common) ? vscode.Uri.file(common) : vscode.Uri.joinPath(gitDir, common);
      const config = await read(vscode.Uri.joinPath(commonDir, "config"));
      const head = parseHead((await read(vscode.Uri.joinPath(gitDir, "HEAD"))) ?? "");
      const chosen = config ? chooseRemote(parseGitConfig(config)) : null;
      return {
        root: dir,
        source: chosen?.answer.ok ? { remote: chosen.answer.remote, branch: head.branch } : null,
        remoteProblem: chosen && !chosen.answer.ok ? "credentials" : null,
        remoteName: chosen?.name ?? null,
        headSha: head.sha,
      };
    }
    const parent = vscode.Uri.joinPath(dir, "..");
    if (parent.path === dir.path) break;
    dir = parent;
  }
  return null;
}

/** The repository-relative path of a file under `root`, or null when it is not inside it. */
export function relativeTo(root: vscode.Uri, file: vscode.Uri): string | null {
  const a = file.path, b = root.path.replace(/\/+$/, "");
  if (file.scheme !== root.scheme || a.length <= b.length + 1 || a.slice(0, b.length).toLowerCase() !== b.toLowerCase() || a[b.length] !== "/") return null;
  return a.slice(b.length + 1);
}

export const fromRelative = (root: vscode.Uri, rel: string): vscode.Uri => vscode.Uri.joinPath(root, ...rel.split("/"));

/**
 * Why `rel` is not the file's own path under `root`, as the end of a sentence, or null when it is. A link (or junction), a
 * Windows short name or another letter case reads another file than the one the checks on the words of the path judged,
 * so the real path of the file under the real path of the root has to read the same. What cannot be resolved is refused.
 */
export async function otherPath(root: vscode.Uri, file: vscode.Uri, rel: string): Promise<string | null> {
  try {
    const real = relative(await fsp.realpath(root.fsPath), await fsp.realpath(file.fsPath)).split(sep).join("/");
    return real === rel ? null : "it is reached through a link, or by another spelling of its name";
  } catch { return "its real place on disk could not be read"; }
}

/** At most the first `n` bytes of a regular file, and nothing more of it; null for a link, a folder, or a file that cannot be read. */
export async function firstBytes(file: vscode.Uri, n: number): Promise<string | null> {
  try {
    if (!(await fsp.lstat(file.fsPath)).isFile()) return null;
    const fh = await fsp.open(file.fsPath, "r");
    try {
      const buf = new Uint8Array(n);
      const { bytesRead } = await fh.read(buf, 0, n, 0);
      return new TextDecoder().decode(buf.subarray(0, bytesRead));
    } finally { await fh.close(); }
  } catch { return null; }
}

// ── The editor's own git extension, for what only it knows (ignored files, changed files) ────────────────────────

interface GitChange { uri: vscode.Uri; originalUri?: vscode.Uri; status?: number }
interface GitRepository {
  rootUri: vscode.Uri;
  state: { workingTreeChanges: GitChange[]; indexChanges: GitChange[]; untrackedChanges?: GitChange[]; onDidChange?: vscode.Event<void> };
  checkIgnore?(paths: string[]): Promise<Set<string>>;
  status?(): Promise<void>;
  show?(ref: string, path: string): Promise<string>;
  getMergeBase?(ref1: string, ref2: string): Promise<string | undefined>;
  diffWith?(ref: string): Promise<GitChange[]>;
}
interface GitApi { getRepository(uri: vscode.Uri): GitRepository | null; onDidOpenRepository?: vscode.Event<GitRepository> }

async function gitApi(): Promise<GitApi | null> {
  try {
    const ext = vscode.extensions.getExtension<{ getAPI(v: 1): GitApi }>("vscode.git");
    if (!ext) return null;
    const exports = ext.isActive ? ext.exports : await ext.activate();
    return exports.getAPI(1);
  } catch { return null; }
}

/** A folder's real path: git names the folder a symbolic link or junction points to. */
const realPath = (p: string) => fsp.realpath(p);

/** Is this file of the repository at `root` ignored by git? `unknown` when the git extension has no such repository to ask. */
export async function isIgnored(file: vscode.Uri, root: vscode.Uri): Promise<IgnoreAnswer> {
  try {
    const repo = (await gitApi())?.getRepository(file);
    return await ignoreAnswer(repo && { root: repo.rootUri.fsPath, checkIgnore: repo.checkIgnore?.bind(repo) }, root.fsPath, file.fsPath, realPath);
  } catch { return "unknown"; }
}

/** git reads its status again: an untracked file written a moment ago is in its list only after that. */
export async function refreshStatus(root: vscode.Uri): Promise<void> {
  try { await (await gitApi())?.getRepository(root)?.status?.(); } catch { /* the list it has is used */ }
}

/** A file's text in a commit of the repository at `root`; null when the editor's git cannot say (no such commit here). */
export async function textAt(root: vscode.Uri, commit: string, rel: string): Promise<string | null> {
  if (!isCommitId(commit)) return null;
  try {
    const repo = (await gitApi())?.getRepository(root);
    if (!repo?.show || !(await sameFolder(repo.rootUri.fsPath, root.fsPath, realPath))) return null;
    return await repo.show(commit, fromRelative(root, rel).fsPath);
  } catch { return null; }
}

/** The files git says are changed (staged or not) in the repository of `folder`; null when the git extension is not available. */
export async function changedFiles(folder: vscode.Uri): Promise<vscode.Uri[] | null> {
  const repo = (await gitApi())?.getRepository(folder);
  if (!repo) return null;
  const seen = new Map<string, vscode.Uri>();
  for (const c of [...repo.state.indexChanges, ...repo.state.workingTreeChanges]) seen.set(c.uri.toString(), c.uri);
  return [...seen.values()];
}

/** git's UNTRACKED status: such a file is new on the branch. */
const UNTRACKED = 7;

/**
 * The branch's changed files against the default branch: the merge base of HEAD with the remote's copy of the default
 * branch (else the local one), and every file changed since, committed or not, by its path now. Read through the editor's
 * git extension; the branch names are checked first, since one comes from the server. A sentence when it cannot be read.
 */
export async function branchDiff(root: vscode.Uri, remoteName: string | null, defaultBranch: string): Promise<{ base: string; files: Map<string, FileChange> } | { problem: string }> {
  if (!isBranchName(defaultBranch)) return { problem: "the default branch's name is not one the editor passes to git" };
  try {
    const repo = (await gitApi())?.getRepository(root);
    if (!repo?.getMergeBase || !repo.diffWith || !(await sameFolder(repo.rootUri.fsPath, root.fsPath, realPath))) return { problem: "the editor's git has not opened this repository" };
    let base: string | undefined;
    for (const ref of [remoteName && isBranchName(remoteName) ? `${remoteName}/${defaultBranch}` : null, defaultBranch]) {
      if (ref && !base) base = await repo.getMergeBase(ref, "HEAD").catch(() => undefined);
    }
    if (!isCommitId(base)) return { problem: `git cannot find where this branch left ${defaultBranch} (fetch it, or the clone is too shallow)` };
    const rel = (u: vscode.Uri | undefined) => (u ? relativeTo(repo.rootUri, u) ?? "" : "");
    const changes = (await repo.diffWith(base)).map((c) => ({ status: c.status ?? 5, path: rel(c.uri), originalPath: rel(c.originalUri) })).filter((c) => c.path);
    const untracked = [...(repo.state.untrackedChanges ?? []), ...repo.state.workingTreeChanges.filter((c) => c.status === UNTRACKED)].map((c) => rel(c.uri)).filter(Boolean);
    return { base, files: branchChanges(changes, untracked) };
  } catch {
    return { problem: "the editor's git could not read the changes" };
  }
}

/** Calls `onChange` when git's view of the repository at `root` changes (a commit, a checkout, a save, staging) or git opens it. */
export async function watchGit(root: vscode.Uri, onChange: () => void): Promise<vscode.Disposable> {
  const api = await gitApi();
  if (!api) return { dispose() {} };
  let state: vscode.Disposable | undefined;
  const attach = () => { state?.dispose(); state = api.getRepository(root)?.state.onDidChange?.(onChange); };
  attach();
  const opened = api.onDidOpenRepository?.(() => { attach(); onChange(); });
  return { dispose: () => { state?.dispose(); opened?.dispose(); } };
}
