/**
 * Phase 2 seams. The platform's bill of materials and exception request endpoints do not exist yet, so nothing here
 * makes a request: these are the places a later wave plugs them in, and the feature check that keeps their view
 * hidden until the server says it can answer.
 *
 * The check is the contract version header. The server lists every version it serves in `Valystrum-Ide-Contract-Supported`;
 * a feature that needs a newer contract than the extension and the server both speak is simply unavailable. When the
 * platform ships contract 2, add its version to SPEAKS (contract.ts), fill in the two interfaces below, and the
 * view container `valystrum.bom` (package.json, `when: valystrum.bomAvailable`) appears.
 */
import type { IdeApi } from "./api.ts";

export type Phase2Feature = "billOfMaterials" | "exceptionRequests";

/** The first contract version that carries each feature. Phase 2 is not in version 1. */
export const FEATURE_MIN_CONTRACT: Record<Phase2Feature, number> = { billOfMaterials: 2, exceptionRequests: 2 };

export function supports(api: Pick<IdeApi, "contract">, feature: Phase2Feature): boolean {
  const v = api.contract();
  return v !== null && v >= FEATURE_MIN_CONTRACT[feature];
}

/** Thrown by a seam that is called before the platform has the endpoint. A caller checks `supports` first. */
export class NotAvailable extends Error {
  readonly feature: Phase2Feature;
  constructor(feature: Phase2Feature) {
    super(`${feature} needs a newer Valystrum than this one`);
    this.name = "NotAvailable";
    this.feature = feature;
  }
}

/** The bill of materials of a repository (AI and cryptography inventories). Shape to be fixed with the platform's contract 2. */
export interface BillOfMaterialsApi {
  read(repo: string, branch: string | null, signal?: AbortSignal): Promise<unknown>;
}

/** A request to mark a finding a false positive or accept its risk. The editor asks; an assessor decides in Valystrum. */
export interface ExceptionRequestApi {
  request(p: { findingId: string; kind: "false_positive" | "accepted_risk"; reason: string }, signal?: AbortSignal): Promise<unknown>;
}

/** The seams, not yet wired: they refuse, whatever the server says, until the endpoints are written in. */
export function phase2(): { billOfMaterials: BillOfMaterialsApi; exceptionRequests: ExceptionRequestApi } {
  return {
    billOfMaterials: { read: async () => { throw new NotAvailable("billOfMaterials"); } },
    exceptionRequests: { request: async () => { throw new NotAvailable("exceptionRequests"); } },
  };
}
