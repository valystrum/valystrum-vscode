/**
 * Which control a finding relates to, from the organisation's controls table (`GET /api/ide/controls`). The table carries
 * its own matching, so a stored finding and a local check get one label. No editor imports.
 */
import type { ControlRef, IdeControls } from "./contract.ts";

/** The first matching row's controls ([] when the organisation holds none, or no row matches); null without a table. */
export function controlsOf(table: IdeControls | null, f: { kind: "sast" | "iac" | "secret" | "package"; ruleId: string; cwe: string | null }): ControlRef[] | null {
  if (!table) return null;
  const row = table.rows.find((r) => r.kinds.includes(f.kind) || r.rulePrefixes.some((p) => f.ruleId.startsWith(p)) || (f.cwe !== null && r.cwes.includes(f.cwe)));
  return row?.controls ?? [];
}

/** The Control line: the organisation's own controls, or the repository's list where it has none; null when neither. */
export function controlLine(own: ControlRef[] | null, repository: readonly ControlRef[]): string | null {
  const list = own?.length ? own : repository;
  return list.length ? `Control: ${list.map((c) => `${c.code} ${c.title}${c.framework ? ` (${c.framework})` : ""}`).join("; ")}` : null;
}
