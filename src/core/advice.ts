/**
 * How to fix a finding: what the finding itself says, with Valystrum's own advice for its rule where the session offers it
 * (`GET /api/ide/advice`, ADR-0227; only the rule id is sent). Everything shown is escaped text on a page that runs no
 * script (core/explain.ts: page). It runs the extension's own commands only, with arguments the extension writes: its Fix
 * with my assistant button (`assistant`) and, where the session offers feedback, its thumbs-down link (`feedback`); the
 * panel allows those commands and no other. The other link is the finding's page, already checked by the caller to be on
 * the server the person signed in to.
 */
import type { ApiResult, Failure } from "./api.ts";
import type { IdeAdvice } from "./contract.ts";
import { escapeHtml, page } from "./explain.ts";
import { describeProvenance, type Finding } from "./model.ts";

/** The advice of each rule asked for, kept in memory. A failure is not kept, so the next look asks again. */
export class AdviceBook {
  private readonly memory = new Map<string, IdeAdvice | null>();
  private readonly read: (rule: string) => Promise<ApiResult<{ advice: IdeAdvice | null }>>;
  constructor(read: AdviceBook["read"]) { this.read = read; }

  forget(): void { this.memory.clear(); }

  async of(rule: string): Promise<{ advice: IdeAdvice | null; failure?: Failure }> {
    const known = this.memory.get(rule);
    if (known !== undefined) return { advice: known };
    const r = await this.read(rule);
    if (!r.ok) return { advice: null, failure: r.failure };
    if (!("data" in r)) return { advice: null };
    this.memory.set(rule, r.data.advice);
    return { advice: r.data.advice };
  }
}

const section = (heading: string, ...texts: string[]): string => {
  const body = [...new Set(texts.map((t) => t.trim()).filter(Boolean))].map((t) => `<pre>${escapeHtml(t)}</pre>`).join("\n");
  return body ? `<h3>${escapeHtml(heading)}</h3>\n${body}` : "";
};
const example = (heading: string, code: string): string => (code.trim() ? `<h3>${escapeHtml(heading)}</h3>\n<pre class="code">${escapeHtml(code.trimEnd())}</pre>` : "");

/** The scanner's hint for a rule with no fix of its own (the platform's GENERIC_SAST_HINT): it says nothing about how. */
const GENERIC_HINT = "Review the flagged expression against the rule guidance";

export function adviceHtml(f: Finding, advice: IdeAdvice | null, o: { note: string | null; link: string | null; assistant?: string; feedback?: string }): string {
  return page("How to fix", [
    `<h2>${escapeHtml(f.title || f.ruleId)}</h2>`,
    `<p class="where">${escapeHtml(`${f.file}:${f.line}, ${f.severity} severity, ${describeProvenance(f.provenance)}`)}</p>`,
    o.note ? `<p class="notice">${escapeHtml(o.note)}</p>` : "",
    section("What was found", f.message, advice?.what ?? ""),
    section("Why it matters", advice?.why ?? ""),
    section("How to fix it", advice?.fix ?? "", f.fix.startsWith(GENERIC_HINT) ? "" : f.fix),
    example("Bad example", advice?.bad ?? ""),
    example("Good example", advice?.good ?? ""),
    `<p class="meta">${escapeHtml([f.cwe, `Rule ${f.ruleId}`].filter(Boolean).join(". "))}</p>`,
    o.assistant ? `<p><a href="${escapeHtml(o.assistant)}">Fix with my assistant</a></p>` : "",
    o.feedback ? `<p><a href="${escapeHtml(o.feedback)}">This finding or its advice is wrong</a></p>` : "",
    o.link ? `<p><a href="${escapeHtml(o.link)}">Open in Valystrum</a></p>` : "",
  ].filter(Boolean).join("\n"));
}
