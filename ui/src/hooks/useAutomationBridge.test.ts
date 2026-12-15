import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { useQuickTerminalStore } from "@/stores/quick-terminal-store";
import { renderHook } from "@testing-library/react";

it("훅 환경 검증 API는 표시된 선택지만 선택하고 change 이벤트를 보낸다", () => {
  const call = (environment: string) =>
    handleAutomationRequest({
      requestId: "hook-environment",
      category: "action",
      target: "ui",
      method: "selectHookEnvironment",
      params: { environment },
    });
  expect(call("native").success).toBe(false);
  const select = document.createElement("select");
  select.dataset.testid = "agent-hooks-environment";
  select.add(new Option("Windows", "native"));
  select.add(new Option("WSL · docker-desktop", "wsl:docker-desktop"));
  const changed = vi.fn();
  select.addEventListener("change", changed);
  document.body.appendChild(select);
  try {
    expect(call("wsl:unknown").success).toBe(false);
    expect(changed).not.toHaveBeenCalled();
    expect(call("wsl:docker-desktop").success).toBe(true);
    expect(changed).toHaveBeenCalledOnce();
    expect(select.value).toBe("wsl:docker-desktop");
    select.disabled = true;
    expect(call("native").success).toBe(false);
  } finally {
    select.remove();
  }
});
import {
  useAutomationBridge,
  captureScreenshot,
  handleAutomationRequest,
  handleAsyncAutomationRequest,
  BRIDGE_REQUEST_BUDGET_MS,
  AUTOMATION_PANE_CLEAR_DEADLINE_MS,
  AUTOMATION_PANE_CLEAR_WAIT_BUDGET_MS,
  WORKSPACE_SWITCH_LANDING_READY_TIMEOUT_MS,
} from "./useAutomationBridge";
import html2canvas from "html2canvas";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { useGridStore } from "@/stores/grid-store";
import { useDockStore } from "@/stores/dock-store";
import { observeTerminalTask } from "@/lib/terminal-task-observers";
import { useTerminalStore } from "@/stores/terminal-store";
import { useNotificationStore } from "@/stores/notification-store";
import { useUiStore } from "@/stores/ui-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useFileViewerStore } from "@/stores/file-viewer-store";
import { usePaneRevealStore } from "@/stores/pane-reveal-store";
import { useTerminalRestartStore } from "@/stores/terminal-restart-store";
import { PANE_MIN_RATIO } from "@/hooks/usePaneResize";
import {
  automationResponse,
  onAutomationRequest,
  readFileForViewer,
  reportFrontendHealth,
  writeToTerminal,
  writeTerminalInput,
  writeTerminalInputForRemote,
  type AutomationRequest,
} from "@/lib/tauri-api";
import { frontendBridgeCounters, resetFrontendHealthForTest } from "@/lib/frontend-health-reporter";
import {
  registerTerminalRenderCheckpointProvider,
  registerTerminalScroller,
  unregisterTerminalRenderCheckpointProvider,
  unregisterTerminalScroller,
} from "@/lib/terminal-serialize-registry";
import {
  recordTerminalOutputV3Diagnostics,
  registerTerminalOutputV3DiagnosticsProvider,
  resetTerminalOutputV3DiagnosticsForTest,
  type TerminalOutputV3DiagnosticEntry,
} from "@/lib/terminal-output-v3-diagnostics";
vi.mock("@/lib/tauri-api", () => ({
  onAutomationRequest: vi.fn().mockResolvedValue(vi.fn()),
  automationResponse: vi.fn().mockResolvedValue(undefined),
  saveSettings: vi.fn().mockResolvedValue(undefined),
  getTerminalCwds: vi.fn().mockResolvedValue({}),
  getClaudeSessionIds: vi.fn().mockResolvedValue({}),
  getCodexSessionIds: vi.fn().mockResolvedValue({}),
  getGrokSessionIds: vi.fn().mockResolvedValue({}),
  getTerminalSessionAttributions: vi.fn().mockResolvedValue({}),
  readFileForViewer: vi.fn(),
  reportFrontendHealth: vi.fn().mockResolvedValue(undefined),
  writeTerminalInput: vi.fn().mockResolvedValue(undefined),
  writeToTerminal: vi.fn().mockResolvedValue(undefined),
  writeTerminalInputForRemote: vi.fn().mockResolvedValue(undefined),
  writeToTerminalForRemote: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("html2canvas", () => ({
  default: vi.fn(),
}));

vi.mock("html2canvas", () => ({
  default: vi.fn(),
}));

function mockScreenshotCanvas(onCapture?: () => void) {
  const drawImage = vi.fn();
  const resultCanvas = {
    getContext: vi.fn(() => ({ drawImage })),
    toDataURL: vi.fn(() => "data:image/png;base64,test"),
  } as unknown as HTMLCanvasElement;

  vi.mocked(html2canvas).mockImplementationOnce(async () => {
    onCapture?.();
    return resultCanvas;
  });
  return { drawImage };
}

function addCanvasElement() {
  const canvas = document.createElement("canvas");
  canvas.width = 16;
  canvas.height = 16;
  canvas.getBoundingClientRect = () =>
    ({
      x: 4,
      y: 8,
      left: 4,
      top: 8,
      right: 20,
      bottom: 24,
      width: 16,
      height: 16,
      toJSON: () => ({}),
    }) as DOMRect;
  document.documentElement.appendChild(canvas);
}

/**
 * Active workspace with a live terminal + a never-visited one whose panes have
 * no session yet (lazy mount, ADR-0043). Landing focus is index 0 in both.
 */
function seedColdWorkspaces() {
  useWorkspaceStore.setState({
    workspaces: [
      {
        id: "ws-live",
        name: "Live",
        panes: [
          {
            id: "live-1",
            x: 0,
            y: 0,
            w: 1,
            h: 1,
            layers: [{ id: "live-1", view: { type: "TerminalView" } }],
            activeLayerId: "live-1",
          },
        ],
      },
      {
        id: "ws-cold",
        name: "Cold",
        panes: [
          {
            id: "cold-1",
            x: 0,
            y: 0,
            w: 0.5,
            h: 1,
            layers: [{ id: "cold-1", view: { type: "TerminalView" } }],
            activeLayerId: "cold-1",
          },
          {
            id: "cold-2",
            x: 0.5,
            y: 0,
            w: 0.5,
            h: 1,
            layers: [{ id: "cold-2", view: { type: "TerminalView" } }],
            activeLayerId: "cold-2",
          },
        ],
      },
    ],
    activeWorkspaceId: "ws-live",
    workspaceDisplayOrder: [],
  });
  useTerminalStore.getState().registerInstance({
    id: "terminal-live-1",
    profile: "WSL",
    syncGroup: "Default",
    workspaceId: "ws-live",
  });
  useTerminalStore.getState().updateInstanceInfo("terminal-live-1", { sessionReady: true });
  useGridStore.getState().setFocusedPane(0);
}

// #578 review: the 3.5s landing wait and the Rust bridge's 5s request budget
// live in different languages. Both sides mirror the other's number and assert
// the slack (`helpers.rs` has the twin test), so moving one without the other
// fails a test instead of silently turning switches into 504s.
describe("bridge timing budget", () => {
  it("keeps the landing wait inside the Rust request budget with slack", () => {
    expect(WORKSPACE_SWITCH_LANDING_READY_TIMEOUT_MS + 1_000).toBeLessThanOrEqual(
      BRIDGE_REQUEST_BUDGET_MS,
    );
  });

  it("keeps pane-clear waits before the hard deadline and bridge timeout", () => {
    expect(AUTOMATION_PANE_CLEAR_WAIT_BUDGET_MS).toBeLessThan(AUTOMATION_PANE_CLEAR_DEADLINE_MS);
    expect(AUTOMATION_PANE_CLEAR_DEADLINE_MS).toBeLessThan(BRIDGE_REQUEST_BUDGET_MS);
  });
});

describe("handleAutomationRequest", () => {
  it.each(["terminals", "grid"])(
    "%s focus는 닫기 대기 workspace를 무변경 오류로 거부한다",
    (target) => {
      vi.useFakeTimers();
      try {
        useWorkspaceStore.getState().addWorkspace("Closing", "default-layout");
        const workspace = useWorkspaceStore.getState().workspaces[1];
        const terminalId = `terminal-${workspace.panes[0].layers[0].id}`;
        useTerminalStore.getState().registerInstance({
          id: terminalId,
          profile: "PowerShell",
          syncGroup: workspace.id,
          workspaceId: workspace.id,
        });
        const close = handleAutomationRequest({
          requestId: "closing",
          category: "action",
          target: "workspaces",
          method: "requestClose",
          params: { id: workspace.id },
        });
        expect(close.success).toBe(true);
        const instances = useTerminalStore.getState().instances;
        const grid = useGridStore.getState();
        const dock = useDockStore.getState();
        const activeWorkspaceId = useWorkspaceStore.getState().activeWorkspaceId;
        const response = handleAutomationRequest({
          requestId: "focus-closing",
          category: "action",
          target,
          method: target === "terminals" ? "setFocus" : "focusPane",
          params:
            target === "terminals" ? { id: terminalId } : { workspaceId: workspace.id, index: 0 },
        });
        expect(response.success).toBe(false);
        expect(useTerminalStore.getState().instances).toBe(instances);
        expect(useGridStore.getState()).toBe(grid);
        expect(useDockStore.getState()).toBe(dock);
        expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(activeWorkspaceId);
      } finally {
        vi.runOnlyPendingTimers();
        vi.useRealTimers();
      }
    },
  );
  it("Remote 닫기·복원 bridge는 같은 workspace와 만료를 공유한다", () => {
    vi.useFakeTimers();
    try {
      useWorkspaceStore.getState().addWorkspace("Second", "default-layout");
      const workspace = useWorkspaceStore.getState().workspaces[1];
      const call = (method: string) =>
        handleAutomationRequest({
          requestId: method,
          category: "action",
          target: "workspaces",
          method,
          params: { id: workspace.id },
        });
      expect(call("requestClose").success).toBe(true);
      expect(useWorkspaceStore.getState().workspaces[1]).toBe(workspace);
      expect(useWorkspaceStore.getState().pendingWorkspaceCloses[0].id).toBe(workspace.id);
      expect(call("restoreClose").success).toBe(true);
      vi.advanceTimersByTime(5000);
      expect(useWorkspaceStore.getState().workspaces[1]).toBe(workspace);
      expect(call("requestClose").success).toBe(true);
      vi.advanceTimersByTime(5000);
      expect(useWorkspaceStore.getState().workspaces).toHaveLength(1);
      expect(call("restoreClose").success).toBe(false);
    } finally {
      vi.runOnlyPendingTimers();
      vi.useRealTimers();
    }
  });
  it("템플릿 저장의 source 소실을 오류로 반환하고 다른 workspace는 저장하지 않는다", () => {
    const before = useWorkspaceStore.getState().layouts;
    const result = handleAutomationRequest({
      requestId: "missing-template-source",
      category: "action",
      target: "layouts",
      method: "exportNew",
      params: { name: "Saved", workspaceId: "missing" },
    });
    expect(result.success).toBe(false);
    expect(useWorkspaceStore.getState().layouts).toBe(before);
  });
  beforeEach(() => {
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
    useGridStore.setState(useGridStore.getInitialState());
    useDockStore.setState(useDockStore.getInitialState());
    useTerminalStore.setState(useTerminalStore.getInitialState());
    useNotificationStore.setState(useNotificationStore.getInitialState());
    useUiStore.setState(useUiStore.getInitialState());
    useSettingsStore.setState(useSettingsStore.getInitialState());
    usePaneRevealStore.setState(usePaneRevealStore.getInitialState());
    vi.clearAllMocks();
  });

  it("returns workspace list", () => {
    const result = handleAutomationRequest({
      requestId: "r1",
      category: "query",
      target: "workspaces",
      method: "list",
      params: {},
    });
    expect(result.success).toBe(true);
    expect(result.data).toHaveProperty("workspaces");
    expect(result.data).toHaveProperty("activeWorkspaceId");
    expect(result.data).toHaveProperty("workspaceDisplayOrder");
  });

  it("returns active workspace", () => {
    const result = handleAutomationRequest({
      requestId: "r2",
      category: "query",
      target: "workspaces",
      method: "getActive",
      params: {},
    });
    expect(result.success).toBe(true);
  });

  it("switches active workspace", () => {
    const state = useWorkspaceStore.getState();
    const wsId = state.workspaces[0]?.id;
    if (wsId) {
      useDockStore.getState().setFocusedDock("left");
      const result = handleAutomationRequest({
        requestId: "r3",
        category: "action",
        target: "workspaces",
        method: "switchActive",
        params: { id: wsId },
      });
      expect(result.success).toBe(true);
      expect(useDockStore.getState().focusedDock).toBeNull();
      expect(useDockStore.getState().focusedDockPaneId).toBeNull();
    }
  });

  // #578: the grid's focusedPaneIndex describes the workspace being left, so a
  // switch that inherits it lands the surface on an unrelated pane — or on no
  // pane when the index falls past the target's last one. Remote clients read
  // the landing pane back through `workspaces.getActive.focusedPaneNumber`.
  it("switching active workspace lands on a pane of the target workspace", () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-wide",
          name: "Wide",
          panes: [
            {
              id: "w1",
              x: 0,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "w1", view: { type: "TerminalView" } }],
              activeLayerId: "w1",
            },
            {
              id: "w2",
              x: 0.5,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "w2", view: { type: "TerminalView" } }],
              activeLayerId: "w2",
            },
            {
              id: "w3",
              x: 0,
              y: 0.5,
              w: 1,
              h: 0.5,
              layers: [{ id: "w3", view: { type: "TerminalView" } }],
              activeLayerId: "w3",
            },
          ],
        },
        {
          id: "ws-solo",
          name: "Solo",
          panes: [
            {
              id: "s1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "s1", view: { type: "TerminalView" } }],
              activeLayerId: "s1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-wide",
      workspaceDisplayOrder: [],
    });
    useGridStore.getState().setFocusedPane(2);

    const result = handleAutomationRequest({
      requestId: "r3-landing",
      category: "action",
      target: "workspaces",
      method: "switchActive",
      params: { id: "ws-solo" },
    });

    expect(result.success).toBe(true);
    expect(result.data).toEqual({
      switched: "ws-solo",
      landingPaneIndex: 0,
      landingPaneNumber: 1,
      landingTerminalId: "terminal-s1",
    });
    expect(useGridStore.getState().focusedPaneIndex).toBe(0);
    expect(
      (
        handleAutomationRequest({
          requestId: "r3-landing-read",
          category: "query",
          target: "workspaces",
          method: "getActive",
          params: {},
        }).data as { workspace: { focusedPaneNumber: number | null } }
      ).workspace.focusedPaneNumber,
    ).toBe(1);
  });

  // #578: workspaces mount lazily and terminal startup is serialized
  // (ADR-0043), so a switch that answers immediately reports a workspace whose
  // terminals do not exist yet. A remote client attaches its main output to a
  // dock terminal at that instant instead of the pane it switched to.
  it("switchActive waits for the landing terminal's session before answering", async () => {
    seedColdWorkspaces();

    let settled = false;
    const pending = handleAsyncAutomationRequest({
      requestId: "r3-cold",
      category: "action",
      target: "workspaces",
      method: "switchActive",
      params: { id: "ws-cold" },
    }).then((result) => {
      settled = true;
      return result;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    useTerminalStore.getState().registerInstance({
      id: "terminal-cold-1",
      profile: "WSL",
      syncGroup: "Default",
      workspaceId: "ws-cold",
    });
    useTerminalStore.getState().updateInstanceInfo("terminal-cold-1", { sessionReady: true });

    const result = await pending;
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      switched: "ws-cold",
      landingTerminalId: "terminal-cold-1",
      landingReady: true,
    });
  });

  it("switchActive stays successful when the landing session never arrives", async () => {
    seedColdWorkspaces();
    vi.useFakeTimers();
    try {
      const pending = handleAsyncAutomationRequest({
        requestId: "r3-cold-timeout",
        category: "action",
        target: "workspaces",
        method: "switchActive",
        params: { id: "ws-cold" },
      });
      await vi.advanceTimersByTimeAsync(5_000);
      const result = await pending;
      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({ switched: "ws-cold", landingReady: false });
      expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("ws-cold");
    } finally {
      vi.useRealTimers();
    }
  });

  // #578 review: `setActiveWorkspace` ignores an unknown id silently, so a
  // switch that does not verify it would clear dock focus and re-resolve the
  // landing pane inside the workspace that stayed active — moving focus in a
  // workspace nobody asked about, then reporting success.
  it("switchActive rejects an unknown workspace id without touching focus", () => {
    seedColdWorkspaces();
    useDockStore.getState().setFocusedDock("left", "dock-pane");

    const result = handleAutomationRequest({
      requestId: "r3-missing",
      category: "action",
      target: "workspaces",
      method: "switchActive",
      params: { id: "ws-gone" },
    });

    expect(result).toEqual({ success: false, error: "Workspace 'ws-gone' not found" });
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("ws-live");
    expect(useDockStore.getState().focusedDock).toBe("left");
    expect(useDockStore.getState().focusedDockPaneId).toBe("dock-pane");
    expect(useGridStore.getState().focusedPaneIndex).toBe(0);
  });

  // #578 review: `landingReady` is tri-state. Omitting it when there is no
  // session to wait for makes "nothing to wait for" read the same as "waited
  // and it never came" for a caller checking `!landingReady`.
  it("switchActive reports landingReady null when the landing pane is not a terminal", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-live",
          name: "Live",
          panes: [
            {
              id: "live-1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "live-1", view: { type: "TerminalView" } }],
              activeLayerId: "live-1",
            },
          ],
        },
        {
          id: "ws-memo",
          name: "Memo",
          panes: [
            {
              id: "memo-1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "memo-1", view: { type: "MemoView" } }],
              activeLayerId: "memo-1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-live",
      workspaceDisplayOrder: [],
    });
    useGridStore.getState().setFocusedPane(0);

    const result = await handleAsyncAutomationRequest({
      requestId: "r3-memo",
      category: "action",
      target: "workspaces",
      method: "switchActive",
      params: { id: "ws-memo" },
    });

    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      switched: "ws-memo",
      landingTerminalId: null,
      landingReady: null,
    });
  });

  it("returns grid state", () => {
    const result = handleAutomationRequest({
      requestId: "r4",
      category: "query",
      target: "grid",
      method: "getState",
      params: {},
    });
    expect(result.success).toBe(true);
    expect(result.data).toHaveProperty("editMode");
    expect(result.data).toHaveProperty("focusedPaneIndex");
  });

  it("sets edit mode", () => {
    handleAutomationRequest({
      requestId: "r5",
      category: "action",
      target: "grid",
      method: "setEditMode",
      params: { enabled: true },
    });
    expect(useGridStore.getState().editMode).toBe(true);
  });

  it("focuses pane", () => {
    // Split to have at least 3 panes (indices 0, 1, 2)
    useWorkspaceStore.getState().splitPane(0, "horizontal");
    useWorkspaceStore.getState().splitPane(0, "vertical");
    const result = handleAutomationRequest({
      requestId: "r6",
      category: "action",
      target: "grid",
      method: "focusPane",
      params: { index: 2 },
    });
    expect(result.success).toBe(true);
    expect(useGridStore.getState().focusedPaneIndex).toBe(2);
  });

  it("returns dock list", () => {
    const result = handleAutomationRequest({
      requestId: "r7",
      category: "query",
      target: "docks",
      method: "list",
      params: {},
    });
    expect(result.success).toBe(true);
    expect(result.data).toHaveProperty("docks");
  });

  it("returns terminal list", () => {
    const result = handleAutomationRequest({
      requestId: "r8",
      category: "query",
      target: "terminals",
      method: "list",
      params: {},
    });
    expect(result.success).toBe(true);
    expect(result.data).toHaveProperty("instances");
  });

  it("returns notification list", () => {
    const result = handleAutomationRequest({
      requestId: "r9",
      category: "query",
      target: "notifications",
      method: "list",
      params: {},
    });
    expect(result.success).toBe(true);
    expect(result.data).toHaveProperty("notifications");
  });

  it("marks terminal notifications as read", () => {
    useNotificationStore.getState().addNotification({
      terminalId: "terminal-pane-1",
      workspaceId: "ws-default",
      message: "waiting",
      requiresAction: true,
    });

    const result = handleAutomationRequest({
      requestId: "r9b",
      category: "action",
      target: "notifications",
      method: "markTerminalRead",
      params: { terminalId: "terminal-pane-1" },
    });

    expect(result.success).toBe(true);
    expect(useNotificationStore.getState().notifications[0].readAt).not.toBeNull();
  });

  it("marks notification ids as read", () => {
    const store = useNotificationStore.getState();
    const first = store.addNotification({
      terminalId: "terminal-pane-1",
      workspaceId: "ws-default",
      message: "first",
      requiresAction: true,
    });
    const second = store.addNotification({
      terminalId: "terminal-pane-2",
      workspaceId: "ws-default",
      message: "second",
      requiresAction: true,
    });

    const result = handleAutomationRequest({
      requestId: "r9c",
      category: "action",
      target: "notifications",
      method: "markIdsRead",
      params: { ids: [first.id] },
    });

    expect(result.success).toBe(true);
    const notifications = useNotificationStore.getState().notifications;
    expect(
      notifications.find((notification) => notification.id === first.id)?.readAt,
    ).not.toBeNull();
    expect(notifications.find((notification) => notification.id === second.id)?.readAt).toBeNull();
  });

  it("marks all unread notifications as read", () => {
    const now = Date.now();
    useNotificationStore.setState({
      notifications: [
        {
          id: "unread-1",
          terminalId: "terminal-pane-1",
          workspaceId: "ws-default",
          message: "first",
          level: "info",
          createdAt: now - 10,
          readAt: null,
        },
        {
          id: "read-1",
          terminalId: "terminal-pane-2",
          workspaceId: "ws-default",
          message: "second",
          level: "info",
          createdAt: now - 5,
          readAt: now - 1,
        },
      ],
    });

    const result = handleAutomationRequest({
      requestId: "r9d",
      category: "action",
      target: "notifications",
      method: "markAllRead",
      params: {},
    });

    expect(result.success).toBe(true);
    expect((result.data as { marked: number }).marked).toBe(1);
    expect(
      useNotificationStore
        .getState()
        .notifications.every((notification) => notification.readAt !== null),
    ).toBe(true);
  });

  it("returns UI hidden state for remote navigation", () => {
    useUiStore.getState().toggleWorkspaceHidden("ws-hidden");
    useUiStore.getState().togglePaneHidden("pane-hidden");
    useDockStore.getState().setFocusedDock("left");
    const focusedDockPaneId = useDockStore.getState().focusedDockPaneId;
    useSettingsStore.getState().setWorkspaceSelector({ sortOrder: "notification" });

    const result = handleAutomationRequest({
      requestId: "r9c",
      category: "query",
      target: "ui",
      method: "state",
      params: {},
    });

    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      hiddenWorkspaceIds: ["ws-hidden"],
      hiddenPaneIds: ["pane-hidden"],
      hiddenShelfOpen: false,
      focusedDock: "left",
      focusedDockPaneId,
      workspaceSelector: expect.objectContaining({ sortOrder: "notification" }),
    });
  });

  it("sets workspace visibility idempotently through the shared fallback owner", () => {
    seedColdWorkspaces();

    const hide = handleAutomationRequest({
      requestId: "visibility-workspace-hide",
      category: "action",
      target: "ui",
      method: "setWorkspaceHidden",
      params: { id: "ws-cold", hidden: true },
    });
    const repeat = handleAutomationRequest({
      requestId: "visibility-workspace-repeat",
      category: "action",
      target: "ui",
      method: "setWorkspaceHidden",
      params: { id: "ws-cold", hidden: true },
    });

    expect(hide).toEqual({
      success: true,
      data: { hidden: true, fallbackWorkspaceId: null },
    });
    expect(repeat).toEqual(hide);
    expect(useUiStore.getState().hiddenWorkspaceIds).toEqual(new Set(["ws-cold"]));

    const blocked = handleAutomationRequest({
      requestId: "visibility-workspace-last",
      category: "action",
      target: "ui",
      method: "setWorkspaceHidden",
      params: { id: "ws-live", hidden: true },
    });
    expect(blocked).toEqual({
      success: false,
      error: "workspace not found or last visible workspace",
    });
  });

  it("moves off the active workspace before hiding it", () => {
    seedColdWorkspaces();

    expect(
      handleAutomationRequest({
        requestId: "visibility-workspace-active",
        category: "action",
        target: "ui",
        method: "setWorkspaceHidden",
        params: { id: "ws-live", hidden: true },
      }),
    ).toEqual({
      success: true,
      data: { hidden: true, fallbackWorkspaceId: "ws-cold" },
    });
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("ws-cold");
    expect(useUiStore.getState().hiddenWorkspaceIds).toEqual(new Set(["ws-live"]));
  });

  it("sets pane visibility idempotently and rejects invalid targets", () => {
    seedColdWorkspaces();

    for (const requestId of ["visibility-pane-hide", "visibility-pane-repeat"]) {
      expect(
        handleAutomationRequest({
          requestId,
          category: "action",
          target: "ui",
          method: "setPaneHidden",
          params: { id: "cold-1", hidden: true },
        }),
      ).toEqual({ success: true, data: { hidden: true } });
    }
    expect(useUiStore.getState().hiddenPaneIds).toEqual(new Set(["cold-1"]));

    expect(
      handleAutomationRequest({
        requestId: "visibility-pane-invalid",
        category: "action",
        target: "ui",
        method: "setPaneHidden",
        params: { id: "missing", hidden: false },
      }),
    ).toEqual({ success: false, error: "pane 'missing' not found" });
  });

  it("returns layout list", () => {
    const result = handleAutomationRequest({
      requestId: "r10",
      category: "query",
      target: "layouts",
      method: "list",
      params: {},
    });
    expect(result.success).toBe(true);
    expect(result.data).toHaveProperty("layouts");
  });

  it("returns error for unknown target", () => {
    const result = handleAutomationRequest({
      requestId: "r11",
      category: "query",
      target: "nonexistent",
      method: "list",
      params: {},
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("Unknown target");
  });

  it("returns error for unknown method", () => {
    const result = handleAutomationRequest({
      requestId: "r12",
      category: "query",
      target: "workspaces",
      method: "nonexistent",
      params: {},
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("Unknown method");
  });

  it("splits pane", () => {
    const result = handleAutomationRequest({
      requestId: "r13",
      category: "action",
      target: "panes",
      method: "split",
      params: { paneIndex: 0, direction: "horizontal" },
    });
    expect(result.success).toBe(true);
    // After split, the workspace should have 2 panes
    const ws = useWorkspaceStore.getState().getActiveWorkspace();
    expect(ws?.panes.length).toBeGreaterThanOrEqual(2);
  });

  // -- New notification/terminal/summary endpoints --

  it("adds a notification via automation API", () => {
    // Register a terminal so validation passes
    const wsId = useWorkspaceStore.getState().workspaces[0]?.id ?? "ws-default";
    useTerminalStore.getState().registerInstance({
      id: "t1",
      profile: "WSL",
      syncGroup: "g",
      workspaceId: wsId,
    });
    const result = handleAutomationRequest({
      requestId: "n1",
      category: "action",
      target: "notifications",
      method: "add",
      params: {
        terminalId: "t1",
        workspaceId: wsId,
        message: "Build complete",
        level: "success",
      },
    });
    expect(result.success).toBe(true);
    expect(useNotificationStore.getState().notifications).toHaveLength(1);
    expect(useNotificationStore.getState().notifications[0].level).toBe("success");
  });

  it("gets workspace summary via automation API", () => {
    // Use a non-active workspace so notifications stay unread (auto-dismiss applies to active ws)
    useWorkspaceStore.getState().addWorkspace("WS2", "default-layout");
    const ws2 = useWorkspaceStore.getState().workspaces[1];
    useTerminalStore.getState().registerInstance({
      id: "t1",
      profile: "WSL",
      syncGroup: "Default",
      workspaceId: ws2.id,
    });
    useTerminalStore.getState().updateInstanceInfo("t1", { branch: "main", cwd: "/home/user" });
    useNotificationStore.getState().addNotification({
      terminalId: "t1",
      workspaceId: ws2.id,
      message: "test",
    });

    const result = handleAutomationRequest({
      requestId: "s1",
      category: "query",
      target: "workspaces",
      method: "getSummary",
      params: { id: ws2.id },
    });
    expect(result.success).toBe(true);
    const data = result.data as Record<string, unknown>;
    expect(data).toHaveProperty("summary");
    const summary = data.summary as Record<string, unknown>;
    expect(summary.branch).toBe("main");
    expect(summary.cwd).toBe("/home/user");
    expect(summary.unreadCount).toBe(1);
    expect(summary.hasUnread).toBe(true);
  });

  it("sets terminal focus via automation API", () => {
    const activePane = useWorkspaceStore.getState().getActiveWorkspace()!.panes[0];
    useWorkspaceStore.getState().setPaneView(0, { type: "TerminalView" });
    const terminalId = `terminal-${activePane.id}`;
    useDockStore.getState().setFocusedDock("left");
    useTerminalStore.getState().registerInstance({
      id: terminalId,
      profile: "WSL",
      syncGroup: "g",
      workspaceId: "ws-default",
    });

    const result = handleAutomationRequest({
      requestId: "f1",
      category: "action",
      target: "terminals",
      method: "setFocus",
      params: { id: terminalId },
    });
    expect(result.success).toBe(true);
    expect(useTerminalStore.getState().instances[0].isFocused).toBe(true);
    expect(useGridStore.getState().focusedPaneIndex).toBe(0);
    expect(useDockStore.getState().focusedDock).toBeNull();
    expect(useDockStore.getState().focusedDockPaneId).toBeNull();
  });

  it("scrolls a live terminal viewport via the automation bridge", () => {
    const activePane = useWorkspaceStore.getState().getActiveWorkspace()!.panes[0];
    useWorkspaceStore.getState().setPaneView(0, { type: "TerminalView" });
    const terminalId = `terminal-${activePane.id}`;
    useTerminalStore.getState().registerInstance({
      id: terminalId,
      profile: "WSL",
      syncGroup: "g",
      workspaceId: "ws-default",
    });
    const scroll = vi.fn().mockReturnValue({
      cols: 74,
      baseY: 120,
      viewportY: 80,
      rows: 24,
      isAtBottom: false,
    });
    registerTerminalScroller(activePane.id, scroll);

    try {
      const result = handleAutomationRequest({
        requestId: "scroll-1",
        category: "action",
        target: "terminals",
        method: "scroll",
        params: { id: terminalId, lines: -40 },
      });

      expect(result).toEqual({
        success: true,
        data: { cols: 74, baseY: 120, viewportY: 80, rows: 24, isAtBottom: false },
      });
      expect(scroll).toHaveBeenCalledWith(-40);
    } finally {
      unregisterTerminalScroller(activePane.id);
    }
  });

  it("rejects terminal viewport scrolling when no live xterm is registered", () => {
    const activePane = useWorkspaceStore.getState().getActiveWorkspace()!.panes[0];
    useWorkspaceStore.getState().setPaneView(0, { type: "TerminalView" });
    const terminalId = `terminal-${activePane.id}`;
    useTerminalStore.getState().registerInstance({
      id: terminalId,
      profile: "WSL",
      syncGroup: "g",
      workspaceId: "ws-default",
    });

    const result = handleAutomationRequest({
      requestId: "scroll-2",
      category: "action",
      target: "terminals",
      method: "scroll",
      params: { id: terminalId, lines: -1 },
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("no live viewport");
  });

  it("removes pane", () => {
    // First split to have 2 panes
    handleAutomationRequest({
      requestId: "s1",
      category: "action",
      target: "panes",
      method: "split",
      params: { paneIndex: 0, direction: "horizontal" },
    });
    const before = useWorkspaceStore.getState().getActiveWorkspace()?.panes.length ?? 0;

    handleAutomationRequest({
      requestId: "r14",
      category: "action",
      target: "panes",
      method: "remove",
      params: { paneIndex: 0 },
    });
    const after = useWorkspaceStore.getState().getActiveWorkspace()?.panes.length ?? 0;
    expect(after).toBe(before - 1);
  });

  // -- UI action handlers --

  it("toggles settings modal via automation API", () => {
    useUiStore.setState(useUiStore.getInitialState());
    expect(useUiStore.getState().settingsModalOpen).toBe(false);

    const result = handleAutomationRequest({
      requestId: "ui-1",
      category: "action",
      target: "ui",
      method: "toggleSettings",
      params: {},
    });
    expect(result.success).toBe(true);
    expect(useUiStore.getState().settingsModalOpen).toBe(true);
  });

  it("toggles notification panel via automation API", () => {
    expect(useUiStore.getState().notificationPanelOpen).toBe(false);

    const result = handleAutomationRequest({
      requestId: "ui-2",
      category: "action",
      target: "ui",
      method: "toggleNotificationPanel",
      params: {},
    });
    expect(result.success).toBe(true);
    expect(useUiStore.getState().notificationPanelOpen).toBe(true);

    // Toggle again to close
    handleAutomationRequest({
      requestId: "ui-3",
      category: "action",
      target: "ui",
      method: "toggleNotificationPanel",
      params: {},
    });
    expect(useUiStore.getState().notificationPanelOpen).toBe(false);
  });

  it("Remote는 선택한 셸과 CWD로 퀵 터미널을 준비하고 PC 표시 상태를 보존한다", async () => {
    const store = useQuickTerminalStore;
    store.setState(store.getInitialState());
    const terminals = useTerminalStore.getState();
    terminals.registerInstance({
      id: "terminal-src",
      profile: "WSL",
      syncGroup: "",
      workspaceId: "ws",
    });
    terminals.updateInstanceInfo("terminal-src", { cwd: "/tmp/quick", sessionReady: true });
    const open = () =>
      handleAsyncAutomationRequest({
        requestId: "quick-remote",
        category: "action",
        target: "ui",
        method: "ensureQuickTerminal",
        params: { sourceTerminalId: "terminal-src" },
      });
    const pending = open();
    const session = store.getState().session!;
    expect(session).toMatchObject({ profile: "WSL", cwd: "/tmp/quick" });
    expect(store.getState().visible).toBe(false);
    terminals.registerInstance({ id: session.id, profile: "WSL", syncGroup: "", workspaceId: "" });
    terminals.updateInstanceInfo(session.id, { sessionReady: true });
    const expected = { success: true, data: { terminalId: session.id } };
    expect(await pending).toEqual(expected);
    store.getState().show();
    expect(await open()).toEqual(expected);
    expect(store.getState().visible).toBe(true);
    store.getState().close(session.id);
  });

  it("MCP는 셸이 준비된 뒤 ID를 반환하며 해당 ID만 복원한다", async () => {
    const store = useQuickTerminalStore;
    store.setState(store.getInitialState());
    const open = () =>
      handleAsyncAutomationRequest({
        requestId: "quick-mcp",
        category: "action",
        target: "ui",
        method: "openQuickTerminal",
        params: {},
      });
    const focus = (id: string) =>
      handleAsyncAutomationRequest({
        requestId: "quick-focus",
        category: "action",
        target: "terminals",
        method: "setFocus",
        params: { id },
      });
    const pending = open();
    const session = store.getState().session!;
    expect(store.getState().visible).toBe(true);
    const terminals = useTerminalStore.getState();
    terminals.registerInstance({
      id: session.id,
      profile: session.profile,
      syncGroup: "",
      workspaceId: "",
    });
    terminals.updateInstanceInfo(session.id, { sessionReady: true });
    const data = { terminalId: session.id, profile: session.profile, reused: false };
    expect(await pending).toEqual({ success: true, data });
    store.getState().hide();
    expect(await open()).toEqual({ success: true, data: { ...data, reused: true } });
    const list = handleAutomationRequest({
      requestId: "quick-list",
      category: "query",
      target: "terminals",
      method: "list",
      params: {},
    });
    expect(list.data).toMatchObject({
      instances: expect.arrayContaining([
        expect.objectContaining({ id: session.id, quickTerminal: true, paneNumber: null }),
      ]),
    });
    store.getState().hide();
    expect(await focus(session.id)).toMatchObject({ success: true, data: { focused: session.id } });
    expect(store.getState().visible).toBe(true);
    store.getState().close(session.id);
    const next = store.getState().ensureRemote();
    expect((await focus(session.id)).success).toBe(false);
    expect(store.getState().visible).toBe(false);
    store.getState().close(next);
  });

  it.each([true, false])(
    "퀵 셸 교체 확인 중에는 포커스와 열기를 거부한다 (이미 대기 중 %s)",
    async (pendingBefore) => {
      const store = useQuickTerminalStore;
      store.setState(store.getInitialState());
      store.getState().show();
      const { id, profile } = store.getState().session!;
      const terminals = useTerminalStore.getState();
      terminals.registerInstance({ id, profile, syncGroup: "", workspaceId: "" });
      const request = (target: string, method: string) =>
        handleAsyncAutomationRequest({
          category: "action",
          requestId: method,
          target,
          method,
          params: { id },
        });
      if (pendingBefore) store.getState().select("other-profile");
      const focus = request("terminals", "setFocus");
      const open = request("ui", "openQuickTerminal");
      if (!pendingBefore) store.getState().select("other-profile");
      terminals.updateInstanceInfo(id, { sessionReady: true });
      expect((await focus).success).toBe(false);
      expect((await open).success).toBe(false);
      expect(store.getState().pending).toBe("other-profile");
      expect(store.getState().session?.id).toBe(id);
      store.getState().cancel();
      expect((await request("terminals", "setFocus")).success).toBe(true);
      store.getState().close(id);
    },
  );

  it("MCP는 시작 도중 교체된 셸의 ID를 반환하지 않는다", async () => {
    const store = useQuickTerminalStore;
    store.setState(store.getInitialState());
    const pending = handleAsyncAutomationRequest({
      requestId: "quick-replace",
      category: "action",
      target: "ui",
      method: "openQuickTerminal",
      params: {},
    });
    const { id, profile } = store.getState().session!;
    store.getState().close(id);
    store.getState().show();
    const terminals = useTerminalStore.getState();
    terminals.registerInstance({ id, profile, syncGroup: "", workspaceId: "" });
    terminals.updateInstanceInfo(id, { sessionReady: true });
    expect((await pending).success).toBe(false);
    store.setState(store.getInitialState());
  });

  it("퀵 터미널은 표시 요청을 반복해도 PTY를 교체하지 않는다", () => {
    const show = (open: unknown) =>
      handleAutomationRequest({
        requestId: "quick",
        category: "action",
        target: "ui",
        method: "setQuickTerminalOpen",
        params: { open },
      });
    expect(show("true").success).toBe(false);
    const first = show(true);
    expect(first).toEqual({
      success: true,
      data: { open: true, terminalId: expect.stringMatching(/^quick-/) },
    });
    expect(show(true)).toEqual(first);
    show(false);
    expect(show(true)).toEqual(first);
  });

  it("sets the hidden-items shelf open state idempotently", () => {
    for (const open of [true, true, false]) {
      const result = handleAutomationRequest({
        requestId: `hidden-items-${open}`,
        category: "action",
        target: "ui",
        method: "setHiddenItemsOpen",
        params: { open },
      });
      expect(result).toEqual({ success: true, data: { open } });
      expect(useUiStore.getState().hiddenShelfOpen).toBe(open);
    }
  });

  it("rejects a non-boolean hidden-items open value", () => {
    const result = handleAutomationRequest({
      requestId: "hidden-items-invalid",
      category: "action",
      target: "ui",
      method: "setHiddenItemsOpen",
      params: { open: "true" },
    });
    expect(result.success).toBe(false);
    expect(useUiStore.getState().hiddenShelfOpen).toBe(false);
  });

  it("preserves active context when Automation toggles the active workspace hidden", () => {
    const initial = useWorkspaceStore.getState().workspaces[0];
    useWorkspaceStore.getState().addWorkspace("Fallback", "default-layout");
    const fallback = useWorkspaceStore.getState().workspaces[1];

    const result = handleAutomationRequest({
      requestId: "toggle-active-hidden",
      category: "action",
      target: "ui",
      method: "toggleWorkspaceHidden",
      params: { id: initial.id },
    });

    expect(result.success).toBe(true);
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(fallback.id);
    expect(useUiStore.getState().hiddenWorkspaceIds.has(initial.id)).toBe(true);
  });

  it("lands on the fallback grid when hiding the active workspace from dock focus", () => {
    const initial = useWorkspaceStore.getState().workspaces[0];
    useWorkspaceStore.getState().addWorkspace("Fallback", "default-layout");
    const fallback = useWorkspaceStore.getState().workspaces[1];
    useWorkspaceStore.setState({
      workspaces: useWorkspaceStore
        .getState()
        .workspaces.map((workspace) =>
          workspace.id === fallback.id
            ? { ...workspace, panes: workspace.panes.slice(0, 1) }
            : workspace,
        ),
    });
    useGridStore.getState().setFocusedPane(2);
    useDockStore.getState().setFocusedDock("left", "dock-pane");

    const result = handleAutomationRequest({
      requestId: "toggle-active-hidden-from-dock",
      category: "action",
      target: "ui",
      method: "toggleWorkspaceHidden",
      params: { id: initial.id },
    });

    expect(result.success).toBe(true);
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(fallback.id);
    expect(useDockStore.getState().focusedDock).toBeNull();
    expect(useDockStore.getState().focusedDockPaneId).toBeNull();
    expect(useGridStore.getState().focusedPaneIndex).toBe(0);
  });

  it("refuses an Automation toggle that would hide the last visible workspace", () => {
    const activeId = useWorkspaceStore.getState().activeWorkspaceId;
    const result = handleAutomationRequest({
      requestId: "toggle-last-hidden",
      category: "action",
      target: "ui",
      method: "toggleWorkspaceHidden",
      params: { id: activeId },
    });
    expect(result.success).toBe(false);
    expect(useUiStore.getState().hiddenWorkspaceIds.has(activeId)).toBe(false);
  });

  it("toggles Remote Access modal via automation API", () => {
    expect(useUiStore.getState().remoteAccessModalOpen).toBe(false);

    const result = handleAutomationRequest({
      requestId: "ui-remote",
      category: "action",
      target: "ui",
      method: "toggleRemoteAccess",
      params: {},
    });

    expect(result.success).toBe(true);
    expect(useUiStore.getState().remoteAccessModalOpen).toBe(true);
  });

  it("opens and closes Remote Access modal via automation API", () => {
    expect(useUiStore.getState().remoteAccessModalOpen).toBe(false);

    const openResult = handleAutomationRequest({
      requestId: "ui-remote-open",
      category: "action",
      target: "ui",
      method: "openRemoteAccess",
      params: {},
    });
    expect(openResult.success).toBe(true);
    expect(useUiStore.getState().remoteAccessModalOpen).toBe(true);

    const closeResult = handleAutomationRequest({
      requestId: "ui-remote-close",
      category: "action",
      target: "ui",
      method: "closeRemoteAccess",
      params: {},
    });
    expect(closeResult.success).toBe(true);
    expect(useUiStore.getState().remoteAccessModalOpen).toBe(false);
  });

  it("opens the file viewer via automation API (ui.openFileViewer)", () => {
    useFileViewerStore.setState({ open: false, path: "", maximized: false });
    const result = handleAutomationRequest({
      requestId: "fv-1",
      category: "action",
      target: "ui",
      method: "openFileViewer",
      params: { path: "  /tmp/report.txt  " },
    });
    expect(result.success).toBe(true);
    const s = useFileViewerStore.getState();
    expect(s.open).toBe(true);
    expect(s.path).toBe("/tmp/report.txt");
    expect(s.maximized).toBe(false);
  });

  it("opens the file viewer maximized when newWindow=true", () => {
    useFileViewerStore.setState({ open: false, path: "", maximized: false });
    const result = handleAutomationRequest({
      requestId: "fv-2",
      category: "action",
      target: "ui",
      method: "openFileViewer",
      params: { path: "/tmp/a.txt", newWindow: true },
    });
    expect(result.success).toBe(true);
    expect(useFileViewerStore.getState().maximized).toBe(true);
  });

  it("rejects openFileViewer with a blank path", () => {
    useFileViewerStore.setState({ open: false, path: "", maximized: false });
    const result = handleAutomationRequest({
      requestId: "fv-3",
      category: "action",
      target: "ui",
      method: "openFileViewer",
      params: { path: "   " },
    });
    expect(result.success).toBe(false);
    expect(useFileViewerStore.getState().open).toBe(false);
  });

  it("closes the file viewer via automation API (ui.closeFileViewer)", () => {
    useFileViewerStore.setState({ open: true, path: "/tmp/a.txt", maximized: false });
    const result = handleAutomationRequest({
      requestId: "fv-4",
      category: "action",
      target: "ui",
      method: "closeFileViewer",
      params: {},
    });
    expect(result.success).toBe(true);
    expect(useFileViewerStore.getState().open).toBe(false);
  });
});

describe("handleAsyncAutomationRequest", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = "";
    document.documentElement.querySelectorAll("canvas").forEach((node) => node.remove());
    vi.mocked(html2canvas).mockReset();
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
    useDockStore.setState(useDockStore.getInitialState());
    useSettingsStore.setState(useSettingsStore.getInitialState());
    useFileViewerStore.setState(useFileViewerStore.getInitialState());
    unregisterTerminalRenderCheckpointProvider("t-checkpoint");
    resetTerminalOutputV3DiagnosticsForTest();
  });

  it("returns the exact renderer checkpoint requested by the backend", async () => {
    const provider = vi.fn().mockResolvedValue({
      generation: 4,
      seq: 123,
      geometry: { revision: 2, cols: 90, rows: 30 },
      data: "\x1b[2J\x1b[Hrestored",
    });
    registerTerminalRenderCheckpointProvider("t-checkpoint", provider);
    const target = {
      generation: 4,
      seq: 120,
      geometry: { revision: 2, cols: 90, rows: 30 },
    };

    const result = await handleAsyncAutomationRequest({
      requestId: "render-checkpoint",
      category: "query",
      target: "terminals",
      method: "renderCheckpoint",
      params: { id: "t-checkpoint", target, maxBytes: 4096 },
    });

    expect(provider).toHaveBeenCalledWith(target, 4096);
    expect(result).toEqual({
      success: true,
      data: {
        generation: 4,
        seq: 123,
        geometry: { revision: 2, cols: 90, rows: 30 },
        data: "\x1b[2J\x1b[Hrestored",
      },
    });
  });

  it("reports and renders the current file viewer through the async bridge", async () => {
    useFileViewerStore.setState({ open: true, path: "/tmp/readme.md", maximized: false });
    vi.mocked(readFileForViewer).mockResolvedValue({
      kind: "text",
      content: "# Remote viewer",
      truncated: false,
    });

    const status = await handleAsyncAutomationRequest({
      requestId: "file-viewer-status",
      category: "query",
      target: "fileViewer",
      method: "status",
      params: {},
    });
    const rendered = await handleAsyncAutomationRequest({
      requestId: "file-viewer-render-current",
      category: "query",
      target: "fileViewer",
      method: "render",
      params: { source: "current", maxBytes: 8_388_608 },
    });

    expect(status).toEqual({
      success: true,
      data: {
        open: true,
        path: "/tmp/readme.md",
        epoch: expect.any(String),
        revision: expect.any(Number),
        parent: "/tmp",
      },
    });
    expect(readFileForViewer).toHaveBeenCalledWith("/tmp/readme.md", 8_388_608);
    expect(rendered.success).toBe(true);
    expect(rendered.data).toMatchObject({
      kind: "text",
      path: "/tmp/readme.md",
      previewKind: "markdown",
      truncated: false,
    });
    expect(rendered.data).toHaveProperty("previewDocument");
    expect(rendered.data).not.toHaveProperty("content");
  });

  it("bounds an Android FileViewer result before the automation response IPC", async () => {
    vi.mocked(readFileForViewer).mockResolvedValue({
      kind: "text",
      content: "\0".repeat(32),
      truncated: false,
    });

    const result = await handleAsyncAutomationRequest({
      requestId: "file-viewer-bounded-response",
      category: "query",
      target: "fileViewer",
      method: "render",
      params: {
        source: "path",
        path: "/tmp/control-bytes.txt",
        maxBytes: 2 * 1024 * 1024,
        maxResponseBytes: 128,
      },
    });

    expect(result).toEqual({
      success: false,
      error: "Remote response exceeds the viewer limit",
    });
  });

  it("renders an explicit path without opening the desktop viewer", async () => {
    vi.mocked(readFileForViewer).mockResolvedValue({ kind: "binary", size: 4096 });

    const result = await handleAsyncAutomationRequest({
      requestId: "file-viewer-render-path",
      category: "query",
      target: "fileViewer",
      method: "render",
      params: { source: "path", path: "  C:\\temp\\archive.zip  ", maxBytes: 1024 },
    });

    expect(result).toEqual({
      success: true,
      data: { kind: "binary", path: "C:\\temp\\archive.zip", size: 4096 },
    });
    expect(useFileViewerStore.getState().open).toBe(false);
  });

  it("rejects a closed current viewer and invalid render bounds", async () => {
    const closed = await handleAsyncAutomationRequest({
      requestId: "file-viewer-render-closed",
      category: "query",
      target: "fileViewer",
      method: "render",
      params: { source: "current", maxBytes: 1024 },
    });
    const invalid = await handleAsyncAutomationRequest({
      requestId: "file-viewer-render-invalid",
      category: "query",
      target: "fileViewer",
      method: "render",
      params: { source: "path", path: "/tmp/a.txt", maxBytes: 0 },
    });

    expect(closed).toEqual({ success: false, error: "No file is open in the desktop viewer" });
    expect(invalid).toEqual({ success: false, error: "maxBytes must be a positive integer" });
    expect(readFileForViewer).not.toHaveBeenCalled();
  });

  it("returns a full frontend settings snapshot for backend validation", async () => {
    const result = await handleAsyncAutomationRequest({
      requestId: "settings-snapshot",
      category: "query",
      target: "settings",
      method: "getSnapshot",
      params: {},
    });

    expect(result.success).toBe(true);
    expect(result.data).toHaveProperty("settings.appearance.themeId", "catppuccin-mocha");
    expect(result.data).toHaveProperty("settings.workspaces");
    expect(result.data).toHaveProperty("settings.docks");
  });

  it("explains rebindable commands and widget options from the actual registries", async () => {
    const result = await handleAsyncAutomationRequest({
      requestId: "settings-catalog",
      category: "query",
      target: "settings",
      method: "getCatalog",
      params: {},
    });
    expect(result.success).toBe(true);
    expect(result.data).toHaveProperty(
      "widgets",
      expect.arrayContaining([
        expect.objectContaining({
          type: "codexUsage",
          defaultOptions: expect.objectContaining({ display: "both" }),
          optionSpecs: expect.arrayContaining([
            expect.objectContaining({
              key: "barWidth",
              min: expect.any(Number),
              max: expect.any(Number),
            }),
          ]),
        }),
      ]),
    );
    expect(result.data).toHaveProperty(
      "keybindings",
      expect.arrayContaining([
        expect.objectContaining({ command: "settings.open", defaultKeys: expect.any(String) }),
        expect.objectContaining({ command: "workspace.new", label: expect.any(String) }),
      ]),
    );
  });

  it("persists and applies a backend-validated settings snapshot", async () => {
    const current = await handleAsyncAutomationRequest({
      requestId: "settings-current",
      category: "query",
      target: "settings",
      method: "getSnapshot",
      params: {},
    });
    const expectedSettings = (current.data as { settings: import("@/lib/tauri-api").Settings })
      .settings;
    const settings = structuredClone(expectedSettings);
    settings.appearance.themeId = "github-light";

    const result = await handleAsyncAutomationRequest({
      requestId: "settings-apply",
      category: "action",
      target: "settings",
      method: "applySnapshot",
      params: {
        settings,
        expectedSettings,
        revisionIgnoredPaths: [
          "/workspaces",
          "/layouts",
          "/docks",
          "/workspaceDisplayOrder",
          "/remote/cloudInstanceId",
          "/remote/cloudTunnelUrl",
          "/remote/cloudServerBaseUrl",
        ],
      },
    });

    expect(result.success).toBe(true);
    expect(useSettingsStore.getState().appearance.themeId).toBe("github-light");
  });

  it("rejects applying a stale backend settings snapshot", async () => {
    const current = await handleAsyncAutomationRequest({
      requestId: "settings-current",
      category: "query",
      target: "settings",
      method: "getSnapshot",
      params: {},
    });
    const expectedSettings = (current.data as { settings: import("@/lib/tauri-api").Settings })
      .settings;
    const settings = structuredClone(expectedSettings);
    settings.appearance.themeId = "github-light";
    useSettingsStore.getState().setAppearance({ themeId: "dracula" });

    const result = await handleAsyncAutomationRequest({
      requestId: "settings-stale-apply",
      category: "action",
      target: "settings",
      method: "applySnapshot",
      params: {
        settings,
        expectedSettings,
        revisionIgnoredPaths: [
          "/workspaces",
          "/layouts",
          "/docks",
          "/workspaceDisplayOrder",
          "/remote/cloudInstanceId",
          "/remote/cloudTunnelUrl",
          "/remote/cloudServerBaseUrl",
        ],
      },
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("Settings revision conflict");
    expect(useSettingsStore.getState().appearance.themeId).toBe("dracula");
  });

  it("composites terminal canvases when no blocking overlay is visible", async () => {
    const { drawImage } = mockScreenshotCanvas();
    addCanvasElement();

    const dataUrl = await captureScreenshot();

    expect(dataUrl).toBe("data:image/png;base64,test");
    expect(drawImage).toHaveBeenCalledTimes(1);
  });

  it("does not composite terminal canvases over visible modal overlays", async () => {
    const { drawImage } = mockScreenshotCanvas();
    addCanvasElement();
    const overlay = document.createElement("div");
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.getBoundingClientRect = () =>
      ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 320,
        bottom: 180,
        width: 320,
        height: 180,
        toJSON: () => ({}),
      }) as DOMRect;
    document.body.appendChild(overlay);

    const dataUrl = await captureScreenshot();

    expect(dataUrl).toBe("data:image/png;base64,test");
    expect(drawImage).not.toHaveBeenCalled();
  });

  it("falls through to sync handler for non-screenshot targets", async () => {
    const result = await handleAsyncAutomationRequest({
      requestId: "async-1",
      category: "query",
      target: "workspaces",
      method: "list",
      params: {},
    });
    expect(result.success).toBe(true);
    expect(result.data).toHaveProperty("workspaces");
  });

  it("snapshots v3 parser frontiers at screenshot handler entry", async () => {
    const beforeCapture: TerminalOutputV3DiagnosticEntry = {
      state: "active",
      reason: null,
      generation: 1,
      leaseToken: "lease-1",
      attachEpoch: 1,
      snapshotSeq: 0,
      admittedSeq: 131_072,
      parsedSeq: 32_768,
      nextEnvelopeId: 3,
      activeGrantId: null,
      repairCount: 0,
      lastRepairReason: null,
    };
    recordTerminalOutputV3Diagnostics("terminal-hot", beforeCapture);
    let live = beforeCapture;
    const disposeProvider = registerTerminalOutputV3DiagnosticsProvider("terminal-hot", () => live);
    mockScreenshotCanvas(() => {
      live = { ...beforeCapture, parsedSeq: 131_072 };
    });

    const result = await handleAsyncAutomationRequest({
      requestId: "async-2",
      category: "action",
      target: "screenshot",
      method: "capture",
      params: {},
    }).finally(disposeProvider);
    expect(result).toMatchObject({
      success: true,
      data: {
        dataUrl: "data:image/png;base64,test",
        captureStartedAtMs: expect.any(Number),
        terminalOutputV3AtCaptureStart: {
          "terminal-hot": { admittedSeq: 131_072, parsedSeq: 32_768 },
        },
      },
    });
  });
});

describe("captureScreenshot", () => {
  function rect(left: number, top: number, width: number, height: number): DOMRect {
    return {
      x: left,
      y: top,
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      toJSON: () => ({}),
    } as DOMRect;
  }

  it("skips canvas compositing when a screenshot occluder covers it", async () => {
    document.body.innerHTML = "";
    const drawImage = vi.fn();
    const resultCanvas = document.createElement("canvas");
    Object.defineProperty(resultCanvas, "getContext", {
      value: vi.fn(() => ({ drawImage })),
    });
    Object.defineProperty(resultCanvas, "toDataURL", {
      value: vi.fn(() => "data:image/png;base64,abc"),
    });
    vi.mocked(html2canvas).mockResolvedValueOnce(resultCanvas);

    const terminalCanvas = document.createElement("canvas");
    terminalCanvas.width = 100;
    terminalCanvas.height = 100;
    terminalCanvas.getBoundingClientRect = vi.fn(() => rect(10, 10, 100, 100));

    const overlay = document.createElement("div");
    overlay.setAttribute("data-screenshot-occluder", "true");
    overlay.getBoundingClientRect = vi.fn(() => rect(0, 0, 200, 200));

    document.body.append(terminalCanvas, overlay);

    await expect(captureScreenshot()).resolves.toBe("data:image/png;base64,abc");
    expect(drawImage).not.toHaveBeenCalled();
  });
});

describe("useAutomationBridge hook", () => {
  beforeEach(() => {
    resetFrontendHealthForTest();
    vi.clearAllMocks();
    vi.mocked(automationResponse).mockResolvedValue(undefined);
    vi.mocked(reportFrontendHealth).mockResolvedValue(undefined);
  });

  // `vi.clearAllMocks()` keeps implementations, so a test that swapped
  // `onAutomationRequest` must hand the default back rather than leak its
  // registration capture into the next one.
  afterEach(() => {
    vi.mocked(onAutomationRequest).mockReset();
    vi.mocked(onAutomationRequest).mockResolvedValue(vi.fn());
  });

  it("registers event listener on mount", async () => {
    const { onAutomationRequest } = await import("@/lib/tauri-api");
    renderHook(() => useAutomationBridge());
    expect(onAutomationRequest).toHaveBeenCalled();
  });

  /**
   * A request that outlived its Rust deadline (issue #606).
   *
   * `bridge_request` already answered `504 Frontend response timeout` and dropped
   * the channel, so a query's answer can reach nobody. Computing it anyway spends
   * main-thread time the frontend needs to catch up, and the automation client's
   * retries pile more of that work behind the same queue.
   */
  async function fireBridgeRequest(request: AutomationRequest) {
    const { onAutomationRequest } = await import("@/lib/tauri-api");
    let captured: ((data: AutomationRequest) => Promise<void>) | null = null;
    (onAutomationRequest as ReturnType<typeof vi.fn>).mockImplementationOnce(
      (cb: (data: AutomationRequest) => Promise<void>) => {
        captured = cb;
        return Promise.resolve(vi.fn());
      },
    );
    const view = renderHook(() => useAutomationBridge());
    await Promise.resolve();
    await (captured as unknown as (data: unknown) => Promise<void>)(request);
    view.unmount();
  }

  it("skips a query whose deadline already passed and reports it as expired", async () => {
    const { automationResponse } = await import("@/lib/tauri-api");
    const wsId = useWorkspaceStore.getState().workspaces[0]?.id;
    expect(wsId).toBeTruthy();

    await fireBridgeRequest({
      requestId: "expired-query",
      category: "query",
      target: "workspaces",
      method: "list",
      params: {},
      emittedAtMs: Date.now() - 10_000,
      deadlineMs: Date.now() - 5_000,
    });

    expect(automationResponse).toHaveBeenCalledWith(
      "expired-query",
      false,
      undefined,
      "Frontend request expired",
    );
    expect(frontendBridgeCounters()).toMatchObject({
      responsesSent: 1,
      responsesFailed: 0,
      queriesDroppedExpired: 1,
    });
  });

  it("still runs an expired action, because its side effect is what was asked for", async () => {
    const state = useWorkspaceStore.getState();
    const target = state.workspaces[1]?.id ?? state.workspaces[0]?.id;
    expect(target).toBeTruthy();
    useWorkspaceStore.setState({ activeWorkspaceId: "not-the-target" });

    await fireBridgeRequest({
      requestId: "expired-action",
      category: "action",
      target: "workspaces",
      method: "switchActive",
      params: { id: target },
      emittedAtMs: Date.now() - 10_000,
      deadlineMs: Date.now() - 5_000,
    });

    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(target);
  });

  it("runs a query that is still inside its deadline", async () => {
    const { automationResponse } = await import("@/lib/tauri-api");

    await fireBridgeRequest({
      requestId: "live-query",
      category: "query",
      target: "workspaces",
      method: "list",
      params: {},
      emittedAtMs: Date.now(),
      deadlineMs: Date.now() + 5_000,
    });

    const call = (automationResponse as ReturnType<typeof vi.fn>).mock.calls.find(
      (args) => args[0] === "live-query",
    );
    expect(call?.[1]).toBe(true);
    expect(call?.[2]).toHaveProperty("workspaces");
  });

  it("counts a response only after automationResponse resolves", async () => {
    let resolveResponse!: () => void;
    vi.mocked(automationResponse).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveResponse = resolve;
      }),
    );

    const request = {
      requestId: "delayed-response",
      category: "query",
      target: "workspaces",
      method: "list",
      params: {},
      emittedAtMs: Date.now(),
      deadlineMs: Date.now() + 5_000,
    } satisfies AutomationRequest;
    const pending = fireBridgeRequest(request);
    await Promise.resolve();
    await Promise.resolve();

    expect(frontendBridgeCounters()).toMatchObject({
      responsesSent: 0,
      responsesFailed: 0,
    });

    resolveResponse();
    await pending;
    expect(frontendBridgeCounters()).toMatchObject({
      responsesSent: 1,
      responsesFailed: 0,
    });
  });

  it("records a failed response separately and keeps the listener callback resolved", async () => {
    vi.mocked(automationResponse).mockRejectedValueOnce(new Error("invoke failed"));

    await expect(
      fireBridgeRequest({
        requestId: "failed-response",
        category: "query",
        target: "workspaces",
        method: "list",
        params: {},
        emittedAtMs: Date.now(),
        deadlineMs: Date.now() + 5_000,
      }),
    ).resolves.toBeUndefined();

    expect(frontendBridgeCounters()).toMatchObject({
      responsesSent: 0,
      responsesFailed: 1,
    });
  });

  it("starts the out-of-band health reporter unconditionally while mounted", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 6, 28));
    const view = renderHook(() => useAutomationBridge());
    try {
      await vi.advanceTimersByTimeAsync(1_000);
      expect(reportFrontendHealth).toHaveBeenCalledTimes(1);

      view.unmount();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(reportFrontendHealth).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  it("cleans up listener even when unmounted before promise resolves (StrictMode)", async () => {
    const unlistenMock = vi.fn();
    const { onAutomationRequest } = await import("@/lib/tauri-api");

    let resolveListenPromise!: (fn: () => void) => void;
    (onAutomationRequest as ReturnType<typeof vi.fn>).mockReturnValueOnce(
      new Promise<() => void>((resolve) => {
        resolveListenPromise = resolve;
      }),
    );

    const { unmount } = renderHook(() => useAutomationBridge());
    // Unmount before the listen promise resolves (simulates StrictMode cleanup race)
    unmount();

    // Now resolve — the unlisten should be called immediately since effect was cleaned up
    resolveListenPromise(unlistenMock);
    await Promise.resolve(); // flush microtask

    expect(unlistenMock).toHaveBeenCalled();
  });

  it("answers requests after unmount as cancelled through the measured response path", async () => {
    const { onAutomationRequest, automationResponse } = await import("@/lib/tauri-api");

    let capturedCallback: ((data: AutomationRequest) => Promise<void>) | null = null;
    (onAutomationRequest as ReturnType<typeof vi.fn>).mockImplementationOnce(
      (cb: (data: AutomationRequest) => Promise<void>) => {
        capturedCallback = cb;
        return Promise.resolve(vi.fn());
      },
    );

    const { unmount } = renderHook(() => useAutomationBridge());
    await Promise.resolve(); // let promise resolve

    unmount();

    // The handler must not run after cleanup, but Rust may already have emitted
    // the event. Resolve that oneshot explicitly as a cancellation.
    if (capturedCallback !== null) {
      await (capturedCallback as (data: AutomationRequest) => Promise<void>)({
        requestId: "late-req",
        category: "query",
        target: "workspaces",
        method: "list",
        params: {},
        emittedAtMs: Date.now(),
        deadlineMs: Date.now() + 5_000,
      });
    }

    expect(automationResponse).toHaveBeenCalledWith(
      "late-req",
      false,
      undefined,
      "Bridge listener cancelled",
    );
    expect(frontendBridgeCounters()).toMatchObject({
      responsesSent: 1,
      responsesFailed: 0,
    });
  });

  /**
   * Issue #771. The bridge listener must not outlive the handler generation it
   * dispatches to.
   *
   * `useAutomationBridge.ts` exports plain functions alongside the hook, so it is
   * not a React Fast Refresh boundary: a dev edit propagates up to `App.tsx`,
   * which *re-renders* with the replaced module instead of remounting. An effect
   * keyed on `[]` never re-runs across that, so the listener registered by the
   * first module instance keeps answering — reading the store singletons of a
   * module graph the rest of the app has already replaced. The observed symptom
   * was `GET /api/v1/terminals` reporting `activity: shell` for a pane the
   * desktop store and the backend both saw as `interactiveApp`.
   *
   * These two tests replay that render shape: same component, new dispatcher.
   */
  function captureBridgeRegistrations() {
    const registrations: {
      callback: (data: AutomationRequest) => Promise<void>;
      unlisten: ReturnType<typeof vi.fn>;
    }[] = [];
    vi.mocked(onAutomationRequest).mockReset();
    vi.mocked(onAutomationRequest).mockImplementation((cb) => {
      const unlisten = vi.fn();
      registrations.push({ callback: cb as (data: AutomationRequest) => Promise<void>, unlisten });
      return Promise.resolve(unlisten);
    });
    return registrations;
  }

  const bridgeProbeRequest = (requestId: string): AutomationRequest => ({
    requestId,
    category: "query",
    target: "workspaces",
    method: "list",
    params: {},
    emittedAtMs: Date.now(),
    deadlineMs: Date.now() + 5_000,
  });

  it("re-subscribes to the replaced handler generation instead of answering from the old one", async () => {
    const registrations = captureBridgeRegistrations();
    const firstGeneration = vi.fn().mockResolvedValue({ success: true, data: { generation: 1 } });
    const secondGeneration = vi.fn().mockResolvedValue({ success: true, data: { generation: 2 } });

    const view = renderHook(({ dispatch }) => useAutomationBridge(dispatch), {
      initialProps: { dispatch: firstGeneration },
    });
    await Promise.resolve();
    expect(registrations).toHaveLength(1);

    view.rerender({ dispatch: secondGeneration });
    await Promise.resolve();

    expect(registrations).toHaveLength(2);
    expect(registrations[0].unlisten).toHaveBeenCalledTimes(1);

    await registrations[1].callback(bridgeProbeRequest("after-refresh"));
    expect(secondGeneration).toHaveBeenCalledTimes(1);
    expect(firstGeneration).not.toHaveBeenCalled();
    expect(automationResponse).toHaveBeenCalledWith(
      "after-refresh",
      true,
      { generation: 2 },
      undefined,
    );

    view.unmount();
  });

  it("keeps a single subscription while the handler generation stays the same", async () => {
    const registrations = captureBridgeRegistrations();
    const dispatch = vi.fn().mockResolvedValue({ success: true, data: {} });

    const view = renderHook(({ dispatch: d }) => useAutomationBridge(d), {
      initialProps: { dispatch },
    });
    await Promise.resolve();

    view.rerender({ dispatch });
    await Promise.resolve();

    expect(registrations).toHaveLength(1);
    expect(registrations[0].unlisten).not.toHaveBeenCalled();

    view.unmount();
  });
});

describe("identify_caller and enriched responses", () => {
  beforeEach(() => {
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
    // The shipped default workspace now opens as a 2-pane split; these tests
    // split from a single pane, so collapse the active workspace to one pane.
    const st = useWorkspaceStore.getState();
    useWorkspaceStore.setState({
      workspaces: st.workspaces.map((w) =>
        w.id === st.activeWorkspaceId
          ? { ...w, panes: [{ ...w.panes[0], x: 0, y: 0, w: 1, h: 1 }] }
          : w,
      ),
    });
    useGridStore.setState(useGridStore.getInitialState());
    useTerminalStore.setState(useTerminalStore.getInitialState());
    usePaneRevealStore.setState(usePaneRevealStore.getInitialState());
    vi.clearAllMocks();
  });

  it("identifies caller terminal with workspace, pane, and neighbors", () => {
    // Split to get 2 panes (left/right via vertical split)
    handleAutomationRequest({
      requestId: "s1",
      category: "action",
      target: "panes",
      method: "split",
      params: { paneIndex: 0, direction: "vertical" },
    });

    // Set both panes to TerminalView (split creates EmptyView by default)
    useWorkspaceStore.getState().setPaneView(0, { type: "TerminalView" });
    useWorkspaceStore.getState().setPaneView(1, { type: "TerminalView" });

    const ws = useWorkspaceStore.getState().getActiveWorkspace()!;
    const leftPane = ws.panes[0];
    const rightPane = ws.panes[1];

    // Register terminals for both panes
    useTerminalStore.getState().registerInstance({
      id: `terminal-${leftPane.id}`,
      profile: "WSL",
      syncGroup: "Default",
      workspaceId: ws.id,
    });
    useTerminalStore.getState().registerInstance({
      id: `terminal-${rightPane.id}`,
      profile: "WSL",
      syncGroup: "Default",
      workspaceId: ws.id,
    });

    // Identify the left pane terminal
    const result = handleAutomationRequest({
      requestId: "id1",
      category: "query",
      target: "terminals",
      method: "identify",
      params: { id: `terminal-${leftPane.id}` },
    });
    expect(result.success).toBe(true);
    const data = result.data as Record<string, unknown>;

    // Should have terminal info
    const terminal = data.terminal as Record<string, unknown>;
    expect(terminal.id).toBe(`terminal-${leftPane.id}`);

    // Should have workspace info
    const workspace = data.workspace as Record<string, unknown>;
    expect(workspace.id).toBe(ws.id);
    expect(workspace.isActive).toBe(true);
    expect(workspace.totalPanes).toBe(2);

    // Should have pane info
    const pane = data.pane as Record<string, unknown>;
    expect(pane.index).toBe(0);
    expect(typeof pane.x).toBe("number");

    // Should have right neighbor (the second pane)
    const neighbors = data.neighbors as Record<string, unknown>;
    const right = neighbors.right as Record<string, unknown>;
    expect(right).not.toBeNull();
    expect(right.terminalId).toBe(`terminal-${rightPane.id}`);
    expect(right.paneIndex).toBe(1);
  });

  it("returns error for identify with unknown terminal", () => {
    const result = handleAutomationRequest({
      requestId: "id2",
      category: "query",
      target: "terminals",
      method: "identify",
      params: { id: "terminal-nonexistent" },
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("not found");
  });

  it("gets single terminal with pane position", () => {
    const ws = useWorkspaceStore.getState().getActiveWorkspace()!;
    const pane = ws.panes[0];
    useTerminalStore.getState().registerInstance({
      id: `terminal-${pane.id}`,
      profile: "PowerShell",
      syncGroup: "Default",
      workspaceId: ws.id,
    });

    const result = handleAutomationRequest({
      requestId: "gt1",
      category: "query",
      target: "terminals",
      method: "get",
      params: { id: `terminal-${pane.id}` },
    });
    expect(result.success).toBe(true);
    const data = result.data as Record<string, unknown>;
    const terminal = data.terminal as Record<string, unknown>;
    expect(terminal.paneIndex).toBe(0);
    expect(terminal.panePosition).toHaveProperty("x");
    const workspace = data.workspace as Record<string, unknown>;
    expect(workspace.id).toBe(ws.id);
  });

  it("list_terminals includes paneIndex and panePosition", () => {
    const ws = useWorkspaceStore.getState().getActiveWorkspace()!;
    const pane = ws.panes[0];
    useTerminalStore.getState().registerInstance({
      id: `terminal-${pane.id}`,
      profile: "WSL",
      syncGroup: "Default",
      workspaceId: ws.id,
    });

    const result = handleAutomationRequest({
      requestId: "lt1",
      category: "query",
      target: "terminals",
      method: "list",
      params: {},
    });
    expect(result.success).toBe(true);
    const data = result.data as Record<string, unknown>;
    const instances = data.instances as Array<Record<string, unknown>>;
    expect(instances[0].paneIndex).toBe(0);
    expect(instances[0].panePosition).toHaveProperty("x");
  });

  it("get_active_workspace: EmptyView pane has terminalId null", () => {
    // Default workspace pane is EmptyView — no terminal registered
    const result = handleAutomationRequest({
      requestId: "gaw1",
      category: "query",
      target: "workspaces",
      method: "getActive",
      params: {},
    });
    expect(result.success).toBe(true);
    const data = result.data as Record<string, unknown>;
    const ws = data.workspace as Record<string, unknown>;
    const panes = ws.panes as Array<Record<string, unknown>>;
    expect(panes[0]).toHaveProperty("paneIndex", 0);
    expect(panes[0].terminalId).toBeNull();
  });

  it("get_active_workspace: TerminalView pane has terminalId set", () => {
    // Set the pane to TerminalView
    const ws = useWorkspaceStore.getState().getActiveWorkspace()!;
    useWorkspaceStore.getState().setPaneView(0, { type: "TerminalView" });

    const result = handleAutomationRequest({
      requestId: "gaw2",
      category: "query",
      target: "workspaces",
      method: "getActive",
      params: {},
    });
    expect(result.success).toBe(true);
    const data = result.data as Record<string, unknown>;
    const wsData = data.workspace as Record<string, unknown>;
    const panes = wsData.panes as Array<Record<string, unknown>>;
    expect(panes[0].terminalId).toBe(`terminal-${ws.panes[0].id}`);
  });

  it("get_grid_state includes activeWorkspaceId", () => {
    const result = handleAutomationRequest({
      requestId: "gs1",
      category: "query",
      target: "grid",
      method: "getState",
      params: {},
    });
    expect(result.success).toBe(true);
    const data = result.data as Record<string, unknown>;
    expect(data).toHaveProperty("activeWorkspaceId");
    expect(data.activeWorkspaceId).toBe(useWorkspaceStore.getState().activeWorkspaceId);
  });

  it("split_pane returns new pane info", () => {
    const result = handleAutomationRequest({
      requestId: "sp1",
      category: "action",
      target: "panes",
      method: "split",
      params: { paneIndex: 0, direction: "vertical" },
    });
    expect(result.success).toBe(true);
    const data = result.data as Record<string, unknown>;
    expect(data.split).toBe(true);
    expect(data.totalPanes).toBe(2);
    const newPane = data.newPane as Record<string, unknown>;
    expect(newPane).not.toBeNull();
    expect(newPane.paneIndex).toBe(1);
    // MCP split auto-converts to TerminalView — terminalId should be set
    expect(newPane.terminalId).not.toBeNull();
    expect(newPane).toHaveProperty("x");
  });

  it("create_workspace returns new workspace info", () => {
    const result = handleAutomationRequest({
      requestId: "cw1",
      category: "action",
      target: "workspaces",
      method: "add",
      params: { name: "TestWS", layoutId: "default-layout" },
    });
    expect(result.success).toBe(true);
    const data = result.data as Record<string, unknown>;
    expect(data.created).toBe(true);
    const ws = data.workspace as Record<string, unknown>;
    expect(ws).not.toBeNull();
    expect(ws.name).toBe("TestWS");
    expect(typeof ws.id).toBe("string");
    expect(ws.paneCount).toBeGreaterThanOrEqual(1);
  });

  it("identify_caller: neighbor terminalId is null when neighbor is EmptyView", () => {
    // Use store directly (not MCP bridge) to split, so we keep EmptyView
    useWorkspaceStore.getState().splitPane(0, "vertical");

    const ws = useWorkspaceStore.getState().getActiveWorkspace()!;
    const leftPane = ws.panes[0];
    // Set left pane to TerminalView, right pane stays EmptyView
    useWorkspaceStore.getState().setPaneView(0, { type: "TerminalView" });

    useTerminalStore.getState().registerInstance({
      id: `terminal-${leftPane.id}`,
      profile: "WSL",
      syncGroup: "Default",
      workspaceId: ws.id,
    });

    const result = handleAutomationRequest({
      requestId: "nid1",
      category: "query",
      target: "terminals",
      method: "identify",
      params: { id: `terminal-${leftPane.id}` },
    });
    expect(result.success).toBe(true);
    const data = result.data as Record<string, unknown>;
    const neighbors = data.neighbors as Record<string, unknown>;
    const right = neighbors.right as Record<string, unknown>;
    expect(right).not.toBeNull();
    expect(right.paneIndex).toBe(1);
    // Right pane is EmptyView (split via store, not MCP) — terminalId should be null
    expect(right.terminalId).toBeNull();
  });

  it("create_workspace returns error for invalid layoutId", () => {
    const result = handleAutomationRequest({
      requestId: "cwf1",
      category: "action",
      target: "workspaces",
      method: "add",
      params: { name: "FailWS", layoutId: "nonexistent-layout" },
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("layout");
  });

  it("create_workspace uses default layout when layoutId is omitted", () => {
    const before = useWorkspaceStore.getState().workspaces.length;
    const result = handleAutomationRequest({
      requestId: "cwdl1",
      category: "action",
      target: "workspaces",
      method: "add",
      params: { name: "NoLayoutWS" },
    });
    expect(result.success).toBe(true);
    const data = result.data as Record<string, unknown>;
    expect(data.created).toBe(true);
    const ws = data.workspace as Record<string, unknown>;
    expect(ws).not.toBeNull();
    expect(ws.name).toBe("NoLayoutWS");
    expect(useWorkspaceStore.getState().workspaces.length).toBe(before + 1);
  });

  it("identify_caller: isFocusedPane is false for inactive workspace", () => {
    // Create a second workspace and register a terminal in it
    const { addWorkspace, layouts, workspaces } = useWorkspaceStore.getState();
    addWorkspace("WS2", layouts[0].id);
    const ws2 = useWorkspaceStore.getState().workspaces.find((ws) => ws.name === "WS2")!;

    // Set pane to TerminalView so we can register a terminal
    useWorkspaceStore.getState().setPaneView(0, { type: "TerminalView" }); // active ws pane 0
    // For WS2 we need to switch, set view, then switch back
    useWorkspaceStore.getState().setActiveWorkspace(ws2.id);
    useWorkspaceStore.getState().setPaneView(0, { type: "TerminalView" });
    // Switch back to original workspace
    const originalWsId = workspaces[0].id;
    useWorkspaceStore.getState().setActiveWorkspace(originalWsId);

    // Register terminal in the inactive WS2's pane 0
    const ws2Updated = useWorkspaceStore.getState().workspaces.find((ws) => ws.id === ws2.id)!;
    const ws2Pane = ws2Updated.panes[0];
    useTerminalStore.getState().registerInstance({
      id: `terminal-${ws2Pane.id}`,
      profile: "WSL",
      syncGroup: "Default",
      workspaceId: ws2.id,
    });

    // focusedPaneIndex defaults to 0, and WS2 also has pane index 0
    // But WS2 is inactive, so isFocusedPane should be false
    useGridStore.setState({ focusedPaneIndex: 0 });

    const result = handleAutomationRequest({
      requestId: "ifp1",
      category: "query",
      target: "terminals",
      method: "identify",
      params: { id: `terminal-${ws2Pane.id}` },
    });
    expect(result.success).toBe(true);
    const data = result.data as Record<string, unknown>;
    const workspace = data.workspace as Record<string, unknown>;
    expect(workspace.isActive).toBe(false);
    const pane = data.pane as Record<string, unknown>;
    expect(pane.index).toBe(0);
    // Key assertion: even though focusedPaneIndex === 0 === paneIndex,
    // isFocusedPane must be false because this is an inactive workspace
    expect(pane.isFocusedPane).toBe(false);
  });

  it("reorders workspaces via automation API", () => {
    // Create additional workspaces
    const { addWorkspace, layouts } = useWorkspaceStore.getState();
    addWorkspace("WS2", layouts[0].id);
    addWorkspace("WS3", layouts[0].id);
    const idsBefore = useWorkspaceStore.getState().workspaces.map((ws) => ws.id);
    expect(idsBefore).toHaveLength(3);

    const result = handleAutomationRequest({
      requestId: "reorder-1",
      category: "action",
      target: "workspaces",
      method: "reorder",
      params: { fromId: idsBefore[2], toId: idsBefore[0], position: "top" },
    });
    expect(result.success).toBe(true);

    const { workspaceDisplayOrder } = useWorkspaceStore.getState();
    expect(workspaceDisplayOrder).toEqual([idsBefore[2], idsBefore[0], idsBefore[1]]);
  });

  // -- P0 bug fix tests --

  it("focus_pane rejects out-of-range index", () => {
    // Default workspace has 1 pane (index 0)
    const ws = useWorkspaceStore.getState().getActiveWorkspace();
    expect(ws!.panes.length).toBeGreaterThan(0);

    const result = handleAutomationRequest({
      requestId: "fp-oob",
      category: "action",
      target: "grid",
      method: "focusPane",
      params: { index: 999 },
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("out of range");
    // State must NOT be corrupted
    expect(useGridStore.getState().focusedPaneIndex).not.toBe(999);
  });

  it("focus_pane rejects negative index", () => {
    const result = handleAutomationRequest({
      requestId: "fp-neg",
      category: "action",
      target: "grid",
      method: "focusPane",
      params: { index: -1 },
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("out of range");
  });

  it("send_notification rejects non-existent workspace", () => {
    const result = handleAutomationRequest({
      requestId: "sn-bad-ws",
      category: "action",
      target: "notifications",
      method: "add",
      params: {
        terminalId: "t1",
        workspaceId: "ws-nonexistent",
        message: "test",
      },
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("not found");
    expect(useNotificationStore.getState().notifications).toHaveLength(0);
  });

  it("send_notification rejects non-existent terminal", () => {
    const wsId = useWorkspaceStore.getState().workspaces[0]?.id;
    const result = handleAutomationRequest({
      requestId: "sn-bad-t",
      category: "action",
      target: "notifications",
      method: "add",
      params: {
        terminalId: "terminal-nonexistent",
        workspaceId: wsId,
        message: "test",
      },
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("not found");
    expect(useNotificationStore.getState().notifications).toHaveLength(0);
  });

  it("focus_terminal auto-switches workspace for cross-workspace terminal", () => {
    // Create a second workspace
    const { layouts } = useWorkspaceStore.getState();
    useWorkspaceStore.getState().addWorkspace("WS2", layouts[0].id);
    const ws2 = useWorkspaceStore.getState().workspaces[1];
    const ws1 = useWorkspaceStore.getState().workspaces[0];

    // Set pane to TerminalView in WS2
    useWorkspaceStore.getState().setActiveWorkspace(ws2.id);
    useWorkspaceStore.getState().setPaneView(0, { type: "TerminalView" });
    const ws2Pane = useWorkspaceStore.getState().getActiveWorkspace()!.panes[0];

    // Register terminal in WS2
    const termId = `terminal-${ws2Pane.id}`;
    useTerminalStore.getState().registerInstance({
      id: termId,
      profile: "WSL",
      syncGroup: "Default",
      workspaceId: ws2.id,
    });

    // Switch back to WS1
    useWorkspaceStore.getState().setActiveWorkspace(ws1.id);
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(ws1.id);

    // Focus terminal in WS2 — should auto-switch workspace
    const result = handleAutomationRequest({
      requestId: "ft-cross",
      category: "action",
      target: "terminals",
      method: "setFocus",
      params: { id: termId },
    });
    expect(result.success).toBe(true);
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(ws2.id);
  });

  it("focus_terminal wakes an allocated pane before its terminal instance is registered", () => {
    const { layouts } = useWorkspaceStore.getState();
    useWorkspaceStore.getState().addWorkspace("Queued", layouts[0].id);
    const ws1 = useWorkspaceStore.getState().workspaces[0];
    const ws2 = useWorkspaceStore.getState().workspaces[1];
    useWorkspaceStore.getState().setActiveWorkspace(ws2.id);
    useWorkspaceStore.getState().setPaneView(0, { type: "TerminalView" });
    const queuedPane = useWorkspaceStore.getState().getActiveWorkspace()!.panes[0];
    const terminalId = `terminal-${queuedPane.id}`;

    // Simulate a pane still behind the reveal queue: its deterministic terminal
    // id exists in workspace layout, but TerminalView has not registered yet.
    expect(useTerminalStore.getState().instances).toHaveLength(0);
    useWorkspaceStore.getState().setActiveWorkspace(ws1.id);

    const result = handleAutomationRequest({
      requestId: "ft-queued",
      category: "action",
      target: "terminals",
      method: "setFocus",
      params: { id: terminalId },
    });

    expect(result.success).toBe(true);
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(ws2.id);
    expect(useGridStore.getState().focusedPaneIndex).toBe(0);
  });

  it("focus_terminal response waits until the queued pane has a backend session", async () => {
    const { layouts } = useWorkspaceStore.getState();
    useWorkspaceStore.getState().addWorkspace("Queued", layouts[0].id);
    const ws1 = useWorkspaceStore.getState().workspaces[0];
    const ws2 = useWorkspaceStore.getState().workspaces[1];
    useWorkspaceStore.getState().setActiveWorkspace(ws2.id);
    useWorkspaceStore.getState().setPaneView(0, { type: "TerminalView" });
    const pane = useWorkspaceStore.getState().getActiveWorkspace()!.panes[0];
    const terminalId = `terminal-${pane.id}`;
    useWorkspaceStore.getState().setActiveWorkspace(ws1.id);

    const pending = handleAsyncAutomationRequest({
      requestId: "ft-queued-async",
      category: "action",
      target: "terminals",
      method: "setFocus",
      params: { id: terminalId },
    });
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(ws2.id);

    useTerminalStore.getState().registerInstance({
      id: terminalId,
      profile: "PowerShell",
      syncGroup: "",
      workspaceId: ws2.id,
    });
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    useTerminalStore.getState().updateInstanceInfo(terminalId, { sessionReady: true });
    await expect(pending).resolves.toMatchObject({ success: true });
    expect(useTerminalStore.getState().instances[0].isFocused).toBe(true);
  });

  it("write preparation forces reveal without switching the active workspace (ADR-0324)", async () => {
    const { layouts } = useWorkspaceStore.getState();
    useWorkspaceStore.getState().addWorkspace("Queued", layouts[0].id);
    const ws1 = useWorkspaceStore.getState().workspaces[0];
    const ws2 = useWorkspaceStore.getState().workspaces[1];
    useWorkspaceStore.getState().setActiveWorkspace(ws2.id);
    useWorkspaceStore.getState().setPaneView(0, { type: "TerminalView" });
    const pane = useWorkspaceStore.getState().getActiveWorkspace()!.panes[0];
    const terminalId = `terminal-${pane.id}`;
    useWorkspaceStore.getState().setActiveWorkspace(ws1.id);

    const pending = handleAsyncAutomationRequest({
      requestId: "write-prepare-queued",
      category: "action",
      target: "terminals",
      method: "prepareForAutomation",
      params: { id: terminalId },
    });

    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(ws1.id);
    expect(usePaneRevealStore.getState().requestCounts[pane.id]).toBe(1);

    useTerminalStore.getState().registerInstance({
      id: terminalId,
      profile: "PowerShell",
      syncGroup: "",
      workspaceId: ws2.id,
    });
    useTerminalStore.getState().updateInstanceInfo(terminalId, { sessionReady: true });

    await expect(pending).resolves.toMatchObject({ success: true });
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(ws1.id);
    expect(usePaneRevealStore.getState().requestCounts[pane.id]).toBeUndefined();
  });

  it("write preparation prioritizes the hidden stacked layer, not its slot (ADR-0297)", async () => {
    const { layouts } = useWorkspaceStore.getState();
    useWorkspaceStore.getState().addWorkspace("Stacked", layouts[0].id);
    const ws1 = useWorkspaceStore.getState().workspaces[0];
    const ws2 = useWorkspaceStore.getState().workspaces[1];
    useWorkspaceStore.getState().setActiveWorkspace(ws2.id);
    useWorkspaceStore.getState().setPaneView(0, { type: "TerminalView" });
    const hiddenLayerId = useWorkspaceStore
      .getState()
      .stackPane(0, { type: "TerminalView" }) as string;
    const slot = useWorkspaceStore.getState().getActiveWorkspace()!.panes[0];
    const shownLayerId = slot.layers[0].id;
    // The startup coordinator keys requests by layer id; the slot id equals the
    // shown layer's id, so passing it would start the wrong terminal.
    expect(slot.id).toBe(shownLayerId);
    useWorkspaceStore.getState().setActiveLayer(ws2.id, shownLayerId);
    useWorkspaceStore.getState().setActiveWorkspace(ws1.id);
    const terminalId = `terminal-${hiddenLayerId}`;

    const pending = handleAsyncAutomationRequest({
      requestId: "write-prepare-hidden-layer",
      category: "action",
      target: "terminals",
      method: "prepareForAutomation",
      params: { id: terminalId },
    });

    expect(usePaneRevealStore.getState().requestCounts[hiddenLayerId]).toBe(1);
    expect(usePaneRevealStore.getState().requestCounts[slot.id]).toBeUndefined();

    useTerminalStore.getState().registerInstance({
      id: terminalId,
      profile: "PowerShell",
      syncGroup: "",
      workspaceId: ws2.id,
    });
    useTerminalStore.getState().updateInstanceInfo(terminalId, { sessionReady: true });

    await expect(pending).resolves.toMatchObject({ success: true });
    expect(usePaneRevealStore.getState().requestCounts[hiddenLayerId]).toBeUndefined();
  });

  it("focus_terminal focuses dock terminal without switching workspace", () => {
    const { layouts } = useWorkspaceStore.getState();
    useWorkspaceStore.getState().addWorkspace("WS2", layouts[0].id);
    const ws1 = useWorkspaceStore.getState().workspaces[0];
    const ws2 = useWorkspaceStore.getState().workspaces[1];
    useWorkspaceStore.getState().setActiveWorkspace(ws1.id);
    useDockStore.getState().setDockActiveView("bottom", "TerminalView");
    const dockPane = useDockStore.getState().getDock("bottom")!.panes[0];
    const terminalId = `terminal-${dockPane.id}`;
    useTerminalStore.getState().registerInstance({
      id: terminalId,
      profile: "WSL",
      syncGroup: "Default",
      workspaceId: ws2.id,
    });
    useGridStore.getState().setFocusedPane(0);

    const result = handleAutomationRequest({
      requestId: "ft-dock",
      category: "action",
      target: "terminals",
      method: "setFocus",
      params: { id: terminalId },
    });

    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      focused: terminalId,
      dockPosition: "bottom",
      dockPaneId: dockPane.id,
    });
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(ws1.id);
    expect(useDockStore.getState().focusedDock).toBe("bottom");
    expect(useDockStore.getState().focusedDockPaneId).toBe(dockPane.id);
    expect(useGridStore.getState().focusedPaneIndex).toBeNull();
  });

  it("focus_terminal returns error for non-existent terminal", () => {
    const result = handleAutomationRequest({
      requestId: "ft-bad",
      category: "action",
      target: "terminals",
      method: "setFocus",
      params: { id: "terminal-nonexistent" },
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("not found");
  });

  it("split_pane creates TerminalView (not EmptyView)", () => {
    // Ensure active workspace has at least one pane
    const ws = useWorkspaceStore.getState().getActiveWorkspace();
    expect(ws!.panes.length).toBeGreaterThan(0);

    const result = handleAutomationRequest({
      requestId: "sp-tv",
      category: "action",
      target: "panes",
      method: "split",
      params: { paneIndex: 0, direction: "horizontal" },
    });
    expect(result.success).toBe(true);
    const data = result.data as Record<string, unknown>;
    const newPane = data.newPane as Record<string, unknown>;
    expect(newPane).not.toBeNull();
    // New pane should be TerminalView, so terminalId should not be null
    expect(newPane.terminalId).not.toBeNull();
  });

  it("swap_panes exchanges absolute positions correctly", () => {
    // Split to get 2 panes
    handleAutomationRequest({
      requestId: "sw-setup",
      category: "action",
      target: "panes",
      method: "split",
      params: { paneIndex: 0, direction: "horizontal" },
    });
    const ws = useWorkspaceStore.getState().getActiveWorkspace()!;
    const srcPos = { x: ws.panes[0].x, y: ws.panes[0].y, w: ws.panes[0].w, h: ws.panes[0].h };
    const tgtPos = { x: ws.panes[1].x, y: ws.panes[1].y, w: ws.panes[1].w, h: ws.panes[1].h };

    const result = handleAutomationRequest({
      requestId: "sw-1",
      category: "action",
      target: "panes",
      method: "swap",
      params: { sourceIndex: 0, targetIndex: 1 },
    });
    expect(result.success).toBe(true);

    const after = useWorkspaceStore.getState().getActiveWorkspace()!;
    // Pane 0 should now have pane 1's original position
    expect(after.panes[0].x).toBe(tgtPos.x);
    expect(after.panes[0].y).toBe(tgtPos.y);
    expect(after.panes[0].w).toBe(tgtPos.w);
    expect(after.panes[0].h).toBe(tgtPos.h);
    // Pane 1 should now have pane 0's original position
    expect(after.panes[1].x).toBe(srcPos.x);
    expect(after.panes[1].y).toBe(srcPos.y);
    expect(after.panes[1].w).toBe(srcPos.w);
    expect(after.panes[1].h).toBe(srcPos.h);
  });

  it("send_notification allows empty terminalId for workspace-level notification", () => {
    const wsId = useWorkspaceStore.getState().workspaces[0]?.id;
    const result = handleAutomationRequest({
      requestId: "sn-empty-t",
      category: "action",
      target: "notifications",
      method: "add",
      params: {
        terminalId: "",
        workspaceId: wsId,
        message: "workspace-level alert",
      },
    });
    expect(result.success).toBe(true);
    expect(useNotificationStore.getState().notifications).toHaveLength(1);
    expect(
      (result.data as { notification?: { workspaceId?: string } }).notification?.workspaceId,
    ).toBe(wsId);
  });

  it("resize_pane applies delta relative to current pane size", () => {
    // Split to get 2 panes with known geometry
    handleAutomationRequest({
      requestId: "rz-split",
      category: "action",
      target: "panes",
      method: "split",
      params: { paneIndex: 0, direction: "vertical" },
    });
    const wsBefore = useWorkspaceStore.getState().getActiveWorkspace()!;
    const originalW = wsBefore.panes[0].w;

    // Resize with delta
    const result = handleAutomationRequest({
      requestId: "rz-delta",
      category: "action",
      target: "panes",
      method: "resize",
      params: { paneIndex: 0, delta: { w: 0.1 } },
    });
    expect(result.success).toBe(true);

    const wsAfter = useWorkspaceStore.getState().getActiveWorkspace()!;
    expect(wsAfter.panes[0].w).toBeCloseTo(originalW + 0.1, 5);
    // …and the neighbor gives up exactly what pane 0 gained (issue #590).
    expect(wsAfter.panes[1].x).toBeCloseTo(originalW + 0.1, 5);
    expect(wsAfter.panes[1].w).toBeCloseTo(1 - (originalW + 0.1), 5);
  });

  // ── issue #590: API resize must obey the same no-overlap invariant as drag ──

  /** pane0 (0,0,.5,.5) / pane1 (0,.5,.5,.5) / pane2 (.5,0,.5,1) — a T-junction. */
  function seedTJunctionWorkspace() {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-tj",
          name: "TJunction",
          panes: [
            {
              id: "tj-0",
              x: 0,
              y: 0,
              w: 0.5,
              h: 0.5,
              layers: [{ id: "tj-0", view: { type: "TerminalView" } }],
              activeLayerId: "tj-0",
            },
            {
              id: "tj-1",
              x: 0,
              y: 0.5,
              w: 0.5,
              h: 0.5,
              layers: [{ id: "tj-1", view: { type: "TerminalView" } }],
              activeLayerId: "tj-1",
            },
            {
              id: "tj-2",
              x: 0.5,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "tj-2", view: { type: "TerminalView" } }],
              activeLayerId: "tj-2",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-tj",
      workspaceDisplayOrder: [],
    });
  }

  /** Every pair of panes must be disjoint (they may only touch at edges). */
  function expectNoOverlap(panes: { x: number; y: number; w: number; h: number }[]) {
    for (let i = 0; i < panes.length; i++) {
      for (let j = i + 1; j < panes.length; j++) {
        const a = panes[i];
        const b = panes[j];
        const xOverlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        const yOverlap = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        const area = Math.max(0, xOverlap) * Math.max(0, yOverlap);
        expect(`panes ${i}/${j} overlap area ${area.toFixed(4)}`).toBe(
          `panes ${i}/${j} overlap area 0.0000`,
        );
      }
    }
  }

  it("resize_pane keeps a T-junction tiled through the issue #590 delta sequence", () => {
    seedTJunctionWorkspace();

    for (const [i, dw] of [0.08, -0.06, 0.05, -0.04, 0.03, 0.02].entries()) {
      const result = handleAutomationRequest({
        requestId: `rz-590-${i}`,
        category: "action",
        target: "panes",
        method: "resize",
        params: { paneIndex: 0, delta: { w: dw } },
      });
      expect(result.success).toBe(true);
    }

    const panes = useWorkspaceStore.getState().getActiveWorkspace()!.panes;
    expectNoOverlap(panes);
    // pane 0 grew by the cumulative delta …
    expect(panes[0].w).toBeCloseTo(0.58, 5);
    // … pane 1 sits under it and follows the same boundary (merged segment) …
    expect(panes[1].w).toBeCloseTo(0.58, 5);
    // … and pane 2 gave up exactly that space.
    expect(panes[2].x).toBeCloseTo(0.58, 5);
    expect(panes[2].w).toBeCloseTo(0.42, 5);
    // Grid stays fully covered.
    expect(panes[0].w + panes[2].w).toBeCloseTo(1, 5);
  });

  it("resize_pane uses the leading boundary for a pane flush against the grid edge", () => {
    seedTJunctionWorkspace();

    const result = handleAutomationRequest({
      requestId: "rz-590-edge",
      category: "action",
      target: "panes",
      method: "resize",
      params: { paneIndex: 2, delta: { w: 0.1 } },
    });
    expect(result.success).toBe(true);

    const panes = useWorkspaceStore.getState().getActiveWorkspace()!.panes;
    expectNoOverlap(panes);
    expect(panes[2].x).toBeCloseTo(0.4, 5);
    expect(panes[2].w).toBeCloseTo(0.6, 5);
    expect(panes[0].w).toBeCloseTo(0.4, 5);
    expect(panes[1].w).toBeCloseTo(0.4, 5);
  });

  it("resize_pane moves the horizontal boundary for dh", () => {
    seedTJunctionWorkspace();

    const result = handleAutomationRequest({
      requestId: "rz-590-dh",
      category: "action",
      target: "panes",
      method: "resize",
      params: { paneIndex: 0, delta: { h: 0.2 } },
    });
    expect(result.success).toBe(true);

    const panes = useWorkspaceStore.getState().getActiveWorkspace()!.panes;
    expectNoOverlap(panes);
    expect(panes[0].h).toBeCloseTo(0.7, 5);
    expect(panes[1].y).toBeCloseTo(0.7, 5);
    expect(panes[1].h).toBeCloseTo(0.3, 5);
    // pane 2 spans the full height and owns no horizontal boundary — untouched.
    expect(panes[2].y).toBeCloseTo(0, 5);
    expect(panes[2].h).toBeCloseTo(1, 5);
  });

  it("resize_pane handles dw and dh independently in one call", () => {
    seedTJunctionWorkspace();

    const result = handleAutomationRequest({
      requestId: "rz-590-both",
      category: "action",
      target: "panes",
      method: "resize",
      params: { paneIndex: 0, delta: { w: 0.1, h: 0.2 } },
    });
    expect(result.success).toBe(true);

    const panes = useWorkspaceStore.getState().getActiveWorkspace()!.panes;
    expectNoOverlap(panes);
    expect(panes[0].w).toBeCloseTo(0.6, 5);
    expect(panes[0].h).toBeCloseTo(0.7, 5);
    expect(panes[2].x).toBeCloseTo(0.6, 5);
    expect(panes[1].y).toBeCloseTo(0.7, 5);
  });

  it("resize_pane clamps instead of shrinking a neighbor below the minimum", () => {
    seedTJunctionWorkspace();

    const result = handleAutomationRequest({
      requestId: "rz-590-clamp",
      category: "action",
      target: "panes",
      method: "resize",
      params: { paneIndex: 0, delta: { w: 0.9 } },
    });
    expect(result.success).toBe(true);

    const panes = useWorkspaceStore.getState().getActiveWorkspace()!.panes;
    expectNoOverlap(panes);
    expect(panes[2].w).toBeCloseTo(PANE_MIN_RATIO, 5);
    expect(panes[0].w).toBeCloseTo(1 - PANE_MIN_RATIO, 5);
  });

  it("resize_pane errors when the pane owns no boundary on the requested axis", () => {
    // Single full-grid pane: neither axis has a neighbor.
    const soloW = handleAutomationRequest({
      requestId: "rz-590-solo-w",
      category: "action",
      target: "panes",
      method: "resize",
      params: { paneIndex: 0, delta: { w: 0.1 } },
    });
    expect(soloW.success).toBe(false);
    expect(soloW.error).toMatch(/no .*boundary|neighbor/i);

    seedTJunctionWorkspace();
    // pane 2 spans the whole height — dh has nothing to push against.
    const noRow = handleAutomationRequest({
      requestId: "rz-590-no-row",
      category: "action",
      target: "panes",
      method: "resize",
      params: { paneIndex: 2, delta: { h: 0.1 } },
    });
    expect(noRow.success).toBe(false);

    // The failed axis must not have mutated anything.
    const panes = useWorkspaceStore.getState().getActiveWorkspace()!.panes;
    expectNoOverlap(panes);
    expect(panes[2].y).toBeCloseTo(0, 5);
    expect(panes[2].h).toBeCloseTo(1, 5);
  });

  it("resize_pane rejects a delta with neither w nor h", () => {
    seedTJunctionWorkspace();
    const result = handleAutomationRequest({
      requestId: "rz-590-empty",
      category: "action",
      target: "panes",
      method: "resize",
      params: { paneIndex: 0, delta: {} },
    });
    expect(result.success).toBe(false);
  });

  it("split_pane forwards profile and cwd to new pane view config", () => {
    const result = handleAutomationRequest({
      requestId: "sp-profile",
      category: "action",
      target: "panes",
      method: "split",
      params: { paneIndex: 0, direction: "vertical", profile: "WSL", cwd: "/home/user" },
    });
    expect(result.success).toBe(true);

    const ws = useWorkspaceStore.getState().getActiveWorkspace()!;
    const newPane = ws.panes[1];
    expect(newPane.layers[0].view.type).toBe("TerminalView");
    expect(newPane.layers[0].view.profile).toBe("WSL");
    expect(newPane.layers[0].view.lastCwd).toBe("/home/user");
  });

  // ADR-0140: 분할은 분할 대상 pane 의 CWD 를 시드로 싣는다. 호출자가 cwd 를
  // 명시하면 그 값이 시드를 덮어써야 한다 — 아니면 세션 생성에서 시드가 이겨
  // 요청한 디렉터리가 조용히 무시된다.
  it("split_pane lets an explicit cwd override the inherited seed", () => {
    const sourcePaneId = useWorkspaceStore.getState().getActiveWorkspace()!.panes[0].id;
    useWorkspaceStore.getState().setPaneView(0, { type: "TerminalView" });
    useTerminalStore.getState().registerInstance({
      id: `terminal-${sourcePaneId}`,
      profile: "PowerShell",
      syncGroup: "ws-1",
      workspaceId: "ws-1",
    });
    useTerminalStore
      .getState()
      .updateInstanceInfo(`terminal-${sourcePaneId}`, { cwd: "/home/user/inherited" });

    const result = handleAutomationRequest({
      requestId: "sp-cwd-override",
      category: "action",
      target: "panes",
      method: "split",
      params: { paneIndex: 0, direction: "vertical", cwd: "/home/user/explicit" },
    });
    expect(result.success).toBe(true);

    const newPane = useWorkspaceStore.getState().getActiveWorkspace()!.panes[1];
    expect(useTerminalRestartStore.getState().requests[newPane.id]?.cwd).toBe(
      "/home/user/explicit",
    );
  });

  it("split_pane seeds the new pane with the split source pane's cwd", () => {
    const sourcePaneId = useWorkspaceStore.getState().getActiveWorkspace()!.panes[0].id;
    useWorkspaceStore.getState().setPaneView(0, { type: "TerminalView" });
    useTerminalStore.getState().registerInstance({
      id: `terminal-${sourcePaneId}`,
      profile: "PowerShell",
      syncGroup: "ws-1",
      workspaceId: "ws-1",
    });
    useTerminalStore
      .getState()
      .updateInstanceInfo(`terminal-${sourcePaneId}`, { cwd: "/home/user/inherited" });

    const result = handleAutomationRequest({
      requestId: "sp-cwd-seed",
      category: "action",
      target: "panes",
      method: "split",
      params: { paneIndex: 0, direction: "vertical" },
    });
    expect(result.success).toBe(true);

    const newPane = useWorkspaceStore.getState().getActiveWorkspace()!.panes[1];
    expect(useTerminalRestartStore.getState().requests[newPane.id]?.cwd).toBe(
      "/home/user/inherited",
    );
  });

  it("split_pane rejects out-of-range pane_index", () => {
    const ws = useWorkspaceStore.getState().getActiveWorkspace()!;
    const result = handleAutomationRequest({
      requestId: "sp-oor",
      category: "action",
      target: "panes",
      method: "split",
      params: { paneIndex: 999, direction: "vertical" },
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("out of range");
    // Verify no panes were added
    const wsAfter = useWorkspaceStore.getState().getActiveWorkspace()!;
    expect(wsAfter.panes.length).toBe(ws.panes.length);
  });

  it("create_workspace applies cwd to terminal panes", () => {
    const result = handleAutomationRequest({
      requestId: "cw-cwd",
      category: "action",
      target: "workspaces",
      method: "add",
      params: { name: "CWD Test", cwd: "/home/user/project" },
    });
    expect(result.success).toBe(true);
    // Find the newly created workspace
    const ws = useWorkspaceStore.getState().workspaces.find((w) => w.name === "CWD-Test")!;
    expect(ws).toBeDefined();
    expect(ws.panes.length).toBeGreaterThan(0);
    // Convert any non-TerminalView panes so we can test — but at minimum, check
    // that TerminalView panes have lastCwd set. If all panes are EmptyView,
    // the handler should still set lastCwd on them as viewConfig.
    for (const pane of ws.panes) {
      if (pane.layers[0].view.type === "TerminalView") {
        expect(pane.layers[0].view.lastCwd).toBe("/home/user/project");
      }
    }
    // Ensure at least one TerminalView pane exists to make this test meaningful
    // If the default layout only has EmptyView, convert one and verify
    const termPanes = ws.panes.filter((p) => p.layers[0].view.type === "TerminalView");
    expect(termPanes.length).toBeGreaterThan(0);
  });

  it("create_workspace with cwd never activates the new workspace (ADR-0324)", () => {
    const activeBefore = useWorkspaceStore.getState().activeWorkspaceId;
    const seen: string[] = [];
    const unsubscribe = useWorkspaceStore.subscribe((state, previous) => {
      if (state.activeWorkspaceId !== previous.activeWorkspaceId)
        seen.push(state.activeWorkspaceId);
    });
    const result = handleAutomationRequest({
      requestId: "cw-cwd-stay",
      category: "action",
      target: "workspaces",
      method: "add",
      params: { name: "Background", cwd: "/repo" },
    });
    unsubscribe();
    expect(result.success).toBe(true);
    expect(seen).toEqual([]);
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(activeBefore);
  });

  it("create_workspace applies cwd to every stacked layer, hidden ones included (ADR-0297)", () => {
    useWorkspaceStore.setState({
      layouts: [
        ...useWorkspaceStore.getState().layouts,
        {
          id: "stacked-layout",
          name: "Stacked",
          panes: [
            {
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              viewType: "EmptyView",
              layers: [
                { viewType: "TerminalView", viewConfig: { type: "TerminalView", profile: "WSL" } },
                { viewType: "EmptyView" },
                { viewType: "TerminalView" },
              ],
              activeLayerIndex: 0,
            },
          ],
        },
      ],
    });

    const result = handleAutomationRequest({
      requestId: "cw-cwd-stacked",
      category: "action",
      target: "workspaces",
      method: "add",
      params: { name: "Stacked CWD", layoutId: "stacked-layout", cwd: "/repo" },
    });
    expect(result.success).toBe(true);
    const id = (result.data as { workspace: { id: string } }).workspace.id;
    const ws = useWorkspaceStore.getState().workspaces.find((w) => w.id === id)!;
    expect(ws.panes).toHaveLength(1);
    expect(ws.panes[0].layers.map((layer) => layer.view)).toEqual([
      expect.objectContaining({ type: "TerminalView", profile: "WSL", lastCwd: "/repo" }),
      expect.objectContaining({ type: "TerminalView", lastCwd: "/repo" }),
      expect.objectContaining({ type: "TerminalView", lastCwd: "/repo" }),
    ]);
    // The shown layer is unchanged.
    expect(ws.panes[0].activeLayerId).toBe(ws.panes[0].layers[0].id);
  });

  it("take_screenshot pane selector uses data-pane-index on workspace pane divs", () => {
    // This is a structural test — verify the PaneGrid renders data-pane-index
    // The actual screenshot capture is async and needs DOM, so we test the selector logic
    const ws = useWorkspaceStore.getState().getActiveWorkspace()!;
    expect(ws.panes.length).toBeGreaterThan(0);
    // The fix ensures PaneGrid.tsx adds data-pane-index={i} to each pane div,
    // so captureScreenshot's querySelectorAll("[data-pane-index]") will match real panes.
    // This test validates the fix was applied by checking PaneGrid component rendering
    // in a separate PaneGrid.test.tsx test.
  });

  it("profiles.list returns configured profiles from settings", () => {
    const result = handleAutomationRequest({
      requestId: "pl-1",
      category: "query",
      target: "profiles",
      method: "list",
      params: {},
    });
    expect(result.success).toBe(true);
    expect(result.data).toHaveProperty("profiles");
    expect(result.data).toHaveProperty("defaultProfile");
    const data = result.data as { profiles: Array<{ name: string; isDefault?: boolean }> };
    expect(data.profiles.length).toBeGreaterThan(0);
    // At least one profile should be the default
    expect(data.profiles.some((p) => p.isDefault)).toBe(true);
  });

  it("focus_terminal updates focusedPaneIndex in grid store", () => {
    // Split to create 2 panes
    handleAutomationRequest({
      requestId: "ft-split",
      category: "action",
      target: "panes",
      method: "split",
      params: { paneIndex: 0, direction: "vertical" },
    });
    const ws = useWorkspaceStore.getState().getActiveWorkspace()!;
    expect(ws.panes.length).toBe(2);

    // Register terminal instances for both panes
    const pane0Id = ws.panes[0].id;
    const pane1Id = ws.panes[1].id;
    useTerminalStore.setState({
      instances: [
        {
          id: `terminal-${pane0Id}`,
          workspaceId: ws.id,
          label: "",
          profile: "PowerShell",
        } as never,
        {
          id: `terminal-${pane1Id}`,
          workspaceId: ws.id,
          label: "",
          profile: "PowerShell",
        } as never,
      ],
    });

    // Focus second pane's terminal
    const result = handleAutomationRequest({
      requestId: "ft-focus",
      category: "action",
      target: "terminals",
      method: "setFocus",
      params: { id: `terminal-${pane1Id}` },
    });
    expect(result.success).toBe(true);
    expect(useGridStore.getState().focusedPaneIndex).toBe(1);
  });

  it("getActive workspace includes focusedPaneIndex", () => {
    useGridStore.getState().setFocusedPane(0);
    const result = handleAutomationRequest({
      requestId: "ga-fpi",
      category: "query",
      target: "workspaces",
      method: "getActive",
      params: {},
    });
    expect(result.success).toBe(true);
    const data = result.data as { workspace: { focusedPaneIndex: number } };
    expect(data.workspace.focusedPaneIndex).toBe(0);
  });

  it("remove_pane rejects out-of-range pane_index", () => {
    const ws = useWorkspaceStore.getState().getActiveWorkspace()!;
    const paneCount = ws.panes.length;
    const result = handleAutomationRequest({
      requestId: "rm-oor",
      category: "action",
      target: "panes",
      method: "remove",
      params: { paneIndex: 999 },
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("out of range");
    const wsAfter = useWorkspaceStore.getState().getActiveWorkspace()!;
    expect(wsAfter.panes.length).toBe(paneCount);
  });

  it("setView rejects out-of-range pane_index", () => {
    const result = handleAutomationRequest({
      requestId: "sv-oor",
      category: "action",
      target: "panes",
      method: "setView",
      params: { paneIndex: 999, view: { type: "TerminalView" } },
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("out of range");
  });
});

describe("notifications.clear bridge handler", () => {
  beforeEach(() => {
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
    useNotificationStore.setState(useNotificationStore.getInitialState());
  });

  it("clears notifications by ids and returns the cleared count", () => {
    const { addNotification } = useNotificationStore.getState();
    addNotification({ terminalId: "t1", workspaceId: "ws-a", message: "a" });
    addNotification({ terminalId: "t2", workspaceId: "ws-a", message: "b" });
    addNotification({ terminalId: "t3", workspaceId: "ws-b", message: "c" });

    const targets = useNotificationStore
      .getState()
      .notifications.slice(0, 2)
      .map((n) => n.id);

    const result = handleAutomationRequest({
      requestId: "cn-ids",
      category: "action",
      target: "notifications",
      method: "clear",
      params: { ids: targets },
    });

    expect(result.success).toBe(true);
    expect((result.data as { cleared: number }).cleared).toBe(2);
    expect(useNotificationStore.getState().notifications).toHaveLength(1);
  });

  it("clears notifications before the timestamp", () => {
    const now = Date.now();
    useNotificationStore.setState({
      notifications: [
        {
          id: "old-1",
          terminalId: "t1",
          workspaceId: "ws-x",
          message: "old",
          level: "info",
          createdAt: now - 10000,
          readAt: null,
        },
        {
          id: "fresh-1",
          terminalId: "t2",
          workspaceId: "ws-x",
          message: "fresh",
          level: "info",
          createdAt: now - 100,
          readAt: null,
        },
      ],
    });

    const result = handleAutomationRequest({
      requestId: "cn-before",
      category: "action",
      target: "notifications",
      method: "clear",
      params: { before: now - 5000 },
    });

    expect(result.success).toBe(true);
    expect((result.data as { cleared: number }).cleared).toBe(1);
    const ids = useNotificationStore.getState().notifications.map((n) => n.id);
    expect(ids).toEqual(["fresh-1"]);
  });

  it("with before + read_only, only clears already-read older notifications", () => {
    const now = Date.now();
    useNotificationStore.setState({
      notifications: [
        {
          id: "old-read",
          terminalId: "t1",
          workspaceId: "ws-ro",
          message: "old read",
          level: "info",
          createdAt: now - 10000,
          readAt: now - 5000,
        },
        {
          id: "old-unread",
          terminalId: "t2",
          workspaceId: "ws-ro",
          message: "old unread",
          level: "info",
          createdAt: now - 9000,
          readAt: null,
        },
      ],
    });

    const result = handleAutomationRequest({
      requestId: "cn-ro",
      category: "action",
      target: "notifications",
      method: "clear",
      params: { before: now - 2000, read_only: true },
    });

    expect(result.success).toBe(true);
    expect((result.data as { cleared: number }).cleared).toBe(1);
    const ids = useNotificationStore.getState().notifications.map((n) => n.id);
    expect(ids).toEqual(["old-unread"]);
  });

  it("also accepts camelCase readOnly alias", () => {
    const now = Date.now();
    useNotificationStore.setState({
      notifications: [
        {
          id: "old-read",
          terminalId: "t1",
          workspaceId: "ws-ro",
          message: "old read",
          level: "info",
          createdAt: now - 10000,
          readAt: now - 5000,
        },
        {
          id: "old-unread",
          terminalId: "t2",
          workspaceId: "ws-ro",
          message: "old unread",
          level: "info",
          createdAt: now - 9000,
          readAt: null,
        },
      ],
    });

    const result = handleAutomationRequest({
      requestId: "cn-ro-camel",
      category: "action",
      target: "notifications",
      method: "clear",
      params: { before: now - 2000, readOnly: true },
    });

    expect(result.success).toBe(true);
    expect((result.data as { cleared: number }).cleared).toBe(1);
  });

  it("errors when neither ids nor before is provided", () => {
    const result = handleAutomationRequest({
      requestId: "cn-none",
      category: "action",
      target: "notifications",
      method: "clear",
      params: {},
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/exactly one/i);
  });

  it("errors when both ids and before are provided", () => {
    const result = handleAutomationRequest({
      requestId: "cn-both",
      category: "action",
      target: "notifications",
      method: "clear",
      params: { ids: ["notif-1"], before: 1 },
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/exactly one/i);
  });

  it("errors when ids is not an array", () => {
    const result = handleAutomationRequest({
      requestId: "cn-badids",
      category: "action",
      target: "notifications",
      method: "clear",
      params: { ids: "notif-1" },
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/array/i);
  });
});

describe("spatial pane numbers (issue #256)", () => {
  // Seed a workspace whose array order [TL, BL, TR] diverges from reading order
  // (TL=1, TR=2, BL=3). Terminals registered for all three panes.
  const WS_ID = "ws-num";
  const TL = "pane-TL";
  const BL = "pane-BL";
  const TR = "pane-TR";

  function seedDivergentWorkspace() {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: WS_ID,
          name: "Nums",
          panes: [
            {
              id: TL,
              x: 0,
              y: 0,
              w: 0.5,
              h: 0.5,
              layers: [{ id: TL, view: { type: "TerminalView" } }],
              activeLayerId: TL,
            },
            {
              id: BL,
              x: 0,
              y: 0.5,
              w: 0.5,
              h: 0.5,
              layers: [{ id: BL, view: { type: "TerminalView" } }],
              activeLayerId: BL,
            },
            {
              id: TR,
              x: 0.5,
              y: 0,
              w: 0.5,
              h: 0.5,
              layers: [{ id: TR, view: { type: "TerminalView" } }],
              activeLayerId: TR,
            },
          ],
        },
      ],
      activeWorkspaceId: WS_ID,
    });
    for (const id of [TL, BL, TR]) {
      useTerminalStore.getState().registerInstance({
        id: `terminal-${id}`,
        profile: "WSL",
        syncGroup: "Default",
        workspaceId: WS_ID,
      });
    }
  }

  beforeEach(() => {
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
    useGridStore.setState(useGridStore.getInitialState());
    useTerminalStore.setState(useTerminalStore.getInitialState());
    vi.clearAllMocks();
  });

  it("list_terminals exposes paneNumber in reading order regardless of array order", () => {
    seedDivergentWorkspace();
    const result = handleAutomationRequest({
      requestId: "n-list",
      category: "query",
      target: "terminals",
      method: "list",
      params: {},
    });
    const instances = (result.data as Record<string, unknown>).instances as Array<
      Record<string, unknown>
    >;
    const byId = Object.fromEntries(instances.map((i) => [i.id, i.paneNumber]));
    expect(byId[`terminal-${TL}`]).toBe(1);
    expect(byId[`terminal-${TR}`]).toBe(2);
    expect(byId[`terminal-${BL}`]).toBe(3);
  });

  it("workspaces.list marks hidden workspaces so automation can close them without showing them", () => {
    useWorkspaceStore.getState().addWorkspace("Hidden", "default-layout");
    const hiddenId = useWorkspaceStore.getState().workspaces[1].id;
    useUiStore.getState().setWorkspaceHidden(hiddenId, true);

    const result = handleAutomationRequest({
      requestId: "hidden-workspaces",
      category: "query",
      target: "workspaces",
      method: "list",
      params: {},
    });
    const workspaces = (result.data as Record<string, unknown>).workspaces as Array<
      Record<string, unknown>
    >;

    expect(workspaces.map((workspace) => [workspace.id, workspace.hidden])).toEqual([
      ["ws-default", false],
      [hiddenId, true],
    ]);
  });

  it("workspaces.list enriches every workspace pane and carries the PC selector summary", () => {
    seedDivergentWorkspace();
    useTerminalStore.getState().updateInstanceInfo(`terminal-${TR}`, {
      lastCommand: "cargo test",
      lastExitCode: 0,
      lastCommandAt: 42,
    });

    const result = handleAutomationRequest({
      requestId: "selector-workspaces",
      category: "query",
      target: "workspaces",
      method: "list",
      params: {},
    });
    const workspaces = (result.data as Record<string, unknown>).workspaces as Array<
      Record<string, unknown>
    >;
    const panes = workspaces[0].panes as Array<Record<string, unknown>>;
    const byId = Object.fromEntries(panes.map((pane) => [pane.id, pane.paneNumber]));
    const summary = workspaces[0].selectorSummary as Record<string, unknown>;
    const lastCommand = summary.lastCommand as Record<string, unknown>;
    const status = lastCommand.status as Record<string, unknown>;

    expect(byId[TL]).toBe(1);
    expect(byId[TR]).toBe(2);
    expect(byId[BL]).toBe(3);
    expect(summary.terminalCount).toBe(3);
    expect(lastCommand.command).toBe("cargo test");
    expect(status).toMatchObject({ icon: "·", observation: "unknown", outputActive: false });
  });

  it("projects never-mounted workspace terminals with the same selector placeholders as PC", () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-live",
          name: "Live",
          panes: [
            {
              id: "live",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "live", view: { type: "EmptyView" } }],
              activeLayerId: "live",
            },
          ],
        },
        {
          id: "ws-cold",
          name: "Cold",
          panes: [
            {
              id: "cold",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [
                {
                  id: "cold",
                  view: {
                    type: "TerminalView",
                    profile: "WSL",
                    lastCwd: "/home/codex/projects/laymux",
                  },
                },
              ],
              activeLayerId: "cold",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-live",
    });

    const workspaceResult = handleAutomationRequest({
      requestId: "cold-workspace",
      category: "query",
      target: "workspaces",
      method: "list",
      params: {},
    });
    const workspaces = (workspaceResult.data as Record<string, unknown>).workspaces as Array<
      Record<string, unknown>
    >;
    expect(
      workspaces.find((workspace) => workspace.id === "ws-cold")?.selectorSummary,
    ).toMatchObject({ terminalCount: 1, cwd: "/home/codex/projects/laymux" });

    const terminalResult = handleAutomationRequest({
      requestId: "cold-terminal",
      category: "query",
      target: "terminals",
      method: "list",
      params: {},
    });
    const instances = (terminalResult.data as Record<string, unknown>).instances as Array<
      Record<string, unknown>
    >;
    expect(instances.find((instance) => instance.id === "terminal-cold")).toMatchObject({
      profile: "WSL",
      workspaceId: "ws-cold",
      selectorStatus: { icon: "·", observation: "unknown" },
      selectorDisplay: {
        environment: "WSL",
        activity: { label: "unknown", color: "var(--text-secondary)" },
        cwd: "~/projects/laymux",
      },
    });
  });

  it("terminals.list carries the status computed with live PC agent settings", () => {
    seedDivergentWorkspace();
    useTerminalStore.getState().updateInstanceInfo(`terminal-${TL}`, {
      title: "⠂ Editing navigation.rs",
      activity: { type: "interactiveApp", name: "Codex" },
      activityMessage: "Implementing",
      lastCommand: "codex",
      lastCommandAt: 10,
      lastUserInput: "워크스페이스 표시를 두 줄로 바꿔줘",
      lastUserInputAt: 20,
      cwd: "/home/codex/laymux",
    });
    useSettingsStore.getState().setCodex({
      statusMessageMode: "bullet-title",
      statusMessageDelimiter: " / ",
    });

    const result = handleAutomationRequest({
      requestId: "selector-status",
      category: "query",
      target: "terminals",
      method: "list",
      params: {},
    });
    const instances = (result.data as Record<string, unknown>).instances as Array<
      Record<string, unknown>
    >;
    const terminal = instances.find((instance) => instance.id === `terminal-${TL}`)!;

    expect(terminal.selectorStatus).toMatchObject({
      icon: "·",
      observation: "unknown",
      color: "var(--text-secondary)",
      text: "Implementing / Editing navigation.rs",
    });
    expect(terminal.selectorDisplay).toMatchObject({
      environment: "WSL",
      activity: { label: "Codex", color: "var(--codex)" },
      cwd: "~/laymux",
      lastInput: "워크스페이스 표시를 두 줄로 바꿔줘",
      lastInputAt: 20,
    });
  });

  it("identify exposes pane.number and neighbor paneNumber", () => {
    seedDivergentWorkspace();
    const result = handleAutomationRequest({
      requestId: "n-id",
      category: "query",
      target: "terminals",
      method: "identify",
      params: { id: `terminal-${TL}` },
    });
    const data = result.data as Record<string, unknown>;
    const pane = data.pane as Record<string, unknown>;
    expect(pane.number).toBe(1);
    const neighbors = data.neighbors as Record<string, Record<string, unknown> | null>;
    // TL's right neighbor is TR (paneNumber 2); below neighbor is BL (paneNumber 3).
    expect(neighbors.right?.paneNumber).toBe(2);
    expect(neighbors.below?.paneNumber).toBe(3);
  });

  it("get_active_workspace exposes paneNumber and focusedPaneNumber", () => {
    seedDivergentWorkspace();
    useGridStore.setState({ focusedPaneIndex: 1 }); // array index 1 = BL = number 3
    const result = handleAutomationRequest({
      requestId: "n-gaw",
      category: "query",
      target: "workspaces",
      method: "getActive",
      params: {},
    });
    const ws = (result.data as Record<string, unknown>).workspace as Record<string, unknown>;
    expect(ws.focusedPaneNumber).toBe(3);
    const panes = ws.panes as Array<Record<string, unknown>>;
    const byId = Object.fromEntries(panes.map((p) => [p.id, p.paneNumber]));
    expect(byId[TL]).toBe(1);
    expect(byId[TR]).toBe(2);
    expect(byId[BL]).toBe(3);
  });

  it("grid.getState exposes focusedPaneNumber and a number<->terminal summary", () => {
    seedDivergentWorkspace();
    useGridStore.setState({ focusedPaneIndex: 2 }); // array index 2 = TR = number 2
    const result = handleAutomationRequest({
      requestId: "n-grid",
      category: "query",
      target: "grid",
      method: "getState",
      params: {},
    });
    const data = result.data as Record<string, unknown>;
    expect(data.focusedPaneNumber).toBe(2);
    const panes = data.panes as Array<Record<string, unknown>>;
    // Sorted by paneNumber ascending.
    expect(panes.map((p) => p.paneNumber)).toEqual([1, 2, 3]);
    expect(panes[0]).toMatchObject({ paneNumber: 1, paneId: TL, terminalId: `terminal-${TL}` });
    expect(panes[1]).toMatchObject({ paneNumber: 2, paneId: TR });
  });

  it("resolveByNumber maps a number to a terminal id in the active workspace", () => {
    seedDivergentWorkspace();
    const result = handleAutomationRequest({
      requestId: "n-res",
      category: "query",
      target: "terminals",
      method: "resolveByNumber",
      params: { number: 2 },
    });
    expect(result.success).toBe(true);
    const data = result.data as Record<string, unknown>;
    expect(data.terminalId).toBe(`terminal-${TR}`);
    expect(data.paneId).toBe(TR);
  });

  it("resolveByNumber errors for an out-of-range number", () => {
    seedDivergentWorkspace();
    const result = handleAutomationRequest({
      requestId: "n-res-bad",
      category: "query",
      target: "terminals",
      method: "resolveByNumber",
      params: { number: 9 },
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/No pane numbered 9/);
  });

  it("resolveByNumber errors when the pane is not a terminal", () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: WS_ID,
          name: "Nums",
          panes: [
            {
              id: "pane-empty",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "pane-empty", view: { type: "EmptyView" } }],
              activeLayerId: "pane-empty",
            },
          ],
        },
      ],
      activeWorkspaceId: WS_ID,
    });
    const result = handleAutomationRequest({
      requestId: "n-res-empty",
      category: "query",
      target: "terminals",
      method: "resolveByNumber",
      params: { number: 1 },
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/not a terminal/);
  });
});

describe("navigation step actions (issue #474)", () => {
  // ws-a [a1(1), a2(2)], ws-b [b1(1)] — global spatial order: a1, a2, b1
  function seedTwoWorkspaces() {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-a",
          name: "Alpha",
          panes: [
            {
              id: "a1",
              x: 0,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "a1", view: { type: "TerminalView" } }],
              activeLayerId: "a1",
            },
            {
              id: "a2",
              x: 0.5,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "a2", view: { type: "TerminalView" } }],
              activeLayerId: "a2",
            },
          ],
        },
        {
          id: "ws-b",
          name: "Beta",
          panes: [
            {
              id: "b1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "b1", view: { type: "TerminalView" } }],
              activeLayerId: "b1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-a",
      workspaceDisplayOrder: [],
    });
    for (const paneId of ["a1", "a2", "b1"]) {
      useTerminalStore.getState().registerInstance({
        id: `terminal-${paneId}`,
        profile: "WSL",
        syncGroup: "Default",
        workspaceId: paneId.startsWith("a") ? "ws-a" : "ws-b",
      });
      useTerminalStore.getState().updateInstanceInfo(`terminal-${paneId}`, { sessionReady: true });
    }
  }

  beforeEach(() => {
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
    useGridStore.setState(useGridStore.getInitialState());
    useDockStore.setState(useDockStore.getInitialState());
    useTerminalStore.setState(useTerminalStore.getInitialState());
    useNotificationStore.setState(useNotificationStore.getInitialState());
    useUiStore.setState(useUiStore.getInitialState());
    useSettingsStore.setState(useSettingsStore.getInitialState());
    vi.clearAllMocks();
  });

  it("spatialStep crosses the workspace boundary and reports the landing target", async () => {
    seedTwoWorkspaces();
    useGridStore.getState().setFocusedPane(1); // a2 — last entry of ws-a

    const result = await handleAsyncAutomationRequest({
      requestId: "nav-1",
      category: "action",
      target: "navigation",
      method: "spatialStep",
      params: { direction: "next" },
    });

    expect(result.success).toBe(true);
    const data = result.data as Record<string, unknown>;
    expect(data.moved).toBe(true);
    expect(data.target).toMatchObject({
      workspaceId: "ws-b",
      workspaceName: "Beta",
      terminalId: "terminal-b1",
      paneIndex: 0,
      paneNumber: 1,
      switchedWorkspace: true,
    });
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("ws-b");
    expect(useGridStore.getState().focusedPaneIndex).toBe(0);
    // Mirrors terminals.setFocus: the landing terminal takes terminal-store focus.
    const landed = useTerminalStore.getState().instances.find((i) => i.id === "terminal-b1");
    expect(landed?.isFocused).toBe(true);
  });

  it("spatialStep applies the Remote client's excluded pane ids through the bridge", async () => {
    seedTwoWorkspaces();
    useGridStore.getState().setFocusedPane(0); // a1; a2 is normally next

    const result = await handleAsyncAutomationRequest({
      requestId: "nav-exclusions",
      category: "action",
      target: "navigation",
      method: "spatialStep",
      params: { direction: "next", excludedPaneIds: ["a2"] },
    });

    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      moved: true,
      target: { workspaceId: "ws-b", terminalId: "terminal-b1" },
    });
  });

  it("spatialStep rejects a malformed excluded pane list", async () => {
    seedTwoWorkspaces();

    const result = await handleAsyncAutomationRequest({
      requestId: "nav-bad-exclusions",
      category: "action",
      target: "navigation",
      method: "spatialStep",
      params: { direction: "next", excludedPaneIds: "a2" },
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("excludedPaneIds");
  });

  it("spatialStep applies the Remote client's excluded workspace ids through the bridge", async () => {
    seedTwoWorkspaces();
    useGridStore.getState().setFocusedPane(0); // a1; a2 is normally next

    // ws-b excluded wholesale — stepping next from a1 stays inside ws-a and
    // lands on a2 rather than crossing into ws-b.
    const result = await handleAsyncAutomationRequest({
      requestId: "nav-ws-exclusions",
      category: "action",
      target: "navigation",
      method: "spatialStep",
      params: { direction: "next", excludedWorkspaceIds: ["ws-b"] },
    });

    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      moved: true,
      target: { workspaceId: "ws-a", terminalId: "terminal-a2" },
    });
  });

  it("spatialStep rejects a malformed excluded workspace list", async () => {
    seedTwoWorkspaces();

    const result = await handleAsyncAutomationRequest({
      requestId: "nav-bad-ws-exclusions",
      category: "action",
      target: "navigation",
      method: "spatialStep",
      params: { direction: "next", excludedWorkspaceIds: [42] },
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("excludedWorkspaceIds");
  });

  it("spatialStep no-op returns moved:false without waiting for a terminal", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-solo",
          name: "Solo",
          panes: [
            {
              id: "s1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "s1", view: { type: "TerminalView" } }],
              activeLayerId: "s1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-solo",
      workspaceDisplayOrder: [],
    });
    useGridStore.getState().setFocusedPane(0);

    const result = await handleAsyncAutomationRequest({
      requestId: "nav-2",
      category: "action",
      target: "navigation",
      method: "spatialStep",
      params: { direction: "next" },
    });

    expect(result.success).toBe(true);
    expect(result.data).toEqual({ moved: false, reason: "no_other_target" });
  });

  // ADR-0269: Remote Alt+Arrow.
  it("directionStep moves within the active workspace and focuses the landing terminal", async () => {
    seedTwoWorkspaces();
    useGridStore.getState().setFocusedPane(0); // a1 (left)

    const result = await handleAsyncAutomationRequest({
      requestId: "nav-dir-1",
      category: "action",
      target: "navigation",
      method: "directionStep",
      params: { direction: "right" },
    });

    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      moved: true,
      target: { workspaceId: "ws-a", terminalId: "terminal-a2", switchedWorkspace: false },
    });
    const landed = useTerminalStore.getState().instances.find((i) => i.id === "terminal-a2");
    expect(landed?.isFocused).toBe(true);
  });

  it("directionStep rejects a non-grid direction", () => {
    seedTwoWorkspaces();
    const result = handleAutomationRequest({
      requestId: "nav-dir-2",
      category: "action",
      target: "navigation",
      method: "directionStep",
      params: { direction: "next" },
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Invalid direction/);
  });

  it("spatialStep rejects an invalid direction", () => {
    seedTwoWorkspaces();
    const result = handleAutomationRequest({
      requestId: "nav-3",
      category: "action",
      target: "navigation",
      method: "spatialStep",
      params: { direction: "sideways" },
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Invalid direction/);
  });

  it("notificationStep navigates to the unread notification pane and consumes it", () => {
    seedTwoWorkspaces();
    const n = useNotificationStore.getState().addNotification({
      terminalId: "terminal-b1",
      workspaceId: "ws-b",
      message: "done",
    });

    const result = handleAutomationRequest({
      requestId: "nav-4",
      category: "action",
      target: "navigation",
      method: "notificationStep",
      params: { direction: "recent" },
    });

    expect(result.success).toBe(true);
    const data = result.data as Record<string, unknown>;
    expect(data.moved).toBe(true);
    expect(data.target).toMatchObject({ workspaceId: "ws-b", terminalId: "terminal-b1" });
    expect(data.consumedNotificationIds).toEqual([n.id]);
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("ws-b");
    const stored = useNotificationStore.getState().notifications.find((x) => x.id === n.id);
    expect(stored?.readAt).not.toBeNull();
  });

  it("notificationStep waits for the landing terminal and takes terminal focus", async () => {
    seedTwoWorkspaces();
    useNotificationStore.getState().addNotification({
      terminalId: "terminal-b1",
      workspaceId: "ws-b",
      message: "done",
    });

    const result = await handleAsyncAutomationRequest({
      requestId: "nav-4a",
      category: "action",
      target: "navigation",
      method: "notificationStep",
      params: { direction: "recent" },
    });

    expect(result.success).toBe(true);
    expect((result.data as Record<string, unknown>).moved).toBe(true);
    const landed = useTerminalStore.getState().instances.find((i) => i.id === "terminal-b1");
    expect(landed?.isFocused).toBe(true);
  });

  it("notificationStep reports no_unread_notifications when nothing is unread", () => {
    seedTwoWorkspaces();
    const result = handleAutomationRequest({
      requestId: "nav-5",
      category: "action",
      target: "navigation",
      method: "notificationStep",
      params: { direction: "oldest" },
    });
    expect(result.success).toBe(true);
    expect(result.data).toEqual({ moved: false, reason: "no_unread_notifications" });
  });

  it("notificationStep rejects an invalid direction", () => {
    const result = handleAutomationRequest({
      requestId: "nav-6",
      category: "action",
      target: "navigation",
      method: "notificationStep",
      params: { direction: "next" },
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Invalid direction/);
  });
});

// grid.getState is the only HTTP-reachable answer to "which terminal owns the
// keyboard right now" — devinput refuses to inject without it (scripts/devinput).
// Focus lives on two stores, so the resolution has to be tested on both axes.
describe("grid.getState focus resolution", () => {
  function gridState() {
    const result = handleAutomationRequest({
      requestId: "grid-focus",
      category: "query",
      target: "grid",
      method: "getState",
      params: {},
    });
    expect(result.success).toBe(true);
    return result.data as {
      focusedPaneIndex: number | null;
      focusedDock: string | null;
      focusedDockPaneId: string | null;
      focusedTerminalId: string | null;
    };
  }

  function seedBottomDockTerminal(paneId = "dp-test") {
    useDockStore.setState((state) => ({
      docks: state.docks.map((d) =>
        d.position === "bottom"
          ? {
              ...d,
              visible: true,
              activeView: "TerminalView" as const,
              panes: [
                { id: paneId, view: { type: "TerminalView" as const }, x: 0, y: 0, w: 1, h: 1 },
              ],
            }
          : d,
      ),
    }));
    return paneId;
  }

  beforeEach(() => {
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
    useGridStore.setState(useGridStore.getInitialState());
    useDockStore.setState(useDockStore.getInitialState());
    useTerminalStore.setState(useTerminalStore.getInitialState());
  });

  function seedGridTerminals() {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-focus",
          name: "Focus",
          panes: [
            {
              id: "g1",
              x: 0,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "g1", view: { type: "TerminalView" } }],
              activeLayerId: "g1",
            },
            {
              id: "g2",
              x: 0.5,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "g2", view: { type: "TerminalView" } }],
              activeLayerId: "g2",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-focus",
      workspaceDisplayOrder: [],
    });
  }

  it("resolves the focused grid pane to its terminal id", () => {
    seedGridTerminals();
    useGridStore.getState().setFocusedPane(1);

    const data = gridState();
    expect(data.focusedDock).toBeNull();
    expect(data.focusedTerminalId).toBe("terminal-g2");
  });

  it("resolves a focused dock pane to its terminal id, not the stale grid pane", () => {
    const dockPaneId = seedBottomDockTerminal();
    useDockStore.getState().setFocusedDock("bottom", dockPaneId);
    useGridStore.getState().setFocusedPane(null);

    const data = gridState();
    expect(data.focusedDock).toBe("bottom");
    expect(data.focusedDockPaneId).toBe(dockPaneId);
    expect(data.focusedTerminalId).toBe(`terminal-${dockPaneId}`);
  });

  it("prefers the dock pane even if focusedPaneIndex was left behind", () => {
    // Defence in depth: every dock-entry path nulls focusedPaneIndex today, but a
    // caller reading focusedPaneIndex alone would type into the wrong pane if one
    // ever forgot. The dock axis wins here regardless.
    seedGridTerminals();
    const dockPaneId = seedBottomDockTerminal("dp-stale");
    useGridStore.getState().setFocusedPane(0);
    useDockStore.setState({ focusedDock: "bottom", focusedDockPaneId: dockPaneId });

    expect(gridState().focusedTerminalId).toBe(`terminal-${dockPaneId}`);
  });

  it("reports no focused terminal when the focused dock pane is not a terminal", () => {
    useDockStore.getState().setFocusedDock("right"); // MemoView by default
    useGridStore.getState().setFocusedPane(null);

    const data = gridState();
    expect(data.focusedDock).toBe("right");
    expect(data.focusedTerminalId).toBeNull();
  });

  it("reports no focused terminal when nothing holds focus", () => {
    useGridStore.getState().setFocusedPane(null);
    expect(gridState().focusedTerminalId).toBeNull();
  });
});

describe("workspaces.clear over the async bridge (issue #726, ADR-0137)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(writeToTerminal).mockResolvedValue(undefined);
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
    useTerminalStore.setState(useTerminalStore.getInitialState());
    useSettingsStore.setState(useSettingsStore.getInitialState());
  });

  function seedWorkspace() {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-clear",
          name: "Clear",
          panes: [
            {
              id: "idle",
              x: 0,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "idle", view: { type: "TerminalView" } }],
              activeLayerId: "idle",
            },
            {
              id: "busy",
              x: 0.5,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "busy", view: { type: "TerminalView" } }],
              activeLayerId: "busy",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-clear",
      workspaceDisplayOrder: [],
    });
    for (const paneId of ["idle", "busy"]) {
      useTerminalStore.getState().registerInstance({
        id: `terminal-${paneId}`,
        profile: "WSL",
        syncGroup: "ws-clear",
        workspaceId: "ws-clear",
      });
      useTerminalStore.getState().updateInstanceInfo(`terminal-${paneId}`, {
        sessionReady: true,
      });
    }
    useTerminalStore.getState().updateInstanceInfo("terminal-busy", {
      activity: { type: "running" },
    });
  }

  function clearRequest(id: string): AutomationRequest {
    return {
      requestId: "clear-1",
      category: "action",
      target: "workspaces",
      method: "clear",
      params: { id },
    };
  }

  // Ctrl+L is safe to send to a busy pane too, so there is nothing to skip.
  it("broadcasts Ctrl+L to every terminal pane, busy or idle", async () => {
    seedWorkspace();

    const result = await handleAsyncAutomationRequest(clearRequest("ws-clear"));

    expect(result.success).toBe(true);
    expect(result.data).toEqual({
      workspaceId: "ws-clear",
      cleared: ["terminal-idle", "terminal-busy"],
      skipped: [],
      failed: [],
    });
    expect(vi.mocked(writeToTerminal)).toHaveBeenCalledWith("terminal-idle", "\x0c");
    expect(vi.mocked(writeToTerminal)).toHaveBeenCalledWith("terminal-busy", "\x0c");
  });

  it("reports a write the remote lease refused", async () => {
    seedWorkspace();
    vi.mocked(writeToTerminal).mockRejectedValue(
      new Error("terminal is controlled by a remote client"),
    );

    const result = await handleAsyncAutomationRequest(clearRequest("ws-clear"));

    expect(result.data).toMatchObject({
      cleared: [],
      failed: [
        { terminalId: "terminal-idle", error: "terminal is controlled by a remote client" },
        { terminalId: "terminal-busy", error: "terminal is controlled by a remote client" },
      ],
    });
  });

  it("rejects an unknown workspace instead of clearing the active one", async () => {
    seedWorkspace();

    const result = await handleAsyncAutomationRequest(clearRequest("ws-missing"));

    expect(result.success).toBe(false);
    expect(vi.mocked(writeToTerminal)).not.toHaveBeenCalled();
  });
});

describe("panes.clear over the async bridge (ADR-0158)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(writeTerminalInput).mockResolvedValue(undefined);
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
    useTerminalStore.setState(useTerminalStore.getInitialState());
    useDockStore.setState(useDockStore.getInitialState());
    useSettingsStore.setState(useSettingsStore.getInitialState());
  });

  function seedPanes() {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-clear",
          name: "Clear",
          panes: [
            {
              id: "idle",
              x: 0,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "idle", view: { type: "TerminalView" } }],
              activeLayerId: "idle",
            },
            {
              id: "memo",
              x: 0.5,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "memo", view: { type: "MemoView" } }],
              activeLayerId: "memo",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-clear",
      workspaceDisplayOrder: [],
    });
    const bottom = useDockStore.getState().getDock("bottom")!;
    useDockStore.setState({
      docks: [
        ...useDockStore.getState().docks.filter((dock) => dock.position !== "bottom"),
        {
          ...bottom,
          panes: [{ id: "dock-clear", x: 0, y: 0, w: 1, h: 1, view: { type: "TerminalView" } }],
        },
      ],
    });
    for (const paneId of ["idle", "dock-clear"]) {
      useTerminalStore.getState().registerInstance({
        id: `terminal-${paneId}`,
        profile: "WSL",
        syncGroup: "ws-clear",
        workspaceId: "ws-clear",
      });
      useTerminalStore.getState().updateInstanceInfo(`terminal-${paneId}`, {
        sessionReady: true,
        activity: { type: "shell" },
      });
      observeTerminalTask(`terminal-${paneId}`, { state: "idle" });
    }
  }

  function paneClearRequest(paneId: string): AutomationRequest {
    return {
      requestId: "pane-clear-1",
      category: "action",
      target: "panes",
      method: "clear",
      params: { paneId },
    };
  }

  it("actually clears only the named grid pane and returns effective settings", async () => {
    seedPanes();

    const result = await handleAsyncAutomationRequest(paneClearRequest("idle"));

    expect(result.data).toMatchObject({
      paneId: "idle",
      cleared: ["terminal-idle"],
      waitCapped: false,
      interruptRounds: 2,
      settleMs: 400,
    });
    expect(vi.mocked(writeTerminalInput)).toHaveBeenCalledExactlyOnceWith(
      "terminal-idle",
      "clear",
      true,
    );
  });

  // ADR-0271: a Remote-requested clear writes as the lease holder.
  it("writes as the Remote lease holder named by remoteLeaseId", async () => {
    seedPanes();

    const result = await handleAsyncAutomationRequest({
      ...paneClearRequest("idle"),
      params: { paneId: "idle", remoteLeaseId: "lease-1" },
    });

    expect(result.data).toMatchObject({ paneId: "idle", cleared: ["terminal-idle"] });
    expect(vi.mocked(writeTerminalInputForRemote)).toHaveBeenCalledExactlyOnceWith(
      "terminal-idle",
      "clear",
      true,
      "lease-1",
    );
    expect(vi.mocked(writeTerminalInput)).not.toHaveBeenCalled();
  });

  it("reaches a dock pane by pane id", async () => {
    seedPanes();

    const result = await handleAsyncAutomationRequest(paneClearRequest("dock-clear"));

    expect(result.data).toMatchObject({
      paneId: "dock-clear",
      cleared: ["terminal-dock-clear"],
    });
  });

  it("rejects non-terminal and unknown pane ids", async () => {
    seedPanes();

    for (const paneId of ["memo", "missing"]) {
      const result = await handleAsyncAutomationRequest(paneClearRequest(paneId));
      expect(result.success).toBe(false);
      expect(result.error).toContain("Pane clear error");
    }
    expect(vi.mocked(writeTerminalInput)).not.toHaveBeenCalled();
  });
});

describe("bridge over stacked slots (ADR-0297)", () => {
  function request(target: string, method: string, params: Record<string, unknown> = {}) {
    return handleAutomationRequest({
      requestId: `stack-${target}-${method}`,
      category: method === "getActive" || method === "list" ? "query" : "action",
      target,
      method,
      params,
    });
  }

  beforeEach(() => {
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
    useGridStore.setState(useGridStore.getInitialState());
    useDockStore.setState(useDockStore.getInitialState());
    useTerminalStore.setState(useTerminalStore.getInitialState());
    useWorkspaceStore.setState({
      activeWorkspaceId: "ws-s",
      workspaces: [
        {
          id: "ws-s",
          name: "Stacked",
          panes: [
            {
              id: "left",
              x: 0,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "left", view: { type: "TerminalView" } }],
              activeLayerId: "left",
            },
            {
              id: "right",
              x: 0.5,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [
                { id: "right", view: { type: "TerminalView" } },
                { id: "under", view: { type: "TerminalView" } },
              ],
              activeLayerId: "right",
            },
          ],
        },
      ],
    });
    useGridStore.getState().setFocusedPane(0);
  });

  it("lists one pane entry per layer with slot index and stack fields", () => {
    const result = request("workspaces", "getActive");
    expect(result.success).toBe(true);
    const panes = (result.data as { workspace: { panes: Record<string, unknown>[] } }).workspace
      .panes;
    expect(
      panes.map((p) => [p.id, p.paneIndex, p.paneNumber, p.layerIndex, p.activeLayer]),
    ).toEqual([
      ["left", 0, 1, 0, true],
      ["right", 1, 2, 0, true],
      ["under", 1, 3, 1, false],
    ]);
    expect(panes[2]).toMatchObject({
      terminalId: "terminal-under",
      slotId: "right",
      layerCount: 2,
      x: 0.5,
      view: { type: "TerminalView" },
    });
  });

  it("focusing a terminal on an inactive layer activates that layer", () => {
    const result = request("terminals", "setFocus", { id: "terminal-under" });
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({ paneIndex: 1 });
    const slot = useWorkspaceStore.getState().workspaces[0].panes[1];
    expect(slot.activeLayerId).toBe("under");
    expect(useGridStore.getState().focusedPaneIndex).toBe(1);
  });

  it("resolves a pane number to a stacked layer", () => {
    const result = request("terminals", "resolveByNumber", { number: 3 });
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      terminalId: "terminal-under",
      paneId: "under",
      paneIndex: 1,
    });
  });
});

describe("panes.stack / activateLayer / remove(layerId) bridge (ADR-0297)", () => {
  function act(method: string, params: Record<string, unknown>) {
    return handleAutomationRequest({
      requestId: `stack-${method}`,
      category: "action",
      target: "panes",
      method,
      params,
    });
  }

  beforeEach(() => {
    useSettingsStore.setState(useSettingsStore.getInitialState());
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
    useGridStore.setState(useGridStore.getInitialState());
    useDockStore.setState(useDockStore.getInitialState());
    useTerminalStore.setState(useTerminalStore.getInitialState());
    useTerminalRestartStore.setState({ requests: {} });
    useGridStore.getState().setFocusedPane(1);
  });

  it("지정한 슬롯의 모든 터미널 레이어를 확인하고 구성이 바뀌면 변경하지 않는다", () => {
    const store = useWorkspaceStore.getState();
    store.setPaneView(0, { type: "TerminalView" });
    const hiddenLayerId = store.stackPane(0, { type: "TerminalView" }, { activate: false })!;
    const { id: workspaceId, panes } = store.getActiveWorkspace()!;
    const slot = panes[0];
    const params = { workspaceId, paneId: slot.id };
    const request = {
      requestId: "creation-scope",
      category: "query",
      target: "panes",
      method: "resolveCreationTarget",
      params,
      emittedAtMs: 0,
      deadlineMs: 0,
    };
    const located = handleAutomationRequest(request);
    expect(located.data).toEqual({
      workspaceId,
      slotId: slot.id,
      layerIds: [slot.layers[0].id, hiddenLayerId].sort(),
      origin: [String(slot.x), String(slot.y)],
      terminalIds: [`terminal-${slot.layers[0].id}`, `terminal-${hiddenLayerId}`].sort(),
    });
    store.stackPane(0, { type: "TerminalView" }, { activate: false });
    const before = store.getActiveWorkspace()!.panes;
    const scopedRequest = {
      ...request,
      category: "action",
      method: "split",
      params: { ...params, direction: "vertical" },
      paneCreationTarget: located.data as NonNullable<AutomationRequest["paneCreationTarget"]>,
    };
    expect(handleAutomationRequest(scopedRequest).data).toEqual({ retryPaneCreationTarget: true });
    expect(store.getActiveWorkspace()!.panes).toBe(before);
  });

  it.each(["move", "extract"])(
    "보호 중 원본 슬롯과 ID를 공유하던 레이어를 %s 하면 새 위치에 생성하지 않는다",
    (change) => {
      const store = useWorkspaceStore.getState();
      store.splitPane(0, "vertical");
      store.stackPane(0, { type: "TerminalView" }, { activate: false });
      const { id: workspaceId, panes } = store.getActiveWorkspace()!;
      const slotId = panes[0].id;
      const request = {
        requestId: "creation-target-reused",
        category: "query",
        target: "panes",
        method: "resolveCreationTarget",
        params: { paneId: slotId, workspaceId },
        emittedAtMs: 0,
        deadlineMs: 0,
      };
      const origin = handleAutomationRequest(request);
      expect(origin.success).toBe(true);
      if (change === "move") expect(store.moveLayer(slotId, panes[1].id)).toBe(true);
      else expect(store.extractLayer(slotId, "horizontal")).toBe(slotId);
      const before = store.getActiveWorkspace()!.panes;
      const againstOrigin = {
        ...request,
        paneCreationTarget: origin.data as NonNullable<AutomationRequest["paneCreationTarget"]>,
      };
      expect(handleAutomationRequest(againstOrigin).error).toBe(
        "Pane creation source slot changed",
      );
      expect(
        handleAutomationRequest({ ...againstOrigin, category: "action", method: "stack" }).error,
      ).toBe("Pane creation source slot changed");
      expect(store.getActiveWorkspace()!.panes).toBe(before);
    },
  );

  it("closeById removes only the named stacked layer and clears its side state", () => {
    const added = act("stack", { paneIndex: 0, profile: "WSL", cwd: "/repo" });
    const layerId = (added.data as { newPane: { id: string } }).newPane.id;
    const before = useWorkspaceStore.getState().getActiveWorkspace()!;
    const result = act("closeById", { paneId: layerId });
    expect(result.success).toBe(true);
    expect(useWorkspaceStore.getState().getActiveWorkspace()!.panes).toHaveLength(
      before.panes.length,
    );
    expect(useWorkspaceStore.getState().getActiveWorkspace()!.panes[0].layers).toHaveLength(1);
    expect(useTerminalRestartStore.getState().requests[layerId]).toBeUndefined();
    expect(act("closeById", { paneId: layerId }).success).toBe(false);
  });

  it("Remote stack은 상속을 꺼도 기본 프로필 터미널을 만들고 선택 레이어 CWD를 유지한다", () => {
    useSettingsStore.getState().setTerminal({ inheritProfileOnSplit: false });
    const store = useWorkspaceStore.getState();
    const sourceId = store.getActiveWorkspace()!.panes[0].layers[0].id;
    store.setPaneView(0, { type: "TerminalView", profile: "WSL", lastCwd: "/selected" });
    store.stackPane(0, { type: "TerminalView", profile: "PowerShell", lastCwd: "C:\\other" });
    const result = act("stackById", { paneId: sourceId });
    expect(result.success).toBe(true);
    const layerId = (result.data as { layerId: string }).layerId;
    expect(store.getActiveWorkspace()!.panes[0].layers.find((l) => l.id === layerId)!.view).toEqual(
      { type: "TerminalView" },
    );
    expect(useTerminalRestartStore.getState().requests[layerId]?.cwd).toBe("/selected");
  });

  it("Remote에서 프로필이 없는 비활성 원본을 선택해도 활성 레이어의 프로필을 상속하지 않는다", () => {
    const store = useWorkspaceStore.getState();
    const sourceId = store.getActiveWorkspace()!.panes[0].layers[0].id;
    store.setPaneView(0, { type: "TerminalView", lastCwd: "/selected" });
    store.stackPane(0, { type: "TerminalView", profile: "WSL", lastCwd: "/other" });
    const result = act("stackById", { paneId: sourceId });
    expect(result.success).toBe(true);
    const layerId = (result.data as { layerId: string }).layerId;
    expect(store.getActiveWorkspace()!.panes[0].layers.find((l) => l.id === layerId)!.view).toEqual(
      { type: "TerminalView" },
    );
    expect(useTerminalRestartStore.getState().requests[layerId]?.cwd).toBe("/selected");
  });

  it.each(["split", "stack"])(
    "Automation %s는 프로필 생략 시 상속하고 명시값을 우선한다",
    (method) => {
      const store = useWorkspaceStore.getState();
      store.setPaneView(0, { type: "TerminalView", profile: "WSL", lastCwd: "/source" });
      const inherited = act(method, { paneIndex: 0, direction: "vertical" });
      const inheritedId = (inherited.data as { newPane: { id: string } }).newPane.id;
      const find = (id: string) =>
        store
          .getActiveWorkspace()!
          .panes.flatMap((slot) => slot.layers)
          .find((l) => l.id === id)!;
      expect(find(inheritedId).view.profile).toBe("WSL");
      const explicit = act(method, {
        paneIndex: 0,
        direction: "horizontal",
        profile: "PowerShell",
        cwd: "C:\\explicit",
      });
      const explicitId = (explicit.data as { newPane: { id: string } }).newPane.id;
      expect(find(explicitId).view.profile).toBe("PowerShell");
      expect(useTerminalRestartStore.getState().requests[explicitId]?.cwd).toBe("C:\\explicit");
    },
  );

  it("stackById creates an enterable terminal with the selected layer's profile and CWD", () => {
    const store = useWorkspaceStore.getState();
    const selectedId = store.getActiveWorkspace()!.panes[0].layers[0].id;
    store.setPaneView(0, { type: "TerminalView", profile: "WSL", lastCwd: "/saved" });
    useTerminalStore.getState().registerInstance({
      id: `terminal-${selectedId}`,
      profile: "WSL",
      label: "WSL",
      syncGroup: "none",
    });
    useTerminalStore.getState().updateInstanceInfo(`terminal-${selectedId}`, { cwd: "/live" });
    // Remote may still show an inactive layer: inherit that terminal, not the
    // host's currently visible layer or its different profile/CWD.
    store.stackPane(0, { type: "TerminalView", profile: "PowerShell", lastCwd: "C:\\other" });
    store.swapPanes(0, 1);
    const result = act("stackById", { paneId: selectedId });
    expect(result.success).toBe(true);
    const layerId = (result.data as { layerId: string }).layerId;
    const panes = useWorkspaceStore.getState().getActiveWorkspace()!.panes;
    const slotIndex = panes.findIndex((pane) => pane.layers.some((l) => l.id === selectedId));
    const slot = panes[slotIndex];
    const layer = slot.layers.find((item) => item.id === layerId)!;
    expect(slot.layers).toHaveLength(3);
    expect(layer.view).toEqual({ type: "TerminalView", profile: "WSL" });
    expect(useTerminalRestartStore.getState().requests[layerId]?.cwd).toBe("/live");
    expect(result.data).toMatchObject({ terminalId: `terminal-${layerId}` });
    expect(slot.activeLayerId).toBe(layerId);
    expect(useGridStore.getState().focusedPaneIndex).toBe(slotIndex);
  });

  it("stackById uses the saved CWD before a session starts and rejects non-terminal layers", () => {
    const store = useWorkspaceStore.getState();
    const paneId = store.getActiveWorkspace()!.panes[0].layers[0].id;
    const before = store.getActiveWorkspace()!.panes[0].layers.length;
    expect(act("stackById", { paneId }).success).toBe(false);
    expect(store.getActiveWorkspace()!.panes[0].layers).toHaveLength(before);
    store.setPaneView(0, { type: "TerminalView", lastCwd: "/saved" });
    const result = act("stackById", { paneId });
    expect(result.success).toBe(true);
    const layerId = (result.data as { layerId: string }).layerId;
    expect(store.getActiveWorkspace()!.panes[0].layers.find((l) => l.id === layerId)?.view).toEqual(
      {
        type: "TerminalView",
      },
    );
    expect(useTerminalRestartStore.getState().requests[layerId]?.cwd).toBe("/saved");
  });

  it("stackById rejects a pane outside the active workspace", () => {
    const store = useWorkspaceStore.getState();
    const source = store.getActiveWorkspace()!;
    const copied = store.duplicateWorkspace(source.id)!;
    const paneId = copied.paneIdMap[source.panes[0].layers[0].id];
    expect(act("stackById", { paneId }).success).toBe(false);
    expect(act("stackById", {}).success).toBe(false);
  });

  it("stackById preserves the runtime default profile without inheriting another layer's CWD or agent session", () => {
    const store = useWorkspaceStore.getState();
    const paneId = store.getActiveWorkspace()!.panes[0].layers[0].id;
    store.setPaneView(0, { type: "TerminalView", lastCodexSession: "old-session" });
    useTerminalStore.getState().registerInstance({
      id: `terminal-${paneId}`,
      profile: "PowerShell",
      label: "PS",
      syncGroup: "none",
    });
    store.stackPane(0, { type: "TerminalView", profile: "WSL", lastCwd: "/unrelated" });
    const result = act("stackById", { paneId });
    expect(result.success).toBe(true);
    const layerId = (result.data as { layerId: string }).layerId;
    expect(store.getActiveWorkspace()!.panes[0].layers.find((l) => l.id === layerId)?.view).toEqual(
      {
        type: "TerminalView",
        profile: "PowerShell",
      },
    );
    expect(useTerminalRestartStore.getState().requests[layerId]).toMatchObject({
      fresh: true,
      cwd: undefined,
    });
  });

  it("closeById resolves the current index after pane rearrangement", () => {
    const store = useWorkspaceStore.getState();
    const selectedId = store.getActiveWorkspace()!.panes[0].layers[0].id;
    store.swapPanes(0, 1);
    expect(act("closeById", { paneId: selectedId }).success).toBe(true);
    expect(
      store
        .getActiveWorkspace()!
        .panes.flatMap((pane) => pane.layers)
        .map((layer) => layer.id),
    ).not.toContain(selectedId);
  });

  it("closeById handles an inactive workspace without switching workspace or focus", () => {
    const store = useWorkspaceStore.getState();
    const source = store.getActiveWorkspace()!;
    const copied = store.duplicateWorkspace(source.id)!;
    const paneId = copied.paneIdMap[source.panes[0].layers[0].id];
    expect(act("closeById", { paneId }).success).toBe(true);
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(source.id);
    expect(useGridStore.getState().focusedPaneIndex).toBe(1);
  });

  it("closeById rejects unknown ids and the last workspace layer", () => {
    expect(act("closeById", { paneId: "missing" }).success).toBe(false);
    while (useWorkspaceStore.getState().getActiveWorkspace()!.panes.length > 1)
      act("remove", { paneIndex: 0 });
    const paneId = useWorkspaceStore.getState().getActiveWorkspace()!.panes[0].layers[0].id;
    expect(act("closeById", { paneId }).success).toBe(false);
    expect(useWorkspaceStore.getState().getActiveWorkspace()!.panes).toHaveLength(1);
  });

  it("closeById closes a dock pane, repairs dock focus and rejects its last pane", () => {
    const initial = useDockStore.getState();
    useDockStore.setState({
      docks: initial.docks.map((dock) =>
        dock.position === "right"
          ? {
              ...dock,
              panes: ["dock-a", "dock-b"].map((id, i) => ({
                id,
                x: 0,
                y: i * 0.5,
                w: 1,
                h: 0.5,
                view: { type: "TerminalView" as const },
              })),
            }
          : dock,
      ),
    });
    useDockStore.getState().setFocusedDock("right", "dock-a");
    useGridStore.getState().setFocusedPane(null);
    expect(act("closeById", { paneId: "dock-a" }).success).toBe(true);
    expect(useDockStore.getState().focusedDockPaneId).toBe("dock-b");
    expect(useGridStore.getState().focusedPaneIndex).toBeNull();
    expect(act("closeById", { paneId: "dock-b" }).success).toBe(false);
  });

  it("splits an earlier pane without moving keyboard focus off the focused slot (ADR-0324)", () => {
    const focusedSlotId = useWorkspaceStore.getState().getActiveWorkspace()!.panes[1].id;
    const result = act("split", { paneIndex: 0, direction: "vertical" });
    expect(result.success).toBe(true);
    const panes = useWorkspaceStore.getState().getActiveWorkspace()!.panes;
    // The new slot sits at index 1, so the focused slot shifted to index 2.
    expect(panes[2].id).toBe(focusedSlotId);
    expect(useGridStore.getState().focusedPaneIndex).toBe(2);
  });

  it("stacks a terminal layer without moving keyboard focus", () => {
    const previousLayerId = useWorkspaceStore.getState().getActiveWorkspace()!.panes[0]
      .activeLayerId;
    const result = act("stack", { paneIndex: 0, profile: "WSL", cwd: "/repo" });
    expect(result.success).toBe(true);
    const data = result.data as { newPane: Record<string, unknown> };
    const layerId = data.newPane.id as string;
    expect(data.newPane).toMatchObject({
      terminalId: `terminal-${layerId}`,
      paneIndex: 0,
      layerIndex: 1,
      layerCount: 2,
      ready: false,
    });
    const slot = useWorkspaceStore.getState().getActiveWorkspace()!.panes[0];
    expect(slot.activeLayerId).toBe(previousLayerId);
    expect(slot.layers[1].view).toMatchObject({
      type: "TerminalView",
      profile: "WSL",
      lastCwd: "/repo",
    });
    expect(useTerminalRestartStore.getState().requests[layerId]?.cwd).toBe("/repo");
    expect(useGridStore.getState().focusedPaneIndex).toBe(1);
  });

  it.each(["TerminalView", "MemoView"])(
    "never activates a new %s layer even transiently when stacking the focused slot",
    (viewType) => {
      useGridStore.getState().setFocusedPane(0);
      const before = useWorkspaceStore.getState().getActiveWorkspace()!;
      const previousLayerId = before.panes[0].activeLayerId;
      const observed: string[] = [];
      const unsubscribe = useWorkspaceStore.subscribe((state) => {
        observed.push(state.getActiveWorkspace()!.panes[0].activeLayerId);
      });
      try {
        const result = act("stack", { paneIndex: 0, viewType });
        expect(result.success).toBe(true);
        expect(observed.length).toBeGreaterThan(0);
        expect(observed.every((id) => id === previousLayerId)).toBe(true);
        expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(before.id);
        expect(useGridStore.getState().focusedPaneIndex).toBe(0);
        expect(useDockStore.getState().focusedDock).toBeNull();
      } finally {
        unsubscribe();
      }
    },
  );

  it("stacks a non-terminal view when asked", () => {
    const result = act("stack", { paneIndex: 1, viewType: "MemoView" });
    expect(result.success).toBe(true);
    expect((result.data as { newPane: { terminalId: unknown } }).newPane.terminalId).toBeNull();
  });

  it("rejects an out-of-range slot", () => {
    expect(act("stack", { paneIndex: 9 }).success).toBe(false);
  });

  it("activates a layer by terminal or layer id without moving focus", () => {
    const stacked = act("stack", { paneIndex: 0 });
    const layerId = (stacked.data as { newPane: { id: string } }).newPane.id;
    const ws = useWorkspaceStore.getState().getActiveWorkspace()!;
    const firstLayer = ws.panes[0].layers[0].id;

    const byTerminal = act("activateLayer", { terminalId: `terminal-${firstLayer}` });
    expect(byTerminal.success).toBe(true);
    expect(useWorkspaceStore.getState().getActiveWorkspace()!.panes[0].activeLayerId).toBe(
      firstLayer,
    );
    expect(useGridStore.getState().focusedPaneIndex).toBe(1);

    const byLayer = act("activateLayer", { layerId });
    expect(byLayer.data).toMatchObject({ activated: layerId, paneIndex: 0, layerIndex: 1 });
    expect(useGridStore.getState().focusedPaneIndex).toBe(1);

    expect(act("activateLayer", { layerId: "nope" }).success).toBe(false);
    expect(act("activateLayer", {}).success).toBe(false);
  });

  it("defaults layer display to preserving focus on another slot", () => {
    const stacked = act("stack", { paneIndex: 0 });
    const layerId = (stacked.data as { newPane: { id: string } }).newPane.id;
    const result = act("activateLayer", { layerId });
    expect(result.data).toMatchObject({ activated: layerId, focused: false });
    expect(useWorkspaceStore.getState().getActiveWorkspace()!.panes[0].activeLayerId).toBe(layerId);
    expect(useGridStore.getState().focusedPaneIndex).toBe(1);
  });

  it("rejects replacing the input layer and directs callers to the focus tool", () => {
    useGridStore.getState().setFocusedPane(0);
    const stacked = act("stack", { paneIndex: 0 });
    const layerId = (stacked.data as { newPane: { id: string } }).newPane.id;
    const before = useWorkspaceStore.getState();
    const result = act("activateLayer", { layerId });
    expect(result.success).toBe(false);
    expect(result.error).toContain("focus_terminal");
    expect(useWorkspaceStore.getState()).toBe(before);
    expect(useGridStore.getState().focusedPaneIndex).toBe(0);
  });

  it.each([true, false, null, "false"])(
    "rejects the removed focus argument (%s) before changing a layer",
    (focus) => {
      const before = useWorkspaceStore.getState();
      const layerId = before.getActiveWorkspace()!.panes[0].activeLayerId;
      expect(act("activateLayer", { layerId, focus }).success).toBe(false);
      expect(useWorkspaceStore.getState()).toBe(before);
    },
  );

  it("uses the separate terminal focus action to reveal a hidden input layer", () => {
    useGridStore.getState().setFocusedPane(0);
    const stacked = act("stack", { paneIndex: 0 });
    const layerId = (stacked.data as { newPane: { id: string } }).newPane.id;
    const result = handleAutomationRequest({
      requestId: "focus-hidden-layer",
      category: "action",
      target: "terminals",
      method: "setFocus",
      params: { id: `terminal-${layerId}` },
    });
    expect(result.success).toBe(true);
    expect(useWorkspaceStore.getState().getActiveWorkspace()!.panes[0].activeLayerId).toBe(layerId);
    expect(useGridStore.getState().focusedPaneIndex).toBe(0);
  });

  it("remove closes one named layer and reports whether the slot survived", () => {
    const stacked = act("stack", { paneIndex: 0 });
    const layerId = (stacked.data as { newPane: { id: string } }).newPane.id;
    const first = act("remove", { paneIndex: 0, layerId });
    expect(first.data).toMatchObject({ removed: true, slotRemoved: false, remainingLayers: 1 });
    const second = act("remove", { paneIndex: 0 });
    expect(second.data).toMatchObject({ removed: true, slotRemoved: true });
    expect(act("remove", { paneIndex: 0, layerId: "nope" }).success).toBe(false);
  });
});

describe("pane rearrangement bridge (ADR-0298)", () => {
  function act(method: string, params: Record<string, unknown>) {
    return handleAutomationRequest({
      requestId: `rearrange-${method}`,
      category: "action",
      target: "panes",
      method,
      params,
    });
  }
  const active = () => useWorkspaceStore.getState().getActiveWorkspace()!;
  const stackOn = (paneIndex: number) =>
    (act("stack", { paneIndex }).data as { newPane: { id: string } }).newPane.id;

  beforeEach(() => {
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
    useGridStore.setState(useGridStore.getInitialState());
    useDockStore.setState(useDockStore.getInitialState());
    useTerminalStore.setState(useTerminalStore.getInitialState());
    useTerminalRestartStore.setState({ requests: {} });
    useGridStore.getState().setFocusedPane(1);
  });

  it("moveLayer reorders inside a stack and moves a layer onto another slot", () => {
    const layerId = stackOn(0);
    const first = active().panes[0].layers[0].id;

    const reorder = act("moveLayer", { layerId, targetPaneIndex: 0, index: 0 });
    expect(reorder.success).toBe(true);
    expect(active().panes[0].layers.map((l) => l.id)).toEqual([layerId, first]);

    const target = active().panes[1];
    const moved = act("moveLayer", { terminalId: `terminal-${layerId}`, targetPaneIndex: 1 });
    expect(moved.success).toBe(true);
    const slot = active().panes.find((p) => p.layers.some((l) => l.id === layerId))!;
    expect(slot.id).toBe(target.id);
    expect(slot.activeLayerId).toBe(layerId);
    expect(moved.data).toMatchObject({ moved: true, layerCount: 2 });
    // Automation never takes the keyboard.
    expect(useGridStore.getState().focusedPaneIndex).toBe(1);
  });

  it("moveLayer rejects unknown layers and out-of-range slots", () => {
    const layerId = stackOn(0);
    expect(act("moveLayer", { layerId: "nope", targetPaneIndex: 1 }).success).toBe(false);
    expect(act("moveLayer", { layerId, targetPaneIndex: 9 }).success).toBe(false);
    expect(act("moveLayer", { targetPaneIndex: 1 }).success).toBe(false);
  });

  it("extractLayer pulls a stacked layer into its own split slot", () => {
    const layerId = stackOn(0);
    const before = active().panes.length;
    const result = act("extractLayer", { layerId, direction: "vertical" });
    expect(result.success).toBe(true);
    expect(active().panes).toHaveLength(before + 1);
    const data = result.data as { paneIndex: number; slotId: string };
    expect(active().panes[data.paneIndex].id).toBe(data.slotId);
    expect(active().panes[data.paneIndex].layers.map((l) => l.id)).toEqual([layerId]);
    expect(active().panes[0].layers).toHaveLength(1);
    // A single-layer slot has nothing to extract.
    expect(act("extractLayer", { layerId, direction: "vertical" }).success).toBe(false);
    expect(act("extractLayer", { layerId, direction: "diagonal" }).success).toBe(false);
  });

  it("merge stacks a whole slot onto another and removes the source slot", () => {
    const [src, tgt] = active().panes;
    const result = act("merge", { sourceIndex: 0, targetIndex: 1 });
    expect(result.success).toBe(true);
    const merged = active().panes.find((p) => p.id === tgt.id)!;
    expect(merged.layers.map((l) => l.id)).toEqual([tgt.layers[0].id, src.layers[0].id]);
    expect(active().panes.some((p) => p.id === src.id)).toBe(false);
    expect(result.data).toMatchObject({ merged: true, layerCount: 2 });
    expect(act("merge", { sourceIndex: 0, targetIndex: 0 }).success).toBe(false);
  });

  it.each(["into", "before", "after"])(
    "moves only the requested inactive tab %s a workspace",
    (placement) => {
      const store = useWorkspaceStore.getState();
      const original = active().panes[0];
      const selected = stackOn(0);
      store.addWorkspace("Other", store.layouts[0].id);
      const other = useWorkspaceStore.getState().workspaces.at(-1)!.id;
      const layerId = original.activeLayerId;
      const before = useWorkspaceStore.getState().workspaces;
      expect(
        act("moveToWorkspace", { paneIndex: 1, layerId, workspaceId: other, placement }).success,
      ).toBe(false);
      expect(useWorkspaceStore.getState().workspaces).toBe(before);
      const result = act("moveToWorkspace", { layerId, workspaceId: other, placement });
      expect(result.success).toBe(true);
      expect(active().panes[0].layers.map((l) => l.id)).toEqual([selected]);
      expect(active().panes[0].activeLayerId).toBe(selected);
      expect(active().panes[0].id).not.toBe(original.id);
      const { workspaceId, paneIndex } = result.data as { workspaceId: string; paneIndex: number };
      const destination = useWorkspaceStore
        .getState()
        .workspaces.find((ws) => ws.id === workspaceId)!;
      expect(destination.panes[paneIndex].layers).toEqual(original.layers);
      if (placement !== "into") expect(destination.panes).toHaveLength(1);
    },
  );

  it("moveToWorkspace carries a whole slot to another workspace", () => {
    const layerId = stackOn(0);
    const slotId = active().panes[0].id;
    useWorkspaceStore.getState().addWorkspace("Other", useWorkspaceStore.getState().layouts[0].id);
    const other = useWorkspaceStore.getState().workspaces.at(-1)!;
    const sourceId = active().id;

    const result = act("moveToWorkspace", { paneIndex: 0, workspaceId: other.id });
    expect(result.success).toBe(true);
    const target = useWorkspaceStore.getState().workspaces.find((w) => w.id === other.id)!;
    const index = target.panes.findIndex((p) => p.id === slotId);
    expect(index).toBeGreaterThanOrEqual(0);
    expect(target.panes[index].layers.map((l) => l.id)).toContain(layerId);
    expect(result.data).toMatchObject({ moved: true, workspaceId: other.id, paneIndex: index });
    expect(active().id).toBe(sourceId);

    expect(act("moveToWorkspace", { paneIndex: 0, workspaceId: sourceId }).success).toBe(false);
    expect(act("moveToWorkspace", { paneIndex: 0, workspaceId: "nope" }).success).toBe(false);
  });

  it.each(["before", "after"])("moves a stack to a solo workspace %s its anchor", (placement) => {
    const sourceId = active().id;
    const layerId = stackOn(0);
    const slot = active().panes[0];
    const result = act("moveToWorkspace", { paneId: layerId, workspaceId: sourceId, placement });
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({ moved: true, paneIndex: 0, totalPanes: 1 });
    const ordered = useWorkspaceStore.getState().getOrderedWorkspaces();
    const index = ordered.findIndex((ws) => ws.id === sourceId);
    expect(ordered[index + (placement === "before" ? -1 : 1)].panes).toEqual([
      { ...slot, x: 0, y: 0, w: 1, h: 1 },
    ]);
    expect(active().id).toBe(sourceId);
  });

  it("moveToWorkspace supports the last pane", () => {
    useWorkspaceStore.getState().addWorkspace("Other", useWorkspaceStore.getState().layouts[0].id);
    const other = useWorkspaceStore.getState().workspaces.at(-1)!;
    while (active().panes.length > 1) act("remove", { paneIndex: 0 });
    expect(act("moveToWorkspace", { paneIndex: 0, workspaceId: other.id }).success).toBe(true);
  });
});

describe("pane rearrangement keeps grid focus on the same slot (ADR-0298)", () => {
  function act(method: string, params: Record<string, unknown>) {
    return handleAutomationRequest({
      requestId: `rearrange-focus-${method}`,
      category: "action",
      target: "panes",
      method,
      params,
    });
  }
  const active = () => useWorkspaceStore.getState().getActiveWorkspace()!;
  const focused = () => useGridStore.getState().focusedPaneIndex;
  const focusedSlotId = () => active().panes[focused()!]?.id;
  const term = (id: string) => ({ id, view: { type: "TerminalView" as const } });

  beforeEach(() => {
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
    useGridStore.setState(useGridStore.getInitialState());
    useDockStore.setState(useDockStore.getInitialState());
    useTerminalStore.setState(useTerminalStore.getInitialState());
    useTerminalRestartStore.setState({ requests: {} });
    const third = 1 / 3;
    useWorkspaceStore.setState({
      activeWorkspaceId: "ws-f",
      workspaces: [
        {
          id: "ws-f",
          name: "Focus",
          panes: [
            {
              id: "a",
              x: 0,
              y: 0,
              w: third,
              h: 1,
              layers: [term("a"), term("a2")],
              activeLayerId: "a",
            },
            { id: "b", x: third, y: 0, w: third, h: 1, layers: [term("b")], activeLayerId: "b" },
            {
              id: "c",
              x: 2 * third,
              y: 0,
              w: third,
              h: 1,
              layers: [term("c")],
              activeLayerId: "c",
            },
          ],
        },
        {
          id: "ws-other",
          name: "Other",
          panes: [{ id: "o", x: 0, y: 0, w: 1, h: 1, layers: [term("o")], activeLayerId: "o" }],
        },
      ],
    });
  });

  it("moveLayer that empties an earlier slot re-indexes focus to the same slot", () => {
    act("extractLayer", { layerId: "a2", direction: "vertical" });
    useGridStore.getState().setFocusedPane(3);
    expect(focusedSlotId()).toBe("c");
    expect(act("moveLayer", { layerId: "a2", targetPaneIndex: 2 }).success).toBe(true);
    expect(focusedSlotId()).toBe("c");
  });

  it("moveLayer keeps focus on a source slot that was renamed after losing its id layer", () => {
    useGridStore.getState().setFocusedPane(0);
    expect(act("moveLayer", { layerId: "a", targetPaneIndex: 2 }).success).toBe(true);
    expect(focused()).toBe(0);
    expect(active().panes[0].layers.map((l) => l.id)).toEqual(["a2"]);
  });

  it("extractLayer inserting a slot before the focused one re-indexes focus", () => {
    useGridStore.getState().setFocusedPane(2);
    expect(act("extractLayer", { layerId: "a2", direction: "vertical" }).success).toBe(true);
    expect(focused()).toBe(3);
    expect(focusedSlotId()).toBe("c");
  });

  it("merge keeps focus on the same slot when an earlier slot is merged away", () => {
    useGridStore.getState().setFocusedPane(2);
    expect(act("merge", { sourceIndex: 0, targetIndex: 1 }).success).toBe(true);
    expect(focusedSlotId()).toBe("c");
  });

  it("merge follows the focused source slot's shown layer into its target", () => {
    useGridStore.getState().setFocusedPane(0);
    expect(act("merge", { sourceIndex: 0, targetIndex: 2 }).success).toBe(true);
    expect(focusedSlotId()).toBe("c");
    expect(active().panes[focused()!].activeLayerId).toBe("a");
  });

  it("moveToWorkspace re-indexes focus and keeps it in range", () => {
    useGridStore.getState().setFocusedPane(2);
    expect(act("moveToWorkspace", { paneIndex: 0, workspaceId: "ws-other" }).success).toBe(true);
    expect(focusedSlotId()).toBe("c");

    // The focused slot itself leaves: focus stays on a slot that still exists.
    expect(act("moveToWorkspace", { paneIndex: 1, workspaceId: "ws-other" }).success).toBe(true);
    expect(focused()).toBe(0);
    expect(focusedSlotId()).toBe("b");
  });

  it("remove of an earlier slot keeps focus on the same slot", () => {
    useGridStore.getState().setFocusedPane(2);
    expect(act("remove", { paneIndex: 1 }).success).toBe(true);
    expect(focusedSlotId()).toBe("c");
  });

  it("leaves dock focus untouched", () => {
    useGridStore.getState().setFocusedPane(null);
    expect(act("merge", { sourceIndex: 0, targetIndex: 1 }).success).toBe(true);
    expect(focused()).toBeNull();
  });
});

describe("Automation targets background workspaces without navigation (ADR-0350)", () => {
  const targetId = "ws-background-target";
  function act(method: string, params: Record<string, unknown>, target = "panes") {
    return handleAutomationRequest({
      requestId: `background-${method}`,
      category: "action",
      target,
      method,
      params,
    });
  }
  function seed() {
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
    useGridStore.setState(useGridStore.getInitialState());
    useDockStore.setState(useDockStore.getInitialState());
    useTerminalStore.setState(useTerminalStore.getInitialState());
    const active = useWorkspaceStore.getState().getActiveWorkspace()!;
    const panes = [0, 1].map((i) => ({
      id: `background-${i}`,
      x: i / 2,
      y: 0,
      w: 0.5,
      h: 1,
      layers: [
        { id: `background-${i}`, view: { type: "TerminalView" as const, lastCwd: "/background" } },
        ...(i === 0 ? [{ id: "background-layer", view: { type: "MemoView" as const } }] : []),
      ],
      activeLayerId: `background-${i}`,
    }));
    useWorkspaceStore.setState({
      workspaces: [
        active,
        { id: targetId, name: "Background", panes },
        {
          id: "ws-destination",
          name: "Destination",
          panes: [
            {
              ...panes[1],
              id: "destination",
              layers: [{ id: "destination", view: { type: "EmptyView" } }],
              activeLayerId: "destination",
              x: 0,
              w: 1,
            },
          ],
        },
      ],
    });
    return active;
  }
  beforeEach(seed);

  it.each([
    ["split", { paneIndex: 0, direction: "vertical" }],
    ["stack", { paneIndex: 0 }],
    ["remove", { paneIndex: 0, layerId: "background-layer" }],
    ["resize", { paneIndex: 0, delta: { w: 0.1 } }],
    ["swap", { sourceIndex: 0, targetIndex: 1 }],
    ["moveLayer", { layerId: "background-layer", targetPaneIndex: 1 }],
    ["extractLayer", { layerId: "background-layer", direction: "vertical" }],
    ["merge", { sourceIndex: 0, targetIndex: 1 }],
    ["setView", { paneIndex: 1, view: { type: "MemoView" } }],
    [
      "moveToWorkspace",
      { paneIndex: 0, sourceWorkspaceId: targetId, workspaceId: "ws-destination" },
    ],
  ])("%s changes only the explicitly selected background workspace", (method, params) => {
    const owner = useWorkspaceStore.getState().getActiveWorkspace()!;
    const grid = useGridStore.getState();
    const dock = useDockStore.getState();
    const before = JSON.stringify(
      useWorkspaceStore.getState().workspaces.find((w) => w.id === targetId),
    );
    const navigations: string[] = [];
    const unsubscribe = useWorkspaceStore.subscribe((state, previous) => {
      if (state.activeWorkspaceId !== previous.activeWorkspaceId)
        navigations.push(state.activeWorkspaceId);
    });
    try {
      const result = act(method as string, { workspaceId: targetId, ...(params as object) });
      expect(result.success, JSON.stringify(result)).toBe(true);
      expect(
        JSON.stringify(useWorkspaceStore.getState().workspaces.find((w) => w.id === targetId)),
      ).not.toBe(before);
      expect(useWorkspaceStore.getState().getActiveWorkspace()).toEqual(owner);
      expect(navigations).toEqual([]);
      expect(useGridStore.getState()).toEqual(grid);
      expect(useDockStore.getState()).toEqual(dock);
    } finally {
      unsubscribe();
    }
  });

  it.each(["split", "stack", "remove", "resize", "setView"])(
    "%s can resolve a stable pane id without an index or workspace switch",
    (method) => {
      const result = act(method, {
        paneId: "background-1",
        direction: "vertical",
        delta: { w: -0.1 },
        view: { type: "MemoView" },
      });
      expect(result.success, JSON.stringify(result)).toBe(true);
      expect(useWorkspaceStore.getState().activeWorkspaceId).not.toBe(targetId);
    },
  );

  it.each(["split", "stack", "remove", "resize", "swap", "merge", "setView"])(
    "%s rejects an unknown workspace before changing state",
    (method) => {
      const before = useWorkspaceStore.getState();
      expect(
        act(method, {
          workspaceId: "missing",
          paneIndex: 0,
          sourceIndex: 0,
          targetIndex: 1,
          direction: "vertical",
          delta: { w: 0.1 },
          view: { type: "MemoView" },
        }).success,
      ).toBe(false);
      expect(useWorkspaceStore.getState()).toBe(before);
    },
  );

  it("rejects conflicting selectors and invalid numeric indices before mutation", () => {
    const before = useWorkspaceStore.getState();
    for (const params of [
      { paneId: "background-0", workspaceId: before.activeWorkspaceId },
      { paneId: "background-0", paneIndex: 1 },
      { workspaceId: targetId, paneIndex: -1 },
      { workspaceId: targetId, paneIndex: 0.5 },
      { workspaceId: targetId, paneIndex: 99 },
    ])
      expect(act("split", { ...params, direction: "vertical" }).success).toBe(false);
    expect(useWorkspaceStore.getState()).toBe(before);
  });

  it("resolves a layer's owning workspace for rearrangement without a workspace argument", () => {
    expect(act("moveLayer", { layerId: "background-layer", targetPaneIndex: 1 }).success).toBe(
      true,
    );
    const ws = useWorkspaceStore.getState().workspaces.find((w) => w.id === targetId)!;
    expect(ws.panes[1].layers.some((l) => l.id === "background-layer")).toBe(true);
    expect(useWorkspaceStore.getState().activeWorkspaceId).not.toBe(targetId);
  });

  it("the explicit focus tool can target a background pane directly", () => {
    expect(act("focusPane", { paneId: "background-1" }, "grid").success).toBe(true);
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(targetId);
    expect(useGridStore.getState().focusedPaneIndex).toBe(1);
  });

  it("background grid inspection keeps the actual human focus projection", () => {
    const owner = useWorkspaceStore.getState().getActiveWorkspace()!;
    const foreground = act("getState", {}, "grid").data as Record<string, unknown>;
    const result = act("getState", { workspaceId: targetId }, "grid");
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      workspaceId: targetId,
      activeWorkspaceId: owner.id,
      focusedTerminalId: foreground.focusedTerminalId,
      focusedPaneNumber: foreground.focusedPaneNumber,
    });
    expect((result.data as { panes: { paneId: string }[] }).panes.map((p) => p.paneId)).toContain(
      "background-layer",
    );
    expect(act("getState", { workspaceId: "missing" }, "grid").success).toBe(false);
    expect(useWorkspaceStore.getState().getActiveWorkspace()).toBe(owner);
  });

  it("background mutations leave dock focus untouched", () => {
    useDockStore.getState().setFocusedDock("left", "human-dock");
    useGridStore.getState().setFocusedPane(null);
    const dock = useDockStore.getState();
    for (const [method, params] of [
      ["split", { direction: "vertical" }],
      ["stack", {}],
      ["remove", { layerId: "background-layer" }],
      ["resize", { delta: { w: 0.1 } }],
    ] as const) {
      expect(act(method, { paneId: "background-0", ...params }).success).toBe(true);
      expect(useDockStore.getState()).toBe(dock);
      expect(useGridStore.getState().focusedPaneIndex).toBeNull();
    }
  });

  it("refuses contradictory layer scope and reports a last-pane removal as a failure", () => {
    const before = useWorkspaceStore.getState();
    expect(
      act("extractLayer", {
        layerId: "background-layer",
        workspaceId: before.activeWorkspaceId,
        direction: "vertical",
      }).success,
    ).toBe(false);
    expect(useWorkspaceStore.getState()).toBe(before);
    expect(act("remove", { paneId: "destination" }).success).toBe(false);
  });
});
