import * as vscode from "vscode";
import { normaliseBaseUrl } from "../core/api.ts";
import type { Severity } from "../core/model.ts";

export interface Settings {
  /** null when the setting is not an address the extension will talk to (it says so once, and does nothing). */
  baseUrl: string | null;
  rawBaseUrl: string;
  organisation: string;
  scanOnSave: boolean;
  minimumSeverity: Severity;
  excludedFolders: string[];
  checkPackages: boolean;
}

export function readSettings(): Settings {
  const c = vscode.workspace.getConfiguration("valystrum");
  const raw = c.get<string>("serverUrl", "https://app.valystrum.io");
  const min = c.get<string>("minimumSeverity", "low");
  const org = (c.get<string>("organisation", "") ?? "").trim();
  return {
    baseUrl: normaliseBaseUrl(raw),
    rawBaseUrl: raw,
    // A slug is letters, digits and hyphens; anything else is ignored rather than put in a web address.
    organisation: /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(org) ? org : "",
    scanOnSave: c.get<boolean>("scanOnSave", true),
    minimumSeverity: min === "critical" || min === "high" || min === "medium" ? min : "low",
    excludedFolders: c.get<string[]>("excludedFolders", []).filter((s) => typeof s === "string"),
    checkPackages: c.get<boolean>("checkPackages", true),
  };
}
