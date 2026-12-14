import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { safeTarget } from "../../src/core/bom.ts";
import { versionFix } from "../../src/core/fix-version.ts";
import { lockedRanges, readPackages } from "../../src/core/packages.ts";

/** The line the fix would write, or null when none is offered. */
function fixed(path: string, text: string, fixes: string[]): string | null {
  const ref = readPackages(path, text)[0];
  if (!ref) return null;
  const f = versionFix(path, text, ref, fixes);
  if (!f) return null;
  const line = text.split(/\r?\n/)[f.line]!;
  return line.slice(0, f.start) + f.text + line.slice(f.end);
}
const pkg = (v: string) => `{\n  "dependencies": {\n    "a": "${v}"\n  }\n}`;

describe("the safe target", () => {
  it("is the highest plain version of one major line, or none", () => {
    assert.equal(safeTarget(["1.9.0", "1.10.0"]), "1.10.0");
    assert.equal(safeTarget(["v1.2.10", "1.2.11"]), "1.2.11", "a leading v does not decide the order");
    assert.equal(safeTarget(["v1.2.3", "1.2.3"]), "1.2.3");
    for (const no of [["13.5.9", "14.1.1"], ["1.2.3-rc.1"], ["1.2.3", ""], [">=1.2.3"]]) assert.equal(safeTarget(no), null, no.join());
  });
});

describe("a range in package.json with a lock file beside it", () => {
  const lock = (versions: Record<string, string>) => JSON.stringify({ lockfileVersion: 3, packages: Object.fromEntries(Object.entries(versions).map(([n, version]) => [`node_modules/${n}`, { version }])) });
  const ranges = (range: string, installed: string) => lockedRanges(pkg(range), lock({ a: installed }));

  it("is read with the installed version, underlined on the range, and keeps its operator", () => {
    for (const range of ["^1.0.0", "~1.0.0"]) {
      const text = pkg(range);
      const [ref] = ranges(range, "1.0.2");
      assert.deepEqual([ref!.name, ref!.version, ref!.declared, ref!.line, text.split("\n")[2]!.slice(ref!.start, ref!.end)], ["a", "1.0.2", range, 2, `"${range}"`]);
      const f = versionFix("package.json", text, ref!, ["1.0.5"])!;
      assert.equal(f.shown, `${range[0]}1.0.5`);
      assert.equal(text.split("\n")[2]!.slice(0, f.start) + f.text + text.split("\n")[2]!.slice(f.end), `    "a": "${range[0]}1.0.5"`);
      assert.equal(versionFix("package.json", text, ref!, ["2.0.0", "1.0.5"]), null, "two majors: no target");
    }
  });
  it("reads a version 1 lock, and nothing from a lock that no longer agrees, a peer range or another form", () => {
    assert.equal(lockedRanges(pkg("^1.0.0"), JSON.stringify({ lockfileVersion: 1, dependencies: { a: { version: "1.4.0" } } }))[0]!.version, "1.4.0");
    for (const [range, installed] of [["^1.2.0", "1.1.0"], ["^1.0.0", "2.0.0"], ["~1.0.0", "1.1.0"], ["^0.2.0", "0.3.0"], ["^0.0.3", "0.0.4"], ["^1.0.0", "1.1.0-rc.1"], [">=1.0.0", "1.0.0"], ["^1.0", "1.0.0"], ["1.0.0", "1.0.0"]] as const) {
      assert.deepEqual(ranges(range, installed), [], `${range} ${installed}`);
    }
    assert.deepEqual(lockedRanges('{\n  "peerDependencies": {\n    "a": "^1.0.0"\n  }\n}', lock({ a: "1.0.0" })), []);
    assert.deepEqual(lockedRanges(pkg("^1.0.0"), "not json"), []);
    assert.deepEqual(lockedRanges(pkg("^1.0.0"), "null"), []);
  });
});

describe("pom.xml exclusions", () => {
  const pom = "<dependency>\n  <groupId>g</groupId>\n  <artifactId>a</artifactId>\n  <exclusions>\n    <exclusion>\n      <groupId>h</groupId>\n      <artifactId>b</artifactId>\n    </exclusion>\n  </exclusions>\n  <version>1.0</version>\n</dependency>";
  it("are not read as the dependency, and do not stop its fix", () => {
    assert.deepEqual(readPackages("pom.xml", pom).map((p) => [p.name, p.line]), [["g:a", 2]]);
    assert.equal(fixed("pom.xml", pom, ["1.1"]), "  <version>1.1</version>");
  });
});

describe("the version quick fix", () => {
  it("changes only the version, in each manifest it can edit", () => {
    assert.equal(fixed("x/package.json", pkg("4.17.20"), ["4.17.21"]), '    "a": "4.17.21"');
    assert.equal(fixed("requirements.txt", "django[argon2] == 4.2.1 ; python_version > '3' # web", ["4.2.11"]), "django[argon2] == 4.2.11 ; python_version > '3' # web");
    assert.equal(fixed("go.mod", "require (\n\tgolang.org/x/net v0.7.0 // indirect\n)", ["0.17.0"]), "\tgolang.org/x/net v0.17.0 // indirect");
    assert.equal(fixed("pom.xml", "<dependency>\n  <groupId>g</groupId>\n  <artifactId>a</artifactId>\n  <version>2.14.1</version>\n</dependency>", ["2.17.1"]), "  <version>2.17.1</version>");
    assert.equal(fixed("a.csproj", '<PackageReference Include="A" Version="12.0.1" />', ["13.0.1"]), '<PackageReference Include="A" Version="13.0.1" />');
  });
  it("says when the target is another major", () => {
    const text = pkg("13.0.0");
    assert.equal(versionFix("package.json", text, readPackages("package.json", text)[0]!, ["14.1.1"])!.newMajor, true);
  });
  it("is not offered without one safe target above the version there, or without a fix for every advisory", () => {
    for (const fixes of [[], ["1.0.1", ""], ["1.0.1", "2.0.0"], ["2.0.0-beta.1"], ["1.0.0"], ["0.9.0"]]) assert.equal(fixed("package.json", pkg("1.0.0"), fixes), null, fixes.join());
  });
  it("is not offered across a form that cannot be edited safely", () => {
    for (const range of ["^1.0.0", "workspace:*", "1.x", "1.0.0-rc.1"]) assert.equal(fixed("package.json", pkg(range), ["1.0.1"]), null, range);
    assert.equal(fixed("package.json", pkg("1.0.0"), ["1.1"]), null, "1.1 is a range to npm");
    assert.equal(fixed("requirements.txt", "a==1.0.*", ["1.0.1"]), null);
    assert.equal(fixed("requirements.txt", "a==1.0.0,!=1.0.5", ["1.0.1"]), null);
    assert.equal(fixed("requirements.txt", "a==1.0.0 \\\n    --hash=sha256:00", ["1.0.1"]), null);
    assert.equal(fixed("requirements.txt", "# autogenerated by pip-compile\na==1.0.0", ["1.0.1"]), null);
    assert.equal(fixed("go.mod", "require example.test/a v1.0.0", ["2.0.0"]), null);
    assert.equal(fixed("package-lock.json", '{\n  "lockfileVersion": 3,\n  "node_modules/a": {\n    "version": "1.0.0"\n  }\n}', ["1.0.1"]), null);
    assert.equal(fixed("Gemfile.lock", "GEM\n  specs:\n    a (1.0.0)", ["1.0.1"]), null);
  });
});
