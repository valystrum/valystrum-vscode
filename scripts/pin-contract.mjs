// Pins the platform's /api/ide contract schema into contract/. Run it by hand when the platform ships a contract change:
//   node scripts/pin-contract.mjs <path to valystrum's app/api/ide/_lib/contract.ts> [zod version]
// It copies that one file (it imports only zod) into a temporary folder, installs zod there, writes the JSON schema the
// platform's own contract test hashes, and records its sha256. Nothing in the platform checkout is changed.
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [source, zodVersion = "~4.6.7"] = process.argv.slice(2);
if (!source) { console.error("usage: node scripts/pin-contract.mjs <contract.ts> [zod version]"); process.exit(2); }
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const work = mkdtempSync(join(tmpdir(), "ide-contract-"));
try {
  copyFileSync(source, join(work, "contract.ts"));
  writeFileSync(join(work, "package.json"), JSON.stringify({ name: "pin", private: true, type: "module" }));
  if (!/^[~^]?\d+(\.\d+){0,2}$/.test(zodVersion)) throw new Error("zod version looks wrong");
  execSync(`npm install zod@${zodVersion} --no-audit --no-fund --silent`, { cwd: work, stdio: "inherit" });
  const mod = await import(pathToFileURL(join(work, "contract.ts")).href);
  const schema = JSON.stringify(mod.contractSchema(mod.IDE_CONTRACT), null, 2) + "\n";
  mkdirSync(join(root, "contract"), { recursive: true });
  writeFileSync(join(root, "contract", `ide-contract-v${mod.IDE_CONTRACT}.schema.json`), schema);
  const sha = createHash("sha256").update(schema).digest("hex");
  writeFileSync(join(root, "contract", `ide-contract-v${mod.IDE_CONTRACT}.sha256`), sha + "\n");
  console.log(`pinned contract v${mod.IDE_CONTRACT}, supported ${mod.IDE_CONTRACT_SUPPORTED.join(",")}, sha256 ${sha}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
