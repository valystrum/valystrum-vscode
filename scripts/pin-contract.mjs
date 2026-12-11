// Pins the platform's /api/ide contract schema into contract/. Run it by hand when the platform ships a contract change:
//   node scripts/pin-contract.mjs <path to the platform's app/api/ide/_lib/contract.ts> [zod version]
// It copies that file and the platform modules it imports through the `@/` alias (they import only zod and types) into a
// temporary folder with the alias turned into relative paths, installs zod there, writes the JSON schema the platform's
// own contract test hashes, and records its sha256. Nothing in the platform checkout is changed.
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [source, zodVersion = "~4.6.7"] = process.argv.slice(2);
if (!source) { console.error("usage: node scripts/pin-contract.mjs <app/api/ide/_lib/contract.ts> [zod version]"); process.exit(2); }
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const work = mkdtempSync(join(tmpdir(), "ide-contract-"));
try {
  // The platform root is the folder that holds `app/` (the file is app/api/ide/_lib/contract.ts).
  const platformRoot = resolve(dirname(source), "../../../..");
  const copied = new Map(); // platform-relative path -> true
  const copy = (abs) => {
    const rel = relative(platformRoot, abs).replaceAll("\\", "/");
    if (copied.has(rel)) return;
    copied.set(rel, true);
    let text = readFileSync(abs, "utf8");
    // `@/app/lib/x` -> a relative `./...` path to the copy of that module, which is copied too.
    text = text.replace(/from "@\/(app\/[^"]+)"/g, (_m, spec) => {
      const target = existsSync(join(platformRoot, `${spec}.ts`)) ? `${spec}.ts` : `${spec}/index.ts`;
      copy(join(platformRoot, target));
      const from = dirname(join(work, rel));
      return `from "${relative(from, join(work, target)).replaceAll("\\", "/").replace(/^(?!\.)/, "./")}"`;
    });
    // A relative type-only import (`./names`) is erased by Node, so it needs no copy.
    mkdirSync(dirname(join(work, rel)), { recursive: true });
    writeFileSync(join(work, rel), text);
  };
  copy(resolve(source));
  const entry = join(work, relative(platformRoot, resolve(source)));
  writeFileSync(join(work, "package.json"), JSON.stringify({ name: "pin", private: true, type: "module" }));
  if (!/^[~^]?\d+(\.\d+){0,2}$/.test(zodVersion)) throw new Error("zod version looks wrong");
  execSync(`npm install zod@${zodVersion} --no-audit --no-fund --silent`, { cwd: work, stdio: "inherit" });
  const mod = await import(pathToFileURL(entry).href);
  const schema = JSON.stringify(mod.contractSchema(mod.IDE_CONTRACT), null, 2) + "\n";
  mkdirSync(join(root, "contract"), { recursive: true });
  writeFileSync(join(root, "contract", `ide-contract-v${mod.IDE_CONTRACT}.schema.json`), schema);
  const sha = createHash("sha256").update(schema).digest("hex");
  writeFileSync(join(root, "contract", `ide-contract-v${mod.IDE_CONTRACT}.sha256`), sha + "\n");
  console.log(`pinned contract v${mod.IDE_CONTRACT}, supported ${mod.IDE_CONTRACT_SUPPORTED.join(",")}, sha256 ${sha}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
