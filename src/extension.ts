import * as vscode from "vscode";
import { noticeText } from "./core/model.ts";
import { registerAgentTool } from "./vscode/agent-tool.ts";
import { Controller, HELP_CONNECT_CI } from "./vscode/controller.ts";

let controller: Controller | undefined;

export async function activate(context: vscode.ExtensionContext) {
  // Nothing runs until the workspace is trusted (plan X5): no read of a remote, no request, no timer. The manifest also
  // declares that restricted workspaces are not supported, so the editor does not load this code at all until then.
  const begin = async () => {
    if (controller) return;
    controller = new Controller(context);
    context.subscriptions.push(controller);
    context.subscriptions.push(
      vscode.commands.registerCommand("valystrum.signIn", () => controller!.signIn()),
      vscode.commands.registerCommand("valystrum.signOut", () => controller!.signOut()),
      vscode.commands.registerCommand("valystrum.chooseOrganisation", () => controller!.chooseOrganisation()),
      vscode.commands.registerCommand("valystrum.scanFile", () => controller!.scanDocument(vscode.window.activeTextEditor?.document)),
      vscode.commands.registerCommand("valystrum.scanChanged", () => controller!.scanChanged()),
      vscode.commands.registerCommand("valystrum.refresh", () => controller!.refreshAll(true)),
      vscode.commands.registerCommand("valystrum.openHelp", () => vscode.env.openExternal(vscode.Uri.parse(HELP_CONNECT_CI))),
      vscode.commands.registerCommand("valystrum.openFinding", (arg: unknown) => {
        const a = arg && typeof arg === "object" ? (arg as { finding?: never; url?: unknown }) : {};
        return controller!.openFinding(a.finding, typeof a.url === "string" ? a.url : undefined);
      }),
      vscode.commands.registerCommand("valystrum.askToClose", (arg: unknown) => controller!.askToClose(arg)),
      vscode.commands.registerCommand("valystrum.howToFix", (arg: unknown) => controller!.howToFix(arg)),
      vscode.commands.registerCommand("valystrum.openPackage", (f: never, p: never) => controller!.openPackage(f, p)),
      vscode.commands.registerCommand("valystrum.explain", (arg: unknown) => controller!.explain(arg)),
      vscode.commands.registerCommand("valystrum.notAProblem", (arg: unknown) => controller!.notAProblem(arg)),
      vscode.commands.registerCommand("valystrum.fixWithAssistant", (arg: unknown) => controller!.fixWithAssistant(arg)),
      vscode.commands.registerCommand("valystrum.checkFix", (arg: unknown) => controller!.checkFix(arg)),
      vscode.commands.registerCommand("valystrum.thumbsDown", (arg: unknown) => controller!.thumbsDown(arg)),
      vscode.commands.registerCommand("valystrum.addMcpServer", async () => {
        const r = await controller!.addMcpServer();
        void vscode.window.showInformationMessage(noticeText(r));
      }),
      registerAgentTool(controller),
    );
    await controller.start();
  };

  if (vscode.workspace.isTrusted) await begin();
  else context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(() => { void begin(); }));

  return context.extensionMode === vscode.ExtensionMode.Test ? { test: () => controller?.testApi() } : undefined;
}

export function deactivate() {
  controller?.dispose();
  controller = undefined;
}
