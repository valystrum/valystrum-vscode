import * as vscode from "vscode";
import { parseSession, type SessionStore, type StoredSession } from "../core/session.ts";

export const SESSION_KEY = "valystrum.session.v1";

/**
 * The tokens live in the editor's secret storage and nowhere else: never in settings, state, a file or a log. A store
 * belongs to the address it was made for, fixed then: a request made for one server never gets another server's token,
 * whatever the setting says by the time it is sent.
 */
export class SecretSessionStore implements SessionStore {
  private readonly secrets: vscode.SecretStorage;
  private readonly baseUrl: string | null;
  constructor(secrets: vscode.SecretStorage, baseUrl: string | null) { this.secrets = secrets; this.baseUrl = baseUrl; }

  async read(): Promise<StoredSession | null> { return parseSession(await this.secrets.get(SESSION_KEY), this.baseUrl); }
  async readAny(): Promise<StoredSession | null> { return parseSession(await this.secrets.get(SESSION_KEY)); }
  async write(s: StoredSession): Promise<void> { await this.secrets.store(SESSION_KEY, JSON.stringify(s)); }
  async clear(): Promise<void> { await this.secrets.delete(SESSION_KEY); }
}
