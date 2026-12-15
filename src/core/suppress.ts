/**
 * "Not a problem here": a comment above a finding's line, in the file's own comment syntax, that the pipeline's scanner
 * reads as an inline suppression with the developer's reason: `nosemgrep: <rule> -- <reason>` for a code finding (Opengrep),
 * `trivy:ignore:<check> -- <reason>` for an infrastructure finding (Trivy). The pipeline records such a finding as silenced
 * (the platform's DR-1494), and it does not block. A secret is never silenced from here. No editor imports.
 */
import type { Finding } from "./model.ts";

export interface CommentStyle { open: string; close: string; /** The separator before the reason ("--" may not appear inside an XML comment). */ sep: string }

const LINE = (open: string): CommentStyle => ({ open, close: "", sep: "--" });
const STYLES: ReadonlyArray<[CommentStyle, readonly string[]]> = [
  [LINE("//"), ["javascript", "javascriptreact", "typescript", "typescriptreact", "java", "go", "csharp", "scala", "kotlin", "swift", "c", "cpp", "objective-c", "objective-cpp", "rust", "dart", "groovy", "php", "jsonc", "fsharp", "proto3", "solidity"]],
  [LINE("#"), ["python", "ruby", "shellscript", "yaml", "dockerfile", "terraform", "hcl", "perl", "r", "powershell", "makefile", "toml", "coffeescript", "elixir", "julia", "nix", "properties", "helm"]],
  [LINE("--"), ["sql", "lua", "haskell", "elm", "ada", "plsql"]],
  [{ open: "<!--", close: "-->", sep: "--" }, ["html", "markdown"]],
  [{ open: "<!--", close: "-->", sep: "-" }, ["xml", "xsl"]],
];

/** The comment form of an editor language id, or null for a language without one (JSON, plain text) or one this does not know. */
export function commentStyleOf(languageId: string): CommentStyle | null {
  for (const [style, ids] of STYLES) if (ids.includes(languageId)) return style;
  return null;
}

/** A rule id as it may be written in a file: no space, quote, comment closer or line break can come in with it. */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;

/**
 * What the scanner reads for this finding. The platform names a rule `SAST-` and the last part of the scanner's own id
 * (its sast/server.py); the scanner matches a `nosemgrep` id against the end of its own, so the prefix is taken off.
 */
export function markerFor(f: Pick<Finding, "kind" | "ruleId">): { ok: true; marker: string } | { ok: false; message: string } {
  if (f.kind === "secret") return { ok: false, message: "A secret is not marked as not a problem from the editor: remove it from the code and rotate it. A test fixture is declared in Valystrum's own words, see the help centre." };
  const id = f.ruleId.replace(/^SAST-/, "");
  // shortcut: an id the platform cut at 80 characters no longer ends like the scanner's, so the comment would not match; none is that long today.
  if (!SAFE_ID.test(id)) return { ok: false, message: "This finding's rule id cannot be written in a comment, so nothing was changed." };
  return { ok: true, marker: f.kind === "iac" ? `trivy:ignore:${id}` : `nosemgrep: ${id}` };
}

/** At most this many characters of reason: a comment, not an essay. */
export const REASON_MAX = 300;

/** The reason as the developer typed it may not be empty; checked as they type. */
export function checkSuppressionReason(text: string): string | undefined {
  const t = text.trim();
  if (!t) return "Write why this is not a problem here. The comment keeps your reason for the next reader.";
  if (t.length > REASON_MAX) return `At most ${REASON_MAX} characters; this one has ${t.length}.`;
  return undefined;
}

/** A reason made safe to put inside a comment: one line (no break of any kind), no closer, and for XML no "--". */
export function cleanReason(text: string, style: CommentStyle): string {
  let t = text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, REASON_MAX);
  // With no "--" left, the reason can neither close the comment ("-->") nor break an XML one.
  if (style.close) t = t.replace(/-{2,}/g, "-");
  return t;
}

/** The text to insert above the finding's line (`lineText`, without its line ending), ending with the file's own line ending. */
export function suppressionInsert(o: { style: CommentStyle; marker: string; reason: string; lineText: string; eol: "\n" | "\r\n" }): { ok: true; text: string } | { ok: false; message: string } {
  const reason = cleanReason(o.reason, o.style);
  if (!reason) return { ok: false, message: "Write why this is not a problem here." };
  if (o.style.close && o.marker.includes("--")) return { ok: false, message: "This rule id cannot be written in a comment of this file, so nothing was changed." };
  const indent = /^[ \t]*/.exec(o.lineText.replace(/\r$/, ""))![0];
  const body = `${o.style.open} ${o.marker} ${o.style.sep} ${reason}${o.style.close ? ` ${o.style.close}` : ""}`;
  return { ok: true, text: `${indent}${body}${o.eol}` };
}

/** Whether a line already carries this marker (the line above a finding: it was marked before). */
export const hasMarker = (line: string | undefined, marker: string): boolean => {
  if (line === undefined) return false;
  const at = line.indexOf(marker);
  return at >= 0 && !/[A-Za-z0-9._:/-]/.test(line.charAt(at + marker.length));
};
