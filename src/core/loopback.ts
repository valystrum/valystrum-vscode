/**
 * The loopback receiver of RFC 8252 section 7.3: a one-shot HTTP server on 127.0.0.1 that catches the browser's redirect
 * after the person has decided on Valystrum's consent page.
 *
 * It listens on the loopback address only, answers one path, checks the Host header (so a web page cannot reach it by
 * a rebound name), checks `state` (a stray or forged request is ignored and the server keeps waiting) and `iss` when
 * the server sends one (RFC 9207), and closes as soon as it has an answer, a timeout or a cancel.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export type LoopbackResult =
  | { kind: "code"; code: string }
  | { kind: "denied"; error: string }
  | { kind: "timeout" }
  | { kind: "cancelled" };

export interface Loopback {
  redirectUri: string;
  /** Also accept requests addressed to this host:port (a remote window's forwarded port, as the editor names it). */
  allowHost(authority: string): void;
  result: Promise<LoopbackResult>;
  close(): void;
}

const PAGE = (title: string, text: string) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1>${title}</h1><p>${text}</p></body></html>`;

export async function startLoopback(p: { state: string; issuer: string; timeoutMs: number; signal?: AbortSignal }): Promise<Loopback> {
  let settle!: (r: LoopbackResult) => void;
  const result = new Promise<LoopbackResult>((resolve) => { settle = resolve; });
  const timer: { id?: NodeJS.Timeout } = {};
  const hosts = new Set<string>();

  const finish = (r: LoopbackResult) => {
    clearTimeout(timer.id);
    settle(r);
    // closeAllConnections so a browser's kept-alive socket does not hold the port open.
    server.close();
    server.closeAllConnections();
  };

  const server: Server = createServer((req, res) => {
    const port = (server.address() as AddressInfo | null)?.port;
    const send = (status: number, html: string) => {
      res.writeHead(status, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
        "referrer-policy": "no-referrer",
      });
      res.end(html);
    };
    if (req.method !== "GET" || !(req.headers.host === `127.0.0.1:${port}` || (req.headers.host !== undefined && hosts.has(req.headers.host)))) return send(400, PAGE("Not found", "This address only answers Valystrum's sign-in."));
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    if (url.pathname !== "/callback") return send(404, PAGE("Not found", "This address only answers Valystrum's sign-in."));
    // A request that does not carry our state is not the answer to our request: ignore it and keep waiting.
    if (url.searchParams.get("state") !== p.state) return send(400, PAGE("Not the answer expected", "Start the sign-in again from your editor."));
    const iss = url.searchParams.get("iss");
    if (iss !== null && iss !== p.issuer) {
      send(400, PAGE("Sign-in refused", "The answer came from a different server than the one asked."));
      return finish({ kind: "denied", error: "issuer_mismatch" });
    }
    const error = url.searchParams.get("error");
    const code = url.searchParams.get("code");
    if (error) {
      send(200, PAGE("Not connected", "You did not allow the connection, so nothing was connected. You can close this window."));
      return finish({ kind: "denied", error: error.slice(0, 64) });
    }
    if (!code) return send(400, PAGE("Not the answer expected", "Start the sign-in again from your editor."));
    send(200, PAGE("Connected", "You can close this window and go back to your editor."));
    finish({ kind: "code", code });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  timer.id = setTimeout(() => finish({ kind: "timeout" }), p.timeoutMs);
  if (p.signal) {
    if (p.signal.aborted) finish({ kind: "cancelled" });
    else p.signal.addEventListener("abort", () => finish({ kind: "cancelled" }), { once: true });
  }
  return { redirectUri: `http://127.0.0.1:${port}/callback`, allowHost: (a) => { hosts.add(a); }, result, close: () => finish({ kind: "cancelled" }) };
}
