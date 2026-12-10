import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { chooseRemote, parseGitConfig, parseHead, parseRemoteUrl, repoCandidates } from "../../src/core/repo.ts";

const names = (url: string) => { const r = parseRemoteUrl(url); return r ? repoCandidates(r) : null; };

describe("repository matching from the git remote", () => {
  const same: Array<[string, string]> = [
    ["https://github.com/acme/web.git", "acme/web"],
    ["https://github.com/acme/web", "acme/web"],
    ["https://github.com/acme/web/", "acme/web"],
    ["https://user:ghp_secret@github.com/acme/web.git", "acme/web"],
    ["git@github.com:acme/web.git", "acme/web"],
    ["git@github.com:acme/web", "acme/web"],
    ["ssh://git@github.com/acme/web.git", "acme/web"],
    ["ssh://git@github.com:22/acme/web.git", "acme/web"],
    ["git://github.com/acme/web.git", "acme/web"],
    ["https://github.com:8443/acme/web.git", "acme/web"],
    ["github.com:acme/web.git", "acme/web"],
    ["https://gitlab.com/acme/platform/team/web.git", "acme/platform/team/web"],
    ["git@gitlab.com:acme/platform/team/web.git", "acme/platform/team/web"],
    ["ssh://git@gitlab.example.com:2222/group/sub/sub2/web.git", "group/sub/sub2/web"],
    ["https://bitbucket.org/acme/web.git", "acme/web"],
    ["https://jordy@bitbucket.org/acme/web.git", "acme/web"],
    ["git@bitbucket.org:acme/web.git", "acme/web"],
    ["https://bitbucket.example.com/scm/PROJ/web.git", "PROJ/web"],
    ["ssh://git@bitbucket.example.com:7999/PROJ/web.git", "PROJ/web"],
    ["https://git.example.com/org/web.git", "org/web"],
    ["https://github.com/acme/web.with.dots.git", "acme/web.with.dots"],
    ["https://github.com/acme/web%20app.git", "acme/web app"],
  ];
  for (const [url, expected] of same) {
    it(`reads ${url.replace(/:[^@/]+@/, ":***@")} as ${expected}`, () => assert.deepEqual(names(url), [expected]));
  }

  it("offers an Azure DevOps repository by its own name first, as Azure Pipelines names it, then with its project, then in full", () => {
    for (const url of [
      "https://dev.azure.com/acme/Shop/_git/web",
      "https://acme@dev.azure.com/acme/Shop/_git/web",
      "git@ssh.dev.azure.com:v3/acme/Shop/web",
      "ssh://git@ssh.dev.azure.com/v3/acme/Shop/web",
      "https://acme.visualstudio.com/Shop/_git/web",
      "https://acme.visualstudio.com/DefaultCollection/Shop/_git/web",
    ]) assert.deepEqual(names(url), ["web", "Shop/web", "acme/Shop/web"], url);
  });

  it("refuses what is not a repository address", () => {
    for (const bad of ["", "  ", "/home/me/repo", "C:\\repos\\web", "file:///repo", "../web", "https://github.com/", "https://github.com/onlyone", "web"]) assert.equal(parseRemoteUrl(bad), null, bad);
  });
});

describe("the git config", () => {
  const cfg = `
[core]
\trepositoryformatversion = 0
[remote "upstream"]
\turl = https://github.com/orig/web.git
\tfetch = +refs/heads/*:refs/remotes/upstream/*
[remote "origin"]
\turl = git@github.com:me/web.git   # my fork
[branch "main"]
\tremote = origin
`;
  it("reads remotes, and prefers origin, then upstream", () => {
    const r = parseGitConfig(cfg);
    assert.deepEqual(r, { upstream: "https://github.com/orig/web.git", origin: "git@github.com:me/web.git" });
    assert.equal(chooseRemote(r)?.name, "origin");
    assert.equal(chooseRemote({ upstream: r["upstream"]! })?.name, "upstream");
    assert.equal(chooseRemote({ other: "https://github.com/a/b" })?.name, "other");
    assert.equal(chooseRemote({}), null);
  });
  it("applies insteadOf, longest prefix first", () => {
    const r = parseGitConfig('[url "git@github.com:"]\n\tinsteadOf = gh:\n[url "git@github.com:acme/"]\n\tinsteadOf = gh:a/\n[remote "origin"]\n\turl = gh:a/web.git\n');
    assert.equal(r["origin"], "git@github.com:acme/web.git");
  });
  it("skips a remote that is a local path", () => {
    assert.equal(chooseRemote({ origin: "../elsewhere", mirror: "https://github.com/a/b.git" })?.name, "mirror");
  });
  it("reads HEAD: a branch with slashes, or a detached commit", () => {
    assert.deepEqual(parseHead("ref: refs/heads/feature/x-1\n"), { branch: "feature/x-1", sha: null });
    assert.deepEqual(parseHead("0123456789abcdef0123456789abcdef01234567\n"), { branch: null, sha: "0123456789abcdef0123456789abcdef01234567" });
    assert.deepEqual(parseHead("garbage"), { branch: null, sha: null });
  });
});
