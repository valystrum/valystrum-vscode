import * as vscode from "vscode";
import { AI_INVENTORY_NOTE, describeAiItem, groupAiByProvider } from "../core/ai-inventory.ts";
import { CRYPTO_NOTE, describeCryptoItem, groupCryptoByClass } from "../core/crypto-inventory.ts";
import { bomOf, describeBomPackage, PACKAGES_NOTE, type BomPackage } from "../core/bom.ts";
import { plainLabel } from "../core/model.ts";
import type { Controller, FolderState } from "./controller.ts";

type Node =
  | { t: "folder"; f: FolderState }
  | { t: "info"; label: string; description?: string; icon?: string; tooltip?: string }
  | { t: "group"; label: string; icon: string; count?: number; open: boolean; children: Node[] }
  | { t: "package"; p: BomPackage }
  | { t: "ai"; name: string; detail: string; review: "unreviewed" | "approved" | "dismissed" };

type Row = { name: string; detail: string; review: "unreviewed" | "approved" | "dismissed" };
const rowGroup = (label: string, icon: string, rows: Row[]): Node => ({ t: "group", label, icon, count: rows.length, open: false, children: rows.map((r) => ({ t: "ai", ...r }) as Node) });

/** One inventory as a group: its row groups, "and more" past what the door answers, or why there are none. */
function inventoryNode(label: string, icon: string, inv: { items: unknown[]; loaded: boolean; truncated: boolean; problem: string | null }, rows: Node[], none: string, note: string): Node {
  const children: Node[] = [
    ...(inv.problem && !inv.loaded ? [{ t: "info", label: "Could not be read", description: inv.problem, icon: "warning", tooltip: inv.problem } as Node] : []),
    ...(inv.loaded && rows.length === 0 ? [{ t: "info", label: none, icon: "pass", tooltip: note } as Node] : []),
    ...rows,
    ...(inv.truncated ? [{ t: "info", label: "and more in Valystrum", description: `first ${inv.items.length} shown`, icon: "ellipsis" } as Node] : []),
    { t: "info", label: "About this list", description: "read only", icon: "info", tooltip: note } as Node,
  ];
  return { t: "group", label, icon, count: inv.loaded && !inv.truncated ? inv.items.length : undefined, open: true, children };
}

/**
 * The bill of materials view: what the last CI scan of the repository says about its packages and what its AI inventory
 * lists (where the session's features name "ai-inventory"). Read only: no node has a command, and nothing in this view approves, dismisses or changes
 * a row in Valystrum. Text from the server is plain labels and tooltips, never markup.
 */
export class BomTree implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changeEmitter.event;
  private readonly view: vscode.TreeView<Node>;
  private readonly sub: vscode.Disposable;
  private readonly c: Controller;

  constructor(c: Controller) {
    this.c = c;
    this.view = vscode.window.createTreeView("valystrum.bom", { treeDataProvider: this });
    this.sub = c.onDidChange.event(() => this.changeEmitter.fire());
  }

  dispose(): void { this.sub.dispose(); this.view.dispose(); this.changeEmitter.dispose(); }

  getTreeItem(n: Node): vscode.TreeItem {
    switch (n.t) {
      case "folder": return new vscode.TreeItem(n.f.folder.name, vscode.TreeItemCollapsibleState.Expanded);
      case "info": {
        const i = new vscode.TreeItem(n.label);
        i.description = n.description;
        i.iconPath = n.icon ? new vscode.ThemeIcon(n.icon) : undefined;
        i.tooltip = n.tooltip ?? n.label;
        return i;
      }
      case "group": {
        const i = new vscode.TreeItem(n.count === undefined ? n.label : `${n.label} (${n.count})`, n.open ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
        i.iconPath = new vscode.ThemeIcon(n.icon);
        return i;
      }
      case "ai": {
        const i = new vscode.TreeItem(n.name);
        i.description = n.detail;
        i.iconPath = new vscode.ThemeIcon(n.review === "approved" ? "pass" : n.review === "dismissed" ? "circle-slash" : "question");
        i.tooltip = `${n.name}\n${n.detail}`;
        return i;
      }
      case "package": {
        const i = new vscode.TreeItem(`${plainLabel(n.p.name, 80)} ${plainLabel(n.p.version, 40)}`);
        i.description = describeBomPackage(n.p);
        i.iconPath = new vscode.ThemeIcon("package");
        i.tooltip = [`${n.p.name} ${n.p.version} (${n.p.ecosystem})`, describeBomPackage(n.p), ...n.p.advisories.map((a) => `${a.cve}: ${a.severity}${a.kev ? ", known exploited" : ""}${a.fixedVersion ? `, fixed in ${a.fixedVersion}` : ""}`)].join("\n");
        return i;
      }
    }
  }

  getChildren(n?: Node): Node[] {
    if (n) return n.t === "folder" ? this.forFolder(n.f) : n.t === "group" ? n.children : [];
    if (!this.c.signedIn || !this.c.offers("bom")) return [];
    const folders = [...this.c.folders.values()];
    if (folders.length === 0) return [{ t: "info", label: "Open a folder with a git repository", icon: "folder" }];
    return folders.length === 1 ? this.forFolder(folders[0]!) : folders.map((f) => ({ t: "folder", f }) as Node);
  }

  private forFolder(f: FolderState): Node[] {
    const d = f.repo.data;
    if (!d) {
      const st = f.repo.state;
      return [{ t: "info", label: st.kind === "unknown_repository" ? "Valystrum does not know this repository" : st.kind === "loading" ? "Reading from Valystrum" : "Nothing read for this folder yet", icon: "info" }];
    }
    const bom = bomOf(d);
    const out: Node[] = [{ t: "info", label: bom.repository, description: d.scan ? `last CI scan, commit ${d.scan.commitSha.slice(0, 7)}` : "no CI scan yet", icon: "repo" }];
    const packages: Node[] = bom.ecosystems.map((e) => ({ t: "group", label: e.ecosystem, icon: "folder", count: e.packages.length, open: true, children: e.packages.map((p) => ({ t: "package", p }) as Node) }) as Node);
    out.push({
      t: "group", label: "Packages with known problems", icon: "package", count: bom.total, open: true,
      children: [
        ...(bom.total === 0 ? [{ t: "info", label: "None in the last CI scan", icon: "pass", tooltip: PACKAGES_NOTE } as Node] : []),
        ...(bom.exploited ? [{ t: "info", label: `${bom.exploited} known exploited`, icon: "flame" } as Node] : []),
        ...(bom.licenceConcerns ? [{ t: "info", label: `${bom.licenceConcerns} with a licence the policy rates medium or worse`, icon: "law" } as Node] : []),
        ...packages,
        ...(bom.more ? [{ t: "info", label: `${bom.more} more are in Valystrum`, icon: "ellipsis" } as Node] : []),
        { t: "info", label: "About this list", description: "read only", icon: "info", tooltip: PACKAGES_NOTE } as Node,
      ],
    });
    if (this.c.offers("aiInventory")) out.push(this.inventoryOf(f));
    if (this.c.offers("cryptoInventory")) out.push(this.cryptoOf(f));
    return out;
  }

  /** The AI inventory group: the rows under their provider, each in the platform's order (kind, then name). */
  private inventoryOf(f: FolderState): Node {
    const rows = groupAiByProvider(f.inventory.items).map((g) => rowGroup(g.label, "organization", g.items.map(describeAiItem)));
    return inventoryNode("AI inventory", "sparkle", f.inventory, rows, "None in the AI inventory of this repository", AI_INVENTORY_NOTE);
  }

  /** The cryptography group: the rows under their post-quantum class, what to replace first at the top. */
  private cryptoOf(f: FolderState): Node {
    const rows = groupCryptoByClass(f.crypto.items).map((g) => rowGroup(g.label, "shield", g.items.map(describeCryptoItem)));
    return inventoryNode("Cryptography", "lock", f.crypto, rows, "None in the cryptography inventory of this repository", CRYPTO_NOTE);
  }
}
