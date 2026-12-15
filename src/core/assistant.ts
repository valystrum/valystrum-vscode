/**
 * "Fix with my assistant": the finding, its rule and the fix advice, handed to whatever chat client the developer uses in
 * the editor, as one prompt. The client is found by the commands the editor has; Copy prompt works everywhere. The prompt
 * holds only what the extension may let leave its hands: the finding as Valystrum described it, the advice, and a few lines
 * around the finding of a file the extension would send, never a line that holds a secret Valystrum found. What the
 * chosen client does with it is that client's business. No editor imports.
 */
import type { IdeAdvice } from "./contract.ts";
import type { Finding } from "./model.ts";

export interface ChatTarget {
  label: string;
  command: string;
  /** The command takes the prompt (the editor's own chat): put in its input, not sent. Otherwise the prompt is copied to paste. */
  takesText: boolean;
}

/**
 * Chat clients by the commands that open them, the first one present of each. The editor's own chat (GitHub Copilot Chat
 * and every chat participant) takes the prompt; the others are opened with the prompt on the clipboard. Claude Code's and
 * Continue's commands were read from their own manifests; the others are from their documentation.
 */
export const KNOWN_CHATS: ReadonlyArray<{ label: string; commands: readonly string[]; takesText: boolean }> = [
  { label: "GitHub Copilot Chat (the editor's chat)", commands: ["workbench.action.chat.open"], takesText: true },
  { label: "Cursor chat", commands: ["aichat.newchataction"], takesText: false },
  { label: "Claude Code", commands: ["claude-vscode.sidebar.open", "claude-vscode.editor.open"], takesText: false },
  { label: "Codex", commands: ["chatgpt.openSidebar"], takesText: false },
  { label: "Continue", commands: ["continue.focusContinueInput"], takesText: false },
  { label: "Cline", commands: ["cline.focusChatInput", "cline.plusButtonClicked"], takesText: false },
  { label: "Amazon Q", commands: ["aws.amazonq.focusChat"], takesText: false },
];

/** The chat clients this editor has, by its list of commands, in the order above. */
export function chatTargets(available: readonly string[]): ChatTarget[] {
  const have = new Set(available);
  const out: ChatTarget[] = [];
  for (const c of KNOWN_CHATS) {
    const command = c.commands.find((x) => have.has(x));
    if (command) out.push({ label: c.label, command, takesText: c.takesText });
  }
  return out;
}

/** The lines around a finding that may go in a prompt (from 1), each cut to a readable length. */
export interface CodeWindow { startLine: number; lines: string[] }

export const WINDOW = { around: 5, maxLines: 40, lineChars: 300 } as const;

/** Five lines above and below the finding (at most 40), with every line in `secretLines` (from 1) left out. */
export function codeWindow(text: string, line: number, endLine: number | null, secretLines: ReadonlySet<number> = new Set()): CodeWindow {
  const all = text.split(/\r?\n/);
  const end = Math.min(all.length, Math.max(line, endLine ?? line) + WINDOW.around);
  const startLine = Math.max(1, Math.min(line, all.length) - WINDOW.around);
  const lines: string[] = [];
  for (let n = startLine; n <= end && lines.length < WINDOW.maxLines; n++) {
    const t = all[n - 1] ?? "";
    lines.push(secretLines.has(n) ? "(this line is left out: Valystrum found a secret on it)" : t.length > WINDOW.lineChars ? `${t.slice(0, WINDOW.lineChars)} (cut)` : t);
  }
  return { startLine, lines };
}

/** A code fence longer than any run of backticks in the text, so the text cannot end it. */
const fence = (text: string) => "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
const block = (heading: string, text: string, code = false) => {
  const t = text.trim();
  if (!t) return "";
  if (!code) return `${heading}:\n${t}`;
  const f = fence(t);
  return `${heading}:\n${f}\n${text.trimEnd()}\n${f}`;
};

export interface PromptInput {
  finding: Pick<Finding, "kind" | "ruleId" | "title" | "message" | "severity" | "file" | "line" | "endLine" | "cwe" | "fix">;
  advice: IdeAdvice | null;
  /** The lines around the finding, or null when none may be given: a secret, or a file the extension would not send. */
  code: CodeWindow | null;
}

/** The scanner's hint for a rule with no fix of its own (the platform's GENERIC_SAST_HINT): it says nothing about how. */
const GENERIC_HINT = "Review the flagged expression against the rule guidance";

/** The prompt, built the same way for every client. Plain text with code fences. */
export function assistantPrompt(i: PromptInput): string {
  const f = i.finding;
  const where = f.endLine !== null && f.endLine > f.line ? `lines ${f.line} to ${f.endLine}` : `line ${f.line}`;
  // A rule's message can quote the file's code: without the code window it is left out too.
  const what = [i.code || f.kind === "secret" ? f.message : "", i.advice?.what ?? ""].map((t) => t.trim()).filter(Boolean);
  const fixes = [i.advice?.fix ?? "", f.fix.startsWith(GENERIC_HINT) ? "" : f.fix].map((t) => t.trim()).filter(Boolean);
  const code = i.code
    ? block(`The code around it, ${i.code.lines.length === 1 ? `line ${i.code.startLine}` : `lines ${i.code.startLine} to ${i.code.startLine + i.code.lines.length - 1}`} of ${f.file}`, i.code.lines.join("\n"), true)
    : `Open ${f.file} at ${where} to see the code: it is not included here.`;
  return [
    "Fix one security finding in this repository.",
    "Fix only this finding, keep the code's behaviour the same, and change nothing else. If you think it is not a real problem here, say why instead of changing the code. Explain the change in one or two sentences.",
    `Finding: ${f.title || f.ruleId} (rule ${f.ruleId}), ${f.severity} severity${f.cwe ? `, ${f.cwe}` : ""}.`,
    `Where: ${f.file}, ${where}.`,
    block("What was found", [...new Set(what)].join("\n\n")),
    block("Why it matters", i.advice?.why ?? ""),
    block("How to fix it", [...new Set(fixes)].join("\n\n")),
    block("A bad example", i.advice?.bad ?? "", true),
    block("A good example", i.advice?.good ?? "", true),
    code,
  ].filter(Boolean).join("\n\n");
}
