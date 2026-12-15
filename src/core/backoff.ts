/**
 * Retry timing (plan S5): 2 seconds, doubling to 60, with jitter, so a hundred editors that were refused together do not
 * come back together. The server's own `retryAfter` is a floor, never shortened.
 */
export const BACKOFF = { baseMs: 2_000, maxMs: 60_000 } as const;

/** The longest wait a server can ask for, in seconds. A longer one (or one a timer cannot hold, which fires at once) is read as this. */
export const MAX_SERVER_WAIT_SEC = 900;
export const serverWait = (sec: number): number => (Number.isFinite(sec) ? Math.min(MAX_SERVER_WAIT_SEC, Math.max(0, sec)) : MAX_SERVER_WAIT_SEC);

/**
 * The wait before retry number `attempt` (0 for the first): 2 s, 4 s, 8 s ... capped at 60 s, plus up to half as much
 * again at random, never over 60 s. `random` is injectable so a test pins it.
 */
export function backoffDelay(attempt: number, retryAfterSec = 0, random: () => number = Math.random): number {
  const base = Math.min(BACKOFF.maxMs, BACKOFF.baseMs * 2 ** Math.max(0, Math.min(attempt, 16)));
  const jittered = Math.min(BACKOFF.maxMs, base + random() * (base / 2));
  return Math.max(jittered, Math.max(0, retryAfterSec) * 1000);
}
