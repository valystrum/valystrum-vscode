import * as vscode from "vscode";
import { since, SEVERITIES, type Finding, type Severity } from "../core/model.ts";
import type { Controller, FolderState } from "./controller.ts";
import { HELP_CONNECT_CI } from "./controller.ts";
import { fromRelative } from "./git.ts";

type Node =
  | { t: "folder"; f: FolderState }
  | { t: "info"; label: string; description?: string; icon?: string; command?: vscode.Command; tooltip?: string }
  | { t: "group"; f: FolderState; severity: Severity; items: Finding[] }
  | { t: "finding"; f: FolderState; finding: Finding }
  | { t: "quiet"; f: FolderState; items: Finding[] }
  | { t: "packages"; f: FolderState; items: NonNullable<FolderState["repo"]["data"]>["packages"] };

/** The side panel: the repository's findings by severity. */
export class FindingsTree implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changeEmitter.event;
  private readonly view: vscode.TreeView<Node>;
  private readonly sub: vscode.Disposable;
  private readonly c: Controller;

  constructor(c: Controller) {
    this.c = c;
    this.view = vscode.window.createTreeView("valystrum.findings", { treeDataProvider: this });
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
        i.command = n.command;
        i.tooltip = n.tooltip;
        return i;
      }
      case "group": {
        const i = new vscode.TreeItem(`${cap(n.severity)} (${n.items.length})`, n.severity === "critical" || n.severity === "high" ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
        i.iconPath = new vscode.ThemeIcon(n.severity === "critical" || n.severity === "high" ? "error" : n.severity === "medium" ? "warning" : "info");
        return i;
      }
      case "quiet": { const i = new vscode.TreeItem(`Accepted or false positive (${n.items.length})`, vscode.TreeItemCollapsibleState.Collapsed); i.iconPath = new vscode.ThemeIcon("check"); return i; }
      case "packages": { const i = new vscode.TreeItem(`Vulnerable packages (${n.items.length})`, vscode.TreeItemCollapsibleState.Collapsed); i.iconPath = new vscode.ThemeIcon("package"); return i; }
      case "finding": {
        const f = n.finding;
        const i = new vscode.TreeItem(f.title || f.ruleId);
        i.description = `${f.file}:${f.line}`;
        i.tooltip = `${f.title}\n${f.file}:${f.line}`;
        i.iconPath = new vscode.ThemeIcon(f.kind === "secret" ? "key" : "shield");
        const root = n.f.git?.root ?? n.f.folder.uri;
        i.command = { command: "vscode.open", title: "Open", arguments: [fromRelative(root, f.file), { selection: new vscode.Range(Math.max(0, f.line - 1), 0, Math.max(0, f.line - 1), 0) }] };
        i.contextValue = "finding";
        return i;
      }
    }
  }

  getChildren(n?: Node): Node[] {
    const c = this.c;
    if (!c.signedIn) return [];
    if (!n) {
      const folders = [...c.folders.values()];
      if (folders.length === 0) return [{ t: "info", label: "Open a folder with a git repository", icon: "folder" }];
      return folders.length === 1 ? this.forFolder(folders[0]!) : folders.map((f) => ({ t: "folder", f }) as Node);
    }
    if (n.t === "folder") return this.forFolder(n.f);
    if (n.t === "group") return n.items.map((finding) => ({ t: "finding", f: n.f, finding }) as Node);
    if (n.t === "quiet") return n.items.map((finding) => ({ t: "finding", f: n.f, finding }) as Node);
    if (n.t === "packages") return n.items.map((p) => ({ t: "info", label: `${p.name} ${p.version}`, description: p.advisories.map((a) => a.cve).join(", "), icon: "package" }) as Node);
    return [];
  }

  private forFolder(f: FolderState): Node[] {
    const c = this.c;
    const st = f.repo.state;
    const out: Node[] = [];
    if (st.kind === "no_remote") return [{ t: "info", label: "No git remote found", description: "Add a remote that points to your repository", icon: "info" }];
    if (st.kind === "unknown_repository") {
      return [
        { t: "info", label: "Valystrum does not know this repository", description: "Connect it to your CI first", icon: "warning", tooltip: "Valystrum holds no repository of this name for your organisation. A repository appears after its first pipeline scan.", command: { command: "valystrum.openHelp", title: "Open the help article" } },
        { t: "info", label: "How to connect your CI", icon: "link-external", command: { command: "vscode.open", title: "Open", arguments: [vscode.Uri.parse(HELP_CONNECT_CI)] } },
      ];
    }
    if (st.kind === "loading") return [{ t: "info", label: "Reading your findings", icon: "sync" }];
    if (st.kind === "offline") out.push({ t: "info", label: "Offline", description: st.since ? `showing findings read ${since(st.since)}` : "no findings read yet", icon: "cloud-offline", tooltip: st.message });
    if (st.kind === "blocked") out.push({ t: "info", label: "Not available", description: st.failure.message, icon: "warning", tooltip: st.failure.message });
    const d = f.repo.data;
    if (d?.scan) {
      out.push({ t: "info", label: d.otherBranch ? `Default branch ${d.scan.branch}, commit ${d.scan.commitSha.slice(0, 7)}` : `${d.scan.branch}, commit ${d.scan.commitSha.slice(0, 7)}`, description: d.otherBranch ? "this branch has no CI scan yet" : "last CI scan", icon: "git-commit" });
    }
    if (f.scanState.kind === "delayed") out.push({ t: "info", label: "Scan delayed", description: "Valystrum is busy; the editor will try again", icon: "watch" });
    const all = f.repo.all(c.settings.minimumSeverity, true);
    const loud = all.filter((x) => !(x.suppressed || (x.register && ["false_positive", "accepted_risk", "resolved"].includes(x.register.status))));
    const quiet = all.filter((x) => !loud.includes(x));
    for (const s of SEVERITIES) {
      const items = loud.filter((x) => x.severity === s);
      if (items.length) out.push({ t: "group", f, severity: s, items });
    }
    if (loud.length === 0 && st.kind === "ready") out.push({ t: "info", label: "No open findings", description: "in the last CI scan", icon: "pass" });
    if (quiet.length) out.push({ t: "quiet", f, items: quiet });
    if (d?.packages.some((p) => p.advisories.length)) out.push({ t: "packages", f, items: d.packages.filter((p) => p.advisories.length) });
    return out;
  }
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
