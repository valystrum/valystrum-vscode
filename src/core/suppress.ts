/**
 * "Not a problem here": a comment by a finding's line, in the file's own comment syntax, that the pipeline's scanner reads
 * as an inline suppression with the developer's reason: `nosemgrep: <rule> -- <reason>` for a code finding (Opengrep),
 * `trivy:ignore:<check> -- <reason>` for an infrastructure finding (Trivy). The pipeline records such a finding as silenced
 * (the platform's DR-1494), and it does not block. A secret is never silenced from here. Where the comment may go is read
 * from the file's own text (lexical.ts); when that cannot be told safely, nothing is written. No editor imports.
 */
import { lineStates } from "./lexical.ts";
import { scannedLine, type Finding } from "./model.ts";

export interface CommentStyle { open: string; close: string }

const SLASH: CommentStyle = { open: "//", close: "" };
const HASH: CommentStyle = { open: "#", close: "" };
/** A comment between a JSX element's tags: a `//` line there would be shown as text. */
export const JSX_COMMENT: CommentStyle = { open: "{/*", close: "*/}" };
/** The languages the checks have rules for (paths.ts: isScannableName), by the editor's language id. */
const STYLES: Record<string, CommentStyle> = {
  javascript: SLASH, javascriptreact: SLASH, typescript: SLASH, typescriptreact: SLASH, java: SLASH, scala: SLASH, go: SLASH, csharp: SLASH, php: SLASH,
  python: HASH, terraform: HASH, hcl: HASH, yaml: HASH, dockercompose: HASH, "github-actions-workflow": HASH, "azure-pipelines": HASH, dockerfile: HASH,
};

/** The comment form of an editor language id, or null for one this does not write in (JSON, plain text, a language without rules). */
export function commentStyleOf(languageId: string): CommentStyle | null {
  return Object.hasOwn(STYLES, languageId) ? STYLES[languageId]! : null;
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

/**
 * A reason made safe to put inside a comment: one line (no break of any kind), no `?>` (in PHP it ends a `//` comment and
 * the code, and the rest of the line would be shown on the page), and in a block comment no `*\/` to close it.
 */
export function cleanReason(text: string, style: CommentStyle): string {
  let t = text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, REASON_MAX).replace(/\?>/g, "? >");
  if (style.close) t = t.replace(/\*\//g, "* /");
  return t;
}

/** The comment line to insert above the finding's line (`lineText`, without its line ending), ending with the file's own line ending. */
export function suppressionInsert(o: { style: CommentStyle; marker: string; reason: string; lineText: string; eol: "\n" | "\r\n" }): { ok: true; text: string } | { ok: false; message: string } {
  const reason = cleanReason(o.reason, o.style);
  if (!reason) return { ok: false, message: "Write why this is not a problem here." };
  const indent = /^[ \t]*/.exec(o.lineText.replace(/\r$/, ""))![0];
  return { ok: true, text: `${indent}${o.style.open} ${o.marker} -- ${reason}${o.style.close ? ` ${o.style.close}` : ""}${o.eol}` };
}

/** Whether a line already carries this marker. */
export const hasMarker = (line: string | undefined, marker: string): boolean => {
  if (line === undefined) return false;
  const at = line.indexOf(marker);
  return at >= 0 && !/[A-Za-z0-9._:/-]/.test(line.charAt(at + marker.length));
};

/** A line that is a comment and nothing else (C#'s `#pragma` and `#region` count: nothing may come between them and the code either). */
const COMMENT_LINE = /^\s*(?:\/\/|#|\/\*|\{\s*\/\*)/;
/** A comment that tells a tool about the line below it (or the code from here on), by the tool's own words. */
const DIRECTIVE = /^\s*(?:\/\/|#|\/\*\*?|\{\s*\/\*)\s*(?:nosem|trivy:|tfsec:|eslint|@ts-|ts-|tslint:|prettier-ignore|biome-ignore|deno-lint|istanbul|c8\s|v8\s|noqa|type:\s*ignore|pylint:|pyright:|mypy:|fmt:|isort:|#?\s*nosec|#?\s*pragma|nolint|go:|\+build|lint:|hadolint|checkov:|kics|yamllint|noinspection|resharper|sonar|nosonar|codeql|lgtm|coverage:|webpackIgnore|@vite-ignore|phpcs:|@phpstan-|@psalm-)/i;
const TRIVY = /^\s*#\s*(?:trivy|tfsec):ignore:/i;
/** Opengrep reads a `nosemgrep` on the line above only when nothing but punctuation and space comes before it. */
const NOSEM_ABOVE = /^[^A-Za-z0-9]*\snosem(?:grep)?\b(:?)[ \t]?(.*)$/i;
/** Where a `nosemgrep` comment's list of ids ends: its reason (` -- `), or the end of a block or JSX comment. */
const IDS_END = /\s--(?:\s|$)|\s*\*\/\}?\s*$/;

/** The rule ids a `nosemgrep` line above names, [] for one that names none (it silences every rule), or null for no such line. */
function nosemIds(line: string): string[] | null {
  const m = NOSEM_ABOVE.exec(line);
  if (!m) return null;
  if (!m[1]) return [];
  const tail = m[2]!;
  const end = IDS_END.exec(tail);
  return (end ? tail.slice(0, end.index) : tail).split(/[\s,]+/).filter(Boolean);
}

/** Adds an id to the `nosemgrep` line above, with its reason after the line's own: Opengrep reads every id of the list. */
function combined(line: string, id: string, reason: string): string {
  const m = /^(.*?\bnosem(?:grep)?:[ \t]?)(.*)$/i.exec(line)!;
  let tail = m[2]!, close = "";
  const c = /\s*\*\/\}?\s*$/.exec(tail);
  if (c) { close = c[0]; tail = tail.slice(0, c.index); }
  const sep = /\s--(?:\s|$)/.exec(tail);
  const ids = (sep ? tail.slice(0, sep.index) : tail).trimEnd();
  const said = sep ? tail.slice(sep.index).trimEnd() : "";
  return `${m[1]}${ids}, ${id}${said ? `${said}; ${id}: ${reason}` : ` -- ${id}: ${reason}`}${close}`;
}

/**
 * Why the finding's line in the file as it is now (`lines`) cannot be trusted to be the line it was found on, or null when
 * it can. A check of the saved file follows every edit, and an edit of the line itself makes it `moved`. A CI finding's
 * line is of the commit CI scanned: its text there (`ciLines`, from git; null when git cannot give it) must still be the
 * line's text. A line past the end is refused, never moved to the last line.
 */
export function anchorProblem(o: { finding: Pick<Finding, "key" | "line" | "moved" | "provenance">; lines: readonly string[]; ciLines?: readonly string[] | null }): string | null {
  const f = o.finding;
  if (f.moved) return "the finding's line was edited since it was checked, so its place is a guess and nothing was added. Save the file to check it again, then try again.";
  if (f.line < 1 || f.line > o.lines.length) return "the finding's line is past the end of the file as it is now, so nothing was added. Save the file to check it again.";
  if (f.provenance.kind === "preview") return null;
  const was = o.ciLines?.[scannedLine(f) - 1];
  if (was === undefined || was.trim() !== o.lines[f.line - 1]!.trim()) return "this line may not be the one Valystrum's last scan found the finding on (the file changed since, or that commit is not on this machine), so nothing was added. Save the file to check it as it is now, then try again.";
  return null;
}

/** Where the comment goes: a new line above the finding's (`line`, from 0), or a line changed in place. */
export interface Placement { line: number; replace: boolean; text: string; how: "above" | "combined" | "inline" }
export type PlaceResult = { ok: true; edit: Placement } | { ok: false; message: string; already?: true };

const NOTHING = "so nothing was added. You can add the comment by hand, or ask to close the finding in Valystrum.";

/**
 * Where "Not a problem here" writes, read from the file's text as it is now (`lines`, without line endings; `at`, the
 * finding's line from 0):
 * - above the finding's line, in the file's comment form; `{/* *\/}` between a JSX element's tags;
 * - a `nosemgrep` line already above gets this rule's id added to its list (`nosemgrep: a, b -- reason a; b: reason b`),
 *   since Opengrep reads only the one line above; a Trivy line above stays, and the new one goes under it (Trivy reads
 *   the ignore lines above a finding as one block);
 * - another tool's directive above (eslint-disable-next-line, @ts-expect-error, noqa, //go:embed, #pragma, hadolint, a
 *   Trivy line for a code finding) is not pushed off its line: a `nosemgrep` goes at the end of the finding's own line
 *   instead, when that line ends in code; else, and for Trivy, nothing is written;
 * - nothing either inside a string, template literal, text block, heredoc or YAML block scalar, on a line joined to the
 *   one above, or anywhere the lexer cannot tell.
 */
export function placeSuppression(o: { languageId: string; lines: readonly string[]; at: number; marker: string; reason: string; eol: "\n" | "\r\n" }): PlaceResult {
  const style = commentStyleOf(o.languageId);
  const states = style && lineStates(o.languageId, o.lines);
  if (!style || !states) return { ok: false, message: `the extension does not write comments in this kind of file, ${NOTHING}` };
  if (o.at < 0 || o.at >= o.lines.length) return { ok: false, message: "the finding's line is past the end of the file as it is now, so nothing was added. Save the file to check it again." };
  const line = o.lines[o.at]!;
  const already = { ok: false as const, already: true as const, message: "this line already says the finding is not a problem here. Save the file to check it again." };
  if (hasMarker(line, o.marker)) return already;
  const state = states.start[o.at];
  if (state === "string") return { ok: false, message: `the finding's line is inside a string (a template literal, a multi-line string, a heredoc or a YAML block), where a comment would become part of the text, ${NOTHING}` };
  if (state === "markup") return { ok: false, message: `the finding's line is in the page's HTML, outside the PHP code, where a comment would be shown on the page, ${NOTHING}` };
  if ((state !== "code" && state !== "jsx_children") || (o.at > 0 && states.continued[o.at - 1])) return { ok: false, message: `the extension cannot tell safely where a comment may go on this line, ${NOTHING}` };
  const form = state === "jsx_children" ? JSX_COMMENT : style;
  const nosem = o.marker.startsWith("nosemgrep:");
  const id = o.marker.replace(/^nosemgrep:\s*|^trivy:ignore:/, "");
  const reason = cleanReason(o.reason, form);
  if (!reason) return { ok: false, message: "write why this is not a problem here." };
  // The whole-line comments directly above, nearest first.
  const above: string[] = [];
  // Between a JSX element's tags only `{/* */}` is a comment; a `//` there is text.
  const isComment = (n: number) => (states.start[n] === "code" ? COMMENT_LINE : states.start[n] === "jsx_children" ? /^\s*\{\s*\/\*/ : null)?.test(o.lines[n]!) === true;
  for (let n = o.at - 1; n >= 0 && isComment(n); n--) above.push(o.lines[n]!);
  const nearest = above[0];
  if (nearest !== undefined && nosem) {
    const ids = nosemIds(nearest);
    if (ids && (ids.length === 0 || ids.includes(id))) return already;
    if (ids) {
      const text = combined(nearest, id, cleanReason(o.reason, /\*\/\}?\s*$/.test(nearest) ? JSX_COMMENT : style));
      return { ok: true, edit: { line: o.at - 1, replace: true, text, how: "combined" } };
    }
  }
  if (nearest !== undefined && !nosem && TRIVY.test(nearest)) {
    for (const t of above) { if (!TRIVY.test(t)) break; if (hasMarker(t, o.marker)) return already; }
  } else if (nearest !== undefined && DIRECTIVE.test(nearest)) {
    const next = states.start[o.at + 1];
    if (!nosem || form !== style || style.close || states.end[o.at] !== "code" || !line.trim() || next === "unknown") {
      return { ok: false, message: `the line above holds another tool's directive, which a comment between would push off its line, ${NOTHING}` };
    }
    return { ok: true, edit: { line: o.at, replace: true, text: `${line.trimEnd()} ${style.open} ${o.marker} -- ${reason}`, how: "inline" } };
  }
  const insert = suppressionInsert({ style: form, marker: o.marker, reason: o.reason, lineText: line, eol: o.eol });
  return insert.ok ? { ok: true, edit: { line: o.at, replace: false, text: insert.text, how: "above" } } : { ok: false, message: insert.message };
}
