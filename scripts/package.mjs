// Packages both extensions into dist-vsix/: valystrum.vsix (the main one) and valystrum-sign-in.vsix (the part that
// runs on the person's own machine). An odd minor version is packaged as a pre-release: pass --pre-release.
//   node scripts/package.mjs [--pre-release]
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
await import("./build.mjs");
mkdirSync(join(root, "dist-vsix"), { recursive: true });
// The sign-in part is packaged from its own folder, with the licence and the icon of the main one.
mkdirSync(join(root, "sign-in", "media"), { recursive: true });
copyFileSync(join(root, "LICENSE"), join(root, "sign-in", "LICENSE"));
copyFileSync(join(root, "media", "icon.png"), join(root, "sign-in", "media", "icon.png"));
const pre = process.argv.includes("--pre-release") ? ["--pre-release"] : [];
const vsce = join(root, "node_modules", "@vscode", "vsce", "vsce");
for (const [cwd, out] of [[join(root, "sign-in"), "valystrum-sign-in.vsix"], [root, "valystrum.vsix"]]) {
  execFileSync(process.execPath, [vsce, "package", "--no-dependencies", ...pre, "--out", join(root, "dist-vsix", out)], { cwd, stdio: "inherit" });
}
