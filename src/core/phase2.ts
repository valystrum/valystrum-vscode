/**
 * What the platform added to the editor door after the first three reads, and which of it this server can answer.
 *
 * The bill of materials view, the request to close a finding, Explain and the AI inventory read are all inside contract
 * version 1: the platform added them additively (ADR-0220 amendments of 2026-12-11, ADR-0222, ADR-0224), so the contract
 * header cannot tell an older Valystrum from a newer one. `supports` therefore asks three things: does the server speak a
 * contract at least as new as the feature's (always true for version 1 today, and the check that decides when a feature
 * ever needs version 2); does the session's own list of features (`GET /api/ide/session`, `features`) name it, when the
 * platform sent such a list (a plan or an AI provider can be missing); and has a call for it been answered "no such route"
 * yet (an older Valystrum, which sends no list): after one such answer the feature is off for the session and its menus and
 * views are hidden. A missing list means the platform did not say, so the extension probes as it did before. Advice, the
 * gate, the controls table and feedback are the exception: they are asked only when the list names them.
 */
import type { IdeFeature } from "./contract.ts";

export type Phase2Feature = "bom" | "exceptionRequests" | "explain" | "aiInventory" | "cryptoInventory" | "advice" | "gate" | "controls" | "feedback";

/** The first contract version that carries each feature. All are in version 1. */
export const FEATURE_MIN_CONTRACT: Record<Phase2Feature, number> = { bom: 1, exceptionRequests: 1, explain: 1, aiInventory: 1, cryptoInventory: 1, advice: 1, gate: 1, controls: 1, feedback: 1 };

/** The name the platform gives each feature in the session's `features` list. */
export const PLATFORM_FEATURE: Record<Phase2Feature, IdeFeature> = { bom: "bom", exceptionRequests: "exceptions", explain: "explain", aiInventory: "ai-inventory", cryptoInventory: "crypto-inventory", advice: "advice", gate: "gate", controls: "controls", feedback: "feedback" };

/** Features never probed: without a list that names them they are off (for the gate, anything else would be a guess). */
const LISTED_ONLY: ReadonlySet<Phase2Feature> = new Set(["advice", "gate", "controls", "feedback"]);

/** What a server that serves `contract`, lists `feature` (when it lists any) and has not answered "no such route" for it can do. */
export function supports(api: { contract(): number | null; unavailable?: ReadonlySet<Phase2Feature>; features?: readonly IdeFeature[] | null }, feature: Phase2Feature): boolean {
  const v = api.contract();
  if (api.features && !api.features.includes(PLATFORM_FEATURE[feature])) return false;
  if (LISTED_ONLY.has(feature) && !api.features) return false;
  return v !== null && v >= FEATURE_MIN_CONTRACT[feature] && !api.unavailable?.has(feature);
}

/** How long a session answer without advice stands before the poll asks again. */
export const SESSION_REREAD_MS = 5 * 60_000;

/** The list was never read, or is from before the platform offered advice: worth asking again, but not on every focus. */
export const sessionStale = (features: readonly IdeFeature[] | null, readAt: number, now = Date.now()): boolean =>
  !features?.includes("advice") && now - readAt >= SESSION_REREAD_MS;
