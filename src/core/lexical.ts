/**
 * Where a comment line may go in a file: the lexical state at the start and at the end of each line, for the languages the
 * checks have rules for. What the lexer does not follow (an unbalanced brace, a tag's attribute over several lines, a
 * YAML value that goes on over lines) is "unknown", and the caller refuses: it never guesses. No editor imports.
 */

/**
 * "code": between tokens, where a comment may start. "jsx_children": between a JSX element's tags, where a `//` line would
 * be shown as text. "markup": in a PHP file's HTML, outside `<?php ?>`, where a comment would be shown on the page.
 * "line_comment": the line ends inside a line comment. "comment": inside a block comment. "string": inside a string,
 * template literal, text block, heredoc or block scalar, where a comment would become part of the text.
 */
export type LineState = "code" | "jsx_children" | "markup" | "line_comment" | "comment" | "string" | "unknown";

export interface LineStates {
  /** The state before each line's first character. */
  start: LineState[];
  /** The state after each line's last character. */
  end: LineState[];
  /** Whether each line ends with a backslash that joins the next line to it: no comment line may go between. */
  continued: boolean[];
}

interface Clike {
  lineComments: readonly string[];
  /** Quotes of strings that end with their line unless a backslash continues them. */
  quotes: string;
  /** `"""` (and `'''`) strings and text blocks, which span lines. */
  triple?: boolean;
  /** JavaScript: template literals with `${}`, regular expressions; with `jsx`, JSX elements. */
  js?: boolean;
  jsx?: boolean;
  /** Go's raw strings in backticks, which span lines. */
  rawBacktick?: boolean;
  /** C#'s verbatim strings, `@"..."` with `""` inside, which span lines. */
  verbatim?: boolean;
  /** Heredocs, `<<EOT` or `<<-EOT`: they end at the line that is their word alone. */
  heredoc?: boolean;
  /** A backslash at the end of a line joins the next line to it. */
  continuation?: boolean;
}

const C: Clike = { lineComments: ["//"], quotes: "\"'" };
const HCL: Clike = { lineComments: ["#", "//"], quotes: "\"", heredoc: true };
const LEXERS: Record<string, Clike | "yaml" | "dockerfile" | "php"> = {
  javascript: { ...C, js: true, jsx: true },
  javascriptreact: { ...C, js: true, jsx: true },
  typescript: { ...C, js: true },
  typescriptreact: { ...C, js: true, jsx: true },
  java: { ...C, triple: true },
  scala: { ...C, triple: true },
  go: { ...C, rawBacktick: true },
  csharp: { ...C, triple: true, verbatim: true },
  python: { lineComments: ["#"], quotes: "\"'", triple: true, continuation: true },
  terraform: HCL, hcl: HCL,
  yaml: "yaml", dockercompose: "yaml", "github-actions-workflow": "yaml", "azure-pipelines": "yaml",
  dockerfile: "dockerfile",
  php: "php",
};

/** The editor language ids this follows. */
export const LEXED_LANGUAGES: readonly string[] = Object.keys(LEXERS);

/** The states of every line of `lines` (without their line endings) in the language, or null for a language this does not follow. */
export function lineStates(languageId: string, lines: readonly string[]): LineStates | null {
  const l = Object.hasOwn(LEXERS, languageId) ? LEXERS[languageId] : undefined;
  if (!l) return null;
  const clean = lines.map((t) => t.replace(/\r$/, ""));
  if (l === "yaml") return yamlStates(clean);
  if (l === "dockerfile") return dockerStates(clean);
  if (l === "php") return phpStates(clean);
  return clikeStates(clean, l);
}

// A `/` or `<` after one of these starts a regular expression or a JSX element; after anything else it is an operator.
const EXPRESSION_START = /(?:^|[=(,:[!&|?{};+\-*%<>~^]|\b(?:return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await|default))$/;

type Ctx = { k: "js"; depth: number; close: "tpl" | "kids" | "tag" | null } | { k: "tpl" } | { k: "tag" } | { k: "kids" };

function clikeStates(lines: readonly string[], o: Clike): LineStates {
  const start: LineState[] = [], end: LineState[] = [], continued: boolean[] = [];
  const stack: Ctx[] = [{ k: "js", depth: 0, close: null }];
  let block = false, unknown = false;
  let open: { close: string; escape: "backslash" | "double" | "none"; multi: boolean } | null = null;
  let heredoc: { word: string; indent: boolean } | null = null;
  /** The last token before the place being read: an identifier or number, or one character of punctuation. */
  let last = "";
  const state = (): LineState => {
    if (unknown) return "unknown";
    if (block) return "comment";
    if (open || heredoc) return "string";
    const top = stack.at(-1)!;
    return top.k === "js" ? "code" : top.k === "tpl" ? "string" : top.k === "kids" ? "jsx_children" : "unknown";
  };

  for (const line of lines) {
    start.push(state());
    if (heredoc && !unknown) {
      if ((heredoc.indent ? line.trim() : line) === heredoc.word) heredoc = null;
      end.push(state()); continued.push(false); continue;
    }
    let lineComment = false;
    for (let i = 0; i < line.length && !unknown; i++) {
      const c = line[i]!, two = line.slice(i, i + 2);
      if (block) { const e = line.indexOf("*/", i); if (e < 0) break; block = false; i = e + 1; continue; }
      if (open) {
        if (open.escape === "backslash" && c === "\\") { i++; continue; }
        if (line.startsWith(open.close, i)) {
          if (open.escape === "double" && line.startsWith(open.close + open.close, i)) { i += open.close.length * 2 - 1; continue; }
          i += open.close.length - 1; open = null; last = "x";
        }
        continue;
      }
      const top = stack.at(-1)!;
      if (top.k === "tpl") {
        if (c === "\\") i++;
        else if (c === "`") { stack.pop(); last = "x"; }
        else if (two === "${") { stack.push({ k: "js", depth: 0, close: "tpl" }); i++; last = ""; }
        continue;
      }
      if (top.k === "kids") {
        if (c === "{") { stack.push({ k: "js", depth: 0, close: "kids" }); last = ""; }
        else if (two === "</") { const e = line.indexOf(">", i); if (e < 0) { unknown = true; break; } stack.pop(); i = e; last = "x"; }
        else if (c === "<") { if (line[i + 1] === ">") { stack.push({ k: "kids" }); i++; } else stack.push({ k: "tag" }); }
        continue;
      }
      if (top.k === "tag") {
        if (c === "\"" || c === "'") { const e = line.indexOf(c, i + 1); if (e < 0) { unknown = true; break; } i = e; }
        else if (c === "{") { stack.push({ k: "js", depth: 0, close: "tag" }); last = ""; }
        else if (two === "/>") { stack.pop(); i++; last = "x"; }
        else if (c === ">") { stack.pop(); stack.push({ k: "kids" }); }
        continue;
      }
      // Code.
      if (o.lineComments.some((m) => line.startsWith(m, i))) { lineComment = true; break; }
      if (two === "/*" && o.lineComments.includes("//")) { block = true; i++; continue; }
      if (o.triple && (line.startsWith("\"\"\"", i) || line.startsWith("'''", i))) { open = { close: line.slice(i, i + 3), escape: o.verbatim ? "none" : "backslash", multi: true }; i += 2; continue; }
      if (o.verbatim && (two === "@\"" || line.startsWith("$@\"", i) || line.startsWith("@$\"", i))) { open = { close: "\"", escape: "double", multi: true }; i += two === "@\"" ? 1 : 2; continue; }
      if (o.quotes.includes(c)) { open = { close: c, escape: "backslash", multi: false }; continue; }
      if (o.js && c === "`") { stack.push({ k: "tpl" }); continue; }
      if (o.rawBacktick && c === "`") { open = { close: "`", escape: "none", multi: true }; continue; }
      if (o.heredoc && two === "<<") {
        const m = /^<<([-~])?"?([A-Za-z_]\w*)"?/.exec(line.slice(i));
        if (m) { heredoc = { word: m[2]!, indent: m[1] !== undefined }; i += m[0].length - 1; continue; }
      }
      if (o.js && c === "/" && EXPRESSION_START.test(last)) {
        let j = i + 1, inClass = false;
        for (; j < line.length; j++) { const d = line[j]; if (d === "\\") j++; else if (d === "[") inClass = true; else if (d === "]") inClass = false; else if (d === "/" && !inClass) break; }
        if (j >= line.length) { unknown = true; break; }
        i = j; last = "x"; continue;
      }
      if (o.jsx && c === "<" && EXPRESSION_START.test(last) && /[A-Za-z>]/.test(line[i + 1] ?? "")) {
        if (line[i + 1] === ">") { stack.push({ k: "kids" }); i++; } else stack.push({ k: "tag" });
        continue;
      }
      if (c === "{" && top.k === "js") top.depth++;
      else if (c === "}" && top.k === "js") {
        if (top.depth > 0) top.depth--;
        else if (top.close) { stack.pop(); last = top.close === "tpl" ? "" : "x"; continue; }
        else { unknown = true; break; }
      }
      if (!/\s/.test(c)) last = /[\w$]/.test(c) && /[\w$]$/.test(last) ? last + c : c;
    }
    // A string that does not span lines ends with its line, unless a backslash continues it.
    if (open && !open.multi && !line.endsWith("\\")) { open = null; last = "x"; }
    end.push(lineComment && !unknown ? "line_comment" : state());
    continued.push(!!o.continuation && !lineComment && !open && !block && line.endsWith("\\"));
  }
  return { start, end, continued };
}

const indentOf = (s: string) => /^ */.exec(s)![0].length;

/**
 * YAML: block scalars (`|`, `>`) by their indentation, quoted scalars and flow collections over several lines, and a plain
 * value that goes on over deeper lines (a comment line would cut it: "unknown").
 */
function yamlStates(lines: readonly string[]): LineStates {
  const start: LineState[] = [], end: LineState[] = [], continued: boolean[] = [];
  let scalar: number | null = null; // a block scalar's lines are deeper than this
  let quote: string | null = null;
  let flow = 0;
  let plain: number | null = null; // the last line's value was a plain scalar at this indentation: a deeper line goes on with it
  for (const line of lines) {
    const blank = line.trim() === "";
    if (scalar !== null && (blank || indentOf(line) > scalar)) { start.push("string"); end.push("string"); continued.push(false); continue; }
    scalar = null;
    const comment = /^\s*#/.test(line);
    const deeper = !blank && !comment && plain !== null && indentOf(line) > plain;
    start.push(quote !== null ? "string" : flow > 0 || deeper ? "unknown" : "code");
    let lineComment = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i]!;
      if (quote !== null) {
        if (quote === "'" && c === "'" && line[i + 1] === "'") { i++; continue; }
        if (quote === "\"" && c === "\\") { i++; continue; }
        if (c === quote) quote = null;
        continue;
      }
      if (c === "#" && (i === 0 || /\s/.test(line[i - 1]!))) { lineComment = true; break; }
      if ((c === "\"" || c === "'") && (i === 0 || /[\s:[{,]/.test(line[i - 1]!))) quote = c;
      else if (c === "[" || c === "{") flow++;
      else if ((c === "]" || c === "}") && flow > 0) flow--;
    }
    end.push(quote !== null ? "string" : lineComment ? "line_comment" : flow > 0 || deeper ? "unknown" : "code");
    continued.push(false);
    if (blank || comment || deeper || quote !== null || flow > 0) continue;
    const value = line.replace(/\s+#.*$/, "").trimEnd();
    const lead = /^(\s*(?:-\s+)*)/.exec(value)![1]!; // the indentation with the dashes of list items
    const rest = value.slice(lead.length);
    if (/(?:^|[\s:])[|>][0-9+-]*$/.test(value)) {
      // `key: |` is deeper than the key; `- |` deeper than its dash.
      scalar = /^[|>]/.test(rest) ? lead.trimEnd().length - 1 : lead.length;
      plain = null;
    } else {
      // A key with no value, a list dash alone, or an anchor or tag only: a block follows, not a plain value. A key's value
      // goes on in lines deeper than the key; a list item's own value in lines deeper than its dash.
      const opens = rest === "" || /:$/.test(rest) || /:\s+[&!]\S*$/.test(rest) || /^[&!]\S*$/.test(rest);
      const keyed = /^(?:"[^"]*"|'[^']*'|[^\s"'#][^:#]*?):\s/.test(rest);
      plain = opens ? null : keyed ? lead.length : indentOf(line);
    }
  }
  return { start, end, continued };
}

/**
 * PHP: the file is the page's HTML until `<?php` or `<?=`, and again after `?>`, which also ends a `//` or `#` comment (a
 * brace left open in between stays open). Strings in either quote and in backticks go on over lines, with code in `{$ }`
 * and `${ }` inside double quotes and backticks; a heredoc or nowdoc ends at the line that starts with its word, and the
 * code goes on after the word. `#[` opens an attribute, not a comment. A short open tag (`<?`, also `<?xml`, which is the
 * page's text only while short tags are off) and the data after `__halt_compiler` are not followed.
 */
function phpStates(lines: readonly string[]): LineStates {
  const start: LineState[] = [], end: LineState[] = [], continued: boolean[] = [];
  /** Double-quoted strings and backticks, and the code in `{$ }` inside them, over the file's own code. */
  const stack: Array<{ k: "quote"; q: string } | { k: "code"; depth: number }> = [];
  let html = true, block = false, single = false, unknown = false;
  let heredoc: string | null = null;
  const state = (): LineState => (unknown ? "unknown" : html ? "markup" : block ? "comment" : single || heredoc !== null || stack.length > 0 ? "string" : "code");
  for (const line of lines) {
    start.push(state());
    let i = 0, lineComment = false;
    if (heredoc !== null && !unknown) {
      const indent = /^[ \t]*/.exec(line)![0].length;
      if (!line.startsWith(heredoc, indent) || /[\w\x80-\uffff]/.test(line.charAt(indent + heredoc.length))) { end.push(state()); continued.push(false); continue; }
      i = indent + heredoc.length;
      heredoc = null;
    }
    for (; i < line.length && !unknown; i++) {
      const c = line[i]!, two = line.slice(i, i + 2);
      if (html) {
        const at = line.indexOf("<?", i);
        if (at < 0) break;
        const tag = /^<\?(?:php(?=\s|$)|=)/i.exec(line.slice(at, at + 6));
        if (!tag) { unknown = true; break; }
        html = false; i = at + tag[0].length - 1; continue;
      }
      if (block) { const e = line.indexOf("*/", i); if (e < 0) break; block = false; i = e + 1; continue; }
      if (single) { if (c === "\\") i++; else if (c === "'") single = false; continue; }
      const top = stack.at(-1);
      if (top?.k === "quote") {
        if (c === "\\") i++;
        else if (c === top.q) stack.pop();
        else if (two === "{$" || two === "${") { stack.push({ k: "code", depth: 0 }); i++; }
        continue;
      }
      // Code: the file's own, or inside `{$ }`, where a `?>` cannot be followed.
      if (two === "?>") { if (top) { unknown = true; break; } html = true; i++; continue; }
      if (two === "//" || (c === "#" && line[i + 1] !== "[")) {
        const e = line.indexOf("?>", i);
        if (e < 0) { lineComment = true; break; }
        if (top) { unknown = true; break; }
        html = true; i = e + 1; continue;
      }
      if (two === "/*") { block = true; i++; continue; }
      if (c === "'") { single = true; continue; }
      if (c === "\"" || c === "`") { stack.push({ k: "quote", q: c }); continue; }
      if (line.startsWith("<<<", i)) {
        const m = /^<<<[ \t]*(["']?)([A-Za-z_\x80-\uffff][\w\x80-\uffff]*)\1$/.exec(line.slice(i));
        if (!m) { unknown = true; break; }
        heredoc = m[2]!;
        break;
      }
      if (c === "_" && line.slice(i, i + 15).toLowerCase() === "__halt_compiler") { unknown = true; break; }
      if (top && c === "{") top.depth++;
      else if (top && c === "}") { if (top.depth > 0) top.depth--; else stack.pop(); }
    }
    end.push(lineComment && !unknown ? "line_comment" : state());
    continued.push(false);
  }
  return { start, end, continued };
}

/** Dockerfile: a `#` comment is a whole line; heredocs (`<<EOF`) and lines joined with a backslash. */
function dockerStates(lines: readonly string[]): LineStates {
  const start: LineState[] = [], end: LineState[] = [], continued: boolean[] = [];
  // Another escape character (a parser directive) changes how lines join: not followed.
  const unknown = lines.slice(0, 5).some((t) => /^\s*#\s*escape\s*=/i.test(t));
  let heredoc: string | null = null;
  for (const line of lines) {
    if (unknown) { start.push("unknown"); end.push("unknown"); continued.push(false); continue; }
    start.push(heredoc ? "string" : "code");
    if (heredoc) { if (line.trim() === heredoc) heredoc = null; end.push(heredoc ? "string" : "code"); continued.push(false); continue; }
    const comment = /^\s*#/.test(line);
    const m = comment ? null : /<<-?["']?([A-Za-z_]\w*)["']?/.exec(line);
    if (m) heredoc = m[1]!;
    // A `#` after the start of a line is part of the instruction: a comment is never added to the end of a line here.
    end.push(heredoc ? "string" : comment ? "line_comment" : "unknown");
    continued.push(!comment && /\\\s*$/.test(line));
  }
  return { start, end, continued };
}
