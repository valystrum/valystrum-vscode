import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { branchChanges, changedLines, changedLinesFor, isBranchName, touchesChanged, type ChangedLines } from "../../src/core/changed-lines.ts";

const lines = (c: ChangedLines) => (c.all ? "all" : [...c.lines].sort((a, b) => a - b));

/** The length of the longest common subsequence: a shortest edit script keeps exactly that many lines of the new text. */
function lcs(a: string[], b: string[]): number {
  const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) dp[i]![j] = a[i - 1] === b[j - 1] ? dp[i - 1]![j - 1]! + 1 : Math.max(dp[i - 1]![j]!, dp[i]![j - 1]!);
  return dp[a.length]![b.length]!;
}

/** Whether the kept lines of `b` (all but `changed`) appear in `a` in order. */
function keptIsSubsequence(a: string[], b: string[], changed: ReadonlySet<number>): boolean {
  let i = 0;
  for (let j = 0; j < b.length; j++) {
    if (changed.has(j + 1)) continue;
    while (i < a.length && a[i] !== b[j]) i++;
    if (i === a.length) return false;
    i++;
  }
  return true;
}

describe("the lines a branch changed in a file", () => {
  it("marks every line of a new file", () => {
    assert.deepEqual(changedLines(null, "a\nb"), { all: true, why: "added" });
  });
  it("finds nothing in an unchanged file", () => {
    assert.deepEqual(lines(changedLines("a\nb\nc", "a\nb\nc")), []);
  });
  it("finds added and changed lines, numbered in the text now", () => {
    assert.deepEqual(lines(changedLines("a\nb\nc", "a\nx\nb\nc")), [2]);
    assert.deepEqual(lines(changedLines("a\nb\nc", "a\nB\nc")), [2]);
    assert.deepEqual(lines(changedLines("a\nb\nc", "a\nb\nc\nd\ne")), [4, 5]);
    assert.deepEqual(lines(changedLines("a\nb\nc", "z\na\nb\nc")), [1]);
  });
  it("marks no line for a deletion: the lines left are unchanged", () => {
    assert.deepEqual(lines(changedLines("a\nb\nc\nd", "a\nd")), []);
    assert.deepEqual(lines(changedLines("a\nb\nc", "")), [1], "an emptied file has one empty line now, which is new");
  });
  it("is not fooled by line endings: CRLF on disk against LF in git, or a mix", () => {
    assert.deepEqual(lines(changedLines("a\nb\nc\n", "a\r\nb\r\nc\r\n")), []);
    assert.deepEqual(lines(changedLines("a\r\nb\r\nc", "a\nb\r\nX\r\nc")), [3]);
  });
  it("compares a moved block as removed and added: only the lines in their new place count", () => {
    assert.deepEqual(lines(changedLines("1\n2\n3\n4\n5", "4\n5\n1\n2\n3")), [1, 2]);
  });
  it("past the limit of edits counts every line, towards showing more", () => {
    const base = Array.from({ length: 50 }, (_, i) => `a${i}`).join("\n");
    const now = Array.from({ length: 50 }, (_, i) => `b${i}`).join("\n");
    assert.deepEqual(changedLines(base, now, 10), { all: true, why: "too_many_changes" });
    assert.equal(changedLines(base, now).all, false);
  });
  it("keeps exactly a longest common subsequence of lines, on many random texts", () => {
    let seed = 7;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (let t = 0; t < 400; t++) {
      const a = Array.from({ length: rnd(14) }, () => "abcd"[rnd(4)]!);
      const b = Array.from({ length: rnd(14) }, () => "abcd"[rnd(4)]!);
      const c = changedLines(a.join("\n"), b.join("\n"));
      assert.equal(c.all, false);
      if (c.all) continue;
      // An empty text is one empty line to split(); count with that.
      const A = a.join("\n").split("\n"), B = b.join("\n").split("\n");
      assert.equal(B.length - c.lines.size, lcs(A, B), `${A.join("")} -> ${B.join("")}`);
      assert.ok(keptIsSubsequence(A, B, c.lines), `${A.join("")} -> ${B.join("")}`);
    }
  });
});

describe("the lines a CI finding is judged by", () => {
  const base = "a\nb\nc\nd";
  const now = "a\nb\nc\nd\ne";
  it("are the changed lines when CI scanned the text that is there now, line endings aside", () => {
    assert.deepEqual(changedLinesFor(base, now, "a\r\nb\r\nc\r\nd\r\ne"), { all: false, lines: new Set([5]) });
    assert.deepEqual(changedLinesFor(base, now), changedLines(base, now), "a check's findings are of the text now");
  });
  it("are every line when CI scanned another text, or git cannot give it: an older finding is never hidden by a line of another text", () => {
    // CI scanned "x" on line 2; the file now has two lines more above it, so CI's line 2 says nothing about the line now.
    const c = changedLinesFor(base, now, "a\nx\nb");
    assert.deepEqual(c, { all: true, why: "not_ci_text" });
    assert.equal(touchesChanged({ line: 2, endLine: null }, c), true);
    assert.deepEqual(changedLinesFor(base, now, null), { all: true, why: "not_ci_text" });
  });
  it("are every line when the file cannot be read", () => {
    assert.deepEqual(changedLinesFor(base, null, base), { all: true, why: "unread" });
  });
});

describe("a finding on changed lines", () => {
  const c: ChangedLines = { all: false, lines: new Set([5, 9]) };
  it("is one on or spanning a changed line", () => {
    assert.equal(touchesChanged({ line: 5, endLine: null }, c), true);
    assert.equal(touchesChanged({ line: 3, endLine: 6 }, c), true);
    assert.equal(touchesChanged({ line: 6, endLine: 8 }, c), false);
    assert.equal(touchesChanged({ line: 10, endLine: 4 }, c), false, "an end before the start is the start line");
    assert.equal(touchesChanged({ line: 1, endLine: 100_000 }, c), true, "a long span is checked by the changed lines");
    assert.equal(touchesChanged({ line: 10, endLine: 100_000 }, c), false);
  });
  it("is every finding of a new file", () => {
    assert.equal(touchesChanged({ line: 77, endLine: null }, { all: true, why: "added" }), true);
  });
});

describe("the files a branch changed", () => {
  it("reads the git extension's statuses: added, untracked, renamed, deleted, modified", () => {
    const m = branchChanges([
      { status: 1, path: "src/new.ts", originalPath: "src/new.ts" },
      { status: 3, path: "src/after.ts", originalPath: "src/before.ts" },
      { status: 6, path: "src/gone.ts", originalPath: "src/gone.ts" },
      { status: 2, path: "src/staged-gone.ts", originalPath: "src/staged-gone.ts" },
      { status: 5, path: "src/edit.ts", originalPath: "src/edit.ts" },
      { status: 9, path: "src/intent.ts", originalPath: "src/intent.ts" },
      { status: 10, path: "src/same.ts", originalPath: "src/same.ts" },
    ], ["src/untracked.ts", "src/edit.ts"]);
    assert.deepEqual(Object.fromEntries(m), {
      "src/new.ts": { kind: "added" },
      "src/after.ts": { kind: "renamed", from: "src/before.ts" },
      "src/gone.ts": { kind: "deleted" },
      "src/staged-gone.ts": { kind: "deleted" },
      "src/edit.ts": { kind: "modified", from: "src/edit.ts" },
      "src/intent.ts": { kind: "added" },
      "src/same.ts": { kind: "modified", from: "src/same.ts" },
      "src/untracked.ts": { kind: "added" },
    });
  });
});

describe("a branch name handed to git", () => {
  it("is a plain name, never an option, a range or a path trick", () => {
    for (const ok of ["main", "master", "release/1.2", "feature_x", "v1.0"]) assert.equal(isBranchName(ok), true, ok);
    for (const bad of ["-x", "--upload-pack=evil", "main..dev", ".hidden", "a//b", "a/", "x.lock", "has space", "a~1", "a^", "", 5, null, "a".repeat(256)]) assert.equal(isBranchName(bad), false, String(bad));
  });
});
