/**
 * "Check the fix": one file as it is in the editor, asked whether the rule of one finding still fires in it. An answer
 * that did not read the file, or may hide the rule, is "not checked", never "gone". No editor imports.
 */
import type { ApiResult } from "./api.ts";
import type { IdePreviewFinding, IdeScan } from "./contract.ts";
import { plainLabel, type Finding } from "./model.ts";

/** `oneFile`: an infrastructure file was checked alone, so a rule that needs other files of its folder may not fire. */
export type FixCheck = { kind: "gone"; oneFile?: true } | { kind: "still"; lines: number[]; silenced: boolean } | { kind: "not_checked"; why: string };

type Rule = Pick<Finding, "kind" | "ruleId">;
/** A secret of the last CI scan is `secret.<type>` here (model.ts); the check of a file answers `SECRET-<type>`. */
const ruleKey = (r: Rule) => (r.kind === "secret" ? r.ruleId.replace(/^secret\./, "SECRET-") : r.ruleId);
export function sameRule(f: Rule, p: Pick<IdePreviewFinding, "kind" | "ruleId">): boolean {
  return ruleKey(f) === ruleKey(p);
}

/** Why the answer says nothing about `path`, or null when the file was checked. */
export function notCheckedWhy(r: ApiResult<IdeScan>, path: string): string | null {
  if (!r.ok) return r.failure.message;
  const data = "data" in r ? r.data : null;
  if (data?.status === "delayed") return "Valystrum is busy: the check shares the scanner with saves. Try again in a moment.";
  if (data?.status === "unavailable") return "Valystrum's check is off or failed now.";
  return data?.files.find((x) => x.path === path)?.scanned ? null : "Valystrum could not read this file to the end.";
}

export function fixCheckOf(f: Rule, r: ApiResult<IdeScan>, path: string): FixCheck {
  const why = notCheckedWhy(r, path);
  if (why !== null) return { kind: "not_checked", why };
  const file = r.ok && "data" in r ? r.data.files.find((x) => x.path === path) : undefined;
  const matches = (file?.findings ?? []).filter((p) => sameRule(f, p));
  if (!matches.length) {
    // Valystrum drops a code finding on the line of a secret that is not silenced (one finding per line), so the rule may only be hidden.
    const hiding = f.kind === "secret" ? [] : (file?.findings ?? []).filter((p) => p.kind === "secret" && !p.suppressed).map((p) => p.line);
    if (hiding.length) return { kind: "not_checked", why: `A secret on line ${Math.min(...hiding)} hides code findings there.` };
    return f.kind === "iac" ? { kind: "gone", oneFile: true } : { kind: "gone" };
  }
  const loud = matches.filter((p) => !p.suppressed);
  const lines = [...new Set((loud.length ? loud : matches).map((p) => p.line))].sort((a, b) => a - b);
  return { kind: "still", lines, silenced: !loud.length };
}

export const FIX_CLOSES_NOTHING = "This closes nothing in Valystrum: the finding closes when CI scans the branch.";

/**
 * One sentence that always ends with FIX_CLOSES_NOTHING. A notice is cut at 300 characters (noticeText), so what comes
 * before is bounded here and the ending is never the part that is lost.
 */
export function describeFixCheck(c: FixCheck, rule: string, file: string): string {
  const what = plainLabel(rule);
  const where = plainLabel(file.slice(file.lastIndexOf("/") + 1));
  let head: string;
  if (c.kind === "gone") head = c.oneFile ? `${what} no longer fires in ${where}, checked as one file. CI checks it with the rest of its folder.` : `${what} no longer fires in ${where} as it is in the editor.`;
  else if (c.kind === "not_checked") head = `Not checked, ${what} in ${where}: ${c.why}`;
  else {
    const more = c.lines.length > 5 ? ` and ${c.lines.length - 5} more` : "";
    const on = `${c.lines.length === 1 ? "line" : "lines"} ${c.lines.slice(0, 5).join(", ")}${more}`;
    head = c.silenced ? `${what} still matches in ${where} on ${on}, silenced by a comment.` : `${what} still fires in ${where} on ${on}.`;
  }
  return `${plainLabel(/[.!?]$/.test(head) ? head : `${head}.`, 300 - FIX_CLOSES_NOTHING.length - 1)} ${FIX_CLOSES_NOTHING}`;
}
