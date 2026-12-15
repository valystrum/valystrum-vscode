import { promises as fs } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { parseSession, type RefreshLock, type SessionStore, type StoredSession } from "../core/session.ts";

const KEY = "valystrum.session.v1";

/**
 * The tokens live in the editor's secret storage and nowhere else: never in settings, state, a file or a log. A store
 * belongs to the address it was made for, fixed then: a request made for one server never gets another server's token,
 * whatever the setting says by the time it is sent.
 */
export class SecretSessionStore implements SessionStore {
  private readonly secrets: vscode.SecretStorage;
  private readonly baseUrl: string | null;
  constructor(secrets: vscode.SecretStorage, baseUrl: string | null) { this.secrets = secrets; this.baseUrl = baseUrl; }

  async read(): Promise<StoredSession | null> { return parseSession(await this.secrets.get(KEY), this.baseUrl); }
  async readAny(): Promise<StoredSession | null> { return parseSession(await this.secrets.get(KEY)); }
  async write(s: StoredSession): Promise<void> { await this.secrets.store(KEY, JSON.stringify(s)); }
  async clear(): Promise<void> { await this.secrets.delete(KEY); }
}

/**
 * One refresh at a time across every window of the editor on this machine. Valystrum ends a grant whose refresh token is
 * used twice, and the windows share one stored session, so the refresh runs under a lock file made with an atomic
 * create (O_EXCL). A lock older than 30 s belongs to a window that died and is taken over.
 */
export class FileRefreshLock implements RefreshLock {
  private readonly dir: string;
  constructor(storageDir: string) { this.dir = storageDir; }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    await fs.mkdir(this.dir, { recursive: true });
    const path = join(this.dir, "refresh.lock");
    const deadline = Date.now() + 15_000;
    let held = false;
    while (!held) {
      try {
        const h = await fs.open(path, "wx");
        await h.close();
        held = true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") break; // cannot lock here: run anyway, the stored session is re-read first
        try {
          const st = await fs.stat(path);
          if (Date.now() - st.mtimeMs > 30_000) { await fs.rm(path, { force: true }); continue; }
        } catch { continue; }
        if (Date.now() > deadline) break;
        await new Promise((r) => setTimeout(r, 100 + Math.random() * 100));
      }
    }
    try { return await fn(); } finally { if (held) await fs.rm(path, { force: true }).catch(() => {}); }
  }
}
