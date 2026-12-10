/**
 * The /api/ide client: three calls, the contract headers, a timeout on every call, cancellation, one renewal-and-retry
 * on a refused token, and every answer turned into a result a person can be told about in a sentence. Nothing here
 * throws for a server's answer, and no answer is ever shown as an error page.
 */
import { HttpFailure, type Http } from "./http.ts";
import {
  HEADER_CLIENT, HEADER_CONTRACT, HEADER_SUPPORTED, SPEAKS, TIMEOUT_MS, findingsData, isErrorCode, packagesData, refusalError, scanData,
  type ErrorCode, type IdeFindings, type IdePackages, type IdeScan, type PackagesRequest, type ScanRequest,
} from "./contract.ts";
import type { SessionManager } from "./session.ts";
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
}

export class IdeApi {
  /** The contract versions the server said it serves, from the last answer. */
  supported: number[] = [];

  private readonly deps: { baseUrl: string; http: Http; session: SessionManager; clientVersion: string };
  private readonly speaks: readonly number[];
  /** `speaks` is every contract version this build can read, newest preferred; tests give another list. */
  constructor(deps: { baseUrl: string; http: Http; session: SessionManager; clientVersion: string; speaks?: readonly number[] }) {
    this.deps = deps;
    this.speaks = deps.speaks ?? SPEAKS;
  }

  get baseUrl() { return this.deps.baseUrl; }

  /** The newest version both sides speak, or null. Phase 2 features ask for a version above 1 here. */
  contract(): number | null {
    if (this.supported.length === 0) return [...this.speaks].sort((a, b) => a - b)[0] ?? null;
    return [...this.speaks].sort((a, b) => b - a).find((v) => this.supported.includes(v)) ?? null;
  }

  findings(repo: string, branch: string | null, etag: string | undefined, signal?: AbortSignal): Promise<ApiResult<IdeFindings>> {
    const q = new URLSearchParams({ repo });
    if (branch) q.set("branch", branch);
    return this.request({ method: "GET", path: `/api/ide/findings?${q}`, parse: findingsData, timeoutMs: TIMEOUT_MS.read, etag, signal });
  }

  /** The preview scan: 25 s, because the lane answers in about 15 s and the server allows it 25 s. */
  scan(body: ScanRequest, signal?: AbortSignal): Promise<ApiResult<IdeScan>> {
    return this.request({ method: "POST", path: "/api/ide/scan", parse: scanData, timeoutMs: TIMEOUT_MS.scan, body, signal });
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
          [HEADER_CLIENT]: `valystrum-vscode/${this.deps.clientVersion}`,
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

    return failureOf(res.status, json, res.headers["retry-after"]);
  }
}

const fail = (kind: FailureKind, message: string, more: Partial<Failure> = {}): { ok: false; failure: Failure } => ({ ok: false, failure: { kind, message, ...more } });

function safeJson(text: string): unknown {
  try { return text ? JSON.parse(text) : null; } catch { return null; }
}

/** A refusal of the contract, or whatever a proxy in between sent, as a failure with a sentence. */
export function failureOf(status: number, json: unknown, retryHeader?: string): { ok: false; failure: Failure } {
  let e: { code: string; message: string; retryAfter?: number | undefined } | null = null;
  try {
    const body = json as { ok?: unknown; error?: unknown };
    if (body && body.ok === false) e = refusalError(body.error, "error");
  } catch { e = null; }

  if (!e) {
    if (status === 404) return fail("door_closed", "This Valystrum server has no editor door: the extension is switched off for the whole server.", { status });
    return fail("unavailable", "Valystrum could not answer just now. The editor keeps the findings it has.", { status });
  }
  const code = isErrorCode(e.code) ? e.code : undefined;
  const retryAfterSec = e.retryAfter ?? (Number(retryHeader) > 0 ? Number(retryHeader) : undefined);
  const base = { status, code, retryAfterSec };

  switch (code) {
    case "update_required": return fail("update_required", e.message || UPDATE_SENTENCE, base);
    case "invalid_token": return fail("signed_out", e.message, base);
    case "rate_limited": return fail("rate_limited", e.message, { ...base, retryAfterSec: retryAfterSec ?? 10 });
    case "unknown_repository": return fail("unknown_repository", e.message, base);
    case "switched_off": case "not_available": case "not_on_plan": case "suspended": case "network_not_allowed": case "second_factor_required":
      return fail("refused", e.message, base);
    case "paused": case "internal_error": return fail("unavailable", e.message, base);
    case "contract_required": case "invalid_request": case "too_large": case "too_many_files": case "invalid_path": case "secret_file": case "too_many_packages": case "invalid_package":
      return fail("invalid", e.message, base);
    default:
      // A code this version does not know: say the server's sentence, and treat 5xx as unavailable, 4xx as a refusal.
      return fail(status >= 500 ? "unavailable" : "refused", e.message, base);
  }
}
