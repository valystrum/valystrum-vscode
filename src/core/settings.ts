/**
 * The settings a workspace can also set: what is sent (checking on save, package checks, excluded folders) and what is
 * shown (the lowest severity). The developer decides what leaves their machine, so a repository's own settings can only
 * ask for less to be sent or for more to be shown, never the other way.
 */
import { atLeast, type Severity } from "./model.ts";

export interface SendSettings {
  scanOnSave: boolean;
  checkPackages: boolean;
  excludedFolders: string[];
  minimumSeverity: Severity;
}

/** A setting's value as the editor holds it, not checked yet. */
export type RawSendSettings = { [K in keyof SendSettings]?: unknown };

const severity = (v: unknown): Severity | undefined => (v === "critical" || v === "high" || v === "medium" || v === "low" ? v : undefined);
const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []);

/**
 * `own`: the developer's value (user settings, or the default). `workspace`: what the workspace's settings say, if anything.
 * Sending is on only when both say so, excluded folders are added together, and the lower minimum severity wins.
 */
export function restrictOnly(own: RawSendSettings, workspace: RawSendSettings): SendSettings {
  const mine = severity(own.minimumSeverity) ?? "low";
  const theirs = severity(workspace.minimumSeverity) ?? mine;
  return {
    scanOnSave: own.scanOnSave !== false && workspace.scanOnSave !== false,
    checkPackages: own.checkPackages !== false && workspace.checkPackages !== false,
    excludedFolders: [...new Set([...names(own.excludedFolders), ...names(workspace.excludedFolders)])],
    minimumSeverity: atLeast(mine, theirs) ? theirs : mine,
  };
}
