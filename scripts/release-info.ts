// Which channel a version belongs to, and whether a tag names this package's version. Used by the publish workflow.
// Convention of the editor's marketplace: an odd minor number is a pre-release (0.1.x, 0.3.x), an even one is a release (0.2.x).
//   node scripts/release-info.ts [vX.Y.Z]   prints "version=..." and "prerelease=true|false" for the workflow's output file
import { readFileSync } from "node:fs";

export function channelOf(version: string): "release" | "pre-release" {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!m) throw new Error(`"${version}" is not a plain MAJOR.MINOR.PATCH version`);
  return Number(m[2]) % 2 === 1 ? "pre-release" : "release";
}

export function checkTag(tag: string, version: string): void {
  if (tag !== `v${version}`) throw new Error(`The tag ${tag} does not name the version in package.json (v${version}).`);
}

/** The sign-in part (sign-in/package.json) is released with the extension, under the same version. */
export function checkPartVersion(version: string, partVersion: string): void {
  if (partVersion !== version) throw new Error(`sign-in/package.json says ${partVersion}, package.json says ${version}: both are released together.`);
}

if (process.argv[1]?.endsWith("release-info.ts")) {
  const version = (JSON.parse(readFileSync("package.json", "utf8")) as { version: string }).version;
  const tag = process.argv[2];
  if (tag) checkTag(tag, version);
  checkPartVersion(version, (JSON.parse(readFileSync("sign-in/package.json", "utf8")) as { version: string }).version);
  console.log(`version=${version}`);
  console.log(`prerelease=${channelOf(version) === "pre-release"}`);
}
