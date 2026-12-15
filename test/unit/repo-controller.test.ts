import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import type { ApiResult, Failure } from "../../src/core/api.ts";
import type { IdeFindings } from "../../src/core/contract.ts";
import { toSnapshot, type Snapshot } from "../../src/core/cache.ts";
import { RepoController, type RepoControllerDeps } from "../../src/core/repo-controller.ts";
import { until } from "./helpers.ts";

const BASE = "https://app.example.test";
const row = { id: "f1", number: 1, status: "open", reason: "", reviewAt: null, deadline: null, overdue: false, url: "u" };
const site = (file: string, line: number, severity = "high", rule = "r1") => ({ kind: "sast" as const, ruleId: rule, title: "T", message: "M", severity, file, line, endLine: null, column: null, endColumn: null, cwe: null, fix: "", suppressed: false, finding: row });
const data = (findings = [site("a.ts", 3), site("b.ts", 9, "low")]): IdeFindings => ({
  repository: { id: "r", provider: "github", fullName: "acme/web", defaultBranch: "main" },
  scan: { id: "s", branch: "main", commitSha: "abc1234567abc1234567abc1234567abc1234567", scannedAt: "2026-12-10T00:00:00Z", passed: false, url: "u" },
  otherBranch: false, asset: null, controls: [], findings, secrets: [], packages: [], more: { findings: 0, secrets: 0, packages: 0 },
});
const okR = (d: IdeFindings, etag = '"e1"'): ApiResult<IdeFindings> => ({ ok: true, data: d, etag });
const fail = (kind: Failure["kind"], more: Partial<Failure> = {}): ApiResult<IdeFindings> => ({ ok: false, failure: { kind, message: kind, ...more } });

function rig(answer: (name: string, branch: string | null, etag: string | undefined, n: number) => ApiResult<IdeFindings>, snap: Snapshot | null = null, over: Partial<RepoControllerDeps> = {}) {
  const asked: Array<{ name: string; etag?: string }> = [];
  const saved: Snapshot[] = [];
  let changes = 0;
  const c = new RepoController({
    baseUrl: BASE,
    session: () => "s1",
    findings: async (ref, b, e) => { const n = "remote" in ref ? ref.remote : ref.repo; asked.push({ name: n, etag: e }); return answer(n, b, e, asked.length); },
    store: { load: () => snap, save: (s) => saved.push(s) },
    onChange: () => { changes++; },
    backoff: () => 10,
    ...over,
  });
  return { c, asked, saved, get changes() { return changes; } };
}

describe("finding the repository", () => {
  it("asks Valystrum by the folder's remote and takes the repository's name from the answer", async () => {
    const r = rig(() => okR(data()));
    await r.c.setSource({ remote: "https://github.com/acme/web.git", branch: "main" });
    assert.deepEqual(r.asked.map((a) => a.name), ["https://github.com/acme/web.git"]);
    assert.equal(r.c.name, "acme/web");
    assert.equal(r.c.state.kind, "ready");
    assert.deepEqual(r.c.target, { repo: "acme/web", branch: "main" });
  });
  it("says so when Valystrum knows no repository for the remote", async () => {
    const r = rig(() => fail("unknown_repository"));
    await r.c.setSource({ remote: "https://github.com/acme/web.git", branch: null });
    assert.deepEqual(r.c.state, { kind: "unknown_repository" });
    assert.equal(r.c.target, null);
    assert.deepEqual(r.c.all(), []);
    assert.equal(r.asked.length, 1, "one name, one question");
  });
  it("says so when the remote carries credentials, and asks nothing", async () => {
    const r = rig(() => okR(data()));
    await r.c.setSource(null, "credentials");
    assert.deepEqual(r.c.state, { kind: "remote_credentials" });
    assert.equal(r.asked.length, 0);
  });
  it("drops what a saved file showed once the repository is no longer known", async () => {
    let known = true;
    const r = rig(() => (known ? okR(data()) : fail("unknown_repository")));
    await r.c.setSource({ remote: "https://git.test/acme/web", branch: "main" });
    await r.c.applyPreview([{ path: "a.ts", cached: false, findings: [{ kind: "sast", ruleId: "r1", title: "T", message: "", severity: "high", line: 7, endLine: null, column: null, endColumn: null, cwe: null, fix: "", suppressed: false, finding: null }] }]);
    assert.equal(r.c.all().length, 2);
    known = false;
    await r.c.refresh();
    assert.deepEqual(r.c.all(), []);
  });
  it("says so when there is no remote", async () => {
    const r = rig(() => okR(data()));
    await r.c.setSource(null);
    assert.equal(r.c.state.kind, "no_remote");
    assert.equal(r.asked.length, 0);
  });
  it("sends the ETag once the repository is known", async () => {
    const r = rig((_n, _b, e) => (e ? ({ ok: true, notModified: true } as const) : okR(data())));
    await r.c.setSource({ remote: "https://git.test/a/b", branch: "main" });
    await r.c.refresh();
    assert.equal(r.asked[1]!.etag, '"e1"');
    assert.equal(r.c.state.kind, "ready");
    assert.equal(r.c.all().length, 2, "a 304 keeps what is shown");
  });
  it("does nothing again for the same source", async () => {
    const r = rig(() => okR(data()));
    await r.c.setSource({ remote: "https://git.test/a/b", branch: "main" });
    await r.c.setSource({ remote: "https://git.test/a/b", branch: "main" });
    assert.equal(r.asked.length, 1);
    await r.c.setSource({ remote: "https://git.test/a/b", branch: "dev" });
    assert.equal(r.asked.length, 2);
  });
});

describe("what it shows", () => {
  it("lists findings worst first, by file and line, and filters by the lowest severity and by what is quiet", async () => {
    const r = rig(() => okR(data([site("z.ts", 1, "low"), site("a.ts", 9, "critical"), site("a.ts", 2, "high"), { ...site("q.ts", 1, "high"), finding: { ...row, status: "accepted_risk" } }])));
    await r.c.setSource({ remote: "https://git.test/a/b", branch: null });
    assert.deepEqual(r.c.all().map((f) => `${f.file}:${f.line}`), ["a.ts:9", "a.ts:2", "z.ts:1"]);
    assert.deepEqual(r.c.all("high").map((f) => f.file), ["a.ts", "a.ts"]);
    assert.equal(r.c.all("low", true).length, 4, "quiet ones are there when asked for");
    assert.deepEqual(r.c.files("high"), ["a.ts"]);
  });
  it("replaces a file's findings with its preview, and keeps the others", async () => {
    const r = rig(() => okR(data()), null, { earlierText: async () => "a\nb\ndanger(x);\n" });
    await r.c.setSource({ remote: "https://git.test/a/b", branch: null });
    await r.c.applyPreview([{ path: "a.ts", cached: false, content: "1\n2\n3\n4\n5\n6\ndanger(x);\n", findings: [{ kind: "sast", ruleId: "r1", title: "T", message: "", severity: "high", line: 7, endLine: null, column: null, endColumn: null, cwe: null, fix: "", suppressed: false, finding: null }] }]);
    assert.equal(r.c.forFile("a.ts")[0]!.line, 7);
    assert.equal(r.c.forFile("a.ts")[0]!.register?.id, "f1", "the platform's context follows the finding");
    assert.equal(r.c.forFile("b.ts", "low").length, 1);
    await r.c.applyPreview([{ path: "a.ts", cached: false, findings: [] }]);
    assert.deepEqual(r.c.forFile("a.ts"), [], "a clean preview clears the file (CI closes the finding)");
  });
  it("marks a file the engine could not read as not checked, until it is checked", async () => {
    const r = rig(() => okR(data()));
    await r.c.setSource({ remote: "https://git.test/a/b", branch: null });
    r.c.markUnread(["a.ts"]);
    assert.equal(r.c.isUnread("a.ts"), true);
    await r.c.applyPreview([{ path: "a.ts", cached: false, findings: [] }]);
    assert.equal(r.c.isUnread("a.ts"), false);
  });
  it("moves findings with the edits to the file", async () => {
    const r = rig(() => okR(data()));
    await r.c.setSource({ remote: "https://git.test/a/b", branch: null });
    r.c.applyEdit("a.ts", { startLine: 1, startChar: 0, endLine: 1, endChar: 0, text: "x\ny\n" });
    assert.equal(r.c.forFile("a.ts")[0]!.line, 5);
    assert.equal(r.c.forFile("b.ts")[0]!.line, 9, "another file is not touched");
  });
});

describe("offline, refused, delayed", () => {
  it("keeps the last findings when Valystrum cannot be reached, says since when, and tries again with a backoff", async () => {
    let n = 0;
    const r = rig(() => (++n === 1 ? okR(data()) : n < 4 ? fail("offline") : okR(data([site("a.ts", 3)]))), null, { now: () => 5_000 });
    await r.c.setSource({ remote: "https://git.test/a/b", branch: null });
    await r.c.refresh();
    assert.equal(r.c.state.kind, "offline");
    assert.equal((r.c.state as { since: number }).since, 5_000);
    assert.equal(r.c.all().length, 2, "the findings stay");
    await until(() => r.c.state.kind === "ready");
    assert.equal(r.c.all().length, 1);
    assert.equal(r.asked.length, 4);
  });
  it("starts from the stored snapshot (without code) when the first read fails, and says since when it was read", async () => {
    const snap = toSnapshot({ baseUrl: BASE, session: "s1", remote: "https://git.test/acme/web", repo: "acme/web", branch: null, data: data(), now: 1_234 });
    const r = rig(() => fail("offline"), snap, { maxAttempts: 0 });
    await r.c.setSource({ remote: "https://git.test/acme/web", branch: null });
    assert.equal(r.c.state.kind, "offline");
    assert.equal((r.c.state as { since: number }).since, 1_234);
    assert.equal(r.c.all().length, 2);
    assert.equal(r.c.all()[0]!.message, "", "the stored copy holds no message");
    assert.equal(r.asked[0]!.etag, undefined, "a 304 must never confirm a snapshot without messages");
  });
  it("ignores a snapshot of another server, another sign-in, or another repository or branch", async () => {
    for (const snap of [
      toSnapshot({ baseUrl: "https://other.test", session: "s1", remote: "https://git.test/acme/web", repo: "acme/web", branch: null, data: data(), now: 1 }),
      toSnapshot({ baseUrl: BASE, session: "s0", remote: "https://git.test/acme/web", repo: "acme/web", branch: null, data: data(), now: 1 }),
      toSnapshot({ baseUrl: BASE, session: "s1", remote: "https://git.test/acme/other", repo: "acme/other", branch: null, data: data(), now: 1 }),
      toSnapshot({ baseUrl: BASE, session: "s1", remote: "https://git.test/acme/web", repo: "acme/web", branch: "dev", data: data(), now: 1 }),
    ]) {
      const r = rig(() => fail("offline"), snap, { maxAttempts: 0 });
      await r.c.setSource({ remote: "https://git.test/acme/web", branch: null });
      assert.equal(r.c.all().length, 0);
    }
  });
  it("stops retrying after its attempts: no retry storm", async () => {
    const r = rig(() => fail("unavailable"), null, { maxAttempts: 2 });
    await r.c.setSource({ remote: "https://git.test/a/b", branch: null });
    await new Promise((x) => setTimeout(x, 150));
    assert.equal(r.asked.length, 3);
    r.c.dispose();
  });
  it("a refusal is blocked, with the server's sentence, and is not retried", async () => {
    const r = rig(() => fail("refused", { message: "The editor extension is switched off for Acme." }));
    await r.c.setSource({ remote: "https://git.test/a/b", branch: null });
    assert.equal(r.c.state.kind, "blocked");
    assert.equal((r.c.state as { failure: Failure }).failure.message, "The editor extension is switched off for Acme.");
    await new Promise((x) => setTimeout(x, 50));
    assert.equal(r.asked.length, 1);
  });
  it("shows the next account or organisation nothing of the last one's snapshot, refused or offline", async () => {
    const snap = toSnapshot({ baseUrl: BASE, session: "orgA", remote: "https://git.test/acme/web", repo: "acme/web", branch: null, data: data(), now: 1 });
    for (const answer of [fail("offline"), fail("refused")]) {
      const r = rig(() => answer, snap, { maxAttempts: 0, session: () => "orgB" });
      await r.c.setSource({ remote: "https://git.test/acme/web", branch: null });
      assert.deepEqual(r.c.all(), []);
      assert.equal(r.c.name, null);
    }
    const old = rig(() => fail("offline"), snap, { maxAttempts: 0, session: () => "" });
    await old.c.setSource({ remote: "https://git.test/acme/web", branch: null });
    assert.deepEqual(old.c.all(), [], "a sign-in without an id (0.1.1) shows no snapshot");
  });
  it("keeps no snapshot without a sign-in id to tie it to", async () => {
    const r = rig(() => okR(data()), null, { session: () => null });
    await r.c.setSource({ remote: "https://git.test/a/b", branch: "main" });
    assert.equal(r.saved.length, 0);
  });
  it("saves a snapshot of every full read", async () => {
    const r = rig(() => okR(data()));
    await r.c.setSource({ remote: "https://git.test/a/b", branch: "main" });
    assert.equal(r.saved.length, 1);
    assert.equal(r.saved[0]!.repo, "acme/web", "the name Valystrum gave");
    assert.equal(r.saved[0]!.remote, "https://git.test/a/b");
    assert.equal(r.saved[0]!.session, "s1", "tied to the sign-in it was read under");
    assert.ok(!JSON.stringify(r.saved[0]).includes('"message":"M"'));
  });
  it("forgets everything on reset (signed out)", async () => {
    const r = rig(() => okR(data()));
    await r.c.setSource({ remote: "https://git.test/a/b", branch: "main" });
    r.c.reset();
    assert.deepEqual(r.c.all(), []);
    assert.equal(r.c.name, null);
  });
});

describe("a path from the server that is not inside the repository", () => {
  const bad = ["../other/package.json", "/etc/passwd", "C:/Users/x/a.ts", "a/../../b.ts", "~/.npmrc", "a\\..\\b.ts"];
  const secret = (file: string) => ({ type: "aws", severity: "critical", file, line: 1, fixture: false, finding: null });
  it("leaves the finding or secret out, counts it, and keeps it out of the offline copy", async () => {
    const r = rig(() => okR({ ...data([site("a.ts", 3), ...bad.map((b) => site(b, 1))]), secrets: [secret("s.ts"), secret("../x/.env")] }));
    await r.c.setSource({ remote: "https://git.test/a/b", branch: "main" });
    assert.deepEqual(r.c.all("low", true).map((f) => f.file).sort(), ["a.ts", "s.ts"]);
    assert.deepEqual(r.c.files(), ["a.ts", "s.ts"]);
    assert.equal(r.c.leftOut, bad.length + 1);
    const kept = r.saved.at(-1)!.data;
    assert.deepEqual([...kept.findings.map((f) => f.file), ...kept.secrets.map((s) => s.file)], ["a.ts", "s.ts"]);
  });
  it("leaves out a scan result for such a path, without a preview or a mark, and counts its findings", async () => {
    const r = rig(() => okR(data([])));
    await r.c.setSource({ remote: "https://git.test/a/b", branch: "main" });
    const p = { kind: "sast" as const, ruleId: "r1", title: "T", message: "", severity: "high", line: 2, endLine: null, column: null, endColumn: null, cwe: null, fix: "", suppressed: false, finding: null };
    await r.c.applyPreview([{ path: "../other/a.ts", cached: false, findings: [p, p] }, { path: "a.ts", cached: false, findings: [p] }]);
    await r.c.applyPreview([{ path: "../other/a.ts", cached: false, findings: [p, p] }]);
    assert.deepEqual(r.c.files(), ["a.ts"]);
    assert.equal(r.c.leftOut, 2, "the same file answered twice is counted once");
  });
  it("marks no file outside the repository as not checked", async () => {
    const r = rig(() => okR(data([])));
    await r.c.setSource({ remote: "https://git.test/a/b", branch: "main" });
    r.c.markUnread([...bad, "../../other/package.json", "a.ts"]);
    assert.deepEqual(r.c.unreadPaths(), ["a.ts"]);
    assert.equal(r.c.isUnread("../../other/package.json"), false);
  });
  it("counts nothing once another repository is open", async () => {
    let n = 0;
    const r = rig(() => okR(n++ === 0 ? data([site("../x.ts", 1)]) : data()));
    await r.c.setSource({ remote: "https://git.test/a/b", branch: "main" });
    assert.equal(r.c.leftOut, 1);
    await r.c.setSource({ remote: "https://git.test/a/c", branch: "main" });
    assert.equal(r.c.leftOut, 0);
  });
});

describe("matching a saved file's findings to CI's by the line's text", () => {
  const pf = (line: number) => ({ kind: "sast" as const, ruleId: "r1", title: "T", message: "", severity: "high", line, endLine: null, column: null, endColumn: null, cwe: null, fix: "", suppressed: false, finding: null });
  const accepted = { ...site("a.ts", 3), finding: { ...row, status: "accepted_risk" } };
  it("reads the file at the commit CI scanned, at CI's own line also after the editor moved the finding", async () => {
    const asked: string[] = [];
    const r = rig(() => okR(data([accepted])), null, { earlierText: async (commit, path) => { asked.push(`${commit}:${path}`); return "a\nb\ndanger(x);"; } });
    await r.c.setSource({ remote: "https://git.test/a/b", branch: "main" });
    r.c.applyEdit("a.ts", { startLine: 1, startChar: 0, endLine: 1, endChar: 0, text: "x\n" });
    await r.c.applyPreview([{ path: "a.ts", cached: false, content: "x\na\nb\ndanger(x);", findings: [pf(4)] }]);
    assert.deepEqual(asked, ["abc1234567abc1234567abc1234567abc1234567:a.ts"]);
    assert.equal(r.c.all().length, 0, "the moved line keeps its accepted risk");
    await r.c.applyPreview([{ path: "a.ts", cached: false, content: "x\na\nb\ndanger(y);", findings: [pf(4)] }]);
    assert.equal(r.c.all().length, 1, "the changed line comes back as new");
  });
  it("without CI's commit on this machine, shows every finding as new, whatever the saved line says", async () => {
    for (const earlierText of [async () => null, undefined]) {
      const r = rig(() => okR(data([accepted])), null, { earlierText });
      await r.c.setSource({ remote: "https://git.test/a/b", branch: "main" });
      r.c.applyEdit("a.ts", { startLine: 1, startChar: 0, endLine: 1, endChar: 0, text: "x\n" });
      await r.c.applyPreview([{ path: "a.ts", cached: false, content: "x\na\nb\ndanger(x);", findings: [pf(4)] }]);
      assert.equal(r.c.all().length, 1, "the editor's copy of the line is not what CI scanned: new");
      assert.equal(r.c.all()[0]!.register, null);
    }
  });
  it("after a fresh read, another statement saved on the accepted line is new", async () => {
    const r = rig(() => okR(data([accepted])), null, { earlierText: async () => "a\nb\ndanger(x);" });
    await r.c.setSource({ remote: "https://git.test/a/b", branch: "main" });
    await r.c.refresh();
    await r.c.applyPreview([{ path: "a.ts", cached: false, content: "a\nb\ndanger(other);", findings: [pf(3)] }]);
    assert.equal(r.c.all().length, 1);
    assert.equal(r.c.all()[0]!.register, null);
  });
  it("an edited line saved, read again and saved again is never accepted again", async () => {
    for (const earlierText of [async () => "a\nb\ndanger(x);", async () => null]) {
      const r = rig(() => okR(data([accepted])), null, { earlierText });
      await r.c.setSource({ remote: "https://git.test/a/b", branch: "main" });
      r.c.applyEdit("a.ts", { startLine: 3, startChar: 7, endLine: 3, endChar: 8, text: "y" });
      await r.c.applyPreview([{ path: "a.ts", cached: false, content: "a\nb\ndanger(y);", findings: [pf(3)] }]);
      assert.equal(r.c.all().length, 1, "edited and saved: new");
      await r.c.refresh();
      await r.c.applyPreview([{ path: "a.ts", cached: false, content: "a\nb\ndanger(y);", findings: [pf(3)] }]);
      assert.equal(r.c.all().length, 1, "read again (the editor's line now unedited) and saved again: still new");
    }
  });
  it("after a restart from the offline copy, or a checkout while the editor was closed, goes by CI's commit alone", async () => {
    const snap = toSnapshot({ baseUrl: BASE, session: "s1", remote: "https://git.test/a/b", repo: "acme/web", branch: "main", data: data([accepted]), now: 1 });
    // A checkout put another statement on line 3 before the editor opened: the offline copy still marks line 3.
    const gone = rig(() => fail("offline"), snap, { maxAttempts: 0, earlierText: async () => null });
    await gone.c.setSource({ remote: "https://git.test/a/b", branch: "main" });
    await gone.c.applyPreview([{ path: "a.ts", cached: false, content: "a\nb\ndanger(x);", findings: [pf(3)] }]);
    assert.equal(gone.c.all().length, 1, "without CI's commit: new, also when the line looks the same");
    const here = rig(() => fail("offline"), snap, { maxAttempts: 0, earlierText: async () => "a\nb\ndanger(x);" });
    await here.c.setSource({ remote: "https://git.test/a/b", branch: "main" });
    await here.c.applyPreview([{ path: "a.ts", cached: false, content: "a\nb\nother();\ndanger(x);", findings: [pf(3), pf(4)] }]);
    assert.deepEqual(here.c.all().map((f) => f.line), [3], "the statement CI scanned keeps its status; the other one is new");
  });
  it("asks git nothing for a commit from the server that is not a full commit id", async () => {
    for (const sha of ["--output=x", "HEAD~1", "refs/heads/main", "abc1234"]) {
      const asked: string[] = [];
      const r = rig(() => okR({ ...data([accepted]), scan: { ...data().scan!, commitSha: sha } }), null, { earlierText: async (commit) => { asked.push(commit); return "a\nb\ndanger(x);"; } });
      await r.c.setSource({ remote: "https://git.test/a/b", branch: "main" });
      await r.c.applyPreview([{ path: "a.ts", cached: false, content: "a\nb\ndanger(x);", findings: [pf(3)] }]);
      assert.deepEqual(asked, [], sha);
      assert.equal(r.c.all().length, 1, "without CI's text the finding is shown as new");
    }
  });
  it("applies previews in the order they came, and drops one that waited past a change of repository", async () => {
    let release!: () => void;
    const slow = new Promise<void>((res) => { release = res; });
    let n = 0;
    const r = rig(() => okR(data([accepted])), null, { earlierText: async () => { if (n++ === 0) await slow; return "a\nb\ndanger(x);"; } });
    await r.c.setSource({ remote: "https://git.test/a/b", branch: "main" });
    const first = r.c.applyPreview([{ path: "a.ts", cached: false, content: "a\nb\ndanger(x);", findings: [pf(3), pf(3)] }]);
    const second = r.c.applyPreview([{ path: "a.ts", cached: false, content: "a\nb\ndanger(x);", findings: [] }]);
    release();
    await Promise.all([first, second]);
    assert.equal(r.c.all("low", true).length, 0, "the newer, clean answer is the one shown");
    let hold!: () => void;
    const r2 = rig(() => okR(data([accepted])), null, { earlierText: () => new Promise((res) => { hold = () => res("a\nb\ndanger(x);"); }) });
    await r2.c.setSource({ remote: "https://git.test/a/b", branch: "main" });
    const late = r2.c.applyPreview([{ path: "a.ts", cached: false, content: "a\nb\nnew();", findings: [pf(3)] }]);
    await until(() => hold !== undefined);
    await r2.c.setSource({ remote: "https://git.test/a/c", branch: "main" });
    hold();
    await late;
    assert.equal(r2.c.all().length, 0, "the answer for the old repository is not shown for the new one");
  });
});
