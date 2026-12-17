import { strict as assert } from "node:assert";
import { promises as fsp } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as vscode from "vscode";
import { IDE_BETA } from "../../src/core/contract.ts";
import { firstBytes } from "../../src/vscode/git.ts";
import { test, waitFor } from "./harness.ts";

const STUB = process.env["VALYSTRUM_STUB_URL"]!;
const FIXTURE = process.env["VALYSTRUM_FIXTURE"]!;
/** The fixture's own commit, which the stub's CI scan names: the first seven characters are shown. */
const CI = process.env["VALYSTRUM_FIXTURE_COMMIT"]!.slice(0, 7);
const MARKER = "CONTENT_MARKER_7f3a";

type Found = { key: string; ruleId: string; title: string; file: string; line: number; register: { id: string } | null };
type TestApi = {
  controller: { signedIn: boolean; phase(): { phase: string; text: string; tooltip: string }; scanDocument(d: vscode.TextDocument): Promise<void>; refreshAll(force: boolean): Promise<void>; offers(f: "bom" | "exceptionRequests" | "explain" | "aiInventory" | "cryptoInventory" | "advice" | "gate" | "feedback"): boolean };
  setOpenExternal(fn: (uri: vscode.Uri) => Thenable<boolean>): void;
  setCopy(fn: (text: string) => Thenable<void>): void;
  setPrompts(p: Partial<{
    pickKind(title: string): Thenable<"false_positive" | "accepted_risk" | undefined>;
    askReason(validate: (v: string) => string | undefined): Thenable<string | undefined>;
    notAProblemReason(validate: (v: string) => string | undefined): Thenable<string | undefined>;
    offerAskToClose(): Thenable<boolean>;
    pickAssistant(targets: Array<{ label: string; command: string; takesText: boolean }>): Thenable<{ label: string; command: string; takesText: boolean } | "copy" | undefined>;
    pickFeedbackReason(): Thenable<"not_a_problem" | "advice_wrong" | "advice_unclear" | "other" | undefined>;
    feedbackNote(validate: (v: string) => string | undefined, value?: string): Thenable<string | undefined>;
  }>): void;
  explanation(): string | null;
  recommendation(): string | null;
  ageSession(): void;
  organisation(): { id: string; slug: string; name: string } | null;
  ownSession(): Promise<string | undefined>;
  useSignInPart(p: { session(baseUrl: string): Promise<{ id: string; accessToken: string } | undefined>; allow(baseUrl: string): Promise<{ id: string; accessToken: string } | undefined> }): void;
  mcpAvailable(): boolean;
  mcpEnabled(): boolean;
  stateDump(): string;
  folders(): Array<{ verdict: { kind: string; blocking?: Found[]; older?: number; why?: string } | null; repo: { state: { kind: string }; name: string | null; all(min: string, quiet: boolean): Found[] }; requests: { requests: Array<{ id: string; state: string; findingId: string; decisions: unknown[] }> }; inventory: { loaded: boolean; truncated: boolean; items: Array<{ kind: string; name: string }> }; crypto: { items: unknown[]; loaded: boolean } }>;
  /** The side panel's tree, as the editor asks it. */
  panel(): { getChildren(n?: Node): Node[]; getTreeItem(n: Node): vscode.TreeItem };
  /** The status bar's "Will my PR pass?" item. */
  gateItem(): { text: string; tooltip: string | vscode.MarkdownString | undefined };
  /** A fresh budget for the agent tool's checks, so each test starts from none. */
  resetAgentBudget(): void;
  /** The commands the How to fix page may run now. */
  recommendationCommands(): unknown;
};
/** A node of the side panel, as the tree hands it out. */
type Node = { t: string; severity?: string; label?: string; finding?: Found };
let api: TestApi;
/** The sign-in part's test hooks: it runs in the same (local) extension host here. */
type SignInApi = {
  setOpenExternal(fn: (uri: vscode.Uri) => Thenable<boolean>): void;
  session(): Promise<{ tokens: { accessToken: string; refreshToken: string }; baseUrl: string } | null>;
  handOut(scopes?: string[]): Promise<Array<{ id: string; accessToken: string; account: { label: string }; scopes: string[] }>>;
  lockDir(): string;
  stateDump(): string;
};
let signin: SignInApi;

// The stub logs request bodies of several shapes: tests read the fields they expect.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
interface Log { method: string; path: string; query: Record<string, string>; bearer: boolean; contract: string | null; client: string | null; body?: any }
const control = async (path: string, body?: unknown) => (await fetch(`${STUB}/__stub/${path}`, { method: body === undefined ? "GET" : "POST", body: body === undefined ? undefined : JSON.stringify(body) })).json();
const log = async (): Promise<Log[]> => (await control("log")) as Log[];
const calls = async (path: string) => (await log()).filter((l) => l.path === path);
const file = (rel: string) => vscode.Uri.file(join(FIXTURE, ...rel.split("/")));
const diags = (rel: string, source = "Valystrum") => vscode.languages.getDiagnostics(file(rel)).filter((d) => d.source === source);
const phase = () => api.controller.phase();

test("the extension activates in a trusted workspace and registers its commands", async () => {
  const ext = vscode.extensions.getExtension("valystrum.valystrum")!;
  assert.ok(ext, "extension found");
  api = (await ext.activate() as { test(): TestApi }).test();
  const part = vscode.extensions.getExtension("valystrum.valystrum-sign-in")!;
  assert.ok(part, "the sign-in part is installed with it");
  assert.deepEqual(part.packageJSON.extensionKind, ["ui"], "the sign-in part runs on the person's own machine");
  assert.deepEqual(ext.packageJSON.extensionDependencies, ["valystrum.valystrum-sign-in"]);
  signin = (await part.activate() as { test(): SignInApi }).test();
  // The editor asks the person, in a dialog, before the main extension may use the sign-in part's session, and keeps
  // the answer; a test run refuses every dialog and keeps the editor's storage in memory, so it cannot be answered or
  // seeded. The main extension here takes the same hand-out the editor passes on (the provider's getSessions) directly;
  // the test "only the sign-in part keeps the session" shows the editor itself refuses it before consent, and the
  // dialog is on the manual checklist (docs/remote-windows-checklist.md).
  const handed = async (baseUrl: string) => (await signin.handOut([baseUrl]))[0];
  api.useSignInPart({ session: handed, allow: handed });
  const cmds = await vscode.commands.getCommands(true);
  for (const c of ["signIn", "signOut", "chooseOrganisation", "scanFile", "scanChanged", "refresh", "addMcpServer", "openHelp", "signin.signIn", "signin.signOut", "signin.renew"]) assert.ok(cmds.includes(`valystrum.${c}`), c);
});

test("signed out, nothing is read or sent", async () => {
  assert.equal(phase().phase, "signed_out");
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual((await log()).filter((l) => l.path.startsWith("/api/ide")), []);
  assert.equal(diags("src/a.ts").length, 0);
});

test("a refused consent connects nothing", async () => {
  await control("config", { consent: "deny" });
  signin.setOpenExternal(async (uri) => { void fetch(uri.toString(true)); return true; });
  const done = vscode.commands.executeCommand("valystrum.signIn");
  await waitFor("the consent request", async () => (await calls("/oauth/authorize")).length > 0);
  await new Promise((r) => setTimeout(r, 300));
  // the sign-in ends on its own once the browser's answer reaches the loopback
  await Promise.race([done, new Promise((r) => setTimeout(r, 3000))]);
  assert.equal(api.controller.signedIn, false);
  assert.equal(await signin.session(), null);
  await control("config", { consent: "allow" });
});

test("sign-in uses a real loopback redirect and PKCE, and keeps the tokens in secret storage only", async () => {
  await control("config", { packages: { vulnerable: [{ ecosystem: "npm", name: "lodash", version: "4.17.20", advisories: [{ id: "CVE-2021-23337", severity: "high", fixedVersion: "4.17.21", summary: "x", kev: true, epss: 0.123 }] }], unanswered: [] } });
  let seen: URL | undefined;
  signin.setOpenExternal(async (uri) => {
    seen = new URL(uri.toString(true));
    // the person decides "Allow" on the consent page: the stub answers with a redirect to the loopback receiver
    const res = await fetch(uri.toString(true));
    const text = await res.text();
    assert.equal(res.status, 200, `${res.url} -> ${text.replace(/<[^>]+>/g, " ").slice(0, 200)}`);
    assert.match(text, /Connected/);
    return true;
  });
  await vscode.commands.executeCommand("valystrum.signIn");
  await waitFor("being signed in", () => api.controller.signedIn);

  const u = seen!;
  assert.equal(u.pathname, "/oauth/authorize");
  assert.equal(u.searchParams.get("scope"), "ide");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.match(u.searchParams.get("code_challenge")!, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(u.searchParams.get("resource"), `${STUB}/api/ide`);
  assert.match(u.searchParams.get("redirect_uri")!, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);

  const l = await log();
  assert.equal(l.filter((x) => x.path === "/api/oauth/register").length, 1);
  const token = l.find((x) => x.path === "/api/oauth/token")!;
  assert.deepEqual(token.body, { grant_type: "authorization_code", resource: `${STUB}/api/ide`, has_verifier: true });

  const s = await signin.session();
  assert.match(s!.tokens.accessToken, /^vsi_/);
  assert.match(s!.tokens.refreshToken, /^vsir_/);
  for (const dump of [api.stateDump(), signin.stateDump()]) assert.ok(!dump.includes("vsi_") && !dump.includes("vsir_"), "no token in the editor's plain storage");
  assert.ok(!JSON.stringify(vscode.workspace.getConfiguration("valystrum")).includes("vsi_"));
});

test("only the sign-in part keeps the session; the main extension gets the access token alone, through the editor", async () => {
  assert.equal(await api.ownSession(), undefined, "nothing in the main extension's own secret storage");
  const handed = await signin.handOut([STUB]);
  assert.equal(handed.length, 1);
  assert.equal(handed[0]!.accessToken, (await signin.session())!.tokens.accessToken);
  assert.ok(!JSON.stringify(handed).includes("vsir_"), "the handed session has no refresh token");
  assert.deepEqual(await signin.handOut(["https://elsewhere.test"]), [], "no session for an address the settings do not name");
  const token = (await calls("/api/ide/findings")).at(-1)!;
  assert.equal(token.bearer, true);
  assert.match(signin.lockDir(), /valystrum\.valystrum-sign-in/i, "the renewal lock is in the sign-in part's storage on this machine");
  // Through the editor, an extension the person has not allowed gets nothing silently, and asking shows the consent dialog.
  assert.equal(await vscode.authentication.getSession("valystrum", [STUB], { silent: true }), undefined);
  await assert.rejects(Promise.resolve(vscode.authentication.getSession("valystrum", [STUB], { createIfNone: true })), /wants to sign in using Valystrum/);
});

test("the registration is under a neutral name (the platform refuses its own brand), and the loopback returns for both loopback names", async () => {
  const reg = (await calls("/api/oauth/register"))[0]!;
  assert.match(reg.body.client_name, /^Editor extension( \(.+\))?$/);
  assert.doesNotMatch(reg.body.client_name, /valystrum|continuous compliance/i);
  assert.deepEqual(reg.body.redirect_uris, ["http://127.0.0.1/callback", "http://localhost/callback"]);
});

test("the repository is found by the folder's git remote, sent as https without a user name, never by a typed name", async () => {
  const reads = await calls("/api/ide/findings");
  assert.ok(reads.length > 0);
  for (const r of reads) {
    assert.equal(r.query["remote"], "https://github.com/acme/web.git");
    assert.equal(r.query["repo"], undefined);
  }
  assert.equal(api.folders()[0]!.repo.name, "acme/web", "the name comes from the answer");
});

test("the status bar and the panel say which organisation the editor is connected to", async () => {
  await waitFor("the organisation", () => api.organisation() ?? undefined);
  assert.equal(api.organisation()!.name, "Acme BV");
  assert.match(phase().tooltip, /Signed in to Acme BV\./);
  const s = (await calls("/api/ide/session"))[0]!;
  assert.equal(s.contract, "1");
  assert.match(s.client!, /^valystrum-vscode\/\d+\.\d+\.\d+$/);
});

test("the last CI scan's findings are diagnostics: critical and high errors, medium warnings, low information, quiet ones left out", async () => {
  await waitFor("diagnostics of src/a.ts", () => diags("src/a.ts").length === 2);
  const a = diags("src/a.ts");
  const high = a.find((d) => d.code && (typeof d.code === "object" ? d.code.value : d.code) === "SAST-rules_lgpl_javascript_database_rule-node-sqli-injection")!;
  assert.equal(high.severity, vscode.DiagnosticSeverity.Error);
  assert.equal(high.range.start.line, 2);
  assert.equal(high.range.start.character, 0);
  assert.equal(high.range.end.character, 11);
  assert.match(high.message, /SQL injection: User input reaches a query/);
  assert.ok(high.message.includes(`last CI scan, commit ${CI}`), high.message);
  assert.equal(a.find((d) => d.message.startsWith("Weak hash"))!.severity, vscode.DiagnosticSeverity.Warning);
  const b = diags("src/b.ts");
  assert.equal(b.length, 1, "the accepted risk is quiet");
  assert.equal(b[0]!.severity, vscode.DiagnosticSeverity.Information);
  assert.equal(b[0]!.range.start.line, 0);
});

test("hovering a finding shows what the platform knows, and the link back", async () => {
  const hovers = (await vscode.commands.executeCommand("vscode.executeHoverProvider", file("src/a.ts"), new vscode.Position(2, 4))) as vscode.Hover[];
  const text = hovers.flatMap((h) => h.contents.map((c) => (typeof c === "string" ? c : c.value))).join("\n");
  for (const want of ["SQL injection", `last CI scan, commit ${CI}`, "Use a parameterised query", "Asset: web-prod", "Faces the internet", "On 2 attack paths", "Control: A.8.28", "Status: open", "Open in Valystrum", `${STUB}/next/findings/f1`]) {
    assert.ok(text.includes(want.replace(/[.-]/g, (c) => `\\${c}`)) || text.includes(want), `hover has "${want}"`);
  }
});

test("a saved file is sent to be checked after a pause, never at once, and saving does not wait for it", async () => {
  await control("config", { scanFindings: { "src/a.ts": [{ kind: "sast", ruleId: "SAST-rules_lgpl_javascript_database_rule-node-sqli-injection", title: "SQL injection", message: "", severity: "high", line: 4, endLine: 4, column: null, endColumn: null, cwe: "CWE-89", fix: "", suppressed: false, finding: null }] } });
  const doc = await vscode.workspace.openTextDocument(file("src/a.ts"));
  const editor = await vscode.window.showTextDocument(doc);
  await editor.edit((e) => e.insert(new vscode.Position(0, 0), `// ${MARKER}\n`));
  const t0 = Date.now();
  await doc.save();
  const saved = Date.now() - t0;
  assert.equal((await calls("/api/ide/scan")).length, 0, "not at the moment of saving");
  assert.ok(saved < 1000, `saving took ${saved} ms`);
  const scan = await waitFor("the scan request", async () => (await calls("/api/ide/scan"))[0], 10000);
  assert.ok(Date.now() - t0 >= 1200, "waited for the next save");
  assert.equal(scan.body.repo, "acme/web");
  assert.equal(scan.body.branch, "main");
  assert.equal(scan.body.files.length, 1);
  assert.equal(scan.body.files[0].path, "src/a.ts");
  assert.ok(scan.body.files[0].content.includes(MARKER));
  assert.equal(scan.contract, "1");
  assert.match(scan.client!, /^valystrum-vscode\/\d+\.\d+\.\d+/);
  assert.ok(scan.bearer);
});

test("the saved file's findings replace the CI scan's for that file, keeping the platform's context", async () => {
  await waitFor("the saved file's findings", () => diags("src/a.ts").some((d) => /checked from your saved file/.test(d.message)));
  const a = diags("src/a.ts");
  assert.equal(a.length, 1, JSON.stringify(a.map((d) => [d.range.start.line, d.message.slice(0, 80)])));
  assert.ok(a[0]!.message.includes(`checked from your saved file, CI scan commit ${CI}`), a[0]!.message);
  const hovers = (await vscode.commands.executeCommand("vscode.executeHoverProvider", file("src/a.ts"), new vscode.Position(3, 2))) as vscode.Hover[];
  const text = hovers.flatMap((h) => h.contents.map((c) => (typeof c === "string" ? c : c.value))).join("\n");
  assert.ok(text.includes("Status: open") && text.includes("Open in Valystrum"));
});

test("code is sent only to the scan endpoint", async () => {
  for (const l of await log()) {
    if (l.path === "/api/ide/scan") continue;
    assert.ok(!JSON.stringify(l).includes(MARKER), `${l.method} ${l.path} carries code`);
  }
});

test("a secrets file by name is never sent", async () => {
  const uri = file(".env");
  const doc = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(doc);
  await editor.edit((e) => e.insert(new vscode.Position(0, 0), "X=1\n"));
  await doc.save();
  await new Promise((r) => setTimeout(r, 2500));
  assert.ok(!(await log()).some((l) => JSON.stringify(l.body ?? "").includes(".env")));
});

test("Scan this file sends the open file at once", async () => {
  const before = (await calls("/api/ide/scan")).length;
  const doc = await vscode.workspace.openTextDocument(file("src/b.ts"));
  await vscode.window.showTextDocument(doc);
  await vscode.commands.executeCommand("valystrum.scanFile");
  const scans = await waitFor("a scan of b.ts", async () => { const c = await calls("/api/ide/scan"); return c.length > before ? c : undefined; }, 5000);
  assert.deepEqual(scans.at(-1)!.body.files.map((f: { path: string }) => f.path), ["src/b.ts"]);
});

test("Scan changed files sends what git says changed", async () => {
  await fsp.writeFile(join(FIXTURE, "src", "c.ts"), "export const c = 1;\n");
  const before = (await calls("/api/ide/scan")).length;
  await vscode.commands.executeCommand("git.refresh");
  const scans = await waitFor("a scan of c.ts", async () => {
    await vscode.commands.executeCommand("valystrum.scanChanged");
    await new Promise((r) => setTimeout(r, 500));
    const c = await calls("/api/ide/scan");
    return c.length > before && c.some((x) => x.body.files.some((f: { path: string }) => f.path === "src/c.ts")) ? c : undefined;
  }, 12000);
  assert.ok(scans.length > before);
});

test("PHP: a .php file and a script whose #! line names php are sent, a .inc file and another script are not", async () => {
  const php: Record<string, string> = { "src/page.php": "<?php\necho $_GET['q'];\n", "bin/console": "#!/usr/bin/env php\n<?php\nrun($argv);\n" };
  const other: Record<string, string> = { "bin/build": "#!/bin/sh\necho php\n", "bin/big": `#!/bin/sh\n${"x".repeat(1_000_000)}`, "src/legacy.inc": "<?php\neval($x);\n", "wp-config.php": "<?php\ndefine('DB_NAME', 'app');\n" };
  await fsp.mkdir(join(FIXTURE, "bin"), { recursive: true });
  for (const [rel, text] of Object.entries({ ...php, ...other })) await fsp.writeFile(join(FIXTURE, ...rel.split("/")), text);
  const before = (await calls("/api/ide/scan")).length;
  try {
    // The editor reads both as PHP, so Not a problem here writes PHP's comment in them.
    for (const rel of Object.keys(php)) assert.equal((await vscode.workspace.openTextDocument(file(rel))).languageId, "php", rel);
    await vscode.commands.executeCommand("git.refresh");
    const sent = await waitFor("both PHP files sent", async () => {
      await vscode.commands.executeCommand("valystrum.scanChanged");
      await new Promise((r) => setTimeout(r, 500));
      const paths: string[] = (await calls("/api/ide/scan")).slice(before).flatMap((x) => x.body.files.map((f: { path: string }) => f.path));
      return Object.keys(php).every((p) => paths.includes(p)) ? paths : undefined;
    }, 12000);
    for (const rel of Object.keys(other)) assert.ok(!sent.includes(rel), rel);
  } finally {
    await fsp.rm(join(FIXTURE, "bin"), { recursive: true, force: true });
    for (const rel of ["src/page.php", "src/legacy.inc", "wp-config.php"]) await fsp.rm(join(FIXTURE, ...rel.split("/")), { force: true });
    await vscode.commands.executeCommand("git.refresh");
  }
});

test("a file without an extension is read for its first bytes only, and never through a link", async () => {
  const dir = await fsp.mkdtemp(join(tmpdir(), "valystrum-head-"));
  try {
    const big = join(dir, "big");
    await fsp.writeFile(big, `#!/bin/sh\n${"x".repeat(3_000_000)}`);
    assert.equal((await firstBytes(vscode.Uri.file(big), 256))?.length, 256);
    assert.equal(await firstBytes(vscode.Uri.file(dir), 256), null, "a folder");
    assert.equal(await firstBytes(vscode.Uri.file(join(dir, "missing")), 256), null, "a file that is not there");
    // Windows lets only some accounts make a symbolic link: where it cannot be made, there is nothing to check.
    if (await fsp.symlink(big, join(dir, "link")).then(() => true, () => false)) assert.equal(await firstBytes(vscode.Uri.file(join(dir, "link")), 256), null, "a link");
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test("vulnerable packages are underlined on their line, from names and versions only", async () => {
  // (set up before the first sign-in: an answer is remembered for hours, so the first check of this file must already see it)
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file("package.json")));
  const d = await waitFor("a package diagnostic", () => diags("package.json", "Valystrum packages").find((x) => x.message.includes("lodash"))).catch(async (e) => {
    throw new Error(`${e.message}; package calls ${JSON.stringify(await calls("/api/ide/packages/check"))}; diagnostics ${JSON.stringify(vscode.languages.getDiagnostics(file("package.json")).map((x) => [x.source, x.message]))}`);
  });
  assert.equal(d.range.start.line, 2);
  assert.equal(d.severity, vscode.DiagnosticSeverity.Error);
  for (const want of ["fixed in 4.17.21", "KNOWN EXPLOITED (KEV)", "EPSS 12.3%", "CVE-2021-23337"]) assert.ok(d.message.includes(want), want);
  const req = (await calls("/api/ide/packages/check"))[0]!;
  assert.deepEqual(req.body, { packages: [{ ecosystem: "npm", name: "lodash", version: "4.17.20" }] });
});

test("a known exploited package's underline says so", async () => {
  const d = await waitFor("the lodash underline", () => diags("package.json", "Valystrum packages").find((x) => x.message.includes("lodash")));
  assert.match(d.message, /^lodash 4\.17\.20 is vulnerable and known exploited \(CISA KEV\)\. CVE-2021-23337/);
});

test("a file git ignores is not sent when it is saved", async () => {
  const before = (await calls("/api/ide/scan")).length;
  for (const rel of ["src/local.ts", "src/c.ts"]) {
    const doc = await vscode.workspace.openTextDocument(file(rel));
    const editor = await vscode.window.showTextDocument(doc);
    await editor.edit((e) => e.insert(new vscode.Position(0, 0), "// saved\n"));
    await doc.save();
  }
  const sentPaths = async () => (await calls("/api/ide/scan")).slice(before).flatMap((c) => c.body.files.map((f: { path: string }) => f.path));
  // c.ts, saved with it, shows that git answered and the save went through.
  await waitFor("c.ts sent", async () => (await sentPaths()).includes("src/c.ts"), 10000);
  await new Promise((r) => setTimeout(r, 500));
  assert.ok(!(await sentPaths()).includes("src/local.ts"), "the ignored file was never sent");
});

test("a file of another git repository inside the open one is not sent", async () => {
  const before = (await log()).length;
  for (const rel of ["libs/inner/a.ts", "src/c.ts"]) {
    const doc = await vscode.workspace.openTextDocument(file(rel));
    const editor = await vscode.window.showTextDocument(doc);
    await editor.edit((e) => e.insert(new vscode.Position(0, 0), "// saved again\n"));
    await doc.save();
  }
  const sent = async () => (await log()).slice(before).filter((l) => l.path === "/api/ide/scan").flatMap((c) => c.body.files.map((f: { path: string }) => f.path));
  await waitFor("c.ts sent", async () => (await sent()).includes("src/c.ts"), 10000);
  await new Promise((r) => setTimeout(r, 500));
  assert.ok(!(await sent()).some((p: string) => p.startsWith("libs/inner/")), "nothing of the inner repository");
  assert.ok(!JSON.stringify((await log()).slice(before)).includes("INNER_TOKEN"), "its remote's token reached no request");
});

test("package names go only for a manifest of the open repository: never a nested one, an excluded folder or a file outside", async () => {
  const outside = await fsp.mkdtemp(join(tmpdir(), "valystrum-outside-"));
  const manifest = (name: string) => `{\n  "dependencies": {\n    "${name}": "2.0.0"\n  }\n}\n`;
  await fsp.mkdir(join(FIXTURE, "node_modules", "excluded"), { recursive: true });
  await fsp.writeFile(join(FIXTURE, "node_modules", "excluded", "package.json"), manifest("is-excluded"));
  await fsp.writeFile(join(outside, "package.json"), manifest("is-outside"));
  await fsp.mkdir(join(FIXTURE, "apps", "web"), { recursive: true });
  await fsp.writeFile(join(FIXTURE, "apps", "web", "package.json"), manifest("is-checked"));
  const asked = async () => (await calls("/api/ide/packages/check")).flatMap((c) => c.body.packages.map((p: { name: string }) => p.name));
  try {
    for (const uri of [file("libs/inner/package.json"), file("node_modules/excluded/package.json"), vscode.Uri.file(join(outside, "package.json")), file("apps/web/package.json")]) {
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
    }
    // The manifest of the open repository is checked: the gate is open for it.
    await waitFor("apps/web checked", async () => (await asked()).includes("is-checked"), 10000);
    await new Promise((r) => setTimeout(r, 1000));
    const names = await asked();
    for (const n of ["left-pad", "is-excluded", "is-outside"]) assert.ok(!names.includes(n), `${n} was sent`);
  } finally {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await fsp.rm(outside, { recursive: true, force: true });
  }
});

test("Scan changed files sends what is saved on disk, never text typed and not saved", async () => {
  // A new saved text: Scan changed files leaves out a file already checked as it is now, and c.ts was checked above.
  await fsp.appendFile(join(FIXTURE, "src", "c.ts"), "export const d = 2;\n");
  const doc = await vscode.workspace.openTextDocument(file("src/c.ts"));
  const editor = await vscode.window.showTextDocument(doc);
  await editor.edit((e) => e.insert(new vscode.Position(0, 0), "// UNSAVED_7d2e\n"));
  const before = (await calls("/api/ide/scan")).length;
  try {
    const sent = await waitFor("a scan of c.ts", async () => {
      await vscode.commands.executeCommand("valystrum.scanChanged");
      await new Promise((r) => setTimeout(r, 500));
      return (await calls("/api/ide/scan")).slice(before).flatMap((c) => c.body.files as Array<{ path: string; content: string }>).find((f) => f.path === "src/c.ts");
    }, 12000);
    assert.ok(!sent.content.includes("UNSAVED_7d2e"), "the unsaved text was not sent");
    assert.equal(sent.content, await fsp.readFile(join(FIXTURE, "src", "c.ts"), "utf8"));
  } finally {
    await vscode.window.showTextDocument(doc);
    await vscode.commands.executeCommand("workbench.action.files.revert");
  }
});

test("switching checking on save off empties the queue: a file waiting after a busy answer is not sent", async () => {
  const cfg = () => vscode.workspace.getConfiguration("valystrum");
  await control("config", { scanStatus: "delayed" });
  try {
    const before = (await calls("/api/ide/scan")).length;
    const doc = await vscode.workspace.openTextDocument(file("src/c.ts"));
    const editor = await vscode.window.showTextDocument(doc);
    await editor.edit((e) => e.insert(new vscode.Position(0, 0), "// queued\n"));
    await doc.save();
    await waitFor("the first try", async () => (await calls("/api/ide/scan")).length > before, 10000);
    await waitFor("delayed", () => phase().phase === "delayed");
    await cfg().update("scanOnSave", false, vscode.ConfigurationTarget.Global);
    const n = (await calls("/api/ide/scan")).length;
    await new Promise((r) => setTimeout(r, 5000));
    assert.equal((await calls("/api/ide/scan")).length, n, "nothing was sent after switching off");
    assert.notEqual(phase().phase, "delayed", "the status bar no longer says a check is delayed");
  } finally {
    await cfg().update("scanOnSave", undefined, vscode.ConfigurationTarget.Global);
    await control("config", { scanStatus: "ok" });
  }
});

test("an expired access token is renewed once and the call goes through", async () => {
  const before = (await calls("/api/oauth/token")).length;
  await control("expire", {}); // the server stops accepting the token the extension still thinks is fresh
  await vscode.commands.executeCommand("valystrum.refresh");
  await waitFor("a renewal", async () => (await calls("/api/oauth/token")).length === before + 1);
  const grants = (await control("grants")) as Array<{ revoked: boolean }>;
  assert.ok(grants.every((g) => !g.revoked), "the grant was not ended");
  await waitFor("ready again", () => phase().phase === "ready" || phase().phase === "scanning");
});

test("offline: the findings stay, and the status says so", async () => {
  await control("config", { drop: true });
  try {
    await vscode.commands.executeCommand("valystrum.refresh");
    await waitFor("offline", () => phase().phase === "offline");
    assert.match(phase().tooltip, /cannot be reached/);
    assert.ok(diags("src/a.ts").length >= 1, "findings are kept");
  } finally {
    await control("config", { drop: false });
  }
  await vscode.commands.executeCommand("valystrum.refresh");
  await waitFor("back online", () => phase().phase !== "offline");
});

test("a version Valystrum no longer supports says to update, as a sentence", async () => {
  await control("config", { fail: { status: 426, body: { ok: false, error: { code: "update_required", message: "This version of the Valystrum extension is no longer supported. Update the extension in your editor." } } } });
  try {
    await vscode.commands.executeCommand("valystrum.refresh");
    await waitFor("update needed", () => phase().phase === "blocked");
    assert.match(phase().text, /update needed/);
    assert.match(phase().tooltip, /Update the extension in your editor/);
  } finally {
    await control("config", { fail: null });
  }
  await vscode.commands.executeCommand("valystrum.refresh");
  await waitFor("ready again", () => phase().phase !== "blocked");
});

test("a repository Valystrum does not know is said so", async () => {
  await control("config", { knownRepos: [] });
  try {
    await vscode.commands.executeCommand("valystrum.refresh");
    await waitFor("unknown repository", () => phase().phase === "unknown_repository");
    assert.match(phase().tooltip, /no repository of this name/);
    assert.equal(api.folders()[0]!.repo.state.kind, "unknown_repository");
    await waitFor("findings gone", () => diags("src/a.ts").length === 0);
  } finally {
    await control("config", { knownRepos: ["acme/web"] });
  }
  await vscode.commands.executeCommand("valystrum.refresh");
  await waitFor("known again", () => phase().phase === "ready" || phase().phase === "scanning");
});

test("one click registers Valystrum's MCP server, where the editor can", async () => {
  await vscode.commands.executeCommand("valystrum.addMcpServer");
  if (api.mcpAvailable()) assert.equal(api.mcpEnabled(), true);
  else assert.equal(api.mcpEnabled(), false);
  assert.equal(typeof (vscode as unknown as { lm?: { registerMcpServerDefinitionProvider?: unknown } }).lm?.registerMcpServerDefinitionProvider === "function", api.mcpAvailable());
});

test("the beta sentence is the platform's, word for word, in the view and the status bar", async () => {
  const pkg = vscode.extensions.getExtension("valystrum.valystrum")!.packageJSON as { contributes: { viewsWelcome: Array<{ contents: string }> } };
  assert.ok(pkg.contributes.viewsWelcome[0]!.contents.includes(IDE_BETA));
  assert.ok(phase().tooltip.includes(IDE_BETA));
});

test("the bill of materials view is offered, from the findings the editor already holds, and is read only", async () => {
  assert.equal(api.controller.offers("bom"), true);
  const pkg = vscode.extensions.getExtension("valystrum.valystrum")!.packageJSON as { contributes: { views: { valystrum: Array<{ id: string; when?: string }> }; commands: Array<{ command: string }> } };
  assert.equal(pkg.contributes.views.valystrum.find((v) => v.id === "valystrum.bom")!.when, "valystrum.bomAvailable");
  for (const c of pkg.contributes.commands) assert.doesNotMatch(c.command, /approve|dismiss|decide|reject|withdraw/i, c.command);
});

test("a finding in the register offers Ask to close and Explain as quick fixes on its line", async () => {
  const d = await waitFor("a finding on src/a.ts", () => diags("src/a.ts")[0]);
  const actions = (await vscode.commands.executeCommand("vscode.executeCodeActionProvider", file("src/a.ts"), d.range)) as vscode.CodeAction[];
  const titles = actions.map((a) => a.title);
  assert.ok(titles.includes("Valystrum: ask to close this finding"), JSON.stringify(titles));
  assert.ok(titles.includes("Valystrum: explain this finding"), JSON.stringify(titles));
});

test("Ask to close: the kind and a reason are sent as one request, and the editor shows it waiting; it never decides", async () => {
  const f = api.folders()[0]!.repo.all("low", true).find((x) => x.ruleId === "SAST-rules_lgpl_javascript_database_rule-node-sqli-injection")!;
  assert.ok(f.register, "the finding is in the register");
  api.setPrompts({ pickKind: async () => "accepted_risk", askReason: async (validate) => { assert.ok(validate(""), "an empty reason is refused"); assert.equal(validate("Behind the WAF"), undefined); return "  Behind the WAF; the endpoint is internal.  "; } });
  await vscode.commands.executeCommand("valystrum.askToClose", { finding: f });
  const post = await waitFor("the request", async () => (await calls("/api/ide/exception-requests")).find((l) => l.method === "POST"));
  assert.deepEqual(post.body, { remote: "https://github.com/acme/web.git", findingId: "f1", kind: "accepted_risk", reason: "Behind the WAF; the endpoint is internal." });
  assert.ok(!JSON.stringify(post.body).includes(MARKER), "no code travels with it");
  await waitFor("the request in the view", () => api.folders()[0]!.requests.requests[0]?.state === "pending");
  // Asking again while it waits sends nothing.
  await vscode.commands.executeCommand("valystrum.askToClose", { finding: f });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal((await calls("/api/ide/exception-requests")).filter((l) => l.method === "POST").length, 1);
});

test("an assessor's answer shows in the view after a refresh, and the editor has no way to answer", async () => {
  await control("config", { requests: [{ id: "q1", findingId: "f1", finding: { number: 41, status: "open", url: `${STUB}/next/findings/f1` }, kind: "accepted_risk", reason: "Behind the WAF", reviewAt: null, state: "rejected", createdAt: "2026-12-11T10:00:00.000Z", expiresAt: "2027-01-10T10:00:00.000Z", needsSecond: true, approvalsLeft: 2, decisions: [{ outcome: "reject", by: "Dana Assessor", note: "It is reachable.", at: "2026-12-12T09:00:00.000Z" }] }] });
  await vscode.commands.executeCommand("valystrum.refresh");
  await waitFor("the decided request", () => api.folders()[0]!.requests.requests[0]?.state === "rejected");
  assert.equal(api.folders()[0]!.requests.requests[0]!.decisions.length, 1);
  const writes = (await log()).filter((l) => l.path.startsWith("/api/ide/exception-requests") && l.method !== "GET" && l.method !== "POST");
  assert.deepEqual(writes, []);
  const cmds = (await vscode.commands.getCommands(true)).filter((c) => c.startsWith("valystrum."));
  for (const c of cmds) assert.doesNotMatch(c, /approve|decide|reject|withdraw/i, c);
});

test("Explain shows the answer as plain text in a read-only panel, with the notice, and sends only the finding's identity", async () => {
  const f = api.folders()[0]!.repo.all("low", true).find((x) => x.ruleId === "SAST-rules_lgpl_javascript_database_rule-node-sqli-injection")!;
  await control("config", { explain: { status: 200, body: { ok: true, data: { explanation: "<script>alert(1)</script> **not bold** [link](https://evil.test)", provider: "Mistral (EU)", generatedAt: "2026-12-11T10:00:00.000Z" } } } });
  await vscode.commands.executeCommand("valystrum.explain", { finding: f });
  const post = await waitFor("the explain request", async () => (await calls("/api/ide/explain"))[0]);
  assert.deepEqual(post.body, { findingId: "f1", remote: "https://github.com/acme/web.git" });
  const html = await waitFor("the panel", () => api.explanation() ?? undefined);
  assert.ok(html.includes("Generated by your organisation&#39;s AI provider and may be wrong"));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt; **not bold** [link](https://evil.test)"));
  assert.ok(!/<script/i.test(html) && !/<a[\s>]/i.test(html), "no markup of the answer's own");
  assert.match(html, /default-src 'none'/);
});

test("Explain without an AI provider says so and shows nothing new", async () => {
  const f = api.folders()[0]!.repo.all("low", true).find((x) => x.ruleId === "SAST-rules_lgpl_javascript_database_rule-node-sqli-injection")!;
  const before = api.explanation();
  await control("config", { explain: { status: 409, body: { ok: false, error: { code: "ai_not_configured", message: "Your organisation has no AI provider set up." } } } });
  await vscode.commands.executeCommand("valystrum.explain", { finding: f });
  await waitFor("a second explain request", async () => (await calls("/api/ide/explain")).length === 2);
  assert.equal(api.explanation(), before);
  assert.equal(api.controller.offers("explain"), true, "a refusal of this organisation is not an older Valystrum");
});

test("the AI inventory is read by the folder's remote and listed read only, from the session that names it", async () => {
  assert.equal(api.controller.offers("aiInventory"), true);
  await waitFor("the inventory", () => api.folders()[0]!.inventory.items.length === 3);
  const read = (await calls("/api/ide/ai-inventory"))[0]!;
  assert.deepEqual(read.query, { remote: "https://github.com/acme/web.git" });
  assert.equal(api.folders()[0]!.inventory.truncated, false);
  const pkg = vscode.extensions.getExtension("valystrum.valystrum")!.packageJSON as { contributes: { commands: Array<{ command: string }> } };
  assert.deepEqual(pkg.contributes.commands.filter((c) => /inventory/i.test(c.command)), [], "no command changes an inventory row");
});

test("the cryptography inventory is read by the folder's remote, from the session that names it", async () => {
  assert.equal(api.controller.offers("cryptoInventory"), true);
  await waitFor("the cryptography", () => api.folders()[0]!.crypto.items.length === 1);
  assert.deepEqual((await calls("/api/ide/crypto-inventory"))[0]!.query, { remote: "https://github.com/acme/web.git" });
});

test("How to fix: on the lightbulb and from a finding in the panel, with the rule's advice as text, sending the rule id only", async () => {
  const d = await waitFor("a finding on src/a.ts", () => diags("src/a.ts")[0]);
  const actions = (await vscode.commands.executeCommand("vscode.executeCodeActionProvider", file("src/a.ts"), d.range)) as vscode.CodeAction[];
  assert.ok(actions.some((a) => a.title === "Valystrum: how to fix this"), JSON.stringify(actions.map((a) => a.title)));

  const f = api.folders()[0]!.repo.all("low", true).find((x) => x.ruleId === "SAST-rules_lgpl_javascript_database_rule-node-sqli-injection")!;
  // As the side panel gives it: its node, so the finding's line is opened too.
  await vscode.commands.executeCommand("valystrum.howToFix", { t: "finding", finding: f });
  assert.equal(vscode.window.activeTextEditor!.document.uri.fsPath.toLowerCase(), file("src/a.ts").fsPath.toLowerCase());
  assert.equal(vscode.window.activeTextEditor!.selection.active.line, f.line - 1);
  const html = api.recommendation()!;
  for (const want of ["What was found", "Why it matters", "How to fix it", "Bad example", "Good example", "CWE-89", "A caller can change the query.", "&lt;b&gt;as sent&lt;/b&gt;", `href="${STUB}/next/findings/f1"`]) assert.ok(html.includes(want), want);
  assert.ok(!/<script|<b>/i.test(html), "nothing of the server's text is markup");
  assert.deepEqual(html.match(/href="command:[^"]*"/g), [`href="command:valystrum.fixWithAssistant?${encodeURIComponent(JSON.stringify([{ from: "panel" }]))}"`], "the one command link is the extension's own button");
  const read = await calls("/api/ide/advice");
  assert.deepEqual(read.map((l) => [l.method, l.query, l.body]), [["GET", { rule: "SAST-rules_lgpl_javascript_database_rule-node-sqli-injection" }, undefined]]);
  await vscode.commands.executeCommand("valystrum.howToFix", { finding: f });
  assert.equal((await calls("/api/ide/advice")).length, 1, "kept in memory by rule");
});

test("a vulnerable package of a manifest offers the change to the fixed version, as a text edit", async () => {
  const doc = await vscode.workspace.openTextDocument(file("package.json"));
  await vscode.window.showTextDocument(doc);
  const d = await waitFor("a package diagnostic", () => diags("package.json", "Valystrum packages").find((x) => x.message.includes("lodash")));
  const actions = (await vscode.commands.executeCommand("vscode.executeCodeActionProvider", doc.uri, d.range)) as vscode.CodeAction[];
  const fix = actions.find((a) => a.title === "Valystrum: change lodash to 4.17.21");
  assert.ok(fix?.edit, JSON.stringify(actions.map((a) => a.title)));
  assert.equal(await vscode.workspace.applyEdit(fix.edit), true);
  assert.equal(doc.lineAt(2).text, '    "lodash": "4.17.21"');
  await vscode.commands.executeCommand("workbench.action.files.revert");
});

test("a locked range in package.json is underlined and offers the change that keeps its operator; its side bar row opens it", async () => {
  const manifest = file("pkg/package.json");
  await fsp.mkdir(join(FIXTURE, "pkg"), { recursive: true });
  await fsp.writeFile(manifest.fsPath, '{\n  "dependencies": {\n    "lodash": "^4.17.0"\n  }\n}\n');
  await fsp.writeFile(join(FIXTURE, "pkg", "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: { "node_modules/lodash": { version: "4.17.20" } } }, null, 2));
  try {
    const doc = await vscode.workspace.openTextDocument(manifest);
    await vscode.window.showTextDocument(doc);
    const d = await waitFor("a diagnostic on the range", () => diags("pkg/package.json", "Valystrum packages").find((x) => x.message.includes("lodash")));
    assert.equal(doc.getText(d.range), '"^4.17.0"');
    assert.match(d.message, /run npm install/);
    const actions = (await vscode.commands.executeCommand("vscode.executeCodeActionProvider", doc.uri, d.range)) as vscode.CodeAction[];
    const fix = actions.find((a) => a.title === "Valystrum: change lodash to ^4.17.21, then run npm install");
    assert.ok(fix?.edit, JSON.stringify(actions.map((a) => a.title)));
    assert.equal(await vscode.workspace.applyEdit(fix.edit), true);
    assert.equal(doc.lineAt(2).text, '    "lodash": "^4.17.21"');
    await vscode.commands.executeCommand("workbench.action.files.revert");

    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.commands.executeCommand("valystrum.openPackage", api.folders()[0], { ecosystem: "npm", name: "lodash", version: "4.17.20" });
    const at = vscode.window.activeTextEditor!;
    // The root package.json names this version too, and is the shallower manifest.
    assert.equal(at.document.uri.fsPath.toLowerCase(), file("package.json").fsPath.toLowerCase());
    assert.equal(at.selection.start.line, 2);
  } finally {
    await fsp.rm(join(FIXTURE, "pkg"), { recursive: true, force: true });
  }
});

test("a session that lists only some features hides the others, without asking for them", async () => {
  await control("config", { features: ["bom"] });
  try {
    const before = (await log()).length;
    await vscode.commands.executeCommand("valystrum.refresh");
    await waitFor("the other features off", () => !api.controller.offers("explain") && !api.controller.offers("exceptionRequests") && !api.controller.offers("aiInventory") && !api.controller.offers("advice"));
    assert.equal(api.controller.offers("bom"), true);
    await waitFor("the inventories emptied", () => !api.folders()[0]!.inventory.loaded && !api.folders()[0]!.crypto.loaded);
    const after = (await log()).slice(before);
    assert.ok(!after.some((l) => l.path === "/api/ide/exception-requests" || l.path === "/api/ide/explain"), "no call for a feature the session did not list");
    // Without the advice feature the view shows what the finding already has, and asks nothing.
    await vscode.commands.executeCommand("valystrum.howToFix", { finding: api.folders()[0]!.repo.all("low", true).find((x) => x.ruleId === "SAST-rules_lgpl_javascript_database_rule-node-sqli-injection")! });
    assert.ok(api.recommendation()!.includes("Use a parameterised query") && !api.recommendation()!.includes("Why it matters"));
    assert.match(api.recommendation()!, /No fix advice from this Valystrum/);
    // The poll asks for the list again once the last read is old, and not before.
    await control("config", { features: ["bom", "advice"] });
    const sessions = (await calls("/api/ide/session")).length;
    await api.controller.refreshAll(false);
    assert.equal((await calls("/api/ide/session")).length, sessions, "not on every poll");
    api.ageSession();
    await api.controller.refreshAll(false);
    assert.equal(api.controller.offers("advice"), true);
    assert.ok(!(await log()).slice(before).some((l) => l.path === "/api/ide/advice"), "advice is not asked for");
  } finally {
    await control("config", { features: ["bom", "exceptions", "explain", "ai-inventory", "crypto-inventory", "advice"] });
  }
  await vscode.commands.executeCommand("valystrum.refresh");
  await waitFor("all offered again", () => api.controller.offers("explain") && api.controller.offers("exceptionRequests") && api.controller.offers("aiInventory"));
});

test("a session with no list of features (an older Valystrum) is probed as before", async () => {
  await control("config", { features: null });
  try {
    await vscode.commands.executeCommand("valystrum.refresh");
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(api.controller.offers("explain") && api.controller.offers("exceptionRequests") && api.controller.offers("aiInventory"), true);
  } finally {
    await control("config", { features: ["bom", "exceptions", "explain", "ai-inventory", "crypto-inventory", "advice"] });
  }
});

test("an older Valystrum (no such route) switches the new features off, keeps the findings, and is probed again on Refresh", async () => {
  await control("config", { older: true });
  try {
    await vscode.commands.executeCommand("valystrum.refresh");
    await waitFor("requests off", () => !api.controller.offers("exceptionRequests"));
    const f = api.folders()[0]!.repo.all("low", true).find((x) => x.ruleId === "SAST-rules_lgpl_javascript_database_rule-node-sqli-injection")!;
    await vscode.commands.executeCommand("valystrum.explain", { finding: f });
    await waitFor("explain off", () => !api.controller.offers("explain"));
    assert.equal(api.controller.offers("bom"), true, "the bill of materials reads what the findings already carry");
    assert.ok(diags("src/a.ts").length >= 1, "findings stay");
  } finally {
    await control("config", { older: false });
  }
  await vscode.commands.executeCommand("valystrum.refresh");
  await waitFor("offered again", () => api.controller.offers("explain") && api.controller.offers("exceptionRequests"));
});

const ALL_FEATURES = ["bom", "exceptions", "explain", "ai-inventory", "crypto-inventory", "advice"];
const SQLI = "SAST-rules_lgpl_javascript_database_rule-node-sqli-injection";

test("a Valystrum that does not list the gate shows no verdict, and is never asked for one", async () => {
  assert.equal(api.controller.offers("gate"), false);
  assert.deepEqual(await calls("/api/ide/gate"), []);
  assert.equal(api.folders()[0]!.verdict, null);
});

test("with the gate: only findings on changed lines are shown, and the verdict judges every finding of each changed file", async () => {
  const cfg = () => vscode.workspace.getConfiguration("valystrum");
  const preview = (ruleId: string, line: number) => ({ kind: "sast", ruleId, title: "t", message: "", severity: "high", line, endLine: line, column: null, endColumn: null, cwe: null, fix: "", suppressed: false, finding: null });
  // Left by the package test: files git lists as new that the editor never sends (node_modules) or has no rules for.
  await fsp.rm(join(FIXTURE, "node_modules"), { recursive: true, force: true });
  await fsp.rm(join(FIXTURE, "apps"), { recursive: true, force: true });
  await fsp.writeFile(join(FIXTURE, "src", "gate.ts"), "export const ok = 1;\neval(gateInput);\n");
  await control("config", { features: [...ALL_FEATURES, "gate"], scanFindings: { "src/a.ts": [preview(SQLI, 4)], "src/gate.ts": [preview("SAST-gate-eval", 2)] } });
  const until = (what: string, kind: string, extra: (v: NonNullable<ReturnType<TestApi["folders"]>[number]["verdict"]>) => boolean = () => true) => waitFor(what, async () => {
    await vscode.commands.executeCommand("valystrum.scanChanged");
    await new Promise((r) => setTimeout(r, 700));
    const v = api.folders()[0]!.verdict;
    return v?.kind === kind && extra(v) ? v : undefined;
  }, 20000);
  try {
    await vscode.commands.executeCommand("git.refresh");
    await vscode.commands.executeCommand("valystrum.refresh");
    const read = await waitFor("the gate read", async () => (await calls("/api/ide/gate"))[0]);
    assert.equal(read.method, "GET");
    assert.deepEqual(read.query, { remote: "https://github.com/acme/web.git" });
    await cfg().update("showOnlyChangedLines", true, vscode.ConfigurationTarget.Global);

    // a.ts changed on line 1 (an earlier test's comment), so its SQL injection on line 4 is older; gate.ts is new.
    const v = await until("BLOCKED", "blocked", (x) => x.blocking!.length === 2);
    assert.equal(v.older, 1);
    assert.deepEqual(v.blocking!.map((f) => f.file).sort(), ["src/a.ts", "src/gate.ts"]);
    await waitFor("only changed lines shown", () => diags("src/gate.ts").length === 1 && diags("src/a.ts").length === 0 && diags("src/b.ts").length === 0);
    assert.match(phase().tooltip, /Only findings on lines your branch changed are counted/);

    // The server's rule decides: with only critical blocking, the same files pass.
    await control("config", { gate: { block: ["critical"], source: "repository", mode: "block" } });
    await vscode.commands.executeCommand("valystrum.refresh");
    await until("PASS", "pass");

    // No pipeline and no organisation default: no PASS and no BLOCKED.
    await control("config", { gate: null, pipelineConnected: false });
    await vscode.commands.executeCommand("valystrum.refresh");
    await waitFor("no gate set", () => api.folders()[0]!.verdict?.kind === "no_gate");

    // An answer this version does not understand (a severity word outside the four): not checked, and no rule kept.
    await control("config", { gate: { block: ["urgent"], source: "organisation", mode: "block" }, pipelineConnected: true });
    await vscode.commands.executeCommand("valystrum.refresh");
    const odd = await waitFor("not checked, not understood", () => { const v = api.folders()[0]!.verdict; return v?.kind === "not_checked" ? v : undefined; });
    assert.match(odd.why ?? "", /could not be used.*does not understand/);

    await cfg().update("showOnlyChangedLines", false, vscode.ConfigurationTarget.Global);
    await waitFor("every finding shown again", () => diags("src/a.ts").length >= 1 && diags("src/b.ts").length >= 1);
  } finally {
    await cfg().update("showOnlyChangedLines", false, vscode.ConfigurationTarget.Global);
    await control("config", { features: ALL_FEATURES, gate: { block: ["critical", "high"], source: "organisation", mode: "block" }, pipelineConnected: true });
    await fsp.rm(join(FIXTURE, "src", "gate.ts"), { force: true });
  }
  await vscode.commands.executeCommand("valystrum.refresh");
  await waitFor("the verdict gone with the feature", () => !api.controller.offers("gate") && api.folders()[0]!.verdict === null);
});

test("with changed lines only, a vulnerable package on an unchanged line is not marked and a malicious one is, labelled malicious", async () => {
  const cfg = () => vscode.workspace.getConfiguration("valystrum");
  const adv = (id: string, severity: string) => ({ id, severity, fixedVersion: "", summary: "x", kev: null, epss: null });
  await control("config", { packages: { vulnerable: [
    { ecosystem: "PyPI", name: "evil-pkg", version: "1.0.0", advisories: [adv("MAL-2026-1", "critical")] },
    { ecosystem: "PyPI", name: "old-pkg", version: "2.0.0", advisories: [adv("GHSA-aaaa-bbbb-cccc", "high")] },
  ], unanswered: [] } });
  const marks = () => diags("shop/requirements.txt", "Valystrum packages");
  try {
    await control("config", { features: [...ALL_FEATURES, "controls"] });
    await vscode.commands.executeCommand("valystrum.refresh");
    await cfg().update("showOnlyChangedLines", true, vscode.ConfigurationTarget.Global);
    // shop/requirements.txt is committed and unchanged on this branch.
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file("shop/requirements.txt")));
    const d = await waitFor("the malicious package marked", () => (marks().some((x) => x.message.includes("evil-pkg")) ? marks() : undefined)).catch(async (e) => {
      throw new Error(`${e.message}; package calls ${JSON.stringify((await calls("/api/ide/packages/check")).slice(-3))}; diagnostics ${JSON.stringify(vscode.languages.getDiagnostics(file("shop/requirements.txt")).map((x) => [x.source, x.message]))}`);
    });
    assert.match(d.find((x) => x.message.includes("evil-pkg"))!.message, /^evil-pkg 1\.0\.0 is malicious: remove it\. MAL-2026-1/);
    assert.ok(!d.some((x) => x.message.includes("old-pkg")), JSON.stringify(d.map((x) => x.message)));
    assert.ok(d.some((x) => x.message === "One vulnerable package on a line your branch did not change is not marked. The setting Show only changed lines shows them all."), JSON.stringify(d.map((x) => x.message)));
    await cfg().update("showOnlyChangedLines", false, vscode.ConfigurationTarget.Global);
    await waitFor("every package marked again", () => marks().some((x) => x.message.includes("old-pkg")) && !marks().some((x) => /not marked/.test(x.message)));
  } finally {
    await cfg().update("showOnlyChangedLines", false, vscode.ConfigurationTarget.Global);
    await control("config", { features: ALL_FEATURES });
    await vscode.commands.executeCommand("valystrum.refresh");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  }
});

test("a vulnerable dependency added to an unchanged manifest is underlined as soon as it is saved", async () => {
  const cfg = () => vscode.workspace.getConfiguration("valystrum");
  const path = join(FIXTURE, "shop", "requirements.txt");
  const original = await fsp.readFile(path, "utf8");
  const adv = { id: "GHSA-dddd-eeee-ffff", severity: "high", fixedVersion: "", summary: "x", kev: null, epss: null };
  await control("config", { features: [...ALL_FEATURES, "controls"], packages: { vulnerable: [{ ecosystem: "PyPI", name: "added-pkg", version: "3.0.0", advisories: [adv] }], unanswered: [] } });
  const marks = () => diags("shop/requirements.txt", "Valystrum packages");
  try {
    await vscode.commands.executeCommand("valystrum.refresh");
    await cfg().update("showOnlyChangedLines", true, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand("git.refresh");
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path));
    const editor = await vscode.window.showTextDocument(doc);
    // The check of the unchanged file has read the change list, which does not name it.
    await new Promise((r) => setTimeout(r, 1500));
    await editor.edit((e) => e.insert(new vscode.Position(doc.lineCount - 1, 0), "added-pkg==3.0.0\n"));
    await doc.save();
    const d = await waitFor("the added package underlined", () => marks().find((x) => x.message.includes("added-pkg"))).catch((e) => {
      throw new Error(`${e.message}: ${JSON.stringify(marks().map((x) => x.message))}`);
    });
    assert.equal(d.range.start.line, 2);
  } finally {
    await fsp.writeFile(path, original);
    await cfg().update("showOnlyChangedLines", false, vscode.ConfigurationTarget.Global);
    await control("config", { features: ALL_FEATURES });
    await vscode.commands.executeCommand("valystrum.refresh");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  }
});

test("with a Valystrum that may file a malware report under its CVE (no controls read), every vulnerable package is underlined", async () => {
  const cfg = () => vscode.workspace.getConfiguration("valystrum");
  const adv = { id: "CVE-2026-9999", severity: "critical", fixedVersion: "", summary: "x", kev: null, epss: null };
  await control("config", { packages: { vulnerable: [{ ecosystem: "PyPI", name: "evil-pkg", version: "1.0.0", advisories: [adv] }, { ecosystem: "PyPI", name: "old-pkg", version: "2.0.0", advisories: [adv] }], unanswered: [] } });
  const marks = () => diags("shop/requirements.txt", "Valystrum packages");
  try {
    await vscode.commands.executeCommand("valystrum.refresh");
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file("shop/requirements.txt")));
    await waitFor("both marked with every line shown", () => marks().some((x) => x.message.includes("old-pkg")) && marks().some((x) => x.message.includes("evil-pkg")));
    // The open manifest is checked again when the setting changes; answers are remembered for hours, so it is quick.
    await cfg().update("showOnlyChangedLines", true, vscode.ConfigurationTarget.Global);
    await new Promise((r) => setTimeout(r, 1500));
    for (const name of ["evil-pkg", "old-pkg"]) assert.ok(marks().some((x) => x.message.includes(name)), `${name}: ${JSON.stringify(marks().map((x) => x.message))}`);
    assert.ok(!marks().some((x) => /not marked/.test(x.message)), JSON.stringify(marks().map((x) => x.message)));
  } finally {
    await cfg().update("showOnlyChangedLines", false, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  }
});

const W1_FILE = "src/w1.ts";
/** The last CI scan with findings of one severity and their deadlines, packages of one severity, and an exposed asset. */
const w1Findings = () => {
  const row = (id: string, deadline: string | null, overdue = false) => ({ id, number: 7, status: "open", reason: "", reviewAt: null, deadline, overdue, url: `__BASE__/next/findings/${id}` });
  const high = (title: string, line: number, finding: unknown) => ({ kind: "sast", ruleId: `SAST-w1-${line}`, title, message: "m", severity: "high", file: W1_FILE, line, endLine: null, column: null, endColumn: null, cwe: null, fix: "", suppressed: false, finding });
  const pkg = (name: string, severity: string, kev: boolean) => ({ name, version: "1.0.0", ecosystem: "npm", licence: { id: "MIT", risk: "low" }, advisories: [{ cve: `CVE-${name}`, severity, fixedVersion: "", kev, epss: null }] });
  return {
    repository: { id: "r1", provider: "github", fullName: "acme/web", defaultBranch: "main" },
    scan: { id: "s1", branch: "main", commitSha: process.env["VALYSTRUM_FIXTURE_COMMIT"]!, scannedAt: "2026-12-10T10:00:00.000Z", passed: false, url: "http://stub/scan" },
    otherBranch: false,
    asset: { id: "a1", name: "web-prod", internetFacing: true, businessImpact: "critical", attackPaths: 0, topAttackPath: null },
    controls: [],
    findings: [high("Later", 1, row("w1", "2030-01-10T00:00:00.000Z")), high("No deadline", 2, null), high("Overdue", 3, row("w2", "2026-01-01T00:00:00.000Z", true)), high("Sooner", 4, row("w3", "2030-01-02T00:00:00.000Z"))],
    secrets: [],
    packages: [pkg("p-high", "high", false), pkg("p-kev", "high", true), pkg("p-critical", "critical", false)],
    more: { findings: 0, secrets: 0, packages: 0 },
  };
};
const w1Read = () => api.folders()[0]!.repo.all("low", true).some((x) => x.file === W1_FILE);
async function withW1Findings(fn: () => Promise<void>): Promise<void> {
  await control("config", { findings: w1Findings() });
  try {
    await vscode.commands.executeCommand("valystrum.refresh");
    await waitFor("the findings of src/w1.ts", w1Read);
    await fn();
  } finally {
    await control("config", { findings: null });
    await vscode.commands.executeCommand("valystrum.refresh");
    await waitFor("the sample findings again", () => !w1Read());
  }
}
const top = () => api.panel().getChildren();
const itemOf = (n: Node) => api.panel().getTreeItem(n);

test("findings in a severity group are ordered known exploited, then by deadline", () => withW1Findings(async () => {
  const group = await waitFor("the high group", () => top().find((n) => n.t === "group" && n.severity === "high"));
  const titles = api.panel().getChildren(group).map((n) => n.finding!).filter((f) => f.file === W1_FILE).map((f) => f.title);
  assert.deepEqual(titles, ["Overdue", "Sooner", "Later", "No deadline"]);
  const packages = top().find((n) => n.t === "packages")!;
  assert.deepEqual(api.panel().getChildren(packages).map((n) => n.label), ["p-critical 1.0.0", "p-kev 1.0.0", "p-high 1.0.0"], "critical first, then the known exploited high one");
}));

test("a finding's deadline or overdue is in the side panel and on its line", () => withW1Findings(async () => {
  const group = await waitFor("the high group", () => top().find((n) => n.t === "group" && n.severity === "high"));
  const described = api.panel().getChildren(group).filter((n) => n.finding!.file === W1_FILE).map((n) => String(itemOf(n).description));
  assert.ok(described.includes(`${W1_FILE}:3 · overdue`), JSON.stringify(described));
  assert.ok(described.some((d) => /^src\/w1\.ts:4 · due in \d+ days$/.test(d)), JSON.stringify(described));
  assert.ok(described.includes(`${W1_FILE}:2`), "no deadline, no note");
  const lines = await waitFor("the diagnostics of src/w1.ts", () => (diags(W1_FILE).length === 4 ? diags(W1_FILE) : undefined));
  assert.match(lines.find((d) => d.range.start.line === 2)!.message, /; overdue\)$/);
  assert.match(lines.find((d) => d.range.start.line === 3)!.message, /; due in \d+ days\)$/);
}));

test("the side panel and the gate line say the asset is internet-facing and business critical", () => withW1Findings(async () => {
  const exposure = await waitFor("the exposure row", () => top().find((n) => n.t === "info" && n.label === "Exposure"));
  assert.equal(itemOf(exposure).description, "internet-facing and business critical: web-prod");
  await control("config", { features: [...ALL_FEATURES, "gate"], scanFindings: { "src/a.ts": [{ kind: "sast", ruleId: SQLI, title: "t", message: "", severity: "high", line: 4, endLine: 4, column: null, endColumn: null, cwe: null, fix: "", suppressed: false, finding: null }] } });
  try {
    await vscode.commands.executeCommand("valystrum.refresh");
    await waitFor("BLOCKED", async () => {
      await vscode.commands.executeCommand("valystrum.scanChanged");
      await new Promise((r) => setTimeout(r, 700));
      return api.folders()[0]!.verdict?.kind === "blocked";
    }, 20000);
    const gate = top().find((n) => n.t === "gate")!;
    assert.match(String(itemOf(gate).description), /blocking · the asset is internet-facing and business critical$/);
    await waitFor("the status bar's gate", () => api.gateItem().text.includes("blocked"));
    assert.match(String(api.gateItem().tooltip), / The repository's asset is internet-facing and business critical\.$/);
  } finally {
    await control("config", { features: ALL_FEATURES });
  }
  await vscode.commands.executeCommand("valystrum.refresh");
  await waitFor("the verdict gone with the feature", () => api.folders()[0]!.verdict === null);
}));

const ISO = "ISO/IEC 27001 certification";
/** The organisation's controls table, in its matching order; `coding` is what it holds for the coding row. */
const controlsTable = (coding: unknown[]) => [
  { category: "workflow", kinds: [], rulePrefixes: ["SAST-zizmor-"], cwes: [], controls: [{ code: "A.8.25", title: "Secure development life cycle", framework: ISO }] },
  { category: "secret", kinds: ["secret"], rulePrefixes: [], cwes: ["CWE-798"], controls: [{ code: "A.5.17", title: "Authentication information", framework: ISO }] },
  { category: "dependency", kinds: ["package"], rulePrefixes: [], cwes: [], controls: [{ code: "A.8.8", title: "Management of technical vulnerabilities", framework: ISO }] },
  { category: "cryptography", kinds: [], rulePrefixes: [], cwes: ["CWE-327", "CWE-328"], controls: [{ code: "A.8.24", title: "Use of cryptography", framework: ISO }] },
  { category: "coding", kinds: ["sast"], rulePrefixes: [], cwes: [], controls: coding },
];
/** The hover's text at a finding's line, with the Markdown escapes taken out. */
const hoverAt = async (rel: string, line: number) => ((await vscode.commands.executeCommand("vscode.executeHoverProvider", file(rel), new vscode.Position(line - 1, 2))) as vscode.Hover[])
  .flatMap((h) => h.contents.map((c) => (typeof c === "string" ? c : c.value))).join("\n").replace(/\\(.)/g, "$1");
const sqliOfA = () => api.folders()[0]!.repo.all("low", true).find((x) => x.ruleId === SQLI && x.file === "src/a.ts")!;
async function withControls(coding: unknown[], fn: () => Promise<void>): Promise<void> {
  await control("config", { features: [...ALL_FEATURES, "controls"], controls: controlsTable(coding) });
  try {
    await vscode.commands.executeCommand("valystrum.refresh");
    await fn();
  } finally {
    await control("config", { features: ALL_FEATURES, controls: [] });
    await vscode.commands.executeCommand("valystrum.refresh");
  }
}

test("a finding's hover names its control from the table", () => withControls([{ code: "A.8.28", title: "Secure coding", framework: ISO }], async () => {
  const line = `Control: A.8.28 Secure coding (${ISO})`;
  const text = await waitFor("the table's control in the hover", async () => { const t = await hoverAt("src/a.ts", sqliOfA().line); return t.includes(line) ? t : undefined; });
  assert.ok(!text.includes("Control: A.8.28 (ISO 27001)"), "in place of the repository's list");
  const read = (await calls("/api/ide/controls")).at(-1)!;
  assert.deepEqual([read.method, read.query, read.body], ["GET", {}, undefined], "nothing is sent but the token");
  const group = top().find((n) => n.t === "group" && n.severity === "high")!;
  const node = api.panel().getChildren(group).find((n) => n.finding?.ruleId === SQLI && n.finding.file === "src/a.ts")!;
  assert.ok(String(itemOf(node).tooltip).endsWith(`\n${line}`), String(itemOf(node).tooltip));
  // A package is the dependency row's.
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file("package.json")));
  const lodash = await waitFor("the lodash underline with its control", () => diags("package.json", "Valystrum packages").find((x) => x.message.includes("lodash") && x.message.includes("Control:")));
  assert.ok(lodash.message.endsWith(`Control: A.8.8 Management of technical vulnerabilities (${ISO})`), lodash.message);
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
}));

test("without the organisation's control the hover shows the repository's list", () => withControls([], async () => {
  await waitFor("the repository's list in the hover", async () => (await hoverAt("src/a.ts", sqliOfA().line)).includes("Control: A.8.28 Secure coding (ISO 27001)"));
}));

test("with an older Valystrum the hover is as in 0.2.0", async () => {
  await control("config", { features: ALL_FEATURES, controls: controlsTable([{ code: "A.8.28", title: "Secure coding", framework: ISO }]) });
  try {
    await vscode.commands.executeCommand("valystrum.refresh");
    const before = (await calls("/api/ide/controls")).length;
    const text = await hoverAt("src/a.ts", sqliOfA().line);
    assert.ok(text.includes("Control: A.8.28 (ISO 27001)"), text);
    assert.ok(!text.includes("Secure coding"), text);
    await vscode.commands.executeCommand("valystrum.refresh");
    assert.equal((await calls("/api/ide/controls")).length, before, "the table is not asked for");
  } finally {
    await control("config", { controls: [] });
  }
});

const FIX_FILE = "src/fix.ts";
const FIX_RULE = "SAST-fix-eval";
const fixEval = (line: number) => ({ kind: "sast", ruleId: FIX_RULE, title: "Dynamic code", message: "eval of input", severity: "high", line, endLine: line, column: null, endColumn: null, cwe: "CWE-95", fix: "", suppressed: false, finding: null });
const fixFinding = () => api.folders()[0]!.repo.all("low", true).find((x) => x.ruleId === FIX_RULE && x.file === FIX_FILE);
const checkFix = (finding: Found) => vscode.commands.executeCommand<string | undefined>("valystrum.checkFix", { finding });
/** What a check of src/a.ts answers since the gate tests: later tests read its finding. */
const A_SCAN = { "src/a.ts": [{ kind: "sast", ruleId: SQLI, title: "t", message: "", severity: "high", line: 4, endLine: 4, column: null, endColumn: null, cwe: null, fix: "", suppressed: false, finding: null }] };
const CLOSES_NOTHING = "This closes nothing in Valystrum: the finding closes when CI scans the branch.";

test("Check the fix: it says still there with the line", async () => {
  await control("config", { scanFindings: { ...A_SCAN, [FIX_FILE]: [fixEval(1)] } });
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file(FIX_FILE)));
  await vscode.commands.executeCommand("valystrum.scanFile");
  const f = await waitFor("the finding of src/fix.ts", fixFinding, 10000);
  const d = await waitFor("its diagnostic", () => diags(FIX_FILE)[0]);
  const titles = ((await vscode.commands.executeCommand("vscode.executeCodeActionProvider", file(FIX_FILE), d.range)) as vscode.CodeAction[]).map((a) => a.title);
  assert.ok(titles.includes("Valystrum: check the fix"), JSON.stringify(titles));
  assert.equal(await checkFix(f), `${FIX_RULE} still fires in fix.ts on line 1. ${CLOSES_NOTHING}`);
});

test("Check the fix: it says not checked when Valystrum answers delayed, never gone", async () => {
  await control("config", { scanStatus: "delayed" });
  try {
    const said = await checkFix(fixFinding()!);
    assert.equal(said, `Not checked, ${FIX_RULE} in fix.ts: Valystrum is busy: the check shares the scanner with saves. Try again in a moment. ${CLOSES_NOTHING}`);
    assert.ok(fixFinding(), "the finding stays in the side panel");
  } finally {
    await control("config", { scanStatus: "ok" });
  }
});

test("Check the fix: it sends that file's editor text only", async () => {
  const doc = await vscode.workspace.openTextDocument(file(FIX_FILE));
  const editor = await vscode.window.showTextDocument(doc);
  await editor.edit((e) => e.insert(new vscode.Position(0, 0), "// EDITOR_ONLY_4b1c\n"));
  try {
    const before = (await calls("/api/ide/scan")).length;
    await checkFix(fixFinding()!);
    const sent = (await calls("/api/ide/scan")).slice(before);
    assert.equal(sent.length, 1, "one request");
    assert.deepEqual(sent[0]!.body, { repo: "acme/web", branch: "main", files: [{ path: FIX_FILE, content: doc.getText() }] });
    assert.ok(doc.getText().includes("EDITOR_ONLY_4b1c") && doc.isDirty, "the text as it is in the editor, not saved");
  } finally {
    await vscode.window.showTextDocument(doc);
    await vscode.commands.executeCommand("workbench.action.files.revert");
  }
});

test("Check the fix: it says gone when the rule no longer fires in the editor's text", async () => {
  await control("config", { scanFindings: { ...A_SCAN, [FIX_FILE]: [] } });
  const said = await checkFix(await waitFor("the finding of src/fix.ts", fixFinding));
  assert.equal(said, `${FIX_RULE} no longer fires in fix.ts as it is in the editor. ${CLOSES_NOTHING}`);
  await waitFor("the finding gone from the side panel", () => !fixFinding());
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
});

test("Not a problem here: a comment above the line in the file's own form, with the reason; asking to close as well only on a yes", async () => {
  const d = await waitFor("a finding on src/a.ts", () => diags("src/a.ts")[0]);
  const titles = ((await vscode.commands.executeCommand("vscode.executeCodeActionProvider", file("src/a.ts"), d.range)) as vscode.CodeAction[]).map((a) => a.title);
  for (const want of ["Valystrum: not a problem here (add a comment)", "Valystrum: fix with my assistant"]) assert.ok(titles.includes(want), JSON.stringify(titles));
  const f = api.folders()[0]!.repo.all("low", true).find((x) => x.ruleId === SQLI)!;
  let offered = 0;
  api.setPrompts({ notAProblemReason: async (validate) => { assert.ok(validate("  "), "a reason is required"); return "Only test data\nreaches it"; }, offerAskToClose: async () => { offered++; return false; } });
  const posts = async () => (await calls("/api/ide/exception-requests")).filter((l) => l.method === "POST").length;
  const before = await posts();
  const doc = await vscode.workspace.openTextDocument(file("src/a.ts"));
  try {
    await vscode.commands.executeCommand("valystrum.notAProblem", { finding: f });
    assert.equal(doc.lineAt(f.line - 1).text, "// nosemgrep: rules_lgpl_javascript_database_rule-node-sqli-injection -- Only test data reaches it");
    assert.equal(doc.lineAt(f.line).text.startsWith("export function find"), true, "the finding's line moved down by one");
    assert.equal(offered, 1, "asked once whether to ask to close it too");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await posts(), before, "No sends nothing");
    assert.ok(doc.isDirty, "an edit the developer saves; nothing is written behind their back");
  } finally {
    api.setPrompts({});
    await vscode.window.showTextDocument(doc);
    await vscode.commands.executeCommand("workbench.action.files.revert");
  }
});

test("Fix with my assistant: one prompt with the finding, the advice and the lines around it; Copy prompt always works", async () => {
  const f = api.folders()[0]!.repo.all("low", true).find((x) => x.ruleId === SQLI)!;
  let offered: Array<{ command: string }> | null = null;
  let copied = "";
  api.setPrompts({ pickAssistant: async (targets) => { offered = targets; return "copy"; } });
  // The test window is not focused, so the system clipboard cannot be read back: the extension's copy is taken here instead.
  api.setCopy(async (text) => { copied = text; });
  const sent = (await log()).length;
  const doc = await vscode.workspace.openTextDocument(file("src/a.ts"));
  try {
    await vscode.commands.executeCommand("valystrum.fixWithAssistant", { finding: f });
    const prompt = await waitFor("the copied prompt", () => copied || undefined);
    for (const want of ["Fix only this finding, keep the code's behaviour the same", `(rule ${SQLI})`, "Pass the value as a parameter.", "db.query(\"SELECT * FROM t WHERE n = '\" + name"]) assert.ok(prompt.includes(want), want);
    const chat = (await vscode.commands.getCommands(true)).includes("workbench.action.chat.open");
    if (chat) assert.ok((offered as Array<{ command: string }> | null)?.some((t) => t.command === "workbench.action.chat.open"), "the editor's own chat is offered");
    else assert.deepEqual(offered, [], "no chat client: asked all the same, with Copy prompt only");
    assert.ok(prompt.includes(`Where: src/a.ts, line ${f.line}.`), "the finding's line as it is now");
    // The how-to-fix page's button: the finding that page shows, found again as it is now (the file was checked again since).
    copied = "";
    await vscode.commands.executeCommand("valystrum.fixWithAssistant", { from: "panel" });
    const fromPage = await waitFor("the page's prompt", () => copied || undefined);
    assert.ok(fromPage.includes(`(rule ${SQLI})`) && fromPage.includes(`Where: src/a.ts, line ${f.line}.`), `the page's prompt, line ${f.line}:\n${fromPage}`);
    // Unsaved changes: the finding moves with them, and no code goes, since only the text a check read may.
    const edit = new vscode.WorkspaceEdit();
    edit.insert(doc.uri, new vscode.Position(0, 0), "// not saved\n");
    await vscode.workspace.applyEdit(edit);
    const moved = api.folders()[0]!.repo.all("low", true).find((x) => x.ruleId === SQLI)!;
    assert.equal(moved.line, f.line + 1);
    copied = "";
    await vscode.commands.executeCommand("valystrum.fixWithAssistant", { finding: moved });
    const unsaved = await waitFor("the prompt of an unsaved file", () => copied || undefined);
    // The file's own line, not the advice's examples (which hold a db.query call of their own).
    assert.ok(unsaved.includes(`Where: src/a.ts, line ${moved.line}.`) && unsaved.includes("it is not included here") && !unsaved.includes("WHERE n = '"), `the unsaved file's prompt, line ${moved.line}:\n${unsaved}`);
    assert.deepEqual((await log()).slice(sent).filter((l) => l.method === "POST").map((l) => l.path), [], "nothing is sent for it");
  } finally {
    api.setPrompts({});
    api.setCopy((text) => vscode.env.clipboard.writeText(text));
    await vscode.window.showTextDocument(doc);
    await vscode.commands.executeCommand("workbench.action.files.revert");
  }
});

const thumbsDown = (arg: unknown) => vscode.commands.executeCommand<string | undefined>("valystrum.thumbsDown", arg);
const feedbackSent = async () => (await calls("/api/ide/feedback")).map((l) => l.body);
const THANKS = "Valystrum: thank you. Sent: the rule, the reason and your words, never code or a file name.";
const NOT_OFFERED = "Valystrum: This Valystrum does not offer this to the editor yet. Ask an owner to update Valystrum.";
async function withFeedback(fn: () => Promise<void>): Promise<void> {
  await control("config", { features: [...ALL_FEATURES, "feedback"] });
  try {
    await vscode.commands.executeCommand("valystrum.refresh");
    await waitFor("feedback offered", () => api.controller.offers("feedback"));
    await fn();
  } finally {
    api.setPrompts({});
    await control("config", { features: ALL_FEATURES });
    await vscode.commands.executeCommand("valystrum.refresh");
    await waitFor("feedback off", () => !api.controller.offers("feedback"));
  }
}

test("thumbs-down sends the rule, the reason and the note, nothing else", () => withFeedback(async () => {
  let note: string | undefined = "The query is parameterised two lines up.";
  api.setPrompts({
    pickFeedbackReason: async () => "advice_wrong",
    feedbackNote: async (validate) => { assert.ok(validate("x".repeat(281)), "more than 280 characters is refused"); assert.equal(validate("x".repeat(280)), undefined); return note; },
  });
  const before = (await log()).length;
  assert.equal(await thumbsDown({ finding: sqliOfA() }), THANKS);
  const posts = (await log()).slice(before).filter((l) => l.method === "POST");
  assert.deepEqual(posts.map((l) => [l.path, l.body]), [["/api/ide/feedback", { rule: SQLI, reason: "advice_wrong", note: "The query is parameterised two lines up." }]], "the rule, the reason and the note, no code or file");
  // An empty note is no note; Escape on the note sends nothing.
  note = "";
  await thumbsDown({ finding: sqliOfA() });
  assert.deepEqual((await feedbackSent()).at(-1), { rule: SQLI, reason: "advice_wrong" });
  const sent = (await feedbackSent()).length;
  note = undefined;
  assert.equal(await thumbsDown({ finding: sqliOfA() }), undefined);
  assert.equal((await feedbackSent()).length, sent, "nothing is sent when the note is cancelled");
}));

test("a note refused as a secret is offered again with its text", () => withFeedback(async () => {
  const offered: Array<string | undefined> = [];
  // The stub refuses any note with AKIA in it, as the platform refuses a note that holds a key.
  const secret = "the key AKIA-not-a-real-one is a test key";
  api.setPrompts({ pickFeedbackReason: async () => "not_a_problem", feedbackNote: async (_v, value) => { offered.push(value); return offered.length === 1 ? secret : "It is a test key."; } });
  const sent = (await feedbackSent()).length;
  assert.equal(await thumbsDown({ finding: sqliOfA() }), THANKS);
  assert.deepEqual(offered, [undefined, secret], "the same text, to take the secret out");
  assert.deepEqual((await feedbackSent()).slice(sent), [{ rule: SQLI, reason: "not_a_problem", note: secret }, { rule: SQLI, reason: "not_a_problem", note: "It is a test key." }], "the reason is kept");
}));

test("thumbs-down is hidden when the session does not list feedback", async () => {
  assert.equal(api.controller.offers("feedback"), false);
  const pkg = vscode.extensions.getExtension("valystrum.valystrum")!.packageJSON as { contributes: { menus: Record<string, Array<{ command: string; when?: string }>> } };
  const menus = Object.values(pkg.contributes.menus).flat().filter((m) => m.command === "valystrum.thumbsDown");
  assert.ok(menus.length >= 2 && menus.every((m) => m.when?.includes("valystrum.feedbackAvailable")), JSON.stringify(menus));
  let asked = 0;
  api.setPrompts({ pickFeedbackReason: async () => { asked++; return "other"; } });
  const sent = (await feedbackSent()).length;
  try {
    assert.equal(await thumbsDown({ finding: sqliOfA() }), NOT_OFFERED);
    assert.equal(asked, 0, "nothing is asked");
    assert.equal((await feedbackSent()).length, sent, "nothing is sent");
    await vscode.commands.executeCommand("valystrum.howToFix", { finding: sqliOfA() });
    assert.ok(!api.recommendation()!.includes("thumbsDown"), "the How to fix panel has no link for it");
  } finally {
    api.setPrompts({});
  }
});

test("thumbs-down: the How to fix panel offers it", () => withFeedback(async () => {
  await vscode.commands.executeCommand("valystrum.howToFix", { finding: sqliOfA() });
  const panel = (command: string) => `href="command:${command}?${encodeURIComponent(JSON.stringify([{ from: "panel" }]))}"`;
  assert.deepEqual(api.recommendation()!.match(/href="command:[^"]*"/g), [panel("valystrum.fixWithAssistant"), panel("valystrum.thumbsDown")]);
  api.setPrompts({ pickFeedbackReason: async () => "advice_unclear", feedbackNote: async () => "" });
  assert.equal(await thumbsDown({ from: "panel" }), THANKS);
  assert.deepEqual((await feedbackSent()).at(-1), { rule: SQLI, reason: "advice_unclear" }, "the rule of the finding the panel shows");
}));

test("a reused How to fix page can run the thumbs-down it now links to", async () => {
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await vscode.commands.executeCommand("valystrum.howToFix", { finding: sqliOfA() });
  assert.deepEqual(api.recommendationCommands(), ["valystrum.fixWithAssistant"], "opened by a Valystrum without feedback");
  await withFeedback(async () => {
    await vscode.commands.executeCommand("valystrum.howToFix", { finding: sqliOfA() });
    assert.deepEqual(api.recommendationCommands(), ["valystrum.fixWithAssistant", "valystrum.thumbsDown"]);
  });
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
});

const AGENT_FILE = "src/agent.ts";
const AGENT_TEXT = "export const x = 1;\neval(agentInput);\n";
const agentEval = { kind: "sast", ruleId: "SAST-agent-eval", title: "Dynamic code", message: "eval of input", severity: "high", line: 2, endLine: 2, column: null, endColumn: null, cwe: null, fix: "", suppressed: false, finding: null };
/** The agent tool as an agent calls it: through the editor, by name, with paths only. */
const agentCheck = async (paths: string[]) => {
  const r = await vscode.lm.invokeTool("valystrum_check_changes", { input: { paths }, toolInvocationToken: undefined });
  return r.content.map((p) => String((p as { value?: unknown }).value ?? "")).join("");
};
async function withAgent(cfg: Record<string, unknown>, fn: () => Promise<void>): Promise<void> {
  await fsp.writeFile(join(FIXTURE, "src", "agent.ts"), AGENT_TEXT);
  await control("config", { features: [...ALL_FEATURES, "gate"], scanFindings: { ...A_SCAN, [AGENT_FILE]: [agentEval] }, ...cfg });
  api.resetAgentBudget();
  try {
    await vscode.commands.executeCommand("git.refresh");
    await vscode.commands.executeCommand("valystrum.refresh");
    await waitFor("the gate's verdict", () => api.folders()[0]!.verdict);
    await fn();
  } finally {
    await control("config", { features: ALL_FEATURES, scanStatus: "ok", scanDelayMs: 0 });
    api.resetAgentBudget();
    await fsp.rm(join(FIXTURE, "src", "agent.ts"), { force: true });
    await vscode.commands.executeCommand("valystrum.refresh");
  }
}

test("the agent tool checks saved files as a save would and answers findings and the verdict", () => withAgent({}, async () => {
  assert.ok(vscode.lm.tools.some((t) => t.name === "valystrum_check_changes"), "offered to the editor's agents");
  const doc = await vscode.workspace.openTextDocument(file(AGENT_FILE));
  const editor = await vscode.window.showTextDocument(doc);
  await editor.edit((e) => e.insert(new vscode.Position(0, 0), "// UNSAVED_AGENT_9d2e\n"));
  try {
    const before = (await calls("/api/ide/scan")).length;
    const answer = await agentCheck([AGENT_FILE]);
    const sent = (await calls("/api/ide/scan")).slice(before);
    assert.deepEqual(sent.map((l) => l.body), [{ repo: "acme/web", branch: "main", files: [{ path: AGENT_FILE, content: AGENT_TEXT }] }], "the saved text, never what is typed and not saved");
    assert.ok(answer.startsWith(`${AGENT_FILE}: checked, 1 finding\n- high, line 2: Dynamic code (SAST-agent-eval)\n`), answer);
    assert.match(answer, /\nMerge gate: blocked\. Blocked by /);
    assert.ok(api.folders()[0]!.repo.all("low", true).some((x) => x.ruleId === "SAST-agent-eval"), "the findings show in the editor, as a save's do");
  } finally {
    await vscode.window.showTextDocument(doc);
    await vscode.commands.executeCommand("workbench.action.files.revert");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  }
}));

test("the agent tool: an ignored file and a .env file are never sent", () => withAgent({}, async () => {
  const before = (await calls("/api/ide/scan")).length;
  const answer = await agentCheck(["src/local.ts", ".env"]);
  assert.equal((await calls("/api/ide/scan")).length, before, "no request");
  assert.ok(answer.includes("src/local.ts: not sent: git ignores it\n"), answer);
  assert.ok(answer.includes(".env: not sent: it is a secrets file by its name\n"), answer);
  assert.ok(!answer.includes("Merge gate: pass"), answer);
}));

test("the agent tool: a busy scanner answers not checked, never pass", () => withAgent({ scanStatus: "delayed" }, async () => {
  const answer = await agentCheck([AGENT_FILE]);
  assert.ok(answer.startsWith(`${AGENT_FILE}: not checked: Valystrum is busy: the check shares the scanner with saves. Try again in a moment.\n`), answer);
  assert.ok(!answer.includes("Merge gate: pass"), answer);
}));

test("the agent tool: a second call while one runs, and a seventh in ten minutes, are refused", () => withAgent({ scanDelayMs: 1500 }, async () => {
  const before = (await calls("/api/ide/scan")).length;
  const first = agentCheck([AGENT_FILE]);
  await waitFor("the first check under way", async () => (await calls("/api/ide/scan")).length > before);
  assert.equal(await agentCheck([AGENT_FILE]), "Not checked: A check is already running. Ask again when it has answered.");
  assert.match(await first, /^src\/agent\.ts: checked/);
  await control("config", { scanDelayMs: 0 });
  // A check counts when it starts, whatever it sends.
  for (let i = 2; i <= 6; i++) assert.doesNotMatch(await agentCheck(["src/local.ts"]), /^Not checked: /, `check ${i}`);
  assert.equal(await agentCheck([AGENT_FILE]), "Not checked: At most 6 checks in 10 minutes. Ask again in 10 minutes.");
}));

test("the agent tool: a path outside the workspace is not sent", () => withAgent({}, async () => {
  const outside = join(FIXTURE, "..", "outside-agent.ts");
  await fsp.writeFile(outside, "eval(x);\n");
  try {
    const before = (await calls("/api/ide/scan")).length;
    const answer = await agentCheck([outside, "../outside-agent.ts"]);
    assert.equal((await calls("/api/ide/scan")).length, before, "no request");
    assert.equal(answer.split("\n").filter((l) => l.endsWith(": not sent: not in the workspace")).length, 2, answer);
  } finally {
    await fsp.rm(outside, { force: true });
  }
}));

const OTHER_PATH = "it is reached through a link, or by another spelling of its name";
const exists = (p: string) => fsp.stat(p).then(() => true, () => false);
/** A folder outside the workspace with a file in it, linked into it (a junction on Windows, which needs no rights). */
async function withLinks(fn: (paths: string[]) => Promise<void>): Promise<void> {
  const outside = await fsp.mkdtemp(join(tmpdir(), "valystrum-linked-"));
  await fsp.writeFile(join(outside, "far.ts"), "eval(farAway_51c0);\n");
  const linked = join(FIXTURE, "linked");
  const fileLink = join(FIXTURE, "src", "filelink.ts");
  await fsp.symlink(outside, linked, "junction");
  const paths = ["linked/far.ts"];
  // A link to a file needs a right Windows does not give by default.
  if (await fsp.symlink(join(outside, "far.ts"), fileLink, "file").then(() => true, () => false)) paths.push("src/filelink.ts");
  else console.log("       (no file link on this machine: not permitted)");
  try { await fn(paths); } finally {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await fsp.rm(fileLink, { force: true });
    await fsp.rm(linked, { recursive: true, force: true });
    await fsp.rm(outside, { recursive: true, force: true });
  }
}

test("the agent tool: a short name, another letter case or a link sends nothing a save would not", () => withAgent({}, async () => {
  await fsp.writeFile(join(FIXTURE, ".env.yml"), "token: SHORTNAME_77aa\n");
  await fsp.mkdir(join(FIXTURE, "node_modules", "excluded"), { recursive: true });
  await fsp.writeFile(join(FIXTURE, "node_modules", "excluded", "x.ts"), "eval(excluded_90bd);\n");
  try {
    await withLinks(async (links) => {
      const others = [...links];
      // Windows' 8.3 names (where the drive keeps them), and another letter case where the file system ignores case.
      for (const p of ["ENV~1.YML", "src/IGNORE~1.TS", "NODE_MODULES/excluded/x.ts"]) {
        if (await exists(join(FIXTURE, ...p.split("/")))) others.push(p); else console.log(`       (no such spelling on this machine: ${p})`);
      }
      if (process.platform === "win32") assert.ok(others.includes("NODE_MODULES/excluded/x.ts"), "Windows ignores case");
      const before = (await calls("/api/ide/scan")).length;
      for (let i = 0; i < others.length; i += 5) {
        const batch = others.slice(i, i + 5);
        const answer = await agentCheck(batch);
        for (const p of batch) assert.ok(answer.includes(`${p}: not sent: ${OTHER_PATH}\n`), `${p}\n${answer}`);
      }
      assert.equal((await calls("/api/ide/scan")).length, before, "no request");
    });
  } finally {
    await fsp.rm(join(FIXTURE, ".env.yml"), { force: true });
    await fsp.rm(join(FIXTURE, "node_modules"), { recursive: true, force: true });
  }
}));

test("a file reached through a link is not sent by a save, Scan this file or Scan changed files", () => withLinks(async (links) => {
  const before = (await log()).length;
  for (const rel of links) {
    const doc = await vscode.workspace.openTextDocument(file(rel));
    const editor = await vscode.window.showTextDocument(doc);
    await editor.edit((e) => e.insert(new vscode.Position(0, 0), "// saved through a link\n"));
    await doc.save();
    await vscode.commands.executeCommand("valystrum.scanFile");
  }
  await vscode.commands.executeCommand("git.refresh");
  await vscode.commands.executeCommand("valystrum.scanChanged");
  await new Promise((r) => setTimeout(r, 2500));
  assert.ok(!JSON.stringify((await log()).slice(before)).includes("farAway_51c0"), "nothing of the linked file left");
}));

test("the agent tool refuses a file over the size limit from its size, without reading it", () => withAgent({}, async () => {
  const big = join(FIXTURE, "src", "big.ts");
  // All zero bytes: read, it would be refused as not a text file.
  await fsp.writeFile(big, Buffer.alloc(600_000));
  try {
    assert.match(await agentCheck(["src/big.ts"]), /^src\/big\.ts: not sent: it is over 512,000 bytes\n/);
  } finally {
    await fsp.rm(big, { force: true });
  }
}));

test("the agent tool: a new file git has not listed yet counts for the verdict", () => withAgent({ gate: { block: ["critical"], source: "organisation", mode: "block" } }, async () => {
  const fresh = join(FIXTURE, "src", "fresh.ts");
  await control("config", { scanFindings: { "src/fresh.ts": [{ ...agentEval, severity: "critical" }] } });
  try {
    await vscode.commands.executeCommand("valystrum.refresh");
    await waitFor("a verdict that is not blocked", () => api.folders()[0]!.verdict && api.folders()[0]!.verdict!.kind !== "blocked");
    await fsp.writeFile(fresh, AGENT_TEXT);
    const answer = await agentCheck(["src/fresh.ts"]);
    assert.match(answer, /\nMerge gate: blocked\. /, answer);
  } finally {
    await control("config", { gate: { block: ["critical", "high"], source: "organisation", mode: "block" } });
    await fsp.rm(fresh, { force: true });
  }
}));

test("a remote with a password or token in its address is never sent, and the folder says what to fix", async () => {
  const cfg = join(FIXTURE, ".git", "config");
  const original = await fsp.readFile(cfg, "utf8");
  const before = (await log()).length;
  await fsp.writeFile(cfg, original.replace("https://github.com/acme/web.git", "https://dana:SECRET_TOKEN_9c1d@github.com/acme/web.git"));
  try {
    await vscode.commands.executeCommand("valystrum.refresh");
    await waitFor("the credentials message", () => phase().phase === "remote_credentials");
    assert.match(phase().tooltip, /password or token in its address/);
    assert.ok(!phase().tooltip.includes("SECRET_TOKEN"));
    await waitFor("findings gone", () => diags("src/a.ts").length === 0);
    const after = (await log()).slice(before);
    assert.ok(!JSON.stringify(after).includes("SECRET_TOKEN"), "the secret reached no request");
    assert.ok(!after.some((l) => l.path.startsWith("/api/ide/findings")), "no read at all for this folder");
    assert.ok(!api.stateDump().includes("SECRET_TOKEN"), "and none of the editor's storage");
    // A user name alone is stripped, not sent.
    await fsp.writeFile(cfg, original.replace("https://github.com/acme/web.git", "https://dana@github.com/acme/web.git"));
    await vscode.commands.executeCommand("valystrum.refresh");
    await waitFor("ready again", () => phase().phase === "ready" || phase().phase === "scanning");
    const read = (await calls("/api/ide/findings")).at(-1)!;
    assert.equal(read.query["remote"], "https://github.com/acme/web.git");
    assert.ok(!JSON.stringify(await log()).includes("dana@"), "the user name never left the machine");
  } finally {
    await fsp.writeFile(cfg, original);
  }
  await vscode.commands.executeCommand("valystrum.refresh");
  await waitFor("ready after restoring", () => phase().phase === "ready" || phase().phase === "scanning");
});

test("signing in again without signing out ends the previous connection on the server, and reads again", async () => {
  type G = { id: string; revoked: boolean };
  const before = (await control("grants")) as G[];
  assert.equal(before.filter((g) => !g.revoked).length, 1, "one live connection");
  const reads = (await calls("/api/ide/findings")).length;
  await vscode.commands.executeCommand("valystrum.signIn");
  await waitFor("a new grant", async () => ((await control("grants")) as G[]).length > before.length);
  const after = (await control("grants")) as G[];
  assert.deepEqual(after.filter((g) => !g.revoked).map((g) => g.id), [after.at(-1)!.id], "only the new connection is live");
  await waitFor("findings read again", async () => (await calls("/api/ide/findings")).length > reads);
  assert.ok(api.controller.signedIn);
  assert.equal(await api.ownSession(), undefined);
});

const LATE = "You signed out or changed account while it ran, so its answer was dropped.";

test("Check the fix: an answer that comes after another sign-in is dropped", async () => {
  const fromCheck = () => diags("src/a.ts").filter((d) => d.message.includes("checked from your saved file"));
  // Not right on top of the sign-in before: the test run's in-memory secret storage can then still answer the old session.
  await new Promise((r) => setTimeout(r, 3000));
  await control("config", { scanFindings: A_SCAN, scanDelayMs: 4000 });
  try {
    const finding = await waitFor("the finding", () => sqliOfA());
    const before = (await calls("/api/ide/scan")).length;
    const grants = ((await control("grants")) as unknown[]).length;
    const said = checkFix(finding);
    await waitFor("the check under way", async () => (await calls("/api/ide/scan")).length > before);
    await vscode.commands.executeCommand("valystrum.signIn");
    await waitFor("a new grant", async () => ((await control("grants")) as unknown[]).length > grants);
    assert.match((await said)!, new RegExp(`^Not checked, .*${LATE}`));
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual(fromCheck().map((d) => d.message), [], "the late findings are not applied");
  } finally {
    await control("config", { scanDelayMs: 0 });
  }
});

test("the agent tool: an answer that comes after sign-out is dropped", () => withAgent({ scanDelayMs: 4000 }, async () => {
  const before = (await calls("/api/ide/scan")).length;
  const answer = agentCheck([AGENT_FILE]);
  await waitFor("the check under way", async () => (await calls("/api/ide/scan")).length > before);
  await vscode.commands.executeCommand("valystrum.signOut");
  await waitFor("being signed out", () => !api.controller.signedIn);
  assert.equal(await answer, `Not checked: ${LATE}`);
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual(diags(AGENT_FILE).map((d) => d.message), [], "nothing came back after sign-out");
  await vscode.commands.executeCommand("valystrum.signIn");
  await waitFor("signed in again", () => api.controller.signedIn);
}));

test("signing out ends the grant on the server and forgets everything", async () => {
  await vscode.commands.executeCommand("valystrum.signOut");
  await waitFor("being signed out", () => !api.controller.signedIn);
  assert.equal(await signin.session(), null);
  assert.deepEqual(await signin.handOut([STUB]), []);
  const grants = (await control("grants")) as Array<{ revoked: boolean }>;
  assert.ok(grants.every((g) => g.revoked), "revoked on the server");
  await waitFor("diagnostics cleared", () => diags("src/b.ts").length === 0 && diags("package.json", "Valystrum packages").length === 0);
  assert.equal(phase().phase, "signed_out");
});
