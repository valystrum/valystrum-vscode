import * as vscode from "vscode";
import { promises as fsp } from "node:fs";
import { ignoreAnswer, sameFolder, type IgnoreAnswer } from "../core/paths.ts";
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

// ── The editor's own git extension, for what only it knows (ignored files, changed files) ────────────────────────

interface GitRepository {
  rootUri: vscode.Uri;
  state: { workingTreeChanges: Array<{ uri: vscode.Uri }>; indexChanges: Array<{ uri: vscode.Uri }> };
  checkIgnore?(paths: string[]): Promise<Set<string>>;
  show?(ref: string, path: string): Promise<string>;
}
interface GitApi { getRepository(uri: vscode.Uri): GitRepository | null }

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
