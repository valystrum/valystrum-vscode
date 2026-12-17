import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { batches, ignoreAnswer, sameFolder, inNestedRepository, packagesMayGo, savedText, isRepositoryPath, isScannableName, isSecretFileName, skipBeforeRead, skipByName, skipReason } from "../../src/core/paths.ts";

describe("files that are secrets by name are never read", () => {
  for (const n of [".env", ".env.local", "prod.env", ".envrc", "server.pem", "id_rsa", "a/b/key.p12", ".npmrc", "kubeconfig", "dev.kubeconfig", "service-account-prod.json", "terraform.tfstate", "prod.tfvars", "credentials.json", "secrets.yaml", "x.secret",
    "config/credentials.php", "secret.php", "secrets.phtml", "Credentials.tpl", "kubeconfig.tpl", "deploy/prod.env.tpl", ".env.tpl", "wp-config.php", "public/WP-Config.php", "app/etc/env.php", "shop/app/etc/env.php"]) {
    it(n, () => assert.equal(isSecretFileName(n), true));
  }
  for (const n of [".env.example", "example.env", ".env.sample", "kubeconfig.go", "secrets.ts", "app.ts", "credentials.ts",
    "wp-config-sample.php", "src/env.php", "app/etc/config.php", "etc/env.php", "src/Credentials/Controller.php", "kubeconfig.php"]) {
    it(`${n} is not`, () => assert.equal(isSecretFileName(n), false));
  }
  it("never calls the reader for such a file", () => {
    assert.equal(skipReason("config/.env", [], () => { throw new Error("read"); }), "secret_name");
  });
});

describe("paths", () => {
  it("accepts a relative path inside the repository", () => {
    assert.ok(isRepositoryPath("src/a.ts"));
  });
  for (const bad of ["", "/etc/passwd", "../a.ts", "a/../b.ts", "a//b.ts", "./a.ts", "C:/a.ts", "a\\b.ts", "~/a.ts", " a.ts", "a\u0000.ts", "a/./b.ts", "x".repeat(1025), Array(70).fill("a").join("/")]) {
    it(`refuses ${JSON.stringify(bad).slice(0, 30)}`, () => assert.equal(isRepositoryPath(bad), false));
  }
});

describe("what is worth sending", () => {
  it("is the languages of the rule packs and the infrastructure formats", () => {
    for (const n of ["a.ts", "a.tsx", "a.js", "a.py", "A.java", "a.go", "a.cs", "a.scala", "main.tf", "k8s/deploy.yaml", "Dockerfile", "docker/Dockerfile.prod", "a.mjs", "a.php", "A.PHP", "views/page.phtml", "t/home.tpl", "resources/views/home.blade.php"]) assert.ok(isScannableName(n), n);
    for (const n of ["a.md", "a.json", "a.png", "a.rb", "a.rs", "a.c", "package.json", "a.min.css", "a.inc", "a.module", "a.php5", "a.php7", "a.php8", "a.php.bak"]) assert.ok(!isScannableName(n), n);
  });
  it("is a PHP script without an extension by its #! line, as the scanner reads it", () => {
    const php = () => "#!/usr/bin/env php\n<?php\necho 1;\n";
    assert.equal(skipReason("bin/console", [], php), null);
    assert.equal(skipReason("artisan", [], () => "#!/usr/bin/php8.3 -q\r\n<?php\n"), null);
    assert.equal(skipByName("bin/console", []), null, "its name alone does not decide");
    for (const [path, text] of [["bin/run", "#!/bin/sh\necho php\n"], ["bin/run", "<?php\necho 1;\n"], ["bin/run", "# php\n"], ["bin/run", "#!/usr/bin/env python3\n# php\n"], ["bin/run", "\n#!/usr/bin/env php\n"], ["LICENSE", "MIT License\n"], ["bin/run", ""], ["bin/run", "\u0000\u0001ELF"]] as const) {
      assert.equal(skipReason(path, [], () => text), "not_scannable", JSON.stringify(text));
    }
    assert.equal(skipReason("bin/run", [], () => "#!/usr/bin/env php\n\u0000"), "binary");
    assert.equal(skipReason("legacy.inc", [], php), "not_scannable", "a name the scanner reads as nothing, whatever its first line");
    assert.equal(skipReason(".php_cs", [], php), "not_scannable", "a dot file is not a script without an extension");
  });
  it("decides a file without an extension by its first bytes alone, and leaves it out unread when they are not a PHP script's", async () => {
    let asked = 0;
    const head = (h: string | null) => async () => { asked++; return h; };
    assert.equal(await skipBeforeRead("bin/console", [], head("#!/usr/bin/env php\n<?php")), null);
    assert.equal(await skipBeforeRead("bin/run", [], head("#!/bin/sh\n")), "not_scannable");
    assert.equal(await skipBeforeRead("bin/run", [], head("\u0000\u0001ELF")), "not_scannable", "a binary, at any size");
    assert.equal(await skipBeforeRead("bin/run", [], head(null)), "not_scannable", "a link, a folder or a file that cannot be read: nothing to hold back");
    asked = 0;
    assert.equal(await skipBeforeRead("src/a.php", [], head(null)), null);
    assert.equal(await skipBeforeRead("src/a.md", [], head(null)), "not_scannable");
    assert.equal(await skipBeforeRead("id_rsa", [], head(null)), "secret_name");
    assert.equal(await skipBeforeRead("vendor/bin/x", ["vendor"], head(null)), "excluded_folder");
    assert.equal(asked, 0, "a name that decides alone reads nothing");
  });
  it("decides by name alone what a name can decide", () => {
    assert.equal(skipByName("src/a.php", []), null);
    assert.equal(skipByName("src/a.md", []), "not_scannable");
    assert.equal(skipByName("id_rsa", []), "secret_name");
    assert.equal(skipByName("vendor/bin/phpunit", ["vendor"]), "excluded_folder");
    assert.equal(skipByName("../bin/console", []), "bad_path");
  });
  it("skips excluded folders at any depth, a large file, a binary file, a generated file and an empty one", () => {
    const ok = () => "const a = 1;\n";
    assert.equal(skipReason("src/a.ts", ["node_modules"], ok), null);
    assert.equal(skipReason("node_modules/x/a.ts", ["node_modules"], ok), "excluded_folder");
    assert.equal(skipReason("packages/web/dist/a.ts", ["dist"], ok), "excluded_folder");
    assert.equal(skipReason("src/a.ts", ["a.ts"], ok), null, "an excluded name matches folders, not the file");
    assert.equal(skipReason("src/a.ts", [], () => "x".repeat(512_001)), "too_large");
    assert.equal(skipReason("src/a.ts", [], () => "x".repeat(512_000)), null);
    assert.equal(skipReason("src/a.ts", [], () => "\u00e9".repeat(300_000)), "too_large", "bytes, not characters");
    assert.equal(skipReason("src/a.ts", [], () => "a\u0000b"), "binary");
    assert.equal(skipReason("src/a.ts", [], () => "// Code generated by protoc. DO NOT EDIT.\n"), "generated");
    assert.equal(skipReason("src/a.ts", [], () => "  \n"), "empty");
    assert.equal(skipReason("src/a.md", [], ok), "not_scannable");
  });
  it("does not read a file it will not send", () => {
    let reads = 0;
    skipReason("src/a.md", [], () => { reads++; return ""; });
    skipReason("node_modules/a.ts", ["node_modules"], () => { reads++; return ""; });
    skipReason("credentials", [], () => { reads++; return ""; });
    skipReason("vendor/bin/phpunit", ["vendor"], () => { reads++; return ""; });
    skipReason("a.inc", [], () => { reads++; return ""; });
    assert.equal(reads, 0);
    skipReason("bin/console", [], () => { reads++; return ""; });
    assert.equal(reads, 1, "a file without an extension is read for its first line");
  });
});

describe("requests", () => {
  it("hold at most five files and stay under the request ceiling", () => {
    const files = Array.from({ length: 12 }, () => ({ content: "x".repeat(100) }));
    assert.deepEqual(batches(files).map((b) => b.length), [5, 5, 2]);
    const big = Array.from({ length: 5 }, () => ({ content: "x".repeat(500_000) }));
    const out = batches(big);
    assert.ok(out.every((b) => b.reduce((n, f) => n + f.content.length, 0) < 2_000_000));
    assert.equal(out.flat().length, 5);
    assert.deepEqual(batches([]), []);
  });
});

describe("whether git ignores a file", () => {
  const repo = (ignored: boolean, root = "/w/repo") => ({ root, checkIgnore: async (p: string[]) => new Set(ignored ? p : []) });
  it("is what the repository the file belongs to says", async () => {
    assert.equal(await ignoreAnswer(repo(true), "/w/repo", "/w/repo/svc/local.yaml"), "ignored");
    assert.equal(await ignoreAnswer(repo(false), "/w/repo/", "/w/repo/svc/a.yaml"), "not_ignored");
  });
  it("is unknown, never 'not ignored', when the editor's git has not opened that repository", async () => {
    // A subfolder is open and the parent repository was never opened, or git is missing or switched off.
    assert.equal(await ignoreAnswer(null, "/w/repo", "/w/repo/svc/local.yaml"), "unknown");
    assert.equal(await ignoreAnswer(undefined, "/w/repo", "/w/repo/svc/local.yaml"), "unknown");
    assert.equal(await ignoreAnswer({ root: "/w/repo" }, "/w/repo", "/w/repo/svc/local.yaml"), "unknown");
    // The git it has opened is another repository (a parent that never read this one's .gitignore).
    assert.equal(await ignoreAnswer(repo(false, "/w"), "/w/repo", "/w/repo/svc/local.yaml"), "unknown");
    assert.equal(await ignoreAnswer({ root: "/w/repo", checkIgnore: async () => { throw new Error("git failed"); } }, "/w/repo", "/w/repo/a.ts"), "unknown");
  });
  it("is git's answer when the folder was opened through a symbolic link or junction to git's folder", async () => {
    const real = async (p: string) => p.replace(/^\/link\//, "/real/");
    assert.equal(await ignoreAnswer(repo(true, "/real/repo"), "/link/repo", "/link/repo/a.env.yaml", real), "ignored");
    assert.equal(await ignoreAnswer(repo(false, "C:\\real\\repo"), "c:/real/repo/", "c:/real/repo/a.ts"), "not_ignored", "one folder in two spellings");
    assert.equal(await ignoreAnswer(repo(false, "/real/other"), "/link/repo", "/link/repo/a.ts", real), "unknown", "the real folders differ");
    assert.equal(await ignoreAnswer(repo(false, "/real/repo"), "/link/repo", "/link/repo/a.ts", async () => { throw new Error("gone"); }), "unknown");
    assert.equal(await ignoreAnswer(repo(false, "/real/repo"), "/link/repo", "/link/repo/a.ts"), "unknown", "without a way to resolve links");
  });
  it("compares real folders on disk, through a real link", async (t) => {
    const { mkdtempSync, mkdirSync, symlinkSync, promises } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "valystrum-link-"));
    mkdirSync(join(dir, "repo"));
    try { symlinkSync(join(dir, "repo"), join(dir, "link"), process.platform === "win32" ? "junction" : "dir"); } catch { t.skip("no links on this file system"); return; }
    assert.equal(await sameFolder(join(dir, "link"), join(dir, "repo"), (p) => promises.realpath(p)), true);
    assert.equal(await sameFolder(join(dir, "link"), dir, (p) => promises.realpath(p)), false);
    await promises.rm(dir, { recursive: true, force: true });
  });
});

describe("the text Scan changed files sends", () => {
  it("is the saved file: an open file with unsaved changes is read from disk", async () => {
    const disk = async () => "const SAVED = 1;";
    assert.equal(await savedText({ isDirty: true, getText: () => "const UNSAVED = 1;" }, disk), "const SAVED = 1;");
    assert.equal(await savedText({ isDirty: false, getText: () => "const SAVED = 1;" }, async () => assert.fail("no read")), "const SAVED = 1;");
    assert.equal(await savedText(undefined, disk), "const SAVED = 1;");
  });
});

describe("a repository inside the repository", () => {
  const withGit = (dirs: string[]) => { const asked: string[] = []; return { asked, has: async (d: string) => { asked.push(d); return dirs.includes(d); } }; };
  it("keeps its files from being sent under the outer repository's name, a submodule too", async () => {
    const g = withGit(["clients/other"]);
    assert.equal(await inNestedRepository("clients/other/src/key.ts", g.has), true);
    assert.deepEqual(g.asked, ["clients/other/src", "clients/other"], "from the file up, stopping at the first .git");
    assert.equal(await inNestedRepository("clients/other/README.ts", withGit(["clients/other"]).has), true);
  });
  it("is not found for a file of the repository itself, which needs no other look", async () => {
    assert.equal(await inNestedRepository("src/a.ts", withGit([]).has), false);
    const top = withGit(["src"]);
    assert.equal(await inNestedRepository("a.ts", top.has), false);
    assert.deepEqual(top.asked, [], "a file in the top folder asks nothing: the top folder's own .git is the repository");
  });
});

describe("which manifests' package names may be sent", () => {
  const ex = ["node_modules", "vendor"];
  const at = (rel: string, over: Partial<{ repository: boolean; credentials: boolean; nested: boolean }> = {}) => ({ rel, repository: true, credentials: false, nested: false, ...over });
  it("a manifest of a repository that is open", () => {
    assert.equal(packagesMayGo(at("package.json"), ex), true);
    assert.equal(packagesMayGo(at("apps/web/package.json"), ex), true);
  });
  it("never one outside every open folder, or in an open folder that is not a git repository", () => {
    assert.equal(packagesMayGo(null, ex), false);
    assert.equal(packagesMayGo(at("package.json", { repository: false }), ex), false);
  });
  it("never one in an excluded folder, at any depth", () => {
    assert.equal(packagesMayGo(at("node_modules/lodash/package.json"), ex), false);
    assert.equal(packagesMayGo(at("php/vendor/acme/lib/composer.lock"), ex), false);
    assert.equal(packagesMayGo(at("vendor.json"), ex), true, "a file named like an excluded folder is not in it");
  });
  it("never one of a repository whose remote carries credentials", () => {
    assert.equal(packagesMayGo(at("package.json", { credentials: true }), ex), false);
  });
  it("never one of another repository inside the open one (a clone or a submodule), whatever the open one's remote says", () => {
    assert.equal(packagesMayGo(at("libs/vendored/package.json", { nested: true }), ex), false);
    assert.equal(packagesMayGo(at("libs/vendored/package.json", { nested: true, credentials: false }), ex), false);
  });
});
