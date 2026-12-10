/**
 * Which Valystrum repository is this workspace? The platform names a repository by what its CI sent
 * (`owner/name` on GitHub, the project path on GitLab, whatever the pipeline's repository name is elsewhere), compared
 * without case. The extension reads the git remote and offers the names that remote could go by, most likely first.
 *
 * Pure text in, text out: no file system, no shell. Credentials in a remote's address are dropped at the first step and
 * never leave this module.
 */

export interface Remote { host: string; path: string; port: string | null; kind: "azure" | "bitbucket-server" | "other" }

const stripGit = (p: string) => p.replace(/\/+$/, "").replace(/\.git$/i, "");
const clean = (p: string) => stripGit(p.replace(/^\/+/, ""));

/** The host and path of a remote's address in any of git's spellings, or null (a local path, or nothing usable). */
export function parseRemoteUrl(raw: string): Remote | null {
  const url = raw.trim();
  if (!url) return null;

  // scp-like: [user@]host:path, with no scheme and no slash before the colon.
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)(.+)$/.exec(url);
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

/**
 * The names to ask Valystrum for, most likely first. GitHub, GitLab (subgroups included), Bitbucket and Gitea give one: the
 * path. Azure Repos' CI names a repository by its own name (`Build.Repository.Name`), so the bare name comes first.
 */
export function repoCandidates(r: Remote): string[] {
  const segs = r.path.split("/");
  if (r.kind === "azure") {
    const repo = segs[segs.length - 1]!;
    const project = segs[segs.length - 2]!;
    return unique([repo, `${project}/${repo}`, r.path]);
  }
  return [r.path];
}

const unique = (xs: string[]) => [...new Set(xs)];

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
    const value = kv[2]!.replace(/\s+#.*$/, "").replace(/^"(.*)"$/, "$1").trim();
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

/** `origin` first, then `upstream`, then the first remote that reads as a repository address. */
export function chooseRemote(remotes: GitRemotes): { name: string; remote: Remote } | null {
  const order = ["origin", "upstream", ...Object.keys(remotes)];
  for (const name of order) {
    const url = remotes[name];
    const remote = url ? parseRemoteUrl(url) : null;
    if (remote) return { name, remote };
  }
  return null;
}

/** `.git/HEAD`: the branch name, or null when HEAD is detached. */
export function parseHead(text: string): { branch: string | null; sha: string | null } {
  const t = text.trim();
  const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(t);
  if (ref) return { branch: ref[1]!, sha: null };
  return { branch: null, sha: /^[0-9a-f]{40}$/i.test(t) ? t.toLowerCase() : null };
}
