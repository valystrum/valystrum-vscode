/**
 * Packages in a manifest or lock file, found by reading the text (no package manager is run, no workspace code
 * executed: plan X5). Each reference carries the line it is on so the editor can underline it. Only names and versions
 * go to Valystrum, never the file.
 *
 * A manifest range (`^1.2.0`) is not a version, so a range is skipped: the lock file has the exact one.
 */
export interface PackageRef {
  ecosystem: string;
  name: string;
  version: string;
  /** 0-based line, and the characters to underline on it. */
  line: number;
  start: number;
  end: number;
  /** package.json only: the ^ or ~ range written there. `version` is then what the lock file beside it installed. */
  declared?: string;
}

type Parser = (lines: string[]) => PackageRef[];

const EXACT = /^v?\d+(\.\d+){0,3}([-+.][0-9A-Za-z.+~-]*)?$/;
const at = (line: number, text: string, needle: string, ecosystem: string, name: string, version: string): PackageRef => {
  const i = text.indexOf(needle);
  return { ecosystem, name, version, line, start: i < 0 ? 0 : i, end: i < 0 ? text.length : i + needle.length };
};

/** JSON files by lines: a key line, then a version within a few lines. Keeps the key's line. */
function jsonBlocks(lines: string[], ecosystem: string, key: RegExp, nameOf: (k: string) => string | null, versionRe: RegExp, versionOf: (v: string) => string | null = (v) => v): PackageRef[] {
  const out: PackageRef[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = key.exec(lines[i]!);
    if (!m) continue;
    const name = nameOf(m[1]!);
    if (!name) continue;
    for (let j = i + 1; j < Math.min(lines.length, i + 8); j++) {
      const v = versionRe.exec(lines[j]!);
      if (v) { const version = versionOf(v[1]!); if (version) out.push(at(i, lines[i]!, `"${m[1]}"`, ecosystem, name, version)); break; }
      if (/^\s*\}/.test(lines[j]!)) break;
    }
  }
  return out;
}

/** The `"name": "value"` lines of package.json's dependency sections. */
function dependencyLines(lines: string[]): Array<{ line: number; section: string; name: string; value: string }> {
  const out = [];
  let section = "";
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i]!;
    const open = /"(dependencies|devDependencies|optionalDependencies|peerDependencies)"\s*:\s*\{/.exec(t);
    if (open) { section = /\}\s*,?$/.test(t.trimEnd()) ? "" : open[1]!; continue; }
    if (!section) continue;
    if (/^\s*\}/.test(t)) { section = ""; continue; }
    const m = /^\s*"([^"]+)"\s*:\s*"([^"]+)"/.exec(t);
    if (m) out.push({ line: i, section, name: m[1]!, value: m[2]! });
  }
  return out;
}

const packageJson: Parser = (lines) =>
  dependencyLines(lines).filter((d) => /^\d/.test(d.value) && EXACT.test(d.value)).map((d) => at(d.line, lines[d.line]!, `"${d.name}"`, "npm", d.name, d.value));

/** Whether a plain x.y.z is inside `^x.y.z` or `~x.y.z`, as npm reads them. */
function inRange(range: string, version: string): boolean {
  const base = range.slice(1).split(".").map(Number);
  const v = version.split(".").map(Number);
  // The parts that may not change: for ^ everything up to the first that is not 0, for ~ major and minor.
  const fixed = range.startsWith("~") ? 2 : base[0] ? 1 : base[1] ? 2 : 3;
  const i = base.findIndex((n, k) => v[k] !== n);
  return i < 0 || (i >= fixed && v[i]! > base[i]!);
}

type Lock = { packages?: Record<string, { version?: unknown }>; dependencies?: Record<string, { version?: unknown }> };

/**
 * The direct dependencies package.json declares as `^x.y.z` or `~x.y.z`, each with the version the package-lock.json beside
 * it installed. Left out: a peer range (a statement of compatibility, not an install), and a lock that no longer agrees
 * with the range.
 */
export function lockedRanges(text: string, lockText: string): PackageRef[] {
  let lock: Lock;
  try { lock = JSON.parse(lockText) as Lock; } catch { return []; }
  const lines = linesOf(text);
  const out: PackageRef[] = [];
  for (const d of dependencyLines(lines)) {
    if (d.section === "peerDependencies" || !/^[\^~]\d+\.\d+\.\d+$/.test(d.value)) continue;
    const version = (lock?.packages ? lock.packages[`node_modules/${d.name}`] : lock?.dependencies?.[d.name])?.version;
    if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version) || !inRange(d.value, version)) continue;
    out.push({ ...at(d.line, lines[d.line]!, `"${d.value}"`, "npm", d.name, version), declared: d.value });
  }
  return out.filter(nameOk);
}

const LOCK_SECTIONS = new Set(["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "requires", "engines", "packages", "funding", "bin"]);

const packageLock: Parser = (lines) => {
  // Lock file version 1 nests packages under "dependencies"; versions 2 and 3 list them flat as "node_modules/<name>".
  const v1 = lines.slice(0, 12).some((l) => /"lockfileVersion"\s*:\s*1\b/.test(l));
  return v1
    ? jsonBlocks(lines, "npm", /^\s{4,}"((?:@[^"/]+\/)?[^"/]+)"\s*:\s*\{/, (k) => (LOCK_SECTIONS.has(k) ? null : k), /^\s*"version"\s*:\s*"(\d[^"]*)"/)
    : jsonBlocks(lines, "npm", /^\s*"(node_modules\/[^"]+)"\s*:\s*\{/, (k) => k.slice(k.lastIndexOf("node_modules/") + "node_modules/".length) || null, /^\s*"version"\s*:\s*"([^"]+)"/);
};

const yarnLock: Parser = (lines) => {
  const out: PackageRef[] = [];
  for (let i = 0; i < lines.length; i++) {
    const h = lines[i]!;
    if (!h || h.startsWith(" ") || h.startsWith("#") || !h.endsWith(":")) continue;
    const first = h.slice(0, -1).split(",")[0]!.trim().replace(/^"|"$/g, "");
    // The name ends at its first @ after a scope's: what follows is the range or an address, which can carry a token.
    const cut = first.indexOf("@", 1);
    const name = cut > 0 ? first.slice(0, cut) : "";
    if (!name) continue;
    for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
      const v = /^\s+version:?\s+"?([^"\s]+)"?\s*$/.exec(lines[j]!);
      if (v) { out.push(at(i, h, name, "npm", name, v[1]!)); break; }
    }
  }
  return out;
};

const pnpmLock: Parser = (lines) => {
  const out: PackageRef[] = [];
  let section = false;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i]!;
    if (/^\S/.test(t)) { section = /^(packages|snapshots):/.test(t); continue; }
    if (!section) continue;
    // A key of its own line, `  name@version...:`, with no other colon. The line's end is checked first, so no pattern
    // has to try every split of a long line.
    const key = t.trimEnd();
    if (!/^ {2}\S/.test(t) || !key.endsWith(":") || key.indexOf(":") !== key.length - 1) continue;
    const m = /^'?\/?((?:@[^/@\s']+\/)?[^@\s'/]+)[@/](\d[^():'\s_]*)/.exec(key.slice(2));
    if (m) out.push(at(i, t, m[1]!, "npm", m[1]!, m[2]!));
  }
  return out;
};

const requirements: Parser = (lines) => {
  const out: PackageRef[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*===?\s*([0-9][A-Za-z0-9.+!_-]*)/.exec(lines[i]!);
    if (m) out.push(at(i, lines[i]!, m[1]!, "PyPI", m[1]!, m[2]!));
  }
  return out;
};

/** poetry.lock, uv.lock and Cargo.lock: [[package]] tables with name and version. */
const tomlPackages = (ecosystem: string): Parser => (lines) => {
  const out: PackageRef[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.trim() !== "[[package]]") continue;
    let name = "", version = "", nameLine = i + 1;
    for (let j = i + 1; j < Math.min(lines.length, i + 12) && !lines[j]!.startsWith("[["); j++) {
      const n = /^name\s*=\s*"([^"]+)"/.exec(lines[j]!);
      const v = /^version\s*=\s*"([^"]+)"/.exec(lines[j]!);
      if (n) { name = n[1]!; nameLine = j; }
      if (v) version = v[1]!;
    }
    if (name && version) out.push(at(nameLine, lines[nameLine]!, name, ecosystem, name, version));
  }
  return out;
};

const goMod: Parser = (lines) => {
  const out: PackageRef[] = [];
  let block = false;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i]!.replace(/\/\/.*$/, "");
    if (/^\s*require\s*\(\s*$/.test(t)) { block = true; continue; }
    if (block && /^\s*\)/.test(t)) { block = false; continue; }
    const m = (block ? /^\s*(\S+)\s+(v\d\S*)\s*$/ : /^\s*require\s+(\S+)\s+(v\d\S*)\s*$/).exec(t);
    if (m) out.push(at(i, lines[i]!, m[1]!, "Go", m[1]!, m[2]!.replace(/^v/, "")));
  }
  return out;
};

const gemfileLock: Parser = (lines) => {
  const out: PackageRef[] = [];
  let specs = false;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i]!;
    if (/^\S/.test(t)) { specs = false; continue; }
    if (/^\s{2}specs:\s*$/.test(t)) { specs = true; continue; }
    const m = specs ? /^ {4}([A-Za-z0-9_.-]+) \((\d[^)\s-]*(?:-[^)\s]+)?)\)\s*$/.exec(t) : null;
    if (m) out.push(at(i, t, m[1]!, "RubyGems", m[1]!, m[2]!));
  }
  return out;
};

const composerLock: Parser = (lines) =>
  jsonBlocks(lines, "Packagist", /^\s*"name"\s*:\s*"([^"]+)"/, (k) => (k.includes("/") ? k : null), /^\s*"version"\s*:\s*"v?(\d[^"]*)"/);

/** One pass over the lines: each line is read once, however many `<dependency>` lines there are. */
const pomXml: Parser = (lines) => {
  const out: PackageRef[] = [];
  let dep: { start: number; g: string; a: string; v: string; aLine: number; excluded: boolean } | null = null;
  const done = () => { if (dep && dep.g && dep.a && dep.v) out.push(at(dep.aLine, lines[dep.aLine]!, dep.a, "Maven", `${dep.g}:${dep.a}`, dep.v)); dep = null; };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (/<dependency>/.test(l)) { done(); dep = { start: i, g: "", a: "", v: "", aLine: i, excluded: false }; }
    if (!dep) continue;
    // A dependency is read over at most 80 lines, as a well-formed one always is.
    if (i - dep.start >= 80) { done(); continue; }
    if (/<\/dependency>/.test(l)) { done(); continue; }
    // What a dependency excludes names other artifacts, never this one.
    if (/<exclusions>/.test(l)) dep.excluded = true;
    if (dep.excluded) { dep.excluded = !/<\/exclusions>/.test(l); continue; }
    dep.g = /<groupId>([^<$]+)<\/groupId>/.exec(l)?.[1] ?? dep.g;
    const am = /<artifactId>([^<$]+)<\/artifactId>/.exec(l);
    if (am) { dep.a = am[1]!; dep.aLine = i; }
    dep.v = /<version>(\d[^<$]*)<\/version>/.exec(l)?.[1] ?? dep.v;
  }
  done();
  return out;
};

const csproj: Parser = (lines) => {
  const out: PackageRef[] = [];
  for (let i = 0; i < lines.length; i++) {
    // Each `<PackageReference ...>` tag is cut out first and read on its own, so no pattern runs across a long line.
    const line = lines[i]!;
    for (let from = line.indexOf("<PackageReference"); from >= 0;) {
      const end = line.indexOf(">", from);
      if (end < 0) break;
      const tag = line.slice(from, end);
      const name = /\sInclude="([^"]+)"/.exec(tag)?.[1];
      const version = /\sVersion="(\d[^"$]*)"/.exec(tag)?.[1];
      if (name && version) { out.push(at(i, line, name, "NuGet", name, version)); break; }
      from = line.indexOf("<PackageReference", end);
    }
  }
  return out;
};

/** Which parser reads a file, by its name. null: not a manifest this version understands. */
export function parserFor(relPath: string): Parser | null {
  const name = relPath.slice(relPath.lastIndexOf("/") + 1).toLowerCase();
  if (name === "package.json") return packageJson;
  if (name === "package-lock.json" || name === "npm-shrinkwrap.json") return packageLock;
  if (name === "yarn.lock") return yarnLock;
  if (name === "pnpm-lock.yaml") return pnpmLock;
  if (/^requirements.*\.txt$/.test(name)) return requirements;
  if (name === "poetry.lock" || name === "uv.lock") return tomlPackages("PyPI");
  if (name === "cargo.lock") return tomlPackages("crates.io");
  if (name === "go.mod") return goMod;
  if (name === "gemfile.lock") return gemfileLock;
  if (name === "composer.lock") return composerLock;
  if (name === "pom.xml") return pomXml;
  if (name.endsWith(".csproj")) return csproj;
  return null;
}

export const isManifest = (relPath: string) => parserFor(relPath) !== null;

/** At most this many packages of one file are checked: 4 requests of 500, inside the person's 10 checks a minute. */
export const PACKAGES_PER_FILE_MAX = 2000;

/** No manifest has a line this long: one that is, is left out (the parsers stay linear; this bounds them on top). */
const MAX_LINE_CHARS = 2_000;
const linesOf = (text: string) => text.split(/\r?\n/).map((l) => (l.length > MAX_LINE_CHARS ? "" : l));
/** How many lines of a manifest are left out for their length: a package on one is not checked, so the result is not clean. */
export const linesNotRead = (text: string) => text.split(/\r?\n/).filter((l) => l.length > MAX_LINE_CHARS).length;

/**
 * A name of the form its ecosystem allows: no space, no colon (but Maven's group:artifact), no @ (but an npm scope's).
 * Anything else, such as part of an address with a token in it, is never sent.
 */
const NAME_FORM: Record<string, RegExp> = { npm: /^(?:@[^\s:@/]+\/)?[^\s:@/]+$/, Maven: /^[^\s:@]+:[^\s:@]+$/ };
const nameOk = (r: PackageRef) => (NAME_FORM[r.ecosystem] ?? /^[^\s:@]+$/).test(r.name);

export function readPackages(relPath: string, text: string): PackageRef[] {
  const parser = parserFor(relPath);
  if (!parser) return [];
  return parser(linesOf(text)).filter(nameOk);
}

/** Distinct (ecosystem, name, version) triples, for the request: a package that appears in a hundred places is asked once. */
export function distinct(refs: readonly PackageRef[]): Array<{ ecosystem: string; name: string; version: string }> {
  const seen = new Map<string, { ecosystem: string; name: string; version: string }>();
  for (const r of refs) seen.set(`${r.ecosystem}\n${r.name}\n${r.version}`, { ecosystem: r.ecosystem, name: r.name, version: r.version });
  return [...seen.values()];
}

export const packageKey = (p: { ecosystem: string; name: string; version: string }) => `${p.ecosystem}\n${p.name.toLowerCase()}\n${p.version.replace(/^v(?=\d)/, "")}`;
