import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { channelOf, checkPartVersion, checkTag } from "../../scripts/release-info.ts";

describe("release channel", () => {
  it("an odd minor is a pre-release, an even one a release", () => {
    assert.equal(channelOf("0.1.0"), "pre-release");
    assert.equal(channelOf("0.2.3"), "release");
    assert.equal(channelOf("1.3.0"), "pre-release");
    assert.equal(channelOf("1.4.0"), "release");
  });
  it("refuses anything that is not a plain version", () => {
    assert.throws(() => channelOf("0.1.0-beta.1"));
    assert.throws(() => channelOf("latest"));
  });
  it("a tag must name the version of the package", () => {
    assert.doesNotThrow(() => checkTag("v0.1.0", "0.1.0"));
    assert.throws(() => checkTag("v0.1.1", "0.1.0"));
    assert.throws(() => checkTag("0.1.0", "0.1.0"));
  });
  it("the sign-in part must carry the same version", () => {
    assert.doesNotThrow(() => checkPartVersion("0.1.2", "0.1.2"));
    assert.throws(() => checkPartVersion("0.1.2", "0.1.1"));
  });
  it("the changelog's newest entry is the version of the package, the lock file and the sign-in part", () => {
    const version = (JSON.parse(readFileSync("package.json", "utf8")) as { version: string }).version;
    const lock = JSON.parse(readFileSync("package-lock.json", "utf8")) as { version: string; packages: Record<string, { version?: string }> };
    assert.deepEqual([lock.version, lock.packages[""]?.version], [version, version]);
    checkPartVersion(version, (JSON.parse(readFileSync("sign-in/package.json", "utf8")) as { version: string }).version);
    // The newest entry has no date until the release stamps it.
    assert.equal(/^## (\d+\.\d+\.\d+)(?: \(|$)/m.exec(readFileSync("CHANGELOG.md", "utf8"))?.[1], version);
  });
});
