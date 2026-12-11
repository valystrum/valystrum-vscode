import * as vscode from "vscode";
import type { Http } from "../core/http.ts";
import { startLoopback } from "../core/loopback.ts";
import { authorizeUrl, clientNameFor, exchangeCode, makePkce, makeState, registerClient, revokeToken, type OAuthFailure } from "../core/oauth.ts";
import type { SessionStore } from "../core/session.ts";

/** The registration is kept per server. The key changed with the name (v0.56.0): a registration made under the old branded name is never reused. */
export const CLIENT_KEY = (baseUrl: string) => `valystrum.client2:${baseUrl}`;
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

/** The neutral name the editor is registered under: "Editor extension (VS Code)". Never the brand (core/oauth.ts: clientNameFor). */
export const clientName = (): string => clientNameFor(vscode.env.appName);

export type SignInResult = { ok: true } | { ok: false; message: string; cancelled?: boolean };

function sentence(f: OAuthFailure): string {
  switch (f.kind) {
    case "rate_limited": return `Valystrum asked to wait. Try signing in again in ${f.retryAfterSec} seconds.`;
    case "unreachable": return "Valystrum cannot be reached. Check the address in the Valystrum settings and your network, then try again.";
    case "invalid_grant": return "The sign-in code was not accepted. Start the sign-in again.";
    case "invalid_client": return "Valystrum did not know this editor's registration. Start the sign-in again.";
    case "refused": return f.error === "invalid_client_metadata"
      ? "Valystrum did not accept the name this editor registers under. Update the extension."
      : f.error === "invalid_target" || f.error === "invalid_request"
      ? "This Valystrum server did not accept the editor's request. Update the extension, or ask an owner whether the editor extension is switched on."
      : `Valystrum refused the sign-in (${f.error}).`;
    case "bad_answer": return "Valystrum answered in a way this version of the extension does not understand. Update the extension.";
  }
}

/**
 * The loopback sign-in of RFC 8252: register once, open the consent page in the browser, catch the redirect on 127.0.0.1,
 * exchange the code with PKCE. Nothing here logs a code, a verifier, a state or a token.
 */
export async function signIn(p: {
  context: vscode.ExtensionContext; http: Http; baseUrl: string; organisation: string; store: SessionStore; cancel: vscode.CancellationToken; openExternal: (uri: vscode.Uri) => Thenable<boolean>;
}): Promise<SignInResult> {
  const { context, http, baseUrl } = p;
  let clientId = context.globalState.get<string>(CLIENT_KEY(baseUrl));
  if (!clientId) {
    const reg = await registerClient(http, baseUrl, clientName());
    if (!reg.ok) return { ok: false, message: sentence(reg.failure) };
    clientId = reg.value.clientId;
    await context.globalState.update(CLIENT_KEY(baseUrl), clientId);
  }

  const ac = new AbortController();
  p.cancel.onCancellationRequested(() => ac.abort());
  const pkce = await makePkce();
  const state = makeState();
  const lb = await startLoopback({ state, issuer: baseUrl, timeoutMs: SIGN_IN_TIMEOUT_MS, signal: ac.signal });

  // A remote window (SSH, a container, Codespaces) runs on another machine than the browser: the editor forwards the
  // port and names it. Only a loopback name is ever sent to Valystrum as the return address.
  let redirectUri = lb.redirectUri;
  try {
    const external = await vscode.env.asExternalUri(vscode.Uri.parse(lb.redirectUri));
    if (external.scheme === "http" && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(external.authority) && external.authority !== new URL(lb.redirectUri).host) {
      lb.allowHost(external.authority);
      redirectUri = `http://${external.authority}/callback`;
    }
  } catch { /* the local address stands */ }

  const opened = await p.openExternal(vscode.Uri.parse(authorizeUrl({ baseUrl, clientId, redirectUri, challenge: pkce.challenge, state, organisation: p.organisation || undefined })));
  if (!opened) { lb.close(); return { ok: false, message: "The browser could not be opened. Open the Valystrum sign-in again from the command palette." }; }

  const answer = await lb.result;
  if (answer.kind === "cancelled") return { ok: false, message: "Sign-in cancelled.", cancelled: true };
  if (answer.kind === "timeout") {
    // The registration may be the reason nothing came back (the page refuses a client it does not know): register afresh next time.
    await context.globalState.update(CLIENT_KEY(baseUrl), undefined);
    return { ok: false, message: "The sign-in did not finish in 5 minutes. Start it again from the Valystrum view." };
  }
  if (answer.kind === "denied") {
    return { ok: false, message: answer.error === "access_denied" ? "You did not allow the connection, so nothing was connected." : answer.error === "issuer_mismatch" ? "The answer came from a different server than the one asked. Nothing was connected." : `Valystrum did not connect the editor (${answer.error}).` };
  }

  const tokens = await exchangeCode(http, { baseUrl, clientId, code: answer.code, redirectUri, verifier: pkce.verifier });
  if (!tokens.ok) {
    if (tokens.failure.kind === "invalid_client") await context.globalState.update(CLIENT_KEY(baseUrl), undefined);
    return { ok: false, message: sentence(tokens.failure) };
  }
  await p.store.write({ baseUrl, clientId, tokens: tokens.value, signedInAt: Date.now() });
  return { ok: true };
}

/** Ends the grant on the server (best effort) and forgets the tokens. */
export async function signOut(p: { http: Http; store: SessionStore }): Promise<void> {
  const s = await p.store.read();
  if (s) await revokeToken(p.http, { baseUrl: s.baseUrl, clientId: s.clientId, token: s.tokens.refreshToken }).catch(() => false);
  await p.store.clear();
}
