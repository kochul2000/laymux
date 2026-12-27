import { toTerminalId } from "./pane-ids";
import { captureInputHistoryScope, clearTerminalInputHistory } from "./terminal-input-history";
import { writeToTerminal, writeToTerminalForRemote } from "./tauri-api";
import { useTerminalStore, type TerminalInstance } from "@/stores/terminal-store";
import { useWorkspaceStore } from "@/stores/workspace-store";

/**
 * Workspace-wide clear (issue #726, ADR-0137 — supersedes ADR-0113).
 *
 * Ctrl+Alt+L broadcasts one Ctrl+L keypress to every TerminalView pane of the
 * active workspace — exactly what pressing Ctrl+L in each pane by hand would
 * do. There is no per-activity text substitution and nothing to configure.
 *
 * Dock panes are out of scope: docks are fixed surfaces that survive workspace
 * switches, so they are not part of "this workspace".
 */

/** What a real Ctrl+L keypress sends. */
export const CTRL_L = "\x0c";

/** Why a pane was left untouched. */
export type WorkspaceClearSkipReason =
  /** No PTY session yet (pane still starting, or evicted while hidden). */
  "notReady";

export interface WorkspaceClearResult {
  /**
   * Terminals the Ctrl+L byte was successfully written to — not a guarantee
   * that the target interpreted it as "clear the screen". A program reading
   * its own stdin as data (rather than leaving line editing to the terminal)
   * receives it as a literal `\x0c`, same as a real keypress would.
   */
  cleared: string[];
  skipped: { terminalId: string; reason: WorkspaceClearSkipReason }[];
  /**
   * Terminals whose write was rejected. A remote client holding the control
   * lease and a PTY that died between planning and writing both land here —
   * without this array they would leave every list empty, which reads exactly
   * like "this workspace has no terminal panes".
   */
  failed: { terminalId: string; error: string }[];
}

/** True when the clear touched nothing at all — worth telling the user about. */
export function isNoOpClearResult(result: WorkspaceClearResult): boolean {
  return result.cleared.length === 0;
}

/** One-line summary for a log or a toast. */
export function summarizeClearResult(result: WorkspaceClearResult): string {
  const parts = [`cleared ${result.cleared.length}`];
  if (result.skipped.length > 0) parts.push(`skipped ${result.skipped.length}`);
  if (result.failed.length > 0) parts.push(`failed ${result.failed.length}`);
  return parts.join(", ");
}

/**
 * Content ids of a workspace's TerminalView layers in layout order, including
 * inactive stacked layers — the clear covers the whole grid (ADR-0297).
 */
export function terminalPaneIdsForWorkspace(workspaceId: string): string[] {
  const workspace = useWorkspaceStore.getState().workspaces.find((ws) => ws.id === workspaceId);
  if (!workspace) return [];
  return workspace.panes
    .flatMap((pane) => pane.layers)
    .filter((layer) => layer.view.type === "TerminalView")
    .map((layer) => layer.id);
}

async function writeCtrlL(
  paneId: string,
  instance: TerminalInstance | undefined,
  remoteLeaseId: string | undefined,
): Promise<{
  cleared?: string;
  skipped?: { terminalId: string; reason: "notReady" };
  failed?: { terminalId: string; error: string };
}> {
  const terminalId = toTerminalId(paneId);
  // `sessionReady` is undefined for instances registered before the backend
  // answered; only an explicit `false` means "no PTY yet".
  if (!instance || instance.sessionReady === false) {
    return { skipped: { terminalId, reason: "notReady" } };
  }
  try {
    const historyScope = captureInputHistoryScope(terminalId);
    await (remoteLeaseId === undefined
      ? writeToTerminal(terminalId, CTRL_L)
      : writeToTerminalForRemote(terminalId, CTRL_L, remoteLeaseId));
    clearTerminalInputHistory(terminalId, historyScope);
    return { cleared: terminalId };
  } catch (error) {
    return {
      failed: { terminalId, error: error instanceof Error ? error.message : String(error) },
    };
  }
}

/**
 * Production entry point: broadcast Ctrl+L to every TerminalView pane of a
 * workspace. Terminals are written to concurrently, and a rejected write
 * never stops the others. `remoteLeaseId` is the Remote lease holder that
 * requested it (ADR-0271); its writes carry that lease instead of Local input.
 */
export async function clearWorkspace(
  workspaceId: string,
  { remoteLeaseId }: { remoteLeaseId?: string } = {},
): Promise<WorkspaceClearResult> {
  const paneIds = terminalPaneIdsForWorkspace(workspaceId);
  const byId = new Map(
    useTerminalStore.getState().instances.map((instance) => [instance.id, instance]),
  );

  const outcomes = await Promise.all(
    paneIds.map((paneId) => writeCtrlL(paneId, byId.get(toTerminalId(paneId)), remoteLeaseId)),
  );

  const result: WorkspaceClearResult = { cleared: [], skipped: [], failed: [] };
  for (const outcome of outcomes) {
    if (outcome.cleared) result.cleared.push(outcome.cleared);
    if (outcome.skipped) result.skipped.push(outcome.skipped);
    if (outcome.failed) result.failed.push(outcome.failed);
  }
  recordWorkspaceClearOutcome(workspaceId, result);
  return result;
}

/**
 * A run that touched nothing, or only part of the workspace, is recorded
 * whichever surface asked for it (ADR-0414): the desktop shortcut has no
 * response to inspect, and a Remote or Automation caller's response is gone
 * once it is shown.
 */
function recordWorkspaceClearOutcome(workspaceId: string, result: WorkspaceClearResult): void {
  const summary = summarizeClearResult(result);
  if (isNoOpClearResult(result)) {
    console.warn(`[workspace clear] ${workspaceId}: nothing cleared — ${summary}`);
  } else if (result.skipped.length > 0 || result.failed.length > 0) {
    console.warn(`[workspace clear] ${workspaceId}: ${summary}`);
  }
  for (const failure of result.failed) {
    console.warn(`[workspace clear] ${failure.terminalId}: ${failure.error}`);
  }
}
