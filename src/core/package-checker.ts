/**
 * Vulnerable packages of a manifest, asked of Valystrum by name and version only (never code), with a memory so that a
 * lock file that did not change costs no request, and bounded so that a huge one cannot use up the person's ten checks a
 * minute: at most 2,000 distinct packages of one file are checked, 500 to a request.
 */
import type { ApiResult } from "./api.ts";
import { LIMITS, type IdePackages } from "./contract.ts";
import { PACKAGES_PER_FILE_MAX, distinct, packageKey, type PackageRef } from "./packages.ts";

export type Advisory = IdePackages["vulnerable"][number]["advisories"][number];

export interface PackageFinding { ref: PackageRef; advisories: Advisory[] }

export interface PackageCheckResult {
  findings: PackageFinding[];
  /** Ecosystems Valystrum could not answer: shown as "not checked", never as clean. */
  unanswered: string[];
  /** How many distinct packages were not checked because of the per-file bound. */
  skipped: number;
  /** Set when a request was refused or failed: what was answered is returned, the rest waits for the next check. */
  incomplete: { reason: "rate_limited" | "offline" | "refused"; retryAfterSec?: number; message: string } | null;
}

const TTL_MS = 6 * 3_600_000;
const MAX_ENTRIES = 20_000;

export class PackageChecker {
  private readonly memory = new Map<string, { at: number; advisories: Advisory[] | null }>();
  private readonly unansweredMemory = new Map<string, number>();
  private readonly api: { packages(body: { packages: Array<{ ecosystem: string; name: string; version: string }> }, signal?: AbortSignal): Promise<ApiResult<IdePackages>> };
  private readonly now: () => number;

  constructor(api: PackageChecker["api"], now: () => number = Date.now) {
    this.api = api;
    this.now = now;
  }

  forget(): void { this.memory.clear(); this.unansweredMemory.clear(); }

  /** What the last check answered for this package, without asking again. */
  advisoriesOf(ref: PackageRef): Advisory[] { return this.memory.get(packageKey(ref))?.advisories ?? []; }

  async check(refs: readonly PackageRef[], signal?: AbortSignal): Promise<PackageCheckResult> {
    const all = distinct(refs);
    const wanted = all.slice(0, PACKAGES_PER_FILE_MAX);
    const skipped = all.length - wanted.length;
    const now = this.now();
    const unknown = wanted.filter((p) => { const m = this.memory.get(packageKey(p)); return !m || now - m.at > TTL_MS; });
    let incomplete: PackageCheckResult["incomplete"] = null;

    for (let i = 0; i < unknown.length && !incomplete; i += LIMITS.packages) {
      const chunk = unknown.slice(i, i + LIMITS.packages);
      const r = await this.api.packages({ packages: chunk }, signal);
      if (!r.ok) {
        incomplete = r.failure.kind === "rate_limited" ? { reason: "rate_limited", retryAfterSec: r.failure.retryAfterSec, message: r.failure.message }
          : r.failure.kind === "offline" || r.failure.kind === "timeout" || r.failure.kind === "unavailable" ? { reason: "offline", message: r.failure.message }
          : r.failure.kind === "cancelled" ? { reason: "offline", message: r.failure.message }
          : { reason: "refused", message: r.failure.message };
        break;
      }
      if ("notModified" in r) continue;
      const bad = new Map(r.data.vulnerable.map((v) => [packageKey(v), v.advisories]));
      const unanswered = new Set(r.data.unanswered.map((e) => e.toLowerCase()));
      for (const p of chunk) {
        if (unanswered.has(p.ecosystem.toLowerCase())) { this.unansweredMemory.set(p.ecosystem, now); continue; }
        this.memory.set(packageKey(p), { at: now, advisories: bad.get(packageKey(p)) ?? null });
      }
      for (const e of r.data.unanswered) this.unansweredMemory.set(e, now);
    }
    if (this.memory.size > MAX_ENTRIES) {
      for (const k of [...this.memory.keys()].slice(0, this.memory.size - MAX_ENTRIES)) this.memory.delete(k);
    }

    const findings: PackageFinding[] = [];
    for (const ref of refs) {
      const m = this.memory.get(packageKey(ref));
      if (m?.advisories?.length) findings.push({ ref, advisories: m.advisories });
    }
    const unanswered = [...new Set(wanted.filter((p) => this.unansweredMemory.has(p.ecosystem)).map((p) => p.ecosystem))];
    return { findings, unanswered, skipped, incomplete };
  }
}

export function describeAdvisory(a: Advisory): string {
  const parts = [`${a.id} (${a.severity})`];
  if (a.fixedVersion) parts.push(`fixed in ${a.fixedVersion}`); else parts.push("no fixed version known");
  parts.push(a.kev === null ? "known exploited: not known here" : a.kev ? "KNOWN EXPLOITED (KEV)" : "not on the known exploited list");
  parts.push(a.epss === null ? "EPSS: not known here" : `EPSS ${Math.round(a.epss * 1000) / 10}%`);
  return parts.join(", ");
}

/** A package published to do harm: OSV's malware reports are the ids that start MAL-. */
export const isMalicious = (a: Pick<Advisory, "id">): boolean => a.id.startsWith("MAL-");

/** With changed lines only, a vulnerable package shows on a changed line only; a malicious one always. */
export function packageShown(advisories: readonly Advisory[], onlyChanged: boolean, lineChanged: boolean): boolean {
  return !onlyChanged || lineChanged || advisories.some(isMalicious);
}

/** The first words about a package: malicious, known exploited or vulnerable. */
export function packageHeadline(name: string, version: string, advisories: readonly Advisory[]): string {
  if (advisories.some(isMalicious)) return `${name} ${version} is malicious: remove it`;
  return `${name} ${version} is vulnerable${advisories.some((a) => a.kev === true) ? " and known exploited (CISA KEV)" : ""}`;
}

/** The highest severity among a package's advisories, for the underline's colour. */
export function worstSeverity(advisories: ReadonlyArray<{ severity: string }>): "critical" | "high" | "medium" | "low" {
  const order = ["critical", "high", "medium", "low"] as const;
  for (const s of order) if (advisories.some((a) => a.severity.trim().toLowerCase() === s)) return s;
  return "low";
}

/** The licence verdict for a package the repository's last SBOM knows, shown when the policy rates it medium or worse. */
export function licenceNote(known: ReadonlyArray<{ name: string; version: string; ecosystem: string; licence: { id: string; risk: string } }>, ref: PackageRef): string | null {
  const hit = known.find((k) => k.name.toLowerCase() === ref.name.toLowerCase() && k.version.replace(/^v/, "") === ref.version.replace(/^v/, "") && k.ecosystem.toLowerCase() === ref.ecosystem.toLowerCase());
  if (!hit) return null;
  const risk = hit.licence.risk.toLowerCase();
  if (risk !== "medium" && risk !== "high" && risk !== "critical") return null;
  return `Licence ${hit.licence.id || "not reported"}: ${risk} risk under your organisation's licence policy`;
}
