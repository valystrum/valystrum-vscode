// Bundles each part of the extension into one file (plan X10: one bundled file, no runtime dependency): the main
// extension into dist/extension.js, the sign-in part (docs/remote-windows.md) into sign-in/dist/extension.js.
import { build } from "esbuild";

for (const [entry, outfile] of [["src/extension.ts", "dist/extension.js"], ["src/signin/extension.ts", "sign-in/dist/extension.js"]]) {
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["vscode"],
    sourcemap: false,
    minify: false,
    legalComments: "none",
    logLevel: "info",
  });
}
