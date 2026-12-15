/**
 * What the extension keeps between runs (plan S2): the last findings read from Valystrum, so that offline or refused the
 * editor still shows them, and says since when. Kept WITHOUT code: a rule's message can quote what it matched in a
 * file (ADR-0220), and a fix hint is text from a rule, so neither is stored. What is kept is rule, severity, file, line,
 * the register's status and the platform's context. The editor's storage is a plain JSON value.
 */
import { findingsData, type IdeFindings } from "./contract.ts";

/** 2: a snapshot names the sign-in it was read under. A snapshot of 1 names none and is never shown. */
export const CACHE_VERSION = 2;
/** A bound on what is stored, so a very large repository cannot fill the editor's storage. */
const STORE_MAX = { findings: 1500, secrets: 500, packages: 500 };

export interface Snapshot {
  v: typeof CACHE_VERSION;
  /** The server the findings came from. */
  baseUrl: string;
  /** The id of the sign-in they were read under: a snapshot of one account or organisation is never shown under another. */
  session: string;
  /** The git remote the findings were read for, as it was sent (https, no credentials): another remote never shows these. */
  remote: string;
  /** The repository's name in Valystrum (`fullName`). */
  repo: string;
  branch: string | null;
  /** Epoch ms of the read that produced them. */
  savedAt: number;
  data: IdeFindings;
}

/** The findings as stored: message and fix emptied. Everything the contract promises about the shape is kept. The ETag is not kept: a 304 must never confirm a snapshot that has no messages. */
export function redactForStorage(d: IdeFindings): IdeFindings {
  return {
    ...d,
    findings: d.findings.slice(0, STORE_MAX.findings).map((f) => ({ ...f, message: "", fix: "" })),
    secrets: d.secrets.slice(0, STORE_MAX.secrets),
    packages: d.packages.slice(0, STORE_MAX.packages),
  };
}

export function toSnapshot(p: { baseUrl: string; session: string; remote: string; repo: string; branch: string | null; data: IdeFindings; now?: number }): Snapshot {
  return { v: CACHE_VERSION, baseUrl: p.baseUrl, session: p.session, remote: p.remote, repo: p.repo, branch: p.branch, savedAt: p.now ?? Date.now(), data: redactForStorage(p.data) };
}

/** A stored value read back, or null when it is not one of ours (an older shape, a damaged value). Never throws. */
export function readSnapshot(raw: unknown): Snapshot | null {
  try {
    if (typeof raw !== "object" || raw === null) return null;
    const r = raw as Record<string, unknown>;
    if (r["v"] !== CACHE_VERSION || typeof r["baseUrl"] !== "string" || typeof r["session"] !== "string" || typeof r["remote"] !== "string" || typeof r["repo"] !== "string" || typeof r["savedAt"] !== "number") return null;
    if (r["branch"] !== null && typeof r["branch"] !== "string") return null;
    return { v: CACHE_VERSION, baseUrl: r["baseUrl"], session: r["session"], remote: r["remote"], repo: r["repo"], branch: r["branch"] as string | null, savedAt: r["savedAt"], data: findingsData(r["data"], "data") };
  } catch {
    return null;
  }
}
