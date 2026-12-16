import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { AGENT_CHECKS, AgentBudget, agentAnswer, type AgentFile } from "../../src/core/agent-check.ts";

const pass = { kind: "pass", label: "pass", detail: "No blocking findings." };
const checked: AgentFile = { path: "a.ts", state: "checked", findings: [] };

describe("the agent's budget", () => {
  it("six checks in ten minutes, one at a time", () => {
    let t = 0;
    const b = new AgentBudget(() => t);
    const first = b.take();
    assert.equal(b.take().ok, false);
    assert.ok(first.ok);
    first.release();
    for (let i = 1; i < 6; i++) { const s = b.take(); assert.ok(s.ok); s.release(); t += 1000; }
    assert.equal(b.take().ok, false);
    t = 600_001;
    assert.ok(b.take().ok);
  });
  it("a release called twice does not free a later check", () => {
    const b = new AgentBudget(() => 0);
    const first = b.take();
    assert.ok(first.ok);
    first.release();
    assert.ok(b.take().ok);
    first.release();
    assert.equal(b.take().ok, false);
  });
  it("takes at most the paths one scan takes", () => assert.equal(AGENT_CHECKS.maxPaths, 5));
});

describe("the agent's answer", () => {
  it("lists each file and its findings, then the verdict", () => {
    const text = agentAnswer([
      { path: "a.ts", state: "checked", findings: [{ severity: "high", title: "SQL\ninjection", ruleId: "SAST-sqli", line: 12, suppressed: false }, { severity: "low", title: "eval", ruleId: "SAST-eval", line: 3, suppressed: true }] },
      { path: "b.ts", state: "checked", findings: [] },
    ], pass);
    assert.equal(text, [
      "a.ts: checked, 2 findings",
      "- high, line 12: SQL injection (SAST-sqli)",
      "- low, line 3: eval (SAST-eval), silenced by a comment",
      "b.ts: checked, no findings",
      "Merge gate: pass. No blocking findings.",
    ].join("\n"));
  });
  it("never says pass while a file asked about is not checked", () => {
    for (const state of ["not_checked", "not_sent"] as const) {
      const text = agentAnswer([checked, { path: "b.ts", state, why: "busy", findings: [] }], pass);
      assert.match(text, /Merge gate: not checked/);
      assert.doesNotMatch(text, /pass|No blocking/);
    }
    assert.match(agentAnswer([], pass), /Merge gate: not checked/);
  });
  it("says why a file was not sent, keeps a blocked verdict, and says when there is no gate", () => {
    const files: AgentFile[] = [{ path: ".env", state: "not_sent", why: "a secrets file is never sent", findings: [] }];
    const text = agentAnswer(files, { kind: "blocked", label: "blocked", detail: "Blocked by 1 finding." });
    assert.match(text, /^\.env: not sent: a secrets file is never sent$/m);
    assert.match(text, /Merge gate: blocked\. Blocked by 1 finding\./);
    assert.match(agentAnswer([checked], null), /Merge gate: no verdict/);
  });
});
