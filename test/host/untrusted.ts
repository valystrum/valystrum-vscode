import { strict as assert } from "node:assert";
import * as vscode from "vscode";
import { runAll, test } from "./harness.ts";

const STUB = process.env["VALYSTRUM_STUB_URL"]!;

test("in a workspace that is not trusted the extension declares that it does not support it", async () => {
  assert.equal(vscode.workspace.isTrusted, false, "this run is in restricted mode");
  const ext = vscode.extensions.getExtension("valystrum.valystrum")!;
  assert.ok(ext);
  assert.equal(ext.packageJSON.capabilities.untrustedWorkspaces.supported, false);
});

test("even if the editor loads it, it registers no command and nothing reaches the server", async () => {
  const cmds = await vscode.commands.getCommands(true);
  assert.deepEqual(cmds.filter((c) => /^valystrum\.(signIn|signOut|chooseOrganisation|scanFile|scanChanged|refresh|addMcpServer|openHelp|openFinding)$/.test(c)), [], "no command of the extension");
  await new Promise((r) => setTimeout(r, 2000));
  const log = (await (await fetch(`${STUB}/__stub/log`)).json()) as Array<{ path: string }>;
  assert.deepEqual(log, [], "nothing reached the server");
});

test("the agent tool is not offered in an untrusted workspace", async () => {
  const ext = vscode.extensions.getExtension("valystrum.valystrum")!;
  const tools = ext.packageJSON.contributes.languageModelTools as Array<{ name: string; when?: string }>;
  assert.deepEqual(tools.map((t) => [t.name, t.when]), [["valystrum_check_changes", "isWorkspaceTrusted"]], "the editor offers it to agents only in a trusted workspace");
  // Called all the same, nothing runs: the extension registers the tool only once the workspace is trusted.
  const call = Promise.resolve(vscode.lm.invokeTool("valystrum_check_changes", { input: { paths: ["src/a.ts"] }, toolInvocationToken: undefined }));
  const outcome = await Promise.race([call.then(() => "answered", () => "refused"), new Promise((r) => setTimeout(() => r("no answer"), 5000))]);
  assert.notEqual(outcome, "answered");
  const log = (await (await fetch(`${STUB}/__stub/log`)).json()) as Array<{ path: string }>;
  assert.deepEqual(log, [], "nothing reached the server");
});

export async function run(): Promise<void> {
  await runAll();
}
