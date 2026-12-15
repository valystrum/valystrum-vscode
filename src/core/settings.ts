/**
 * The settings a workspace can also set: what is sent (checking on save, package checks, excluded folders) and what is
 * shown (the lowest severity). The developer decides what leaves their machine, so a repository's own settings can only
 * ask for less to be sent or for more to be shown, never the other way. Only the findings on changed lines is the
 * developer's alone: it is declared application-wide, and the editor never hands an extension a workspace's value of it.
 */
import { atLeast, type Severity } from "./model.ts";

export interface SendSettings {
  scanOnSave: boolean;
  checkPackages: boolean;
  excludedFolders: string[];
  minimumSeverity: Severity;
  /** Show only the findings on lines the branch changed against the default branch. */
  showOnlyChangedLines: boolean;
}

/** A setting's value as the editor holds it, not checked yet. */
export type RawSendSettings = { [K in keyof SendSettings]?: unknown };

const severity = (v: unknown): Severity | undefined => (v === "critical" || v === "high" || v === "medium" || v === "low" ? v : undefined);
const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []);

/**
 * `own`: the developer's value (user settings, or the default). `workspace`: what the workspace's settings say, if anything.
 * Sending is on only when both say so, excluded folders are added together, and the lower minimum severity wins. The
 * changed-lines filter is the developer's own value: a repository's settings cannot change it either way.
 */
export function restrictOnly(own: RawSendSettings, workspace: RawSendSettings): SendSettings {
  const mine = severity(own.minimumSeverity) ?? "low";
  const theirs = severity(workspace.minimumSeverity) ?? mine;
  return {
    scanOnSave: own.scanOnSave !== false && workspace.scanOnSave !== false,
    checkPackages: own.checkPackages !== false && workspace.checkPackages !== false,
    excludedFolders: [...new Set([...names(own.excludedFolders), ...names(workspace.excludedFolders)])],
    minimumSeverity: atLeast(mine, theirs) ? theirs : mine,
    showOnlyChangedLines: own.showOnlyChangedLines !== false,
  };
}

/**
 * The person's own value of a setting no workspace may set (the server address, the organisation): their user settings,
 * else `fallback`. Read this way whatever scope the setting is declared with, since the editor applies a declared scope
 * only while the extension that declares it is enabled: the sign-in part reads these without declaring them.
 */
export const ownValue = (inspected: { globalValue?: unknown; workspaceValue?: unknown; workspaceFolderValue?: unknown } | undefined, fallback: string): string =>
  typeof inspected?.globalValue === "string" ? inspected.globalValue : fallback;
