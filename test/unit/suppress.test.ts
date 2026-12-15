import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { checkSuppressionReason, cleanReason, commentStyleOf, hasMarker, markerFor, REASON_MAX, suppressionInsert, type CommentStyle } from "../../src/core/suppress.ts";

const insert = (languageId: string, marker: string, reason: string, lineText = "    run(x)", eol: "\n" | "\r\n" = "\n") => {
  const style = commentStyleOf(languageId);
  assert.ok(style, languageId);
  const r = suppressionInsert({ style, marker, reason, lineText, eol });
  assert.ok(r.ok, languageId);
  return r.text;
};

describe("the comment above a finding", () => {
  it("is written with //", () => {
    for (const id of ["typescript", "javascript", "java", "go", "csharp", "rust", "php", "kotlin"]) {
      assert.equal(insert(id, "nosemgrep: rule.id", "input is a constant here"), "    // nosemgrep: rule.id -- input is a constant here\n", id);
    }
  });
  it("is written with #", () => {
    for (const id of ["python", "ruby", "shellscript", "yaml", "dockerfile", "terraform", "powershell"]) {
      assert.equal(insert(id, "nosemgrep: rule.id", "only in tests", "  x = 1"), "  # nosemgrep: rule.id -- only in tests\n", id);
    }
    assert.equal(insert("terraform", "trivy:ignore:AVD-AWS-0086", "public by design", "resource \"aws_s3_bucket\" \"site\" {"), "# trivy:ignore:AVD-AWS-0086 -- public by design\n");
  });
  it("is written with --", () => {
    assert.equal(insert("sql", "nosemgrep: rule.id", "read only view", "SELECT 1"), "-- nosemgrep: rule.id -- read only view\n");
    assert.equal(insert("lua", "nosemgrep: r", "fine", "\tlocal x"), "\t-- nosemgrep: r -- fine\n");
  });
  it("is written as <!-- --> in HTML, and in XML with no -- inside the comment", () => {
    assert.equal(insert("html", "nosemgrep: rule.id", "static page", "  <a href=x>"), "  <!-- nosemgrep: rule.id -- static page -->\n");
    assert.equal(insert("xml", "nosemgrep: rule.id", "a -- b --> c", "<bean/>"), "<!-- nosemgrep: rule.id - a - b -> c -->\n");
    const style = commentStyleOf("xml")!;
    assert.deepEqual(suppressionInsert({ style, marker: "nosemgrep: a--b", reason: "x", lineText: "", eol: "\n" }).ok, false);
  });
  it("keeps the file's own line ending and the line's indent, with tabs and CRLF", () => {
    assert.equal(insert("python", "nosemgrep: r", "ok", "\t\tcall()\r", "\r\n"), "\t\t# nosemgrep: r -- ok\r\n");
    assert.equal(insert("typescript", "nosemgrep: r", "ok", "", "\r\n"), "// nosemgrep: r -- ok\r\n");
  });
  it("is not offered for a file with no comment form", () => {
    for (const id of ["json", "plaintext", "csv", "unknown-language"]) assert.equal(commentStyleOf(id), null, id);
  });
});

describe("the reason in the comment", () => {
  const line: CommentStyle = { open: "//", close: "", sep: "--" };
  it("is required and short", () => {
    assert.ok(checkSuppressionReason(""));
    assert.ok(checkSuppressionReason("   "));
    assert.equal(checkSuppressionReason("fine"), undefined);
    assert.ok(checkSuppressionReason("x".repeat(REASON_MAX + 1)));
  });
  it("cannot break out of the comment: no line break of any kind", () => {
    for (const brk of ["\n", "\r", "\r\n", " ", " ", "\u0085", "\u000b", "\u000c"]) {
      const t = cleanReason(`one${brk}two`, line);
      assert.equal(t, "one two", JSON.stringify(brk));
    }
    assert.equal(cleanReason("a‮b​c", line), "a b c", "no direction or invisible characters");
    assert.equal(cleanReason("  many    spaces  ", line), "many spaces");
  });
  it("cannot close an HTML comment", () => {
    const html = commentStyleOf("html")!;
    assert.equal(cleanReason("x --> <script>", html), "x -> <script>");
    const r = suppressionInsert({ style: html, marker: "nosemgrep: r", reason: "x --> y", lineText: "", eol: "\n" });
    assert.ok(r.ok && r.text.indexOf("-->") === r.text.lastIndexOf("-->"));
  });
  it("that is empty after cleaning adds nothing", () => {
    assert.equal(suppressionInsert({ style: line, marker: "nosemgrep: r", reason: "​\n", lineText: "", eol: "\n" }).ok, false);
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
