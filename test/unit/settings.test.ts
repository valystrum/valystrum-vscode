import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { ownValue, restrictOnly } from "../../src/core/settings.ts";

const mine = { scanOnSave: true, checkPackages: true, excludedFolders: ["node_modules", "private"], minimumSeverity: "low", showOnlyChangedLines: true };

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
    assert.deepEqual(restrictOnly({}, {}), { scanOnSave: true, checkPackages: true, excludedFolders: [], minimumSeverity: "low", showOnlyChangedLines: true });
  });
  it("can switch the changed-lines filter off to show every finding, never on to hide what the developer shows", () => {
    assert.equal(restrictOnly(mine, { showOnlyChangedLines: false }).showOnlyChangedLines, false);
    assert.equal(restrictOnly({ ...mine, showOnlyChangedLines: false }, { showOnlyChangedLines: true }).showOnlyChangedLines, false);
    assert.equal(restrictOnly({ ...mine, showOnlyChangedLines: "no" }, {}).showOnlyChangedLines, true, "a value that is not false keeps the default");
  });
});

describe("the server address and the organisation", () => {
  it("come from the person's own settings only, never from a workspace's", () => {
    const set = { globalValue: "https://mine.test", workspaceValue: "https://elsewhere.test", workspaceFolderValue: "https://elsewhere.test" };
    assert.equal(ownValue(set, "https://app.valystrum.io"), "https://mine.test");
    const workspaceOnly = { workspaceValue: "https://elsewhere.test", workspaceFolderValue: "https://elsewhere.test" };
    assert.equal(ownValue(workspaceOnly, "https://app.valystrum.io"), "https://app.valystrum.io");
    assert.equal(ownValue(undefined, ""), "");
    assert.equal(ownValue({ globalValue: 42 }, "https://app.valystrum.io"), "https://app.valystrum.io", "a value that is not text is not an address");
  });
});
