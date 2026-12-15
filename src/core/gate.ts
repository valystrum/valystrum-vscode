/**
 * "Will my PR pass?": the repository's gate rule, read from Valystrum (`GET /api/ide/gate`, docs/preflight-contract.md),
 * applied on this machine to the findings the editor already holds for the files the branch changed. It judges as the
 * pipeline does: every finding in every changed file, not only those on changed lines (decided 2026-12-15).
 *
 * The route is not in the pinned contract yet, so its validator lives here; it moves to contract.ts once the platform
 * ships it. No editor imports.
 */
import type { ApiResult } from "./api.ts";
import { plainLabel, type Finding, type Severity } from "./model.ts";
import { arr, bool, nullable, obj, oneOf, str, type Infer } from "./validate.ts";

/** The answer of `GET /api/ide/gate` (docs/preflight-contract.md). A severity outside the four is not understood, never "nothing blocks". */
export const gateData = obj({
  repository: obj({ id: str, fullName: str }),
  pipelineConnected: bool,
  gate: nullable(obj({
    block: arr(oneOf("critical", "high", "medium", "low")),
    source: oneOf("repository", "organisation"),
    mode: oneOf("block", "report"),
  })),
});
export type IdeGate = Infer<typeof gateData>;
export type GateRule = NonNullable<IdeGate["gate"]>;

/** The pipeline's merge gate (the platform's `blocksGate`) with the rule's severities: silenced inline, a person's verdict, or a declared test fixture never blocks. */
export function blocks(f: Pick<Finding, "severity" | "suppressed" | "register">, block: readonly Severity[]): boolean {
  return block.includes(f.severity) && !f.suppressed && !(f.register !== null && (f.register.status === "false_positive" || f.register.status === "accepted_risk"));
}

/**
 * Where a changed file stands. `checked`: a check answered for its text as it is now. `checking`: one is under way.
 * `unchecked`: not checked since it changed. `not_sent`: the editor never sends it (a secrets file by its name, an excluded
 * folder, too large, binary, generated, ignored by git, of another repository, unreadable). `no_rules`: nothing for the
 * check to find (no rules for its kind, empty).
 */
export type FileState = "checked" | "checking" | "unchecked" | "not_sent" | "no_rules";
export interface FileCheck { path: string; state: FileState; why?: string }

/** Why a file is not sent that leaves nothing for a check to find (paths.ts: skipReason). A binary file under a name with rules is not one of them. */
export const NOTHING_TO_CHECK: ReadonlySet<string> = new Set(["not_scannable", "empty"]);

/**
 * Where a changed file stands, as Scan changed files would treat it: `skip` is why the editor does not send it (the same
 * check the scan makes, with its sentence), `checking` whether a check is under way, `checked` whether one answered for
 * its saved text as it is now. Only a file with nothing to check does not hold back a pass.
 */
export function fileCheck(path: string, skip: { kind: string; why: string } | null, checking: boolean, checked: boolean): FileCheck {
  if (skip) return { path, state: NOTHING_TO_CHECK.has(skip.kind) ? "no_rules" : "not_sent", why: skip.why };
  if (checking) return { path, state: "checking" };
  return { path, state: checked ? "checked" : "unchecked" };
}

export type Verdict =
  | { kind: "no_gate"; pipelineConnected: boolean }
  | { kind: "report"; rule: GateRule; pipelineConnected: boolean; count: number }
  | { kind: "blocked"; rule: GateRule; pipelineConnected: boolean; blocking: Finding[]; older: number }
  | { kind: "not_checked"; rule: GateRule | null; pipelineConnected: boolean; why: string }
  | { kind: "pass"; rule: GateRule; pipelineConnected: boolean; noRules: FileCheck[] };

/** The gate rule the editor holds for a folder, and why the last read of it failed. */
export interface GateHeld { gate: IdeGate | null; problem: string | null }

/**
 * The rule after a read (`offered`: the session still lists the gate). A new answer replaces it. A wait on the way (offline,
 * a timeout, a busy server, a refused token) keeps the last answer for this repository, with the sentence. An answer this
 * version does not understand, a refusal, or a request the server would not take leaves no rule: "not checked", never the
 * old rule and its pass. No such repository, or the gate no longer offered, leaves nothing at all.
 */
export function gateAfterRead(held: GateHeld, r: ApiResult<IdeGate>, offered: boolean): GateHeld {
  if (r.ok) return "data" in r ? { gate: r.data, problem: null } : held;
  const { kind, message, status } = r.failure;
  if (kind === "cancelled") return held;
  if (!offered || kind === "unknown_repository" || kind === "feature_unavailable") return { gate: null, problem: null };
  const transient = kind === "offline" || kind === "timeout" || kind === "rate_limited" || kind === "signed_out" || (kind === "unavailable" && status !== 200);
  return transient ? { gate: held.gate, problem: `Valystrum's gate rule could not be read just now. ${message}` } : { gate: null, problem: `Valystrum's gate rule could not be used. ${message}` };
}

export interface GateInput {
  /** The last gate answer read for the repository, or null when none was (the feature is not offered: no verdict at all). */
  answer: IdeGate | null;
  /** Why the gate could not be read, when no answer was read before. */
  readProblem?: string | null;
  /** The open repository as Valystrum named it in its findings (`fullName`), or null before they were read: the answer must be for it. */
  repository: string | null;
  /** Why the branch's changed files cannot be read now (the diff, the default branch, the repository). */
  problem: string | null;
  /** The files the branch changed against the default branch, deleted ones left out. */
  files: readonly FileCheck[];
  /** The findings the editor holds for those files, on every line. */
  findings: readonly Finding[];
  /** A finding on a line the branch did not change: said apart, since the editor does not show it by default. */
  isOlder(f: Finding): boolean;
}

/** PASS only when every changed file the editor can check was checked as it is now and nothing in them blocks. */
export function gateVerdict(i: GateInput): Verdict | null {
  if (!i.answer) return i.readProblem ? { kind: "not_checked", rule: null, pipelineConnected: false, why: i.readProblem } : null;
  const { gate: rule, pipelineConnected } = i.answer;
  // A rule is for the repository it was read for: never another's, and not before the open one is known.
  if (i.answer.repository.fullName.toLowerCase() !== i.repository?.toLowerCase()) {
    const why = i.repository === null ? "Valystrum has not said which repository this folder is yet" : `the gate rule Valystrum sent is for ${plainLabel(i.answer.repository.fullName, 80)}, not for ${plainLabel(i.repository, 80)}; Refresh findings reads it again`;
    return { kind: "not_checked", rule: null, pipelineConnected, why };
  }
  if (!rule) return { kind: "no_gate", pipelineConnected };
  const changed = new Set(i.files.map((f) => f.path));
  if (rule.mode === "report") return { kind: "report", rule, pipelineConnected, count: i.findings.filter((f) => changed.has(f.file) && blocks(f, rule.block)).length };
  if (i.problem) return { kind: "not_checked", rule, pipelineConnected, why: i.problem };
  // A file checked as it is now answers for itself whatever the others are: what blocks there blocks the pull request.
  const checked = new Set(i.files.filter((f) => f.state === "checked").map((f) => f.path));
  const blocking = i.findings.filter((f) => checked.has(f.file) && blocks(f, rule.block));
  if (blocking.length) return { kind: "blocked", rule, pipelineConnected, blocking, older: blocking.filter((f) => i.isOlder(f)).length };
  const why = waiting(i.files);
  if (why) return { kind: "not_checked", rule, pipelineConnected, why };
  return { kind: "pass", rule, pipelineConnected, noRules: i.files.filter((f) => f.state === "no_rules") };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const names = (l: readonly FileCheck[]) => `${l.slice(0, 3).map((f) => plainLabel(f.path, 80)).join(", ")}${l.length > 3 ? ` and ${l.length - 3} more` : ""}`;

/** Why the changed files are not all checked, as one sentence, or null when they are. */
function waiting(files: readonly FileCheck[]): string | null {
  const of = (s: FileState) => files.filter((f) => f.state === s);
  const parts: string[] = [];
  const checking = of("checking"), unchecked = of("unchecked"), notSent = of("not_sent");
  if (checking.length) parts.push(`${plural(checking.length, "changed file is", "changed files are")} being checked now (${names(checking)})`);
  if (unchecked.length) parts.push(`${plural(unchecked.length, "changed file has", "changed files have")} not been checked since ${unchecked.length === 1 ? "it" : "they"} changed (${names(unchecked)})`);
  if (notSent.length) parts.push(`${plural(notSent.length, "changed file is", "changed files are")} never sent from the editor: ${notSent.slice(0, 3).map((f) => `${plainLabel(f.path, 80)} (${f.why ?? "by your settings"})`).join(", ")}${notSent.length > 3 ? ` and ${notSent.length - 3} more` : ""}`);
  return parts.length ? `${parts.join("; ")}.` : null;
}

const SEVERITY_WORDS = (block: readonly Severity[]) => (block.length === 0 ? "nothing" : block.length === 1 ? block[0]! : `${block.slice(0, -1).join(", ")} and ${block.at(-1)}`);

/** "Blocks on critical and high, the rule of this repository's pipeline." */
export function ruleSentence(rule: GateRule): string {
  const from = rule.source === "repository" ? "the rule of this repository's pipeline" : "your organisation's default";
  if (rule.mode === "report") return `The pipeline reports ${SEVERITY_WORDS(rule.block)} and does not block (${from}).`;
  return rule.block.length ? `Blocks on ${SEVERITY_WORDS(rule.block)} (${from}).` : `Nothing blocks (${from}).`;
}

/** Said with every PASS: the editor sees less than the pipeline does. */
export const PASS_LIMIT = "The pipeline also reads the whole diff for secrets and other files the editor does not check, so this is a strong hint, not a promise.";

/** The status bar's words and the sentence that explains them. */
export function describeVerdict(v: Verdict, defaultBranch: string | null): { label: string; detail: string } {
  const against = defaultBranch ? ` against ${plainLabel(defaultBranch, 60)}` : "";
  const noPipeline = "pipelineConnected" in v && !v.pipelineConnected && v.kind !== "no_gate" ? " No pipeline is connected to this repository yet, so nothing checks a pull request until one is." : "";
  const rule = "rule" in v && v.rule ? ` ${ruleSentence(v.rule)}` : "";
  switch (v.kind) {
    case "no_gate": return { label: "no gate set", detail: "No gate is set for this repository: no pipeline is connected to it and your organisation has no default." };
    case "report": return { label: "report only", detail: `${plural(v.count, "finding", "findings")} in the files you changed${against} ${v.count === 1 ? "is" : "are"} at a severity the pipeline reports.${rule}${noPipeline}` };
    case "not_checked": return { label: "not checked", detail: `Not checked: ${v.why}${/[.!?]$/.test(v.why) ? "" : "."}${rule}${noPipeline}` };
    case "blocked": {
      const n = v.blocking.length, mine = n - v.older;
      const what = v.older === 0 ? `Blocked by ${plural(n, "finding", "findings")} on lines you changed.`
        : mine === 0 ? `Blocked by ${plural(n, "older finding", "older findings")} in files you changed.`
          : `Blocked by ${plural(n, "finding", "findings")}: ${mine} on lines you changed and ${plural(v.older, "older finding", "older findings")} in files you changed.`;
      return { label: "blocked", detail: `${what}${rule}${noPipeline}` };
    }
    case "pass": {
      const skipped = v.noRules.length ? ` Files the editor has no rules for: ${names(v.noRules)}.` : "";
      return { label: "pass", detail: `No blocking findings in the files the editor checks: every file you changed${against} is checked as it is now. ${PASS_LIMIT}${rule}${skipped}${noPipeline}` };
    }
  }
}

/** A short fingerprint of a text, to tell whether a file is still the text that was checked. Not a security measure: cyrb53. */
export function textHash(s: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${s.length}:${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}`;
}
