import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { distinct, isManifest, linesNotRead, packageKey, readPackages } from "../../src/core/packages.ts";

const read = (file: string, text: string) => readPackages(file, text).map((p) => `${p.ecosystem}:${p.name}@${p.version}#${p.line}`);

describe("package.json", () => {
  it("reads exact versions in every dependency section and skips ranges, tags and links", () => {
    const text = `{
  "name": "x",
  "dependencies": {
    "lodash": "4.17.20",
    "express": "^4.18.0",
    "left-pad": "latest",
    "local": "file:../local"
  },
  "devDependencies": {
    "@types/node": "22.1.0"
  },
  "scripts": { "build": "1.0.0" }
}`;
    assert.deepEqual(read("package.json", text), ["npm:lodash@4.17.20#3", "npm:@types/node@22.1.0#9"]);
  });
  it("underlines the package's name on its own line", () => {
    const [p] = readPackages("package.json", '{\n  "dependencies": {\n    "lodash": "4.17.20"\n  }\n}');
    assert.deepEqual([p!.line, p!.start, p!.end], [2, 4, 12]);
  });
});

describe("lock files", () => {
  it("package-lock.json version 3 (flat, nested, scoped)", () => {
    const text = `{
  "lockfileVersion": 3,
  "packages": {
    "": { "name": "x", "version": "1.0.0" },
    "node_modules/lodash": {
      "version": "4.17.20",
      "resolved": "https://registry.npmjs.org/lodash/-/lodash-4.17.20.tgz"
    },
    "node_modules/a/node_modules/@scope/b": {
      "version": "2.0.0"
    }
  }
}`;
    assert.deepEqual(read("package-lock.json", text), ["npm:lodash@4.17.20#4", "npm:@scope/b@2.0.0#8"]);
  });
  it("package-lock.json version 1 (nested dependencies)", () => {
    const text = `{
  "lockfileVersion": 1,
  "dependencies": {
    "lodash": {
      "version": "4.17.20",
      "requires": { "x": "1.0.0" }
    }
  }
}`;
    assert.deepEqual(read("package-lock.json", text), ["npm:lodash@4.17.20#3"]);
  });
  it("yarn.lock, classic and berry", () => {
    assert.deepEqual(read("yarn.lock", '# yarn lockfile v1\n\n"@scope/b@^1.0.0", "@scope/b@^1.2.0":\n  version "1.2.3"\n  resolved "x"\n\nlodash@^4.17.0:\n  version "4.17.20"\n'), ["npm:@scope/b@1.2.3#2", "npm:lodash@4.17.20#6"]);
    assert.deepEqual(read("yarn.lock", '__metadata:\n  version: 6\n\n"lodash@npm:^4.17.0":\n  version: 4.17.20\n  resolution: "lodash@npm:4.17.20"\n'), ["npm:lodash@4.17.20#3"]);
  });
  it("yarn.lock: a dependency installed from an address with a token in it is sent by its name only", () => {
    const text = '"my-lib@git+https://x-access-token:DUMMYTOKEN@host.test/acme/my-lib.git":\n  version "1.0.0"\n\n"@scope/b@https://u:DUMMYPASS@host.test/b.tgz":\n  version "2.0.0"\n';
    assert.deepEqual(read("yarn.lock", text), ["npm:my-lib@1.0.0#0", "npm:@scope/b@2.0.0#3"]);
    assert.ok(!JSON.stringify(readPackages("yarn.lock", text).map((p) => p.name)).includes("DUMMY"));
  });
  it("leaves out a name that is not of its ecosystem's form, so no part of an address is sent", () => {
    const lock = '{\n  "lockfileVersion": 3,\n  "packages": {\n    "node_modules/a:DUMMYTOKEN@host": {\n      "version": "1.0.0"\n    },\n    "node_modules/ok": {\n      "version": "1.0.0"\n    }\n  }\n}';
    assert.deepEqual(read("package-lock.json", lock), ["npm:ok@1.0.0#6"]);
    assert.deepEqual(read("Cargo.lock", '[[package]]\nname = "a b"\nversion = "1.0.0"\n'), []);
    assert.deepEqual(read("pom.xml", "<dependency>\n  <groupId>g</groupId>\n  <artifactId>a</artifactId>\n  <version>1.0</version>\n</dependency>"), ["Maven:g:a@1.0#2"], "Maven's group:artifact stays");
  });
  it("pnpm-lock.yaml", () => {
    const text = "lockfileVersion: '9.0'\n\npackages:\n\n  lodash@4.17.20:\n    resolution: {integrity: x}\n\n  '@scope/b@2.0.0':\n    resolution: {}\n\nsnapshots:\n\n  react-dom@18.2.0(react@18.2.0):\n    dependencies: {}\n";
    assert.deepEqual(read("pnpm-lock.yaml", text), ["npm:lodash@4.17.20#4", "npm:@scope/b@2.0.0#7", "npm:react-dom@18.2.0#12"]);
  });
  it("requirements.txt: pinned versions only", () => {
    assert.deepEqual(read("requirements.txt", "# c\nDjango==3.2.1\nrequests[security]==2.25.0 ; python_version>'3'\nflask>=2.0\n-r other.txt\npyyaml===5.4 \\\n  --hash=sha256:abc\n"), ["PyPI:Django@3.2.1#1", "PyPI:requests@2.25.0#2", "PyPI:pyyaml@5.4#5"]);
    assert.ok(isManifest("dev/requirements-dev.txt"));
  });
  it("poetry.lock and Cargo.lock", () => {
    assert.deepEqual(read("poetry.lock", '[[package]]\nname = "django"\nversion = "3.2.1"\ndescription = "x"\n\n[[package]]\nname = "flask"\nversion = "2.0.0"\n'), ["PyPI:django@3.2.1#1", "PyPI:flask@2.0.0#6"]);
    assert.deepEqual(read("Cargo.lock", '[[package]]\nname = "regex"\nversion = "1.5.0"\nsource = "registry"\n'), ["crates.io:regex@1.5.0#1"]);
  });
  it("go.mod, in a block and on one line, without the v", () => {
    assert.deepEqual(read("go.mod", "module x\n\ngo 1.22\n\nrequire (\n\tgithub.com/a/b v1.2.3\n\tgolang.org/x/net v0.1.0 // indirect\n)\n\nrequire github.com/c/d v2.0.0+incompatible\n"), ["Go:github.com/a/b@1.2.3#5", "Go:golang.org/x/net@0.1.0#6", "Go:github.com/c/d@2.0.0+incompatible#9"]);
  });
  it("Gemfile.lock and composer.lock", () => {
    assert.deepEqual(read("Gemfile.lock", "GEM\n  remote: https://rubygems.org/\n  specs:\n    rails (6.0.3)\n      actionpack (= 6.0.3)\n    rack (2.2.3)\n\nPLATFORMS\n  ruby\n"), ["RubyGems:rails@6.0.3#3", "RubyGems:rack@2.2.3#5"]);
    assert.deepEqual(read("composer.lock", '{\n"packages": [\n  {\n    "name": "monolog/monolog",\n    "version": "v2.0.0",\n    "type": "library"\n  }\n]\n}'), ["Packagist:monolog/monolog@2.0.0#3"]);
  });
  it("pom.xml (literal versions only) and csproj", () => {
    const pom = "<dependencies>\n<dependency>\n  <groupId>org.apache.logging.log4j</groupId>\n  <artifactId>log4j-core</artifactId>\n  <version>2.14.1</version>\n</dependency>\n<dependency>\n  <groupId>g</groupId>\n  <artifactId>a</artifactId>\n  <version>${v}</version>\n</dependency>\n</dependencies>";
    assert.deepEqual(read("pom.xml", pom), ["Maven:org.apache.logging.log4j:log4j-core@2.14.1#3"]);
    assert.deepEqual(read("App.csproj", '<Project>\n  <ItemGroup>\n    <PackageReference Include="Newtonsoft.Json" Version="12.0.1" />\n    <PackageReference Include="X" Version="$(V)" />\n  </ItemGroup>\n</Project>'), ["NuGet:Newtonsoft.Json@12.0.1#2"]);
  });
  it("is empty for a file that is not a manifest, or has none of them", () => {
    assert.deepEqual(readPackages("README.md", "lodash==1.0.0"), []);
    assert.deepEqual(readPackages("package.json", "{ not json"), []);
    assert.equal(isManifest("src/a.ts"), false);
  });
});

describe("the request", () => {
  it("asks once for a package that appears many times, with names and versions only", () => {
    const refs = readPackages("requirements.txt", "a==1.0\nA==1.0\na==1.0\nb==2.0\n");
    assert.equal(distinct(refs).length, 3);
    assert.deepEqual(Object.keys(distinct(refs)[0]!).sort(), ["ecosystem", "name", "version"]);
    assert.equal(packageKey({ ecosystem: "npm", name: "Lodash", version: "v4.17.20" }), packageKey({ ecosystem: "npm", name: "lodash", version: "4.17.20" }));
  });
});

describe("a hostile manifest", () => {
  // Lines that made the old patterns try every split of a line: the time grew with its square (a csproj with its cube).
  const fill = (unit: string, chars: number) => unit.repeat(Math.ceil(chars / unit.length)).slice(0, chars);
  const kinds: Array<[string, string, (chars: number) => string]> = [
    ["package.json", "{", (n) => `"dependencies": {}${" ".repeat(n - 19)}x`],
    ["App.csproj", "<Project>", (n) => fill('<PackageReference Include="a" ', n)],
    ["pnpm-lock.yaml", "packages:", (n) => `  a@1${"1".repeat(n - 5)}`],
    ["composer.lock", "{", (n) => `"name": "${"/".repeat(n - 9)}`],
    ["yarn.lock", "", (n) => `a@${"@".repeat(n - 3)}:`],
    ["package-lock.json", '{\n"lockfileVersion": 1,', (n) => `    "@${"a".repeat(n - 6)}"`],
    ["requirements.txt", "", (n) => `a[${"[".repeat(n - 2)}`],
    ["go.mod", "require (", (n) => fill("a ", n)],
    ["Gemfile.lock", "GEM\n  specs:", (n) => `    a (1${"-".repeat(n - 7)}`],
    ["pom.xml", "<dependency>", (n) => fill("<dependency><groupId>", n)],
    ["Cargo.lock", "[[package]]", (n) => `name = "${"\\".repeat(n - 8)}`],
  ];
  const within = (ms: number, fn: () => unknown) => { const t = performance.now(); fn(); return performance.now() - t <= ms; };
  for (const [file, head, line] of kinds) {
    it(`${file}: one line of 200,000 characters, and 2 MB of 2,000-character lines, are read in moments`, () => {
      assert.ok(within(100, () => readPackages(file, `${head}\n${line(200_000)}\n`)), "one long line");
      assert.ok(within(100, () => readPackages(file, `${head}\n${Array.from({ length: 1000 }, () => line(2_000)).join("\n")}\n`)), "2 MB of long lines");
    });
  }
  it("pom.xml: many `<dependency>` lines are read in time proportional to the file", () => {
    const open = Array.from({ length: 300_000 }, () => "<dependency>").join("\n");
    assert.ok(open.length > 3_000_000);
    assert.ok(within(1000, () => readPackages("pom.xml", open)), "300,000 unclosed <dependency> lines, 3.9 MB");
    const dep = (k: number) => `<dependency>\n  <groupId>g${k}</groupId>\n  <artifactId>a${k}</artifactId>\n  <version>1.${k}</version>\n</dependency>`;
    const many = `<dependencies>\n${Array.from({ length: 30_000 }, (_, k) => dep(k)).join("\n")}\n</dependencies>`;
    assert.ok(many.length > 2_000_000);
    let refs: unknown[] = [];
    assert.ok(within(1000, () => { refs = readPackages("pom.xml", many); }), "30,000 dependencies, 2.5 MB");
    assert.equal(refs.length, 30_000);
  });
  it("pom.xml: a dependency left open ends at the next one or after 80 lines, and keeps its own fields", () => {
    const pom = "<dependency>\n<groupId>g</groupId>\n<artifactId>a</artifactId>\n<version>1.0</version>\n<dependency>\n<groupId>h</groupId>\n<artifactId>b</artifactId>\n<version>2.0</version>\n</dependency>";
    assert.deepEqual(read("pom.xml", pom), ["Maven:g:a@1.0#2", "Maven:h:b@2.0#6"]);
    const far = `<dependency>\n<groupId>g</groupId>\n${"\n".repeat(80)}<artifactId>a</artifactId>\n<version>1.0</version>\n</dependency>`;
    assert.deepEqual(read("pom.xml", far), []);
  });
  it("the git config: one long line is read in moments", async () => {
    const { parseGitConfig } = await import("../../src/core/repo.ts");
    assert.ok(within(100, () => parseGitConfig(`[remote "origin"]\n\turl = a${" ".repeat(200_000)}b\n`)));
    assert.equal(parseGitConfig('[remote "origin"]\n\turl = "https://github.com/a/b.git"   # a comment\n')["origin"], "https://github.com/a/b.git", "a comment is still cut off");
  });
  it("counts the lines it leaves out for their length, so the editor can say the result is not clean", () => {
    assert.equal(linesNotRead(`{\n"dependencies": {\n"a": "1.0.0"${" ".repeat(2_000)}\n}\n}`), 1);
    assert.equal(linesNotRead(`${"x".repeat(2_000)}\r\n${"y".repeat(2_001)}\n${"z".repeat(5_000)}`), 2);
    assert.equal(linesNotRead("a==1.0\nb==2.0\n"), 0);
  });
  it("still reads an ordinary line next to a long one, and a csproj tag whose attributes are in another order", () => {
    assert.deepEqual(read("App.csproj", `<Project>\n${"x".repeat(5_000)}\n<PackageReference Version="1.2.3" Include="A" />\n</Project>`), ["NuGet:A@1.2.3#2"]);
    assert.deepEqual(read("composer.lock", '{\n"packages": [\n  {\n    "name": "noslash",\n    "version": "1.0.0"\n  }\n]\n}'), [], "a Packagist name has a vendor");
  });
});
