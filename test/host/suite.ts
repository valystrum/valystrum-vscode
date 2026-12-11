import { strict as assert } from "node:assert";
import { promises as fsp } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { IDE_BETA } from "../../src/core/contract.ts";
import { test, waitFor } from "./harness.ts";

const STUB = process.env["VALYSTRUM_STUB_URL"]!;
const FIXTURE = process.env["VALYSTRUM_FIXTURE"]!;
const MARKER = "CONTENT_MARKER_7f3a";

type TestApi = {
  controller: { signedIn: boolean; phase(): { phase: string; text: string; tooltip: string }; scanDocument(d: vscode.TextDocument): Promise<void>; refreshAll(force: boolean): Promise<void> };
  setOpenExternal(fn: (uri: vscode.Uri) => Thenable<boolean>): void;
  session(): Promise<{ tokens: { accessToken: string; refreshToken: string }; baseUrl: string } | null>;
  mcpAvailable(): boolean;
  mcpEnabled(): boolean;
  stateDump(): string;
  folders(): Array<{ repo: { state: { kind: string }; name: string | null } }>;
};
let api: TestApi;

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
  const cmds = await vscode.commands.getCommands(true);
  for (const c of ["signIn", "signOut", "chooseOrganisation", "scanFile", "scanChanged", "refresh", "addMcpServer", "openHelp"]) assert.ok(cmds.includes(`valystrum.${c}`), c);
});

test("signed out, nothing is read or sent", async () => {
  assert.equal(phase().phase, "signed_out");
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual((await log()).filter((l) => l.path.startsWith("/api/ide")), []);
  assert.equal(diags("src/a.ts").length, 0);
});

test("a refused consent connects nothing", async () => {
  await control("config", { consent: "deny" });
  api.setOpenExternal(async (uri) => { void fetch(uri.toString(true)); return true; });
  const done = vscode.commands.executeCommand("valystrum.signIn");
  await waitFor("the consent request", async () => (await calls("/oauth/authorize")).length > 0);
  await new Promise((r) => setTimeout(r, 300));
  // the sign-in ends on its own once the browser's answer reaches the loopback
  await Promise.race([done, new Promise((r) => setTimeout(r, 3000))]);
  assert.equal(api.controller.signedIn, false);
  assert.equal(await api.session(), null);
  await control("config", { consent: "allow" });
});

test("sign-in uses a real loopback redirect and PKCE, and keeps the tokens in secret storage only", async () => {
  await control("config", { packages: { vulnerable: [{ ecosystem: "npm", name: "lodash", version: "4.17.20", advisories: [{ id: "CVE-2021-23337", severity: "high", fixedVersion: "4.17.21", summary: "x", kev: true, epss: 0.123 }] }], unanswered: [] } });
  let seen: URL | undefined;
  api.setOpenExternal(async (uri) => {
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

  const s = await api.session();
  assert.match(s!.tokens.accessToken, /^vsi_/);
  assert.match(s!.tokens.refreshToken, /^vsir_/);
  assert.ok(!api.stateDump().includes("vsi_") && !api.stateDump().includes("vsir_"), "no token in the editor's plain storage");
  assert.ok(!JSON.stringify(vscode.workspace.getConfiguration("valystrum")).includes("vsi_"));
});

test("the registration names the editor, and the loopback returns for both loopback names", async () => {
  const reg = (await calls("/api/oauth/register"))[0]!;
  assert.match(reg.body.client_name, /^Valystrum for /);
  assert.deepEqual(reg.body.redirect_uris, ["http://127.0.0.1/callback", "http://localhost/callback"]);
});

test("the last CI scan's findings are diagnostics: critical and high errors, medium warnings, low information, quiet ones left out", async () => {
  await waitFor("diagnostics of src/a.ts", () => diags("src/a.ts").length === 2);
  const a = diags("src/a.ts");
  const high = a.find((d) => d.code && (typeof d.code === "object" ? d.code.value : d.code) === "js.sql-injection")!;
  assert.equal(high.severity, vscode.DiagnosticSeverity.Error);
  assert.equal(high.range.start.line, 2);
  assert.equal(high.range.start.character, 0);
  assert.equal(high.range.end.character, 11);
  assert.match(high.message, /SQL injection: User input reaches a query/);
  assert.match(high.message, /last CI scan, commit abc1234/);
  assert.equal(a.find((d) => d.message.startsWith("Weak hash"))!.severity, vscode.DiagnosticSeverity.Warning);
  const b = diags("src/b.ts");
  assert.equal(b.length, 1, "the accepted risk is quiet");
  assert.equal(b[0]!.severity, vscode.DiagnosticSeverity.Information);
  assert.equal(b[0]!.range.start.line, 0);
});

test("hovering a finding shows what the platform knows, and the link back", async () => {
  const hovers = (await vscode.commands.executeCommand("vscode.executeHoverProvider", file("src/a.ts"), new vscode.Position(2, 4))) as vscode.Hover[];
  const text = hovers.flatMap((h) => h.contents.map((c) => (typeof c === "string" ? c : c.value))).join("\n");
  for (const want of ["SQL injection", "last CI scan, commit abc1234", "Use a parameterised query", "Asset: web-prod", "Faces the internet", "On 2 attack paths", "Control: A.8.28", "Status: open", "Open in Valystrum", `${STUB}/next/findings/f1`]) {
    assert.ok(text.includes(want.replace(/[.-]/g, (c) => `\\${c}`)) || text.includes(want), `hover has "${want}"`);
  }
});

test("a saved file is sent to be checked after a pause, never at once, and saving does not wait for it", async () => {
  await control("config", { scanFindings: { "src/a.ts": [{ kind: "sast", ruleId: "js.sql-injection", title: "SQL injection", message: "", severity: "high", line: 4, endLine: 4, column: null, endColumn: null, cwe: "CWE-89", fix: "", suppressed: false, finding: null }] } });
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
  assert.match(a[0]!.message, /checked from your saved file, CI scan commit abc1234/);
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

test("the phase 2 view stays hidden: this server speaks contract 1 only", async () => {
  const pkg = vscode.extensions.getExtension("valystrum.valystrum")!.packageJSON as { contributes: { views: { valystrum: Array<{ id: string; when?: string }> } } };
  assert.equal(pkg.contributes.views.valystrum.find((v) => v.id === "valystrum.bom")!.when, "valystrum.bomAvailable");
});

test("signing out ends the grant on the server and forgets everything", async () => {
  await vscode.commands.executeCommand("valystrum.signOut");
  await waitFor("being signed out", () => !api.controller.signedIn);
  assert.equal(await api.session(), null);
  const grants = (await control("grants")) as Array<{ revoked: boolean }>;
  assert.ok(grants.every((g) => g.revoked), "revoked on the server");
  await waitFor("diagnostics cleared", () => diags("src/b.ts").length === 0 && diags("package.json", "Valystrum packages").length === 0);
  assert.equal(phase().phase, "signed_out");
});
