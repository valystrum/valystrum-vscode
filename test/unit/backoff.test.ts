import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { backoffDelay, MAX_SERVER_WAIT_SEC, serverWait } from "../../src/core/backoff.ts";

describe("backoff", () => {
  it("starts at 2 s and doubles to a 60 s ceiling (no jitter)", () => {
    const seq = [0, 1, 2, 3, 4, 5, 6, 10].map((a) => backoffDelay(a, 0, () => 0));
    assert.deepEqual(seq, [2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000]);
  });
  it("adds up to half again at random, and never passes 60 s", () => {
    assert.equal(backoffDelay(0, 0, () => 1), 3000);
    assert.equal(backoffDelay(2, 0, () => 0.5), 10000);
    for (let a = 0; a < 12; a++) assert.ok(backoffDelay(a, 0, () => 1) <= 60_000);
  });
  it("different draws give different waits, so editors refused together do not return together", () => {
    const waits = new Set(Array.from({ length: 50 }, () => backoffDelay(3)));
    assert.ok(waits.size > 10);
  });
  it("never waits less than the server asked", () => {
    assert.equal(backoffDelay(0, 40, () => 0), 40_000);
    assert.equal(backoffDelay(5, 10, () => 0), 60_000);
    assert.equal(backoffDelay(0, 90, () => 0), 90_000);
  });
  it("takes a server's wait up to 15 minutes, so a huge one cannot become a timer that fires at once", () => {
    assert.equal(serverWait(40), 40);
    assert.equal(serverWait(1e12), MAX_SERVER_WAIT_SEC);
    assert.equal(serverWait(Infinity), MAX_SERVER_WAIT_SEC);
    assert.equal(serverWait(-5), 0);
    assert.equal(backoffDelay(0, serverWait(1e12), () => 0), 900_000);
  });
  it("copes with a negative or huge attempt", () => {
    assert.equal(backoffDelay(-3, 0, () => 0), 2000);
    assert.equal(backoffDelay(10_000, 0, () => 0), 60_000);
  });
});
