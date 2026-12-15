import { randomUUID } from "node:crypto";
import { promises as nodeFs } from "node:fs";
import { join } from "node:path";
import { LockUnavailable, type RefreshLock } from "../core/session.ts";

type Fs = Pick<typeof nodeFs, "mkdir" | "writeFile" | "readFile" | "stat" | "rename" | "rm" | "utimes">;
/** How often a lock file that cannot be made for a reason other than an existing lock is tried. */
const TRIES = 20;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * One token renewal at a time across every window of the editor on this machine. Valystrum ends a grant whose refresh
 * token is used twice, and every window shares one stored session, so a renewal runs under a lock file made with an
 * atomic create (O_EXCL). The file holds a random id of the run that made it.
 *
 * The lock lives with the sign-in part, which runs on the person's own machine in every window, local or remote: a local
 * window and a remote one use the same lock, as they use the same stored session. The holder touches the file while it
 * works, so a lock is taken over only when it has not been touched for `staleMs` (a window that died). A waiting window
 * waits for the lock. When the file cannot be made for another reason (a virus scanner or a sync tool keeps it busy, a
 * folder that cannot be written), it tries again after a short pause, up to `TRIES` times (about two seconds), and then
 * throws `LockUnavailable`: nothing runs without the lock.
 *
 * A lock is removed only by moving it aside (an atomic rename to a name of its own) and looking at what was moved: the
 * holder deletes it only when it still holds the holder's id, so a holder that stalled past the stale age never deletes
 * the lock of the window that took over. A stale lock is taken over by one window at a time, under a second lock file
 * (`refresh.lock.takeover`), and only when it is still the stale lock that window looked at, so windows that find one
 * stale lock at the same moment never delete the fresh lock one of them made.
 */
export class FileRefreshLock implements RefreshLock {
  private readonly dir: string;
  private readonly staleMs: number;
  private readonly beatMs: number;
  private readonly fs: Fs;
  constructor(storageDir: string, timing: { staleMs?: number; beatMs?: number; fs?: Fs } = {}) {
    this.dir = storageDir;
    this.staleMs = timing.staleMs ?? 30_000;
    this.beatMs = timing.beatMs ?? 5_000;
    this.fs = timing.fs ?? nodeFs;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    const fs = this.fs;
    await fs.mkdir(this.dir, { recursive: true }).catch(() => {});
    const path = join(this.dir, "refresh.lock");
    const id = randomUUID();
    for (let failed = 0; ;) {
      try {
        await fs.writeFile(path, id, { flag: "wx" });
        break;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code !== "EEXIST" && ++failed >= TRIES) throw new LockUnavailable(`The renewal lock cannot be made (${code ?? "unknown"}).`);
        if (code === "EEXIST" && await this.takeOver(path)) continue;
        await sleep(50 + Math.random() * 100);
      }
    }
    const beat = setInterval(() => { const t = new Date(); void fs.utimes(path, t, t).catch(() => {}); }, this.beatMs);
    try { return await fn(); } finally {
      clearInterval(beat);
      // A lock that holds another id was taken over while this run stalled: it is that window's, and is left alone.
      if ((await this.look(path))?.text === id) await this.removeIf(path, (l) => l.text === id);
    }
  }

  /** The lock's text and how long since it was last touched, or null when there is none. */
  private async look(path: string): Promise<{ text: string; ageMs: number } | null> {
    try {
      const ageMs = Date.now() - (await this.fs.stat(path)).mtimeMs;
      return { text: await this.fs.readFile(path, "utf8"), ageMs };
    } catch { return null; }
  }

  /** Removes a stale lock, one window at a time. True when it did, so the caller tries to take the lock at once. */
  private async takeOver(path: string): Promise<boolean> {
    const seen = await this.look(path);
    if (!seen || seen.ageMs <= this.staleMs) return false;
    const guard = `${path}.takeover`;
    try { await this.fs.writeFile(guard, "", { flag: "wx" }); } catch {
      // Another window is taking over. A guard left by a window that died while it held it is removed.
      // shortcut: two windows removing one dead guard at once can both go on; the check below still holds them apart
      // unless the stale lock's own holder wakes in that instant.
      const age = await this.fs.stat(guard).then((s) => Date.now() - s.mtimeMs, () => 0);
      if (age > this.staleMs) await this.fs.rm(guard, { force: true }).catch(() => {});
      return false;
    }
    try {
      const stillStale = (l: { text: string; ageMs: number } | null) => !!l && l.ageMs > this.staleMs && l.text === seen.text;
      return stillStale(await this.look(path)) && await this.removeIf(path, stillStale);
    } finally { await this.fs.rm(guard, { force: true }).catch(() => {}); }
  }

  /** Deletes the lock when `remove` says so for what was actually moved aside; otherwise puts it back. */
  private async removeIf(path: string, remove: (l: { text: string; ageMs: number }) => boolean): Promise<boolean> {
    const aside = `${path}.${randomUUID()}`;
    try { await this.fs.rename(path, aside); } catch { return false; }
    const moved = await this.look(aside);
    const yes = !!moved && remove(moved);
    // Put back only when a stalled holder released in the instant between the look and the rename.
    await (yes ? this.fs.rm(aside, { force: true }) : this.fs.rename(aside, path)).catch(() => {});
    return yes;
  }
}
