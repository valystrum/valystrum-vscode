/**
 * The repository's cryptography inventory as the editor shows it (the platform's ADR-0226, read through
 * `GET /api/ide/crypto-inventory`): the algorithms, certificates, keys and protocols the last CI scan found, under their
 * post-quantum class. Read only: the door has no route to review a row.
 */
import { Inventory } from "./ai-inventory.ts";
import type { IdeCryptoItem } from "./contract.ts";
import { plainLabel } from "./model.ts";

export const CRYPTO_NOTE = "The cryptography this repository uses (algorithms, certificates, keys and TLS versions), from its inventory in Valystrum. The post-quantum class is an indicator, not an audit verdict. Read only: a row is reviewed in Valystrum.";

const KIND_LABEL: Record<IdeCryptoItem["kind"], string> = { algorithm: "Algorithm", certificate: "Certificate", key_material: "Key", protocol: "Protocol" };
const REVIEW_LABEL: Record<IdeCryptoItem["review"], string> = { unreviewed: "not reviewed", approved: "approved", dismissed: "dismissed" };
/** In the order shown: what to replace first. */
const CLASSES: Array<[IdeCryptoItem["pqClass"], string]> = [
  ["broken", "Broken or deprecated"], ["quantum_vulnerable", "Quantum-vulnerable"], ["unknown", "Unknown"], ["quantum_resilient", "Quantum-resilient for now"],
];

export interface CryptoItemView { name: string; detail: string; review: IdeCryptoItem["review"] }

/** One row as a label and a line. Every text is the server's, so it is cleaned as a label and never read as markup. */
export function describeCryptoItem(i: IdeCryptoItem): CryptoItemView {
  const parts = [KIND_LABEL[i.kind], i.weak ? plainLabel(i.weak, 80) : null, i.expires ? `expires ${plainLabel(i.expires.slice(0, 10), 10)}` : null, REVIEW_LABEL[i.review]];
  return { name: plainLabel(i.name, 80), detail: parts.filter((p): p is string => !!p).join(", "), review: i.review };
}

/** The rows under their class, a class with no row left out; inside a group the server's order stays. */
export function groupCryptoByClass(items: IdeCryptoItem[]): Array<{ label: string; items: IdeCryptoItem[] }> {
  return CLASSES.map(([cls, label]) => ({ label, items: items.filter((i) => i.pqClass === cls) })).filter((g) => g.items.length);
}

/** The cryptography rows of one folder. */
export class CryptoInventory extends Inventory<IdeCryptoItem> {}
