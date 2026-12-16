import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import type { IdeControls } from "../../src/core/contract.ts";
import { controlLine, controlsOf } from "../../src/core/controls.ts";
import { FEEDBACK_REASONS } from "../../src/core/contract.ts";
import { FEEDBACK_LABEL, checkNote } from "../../src/core/feedback.ts";

const control = (code: string, title: string) => ({ code, title, framework: "ISO/IEC 27001 certification" });
const row = (category: string, code: string, match: Partial<IdeControls["rows"][number]>): IdeControls["rows"][number] =>
  ({ category, kinds: [], rulePrefixes: [], cwes: [], controls: [control(code, category)], ...match });
/** The platform's order: the first row that matches labels the finding. */
const TABLE: IdeControls = { rows: [
  row("workflow", "A.8.25", { rulePrefixes: ["SAST-zizmor-"] }),
  row("secret", "A.5.17", { kinds: ["secret"], cwes: ["CWE-798"] }),
  row("dependency", "A.8.8", { kinds: ["package"] }),
  row("configuration", "A.8.9", { kinds: ["iac"] }),
  row("cryptography", "A.8.24", { cwes: ["CWE-327"] }),
  row("coding", "A.8.28", { kinds: ["sast"] }),
] };
const code = (kind: "sast" | "iac" | "secret" | "package", cwe: string | null = null, ruleId = "r") => controlsOf(TABLE, { kind, ruleId, cwe })?.[0]?.code;

describe("the control a finding relates to", () => {
  it("is the first row that matches by kind, rule prefix or CWE", () => {
    assert.equal(code("sast", "CWE-798", "SAST-zizmor-hardcoded-container-credentials"), "A.8.25");
    assert.equal(code("sast", "CWE-327"), "A.8.24");
    assert.equal(code("sast"), "A.8.28");
    assert.equal(code("iac"), "A.8.9");
    assert.equal(code("package"), "A.8.8");
    assert.equal(code("secret"), "A.5.17");
  });
  it("is null without a table, and empty where the organisation holds none or no row matches", () => {
    assert.equal(controlsOf(null, { kind: "sast", ruleId: "r", cwe: null }), null);
    assert.deepEqual(controlsOf({ rows: [] }, { kind: "sast", ruleId: "r", cwe: null }), []);
    assert.deepEqual(controlsOf({ rows: [row("logging", "x", { cwes: ["CWE-532"], controls: [] })] }, { kind: "sast", ruleId: "r", cwe: "CWE-532" }), []);
  });
  it("is said in one line, the repository's list where the organisation has none of its own", () => {
    const repo = [control("A.8.28", "Secure coding")];
    assert.equal(controlLine([control("A.8.24", "Use of cryptography")], repo), "Control: A.8.24 Use of cryptography (ISO/IEC 27001 certification)");
    assert.equal(controlLine([], repo), "Control: A.8.28 Secure coding (ISO/IEC 27001 certification)");
    assert.equal(controlLine(null, repo), "Control: A.8.28 Secure coding (ISO/IEC 27001 certification)");
    assert.equal(controlLine([control("A.8.3", "Access"), { code: "A.8.3", title: "Access", framework: "" }], []), "Control: A.8.3 Access (ISO/IEC 27001 certification); A.8.3 Access");
    assert.equal(controlLine([], []), null);
    assert.equal(controlLine(null, []), null);
  });
});

describe("a note on a finding", () => {
  it("has a label for every reason and takes at most 280 characters", () => {
    assert.deepEqual(Object.keys(FEEDBACK_LABEL), [...FEEDBACK_REASONS]);
    assert.equal(checkNote(""), undefined);
    assert.equal(checkNote("x".repeat(280)), undefined);
    assert.equal(checkNote("x".repeat(281)), "At most 280 characters.");
  });
});
