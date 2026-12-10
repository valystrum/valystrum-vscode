import type { Http, HttpRequest, HttpResponse } from "../../src/core/http.ts";

type Schema = Record<string, unknown>;

/** A value that satisfies a JSON Schema as zod writes it (objects, arrays, anyOf with null, enums, scalars). */
export function sample(schema: Schema, full = true): unknown {
  if (Array.isArray(schema["anyOf"])) {
    const options = schema["anyOf"] as Schema[];
    const nonNull = options.find((o) => o["type"] !== "null") ?? options[0]!;
    return full ? sample(nonNull, full) : null;
  }
  if (Array.isArray(schema["type"])) {
    const types = schema["type"] as string[];
    return full ? sample({ ...schema, type: types.find((t) => t !== "null") ?? "null" }, full) : null;
  }
  if (Array.isArray(schema["enum"])) return (schema["enum"] as unknown[])[0];
  switch (schema["type"]) {
    case "object": {
      const props = (schema["properties"] ?? {}) as Record<string, Schema>;
      const required = new Set((schema["required"] ?? []) as string[]);
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props)) if (full || required.has(k)) out[k] = sample(v, full);
      return out;
    }
    case "array": return [sample(schema["items"] as Schema, full)];
    case "string": return "x";
    case "number": case "integer": return 1;
    case "boolean": return true;
    case "null": return null;
    default: throw new Error(`cannot sample ${JSON.stringify(schema).slice(0, 80)}`);
  }
}

/** Every property name in a JSON Schema, at any depth. */
export function schemaProperties(schema: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(schema)) { for (const s of schema) schemaProperties(s, into); return into; }
  if (typeof schema !== "object" || schema === null) return into;
  const s = schema as Schema;
  if (s["properties"] && typeof s["properties"] === "object") {
    for (const [k, v] of Object.entries(s["properties"] as Record<string, unknown>)) { into.add(k); schemaProperties(v, into); }
  }
  for (const key of ["items", "anyOf"]) schemaProperties(s[key], into);
  return into;
}

export interface Recorded { req: HttpRequest }

/** A mocked HTTP layer: answers from a handler, records every request. `Error` thrown by the handler becomes a network failure. */
export function mockHttp(handler: (req: HttpRequest, n: number) => HttpResponse | Promise<HttpResponse>): Http & { calls: HttpRequest[] } {
  const calls: HttpRequest[] = [];
  const http = (async (req: HttpRequest) => {
    calls.push(req);
    return handler(req, calls.length);
  }) as Http & { calls: HttpRequest[] };
  http.calls = calls;
  return http;
}

export const reply = (status: number, body: unknown, headers: Record<string, string> = {}): HttpResponse => ({
  status,
  headers: { "valystrum-ide-contract": "1", "valystrum-ide-contract-supported": "1", ...headers },
  text: typeof body === "string" ? body : JSON.stringify(body),
});

export const ok = (data: unknown, headers: Record<string, string> = {}) => reply(200, { ok: true, data }, headers);
export const refusal = (status: number, code: string, message: string, retryAfter?: number, headers: Record<string, string> = {}) =>
  reply(status, { ok: false, error: { code, message, ...(retryAfter === undefined ? {} : { retryAfter }) } }, headers);

/** Waits for a condition a few milliseconds at a time (the queue works on timers). */
export async function until(cond: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting for the condition");
    await new Promise((r) => setTimeout(r, 5));
  }
}
