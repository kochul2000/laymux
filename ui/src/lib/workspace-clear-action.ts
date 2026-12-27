import { clearWorkspace, type WorkspaceClearResult } from "./workspace-clear";

/**
 * The desktop UI's entry into the workspace clear (ADR-0137).
 *
 * Every UI entry point (both the Ctrl+Alt+L shortcut and the WorkspaceSelectorView
 * row button) goes through here. A no-op or partial run is recorded by
 * `clearWorkspace` itself (ADR-0414); only a rejected call is reported here.
 */
export async function runWorkspaceClearFromUi(
  workspaceId: string,
): Promise<WorkspaceClearResult | null> {
  try {
    return await clearWorkspace(workspaceId);
  } catch (err) {
    console.warn(`[workspace clear] ${workspaceId} failed:`, err);
    return null;
  }
}
