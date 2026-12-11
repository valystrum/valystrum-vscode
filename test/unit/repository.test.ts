import { strict as assert } from "node:assert";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { IDE_BETA, IDE_PRIVACY, LIMITS } from "../../src/core/contract.ts";

const read = (p: string) => readFileSync(p, "utf8");
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? walk(p) : [p];
});

describe("the words the platform owns", () => {
  it("the README and the docs page carry the beta and privacy sentences word for word", () => {
    for (const f of ["README.md", "docs/what-it-sends-and-stores.md"]) {
      const text = read(f).replace(/\n> ?/g, " ").replace(/\s+/g, " ");
      assert.ok(text.includes(IDE_BETA), `${f} has the beta sentence`);
      assert.ok(text.includes(IDE_PRIVACY), `${f} has the privacy sentence`);
    }
  });

  it("the manifest's welcome text and the scan-on-save setting use them too", () => {
    const pkg = JSON.parse(read("package.json")) as { contributes: { viewsWelcome: Array<{ contents: string }>; configuration: { properties: Record<string, { markdownDescription: string }> } } };
    assert.ok(pkg.contributes.viewsWelcome[0]!.contents.includes(IDE_BETA));
    assert.ok(pkg.contributes.configuration.properties["valystrum.scanOnSave"]!.markdownDescription.includes(IDE_PRIVACY));
  });

  it("the limits the docs state are the limits the code enforces", () => {
    const readme = read("README.md");
    assert.equal(LIMITS.files, 5);
    assert.equal(LIMITS.fileBytes, 512_000);
    assert.equal(LIMITS.packages, 500);
    assert.ok(readme.includes("at most five at a time, each at most 512,000 bytes"));
    assert.ok(readme.includes("500 packages a request"));
  });
});

describe("the repository's own rules", () => {
  it("src/core never imports the editor", () => {
    for (const f of walk("src/core")) assert.ok(!/from\s+["']vscode["']|require\(["']vscode["']\)/.test(read(f)), `${f} imports vscode`);
  });

  it("no em dash in prose or in the manifest", () => {
    const files = [...walk("docs"), "README.md", "CHANGELOG.md", "SECURITY.md", "THIRD_PARTY.md", "package.json"];
    for (const f of files) assert.ok(!read(f).includes("—"), `${f} has an em dash`);
  });

  it("no attribution to an AI tool in a file of the repository", () => {
    const files = [...walk("docs"), ...walk("src"), ...walk(".github"), "README.md", "CHANGELOG.md", "SECURITY.md", "package.json"];
    for (const f of files) assert.ok(!/co-authored-by|generated with/i.test(read(f)), `${f} carries an attribution line`);
  });

  it("every dependency is pinned to an exact version", () => {
    const pkg = JSON.parse(read("package.json")) as { dependencies?: Record<string, string>; devDependencies: Record<string, string> };
    assert.deepEqual(pkg.dependencies ?? {}, {}, "the extension has no runtime dependencies");
    for (const [name, v] of Object.entries(pkg.devDependencies)) assert.match(v, /^\d+\.\d+\.\d+$/, `${name} is pinned`);
  });

  it("every GitHub Action is pinned by commit SHA", () => {
    for (const f of walk(".github/workflows")) {
      for (const m of read(f).matchAll(/uses:\s*(\S+)/g)) assert.match(m[1]!, /@[0-9a-f]{40}$/, `${f}: ${m[1]}`);
    }
  });

  it("the packaged extension holds only what it needs", () => {
    const ignore = read(".vscodeignore").split(/\r?\n/).filter(Boolean);
    assert.equal(ignore[0], "**", "everything is left out unless named");
    assert.deepEqual(ignore.slice(1).filter((l) => /src|test|map|scripts|node_modules/.test(l)), []);
  });
});
