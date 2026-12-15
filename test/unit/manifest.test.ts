import { strict as assert } from "node:assert";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

const read = (p: string) => readFileSync(p, "utf8");
const pkg = JSON.parse(read("package.json")) as {
  name: string; publisher: string; icon: string; preview?: boolean; categories: string[]; keywords: string[]; repository: { url: string };
  contributes: {
    commands: Array<{ command: string; icon?: string }>;
    views: { valystrum: Array<{ id: string; when?: string }> };
    menus: Record<string, Array<{ command: string; when?: string }>>;
    viewsWelcome: Array<{ contents: string }>;
  };
};
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? walk(p) : [p];
});

describe("the icon", () => {
  const png = readFileSync(pkg.icon);
  it("is a PNG of 128 by 128 pixels, as the Marketplace asks, built by the script that is kept in the repository", () => {
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.equal(png.readUInt32BE(16), 128);
    assert.equal(png.readUInt32BE(20), 128);
    assert.ok(statSync("scripts/make-icon.mjs").isFile());
  });
  it("is in the package: the ignore file lets it through", () => {
    assert.ok(read(".vscodeignore").split(/\r?\n/).includes("!" + pkg.icon));
  });
});

describe("the manifest", () => {
  it("is published under the publisher valystrum, and says it is a beta", () => {
    assert.equal(pkg.publisher, "valystrum");
    assert.equal(pkg.preview, true);
  });
  it("has categories the Marketplace knows, a handful of keywords and a repository address", () => {
    const known = ["Programming Languages", "Snippets", "Linters", "Themes", "Debuggers", "Formatters", "Keymaps", "SCM Providers", "Other", "Extension Packs", "Language Packs", "Data Science", "Machine Learning", "Visualization", "Notebooks", "Education", "Testing"];
    for (const c of pkg.categories) assert.ok(known.includes(c), c);
    assert.ok(pkg.keywords.length >= 3 && pkg.keywords.length <= 10);
    assert.match(pkg.repository.url, /^https:\/\/github\.com\/[^/]+\/valystrum-vscode\.git$/);
  });
  it("registers every command it declares, and declares every command it registers", () => {
    const registered = [...read("src/extension.ts").matchAll(/registerCommand\("(valystrum\.[A-Za-z]+)"/g)].map((m) => m[1]!).sort();
    assert.deepEqual(pkg.contributes.commands.map((c) => c.command).sort(), registered);
  });
  it("shows a menu entry only for a command that exists, and the ask and explain buttons only where the server offers them", () => {
    const declared = new Set(pkg.contributes.commands.map((c) => c.command));
    for (const [menu, items] of Object.entries(pkg.contributes.menus)) {
      for (const i of items) {
        assert.ok(declared.has(i.command), `${menu}: ${i.command}`);
        if (i.command === "valystrum.explain" && menu !== "commandPalette") assert.match(i.when ?? "", /valystrum\.explainAvailable/);
        if (i.command === "valystrum.askToClose" && menu !== "commandPalette") assert.match(i.when ?? "", /valystrum\.exceptionsAvailable/);
      }
    }
    for (const c of ["valystrum.explain", "valystrum.askToClose"]) assert.ok(pkg.contributes.commands.find((x) => x.command === c)?.icon, `${c} has an icon for its inline button`);
  });
  it("has no command that decides a request: the editor asks, an assessor decides in Valystrum", () => {
    for (const c of pkg.contributes.commands) assert.doesNotMatch(c.command, /approve|dismiss|decide|reject|withdraw/i);
  });
  it("shows the bill of materials view when the controller says the server offers it", () => {
    assert.equal(pkg.contributes.views.valystrum.find((v) => v.id === "valystrum.bom")?.when, "valystrum.bomAvailable");
  });
  it("tells a person before they sign in that the approval page says 'Unverified application', and that this is expected", () => {
    assert.match(pkg.contributes.viewsWelcome[0]!.contents, /Unverified application/);
    assert.match(read("README.md"), /Unverified application/);
  });
});

describe("the sign-in part (Valystrum Sign-in)", () => {
  const part = JSON.parse(read("sign-in/package.json")) as typeof pkg & {
    version: string; license: string; extensionKind: string[]; engines: { vscode: string }; activationEvents: string[];
    contributes: { authentication: Array<{ id: string }> };
  };
  const main = JSON.parse(read("package.json")) as { version: string; license: string; engines: { vscode: string }; extensionKind: string[]; extensionDependencies: string[] };
  it("is released with the extension: same version, publisher, licence, repository and editor range", () => {
    assert.equal(part.version, main.version);
    assert.equal(part.publisher, pkg.publisher);
    assert.equal(part.license, main.license);
    assert.equal(part.repository.url, pkg.repository.url);
    assert.equal(part.engines.vscode, main.engines.vscode);
    assert.equal(part.preview, true);
  });
  it("runs on the person's own machine, and the main extension, where the workspace is, depends on it", () => {
    assert.deepEqual(part.extensionKind, ["ui"]);
    assert.deepEqual(main.extensionKind, ["workspace"]);
    assert.deepEqual(main.extensionDependencies, [`${part.publisher}.${part.name}`]);
    assert.equal(`${part.publisher}.${part.name}`, "valystrum.valystrum-sign-in");
  });
  it("provides the authentication provider the main extension asks, and starts only when asked", () => {
    assert.deepEqual(part.contributes.authentication.map((a) => a.id), ["valystrum"]);
    assert.ok(part.activationEvents.includes("onAuthenticationRequest:valystrum"));
    assert.ok(part.activationEvents.every((e) => e.startsWith("onAuthenticationRequest:") || e.startsWith("onCommand:valystrum.signin.")));
  });
  it("packages only its own bundle, the licence, the icon and the readme", () => {
    const ignore = read("sign-in/.vscodeignore").split(/\r?\n/).filter(Boolean);
    assert.equal(ignore[0], "**");
    assert.deepEqual(ignore.slice(1).sort(), ["!LICENSE", "!README.md", "!dist/extension.js", "!media/icon.png", "!package.json"]);
    assert.ok(read(".vscodeignore").split(/\r?\n/).every((l) => !l.includes("sign-in")), "the main package leaves the sign-in part out");
  });
});

describe("the words", () => {
  it("never use the long dash in anything a person reads", () => {
    const files = [...walk("src"), ...walk("docs"), "README.md", "CHANGELOG.md", "SECURITY.md", "THIRD_PARTY.md", "package.json", "scripts/make-icon.mjs", "scripts/pin-contract.mjs"];
    for (const f of files) assert.ok(!read(f).includes("\u2014"), `${f} has a long dash`);
  });
  it("name the extension's OAuth name as a neutral one, never as the brand", () => {
    for (const f of ["README.md", "docs/what-it-sends-and-stores.md"]) {
      assert.doesNotMatch(read(f), /Valystrum for VS Code"/, f);
      assert.match(read(f), /Editor extension/, f);
    }
  });
});
