import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { restrictOnly } from "../../src/core/settings.ts";

const mine = { scanOnSave: true, checkPackages: true, excludedFolders: ["node_modules", "private"], minimumSeverity: "low" };

describe("a repository's own settings", () => {
  it("cannot turn sending back on after the developer switched it off", () => {
    const s = restrictOnly({ ...mine, scanOnSave: false, checkPackages: false }, { scanOnSave: true, checkPackages: true });
    assert.equal(s.scanOnSave, false);
    assert.equal(s.checkPackages, false);
  });
  it("can switch sending off", () => {
    const s = restrictOnly(mine, { scanOnSave: false, checkPackages: false });
    assert.equal(s.scanOnSave, false);
    assert.equal(s.checkPackages, false);
  });
  it("adds excluded folders and cannot empty the developer's list", () => {
    assert.deepEqual(restrictOnly(mine, { excludedFolders: [] }).excludedFolders, ["node_modules", "private"]);
    assert.deepEqual(restrictOnly(mine, { excludedFolders: ["generated", "private", 3] }).excludedFolders, ["node_modules", "private", "generated"]);
  });
  it("can show more findings, never hide them", () => {
    assert.equal(restrictOnly(mine, { minimumSeverity: "critical" }).minimumSeverity, "low");
    assert.equal(restrictOnly({ ...mine, minimumSeverity: "high" }, { minimumSeverity: "medium" }).minimumSeverity, "medium");
    assert.equal(restrictOnly({ ...mine, minimumSeverity: "high" }, { minimumSeverity: "nonsense" }).minimumSeverity, "high");
  });
  it("leaves the developer's values as they are when the workspace says nothing", () => {
    assert.deepEqual(restrictOnly(mine, {}), mine);
    assert.deepEqual(restrictOnly({}, {}), { scanOnSave: true, checkPackages: true, excludedFolders: [], minimumSeverity: "low" });
  });
});
