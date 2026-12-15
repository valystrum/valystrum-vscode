/**
 * Which Valystrum repository is this workspace? The extension reads the folder's git remote and sends it as `remote=`;
 * the platform works out which repository it names (any provider, https or ssh), in the caller's organisation only.
 * This module reads git's own files and cleans the address before it is sent.
 *
 * Pure text in, text out: no file system, no shell. A user name or password in a remote's address never leaves this module.
 */

export interface Remote { host: string; path: string; port: string | null; kind: "azure" | "bitbucket-server" | "other" }

const stripGit = (p: string) => p.replace(/\/+$/, "").replace(/\.git$/i, "");
const clean = (p: string) => stripGit(p.replace(/^\/+/, ""));

/** The host and path of a remote's address in any of git's spellings, or null (a local path, or nothing usable). */
export function parseRemoteUrl(raw: string): Remote | null {
  const url = raw.trim();
  if (!url) return null;

  // scp-like: [user@]host:path, with no scheme and no slash before the colon.
  const scp = /^(?:[^@/\s]+@)?([^:/@\s]+):(?!\/\/)(.+)$/.exec(url);
  if (scp && !/^[A-Za-z]:[\\/]/.test(url) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    return build(scp[1]!.toLowerCase(), null, clean(scp[2]!));
  }

  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (!["http:", "https:", "ssh:", "git:", "git+ssh:", "ssh+git:"].includes(u.protocol)) return null;
  if (!u.hostname) return null;
  return build(u.hostname.toLowerCase(), u.port || null, clean(decodeURIComponent(u.pathname)));
}

function build(host: string, port: string | null, path: string): Remote | null {
  if (!path) return null;
  const segs = path.split("/").filter(Boolean);
  if (segs.length < 2) return null;
  // Azure DevOps, in its four spellings, normalised to org/project/repo.
  if (host === "dev.azure.com" || host === "ssh.dev.azure.com" || host.endsWith(".visualstudio.com")) {
    let s = segs;
    if (host === "ssh.dev.azure.com" && s[0] === "v3") s = s.slice(1); // v3/org/project/repo
    else if (host.endsWith(".visualstudio.com")) s = [host.split(".")[0]!, ...s.filter((x) => x !== "DefaultCollection")]; // org.visualstudio.com/project/_git/repo
    s = s.filter((x) => x !== "_git");
    if (s.length === 3) return { host, port, path: s.join("/"), kind: "azure" };
    if (s.length === 2) return { host, port, path: s.join("/"), kind: "azure" }; // project/repo, org unknown
    return null;
  }
  // Bitbucket Server and Data Center: https://host/scm/PROJ/repo.git, and ssh://git@host:7999/PROJ/repo.git
  if (segs[0] === "scm" && segs.length === 3) return { host, port, path: segs.slice(1).join("/"), kind: "bitbucket-server" };
  return { host, port, path: segs.join("/"), kind: "other" };
}

/** What a person reads when their remote carries a password or token. The address itself is never quoted. */
export const credentialsSentence = (remoteName: string | null): string =>
  `The git remote ${remoteName ? `"${remoteName.replace(/[^\w.-]/g, "").slice(0, 40)}" ` : ""}of this folder has a password or token in its address. Valystrum never sends it, so nothing was read for this folder. Take the credentials out of the address (git remote set-url <name> https://host/owner/repo.git) and let a credential helper or an SSH key sign you in to git.`;

const safeDecode = (t: string) => { try { return decodeURIComponent(t); } catch { return t; } };

/** What may be sent of a git remote: its address with no user name or password, or the reason it is not sent. */
export type SendableRemote = { ok: true; remote: string } | { ok: false; why: "credentials" | "unusable" };

/** A user name that is itself a token (a personal access token used as the user of an https address). */
const TOKEN_LIKE = /^(?:gh[pousr]_|github_pat_|glpat-|glptt-|xox[a-z]-|AKIA|sk-)|^[A-Za-z0-9_-]{32,}$/;

/** The schemes git reads as a web or ssh address: a "host" with one of these names is a mangled address, not a host. */
const SCHEMES = new Set(["http", "https", "ssh", "git", "git+ssh", "ssh+git"]);

/** An address that is not sent: as carrying credentials when a `user:password@` or a token as the user is anywhere in it. */
function refuse(url: string): SendableRemote {
  const users = url.split("@").slice(0, -1).map((s) => s.slice(s.lastIndexOf("/") + 1));
  return { ok: false, why: users.some((u) => u.includes(":") || TOKEN_LIKE.test(safeDecode(u))) ? "credentials" : "unusable" };
}

/**
 * The remote as it may leave the machine (the platform's contract, ADR-0220 amendment of 2026-12-11: `remote=` rides in a
 * query string that proxies log, so the user name and password never go). The answer is `https://host/path`, the host and
 * the path the address names, and nothing else: no user name, no password, no port, no query, no fragment.
 *
 * `credentials`: the address carries a password, or an https user name that reads as a token. It is not sent at all, not
 * even stripped, so a person whose remote holds a secret is told to take it out of the remote.
 * `unusable`: not an address of a git repository (a local path, a bare name).
 */
export function sanitiseRemote(raw: string, maxChars = 500): SendableRemote {
  const url = raw.trim();
  if (!url || /[\u0000-\u001f\u007f\s]/.test(url)) return { ok: false, why: "unusable" };

  let host: string;
  let path: string;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url)?.[1]?.toLowerCase();
  if (scheme) {
    if (!["http", "https", "ssh", "git", "git+ssh", "ssh+git"].includes(scheme)) return { ok: false, why: "unusable" };
    let u: URL;
    try { u = new URL(url); } catch { return { ok: false, why: "unusable" }; }
    if (!u.hostname) return { ok: false, why: "unusable" };
    if (u.password) return { ok: false, why: "credentials" };
    // An ssh user ("git") is no secret; an https user name is a token as often as a name.
    if (u.username && (scheme === "http" || scheme === "https") && TOKEN_LIKE.test(safeDecode(u.username))) return { ok: false, why: "credentials" };
    host = u.hostname.toLowerCase();
    path = u.pathname;
  } else {
    // scp-like: [user@]host:path, with no slash before the colon. A Windows drive path is not one.
    // The host takes no `@`: `tok@en@host:o/r` has no readable user and host, so it is not sent (a host with an `@` would leak part of a user name).
    const scp = /^(?:([^@/\s]+)@)?([^:/@\s]+):(?!\/\/)(.+)$/.exec(url);
    if (!scp || /^[A-Za-z]:[\\/]/.test(url)) return { ok: false, why: "unusable" };
    if (scp[1]?.includes(":")) return { ok: false, why: "credentials" };
    host = scp[2]!.toLowerCase();
    // What git reads otherwise is never sent: a remote helper (`hg::https://...`), a scheme with one slash
    // (`https:/user:pw@host/...`), or a path that holds a user or a whole address.
    if (url.includes("::") || SCHEMES.has(host) || /@|:\/\//.test(scp[3]!)) return refuse(url);
    path = `/${scp[3]!.split(/[?#]/)[0]!.replace(/^\/+/, "")}`;
  }

  const out = `https://${host}${path}`;
  // The last word: whatever the spelling, an `@` in what would be sent is part of a user name, so nothing is sent.
  if (out.includes("@")) return refuse(url);
  // The same reading the platform makes: at least an owner and a name, no local path, within the platform's limit.
  let readable = false;
  try { readable = parseRemoteUrl(out) !== null; } catch { /* a broken percent escape */ }
  if (out.length > maxChars || !readable) return { ok: false, why: "unusable" };
  return { ok: true, remote: out };
}

export interface GitRemotes { [name: string]: string }

/** The `[remote "x"] url = ...` entries of a .git/config, with `[url "base"] insteadOf = prefix` rewrites applied. */
export function parseGitConfig(text: string): GitRemotes {
  const remotes: GitRemotes = {};
  const rewrites: Array<{ from: string; to: string }> = [];
  let section: { kind: "remote" | "url" | "other"; name: string } = { kind: "other", name: "" };
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const head = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]$/.exec(line);
    if (head) {
      const kind = head[1]!.toLowerCase();
      section = { kind: kind === "remote" || kind === "url" ? kind : "other", name: (head[2] ?? "").replace(/\\(.)/g, "$1") };
      continue;
    }
    const kv = /^([A-Za-z][A-Za-z0-9-]*)\s*=\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1]!.toLowerCase();
    // A comment starts at a # after a space; found by a plain search, not a pattern that backtracks over long runs of spaces.
    const hash = kv[2]!.search(/\s#/);
    const value = (hash < 0 ? kv[2]! : kv[2]!.slice(0, hash)).trimEnd().replace(/^"(.*)"$/, "$1").trim();
    if (section.kind === "remote" && key === "url" && !(section.name in remotes)) remotes[section.name] = value;
    if (section.kind === "url" && key === "insteadof") rewrites.push({ from: value, to: section.name });
  }
  // The longest matching prefix wins, as git does.
  for (const [name, url] of Object.entries(remotes)) {
    const hit = rewrites.filter((r) => url.startsWith(r.from)).sort((a, b) => b.from.length - a.from.length)[0];
    if (hit) remotes[name] = hit.to + url.slice(hit.from.length);
  }
  return remotes;
}

/**
 * `origin` first, then `upstream`, then the others: the first remote whose address is a repository's decides. A remote
 * that carries credentials decides too (and is not skipped for the next one), so the person is told to clean it.
 */
export function chooseRemote(remotes: GitRemotes): { name: string; answer: SendableRemote } | null {
  const order = ["origin", "upstream", ...Object.keys(remotes)];
  for (const name of order) {
    const url = remotes[name];
    const answer = url ? sanitiseRemote(url) : null;
    if (answer && (answer.ok || answer.why === "credentials")) return { name, answer };
  }
  return null;
}

/** A full commit id (SHA-1 or SHA-256, in hex) and nothing else: the only form of a server's text handed to git. */
export const isCommitId = (s: unknown): s is string => typeof s === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(s);

/** `.git/HEAD`: the branch name, or null when HEAD is detached. */
export function parseHead(text: string): { branch: string | null; sha: string | null } {
  const t = text.trim();
  const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(t);
  if (ref) return { branch: ref[1]!, sha: null };
  return { branch: null, sha: /^[0-9a-f]{40}$/i.test(t) ? t.toLowerCase() : null };
}
