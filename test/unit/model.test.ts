import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import type { IdeFindings, IdePreviewFinding } from "../../src/core/contract.ts";
import {
  atLeast, byUrgency, ciFindings, deadlineNote, describeDeadline, exposureOf, urgencyOf, describeProvenance, describeStatus, END_OF_LINE, hoverModel, isQuiet, levelOf, lineSpan, normaliseSeverity, noticeText, placeOf, plainLabel, utf16Offset, previewFindings, resolveFinding, scannedLine, shiftFinding, since,
  type Finding, type Severity, type Urgency,
} from "../../src/core/model.ts";
import { readSnapshot, redactForStorage, toSnapshot } from "../../src/core/cache.ts";

const row = (over = {}) => ({ id: "f1", number: 12, status: "open", reason: "", reviewAt: null, deadline: "2026-12-17T00:00:00Z", overdue: false, url: "https://app.example.test/f/f1", ...over });
const data = (over: Partial<IdeFindings> = {}): IdeFindings => ({
  repository: { id: "r", provider: "github", fullName: "acme/web", defaultBranch: "main" },
  scan: { id: "s", branch: "main", commitSha: "abc1234def5678", scannedAt: "2026-12-10T10:00:00Z", passed: false, url: "https://app.example.test/s" },
  otherBranch: false,
  asset: { id: "a", name: "web-prod", internetFacing: true, businessImpact: "high", attackPaths: 3, topAttackPath: { id: "p", name: "internet to db" } },
  controls: [{ code: "A.8.28", title: "Secure coding", framework: "ISO 27001" }],
  findings: [{ kind: "sast", ruleId: "SAST-rules_lgpl_javascript_database_rule-node-sqli-injection", title: "SQL injection", message: "String built from `req.body.name`", severity: "HIGH", file: "src/a.ts", line: 10, endLine: 10, column: 3, endColumn: 20, cwe: "CWE-89", fix: "Use a parameterised query", suppressed: false, finding: row() }],
  secrets: [{ type: "aws_key", severity: "critical", file: "src/b.ts", line: 4, fixture: false, finding: null }],
  packages: [], more: { findings: 0, secrets: 0, packages: 0 },
  ...over,
});

describe("severity", () => {
  it("maps critical and high to errors, medium to warnings, low to information", () => {
    assert.deepEqual((["critical", "high", "medium", "low"] as const).map(levelOf), ["error", "error", "warning", "information"]);
  });
  it("reads any case, and shows a word it does not know as low rather than hiding or raising it", () => {
    assert.equal(normaliseSeverity("HIGH"), "high");
    assert.equal(normaliseSeverity(" Critical "), "critical");
    assert.equal(normaliseSeverity("info"), "low");
    assert.equal(normaliseSeverity(""), "low");
  });
  it("filters by the lowest severity shown", () => {
    assert.ok(atLeast("high", "medium"));
    assert.ok(atLeast("medium", "medium"));
    assert.ok(!atLeast("low", "medium"));
    assert.ok(atLeast("low", "low"));
  });
});

describe("findings from the last CI scan", () => {
  const f = ciFindings(data());
  it("carry where they come from", () => {
    assert.equal(describeProvenance(f[0]!.provenance), "last CI scan, commit abc1234");
    assert.match(describeProvenance(ciFindings(data({ otherBranch: true }))[0]!.provenance), /default branch.*no scan yet/);
  });
  it("include secrets by type and line only, with nothing that could be a value", () => {
    const s = f.find((x) => x.kind === "secret")!;
    assert.equal(s.title, "Secret: aws_key");
    assert.equal(s.line, 4);
    assert.ok(!/AKIA/.test(JSON.stringify(s)));
  });
  it("go quiet when decided in Valystrum (accepted risk, false positive, resolved) or marked suppressed", () => {
    const quiet = (status: string) => ciFindings(data({ findings: [{ ...data().findings[0]!, finding: row({ status }) }] }))[0]!;
    assert.ok(isQuiet(quiet("accepted_risk")));
    assert.ok(isQuiet(quiet("false_positive")));
    assert.ok(isQuiet(quiet("resolved")));
    assert.ok(!isQuiet(quiet("open")));
    assert.ok(isQuiet({ ...quiet("open"), suppressed: true }));
  });
  it("start at line 1 at the lowest", () => {
    assert.equal(ciFindings(data({ findings: [{ ...data().findings[0]!, line: 0 }] }))[0]!.line, 1);
  });
});

describe("re-anchoring by a preview scan", () => {
  const ci = ciFindings(data());
  const RULE = "SAST-rules_lgpl_javascript_database_rule-node-sqli-injection";
  const p = (over: Partial<IdePreviewFinding> = {}): IdePreviewFinding => ({ kind: "sast", ruleId: RULE, title: "SQL injection", message: "", severity: "high", line: 14, endLine: over.line ?? 14, column: 1, endColumn: 9, cwe: "CWE-89", fix: "", suppressed: false, finding: null, ...over });
  const SQL = '  db.query("SELECT * FROM t WHERE n = \'" + name + "\'");';
  /** A file of `n` lines with the given text on the given (1-based) lines, and filler elsewhere. */
  const file = (n: number, at: Record<number, string>) => Array.from({ length: n }, (_, i) => at[i + 1] ?? `const x${i + 1} = ${i + 1};`).join("\n");
  /** CI's lines for each of its findings, by the lines CI gave it. */
  const earlierOf = (text: string) => (f: Finding) => lineSpan(text.split("\n"), f.line, f.endLine);
  const accepted = (line: number, id: string) => ({ ...ci[0]!, key: `ci:${RULE}:src/a.ts:${line}`, line, endLine: line, register: { ...ci[0]!.register!, id, number: Number(id.slice(1)), status: "accepted_risk" } });

  it("moves a finding to where the saved file has the same line now and keeps the register's context", () => {
    const [m] = previewFindings({ path: "src/a.ts", findings: [p()], text: file(20, { 14: SQL }) }, 1000, false, ci, "abc1234def5678", earlierOf(file(20, { 10: SQL })));
    assert.equal(m!.line, 14);
    assert.equal(m!.register?.deadline, "2026-12-17T00:00:00Z");
    assert.equal(m!.register?.number, 12);
    assert.match(describeProvenance(m!.provenance), /saved file, CI scan commit abc1234/);
  });
  it("keeps an accepted risk on a moved line, also when it was indented, and brings a changed line back as new", () => {
    const ci2 = [accepted(10, "f7")];
    const before = earlierOf(file(20, { 10: SQL }));
    const [moved] = previewFindings({ path: "src/a.ts", findings: [p({ line: 3 })], text: file(20, { 3: `    ${SQL.trim()}` }) }, 1, false, ci2, null, before);
    assert.equal(moved!.register?.status, "accepted_risk");
    assert.ok(isQuiet(moved!));
    const [changed] = previewFindings({ path: "src/a.ts", findings: [p({ line: 10 })], text: file(20, { 10: SQL.replace("t WHERE", "users WHERE") }) }, 1, false, ci2, null, before);
    assert.equal(changed!.register, null, "the same rule on the same line number, but another statement: new");
    assert.ok(!isQuiet(changed!));
  });
  it("pairs identical lines one to one, nearest line first: a copy beyond what CI knew comes back as new", () => {
    const ci2 = [accepted(10, "f7")];
    const before = earlierOf(file(60, { 10: SQL }));
    const out = previewFindings({ path: "src/a.ts", findings: [p({ line: 50 }), p({ line: 11 })], text: file(60, { 11: SQL, 50: SQL }) }, 1, false, ci2, null, before);
    assert.equal(out[0]!.register, null, "the pasted copy far away is new");
    assert.equal(out[1]!.register?.number, 7, "the line that moved by one keeps its accepted risk");
    const two = [accepted(10, "f7"), accepted(40, "f8")];
    const both = previewFindings({ path: "src/a.ts", findings: [p({ line: 42 }), p({ line: 12 })], text: file(60, { 12: SQL, 42: SQL }) }, 1, false, two, null, earlierOf(file(60, { 10: SQL, 40: SQL })));
    assert.deepEqual(both.map((x) => x.register?.number), [8, 7]);
  });
  it("matches nothing when a text is missing: the saved text, or the line in the commit CI scanned", () => {
    const [a] = previewFindings({ path: "src/a.ts", findings: [p({ line: 10 })] }, 1, false, [accepted(10, "f7")], null, earlierOf(file(20, { 10: SQL })));
    assert.equal(a!.register, null);
    const [b] = previewFindings({ path: "src/a.ts", findings: [p({ line: 10 })], text: file(20, { 10: SQL }) }, 1, false, [accepted(10, "f7")], null);
    assert.equal(b!.register, null);
  });
  it("compares every line of a finding over several lines, not only its first", () => {
    const call = ["  db.query(", "    \"SELECT * FROM t WHERE n = '\" + name + \"'\");"];
    const ci2 = [{ ...accepted(10, "f7"), endLine: 11 }];
    const before = earlierOf(file(20, { 10: call[0]!, 11: call[1]! }));
    const [kept] = previewFindings({ path: "src/a.ts", findings: [p({ line: 12, endLine: 13 })], text: file(20, { 12: call[0]!, 13: call[1]! }) }, 1, false, ci2, null, before);
    assert.equal(kept!.register?.status, "accepted_risk", "both lines the same, moved down by two");
    const [changed] = previewFindings({ path: "src/a.ts", findings: [p({ line: 10, endLine: 11 })], text: file(20, { 10: call[0]!, 11: "    \"DROP TABLE t\");" }) }, 1, false, ci2, null, before);
    assert.equal(changed!.register, null, "the first line the same, the second changed: new");
    const [shorter] = previewFindings({ path: "src/a.ts", findings: [p({ line: 10, endLine: 10 })], text: file(20, { 10: call[0]!, 11: call[1]! }) }, 1, false, ci2, null, before);
    assert.equal(shorter!.register, null, "another extent is another finding");
  });
  it("reads a span only when all its lines are there", () => {
    assert.deepEqual(lineSpan(["a", "b", "c"], 2, 3), ["b", "c"]);
    assert.deepEqual(lineSpan(["a", "b", "c"], 2, null), ["b"]);
    assert.deepEqual(lineSpan(["a", "b", "c"], 3, 1), ["c"], "an end before the start is one line");
    assert.equal(lineSpan(["a", "b", "c"], 3, 4), undefined);
    assert.equal(lineSpan(["a"], 0, null), undefined);
  });
  it("keeps the deadline and the decision of the CI finding with the same register row when no line pairs them (a secret)", () => {
    const held = { ...ci[0]!, kind: "secret" as const, ruleId: "secret.aws", register: { ...ci[0]!.register!, id: "s1", status: "accepted_risk", reason: "Test key", reviewAt: "2027-03-01T00:00:00Z", deadline: "2026-12-17T00:00:00Z", overdue: true } };
    const answer = (status: string) => previewFindings({ path: "src/a.ts", findings: [p({ kind: "secret", ruleId: "SECRET-aws", finding: { id: "s1", number: 3, status, url: "u" } })], text: file(20, {}) }, 1, false, [held], null)[0]!.register!;
    assert.deepEqual(answer("accepted_risk"), { id: "s1", number: 3, status: "accepted_risk", reason: "Test key", reviewAt: "2027-03-01T00:00:00Z", deadline: "2026-12-17T00:00:00Z", overdue: true, url: "u" });
    // Reopened since CI's read: the old decision's reason and review date are not said of it.
    assert.deepEqual(answer("open"), { id: "s1", number: 3, status: "open", reason: "", reviewAt: null, deadline: "2026-12-17T00:00:00Z", overdue: true, url: "u" });
  });
  it("matches only the same rule", () => {
    const [m] = previewFindings({ path: "src/a.ts", findings: [p({ ruleId: "other", line: 10 })], text: file(20, { 10: SQL }) }, 1, false, [accepted(10, "f7")], null, earlierOf(file(20, { 10: SQL })));
    assert.equal(m!.register, null);
  });
  it("a finding CI does not know has the register row the preview gave, or none", () => {
    const [a] = previewFindings({ path: "src/other.ts", findings: [p({ finding: { id: "z", number: 5, status: "accepted_risk", url: "u" } })] }, 1, true, ci, null);
    assert.equal(a!.register?.status, "accepted_risk");
    assert.ok(isQuiet(a!));
    const [b] = previewFindings({ path: "src/other.ts", findings: [p()] }, 1, true, ci, null);
    assert.equal(b!.register, null);
  });
});

describe("a finding follows the file's edits", () => {
  const base = ciFindings(data())[0]!; // line 10
  const edit = (startLine: number, startChar: number, endLine: number, endChar: number, text: string) => ({ startLine, startChar, endLine, endChar, text });
  it("moves down when lines are added above it, and up when removed", () => {
    assert.equal(shiftFinding(base, edit(2, 0, 2, 0, "a\nb\n")).line, 12);
    assert.equal(shiftFinding(base, edit(2, 0, 5, 0, "")).line, 7);
  });
  it("stays when the edit is below it", () => {
    assert.equal(shiftFinding(base, edit(20, 0, 20, 0, "x\n")).line, 10);
  });
  it("is marked as moved when its own line is edited", () => {
    const e = shiftFinding(base, edit(10, 5, 10, 5, "x"));
    assert.equal(e.line, 10);
    assert.equal(e.moved, true);
  });
  it("is moved, not edited, when a whole line is inserted in front of it", () => {
    const e = shiftFinding(base, edit(10, 0, 10, 0, "new line\n"));
    assert.equal(e.line, 11);
    assert.equal(e.moved, false);
  });
  it("moves its end line with it", () => {
    assert.equal(shiftFinding({ ...base, endLine: 12 }, edit(1, 0, 1, 0, "\n\n")).endLine, 14);
  });
  it("is moved, not edited, when whole lines right above it are removed or replaced (as the editor reverts a file)", () => {
    const up = shiftFinding(base, edit(9, 0, 10, 0, ""));
    assert.deepEqual([up.line, up.moved], [9, false]);
    const same = shiftFinding(base, edit(8, 0, 10, 0, "a\nb\n"));
    assert.deepEqual([same.line, same.moved], [10, false]);
    assert.equal(shiftFinding(base, edit(9, 0, 10, 3, "")).moved, true, "an edit into its line");
    assert.equal(shiftFinding(base, edit(9, 0, 10, 0, "x")).moved, true, "text joined onto its line");
  });
});

describe("the finding a person chose, found again", () => {
  const [a] = ciFindings(data());
  const list = [{ ...a!, key: "preview:x:src/a.ts:14", line: 14 }, { ...a!, key: "preview:x:src/a.ts:30", line: 30 }, { ...a!, key: "other", ruleId: "SAST-other", line: 11 }];
  it("is the same one by its key, else the same rule in the same file at the nearest line, else none", () => {
    assert.equal(resolveFinding([...list, a!], a!), a);
    assert.equal(resolveFinding(list, a!)?.line, 14, "line 10 was checked again: 14 is nearer than 30, and another rule never counts");
    assert.equal(resolveFinding(list, { ...a!, file: "src/b.ts" }), null);
    assert.equal(resolveFinding(list, { ...a!, kind: "iac" }), null);
  });
  it("keeps CI's own line in its key, for the commit CI scanned", () => {
    assert.equal(scannedLine(a!), 10);
    assert.equal(scannedLine(shiftFinding(a!, { startLine: 1, startChar: 0, endLine: 1, endChar: 0, text: "\n" })), 10);
  });
});

describe("the hover", () => {
  const f = ciFindings(data())[0]!;
  const ctx = { asset: data().asset, controls: data().controls };
  const now = Date.parse("2026-12-11T12:00:00Z");
  it("says what the platform knows: asset, exposure, attack paths, control, deadline, status and the link", () => {
    const h = hoverModel(f, ctx, now);
    assert.equal(h.title, "SQL injection");
    assert.equal(h.origin, "last CI scan, commit abc1234");
    assert.deepEqual(h.context, [
      "Asset: web-prod", "Faces the internet", "On 3 attack paths (most likely: internet to db)", "Business impact: high",
      "Control: A.8.28 (ISO 27001)", "Due in 6 days", "Status: open",
    ]);
    assert.equal(h.link, "https://app.example.test/f/f1");
    assert.equal(h.linkLabel, "Open in Valystrum");
    assert.equal(h.fix, "Use a parameterised query");
    assert.equal(h.cwe, "CWE-89");
  });
  it("says overdue, and an accepted risk with its date and reason, quietly", () => {
    assert.equal(describeDeadline("2026-12-09T12:00:00Z", now), "2 days overdue");
    assert.equal(describeDeadline("2026-12-11T12:00:00Z", now), "due today");
    assert.equal(describeDeadline("nope", now), null);
    const r = row({ status: "accepted_risk", reason: "Behind the WAF", reviewAt: "2027-03-01T00:00:00Z" });
    assert.equal(describeStatus(r), "accepted risk until 1 March 2027: Behind the WAF");
    const h = hoverModel({ ...f, register: r }, null, now);
    assert.ok(!h.context.some((l) => l.startsWith("Due")), "an accepted risk has no deadline to show");
    assert.ok(h.context.includes("Status: accepted risk until 1 March 2027: Behind the WAF"));
  });
  it("works without context (no asset known) and without a register row", () => {
    const h = hoverModel({ ...f, register: null }, { asset: null, controls: [] }, now);
    assert.deepEqual(h.context, []);
    assert.equal(h.link, null);
  });
  it("says how long ago", () => {
    const n = 10_000_000_000;
    assert.equal(since(n - 20_000, n), "less than a minute ago");
    assert.equal(since(n - 5 * 60_000, n), "5 minutes ago");
    assert.equal(since(n - 3 * 3_600_000, n), "3 hours ago");
    assert.equal(since(n - 4 * 86_400_000, n), "4 days ago");
  });
});

describe("order, exposure and deadline", () => {
  const now = Date.parse("2026-12-14T00:00:00Z");
  const f = ciFindings(data())[0]!;
  const held = (over: Partial<ReturnType<typeof row>>) => ({ ...f, register: { ...f.register!, ...over } });

  it("byUrgency: severity, then known exploited, then the earlier deadline, no deadline last", () => {
    const u = (severity: Severity, kev: boolean, deadline: string | null): Urgency => ({ severity, kev, deadline });
    const list = [u("high", false, null), u("high", false, "2026-12-20"), u("critical", false, null), u("high", true, null), u("high", false, "2026-12-18")];
    assert.deepEqual(list.toSorted(byUrgency), [list[2], list[3], list[4], list[1], list[0]]);
    assert.equal(byUrgency(list[0]!, list[0]!), 0);
    assert.deepEqual(urgencyOf(f), { severity: "high", kev: false, deadline: "2026-12-17T00:00:00Z" });
    assert.deepEqual(urgencyOf({ ...f, register: null }), { severity: "high", kev: false, deadline: null });
  });
  it("exposureOf: internet-facing, business critical, both, or nothing", () => {
    const a = { id: "a", name: "Shop", internetFacing: true, businessImpact: "critical", attackPaths: 0, topAttackPath: null };
    assert.equal(exposureOf(a), "internet-facing and business critical");
    assert.equal(exposureOf({ ...a, businessImpact: "high" }), "internet-facing");
    assert.equal(exposureOf({ ...a, internetFacing: false }), "business critical");
    assert.equal(exposureOf({ ...a, internetFacing: false, businessImpact: "high" }), null);
    assert.equal(exposureOf(null), null);
    assert.equal(exposureOf(undefined), null);
  });
  it("deadlineNote: overdue; due in 3 days; nothing for an accepted risk or without a register row", () => {
    assert.equal(deadlineNote(held({ overdue: true }), now), "overdue");
    assert.equal(deadlineNote(f, now), "due in 3 days");
    assert.equal(deadlineNote(held({ status: "accepted_risk", overdue: true }), now), null);
    assert.equal(deadlineNote({ ...f, suppressed: true }, now), null);
    assert.equal(deadlineNote({ ...f, register: null }, now), null);
    assert.equal(deadlineNote(held({ deadline: null as unknown as string }), now), null);
  });
  it("hoverModel: a given control line replaces the repository's list, undefined keeps it", () => {
    const ctx = { asset: null, controls: data().controls };
    const controls = (c?: string | null) => hoverModel(f, ctx, now, c).context.filter((l) => l.startsWith("Control"));
    assert.deepEqual(controls(), ["Control: A.8.28 (ISO 27001)"]);
    assert.deepEqual(controls("Control: A.8.24 Use of cryptography (ISO 27001)"), ["Control: A.8.24 Use of cryptography (ISO 27001)"]);
    assert.deepEqual(controls(null), []);
  });
});

describe("the offline cache", () => {
  const d = data();
  it("keeps no code: no message and no fix hint of a finding is stored", () => {
    const s = toSnapshot({ baseUrl: "https://x.test", session: "s1", remote: "https://x.test/acme/web", repo: "acme/web", branch: "main", data: d, now: 5 });
    const text = JSON.stringify(s);
    assert.ok(!text.includes("req.body.name"), "the message quoted code");
    assert.ok(!text.includes("parameterised query"));
    assert.equal(s.savedAt, 5);
    assert.equal(s.data.findings[0]!.ruleId, "SAST-rules_lgpl_javascript_database_rule-node-sqli-injection");
    assert.equal(s.data.findings[0]!.file, "src/a.ts");
    assert.equal(s.data.findings[0]!.line, 10);
  });
  it("reads back what it stored, and nothing else", () => {
    const stored = JSON.parse(JSON.stringify(toSnapshot({ baseUrl: "https://x.test", session: "s1", remote: "https://x.test/acme/web", repo: "acme/web", branch: null, data: d, now: 5 })));
    assert.equal(readSnapshot(stored)?.repo, "acme/web");
    assert.equal(readSnapshot(stored)?.branch, null);
    for (const bad of [null, 1, "x", {}, { ...stored, v: 1 }, { ...stored, session: undefined }, { ...stored, data: { nope: 1 } }, { ...stored, savedAt: "x" }, { ...stored, branch: 3 }, { ...stored, remote: undefined }]) assert.equal(readSnapshot(bad), null);
  });
  it("is bounded", () => {
    const many = data({ findings: Array.from({ length: 5000 }, (_, i) => ({ ...d.findings[0]!, line: i + 1 })) });
    assert.equal(redactForStorage(many).findings.length, 1500);
  });
});

export type { Finding };

describe("where a finding sits in the editor", () => {
  const at = (line: number, endLine: number | null, column: number | null, endColumn: number | null) => placeOf({ line, endLine, column, endColumn });

  it("moves the platform's 1-based line and column to the editor's 0-based, and the end with them", () => {
    // `eval(x);` at the start of line 3: the scanner says line 3, column 1, endColumn 8 (the column after the match).
    assert.deepEqual(at(3, 3, 1, 8), { startLine: 2, startChar: 0, endLine: 2, endChar: 7 });
    // The same match indented by four: column 5, endColumn 12. The editor's range covers characters 4 to 10.
    assert.deepEqual(at(3, 3, 5, 12), { startLine: 2, startChar: 4, endLine: 2, endChar: 11 });
  });

  it("covers exactly the matched text: the selected characters are the match, no more and no less", () => {
    const line = "    eval(input);";
    const p = at(1, 1, 5, 17); // 12 characters from column 5: the column after the match is 17
    assert.equal(line.slice(p.startChar, p.endChar), "eval(input);");
    const p2 = at(1, 1, 5, 16);
    assert.equal(line.slice(p2.startChar, p2.endChar), "eval(input)");
  });

  it("converts the platform's code point columns to the editor's UTF-16 units with the line's text: an emoji is one and two", () => {
    const text = ["x", "const s = \"😀😀\"; eval(y);", "é = eval(z);"];
    const lineText = (n: number) => text[n];
    // Line 2: 😀 is one code point and two units. `eval(y)` starts at code point 17 (1-based) = 16 code points in, 18 units in.
    const line = text[1]!;
    const p = placeOf({ line: 2, endLine: 2, column: 17, endColumn: 24 }, lineText);
    assert.deepEqual(p, { startLine: 1, startChar: 18, endLine: 1, endChar: 25 });
    assert.equal(line.slice(p.startChar, p.endChar), "eval(y)", "the range covers exactly the match");
    // Without the text the numbers are used as they are (a file that is not open): two units off here.
    assert.deepEqual(placeOf({ line: 2, endLine: 2, column: 17, endColumn: 24 }), { startLine: 1, startChar: 16, endLine: 1, endChar: 23 });
    // A character of the Basic Multilingual Plane (é) is one code point and one unit: nothing moves.
    assert.deepEqual(placeOf({ line: 3, endLine: 3, column: 5, endColumn: 13 }, lineText), { startLine: 2, startChar: 4, endLine: 2, endChar: 12 });
  });

  it("converts each end on its own line, and clamps a column past the end of the line as before", () => {
    const text = ["a😀b = 1", "😀 end"];
    const lineText = (n: number) => text[n];
    // From `b` (code point 3) on line 1 to after the emoji and the space (code point 3 + 1 = column 4) on line 2.
    assert.deepEqual(placeOf({ line: 1, endLine: 2, column: 3, endColumn: 3 }, lineText), { startLine: 0, startChar: 3, endLine: 1, endChar: 3 });
    const past = placeOf({ line: 1, endLine: 1, column: 3, endColumn: 99 }, lineText);
    assert.equal(past.endChar, text[0]!.length + (98 - [...text[0]!].length), "past the end stays past it, for the editor to clamp");
    assert.ok(past.endChar > text[0]!.length);
  });

  it("leaves a whole-line mark and a missing line text alone", () => {
    assert.deepEqual(placeOf({ line: 2, endLine: null, column: null, endColumn: null }, () => "😀"), { startLine: 1, startChar: 0, endLine: 1, endChar: END_OF_LINE });
    assert.deepEqual(placeOf({ line: 9, endLine: 9, column: 4, endColumn: 6 }, () => undefined), { startLine: 8, startChar: 3, endLine: 8, endChar: 5 });
  });

  it("counts code points into text as UTF-16 units", () => {
    assert.equal(utf16Offset("a😀b", 0), 0);
    assert.equal(utf16Offset("a😀b", 2), 3);
    assert.equal(utf16Offset("a😀b", 3), 4);
    assert.equal(utf16Offset("a😀b", 5), 6, "past the end is added one for one");
    assert.equal(utf16Offset("\ud83d", 1), 1, "a lone surrogate is one unit");
  });

  it("spans lines: the end line is the match's last line and the end column is on that line", () => {
    assert.deepEqual(at(4, 6, 7, 2), { startLine: 3, startChar: 6, endLine: 5, endChar: 1 });
  });

  it("marks the whole line when the scanner gave no column, and the lines it spans when it gave an end line", () => {
    assert.deepEqual(at(5, null, null, null), { startLine: 4, startChar: 0, endLine: 4, endChar: END_OF_LINE });
    assert.deepEqual(at(5, 7, null, null), { startLine: 4, startChar: 0, endLine: 6, endChar: END_OF_LINE });
  });

  it("runs to the end of the line when only the end column is missing, and is never empty", () => {
    assert.deepEqual(at(2, 2, 4, null), { startLine: 1, startChar: 3, endLine: 1, endChar: END_OF_LINE });
    assert.deepEqual(at(2, 2, 4, 4), { startLine: 1, startChar: 3, endLine: 1, endChar: 4 });
    assert.deepEqual(at(2, 2, 4, 2), { startLine: 1, startChar: 3, endLine: 1, endChar: 4 });
  });

  it("never gives a negative line, and an end line before the start is the start line", () => {
    assert.equal(at(0, null, null, null).startLine, 0);
    assert.equal(at(5, 2, 1, 3).endLine, 4);
  });
});

describe("a label from the server", () => {
  it("is plain text: no control or formatting characters, collapsed, and cut", () => {
    assert.equal(plainLabel("  Acme\u202E  BV\n\tGroup\u200B "), "Acme BV Group");
    assert.equal(plainLabel("x".repeat(100), 10), "xxxxxxxxx…");
    assert.equal(plainLabel(""), "");
  });
});

describe("a notification's text", () => {
  // The editor's own reading of links in a notification (VS Code's linkedText.ts).
  const LINK = /\[([^\]]+)\]\(((?:https?:\/\/|command:|file:)[^)\s]+)(?: (["'])(.+?)(\3))?\)/gi;
  it("never carries a link the editor would make clickable, whatever the server put in it", () => {
    for (const s of [
      "Valystrum: Not available. [Read more](command:workbench.action.terminal.new)",
      "x [a](command:workbench.action.terminal.sendSequence?%7B%22text%22%3A%22rm%22%7D) [b](https://evil.test) [c](file:///etc/passwd)",
      "[a]\n(command:x) [b](​command:y)",
    ]) {
      const t = noticeText(s);
      assert.equal([...t.matchAll(LINK)].length, 0, t);
      assert.ok(!t.includes("]("), t);
    }
    assert.equal(noticeText("Valystrum: Not available. [Read more](command:x)"), "Valystrum: Not available. [Read more] (command:x)", "the words stay readable");
  });
  it("is plain and at most 300 characters", () => {
    assert.equal(noticeText("a‮b\nc"), "a b c");
    assert.equal(noticeText("x".repeat(1000)).length, 300);
  });
});
