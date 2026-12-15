import { promises as fs } from "node:fs";
import { join } from "node:path";
import type { RefreshLock } from "../core/session.ts";

/**
 * One token renewal at a time across every window of the editor on this machine. Valystrum ends a grant whose refresh
 * token is used twice, and every window shares one stored session, so a renewal runs under a lock file made with an
 * atomic create (O_EXCL).
 *
 * The lock lives with the sign-in part, which runs on the person's own machine in every window, local or remote: a local
 * window and a remote one use the same lock, as they use the same stored session. The holder touches the file while it
 * works, so a lock is taken over only when it has not been touched for `staleMs` (a window that died). A waiting window
 * waits for the lock; it goes on without it only when no lock file can be made at all.
 */
export class FileRefreshLock implements RefreshLock {
  private readonly dir: string;
  private readonly staleMs: number;
  private readonly beatMs: number;
  constructor(storageDir: string, timing: { staleMs?: number; beatMs?: number } = {}) {
    this.dir = storageDir;
    this.staleMs = timing.staleMs ?? 30_000;
    this.beatMs = timing.beatMs ?? 5_000;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    await fs.mkdir(this.dir, { recursive: true }).catch(() => {});
    const path = join(this.dir, "refresh.lock");
    let held = false;
    for (;;) {
      try {
        await (await fs.open(path, "wx")).close();
        held = true;
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") break; // no lock can be made here: the stored session is read again first
        try {
          if (Date.now() - (await fs.stat(path)).mtimeMs > this.staleMs) { await fs.rm(path, { force: true }); continue; }
        } catch { continue; }
        await new Promise((r) => setTimeout(r, 50 + Math.random() * 100));
      }
    }
    const beat = held ? setInterval(() => { const t = new Date(); void fs.utimes(path, t, t).catch(() => {}); }, this.beatMs) : undefined;
    try { return await fn(); } finally {
      clearInterval(beat);
      if (held) await fs.rm(path, { force: true }).catch(() => {});
    }
  }
}
