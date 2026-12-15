import * as vscode from "vscode";
import { normaliseBaseUrl } from "../core/api.ts";
import type { Severity } from "../core/model.ts";
import { restrictOnly, type RawSendSettings } from "../core/settings.ts";

export interface Settings {
  /** null when the setting is not an address the extension will talk to (it says so once, and does nothing). */
  baseUrl: string | null;
  rawBaseUrl: string;
  organisation: string;
  scanOnSave: boolean;
  minimumSeverity: Severity;
  excludedFolders: string[];
  checkPackages: boolean;
  showOnlyChangedLines: boolean;
}

export function readSettings(): Settings {
  const c = vscode.workspace.getConfiguration("valystrum");
  const raw = c.get<string>("serverUrl", "https://app.valystrum.io");
  const org = (c.get<string>("organisation", "") ?? "").trim();
  // The developer's own value and the workspace's are read apart: a repository can ask for less to be sent, never more.
  const own: RawSendSettings = {}, workspace: RawSendSettings = {};
  for (const key of ["scanOnSave", "checkPackages", "excludedFolders", "minimumSeverity", "showOnlyChangedLines"] as const) {
    const i = c.inspect(key);
    own[key] = i?.globalValue ?? i?.defaultValue;
    if (key !== "showOnlyChangedLines") workspace[key] = i?.workspaceFolderValue ?? i?.workspaceValue;
  }
  return {
    baseUrl: normaliseBaseUrl(raw),
    rawBaseUrl: raw,
    // A slug is letters, digits and hyphens; anything else is ignored rather than put in a web address.
    organisation: /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(org) ? org : "",
    ...restrictOnly(own, workspace),
  };
}
