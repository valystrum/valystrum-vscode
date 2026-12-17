/**
 * "Fix with my assistant": the finding, its rule and the fix advice, handed to whatever chat client the developer uses in
 * the editor, as one prompt. The client is found by the commands the editor has; Copy prompt works everywhere. The prompt
 * holds only what the extension may let leave its hands: the finding as Valystrum described it, the advice, and a few lines
 * around the finding from the saved text a check answered for, never a line that holds or looks like a secret. What the
 * chosen client does with it is that client's business. No editor imports.
 */
import type { IdeAdvice } from "./contract.ts";
import { textHash } from "./gate.ts";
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

/**
 * A line that looks like it holds a secret: the platform's own patterns (its security/secret-scanner.ts), a key, password
 * or token set to a literal without quotes, and an address with a user and a password (`mysql://user:password@host`).
 */
const SECRET_LINE: readonly RegExp[] = [
  /AKIA[0-9A-Z]{16}/, /gh[posru]_[0-9A-Za-z]{36,}/, /sk_live_[0-9A-Za-z]{24,}/, /AIza[0-9A-Za-z_-]{35}/, /xox[baprs]-[0-9A-Za-z-]{10,}/,
  /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/, /AccountKey=|SharedAccessKey=|[?&]sig=[A-Za-z0-9%+/]{40,}/i,
  /PRIVATE KEY|"private_key"\s*:/i,
  /(?:pass(?:word|wd)?|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|client[_-]?secret|credential)\w*["']?\s*[:=]\s*(?:["'`][^"'`\s]{6,}|[^\s"'`(),;]{12,}\s*$)/i,
  /:\/\/[^\s:@/"'`]{1,256}:[^\s@"'`]{1,256}@/,
];
/** The name of a secret: a password, token, salt or credential, the key of an API, an app or a signature, a constant ending in `_KEY`. */
const SECRET_NAME = /passw(?:or)?d|passphrase|pwd|pass\b|secret|token|bearer|credential|salt|(?:api|app|auth|private|access|encryption|signing|master|client|licen[cs]e)[_-]?key/i;
const CONSTANT_KEY = /[A-Z0-9]_KEY\b/;
/** A call that takes a user and a password as arguments without naming them: from its line to its closing parenthesis. */
const LOGIN_CALL = /\b(?:new\s+(?:PDO|mysqli)|mysqli?_(?:real_)?connect|mysql_pconnect|pg_p?connect|oci_p?connect|sqlsrv_connect|ldap_bind|ftp_login|imap_open|ssh2_auth_password|getConnection)\s*\(/i;
const depth = (s: string) => (s.match(/\(/g)?.length ?? 0) - (s.match(/\)/g)?.length ?? 0);

/**
 * A secret's name, then an `=`, `:`, `,` or `(` and a quoted value after it on the line: a value set, passed to a call
 * (`define`, `putenv`, `env`, a setter) or put in an array. A line that only names one, with no quoted value after it, stays.
 */
function givesSecret(t: string): boolean {
  const at = Math.min(SECRET_NAME.exec(t)?.index ?? Infinity, CONSTANT_KEY.exec(t)?.index ?? Infinity);
  if (at === Infinity) return false;
  const rest = t.slice(at), op = rest.search(/[=:,(]/);
  return op >= 0 && /["'`]/.test(rest.slice(op));
}
/** A key or certificate block, and a line that is one long base64 run (the body of one, also cut into a string). */
const PEM_BEGIN = /-----BEGIN [A-Z0-9 ]*-----/;
const PEM_END = /-----END [A-Z0-9 ]*-----/;
const BLOB = /^[\s"'`|>,-]*[A-Za-z0-9+/]{40,}={0,2}["'`,;\s\\+]*$/;

/**
 * The lines (from 1) that may hold a secret: every line of a secret Valystrum found (line to endLine), every line from a
 * key or certificate block's BEGIN to its END (or to the end of the file), every line of a login call to its closing
 * parenthesis (at most 10 lines), and every line that looks like a secret. Better a line too many than part of a secret.
 */
export function secretLines(lines: readonly string[], found: ReadonlyArray<{ line: number; endLine: number | null }>): Set<number> {
  const out = new Set<number>();
  for (const s of found) for (let n = Math.max(1, s.line); n <= Math.min(lines.length, Math.max(s.line, s.endLine ?? s.line)); n++) out.add(n);
  let block = false, open = 0, left = 0;
  lines.forEach((t, i) => {
    if (PEM_BEGIN.test(t)) block = true;
    let call = false;
    const login = LOGIN_CALL.exec(t);
    if (login) { call = true; open = depth(t.slice(login.index)); left = 10; }
    else if (open > 0 && left > 0) { call = true; open += depth(t); left--; }
    if (block || call || BLOB.test(t) || givesSecret(t) || SECRET_LINE.some((re) => re.test(t))) out.add(i + 1);
    if (PEM_END.test(t)) block = false;
  });
  return out;
}

/**
 * Five lines above and below the finding (at most 40) of `text`, cut short at the first line towards either side that may
 * hold a secret (secretLines). Null when such a line is one of the finding's own: then no code goes at all.
 */
export function codeWindow(text: string, finding: { line: number; endLine: number | null }, found: ReadonlyArray<{ line: number; endLine: number | null }> = []): CodeWindow | null {
  const all = text.split(/\r?\n/);
  const first = finding.line, last = Math.min(all.length, Math.max(first, finding.endLine ?? first));
  if (first < 1 || first > all.length) return null;
  const masked = secretLines(all, found);
  for (let n = first; n <= last; n++) if (masked.has(n)) return null;
  let start = Math.max(1, first - WINDOW.around), end = Math.min(all.length, last + WINDOW.around);
  for (let n = first - 1; n >= start; n--) if (masked.has(n)) { start = n + 1; break; }
  for (let n = last + 1; n <= end; n++) if (masked.has(n)) { end = n - 1; break; }
  const lines = all.slice(start - 1, end).slice(0, WINDOW.maxLines).map((t) => (t.length > WINDOW.lineChars ? `${t.slice(0, WINDOW.lineChars)} (cut)` : t));
  return { startLine: start, lines };
}

/**
 * The code that may go in a prompt for a finding: only from the saved text a check answered for (`checked`, by its
 * fingerprint), so the finding's line is a line of that text and its secrets were looked for in it (`current`: the file's
 * findings now, secrets included). Never for a secret, a finding whose line was edited, or a file not read (`saved` null:
 * a secrets file by its name, a link, a file the extension would not send, or one with unsaved changes).
 */
export function promptCode(i: { finding: Pick<Finding, "key" | "kind" | "line" | "endLine" | "moved">; saved: string | null; checked: (hash: string) => boolean; current: readonly Finding[] }): CodeWindow | null {
  const f = i.finding;
  if (f.kind === "secret" || f.moved || i.saved === null || !i.checked(textHash(i.saved))) return null;
  if (!i.current.some((x) => x.key === f.key && x.line === f.line)) return null;
  return codeWindow(i.saved, f, i.current.filter((x) => x.kind === "secret"));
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
