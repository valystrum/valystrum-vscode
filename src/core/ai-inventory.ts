/**
 * The repository's AI inventory as the editor shows it (ADR-0221, read through `GET /api/ide/ai-inventory`): what AI the
 * repository uses, with who provides it and whether anyone reviewed it. Read only: the door has no route to approve or
 * dismiss a row, and nothing here sends anything but the repository's git remote.
 */
import type { ApiResult } from "./api.ts";
import type { IdeAiItem, RepoRef } from "./contract.ts";
import { plainLabel } from "./model.ts";

export const AI_INVENTORY_NOTE = "The AI this repository uses (libraries, providers, models, model files, datasets and endpoints), from its AI inventory in Valystrum. Read only: an owner or assessor reviews a row in Valystrum.";

const KIND_LABEL: Record<IdeAiItem["kind"], string> = {
  sdk: "AI library", provider: "AI provider", model: "Model", model_file: "Model file", dataset: "Dataset", endpoint: "AI endpoint",
};
const REVIEW_LABEL: Record<IdeAiItem["review"], string> = { unreviewed: "not reviewed", approved: "approved", dismissed: "dismissed" };

export interface AiItemView {
  name: string;
  /** "Model, Mistral AI, not reviewed": kind, provider and format where there are any, then the review state. */
  detail: string;
  review: IdeAiItem["review"];
}

/** One row as a label and a line. Every text is the server's, so it is cleaned as a label and never read as markup. */
export function describeAiItem(i: IdeAiItem): AiItemView {
  const parts = [KIND_LABEL[i.kind], i.provider ? plainLabel(i.provider, 60) : null, i.kind === "model_file" && i.format ? plainLabel(i.format, 30) : null, REVIEW_LABEL[i.review]];
  return { name: plainLabel(i.name, 80), detail: parts.filter((p): p is string => !!p).join(", "), review: i.review };
}

/** The rows under who provides them, by name, the rows with no provider last; inside a group the server's order stays. */
export function groupAiByProvider(items: IdeAiItem[]): Array<{ label: string; items: IdeAiItem[] }> {
  const by = new Map<string, IdeAiItem[]>();
  for (const i of items) {
    const label = i.provider ? plainLabel(i.provider, 60) : "";
    by.set(label, [...(by.get(label) ?? []), i]);
  }
  return [...by]
    .sort(([a], [b]) => (a && b ? a.localeCompare(b) : a ? -1 : 1))
    .map(([label, rows]) => ({ label: label || "No provider named", items: rows }));
}

export interface InventoryDeps<T> {
  read(ref: RepoRef, signal?: AbortSignal): Promise<ApiResult<{ items: T[]; truncated: boolean }>>;
  onChange(): void;
}

/** One folder's inventory, AI or cryptography: the last good answer, and why a later read failed. */
export class Inventory<T> {
  items: T[] = [];
  /** The door answers at most 200 rows: more are in Valystrum. */
  truncated = false;
  /** True once an answer was read, so an empty list is "none found" only after it was asked. */
  loaded = false;
  problem: string | null = null;
  private inflight: AbortController | null = null;
  private readonly d: InventoryDeps<T>;
  constructor(d: InventoryDeps<T>) { this.d = d; }

  async refresh(remote: string | null): Promise<void> {
    this.inflight?.abort();
    if (!remote) { this.reset(); return; }
    const ac = new AbortController();
    this.inflight = ac;
    const r = await this.d.read({ remote }, ac.signal);
    if (ac.signal.aborted) return;
    this.inflight = null;
    if (r.ok && "data" in r) { this.items = r.data.items; this.truncated = r.data.truncated; this.loaded = true; this.problem = null; }
    else if (!r.ok && r.failure.kind !== "cancelled") this.problem = r.failure.message;
    this.d.onChange();
  }

  reset(): void {
    this.inflight?.abort();
    this.items = []; this.truncated = false; this.loaded = false; this.problem = null;
    this.d.onChange();
  }

  dispose(): void { this.inflight?.abort(); }
}

/** The AI inventory's rows of one folder. */
export class AiInventory extends Inventory<IdeAiItem> {}
