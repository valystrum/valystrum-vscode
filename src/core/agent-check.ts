/**
 * The check an AI assistant in the editor may ask for: how often, and the answer it reads. The scanner is shared by the
 * whole platform, so the budget is small. No editor imports.
 */
import { LIMITS } from "./contract.ts";
import { plainLabel } from "./model.ts";

export const AGENT_CHECKS = { perWindow: 6, windowMs: 600_000, maxPaths: LIMITS.files } as const;

/** take(): one check at a time; 6 started in any 10 minutes. */
export class AgentBudget {
  private started: number[] = [];
  private running = false;
  private readonly now: () => number;

  constructor(now: () => number = Date.now) { this.now = now; }

  take(): { ok: true; release: () => void } | { ok: false; why: string } {
    if (this.running) return { ok: false, why: "A check is already running. Ask again when it has answered." };
    const t = this.now();
    this.started = this.started.filter((s) => t - s < AGENT_CHECKS.windowMs);
    if (this.started.length >= AGENT_CHECKS.perWindow) {
      const min = Math.ceil((this.started[0]! + AGENT_CHECKS.windowMs - t) / 60_000);
      return { ok: false, why: `At most ${AGENT_CHECKS.perWindow} checks in 10 minutes. Ask again in ${min} ${min === 1 ? "minute" : "minutes"}.` };
    }
    this.started.push(t);
    this.running = true;
    let released = false;
    return { ok: true, release: () => { if (!released) { released = true; this.running = false; } } };
  }
}

export interface AgentFile {
  path: string;
  state: "checked" | "not_checked" | "not_sent";
  why?: string;
  findings: Array<{ severity: string; title: string; ruleId: string; line: number; suppressed: boolean }>;
}

const STATE_WORDS = { checked: "checked", not_checked: "not checked", not_sent: "not sent" } as const;

/** Each file and its findings, then the verdict; "pass" only when every file asked was checked. */
export function agentAnswer(files: readonly AgentFile[], verdict: { kind: string; label: string; detail: string } | null): string {
  const lines: string[] = [];
  for (const f of files) {
    const n = f.findings.length;
    const after = f.state === "checked" ? `, ${n === 0 ? "no findings" : `${n} ${n === 1 ? "finding" : "findings"}`}` : f.why ? `: ${f.why}` : "";
    lines.push(`${plainLabel(f.path, LIMITS.pathChars)}: ${STATE_WORDS[f.state]}${after}`);
    // A title comes from the server: one line each, so none can pose as another line of the answer.
    for (const x of f.findings) lines.push(`- ${plainLabel(x.severity)}, line ${x.line}: ${plainLabel(x.title, 200)} (${plainLabel(x.ruleId, 200)})${x.suppressed ? ", silenced by a comment" : ""}`);
  }
  const all = files.length > 0 && files.every((f) => f.state === "checked");
  if (!verdict) lines.push("Merge gate: no verdict, this Valystrum offers no gate here.");
  else if (verdict.kind === "pass" && !all) lines.push("Merge gate: not checked. Not every file asked about was checked.");
  else lines.push(`Merge gate: ${verdict.label}. ${verdict.detail}`.trim());
  return lines.join("\n");
}
