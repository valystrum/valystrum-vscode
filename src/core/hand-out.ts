/**
 * How the access token gets from the sign-in part to the part that reads the workspace (docs/remote-windows.md).
 *
 * The sign-in part runs on the person's own machine in every window. It keeps the refresh token and renews, and hands
 * out a session that carries the access token only, through the editor's authentication API. The workspace part, which
 * runs on the remote machine in a remote window, asks for that session before a request, and after a refused token asks
 * the sign-in part to renew: that answer says whether it could, never a token.
 */
import { serverWait } from "./backoff.ts";
import type { SessionManager, StoredSession, TokenAnswer, TokenSource } from "./session.ts";

/** The editor's authentication provider id. */
export const PROVIDER_ID = "valystrum";
/** The sign-in part, a separate extension of kind "ui" that the main one depends on. */
export const SIGN_IN_EXTENSION = "valystrum.valystrum-sign-in";
/** The sign-in part's commands, which the workspace part runs. None answers a token. */
export const SIGN_IN_COMMANDS = { signIn: "valystrum.signin.signIn", signOut: "valystrum.signin.signOut", renew: "valystrum.signin.renew" } as const;

/** A session as the editor hands it to an extension: the access token, never the refresh token. */
export interface HandedSession { id: string; accessToken: string; account: { id: string; label: string }; scopes: string[] }

export type RenewAnswer = { ok: true } | Exclude<TokenAnswer, { ok: true }>;

/** The account a session is listed under: the server's host, which the editor shows under Accounts. */
export const accountFor = (baseUrl: string) => ({ id: baseUrl, label: new URL(baseUrl).host });

/** The sign-in part's side. `address()` is the server address this machine's settings name, or null when it is not one. */
export class TokenDesk {
  private readonly d: { address(): string | null; manager(baseUrl: string): SessionManager; read(baseUrl: string): Promise<StoredSession | null> };
  constructor(d: TokenDesk["d"]) { this.d = d; }

  /**
   * The sessions for `scopes` (one server address), with an access token renewed first when it is about to end. Only for
   * the address the settings name: another extension cannot have a session made or handed out for a server of its choice.
   */
  async sessions(scopes?: readonly string[]): Promise<HandedSession[]> {
    const base = this.d.address();
    if (!base || (scopes && (scopes.length !== 1 || scopes[0] !== base))) return [];
    const t = await this.d.manager(base).token();
    const s = await this.d.read(base);
    if (!s) return [];
    // A renewal that cannot be made now (offline, asked to wait) hands out the token there is; the request it fails
    // asks for a renewal again, and that answer says why.
    return [{ id: s.id ?? "", accessToken: t.ok ? t.token : s.tokens.accessToken, account: accountFor(base), scopes: [base] }];
  }

  /** A request was refused with `refused`: renew, but only if that is the token handed out now. Answers no token. */
  async renew(arg: unknown): Promise<RenewAnswer> {
    const base = this.d.address();
    const a = (typeof arg === "object" && arg !== null ? arg : {}) as { baseUrl?: unknown; refused?: unknown };
    if (!base || a.baseUrl !== base || typeof a.refused !== "string") return { ok: false, reason: "signed_out" };
    const t = await this.d.manager(base).token(a.refused);
    return t.ok ? { ok: true } : t;
  }
}

/** The workspace part's view of the sign-in part, through the editor. */
export interface SignInPart {
  session(baseUrl: string): Promise<{ id: string; accessToken: string } | undefined>;
  renew(baseUrl: string, refused: string): Promise<unknown>;
}

/** An answer to a renewal, as it came back across the editor: anything else is read as "cannot be reached". */
export function readRenewAnswer(v: unknown): RenewAnswer {
  const r = (typeof v === "object" && v !== null ? v : {}) as { ok?: unknown; reason?: unknown; retryAfterSec?: unknown };
  if (r.ok === true) return { ok: true };
  if (r.reason === "signed_out") return { ok: false, reason: "signed_out" };
  if (r.reason === "rate_limited") return { ok: false, reason: "rate_limited", retryAfterSec: typeof r.retryAfterSec === "number" && r.retryAfterSec > 0 ? r.retryAfterSec : 10 };
  return { ok: false, reason: "unreachable" };
}

export type SignInAnswer = { ok: true } | { ok: false; message: string; cancelled?: boolean };

/** The answer of the sign-in part's sign-in command, as it came back across the editor. */
export function readSignInAnswer(v: unknown): SignInAnswer {
  const r = (typeof v === "object" && v !== null ? v : {}) as { ok?: unknown; message?: unknown; cancelled?: unknown };
  if (r.ok === true) return { ok: true };
  return { ok: false, message: typeof r.message === "string" ? r.message : "The sign-in did not finish.", ...(r.cancelled === true ? { cancelled: true } : {}) };
}

/**
 * The workspace part's token source: the handed session's access token, and a renewal asked for after a refusal. When
 * that renewal is asked to wait, every request waits too (up to 15 minutes), instead of sending the token that was
 * refused and asking again.
 */
export function tokenSource(baseUrl: string, part: SignInPart, now: () => number = Date.now): TokenSource {
  let waitUntil = 0;
  return {
    async token(rejected?: string): Promise<TokenAnswer> {
      const wait = waitUntil - now();
      if (wait > 0) return { ok: false, reason: "rate_limited", retryAfterSec: Math.ceil(wait / 1000) };
      if (rejected) {
        const r = readRenewAnswer(await part.renew(baseUrl, rejected).catch(() => null));
        if (!r.ok && r.reason === "rate_limited") waitUntil = now() + serverWait(r.retryAfterSec) * 1000;
        if (!r.ok) return r;
      }
      const s = await part.session(baseUrl).catch(() => undefined);
      return s ? { ok: true, token: s.accessToken } : { ok: false, reason: "signed_out" };
    },
  };
}
