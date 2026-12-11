/**
 * A tiny validator for what the server sends. Not a schema library: the extension has no runtime dependency, and the
 * contract only needs "this value has the shape the types say, or say why not".
 *
 * Unknown keys are ignored on purpose. The server adds fields without a new contract version (the contract's own rule
 * for additive change), and an older extension must keep working. A missing or mistyped key fails.
 */
export class ShapeError extends Error {
  readonly path: string;
  constructor(path: string, expected: string) {
    super(`${path || "value"} is not ${expected}`);
    this.name = "ShapeError";
    this.path = path;
  }
}

export interface V<T> {
  (value: unknown, path: string): T;
  /** What this validator is built from, for the contract test (property names, element, inner). */
  meta?: { keys?: Record<string, V<unknown>>; item?: V<unknown>; inner?: V<unknown> };
}
export type Infer<S> = S extends V<infer T> ? T : never;

export const str: V<string> = (v, p) => {
  if (typeof v !== "string") throw new ShapeError(p, "a string");
  return v;
};
export const num: V<number> = (v, p) => {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new ShapeError(p, "a number");
  return v;
};
export const bool: V<boolean> = (v, p) => {
  if (typeof v !== "boolean") throw new ShapeError(p, "a boolean");
  return v;
};

export function nullable<T>(inner: V<T>): V<T | null> {
  const f: V<T | null> = (v, p) => (v === null ? null : inner(v, p));
  f.meta = { inner };
  return f;
}

export function optional<T>(inner: V<T>): V<T | undefined> & { optionalKey: true } {
  const f = ((v: unknown, p: string) => (v === undefined ? undefined : inner(v, p))) as V<T | undefined> & { optionalKey: true };
  f.optionalKey = true;
  f.meta = { inner };
  return f;
}

export function arr<T>(item: V<T>): V<T[]> {
  const f: V<T[]> = (v, p) => {
    if (!Array.isArray(v)) throw new ShapeError(p, "a list");
    return v.map((x, i) => item(x, `${p}[${i}]`));
  };
  f.meta = { item };
  return f;
}

export function oneOf<const T extends readonly string[]>(...values: T): V<T[number]> {
  return (v, p) => {
    if (typeof v !== "string" || !values.includes(v)) throw new ShapeError(p, `one of ${values.join(", ")}`);
    return v as T[number];
  };
}

type OptionalKeys<S> = { [K in keyof S]: S[K] extends { optionalKey: true } ? K : never }[keyof S];
type Shape<S> = { [K in Exclude<keyof S, OptionalKeys<S>>]: Infer<S[K]> } & { [K in OptionalKeys<S>]?: Infer<S[K]> };

export function obj<S extends Record<string, V<unknown>>>(shape: S): V<Shape<S>> {
  const f: V<Shape<S>> = (v, p) => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw new ShapeError(p, "an object");
    const out: Record<string, unknown> = {};
    for (const [k, check] of Object.entries(shape)) {
      const x = check((v as Record<string, unknown>)[k], p ? `${p}.${k}` : k);
      // A key the server left out stays out (an optional key is never `undefined` in the result).
      if (x !== undefined || !(check as { optionalKey?: true }).optionalKey) out[k] = x;
    }
    return out as Shape<S>;
  };
  f.meta = { keys: shape };
  return f;
}

/** Every property name a validator names, at any depth: what tests/contract compares with the platform's own schema. */
export function propertyNames(v: V<unknown>, into = new Set<string>()): Set<string> {
  const m = v.meta;
  if (!m) return into;
  if (m.keys) for (const [k, child] of Object.entries(m.keys)) { into.add(k); propertyNames(child, into); }
  if (m.item) propertyNames(m.item, into);
  if (m.inner) propertyNames(m.inner, into);
  return into;
}
