/**
 * A stand-in for Valystrum's /api/ide door and its OAuth endpoints, for the extension-host tests. It follows the
 * platform's behaviour where the extension depends on it (ADR-0170 and ADR-0220): dynamic registration with loopback
 * redirects, the authorization code flow with PKCE S256 and `resource`, single-use codes, refresh rotation with reuse
 * detection that ends the grant, `vsi_` bearer tokens, the contract header, and the refusals of the contract.
 *
 * It is controlled over HTTP (`/__stub/...`) because the tests run in the editor's process and the stub in the runner's.
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface StubConfig {
  knownRepos: string[];
  findings: unknown;
  /** Findings by file path for the preview scan; a file not listed answers no findings. */
  scanFindings: Record<string, unknown[]>;
  scanStatus: "ok" | "delayed" | "unavailable";
  unreadFiles: string[];
  /** How long a scan takes to answer, so a test can act while one is under way. */
  scanDelayMs: number;
  packages: { vulnerable: unknown[]; unanswered: string[] };
  /** Every /api/ide answer is this instead (status, body, headers). */
  fail: { status: number; body?: unknown; headers?: Record<string, string> } | null;
  /** Destroy the connection of every /api/ide request: the network is down. */
  drop: boolean;
  accessTtlSec: number;
  supported: string;
  consent: "allow" | "deny";
  organisation: { id: string; slug: string; name: string };
  /** The requests to close a finding the stub holds for the person (the platform's own view of them). */
  requests: Array<Record<string, unknown>>;
  /** A Valystrum from before v0.56.0: no session, no requests, no explain (a 404 with no body, as Next answers). */
  older: boolean;
  /** Explain's answer, in the platform's contract (ADR-0224). */
  explain: { status: number; body: unknown };
  /** The session's `features`; null leaves the list out, as a Valystrum from before it does. */
  features: string[] | null;
  /** The AI inventory rows the stub holds (kind, name, provider, review, format) and whether the answer says there are more. */
  aiItems: Array<{ kind: string; name: string; provider: string | null; review: string; format: string | null }>;
  aiTruncated: boolean;
  /** Advice by rule id (ADR-0227); a rule not listed answers null. */
  advice: Record<string, { what: string; why: string; fix: string; bad: string; good: string }>;
  /** The commit the sample's CI scan names: the harness sets the fixture's own, so the editor's git can read it. */
  commitSha: string;
  /** The gate read's rule (docs/preflight-contract.md) and whether a pipeline is connected; offered only when `features` lists "gate". */
  gate: { block: string[]; source: string; mode: string } | null;
  pipelineConnected: boolean;
  /** The controls table's rows (platform v0.62.0); offered only when `features` lists "controls". */
  controls: unknown[];
  /** The body of every note sent to POST /api/ide/feedback, in order. */
  feedback: unknown[];
}

const SAMPLE_COMMIT = "abc1234def5678abc1234def5678abc1234def56";
export const sampleFindings = (repo = "acme/web", commitSha = SAMPLE_COMMIT) => ({
  repository: { id: "r1", provider: "github", fullName: repo, defaultBranch: "main" },
  scan: { id: "s1", branch: "main", commitSha, scannedAt: "2026-12-10T10:00:00.000Z", passed: false, url: "http://stub/scan" },
  otherBranch: false,
  asset: { id: "a1", name: "web-prod", internetFacing: true, businessImpact: "high", attackPaths: 2, topAttackPath: { id: "p1", name: "internet to database" } },
  controls: [{ code: "A.8.28", title: "Secure coding", framework: "ISO 27001" }],
  findings: [
    { kind: "sast", ruleId: "SAST-rules_lgpl_javascript_database_rule-node-sqli-injection", title: "SQL injection", message: "User input reaches a query", severity: "high", file: "src/a.ts", line: 3, endLine: 3, column: 1, endColumn: 12, cwe: "CWE-89", fix: "Use a parameterised query", suppressed: false,
      finding: { id: "f1", number: 41, status: "open", reason: "", reviewAt: null, deadline: "2026-12-17T00:00:00.000Z", overdue: false, url: "__BASE__/next/findings/f1" } },
    { kind: "sast", ruleId: "SAST-rules_lgpl_javascript_crypto_rule-node-md5", title: "Weak hash", message: "MD5 is not collision resistant", severity: "medium", file: "src/a.ts", line: 5, endLine: 5, column: null, endColumn: null, cwe: "CWE-328", fix: "Use SHA-256", suppressed: false, finding: null },
    { kind: "sast", ruleId: "SAST-javascript_eval_rule-eval-with-expression", title: "Dynamic code", message: "eval of input", severity: "low", file: "src/b.ts", line: 1, endLine: null, column: null, endColumn: null, cwe: null, fix: "", suppressed: false, finding: null },
    { kind: "sast", ruleId: "SAST-accepted", title: "Accepted thing", message: "m", severity: "high", file: "src/b.ts", line: 2, endLine: null, column: null, endColumn: null, cwe: null, fix: "", suppressed: false,
      finding: { id: "f9", number: 9, status: "accepted_risk", reason: "Behind the WAF", reviewAt: "2027-03-01T00:00:00.000Z", deadline: null, overdue: false, url: "__BASE__/next/findings/f9" } },
  ],
  secrets: [],
  packages: [],
  more: { findings: 0, secrets: 0, packages: 0 },
});

const defaults = (): StubConfig => ({
  knownRepos: ["acme/web"],
  findings: null,
  scanFindings: {},
  scanStatus: "ok",
  unreadFiles: [],
  scanDelayMs: 0,
  packages: { vulnerable: [], unanswered: [] },
  fail: null,
  drop: false,
  accessTtlSec: 900,
  supported: "1",
  consent: "allow",
  organisation: { id: "o1", slug: "acme", name: "Acme BV" },
  requests: [],
  older: false,
  explain: { status: 200, body: { ok: true, data: { explanation: "The query is built from the name the caller sends, so a quote in it changes the query.\n\nUse a parameterised query.\n\nWritten by AI (Mistral AI, model mistral-large-latest) from what Valystrum holds about this finding, not from your code. It may be wrong: check it before you rely on it.", provider: "Mistral AI, model mistral-large-latest", generatedAt: "2026-12-11T10:00:00.000Z" } } },
  features: ["bom", "exceptions", "explain", "ai-inventory", "crypto-inventory", "advice"],
  aiItems: [
    { kind: "model", name: "gpt-4o", provider: "OpenAI", review: "unreviewed", format: null },
    { kind: "model_file", name: "weights.pkl", provider: null, review: "unreviewed", format: "pickle" },
    { kind: "sdk", name: "openai", provider: "OpenAI", review: "approved", format: null },
  ],
  aiTruncated: false,
  advice: {
    "SAST-rules_lgpl_javascript_database_rule-node-sqli-injection": { what: "A query is built from text <b>as sent</b>.", why: "A caller can change the query.", fix: "Pass the value as a parameter.", bad: "db.query(\"SELECT \" + name);\n", good: "db.query(\"SELECT ?\", [name]); // [run](command:workbench.action.terminal.new)" },
  },
  commitSha: SAMPLE_COMMIT,
  // What the platform answers today: its fixed rule, as the organisation's default.
  gate: { block: ["critical", "high"], source: "organisation", mode: "block" },
  pipelineConnected: true,
  controls: [],
  feedback: [],
});

/** The skeleton the platform compares a client_name by (app/lib/oauth/client-name.ts), in short: lookalikes of i, l and 1 fold together. */
const refusesBrand = (name: string) => {
  const sk = name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[i1|!]/g, "l").replace(/[^a-z0-9]/g, "");
  return sk.includes("valystrum".replace(/i/g, "l")) || sk.includes("continuouscompliance".replace(/i/g, "l"));
};
/** The repository a git remote names, the way the platform reads one: the path of an https address. null: not an address. */
const repoOfRemote = (remote: string) => { try { const u = new URL(remote); return u.pathname.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, ""); } catch { return null; } };

export interface LogEntry {
  method: string;
  path: string;
  query: Record<string, string>;
  bearer: boolean;
  contract: string | null;
  client: string | null;
  /** The parsed JSON body of an /api/ide POST, or the form of an OAuth POST with secrets left out. */
  body?: unknown;
}

interface Grant { id: string; clientId: string; refresh: string; prevRefresh: string | null; revoked: boolean }

const b64 = (b: Buffer) => b.toString("base64url");
const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
  res.end(JSON.stringify(body));
};

export async function startStub(): Promise<{ url: string; port: number; close(): Promise<void>; config: StubConfig; log: LogEntry[]; grants: Map<string, Grant> }> {
  let config = defaults();
  const log: LogEntry[] = [];
  const clients = new Map<string, string[]>();
  const codes = new Map<string, { clientId: string; redirectUri: string; challenge: string; used: boolean }>();
  const access = new Map<string, { grant: Grant; expires: number }>();
  const refresh = new Map<string, Grant>();
  const grants = new Map<string, Grant>();
  let base = "";

  const read = (req: IncomingMessage) => new Promise<string>((resolve) => { const c: Buffer[] = []; req.on("data", (d: Buffer) => c.push(d)); req.on("end", () => resolve(Buffer.concat(c).toString("utf8"))); });
  const loopbackOk = (uri: string) => /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/callback$/.test(uri);
  const sameSansPort = (a: string, b: string) => a.replace(/^(http:\/\/[^/:]+)(:\d+)?/, "$1") === b.replace(/^(http:\/\/[^/:]+)(:\d+)?/, "$1");

  function mint(grant: Grant) {
    const a = `vsi_${b64(randomBytes(32))}`;
    const r = `vsir_${b64(randomBytes(32))}`;
    access.set(a, { grant, expires: Date.now() + config.accessTtlSec * 1000 });
    refresh.set(r, grant);
    grant.prevRefresh = grant.refresh || null;
    grant.refresh = r;
    return { access_token: a, token_type: "Bearer", expires_in: config.accessTtlSec, refresh_token: r, scope: "ide" };
  }

  const server: Server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", base || "http://127.0.0.1");
    const query = Object.fromEntries(url.searchParams);
    const path = url.pathname;
    const entry: LogEntry = { method: req.method ?? "GET", path, query, bearer: /^Bearer vsi_/.test(req.headers.authorization ?? ""), contract: (req.headers["valystrum-ide-contract"] as string) ?? null, client: (req.headers["valystrum-ide-client"] as string) ?? null };

    // ── Control ──────────────────────────────────────────────────────────────
    if (path.startsWith("/__stub/")) {
      if (path === "/__stub/log") return json(res, 200, log);
      if (path === "/__stub/reset") {
        const b = JSON.parse((await read(req)) || "{}") as { commitSha?: unknown };
        config = { ...defaults(), ...(typeof b.commitSha === "string" ? { commitSha: b.commitSha } : {}) };
        log.length = 0;
        return json(res, 200, {});
      }
      if (path === "/__stub/config") { const patch = JSON.parse(await read(req)) as Partial<StubConfig>; config = { ...config, ...patch }; return json(res, 200, {}); }
      if (path === "/__stub/expire") { for (const a of access.values()) a.expires = 0; return json(res, 200, {}); }
      if (path === "/__stub/grants") return json(res, 200, [...grants.values()].map((g) => ({ id: g.id, revoked: g.revoked })));
      return json(res, 404, {});
    }
    log.push(entry);

    // ── OAuth ────────────────────────────────────────────────────────────────
    if (path === "/api/oauth/register" && req.method === "POST") {
      const body = JSON.parse((await read(req)) || "{}") as { client_name?: string; redirect_uris?: string[] };
      entry.body = body;
      if (typeof body.client_name === "string" && refusesBrand(body.client_name)) return json(res, 400, { error: "invalid_client_metadata", error_description: "client_name must not imitate Valystrum" });
      if (!Array.isArray(body.redirect_uris) || !body.redirect_uris.every(loopbackOk)) return json(res, 400, { error: "invalid_redirect_uri" });
      const id = `client-${b64(randomBytes(6))}`;
      clients.set(id, body.redirect_uris);
      return json(res, 201, { client_id: id, client_name: body.client_name, redirect_uris: body.redirect_uris, token_endpoint_auth_method: "none" });
    }
    if (path === "/oauth/authorize" && req.method === "GET") {
      const q = query;
      entry.body = { ...q, code_challenge: q["code_challenge"] ? "<set>" : undefined, state: q["state"] ? "<set>" : undefined };
      const reg = clients.get(q["client_id"] ?? "");
      const bad = (why: string) => { res.writeHead(400, { "content-type": "text/html" }); res.end(`<h1>This connection request cannot be used</h1><p>${why}</p>`); };
      if (!reg || !q["redirect_uri"] || !reg.some((r) => sameSansPort(r, q["redirect_uri"]!))) return bad("client or redirect");
      if (q["response_type"] !== "code" || q["code_challenge_method"] !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(q["code_challenge"] ?? "")) return bad("pkce");
      if (q["scope"] !== "ide") return bad("scope");
      if (q["resource"] !== `${base}/api/ide`) return bad("resource");
      const to = new URL(q["redirect_uri"]!);
      if (q["state"]) to.searchParams.set("state", q["state"]);
      to.searchParams.set("iss", base);
      if (config.consent === "deny") to.searchParams.set("error", "access_denied");
      else {
        const code = b64(randomBytes(24));
        codes.set(code, { clientId: q["client_id"]!, redirectUri: q["redirect_uri"]!, challenge: q["code_challenge"]!, used: false });
        to.searchParams.set("code", code);
      }
      res.writeHead(302, { location: to.toString() });
      return res.end();
    }
    if (path === "/api/oauth/token" && req.method === "POST") {
      const form = new URLSearchParams(await read(req));
      entry.body = { grant_type: form.get("grant_type"), resource: form.get("resource"), has_verifier: form.has("code_verifier") };
      const err = (error: string, status = 400) => json(res, status, { error });
      if (!clients.has(form.get("client_id") ?? "")) return err("invalid_client", 401);
      if (form.get("resource") !== `${base}/api/ide`) return err("invalid_target");
      if (form.get("grant_type") === "authorization_code") {
        const c = codes.get(form.get("code") ?? "");
        if (!c || c.used || c.clientId !== form.get("client_id") || c.redirectUri !== form.get("redirect_uri")) return err("invalid_grant");
        c.used = true;
        const verifier = form.get("code_verifier") ?? "";
        if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || createHash("sha256").update(verifier).digest("base64url") !== c.challenge) return err("invalid_grant");
        const grant: Grant = { id: `g${grants.size + 1}`, clientId: c.clientId, refresh: "", prevRefresh: null, revoked: false };
        grants.set(grant.id, grant);
        return json(res, 200, mint(grant));
      }
      if (form.get("grant_type") === "refresh_token") {
        const token = form.get("refresh_token") ?? "";
        const g = refresh.get(token);
        if (!g || g.revoked) return err("invalid_grant");
        if (g.refresh !== token) { g.revoked = true; return err("invalid_grant"); } // reuse: the grant ends
        return json(res, 200, mint(g));
      }
      return err("unsupported_grant_type");
    }
    if (path === "/api/oauth/revoke" && req.method === "POST") {
      const form = new URLSearchParams(await read(req));
      const g = refresh.get(form.get("token") ?? "");
      if (g) g.revoked = true;
      res.writeHead(200); return res.end();
    }

    // ── The door ─────────────────────────────────────────────────────────────
    if (path.startsWith("/api/ide/")) {
      if (config.drop) { req.socket.destroy(); return; }
      const raw = req.method === "POST" ? await read(req) : "";
      if (raw) { try { entry.body = JSON.parse(raw); } catch { entry.body = "not json"; } }
      const h = { "valystrum-ide-contract": "1", "valystrum-ide-contract-supported": config.supported };
      if (config.fail) return json(res, config.fail.status, config.fail.body ?? "", { ...h, ...(config.fail.headers ?? {}) });
      if (entry.contract !== "1") return json(res, 400, { ok: false, error: { code: "contract_required", message: "Send the contract header." } }, h);
      const bearer = /^Bearer (vsi_\S+)$/.exec(req.headers.authorization ?? "")?.[1];
      const a = bearer ? access.get(bearer) : undefined;
      if (!a || a.expires < Date.now() || a.grant.revoked) return json(res, 401, { ok: false, error: { code: "invalid_token", message: "Sign in to Valystrum again from your editor." } }, h);

      // The routes v0.56.0 added: an older Valystrum answers 404 with no body.
      const newRoute = path === "/api/ide/session" || path === "/api/ide/exception-requests" || path === "/api/ide/explain" || path === "/api/ide/ai-inventory" || path === "/api/ide/crypto-inventory" || path === "/api/ide/advice" || path === "/api/ide/gate" || path === "/api/ide/controls" || path === "/api/ide/feedback";
      if (config.older && newRoute) { res.writeHead(404); return res.end(); }
      const refuse = (status: number, code: string, message: string) => json(res, status, { ok: false, error: { code, message } }, h);
      /** The repository a request names by `repo` or by `remote`, or the refusal the platform gives. */
      const named = (repo: unknown, remote: unknown): string | Response | null => {
        if ((repo === undefined || repo === "") === (remote === undefined || remote === "")) { refuse(400, "invalid_request", "Name the repository with repo or with remote, one of them."); return null; }
        if (typeof remote === "string") {
          if (/^\s*(?:[a-z][a-z0-9+.-]*:\/\/)?[^/@\s:]+:[^/@\s]*@/i.test(remote)) { refuse(400, "invalid_request", "remote carries a password or token: send the address without credentials."); return null; }
          if (/@/.test(remote)) { refuse(400, "invalid_request", "The stub is stricter than the platform: it refuses any user name in a remote, so a test sees the extension strip it."); return null; }
          const name = repoOfRemote(remote);
          if (!name || name.split("/").length < 2) { refuse(400, "invalid_request", "remote is not the address of a git repository."); return null; }
          return name;
        }
        return String(repo);
      };
      if (path === "/api/ide/session" && req.method === "GET") return json(res, 200, { ok: true, data: { organisation: config.organisation, ...(config.features ? { features: config.features } : {}) } }, h);
      if (path === "/api/ide/exception-requests") {
        let repo: string | Response | null;
        if (req.method === "GET") repo = named(query["repo"], query["remote"]);
        else { const b = (entry.body ?? {}) as Record<string, unknown>; repo = named(b["repo"], b["remote"]); }
        if (repo === null) return;
        if (!config.knownRepos.some((r) => r.toLowerCase() === String(repo).toLowerCase())) return refuse(404, "unknown_repository", "Valystrum holds no repository of this name for your organisation. A repository appears after its first pipeline scan.");
        if (req.method === "GET") return json(res, 200, { ok: true, data: { repository: { id: "r1", fullName: String(repo) }, requests: config.requests, more: 0 } }, h);
        const b = entry.body as { findingId?: unknown; kind?: unknown; reason?: unknown };
        const sample = sampleFindings(String(repo), config.commitSha);
        const row = sample.findings.map((f) => f.finding).find((f) => f && f.id === b.findingId);
        if (typeof b.reason !== "string" || !b.reason.trim() || b.reason.length > 2000 || (b.kind !== "false_positive" && b.kind !== "accepted_risk")) return refuse(400, "invalid_request", "Send { repo or remote, findingId, kind, reason, reviewAt? } as JSON.");
        if (!row) return refuse(404, "unknown_finding", "That finding is not a finding of this repository in your organisation.");
        if (row.status !== "open") return refuse(422, "finding_not_open", "Only an open finding can be asked to close.");
        if (config.requests.some((q) => q["findingId"] === row.id && q["kind"] === b.kind && q["state"] === "pending")) return refuse(409, "request_exists", "A request of this kind already waits for this finding.");
        const made = { id: `q${config.requests.length + 1}`, findingId: row.id, finding: { number: row.number, status: row.status, url: `${base}/next/findings/${row.id}` }, kind: b.kind, reason: b.reason, reviewAt: null, state: "pending", createdAt: "2026-12-11T10:00:00.000Z", expiresAt: "2027-01-10T10:00:00.000Z", needsSecond: b.kind === "accepted_risk", approvalsLeft: b.kind === "accepted_risk" ? 2 : 1, decisions: [] };
        config.requests = [made, ...config.requests];
        return json(res, 200, { ok: true, data: { request: made } }, h);
      }
      if (path === "/api/ide/crypto-inventory" && req.method === "GET") {
        const repo = named(query["repo"], query["remote"]);
        if (repo === null) return;
        return json(res, 200, { ok: true, data: { repository: { id: "r1", fullName: String(repo) }, items: [{ kind: "algorithm", name: "MD5", pqClass: "broken", weak: "MD5 is broken", review: "unreviewed", expires: null }], truncated: false } }, h);
      }
      if (path === "/api/ide/ai-inventory" && req.method === "GET") {
        const repo = named(query["repo"], query["remote"]);
        if (repo === null) return;
        if (!config.knownRepos.some((r) => r.toLowerCase() === String(repo).toLowerCase())) return refuse(404, "unknown_repository", "Valystrum holds no repository of this name for your organisation. A repository appears after its first pipeline scan.");
        return json(res, 200, { ok: true, data: { repository: { id: "r1", fullName: String(repo) }, items: config.aiItems, truncated: config.aiTruncated } }, h);
      }
      if (path === "/api/ide/gate" && req.method === "GET") {
        if (Object.keys(query).some((k) => k !== "repo" && k !== "remote")) return refuse(400, "invalid_request", "Name the repository with repo or with remote, one of them, and nothing else.");
        const repo = named(query["repo"], query["remote"]);
        if (repo === null) return;
        if (!config.knownRepos.some((r) => r.toLowerCase() === String(repo).toLowerCase())) return refuse(404, "unknown_repository", "Valystrum holds no repository of this name for your organisation. A repository appears after its first pipeline scan.");
        return json(res, 200, { ok: true, data: { repository: { id: "r1", fullName: String(repo) }, pipelineConnected: config.pipelineConnected, gate: config.gate } }, h);
      }
      if (path === "/api/ide/controls" && req.method === "GET") {
        if (Object.keys(query).length) return refuse(400, "invalid_request", "This read takes no parameters.");
        return json(res, 200, { ok: true, data: { rows: config.controls } }, h);
      }
      if (path === "/api/ide/feedback" && req.method === "POST") {
        config.feedback.push(entry.body);
        const note = (entry.body as { note?: unknown }).note;
        if (typeof note === "string" && note.includes("AKIA")) return refuse(422, "secret_in_note", "This note looks like it holds a secret, such as a key or a token. Remove it and send the note again.");
        return json(res, 200, { ok: true, data: {} }, h);
      }
      if (path === "/api/ide/advice" && req.method === "GET") return json(res, 200, { ok: true, data: { rule: query["rule"] ?? "", advice: config.advice[query["rule"] ?? ""] ?? null } }, h);
      if (path === "/api/ide/explain" && req.method === "POST") {
        const b = (entry.body ?? {}) as Record<string, unknown>;
        if (named(b["repo"], b["remote"]) === null) return;
        return json(res, config.explain.status, config.explain.body, h);
      }

      if (path === "/api/ide/findings" && req.method === "GET") {
        const named_ = named(query["repo"], query["remote"]);
        if (named_ === null) return;
        const repo = String(named_);
        if (!config.knownRepos.some((r) => r.toLowerCase() === repo.toLowerCase())) return json(res, 404, { ok: false, error: { code: "unknown_repository", message: "Valystrum holds no repository of this name for your organisation. A repository appears after its first pipeline scan." } }, h);
        const data = (config.findings ?? sampleFindings(repo, config.commitSha)) as object;
        const text = JSON.stringify(data).replaceAll("__BASE__", base);
        const etag = `"${createHash("sha256").update(text).digest("hex").slice(0, 16)}"`;
        if (req.headers["if-none-match"] === etag) { res.writeHead(304, { ...h, etag }); return res.end(); }
        return json(res, 200, { ok: true, data: JSON.parse(text) }, { ...h, etag, "cache-control": "private, no-cache" });
      }
      if (path === "/api/ide/scan" && req.method === "POST") {
        const b = entry.body as { repo: string; files: Array<{ path: string; content: string }> };
        if (b.files.length > 5) return json(res, 422, { ok: false, error: { code: "too_many_files", message: "A request checks at most 5 files." } }, h);
        if (b.files.some((f) => /(^|\/)\.env/.test(f.path))) return json(res, 422, { ok: false, error: { code: "secret_file", message: "files[0] is a secrets file by its name." } }, h);
        if (config.scanDelayMs) await new Promise((r) => setTimeout(r, config.scanDelayMs));
        const files = b.files.map((f) => {
          const unread = config.unreadFiles.includes(f.path);
          const answered = config.scanStatus === "ok" ? !unread : false;
          return { path: f.path, scanned: answered, cached: false, findings: answered ? (config.scanFindings[f.path] ?? []) : [] };
        });
        return json(res, 200, { ok: true, data: { status: config.scanStatus, ...(config.scanStatus === "delayed" ? { retryAfter: 1 } : {}), files, rulesets: { sast: "stub" } } }, h);
      }
      if (path === "/api/ide/packages/check" && req.method === "POST") return json(res, 200, { ok: true, data: config.packages }, h);
      return json(res, 404, { ok: false, error: { code: "invalid_request", message: "no such route" } }, h);
    }
    res.writeHead(404); res.end();
  });

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
  return {
    url: base, port, grants, log,
    get config() { return config; },
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}
