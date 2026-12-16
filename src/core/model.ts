/**
 * The finding model: what the editor shows, built from the two things Valystrum answers (the repository's findings
 * from its last CI scan, and the preview of a saved file), with the severity mapping and the rule that decides which
 * of the two a file shows. No editor imports.
 */
import type { IdeFindings, IdePreviewFinding, IdeRegisterRow, IdeScan, IdeSite } from "./contract.ts";

export type Severity = "critical" | "high" | "medium" | "low";
export const SEVERITIES: readonly Severity[] = ["critical", "high", "medium", "low"];
const RANK: Record<Severity, number> = { critical: 3, high: 2, medium: 1, low: 0 };

/** Valystrum's four levels, case-insensitively. A word this version does not know is shown as low rather than hidden or raised. */
export function normaliseSeverity(s: string): Severity {
  const v = s.trim().toLowerCase();
  return v === "critical" || v === "high" || v === "medium" ? v : "low";
}

/** Plan section 4: critical and high are errors, medium a warning, low information. */
export type Level = "error" | "warning" | "information";
export const levelOf = (s: Severity): Level => (s === "critical" || s === "high" ? "error" : s === "medium" ? "warning" : "information");
export const atLeast = (s: Severity, min: Severity) => RANK[s] >= RANK[min];
export const compareSeverity = (a: Severity, b: Severity) => RANK[b] - RANK[a];

export interface Register {
  id: string;
  number: number | null;
  status: string;
  reason: string;
  reviewAt: string | null;
  deadline: string | null;
  overdue: boolean;
  url: string;
}

/** Where a finding comes from, said in the editor on every one of them. */
export type Provenance =
  | { kind: "ci"; commitSha: string; scannedAt: string; branch: string; otherBranch: boolean }
  | { kind: "preview"; at: number; cached: boolean; ciCommit: string | null };

export interface Finding {
  /** Stable within a model: origin, rule, file and the line it had when it was read. */
  key: string;
  kind: "sast" | "iac" | "secret";
  ruleId: string;
  title: string;
  message: string;
  severity: Severity;
  /** Repository-relative, forward slashes. */
  file: string;
  /** 1-based. */
  line: number;
  endLine: number | null;
  /** 1-based, as the scanner reports them; null when it gave none. */
  column: number | null;
  endColumn: number | null;
  cwe: string | null;
  fix: string;
  suppressed: boolean;
  register: Register | null;
  provenance: Provenance;
  /** The line has been edited since the findings were read, so its place is a guess. */
  moved: boolean;
}

export interface Context {
  asset: IdeFindings["asset"];
  controls: IdeFindings["controls"];
}

const fromRegister = (r: IdeRegisterRow | null): Register | null => (r ? { ...r } : null);

export function ciFindings(d: IdeFindings): Finding[] {
  const prov: Provenance = d.scan
    ? { kind: "ci", commitSha: d.scan.commitSha, scannedAt: d.scan.scannedAt, branch: d.scan.branch, otherBranch: d.otherBranch }
    : { kind: "ci", commitSha: "", scannedAt: "", branch: d.repository.defaultBranch, otherBranch: d.otherBranch };
  const sites = d.findings.map((s: IdeSite): Finding => ({
    key: `ci:${s.ruleId}:${s.file}:${s.line}`,
    kind: s.kind, ruleId: s.ruleId, title: s.title, message: s.message, severity: normaliseSeverity(s.severity),
    file: s.file, line: Math.max(1, s.line), endLine: s.endLine, column: s.column, endColumn: s.endColumn,
    cwe: s.cwe, fix: s.fix, suppressed: s.suppressed, register: fromRegister(s.finding), provenance: prov, moved: false,
  }));
  const secrets = d.secrets.map((s): Finding => ({
    key: `ci:secret:${s.type}:${s.file}:${s.line}`,
    kind: "secret", ruleId: `secret.${s.type}`, title: `Secret: ${s.type}`,
    message: "A secret of this kind is in this file. Remove it from the code and rotate it. Valystrum never shows its value.",
    severity: normaliseSeverity(s.severity), file: s.file, line: Math.max(1, s.line), endLine: null, column: null, endColumn: null,
    cwe: null, fix: "", suppressed: s.fixture || (s.finding?.status === "false_positive" || s.finding?.status === "accepted_risk"),
    register: fromRegister(s.finding), provenance: prov, moved: false,
  }));
  return [...sites, ...secrets];
}

/** Statuses that make a finding quiet in the editor: it is decided, with a reason, in Valystrum. */
export const QUIET_STATUSES: readonly string[] = ["false_positive", "accepted_risk", "resolved"];
export const isQuiet = (f: Finding) => f.suppressed || (f.register !== null && QUIET_STATUSES.includes(f.register.status));

/**
 * The preview of one file as findings. Each is matched to a finding CI already holds for the same rule in the same file
 * whose line had the same text in the commit CI scanned (white space around it ignored), so the platform's context
 * (deadline, the reason for an accepted risk) comes with it and the finding moves to where the saved file has it now: a
 * moved line keeps its status, a changed line comes back as new. A finding over several lines (line to endLine) matches
 * only when every one of its lines is the same. Identical lines are paired one to one, nearest line first; one more copy
 * than CI knows comes back as new. Without both texts nothing is carried over, and every finding the server did not
 * match itself is new. A finding the server matched to one it holds (`p.finding`, an accepted risk or a false positive
 * decided in Valystrum) keeps that status without any text: only the editor's own carry-over needs both texts. This is
 * the re-anchoring of plan section 4, item 3.
 *
 * `file.text` is the text that was checked; `earlier(f)` is the text of a CI finding's lines in the commit CI scanned
 * (lineSpan), read through git (repo-controller.ts), or undefined when that commit is not on this machine.
 */
export function previewFindings(file: { path: string; findings: IdePreviewFinding[]; text?: string }, at: number, cached: boolean, ci: Finding[], ciCommit: string | null, earlier: (f: Finding) => string[] | undefined = () => undefined): Finding[] {
  const free = ci.filter((f) => f.file === file.path);
  const now = file.text?.split(/\r?\n/);
  const same = (a: string[], b: string[] | undefined) => b !== undefined && a.length === b.length && a.every((t, k) => t.trim() === b[k]!.trim());
  const pairs: Array<{ i: number; f: Finding; d: number }> = [];
  file.findings.forEach((p, i) => {
    const t = now && lineSpan(now, p.line, p.endLine);
    if (t) for (const f of free) if (f.ruleId === p.ruleId && same(t, earlier(f))) pairs.push({ i, f, d: Math.abs(f.line - p.line) });
  });
  const match = new Map<number, Finding>();
  const used = new Set<Finding>();
  for (const { i, f } of pairs.sort((a, b) => a.d - b.d)) if (!match.has(i) && !used.has(f)) { match.set(i, f); used.add(f); }
  const out: Finding[] = [];
  for (const [i, p] of file.findings.entries()) {
    let register: Register | null = match.get(i)?.register ?? null;
    if (!register && p.finding) {
      // Not paired by line (a secret is named differently by the two scans): CI's finding of the same register row still
      // says its deadline, and its decision's reason and review date while the status is the one they were given for.
      const held = free.find((f) => f.register?.id === p.finding!.id)?.register;
      const decided = held?.status === p.finding.status ? held : undefined;
      register = { id: p.finding.id, number: p.finding.number, status: p.finding.status, reason: decided?.reason ?? "", reviewAt: decided?.reviewAt ?? null, deadline: held?.deadline ?? null, overdue: held?.overdue ?? false, url: p.finding.url };
    }
    out.push({
      key: `preview:${p.ruleId}:${file.path}:${p.line}`,
      kind: p.kind, ruleId: p.ruleId, title: p.title, message: p.message, severity: normaliseSeverity(p.severity),
      file: file.path, line: Math.max(1, p.line), endLine: p.endLine, column: p.column, endColumn: p.endColumn,
      cwe: p.cwe, fix: p.fix, suppressed: p.suppressed, register,
      provenance: { kind: "preview", at, cached, ciCommit }, moved: false,
    });
  }
  return out;
}

/** The lines `line` to `endLine` (1-based, inclusive; one line when endLine is null or before line), or undefined when they are not all in `lines`. */
export function lineSpan(lines: string[], line: number, endLine: number | null): string[] | undefined {
  const end = endLine !== null && endLine > line ? endLine : line;
  return line >= 1 && end <= lines.length ? lines.slice(line - 1, end) : undefined;
}

/** Text from the server (an organisation's name) shown as a label: control and formatting characters removed, spaces collapsed, cut to `max`. */
export function plainLabel(s: string, max = 60): string {
  const t = s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/**
 * The text of a notification. The editor turns `[label](command:...)` in one into a link that runs the command, and part
 * of a sentence can come from the server or a third party behind it, so every notification is plain words: a label, at
 * most 300 characters, with every `](` broken up.
 */
export const noticeText = (s: string): string => plainLabel(s, 300).replace(/\]\(/g, "] (");

// ── Where a finding sits in the editor ───────────────────────────────────────

/** A column past any real line: the editor clamps it to the end of the line. */
export const END_OF_LINE = 10_000;

export interface Place { startLine: number; startChar: number; endLine: number; endChar: number }

/** `codePoints` code points into `text`, as UTF-16 code units. Past the end of the text the rest is added one for one, so the editor clamps it. */
export function utf16Offset(text: string, codePoints: number): number {
  let units = 0;
  let left = codePoints;
  while (left > 0 && units < text.length) { units += text.codePointAt(units)! > 0xffff ? 2 : 1; left--; }
  return units + left;
}

/**
 * A finding's place as the editor counts it: lines and characters from 0, the end not included.
 *
 * The platform passes the scanner's lines and columns on (sast/server.py `position`; Opengrep's `start` and `end`), and
 * they are SARIF's: `line` and `column` count from 1, `endLine` is the last line of the match and `endColumn` is the
 * column of the first character AFTER it (SARIF 3.30.5 to 3.30.8; the platform's own SARIF output writes them to
 * `region.startLine/startColumn/endLine/endColumn` as they are). The editor counts from 0, and its range end is also the
 * first position after the range. So the start moves down by one and so does the end, and nothing else: a match of
 * `eval(x)` that starts at column 1 and has endColumn 8 is the range 0 to 7.
 *
 * The platform's columns count Unicode code points (sast/server.py converts Opengrep's byte columns, and its SARIF declares
 * `columnKind: "unicodeCodePoints"`), and the editor counts UTF-16 code units: a character outside the Basic Multilingual
 * Plane (an emoji) is one code point and two units. So when the line's text is given, each column is converted on the
 * line it sits on. A column past the end of the line stays past it and the editor clamps it; without the text (a file that
 * is not open) the numbers are used as they are, which is exact for a line without such a character before the match.
 *
 * Without a column the whole line (or lines) is marked. An end that would not be after the start is made one character
 * long, so the squiggle is never empty.
 */
export function placeOf(f: Pick<Finding, "line" | "endLine" | "column" | "endColumn">, lineText?: (line: number) => string | undefined): Place {
  const startLine = Math.max(0, f.line - 1);
  const endLine = Math.max(startLine, (f.endLine ?? f.line) - 1);
  if (f.column === null || f.column < 1) return { startLine, startChar: 0, endLine, endChar: END_OF_LINE };
  const units = (line: number, codePoints: number) => { const t = lineText?.(line); return t === undefined ? codePoints : utf16Offset(t, codePoints); };
  const startChar = units(startLine, f.column - 1);
  const endChar = f.endColumn !== null && f.endColumn >= 1 ? units(endLine, f.endColumn - 1) : END_OF_LINE;
  return { startLine, startChar, endLine, endChar: endLine === startLine ? Math.max(endChar, startChar + 1) : endChar };
}

// ── Edits ────────────────────────────────────────────────────────────────────

export interface Edit { startLine: number; startChar: number; endLine: number; endChar: number; text: string }

/** Keeps a finding on its line while the file is edited: lines above it add or remove lines, an edit on it makes its place a guess. */
export function shiftFinding(f: Finding, e: Edit): Finding {
  const added = (e.text.match(/\n/g) ?? []).length;
  const delta = added - (e.endLine - e.startLine);
  if (delta === 0 && e.startLine === e.endLine && f.line !== e.startLine) return f;
  if (f.line > e.endLine) return delta === 0 ? f : { ...f, line: f.line + delta, endLine: f.endLine === null ? null : f.endLine + delta };
  if (f.line < e.startLine) return f;
  // Whole lines inserted in front of this one, or whole lines above it replaced or removed (an edit that ends at the start
  // of its line): it moved, it was not edited.
  if (f.line === e.endLine && e.startChar === 0 && e.endChar === 0 && (e.text === "" || e.text.endsWith("\n"))) {
    return delta === 0 ? f : { ...f, line: f.line + delta, endLine: f.endLine === null ? null : f.endLine + delta };
  }
  return f.moved ? f : { ...f, moved: true };
}

/**
 * The finding a person chose, in the file's findings as they are now: the same one (its key), else the same rule of the
 * same kind in the same file at the nearest line (a check of the saved file gives findings new keys), else null.
 */
export function resolveFinding(list: readonly Finding[], wanted: Pick<Finding, "key" | "kind" | "ruleId" | "file" | "line">): Finding | null {
  const same = list.find((x) => x.key === wanted.key);
  if (same) return same;
  let best: Finding | null = null;
  for (const x of list) {
    if (x.kind === wanted.kind && x.ruleId === wanted.ruleId && x.file === wanted.file && (!best || Math.abs(x.line - wanted.line) < Math.abs(best.line - wanted.line))) best = x;
  }
  return best;
}

/** The line a CI finding had in the commit CI scanned (the last part of its key, ciFindings), before the editor moved it with edits. */
export const scannedLine = (f: Pick<Finding, "key">): number => Number(f.key.slice(f.key.lastIndexOf(":") + 1));

// ── Describing a finding ─────────────────────────────────────────────────────

const STATUS_WORDS: Record<string, string> = {
  open: "open", acknowledged: "acknowledged", in_remediation: "being fixed", resolved: "resolved", false_positive: "false positive", accepted_risk: "accepted risk",
};

export const shortSha = (sha: string) => sha.slice(0, 7);

export function describeProvenance(p: Provenance): string {
  if (p.kind === "preview") {
    return p.ciCommit ? `checked from your saved file, CI scan commit ${shortSha(p.ciCommit)} for the record` : "checked from your saved file";
  }
  if (!p.commitSha) return "last CI scan";
  const base = `last CI scan, commit ${shortSha(p.commitSha)}`;
  return p.otherBranch ? `${base} (the default branch: this branch has no scan yet)` : base;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function describeDeadline(iso: string | null, now: number): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const days = Math.round((t - now) / 86_400_000);
  if (days === 0) return "due today";
  return days > 0 ? `due in ${plural(days, "day", "days")}` : `${plural(-days, "day", "days")} overdue`;
}

export function describeStatus(r: Register): string {
  const word = STATUS_WORDS[r.status] ?? r.status.replace(/_/g, " ");
  const until = r.reviewAt && !Number.isNaN(Date.parse(r.reviewAt)) ? ` until ${new Date(r.reviewAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}` : "";
  return `${word}${until}${r.reason ? `: ${r.reason}` : ""}`;
}

// ── Order, exposure and deadline ─────────────────────────────────────────────

export interface Urgency { severity: Severity; kev: boolean; deadline: string | null }

/** A code finding carries no known exploited mark: only package advisories do. */
export const urgencyOf = (f: Finding): Urgency => ({ severity: f.severity, kev: false, deadline: f.register?.deadline ?? null });

/** Severity first, then known exploited, then the earlier deadline; no deadline last. */
export function byUrgency(a: Urgency, b: Urgency): number {
  const due = (d: string | null) => (d ? Date.parse(d) || Infinity : Infinity);
  const x = due(a.deadline), y = due(b.deadline);
  return compareSeverity(a.severity, b.severity) || Number(b.kev) - Number(a.kev) || (x === y ? 0 : x < y ? -1 : 1);
}

/** "internet-facing", "business critical" (businessImpact "critical"), both joined by " and ", or null. */
export function exposureOf(asset: Context["asset"] | null | undefined): string | null {
  const words = [asset?.internetFacing ? "internet-facing" : "", asset?.businessImpact === "critical" ? "business critical" : ""].filter(Boolean);
  return words.length ? words.join(" and ") : null;
}

/** "overdue" when the register says so, else describeDeadline's words; null when quiet or without a register row. */
export function deadlineNote(f: Finding, now = Date.now()): string | null {
  if (!f.register || isQuiet(f)) return null;
  return f.register.overdue ? "overdue" : describeDeadline(f.register.deadline, now);
}

export interface HoverModel {
  title: string;
  severity: Severity;
  origin: string;
  message: string;
  fix: string;
  cwe: string | null;
  /** The platform's context, one fact per line. */
  context: string[];
  link: string | null;
  linkLabel: string;
}

/** `control`, when given (not undefined), is the Control line in place of the repository's list; null for none. */
export function hoverModel(f: Finding, ctx: Context | null, now = Date.now(), control?: string | null): HoverModel {
  const lines: string[] = [];
  if (ctx?.asset) {
    lines.push(`Asset: ${ctx.asset.name}`);
    lines.push(ctx.asset.internetFacing ? "Faces the internet" : "Not internet-facing");
    if (ctx.asset.attackPaths > 0) lines.push(`On ${plural(ctx.asset.attackPaths, "attack path", "attack paths")}${ctx.asset.topAttackPath ? ` (most likely: ${ctx.asset.topAttackPath.name})` : ""}`);
    lines.push(`Business impact: ${ctx.asset.businessImpact}`);
  }
  if (control !== undefined) { if (control) lines.push(control); }
  else if (ctx?.controls.length) lines.push(`Control: ${ctx.controls.map((c) => c.framework ? `${c.code} (${c.framework})` : c.code).join(", ")}`);
  if (f.register) {
    const due = describeDeadline(f.register.deadline, now);
    if (due && !isQuiet(f)) lines.push(due.charAt(0).toUpperCase() + due.slice(1));
    lines.push(`Status: ${describeStatus(f.register)}`);
  }
  return {
    title: f.title || f.ruleId,
    severity: f.severity,
    origin: describeProvenance(f.provenance),
    message: f.message,
    fix: f.fix,
    cwe: f.cwe,
    context: lines,
    link: f.register?.url ?? null,
    linkLabel: "Open in Valystrum",
  };
}

/** How long ago, for "offline since" and "last checked". */
export function since(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return "less than a minute ago";
  const m = Math.round(s / 60);
  if (m < 60) return `${plural(m, "minute", "minutes")} ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${plural(h, "hour", "hours")} ago`;
  return `${plural(Math.round(h / 24), "day", "days")} ago`;
}

export type { IdeScan };
