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
    for (const id of ["typescript", "javascript", "typescriptreact", "javascriptreact", "java", "go", "csharp", "scala", "php"]) {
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
    for (const id of ["json", "plaintext", "csv", "unknown-language", "rust", "kotlin", "sql", "html", "xml", "ruby", "shellscript", "markdown", "blade", "smarty", "constructor", "__proto__"]) assert.equal(commentStyleOf(id), null, id);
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
  it("cannot end PHP's code: a ?> ends a // comment and everything after it is page output", () => {
    assert.equal(cleanReason("fine ?> <b>shown</b>", line), "fine ? > <b>shown</b>");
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

  describe("in PHP", () => {
    const php = (text: string, at: number, marker?: string) => place("php", text, at, marker);
    const html = /in the page's HTML/;
    it("is a // line inside the PHP code, never on a line of the page's HTML", () => {
      assert.deepEqual(edit(php("<?php\n\n  $db->query($sql);", 2)), { line: 2, replace: false, text: "  // nosemgrep: rule-b -- only test data\n", how: "above" });
      refused(php("<?php eval($x);", 0), html);
      const page = "<!doctype html>\n<html>\n<body>\n  <p><?= $_GET['q'] ?></p>\n  # not a comment: text on the page\n  <?php echo $_GET['q']; ?>\n</body>";
      for (let at = 0; at < 7; at++) refused(php(page, at), html);
      refused(php("#!/usr/bin/env php\n<?php\neval($argv[1]);", 1), html); // a script's #! line is not PHP code
      assert.equal(edit(php("#!/usr/bin/env php\n<?php\neval($argv[1]);", 2)).how, "above");
    });
    it("follows ?> out of the code and <?php back in, also with an open brace in between", () => {
      const loop = "<?php foreach ($rows as $r) { ?>\n  <td><?php echo $r['name']; ?></td>\n<?php\n  echo $r[$_GET['c']];\n} ?>\n<p>after</p>";
      refused(php(loop, 1), html);
      refused(php(loop, 2), html);
      assert.equal(edit(php(loop, 3)).text, "  // nosemgrep: rule-b -- only test data\n");
      refused(php(loop, 5), html);
      refused(php("<?php\n// see ?> this ends the code\neval($x);", 2), html); // a ?> ends a // comment and the code
      refused(php("<?php\n# see ?>\neval($x);", 2), html); // and a # comment
      assert.equal(edit(php("<?php\n$a = \"?>\"; $b = '?>'; /* ?>\n */\neval($x);", 3)).how, "above", "not in a string or a block comment");
    });
    it("is refused inside a string over lines, a heredoc or a nowdoc, and goes on after its closing word", () => {
      const string = /inside a string/;
      const heredoc = "<?php\n$q = <<<SQL\nSELECT * FROM t WHERE id = {$id}\nSQLITE is not the end\nSQL;\n$db->query($q);";
      for (const at of [2, 3, 4]) refused(php(heredoc, at), string);
      assert.equal(edit(php(heredoc, 5)).how, "above");
      const nowdoc = "<?php\nfunction q() {\n    return <<<'EOT'\n        it's $not \"code\" ?>\n        EOT . \"x\n        y\";\n}\nrun(q());";
      for (const at of [3, 4, 5]) refused(php(nowdoc, at), string);
      assert.equal(edit(php(nowdoc, 7)).how, "above", "an indented closing word, then a string that goes on, is followed");
      assert.equal(edit(php("<?php\n$q = <<<\"A\"\n  a\n  A;\nrun($q);", 4)).how, "above");
      refused(php("<?php\n$s = 'it\\'s\nmore';\neval($x);", 2), string);
      refused(php("<?php\n$s = \"a {$row[\"k\"]}\nb\";\neval($x);", 2), string);
      assert.equal(edit(php("<?php\n$s = \"{$row[\"name\"]} and ${a} and {$o->f('}')}\";\neval($x);", 2)).how, "above", "braces and quotes inside {$...}");
      assert.equal(edit(php("<?php\n$s = \"{$a['\"']} and ${b[\"}\"]} and {$o->{$p}['\"']}\";\neval($x);", 2)).how, "above", "a quote inside {$...} does not end the string");
      refused(php("<?php\n$out = `ls\n$dir`;\neval($x);", 2), string);
    });
    it("reads #[ as an attribute and # as a comment", () => {
      assert.deepEqual(edit(php("<?php\nclass A {\n    #[Route('/a#b', methods: ['GET'])]\n    public function show($id) { return eval($id); }\n}", 3)), { line: 3, replace: false, text: "    // nosemgrep: rule-b -- only test data\n", how: "above" });
      refused(php("<?php\n#[Text('first\nsecond')]\nfunction f() {}", 2), /inside a string/);
      assert.equal(edit(php("<?php\n# it's a comment, not a string\neval($x);", 2)).how, "above");
      assert.equal(edit(php("<?php\n# nosemgrep: rule-a\neval($x);", 2)).text, "# nosemgrep: rule-a, rule-b -- rule-b: only test data");
      assert.equal(edit(php("<?php\n/** @var string */\neval($x);", 2)).how, "above");
    });
    it("goes at the end of the line under a PHP tool's directive, and only while the line ends in PHP code", () => {
      for (const directive of ["// @phpstan-ignore-next-line", "// phpcs:ignore Generic.PHP.ForbiddenFunctions", "/** @psalm-suppress TaintedSql */"]) {
        assert.equal(edit(php(`<?php\n${directive}\n$db->query($q);`, 2)).text, "$db->query($q); // nosemgrep: rule-b -- only test data", directive);
      }
      refused(php("<?php\n// phpcs:ignore\neval($x); ?>", 2), /another tool's directive/);
    });
    it("is refused where the lexer cannot tell: a short open tag, data after __halt_compiler", () => {
      const cannot = /cannot tell safely/;
      refused(php("<?xml version=\"1.0\"?>\n<?php\neval($x);", 2), cannot);
      refused(php("<? eval($x);\n?>\n<?php\neval($x);", 3), cannot);
      refused(php("<?php\n__halt_compiler();\ndata", 2), cannot);
    });
    it("keeps the reason from ending the code", () => {
      const r = placeSuppression({ languageId: "php", lines: ["<?php", "eval($x);"], at: 1, marker: "nosemgrep: rule-b", reason: "safe ?> here", eol: "\n" });
      assert.ok(r.ok && !r.edit.text.includes("?>"), JSON.stringify(r));
    });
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
