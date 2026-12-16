import * as vscode from "vscode";

export interface ExplainPanel { panel: vscode.WebviewPanel; lastHtml: string }

/**
 * The read-only panel an explanation or a finding's fix advice is shown in. The page has no script and a policy that
 * allows none (core/explain.ts: page), the panel reads no local file, and everything the server says is escaped text. It
 * runs no command but the ones its kind names (the how-to-fix page's "Fix with my assistant"), whose arguments the
 * extension writes. One panel of a kind is reused, so the next finding replaces the one before.
 */
export function showPage(existing: ExplainPanel | null, kind: { viewType: string; title: string; commands?: readonly string[] }, html: string): ExplainPanel {
  const enableCommandUris = kind.commands?.length ? kind.commands : false;
  if (existing) {
    try {
      // The commands the new page links to: the one before may have had fewer.
      existing.panel.webview.options = { ...existing.panel.webview.options, enableCommandUris };
      existing.panel.webview.html = html;
      existing.panel.reveal(vscode.ViewColumn.Beside, true);
      existing.lastHtml = html;
      return existing;
    } catch { /* the panel was closed meanwhile: make a new one */ }
  }
  const panel = vscode.window.createWebviewPanel(kind.viewType, kind.title, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true }, {
    enableScripts: false,
    enableCommandUris,
    enableForms: false,
    localResourceRoots: [],
    retainContextWhenHidden: false,
  });
  panel.webview.html = html;
  const made: ExplainPanel = { panel, lastHtml: html };
  panel.onDidDispose(() => { if (made.panel === panel) made.lastHtml = ""; });
  return made;
}
