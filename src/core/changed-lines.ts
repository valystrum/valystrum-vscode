/**
 * Which files and lines the branch changed against the repository's default branch: from the merge base of the two to
 * the file as it is now, committed or not. The editor layer reads the texts and the list of changes through its git
 * extension (never a program of its own); what is decided from them is here. No editor imports.
 */

/** What the branch did to one file, by its path now. */
export type FileChange =
  /** New on the branch (added, untracked, or added with intent): every line counts as changed. */
  | { kind: "added" }
  /** Changed in place, or renamed (`from` is its path at the merge base): compared with that text. */
  | { kind: "modified" | "renamed"; from: string }
  | { kind: "deleted" };

/** One change as the editor's git extension lists it (`Change`), by repository-relative paths. */
export interface GitChange { status: number; path: string; originalPath: string }

// The git extension's `Status` numbers (git.d.ts): INDEX_ADDED, UNTRACKED, INTENT_TO_ADD; INDEX_RENAMED, INTENT_TO_RENAME; INDEX_DELETED, DELETED.
const ADDED = new Set([1, 7, 9]);
const RENAMED = new Set([3, 10]);
const DELETED = new Set([2, 6]);

/** The branch's changed files by their path now: the changes against the merge base, and the untracked files git lists apart. */
export function branchChanges(changes: readonly GitChange[], untracked: readonly string[]): Map<string, FileChange> {
  const out = new Map<string, FileChange>();
  for (const c of changes) {
    if (DELETED.has(c.status)) out.set(c.originalPath || c.path, { kind: "deleted" });
    else if (ADDED.has(c.status)) out.set(c.path, { kind: "added" });
    else if (RENAMED.has(c.status) && c.originalPath && c.originalPath !== c.path) out.set(c.path, { kind: "renamed", from: c.originalPath });
    else out.set(c.path, { kind: "modified", from: c.path });
  }
  for (const p of untracked) if (!out.has(p)) out.set(p, { kind: "added" });
  return out;
}

/**
 * The changed lines of a file (from 1, in its text now), or every line: a new file, too many changes to compare, a text that
 * could not be read, or findings numbered in another text than the one now.
 */
export type ChangedLines = { all: true; why: "added" | "too_many_changes" | "unread" | "not_ci_text" } | { all: false; lines: ReadonlySet<number> };

/**
 * The changed lines for a file's findings. The editor's own check numbers them in the text now (`ciText` undefined); CI
 * numbers them in the commit it scanned (`ciText`, read through git; null when git cannot give it). When that text is not
 * the text now, a CI line number says nothing about the lines now, so every line counts: a finding is shown, never hidden
 * as older by a line number of another text.
 */
export function changedLinesFor(base: string | null, now: string | null, ciText?: string | null): ChangedLines {
  if (now === null) return { all: true, why: "unread" };
  const lf = (s: string) => s.replace(/\r\n/g, "\n");
  if (ciText !== undefined && (ciText === null || lf(ciText) !== lf(now))) return { all: true, why: "not_ci_text" };
  return changedLines(base, now);
}

/** Above this many lines added or removed, a file counts as changed on every line (towards showing more, never less). */
export const MAX_EDITS = 1000;

/**
 * The lines of `now` that are not in `base` (`null`: the file is not at the merge base). Lines are compared without their
 * line ending, so a file checked out with CRLF is not all changed against the LF text git keeps. The common head and tail
 * are taken off first; the middle is compared with Myers' shortest edit script.
 */
export function changedLines(base: string | null, now: string, maxEdits = MAX_EDITS): ChangedLines {
  if (base === null) return { all: true, why: "added" };
  const a = base.split(/\r?\n/), b = now.split(/\r?\n/);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const kept = keptOfNew(a.slice(start, endA), b.slice(start, endB), maxEdits);
  if (!kept) return { all: true, why: "too_many_changes" };
  const lines = new Set<number>();
  for (let j = 0; j < endB - start; j++) if (!kept.has(j)) lines.add(start + j + 1);
  return { all: false, lines };
}

/** The indices of `b` that a shortest edit script from `a` keeps, or null past `max` edits (Myers 1986, with the trace kept per step). */
function keptOfNew(a: readonly string[], b: readonly string[], max: number): Set<number> | null {
  const n = a.length, m = b.length;
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!) ? v[off + k + 1]! : v[off + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) { found = d; break; }
    }
    trace.push(v.slice(off - d, off + d + 1));
  }
  if (found < 0) return null;
  const kept = new Set<number>();
  let x = n, y = m;
  for (let d = found; d > 0; d--) {
    const prev = trace[d - 1]!;
    const at = (k: number) => prev[k + d - 1]!;
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const px = down ? at(k + 1) : at(k - 1);
    const sx = down ? px : px + 1;
    while (x > sx) { x--; y--; kept.add(y); }
    x = px; y = px - (down ? k + 1 : k - 1);
  }
  while (x > 0 && y > 0) { x--; y--; kept.add(y); }
  return kept;
}

/** Whether a finding (lines `line` to `endLine`, from 1) touches a changed line. */
export function touchesChanged(f: { line: number; endLine: number | null }, c: ChangedLines): boolean {
  if (c.all) return true;
  const end = f.endLine !== null && f.endLine > f.line ? f.endLine : f.line;
  if (end - f.line > c.lines.size) { for (const l of c.lines) if (l >= f.line && l <= end) return true; return false; }
  for (let l = f.line; l <= end; l++) if (c.lines.has(l)) return true;
  return false;
}

/**
 * A branch or remote name the extension hands to git: letters, digits and `._/-`, not starting with `-` (an option) or
 * `.`, no `..` (a range), no `//`, no trailing `/` or `.lock`. The default branch comes from the server, so it is checked.
 */
export const isBranchName = (s: unknown): s is string =>
  typeof s === "string" && s.length <= 255 && /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/.test(s) && !s.includes("..") && !s.includes("//") && !s.endsWith("/") && !s.endsWith(".lock");
