/**
 * The /api/ide client: three calls, the contract headers, a timeout on every call, cancellation, one renewal-and-retry
 * on a refused token, and every answer turned into a result a person can be told about in a sentence. Nothing here
 * throws for a server's answer, and no answer is ever shown as an error page.
 */
import { serverWait } from "./backoff.ts";
import { HttpFailure, type Http } from "./http.ts";
import {
  CLIENT_NAME, HEADER_CLIENT, HEADER_CONTRACT, HEADER_SUPPORTED, SPEAKS, TIMEOUT_MS, adviceData, aiInventoryData, controlsData, cryptoInventoryData, exceptionData, exceptionsData, explainData, featuresOf, feedbackData, findingsData, gateData, isErrorCode, packagesData, refusalError, scanData, sessionData,
  type ErrorCode, type ExceptionRequestBody, type FeedbackBody, type IdeAdvice, type IdeAiInventory, type IdeControls, type IdeCryptoInventory, type IdeException, type IdeExceptions, type IdeExplanation, type IdeFeature, type IdeFindings, type IdeGate, type IdePackages, type IdeScan, type IdeSession, type PackagesRequest, type RepoRef, type ScanRequest,
} from "./contract.ts";
import type { Phase2Feature } from "./phase2.ts";
import type { TokenSource } from "./session.ts";
import type { V } from "./validate.ts";

export type FailureKind =
  | "signed_out" // no valid token: sign in again
  | "update_required" // the server no longer serves this extension's contract (or refuses this version): update it
  | "server_older" // the server serves only older contracts than this extension speaks
  | "refused" // 403: the switch, plan, suspension, address list or second factor (the message says which)
  | "unknown_repository"
  | "invalid" // 400/413/422: the request itself (a file, a path, a package)
  | "rate_limited"
  | "unavailable" // 5xx, a paused door, an answer that is not the contract's
  | "door_closed" // 404 without a body: this server has no editor door
  | "feature_unavailable" // 404 without a body from a call this server may not have yet: an older Valystrum
  | "not_configured" // 409 ai_not_configured: the organisation has no AI provider for Explain
  | "ai_limit" // 402 ai_limit_reached: the organisation's AI limit or credits are used up
  | "ai_unavailable" // 503 ai_unavailable: the AI provider failed or timed out; try again
  | "offline"
  | "timeout"
  | "cancelled";

export interface Failure {
  kind: FailureKind;
  status?: number;
  code?: ErrorCode;
  /** A sentence for the person. For a refusal it is the server's own sentence. */
  message: string;
  retryAfterSec?: number;
}

export type ApiResult<T> =
  | { ok: true; data: T; etag?: string }
  | { ok: true; notModified: true }
  | { ok: false; failure: Failure };

export const UPDATE_SENTENCE = "This version of the Valystrum extension is no longer supported. Update the extension in your editor.";
const SERVER_OLDER_SENTENCE = "This Valystrum server is older than the extension expects. Ask an owner to update Valystrum, or install an older version of the extension.";

/** `<name>/<semver>` as the contract's client header wants it: a version that is not X.Y.Z (a pre-release suffix, nothing) is cut to X.Y.Z or sent as 0.0.0. */
export function clientHeader(version: string): string {
  const m = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})/.exec(version.trim());
  return `${CLIENT_NAME}/${m ? `${m[1]}.${m[2]}.${m[3]}` : "0.0.0"}`;
}

/** The query of a read that names its repository: `remote=` (the folder's git remote, credentials already removed) or `repo=`. */
const refQuery = (ref: RepoRef): Record<string, string> => ("remote" in ref ? { remote: ref.remote } : { repo: ref.repo });

/** The address the extension talks to: https, or http on a loopback address (development and tests); no path, query or credentials. */
export function normaliseBaseUrl(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  const loopback = u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && loopback)) return null;
  if (u.username || u.password || u.search || u.hash || (u.pathname !== "/" && u.pathname !== "")) return null;
  return u.origin;
}

interface Spec<T> {
  method: "GET" | "POST";
  path: string;
  parse: V<T>;
  timeoutMs: number;
  body?: unknown;
  etag?: string;
  signal?: AbortSignal;
  /** The feature this call belongs to: a 404 with no body from it means an older Valystrum, and switches the feature off. */
  feature?: Phase2Feature;
}

export class IdeApi {
  /** The contract versions the server said it serves, from the last answer. */
  supported: number[] = [];
  /** Features this server answered "no such route" for. Cleared when the session is rebuilt (a new address or an update). */
  readonly unavailable = new Set<Phase2Feature>();
  /**
   * The features the last session answer listed that this build knows, or null when none was read or the platform sent no
   * list (an older Valystrum): then a feature is probed rather than hidden. Set by `session()`; cleared by `forgetSession()`.
   */
  features: readonly IdeFeature[] | null = null;

  private readonly deps: { baseUrl: string; http: Http; session: TokenSource; clientVersion: string };
  private readonly speaks: readonly number[];
  /** `speaks` is every contract version this build can read, newest preferred; tests give another list. */
  constructor(deps: { baseUrl: string; http: Http; session: TokenSource; clientVersion: string; speaks?: readonly number[] }) {
    this.deps = deps;
    this.speaks = deps.speaks ?? SPEAKS;
  }

  get baseUrl() { return this.deps.baseUrl; }

  /** The newest version both sides speak, or null. Phase 2 features ask for a version above 1 here. */
  contract(): number | null {
    if (this.supported.length === 0) return [...this.speaks].sort((a, b) => a - b)[0] ?? null;
    return [...this.speaks].sort((a, b) => b - a).find((v) => this.supported.includes(v)) ?? null;
  }

  findings(ref: RepoRef, branch: string | null, etag: string | undefined, signal?: AbortSignal): Promise<ApiResult<IdeFindings>> {
    const q = new URLSearchParams(refQuery(ref));
    if (branch) q.set("branch", branch);
    return this.request({ method: "GET", path: `/api/ide/findings?${q}`, parse: findingsData, timeoutMs: TIMEOUT_MS.read, etag, signal });
  }

  /** The preview scan: 25 s, because the lane answers in about 15 s and the server allows it 25 s. */
  scan(body: ScanRequest, signal?: AbortSignal): Promise<ApiResult<IdeScan>> {
    return this.request({ method: "POST", path: "/api/ide/scan", parse: scanData, timeoutMs: TIMEOUT_MS.scan, body, signal });
  }

  /** Which organisation the token belongs to (ADR-0220 amendment of 2026-12-11). */
  session(signal?: AbortSignal): Promise<ApiResult<IdeSession>> {
    return this.request({ method: "GET", path: "/api/ide/session", parse: sessionData, timeoutMs: TIMEOUT_MS.read, signal }).then((r) => {
      if (r.ok && "data" in r) this.features = featuresOf(r.data);
      return r;
    });
  }

  /** A person's own refresh: ask the server again which contract versions and routes it serves; it may have been updated. */
  reprobe(): void { this.supported = []; this.unavailable.clear(); }

  /** A sign-out or another account: what the old session listed no longer holds. */
  forgetSession(): void { this.features = null; }

  /** The person's own requests to close a finding in a repository (ADR-0222). */
  exceptionRequests(ref: RepoRef, signal?: AbortSignal): Promise<ApiResult<IdeExceptions>> {
    const q = new URLSearchParams(refQuery(ref));
    return this.request({ method: "GET", path: `/api/ide/exception-requests?${q}`, parse: exceptionsData, timeoutMs: TIMEOUT_MS.read, signal, feature: "exceptionRequests" });
  }

  /** Ask for a finding to be closed. The editor only asks: an assessor decides in Valystrum. */
  askToClose(ref: RepoRef, body: ExceptionRequestBody, signal?: AbortSignal): Promise<ApiResult<IdeException>> {
    const parse = (v: unknown, p: string) => exceptionData(v, p).request;
    return this.request({ method: "POST", path: "/api/ide/exception-requests", parse, timeoutMs: TIMEOUT_MS.write, body: { ...refQuery(ref), ...body }, signal, feature: "exceptionRequests" });
  }

  /** The AI the repository uses, from its AI inventory (ADR-0221): at most 200 rows, read only. */
  aiInventory(ref: RepoRef, signal?: AbortSignal): Promise<ApiResult<IdeAiInventory>> {
    const q = new URLSearchParams(refQuery(ref));
    return this.request({ method: "GET", path: `/api/ide/ai-inventory?${q}`, parse: aiInventoryData, timeoutMs: TIMEOUT_MS.read, signal, feature: "aiInventory" });
  }

  /** The cryptography the repository uses, from its inventory (ADR-0226): at most 200 rows, read only. */
  cryptoInventory(ref: RepoRef, signal?: AbortSignal): Promise<ApiResult<IdeCryptoInventory>> {
    const q = new URLSearchParams(refQuery(ref));
    return this.request({ method: "GET", path: `/api/ide/crypto-inventory?${q}`, parse: cryptoInventoryData, timeoutMs: TIMEOUT_MS.read, signal, feature: "cryptoInventory" });
  }

  /** Explain a finding in words, by the organisation's own AI provider (ADR-0224). The server stops waiting for the provider at 40 s. */
  explain(ref: RepoRef, findingId: string, signal?: AbortSignal): Promise<ApiResult<IdeExplanation>> {
    return this.request({ method: "POST", path: "/api/ide/explain", parse: explainData, timeoutMs: TIMEOUT_MS.explain, body: { findingId, ...refQuery(ref) }, signal, feature: "explain" });
  }

  /** Valystrum's advice for one code rule (ADR-0227). Only the rule id is sent. */
  advice(rule: string, signal?: AbortSignal): Promise<ApiResult<{ rule: string; advice: IdeAdvice | null }>> {
    const q = new URLSearchParams({ rule });
    return this.request({ method: "GET", path: `/api/ide/advice?${q}`, parse: adviceData, timeoutMs: TIMEOUT_MS.read, signal, feature: "advice" });
  }

  /** The repository's gate rule (docs/preflight-contract.md): which severities block, and where the rule comes from. Only the repository is sent. */
  gate(ref: RepoRef, signal?: AbortSignal): Promise<ApiResult<IdeGate>> {
    const q = new URLSearchParams(refQuery(ref));
    return this.request({ method: "GET", path: `/api/ide/gate?${q}`, parse: gateData, timeoutMs: TIMEOUT_MS.read, signal, feature: "gate" });
  }

  /** The organisation's controls table (platform v0.62.0). Nothing is sent but the token. */
  controls(signal?: AbortSignal): Promise<ApiResult<IdeControls>> {
    return this.request({ method: "GET", path: "/api/ide/controls", parse: controlsData, timeoutMs: TIMEOUT_MS.read, signal, feature: "controls" });
  }

  /** A person's note that a finding or its advice is wrong (platform v0.62.0): the rule, the reason and their words. */
  feedback(body: FeedbackBody, signal?: AbortSignal): Promise<ApiResult<Record<string, never>>> {
    return this.request({ method: "POST", path: "/api/ide/feedback", parse: feedbackData, timeoutMs: TIMEOUT_MS.write, body, signal, feature: "feedback" });
  }

  /** Names and versions only. Never code. */
  packages(body: PackagesRequest, signal?: AbortSignal): Promise<ApiResult<IdePackages>> {
    return this.request({ method: "POST", path: "/api/ide/packages/check", parse: packagesData, timeoutMs: TIMEOUT_MS.read, body, signal });
  }

  private async request<T>(spec: Spec<T>, retried = false, rejected?: string): Promise<ApiResult<T>> {
    const contract = this.contract();
    if (contract === null) {
      const newer = this.supported.some((v) => v > Math.max(...this.speaks));
      return newer ? fail("update_required", UPDATE_SENTENCE) : fail("server_older", SERVER_OLDER_SENTENCE);
    }

    const t = await this.deps.session.token(rejected);
    if (!t.ok) {
      if (t.reason === "signed_out") return fail("signed_out", "Sign in to Valystrum to see your findings.");
      if (t.reason === "rate_limited") return fail("rate_limited", `Valystrum asked to wait; the editor will try again in ${t.retryAfterSec} seconds.`, { retryAfterSec: t.retryAfterSec });
      return fail("offline", "Valystrum cannot be reached. The editor keeps the findings it has.");
    }

    let res;
    try {
      res = await this.deps.http({
        method: spec.method,
        url: this.deps.baseUrl + spec.path,
        timeoutMs: spec.timeoutMs,
        signal: spec.signal,
        body: spec.body === undefined ? undefined : JSON.stringify(spec.body),
        headers: {
          authorization: `Bearer ${t.token}`,
          accept: "application/json",
          [HEADER_CONTRACT]: String(contract),
          [HEADER_CLIENT]: clientHeader(this.deps.clientVersion),
          ...(spec.body === undefined ? {} : { "content-type": "application/json" }),
          ...(spec.etag ? { "if-none-match": spec.etag } : {}),
        },
      });
    } catch (e) {
      const reason = e instanceof HttpFailure ? e.reason : "network";
      if (reason === "cancelled") return fail("cancelled", "Replaced by a newer check.");
      if (reason === "timeout") return fail("timeout", "Valystrum did not answer in time. The editor keeps the findings it has.");
      return fail("offline", "Valystrum cannot be reached. The editor keeps the findings it has.");
    }

    const served = res.headers[HEADER_SUPPORTED.toLowerCase()];
    if (served) this.supported = served.split(",").map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0);

    if (res.status === 304) return { ok: true, notModified: true };
    const json = safeJson(res.text);

    if (res.status === 200) {
      const envelope = typeof json === "object" && json !== null ? (json as { ok?: unknown; data?: unknown }) : null;
      if (envelope?.ok !== true) return fail("unavailable", "Valystrum answered in a way this version of the extension does not understand. Update the extension.", { status: 200 });
      try {
        return { ok: true, data: spec.parse(envelope.data, "data"), etag: res.headers["etag"] };
      } catch {
        return fail("unavailable", "Valystrum answered in a way this version of the extension does not understand. Update the extension.", { status: 200 });
      }
    }

    // A refused token: renew once and ask again, with the token the server refused named, so a stale copy is not reused.
    if (res.status === 401 && !retried) return this.request(spec, true, t.token);

    const failed = failureOf(res.status, json, res.headers["retry-after"], spec.feature);
    // No such route (an older Valystrum), or the plan does not include it: off for the session, so no menu offers what will be refused.
    if (spec.feature && ((!failed.failure.code && failed.failure.kind === "feature_unavailable") || failed.failure.code === "not_on_plan")) this.unavailable.add(spec.feature);
    return failed;
  }
}

const fail = (kind: FailureKind, message: string, more: Partial<Failure> = {}): { ok: false; failure: Failure } => ({ ok: false, failure: { kind, message, ...more } });

function safeJson(text: string): unknown {
  try { return text ? JSON.parse(text) : null; } catch { return null; }
}

/** A refusal of the contract, or whatever a proxy in between sent, as a failure with a sentence. */
export function failureOf(status: number, json: unknown, retryHeader?: string, feature?: Phase2Feature): { ok: false; failure: Failure } {
  let e: { code: string; message: string; retryAfter?: number | undefined } | null = null;
  try {
    const body = json as { ok?: unknown; error?: unknown };
    if (body && body.ok === false) e = refusalError(body.error, "error");
  } catch { e = null; }

  if (!e) {
    if ((status === 404 || status === 405) && feature) return fail("feature_unavailable", "This Valystrum does not offer this yet. Ask an owner to update Valystrum.", { status });
    if (status === 404) return fail("door_closed", "This Valystrum server has no editor door: the extension is switched off for the whole server.", { status });
    return fail("unavailable", "Valystrum could not answer just now. The editor keeps the findings it has.", { status });
  }
  const code = isErrorCode(e.code) ? e.code : undefined;
  const asked = e.retryAfter ?? (Number(retryHeader) > 0 ? Number(retryHeader) : undefined);
  const retryAfterSec = asked === undefined ? undefined : serverWait(asked);
  const base = { status, code, retryAfterSec };

  switch (code) {
    case "update_required": return fail("update_required", e.message || UPDATE_SENTENCE, base);
    case "invalid_token": return fail("signed_out", e.message, base);
    case "rate_limited": return fail("rate_limited", e.message, { ...base, retryAfterSec: retryAfterSec ?? 10 });
    case "unknown_repository": return fail("unknown_repository", e.message, base);
    case "switched_off": case "not_available": case "not_on_plan": case "suspended": case "network_not_allowed": case "second_factor_required":
      return fail("refused", e.message, base);
    // ADR-0224: each refusal of Explain has its own sentence, the platform's own, so a person is told what to do about it.
    case "ai_not_configured": return fail("not_configured", e.message || "Your organisation has no AI provider set up. An owner can set one up under Settings, AI Configuration in Valystrum.", base);
    case "ai_limit_reached": return fail("ai_limit", e.message || "Your organisation's AI limit is used up for now. An owner can see the limit under Settings, AI Configuration in Valystrum.", base);
    case "ai_unavailable": return fail("ai_unavailable", e.message || "The AI provider did not answer. Try again in a minute.", base);
    case "paused": case "internal_error": return fail("unavailable", e.message, base);
    // The request itself is wrong, or the finding is not one that can be asked about: the server's own sentence says which.
    case "unknown_finding": case "request_exists": case "finding_not_open":
    case "contract_required": case "invalid_request": case "too_large": case "too_many_files": case "invalid_path": case "secret_file": case "too_many_packages": case "invalid_package": case "secret_in_note":
      return fail("invalid", e.message, base);
    default:
      // A code this version does not know: say the server's sentence, and treat 5xx as unavailable, 4xx as a refusal.
      return fail(status >= 500 ? "unavailable" : "refused", e.message, base);
  }
}
