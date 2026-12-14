/**
 * The bill of materials view's model: what the repository's last CI scan says about its packages, read from the findings
 * answer the editor already holds, and what the editor cannot show yet. Read only: nothing here approves, dismisses or
 * changes a row, and nothing is sent.
 *
 * Packages. The door answers the repository's packages that have a known problem, with their licence verdict and their
 * advisories (`findings.packages`, at most 500; `more.packages` counts the rest). It is not the whole bill of materials,
 * and the view says so.
 *
 * AI inventory. The platform keeps one (ADR-0221); the editor's door reads it through `GET /api/ide/ai-inventory`, and the
 * view lists it read only (src/core/ai-inventory.ts) where the session's features name "ai-inventory".
 */
import type { IdeFindings } from "./contract.ts";
import { normaliseSeverity, SEVERITIES, type Severity } from "./model.ts";

export const PACKAGES_NOTE = "Packages of the last CI scan that have a known vulnerability, with their licence verdict. The full bill of materials is in Valystrum.";

export interface BomPackage {
  name: string;
  version: string;
  ecosystem: string;
  licence: string;
  /** The platform's verdict under the organisation's licence policy, as it said it ("low", "medium", ...). */
  licenceRisk: string;
  worst: Severity;
  advisories: Array<{ cve: string; severity: Severity; fixedVersion: string; kev: boolean; epss: number | null }>;
}

export interface Bom {
  repository: string;
  /** The packages by ecosystem, ecosystems alphabetical, worst package first within one. */
  ecosystems: Array<{ ecosystem: string; packages: BomPackage[] }>;
  total: number;
  /** Packages the answer left out past its ceiling. */
  more: number;
  /** Packages with an advisory on the known exploited list. */
  exploited: number;
  /** Packages whose licence the policy rates medium or worse. */
  licenceConcerns: number;
}

const concern = (risk: string) => ["medium", "high", "critical"].includes(risk.trim().toLowerCase());

export function bomOf(d: IdeFindings): Bom {
  const packages: BomPackage[] = d.packages.map((p) => {
    const advisories = p.advisories.map((a) => ({ cve: a.cve, severity: normaliseSeverity(a.severity), fixedVersion: a.fixedVersion, kev: a.kev, epss: a.epss }));
    const worst = SEVERITIES.find((s) => advisories.some((a) => a.severity === s)) ?? "low";
    return { name: p.name, version: p.version, ecosystem: p.ecosystem, licence: p.licence.id, licenceRisk: p.licence.risk, worst, advisories };
  });
  const rank = (s: Severity) => SEVERITIES.indexOf(s);
  const byEco = new Map<string, BomPackage[]>();
  for (const p of packages) byEco.set(p.ecosystem || "other", [...(byEco.get(p.ecosystem || "other") ?? []), p]);
  return {
    repository: d.repository.fullName,
    ecosystems: [...byEco.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([ecosystem, list]) => ({
      ecosystem,
      packages: list.toSorted((a, b) => rank(a.worst) - rank(b.worst) || a.name.localeCompare(b.name)),
    })),
    total: packages.length,
    more: d.more.packages,
    exploited: packages.filter((p) => p.advisories.some((a) => a.kev)).length,
    licenceConcerns: packages.filter((p) => concern(p.licenceRisk)).length,
  };
}

/** A plain version: numbers and dots, so never a range, a pre-release or a word. */
export const PLAIN_VERSION = /^v?\d+(\.\d+)*$/;
export const bareVersion = (v: string) => v.replace(/^v(?=\d)/, "");
export const majorOf = (v: string) => bareVersion(v).split(".")[0]!;
export const compareVersions = (a: string, b: string) => bareVersion(a).localeCompare(bareVersion(b), "en", { numeric: true });
const distinctVersions = (list: readonly string[]) => [...new Set(list.map(bareVersion))].sort(compareVersions);

/** The one version that covers every fix given: all plain versions of one major line, the highest. Null when there is none. */
export function safeTarget(fixed: readonly string[]): string | null {
  const all = distinctVersions(fixed);
  return all.every((v) => PLAIN_VERSION.test(v)) && new Set(all.map(majorOf)).size === 1 ? all.at(-1)! : null;
}

/**
 * The fixes of a package's advisories as words. The highest one covers the others only when all are plain versions of one
 * major line: across majors (13.5.9 and 14.1.1) or with a pre-release, the higher one may still be open to the lower one's
 * advisory, so each is named.
 */
function fixWords(fixed: string[]): string {
  const all = distinctVersions(fixed);
  const one = safeTarget(all) ?? (all.length === 1 ? all[0]! : null);
  return one ? `fixed in ${one}` : `fixes differ by advisory: ${all.join(", ")}`;
}

/** One line for a package: its advisories and what the licence policy says. Plain text. */
export function describeBomPackage(p: BomPackage): string {
  const parts: string[] = [];
  if (p.advisories.length) {
    const fixes = p.advisories.map((a) => a.fixedVersion).filter(Boolean);
    const unfixed = p.advisories.filter((a) => !a.fixedVersion).length;
    parts.push(`${p.advisories.length} ${p.advisories.length === 1 ? "advisory" : "advisories"}, worst ${p.worst}`);
    if (p.advisories.some((a) => a.kev)) parts.push("known exploited");
    parts.push(fixes.length ? `${fixWords(fixes)}${unfixed ? `, ${unfixed} without a fix` : ""}` : "no fixed version known");
  }
  parts.push(`licence ${p.licence || "not reported"}${concern(p.licenceRisk) ? `: ${p.licenceRisk.trim().toLowerCase()} risk` : ""}`);
  return parts.join(", ");
}
