import * as vscode from "vscode";
import type { Controller } from "./controller.ts";

/** The status bar item: signed in, scanning, delayed, offline (and the other states the controller names). */
export class StatusView implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private readonly sub: vscode.Disposable;

  constructor(c: Controller) {
    this.item = vscode.window.createStatusBarItem("valystrum.status", vscode.StatusBarAlignment.Left, 0);
    this.item.name = "Valystrum";
    const update = () => {
      const p = c.phase();
      this.item.text = p.text;
      this.item.tooltip = p.tooltip;
      this.item.command = p.phase === "signed_out" ? "valystrum.signIn" : p.phase === "unknown_repository" ? "valystrum.openHelp" : "valystrum.findings.focus";
      this.item.backgroundColor = p.phase === "blocked" ? new vscode.ThemeColor("statusBarItem.warningBackground") : undefined;
      this.item.show();
    };
    this.sub = c.onDidChange.event(update);
    update();
  }

  dispose(): void { this.sub.dispose(); this.item.dispose(); }
}
