import * as vscode from "vscode";
import { changedLinesFor, touchesChanged, type ChangedLines, type FileChange } from "../core/changed-lines.ts";
import type { Finding } from "../core/model.ts";
import { branchDiff, textAt } from "./git.ts";

/**
 * One folder's changes against the default branch: which files the branch changed (read again when git says something
 * changed), and the changed lines of the files that have findings (read again when their text changes). When they cannot
 * be read, `problem` says why and every finding is shown: the editor fails towards showing.
 */
export class FolderChanges {
  /** Why the changes cannot be read now, or null when they can. */
  problem: string | null = "the changes against the default branch have not been read yet";
  /** The default branch the list was read against, for the sentences. */
  defaultBranch: string | null = null;
  files = new Map<string, FileChange>();
  private base: string | null = null;
  private readFor = "";
  private stale = true;
  /** Bumped with every new list: a closed file's lines are kept until the list is read again. */
  private generation = 0;
  private readonly baseTexts = new Map<string, Promise<string | null>>();
  private readonly lineSets = new Map<string, { key: string; lines: ChangedLines }>();
  private reading: Promise<void> = Promise.resolve();

  /** Which list is current: a closed file's text read for an older one may have changed since. */
  get listGeneration(): number { return this.generation; }

  /** Something changed in git (a commit, a checkout, a save): the list is read again before the next use. */
  markStale(): void { this.stale = true; }

  /** Reads the list when it is stale or asked for another repository or default branch; a read under way is waited for. */
  update(root: vscode.Uri, remoteName: string | null, defaultBranch: string | null): Promise<void> {
    const key = `${root.toString()}\n${remoteName ?? ""}\n${defaultBranch ?? ""}`;
    if (this.stale || key !== this.readFor) {
      this.stale = false;
      this.readFor = key;
      this.reading = this.load(root, remoteName, defaultBranch);
    }
    return this.reading;
  }

  private async load(root: vscode.Uri, remoteName: string | null, defaultBranch: string | null): Promise<void> {
    this.generation++;
    if (!defaultBranch) { this.clear("Valystrum has not said which branch is the default yet"); return; }
    const r = await branchDiff(root, remoteName, defaultBranch);
    if ("problem" in r) { this.clear(r.problem); return; }
    if (r.base !== this.base) { this.baseTexts.clear(); this.lineSets.clear(); }
    this.base = r.base;
    this.defaultBranch = defaultBranch;
    this.files = r.files;
    this.problem = null;
  }

  private clear(problem: string): void {
    this.problem = problem;
    this.files = new Map();
    this.base = null;
    this.baseTexts.clear();
    this.lineSets.clear();
  }

  /**
   * Works out the changed lines of `rel` for its text now (`text`, with `version` naming it: an open document's version).
   * A file the list does not name is unchanged, unless a saved copy of it was checked (`checked`): then it is compared all
   * the same, since git may hide an untracked file or not have seen the save yet. A file not at the merge base is new:
   * every line counts. `ci` is the commit CI scanned when the file's findings are CI's (null when git cannot be asked for it), undefined when they are of
   * the editor's own check: CI's line numbers count only while the file is still CI's text (core/changed-lines.ts).
   */
  async read(root: vscode.Uri, rel: string, checked: boolean, version: string | null, text: () => Promise<string | null>, ci?: string | null): Promise<void> {
    if (this.problem || !this.base) return;
    const listed = this.files.get(rel);
    // A checked file is there now, whatever an older list says of a deletion.
    const change = listed && !(checked && listed.kind === "deleted") ? listed : checked ? { kind: "modified" as const, from: rel } : null;
    if (!change || change.kind === "deleted") { this.lineSets.delete(rel); return; }
    const key = `${this.base}\n${change.kind === "added" ? "" : change.from}\n${version ?? `g${this.generation}`}\n${ci === undefined ? "-" : ci ?? "?"}`;
    if (this.lineSets.get(rel)?.key === key) return;
    let lines: ChangedLines = { all: true, why: "added" };
    if (change.kind !== "added") {
      const cached = (k: string, read: () => Promise<string | null>) => { if (!this.baseTexts.has(k)) this.baseTexts.set(k, read()); return this.baseTexts.get(k)!; };
      const now = await text();
      const before = now === null ? null : await cached(`${this.base}\n${change.from}`, () => textAt(root, this.base!, change.from));
      const scanned = now === null || ci === undefined ? undefined : ci === null ? null : await cached(`ci\n${ci}\n${rel}`, () => textAt(root, ci, rel));
      lines = changedLinesFor(before, now, scanned);
    }
    this.lineSets.set(rel, { key, lines });
  }

  /** Whether a finding is on a line the branch changed. Without a readable list, every finding counts (it is shown). */
  isChanged(f: Pick<Finding, "file" | "line" | "endLine">): boolean {
    if (this.problem) return true;
    const c = this.lineSets.get(f.file)?.lines;
    return c !== undefined && touchesChanged(f, c);
  }

  /** The files the branch changed and still has (not deleted). */
  changedPaths(): string[] { return [...this.files].filter(([, c]) => c.kind !== "deleted").map(([p]) => p); }
}
