import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import type { ApiResult } from "../../src/core/api.ts";
import type { IdeException, IdeExceptions } from "../../src/core/contract.ts";
import { checkReason, describeRequest, ExceptionRequests, groupOf, requestFor } from "../../src/core/exceptions.ts";

const req = (over: Partial<IdeException> = {}): IdeException => ({
  id: "q1", findingId: "f1", finding: { number: 41, status: "open", url: "https://v.test/f/f1" }, kind: "false_positive", reason: "r", reviewAt: null, state: "pending",
  createdAt: "2026-12-11T10:00:00.000Z", expiresAt: "2027-01-10T10:00:00.000Z", needsSecond: false, approvalsLeft: 1, decisions: [], ...over,
});

describe("the reason", () => {
  it("is trimmed, required and at most 2,000 characters", () => {
    assert.deepEqual(checkReason("  Test data only.  "), { ok: true, reason: "Test data only." });
    assert.equal(checkReason("   ").ok, false);
    assert.deepEqual(checkReason("x".repeat(2000)).ok, true);
    const long = checkReason("x".repeat(2001));
    assert.equal(long.ok, false);
    assert.match((long as { message: string }).message, /at most 2,000 characters; this one has 2,001/);
  });
  it("may not start with the platform's own words, even behind invisible characters", () => {
    for (const bad of ["Auto-created by me", "  auto-created", "Escalated by SYS-001", "\u200BAuto-created"]) assert.equal(checkReason(bad).ok, false, bad);
    assert.equal(checkReason("The rule was auto-created upstream, not here.").ok, true);
  });
});

describe("what a request says", () => {
  it("groups the five states into waiting, decided and withdrawn", () => {
    assert.deepEqual((["pending", "approved", "rejected", "withdrawn", "expired"] as const).map(groupOf), ["waiting", "decided", "decided", "withdrawn", "withdrawn"]);
  });
  it("says what a waiting request is missing and when it ends", () => {
    assert.match(describeRequest(req({ approvalsLeft: 2, kind: "accepted_risk", needsSecond: true })).detail, /Waiting for 2 more approvals from an assessor\. It ends on 2027-01-10/);
    assert.match(describeRequest(req({ approvalsLeft: 1 })).detail, /Waiting for 1 more approval from/);
  });
  it("shows the review date the approvers set, wherever it is set, and nothing when it is not", () => {
    const set = { kind: "accepted_risk", acceptedRiskReviewDate: "2027-06-11" } as const;
    assert.match(describeRequest(req({ ...set, state: "approved" })).detail, /The finding is closed as an accepted risk\. The approvers set its review date to 2027-06-11\.$/);
    assert.match(describeRequest(req({ ...set, approvalsLeft: 1 })).detail, /2027-06-11\.$/, "a waiting request after the first approver");
    for (const none of [undefined, null]) assert.doesNotMatch(describeRequest(req({ kind: "accepted_risk", state: "approved", acceptedRiskReviewDate: none })).detail, /review date/);
    assert.doesNotMatch(describeRequest(req({ state: "approved", acceptedRiskReviewDate: "\u202e2027" })).detail, /\u202e/, "text from the server is cleaned as a label");
  });
  it("carries the assessors' answers, by name and with their note", () => {
    const v = describeRequest(req({ state: "rejected", decisions: [{ outcome: "reject", by: "Dana Assessor", note: "This one is real.", at: "2026-12-12T09:00:00.000Z" }] }));
    assert.equal(v.label, "Rejected");
    assert.deepEqual(v.answers, ["Dana Assessor rejected: This one is real."]);
    const w = describeRequest(req({ state: "approved", kind: "accepted_risk", decisions: [{ outcome: "approve", by: null, note: "", at: "x" }] }));
    assert.deepEqual(w.answers, ["An assessor approved."]);
    assert.match(w.detail, /closed as an accepted risk/);
  });
  it("finds the request that matters for a finding: a waiting one first", () => {
    const list = [req({ id: "a", state: "rejected" }), req({ id: "b", state: "pending" }), req({ id: "c", findingId: "other" })];
    assert.equal(requestFor(list, "f1")?.id, "b");
    assert.equal(requestFor(list, "zzz"), null);
  });
});

describe("asking", () => {
  const rig = (create: () => ApiResult<IdeException>, list: () => ApiResult<IdeExceptions> = () => ({ ok: true, data: { repository: { id: "r", fullName: "acme/web" }, requests: [req()], more: 0 } })) => {
    const sent: Array<{ ref: unknown; body: unknown }> = [];
    let changes = 0;
    const c = new ExceptionRequests({ list: async () => list(), create: async (ref, body) => { sent.push({ ref, body }); return create(); }, onChange: () => { changes++; } });
    return { c, sent, get changes() { return changes; } };
  };

  it("sends the finding, the kind and the trimmed reason with the remote, and keeps the answer", async () => {
    const r = rig(() => ({ ok: true, data: req({ id: "new" }) }));
    const a = await r.c.ask("https://github.com/acme/web.git", { findingId: "f1", kind: "accepted_risk", reason: " Behind the WAF. " });
    assert.equal(a.ok, true);
    assert.deepEqual(r.sent, [{ ref: { remote: "https://github.com/acme/web.git" }, body: { findingId: "f1", kind: "accepted_risk", reason: "Behind the WAF." } }]);
    assert.equal(r.c.requests[0]!.id, "new");
    assert.ok(r.changes > 0);
  });
  it("sends nothing when the reason is not acceptable", async () => {
    const r = rig(() => ({ ok: true, data: req() }));
    const a = await r.c.ask("https://x.test/a/b", { findingId: "f1", kind: "false_positive", reason: "  " });
    assert.equal(a.ok, false);
    assert.equal(r.sent.length, 0);
  });
  it("hands back the server's own sentence when it refuses (a request already waits, the finding is not open)", async () => {
    const r = rig(() => ({ ok: false, failure: { kind: "invalid", code: "request_exists", message: "A request of this kind already waits for this finding." } }));
    const a = await r.c.ask("https://x.test/a/b", { findingId: "f1", kind: "false_positive", reason: "ok" });
    assert.deepEqual(a.ok ? null : a.message, "A request of this kind already waits for this finding.");
    assert.equal(r.c.requests.length, 0);
  });
  it("reads the person's own requests, keeps the last good list when a read fails, and says why", async () => {
    let ok = true;
    const r = rig(() => ({ ok: true, data: req() }), () => (ok ? { ok: true, data: { repository: { id: "r", fullName: "a/b" }, requests: [req(), req({ id: "q2" })], more: 3 } } : { ok: false, failure: { kind: "offline", message: "Valystrum cannot be reached." } }));
    await r.c.refresh("https://x.test/a/b");
    assert.equal(r.c.requests.length, 2);
    assert.equal(r.c.more, 3);
    ok = false;
    await r.c.refresh("https://x.test/a/b");
    assert.equal(r.c.requests.length, 2);
    assert.equal(r.c.problem, "Valystrum cannot be reached.");
  });
  it("forgets everything without a remote", async () => {
    const r = rig(() => ({ ok: true, data: req() }));
    await r.c.refresh("https://x.test/a/b");
    await r.c.refresh(null);
    assert.deepEqual(r.c.requests, []);
  });
});

describe("what the editor can never do", () => {
  it("has no call that decides, approves, rejects or withdraws a request", async () => {
    const { IdeApi } = await import("../../src/core/api.ts");
    const names = Object.getOwnPropertyNames(IdeApi.prototype);
    for (const n of names) assert.doesNotMatch(n, /decide|approve|reject|withdraw|apply/i, n);
    const { ExceptionRequests: E } = await import("../../src/core/exceptions.ts");
    for (const n of Object.getOwnPropertyNames(E.prototype)) assert.doesNotMatch(n, /decide|approve|reject|withdraw|apply/i, n);
  });
});
