import * as vscode from "vscode";
import { describeVerdict } from "../core/gate.ts";
import { exposureOf } from "../core/model.ts";
import { SCAN_CHANGED_SENDS, type Controller } from "./controller.ts";

const GATE_TEXT = { pass: "$(pass) PR: pass", blocked: "$(error) PR: blocked", not_checked: "$(question) PR: not checked", no_gate: "$(circle-slash) PR: no gate set", report: "$(info) PR: report only" } as const;

/**
 * The status bar items: the findings (signed in, scanning, delayed, offline and the other states the controller names),
 * and "Will my PR pass?" when Valystrum offers the gate read.
 */
export class StatusView implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  /** "Will my PR pass?" (read by the host tests). */
  readonly gate: vscode.StatusBarItem;
  private readonly sub: vscode.Disposable;

  constructor(c: Controller) {
    this.item = vscode.window.createStatusBarItem("valystrum.status", vscode.StatusBarAlignment.Left, 0);
    this.item.name = "Valystrum";
    this.gate = vscode.window.createStatusBarItem("valystrum.gate", vscode.StatusBarAlignment.Left, -1);
    this.gate.name = "Valystrum: will my PR pass?";
    const update = () => {
      const p = c.phase();
      this.item.text = p.text;
      this.item.tooltip = p.tooltip;
      this.item.command = p.phase === "signed_out" ? "valystrum.signIn" : p.phase === "unknown_repository" ? "valystrum.openHelp" : "valystrum.findings.focus";
      this.item.backgroundColor = p.phase === "blocked" ? new vscode.ThemeColor("statusBarItem.warningBackground") : undefined;
      this.item.show();
      const f = p.phase === "signed_out" ? null : c.gateFolder();
      if (!f?.verdict) { this.gate.hide(); return; }
      const d = describeVerdict(f.verdict, f.changes.defaultBranch);
      this.gate.text = GATE_TEXT[f.verdict.kind];
      const scan = f.verdict.kind === "not_checked" && f.verdict.rule !== null;
      const exposure = f.verdict.kind === "pass" || f.verdict.kind === "blocked" ? exposureOf(f.repo.data?.asset) : null;
      this.gate.tooltip = `Will my PR pass? ${d.detail}${scan ? `\n\n${SCAN_CHANGED_SENDS}` : ""}${exposure ? ` The repository's asset is ${exposure}.` : ""}`;
      this.gate.command = scan ? "valystrum.scanChanged" : "valystrum.findings.focus";
      this.gate.show();
    };
    this.sub = c.onDidChange.event(update);
    update();
  }

  dispose(): void { this.sub.dispose(); this.item.dispose(); this.gate.dispose(); }
}
