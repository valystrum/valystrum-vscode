// Runs the extension-host tests in a real VS Code (@vscode/test-electron) against a local stub of Valystrum's /api/ide
// door and OAuth endpoints. Two runs: a trusted workspace (the whole suite) and an untrusted one (nothing may start).
// Both extensions are loaded, the main one and the sign-in part (sign-in/), in one local window: test-electron starts no
// remote window, so the split between the person's machine and a remote one is checked by hand
// (docs/remote-windows-checklist.md).
//   VSCODE_TEST_VERSION   "stable" (default), "insiders" or a version such as "1.101.0" (the oldest supported)
//   VSCODE_EXECUTABLE_PATH  use an installed editor instead of downloading one
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { downloadAndUnzipVSCode, runTests } from "@vscode/test-electron";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
await import("./build.mjs");
await build({
  entryPoints: { trusted: "test/host/trusted.ts", untrusted: "test/host/untrusted.ts" },
  outdir: "dist-test", bundle: true, platform: "node", format: "cjs", target: "node22", external: ["vscode"], logLevel: "warning",
});

const { startStub } = await import(pathToFileURL(join(root, "test/stub/server.ts")).href);
const stub = await startStub();
const work = mkdtempSync(join(tmpdir(), "valystrum-host-"));

function fixture(name) {
  const dir = join(work, `fixture-${name.split(" ")[0]}`);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "a.ts"), 'import { db } from "./db";\n\nexport function find(name: string) { return db.query("SELECT * FROM t WHERE n = \'" + name + "\'"); }\n\nexport const h = (s: string) => require("crypto").createHash("md5").update(s).digest("hex");\n');
  writeFileSync(join(dir, "src", "b.ts"), "eval(input);\nconst accepted = 1;\n");
  writeFileSync(join(dir, "package.json"), '{\n  "dependencies": {\n    "lodash": "4.17.20"\n  }\n}\n');
  writeFileSync(join(dir, ".env"), "SECRET_TOKEN=abc123\n");
  writeFileSync(join(dir, ".gitignore"), ".env\n");
  const git = (...a) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.test", ...a], { cwd: dir, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", "https://github.com/acme/web.git");
  git("add", ".");
  git("commit", "-q", "-m", "fixture");
  return dir;
}

async function run(name, entry, { trusted }) {
  const ud = join(work, `ud-${name}`);
  mkdirSync(join(ud, "User"), { recursive: true });
  writeFileSync(join(ud, "User", "settings.json"), JSON.stringify({
    "valystrum.serverUrl": stub.url,
    "security.workspace.trust.enabled": true,
    "security.workspace.trust.startupPrompt": trusted ? "never" : "always",
    "security.workspace.trust.banner": "never",
    "telemetry.telemetryLevel": "off", "update.mode": "none", "workbench.startupEditor": "none", "extensions.autoUpdate": false,
    "git.autofetch": false, "git.openRepositoryInParentFolders": "never",
  }));
  const dir = fixture(name);
  // CI's scan names the fixture's own commit, so the editor's git can read what CI scanned.
  const commitSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir }).toString().trim();
  await fetch(`${stub.url}/__stub/reset`, { method: "POST", body: JSON.stringify({ commitSha }) });
  console.log(`\n== ${name} ==`);
  const version = process.env.VSCODE_TEST_VERSION || "stable";
  const launchArgs = [dir, "--disable-extensions", "--user-data-dir", ud, "--extensions-dir", join(work, "ext"), "--skip-welcome", "--skip-release-notes", "--disable-gpu"];
  const extensionTestsEnv = { VALYSTRUM_STUB_URL: stub.url, VALYSTRUM_FIXTURE: dir, VALYSTRUM_FIXTURE_COMMIT: commitSha };
  const exe = process.env.VSCODE_EXECUTABLE_PATH || (await downloadAndUnzipVSCode(version));
  const extensions = [root, join(root, "sign-in")];
  if (trusted) {
    await runTests({ vscodeExecutablePath: exe, version, extensionDevelopmentPath: extensions, extensionTestsPath: join(root, "dist-test", entry), extensionTestsEnv, launchArgs: [...launchArgs, "--disable-workspace-trust"] });
    return;
  }
  // runTests always adds --disable-workspace-trust, so a restricted workspace needs the editor started directly.
  const args = ["--no-sandbox", "--disable-gpu-sandbox", "--disable-updates", "--no-cached-data", `--extensionTestsPath=${join(root, "dist-test", entry)}`, ...extensions.map((e) => `--extensionDevelopmentPath=${e}`), ...launchArgs];
  const code = await new Promise((resolve, reject) => {
    const child = spawn(exe, args, { env: { ...process.env, ...extensionTestsEnv }, stdio: "inherit" });
    child.on("error", reject);
    child.on("close", resolve);
  });
  if (code !== 0) throw new Error(`Test run failed with code ${code}`);
}

let failed = false;
try {
  await run("trusted workspace", "trusted.js", { trusted: true });
  await run("untrusted workspace", "untrusted.js", { trusted: false });
} catch (e) {
  failed = true;
  console.error(String(e));
} finally {
  await stub.close();
  try { rmSync(work, { recursive: true, force: true }); } catch { /* the editor may still hold a file for a moment */ }
}
process.exit(failed ? 1 : 0);
