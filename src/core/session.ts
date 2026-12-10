/**
 * The signed-in session: where the tokens are kept (by the caller, in the editor's secret storage), when the access
 * token is renewed, and what happens when it cannot be.
 *
 * Valystrum rotates the refresh token on every use and ends the whole grant if an old one is presented again
 * (ADR-0170, reuse detection). Two editor windows share one stored session, so two refreshes at once would end it.
 * A refresh therefore runs under a lock the caller provides (shared by every window), and after the lock is taken the
 * stored session is read again: if another window has already renewed it, that session is used and nothing is sent.
 */
import type { Http } from "./http.ts";
import { refreshTokens, type OAuthFailure, type Tokens } from "./oauth.ts";

export interface StoredSession {
  baseUrl: string;
  clientId: string;
  tokens: Tokens;
  signedInAt: number;
}

export interface SessionStore {
  read(): Promise<StoredSession | null>;
  write(s: StoredSession): Promise<void>;
  clear(): Promise<void>;
}

export interface RefreshLock { run<T>(fn: () => Promise<T>): Promise<T> }

export type TokenAnswer =
  | { ok: true; token: string }
  | { ok: false; reason: "signed_out" }
  | { ok: false; reason: "unreachable" }
  | { ok: false; reason: "rate_limited"; retryAfterSec: number };

/** An access token is renewed when it has less than this left, so a call never starts with one about to end. */
const RENEW_BEFORE_MS = 60_000;

export class SessionManager {
  private inflight: Promise<TokenAnswer> | null = null;
  private readonly deps: { http: Http; store: SessionStore; lock: RefreshLock; now?: () => number; onSignedOut?: (why: "ended" | "unregistered") => void };
  constructor(deps: { http: Http; store: SessionStore; lock: RefreshLock; now?: () => number; onSignedOut?: (why: "ended" | "unregistered") => void }) { this.deps = deps; }

  private now() { return (this.deps.now ?? Date.now)(); }

  /** The access token to use, renewed first when it is about to end. `rejected` is a token the server refused: renew even if it looks fresh. */
  async token(rejected?: string): Promise<TokenAnswer> {
    const s = await this.deps.store.read();
    if (!s) return { ok: false, reason: "signed_out" };
    if (!rejected && s.tokens.accessExpiresAt - this.now() > RENEW_BEFORE_MS) return { ok: true, token: s.tokens.accessToken };
    this.inflight ??= this.renew(rejected).finally(() => { this.inflight = null; });
    return this.inflight;
  }

  private renew(rejected: string | undefined): Promise<TokenAnswer> {
    return this.deps.lock.run(async () => {
      // Read again under the lock: another window may have renewed while this one waited.
      const s = await this.deps.store.read();
      if (!s) return { ok: false, reason: "signed_out" } as const;
      const fresh = s.tokens.accessToken !== rejected && s.tokens.accessExpiresAt - this.now() > RENEW_BEFORE_MS;
      if (fresh) return { ok: true, token: s.tokens.accessToken } as const;

      const r = await refreshTokens(this.deps.http, { baseUrl: s.baseUrl, clientId: s.clientId, refreshToken: s.tokens.refreshToken }, this.now());
      if (r.ok) {
        await this.deps.store.write({ ...s, tokens: r.value });
        return { ok: true, token: r.value.accessToken } as const;
      }
      return this.failed(r.failure, s);
    });
  }

  private async failed(f: OAuthFailure, used: StoredSession): Promise<TokenAnswer> {
    if (f.kind === "unreachable" || f.kind === "bad_answer") return { ok: false, reason: "unreachable" };
    if (f.kind === "rate_limited") return { ok: false, reason: "rate_limited", retryAfterSec: f.retryAfterSec };
    // The grant has ended (signed out elsewhere, 90 days, seat gone) or the registration is unknown to the server.
    // Unless a window on another process rotated it in the meantime: then theirs is the live one.
    const now = await this.deps.store.read();
    if (now && now.tokens.refreshToken !== used.tokens.refreshToken) return { ok: true, token: now.tokens.accessToken };
    await this.deps.store.clear();
    this.deps.onSignedOut?.(f.kind === "invalid_client" ? "unregistered" : "ended");
    return { ok: false, reason: "signed_out" };
  }
}
