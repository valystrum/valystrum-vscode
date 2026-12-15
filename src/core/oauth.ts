/**
 * Sign in as ADR-0220 section 4 and ADR-0170 define it: dynamic client registration (RFC 7591), the authorization code
 * flow with PKCE S256 and a loopback redirect (RFC 8252), scope `ide`, resource `<server>/api/ide` (RFC 8707), and
 * refresh with rotation. The extension is a public client: no secret.
 *
 * Nothing here logs a token, a code, a verifier or a state.
 */
import { serverWait } from "./backoff.ts";
import { HttpFailure, type Http } from "./http.ts";

export const SCOPE = "ide";
const NO_TIMEOUT_GUESS = 10_000;

export interface Tokens {
  accessToken: string;
  /** Epoch milliseconds the access token stops working. */
  accessExpiresAt: number;
  refreshToken: string;
}

export type OAuthFailure =
  | { kind: "invalid_grant" }
  | { kind: "invalid_client" }
  | { kind: "refused"; error: string; description?: string }
  | { kind: "rate_limited"; retryAfterSec: number }
  | { kind: "unreachable"; reason: "timeout" | "network" | "cancelled" }
  | { kind: "bad_answer" };

export type OAuthResult<T> = { ok: true; value: T } | { ok: false; failure: OAuthFailure };

/**
 * The name the extension registers under (RFC 7591 `client_name`), which the consent page shows first and an owner's email
 * repeats. Valystrum refuses a name that carries its brand ("Valystrum", "Continuous Compliance"), however disguised
 * (ADR-0220 amendment of 2026-12-10, ADR-0170): the extension is a third party's client of Valystrum, so it says what it
 * is. A known editor is named after it so an owner can tell connections apart; anything else is just "Editor extension",
 * because the editor's own name is text a fork chooses and could be anything, the brand included.
 */
export function clientNameFor(appName: string): string {
  const known: Array<[RegExp, string]> = [
    [/^visual studio code\b.*\binsiders\b/i, "VS Code Insiders"],
    [/^visual studio code\b/i, "VS Code"],
    [/^vscodium\b/i, "VSCodium"],
    [/^cursor$/i, "Cursor"],
    [/^windsurf\b/i, "Windsurf"],
    [/^positron\b/i, "Positron"],
    [/^code - oss$/i, "Code OSS"],
  ];
  const editor = known.find(([re]) => re.test(appName.trim()))?.[1];
  return editor ? `Editor extension (${editor})` : "Editor extension";
}

export const resourceOf = (baseUrl: string) => `${baseUrl}/api/ide`;

const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

export interface Pkce { verifier: string; challenge: string }

/** RFC 7636: a 43 character verifier from 32 random bytes, and its S256 challenge. Uses WebCrypto, which Node and the editor have. */
export async function makePkce(): Promise<Pkce> {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return { verifier, challenge: b64url(digest) };
}

export const makeState = () => b64url(crypto.getRandomValues(new Uint8Array(24)));

/** The page the person opens in the browser. */
export function authorizeUrl(p: { baseUrl: string; clientId: string; redirectUri: string; challenge: string; state: string; organisation?: string }): string {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: p.clientId,
    redirect_uri: p.redirectUri,
    code_challenge: p.challenge,
    code_challenge_method: "S256",
    scope: SCOPE,
    resource: resourceOf(p.baseUrl),
    state: p.state,
  });
  const consent = `/oauth/authorize?${q}`;
  // With an organisation named, ask the login page to sign in to that one and come back to the consent page (the same
  // link the consent page's own "Not you?" uses). Otherwise the browser's own organisation is used.
  return p.organisation
    ? `${p.baseUrl}/login?${new URLSearchParams({ org: p.organisation, callbackUrl: consent })}`
    : `${p.baseUrl}${consent}`;
}

async function call(http: Http, url: string, init: { method: "POST"; contentType: string; body: string }, signal?: AbortSignal): Promise<OAuthResult<{ status: number; json: unknown; retryAfterSec: number }>> {
  try {
    const res = await http({ method: init.method, url, headers: { "content-type": init.contentType, accept: "application/json" }, body: init.body, timeoutMs: NO_TIMEOUT_GUESS, signal });
    let json: unknown = null;
    try { json = res.text ? JSON.parse(res.text) : null; } catch { json = null; }
    const retry = Number(res.headers["retry-after"]);
    return { ok: true, value: { status: res.status, json, retryAfterSec: retry > 0 ? serverWait(retry) : 5 } };
  } catch (e) {
    return { ok: false, failure: { kind: "unreachable", reason: e instanceof HttpFailure ? e.reason : "network" } };
  }
}

const field = (json: unknown, k: string): string | undefined => {
  const v = typeof json === "object" && json !== null ? (json as Record<string, unknown>)[k] : undefined;
  return typeof v === "string" ? v : undefined;
};

function oauthError(status: number, json: unknown, retryAfterSec: number): OAuthFailure {
  if (status === 429) return { kind: "rate_limited", retryAfterSec };
  // A 5xx (a restart, a proxy in between) says nothing about the grant: it is a server that cannot be reached now.
  if (status >= 500) return { kind: "unreachable", reason: "network" };
  const error = field(json, "error") ?? "";
  // The grant or the registration is gone only when the endpoint itself says so: an OAuth error (RFC 6749 section 5.2,
  // 400 or 401). Valystrum's /api/oauth/token answers invalid_grant for an ended, reused or expired grant and
  // invalid_client for an unknown registration; a firewall's page or another status says neither.
  const said = status === 400 || status === 401;
  if (said && error === "invalid_grant") return { kind: "invalid_grant" };
  if (said && error === "invalid_client") return { kind: "invalid_client" };
  return { kind: "refused", error: error || `http_${status}`, description: field(json, "error_description") };
}

/**
 * RFC 7591. One registration per install and server, kept by the caller. The redirects have no port: a loopback port may
 * differ (RFC 8252 section 7.3). `localhost` is registered too, for a remote window, where the editor forwards the port
 * and names it localhost.
 */
export async function registerClient(http: Http, baseUrl: string, clientName: string, signal?: AbortSignal): Promise<OAuthResult<{ clientId: string }>> {
  const r = await call(http, `${baseUrl}/api/oauth/register`, { method: "POST", contentType: "application/json", body: JSON.stringify({ client_name: clientName, redirect_uris: ["http://127.0.0.1/callback", "http://localhost/callback"] }) }, signal);
  if (!r.ok) return r;
  const id = field(r.value.json, "client_id");
  return r.value.status === 201 && id ? { ok: true, value: { clientId: id } } : { ok: false, failure: r.value.status === 201 ? { kind: "bad_answer" } : oauthError(r.value.status, r.value.json, r.value.retryAfterSec) };
}

function tokensFrom(json: unknown, now: number): Tokens | null {
  const access = field(json, "access_token");
  const refresh = field(json, "refresh_token");
  const expires = typeof json === "object" && json !== null ? (json as Record<string, unknown>)["expires_in"] : undefined;
  if (!access || !refresh || typeof expires !== "number" || !(expires > 0)) return null;
  return { accessToken: access, refreshToken: refresh, accessExpiresAt: now + expires * 1000 };
}

async function tokenCall(http: Http, baseUrl: string, form: Record<string, string>, now: number, signal?: AbortSignal): Promise<OAuthResult<Tokens>> {
  const r = await call(http, `${baseUrl}/api/oauth/token`, { method: "POST", contentType: "application/x-www-form-urlencoded", body: new URLSearchParams({ ...form, resource: resourceOf(baseUrl) }).toString() }, signal);
  if (!r.ok) return r;
  if (r.value.status !== 200) return { ok: false, failure: oauthError(r.value.status, r.value.json, r.value.retryAfterSec) };
  const t = tokensFrom(r.value.json, now);
  return t ? { ok: true, value: t } : { ok: false, failure: { kind: "bad_answer" } };
}

export const exchangeCode = (http: Http, p: { baseUrl: string; clientId: string; code: string; redirectUri: string; verifier: string }, now = Date.now(), signal?: AbortSignal) =>
  tokenCall(http, p.baseUrl, { grant_type: "authorization_code", client_id: p.clientId, code: p.code, redirect_uri: p.redirectUri, code_verifier: p.verifier }, now, signal);

export const refreshTokens = (http: Http, p: { baseUrl: string; clientId: string; refreshToken: string }, now = Date.now(), signal?: AbortSignal) =>
  tokenCall(http, p.baseUrl, { grant_type: "refresh_token", client_id: p.clientId, refresh_token: p.refreshToken }, now, signal);

/** RFC 7009: end the grant on the server when the person signs out. Best effort: the caller forgets the tokens either way. */
export async function revokeToken(http: Http, p: { baseUrl: string; clientId: string; token: string }): Promise<boolean> {
  const r = await call(http, `${p.baseUrl}/api/oauth/revoke`, { method: "POST", contentType: "application/x-www-form-urlencoded", body: new URLSearchParams({ token: p.token, client_id: p.clientId }).toString() });
  return r.ok && r.value.status === 200;
}
