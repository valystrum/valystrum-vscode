import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import type { ApiResult } from "../../src/core/api.ts";
import type { IdePackages } from "../../src/core/contract.ts";
import { PackageChecker, describeAdvisory, isMalicious, licenceNote, packageHeadline, packageShown, worstSeverity } from "../../src/core/package-checker.ts";
import { readPackages } from "../../src/core/packages.ts";

const adv = (over = {}) => ({ id: "CVE-2021-23337", severity: "high", fixedVersion: "4.17.21", summary: "x", kev: false, epss: 0.123, ...over });
const answer = (vulnerable: IdePackages["vulnerable"], unanswered: string[] = []): ApiResult<IdePackages> => ({ ok: true, data: { vulnerable, unanswered } });

function rig(handler: (body: { packages: Array<{ ecosystem: string; name: string; version: string }> }, n: number) => ApiResult<IdePackages>) {
  const calls: Array<{ packages: Array<{ ecosystem: string; name: string; version: string }> }> = [];
  const checker = new PackageChecker({ packages: async (b) => { calls.push(b); return handler(b, calls.length); } });
  return { checker, calls };
}

const lock = (n: number) => readPackages("requirements.txt", Array.from({ length: n }, (_, i) => `pkg${i}==1.0.${i}`).join("\n"));

describe("package checks", () => {
  it("sends names and versions only, and reports the vulnerable ones on their line", async () => {
    const refs = readPackages("package.json", '{\n"dependencies": {\n"lodash": "4.17.20",\n"ok": "1.0.0"\n}\n}');
    const r = rig(() => answer([{ ecosystem: "npm", name: "lodash", version: "4.17.20", advisories: [adv()] }]));
    const out = await r.checker.check(refs);
    assert.deepEqual(r.calls[0]!.packages.map((p) => Object.keys(p).sort()), [["ecosystem", "name", "version"], ["ecosystem", "name", "version"]]);
    assert.deepEqual(out.findings.map((f) => [f.ref.name, f.ref.line, f.advisories[0]!.fixedVersion]), [["lodash", 2, "4.17.21"]]);
  });
  it("remembers answers, clean ones too: an unchanged file costs no request", async () => {
    const refs = lock(3);
    const r = rig(() => answer([]));
    await r.checker.check(refs);
    await r.checker.check(refs);
    assert.equal(r.calls.length, 1);
    await r.checker.check([...refs, ...readPackages("requirements.txt", "new==1.0")]);
    assert.equal(r.calls.length, 2);
    assert.equal(r.calls[1]!.packages.length, 1, "only the package it did not know");
  });
  it("sends at most 500 to a request and 2000 to a file, and says how many it left out", async () => {
    const r = rig(() => answer([]));
    const out = await r.checker.check(lock(2600));
    assert.deepEqual(r.calls.map((c) => c.packages.length), [500, 500, 500, 500]);
    assert.equal(out.skipped, 600);
  });
  it("stops at a rate limit, keeps what it was answered, and says when to ask again", async () => {
    const r = rig((_b, n) => (n === 1 ? answer([{ ecosystem: "PyPI", name: "pkg0", version: "1.0.0", advisories: [adv()] }]) : { ok: false, failure: { kind: "rate_limited", message: "Too many", retryAfterSec: 30 } }));
    const out = await r.checker.check(lock(1200));
    assert.equal(r.calls.length, 2);
    assert.equal(out.findings.length, 1);
    assert.deepEqual(out.incomplete, { reason: "rate_limited", retryAfterSec: 30, message: "Too many" });
  });
  it("is not clean for an ecosystem Valystrum could not answer", async () => {
    const r = rig(() => answer([], ["Go"]));
    const out = await r.checker.check(readPackages("go.mod", "require github.com/a/b v1.0.0\n"));
    assert.deepEqual(out.unanswered, ["Go"]);
    assert.equal(out.findings.length, 0);
  });
  it("reports offline and refusal as incomplete, never as clean", async () => {
    assert.equal((await rig(() => ({ ok: false, failure: { kind: "offline", message: "down" } })).checker.check(lock(1))).incomplete?.reason, "offline");
    assert.equal((await rig(() => ({ ok: false, failure: { kind: "refused", message: "no" } })).checker.check(lock(1))).incomplete?.reason, "refused");
  });
  it("underlines every occurrence of a package that appears more than once, with one request for it", async () => {
    const refs = readPackages("requirements.txt", "a==1.0\nb==2.0\na==1.0\n");
    const r = rig(() => answer([{ ecosystem: "PyPI", name: "a", version: "1.0", advisories: [adv()] }]));
    const out = await r.checker.check(refs);
    assert.equal(out.findings.length, 2);
    assert.equal(r.calls[0]!.packages.length, 2);
  });
});

describe("how a package finding reads", () => {
  it("shows the fix, KEV, EPSS, and says plainly what is not known", () => {
    assert.equal(describeAdvisory(adv()), "CVE-2021-23337 (high), fixed in 4.17.21, not on the known exploited list, EPSS 12.3%");
    assert.equal(describeAdvisory(adv({ kev: true, fixedVersion: "" })), "CVE-2021-23337 (high), no fixed version known, KNOWN EXPLOITED (KEV), EPSS 12.3%");
    assert.equal(describeAdvisory(adv({ kev: null, epss: null })), "CVE-2021-23337 (high), fixed in 4.17.21, known exploited: not known here, EPSS: not known here");
  });
  it("takes the worst severity", () => {
    assert.equal(worstSeverity([adv({ severity: "low" }), adv({ severity: "CRITICAL" })]), "critical");
    assert.equal(worstSeverity([adv({ severity: "weird" })]), "low");
  });
  it("shows the licence verdict only when the policy rates it medium or worse", () => {
    const known = [{ name: "Lodash", version: "4.17.20", ecosystem: "npm", licence: { id: "GPL-3.0", risk: "high" } }, { name: "ok", version: "1.0.0", ecosystem: "npm", licence: { id: "MIT", risk: "low" } }];
    const ref = (name: string, version: string) => ({ ecosystem: "npm", name, version, line: 0, start: 0, end: 1 });
    assert.equal(licenceNote(known, ref("lodash", "4.17.20")), "Licence GPL-3.0: high risk under your organisation's licence policy");
    assert.equal(licenceNote(known, ref("ok", "1.0.0")), null);
    assert.equal(licenceNote(known, ref("lodash", "9.9.9")), null);
  });
});

describe("malicious and known exploited packages", () => {
  const mal = (id: string) => adv({ id });
  it("packageShown hides a vulnerable package on an unchanged line with changed lines only, never a malicious one", () => {
    assert.equal(packageShown([mal("GHSA-1")], true, false), false);
    assert.equal(packageShown([mal("MAL-2026-1")], true, false), true);
    assert.equal(packageShown([mal("GHSA-1"), mal("MAL-2026-1")], true, false), true);
    assert.equal(packageShown([mal("GHSA-1")], true, true), true);
    assert.equal(packageShown([mal("GHSA-1")], false, false), true);
  });
  it("packageHeadline says malicious, known exploited (CISA KEV), or vulnerable", () => {
    assert.equal(isMalicious(mal("MAL-2026-1")), true);
    assert.equal(isMalicious(mal("CVE-2026-1")), false);
    assert.equal(packageHeadline("lodash", "4.17.20", [adv({ kev: true }), mal("MAL-2026-1")]), "lodash 4.17.20 is malicious: remove it");
    assert.equal(packageHeadline("lodash", "4.17.20", [adv(), adv({ kev: true })]), "lodash 4.17.20 is vulnerable and known exploited (CISA KEV)");
    assert.equal(packageHeadline("lodash", "4.17.20", [adv({ kev: null })]), "lodash 4.17.20 is vulnerable");
  });
});
