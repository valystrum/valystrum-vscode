/**
 * What the platform added to the editor door after the first three reads, and which of it this server can answer.
 *
 * The bill of materials view, the request to close a finding and Explain are all inside contract version 1: the platform
 * added them additively (ADR-0220 amendments of 2026-12-11, ADR-0222), so the contract header cannot tell an older Valystrum
 * from a newer one. `supports` therefore asks two things: does the server speak a contract at least as new as the feature's
 * (always true for version 1 today, and the check that decides when a feature ever needs version 2), and has a call for it
 * been answered "no such route" yet (an older Valystrum): after one such answer the feature is off for the session and
 * its menus and views are hidden.
 *
 * Explain is pinned to a contract that the platform build had not published when this was written (`POST /api/ide/explain`,
 * `{ findingId, repo? | remote? }` answering `{ explanation, provider, generatedAt }`; 404, 409 `ai_not_configured`, 429).
 * `test/unit/explain.test.ts` holds the extension to that, not to the platform's schema.
 */
import { obj, str, type Infer } from "./validate.ts";

export type Phase2Feature = "bom" | "exceptionRequests" | "explain";

/** The first contract version that carries each feature. All three are in version 1. */
export const FEATURE_MIN_CONTRACT: Record<Phase2Feature, number> = { bom: 1, exceptionRequests: 1, explain: 1 };

/** What a server that serves `contract` and has not answered "no such route" for `feature` can do. */
export function supports(api: { contract(): number | null; unavailable?: ReadonlySet<Phase2Feature> }, feature: Phase2Feature): boolean {
  const v = api.contract();
  return v !== null && v >= FEATURE_MIN_CONTRACT[feature] && !api.unavailable?.has(feature);
}

/** `POST /api/ide/explain`'s answer (pinned to the brief of v0.56.0, not yet to the platform's schema). */
export const explainData = obj({ explanation: str, provider: str, generatedAt: str });
export type IdeExplanation = Infer<typeof explainData>;

/** A refusal code only Explain has (409). Kept apart from the pinned contract's codes until the platform publishes it. */
export const EXPLAIN_ERROR_STATUS = { ai_not_configured: 409 } as const;
