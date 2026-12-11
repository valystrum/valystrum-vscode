import * as vscode from "vscode";
import { explanationHtml, type ExplainSubject } from "../core/explain.ts";
import type { IdeExplanation } from "../core/contract.ts";

export interface ExplainPanel { panel: vscode.WebviewPanel; lastHtml: string }

/**
 * The read-only panel an explanation is shown in. The page has no script and a policy that allows none (core/explain.ts),
 * the panel can run no command and read no local file, and everything the answer says is escaped text. One panel is
 * reused, so explaining another finding replaces the first.
 */
export function showExplanation(existing: ExplainPanel | null, subject: ExplainSubject, answer: IdeExplanation): ExplainPanel {
  const html = explanationHtml(subject, answer);
  if (existing) {
    try {
      existing.panel.webview.html = html;
      existing.panel.reveal(vscode.ViewColumn.Beside, true);
      existing.lastHtml = html;
      return existing;
    } catch { /* the panel was closed meanwhile: make a new one */ }
  }
  const panel = vscode.window.createWebviewPanel("valystrum.explain", "Valystrum: explanation", { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true }, {
    enableScripts: false,
    enableCommandUris: false,
    enableForms: false,
    localResourceRoots: [],
    retainContextWhenHidden: false,
  });
  panel.webview.html = html;
  const made: ExplainPanel = { panel, lastHtml: html };
  panel.onDidDispose(() => { if (made.panel === panel) made.lastHtml = ""; });
  return made;
}
