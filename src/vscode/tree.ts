import * as vscode from "vscode";
import { describeRequest, KIND_LABEL } from "../core/exceptions.ts";
import type { IdeException } from "../core/contract.ts";
import { describeVerdict } from "../core/gate.ts";
import { byUrgency, deadlineNote, exposureOf, isQuiet, plainLabel, since, SEVERITIES, urgencyOf, type Finding, type Severity } from "../core/model.ts";
import { worstSeverity } from "../core/package-checker.ts";
import { credentialsSentence } from "../core/repo.ts";
import type { Controller, FolderState } from "./controller.ts";
import { HELP_CONNECT_CI, SCAN_CHANGED_SENDS } from "./controller.ts";

type Node =
  | { t: "folder"; f: FolderState }
  | { t: "info"; label: string; description?: string; icon?: string; command?: vscode.Command; tooltip?: string }
  | { t: "group"; f: FolderState; severity: Severity; items: Finding[] }
  | { t: "finding"; f: FolderState; finding: Finding }
  | { t: "quiet"; f: FolderState; items: Finding[] }
  | { t: "gate"; f: FolderState }
  | { t: "older"; f: FolderState; rel: string; items: Finding[] }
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
      case "gate": {
        const v = n.f.verdict!;
        const d = describeVerdict(v, n.f.changes.defaultBranch);
        const open = v.kind === "blocked" || v.kind === "not_checked" || (v.kind === "pass" && v.noRules.length > 0);
        const i = new vscode.TreeItem(`Will my PR pass? ${d.label}`, open ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None);
        i.iconPath = new vscode.ThemeIcon(GATE_ICON[v.kind]);
        i.tooltip = d.detail;
        const exposure = v.kind === "pass" || v.kind === "blocked" ? exposureOf(n.f.repo.data?.asset) : null;
        i.description = [v.kind === "blocked" ? `${v.blocking.length} blocking` : "", exposure ? `the asset is ${exposure}` : ""].filter(Boolean).join(" · ") || undefined;
        return i;
      }
      case "older": {
        const i = new vscode.TreeItem(`Older findings in ${plainLabel(n.rel.split("/").pop() ?? n.rel, 60)} (${n.items.length})`, vscode.TreeItemCollapsibleState.Collapsed);
        i.iconPath = new vscode.ThemeIcon("history");
        i.tooltip = "Findings in this file on lines your branch did not change. They are hidden in the editor by default; the pipeline still reads them.";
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
        const due = deadlineNote(f);
        i.description = `${f.file}:${f.line}${due ? ` · ${due}` : ""}`;
        const control = this.c.controlOf(f, n.f.repo.context);
        i.tooltip = `${f.title}\n${f.file}:${f.line}${control ? `\n${control}` : ""}`;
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
    if (n.t === "quiet" || n.t === "older") return n.items.map((finding) => ({ t: "finding", f: n.f, finding }) as Node);
    if (n.t === "gate") return this.forGate(n.f);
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
    const exposure = exposureOf(d?.asset);
    if (exposure && d?.asset) out.push({ t: "info", label: "Exposure", description: `${exposure}: ${plainLabel(d.asset.name)}`, icon: "globe", tooltip: "The repository's asset in Valystrum. It does not change a finding's severity or the gate." });
    if (f.repo.leftOut) {
      const n = f.repo.leftOut;
      out.push({ t: "info", label: `${n} ${n === 1 ? "finding" : "findings"} left out`, description: "their path is not inside the repository", icon: "warning", tooltip: "Valystrum named a file outside this repository. Such a finding is not shown or opened." });
    }
    if (f.scanState.kind === "delayed") out.push({ t: "info", label: "Scan delayed", description: "Valystrum is busy; the editor will try again", icon: "watch" });
    if (f.verdict) out.push({ t: "gate", f });
    const every = f.repo.all(c.settings.minimumSeverity, true);
    const all = c.shownOf(f, every);
    const isLoud = (x: Finding) => !(x.suppressed || (x.register && ["false_positive", "accepted_risk", "resolved"].includes(x.register.status)));
    const loud = all.filter(isLoud);
    const quiet = all.filter((x) => !loud.includes(x));
    if (c.settings.showOnlyChangedLines && f.changes.problem && every.length) {
      out.push({ t: "info", label: "Showing every finding", description: "the changed lines could not be read", icon: "info", tooltip: `Valystrum shows findings on the lines your branch changed, but ${f.changes.problem}, so every finding is shown.` });
    }
    for (const s of SEVERITIES) {
      const items = loud.filter((x) => x.severity === s).sort(urgent);
      if (items.length) out.push({ t: "group", f, severity: s, items });
    }
    // How many it hides, always: with findings shown above it, or none.
    const hidden = every.filter(isLoud).length - loud.length;
    const hiddenTip = "Only findings on lines your branch changed against the default branch are shown. The setting Show only changed lines shows them all.";
    if (loud.length === 0 && hidden > 0) out.push({ t: "info", label: "No findings on lines you changed", description: `${hidden} older ${hidden === 1 ? "finding is" : "findings are"} hidden`, icon: "pass", tooltip: hiddenTip });
    else if (hidden > 0) out.push({ t: "info", label: `${hidden} older ${hidden === 1 ? "finding" : "findings"} hidden`, description: "on lines you did not change", icon: "eye-closed", tooltip: hiddenTip });
    else if (loud.length === 0 && st.kind === "ready" && !f.repo.leftOut) out.push({ t: "info", label: "No open findings", description: "in the last CI scan", icon: "pass" });
    const active = c.activeFile();
    if (active?.f === f) {
      const older = c.olderOf(f, active.rel);
      if (older.length) out.push({ t: "older", f, rel: active.rel, items: older });
    }
    if (quiet.length) out.push({ t: "quiet", f, items: quiet });
    if (f.requests.requests.length) out.push({ t: "requests", f, items: f.requests.requests });
    else if (f.requests.problem && st.kind === "ready") out.push({ t: "info", label: "Requests to close: not read", description: f.requests.problem, icon: "warning", tooltip: f.requests.problem });
    const packageUrgency = (p: { advisories: Array<{ severity: string; kev: boolean }> }) => ({ severity: worstSeverity(p.advisories), kev: p.advisories.some((a) => a.kev === true), deadline: null });
    if (d?.packages.some((p) => p.advisories.length)) out.push({ t: "packages", f, items: d.packages.filter((p) => p.advisories.length).sort((a, b) => byUrgency(packageUrgency(a), packageUrgency(b))) });
    return out;
  }

  /** Under the verdict: what blocks, what waits to be checked, and the files the editor has no rules for. */
  private forGate(f: FolderState): Node[] {
    const v = f.verdict;
    if (!v) return [];
    if (v.kind === "blocked") return [...v.blocking].sort(urgent).map((finding) => ({ t: "finding", f, finding }) as Node);
    if (v.kind === "not_checked" && !v.rule) return [{ t: "info", label: "Refresh findings", description: "read the gate rule again", icon: "refresh", tooltip: v.why, command: { command: "valystrum.refresh", title: "Refresh findings" } }];
    if (v.kind === "not_checked") return [{ t: "info", label: "Scan changed files", description: "check them as they are now", icon: "play", tooltip: `${v.why}\n\n${SCAN_CHANGED_SENDS}`, command: { command: "valystrum.scanChanged", title: "Scan changed files" } }];
    if (v.kind === "pass") return v.noRules.map((x) => ({ t: "info", label: plainLabel(x.path, 80), description: "no rules for this file", icon: "dash", tooltip: `Not checked: ${x.why ?? "the editor has no rules for it"}. It does not hold back a pass.` }) as Node);
    return [];
  }
}

const GATE_ICON = { pass: "pass", blocked: "error", not_checked: "question", no_gate: "circle-slash", report: "info" } as const;

/** Severity, then known exploited, then the earlier deadline (core/model.ts: byUrgency). */
const urgent = (a: Finding, b: Finding) => byUrgency(urgencyOf(a), urgencyOf(b));

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
