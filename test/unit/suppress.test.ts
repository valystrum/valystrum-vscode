import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { LEXED_LANGUAGES, lineStates } from "../../src/core/lexical.ts";
import { anchorProblem, checkSuppressionReason, cleanReason, commentStyleOf, hasMarker, JSX_COMMENT, markerFor, placeSuppression, REASON_MAX, suppressionInsert, type CommentStyle } from "../../src/core/suppress.ts";

const insert = (languageId: string, marker: string, reason: string, lineText = "    run(x)", eol: "\n" | "\r\n" = "\n") => {
  const style = commentStyleOf(languageId);
  assert.ok(style, languageId);
  const r = suppressionInsert({ style, marker, reason, lineText, eol });
  assert.ok(r.ok, languageId);
  return r.text;
};

describe("the comment above a finding", () => {
  it("is written with // in the languages with rules that use it", () => {
    for (const id of ["typescript", "javascript", "typescriptreact", "javascriptreact", "java", "go", "csharp", "scala"]) {
      assert.equal(insert(id, "nosemgrep: rule.id", "input is a constant here"), "    // nosemgrep: rule.id -- input is a constant here\n", id);
    }
  });
  it("is written with # in Python and infrastructure code", () => {
    for (const id of ["python", "yaml", "dockercompose", "github-actions-workflow", "dockerfile", "terraform", "hcl"]) {
      assert.equal(insert(id, "nosemgrep: rule.id", "only in tests", "  x = 1"), "  # nosemgrep: rule.id -- only in tests\n", id);
    }
    assert.equal(insert("terraform", "trivy:ignore:AVD-AWS-0086", "public by design", "resource \"aws_s3_bucket\" \"site\" {"), "# trivy:ignore:AVD-AWS-0086 -- public by design\n");
  });
  it("keeps the file's own line ending and the line's indent, with tabs and CRLF", () => {
    assert.equal(insert("python", "nosemgrep: r", "ok", "\t\tcall()\r", "\r\n"), "\t\t# nosemgrep: r -- ok\r\n");
    assert.equal(insert("typescript", "nosemgrep: r", "ok", "", "\r\n"), "// nosemgrep: r -- ok\r\n");
  });
  it("is not written in a file with no comment form, or of a language the checks have no rules for", () => {
    for (const id of ["json", "plaintext", "csv", "unknown-language", "rust", "php", "kotlin", "sql", "html", "xml", "ruby", "shellscript", "markdown", "constructor", "__proto__"]) assert.equal(commentStyleOf(id), null, id);
  });
  it("is written in exactly the languages whose text the extension can read for it", () => {
    assert.deepEqual([...LEXED_LANGUAGES].sort(), LEXED_LANGUAGES.filter((id) => commentStyleOf(id)).sort());
    for (const id of LEXED_LANGUAGES) assert.ok(lineStates(id, ["x"]), id);
  });
});

describe("the reason in the comment", () => {
  const line: CommentStyle = { open: "//", close: "" };
  it("is required and short", () => {
    assert.ok(checkSuppressionReason(""));
    assert.ok(checkSuppressionReason("   "));
    assert.equal(checkSuppressionReason("fine"), undefined);
    assert.ok(checkSuppressionReason("x".repeat(REASON_MAX + 1)));
  });
  it("cannot break out of the comment: no line break of any kind", () => {
    for (const brk of ["\n", "\r", "\r\n", "\u2028", "\u2029", "\u0085", "\u000b", "\u000c"]) {
      const t = cleanReason(`one${brk}two`, line);
      assert.equal(t, "one two", JSON.stringify(brk));
    }
    assert.equal(cleanReason("a\u202eb\u200bc", line), "a b c", "no direction or invisible characters");
    assert.equal(cleanReason("  many    spaces  ", line), "many spaces");
  });
  it("cannot close a JSX comment", () => {
    assert.equal(cleanReason("x */} <script>", JSX_COMMENT), "x * /} <script>");
    const r = suppressionInsert({ style: JSX_COMMENT, marker: "nosemgrep: r", reason: "x */} y", lineText: "", eol: "\n" });
    assert.ok(r.ok && r.text.indexOf("*/") === r.text.lastIndexOf("*/"));
  });
  it("that is empty after cleaning adds nothing", () => {
    assert.equal(suppressionInsert({ style: line, marker: "nosemgrep: r", reason: "\u200b\n", lineText: "", eol: "\n" }).ok, false);
  });
});

describe("where the comment goes", () => {
  const place = (languageId: string, text: string, at: number, marker = "nosemgrep: rule-b") => placeSuppression({ languageId, lines: text.split("\n"), at, marker, reason: "only test data", eol: "\n" });
  const edit = (r: ReturnType<typeof place>) => { assert.ok(r.ok, JSON.stringify(r)); return r.edit; };
  const refused = (r: ReturnType<typeof place>, why: RegExp) => { assert.ok(!r.ok, JSON.stringify(r)); assert.match(r.message, why); };

  it("is a line above the finding's line, with its indent", () => {
    assert.deepEqual(edit(place("typescript", "const a = 1;\n  eval(x);", 1)), { line: 1, replace: false, text: "  // nosemgrep: rule-b -- only test data\n", how: "above" });
  });
  it("is {/* */} between a JSX element's tags, and // where JSX starts in code", () => {
    const tsx = "export const A = () => (\n  <div className=\"a\">\n    <span dangerouslySetInnerHTML={{ __html: html }} />\n    {items.map((i) => <b key={i}>{i}</b>)}\n  </div>\n);";
    assert.equal(edit(place("typescriptreact", tsx, 2)).text, "    {/* nosemgrep: rule-b -- only test data */}\n");
    assert.equal(edit(place("typescriptreact", tsx, 3)).text, "    {/* nosemgrep: rule-b -- only test data */}\n");
    assert.equal(edit(place("typescriptreact", tsx, 1)).text, "  // nosemgrep: rule-b -- only test data\n", "inside the parentheses, before the element: code");
    assert.equal(edit(place("javascript", "function f() {\n  return <p>\n    {html}\n  </p>;\n}", 2)).text, "    {/* nosemgrep: rule-b -- only test data */}\n", "JSX in a .js file");
    assert.equal(edit(place("typescript", "const a = <T>(x);\nfoo(a);", 1)).text, "// nosemgrep: rule-b -- only test data\n", "a cast in .ts is not JSX");
  });
  it("is refused inside a template literal, a triple-quoted string, a text block, a raw string or a YAML block scalar", () => {
    const string = /inside a string/;
    refused(place("typescript", "const q = `\n  SELECT * FROM t WHERE id = ${id}\n`;", 1), string);
    refused(place("javascript", "const q = sql`a ${b} c\n  d ${e}`;", 1), string);
    refused(place("python", "q = \"\"\"\nSELECT {x}\n\"\"\"", 1), string);
    refused(place("java", "String q = \"\"\"\n    SELECT 1\n    \"\"\";", 1), string);
    refused(place("go", "q := `\nSELECT 1\n`", 1), string);
    refused(place("csharp", "var q = @\"\nSELECT \"\"x\"\"\n\";", 1), string);
    refused(place("terraform", "policy = <<EOT\n{\"Effect\": \"Allow\"}\nEOT", 1), string);
    refused(place("dockerfile", "RUN <<EOF\napt-get install -y curl\nEOF", 1), string);
    const yaml = "steps:\n  - run: |\n      echo ${{ github.event.issue.title }}\n\n      echo done\n  - name: x\n    run: >-\n      folded";
    refused(place("yaml", yaml, 2), string);
    refused(place("yaml", yaml, 4), string);
    assert.equal(edit(place("yaml", yaml, 5)).text, "  # nosemgrep: rule-b -- only test data\n", "the block ends where the list goes on");
    refused(place("yaml", yaml, 7), string);
    refused(place("yaml", "- |\n  text\n- next", 1), string);
  });
  it("is refused where the lexer cannot tell: a joined line, a value that goes on, an unbalanced brace, an unknown kind of file", () => {
    const cannot = /cannot tell safely/;
    refused(place("python", "x = a + \\\n    eval(y)", 1), cannot);
    refused(place("dockerfile", "RUN apt-get update && \\\n    apt-get install -y curl", 1), cannot);
    refused(place("yaml", "key: a plain value\n  that goes on", 1), cannot);
    refused(place("yaml", "args: [a,\n  b]", 1), cannot);
    refused(place("typescript", "}\neval(x);", 1), cannot);
    refused(place("typescript", "const r = /unclosed\neval(x);", 1), cannot);
    refused(place("dockerfile", "# escape=`\nFROM x\nRUN a", 2), cannot);
    refused(place("rust", "eval(x);", 0), /does not write comments in this kind of file/);
    refused(place("typescript", "a\nb", 2), /past the end/);
  });
  it("follows strings, comments and regular expressions that look like code", () => {
    assert.equal(edit(place("typescript", "const s = \"/* not a comment\";\nconst r = /[`'\"]/g; // `\neval(x);", 2)).how, "above");
    assert.equal(edit(place("typescript", "/* a\n * block */\nconst a = b / c / d;\neval(x);", 3)).how, "above");
    assert.equal(edit(place("typescript", "const s = `a ${f(`b ${c}`)} d`;\neval(x);", 1)).how, "above");
    assert.equal(edit(place("yaml", "a: &base\n  b: 1\nc: \"x # y\"\nd: 1", 3)).how, "above", "an anchor opens a block; a # in quotes is no comment");
    assert.equal(edit(place("yaml", "- name: x\n  image: y", 1)).how, "above", "the next key of a list item");
  });
  it("adds the rule to a nosemgrep line above, which Opengrep reads as one list, rather than pushing it off", () => {
    assert.deepEqual(edit(place("typescript", "  // nosemgrep: rule-a -- reason a\n  eval(x);", 1)), { line: 0, replace: true, text: "  // nosemgrep: rule-a, rule-b -- reason a; rule-b: only test data", how: "combined" });
    assert.equal(edit(place("python", "# nosemgrep: rule-a\neval(x)", 1)).text, "# nosemgrep: rule-a, rule-b -- rule-b: only test data");
    assert.equal(edit(place("typescriptreact", "const a = (\n  <div>\n    {/* nosemgrep: rule-a -- r */}\n    <span>{x}</span>\n  </div>\n);", 3)).text, "    {/* nosemgrep: rule-a, rule-b -- r; rule-b: only test data */}");
  });
  it("is not added twice: the line above or the line itself already silences it", () => {
    for (const text of ["// nosemgrep\neval(x);", "// nosemgrep: rule-a, rule-b -- why\neval(x);", "eval(x); // nosemgrep: rule-b -- why"]) {
      const r = place("typescript", text, text.split("\n").length - 1);
      assert.ok(!r.ok && r.already, text);
    }
    const r = place("terraform", "# trivy:ignore:AVD-1 -- a\n# trivy:ignore:AVD-2 -- b\nresource \"x\" \"y\" {", 2, "trivy:ignore:AVD-1");
    assert.ok(!r.ok && r.already, "anywhere in Trivy's block of ignore lines");
  });
  it("goes under Trivy lines above, which Trivy reads as one block", () => {
    assert.deepEqual(edit(place("terraform", "# trivy:ignore:AVD-1 -- a\nresource \"x\" \"y\" {", 1, "trivy:ignore:AVD-2")), { line: 1, replace: false, text: "# trivy:ignore:AVD-2 -- only test data\n", how: "above" });
  });
  it("goes at the end of the finding's line under another tool's directive, never between them", () => {
    for (const directive of ["// eslint-disable-next-line no-eval", "// @ts-expect-error: old api", "//go:embed x", "// nolint:gosec", "#pragma warning disable CS0618"]) {
      assert.deepEqual(edit(place("typescript", `  ${directive}\n  eval(x);`, 1)), { line: 1, replace: true, text: "  eval(x); // nosemgrep: rule-b -- only test data", how: "inline" }, directive);
    }
    assert.equal(edit(place("python", "# pylint: disable=eval-used\neval(x)", 1)).text, "eval(x) # nosemgrep: rule-b -- only test data");
    const directive = /another tool's directive/;
    refused(place("typescript", "// eslint-disable-next-line\neval(x); // why", 1), directive);
    refused(place("dockerfile", "# hadolint ignore=DL3008\nRUN apt-get install -y curl", 1), directive);
    refused(place("dockerfile", "# hadolint ignore=DL3008\nRUN apt-get install -y curl", 1, "trivy:ignore:AVD-DS-0029"), directive);
    refused(place("terraform", "# nosemgrep: rule-a\nresource \"x\" \"y\" {", 1, "trivy:ignore:AVD-1"), directive);
    refused(place("yaml", "# yamllint disable-line rule:line-length\nkey: a plain value\n  that goes on", 1), directive);
  });
});

describe("what the scanner reads", () => {
  it("is the scanner's own id for a code finding: the platform's SAST- prefix is taken off", () => {
    assert.deepEqual(markerFor({ kind: "sast", ruleId: "SAST-detect-child-process" }), { ok: true, marker: "nosemgrep: detect-child-process" });
    assert.deepEqual(markerFor({ kind: "sast", ruleId: "javascript.lang.security.x" }), { ok: true, marker: "nosemgrep: javascript.lang.security.x" });
  });
  it("is Trivy's ignore for an infrastructure finding", () => {
    assert.deepEqual(markerFor({ kind: "iac", ruleId: "AVD-AWS-0086" }), { ok: true, marker: "trivy:ignore:AVD-AWS-0086" });
  });
  it("is never written for a secret, or for an id that could carry text into the file", () => {
    assert.equal(markerFor({ kind: "secret", ruleId: "secret.aws" }).ok, false);
    for (const bad of ["SAST-a b", "SAST-x\n// evil", "SAST-a-->", "SAST-", "SAST-'q'", "-x"]) assert.equal(markerFor({ kind: "sast", ruleId: bad }).ok, false, bad);
  });
  it("is seen when the line above already carries it, and not for a longer id", () => {
    assert.equal(hasMarker("  // nosemgrep: rule.id -- fine", "nosemgrep: rule.id"), true);
    assert.equal(hasMarker("  // nosemgrep: rule.id.other -- fine", "nosemgrep: rule.id"), false);
    assert.equal(hasMarker(undefined, "nosemgrep: rule.id"), false);
  });
});

describe("the line the comment is for", () => {
  const lines = ["import x;", "", "eval(input);", ""];
  const preview = { key: "preview:SAST-r:src/a.ts:3", line: 3, moved: false, provenance: { kind: "preview" as const, at: 0, cached: false, ciCommit: null } };
  const ci = { key: "ci:SAST-r:src/a.ts:5", line: 3, moved: false, provenance: { kind: "ci" as const, commitSha: "a".repeat(40), scannedAt: "", branch: "main", otherBranch: false } };
  it("is a check's line as the editor moved it with every edit", () => {
    assert.equal(anchorProblem({ finding: preview, lines }), null);
    assert.match(anchorProblem({ finding: { ...preview, moved: true }, lines })!, /was edited since it was checked/);
  });
  it("is refused past the end of the file, never moved onto the last line", () => {
    assert.match(anchorProblem({ finding: { ...preview, line: 5 }, lines })!, /past the end/);
    assert.match(anchorProblem({ finding: { ...preview, line: 0 }, lines })!, /past the end/);
  });
  it("is a CI finding's line only while its text is the text CI scanned on its own line there", () => {
    const scanned = ["a", "b", "c", "d", "  eval(input);  "];
    assert.equal(anchorProblem({ finding: ci, lines, ciLines: scanned }), null, "CI's line 5 is the editor's line 3 now, white space aside");
    assert.match(anchorProblem({ finding: ci, lines, ciLines: ["a", "b", "c", "d", "eval(other);"] })!, /may not be the one/);
    assert.match(anchorProblem({ finding: ci, lines, ciLines: ["a"] })!, /may not be the one/, "the line is not in CI's text");
    assert.match(anchorProblem({ finding: ci, lines, ciLines: null })!, /may not be the one/, "the commit is not on this machine");
  });
});
