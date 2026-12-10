/**
 * The one place the extension talks to the network. A thin interface so tests mock the HTTP layer, and a default that
 * uses the platform's `fetch` (no dependency). Every call has a timeout; a caller can also cancel one.
 *
 * Nothing here logs a URL's query, a header or a body: a token or a file's content must never reach a log.
 */
export interface HttpRequest {
  method: "GET" | "POST";
  url: string;
  headers?: Record<string, string>;
  body?: string;
  /** The call's own limit in milliseconds (plan S1). */
  timeoutMs: number;
  /** A newer call replaces this one: abort it. */
  signal?: AbortSignal;
}

export interface HttpResponse {
  status: number;
  /** Lower-cased header names. */
  headers: Record<string, string>;
  text: string;
}

/** Why a call did not get an answer. `timeout` and `cancelled` are told apart: a timeout is a retry, a cancel is not an error. */
export class HttpFailure extends Error {
  readonly reason: "timeout" | "cancelled" | "network";
  constructor(reason: "timeout" | "cancelled" | "network") {
    super(reason);
    this.name = "HttpFailure";
    this.reason = reason;
  }
}

export type Http = (req: HttpRequest) => Promise<HttpResponse>;

/** Answers larger than this are not read: a bound against a server (or a stub) that sends without end. */
const MAX_RESPONSE_BYTES = 16_000_000;

export const fetchHttp: Http = async (req) => {
  const timer = new AbortController();
  const timeout = setTimeout(() => timer.abort(), req.timeoutMs);
  const signal = req.signal ? AbortSignal.any([req.signal, timer.signal]) : timer.signal;
  try {
    const res = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body,
      signal,
      redirect: "error", // a redirect would carry the token to another place
    });
    const text = await readCapped(res);
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
    return { status: res.status, headers, text };
  } catch (e) {
    if (req.signal?.aborted) throw new HttpFailure("cancelled");
    if (timer.signal.aborted) throw new HttpFailure("timeout");
    if (e instanceof HttpFailure) throw e;
    throw new HttpFailure("network");
  } finally {
    clearTimeout(timeout);
  }
};

async function readCapped(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) { await reader.cancel(); throw new HttpFailure("network"); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
