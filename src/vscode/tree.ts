import * as vscode from "vscode";
import { describeRequest, KIND_LABEL } from "../core/exceptions.ts";
import type { IdeException } from "../core/contract.ts";
import { isQuiet, since, SEVERITIES, type Finding, type Severity } from "../core/model.ts";
import { credentialsSentence } from "../core/repo.ts";
import type { Controller, FolderState } from "./controller.ts";
import { HELP_CONNECT_CI } from "./controller.ts";

type Node =
  | { t: "folder"; f: FolderState }
  | { t: "info"; label: string; description?: string; icon?: string; command?: vscode.Command; tooltip?: string }
  | { t: "group"; f: FolderState; severity: Severity; items: Finding[] }
  | { t: "finding"; f: FolderState; finding: Finding }
  | { t: "quiet"; f: FolderState; items: Finding[] }
  | { t: "packages"; f: FolderState; items: NonNullable<FolderState["repo"]["data"]>["packages"] }
  | { t: "requests"; f: FolderState; items: IdeException[] }
  | { t: "request"; f: FolderState; r: IdeException };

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
      case "requests": {
        const waiting = n.items.filter((r) => r.state === "pending").length;
        const i = new vscode.TreeItem(`Requests to close (${n.items.length})`, waiting ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
        i.description = waiting ? `${waiting} waiting` : undefined;
        i.iconPath = new vscode.ThemeIcon("comment-discussion");
        i.tooltip = "Your own requests to close a finding as a false positive or an accepted risk. An assessor decides in Valystrum; the editor only asks.";
        return i;
      }
      case "request": {
        const v = describeRequest(n.r);
        const i = new vscode.TreeItem(`${n.r.finding?.number ? `Finding ${n.r.finding.number}` : "Finding"}: ${KIND_LABEL[n.r.kind]}`);
        i.description = v.label;
        i.iconPath = new vscode.ThemeIcon(v.group === "waiting" ? "watch" : n.r.state === "approved" ? "pass" : n.r.state === "rejected" ? "error" : "circle-slash");
        // Plain text: the reason and the answers are people's words, shown as they are.
        i.tooltip = [`${v.label}. ${v.detail}`, `Your reason: ${n.r.reason}`, ...v.answers.map((a) => `Answer: ${a}`)].join("\n\n");
        if (n.r.finding?.url) i.command = { command: "valystrum.openFinding", title: "Open in Valystrum", arguments: [{ url: n.r.finding.url }] };
        return i;
      }
      case "packages": { const i = new vscode.TreeItem(`Vulnerable packages (${n.items.length})`, vscode.TreeItemCollapsibleState.Collapsed); i.iconPath = new vscode.ThemeIcon("package"); return i; }
      case "finding": {
        const f = n.finding;
        const i = new vscode.TreeItem(f.title || f.ruleId);
        i.description = `${f.file}:${f.line}`;
        i.tooltip = `${f.title}\n${f.file}:${f.line}`;
        i.iconPath = new vscode.ThemeIcon(f.kind === "secret" ? "key" : "shield");
        // Opens the finding's line, with how to fix it beside it.
        i.command = { command: "valystrum.howToFix", title: "Open", arguments: [n] };
        // A finding in the register can be asked about and explained; a preview-only one cannot yet (core/explain.ts: registerIdOf).
        i.contextValue = f.register ? (isQuiet(f) ? "finding.register.quiet" : "finding.register") : "finding";
        return i;
      }
    }
  }

  getChildren(n?: Node): Node[] {
    const c = this.c;
    if (!c.signedIn) return [];
    if (!n) {
      const folders = [...c.folders.values()];
      const who: Node[] = c.organisation ? [{ t: "info", label: `Signed in to ${c.organisation.name}`, icon: "account", tooltip: "The organisation this editor is connected to. A person who belongs to several organisations signs in to one at a time: Valystrum: Choose organisation." }] : [];
      if (folders.length === 0) return [...who, { t: "info", label: "Open a folder with a git repository", icon: "folder" }];
      return [...who, ...(folders.length === 1 ? this.forFolder(folders[0]!) : folders.map((f) => ({ t: "folder", f }) as Node))];
    }
    if (n.t === "folder") return this.forFolder(n.f);
    if (n.t === "group") return n.items.map((finding) => ({ t: "finding", f: n.f, finding }) as Node);
    if (n.t === "quiet") return n.items.map((finding) => ({ t: "finding", f: n.f, finding }) as Node);
    if (n.t === "requests") return n.items.map((r) => ({ t: "request", f: n.f, r }) as Node);
    if (n.t === "packages") return n.items.map((p) => ({ t: "info", label: `${p.name} ${p.version}`, description: p.advisories.map((a) => a.cve).join(", "), icon: "package", command: { command: "valystrum.openPackage", title: "Open", arguments: [n.f, p] } }) as Node);
    return [];
  }

  private forFolder(f: FolderState): Node[] {
    const c = this.c;
    const st = f.repo.state;
    const out: Node[] = [];
    if (st.kind === "no_remote") return [{ t: "info", label: "No git remote found", description: "Add a remote that points to your repository", icon: "info" }];
    if (st.kind === "remote_credentials") {
      const sentence = credentialsSentence(f.git?.remoteName ?? null);
      return [{ t: "info", label: "The git remote has credentials in its address", description: "Nothing was sent", icon: "warning", tooltip: sentence }];
    }
    if (st.kind === "unknown_repository") {
      return [
        { t: "info", label: "Valystrum does not know this repository", description: "Connect it to your CI first", icon: "warning", tooltip: "Valystrum holds no repository of this name for your organisation. A repository appears after its first pipeline scan.", command: { command: "valystrum.openHelp", title: "Open the help article" } },
        { t: "info", label: "How to connect your CI", icon: "link-external", command: { command: "vscode.open", title: "Open", arguments: [vscode.Uri.parse(HELP_CONNECT_CI)] } },
      ];
    }
    if (st.kind === "loading") return [{ t: "info", label: "Reading your findings", icon: "sync" }];
    if (st.kind === "offline") out.push({ t: "info", label: "Offline", description: st.since ? `showing findings read ${since(st.since)}` : "no findings read yet", icon: "cloud-offline", tooltip: st.message });
    if (st.kind === "blocked") out.push({ t: "info", label: "Not available", description: st.failure.message, icon: "warning", tooltip: st.failure.message });
    if (f.gitUnknown) {
      // A subfolder of a repository is open: the editor's git opens the parent repository when asked.
      const subfolder = f.git !== null && f.git.root.path !== f.folder.uri.path;
      out.push({
        t: "info", label: "Saved files are not sent", description: "git has not opened this repository", icon: "warning",
        tooltip: `Valystrum sends a saved file only when git says it does not ignore it, and the editor's git has not opened this repository (a subfolder of it is open, or git is missing or switched off). ${subfolder ? "Click to open the repository." : "Open the repository in Source Control."}`,
        command: subfolder ? { command: "git.openRepositoriesInParentFolders", title: "Open the repository" } : undefined,
      });
    }
    const d = f.repo.data;
    if (d?.scan) {
      out.push({ t: "info", label: d.otherBranch ? `Default branch ${d.scan.branch}, commit ${d.scan.commitSha.slice(0, 7)}` : `${d.scan.branch}, commit ${d.scan.commitSha.slice(0, 7)}`, description: d.otherBranch ? "this branch has no CI scan yet" : "last CI scan", icon: "git-commit" });
    }
    if (f.repo.leftOut) {
      const n = f.repo.leftOut;
      out.push({ t: "info", label: `${n} ${n === 1 ? "finding" : "findings"} left out`, description: "their path is not inside the repository", icon: "warning", tooltip: "Valystrum named a file outside this repository. Such a finding is not shown or opened." });
    }
    if (f.scanState.kind === "delayed") out.push({ t: "info", label: "Scan delayed", description: "Valystrum is busy; the editor will try again", icon: "watch" });
    const all = f.repo.all(c.settings.minimumSeverity, true);
    const loud = all.filter((x) => !(x.suppressed || (x.register && ["false_positive", "accepted_risk", "resolved"].includes(x.register.status))));
    const quiet = all.filter((x) => !loud.includes(x));
    for (const s of SEVERITIES) {
      const items = loud.filter((x) => x.severity === s);
      if (items.length) out.push({ t: "group", f, severity: s, items });
    }
    if (loud.length === 0 && st.kind === "ready" && !f.repo.leftOut) out.push({ t: "info", label: "No open findings", description: "in the last CI scan", icon: "pass" });
    if (quiet.length) out.push({ t: "quiet", f, items: quiet });
    if (f.requests.requests.length) out.push({ t: "requests", f, items: f.requests.requests });
    else if (f.requests.problem && st.kind === "ready") out.push({ t: "info", label: "Requests to close: not read", description: f.requests.problem, icon: "warning", tooltip: f.requests.problem });
    if (d?.packages.some((p) => p.advisories.length)) out.push({ t: "packages", f, items: d.packages.filter((p) => p.advisories.length) });
    return out;
  }
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
