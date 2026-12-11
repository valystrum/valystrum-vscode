/**
 * Asking to close a finding (ADR-0222). The editor sends a finding's identity, a kind and the person's reason, and reads
 * back the state of the person's own requests with the assessors' answers. It never decides, approves, rejects or
 * withdraws: the door has no route for that, and nothing here would call one. No code and no path is sent: the reason is
 * the person's own words.
 */
import type { ApiResult, Failure } from "./api.ts";
import type { ExceptionRequestBody, IdeException, IdeExceptions, RepoRef } from "./contract.ts";
import { LIMITS } from "./contract.ts";
import { plainLabel } from "./model.ts";

export type ExceptionKind = IdeException["kind"];

export const KIND_LABEL: Record<ExceptionKind, string> = { false_positive: "a false positive", accepted_risk: "an accepted risk" };

/** The platform refuses a reason that starts with its own words (reserved-notes.ts), with invisible characters ignored. */
const RESERVED = /^\s*(?:auto-created|escalated by sys-)/i;
const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF]/g;

export type ReasonCheck = { ok: true; reason: string } | { ok: false; message: string };

/** The reason as it will be sent, or the sentence that says what to change. Checked here so a mistake costs no round trip. */
export function checkReason(text: string): ReasonCheck {
  const reason = text.trim();
  if (!reason) return { ok: false, message: "Write a reason: an assessor decides on it." };
  if (reason.length > LIMITS.reasonChars) return { ok: false, message: `The reason is at most ${LIMITS.reasonChars.toLocaleString("en-GB")} characters; this one has ${reason.length.toLocaleString("en-GB")}.` };
  if (RESERVED.test(reason.replace(INVISIBLE, ""))) return { ok: false, message: "A reason may not start with \"Auto-created\" or \"Escalated by SYS-\": those words are the platform's own." };
  return { ok: true, reason };
}

/** What a person reads of a request's state. `decided` holds approved and rejected; the outcome is in `label`. */
export type RequestGroup = "waiting" | "decided" | "withdrawn";
export function groupOf(state: IdeException["state"]): RequestGroup {
  return state === "pending" ? "waiting" : state === "approved" || state === "rejected" ? "decided" : "withdrawn";
}

const day = (iso: string) => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : iso);

export interface RequestView {
  group: RequestGroup;
  /** One line: "Waiting", "Approved", "Rejected", "Withdrawn", "Expired". */
  label: string;
  /** What is missing, or what ended it. */
  detail: string;
  /** The assessors' answers, one line each, in the order they came. */
  answers: string[];
}

/** The review date the approvers set for an accepted risk (YYYY-MM-DD), where one is set: shown as the platform sent it. The requester's own suggestion is `reviewAt`. */
function reviewSentence(r: IdeException): string {
  return r.acceptedRiskReviewDate ? ` The approvers set its review date to ${plainLabel(r.acceptedRiskReviewDate, 10)}.` : "";
}

export function describeRequest(r: IdeException): RequestView {
  const v = describeState(r);
  return { ...v, detail: `${v.detail}${reviewSentence(r)}` };
}

function describeState(r: IdeException): RequestView {
  const answers = r.decisions.map((d) => `${d.by ?? "An assessor"} ${d.outcome === "approve" ? "approved" : "rejected"}${d.note.trim() ? `: ${d.note.trim()}` : "."}`);
  switch (r.state) {
    case "pending": {
      const n = r.approvalsLeft;
      const need = n > 0 ? `Waiting for ${n} more ${n === 1 ? "approval" : "approvals"} from an assessor` : "Waiting for an assessor";
      return { group: "waiting", label: "Waiting", detail: `${need}. It ends on ${day(r.expiresAt)} if nobody decides.`, answers };
    }
    case "approved": return { group: "decided", label: "Approved", detail: `The finding is closed as ${KIND_LABEL[r.kind]}.`, answers };
    case "rejected": return { group: "decided", label: "Rejected", detail: "The finding stays as it was. You can ask again with a better reason.", answers };
    case "withdrawn": return { group: "withdrawn", label: "Withdrawn", detail: "Taken back before anyone decided it.", answers };
    case "expired": return { group: "withdrawn", label: "Expired", detail: "Nobody decided it in time. Ask again if it still holds.", answers };
  }
}

/** The request that matters for a finding: the newest one for it, waiting ones first. */
export function requestFor(list: readonly IdeException[], findingId: string): IdeException | null {
  const mine = list.filter((r) => r.findingId === findingId);
  return mine.find((r) => r.state === "pending") ?? mine[0] ?? null;
}

export interface ExceptionDeps {
  list(ref: RepoRef, signal?: AbortSignal): Promise<ApiResult<IdeExceptions>>;
  create(ref: RepoRef, body: ExceptionRequestBody, signal?: AbortSignal): Promise<ApiResult<IdeException>>;
  onChange(): void;
}

export type AskResult = { ok: true; request: IdeException } | { ok: false; message: string; failure?: Failure };

/** The person's own requests for one repository, and the one write: ask. */
export class ExceptionRequests {
  requests: IdeException[] = [];
  /** Requests past the 100 the door lists. */
  more = 0;
  /** Why the list could not be read, when it could not. The list on screen is the last good one. */
  problem: string | null = null;
  private inflight: AbortController | null = null;
  private readonly d: ExceptionDeps;
  constructor(d: ExceptionDeps) { this.d = d; }

  async refresh(remote: string | null): Promise<void> {
    this.inflight?.abort();
    if (!remote) { this.reset(); return; }
    const ac = new AbortController();
    this.inflight = ac;
    const r = await this.d.list({ remote }, ac.signal);
    if (ac.signal.aborted) return;
    this.inflight = null;
    if (r.ok && "data" in r) { this.requests = r.data.requests; this.more = r.data.more; this.problem = null; }
    else if (!r.ok && r.failure.kind !== "cancelled") this.problem = r.failure.message;
    this.d.onChange();
  }

  async ask(remote: string, p: { findingId: string; kind: ExceptionKind; reason: string }): Promise<AskResult> {
    const checked = checkReason(p.reason);
    if (!checked.ok) return checked;
    const r = await this.d.create({ remote }, { findingId: p.findingId, kind: p.kind, reason: checked.reason });
    if (!r.ok || !("data" in r)) return { ok: false, message: r.ok ? "Valystrum did not answer." : r.failure.message, failure: r.ok ? undefined : r.failure };
    this.requests = [r.data, ...this.requests.filter((x) => x.id !== r.data.id)];
    this.d.onChange();
    return { ok: true, request: r.data };
  }

  reset(): void {
    this.inflight?.abort();
    this.requests = []; this.more = 0; this.problem = null;
    this.d.onChange();
  }

  dispose(): void { this.inflight?.abort(); }
}
