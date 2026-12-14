import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { bomOf, describeBomPackage } from "../../src/core/bom.ts";
import type { IdeFindings } from "../../src/core/contract.ts";

const pkg = (name: string, ecosystem: string, severities: string[], over: { kev?: boolean; risk?: string; id?: string; fixed?: string } = {}) => ({
  name, version: "1.0.0", ecosystem,
  licence: { id: over.id ?? "MIT", risk: over.risk ?? "low" },
  advisories: severities.map((severity, i) => ({ cve: `CVE-2026-${i}`, severity, fixedVersion: over.fixed ?? "1.0.1", kev: over.kev ?? false, epss: null })),
});
const data = (packages: IdeFindings["packages"], more = 0): IdeFindings => ({
  repository: { id: "r", provider: "github", fullName: "acme/web", defaultBranch: "main" },
  scan: null, otherBranch: false, asset: null, controls: [], findings: [], secrets: [], packages, more: { findings: 0, secrets: 0, packages: more },
});

describe("the bill of materials view's model", () => {
  it("groups the packages by ecosystem, worst first, and counts what matters", () => {
    const b = bomOf(data([
      pkg("lodash", "npm", ["medium"]), pkg("express", "npm", ["critical", "low"], { kev: true }), pkg("django", "pypi", ["high"], { risk: "High", id: "GPL-3.0" }),
    ], 4));
    assert.equal(b.repository, "acme/web");
    assert.deepEqual(b.ecosystems.map((e) => e.ecosystem), ["npm", "pypi"]);
    assert.deepEqual(b.ecosystems[0]!.packages.map((p) => p.name), ["express", "lodash"]);
    assert.equal(b.total, 3);
    assert.equal(b.more, 4);
    assert.equal(b.exploited, 1);
    assert.equal(b.licenceConcerns, 1);
  });

  it("reads a severity word it does not know as low rather than dropping the package", () => {
    const b = bomOf(data([pkg("x", "npm", ["WEIRD"])]));
    assert.equal(b.ecosystems[0]!.packages[0]!.worst, "low");
  });

  it("is empty for a repository with no vulnerable package, and says nothing is wrong with it", () => {
    const b = bomOf(data([]));
    assert.deepEqual(b.ecosystems, []);
    assert.equal(b.total, 0);
  });

  it("describes a package in plain words: advisories, known exploited, the fix, the licence verdict", () => {
    const [p] = bomOf(data([pkg("express", "npm", ["critical", "low"], { kev: true, risk: "high", id: "AGPL-3.0" })])).ecosystems[0]!.packages;
    assert.equal(describeBomPackage(p!), "2 advisories, worst critical, known exploited, fixed in 1.0.1, licence AGPL-3.0: high risk");
    const [q] = bomOf(data([pkg("y", "npm", [], { id: "" })])).ecosystems[0]!.packages;
    assert.equal(describeBomPackage(q!), "licence not reported");
    const [r] = bomOf(data([pkg("z", "npm", ["high"], { fixed: "" })])).ecosystems[0]!.packages;
    assert.match(describeBomPackage(r!), /no fixed version known/);
    // Two advisories fixed apart, one with no fix: the highest fix is named, and the unfixed one is counted.
    const mixed = { ...r!, advisories: ["11.0.8", "11.0.1", ""].map((fixedVersion, n) => ({ ...r!.advisories[0]!, cve: `CVE-2026-${n}`, fixedVersion })) };
    assert.match(describeBomPackage(mixed), /3 advisories, worst high, fixed in 11\.0\.8, 1 without a fix, /);
  });
});
