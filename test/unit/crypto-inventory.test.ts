import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import type { IdeCryptoItem } from "../../src/core/contract.ts";
import { describeCryptoItem, groupCryptoByClass } from "../../src/core/crypto-inventory.ts";

const item = (over: Partial<IdeCryptoItem> = {}): IdeCryptoItem => ({ kind: "algorithm", name: "SHA-256", pqClass: "quantum_resilient", weak: null, review: "unreviewed", expires: null, ...over });

describe("the cryptography inventory", () => {
  it("says a row's kind, why it is weak, a certificate's end and whether anyone reviewed it", () => {
    assert.deepEqual(describeCryptoItem(item()), { name: "SHA-256", detail: "Algorithm, not reviewed", review: "unreviewed" });
    assert.equal(describeCryptoItem(item({ name: "MD5", weak: "MD5 is broken", review: "dismissed" })).detail, "Algorithm, MD5 is broken, dismissed");
    assert.equal(describeCryptoItem(item({ kind: "certificate", expires: "2027-01-02T03:04:05.000Z" })).detail, "Certificate, expires 2027-01-02, not reviewed");
    assert.doesNotMatch(describeCryptoItem(item({ name: "a\u202eb\nc" })).name, /[\u202e\n]/);
  });
  it("groups by post-quantum class, what to replace first, leaving an empty class out", () => {
    const g = groupCryptoByClass([item(), item({ name: "RSA", pqClass: "quantum_vulnerable" }), item({ name: "MD5", pqClass: "broken" }), item({ name: "AES-256" }), item({ name: "CMS", pqClass: "unknown" })]);
    assert.deepEqual(g.map((x) => [x.label, x.items.map((i) => i.name)]), [["Broken or deprecated", ["MD5"]], ["Quantum-vulnerable", ["RSA"]], ["Unknown", ["CMS"]], ["Quantum-resilient for now", ["SHA-256", "AES-256"]]]);
  });
});
