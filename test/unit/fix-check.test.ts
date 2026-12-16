import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import type { ApiResult, FailureKind } from "../../src/core/api.ts";
import type { IdePreviewFinding, IdeScan } from "../../src/core/contract.ts";
import { FIX_CLOSES_NOTHING, describeFixCheck, fixCheckOf, notCheckedWhy, sameRule, type FixCheck } from "../../src/core/fix-check.ts";
import { noticeText } from "../../src/core/model.ts";

const f = { kind: "sast" as const, ruleId: "SAST-eval" };
const site = (line: number, over: Partial<IdePreviewFinding> = {}): IdePreviewFinding => ({ kind: "sast", ruleId: "SAST-eval", title: "eval", message: "", severity: "high", line, endLine: null, column: null, endColumn: null, cwe: null, fix: "", suppressed: false, finding: null, ...over });
const scan = (status: IdeScan["status"], scanned: boolean, findings: IdePreviewFinding[] = []): ApiResult<IdeScan> => ({ ok: true, data: { status, files: [{ path: "a.ts", scanned, cached: false, findings }], rulesets: {} } });
const ok = (findings: IdePreviewFinding[]) => scan("ok", true, findings);
const failed = (kind: FailureKind): ApiResult<IdeScan> => ({ ok: false, failure: { kind, message: "Valystrum cannot be reached." } });

describe("Check the fix", () => {
  it("gone when the file was checked and the rule does not fire", () => {
    assert.deepEqual(fixCheckOf(f, ok([]), "a.ts"), { kind: "gone" });
    assert.deepEqual(fixCheckOf(f, ok([site(3, { ruleId: "SAST-other" })]), "a.ts"), { kind: "gone" });
  });
  it("still there with its lines", () => {
    assert.deepEqual(fixCheckOf(f, ok([site(40), site(12)]), "a.ts"), { kind: "still", lines: [12, 40], silenced: false });
  });
  it("says silenced only when every match is silenced, else gives the lines that are not", () => {
    assert.deepEqual(fixCheckOf(f, ok([site(12, { suppressed: true })]), "a.ts"), { kind: "still", lines: [12], silenced: true });
    assert.deepEqual(fixCheckOf(f, ok([site(12, { suppressed: true }), site(40)]), "a.ts"), { kind: "still", lines: [40], silenced: false });
  });
  it("not checked, never gone, when busy, off, unread or failed", () => {
    for (const r of [scan("delayed", true), scan("unavailable", true), scan("ok", false), failed("offline")]) assert.equal(fixCheckOf(f, r, "a.ts").kind, "not_checked");
    assert.equal(fixCheckOf(f, ok([]), "b.ts").kind, "not_checked", "a file the answer does not name");
    assert.equal(fixCheckOf(f, { ok: true, notModified: true }, "a.ts").kind, "not_checked");
  });
  it("not checked, never gone, when a secret in the file may be hiding the code rule", () => {
    const secret = (line: number, over: Partial<IdePreviewFinding> = {}) => site(line, { kind: "secret", ruleId: "SECRET-aws_access_key", ...over });
    const hidden = { kind: "not_checked", why: "A secret on line 7 hides code findings there." };
    assert.deepEqual(fixCheckOf(f, ok([secret(40), secret(7)]), "a.ts"), hidden);
    assert.deepEqual(fixCheckOf({ kind: "iac", ruleId: "AVD-1" }, ok([secret(7)]), "a.ts"), hidden);
    assert.equal(fixCheckOf(f, ok([secret(7, { suppressed: true })]), "a.ts").kind, "gone", "a silenced secret hides nothing");
    assert.equal(fixCheckOf(f, ok([secret(7), site(12)]), "a.ts").kind, "still");
    assert.equal(fixCheckOf({ kind: "secret", ruleId: "secret.github_token" }, ok([secret(7)]), "a.ts").kind, "gone", "nothing hides a secret");
    const said = describeFixCheck(hidden as FixCheck, "R".repeat(200), `${"d".repeat(200)}.ts`);
    assert.ok(said.includes("hides code findings there."), "the reason is not cut off");
  });
  it("says an infrastructure file was checked alone when its rule no longer fires", () => {
    const c = fixCheckOf({ kind: "iac", ruleId: "AVD-1" }, ok([]), "a.ts");
    assert.deepEqual(c, { kind: "gone", oneFile: true });
    assert.equal(describeFixCheck(c, "AVD-1", "infra/main.tf"), `AVD-1 no longer fires in main.tf, checked as one file. CI checks it with the rest of its folder. ${FIX_CLOSES_NOTHING}`);
    const long = describeFixCheck(c, "R".repeat(200), `${"d".repeat(200)}.tf`);
    assert.ok(long.includes("CI checks it with the rest of its folder. "), "the sentence is not cut off");
    assert.ok(noticeText(long).endsWith(FIX_CLOSES_NOTHING));
  });
  it("says why a file was not checked", () => {
    assert.equal(notCheckedWhy(scan("delayed", true), "a.ts"), "Valystrum is busy: the check shares the scanner with saves. Try again in a moment.");
    assert.equal(notCheckedWhy(scan("unavailable", true), "a.ts"), "Valystrum's check is off or failed now.");
    assert.equal(notCheckedWhy(scan("ok", false), "a.ts"), "Valystrum could not read this file to the end.");
    assert.equal(notCheckedWhy(failed("offline"), "a.ts"), "Valystrum cannot be reached.");
    assert.equal(notCheckedWhy(ok([]), "a.ts"), null);
  });
  it("a register secret matches the check's secret of the same type", () => {
    assert.equal(sameRule({ kind: "secret", ruleId: "secret.aws_access_key" }, { kind: "secret", ruleId: "SECRET-aws_access_key" }), true);
    assert.equal(sameRule({ kind: "secret", ruleId: "SECRET-aws_access_key" }, { kind: "secret", ruleId: "SECRET-aws_access_key" }), true);
    assert.equal(sameRule({ kind: "secret", ruleId: "secret.aws_access_key" }, { kind: "secret", ruleId: "SECRET-github_token" }), false);
  });
  it("every sentence ends saying it closes nothing in Valystrum, also as a notice of a long path", () => {
    const long = `src/${"deep/".repeat(60)}a.ts`;
    const all: FixCheck[] = [{ kind: "gone" }, { kind: "still", lines: [12], silenced: false }, { kind: "still", lines: [1, 2, 3, 4, 5, 6, 7], silenced: true }, { kind: "not_checked", why: "x".repeat(400) }];
    for (const c of all) assert.ok(noticeText(describeFixCheck(c, "R".repeat(200), long)).endsWith(FIX_CLOSES_NOTHING), c.kind);
    assert.equal(describeFixCheck({ kind: "gone" }, "SAST-eval", "src/a.ts"), `SAST-eval no longer fires in a.ts as it is in the editor. ${FIX_CLOSES_NOTHING}`);
    assert.equal(describeFixCheck(all[1]!, "SAST-eval", "a.ts"), `SAST-eval still fires in a.ts on line 12. ${FIX_CLOSES_NOTHING}`);
    assert.equal(describeFixCheck(all[2]!, "SAST-eval", "a.ts"), `SAST-eval still matches in a.ts on lines 1, 2, 3, 4, 5 and 2 more, silenced by a comment. ${FIX_CLOSES_NOTHING}`);
    assert.equal(describeFixCheck({ kind: "not_checked", why: "Valystrum could not read this file to the end." }, "SAST-eval", "a.ts"), `Not checked, SAST-eval in a.ts: Valystrum could not read this file to the end. ${FIX_CLOSES_NOTHING}`);
  });
});
