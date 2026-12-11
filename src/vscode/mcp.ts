import * as vscode from "vscode";

const KEY = "valystrum.mcp.enabled";

export interface McpRegistration extends vscode.Disposable {
  /** Whether this editor can register an MCP server for the user (`vscode.lm.registerMcpServerDefinitionProvider`, VS Code 1.101). */
  readonly available: boolean;
  /** Fills in the address of the organisation's MCP server for the editor's AI assistant. The assistant's own approval and grant stay its own. */
  enable(): Promise<"registered" | "unavailable" | "no_server">;
}

type Lm = { registerMcpServerDefinitionProvider?: (id: string, p: unknown) => vscode.Disposable };

/**
 * The one-click MCP registration. It is behind a feature check: an editor without the call (an older one, or a fork that
 * has not added it) still runs the extension, and the command then says so and copies the address instead.
 */
export function registerMcp(context: vscode.ExtensionContext, baseUrl: () => string | null): McpRegistration {
  const lm = (vscode as unknown as { lm?: Lm }).lm;
  const Http = (vscode as unknown as { McpHttpServerDefinition?: new (label: string, uri: vscode.Uri) => unknown }).McpHttpServerDefinition;
  const available = typeof lm?.registerMcpServerDefinitionProvider === "function" && typeof Http === "function";
  const changed = new vscode.EventEmitter<void>();
  let registration: vscode.Disposable | undefined;

  if (available) {
    registration = lm!.registerMcpServerDefinitionProvider!("valystrum.mcp", {
      onDidChangeMcpServerDefinitions: changed.event,
      provideMcpServerDefinitions: () => {
        const base = baseUrl();
        return base && context.globalState.get<boolean>(KEY) ? [new Http!("Valystrum", vscode.Uri.parse(`${base}/api/mcp`))] : [];
      },
    });
  }

  return {
    available,
    async enable() {
      const base = baseUrl();
      if (!base) return "no_server";
      if (!available) {
        await vscode.env.clipboard.writeText(`${base}/api/mcp`);
        return "unavailable";
      }
      await context.globalState.update(KEY, true);
      changed.fire();
      return "registered";
    },
    dispose() { registration?.dispose(); changed.dispose(); },
  };
}
