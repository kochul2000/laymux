import { useQuickTerminalStore } from "@/stores/quick-terminal-store";
import { keepGridFocusOnSlot } from "@/lib/keep-grid-focus-on-slot";
import { dropPaneOnWorkspace } from "@/lib/workspace-pane-drop";
import {
  isOriginalPaneCreationTarget,
  paneCreationTarget,
  resolveAutomationPane,
} from "@/lib/automation-pane-target";
import { persistSession } from "@/lib/persist-session";
import { useEffect } from "react";
import { requestWorkspaceClose, restoreWorkspaceClose } from "@/lib/workspace-close";
import { requestTerminalOutputReconnect } from "@/lib/terminal-output-reconnect";
import html2canvas from "html2canvas";
import { onAutomationRequest, automationResponse, type AutomationRequest } from "@/lib/tauri-api";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { useGridStore } from "@/stores/grid-store";
import { useDockStore } from "@/stores/dock-store";
import { useTerminalStore } from "@/stores/terminal-store";
import { useTerminalDisplayStore } from "@/stores/terminal-display-store";
import { useNotificationStore, type NotificationLevel } from "@/stores/notification-store";
import { useUiStore } from "@/stores/ui-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useFileViewerStore } from "@/stores/file-viewer-store";
import { usePaneRevealStore } from "@/stores/pane-reveal-store";
import { TERMINAL_AUTOMATION_READY_TIMEOUT_MS } from "@/lib/terminal-startup-coordinator";
import {
  abbreviatePath,
  computeCommandStatus,
  computeWorkspaceSummary,
  formatActivity,
  getStatusDisplaySettings,
  isWindowsProfile,
  mntPathToWindows,
  projectWorkspaceTerminals,
  shortWorkspaceLabel,
} from "@/lib/workspace-summary";
import {
  getTerminalInspector,
  getTerminalRenderCheckpointProvider,
  getTerminalScroller,
} from "@/lib/terminal-serialize-registry";
import type { TerminalRenderCheckpointTarget } from "@/lib/terminal-render-checkpoint";
import { toPaneId, toTerminalId } from "@/lib/pane-ids";
import { computePaneNumbers, GRID_EPS } from "@/lib/pane-numbers";
import {
  activeLayer,
  findLayerEntry,
  findLayerInWorkspaces,
  layerEntries,
} from "@/lib/pane-layers";
import { planPaneResize } from "@/hooks/usePaneResize";
import { collectSettingsSnapshot, saveAndApplySettingsSnapshot } from "@/lib/settings-snapshot";
import type { Settings } from "@/lib/tauri-api";
import type {
  DockPosition,
  ViewInstanceConfig,
  ViewType,
  Workspace,
  WorkspacePane,
} from "@/stores/types";
import { setWorkspaceHiddenWithFallback } from "@/lib/hidden-item-actions";
import {
  recordBridgeCounter,
  recordBridgeDeliveryLag,
  startFrontendHealthReporter,
} from "@/lib/frontend-health-reporter";
import {
  activatePaneLayer,
  focusDockPane,
  focusWorkspacePane,
  switchActiveWorkspace,
} from "@/lib/workspace-transition";
import {
  boundRemoteFileViewerResult,
  handleRemoteFileViewerRequest,
} from "@/lib/remote-file-viewer";
import * as navigationActions from "@/lib/navigation-actions";
import { stackPaneAt } from "@/lib/pane-stack-actions";
import { resolveNewPaneView } from "@/lib/pane-profile";
import { allLiveTerminalOutputV3Diagnostics } from "@/lib/terminal-output-v3-diagnostics";
import { clearWorkspace } from "@/lib/workspace-clear";
import { clearPane, paneClearWaitBudgetMs, resolvePaneClear } from "@/lib/pane-clear";
import { selectTerminalLastInputEntry } from "@/lib/terminal-last-input";
import { WORKTREE_ACTION_EVENT, type WorktreeViewAction } from "@/lib/worktree-view-control";
import { worktreeCacheMetrics } from "@/lib/worktree-snapshot-cache";

export interface HandlerResult {
  success: boolean;
  data?: unknown;
  error?: string;
}

/**
 * What the bridge listener dispatches an `automation-request` to.
 *
 * A named type because the hook takes it as a parameter — see
 * `useAutomationBridge` for why the listener's lifetime is tied to this
 * function's identity.
 */
export type AutomationRequestDispatch = (request: AutomationRequest) => Promise<HandlerResult>;

type Handler = (params: Record<string, unknown>) => HandlerResult;
type HandlerMap = Record<string, Record<string, Handler>>;
const SCREENSHOT_OCCLUDER_SELECTOR = '[data-screenshot-occluder="true"]';
const TERMINAL_SESSION_READY_TIMEOUT_MS = TERMINAL_AUTOMATION_READY_TIMEOUT_MS;
/**
 * The Rust bridge's per-request budget (`FRONTEND_RESPONSE_TIMEOUT` in
 * `src-tauri/src/automation_server/helpers.rs`). Every wait an async handler
 * does here has to fit inside it or the caller gets a `504` instead of an
 * answer. Mirrored as a constant — not a comment — so the assertion below can
 * fail when either side moves without the other.
 */
export const BRIDGE_REQUEST_BUDGET_MS = 5_000;
export const AUTOMATION_PANE_CLEAR_WAIT_BUDGET_MS = 3_000;
export const AUTOMATION_PANE_CLEAR_DEADLINE_MS = 4_000;
// Together with TerminalRenderCheckpointModel's 3-second catch-up timeout,
// provider discovery stays at 3.5 seconds inside the backend bridge's 5-second
// request budget, leaving time for serialization and IPC delivery.
const RENDER_CHECKPOINT_PROVIDER_WAIT_MS = 500;
const RENDER_CHECKPOINT_PROVIDER_POLL_MS = 20;

/**
 * How long `workspaces.switchActive` waits for the landing terminal's session
 * (issue #578). Shorter than `TERMINAL_SESSION_READY_TIMEOUT_MS` on purpose: a
 * switch must answer inside `BRIDGE_REQUEST_BUDGET_MS`, and unlike
 * `terminals.setFocus` it stays successful when the wait runs out — the
 * workspace really did become active either way. The remaining slack also has
 * to cover the switch itself (lazy workspace mount + React render), which
 * happens before the wait starts.
 */
export const WORKSPACE_SWITCH_LANDING_READY_TIMEOUT_MS = 3_500;

function ok(data: unknown): HandlerResult {
  return { success: true, data };
}

function err(message: string): HandlerResult {
  return { success: false, error: message };
}

// ── Shared helpers ────────────────────────────────────────────────

/** Stable layer ids resolve their owning workspace without a navigation step. */
function workspaceLayer(
  p: Record<string, unknown>,
): { layerId: string; ws: Workspace } | { err: HandlerResult } {
  if ((typeof p.layerId === "string") === (typeof p.terminalId === "string"))
    return { err: err("Exactly one of layerId or terminalId is required") };
  const rawId = typeof p.layerId === "string" ? p.layerId : toPaneId(p.terminalId as string);
  const found = findLayerInWorkspaces(useWorkspaceStore.getState().workspaces, rawId);
  if (!found) return { err: err(`Layer '${rawId}' not found`) };
  if (p.workspaceId != null && p.workspaceId !== found.workspace.id)
    return { err: err("Layer and workspaceId refer to different workspaces") };
  return { layerId: rawId, ws: found.workspace };
}

/** Check that a workspace ID exists, returning an error result if not. */
function checkWorkspaceExists(workspaceId: string): HandlerResult | null {
  const { workspaces } = useWorkspaceStore.getState();
  if (!workspaces.some((ws) => ws.id === workspaceId)) {
    return err(`Workspace '${workspaceId}' not found`);
  }
  return null;
}

/** Remote lease holder behind a Remote-requested clear (ADR-0271), if any. */
function remoteLeaseIdParam(params: Record<string, unknown>): string | undefined {
  const leaseId = params.remoteLeaseId;
  return typeof leaseId === "string" && leaseId.length > 0 ? leaseId : undefined;
}

/** Run a single-pane clear without exceeding the frontend bridge budget. */
async function runCappedPaneClear(
  paneId: string,
  remoteLeaseId: string | undefined,
): Promise<HandlerResult> {
  const settings = useSettingsStore.getState().paneClear;
  const configured = resolvePaneClear(settings);
  const effective = resolvePaneClear(settings, {
    maxWaitMs: AUTOMATION_PANE_CLEAR_WAIT_BUDGET_MS,
  });
  try {
    const result = await clearPane(paneId, settings, {
      maxWaitMs: AUTOMATION_PANE_CLEAR_WAIT_BUDGET_MS,
      hardDeadlineMs: AUTOMATION_PANE_CLEAR_DEADLINE_MS,
      remoteLeaseId,
    });
    return ok({
      paneId,
      ...result,
      waitCapped: paneClearWaitBudgetMs(effective) < paneClearWaitBudgetMs(configured),
      interruptRounds: effective.interruptRounds,
      settleMs: effective.settleMs,
    });
  } catch (error) {
    return err(`Pane clear error: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Find a terminal instance by id. */
function findTerminalInstance(terminalId: string) {
  return (
    useTerminalStore.getState().instances.find((instance) => instance.id === terminalId) ?? null
  );
}

/** Resolve pane index for a terminal within its workspace. */
function resolveTerminalPaneIndex(terminalId: string, workspaceId: string): number {
  const workspace = useWorkspaceStore.getState().workspaces.find((ws) => ws.id === workspaceId);
  if (!workspace) return -1;
  return findLayerEntry(workspace.panes, toPaneId(terminalId))?.slotIndex ?? -1;
}

/** Check if two 1D ranges overlap (with tolerance for floating point). */
function rangesOverlap(a: number, aLen: number, b: number, bLen: number): boolean {
  return a < b + bLen - GRID_EPS && b < a + aLen - GRID_EPS;
}

type NeighborEntry = { paneIndex: number; paneNumber: number | null; terminalId: string | null };

/** Compute directional neighbors for a pane in the grid. */
function computeNeighbors(
  panes: WorkspacePane[],
  targetIndex: number,
  paneNumbers: Map<string, number>,
): Record<string, NeighborEntry | null> {
  const target = panes[targetIndex];
  if (!target) return { left: null, right: null, above: null, below: null };

  const result: Record<string, NeighborEntry | null> = {
    left: null,
    right: null,
    above: null,
    below: null,
  };

  for (let i = 0; i < panes.length; i++) {
    if (i === targetIndex) continue;
    const other = panes[i];
    // Neighbors are slots; each reports its visible (active-layer) content (ADR-0297).
    const otherContent = activeLayer(other);
    const entry: NeighborEntry = {
      paneIndex: i,
      paneNumber: paneNumbers.get(otherContent.id) ?? null,
      terminalId: otherContent.view.type === "TerminalView" ? toTerminalId(otherContent.id) : null,
    };

    // Right: other starts where target ends on x-axis, y ranges overlap
    if (
      Math.abs(other.x - (target.x + target.w)) < GRID_EPS &&
      rangesOverlap(target.y, target.h, other.y, other.h)
    ) {
      if (!result.right || other.y < panes[result.right.paneIndex].y) result.right = entry;
    }
    // Left: other ends where target starts on x-axis
    if (
      Math.abs(other.x + other.w - target.x) < GRID_EPS &&
      rangesOverlap(target.y, target.h, other.y, other.h)
    ) {
      if (!result.left || other.y < panes[result.left.paneIndex].y) result.left = entry;
    }
    // Below: other starts where target ends on y-axis
    if (
      Math.abs(other.y - (target.y + target.h)) < GRID_EPS &&
      rangesOverlap(target.x, target.w, other.x, other.w)
    ) {
      if (!result.below || other.x < panes[result.below.paneIndex].x) result.below = entry;
    }
    // Above: other ends where target starts on y-axis
    if (
      Math.abs(other.y + other.h - target.y) < GRID_EPS &&
      rangesOverlap(target.x, target.w, other.x, other.w)
    ) {
      if (!result.above || other.x < panes[result.above.paneIndex].x) result.above = entry;
    }
  }

  return result;
}

/** Find the workspace and pane for a given terminal ID. */
function findTerminalContext(terminalId: string) {
  const { workspaces, activeWorkspaceId } = useWorkspaceStore.getState();
  const { instances } = useTerminalStore.getState();
  const terminal = instances.find((i) => i.id === terminalId);
  if (!terminal) return null;

  const workspace = workspaces.find((ws) => ws.id === terminal.workspaceId);
  if (!workspace) return null;

  // The terminal is a content layer; `pane` is the slot that holds it (ADR-0297).
  const entry = findLayerEntry(workspace.panes, toPaneId(terminalId));
  const paneIndex = entry ? entry.slotIndex : -1;
  const pane = entry ? entry.slot : null;

  return { terminal, workspace, pane, paneIndex, entry, activeWorkspaceId };
}

function findDockPaneContext(terminalId: string) {
  const { docks } = useDockStore.getState();
  for (const dock of docks) {
    const paneIndex = dock.panes.findIndex(
      (pane) => pane.view.type === "TerminalView" && toTerminalId(pane.id) === terminalId,
    );
    if (paneIndex >= 0) {
      return {
        dock,
        pane: dock.panes[paneIndex],
        paneIndex,
      };
    }
  }
  return null;
}

/** Resolve a deterministic terminal id from workspace layout, before TerminalView mounts. */
function findWorkspacePaneContext(terminalId: string) {
  const { workspaces } = useWorkspaceStore.getState();
  for (const workspace of workspaces) {
    const entry = layerEntries(workspace.panes).find(
      ({ layer }) => layer.view.type === "TerminalView" && toTerminalId(layer.id) === terminalId,
    );
    if (entry) {
      return { workspace, pane: entry.slot, paneIndex: entry.slotIndex, layer: entry.layer };
    }
  }
  return null;
}

function isTerminalSessionReady(terminalId: string): boolean {
  const terminal = findTerminalInstance(terminalId);
  // Tests and restored in-memory fixtures created before sessionReady existed
  // omit the flag; an explicit false is the only not-ready registered state.
  return terminal !== null && terminal.sessionReady !== false;
}

function quickTerminalCanFocus(id: string, requireVisible: boolean): boolean {
  const quick = useQuickTerminalStore.getState();
  return (
    quick.session?.id === id &&
    !quick.session.failed &&
    !quick.pending &&
    (!requireVisible || quick.visible)
  );
}

function waitForTerminalSessionReady(
  terminalId: string,
  timeoutMs = TERMINAL_SESSION_READY_TIMEOUT_MS,
): Promise<boolean> {
  if (isTerminalSessionReady(terminalId)) return Promise.resolve(true);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (ready: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(ready);
    };
    const unsubscribe = useTerminalStore.subscribe(() => {
      if (isTerminalSessionReady(terminalId)) finish(true);
    });
    const timer = setTimeout(() => finish(false), timeoutMs);
    // Close the check→subscribe race if session creation completed between the
    // fast-path read above and listener registration.
    if (isTerminalSessionReady(terminalId)) finish(true);
  });
}

/**
 * Wake a queued terminal for a backend Automation write without moving the user
 * (ADR-0324). The reveal request prioritizes the pane in the startup queue and
 * lets a background workspace mount it hidden; the PTY starts rendererless
 * (ADR-0161), so the active workspace and keyboard focus never change.
 */
async function prepareTerminalForAutomation(terminalId: string): Promise<HandlerResult> {
  if (isTerminalSessionReady(terminalId)) {
    return ok({ terminalId, ready: true });
  }

  const terminal = findTerminalInstance(terminalId);
  const workspaceCtx = findWorkspacePaneContext(terminalId);
  const dockCtx = findDockPaneContext(terminalId);
  if (!terminal && !workspaceCtx && !dockCtx) {
    return err(`Terminal '${terminalId}' not found`);
  }

  // The startup coordinator keys priority requests by layer (content) id. A
  // stacked slot's id names only its first layer, so a hidden layer must be
  // requested by its own id (ADR-0297).
  const paneId = workspaceCtx?.layer.id ?? dockCtx?.pane.id;
  const releaseReveal = paneId ? usePaneRevealStore.getState().requestReveal(paneId) : () => {};

  try {
    const ready = await waitForTerminalSessionReady(terminalId);
    if (!ready) {
      return err(`Terminal '${terminalId}' did not become ready before timeout`);
    }
    return ok({ terminalId, ready: true });
  } finally {
    releaseReveal();
  }
}

/**
 * Project slots into the external pane list: one entry per content layer
 * (ADR-0297). `id`/`view`/`terminalId`/`paneNumber` describe the layer;
 * `paneIndex` and the rect describe its slot; the stack fields say where the
 * layer sits. Unstacked workspaces produce the pre-stack entries plus the
 * additive stack fields.
 */
function enrichPanes(panes: WorkspacePane[], paneNumbers: Map<string, number>) {
  return layerEntries(panes).map(({ slot, slotIndex, layer, layerIndex, active }) => ({
    id: layer.id,
    x: slot.x,
    y: slot.y,
    w: slot.w,
    h: slot.h,
    view: layer.view,
    paneIndex: slotIndex,
    paneNumber: paneNumbers.get(layer.id) ?? null,
    terminalId: layer.view.type === "TerminalView" ? toTerminalId(layer.id) : null,
    slotId: slot.id,
    layerIndex,
    layerCount: slot.layers.length,
    activeLayer: active,
  }));
}

/** Spatial number of the focused slot's visible content, or null. */
function focusedContentNumber(
  panes: WorkspacePane[],
  focusedPaneIndex: number | null,
  paneNumbers: Map<string, number>,
): number | null {
  const slot = focusedPaneIndex != null ? panes[focusedPaneIndex] : undefined;
  return slot ? (paneNumbers.get(activeLayer(slot).id) ?? null) : null;
}

function selectorStatusForTerminal(
  terminal: ReturnType<typeof useTerminalStore.getState>["instances"][number],
) {
  const { claude, codex, grok } = useSettingsStore.getState();
  const display = getStatusDisplaySettings(terminal.activity, claude, codex, grok);
  return computeCommandStatus(
    terminal.lastExitCode,
    terminal.outputActive,
    terminal.activityMessage,
    terminal.activity,
    terminal.title,
    display.mode,
    display.delimiter,
    terminal.codexTurn,
    terminal.task,
  );
}

function selectorDisplayForTerminal(
  terminal: ReturnType<typeof useTerminalStore.getState>["instances"][number],
) {
  const { pathEllipsis } = useSettingsStore.getState().workspaceSelector;
  const cwd = terminal.cwd
    ? abbreviatePath(
        isWindowsProfile(terminal.profile) ? mntPathToWindows(terminal.cwd) : terminal.cwd,
        pathEllipsis,
      )
    : null;
  const lastInput = selectTerminalLastInputEntry(terminal);
  return {
    environment: shortWorkspaceLabel(terminal.label),
    activity: formatActivity(terminal.activity),
    cwd,
    lastInput: lastInput?.text ?? null,
    lastInputAt: lastInput?.timestamp ?? null,
  };
}

function selectorSummaryForWorkspace(workspace: Workspace) {
  const { instances } = useTerminalStore.getState();
  const { notifications } = useNotificationStore.getState();
  const projected = projectWorkspaceTerminals(
    workspace.id,
    workspace.panes,
    instances,
    useTerminalDisplayStore.getState().contexts,
  );
  const summary = computeWorkspaceSummary(workspace.id, projected, new Map(), notifications);
  const lastCommand = summary.lastCommand;
  let displayLastCommand = null;
  if (lastCommand) {
    const { claude, codex, grok } = useSettingsStore.getState();
    const display = getStatusDisplaySettings(lastCommand.activity, claude, codex, grok);
    displayLastCommand = {
      command: lastCommand.command,
      timestamp: lastCommand.timestamp,
      status: computeCommandStatus(
        lastCommand.exitCode,
        lastCommand.outputActive,
        lastCommand.activityMessage,
        lastCommand.activity,
        lastCommand.title,
        display.mode,
        display.delimiter,
        lastCommand.codexTurn,
        lastCommand.task,
      ),
    };
  }
  return {
    branch: summary.branch,
    cwd: summary.cwd,
    terminalCount: summary.terminalCount,
    lastCommand: displayLastCommand,
    latestNotification: summary.latestNotification,
  };
}

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function isCanvasCoveredByScreenshotOccluder(rect: DOMRect): boolean {
  if (rect.width <= 0 || rect.height <= 0) return false;
  return Array.from(document.querySelectorAll<HTMLElement>(SCREENSHOT_OCCLUDER_SELECTOR)).some(
    (element) => {
      const style = window.getComputedStyle(element);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
        return false;
      }
      const overlayRect = element.getBoundingClientRect();
      return overlayRect.width > 0 && overlayRect.height > 0 && rectsOverlap(rect, overlayRect);
    },
  );
}

const handlers: HandlerMap = {
  workspaces: {
    list: () => {
      const { workspaces, activeWorkspaceId, workspaceDisplayOrder } = useWorkspaceStore.getState();
      const { hiddenWorkspaceIds } = useUiStore.getState();
      const enrichedWorkspaces = workspaces.map((workspace) => {
        const paneNumbers = computePaneNumbers(workspace.panes);
        return {
          ...workspace,
          hidden: hiddenWorkspaceIds.has(workspace.id),
          panes: enrichPanes(workspace.panes, paneNumbers),
          selectorSummary: selectorSummaryForWorkspace(workspace),
        };
      });
      return ok({
        workspaces: enrichedWorkspaces,
        activeWorkspaceId,
        workspaceDisplayOrder,
        pendingWorkspaceCloses: useWorkspaceStore.getState().pendingWorkspaceCloses,
        workspaceCloseServerTime: Date.now(),
      });
    },
    getActive: () => {
      const ws = useWorkspaceStore.getState().getActiveWorkspace();
      if (!ws) return ok({ workspace: null });
      const { focusedPaneIndex } = useGridStore.getState();
      const paneNumbers = computePaneNumbers(ws.panes);
      const enriched = {
        ...ws,
        focusedPaneIndex,
        focusedPaneNumber: focusedContentNumber(ws.panes, focusedPaneIndex, paneNumbers),
        panes: enrichPanes(ws.panes, paneNumbers),
      };
      return ok({ workspace: enriched });
    },
    // Landing focus is resolved by the shared rule, never inherited: the grid's
    // focusedPaneIndex describes the workspace we are leaving, so carrying it
    // over pointed the surface at an unrelated pane — or at none at all — in the
    // target workspace (issue #578).
    switchActive: (p) => {
      const result = switchActiveWorkspace(p.id as string);
      // An unknown id must not answer `switched` — it changed nothing, and the
      // async path below would otherwise wait on a terminal of the workspace
      // that stayed active. Same contract as `remove`/`rename`.
      if (!result.switched) return err(`Workspace '${p.id}' not found`);
      const { landing } = result;
      return ok({
        switched: p.id,
        landingPaneIndex: landing?.paneIndex ?? null,
        landingPaneNumber: landing?.paneNumber ?? null,
        landingTerminalId: landing?.terminalId ?? null,
      });
    },
    add: (p) => {
      const { layouts } = useWorkspaceStore.getState();
      const layoutId = (p.layoutId as string | undefined) ?? layouts[0]?.id;
      if (!layoutId) return err("No layouts available");
      const before = useWorkspaceStore.getState().workspaces;
      // cwd is applied while building the workspace, so creation never touches
      // the active workspace (ADR-0324).
      const cwd = typeof p.cwd === "string" && p.cwd ? p.cwd : undefined;
      useWorkspaceStore.getState().addWorkspace(p.name as string, layoutId, { cwd });
      const after = useWorkspaceStore.getState().workspaces;
      const newWs = after.find((ws) => !before.some((b) => b.id === ws.id));
      if (!newWs) return err(`Failed to create workspace: layout '${layoutId}' not found`);

      const updatedWs = useWorkspaceStore.getState().workspaces.find((ws) => ws.id === newWs.id)!;
      return ok({
        created: true,
        workspace: { id: updatedWs.id, name: updatedWs.name, paneCount: updatedWs.panes.length },
      });
    },
    requestClose: (p) => {
      const id = p.id as string;
      if (!requestWorkspaceClose(id)) return err("Cannot close missing or last visible workspace");
      return ok({
        closing: id,
        pendingWorkspaceCloses: useWorkspaceStore.getState().pendingWorkspaceCloses,
        workspaceCloseServerTime: Date.now(),
      });
    },
    restoreClose: (p) => {
      const id = p.id as string;
      if (!restoreWorkspaceClose(id))
        return err("Workspace close has already expired or was cancelled");
      return ok({ restored: id });
    },
    remove: (p) => {
      const id = p.id as string;
      const wsErr = checkWorkspaceExists(id);
      if (wsErr) return wsErr;
      if (useWorkspaceStore.getState().workspaces.length <= 1)
        return err("Cannot close the last workspace");
      const state = useWorkspaceStore.getState();
      if (
        !state.pendingWorkspaceCloses.some((item) => item.id === id) &&
        state.getOrderedWorkspaces().length <= 1
      )
        return err("Cannot close the last workspace");
      const wasActive = useWorkspaceStore.getState().activeWorkspaceId === id;
      useWorkspaceStore.getState().removeWorkspace(id);
      if (wasActive) {
        switchActiveWorkspace(useWorkspaceStore.getState().activeWorkspaceId, {
          preserveDockFocus: useDockStore.getState().focusedDock !== null,
        });
      }
      return ok({ removed: id });
    },
    rename: (p) => {
      const id = p.id as string;
      const wsErr = checkWorkspaceExists(id);
      if (wsErr) return wsErr;
      useWorkspaceStore.getState().renameWorkspace(id, p.name as string);
      return ok({ renamed: id });
    },
    reorder: (p) => {
      useWorkspaceStore
        .getState()
        .reorderWorkspaces(p.fromId as string, p.toId as string, p.position as "top" | "bottom");
      return ok({ reordered: true });
    },
    getSummary: (p) => {
      const wsId = p.id as string;
      const { instances } = useTerminalStore.getState();
      const { notifications } = useNotificationStore.getState();
      const summary = computeWorkspaceSummary(wsId, instances, new Map(), notifications);
      return ok({ summary });
    },
  },

  grid: {
    getState: (p) => {
      const { editMode, focusedPaneIndex } = useGridStore.getState();
      const { activeWorkspaceId } = useWorkspaceStore.getState();
      const state = useWorkspaceStore.getState();
      const activeWs = state.getActiveWorkspace();
      const ws = state.workspaces.find((w) => w.id === (p.workspaceId ?? activeWorkspaceId));
      if (!ws) return err(`Workspace '${p.workspaceId}' not found`);
      const paneNumbers = ws ? computePaneNumbers(ws.panes) : new Map<string, number>();
      // Summary so an orchestrator can map paneNumber <-> terminalId in one call.
      const panes = ws
        ? layerEntries(ws.panes)
            .map(({ layer, slotIndex, active }) => ({
              paneNumber: paneNumbers.get(layer.id) ?? null,
              paneIndex: slotIndex,
              paneId: layer.id,
              terminalId: layer.view.type === "TerminalView" ? toTerminalId(layer.id) : null,
              activeLayer: active,
            }))
            .sort((a, b) => (a.paneNumber ?? 0) - (b.paneNumber ?? 0))
        : [];
      const focusedPaneNumber = activeWs
        ? focusedContentNumber(activeWs.panes, focusedPaneIndex, computePaneNumbers(activeWs.panes))
        : null;
      // Keyboard focus lives on two axes — grid pane and dock pane — and only one
      // holds it at a time (entering a dock nulls focusedPaneIndex and vice versa).
      // Resolve the winner here so callers never have to join the two stores; a
      // caller that guesses from focusedPaneIndex alone would target the wrong
      // pane whenever a dock terminal is focused.
      const { focusedDock, focusedDockPaneId } = useDockStore.getState();
      const focusedDockPane =
        focusedDock !== null
          ? (useDockStore
              .getState()
              .getDock(focusedDock)
              ?.panes.find((p) => p.id === focusedDockPaneId) ?? null)
          : null;
      const focusedTerminalId =
        focusedDock !== null
          ? focusedDockPane?.view.type === "TerminalView"
            ? toTerminalId(focusedDockPane.id)
            : null
          : focusedPaneIndex != null
            ? (() => {
                const slot = activeWs?.panes[focusedPaneIndex];
                const layer = slot ? activeLayer(slot) : null;
                return layer?.view.type === "TerminalView" ? toTerminalId(layer.id) : null;
              })()
            : null;
      return ok({
        editMode,
        focusedPaneIndex,
        focusedPaneNumber,
        focusedDock,
        focusedDockPaneId,
        focusedTerminalId,
        activeWorkspaceId,
        workspaceId: ws.id,
        panes,
      });
    },
    setEditMode: (p) => {
      useGridStore.getState().setEditMode(p.enabled as boolean);
      return ok({ editMode: p.enabled });
    },
    focusPane: (p) => {
      const ctx = resolveAutomationPane({ ...p, paneIndex: p.index ?? p.paneIndex });
      if ("err" in ctx) return ctx.err;
      if (!focusWorkspacePane(ctx.ws.id, ctx.paneIndex))
        return err(`Workspace '${ctx.ws.id}' is closing or unavailable`);
      return ok({ focusedPaneIndex: ctx.paneIndex });
    },
    simulateHover: (p) => {
      const idx = p.index != null ? (p.index as number) : null;
      useGridStore.getState().setAutomationHover(idx);
      return ok({ automationHoverIndex: idx });
    },
  },

  // Remote step navigation (issue #474, ADR-0039): shared orchestration with
  // the desktop keyboard shortcuts via navigation-actions.
  navigation: {
    spatialStep: (p) => {
      const direction = p.direction;
      if (direction !== "prev" && direction !== "next") {
        return err(`Invalid direction '${String(direction)}': expected "prev" or "next"`);
      }
      const excludedPaneIds = p.excludedPaneIds;
      if (
        excludedPaneIds !== undefined &&
        (!Array.isArray(excludedPaneIds) || excludedPaneIds.some((id) => typeof id !== "string"))
      ) {
        return err("Invalid excludedPaneIds: expected an array of pane id strings");
      }
      const excludedWorkspaceIds = p.excludedWorkspaceIds;
      if (
        excludedWorkspaceIds !== undefined &&
        (!Array.isArray(excludedWorkspaceIds) ||
          excludedWorkspaceIds.some((id) => typeof id !== "string"))
      ) {
        return err("Invalid excludedWorkspaceIds: expected an array of workspace id strings");
      }
      return ok(
        navigationActions.spatialStep(
          direction,
          new Set<string>((excludedPaneIds as string[] | undefined) ?? []),
          new Set<string>((excludedWorkspaceIds as string[] | undefined) ?? []),
        ),
      );
    },
    // Remote form of the desktop pane.focus shortcut (ADR-0269).
    directionStep: (p) => {
      const direction = p.direction;
      if (
        direction !== "up" &&
        direction !== "down" &&
        direction !== "left" &&
        direction !== "right"
      ) {
        return err(
          `Invalid direction '${String(direction)}': expected "up", "down", "left" or "right"`,
        );
      }
      return ok(navigationActions.directionStep(direction));
    },
    notificationStep: (p) => {
      const direction = p.direction;
      if (direction !== "recent" && direction !== "oldest") {
        return err(`Invalid direction '${String(direction)}': expected "recent" or "oldest"`);
      }
      return ok(navigationActions.notificationStep(direction));
    },
  },

  panes: {
    split: (p) => {
      const ctx = resolveAutomationPane(p);
      if ("err" in ctx) return ctx.err;
      // The new slot is inserted after `idx`, shifting later slot indices; keep
      // the keyboard on the slot the user had focused (ADR-0298, ADR-0324).
      keepGridFocusOnSlot(() =>
        useWorkspaceStore.getState().splitPane(
          ctx.paneIndex,
          p.direction as "horizontal" | "vertical",
          ctx.ws.id,
          p.profile || p.cwd
            ? {
                type: "TerminalView",
                ...(p.profile ? { profile: p.profile } : {}),
                ...(p.cwd ? { lastCwd: p.cwd } : {}),
              }
            : undefined,
        ),
      );
      const newPaneIndex = ctx.paneIndex + 1;
      // Auto-convert EmptyView to TerminalView so MCP splits create usable terminals
      const wsBeforeConvert = useWorkspaceStore
        .getState()
        .workspaces.find((w) => w.id === ctx.ws.id);
      const newSlotBefore = wsBeforeConvert?.panes[newPaneIndex];
      const newPaneBefore = newSlotBefore ? activeLayer(newSlotBefore) : undefined;
      if (newPaneBefore) {
        if (newPaneBefore.view.type !== "TerminalView" || p.profile) {
          const viewConfig: ViewInstanceConfig = { type: "TerminalView" };
          if (p.profile) viewConfig.profile = p.profile as string;
          if (p.cwd) viewConfig.lastCwd = p.cwd as string;
          useWorkspaceStore.getState().setPaneView(newPaneIndex, viewConfig, undefined, ctx.ws.id);
        }
        // 명시 CWD는 store가 pane 공개 전에 시딩한다. 여기서는 뷰 변환만 수행한다.
      }
      const ws = useWorkspaceStore.getState().workspaces.find((w) => w.id === ctx.ws.id);
      const newSlot = ws?.panes[newPaneIndex];
      const newPane = newSlot ? { ...newSlot, ...activeLayer(newSlot) } : undefined;
      const terminalId = newPane?.view.type === "TerminalView" ? toTerminalId(newPane.id) : null;
      // PTY readiness is stricter than React registration: TerminalView enters
      // the store before its async backend session creation resolves.
      const terminalReady = terminalId ? isTerminalSessionReady(terminalId) : false;
      return ok({
        split: true,
        newPane: newPane
          ? {
              id: newPane.id,
              terminalId,
              paneIndex: newPaneIndex,
              paneNumber: ws ? (computePaneNumbers(ws.panes).get(newPane.id) ?? null) : null,
              x: newPane.x,
              y: newPane.y,
              w: newPane.w,
              h: newPane.h,
              ready: terminalReady,
            }
          : null,
        totalPanes: ws?.panes.length ?? 0,
        _hint:
          terminalId && !terminalReady
            ? "Terminal ID is allocated but its PTY is still starting. write_to_terminal waits automatically without moving focus. Use focus_terminal only for an explicitly requested focus change."
            : undefined,
      });
    },
    // ADR-0297: a stacked slot loses one layer (`layerId`, or the active one) and
    // stays; the last layer takes the slot with it.
    remove: (p) => {
      const ctx = resolveAutomationPane(p);
      if ("err" in ctx) return ctx.err;
      const layerId = typeof p.layerId === "string" ? p.layerId : undefined;
      if (layerId && !ctx.pane.layers.some((layer) => layer.id === layerId)) {
        return err(`Layer '${layerId}' is not in pane ${ctx.paneIndex}`);
      }
      const before = ctx.ws.panes.length;
      const removed = keepGridFocusOnSlot(() =>
        useWorkspaceStore.getState().removePaneById(layerId ?? activeLayer(ctx.pane).id),
      );
      if (!removed) return err("Cannot close the last pane");
      const ws = useWorkspaceStore.getState().workspaces.find((w) => w.id === ctx.ws.id);
      const slotRemoved = (ws?.panes.length ?? before) < before;
      const remainingLayers = slotRemoved ? 0 : (ws?.panes[ctx.paneIndex]?.layers.length ?? 0);
      return ok({ removed: true, slotRemoved, remainingLayers });
    },
    closeById: (p) => {
      const paneId = p.paneId;
      if (typeof paneId !== "string" || !paneId.trim()) return err("paneId required");
      const workspaceState = useWorkspaceStore.getState();
      const workspace = workspaceState.workspaces.find((ws) =>
        ws.panes.some((slot) => slot.layers.some((layer) => layer.id === paneId)),
      );
      if (workspace) {
        const removed = keepGridFocusOnSlot(() => workspaceState.removePaneById(paneId));
        return removed ? ok({ closed: paneId }) : err("Cannot close the last pane");
      }
      const dockState = useDockStore.getState();
      const dock = dockState.docks.find((item) => item.panes.some((pane) => pane.id === paneId));
      if (!dock) return err(`Pane '${paneId}' not found`);
      if (dock.panes.length <= 1) return err("Cannot close the last dock pane");
      dockState.removeDockPane(dock.position, paneId);
      if (dockState.focusedDock === dock.position && dockState.focusedDockPaneId === paneId) {
        focusDockPane(dock.position);
      }
      return ok({ closed: paneId });
    },
    // ADR-0339·0361: Remote has no EmptyView picker. Always create a terminal;
    // the host setting gates profile inheritance from the selected layer.
    stackById: (p) => {
      const paneId = p.paneId;
      if (typeof paneId !== "string" || !paneId.trim()) return err("paneId required");
      const workspace = useWorkspaceStore.getState().getActiveWorkspace();
      const entry = workspace ? findLayerEntry(workspace.panes, paneId) : null;
      if (!entry) return err(`Pane '${paneId}' is not in the active workspace`);
      const source = entry.layer;
      if (source.view.type !== "TerminalView") return err(`Pane '${paneId}' is not a terminal`);
      const layerId = stackPaneAt(
        entry.slotIndex,
        resolveNewPaneView(source, { type: "TerminalView" }),
        source.id,
      );
      // The source content ID fixes the CWD before the new layer is published.
      return layerId
        ? ok({ stacked: paneId, layerId, terminalId: toTerminalId(layerId) })
        : err(`Pane '${paneId}' could not be stacked`);
    },
    // ADR-0297: stack a new layer on a slot. Mirrors `split`: MCP callers get a
    // usable terminal by default, and an explicit cwd beats the inherited seed.
    stack: (p) => {
      const ctx = resolveAutomationPane(p);
      if ("err" in ctx) return ctx.err;
      const viewType = ((p.viewType as string | undefined) ?? "TerminalView") as ViewType;
      const view: ViewInstanceConfig = { type: viewType };
      if (viewType === "TerminalView") {
        if (p.profile) view.profile = p.profile as string;
        if (p.cwd) view.lastCwd = p.cwd as string;
      }
      // ADR-0328: preserve the displayed layer at insertion time. Activating and
      // restoring it later would expose a navigation/focus change to the user.
      const layerId = useWorkspaceStore
        .getState()
        .stackPane(
          ctx.paneIndex,
          resolveNewPaneView(activeLayer(ctx.pane), view),
          { activate: false },
          ctx.ws.id,
        );
      if (!layerId) return err(`Pane ${ctx.paneIndex} could not be stacked`);
      const ws = useWorkspaceStore.getState().workspaces.find((w) => w.id === ctx.ws.id);
      const entry = ws ? findLayerEntry(ws.panes, layerId) : null;
      const terminalId = viewType === "TerminalView" ? toTerminalId(layerId) : null;
      const terminalReady = terminalId ? isTerminalSessionReady(terminalId) : false;
      return ok({
        stacked: true,
        newPane: entry
          ? {
              id: layerId,
              terminalId,
              paneIndex: ctx.paneIndex,
              paneNumber: computePaneNumbers(ws!.panes).get(layerId) ?? null,
              layerIndex: entry.layerIndex,
              layerCount: entry.slot.layers.length,
              ready: terminalReady,
            }
          : null,
        _hint:
          terminalId && !terminalReady
            ? "Terminal ID is allocated but its PTY is still starting. write_to_terminal waits for readiness without changing the displayed layer."
            : undefined,
      });
    },
    // ADR-0297: show one stacked layer (by layer id or terminal id).
    activateLayer: (p) => {
      if ("focus" in p) {
        return err(
          "focus is not supported by layer display. Use the separate focus_terminal tool.",
        );
      }
      const rawId =
        typeof p.layerId === "string"
          ? p.layerId
          : typeof p.terminalId === "string"
            ? toPaneId(p.terminalId)
            : null;
      if (!rawId) return err("layerId or terminalId required");
      const found = findLayerInWorkspaces(useWorkspaceStore.getState().workspaces, rawId);
      if (!found) return err(`Layer '${rawId}' not found`);
      if (!activatePaneLayer(found.workspace.id, rawId, { focus: false })) {
        return err(
          "Cannot replace the focused input layer. Use the separate focus_terminal tool to navigate.",
        );
      }
      return ok({
        activated: rawId,
        workspaceId: found.workspace.id,
        paneIndex: found.entry.slotIndex,
        layerIndex: found.entry.layerIndex,
        focused: false,
      });
    },
    // ADR-0298: the rearrangements a user makes by dragging (ADR-0297 2nd scope)
    // or dropping a pane on a workspace. Like split/stack, none of them move
    // keyboard focus; the store actions keep each moved layer shown.
    moveLayer: (p) => {
      const found = workspaceLayer(p);
      if ("err" in found) return found.err;
      const targetIndex = p.targetPaneIndex as number;
      const ctx = resolveAutomationPane({ workspaceId: found.ws.id, paneIndex: targetIndex });
      if ("err" in ctx) return ctx.err;
      const index = typeof p.index === "number" ? p.index : undefined;
      const moved = keepGridFocusOnSlot(() =>
        useWorkspaceStore.getState().moveLayer(found.layerId, ctx.pane.id, index),
      );
      const entry = findLayerEntry(
        useWorkspaceStore.getState().workspaces.find((w) => w.id === ctx.ws.id)!.panes,
        found.layerId,
      );
      return ok({
        moved,
        paneIndex: entry?.slotIndex ?? null,
        layerIndex: entry?.layerIndex ?? null,
        layerCount: entry?.slot.layers.length ?? null,
        totalPanes: useWorkspaceStore.getState().workspaces.find((w) => w.id === ctx.ws.id)!.panes
          .length,
      });
    },
    extractLayer: (p) => {
      const found = workspaceLayer(p);
      if ("err" in found) return found.err;
      if (p.direction !== "horizontal" && p.direction !== "vertical") {
        return err("direction must be 'horizontal' or 'vertical'");
      }
      const direction = p.direction;
      const slotId = keepGridFocusOnSlot(() =>
        useWorkspaceStore.getState().extractLayer(found.layerId, direction),
      );
      if (!slotId) return err(`Layer '${found.layerId}' is not stacked; nothing to extract`);
      const ws = useWorkspaceStore.getState().workspaces.find((w) => w.id === found.ws.id)!;
      return ok({
        extracted: true,
        slotId,
        paneIndex: ws.panes.findIndex((pane) => pane.id === slotId),
        totalPanes: ws.panes.length,
      });
    },
    merge: (p) => {
      const src = resolveAutomationPane({ workspaceId: p.workspaceId, paneIndex: p.sourceIndex });
      if ("err" in src) return src.err;
      const tgt = resolveAutomationPane({ workspaceId: p.workspaceId, paneIndex: p.targetIndex });
      if ("err" in tgt) return tgt.err;
      if (src.pane.id === tgt.pane.id) return err("sourceIndex and targetIndex must differ");
      const merged = keepGridFocusOnSlot(() =>
        useWorkspaceStore.getState().mergeSlotIntoStack(src.pane.id, tgt.pane.id),
      );
      if (!merged) {
        return err(
          `Pane ${p.sourceIndex as number} could not be stacked onto pane ${p.targetIndex as number}`,
        );
      }
      const ws = useWorkspaceStore.getState().workspaces.find((w) => w.id === src.ws.id)!;
      const paneIndex = ws.panes.findIndex((pane) => pane.id === tgt.pane.id);
      return ok({
        merged: true,
        paneIndex,
        layerCount: ws.panes[paneIndex]?.layers.length ?? null,
        totalPanes: ws.panes.length,
      });
    },
    moveToWorkspace: (p) => {
      const layerId = p.layerId;
      if (layerId != null && (typeof layerId !== "string" || !layerId))
        return err("layerId must be a non-empty string");
      const ctx = resolveAutomationPane({
        ...p,
        paneId: p.paneId ?? layerId,
        workspaceId: p.sourceWorkspaceId,
      });
      if ("err" in ctx) return ctx.err;
      const workspaceId = p.workspaceId;
      const target = useWorkspaceStore.getState().workspaces.find((w) => w.id === workspaceId);
      if (!target) return err(`Workspace '${String(workspaceId)}' not found`);
      const placement = p.placement ?? "into";
      if (placement !== "into" && placement !== "before" && placement !== "after")
        return err("placement must be into, before or after");
      const slotId = ctx.pane.id;
      if (typeof layerId === "string" && !ctx.pane.layers.some((layer) => layer.id === layerId))
        return err("layerId does not belong to the source pane");
      const moved = dropPaneOnWorkspace(
        typeof layerId === "string" ? { layerId } : slotId,
        target.id,
        placement,
      );
      if (!moved) return err("Pane could not be moved to that workspace");
      const paneIndex = moved.panes.findIndex((pane) =>
        typeof layerId === "string"
          ? pane.layers.some((layer) => layer.id === layerId)
          : pane.id === slotId,
      );
      if (paneIndex < 0) return err(`Pane ${p.paneIndex as number} could not be moved`);
      return ok({
        moved: true,
        workspaceId: moved.id,
        paneIndex,
        paneNumber:
          computePaneNumbers(moved.panes).get(activeLayer(moved.panes[paneIndex]).id) ?? null,
        totalPanes: moved.panes.length,
      });
    },
    setView: (p) => {
      const ctx = resolveAutomationPane(p);
      if ("err" in ctx) return ctx.err;
      const view = p.view as { type: string; [key: string]: unknown };
      useWorkspaceStore
        .getState()
        .setPaneView(ctx.paneIndex, { ...view, type: view.type as ViewType }, undefined, ctx.ws.id);
      return ok({ viewSet: true });
    },
    resize: (p) => {
      const ctx = resolveAutomationPane(p);
      if ("err" in ctx) return ctx.err;
      // Resize is *against the neighbor*: the shared boundary moves and both
      // sides follow, exactly like a divider drag. Resizing the target pane
      // alone would overlap or gap its neighbors (issue #590). The transport
      // only carries dw/dh, so x/y deltas are not part of this contract.
      const delta = p.delta as Partial<Pick<WorkspacePane, "w" | "h">>;
      const plan = planPaneResize(ctx.ws.panes, ctx.paneIndex, delta);
      if (!plan.ok) return err(plan.error);
      const store = useWorkspaceStore.getState();
      for (const { index, rect } of plan.updates) {
        store.resizePane(index, rect, ctx.ws.id);
      }
      return ok({ resized: true, panesChanged: plan.updates.length });
    },
    swap: (p) => {
      const srcCtx = resolveAutomationPane({
        workspaceId: p.workspaceId,
        paneIndex: p.sourceIndex,
      });
      if ("err" in srcCtx) return srcCtx.err;
      const tgtCtx = resolveAutomationPane({
        workspaceId: p.workspaceId,
        paneIndex: p.targetIndex,
      });
      if ("err" in tgtCtx) return tgtCtx.err;
      useWorkspaceStore.getState().swapPanes(srcCtx.paneIndex, tgtCtx.paneIndex, srcCtx.ws.id);
      return ok({ swapped: true });
    },
  },

  docks: {
    list: () => {
      const { docks } = useDockStore.getState();
      return ok({ docks });
    },
    setActiveView: (p) => {
      useDockStore.getState().setDockActiveView(p.position as DockPosition, p.view as ViewType);
      return ok({ set: true });
    },
    toggleVisible: (p) => {
      useDockStore.getState().toggleDockVisible(p.position as DockPosition);
      return ok({ toggled: true });
    },
    setSize: (p) => {
      const size = typeof p.size === "number" ? p.size : 240;
      useDockStore.getState().setDockSize(p.position as DockPosition, size);
      return ok({ set: true });
    },
    setViews: (p) => {
      const views = Array.isArray(p.views) ? (p.views as ViewType[]) : [];
      const store = useDockStore.getState();
      const docks = store.docks.map((d) => (d.position === p.position ? { ...d, views } : d));
      useDockStore.setState({ docks });
      return ok({ set: true });
    },
    splitPane: (p) => {
      const paneId = typeof p.paneId === "string" ? p.paneId : undefined;
      const direction = (p.direction === "vertical" ? "vertical" : "horizontal") as
        "horizontal" | "vertical";
      useDockStore.getState().splitDockPane(p.position as DockPosition, direction, paneId);
      return ok({ split: true });
    },
    removeDockPane: (p) => {
      useDockStore.getState().removeDockPane(p.position as DockPosition, p.paneId as string);
      return ok({ removed: true });
    },
    setDockPaneView: (p) => {
      const view = p.view as { type: string; [key: string]: unknown };
      useDockStore.getState().setDockPaneView(p.position as DockPosition, p.paneId as string, {
        ...view,
        type: view.type as ViewType,
      });
      return ok({ viewSet: true });
    },
    toggleLayoutMode: () => {
      useDockStore.getState().toggleLayoutMode();
      const { layoutMode } = useDockStore.getState();
      return ok({ layoutMode });
    },
  },

  terminals: {
    list: () => {
      const { instances } = useTerminalStore.getState();
      const { workspaces } = useWorkspaceStore.getState();
      const quickId = useQuickTerminalStore.getState().session?.id;
      const projectedById = new Map(instances.map((instance) => [instance.id, instance]));
      for (const workspace of workspaces) {
        for (const terminal of projectWorkspaceTerminals(
          workspace.id,
          workspace.panes,
          instances,
          useTerminalDisplayStore.getState().contexts,
        )) {
          projectedById.set(terminal.id, terminal);
        }
      }
      // Memoize per-workspace number maps so we compute each ws once.
      const numbersByWs = new Map<string, Map<string, number>>();
      const enriched = [...projectedById.values()].map((inst) => {
        const ws = workspaces.find((w) => w.id === inst.workspaceId);
        const paneId = toPaneId(inst.id);
        const entry = ws ? findLayerEntry(ws.panes, paneId) : null;
        const paneIndex = entry ? entry.slotIndex : -1;
        const pane = entry ? entry.slot : null;
        let paneNumber: number | null = null;
        if (ws) {
          let numbers = numbersByWs.get(ws.id);
          if (!numbers) {
            numbers = computePaneNumbers(ws.panes);
            numbersByWs.set(ws.id, numbers);
          }
          paneNumber = numbers.get(paneId) ?? null;
        }
        return {
          ...inst,
          ...(inst.id === quickId ? { quickTerminal: true } : {}),
          paneIndex: paneIndex >= 0 ? paneIndex : null,
          paneNumber,
          panePosition: pane ? { x: pane.x, y: pane.y, w: pane.w, h: pane.h } : null,
          selectorStatus: selectorStatusForTerminal(inst),
          selectorDisplay: selectorDisplayForTerminal(inst),
        };
      });
      return ok({ instances: enriched });
    },
    get: (p) => {
      const ctx = findTerminalContext(p.id as string);
      if (!ctx) return err(`Terminal '${p.id}' not found`);
      const { terminal, workspace, pane, paneIndex, entry, activeWorkspaceId } = ctx;
      const paneNumber = entry
        ? (computePaneNumbers(workspace.panes).get(entry.layer.id) ?? null)
        : null;
      return ok({
        terminal: {
          ...terminal,
          paneIndex: paneIndex >= 0 ? paneIndex : null,
          paneNumber,
          panePosition: pane ? { x: pane.x, y: pane.y, w: pane.w, h: pane.h } : null,
        },
        workspace: {
          id: workspace.id,
          name: workspace.name,
          isActive: workspace.id === activeWorkspaceId,
        },
      });
    },
    identify: (p) => {
      const ctx = findTerminalContext(p.id as string);
      if (!ctx) return err(`Terminal '${p.id}' not found`);
      const { terminal, workspace, pane, paneIndex, entry, activeWorkspaceId } = ctx;
      const { focusedPaneIndex } = useGridStore.getState();
      const paneNumbers = computePaneNumbers(workspace.panes);

      return ok({
        terminal: {
          id: terminal.id,
          profile: terminal.profile,
          syncGroup: terminal.syncGroup,
          cwd: terminal.cwd,
          branch: terminal.branch,
          activity: terminal.activity,
          isFocused: terminal.isFocused,
        },
        workspace: {
          id: workspace.id,
          name: workspace.name,
          isActive: workspace.id === activeWorkspaceId,
          totalPanes: workspace.panes.length,
        },
        pane:
          pane && entry
            ? {
                id: entry.layer.id,
                index: paneIndex,
                number: paneNumbers.get(entry.layer.id) ?? null,
                x: pane.x,
                y: pane.y,
                w: pane.w,
                h: pane.h,
                isFocusedPane:
                  workspace.id === activeWorkspaceId &&
                  focusedPaneIndex === paneIndex &&
                  entry.active,
                // Where this terminal sits in its slot stack (ADR-0297).
                stack: {
                  position: entry.layerIndex,
                  count: pane.layers.length,
                  active: entry.active,
                  layerIds: pane.layers.map((layer) => layer.id),
                },
              }
            : null,
        neighbors: pane ? computeNeighbors(workspace.panes, paneIndex, paneNumbers) : null,
      });
    },
    setFocus: (p) => {
      const terminalId = p.id as string;
      if (typeof terminalId === "string" && terminalId.startsWith("quick-")) {
        const quick = useQuickTerminalStore.getState();
        if (!quickTerminalCanFocus(terminalId, false))
          return err(`Terminal '${terminalId}' is unavailable`);
        quick.show();
        return ok({ focused: terminalId });
      }
      const terminal = findTerminalInstance(terminalId);
      const dockCtx = findDockPaneContext(terminalId);
      const workspaceCtx = dockCtx ? null : findWorkspacePaneContext(terminalId);
      if (!terminal && !dockCtx && !workspaceCtx) {
        return err(`Terminal '${terminalId}' not found`);
      }

      // Auto-switch workspace if terminal is in a different workspace.
      // Dock terminals are app-global, so focusing them must not switch workspaces.
      const { activeWorkspaceId } = useWorkspaceStore.getState();
      const terminalWorkspaceId = workspaceCtx?.workspace.id ?? terminal?.workspaceId;
      const switchedWorkspace =
        !dockCtx && terminalWorkspaceId !== undefined && terminalWorkspaceId !== activeWorkspaceId;
      // Update focusedPaneIndex to match the target terminal's pane
      const paneIndex =
        workspaceCtx?.paneIndex ??
        (terminalWorkspaceId ? resolveTerminalPaneIndex(terminalId, terminalWorkspaceId) : -1);
      if (dockCtx) {
        if (!focusDockPane(dockCtx.dock.position, dockCtx.pane.id))
          return err(`Terminal '${terminalId}' is unavailable`);
      } else if (terminalWorkspaceId && paneIndex >= 0) {
        // The terminal may sit on an inactive stacked layer (ADR-0297).
        if (!activatePaneLayer(terminalWorkspaceId, toPaneId(terminalId)))
          return err(`Workspace '${terminalWorkspaceId}' is closing or unavailable`);
      }

      if (terminal) useTerminalStore.getState().setTerminalFocus(terminalId);
      return ok({
        focused: terminalId,
        paneIndex: !dockCtx && paneIndex >= 0 ? paneIndex : undefined,
        dockPosition: dockCtx?.dock.position,
        dockPaneId: dockCtx?.pane.id,
        switchedWorkspace: switchedWorkspace ? terminalWorkspaceId : undefined,
      });
    },
    reconnectOutput: (p) => {
      const id = p.id as string;
      return requestTerminalOutputReconnect(id)
        ? ok({ started: true })
        : err(`Terminal '${id}' is not mounted`);
    },
    // Dump xterm's reflowed buffer (text + isWrapped per line) for automated
    // reflow verification (issue #285). Reads the live xterm line model, not the
    // PTY ring buffer, so it reflects wrapping state after a width change.
    dumpBuffer: (p) => {
      const terminalId = p.id as string;
      if (!findTerminalInstance(terminalId)) return err(`Terminal '${terminalId}' not found`);
      const inspector = getTerminalInspector(toPaneId(terminalId));
      if (!inspector) return err(`Terminal '${terminalId}' has no live buffer`);
      const limit = typeof p.limit === "number" ? p.limit : 300;
      return ok(inspector(limit));
    },
    scroll: (p) => {
      const terminalId = p.id as string;
      if (!findTerminalInstance(terminalId)) return err(`Terminal '${terminalId}' not found`);
      const scroller = getTerminalScroller(toPaneId(terminalId)) ?? getTerminalScroller(terminalId);
      if (!scroller) return err(`Terminal '${terminalId}' has no live viewport`);
      const lines = p.lines as number;
      if (!Number.isInteger(lines)) return err("'lines' must be an integer");
      return ok(scroller(lines));
    },
    // Resolve a spatial pane number to a terminal ID within a workspace (issue #256).
    // Defaults to the active workspace when workspaceId is omitted.
    resolveByNumber: (p) => {
      const number = p.number as number;
      const wsId = p.workspaceId as string | undefined;
      const { workspaces } = useWorkspaceStore.getState();
      const ws = wsId
        ? workspaces.find((w) => w.id === wsId)
        : useWorkspaceStore.getState().getActiveWorkspace();
      if (!ws) return err(wsId ? `Workspace '${wsId}' not found` : "No active workspace");
      const paneNumbers = computePaneNumbers(ws.panes);
      const entry = layerEntries(ws.panes).find(
        ({ layer }) => paneNumbers.get(layer.id) === number,
      );
      if (!entry) return err(`No pane numbered ${number} in workspace '${ws.id}'`);
      if (entry.layer.view.type !== "TerminalView") {
        return err(`Pane ${number} is not a terminal (view: ${entry.layer.view.type})`);
      }
      return ok({
        terminalId: toTerminalId(entry.layer.id),
        paneId: entry.layer.id,
        paneIndex: entry.slotIndex,
        workspaceId: ws.id,
      });
    },
  },

  notifications: {
    list: () => {
      const { notifications } = useNotificationStore.getState();
      return ok({ notifications });
    },
    add: (p) => {
      const workspaceId = p.workspaceId as string;
      const terminalId = p.terminalId as string;
      const wsErr = checkWorkspaceExists(workspaceId);
      if (wsErr) return wsErr;
      // Validate terminal exists (skip for workspace-level notifications with empty terminalId)
      if (terminalId && !findTerminalInstance(terminalId)) {
        return err(`Terminal '${terminalId}' not found`);
      }
      const notification = useNotificationStore.getState().addNotification({
        terminalId,
        workspaceId,
        message: p.message as string,
        level: (p.level as NotificationLevel) ?? undefined,
      });
      return ok({ added: true, notification });
    },
    unreadCount: (p) => {
      const count = useNotificationStore.getState().getUnreadCount(p.workspaceId as string);
      return ok({ count });
    },
    markRead: (p) => {
      useNotificationStore.getState().markWorkspaceAsRead(p.workspaceId as string);
      return ok({ marked: true });
    },
    markTerminalRead: (p) => {
      const terminalId = p.terminalId as string;
      if (!terminalId) return err("terminalId required");
      useNotificationStore.getState().markTerminalAsRead(terminalId);
      return ok({ marked: true });
    },
    markIdsRead: (p) => {
      const ids = p.ids as unknown;
      if (!Array.isArray(ids) || !ids.every((value) => typeof value === "string")) {
        return err("'ids' must be a string array");
      }
      if (ids.length === 0) return err("'ids' must not be empty");
      useNotificationStore.getState().markNotificationsAsRead(ids);
      return ok({ marked: ids.length });
    },
    markAllRead: () => {
      const unreadIds = useNotificationStore
        .getState()
        .notifications.filter((notification) => notification.readAt === null)
        .map((notification) => notification.id);
      if (unreadIds.length > 0) {
        useNotificationStore.getState().markNotificationsAsRead(unreadIds);
      }
      return ok({ marked: unreadIds.length });
    },
    clear: (p) => {
      const ids = p.ids as unknown;
      const before = p.before as unknown;
      const readOnlyRaw = (p.readOnly ?? p.read_only) as unknown;

      const hasIds = ids !== undefined && ids !== null;
      const hasBefore = before !== undefined && before !== null;
      if (hasIds === hasBefore) {
        return err("Provide exactly one of 'ids' or 'before'");
      }

      if (hasIds) {
        if (!Array.isArray(ids) || !ids.every((v) => typeof v === "string")) {
          return err("'ids' must be a string array");
        }
        const cleared = useNotificationStore.getState().removeNotifications(ids as string[]);
        return ok({ cleared });
      }

      if (typeof before !== "number" || !Number.isFinite(before)) {
        return err("'before' must be a finite epoch ms number");
      }
      const readOnly = readOnlyRaw === undefined ? false : Boolean(readOnlyRaw);
      const cleared = useNotificationStore.getState().clearNotificationsBefore(before, readOnly);
      return ok({ cleared });
    },
  },

  layouts: {
    list: () => {
      const { layouts } = useWorkspaceStore.getState();
      return ok({ layouts });
    },
    exportNew: (p) => {
      const workspaceId = p.workspaceId as string | undefined;
      if (workspaceId !== undefined) {
        const wsErr = checkWorkspaceExists(workspaceId);
        if (wsErr) return wsErr;
      }
      if (!useWorkspaceStore.getState().exportAsNewLayout(p.name as string, workspaceId)) {
        return err("source workspace not found");
      }
      return ok({ exported: true });
    },
    exportTo: (p) => {
      const layoutId = p.layoutId as string;
      const success = useWorkspaceStore.getState().exportToLayout(layoutId);
      if (!success) return err(`layout '${layoutId}' not found`);
      return ok({ exported: true });
    },
  },

  profiles: {
    list: () => {
      const { profiles, defaultProfile } = useSettingsStore.getState();
      return ok({
        profiles: profiles.map((p) => ({
          name: p.name,
          commandLine: p.commandLine || undefined,
          startingDirectory: p.startingDirectory || undefined,
          isDefault: p.name === defaultProfile,
        })),
        defaultProfile,
      });
    },
  },

  worktrees: {
    control: (p) => {
      if (typeof p.paneId !== "string" || !p.paneId) return err("paneId required");
      const root = Array.from(
        document.querySelectorAll<HTMLElement>('[data-testid="view-worktree"]'),
      ).find((element) => element.dataset.paneId === p.paneId);
      if (!root) return err("WorktreeView pane is not mounted");
      const action = p.action;
      if (action === "status") {
        const list = root.querySelector<HTMLElement>('[data-testid="worktree-list"]');
        return ok({
          busy: root.getAttribute("aria-busy") === "true",
          error: root.querySelector('[role="alert"]')?.textContent ?? "",
          cache: worktreeCacheMetrics(),
          repository: root
            .querySelector('[data-testid="worktree-repository"]')
            ?.getAttribute("title"),
          progress: root.querySelector('[data-testid="worktree-progress"]')?.textContent ?? "",
          rows: Array.from(root.querySelectorAll<HTMLElement>("[data-worktree-path]")).map(
            (row) => ({
              path: row.dataset.worktreePath,
              summary: row.querySelector(".worktree-directory-status")?.textContent,
            }),
          ),
          warnings: root.querySelector(".worktree-warnings summary")?.textContent ?? "",
          listHeight: list?.clientHeight ?? 0,
        });
      }
      if (action === "disclosure") {
        if ((p.section !== "warnings" && p.section !== "criteria") || typeof p.open !== "boolean")
          return err("section and boolean open required");
        const elements = root.querySelectorAll<HTMLDetailsElement>(`.worktree-${p.section}`);
        if (!elements.length) return err("disclosure is not available");
        elements.forEach((element) => {
          element.open = p.open as boolean;
        });
        return ok({ accepted: true });
      }
      if (action !== "refresh" && action !== "select" && action !== "filter")
        return err("action must be refresh, select or filter");
      if (
        action === "select" &&
        (typeof p.path !== "string" ||
          !Array.from(root.querySelectorAll<HTMLElement>("[data-worktree-path]")).some(
            (row) => row.dataset.worktreePath === p.path,
          ))
      )
        return err("worktree path is not in the current list");
      if (action === "filter" && p.filter !== "all" && p.filter !== "candidates")
        return err("filter must be all or candidates");
      const detail: WorktreeViewAction = {
        paneId: p.paneId,
        action,
        path: typeof p.path === "string" ? p.path : undefined,
        filter: p.filter === "all" || p.filter === "candidates" ? p.filter : undefined,
      };
      window.dispatchEvent(new CustomEvent(WORKTREE_ACTION_EVENT, { detail }));
      return ok({ accepted: true, paneId: p.paneId, action });
    },
  },
  ui: {
    // Dev-only keyboard injection (Rust gates it to debug builds). The keydown
    // starts at the focused element — an xterm helper textarea when a terminal
    // is focused — so it crosses the same pass-through as a real key press.
    dispatchKey: (p) => {
      if (!import.meta.env.DEV) return err("Key dispatch is dev-only");
      const key = typeof p.key === "string" ? p.key : "";
      if (!key) return err("'key' is required");
      const target: EventTarget = document.activeElement ?? document;
      const event = new KeyboardEvent("keydown", {
        key,
        ctrlKey: p.ctrl === true,
        altKey: p.alt === true,
        shiftKey: p.shift === true,
        bubbles: true,
        cancelable: true,
      });
      target.dispatchEvent(event);
      const element = target instanceof Element ? target : null;
      return ok({
        dispatched: key,
        defaultPrevented: event.defaultPrevented,
        target: element ? `${element.tagName.toLowerCase()}.${element.className}` : "document",
      });
    },
    state: () => {
      const { hiddenShelfOpen, hiddenPaneIds, hiddenWorkspaceIds, notificationPanelOpen } =
        useUiStore.getState();
      const { focusedDock, focusedDockPaneId } = useDockStore.getState();
      const { workspaceSelector } = useSettingsStore.getState();
      return ok({
        hiddenShelfOpen,
        hiddenPaneIds: [...hiddenPaneIds],
        hiddenWorkspaceIds: [...hiddenWorkspaceIds],
        focusedDock,
        focusedDockPaneId,
        notificationPanelOpen,
        workspaceSelector,
      });
    },
    openSettings: () => {
      useUiStore.getState().openSettingsModal();
      return ok({ opened: true });
    },
    closeSettings: () => {
      useUiStore.getState().closeSettingsModal();
      return ok({ closed: true });
    },
    toggleSettings: () => {
      useUiStore.getState().toggleSettingsModal();
      return ok({ toggled: true });
    },
    toggleRemoteAccess: () => {
      useUiStore.getState().toggleRemoteAccessModal();
      return ok({ toggled: true });
    },
    openRemoteAccess: () => {
      useUiStore.getState().openRemoteAccessModal();
      return ok({ opened: true });
    },
    closeRemoteAccess: () => {
      useUiStore.getState().closeRemoteAccessModal();
      return ok({ closed: true });
    },
    toggleNotificationPanel: () => {
      useUiStore.getState().toggleNotificationPanel();
      return ok({ toggled: true });
    },
    navigateSettings: (p) => {
      const target = typeof p.section === "string" ? p.section : "startup";
      useUiStore.getState().setSettingsNavTarget(target);
      return ok({ navigated: true, section: target });
    },
    selectHookEnvironment: (p) => {
      if (!import.meta.env.DEV) return err("Hook environment selection is dev-only");
      const select = document.querySelector<HTMLSelectElement>(
        '[data-testid="agent-hooks-environment"]',
      );
      if (!select || select.disabled) return err("Hook environment selector is unavailable");
      if (
        typeof p.environment !== "string" ||
        !Array.from(select.options).some((option) => option.value === p.environment)
      )
        return err("Unknown hook environment");
      select.value = p.environment;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      return ok({ environment: select.value });
    },
    setQuickTerminalOpen: (p) => {
      if (typeof p.open !== "boolean") return err("'open' must be a boolean");
      const quick = useQuickTerminalStore.getState();
      if (p.open) quick.show();
      else quick.hide();
      const { visible, session } = useQuickTerminalStore.getState();
      return ok({ open: visible, terminalId: session?.id ?? null });
    },
    setHiddenItemsOpen: (p) => {
      if (typeof p.open !== "boolean") return err("'open' must be a boolean");
      useUiStore.getState().setHiddenShelfOpen(p.open);
      return ok({ open: useUiStore.getState().hiddenShelfOpen });
    },
    setWorkspaceHidden: (p) => {
      const id = typeof p.id === "string" ? p.id : null;
      if (!id) return err("id required");
      if (typeof p.hidden !== "boolean") return err("'hidden' must be a boolean");
      const result = setWorkspaceHiddenWithFallback(id, p.hidden);
      if (result.blocked) return err("workspace not found or last visible workspace");
      return ok({ hidden: result.hidden, fallbackWorkspaceId: result.fallbackWorkspaceId });
    },
    setPaneHidden: (p) => {
      const id = typeof p.id === "string" ? p.id : null;
      if (!id) return err("id required");
      if (typeof p.hidden !== "boolean") return err("'hidden' must be a boolean");
      const paneExists = useWorkspaceStore
        .getState()
        .workspaces.some((workspace) => findLayerEntry(workspace.panes, id) !== null);
      if (!paneExists) return err(`pane '${id}' not found`);
      useUiStore.getState().setPaneHidden(id, p.hidden);
      return ok({ hidden: p.hidden });
    },
    toggleWorkspaceHidden: (p) => {
      const id = typeof p.id === "string" ? p.id : null;
      if (!id) return err("id required");
      const hidden = !useUiStore.getState().hiddenWorkspaceIds.has(id);
      const result = setWorkspaceHiddenWithFallback(id, hidden);
      if (result.blocked) return err("workspace not found or last visible workspace");
      return ok({ hidden: result.hidden, fallbackWorkspaceId: result.fallbackWorkspaceId });
    },
    togglePaneHidden: (p) => {
      const id = typeof p.id === "string" ? p.id : null;
      if (!id) return err("id required");
      const paneExists = useWorkspaceStore
        .getState()
        .workspaces.some((workspace) => findLayerEntry(workspace.panes, id) !== null);
      if (!paneExists) return err(`pane '${id}' not found`);
      const hidden = !useUiStore.getState().hiddenPaneIds.has(id);
      useUiStore.getState().setPaneHidden(id, hidden);
      return ok({ hidden });
    },
    // Open the unified file viewer overlay (#277/#279). Backs the MCP
    // `open_file_viewer` tool and the REST endpoint.
    openFileViewer: (p) => {
      const path = typeof p.path === "string" ? p.path : "";
      const maximized = p.newWindow === true || p.maximized === true;
      const opened = useFileViewerStore.getState().openFileViewer(path, { maximized });
      if (!opened) return err("A non-empty file path is required");
      const state = useFileViewerStore.getState();
      return ok({ opened: true, path: state.path, maximized: state.maximized });
    },
    closeFileViewer: () => {
      useFileViewerStore.getState().closeFileViewer();
      return ok({ closed: true });
    },
  },
};

function hasVisibleBlockingOverlay(target: HTMLElement): boolean {
  if (target !== document.documentElement) return false;

  const overlays = document.querySelectorAll<HTMLElement>(
    "[data-testid='remote-control-overlay'], [role='dialog'][aria-modal='true']",
  );
  return Array.from(overlays).some((overlay) => {
    const style = window.getComputedStyle(overlay);
    const rect = overlay.getBoundingClientRect();
    return (
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      style.opacity !== "0" &&
      rect.width > 0 &&
      rect.height > 0
    );
  });
}

/** Capture a screenshot of the current UI (or a specific pane) as a base64 PNG data URL.
 *  html2canvas cannot read WebGL canvases, so after the initial capture we
 *  composite each WebGL canvas (xterm.js terminals) onto the result manually. */
export async function captureScreenshot(paneIndex?: number): Promise<string> {
  let target: HTMLElement = document.documentElement;

  // If paneIndex specified, find the specific pane div (not minimap rects or hidden workspaces)
  if (paneIndex != null) {
    const paneElements = document.querySelectorAll<HTMLElement>("div[data-pane-index]");
    // Filter to only visible panes (display !== "none" means active workspace)
    const paneEl = Array.from(paneElements).find(
      (el) => el.getAttribute("data-pane-index") === String(paneIndex) && el.offsetParent !== null,
    );
    if (paneEl) {
      target = paneEl;
    }
  }

  const scale = window.devicePixelRatio || 1;
  const result = await html2canvas(target, {
    backgroundColor: null,
    scale,
    logging: false,
  });

  // Composite WebGL canvases that html2canvas missed. When a blocking overlay
  // or modal is visible, keep html2canvas' DOM result intact so terminal
  // canvases are not redrawn over the dialog.
  const ctx = result.getContext("2d");
  if (ctx && !hasVisibleBlockingOverlay(target)) {
    const targetRect = target.getBoundingClientRect();
    target.querySelectorAll("canvas").forEach((c) => {
      if (c.width === 0 || c.height === 0) return;
      const rect = c.getBoundingClientRect();
      if (isCanvasCoveredByScreenshotOccluder(rect)) return;
      try {
        ctx.drawImage(
          c,
          (rect.left - targetRect.left) * scale,
          (rect.top - targetRect.top) * scale,
          rect.width * scale,
          rect.height * scale,
        );
      } catch {
        // drawImage may fail for tainted/cross-origin canvases — ignore
      }
    });
  }

  return result.toDataURL("image/png");
}

/** Process a single automation request and return the result. */
export function handleAutomationRequest(request: AutomationRequest): HandlerResult {
  const admittedTarget = request.paneCreationTarget;
  const locatingTarget = request.category === "query" && request.method === "resolveCreationTarget";
  if (request.target === "panes" && (admittedTarget || locatingTarget)) {
    const ctx = resolveAutomationPane(request.params);
    if ("err" in ctx) return ctx.err;
    const current = paneCreationTarget(ctx);
    if (admittedTarget && !isOriginalPaneCreationTarget(admittedTarget, current)) {
      return err("Pane creation source slot changed");
    }
    if (!admittedTarget || locatingTarget) return ok(current);
    if (
      current.terminalIds.length !== admittedTarget.terminalIds.length ||
      current.terminalIds.some((id, index) => id !== admittedTarget.terminalIds[index])
    ) {
      return ok({ retryPaneCreationTarget: true });
    }
  }
  const targetHandlers = handlers[request.target];
  if (!targetHandlers) {
    return err(`Unknown target: ${request.target}`);
  }

  const handler = targetHandlers[request.method];
  if (!handler) {
    return err(`Unknown method: ${request.target}.${request.method}`);
  }

  try {
    const result = handler(request.params);
    if (result.success && admittedTarget) void persistSession({ reason: "mutation" });
    return result;
  } catch (e) {
    return err(`Handler error: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Process an async automation request (e.g., screenshot, debug). */
export async function handleAsyncAutomationRequest(
  request: AutomationRequest,
): Promise<HandlerResult> {
  if (
    request.category === "action" &&
    request.target === "ui" &&
    request.method === "openQuickTerminal"
  ) {
    const quick = useQuickTerminalStore.getState();
    if (quick.pending) return err("Quick terminal profile change is awaiting confirmation");
    const reused = Boolean(quick.session && !quick.session.failed);
    if (quick.session?.failed) quick.close(quick.session.id);
    quick.show();
    const session = useQuickTerminalStore.getState().session;
    if (
      !session ||
      !(await waitForTerminalSessionReady(session.id, BRIDGE_REQUEST_BUDGET_MS - 1000))
    )
      return err("Quick terminal is not ready");
    if (!quickTerminalCanFocus(session.id, true))
      return err("Quick terminal is no longer available");
    return ok({ terminalId: session.id, profile: session.profile, reused });
  }
  if (
    request.category === "action" &&
    request.target === "ui" &&
    request.method === "ensureQuickTerminal"
  ) {
    const sourceId = request.params.sourceTerminalId;
    const source = typeof sourceId === "string" ? findTerminalInstance(sourceId) : undefined;
    const terminalId = useQuickTerminalStore.getState().ensureRemote(source ?? undefined);
    if (
      !(await waitForTerminalSessionReady(terminalId, BRIDGE_REQUEST_BUDGET_MS - 1000)) ||
      useQuickTerminalStore.getState().session?.id !== terminalId
    ) {
      return err("Quick terminal is not ready");
    }
    return ok({ terminalId });
  }
  if (request.target === "ui" && request.method === "lifecycle") {
    if (!import.meta.env.DEV) return err("Lifecycle preview is dev-only");
    try {
      const { previewLifecycle } = await import("@/lib/lifecycle-preview");
      return ok(await previewLifecycle(request.params));
    } catch (error) {
      return err(String(error));
    }
  }
  if (request.target === "terminals" && request.method === "renderCheckpoint") {
    const terminalId = request.params.id;
    const maxBytes = request.params.maxBytes;
    const target = request.params.target as TerminalRenderCheckpointTarget | undefined;
    if (
      typeof terminalId !== "string" ||
      terminalId.length === 0 ||
      typeof maxBytes !== "number" ||
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 0 ||
      !target ||
      !Number.isSafeInteger(target.generation) ||
      target.generation < 0 ||
      !Number.isSafeInteger(target.seq) ||
      target.seq < 0 ||
      !target.geometry ||
      !Number.isSafeInteger(target.geometry.revision) ||
      target.geometry.revision < 0 ||
      !Number.isSafeInteger(target.geometry.cols) ||
      target.geometry.cols <= 0 ||
      !Number.isSafeInteger(target.geometry.rows) ||
      target.geometry.rows <= 0
    ) {
      return err("Invalid terminal render checkpoint request");
    }

    const deadline = Date.now() + RENDER_CHECKPOINT_PROVIDER_WAIT_MS;
    let provider = getTerminalRenderCheckpointProvider(terminalId);
    while (!provider && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, RENDER_CHECKPOINT_PROVIDER_POLL_MS));
      provider = getTerminalRenderCheckpointProvider(terminalId);
    }
    if (!provider) return err(`Terminal '${terminalId}' render checkpoint is not ready`);
    try {
      return ok(await provider(target, maxBytes));
    } catch (error) {
      return err(
        `Terminal render checkpoint error: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (request.target === "fileViewer") {
    const result = await handleRemoteFileViewerRequest(request.method, request.params);
    return boundRemoteFileViewerResult(result, request.params.maxResponseBytes, request.requestId);
  }
  if (request.target === "settings" && request.method === "getCatalog") {
    const { DEFAULT_KEYBINDINGS } = await import("@/lib/keybinding-registry");
    const { WIDGET_DEFINITIONS } = await import("@/components/widgets/registry");
    return ok({
      keybindings: DEFAULT_KEYBINDINGS.map(({ id, label, defaultKeys, group }) => ({
        command: id,
        label,
        defaultKeys,
        group,
      })),
      widgets: WIDGET_DEFINITIONS.map(({ type, labelKey, defaultOptions, optionSpecs }) => ({
        type,
        labelKey,
        defaultOptions,
        optionSpecs,
      })),
    });
  }
  if (request.target === "settings" && request.method === "getSnapshot") {
    try {
      return ok({ settings: await collectSettingsSnapshot() });
    } catch (error) {
      return err(
        `Settings snapshot error: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (request.target === "settings" && request.method === "applySnapshot") {
    const settings = request.params.settings;
    const expectedSettings = request.params.expectedSettings;
    const revisionIgnoredPaths = request.params.revisionIgnoredPaths;
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
      return err("settings object required");
    }
    if (
      expectedSettings !== undefined &&
      (!expectedSettings || typeof expectedSettings !== "object" || Array.isArray(expectedSettings))
    ) {
      return err("expectedSettings must be an object");
    }
    if (
      expectedSettings !== undefined &&
      (!Array.isArray(revisionIgnoredPaths) ||
        revisionIgnoredPaths.some((path) => typeof path !== "string"))
    ) {
      return err("revisionIgnoredPaths must be a string array when expectedSettings is provided");
    }
    try {
      await saveAndApplySettingsSnapshot(settings as Settings, {
        includeStructural: false,
        ...(expectedSettings
          ? {
              expectedSettings: expectedSettings as Settings,
              revisionIgnoredPaths: revisionIgnoredPaths as string[],
            }
          : {}),
      });
      return ok({ applied: true });
    } catch (error) {
      return err(`Settings apply error: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (request.target === "terminals" && request.method === "prepareForAutomation") {
    return prepareTerminalForAutomation(request.params.id as string);
  }
  // Broadcast Ctrl+L to every TerminalView pane of a workspace (ADR-0137).
  // Awaited so the response carries the per-terminal outcome.
  if (request.target === "workspaces" && request.method === "clear") {
    const id = request.params.id as string;
    const wsErr = checkWorkspaceExists(id);
    if (wsErr) return wsErr;
    try {
      const result = await clearWorkspace(id, {
        remoteLeaseId: remoteLeaseIdParam(request.params),
      });
      return ok({ workspaceId: id, ...result });
    } catch (e) {
      return err(`Workspace clear error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (request.target === "panes" && request.method === "clear") {
    return runCappedPaneClear(request.params.paneId as string, remoteLeaseIdParam(request.params));
  }
  if (request.target === "terminals" && request.method === "setFocus") {
    const result = handleAutomationRequest(request);
    if (!result.success) return result;
    const terminalId = request.params.id as string;
    if (!(await waitForTerminalSessionReady(terminalId))) {
      return err(`Terminal '${terminalId}' did not become ready before timeout`);
    }
    if (terminalId.startsWith("quick-") && !quickTerminalCanFocus(terminalId, true))
      return err(`Terminal '${terminalId}' is unavailable`);
    useTerminalStore.getState().setTerminalFocus(terminalId);
    return result;
  }
  if (request.target === "workspaces" && request.method === "switchActive") {
    const result = handleAutomationRequest(request);
    if (!result.success) return result;
    // Workspaces mount lazily and terminal startup is serialized (ADR-0043), so
    // right after the switch the target workspace can own terminal panes with no
    // session yet. A remote client reading state at that instant sees nothing
    // live in the workspace and attaches its main output to a dock terminal
    // instead of the pane it switched to (issue #578) — so wait for the landing
    // terminal the same way the step-navigation landing does (ADR-0039).
    const { landingTerminalId } = result.data as { landingTerminalId: string | null };
    // `landingReady` is tri-state: there was no session to wait for (null), the
    // session arrived (true), or the wait ran out (false). Answering `undefined`
    // here would collapse the first two for a caller reading `!landingReady`.
    if (!landingTerminalId) {
      return ok({ ...(result.data as Record<string, unknown>), landingReady: null });
    }
    // Never fail the switch on a slow start: it already happened, and the caller
    // needs to know the workspace changed more than it needs the session.
    const landingReady = await waitForTerminalSessionReady(
      landingTerminalId,
      WORKSPACE_SWITCH_LANDING_READY_TIMEOUT_MS,
    );
    return ok({ ...(result.data as Record<string, unknown>), landingReady });
  }
  if (
    request.target === "navigation" &&
    (request.method === "spatialStep" ||
      request.method === "directionStep" ||
      request.method === "notificationStep")
  ) {
    const result = handleAutomationRequest(request);
    if (!result.success) return result;
    const data = result.data as navigationActions.NavigationStepResult;
    if (data.moved) {
      // The landing terminal may have just been activated (workspace switch
      // spawns its session) — wait for readiness so the remote can attach
      // to the reported target immediately (mirrors terminals.setFocus).
      const terminalId = data.target.terminalId;
      if (!(await waitForTerminalSessionReady(terminalId))) {
        return err(`Terminal '${terminalId}' did not become ready before timeout`);
      }
      useTerminalStore.getState().setTerminalFocus(terminalId);
    }
    return result;
  }
  // What the remote widget strip draws (ADR-0124). Async because the Claude
  // rows come from the backend's last probe capture — read here, never started,
  // so a remote viewer creates no probe demand of its own. Imported on demand:
  // the desktop draws its widgets from the components, never from this builder,
  // so nothing but a connected remote client should pay for it at startup.
  if (request.target === "widgets" && request.method === "snapshot") {
    try {
      const { buildRemoteWidgetSnapshot } = await import("@/lib/widget-snapshot");
      return ok(await buildRemoteWidgetSnapshot());
    } catch (error) {
      return err(
        `Widget snapshot error: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (request.target === "screenshot" && request.method === "capture") {
    try {
      const paneIndex =
        typeof request.params.paneIndex === "number" ? request.params.paneIndex : undefined;
      // This runs on the WebView main thread immediately before capture starts.
      // It is the authoritative point-in-time parser frontier for flood probes;
      // a backend sample taken before dispatch cannot rule out queue drain while
      // the screenshot request waits behind other browser tasks.
      const captureStartedAtMs = Date.now();
      const terminalOutputV3AtCaptureStart = allLiveTerminalOutputV3Diagnostics();
      const dataUrl = await captureScreenshot(paneIndex);
      return ok({ dataUrl, captureStartedAtMs, terminalOutputV3AtCaptureStart });
    } catch (e) {
      return err(`Screenshot error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  // Fall through to sync handler
  return handleAutomationRequest(request);
}

/**
 * Whether a request that has already outlived its Rust deadline should still run.
 *
 * `bridge_request` has stopped waiting, so a **query**'s answer can no longer
 * reach anybody: computing it only spends main-thread time the frontend needs to
 * catch up, and under an output flood the automation client's own retries pile
 * more of that work behind the same queue (issue #606). An **action** is
 * different — its side effect is still what the caller asked for, and silently
 * dropping it would turn a slow resize into a resize that never happened. So
 * queries are dropped past the deadline and actions are always run.
 *
 * Exported for the bridge tests; `category` is the backend's own "query"/"action"
 * split from `AutomationRequest`.
 */
export function shouldRunExpiredAutomationRequest(request: AutomationRequest): boolean {
  return request.category !== "query";
}

/** Record a response only after Rust has accepted its IPC command. */
async function sendMeasuredAutomationResponse(
  requestId: string,
  success: boolean,
  data?: unknown,
  error?: string,
): Promise<void> {
  try {
    await automationResponse(requestId, success, data, error);
    recordBridgeCounter("responsesSent");
  } catch {
    recordBridgeCounter("responsesFailed");
  }
}

/**
 * Hook that bridges automation HTTP requests to Zustand stores.
 *
 * The listener is registered for exactly as long as `dispatch` keeps its
 * identity, and `dispatch` defaults to this module's own handler entry point —
 * so in a production bundle, where the module is evaluated once, this is a
 * single registration for the lifetime of the app.
 *
 * The dependency is load-bearing under Vite dev, though (issue #771). This
 * module exports plain functions next to the hook, so it is not a React Fast
 * Refresh boundary: editing it — or anything it imports, stores included —
 * propagates up to `App.tsx`, which *re-renders* with the replaced module
 * graph instead of remounting. An effect keyed on `[]` would never re-run
 * across that, leaving the listener registered by the first module instance to
 * answer every request from the store singletons of a module graph the rest of
 * the app has already thrown away. That is silent, not loud: the HTTP call
 * still returns `200` (`bridge_request` has no backend fallback — a missing
 * frontend is `503`, a slow one `504`), so an agent reads a stale `activity`
 * and mistakes a TUI pane for a shell. Keying the effect on the handler
 * identity makes the subscription follow the generation it dispatches to.
 */
export function useAutomationBridge(
  dispatch: AutomationRequestDispatch = handleAsyncAutomationRequest,
) {
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    // This push reporter must remain always-on: Rust serves its last snapshot
    // out of band precisely when the automation bridge cannot answer (#606).
    const stopHealthReporter = startFrontendHealthReporter();

    onAutomationRequest(async (request) => {
      recordBridgeCounter("requestsReceived");
      // Emit→handler delay. This is the bridge queue's real depth, and the number
      // that separates "the handler is slow" from "the request waited" (#606).
      if (Number.isFinite(request.emittedAtMs)) {
        recordBridgeDeliveryLag(Math.max(0, Date.now() - request.emittedAtMs));
      }
      const expired = Number.isFinite(request.deadlineMs) && Date.now() > request.deadlineMs;
      if (expired && !shouldRunExpiredAutomationRequest(request)) {
        recordBridgeCounter("queriesDroppedExpired");
        // Answer anyway: the channel is normally already gone, but if this request
        // is merely close to its deadline rather than past it on the Rust clock,
        // an explicit error is better than letting it burn the rest of the budget.
        await sendMeasuredAutomationResponse(
          request.requestId,
          false,
          undefined,
          "Frontend request expired",
        );
        return;
      }
      if (expired) recordBridgeCounter("actionsRunAfterDeadline");
      if (cancelled) {
        // Still respond so the backend doesn't wait until timeout
        await sendMeasuredAutomationResponse(
          request.requestId,
          false,
          undefined,
          "Bridge listener cancelled",
        );
        return;
      }
      const result = await dispatch(request);
      if (cancelled) {
        // Respond with result anyway — backend is waiting on the oneshot channel
        await sendMeasuredAutomationResponse(
          request.requestId,
          result.success,
          result.data,
          result.error,
        );
        return;
      }
      await sendMeasuredAutomationResponse(
        request.requestId,
        result.success,
        result.data,
        result.error,
      );
    })
      .then((fn) => {
        if (cancelled) {
          // Effect was already cleaned up before promise resolved (StrictMode race)
          fn();
        } else {
          unlisten = fn;
        }
      })
      // A rejected registration leaves the bridge with no listener at all, and
      // every automation call then burns the full Rust budget before answering
      // `504`. Nothing here can retry it, but an unhandled rejection would hide
      // the one moment that explains the silence.
      .catch((error) => {
        console.error("[AutomationBridge] Failed to register automation-request listener:", error);
      });

    return () => {
      cancelled = true;
      stopHealthReporter();
      unlisten?.();
    };
  }, [dispatch]);
}
