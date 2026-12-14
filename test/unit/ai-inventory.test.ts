import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import type { ApiResult } from "../../src/core/api.ts";
import { AI_INVENTORY_NOTE, AiInventory, describeAiItem, groupAiByProvider } from "../../src/core/ai-inventory.ts";
import type { IdeAiInventory, IdeAiItem } from "../../src/core/contract.ts";

const item = (over: Partial<IdeAiItem> = {}): IdeAiItem => ({ kind: "model", name: "gpt-4o", provider: "OpenAI", review: "unreviewed", format: null, ...over });
const answer = (items: IdeAiItem[], truncated = false): ApiResult<IdeAiInventory> => ({ ok: true, data: { repository: { id: "r1", fullName: "acme/web" }, items, truncated } });

describe("one row of the AI inventory", () => {
  it("says its kind, who provides it and whether anyone reviewed it", () => {
    assert.deepEqual(describeAiItem(item()), { name: "gpt-4o", detail: "Model, OpenAI, not reviewed", review: "unreviewed" });
    assert.equal(describeAiItem(item({ kind: "sdk", name: "openai", review: "approved" })).detail, "AI library, OpenAI, approved");
    assert.equal(describeAiItem(item({ kind: "dataset", provider: null, review: "dismissed" })).detail, "Dataset, dismissed");
  });
  it("names a model file's format and leaves a format on any other kind out", () => {
    assert.equal(describeAiItem(item({ kind: "model_file", name: "w.pkl", provider: null, format: "pickle" })).detail, "Model file, pickle, not reviewed");
    assert.equal(describeAiItem(item({ format: "pickle" })).detail, "Model, OpenAI, not reviewed");
  });
  it("shows the server's text as a plain label: no control or direction characters, cut when long", () => {
    const v = describeAiItem(item({ name: "a\u202eb\nc" + "x".repeat(200), provider: "<b>p</b>" }));
    assert.doesNotMatch(v.name, /[\u202e\n]/);
    assert.ok(v.name.length <= 80);
    assert.ok(v.detail.includes("<b>p</b>"), "markup stays as typed text (a tree label is never rendered as markup)");
  });
  it("is read only and says so", () => assert.match(AI_INVENTORY_NOTE, /Read only/));
});

describe("the rows by provider", () => {
  it("groups them by name, keeps the order inside a group and puts no provider last", () => {
    const g = groupAiByProvider([item({ name: "d", provider: null }), item({ name: "b" }), item({ name: "c", provider: "Anthropic" }), item({ name: "a" })]);
    assert.deepEqual(g.map((x) => [x.label, x.items.map((i) => i.name)]), [["Anthropic", ["c"]], ["OpenAI", ["b", "a"]], ["No provider named", ["d"]]]);
  });
});

describe("a folder's inventory", () => {
  it("keeps the rows and whether the door left some out, and is loaded once answered", async () => {
    let changes = 0;
    const inv = new AiInventory({ read: async () => answer([item(), item({ name: "b" })], true), onChange: () => { changes++; } });
    assert.equal(inv.loaded, false);
    await inv.refresh("https://github.com/acme/web.git");
    assert.deepEqual([inv.items.length, inv.truncated, inv.loaded, inv.problem, changes], [2, true, true, null, 1]);
  });
  it("sends the remote and nothing else", async () => {
    const seen: unknown[] = [];
    const inv = new AiInventory({ read: async (ref) => { seen.push(ref); return answer([]); }, onChange: () => {} });
    await inv.refresh("https://github.com/acme/web.git");
    assert.deepEqual(seen, [{ remote: "https://github.com/acme/web.git" }]);
  });
  it("keeps the last good list when a later read fails, and says why", async () => {
    let next: ApiResult<IdeAiInventory> = answer([item()]);
    const inv = new AiInventory({ read: async () => next, onChange: () => {} });
    await inv.refresh("r");
    next = { ok: false, failure: { kind: "offline", message: "Valystrum cannot be reached." } };
    await inv.refresh("r");
    assert.deepEqual([inv.items.length, inv.problem], [1, "Valystrum cannot be reached."]);
  });
  it("drops everything on reset, and when there is no remote to ask for", async () => {
    const inv = new AiInventory({ read: async () => answer([item()]), onChange: () => {} });
    await inv.refresh("r");
    await inv.refresh(null);
    assert.deepEqual([inv.items.length, inv.loaded, inv.truncated], [0, false, false]);
  });
  it("ignores an answer that a newer read replaced", async () => {
    const gates: Array<(r: ApiResult<IdeAiInventory>) => void> = [];
    const inv = new AiInventory({
      read: (_ref, signal) => new Promise((resolve) => { gates.push(resolve); signal?.addEventListener("abort", () => resolve({ ok: false, failure: { kind: "cancelled", message: "" } })); }),
      onChange: () => {},
    });
    const first = inv.refresh("r");
    const second = inv.refresh("r");
    gates[1]!(answer([item({ name: "new" })]));
    await Promise.all([first, second]);
    assert.deepEqual(inv.items.map((i) => i.name), ["new"]);
  });
});
