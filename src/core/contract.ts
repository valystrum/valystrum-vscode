/**
 * The /api/ide contract, version 1, as the extension reads it.
 *
 * Source of truth: Valystrum's ADR-0220 section 4 and its `app/api/ide/_lib/contract.ts`. The shapes below are copied from
 * there (names, nesting, nullability), and `test/unit/contract.test.ts` checks them against a pinned copy of the
 * platform's own JSON Schema (`contract/ide-contract-v1.schema.json`). No editor imports: a JetBrains plugin reads this too.
 */
import { arr, bool, nullable, num, obj, oneOf, optional, str, type Infer } from "./validate.ts";

/** The version this extension speaks, in preference order. The server serves the current and the previous version. */
export const SPEAKS: readonly number[] = [1];

export const HEADER_CONTRACT = "Valystrum-Ide-Contract";
export const HEADER_SUPPORTED = "Valystrum-Ide-Contract-Supported";
export const HEADER_CLIENT = "Valystrum-Ide-Client";

/** The client name in the optional client header and the OAuth registration. */
export const CLIENT_NAME = "valystrum-vscode";

/**
 * The beta sentence and the privacy sentence, copied verbatim from the platform (`app/lib/ide/beta.ts`: IDE_BETA and
 * IDE_PRIVACY), which its consent page, its Settings page and its help articles show. Do not reword: a test holds the
 * README and the docs to them.
 */
export const IDE_BETA =
  "The editor extension is in beta: it may change, a check of a saved file answers in about 15 seconds, and what a check finds is shown in the editor and is not a record in Valystrum.";
export const IDE_PRIVACY = "A saved file is checked in memory and is not stored.";

/** The limits the server enforces (IDE_LIMITS); the extension stays inside them so a request is never refused for size. */
export const LIMITS = {
  files: 5,
  fileBytes: 512_000,
  requestBytes: 2_000_000,
  packages: 500,
  pathChars: 1024,
  repoChars: 300,
  branchChars: 255,
  perMinute: { filesPerPerson: 20, packageChecksPerPerson: 10 },
} as const;

/** Timeouts (plan S1): a preview scan answers in about 15 s and the server allows its lane 25 s; a read gets 5 s. */
export const TIMEOUT_MS = { scan: 25_000, read: 5_000 } as const;

/** Every refusal code the contract names, with its HTTP status. */
export const ERROR_STATUS = {
  contract_required: 400,
  invalid_request: 400,
  invalid_token: 401,
  switched_off: 403,
  not_available: 403,
  not_on_plan: 403,
  suspended: 403,
  network_not_allowed: 403,
  second_factor_required: 403,
  unknown_repository: 404,
  too_large: 413,
  too_many_files: 422,
  invalid_path: 422,
  secret_file: 422,
  too_many_packages: 422,
  invalid_package: 422,
  update_required: 426,
  rate_limited: 429,
  internal_error: 500,
  paused: 503,
} as const;
export type ErrorCode = keyof typeof ERROR_STATUS;

export const isErrorCode = (c: unknown): c is ErrorCode => typeof c === "string" && Object.hasOwn(ERROR_STATUS, c);

// ── Answers ──────────────────────────────────────────────────────────────────

const registerRow = obj({
  id: str, number: nullable(num), status: str, reason: str, reviewAt: nullable(str), deadline: nullable(str), overdue: bool, url: str,
});

const site = obj({
  kind: oneOf("sast", "iac"),
  ruleId: str, title: str, message: str, severity: str, file: str, line: num,
  endLine: nullable(num), column: nullable(num), endColumn: nullable(num), cwe: nullable(str), fix: str,
  suppressed: bool, finding: nullable(registerRow),
});

const secretSite = obj({ type: str, severity: str, file: str, line: num, fixture: bool, finding: nullable(registerRow) });

export const findingsData = obj({
  repository: obj({ id: str, provider: str, fullName: str, defaultBranch: str }),
  scan: nullable(obj({ id: str, branch: str, commitSha: str, scannedAt: str, passed: bool, url: str })),
  otherBranch: bool,
  asset: nullable(obj({
    id: str, name: str, internetFacing: bool, businessImpact: str, attackPaths: num,
    topAttackPath: nullable(obj({ id: str, name: str })),
  })),
  controls: arr(obj({ code: str, title: str, framework: str })),
  findings: arr(site),
  secrets: arr(secretSite),
  packages: arr(obj({
    name: str, version: str, ecosystem: str,
    licence: obj({ id: str, risk: str }),
    advisories: arr(obj({ cve: str, severity: str, fixedVersion: str, kev: bool, epss: nullable(num) })),
  })),
  more: obj({ findings: num, secrets: num, packages: num }),
});
export type IdeFindings = Infer<typeof findingsData>;
export type IdeSite = IdeFindings["findings"][number];
export type IdeSecret = IdeFindings["secrets"][number];
export type IdeRegisterRow = Infer<typeof registerRow>;

const previewFinding = obj({
  kind: oneOf("sast", "iac", "secret"),
  ruleId: str, title: str, message: str, severity: str, line: num,
  endLine: nullable(num), column: nullable(num), endColumn: nullable(num), cwe: nullable(str), fix: str, suppressed: bool,
  finding: nullable(obj({ id: str, number: nullable(num), status: str, url: str })),
});

export const scanData = obj({
  status: oneOf("ok", "delayed", "unavailable"),
  retryAfter: optional(num),
  files: arr(obj({ path: str, scanned: bool, cached: bool, findings: arr(previewFinding) })),
  rulesets: obj({ sast: optional(str), iac: optional(str) }),
});
export type IdeScan = Infer<typeof scanData>;
export type IdePreviewFinding = IdeScan["files"][number]["findings"][number];

export const packagesData = obj({
  vulnerable: arr(obj({
    ecosystem: str, name: str, version: str,
    advisories: arr(obj({ id: str, severity: str, fixedVersion: str, summary: str, kev: nullable(bool), epss: nullable(num) })),
  })),
  unanswered: arr(str),
});
export type IdePackages = Infer<typeof packagesData>;

/** The `error` of a refusal: `{ ok: false, error: { code, message, retryAfter? } }`. */
export const refusalError = obj({ code: str, message: str, retryAfter: optional(num) });

/** Request bodies. */
export interface ScanRequest { repo: string; branch?: string; files: Array<{ path: string; content: string }> }
export interface PackagesRequest { packages: Array<{ ecosystem: string; name: string; version: string }> }
