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

/** The name in the optional client header (`<name>/<semver>`). The OAuth registration uses another, neutral name (oauth.ts: clientNameFor). */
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
  /** A git remote's address as `remote=` carries it. The extension strips the user name and password before it sends one. */
  remoteChars: 500,
  branchChars: 255,
  /** The reason of a request to close a finding (ADR-0222). */
  reasonChars: 2000,
  /** The most rows the AI inventory read answers (`truncated` says there are more). */
  aiInventoryRows: 200,
  /** The most rows the cryptography inventory read answers. */
  cryptoInventoryRows: 200,
  /** The most characters of the note a person may add to their feedback. */
  feedbackNoteChars: 280,
  /** Feedback notes a person may send a day (UTC). */
  perDay: { feedbackPerPerson: 30 },
  /** An explanation is at most 5 a minute for a person (30 for the organisation), and its request at most 4 kB. */
  perMinute: { filesPerPerson: 20, packageChecksPerPerson: 10, explainsPerPerson: 5, explainsPerOrganisation: 30 },
} as const;

/** Timeouts (plan S1): a preview scan answers in about 15 s and the server allows its lane 25 s; a read gets 5 s. */
export const TIMEOUT_MS = { scan: 25_000, read: 5_000, write: 10_000, explain: 45_000 } as const;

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
  /** ADR-0222: the finding is not a finding of that repository in this organisation. */
  unknown_finding: 404,
  /** ADR-0222: a request of this kind already waits for the finding. */
  request_exists: 409,
  /** ADR-0222: only an open finding can be asked to close. */
  finding_not_open: 422,
  /** ADR-0224: the organisation has no AI provider for Explain (an owner sets one under Settings, AI Configuration). */
  ai_not_configured: 409,
  /** ADR-0224: the organisation's AI limit or the engine's credits are used up. */
  ai_limit_reached: 402,
  /** ADR-0224: the AI provider failed, timed out (the server stops waiting at 40 s) or answered no text. */
  ai_unavailable: 503,
  too_large: 413,
  too_many_files: 422,
  invalid_path: 422,
  secret_file: 422,
  too_many_packages: 422,
  invalid_package: 422,
  /** The note looks like it holds a secret, such as a key or a token: nothing is stored. */
  secret_in_note: 422,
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

const exceptionView = obj({
  id: str,
  findingId: str,
  finding: nullable(obj({ number: nullable(num), status: str, url: str })),
  kind: oneOf("false_positive", "accepted_risk"),
  reason: str,
  reviewAt: nullable(str),
  /** ADR-0222 amendment: the date (YYYY-MM-DD) an accepted risk is due for review, where one was set. */
  acceptedRiskReviewDate: optional(nullable(str)),
  state: oneOf("pending", "approved", "rejected", "withdrawn", "expired"),
  createdAt: str,
  expiresAt: str,
  needsSecond: bool,
  approvalsLeft: num,
  decisions: arr(obj({ outcome: oneOf("approve", "reject"), by: nullable(str), note: str, at: str })),
});
export type IdeException = Infer<typeof exceptionView>;

/** ADR-0222: the answer to a request. */
export const exceptionData = obj({ request: exceptionView });
/** ADR-0222: the person's own requests of one repository, newest first, at most 100, `more` counting the rest. */
export const exceptionsData = obj({ repository: obj({ id: str, fullName: str }), requests: arr(exceptionView), more: num });
export type IdeExceptions = Infer<typeof exceptionsData>;

/**
 * The features the platform can offer this organisation now (ADR-0220 amendment of 2026-12-11, ADR-0224). The platform
 * names them "bom", "exceptions" (the request to close a finding), "explain", "ai-inventory", "crypto-inventory", "advice",
 * "gate" (ADR-0229, platform v0.61.0), "controls" and "feedback" (platform v0.62.0).
 */
export const IDE_FEATURES = ["bom", "exceptions", "explain", "ai-inventory", "crypto-inventory", "advice", "gate", "controls", "feedback"] as const;
export type IdeFeature = (typeof IDE_FEATURES)[number];

/**
 * ADR-0220 amendment of 2026-12-11: the organisation the token belongs to, and the features it can use. The platform always
 * sends `features`; it is optional here because an older Valystrum does not, and then the extension probes as before. A name
 * this build does not know is read as a string and left out by `featuresOf`, so a later feature never breaks the session.
 */
export const sessionData = obj({ organisation: obj({ id: str, slug: str, name: str }), features: optional(arr(str)) });
export type IdeSession = Infer<typeof sessionData>;

/** The features a session lists that this build knows, or null when the platform did not say (an older Valystrum). */
export function featuresOf(s: IdeSession): IdeFeature[] | null {
  return s.features === undefined ? null : IDE_FEATURES.filter((f) => s.features!.includes(f));
}

/** ADR-0221 read through the door: the repository's AI inventory, ordered by kind then name, at most `aiInventoryRows` (200). Read only. */
export const aiInventoryData = obj({
  repository: obj({ id: str, fullName: str }),
  items: arr(obj({
    kind: oneOf("sdk", "provider", "model", "model_file", "dataset", "endpoint"),
    name: str,
    /** A label for the provider ("Mistral AI"), or null. */
    provider: nullable(str),
    review: oneOf("unreviewed", "approved", "dismissed"),
    /** A model file's format ("safetensors", "pickle"), null for every other kind. */
    format: nullable(str),
  })),
  truncated: bool,
});
export type IdeAiInventory = Infer<typeof aiInventoryData>;
export type IdeAiItem = IdeAiInventory["items"][number];

/** The platform's ADR-0226: the repository's cryptography inventory, at most `cryptoInventoryRows` (200). Read only. */
export const cryptoInventoryData = obj({
  repository: obj({ id: str, fullName: str }),
  items: arr(obj({
    kind: oneOf("algorithm", "certificate", "key_material", "protocol"),
    name: str,
    /** The post-quantum class: an indicator, not an audit verdict. */
    pqClass: oneOf("broken", "quantum_vulnerable", "quantum_resilient", "unknown"),
    /** Why it is weak, or null. */
    weak: nullable(str),
    review: oneOf("unreviewed", "approved", "dismissed"),
    /** A certificate's end of validity (ISO 8601), or null. */
    expires: nullable(str),
  })),
  truncated: bool,
});
export type IdeCryptoInventory = Infer<typeof cryptoInventoryData>;
export type IdeCryptoItem = IdeCryptoInventory["items"][number];

/**
 * ADR-0224: `POST /api/ide/explain` with `{ findingId, remote | repo }` (exactly one of the two, nothing else, 4 kB) answers
 * plain text. `explanation` ends with the platform's own sentence that AI wrote it from what Valystrum holds, not from the
 * code, and that it may be wrong; `provider` is a label ("Mistral AI, model X", "Valystrum EU AI").
 */
export const explainData = obj({ explanation: str, provider: str, generatedAt: str });
export type IdeExplanation = Infer<typeof explainData>;

/** ADR-0227: Valystrum's own fixed advice for one code rule, `GET /api/ide/advice?rule=`; null when it has none. Plain text. */
export const adviceData = obj({ rule: str, advice: nullable(obj({ what: str, why: str, fix: str, bad: str, good: str })) });
export type IdeAdvice = NonNullable<Infer<typeof adviceData>["advice"]>;

/**
 * ADR-0229: the rule a pull request of the repository is judged by, `GET /api/ide/gate?remote=`: which severities block,
 * where the rule comes from, block or report, and whether a pipeline is connected. `gate` is null when no rule applies. A
 * severity outside the four is not understood, never "nothing blocks".
 */
export const gateData = obj({
  repository: obj({ id: str, fullName: str }),
  pipelineConnected: bool,
  gate: nullable(obj({
    block: arr(oneOf("critical", "high", "medium", "low")),
    source: oneOf("repository", "organisation"),
    mode: oneOf("block", "report"),
  })),
});
export type IdeGate = Infer<typeof gateData>;
export type GateRule = NonNullable<IdeGate["gate"]>;

/**
 * The organisation's controls table, `GET /api/ide/controls` (platform v0.62.0): which control a finding relates to. A
 * finding matches a row by its kind, a rule id prefix or its CWE; the first matching row labels it. `controls` is empty
 * where the organisation holds none of the row's control. The label changes no control's status.
 */
export const controlsData = obj({ rows: arr(obj({
  category: str, kinds: arr(str), rulePrefixes: arr(str), cwes: arr(str), controls: arr(obj({ code: str, title: str, framework: str })),
})) });
export type IdeControls = Infer<typeof controlsData>;
export type ControlRef = IdeControls["rows"][number]["controls"][number];

/** The answer to `POST /api/ide/feedback` (platform v0.62.0): empty. */
export const feedbackData = obj({});
/** Why a person says a finding or its advice is wrong. */
export const FEEDBACK_REASONS = ["not_a_problem", "advice_wrong", "advice_unclear", "other"] as const;
export type FeedbackReason = (typeof FEEDBACK_REASONS)[number];

/** The `error` of a refusal: `{ ok: false, error: { code, message, retryAfter? } }`. */
export const refusalError = obj({ code: str, message: str, retryAfter: optional(num) });

/** Request bodies. */
export interface ScanRequest { repo: string; branch?: string; files: Array<{ path: string; content: string }> }
/** The repository a read names: by the folder's git remote (the extension's way) or by name. Exactly one. */
export type RepoRef = { remote: string } | { repo: string };
/** A rule, a reason and the person's own words: never code, a file or a name. */
export interface FeedbackBody { rule: string; reason: FeedbackReason; note?: string }
export interface ExceptionRequestBody { findingId: string; kind: "false_positive" | "accepted_risk"; reason: string }
export interface PackagesRequest { packages: Array<{ ecosystem: string; name: string; version: string }> }
