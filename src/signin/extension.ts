/**
 * Valystrum Sign-in: the part of the extension that always runs on the person's own machine (extensionKind "ui"), also
 * in a remote window (Dev Containers, Remote SSH, WSL). It does the sign-in in the person's own browser, keeps the
 * refresh token in this machine's secret storage, renews under this machine's lock, and ends the grant on sign-out.
 *
 * The main extension, which runs where the workspace is, gets a session with the access token only, through the editor's
 * authentication API (provider "valystrum"); the editor asks the person once before another extension may use it. The
 * commands below start a sign-in, a sign-out or a renewal; none answers a token. See docs/remote-windows.md.
 */
import * as vscode from "vscode";
import { normaliseBaseUrl } from "../core/api.ts";
import { accountFor, PROVIDER_ID, SIGN_IN_COMMANDS, TokenDesk } from "../core/hand-out.ts";
import { fetchHttp } from "../core/http.ts";
import { ownValue } from "../core/settings.ts";
import { noticeText } from "../core/model.ts";
import { SessionManager, type StoredSession } from "../core/session.ts";
import { CLIENT_KEY, signIn, type SignInResult } from "./auth.ts";
import { FileRefreshLock } from "./lock.ts";
import { SecretSessionStore, SESSION_KEY } from "./session-store.ts";

type Change = vscode.AuthenticationProviderAuthenticationSessionsChangeEvent;

export function activate(context: vscode.ExtensionContext) {
  const http = fetchHttp;
  // This machine's lock: every window's sign-in part, local or remote, runs here and shares it.
  const lock = new FileRefreshLock(context.globalStorageUri.fsPath);
  // The person's own settings only: a workspace's .vscode/settings.json never names the address or the organisation, also
  // when the main extension, which declares them for user settings only, is disabled or the workspace is not trusted.
  const own = (key: string, fallback: string) => ownValue(vscode.workspace.getConfiguration("valystrum").inspect(key), fallback);
  const address = () => normaliseBaseUrl(own("serverUrl", "https://app.valystrum.io"));
  const organisation = (v: unknown) => (typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(v.trim()) ? v.trim() : "");
  const managers = new Map<string, SessionManager>();
  const manager = (baseUrl: string | null) => {
    const key = baseUrl ?? "";
    let m = managers.get(key);
    if (!m) {
      m = new SessionManager({ http, store: new SecretSessionStore(context.secrets, baseUrl), lock, onSignedOut: (why) => void ended(baseUrl, why) });
      managers.set(key, m);
    }
    return m;
  };
  const desk = new TokenDesk({ address, manager: (b) => manager(b), read: (b) => new SecretSessionStore(context.secrets, b).read() });
  const changes = new vscode.EventEmitter<Change>();
  let openExternal = (uri: vscode.Uri): Thenable<boolean> => vscode.env.openExternal(uri);
  let signingIn: vscode.CancellationTokenSource | null = null;

  // What the editor was last told, so a change is said as added, removed or changed. Read from the store, never renewed here.
  const handed = (s: StoredSession | null) => {
    const base = address();
    return s && base && s.baseUrl === base ? { id: s.id ?? "", accessToken: s.tokens.accessToken, account: accountFor(base), scopes: [base] } : null;
  };
  let told: ReturnType<typeof handed> = null;
  const announce = async () => {
    const now = handed(await new SecretSessionStore(context.secrets, address()).read());
    const e: Change = told && now && told.id === now.id ? { added: [], removed: [], changed: [now] } : { added: now ? [now] : [], removed: told ? [told] : [], changed: [] };
    const quiet = !told && !now;
    told = now;
    if (!quiet) changes.fire(e);
  };

  async function ended(baseUrl: string | null, why: "ended" | "unregistered") {
    if (why === "unregistered" && baseUrl) await context.globalState.update(CLIENT_KEY(baseUrl), undefined);
    await announce();
    const pick = await vscode.window.showInformationMessage(noticeText("Your Valystrum connection has ended. Sign in again to see your findings."), "Sign in");
    if (pick) void vscode.commands.executeCommand("valystrum.signIn").then(undefined, () => {});
  }

  async function startSignIn(baseUrl: string, org: string): Promise<SignInResult> {
    signingIn?.cancel();
    const cts = new vscode.CancellationTokenSource();
    signingIn = cts;
    const result = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "Valystrum: finish signing in in your browser", cancellable: true },
      (_p, token) => {
        token.onCancellationRequested(() => cts.cancel());
        return signIn({ context, http, baseUrl, organisation: org, session: manager(baseUrl), cancel: cts.token, openExternal: (u) => openExternal(u) });
      },
    );
    if (signingIn === cts) signingIn = null;
    await announce();
    return result;
  }

  async function signOut(): Promise<void> {
    signingIn?.cancel();
    // Ends the stored session at the address it was made for, whatever the setting says now.
    await manager(address()).signOut();
    await announce();
  }

  const provider: vscode.AuthenticationProvider = {
    onDidChangeSessions: changes.event,
    getSessions: (scopes) => desk.sessions(scopes),
    async createSession(scopes) {
      const base = address();
      if (!base || scopes.length !== 1 || scopes[0] !== base) throw new Error("Valystrum: sign in from the Valystrum view.");
      const r = await startSignIn(base, organisation(own("organisation", "")));
      const s = r.ok ? (await desk.sessions([base]))[0] : undefined;
      if (!s) throw new Error(r.ok ? "Valystrum: the sign-in was not stored." : r.message);
      return s;
    },
    removeSession: () => signOut(),
  };

  context.subscriptions.push(
    changes,
    vscode.authentication.registerAuthenticationProvider(PROVIDER_ID, "Valystrum", provider, { supportsMultipleAccounts: false }),
    // Only for the address the settings name: another extension cannot start a sign-in to a server of its choice.
    vscode.commands.registerCommand(SIGN_IN_COMMANDS.signIn, async (arg: unknown): Promise<SignInResult> => {
      const a = (typeof arg === "object" && arg !== null ? arg : {}) as { baseUrl?: unknown; organisation?: unknown };
      const base = address();
      if (!base || a.baseUrl !== base) return { ok: false, message: "The server address in the settings must be https (or a loopback address while developing)." };
      return startSignIn(base, organisation(a.organisation));
    }),
    vscode.commands.registerCommand(SIGN_IN_COMMANDS.signOut, () => signOut()),
    vscode.commands.registerCommand(SIGN_IN_COMMANDS.renew, (arg: unknown) => desk.renew(arg)),
    // Another window on this machine signed in, renewed or signed out; or the address changed.
    context.secrets.onDidChange((e) => { if (e.key === SESSION_KEY) void announce(); }),
    vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration("valystrum.serverUrl")) void announce(); }),
    { dispose: () => signingIn?.cancel() },
  );
  void announce();

  return context.extensionMode === vscode.ExtensionMode.Test
    ? {
      test: () => ({
        setOpenExternal: (fn: (uri: vscode.Uri) => Thenable<boolean>) => { openExternal = fn; },
        session: () => new SecretSessionStore(context.secrets, null).readAny(),
        handOut: (scopes?: string[]) => desk.sessions(scopes),
        lockDir: () => context.globalStorageUri.fsPath,
        stateDump: () => JSON.stringify(context.globalState.keys().map((k) => [k, context.globalState.get(k)])),
      }),
    }
    : undefined;
}

export function deactivate() {}
