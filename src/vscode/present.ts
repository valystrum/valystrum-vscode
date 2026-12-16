/**
 * How a finding looks in the editor: the diagnostic, the hover and the side panel's labels. Pure presentation over the
 * core model. Text that comes from a repository (a rule's message, a path) is shown as plain text or escaped, never
 * as markup or a link.
 */
import * as vscode from "vscode";
import type { Advisory } from "../core/package-checker.ts";
import { describeAdvisory, packageHeadline } from "../core/package-checker.ts";
import { deadlineNote, describeProvenance, hoverModel, levelOf, placeOf, type Context, type Finding, type Severity } from "../core/model.ts";

const LEVEL: Record<ReturnType<typeof levelOf>, vscode.DiagnosticSeverity> = {
  error: vscode.DiagnosticSeverity.Error, warning: vscode.DiagnosticSeverity.Warning, information: vscode.DiagnosticSeverity.Information,
};
export const diagnosticSeverity = (s: Severity) => LEVEL[levelOf(s)];

/** A web address from the server is opened only when it is on the server the person signed in to. */
export function safeLink(url: string | null | undefined, baseUrl: string | null): vscode.Uri | null {
  if (!url || !baseUrl) return null;
  try {
    const u = new URL(url);
    return u.origin === new URL(baseUrl).origin ? vscode.Uri.parse(u.toString(), true) : null;
  } catch { return null; }
}

/** The text of a line of an open document, for the code point to UTF-16 conversion of a column. */
const linesOf = (doc?: vscode.TextDocument) => doc ? (n: number) => (n < doc.lineCount ? doc.lineAt(n).text : undefined) : undefined;

export function findingRange(f: Finding, doc?: vscode.TextDocument): vscode.Range {
  const p = placeOf(f, linesOf(doc));
  return new vscode.Range(p.startLine, p.startChar, p.endLine, p.endChar);
}

export function toDiagnostic(f: Finding, baseUrl: string | null, doc?: vscode.TextDocument): vscode.Diagnostic {
  const due = deadlineNote(f);
  const text = [f.title && f.message ? `${f.title}: ${f.message}` : f.title || f.message || f.ruleId, `(${describeProvenance(f.provenance)}${f.moved ? "; this line was edited since" : ""}${due ? `; ${due}` : ""})`].join(" ");
  const d = new vscode.Diagnostic(findingRange(f, doc), text, diagnosticSeverity(f.severity));
  d.source = "Valystrum";
  const link = safeLink(f.register?.url, baseUrl);
  d.code = link ? { value: f.ruleId, target: link } : f.ruleId;
  return d;
}

const MD = /[\\`*_{}[\]()#+\-.!|<>~&]/g;
export const escapeMd = (s: string) => s.replace(MD, (c) => `\\${c}`).replace(/\r?\n/g, " ");

/** `control`: the Control line from the organisation's table (null for none); undefined shows the repository's list. */
export function hoverFor(f: Finding, ctx: Context | null, baseUrl: string | null, control?: string | null): vscode.MarkdownString {
  const h = hoverModel(f, ctx, undefined, control);
  const md = new vscode.MarkdownString(undefined, false);
  md.isTrusted = false;
  md.supportHtml = false;
  md.appendMarkdown(`**${escapeMd(h.title)}** (${h.severity})\n\n_${escapeMd(h.origin)}_\n\n`);
  if (h.message) md.appendMarkdown(`${escapeMd(h.message)}\n\n`);
  if (h.fix) md.appendMarkdown(`**Fix:** ${escapeMd(h.fix)}\n\n`);
  if (h.cwe) md.appendMarkdown(`${escapeMd(h.cwe)}\n\n`);
  if (h.context.length) md.appendMarkdown(h.context.map((l) => `- ${escapeMd(l)}`).join("\n") + "\n\n");
  const link = safeLink(h.link, baseUrl);
  if (link) md.appendMarkdown(`[${h.linkLabel}](${link.toString()})`);
  return md;
}

export function packageMessage(name: string, version: string, advisories: readonly Advisory[]): string {
  const shown = advisories.slice(0, 3).map(describeAdvisory);
  const more = advisories.length > 3 ? `; and ${advisories.length - 3} more` : "";
  return `${packageHeadline(name, version, advisories)}. ${shown.join("; ")}${more}`;
}
