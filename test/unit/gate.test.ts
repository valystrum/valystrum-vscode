import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { IdeApi, type ApiResult, type Failure } from "../../src/core/api.ts";
import { AHEAD_OF_CONTRACT, featuresOf, sessionData } from "../../src/core/contract.ts";
import { blocks, describeVerdict, fileCheck, gateAfterRead, gateData, gateVerdict, PASS_LIMIT, ruleSentence, textHash, type FileCheck, type GateInput, type GateRule, type IdeGate } from "../../src/core/gate.ts";
import { SEVERITIES, type Finding, type Severity } from "../../src/core/model.ts";
import { supports } from "../../src/core/phase2.ts";
import { ShapeError } from "../../src/core/validate.ts";
import { SessionManager } from "../../src/core/session.ts";
import { mockHttp, ok, reply } from "./helpers.ts";

const finding = (o: Partial<Finding> = {}): Finding => ({
  key: `k${Math.random()}`, kind: "sast", ruleId: "SAST-x", title: "T", message: "M", severity: "high", file: "src/a.ts", line: 3, endLine: null, column: null, endColumn: null,
  cwe: null, fix: "", suppressed: false, register: null, moved: false, provenance: { kind: "preview", at: 0, cached: false, ciCommit: null }, ...o,
});
const register = (status: string) => ({ id: "f1", number: 1, status, reason: "", reviewAt: null, deadline: null, overdue: false, url: "https://v.test/f/1" });
const rule = (o: Partial<GateRule> = {}): GateRule => ({ block: ["critical", "high"], source: "organisation", mode: "block", ...o });
const answer = (gate: GateRule | null, pipelineConnected = true): IdeGate => ({ repository: { id: "r", fullName: "acme/app" }, pipelineConnected, gate });
const checked = (path: string): FileCheck => ({ path, state: "checked" });
const input = (o: Partial<GateInput> = {}): GateInput => ({ answer: answer(rule()), repository: "acme/app", problem: null, files: [checked("src/a.ts")], findings: [], isOlder: () => false, ...o });

/** Every subset of the four severities, the rule's "block" list. */
const subsets: Severity[][] = Array.from({ length: 16 }, (_, m) => SEVERITIES.filter((_s, i) => m & (1 << i)));

describe("what blocks, as the pipeline's gate decides", () => {
  it("blocks on exactly the rule's severities, for every rule and every severity", () => {
    for (const block of subsets) for (const severity of SEVERITIES) {
      assert.equal(blocks(finding({ severity }), block), block.includes(severity), `${severity} under [${block.join(",")}]`);
    }
  });
  it("never blocks a finding silenced inline, or decided false positive or accepted risk, at any severity and rule", () => {
    for (const block of subsets) for (const severity of SEVERITIES) {
      assert.equal(blocks(finding({ severity, suppressed: true }), block), false);
      assert.equal(blocks(finding({ severity, register: register("false_positive") }), block), false);
      assert.equal(blocks(finding({ severity, register: register("accepted_risk") }), block), false);
      for (const status of ["open", "in_progress", "resolved", "something_new"]) assert.equal(blocks(finding({ severity, register: register(status) }), block), block.includes(severity), status);
    }
  });
});

describe("where a changed file stands", () => {
  it("is what Scan changed files would do with it: a file it leaves out holds back a pass, with its reason", () => {
    for (const kind of ["secret_name", "excluded_folder", "too_large", "binary", "generated", "repository", "unreadable"]) {
      assert.deepEqual(fileCheck("a.ts", { kind, why: "why" }, false, true), { path: "a.ts", state: "not_sent", why: "why" }, kind);
    }
  });
  it("does not hold back a pass only when there is nothing to check: no rules for its kind, or empty; a binary file under a name with rules does", () => {
    assert.equal(fileCheck("README.md", { kind: "not_scannable", why: "w" }, false, false).state, "no_rules");
    assert.equal(fileCheck("a.ts", { kind: "empty", why: "w" }, false, false).state, "no_rules");
    assert.equal(fileCheck("a.ts", { kind: "binary", why: "w" }, false, false).state, "not_sent");
  });
  it("is checking, checked as it is now, or not checked since it changed", () => {
    assert.equal(fileCheck("a.ts", null, true, true).state, "checking");
    assert.equal(fileCheck("a.ts", null, false, true).state, "checked");
    assert.equal(fileCheck("a.ts", null, false, false).state, "unchecked");
  });
});

describe("the rule after a read", () => {
  const before = { gate: answer(rule()), problem: null };
  const failed = (kind: Failure["kind"], status?: number): ApiResult<IdeGate> => ({ ok: false, failure: { kind, message: "Why.", ...(status === undefined ? {} : { status }) } });
  it("is the new answer when one came", () => {
    const next = answer(rule({ block: ["critical"] }));
    assert.deepEqual(gateAfterRead(before, { ok: true, data: next }, true), { gate: next, problem: null });
  });
  it("keeps the last answer for this repository through a wait on the way, with the sentence", () => {
    for (const [kind, status] of [["offline"], ["timeout"], ["rate_limited"], ["signed_out"], ["unavailable", 503]] as const) {
      assert.deepEqual(gateAfterRead(before, failed(kind, status), true), { gate: before.gate, problem: "Valystrum's gate rule could not be read just now. Why." }, kind);
    }
    assert.deepEqual(gateAfterRead(before, failed("cancelled"), true), before);
  });
  it("drops the rule for an answer this version does not understand, a refusal or a request the server would not take: not checked, never the old pass", () => {
    for (const [kind, status] of [["unavailable", 200], ["refused", 403], ["invalid", 400], ["update_required", 426], ["door_closed", 404]] as const) {
      const after = gateAfterRead(before, failed(kind, status), true);
      assert.deepEqual(after, { gate: null, problem: "Valystrum's gate rule could not be used. Why." }, kind);
      const v = gateVerdict(input({ answer: after.gate, readProblem: after.problem, files: [checked("src/a.ts")] }));
      assert.equal(v?.kind, "not_checked", kind);
    }
  });
  it("leaves nothing for no such repository, or once the gate is not offered", () => {
    assert.deepEqual(gateAfterRead(before, failed("unknown_repository", 404), true), { gate: null, problem: null });
    assert.deepEqual(gateAfterRead(before, failed("feature_unavailable", 404), true), { gate: null, problem: null });
    assert.deepEqual(gateAfterRead(before, failed("refused", 403), false), { gate: null, problem: null });
  });
});

describe("the verdict", () => {
  it("is 'not checked' for a rule read for another repository, or before the open one is known; never judged by it", () => {
    const blocking = [finding({ severity: "critical" })];
    const other = gateVerdict(input({ repository: "acme/other", findings: blocking }));
    assert.deepEqual(other && other.kind === "not_checked" && [other.rule, other.why], [null, "the gate rule Valystrum sent is for acme/app, not for acme/other; Refresh findings reads it again"]);
    assert.equal(gateVerdict(input({ repository: null }))?.kind, "not_checked");
    assert.equal(gateVerdict(input({ repository: "ACME/App" }))?.kind, "pass", "the same name in another case");
  });
  it("ends its reason with a full stop before the rule", () => {
    assert.match(describeVerdict(gateVerdict(input({ problem: "the editor's git could not read the changes" }))!, "main").detail, /^Not checked: the editor's git could not read the changes\. Blocks on/);
  });
  it("is nothing at all when the gate is not offered, and 'not checked' when it could not be read the first time", () => {
    assert.equal(gateVerdict(input({ answer: null })), null);
    const v = gateVerdict(input({ answer: null, readProblem: "Valystrum could not answer just now." }));
    assert.deepEqual(v, { kind: "not_checked", rule: null, pipelineConnected: false, why: "Valystrum could not answer just now." });
  });
  it("says 'no gate set' when no pipeline and no organisation default exist, never PASS or BLOCKED", () => {
    const v = gateVerdict(input({ answer: answer(null, false), findings: [finding({ severity: "critical" })] }));
    assert.deepEqual(v, { kind: "no_gate", pipelineConnected: false });
    assert.equal(describeVerdict(v!, "main").label, "no gate set");
  });
  it("counts in report mode and never says PASS or BLOCKED there", () => {
    const v = gateVerdict(input({ answer: answer(rule({ mode: "report" })), files: [{ path: "src/a.ts", state: "unchecked" }], findings: [finding(), finding({ severity: "low" }), finding({ file: "src/other.ts" })] }));
    assert.equal(v?.kind, "report");
    assert.equal(v?.kind === "report" && v.count, 1, "only a blocking severity in a changed file");
  });
  it("is BLOCKED by a blocking finding in a checked file, whatever the other files are", () => {
    const f = finding();
    const v = gateVerdict(input({ files: [checked("src/a.ts"), { path: "src/b.ts", state: "unchecked" }], findings: [f, finding({ severity: "medium" })] }));
    assert.equal(v?.kind, "blocked");
    assert.deepEqual(v?.kind === "blocked" && v.blocking, [f]);
  });
  it("judges every line of a changed file, and counts the older findings apart", () => {
    const mine = finding({ line: 3 }), older = finding({ line: 90 });
    const v = gateVerdict(input({ findings: [mine, older], isOlder: (x) => x === older }));
    assert.ok(v?.kind === "blocked");
    assert.equal(v.blocking.length, 2);
    assert.equal(v.older, 1);
    assert.match(describeVerdict(v, "main").detail, /^Blocked by 2 findings: 1 on lines you changed and 1 older finding in files you changed\./);
    const onlyOlder = gateVerdict(input({ findings: [older], isOlder: () => true }))!;
    assert.match(describeVerdict(onlyOlder, "main").detail, /^Blocked by 1 older finding in files you changed\./);
  });
  it("ignores a finding in a file the branch did not change, and one in a changed file not checked as it is now", () => {
    const v = gateVerdict(input({ files: [{ path: "src/a.ts", state: "unchecked" }], findings: [finding(), finding({ file: "src/elsewhere.ts" })] }));
    assert.equal(v?.kind, "not_checked");
  });
  it("is never PASS while a changed file waits: being checked, not checked since it changed, or never sent", () => {
    for (const state of ["checking", "unchecked", "not_sent"] as const) {
      const v = gateVerdict(input({ files: [checked("src/a.ts"), { path: "src/b.ts", state, why: "it is a secrets file by its name" }] }));
      assert.equal(v?.kind, "not_checked", state);
      assert.ok(v?.kind === "not_checked" && v.why.includes("src/b.ts"), state);
    }
    const v = gateVerdict(input({ files: [{ path: ".env.local", state: "not_sent", why: "it is a secrets file by its name" }] }));
    assert.match(v?.kind === "not_checked" ? v.why : "", /never sent from the editor: \.env\.local \(it is a secrets file by its name\)/);
  });
  it("is 'not checked' with the reason when the branch's changes cannot be read", () => {
    const v = gateVerdict(input({ problem: "the merge base with origin/main could not be found" }));
    assert.deepEqual(v && v.kind === "not_checked" && v.why, "the merge base with origin/main could not be found");
    assert.match(describeVerdict(v!, "main").detail, /^Not checked: the merge base/);
  });
  it("passes only when every changed file is checked as it is now, a file with no rules does not hold it back and is named", () => {
    const v = gateVerdict(input({ files: [checked("src/a.ts"), { path: "README.md", state: "no_rules", why: "Valystrum has no rules for this kind of file" }], findings: [finding({ severity: "medium" }), finding({ suppressed: true })] }));
    assert.ok(v?.kind === "pass");
    assert.deepEqual(v.noRules.map((f) => f.path), ["README.md"]);
    const d = describeVerdict(v, "main");
    assert.equal(d.label, "pass");
    assert.ok(d.detail.startsWith("No blocking findings in the files the editor checks: every file you changed against main is checked as it is now."));
    assert.ok(d.detail.includes(PASS_LIMIT));
    assert.ok(d.detail.includes("Files the editor has no rules for: README.md."));
    assert.ok(!/guarantee/i.test(d.detail));
  });
  it("passes a branch that changed nothing", () => {
    assert.equal(gateVerdict(input({ files: [] }))?.kind, "pass");
  });
  it("for every rule, a finding at each severity gives BLOCKED exactly when the rule names it", () => {
    for (const block of subsets) for (const severity of SEVERITIES) {
      const v = gateVerdict(input({ answer: answer(rule({ block })), findings: [finding({ severity })] }));
      assert.equal(v?.kind, block.includes(severity) ? "blocked" : "pass", `${severity} under [${block.join(",")}]`);
    }
  });
  it("says when no pipeline is connected yet, and where the rule comes from", () => {
    const v = gateVerdict(input({ answer: answer(rule(), false) }))!;
    assert.match(describeVerdict(v, "main").detail, /No pipeline is connected to this repository yet/);
    assert.equal(ruleSentence(rule()), "Blocks on critical and high (your organisation's default).");
    assert.equal(ruleSentence(rule({ block: ["critical"], source: "repository" })), "Blocks on critical (the rule of this repository's pipeline).");
    assert.equal(ruleSentence(rule({ block: [] })), "Nothing blocks (your organisation's default).");
    assert.equal(ruleSentence(rule({ mode: "report", block: ["critical", "high", "medium"] })), "The pipeline reports critical, high and medium and does not block (your organisation's default).");
  });
});

describe("the gate read", () => {
  const api = (http: ReturnType<typeof mockHttp>) => new IdeApi({
    baseUrl: "https://v.test", http, clientVersion: "0.2.0",
    session: new SessionManager({ http, store: { read: async () => ({ baseUrl: "https://v.test", clientId: "c", signedInAt: 0, tokens: { accessToken: "vsi_a", refreshToken: "vsir_r", accessExpiresAt: Date.now() + 3_600_000 } }), write: async () => {}, clear: async () => {} }, lock: { run: (fn) => fn() } }),
  });
  const today = answer(rule());

  it("is a GET with the remote and nothing else", async () => {
    const http = mockHttp(() => ok(today));
    const r = await api(http).gate({ remote: "https://github.com/acme/app" });
    assert.deepEqual(r.ok && "data" in r && r.data, today);
    assert.equal(http.calls[0]!.method, "GET");
    assert.equal(http.calls[0]!.url, "https://v.test/api/ide/gate?remote=https%3A%2F%2Fgithub.com%2Facme%2Fapp");
    assert.equal(http.calls[0]!.body, undefined);
  });
  it("does not understand a severity or mode outside the contract: never read as 'nothing blocks'", () => {
    assert.throws(() => gateData({ ...today, gate: { ...today.gate, block: ["critical", "severe"] } }, "data"), ShapeError);
    assert.throws(() => gateData({ ...today, gate: null, pipelineConnected: "yes" }, "data"), ShapeError);
    assert.deepEqual(gateData({ ...today, extra: 1 }, "data"), today, "a field this build does not know is left out");
    assert.throws(() => gateData({ ...today, gate: { ...today.gate, mode: "warn" } }, "data"), ShapeError);
    assert.deepEqual(gateData(answer(null, false), "data"), answer(null, false));
  });
  it("from an older Valystrum (404 without a body) switches the gate off until the session is read again", async () => {
    const http = mockHttp(() => reply(404, ""));
    const a = api(http);
    a.features = ["gate"];
    const r = await a.gate({ repo: "acme/app" });
    assert.equal(!r.ok && r.failure.kind, "feature_unavailable");
    assert.equal(supports(a, "gate"), false);
  });
  it("is offered only when the session lists it, never probed", () => {
    const at = (features: readonly string[] | null) => supports({ contract: () => 1, features: features as never }, "gate");
    assert.equal(at(null), false, "an older Valystrum that sends no list");
    assert.equal(at(["advice", "explain"]), false);
    assert.equal(at(["gate"]), true);
    assert.equal(supports({ contract: () => null, features: ["gate"] }, "gate"), false, "no contract read yet");
  });
  it("reads 'gate' from the session though it is not in the pinned list yet", () => {
    assert.deepEqual([...AHEAD_OF_CONTRACT], ["gate"]);
    const org = { id: "o", slug: "s", name: "n" };
    assert.deepEqual(featuresOf(sessionData({ organisation: org, features: ["gate", "advice"] }, "data")), ["advice", "gate"]);
  });
});

describe("a text's fingerprint", () => {
  it("is the same for the same text and differs for a change, a line ending or a length", () => {
    assert.equal(textHash("a\nb"), textHash("a\nb"));
    assert.notEqual(textHash("a\nb"), textHash("a\nc"));
    assert.notEqual(textHash("a\nb"), textHash("a\r\nb"));
    assert.notEqual(textHash(""), textHash(" "));
    assert.match(textHash("abc"), /^3:[0-9a-z]+$/);
  });
});
