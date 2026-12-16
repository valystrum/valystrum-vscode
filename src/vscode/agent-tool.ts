/**
 * The language model tool an AI agent in the editor (such as Copilot) may call: it checks files of the workspace, named
 * by path, as saving them would, and answers their findings and the merge gate's verdict (Controller.checkForAgent).
 * The manifest offers it only in a trusted workspace; the extension registers it only there too.
 */
import * as vscode from "vscode";
import type { Controller } from "./controller.ts";

export const AGENT_TOOL = "valystrum_check_changes";

export function registerAgentTool(c: Controller): vscode.Disposable {
  // An editor without the language model tools API still activates, without the tool.
  if (typeof vscode.lm?.registerTool !== "function") return new vscode.Disposable(() => {});
  return vscode.lm.registerTool<{ paths: string[] }>(AGENT_TOOL, {
    async invoke(options, token) {
      // The editor checks the input against the declared schema; what reaches here is still taken as untrusted.
      const paths: unknown = options.input?.paths;
      const text = Array.isArray(paths) && paths.every((p) => typeof p === "string")
        ? await c.checkForAgent(paths, token)
        : "Not checked: give paths of files in the workspace, as a list of text.";
      return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(text)]);
    },
  });
}
