/**
 * The signed-in session: where the tokens are kept (by the caller, in the editor's secret storage), when the access
 * token is renewed, and what happens when it cannot be.
 *
 * Valystrum rotates the refresh token on every use and ends the whole grant if an old one is presented again
 * (ADR-0170, reuse detection). Two editor windows share one stored session, so two refreshes at once would end it.
 * A refresh therefore runs under a lock the caller provides (shared by every window), and after the lock is taken the
 * stored session is read again: if another window has already renewed it, that session is used and nothing is sent.
 */
import { serverWait } from "./backoff.ts";
import type { Http } from "./http.ts";
import { refreshTokens, revokeToken, type OAuthFailure, type Tokens } from "./oauth.ts";

export interface StoredSession {
  /** Made at sign-in, so what was read for one sign-in is never shown under the next. A session of 0.1.1 has none. */
  id?: string;
  baseUrl: string;
  clientId: string;
  tokens: Tokens;
  signedInAt: number;
}

export interface SessionStore {
  /** The session made for the server this store belongs to, or null. */
  read(): Promise<StoredSession | null>;
  /** The stored session whatever server it was made for, so sign-out can end it there. Without it, `read`. */
  readAny?(): Promise<StoredSession | null>;
  write(s: StoredSession): Promise<void>;
  clear(): Promise<void>;
}

/**
 * A stored session read back: null when it is damaged, or when it was made for another server than `baseUrl` (a token is
 * never sent to another address; null is no usable address). Without `baseUrl`, whichever server it was made for.
 */
export function parseSession(raw: string | undefined, baseUrl?: string | null): StoredSession | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as StoredSession;
    const ok = typeof s.baseUrl === "string" && typeof s.clientId === "string" && typeof s.tokens?.accessToken === "string" && typeof s.tokens.refreshToken === "string" && typeof s.tokens.accessExpiresAt === "number";
    return ok && (baseUrl === undefined || s.baseUrl === baseUrl) ? s : null;
  } catch { return null; }
}

/**
 * Version 0.1.1 and before kept the session in the main extension's own secret storage. It ends that grant on the server
 * it was made for (best effort); the caller then deletes it. True when there was one.
 */
export async function endLegacySession(raw: string | undefined, http: Http): Promise<boolean> {
  const s = parseSession(raw);
  if (!s) return false;
  await revokeToken(http, { baseUrl: s.baseUrl, clientId: s.clientId, token: s.tokens.refreshToken }).catch(() => false);
  return true;
}

export interface RefreshLock { run<T>(fn: () => Promise<T>): Promise<T> }

/** The lock cannot be made on this machine now (a folder that cannot be written, a file another program keeps busy). */
export class LockUnavailable extends Error {}

export type TokenAnswer =
  | { ok: true; token: string }
  | { ok: false; reason: "signed_out" }
  | { ok: false; reason: "unreachable" }
  | { ok: false; reason: "rate_limited"; retryAfterSec: number };

/** Where a request gets its access token: the session itself, or (in the workspace part) the sign-in part through the editor. */
export interface TokenSource { token(rejected?: string): Promise<TokenAnswer> }

/** An access token is renewed when it has less than this left, so a call never starts with one about to end. */
const RENEW_BEFORE_MS = 60_000;

export class SessionManager {
  private inflight: Promise<TokenAnswer> | null = null;
  /** Until when Valystrum asked this window not to renew (a 429 on the token endpoint). */
  private waitUntil = 0;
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
      // Valystrum asked to wait: no token call until then, whichever path asks (the hand-out, or a renewal after a 401).
      const wait = this.waitUntil - this.now();
      if (wait > 0) return { ok: false, reason: "rate_limited", retryAfterSec: Math.ceil(wait / 1000) } as const;

      const r = await refreshTokens(this.deps.http, { baseUrl: s.baseUrl, clientId: s.clientId, refreshToken: s.tokens.refreshToken }, this.now());
      if (r.ok) {
        // Read again: a sign-out (or another sign-in) while the server answered must not be undone by this write. The
        // new grant is then ended, since the person ended the one it came from.
        const now = await this.deps.store.read();
        if (now?.tokens.refreshToken !== s.tokens.refreshToken) {
          await this.revoke(s, r.value.refreshToken);
          return now ? { ok: true, token: now.tokens.accessToken } as const : { ok: false, reason: "signed_out" } as const;
        }
        await this.deps.store.write({ ...s, tokens: r.value });
        return { ok: true, token: r.value.accessToken } as const;
      }
      return this.failed(r.failure, s);
    // A renewal never runs without the lock: when it cannot be made, the renewal cannot be made now and the session is kept.
    }).catch((e: unknown) => { if (e instanceof LockUnavailable) return { ok: false, reason: "unreachable" } as const; throw e; });
  }

  /**
   * Sign-out and a new sign-in go on without a lock that cannot be made: each reads the store before it writes, as a
   * renewal does after its answer, and no renewal runs without the lock.
   */
  private locked<T>(fn: () => Promise<T>): Promise<T> {
    return this.deps.lock.run(fn).catch((e: unknown) => { if (e instanceof LockUnavailable) return fn(); throw e; });
  }

  /**
   * Ends the grant on the server (best effort) and forgets the tokens. It runs under the renewal lock, so a renewal under
   * way finishes first and the token that is ended is the live one, not one the renewal has just replaced. A session made
   * for another server (the address was changed since) is ended at its own address.
   */
  async signOut(): Promise<void> {
    await this.locked(async () => {
      const s = await (this.deps.store.readAny?.() ?? this.deps.store.read());
      if (s) await this.revoke(s, s.tokens.refreshToken);
      await this.deps.store.clear();
    });
  }

  /**
   * Stores a new sign-in. The session it replaces (another account or organisation, or the same person again) is ended on
   * its own server first. A sign-in that was cancelled or signed out of while its code was exchanged (`cancelled`) stores
   * nothing and ends the grant it was given. Returns whether it was stored.
   */
  async replace(next: StoredSession, cancelled: () => boolean): Promise<boolean> {
    return this.locked(async () => {
      if (cancelled()) { await this.revoke(next, next.tokens.refreshToken); return false; }
      const old = await (this.deps.store.readAny?.() ?? this.deps.store.read());
      if (old) await this.revoke(old, old.tokens.refreshToken);
      // Cancel or Sign out while the old session was being ended: the new one is ended too, and the old one (ended on its
      // server now) is not left stored.
      if (cancelled()) { await this.revoke(next, next.tokens.refreshToken); if (old) await this.deps.store.clear(); return false; }
      await this.deps.store.write(next);
      return true;
    });
  }

  private revoke(s: StoredSession, token: string): Promise<boolean> {
    return revokeToken(this.deps.http, { baseUrl: s.baseUrl, clientId: s.clientId, token }).catch(() => false);
  }

  private async failed(f: OAuthFailure, used: StoredSession): Promise<TokenAnswer> {
    if (f.kind === "rate_limited") {
      this.waitUntil = this.now() + serverWait(f.retryAfterSec) * 1000;
      return { ok: false, reason: "rate_limited", retryAfterSec: f.retryAfterSec };
    }
    // Only the server's clear answer that the grant or the registration is gone ends the session. Anything else (no
    // answer, a 5xx, a firewall's 403 or 404 page, a 408, an invalid_request) says nothing about the grant: it cannot be
    // renewed now, the session is kept, and the next request tries again.
    if (f.kind !== "invalid_grant" && f.kind !== "invalid_client") return { ok: false, reason: "unreachable" };
    // The grant has ended (signed out elsewhere, 90 days, seat gone) or the registration is unknown to the server.
    // Unless a window on another process rotated it in the meantime: then theirs is the live one.
    const now = await this.deps.store.read();
    if (now && now.tokens.refreshToken !== used.tokens.refreshToken) return { ok: true, token: now.tokens.accessToken };
    await this.deps.store.clear();
    this.deps.onSignedOut?.(f.kind === "invalid_client" ? "unregistered" : "ended");
    return { ok: false, reason: "signed_out" };
  }
}
