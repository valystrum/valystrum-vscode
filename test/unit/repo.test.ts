import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { chooseRemote, isCommitId, parseGitConfig, parseHead, parseRemoteUrl, sanitiseRemote } from "../../src/core/repo.ts";

const sent = (url: string) => { const r = sanitiseRemote(url); return r.ok ? r.remote : null; };

describe("the remote the extension sends", () => {
  const same: Array<[string, string]> = [
    ["https://github.com/acme/web.git", "https://github.com/acme/web.git"],
    ["https://github.com/acme/web", "https://github.com/acme/web"],
    ["git@github.com:acme/web.git", "https://github.com/acme/web.git"],
    ["github.com:acme/web.git", "https://github.com/acme/web.git"],
    ["ssh://git@github.com/acme/web.git", "https://github.com/acme/web.git"],
    ["ssh://git@github.com:22/acme/web.git", "https://github.com/acme/web.git"],
    ["git://github.com/acme/web.git", "https://github.com/acme/web.git"],
    ["https://github.com:8443/acme/web.git", "https://github.com/acme/web.git"],
    ["https://GitHub.com/acme/web.git?x=1#y", "https://github.com/acme/web.git"],
    ["https://gitlab.com/acme/platform/team/web.git", "https://gitlab.com/acme/platform/team/web.git"],
    ["git@gitlab.com:acme/platform/team/web.git", "https://gitlab.com/acme/platform/team/web.git"],
    ["ssh://git@gitlab.example.com:2222/group/sub/sub2/web.git", "https://gitlab.example.com/group/sub/sub2/web.git"],
    ["https://jordy@bitbucket.org/acme/web.git", "https://bitbucket.org/acme/web.git"],
    ["https://bitbucket.example.com/scm/PROJ/web.git", "https://bitbucket.example.com/scm/PROJ/web.git"],
    ["ssh://git@bitbucket.example.com:7999/PROJ/web.git", "https://bitbucket.example.com/PROJ/web.git"],
    ["https://git.example.com/org/web.git", "https://git.example.com/org/web.git"],
    ["https://dev.azure.com/acme/Shop/_git/web", "https://dev.azure.com/acme/Shop/_git/web"],
    ["https://acme@dev.azure.com/acme/Shop/_git/web", "https://dev.azure.com/acme/Shop/_git/web"],
    ["git@ssh.dev.azure.com:v3/acme/Shop/web", "https://ssh.dev.azure.com/v3/acme/Shop/web"],
    ["https://acme.visualstudio.com/DefaultCollection/Shop/_git/web", "https://acme.visualstudio.com/DefaultCollection/Shop/_git/web"],
    ["https://github.com/acme/web%20app.git", "https://github.com/acme/web%20app.git"],
  ];
  for (const [url, expected] of same) it(`sends ${url} as ${expected}`, () => assert.equal(sent(url), expected));

  it("never sends a user name, a password, a port, a query or a fragment, whatever the spelling", () => {
    for (const url of [
      "https://dana@github.com/acme/web.git", "ssh://dana@github.com:2222/acme/web.git", "dana@github.com:acme/web.git",
      "https://github.com:8443/acme/web.git?token=abc#frag",
    ]) {
      const out = sent(url)!;
      assert.ok(!/@|:\d|\?|#|dana/.test(out.replace("https://", "")), `${url} -> ${out}`);
    }
  });

  it("does not send a remote that carries a password or a token, and says so", () => {
    for (const url of [
      "https://user:ghp_secret@github.com/acme/web.git",
      "https://oauth2:glpat-abc@gitlab.com/acme/web.git",
      "https://user:@github.com/acme/web.git".replace(":@", ":x@"),
      "ssh://user:pw@host.example.com/acme/web.git",
      "user:pw@host.example.com:acme/web.git",
      "https://ghp_0123456789abcdefghijklmnopqrstuvwx@github.com/acme/web.git",
      "https://github_pat_11ABCDEFG0abcdefghijklm@github.com/acme/web.git",
      "https://glpat-abcdefghij1234567890@gitlab.com/acme/web.git",
    ]) assert.deepEqual(sanitiseRemote(url), { ok: false, why: "credentials" }, url.replace(/:[^@/]+@/, ":***@"));
  });

  it("never lets an @ into the host: part of a user name is not sent as one", () => {
    for (const url of ["tok@en@github.com:owner/repo.git", "a@b@c@github.com:owner/repo.git", "@github.com:owner/repo.git"]) {
      const r = sanitiseRemote(url);
      assert.deepEqual(r, { ok: false, why: "unusable" }, url);
    }
    // The address forms are read by a URL parser, which takes the last @ as the end of the user info.
    assert.equal(sent("ssh://tok@en@github.com/owner/repo.git"), "https://github.com/owner/repo.git");
    assert.equal(sent("https://tok@en@github.com/owner/repo.git"), "https://github.com/owner/repo.git");
    assert.equal(parseRemoteUrl("tok@en@github.com:owner/repo.git"), null, "and the platform's reading of it agrees: not a repository");
  });
  it("never sends a remote helper's address, a one-slash scheme or a path that holds a user, and cuts a query off an scp address", () => {
    assert.deepEqual(sanitiseRemote("hg::https://user:DUMMYPASS@host.test/o/r"), { ok: false, why: "credentials" });
    assert.deepEqual(sanitiseRemote("https:/user:DUMMYPASS@host.test/o/r"), { ok: false, why: "credentials" });
    assert.deepEqual(sanitiseRemote("host.test:https://user:DUMMYPASS@other.test/o/r"), { ok: false, why: "credentials" });
    assert.deepEqual(sanitiseRemote("gcrypt::https://host.test/o/r"), { ok: false, why: "unusable" });
    assert.deepEqual(sanitiseRemote("https:/host.test/o/r"), { ok: false, why: "unusable" });
    assert.deepEqual(sanitiseRemote("git@host.test:o/r@x"), { ok: false, why: "unusable" });
    assert.equal(sent("git@host.test:o/repo.git?private_token=DUMMYTOKEN#x"), "https://host.test/o/repo.git");
    for (const url of ["hg::https://user:DUMMYPASS@host.test/o/r", "https:/user:DUMMYPASS@host.test/o/r", "git@host.test:o/repo.git?private_token=DUMMYTOKEN", "hg::https://ghp_0123456789abcdefghijklmnopqrstuvwx@host.test/o/r"]) {
      assert.ok(!JSON.stringify(sanitiseRemote(url)).includes("DUMMY") && !JSON.stringify(sanitiseRemote(url)).includes("ghp_"), url);
    }
  });

  it("does not echo the secret in the answer", () => {
    assert.ok(!JSON.stringify(sanitiseRemote("https://user:topsecret@github.com/acme/web.git")).includes("topsecret"));
  });

  it("offers an https address no longer than the platform's limit", () => {
    assert.equal(sanitiseRemote(`https://github.com/acme/${"x".repeat(600)}`).ok, false);
  });

  it("refuses what is not a repository address", () => {
    for (const bad of ["", "  ", "/home/me/repo", "C:\\repos\\web", "file:///repo", "../web", "https://github.com/", "https://github.com/onlyone", "web", "ftp://github.com/a/b", "https://github.com/a/%E0%A4%A", "https://github.com/a/b c"]) {
      assert.deepEqual(sanitiseRemote(bad), { ok: false, why: "unusable" }, bad);
    }
  });

  it("is read the way the platform reads it: what is sent is itself a repository address", () => {
    for (const [, out] of same) assert.ok(parseRemoteUrl(out), out);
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
  it("says a remote has credentials instead of falling back to another one", () => {
    const c = chooseRemote({ origin: "https://u:pw@github.com/a/b.git", mirror: "https://github.com/a/b.git" });
    assert.deepEqual(c, { name: "origin", answer: { ok: false, why: "credentials" } });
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

describe("the sentence about credentials in a remote", () => {
  it("names the git remote, tells what to do, and never quotes an address", async () => {
    const { credentialsSentence } = await import("../../src/core/repo.ts");
    const s = credentialsSentence("origin");
    assert.match(s, /remote "origin"/);
    assert.match(s, /git remote set-url/);
    assert.ok(!/ghp_|:\/\/[^/\s]*@/.test(s));
    assert.match(credentialsSentence('o"rigin<x>'), /remote "originx" /, "the name is cleaned");
    assert.doesNotMatch(credentialsSentence(null), /remote "/);
  });
});

describe("a commit id from the server, before it is handed to git", () => {
  it("is a full SHA-1 or SHA-256 in hex, in either case", () => {
    assert.ok(isCommitId("abc1234def5678abc1234def5678abc1234def56"));
    assert.ok(isCommitId("ABC1234DEF5678ABC1234DEF5678ABC1234DEF56"));
    assert.ok(isCommitId("a".repeat(64)));
  });
  it("is nothing else: an option, a ref, a range, a short id or a padded one", () => {
    for (const s of ["--output=x", "-o", "HEAD", "HEAD~1", "main", "refs/heads/main", "origin/main", "abc..def", "abc1234", "a".repeat(41), "a".repeat(63),
      ` ${"a".repeat(40)}`, `${"a".repeat(40)}\n`, `${"a".repeat(40)}:src/a.ts`, "g".repeat(40), "", null, undefined, 7]) assert.equal(isCommitId(s), false, String(s));
  });
});
