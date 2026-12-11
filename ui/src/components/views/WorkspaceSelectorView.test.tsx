import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { observeTerminalTask } from "@/lib/terminal-task-observers";
import { WorkspaceSelectorView } from "./WorkspaceSelectorView";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { useNotificationStore } from "@/stores/notification-store";
import { useTerminalStore } from "@/stores/terminal-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useGridStore } from "@/stores/grid-store";
import { useDockStore } from "@/stores/dock-store";
import {
  getListeningPorts,
  getTerminalSummaries,
  markNotificationsRead,
  writeToTerminal,
} from "@/lib/tauri-api";
import type { TerminalSummaryResponse } from "@/lib/tauri-api";
import { useUiStore } from "@/stores/ui-store";
import { WORKSPACE_CLOSE_GRACE_MS } from "@/lib/workspace-close-timing";
import { useRenameWorkspaceStore } from "@/stores/rename-workspace-store";

vi.mock("@/lib/persist-session", () => ({
  persistSession: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("@/lib/tauri-api", () => ({
  getListeningPorts: vi.fn().mockResolvedValue([]),
  createTerminalSession: vi.fn().mockResolvedValue({}),
  writeToTerminal: vi.fn().mockResolvedValue(undefined),
  resizeTerminal: vi.fn().mockResolvedValue(undefined),
  closeTerminalSession: vi.fn().mockResolvedValue(undefined),
  getSyncGroupTerminals: vi.fn().mockResolvedValue([]),
  handleLxMessage: vi.fn().mockResolvedValue({}),
  loadSettings: vi.fn().mockResolvedValue({}),
  saveSettings: vi.fn().mockResolvedValue(undefined),
  onTerminalOutput: vi.fn().mockResolvedValue(() => {}),
  onSyncCwd: vi.fn().mockResolvedValue(() => {}),
  onSyncBranch: vi.fn().mockResolvedValue(() => {}),
  onLxNotify: vi.fn().mockResolvedValue(() => {}),
  onSetTabTitle: vi.fn().mockResolvedValue(() => {}),
  getGitBranch: vi.fn().mockResolvedValue(null),
  sendOsNotification: vi.fn().mockResolvedValue(undefined),
  getTerminalSummaries: vi.fn().mockResolvedValue([]),
  markNotificationsRead: vi.fn().mockResolvedValue(0),
  writeTerminalInput: vi.fn().mockResolvedValue(undefined),
}));

/**
 * Build TerminalSummaryResponse objects from the current useTerminalStore
 * and useNotificationStore state — bridges old test setup to the new
 * backend-fetched architecture.
 */
function buildSummariesFromStores(ids: string[]): TerminalSummaryResponse[] {
  const { instances } = useTerminalStore.getState();
  const { notifications } = useNotificationStore.getState();
  return ids
    .map((id) => {
      const inst = instances.find((i) => i.id === id);
      if (!inst) return null;
      const termNotifs = notifications.filter((n) => n.terminalId === id);
      const unread = termNotifs.filter((n) => n.readAt === null);
      const latestUnread = [...unread].sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;
      return {
        id: inst.id,
        profile: inst.profile,
        title: inst.title ?? "Terminal",
        cwd: inst.cwd ?? null,
        branch: inst.branch ?? null,
        lastCommand: inst.lastCommand ?? null,
        lastExitCode: inst.lastExitCode ?? null,
        lastCommandAt: inst.lastCommandAt ?? null,
        commandRunning: inst.lastCommand != null && inst.lastExitCode == null,
        activity: inst.activity ?? { type: "shell" as const },
        isClaude: false,
        unreadNotificationCount: unread.length,
        latestNotification: latestUnread
          ? {
              id: 1,
              terminalId: id,
              message: latestUnread.message,
              level: latestUnread.level,
              createdAt: latestUnread.createdAt,
              readAt: null,
            }
          : null,
      } satisfies TerminalSummaryResponse;
    })
    .filter((s): s is TerminalSummaryResponse => s !== null);
}

/** Add a notification that bypasses auto-dismiss by temporarily switching away from the target workspace. */
function addUnreadNotification(params: {
  terminalId: string;
  workspaceId: string;
  message: string;
}) {
  const prev = useWorkspaceStore.getState().activeWorkspaceId;
  if (prev === params.workspaceId) {
    useWorkspaceStore.getState().addWorkspace("__temp__", "default-layout");
    const tempId = useWorkspaceStore.getState().workspaces.find((w) => w.name === "__temp__")!.id;
    useWorkspaceStore.getState().setActiveWorkspace(tempId);
  }
  useNotificationStore.getState().addNotification(params);
  if (prev === params.workspaceId) {
    useWorkspaceStore.getState().setActiveWorkspace(prev);
    useWorkspaceStore
      .getState()
      .removeWorkspace(
        useWorkspaceStore.getState().workspaces.find((w) => w.name === "__temp__")!.id,
      );
  }
}

describe("WorkspaceSelectorView", () => {
  beforeEach(() => {
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
    useNotificationStore.setState(useNotificationStore.getInitialState());
    useTerminalStore.setState(useTerminalStore.getInitialState());
    useSettingsStore.setState(useSettingsStore.getInitialState());
    useGridStore.setState(useGridStore.getInitialState());
    useDockStore.setState(useDockStore.getInitialState());
    useUiStore.setState(useUiStore.getInitialState());
    useRenameWorkspaceStore.setState({ targetId: null, currentName: "" });

    // Wire getTerminalSummaries to read from the stores dynamically
    vi.mocked(getTerminalSummaries).mockImplementation(async (ids: string[]) => {
      return buildSummariesFromStores(ids);
    });
  });

  it.each(["running", "waiting"] as const)(
    "%s: 지연·출력 중에도 아이콘 하나와 미확인 테두리만 표시한다",
    async (state) => {
      useWorkspaceStore.setState({
        workspaces: [
          {
            id: "ws-default",
            name: "Default",
            panes: [
              {
                id: "p1",
                x: 0,
                y: 0,
                w: 1,
                h: 1,
                layers: [{ id: "p1", view: { type: "TerminalView", profile: "PowerShell" } }],
                activeLayerId: "p1",
              },
            ],
          },
        ],
        activeWorkspaceId: "ws-default",
      });
      useTerminalStore.getState().registerInstance({
        id: "terminal-p1",
        profile: "PowerShell",
        syncGroup: "Default",
        workspaceId: "ws-default",
      });
      observeTerminalTask("terminal-p1", { state });
      observeTerminalTask("terminal-p1", { state: undefined });
      useTerminalStore.getState().updateInstanceInfo("terminal-p1", { outputActive: true });
      addUnreadNotification({
        terminalId: "terminal-p1",
        workspaceId: "ws-default",
        message: "확인 필요",
      });
      render(<WorkspaceSelectorView />);
      await waitFor(() => {
        const badge = screen.getByTestId("pane-cmd-badge-terminal-p1");
        expect(badge.querySelectorAll("svg")).toHaveLength(1);
        expect(
          badge.querySelector(
            `[data-status-icon="${state === "running" ? "working" : "waiting"}"]`,
          ),
        ).toBeInTheDocument();
        expect(badge).not.toHaveAttribute("title");
        expect(badge.querySelector("[title]")).toBeNull();
        expect(badge.style.border).toContain("var(--accent)");
        expect(badge.querySelector("svg")?.getAttribute("aria-label")).not.toMatch(
          /delayed|output|지연|출력/i,
        );
      });
    },
  );

  it("renders workspace list", () => {
    render(<WorkspaceSelectorView />);
    expect(screen.getByTestId("workspace-selector")).toBeInTheDocument();
    expect(screen.getByTestId("workspace-item-ws-default")).toBeInTheDocument();
  });

  it("keeps long workspace lists scrollable without flex-shrinking items (#374)", () => {
    for (let i = 0; i < 20; i += 1) {
      useWorkspaceStore.getState().addWorkspace(`Workspace ${i + 2}`, "default-layout");
    }

    render(<WorkspaceSelectorView />);

    expect(screen.getByTestId("workspace-list")).toHaveClass("min-h-0", "overflow-y-auto");
    for (const item of screen.getAllByTestId(/^workspace-item-/)) {
      expect(item).toHaveClass("shrink-0");
    }
  });

  it("shows new workspace panel with layout cards", () => {
    render(<WorkspaceSelectorView />);
    expect(screen.getByTestId("new-workspace-panel")).toBeInTheDocument();
    expect(screen.getByTestId("layout-card-default-layout")).toBeInTheDocument();
  });

  it("requires two clicks to delete a saved layout", () => {
    useWorkspaceStore.getState().exportAsNewLayout("Extra");
    const extra = useWorkspaceStore.getState().layouts.find((layout) => layout.name === "Extra")!;
    render(<WorkspaceSelectorView />);

    fireEvent.mouseEnter(screen.getByTestId(`layout-card-${extra.id}`));
    fireEvent.click(screen.getByTestId(`layout-menu-${extra.id}`));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    expect(useWorkspaceStore.getState().layouts).toHaveLength(2);
    const confirmingButton = screen.getByRole("button", { name: "Click again to delete Extra" });
    expect(confirmingButton).toHaveAttribute("data-confirming", "true");

    fireEvent.click(confirmingButton);
    expect(useWorkspaceStore.getState().layouts).toHaveLength(1);
    expect(useWorkspaceStore.getState().layouts[0].id).toBe("default-layout");
  });

  it("deletes a saved layout on the first click when confirmation is disabled", () => {
    useSettingsStore.getState().setConfirmDestructiveActions(false);
    useWorkspaceStore.getState().exportAsNewLayout("Extra");
    const extra = useWorkspaceStore.getState().layouts.find((layout) => layout.name === "Extra")!;
    render(<WorkspaceSelectorView />);

    fireEvent.mouseEnter(screen.getByTestId(`layout-card-${extra.id}`));
    fireEvent.click(screen.getByTestId(`layout-menu-${extra.id}`));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    expect(useWorkspaceStore.getState().layouts).toHaveLength(1);
  });

  it("offers export-new next to the layout cards", async () => {
    const user = userEvent.setup();
    const promptSpy = vi.spyOn(window, "prompt").mockReturnValue("My Layout");
    useWorkspaceStore.getState().splitPane(0, "horizontal");

    render(<WorkspaceSelectorView />);
    const panel = screen.getByTestId("new-workspace-panel");
    const exportBtn = screen.getByTestId("export-new-btn");
    expect(panel).toContainElement(exportBtn);

    await user.click(exportBtn);

    expect(useWorkspaceStore.getState().layouts).toHaveLength(2);
    expect(useWorkspaceStore.getState().layouts[1].name).toBe("My Layout");
    expect(
      screen.getByTestId("layout-card-" + useWorkspaceStore.getState().layouts[1].id),
    ).toBeInTheDocument();
    expect(screen.getByTestId("layout-saved-indicator")).toHaveTextContent("Saved!");
    promptSpy.mockRestore();
  });

  it("keeps layouts untouched when the export prompt is cancelled", async () => {
    const user = userEvent.setup();
    const promptSpy = vi.spyOn(window, "prompt").mockReturnValue(null);

    render(<WorkspaceSelectorView />);
    await user.click(screen.getByTestId("export-new-btn"));

    expect(useWorkspaceStore.getState().layouts).toHaveLength(1);
    expect(screen.queryByTestId("layout-saved-indicator")).not.toBeInTheDocument();
    promptSpy.mockRestore();
  });

  it("highlights active workspace", () => {
    render(<WorkspaceSelectorView />);
    const activeWs = screen.getByTestId("workspace-item-ws-default");
    expect(activeWs).toHaveAttribute("data-active", "true");
  });

  it("adds a new workspace on layout card click", async () => {
    const user = userEvent.setup();
    render(<WorkspaceSelectorView />);
    await user.click(screen.getByTestId("layout-create-default-layout"));
    expect(useWorkspaceStore.getState().workspaces).toHaveLength(2);
  });

  it("switches workspace on click", async () => {
    const user = userEvent.setup();
    useWorkspaceStore.getState().addWorkspace("Second", "default-layout");
    render(<WorkspaceSelectorView />);

    const items = screen.getAllByTestId(/^workspace-item-/);
    expect(items).toHaveLength(2);

    await user.click(items[1]);
    const ws2 = useWorkspaceStore.getState().workspaces[1];
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(ws2.id);
  });

  it("routes workspace clicks through the shared pane transition", async () => {
    const user = userEvent.setup();
    useWorkspaceStore.getState().addWorkspace("Second", "default-layout");
    const second = useWorkspaceStore.getState().workspaces[1];
    useWorkspaceStore.setState({
      workspaces: useWorkspaceStore
        .getState()
        .workspaces.map((workspace) =>
          workspace.id === second.id
            ? { ...workspace, panes: workspace.panes.slice(0, 1) }
            : workspace,
        ),
    });
    useGridStore.getState().setFocusedPane(2);
    useDockStore.getState().setFocusedDock("left", "dock-pane");
    render(<WorkspaceSelectorView />);

    await user.click(screen.getByTestId(`workspace-item-${second.id}`));

    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(second.id);
    expect(useDockStore.getState().focusedDock).toBeNull();
    expect(useDockStore.getState().focusedDockPaneId).toBeNull();
    expect(useGridStore.getState().focusedPaneIndex).toBe(0);
  });

  it("enters the exact pane clicked in an inactive workspace", async () => {
    const user = userEvent.setup();
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-a",
          name: "Alpha",
          panes: [
            {
              id: "pane-a",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "pane-a", view: { type: "TerminalView", profile: "PowerShell" } }],
              activeLayerId: "pane-a",
            },
          ],
        },
        {
          id: "ws-b",
          name: "Beta",
          panes: [
            {
              id: "pane-b-left",
              x: 0,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [
                { id: "pane-b-left", view: { type: "TerminalView", profile: "PowerShell" } },
              ],
              activeLayerId: "pane-b-left",
            },
            {
              id: "pane-b-right",
              x: 0.5,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [
                { id: "pane-b-right", view: { type: "TerminalView", profile: "PowerShell" } },
              ],
              activeLayerId: "pane-b-right",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-a",
    });
    useGridStore.getState().setFocusedPane(0);
    useDockStore.getState().setFocusedDock("left");
    useSettingsStore.getState().setWorkspaceSelector({
      display: {
        minimap: true,
        environment: false,
        activity: false,
        path: false,
        result: false,
      },
      lastInputMode: "workspaceLatest",
    });
    render(<WorkspaceSelectorView />);

    const targetPane = screen.getByTestId("pane-row-pane-b-right");
    expect(targetPane).toHaveAccessibleName("Open Beta, pane 2, PowerShell");
    await user.click(targetPane);

    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("ws-b");
    expect(useDockStore.getState().focusedDock).toBeNull();
    expect(useDockStore.getState().focusedDockPaneId).toBeNull();
    expect(useGridStore.getState().focusedPaneIndex).toBe(1);
    expect(markNotificationsRead).toHaveBeenLastCalledWith(["terminal-pane-b-right"]);
  });

  it("shows unread badge when notifications exist", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "p1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "p1", view: { type: "TerminalView", profile: "PowerShell" } }],
              activeLayerId: "p1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p1",
      profile: "PowerShell",
      syncGroup: "Default",
      workspaceId: "ws-default",
    });
    addUnreadNotification({
      terminalId: "terminal-p1",
      workspaceId: "ws-default",
      message: "test msg",
    });
    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      expect(screen.getByTestId("unread-badge-ws-default")).toBeInTheDocument();
      expect(screen.getByTestId("unread-badge-ws-default")).toHaveTextContent("1");
    });
  });

  it("같은 pane의 알림 128건을 배지 1개로 표시하고 고정 높이를 유지한다", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "p1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "p1", view: { type: "TerminalView", profile: "PowerShell" } }],
              activeLayerId: "p1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p1",
      profile: "PowerShell",
      syncGroup: "Default",
      workspaceId: "ws-default",
    });
    useNotificationStore.setState({
      notifications: Array.from({ length: 128 }, (_, i) => ({
        id: `n-${i}`,
        terminalId: "terminal-p1",
        workspaceId: "ws-default",
        message: `msg ${i}`,
        level: "info" as const,
        createdAt: i,
        readAt: null,
      })),
    });

    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      const badge = screen.getByTestId("unread-badge-ws-default");
      expect(badge).toHaveClass("workspace-count-badge");
      expect(badge).toHaveTextContent(/^1$/);
      expect(badge.style.fontSize).toBe("10px");
      expect(badge.closest(".workspace-count-badge-frame")).not.toBeNull();
    });
  });

  it("미읽음이 있는 현재 pane만 세고 마지막 알림을 읽었을 때 집계에서 뺀다", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "p1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [
                { id: "p1", view: { type: "TerminalView" } },
                { id: "p2", view: { type: "TerminalView" } },
              ],
              activeLayerId: "p1",
            },
            {
              id: "p3",
              x: 1,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "p3", view: { type: "FileExplorerView" } }],
              activeLayerId: "p3",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useUiStore.setState({ hiddenPaneIds: new Set(["p2"]) });
    const notification = (id: string, terminalId: string) => ({
      id,
      terminalId,
      workspaceId: "ws-default",
      message: "작업 종료",
      level: "info" as const,
      createdAt: 1000,
      readAt: null,
    });
    useNotificationStore.setState({
      notifications: [
        notification("n1", "terminal-p1"),
        notification("n2", "terminal-p1"),
        notification("n3", "terminal-p2"),
        notification("n4", "terminal-p2"),
        notification("n5", "file-explorer-p3"),
        notification("orphan", "terminal-removed"),
        notification("unbound", ""),
        { ...notification("other", "terminal-p1"), workspaceId: "other-workspace" },
        { ...notification("read", "terminal-p1"), readAt: 2000 },
      ],
    });
    render(<WorkspaceSelectorView />);

    const badge = () => screen.getByTestId("unread-badge-ws-default");
    expect(badge()).toHaveTextContent(/^3$/);

    act(() => useNotificationStore.getState().markNotificationsAsRead(["n1"]));
    expect(badge()).toHaveTextContent(/^3$/);

    act(() => useNotificationStore.getState().markNotificationsAsRead(["n2"]));
    expect(badge()).toHaveTextContent(/^2$/);

    act(() => useNotificationStore.getState().markTerminalAsRead("terminal-p2"));
    expect(badge()).toHaveTextContent(/^1$/);

    act(() => useNotificationStore.getState().markTerminalAsRead("file-explorer-p3"));
    await waitFor(() => {
      expect(screen.queryByTestId("unread-badge-ws-default")).not.toBeInTheDocument();
    });
    expect(useNotificationStore.getState().notifications).toHaveLength(9);
  });

  it("keeps the notification badge without restoring the removed aggregate text", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "p1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "p1", view: { type: "TerminalView", profile: "PowerShell" } }],
              activeLayerId: "p1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p1",
      profile: "PowerShell",
      syncGroup: "Default",
      workspaceId: "ws-default",
    });
    addUnreadNotification({
      terminalId: "terminal-p1",
      workspaceId: "ws-default",
      message: "Build done",
    });
    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      expect(screen.getByTestId("unread-badge-ws-default")).toHaveTextContent("1");
    });
    expect(screen.queryByText(/Build done/)).not.toBeInTheDocument();
  });

  it("activates the workspace and syncs backend read state on click (#365)", async () => {
    // UI read-marking moved to AppLayout's focus effect (ADR 0010, #365), so the
    // selector click only activates the workspace and syncs backend (OS-native)
    // notification state. The UI unread→read transition is covered by the focus
    // effect in AppLayout.test.tsx.
    const user = userEvent.setup();
    useWorkspaceStore.getState().setPaneView(0, { type: "TerminalView" });
    const pane0 = useWorkspaceStore.getState().getActiveWorkspace()!.panes[0].id;
    useNotificationStore.getState().addNotification({
      terminalId: `terminal-${pane0}`,
      workspaceId: "ws-default",
      message: "msg",
    });
    useWorkspaceStore.getState().addWorkspace("WS2", "default-layout");
    useWorkspaceStore.getState().setActiveWorkspace(useWorkspaceStore.getState().workspaces[1].id);

    render(<WorkspaceSelectorView />);

    await user.click(screen.getByTestId("workspace-item-ws-default"));
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("ws-default");
    expect(markNotificationsRead).toHaveBeenCalledWith([`terminal-${pane0}`]);
  });

  it("displays git branch from terminal store (most recent activity)", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "p1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "p1", view: { type: "TerminalView", profile: "PowerShell" } }],
              activeLayerId: "p1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p1",
      profile: "PowerShell",
      syncGroup: "Default",
      workspaceId: "ws-default",
    });
    useTerminalStore.getState().updateInstanceInfo("terminal-p1", {
      branch: "feature/login",
    });

    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      expect(screen.getByText("feature/login")).toBeInTheDocument();
    });
  });

  it("displays working directory from focused terminal", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "p1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "p1", view: { type: "TerminalView", profile: "PowerShell" } }],
              activeLayerId: "p1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p1",
      profile: "PowerShell",
      syncGroup: "Default",
      workspaceId: "ws-default",
    });
    useTerminalStore.getState().updateInstanceInfo("terminal-p1", {
      cwd: "~/dev/project",
    });
    useTerminalStore.getState().setTerminalFocus("terminal-p1");

    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      expect(screen.getByText("~/dev/project")).toBeInTheDocument();
    });
  });

  it("shows unread state when workspace has unread notifications", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "p1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "p1", view: { type: "TerminalView", profile: "PowerShell" } }],
              activeLayerId: "p1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p1",
      profile: "PowerShell",
      syncGroup: "Default",
      workspaceId: "ws-default",
    });
    addUnreadNotification({
      terminalId: "terminal-p1",
      workspaceId: "ws-default",
      message: "alert",
    });
    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      expect(screen.getByTestId("unread-badge-ws-default")).toBeInTheDocument();
    });
  });

  it("has a notification panel toggle button", () => {
    render(<WorkspaceSelectorView />);
    expect(screen.getByTestId("toggle-notification-panel")).toBeInTheDocument();
  });

  it("shows notification panel when toggled", async () => {
    const user = userEvent.setup();
    useNotificationStore.getState().addNotification({
      terminalId: "t1",
      workspaceId: "ws-default",
      message: "Test notification",
    });

    render(<WorkspaceSelectorView />);
    await user.click(screen.getByTestId("toggle-notification-panel"));
    expect(screen.getByText("Test notification")).toBeInTheDocument();
  });

  it("shows multiple layout cards when multiple layouts exist", () => {
    useWorkspaceStore.getState().exportAsNewLayout("Dev Split");
    render(<WorkspaceSelectorView />);

    const cards = screen.getAllByTestId(/^layout-card-/);
    expect(cards.length).toBe(2);
  });

  it("creates workspace with correct layout when layout card clicked", async () => {
    const user = userEvent.setup();
    useWorkspaceStore.getState().exportAsNewLayout("Dev Split");
    render(<WorkspaceSelectorView />);

    const createBtns = screen.getAllByTestId(/^layout-create-/);
    await user.click(createBtns[1]);

    expect(useWorkspaceStore.getState().workspaces).toHaveLength(2);
    const newWs = useWorkspaceStore.getState().workspaces[1];
    const exportedLayout = useWorkspaceStore.getState().layouts[1];
    expect(newWs.panes).toHaveLength(exportedLayout.panes.length);
  });

  it("auto-switches to newly created workspace", async () => {
    const user = userEvent.setup();
    render(<WorkspaceSelectorView />);

    await user.click(screen.getByTestId("layout-create-default-layout"));
    const newWs = useWorkspaceStore.getState().workspaces[1];
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(newWs.id);
  });

  it("does not display listening ports in workspace tabs", async () => {
    vi.mocked(getListeningPorts).mockResolvedValue([
      { port: 3000, pid: null, process_name: null },
      { port: 8080, pid: null, process_name: null },
    ]);

    render(<WorkspaceSelectorView />);

    expect(screen.queryByText(/:3000/)).not.toBeInTheDocument();
    expect(screen.queryByText(/:8080/)).not.toBeInTheDocument();
  });

  it("displays last command with success indicator", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "p1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "p1", view: { type: "TerminalView", profile: "PowerShell" } }],
              activeLayerId: "p1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p1",
      profile: "PowerShell",
      syncGroup: "Default",
      workspaceId: "ws-default",
    });
    useTerminalStore.getState().updateInstanceInfo("terminal-p1", {
      lastCommand: "npm test",
      lastExitCode: 0,
      lastCommandAt: Date.now(),
    });

    observeTerminalTask("terminal-p1", { state: "ended", result: "success" });
    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      expect(screen.getByText(/npm test/)).toBeInTheDocument();
      const badge = screen.getByTestId("pane-cmd-badge-terminal-p1");
      const icon = badge.querySelector('[data-status-icon="success"]');
      expect(icon).toBeInTheDocument();
      expect(icon).toHaveAttribute("aria-label", "Command succeeded");
      expect(badge).not.toHaveTextContent("✓");
    });
  });

  it("renders the latest submitted user input on the pane second line", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "p1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "p1", view: { type: "TerminalView", profile: "PowerShell" } }],
              activeLayerId: "p1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p1",
      profile: "PowerShell",
      syncGroup: "Default",
      workspaceId: "ws-default",
    });
    useTerminalStore.getState().updateInstanceInfo("terminal-p1", {
      lastCommand: "codex",
      lastCommandAt: 10,
      lastUserInput: "이 사용자의 마지막 질문을 보여줘",
      lastUserInputAt: 20,
      activity: { type: "interactiveApp", name: "Codex" },
      activityMessage: "스트리밍 중인 assistant 토큰",
    });

    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      expect(screen.getByTestId("pane-last-input-terminal-p1")).toHaveTextContent(
        "이 사용자의 마지막 질문을 보여줘",
      );
    });
    expect(screen.getByTestId("pane-row-p1")).toHaveClass(
      "workspace-terminal-pane-row",
      "workspace-terminal-pane-row-two-line",
    );
    // 마지막 입력은 pane 행에서 눈으로 먼저 잡히는 정보라 굵게 그린다.
    expect(screen.getByTestId("pane-last-input-terminal-p1")).toHaveClass("font-bold");
    expect(screen.queryByText("스트리밍 중인 assistant 토큰")).not.toBeInTheDocument();
  });

  it("moves only the newest visible pane input to one workspace line in workspaceLatest mode", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "p1",
              x: 0,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "p1", view: { type: "TerminalView", profile: "PowerShell" } }],
              activeLayerId: "p1",
            },
            {
              id: "p2",
              x: 0.5,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "p2", view: { type: "TerminalView", profile: "WSL" } }],
              activeLayerId: "p2",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p1",
      profile: "PowerShell",
      syncGroup: "Default",
      workspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p2",
      profile: "WSL",
      syncGroup: "Default",
      workspaceId: "ws-default",
    });
    useTerminalStore.getState().updateInstanceInfo("terminal-p1", {
      lastUserInput: "older pane input",
      lastUserInputAt: 10,
    });
    useTerminalStore.getState().updateInstanceInfo("terminal-p2", {
      lastUserInput: "newest pane input",
      lastUserInputAt: 20,
    });
    useSettingsStore.getState().setWorkspaceSelector({ lastInputMode: "workspaceLatest" });

    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      expect(screen.getByTestId("workspace-last-input-ws-default")).toHaveTextContent(
        "newest pane input",
      );
    });
    expect(screen.queryByTestId("pane-last-input-terminal-p1")).not.toBeInTheDocument();
    expect(screen.queryByTestId("pane-last-input-terminal-p2")).not.toBeInTheDocument();
    expect(screen.getByTestId("pane-row-p1")).not.toHaveClass(
      "workspace-terminal-pane-row-two-line",
    );
  });

  it("displays last command with failure indicator", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "p1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "p1", view: { type: "TerminalView", profile: "PowerShell" } }],
              activeLayerId: "p1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p1",
      profile: "PowerShell",
      syncGroup: "Default",
      workspaceId: "ws-default",
    });
    useTerminalStore.getState().updateInstanceInfo("terminal-p1", {
      lastCommand: "npm build",
      lastExitCode: 1,
      lastCommandAt: Date.now(),
    });

    observeTerminalTask("terminal-p1", { state: "ended", result: "failure" });
    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      expect(screen.getByText(/npm build/)).toBeInTheDocument();
      const badge = screen.getByTestId("pane-cmd-badge-terminal-p1");
      expect(badge.querySelector('[data-status-icon="failure"]')).toBeInTheDocument();
      expect(badge).not.toHaveTextContent("✗");
    });
  });

  it("displays a neutral dot when no lifecycle observation exists", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "p1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "p1", view: { type: "TerminalView", profile: "PowerShell" } }],
              activeLayerId: "p1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p1",
      profile: "PowerShell",
      syncGroup: "Default",
      workspaceId: "ws-default",
    });
    useTerminalStore.getState().updateInstanceInfo("terminal-p1", {
      lastCommand: "npm test",
      lastCommandAt: Date.now(),
    });

    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      const badge = screen.getByTestId("pane-cmd-badge-terminal-p1");
      expect(badge.querySelector('[data-status-icon="unknown"]')).toBeInTheDocument();
      expect(badge).not.toHaveTextContent("—");
    });
  });

  it("does not inherit the previous shell result in an agent", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "p1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "p1", view: { type: "TerminalView", profile: "PowerShell" } }],
              activeLayerId: "p1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p1",
      profile: "PowerShell",
      syncGroup: "Default",
      workspaceId: "ws-default",
    });
    useTerminalStore.getState().updateInstanceInfo("terminal-p1", {
      lastCommand: "gh pr view 3237",
      lastExitCode: 1,
      lastCommandAt: Date.now(),
      activity: { type: "interactiveApp", name: "Claude" },
    });

    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      // Universal 4-state: exitCode≠0 → ✗ regardless of activity
      const badge = screen.getByTestId("pane-cmd-badge-terminal-p1");
      expect(badge.querySelector('[data-status-icon="unknown"]')).toBeInTheDocument();
      expect(badge).not.toHaveTextContent("✗");
    });
  });

  it("shows terminal count badge when terminals exist", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "p1",
              x: 0,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "p1", view: { type: "TerminalView", profile: "WSL" } }],
              activeLayerId: "p1",
            },
            {
              id: "p2",
              x: 0.5,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "p2", view: { type: "TerminalView", profile: "PowerShell" } }],
              activeLayerId: "p2",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p1",
      profile: "WSL",
      syncGroup: "Default",
      workspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p2",
      profile: "PowerShell",
      syncGroup: "Default",
      workspaceId: "ws-default",
    });

    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      expect(screen.getByTestId("terminal-count-ws-default")).toHaveTextContent("2");
    });
  });

  it("shows per-terminal summaries for active workspace with 2+ terminals", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "p1",
              x: 0,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "p1", view: { type: "TerminalView", profile: "WSL" } }],
              activeLayerId: "p1",
            },
            {
              id: "p2",
              x: 0.5,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "p2", view: { type: "TerminalView", profile: "PowerShell" } }],
              activeLayerId: "p2",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p1",
      profile: "WSL",
      syncGroup: "Default",
      workspaceId: "ws-default",
      label: "WSL",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p2",
      profile: "PowerShell",
      syncGroup: "Default",
      workspaceId: "ws-default",
      label: "PS",
    });
    useTerminalStore.getState().updateInstanceInfo("terminal-p1", { cwd: "/home/user/project" });
    useTerminalStore.getState().updateInstanceInfo("terminal-p2", { cwd: "/home/user/api" });

    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      expect(screen.getByText("WSL")).toBeInTheDocument();
      expect(screen.getByText("PS")).toBeInTheDocument();
      expect(screen.getByText("~/project")).toBeInTheDocument();
      expect(screen.getByText("~/api")).toBeInTheDocument();
    });
  });

  it("shows pane minimaps in per-terminal summaries with correct highlight", async () => {
    // Set up a workspace with 2 TerminalView panes (left/right split)
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "pane-left",
              x: 0,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "pane-left", view: { type: "TerminalView", profile: "WSL" } }],
              activeLayerId: "pane-left",
            },
            {
              id: "pane-right",
              x: 0.5,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "pane-right", view: { type: "TerminalView", profile: "PowerShell" } }],
              activeLayerId: "pane-right",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    // Register terminals with IDs matching pane IDs (terminal-{paneId} pattern)
    useTerminalStore.getState().registerInstance({
      id: "terminal-pane-left",
      profile: "WSL",
      syncGroup: "Default",
      workspaceId: "ws-default",
      label: "WSL",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-pane-right",
      profile: "PowerShell",
      syncGroup: "Default",
      workspaceId: "ws-default",
      label: "PS",
    });

    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      // Each terminal summary should have a minimap
      const minimap1 = screen.getByTestId("pane-minimap-terminal-pane-left");
      const minimap2 = screen.getByTestId("pane-minimap-terminal-pane-right");
      expect(minimap1).toBeInTheDocument();
      expect(minimap2).toBeInTheDocument();

      // First minimap: pane-left highlighted (index 0)
      const svg1 = minimap1.querySelector("svg")!;
      const rects1 = svg1.querySelectorAll("rect[data-pane-index]");
      expect(rects1).toHaveLength(2);
      expect(rects1[0].getAttribute("data-highlighted")).toBe("true");
      expect(rects1[1].getAttribute("data-highlighted")).toBe("false");

      // Second minimap: pane-right highlighted (index 1)
      const svg2 = minimap2.querySelector("svg")!;
      const rects2 = svg2.querySelectorAll("rect[data-pane-index]");
      expect(rects2[0].getAttribute("data-highlighted")).toBe("false");
      expect(rects2[1].getAttribute("data-highlighted")).toBe("true");
    });
  });

  it("renders mixed pane rows in spatial pane-number order (#436)", () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          // Deliberately keep insertion order different from spatial reading order.
          panes: [
            {
              id: "pane-bottom",
              x: 0,
              y: 0.5,
              w: 1,
              h: 0.5,
              layers: [{ id: "pane-bottom", view: { type: "MemoView" } }],
              activeLayerId: "pane-bottom",
            },
            {
              id: "pane-top-right",
              x: 0.5,
              y: 0,
              w: 0.5,
              h: 0.5,
              layers: [
                { id: "pane-top-right", view: { type: "TerminalView", profile: "PowerShell" } },
              ],
              activeLayerId: "pane-top-right",
            },
            {
              id: "pane-top-left",
              x: 0,
              y: 0,
              w: 0.5,
              h: 0.5,
              layers: [{ id: "pane-top-left", view: { type: "TerminalView", profile: "WSL" } }],
              activeLayerId: "pane-top-left",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-pane-top-right",
      profile: "PowerShell",
      syncGroup: "Default",
      workspaceId: "ws-default",
      label: "PS",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-pane-top-left",
      profile: "WSL",
      syncGroup: "Default",
      workspaceId: "ws-default",
      label: "WSL",
    });

    render(<WorkspaceSelectorView />);

    const paneRows = screen
      .getByTestId("ws-row-2-ws-default")
      .querySelectorAll<HTMLElement>("[data-testid^='pane-row-']");
    expect([...paneRows].map((row) => row.dataset.testid)).toEqual([
      "pane-row-pane-top-left",
      "pane-row-pane-top-right",
      "pane-row-pane-bottom",
    ]);
    expect(useWorkspaceStore.getState().workspaces[0].panes.map((pane) => pane.id)).toEqual([
      "pane-bottom",
      "pane-top-right",
      "pane-top-left",
    ]);
  });

  it("reorders pane rows after a swap while keeping source-index focus and minimap highlights (#436)", () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "pane-left",
              x: 0,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "pane-left", view: { type: "TerminalView", profile: "WSL" } }],
              activeLayerId: "pane-left",
            },
            {
              id: "pane-right",
              x: 0.5,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "pane-right", view: { type: "MemoView" } }],
              activeLayerId: "pane-right",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-pane-left",
      profile: "WSL",
      syncGroup: "Default",
      workspaceId: "ws-default",
      label: "WSL",
    });
    useGridStore.getState().setFocusedPane(0);

    render(<WorkspaceSelectorView />);

    act(() => useWorkspaceStore.getState().swapPanes(0, 1));

    const paneRows = screen
      .getByTestId("ws-row-2-ws-default")
      .querySelectorAll<HTMLElement>("[data-testid^='pane-row-']");
    expect([...paneRows].map((row) => row.dataset.testid)).toEqual([
      "pane-row-pane-right",
      "pane-row-pane-left",
    ]);
    expect(screen.getByTestId("pane-row-pane-left")).toHaveStyle({
      background: "var(--accent-12)",
    });

    const leftMinimap = screen.getByTestId("pane-minimap-terminal-pane-left");
    const minimapRects = leftMinimap.querySelectorAll("rect[data-pane-index]");
    expect(minimapRects[0]).toHaveAttribute("data-highlighted", "true");
    expect(minimapRects[1]).toHaveAttribute("data-highlighted", "false");
    expect(useWorkspaceStore.getState().workspaces[0].panes.map((pane) => pane.id)).toEqual([
      "pane-left",
      "pane-right",
    ]);
  });

  it("shows minimap with correct proportions for complex layout", async () => {
    // 3-pane layout: top full-width, bottom-left, bottom-right
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "pane-top",
              x: 0,
              y: 0,
              w: 1,
              h: 0.6,
              layers: [{ id: "pane-top", view: { type: "TerminalView", profile: "WSL" } }],
              activeLayerId: "pane-top",
            },
            {
              id: "pane-bl",
              x: 0,
              y: 0.6,
              w: 0.5,
              h: 0.4,
              layers: [{ id: "pane-bl", view: { type: "TerminalView", profile: "PowerShell" } }],
              activeLayerId: "pane-bl",
            },
            {
              id: "pane-br",
              x: 0.5,
              y: 0.6,
              w: 0.5,
              h: 0.4,
              layers: [{ id: "pane-br", view: { type: "MemoView" } }],
              activeLayerId: "pane-br",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-pane-top",
      profile: "WSL",
      syncGroup: "Default",
      workspaceId: "ws-default",
      label: "WSL",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-pane-bl",
      profile: "PowerShell",
      syncGroup: "Default",
      workspaceId: "ws-default",
      label: "PS",
    });

    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      // Minimap for bottom-left terminal should show all 3 panes, highlight index 1
      const minimap = screen.getByTestId("pane-minimap-terminal-pane-bl");
      const svg = minimap.querySelector("svg")!;
      const rects = svg.querySelectorAll("rect[data-pane-index]");
      expect(rects).toHaveLength(3);
      expect(rects[0].getAttribute("data-highlighted")).toBe("false"); // top pane
      expect(rects[1].getAttribute("data-highlighted")).toBe("true"); // bottom-left (this terminal)
      expect(rects[2].getAttribute("data-highlighted")).toBe("false"); // bottom-right (browser)
    });
  });

  it("shows close button on workspace items when hovered and multiple exist", () => {
    useWorkspaceStore.getState().addWorkspace("Second", "default-layout");
    render(<WorkspaceSelectorView />);

    const item = screen.getByTestId("workspace-item-ws-default");
    fireEvent.mouseEnter(item);
    expect(screen.getByTestId("workspace-close-ws-default")).toBeInTheDocument();
  });

  it("does not show close button when only one workspace exists", () => {
    render(<WorkspaceSelectorView />);
    const item = screen.getByTestId("workspace-item-ws-default");
    fireEvent.mouseEnter(item);
    expect(screen.queryByTestId(/^workspace-close-/)).not.toBeInTheDocument();
  });

  it("starts the undo grace period on the first close click even with confirmation enabled", () => {
    useWorkspaceStore.getState().addWorkspace("Second", "default-layout");
    render(<WorkspaceSelectorView />);

    const ws2 = useWorkspaceStore.getState().workspaces[1];
    const item = screen.getByTestId(`workspace-item-${ws2.id}`);
    fireEvent.mouseEnter(item);
    const closeButton = screen.getByTestId(`workspace-close-${ws2.id}`);
    fireEvent.click(closeButton);

    expect(useWorkspaceStore.getState().workspaces).toHaveLength(2);
    expect(useWorkspaceStore.getState().pendingWorkspaceCloses.map((item) => item.id)).toEqual([
      ws2.id,
    ]);
    expect(screen.queryByTestId(`workspace-close-${ws2.id}`)).not.toBeInTheDocument();
    const toast = screen.getByRole("status");
    expect(toast).toHaveTextContent("Second");
    expect(toast.closest(".undo-snackbar-stack")).toBeInTheDocument();
    expect(toast.closest("[data-testid=workspace-selector]")).toBeInTheDocument();
  });

  it("starts the undo grace period on the first close click when confirmation is disabled", () => {
    useSettingsStore.getState().setConfirmDestructiveActions(false);
    useWorkspaceStore.getState().addWorkspace("Second", "default-layout");
    render(<WorkspaceSelectorView />);

    const ws2 = useWorkspaceStore.getState().workspaces[1];
    fireEvent.mouseEnter(screen.getByTestId(`workspace-item-${ws2.id}`));
    fireEvent.click(screen.getByTestId(`workspace-close-${ws2.id}`));

    expect(useWorkspaceStore.getState().workspaces).toHaveLength(2);
    expect(useWorkspaceStore.getState().pendingWorkspaceCloses.map((item) => item.id)).toEqual([
      ws2.id,
    ]);
  });

  it("switches to another workspace when active workspace is closed", () => {
    useWorkspaceStore.getState().addWorkspace("Second", "default-layout");
    const ws2 = useWorkspaceStore.getState().workspaces[1];
    useWorkspaceStore.getState().setActiveWorkspace(ws2.id);
    render(<WorkspaceSelectorView />);

    const item = screen.getByTestId(`workspace-item-${ws2.id}`);
    fireEvent.mouseEnter(item);
    const closeButton = screen.getByTestId(`workspace-close-${ws2.id}`);
    fireEvent.click(closeButton);

    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("ws-default");
  });

  it("close button click does not trigger workspace selection", () => {
    useWorkspaceStore.getState().addWorkspace("Second", "default-layout");
    const ws2 = useWorkspaceStore.getState().workspaces[1];
    render(<WorkspaceSelectorView />);

    const item = screen.getByTestId(`workspace-item-${ws2.id}`);
    fireEvent.mouseEnter(item);
    const closeButton = screen.getByTestId(`workspace-close-${ws2.id}`);
    fireEvent.click(closeButton);
    expect(useWorkspaceStore.getState().workspaces).toHaveLength(2);
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("ws-default");
  });

  it("does not show dock terminal last command in active workspace summary", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "p1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "p1", view: { type: "TerminalView", profile: "PowerShell" } }],
              activeLayerId: "p1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    // Workspace terminal with old command
    useTerminalStore.getState().registerInstance({
      id: "terminal-p1",
      profile: "PowerShell",
      syncGroup: "Default",
      workspaceId: "ws-default",
    });
    useTerminalStore.getState().updateInstanceInfo("terminal-p1", {
      lastCommand: "npm test",
      lastExitCode: 0,
      lastCommandAt: Date.now() - 60000,
    });
    // Dock terminal with newer command (should NOT appear in workspace summary)
    useTerminalStore.getState().registerInstance({
      id: "terminal-dock-bottom",
      profile: "WSL",
      syncGroup: "Default",
      workspaceId: "",
    });
    useTerminalStore.getState().updateInstanceInfo("terminal-dock-bottom", {
      lastCommand: "cargo build",
      lastExitCode: 1,
      lastCommandAt: Date.now(),
    });

    observeTerminalTask("terminal-p1", { state: "ended", result: "success" });
    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      // Should show workspace terminal's command, not dock's
      expect(screen.getByText(/npm test/)).toBeInTheDocument();
      expect(screen.queryByText(/cargo build/)).not.toBeInTheDocument();
      const badge = screen.getByTestId("pane-cmd-badge-terminal-p1");
      expect(badge.querySelector('[data-status-icon="success"]')).toBeInTheDocument();
      expect(badge).not.toHaveTextContent("✓");
    });
  });

  it("does not render the workspace-level aggregate status row", () => {
    render(<WorkspaceSelectorView />);
    const item = screen.getByTestId("workspace-item-ws-default");
    expect(item.querySelector("[data-testid='ws-row-1-ws-default']")).toBeInTheDocument();
    expect(item.querySelector("[data-testid='ws-row-2-ws-default']")).toBeInTheDocument();
    expect(item.querySelector("[data-testid='ws-row-3-ws-default']")).not.toBeInTheDocument();
  });

  it("workspace index number has shortcut tooltip", () => {
    render(<WorkspaceSelectorView />);
    const item = screen.getByTestId("workspace-item-ws-default");
    const indexSpan = item.querySelector("[title='Ctrl+Alt+1']");
    expect(indexSpan).toBeInTheDocument();
    expect(indexSpan).toHaveTextContent("1");
  });

  it("workspace index number is bright (visible) for active workspace", () => {
    render(<WorkspaceSelectorView />);
    const item = screen.getByTestId("workspace-item-ws-default");
    const indexSpan = item.querySelector("[title='Ctrl+Alt+1']") as HTMLElement;
    expect(indexSpan.style.color).toBe("var(--accent)");
    expect(indexSpan.style.opacity).toBe("0.9");
  });

  it("layout card shows 'default' label on first layout", () => {
    render(<WorkspaceSelectorView />);
    expect(screen.getByText("default")).toBeInTheDocument();
  });

  it("layout card does not show pane count text", () => {
    render(<WorkspaceSelectorView />);
    expect(screen.queryByText("1 pane")).not.toBeInTheDocument();
  });

  // -- Layout management --

  it("shows menu button on layout card hover", async () => {
    const user = userEvent.setup();
    render(<WorkspaceSelectorView />);

    const card = screen.getByTestId("layout-card-default-layout");
    await user.hover(card);
    expect(screen.getByTestId("layout-menu-default-layout")).toBeInTheDocument();
  });

  it("double-clicking workspace name opens the inline rename overlay (#339)", () => {
    // #339: no native window.prompt — opens the in-app rename overlay seeded
    // with the workspace's id and current name.
    const promptSpy = vi.spyOn(window, "prompt");
    render(<WorkspaceSelectorView />);
    const nameEl = screen.getByTestId("workspace-name-ws-default");
    fireEvent.doubleClick(nameEl);
    expect(promptSpy).not.toHaveBeenCalled();
    const s = useRenameWorkspaceStore.getState();
    expect(s.targetId).toBe("ws-default");
    expect(s.currentName).toBe("Default");
    promptSpy.mockRestore();
  });

  it("clicking the rename button opens the inline rename overlay (#339)", async () => {
    const promptSpy = vi.spyOn(window, "prompt");
    const user = userEvent.setup();
    render(<WorkspaceSelectorView />);
    const item = screen.getByTestId("workspace-item-ws-default");
    await user.hover(item);
    fireEvent.click(screen.getByTestId("workspace-rename-ws-default"));
    expect(promptSpy).not.toHaveBeenCalled();
    expect(useRenameWorkspaceStore.getState().targetId).toBe("ws-default");
    promptSpy.mockRestore();
  });

  it("double-clicking workspace name does not trigger workspace select", () => {
    // Add a second workspace so we can check that double-clicking name on a non-active ws doesn't switch
    useWorkspaceStore.getState().addWorkspace("Second", "default-layout");
    const workspaces = useWorkspaceStore.getState().workspaces;
    const ws2 = workspaces[workspaces.length - 1];
    render(<WorkspaceSelectorView />);
    const nameEl = screen.getByTestId(`workspace-name-${ws2.id}`);
    fireEvent.doubleClick(nameEl);
    // Active workspace should still be the first one
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("ws-default");
  });

  it("renameLayout changes layout name in store", () => {
    useWorkspaceStore.getState().renameLayout("default-layout", "My Layout");
    expect(useWorkspaceStore.getState().layouts[0].name).toBe("My Layout");
  });

  it("duplicateLayout creates a copy", () => {
    useWorkspaceStore.getState().duplicateLayout("default-layout", "Copy");
    const layouts = useWorkspaceStore.getState().layouts;
    expect(layouts).toHaveLength(2);
    expect(layouts[1].name).toBe("Copy");
  });

  it("removeLayout removes layout and reassigns workspaces", () => {
    useWorkspaceStore.getState().exportAsNewLayout("Extra");
    expect(useWorkspaceStore.getState().layouts).toHaveLength(2);

    const extraId = useWorkspaceStore.getState().layouts[1].id;
    useWorkspaceStore.getState().removeLayout(extraId);
    expect(useWorkspaceStore.getState().layouts).toHaveLength(1);
  });

  it("setDefaultLayout moves layout to first position", () => {
    useWorkspaceStore.getState().exportAsNewLayout("NewDefault");
    const newId = useWorkspaceStore.getState().layouts[1].id;

    useWorkspaceStore.getState().setDefaultLayout(newId);
    expect(useWorkspaceStore.getState().layouts[0].id).toBe(newId);
  });

  // -- Pane-level notification badge --

  it("shows notification border on pane command icon when pane has unread notifications", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "p1",
              x: 0,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "p1", view: { type: "TerminalView", profile: "WSL" } }],
              activeLayerId: "p1",
            },
            {
              id: "p2",
              x: 0.5,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "p2", view: { type: "TerminalView", profile: "PowerShell" } }],
              activeLayerId: "p2",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p1",
      profile: "WSL",
      syncGroup: "Default",
      workspaceId: "ws-default",
      label: "WSL",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p2",
      profile: "PowerShell",
      syncGroup: "Default",
      workspaceId: "ws-default",
      label: "PS",
    });
    useTerminalStore.getState().updateInstanceInfo("terminal-p1", {
      lastCommand: "npm test",
      lastExitCode: 0,
      lastCommandAt: Date.now(),
    });
    useTerminalStore.getState().updateInstanceInfo("terminal-p2", {
      lastCommand: "cargo build",
      lastExitCode: 1,
      lastCommandAt: Date.now(),
    });
    // Add notification only for terminal-p1
    addUnreadNotification({
      terminalId: "terminal-p1",
      workspaceId: "ws-default",
      message: "Build complete",
    });

    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      // terminal-p1 should have notification badge border
      const badge1 = screen.getByTestId("pane-cmd-badge-terminal-p1");
      expect(badge1).toBeInTheDocument();
      expect(badge1.style.border).toContain("var(--accent)");

      // terminal-p2 should NOT have notification badge border
      const badge2 = screen.getByTestId("pane-cmd-badge-terminal-p2");
      expect(badge2.style.border).not.toContain("var(--accent)");
    });
  });

  it("shows one hourglass for output from an unconfirmed shell task", async () => {
    // Sleep prevention counts this terminal as busy (ADR-0114). If the row
    // stayed blank the UI would say idle while the machine is kept awake.
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "p1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "p1", view: { type: "TerminalView", profile: "WSL" } }],
              activeLayerId: "p1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p1",
      profile: "WSL",
      syncGroup: "Default",
      workspaceId: "ws-default",
      label: "WSL",
    });
    useTerminalStore.getState().updateInstanceInfo("terminal-p1", { outputActive: true });

    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      const badge = screen.getByTestId("pane-cmd-badge-terminal-p1");
      expect(badge.querySelector('[data-status-icon="working"]')).toBeInTheDocument();
      expect(badge.querySelectorAll("svg")).toHaveLength(1);
      expect(badge.querySelector('[aria-label="Output activity"]')).toBeNull();
      expect(badge).not.toHaveTextContent("⏳");
    });
  });

  it("shows notification border on idle icon for command with no exit code and notification", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "p1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "p1", view: { type: "TerminalView", profile: "WSL" } }],
              activeLayerId: "p1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p1",
      profile: "WSL",
      syncGroup: "Default",
      workspaceId: "ws-default",
      label: "WSL",
    });
    useTerminalStore.getState().updateInstanceInfo("terminal-p1", {
      lastCommand: "npm test",
      lastCommandAt: Date.now(),
    });
    addUnreadNotification({
      terminalId: "terminal-p1",
      workspaceId: "ws-default",
      message: "alert",
    });

    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      const badge = screen.getByTestId("pane-cmd-badge-terminal-p1");
      expect(badge).toBeInTheDocument();
      expect(badge.querySelector('[data-status-icon="unknown"]')).toBeInTheDocument();
      expect(badge).not.toHaveTextContent("—");
      expect(badge.style.border).toContain("var(--accent)");
    });
  });

  it("shows standalone notification dot when no command status but notification exists", async () => {
    // When there's no command icon, the notification badge should still appear
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "p1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "p1", view: { type: "TerminalView", profile: "WSL" } }],
              activeLayerId: "p1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p1",
      profile: "WSL",
      syncGroup: "Default",
      workspaceId: "ws-default",
      label: "WSL",
    });
    // No command but notification exists
    addUnreadNotification({
      terminalId: "terminal-p1",
      workspaceId: "ws-default",
      message: "alert",
    });

    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      // There's no command icon, so we show a standalone notification dot
      const badge = screen.getByTestId("pane-cmd-badge-terminal-p1");
      expect(badge).toBeInTheDocument();
    });
  });

  it("hides minimap when workspaceDisplay.minimap is false", async () => {
    useSettingsStore.setState({
      ...useSettingsStore.getState(),
      workspaceSelector: {
        ...useSettingsStore.getState().workspaceSelector,
        display: { ...useSettingsStore.getState().workspaceSelector.display, minimap: false },
      },
    });
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Test",
          panes: [
            {
              id: "p1",
              x: 0,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "p1", view: { type: "TerminalView", profile: "PowerShell" } }],
              activeLayerId: "p1",
            },
            {
              id: "p2",
              x: 0.5,
              y: 0,
              w: 0.5,
              h: 1,
              layers: [{ id: "p2", view: { type: "TerminalView", profile: "WSL" } }],
              activeLayerId: "p2",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p1",
      profile: "PowerShell",
      syncGroup: "Test",
      workspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p2",
      profile: "WSL",
      syncGroup: "Test",
      workspaceId: "ws-default",
    });

    render(<WorkspaceSelectorView />);

    // Even after data loads, minimaps should be hidden
    expect(screen.queryByTestId("pane-minimap-terminal-p1")).not.toBeInTheDocument();
    expect(screen.queryByTestId("pane-minimap-terminal-p2")).not.toBeInTheDocument();
  });

  it("hides activity when workspaceDisplay.activity is false", async () => {
    useSettingsStore.setState({
      ...useSettingsStore.getState(),
      workspaceSelector: {
        ...useSettingsStore.getState().workspaceSelector,
        display: { ...useSettingsStore.getState().workspaceSelector.display, activity: false },
      },
    });
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Test",
          panes: [
            {
              id: "p1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "p1", view: { type: "TerminalView", profile: "PowerShell" } }],
              activeLayerId: "p1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p1",
      profile: "PowerShell",
      syncGroup: "Test",
      workspaceId: "ws-default",
    });

    render(<WorkspaceSelectorView />);

    expect(screen.queryByTestId("terminal-activity-terminal-p1")).not.toBeInTheDocument();
  });

  describe("drag and drop reorder", () => {
    beforeEach(() => {
      // Set up 3 workspaces
      useWorkspaceStore.setState({
        layouts: [
          { id: "layout-1", name: "L", panes: [{ x: 0, y: 0, w: 1, h: 1, viewType: "EmptyView" }] },
        ],
        workspaces: [
          {
            id: "ws-1",
            name: "WS1",
            panes: [
              {
                id: "p1",
                x: 0,
                y: 0,
                w: 1,
                h: 1,
                layers: [{ id: "p1", view: { type: "EmptyView" } }],
                activeLayerId: "p1",
              },
            ],
          },
          {
            id: "ws-2",
            name: "WS2",
            panes: [
              {
                id: "p2",
                x: 0,
                y: 0,
                w: 1,
                h: 1,
                layers: [{ id: "p2", view: { type: "EmptyView" } }],
                activeLayerId: "p2",
              },
            ],
          },
          {
            id: "ws-3",
            name: "WS3",
            panes: [
              {
                id: "p3",
                x: 0,
                y: 0,
                w: 1,
                h: 1,
                layers: [{ id: "p3", view: { type: "EmptyView" } }],
                activeLayerId: "p3",
              },
            ],
          },
        ],
        activeWorkspaceId: "ws-1",
      });
    });

    it("workspace items have draggable attribute in manual sort mode", () => {
      useSettingsStore.getState().setWorkspaceSelector({ sortOrder: "manual" });
      render(<WorkspaceSelectorView />);
      const item = screen.getByTestId("workspace-item-ws-1");
      expect(item).toHaveAttribute("draggable", "true");
    });

    it("workspace items are not draggable in notification sort mode", () => {
      useSettingsStore.getState().setWorkspaceSelector({ sortOrder: "notification" });
      render(<WorkspaceSelectorView />);
      const item = screen.getByTestId("workspace-item-ws-1");
      expect(item).toHaveAttribute("draggable", "false");
    });

    it("fires reorderWorkspaces on drag-drop and verifies order", () => {
      useSettingsStore.getState().setWorkspaceSelector({ sortOrder: "manual" });
      render(<WorkspaceSelectorView />);

      const item1 = screen.getByTestId("workspace-item-ws-1");
      const item3 = screen.getByTestId("workspace-item-ws-3");

      // Simulate drag ws-1 onto ws-3 (jsdom getBoundingClientRect returns 0s,
      // so clientY=0 < top=0 + height=0/2 is false → position="bottom")
      fireEvent.dragStart(item1, { dataTransfer: { setData: vi.fn(), effectAllowed: "" } });
      fireEvent.dragOver(item3, { dataTransfer: { dropEffect: "" }, preventDefault: vi.fn() });
      fireEvent.drop(item3, { dataTransfer: { getData: () => "ws-1" }, preventDefault: vi.fn() });

      // position="bottom" → display order: [ws-2, ws-3, ws-1]
      // workspaces array is NOT modified — only display order changes
      const { workspaceDisplayOrder } = useWorkspaceStore.getState();
      expect(workspaceDisplayOrder).toEqual(["ws-2", "ws-3", "ws-1"]);
    });
  });

  describe("notification sort order", () => {
    beforeEach(() => {
      useWorkspaceStore.setState({
        layouts: [
          { id: "layout-1", name: "L", panes: [{ x: 0, y: 0, w: 1, h: 1, viewType: "EmptyView" }] },
        ],
        workspaces: [
          {
            id: "ws-1",
            name: "WS1",
            panes: [
              {
                id: "p1",
                x: 0,
                y: 0,
                w: 1,
                h: 1,
                layers: [{ id: "p1", view: { type: "EmptyView" } }],
                activeLayerId: "p1",
              },
            ],
          },
          {
            id: "ws-2",
            name: "WS2",
            panes: [
              {
                id: "p2",
                x: 0,
                y: 0,
                w: 1,
                h: 1,
                layers: [{ id: "p2", view: { type: "EmptyView" } }],
                activeLayerId: "p2",
              },
            ],
          },
          {
            id: "ws-3",
            name: "WS3",
            panes: [
              {
                id: "p3",
                x: 0,
                y: 0,
                w: 1,
                h: 1,
                layers: [{ id: "p3", view: { type: "EmptyView" } }],
                activeLayerId: "p3",
              },
            ],
          },
        ],
        activeWorkspaceId: "ws-1",
      });
      useSettingsStore.getState().setWorkspaceSelector({ sortOrder: "notification" });
    });

    it("preserves original array order when no workspaces have notifications", () => {
      render(<WorkspaceSelectorView />);
      const items = screen.getAllByTestId(/^workspace-item-ws-/);
      expect(items.map((el) => el.getAttribute("data-testid"))).toEqual([
        "workspace-item-ws-1",
        "workspace-item-ws-2",
        "workspace-item-ws-3",
      ]);
    });

    it("sorts workspace with unread notification to top", () => {
      useNotificationStore.setState({
        notifications: [
          {
            id: "n1",
            terminalId: "t1",
            workspaceId: "ws-3",
            message: "test",
            level: "info",
            createdAt: Date.now(),
            readAt: null,
          },
        ],
      });
      render(<WorkspaceSelectorView />);
      const items = screen.getAllByTestId(/^workspace-item-ws-/);
      expect(items[0].getAttribute("data-testid")).toBe("workspace-item-ws-3");
    });
  });

  describe("sort order toggle", () => {
    it("renders sort toggle button", () => {
      render(<WorkspaceSelectorView />);
      expect(screen.getByTestId("sort-order-toggle")).toBeInTheDocument();
    });

    it("clicking sort toggle switches between manual and notification", async () => {
      const user = userEvent.setup();
      render(<WorkspaceSelectorView />);

      expect(useSettingsStore.getState().workspaceSelector.sortOrder).toBe("manual");

      const toggle = screen.getByTestId("sort-order-toggle");
      await user.click(toggle);
      expect(useSettingsStore.getState().workspaceSelector.sortOrder).toBe("notification");

      await user.click(toggle);
      expect(useSettingsStore.getState().workspaceSelector.sortOrder).toBe("manual");
    });
  });

  it("falls back to lastCwd from settings when backend has no CWD yet", async () => {
    // Simulate app restart: pane has lastCwd but terminal hasn't emitted OSC 7 yet
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "pane-fb1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [
                {
                  id: "pane-fb1",
                  view: {
                    type: "TerminalView",
                    profile: "WSL",
                    lastCwd: "/home/user/myproject",
                  },
                },
              ],
              activeLayerId: "pane-fb1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    // Register terminal instance WITHOUT cwd (shell hasn't started yet)
    useTerminalStore.getState().registerInstance({
      id: "terminal-pane-fb1",
      profile: "WSL",
      syncGroup: "Default",
      workspaceId: "ws-default",
      label: "WSL",
    });

    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      expect(screen.getByText("~/myproject")).toBeInTheDocument();
    });
  });

  it("shows lastCwd even when backend session does not exist yet", async () => {
    // Simulate very early app startup: no terminal session at all in the backend
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "pane-nosession",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [
                {
                  id: "pane-nosession",
                  view: {
                    type: "TerminalView",
                    profile: "WSL",
                    lastCwd: "/home/user/earlystart",
                  },
                },
              ],
              activeLayerId: "pane-nosession",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    // Do NOT register any terminal instance — simulates no backend session

    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      expect(screen.getByText("~/earlystart")).toBeInTheDocument();
    });
  });

  it("shows lastCwd with defaultProfile fallback for panes without explicit profile", async () => {
    // PowerShell pane without explicit profile (uses defaultProfile)
    useSettingsStore.getState().loadFromSettings({ defaultProfile: "PowerShell", profiles: [] });
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "pane-noexplicit",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [
                {
                  id: "pane-noexplicit",
                  view: {
                    type: "TerminalView",
                    // No explicit profile — should use defaultProfile "PowerShell"
                    lastCwd: "/mnt/c/Users/kochul/Projects",
                  },
                },
              ],
              activeLayerId: "pane-noexplicit",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });

    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      // Should convert /mnt/c/Users/kochul/Projects → C:\Users\kochul\Projects → ~/Projects
      expect(screen.getByText("~/Projects")).toBeInTheDocument();
    });
  });

  it("displays PowerShell CWD as Windows path instead of /mnt/...", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "pane-ps1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "pane-ps1", view: { type: "TerminalView", profile: "PowerShell" } }],
              activeLayerId: "pane-ps1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-pane-ps1",
      profile: "PowerShell",
      syncGroup: "Default",
      workspaceId: "ws-default",
      label: "PS",
    });
    useTerminalStore.getState().updateInstanceInfo("terminal-pane-ps1", {
      cwd: "/mnt/c/Users/kochul/Projects",
    });

    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      // Should show as Windows path, not /mnt/c/...
      expect(screen.getByText("~/Projects")).toBeInTheDocument();
    });
  });

  it("does NOT convert /mnt/ path for WSL terminals", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-default",
          name: "Default",
          panes: [
            {
              id: "pane-wsl1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "pane-wsl1", view: { type: "TerminalView", profile: "WSL" } }],
              activeLayerId: "pane-wsl1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-default",
    });
    useTerminalStore.getState().registerInstance({
      id: "terminal-pane-wsl1",
      profile: "WSL",
      syncGroup: "Default",
      workspaceId: "ws-default",
      label: "WSL",
    });
    useTerminalStore.getState().updateInstanceInfo("terminal-pane-wsl1", {
      cwd: "/mnt/c/Users/kochul",
    });

    render(<WorkspaceSelectorView />);

    await waitFor(() => {
      // WSL should keep the /mnt/ path format
      expect(screen.getByText("/mnt/c/Users/kochul")).toBeInTheDocument();
    });
  });

  it("displays IssueReporterView pane with proper label instead of ---", () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-issue",
          name: "Issue WS",
          panes: [
            {
              id: "pane-issue1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "pane-issue1", view: { type: "IssueReporterView" } }],
              activeLayerId: "pane-issue1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-issue",
    });

    render(<WorkspaceSelectorView />);

    // Should NOT show "---" (the Empty abbreviation)
    const wsRow = screen.getByTestId("ws-row-2-ws-issue");
    expect(wsRow.textContent).not.toBe("---");
    // Should show a meaningful label for IssueReporterView
    expect(wsRow.textContent).toContain("ISS");
  });

  it("displays MemoView pane with proper label instead of ---", () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-memo",
          name: "Memo WS",
          panes: [
            {
              id: "pane-memo1",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "pane-memo1", view: { type: "MemoView" } }],
              activeLayerId: "pane-memo1",
            },
          ],
        },
      ],
      activeWorkspaceId: "ws-memo",
    });

    render(<WorkspaceSelectorView />);

    const wsRow = screen.getByTestId("ws-row-2-ws-memo");
    expect(wsRow.textContent).not.toBe("---");
    expect(wsRow.textContent).toContain("MEM");
  });

  // ======================= Hidden Items =======================

  describe("hidden items shelf (issue #459)", () => {
    beforeEach(() => {
      useWorkspaceStore.setState({
        workspaces: [
          {
            id: "ws-1",
            name: "Project A",
            panes: [
              {
                id: "pane-a",
                x: 0,
                y: 0,
                w: 0.5,
                h: 1,
                layers: [
                  {
                    id: "pane-a",
                    view: { type: "TerminalView", profile: "WSL", lastCwd: "~/server" },
                  },
                ],
                activeLayerId: "pane-a",
              },
              {
                id: "pane-b",
                x: 0.5,
                y: 0,
                w: 0.5,
                h: 1,
                layers: [{ id: "pane-b", view: { type: "TerminalView", profile: "PS" } }],
                activeLayerId: "pane-b",
              },
            ],
          },
          {
            id: "ws-2",
            name: "Project B",
            panes: [
              {
                id: "p2",
                x: 0,
                y: 0,
                w: 1,
                h: 1,
                layers: [{ id: "p2", view: { type: "MemoView" } }],
                activeLayerId: "p2",
              },
            ],
          },
          {
            id: "ws-3",
            name: "Project C",
            panes: [
              {
                id: "p3",
                x: 0,
                y: 0,
                w: 1,
                h: 1,
                layers: [{ id: "p3", view: { type: "EmptyView" } }],
                activeLayerId: "p3",
              },
            ],
          },
        ],
        activeWorkspaceId: "ws-1",
        workspaceDisplayOrder: ["ws-1", "ws-2", "ws-3"],
      });
      useTerminalStore.setState({
        instances: [
          {
            id: "terminal-pane-a",
            profile: "WSL",
            syncGroup: "ws-1",
            workspaceId: "ws-1",
            label: "WSL",
            cwd: "~/server",
            lastActivityAt: 0,
            isFocused: true,
          },
          {
            id: "terminal-pane-b",
            profile: "PS",
            syncGroup: "ws-1",
            workspaceId: "ws-1",
            label: "PS",
            lastActivityAt: 0,
            isFocused: false,
          },
        ],
      });
      useGridStore.setState({ focusedPaneIndex: 0 });
    });

    it("removes the global hide-mode button", () => {
      render(<WorkspaceSelectorView />);
      expect(screen.queryByTestId("hide-mode-toggle")).not.toBeInTheDocument();
    });

    it("offers two-step workspace hide actions but no per-row pane hide button", () => {
      render(<WorkspaceSelectorView />);
      fireEvent.mouseEnter(screen.getByTestId("workspace-item-ws-1"));
      expect(screen.getByTestId("workspace-hide-ws-1")).toHaveAttribute(
        "aria-label",
        "Hide and move to the next workspace",
      );

      fireEvent.mouseEnter(screen.getByTestId("workspace-item-ws-2"));
      expect(screen.getByTestId("workspace-hide-ws-2")).toHaveAttribute(
        "aria-label",
        "Hide from list",
      );

      // Pane hiding is controlled from each pane's control bar (ADR-0035),
      // not from the selector rows.
      fireEvent.mouseEnter(screen.getByTestId("pane-row-pane-a"));
      expect(screen.queryByTestId("pane-hide-pane-a")).not.toBeInTheDocument();
    });

    it("renders only visible workspace and pane rows after hiding", () => {
      useUiStore.getState().setWorkspaceHidden("ws-2", true);
      useUiStore.getState().setPaneHidden("pane-a", true);
      render(<WorkspaceSelectorView />);

      expect(screen.queryByTestId("workspace-item-ws-2")).not.toBeInTheDocument();
      expect(screen.queryByTestId("pane-row-pane-a")).not.toBeInTheDocument();
      expect(screen.getByTestId("workspace-item-ws-1")).toBeInTheDocument();
      expect(screen.getByTestId("pane-row-pane-b")).toBeInTheDocument();
    });

    it("counts only valid hidden workspaces in the chip and ignores panes and stale IDs", () => {
      useUiStore.setState({
        hiddenWorkspaceIds: new Set(["ws-2", "ws-stale"]),
        hiddenPaneIds: new Set(["pane-a", "pane-stale"]),
      });
      render(<WorkspaceSelectorView />);

      const chip = screen.getByTestId("hidden-items-chip");
      expect(chip).toHaveTextContent("Hidden 1");
      expect(chip).toHaveAttribute("aria-expanded", "false");
      expect(chip).toHaveAttribute("aria-controls", "hidden-items-shelf");
    });

    it("hides the chip when only panes are hidden", () => {
      useUiStore.getState().setPaneHidden("pane-a", true);
      render(<WorkspaceSelectorView />);
      expect(screen.queryByTestId("hidden-items-chip")).not.toBeInTheDocument();
    });

    it("lists hidden workspaces only — never hidden panes", () => {
      useUiStore.getState().setWorkspaceHidden("ws-2", true);
      useUiStore.getState().setPaneHidden("p2", true);
      useUiStore.getState().setPaneHidden("pane-a", true);
      useUiStore.getState().setHiddenShelfOpen(true);
      render(<WorkspaceSelectorView />);

      expect(screen.getByTestId("hidden-items-shelf")).toBeInTheDocument();
      expect(screen.getByTestId("hidden-workspace-ws-2")).toBeInTheDocument();
      expect(screen.getByTestId("hidden-workspace-ws-2")).not.toHaveTextContent(
        "individually hidden",
      );
      expect(screen.queryByTestId("hidden-pane-p2")).not.toBeInTheDocument();
      expect(screen.queryByTestId("hidden-pane-pane-a")).not.toBeInTheDocument();
      expect(screen.getByTestId("hidden-items-chip")).toHaveTextContent("Hidden 1");
    });

    it("opens the shelf directly under the header chip, above the workspace list", () => {
      useUiStore.getState().setWorkspaceHidden("ws-2", true);
      useUiStore.getState().setHiddenShelfOpen(true);
      render(<WorkspaceSelectorView />);

      const chip = screen.getByTestId("hidden-items-chip");
      const shelf = screen.getByTestId("hidden-items-shelf");
      const list = screen.getByTestId("workspace-list");
      // chip < shelf < workspace list in document order.
      expect(chip.compareDocumentPosition(shelf) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(shelf.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("restores a workspace without changing the active workspace via the eye button", () => {
      useUiStore.getState().setWorkspaceHidden("ws-2", true);
      useUiStore.getState().setHiddenShelfOpen(true);
      render(<WorkspaceSelectorView />);

      fireEvent.click(screen.getByTestId("hidden-workspace-show-only-ws-2"));
      expect(useUiStore.getState().hiddenWorkspaceIds.has("ws-2")).toBe(false);
      expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("ws-1");
    });

    it("restores and opens a workspace through the row primary action", () => {
      useUiStore.getState().setWorkspaceHidden("ws-2", true);
      useUiStore.getState().setHiddenShelfOpen(true);
      render(<WorkspaceSelectorView />);

      fireEvent.click(screen.getByTestId("hidden-workspace-primary-ws-2"));
      expect(useUiStore.getState().hiddenWorkspaceIds.has("ws-2")).toBe(false);
      expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("ws-2");
    });

    it("closes the shelf after restoring and opening while other workspaces remain hidden", () => {
      useUiStore.getState().setWorkspaceHidden("ws-2", true);
      useUiStore.getState().setWorkspaceHidden("ws-3", true);
      useUiStore.getState().setHiddenShelfOpen(true);
      render(<WorkspaceSelectorView />);

      fireEvent.click(screen.getByTestId("hidden-workspace-primary-ws-2"));

      expect(useUiStore.getState().hiddenWorkspaceIds).toEqual(new Set(["ws-3"]));
      expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("ws-2");
      expect(useUiStore.getState().hiddenShelfOpen).toBe(false);
      expect(screen.queryByTestId("hidden-items-shelf")).not.toBeInTheDocument();
    });

    it("closes a hidden workspace from the shelf without opening or showing it", () => {
      useUiStore.getState().setWorkspaceHidden("ws-2", true);
      useUiStore.getState().setWorkspaceHidden("ws-3", true);
      useUiStore.getState().setHiddenShelfOpen(true);
      render(<WorkspaceSelectorView />);

      const closeButton = screen.getByTestId("hidden-workspace-close-ws-2");
      expect(closeButton).toHaveAccessibleName("Close Project B without opening it");
      fireEvent.click(closeButton);

      // Single activation starts the host-owned undo grace (ADR-0354); the
      // workspace is neither removed yet, nor opened, nor shown again.
      expect(useWorkspaceStore.getState().pendingWorkspaceCloses.map((p) => p.id)).toEqual([
        "ws-2",
      ]);
      expect(useWorkspaceStore.getState().workspaces.some((ws) => ws.id === "ws-2")).toBe(true);
      expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("ws-1");
      expect(useUiStore.getState().hiddenWorkspaceIds.has("ws-2")).toBe(true);
      expect(screen.queryByTestId("hidden-workspace-ws-2")).not.toBeInTheDocument();
      expect(screen.queryByTestId("workspace-item-ws-2")).not.toBeInTheDocument();
      expect(screen.getByTestId("hidden-items-chip")).toHaveTextContent("Hidden 1");
      expect(screen.getByRole("status")).toHaveTextContent("Closing Project B");
    });

    it("restoring a close started from the shelf returns the workspace to the shelf, still hidden", () => {
      useUiStore.getState().setWorkspaceHidden("ws-2", true);
      useUiStore.getState().setHiddenShelfOpen(true);
      render(<WorkspaceSelectorView />);

      fireEvent.click(screen.getByTestId("hidden-workspace-close-ws-2"));
      expect(screen.queryByTestId("hidden-items-chip")).not.toBeInTheDocument();

      fireEvent.click(screen.getByTestId("undo-snackbar-action"));

      expect(useWorkspaceStore.getState().pendingWorkspaceCloses).toHaveLength(0);
      expect(useUiStore.getState().hiddenWorkspaceIds.has("ws-2")).toBe(true);
      expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("ws-1");
      expect(screen.getByTestId("hidden-workspace-ws-2")).toBeInTheDocument();
      expect(screen.queryByTestId("workspace-item-ws-2")).not.toBeInTheDocument();
    });

    it("show all during a pending close keeps the closing workspace hidden for its restore", () => {
      useUiStore.getState().setWorkspaceHidden("ws-2", true);
      useUiStore.getState().setWorkspaceHidden("ws-3", true);
      useUiStore.getState().setHiddenShelfOpen(true);
      render(<WorkspaceSelectorView />);

      fireEvent.click(screen.getByTestId("hidden-workspace-close-ws-2"));
      fireEvent.click(screen.getByTestId("hidden-items-restore-all"));

      expect(useUiStore.getState().hiddenWorkspaceIds).toEqual(new Set(["ws-2"]));
      fireEvent.click(screen.getByTestId("undo-snackbar-action"));
      expect(useUiStore.getState().hiddenWorkspaceIds.has("ws-2")).toBe(true);
      expect(screen.queryByTestId("workspace-item-ws-2")).not.toBeInTheDocument();
      expect(screen.getByTestId("workspace-item-ws-3")).toBeInTheDocument();
    });

    it("removes the hidden workspace when the close grace expires", () => {
      vi.useFakeTimers();
      try {
        useUiStore.getState().setWorkspaceHidden("ws-2", true);
        useUiStore.getState().setHiddenShelfOpen(true);
        render(<WorkspaceSelectorView />);

        fireEvent.click(screen.getByTestId("hidden-workspace-close-ws-2"));
        act(() => {
          vi.advanceTimersByTime(WORKSPACE_CLOSE_GRACE_MS);
        });

        expect(useWorkspaceStore.getState().workspaces.some((ws) => ws.id === "ws-2")).toBe(false);
        expect(useWorkspaceStore.getState().pendingWorkspaceCloses).toHaveLength(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it("moves keyboard focus into the workspace controls after closing the last hidden item", async () => {
      const user = userEvent.setup();
      useUiStore.getState().setWorkspaceHidden("ws-2", true);
      useUiStore.getState().setHiddenShelfOpen(true);
      render(<WorkspaceSelectorView />);

      screen.getByTestId("hidden-workspace-close-ws-2").focus();
      await user.keyboard("{Enter}");

      await waitFor(() => expect(screen.getByTestId("sort-order-toggle")).toHaveFocus());
      expect(screen.queryByTestId("hidden-items-shelf")).not.toBeInTheDocument();
    });

    it("provides distinct tooltips for primary and show-only restore actions", () => {
      useUiStore.getState().setWorkspaceHidden("ws-2", true);
      useUiStore.getState().setHiddenShelfOpen(true);
      render(<WorkspaceSelectorView />);

      expect(screen.getByTestId("hidden-workspace-primary-ws-2")).toHaveAttribute(
        "title",
        "Show again and open",
      );
      expect(screen.getByTestId("hidden-workspace-show-only-ws-2")).toHaveAttribute(
        "title",
        "Show only",
      );
    });

    it("does not open the shelf for hidden panes alone", () => {
      useUiStore.getState().setPaneHidden("p2", true);
      useUiStore.getState().setHiddenShelfOpen(true);
      render(<WorkspaceSelectorView />);
      expect(screen.queryByTestId("hidden-items-shelf")).not.toBeInTheDocument();
    });

    it("moves to the next visible workspace before hiding the active one", () => {
      render(<WorkspaceSelectorView />);
      fireEvent.mouseEnter(screen.getByTestId("workspace-item-ws-1"));
      const hideButton = screen.getByTestId("workspace-hide-ws-1");
      fireEvent.click(hideButton);

      expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("ws-1");
      expect(useUiStore.getState().hiddenWorkspaceIds.has("ws-1")).toBe(false);
      expect(hideButton).toHaveAttribute("data-confirming", "true");
      expect(hideButton).toHaveAccessibleName("Click again to hide Project A");

      fireEvent.click(hideButton);

      expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("ws-2");
      expect(useUiStore.getState().hiddenWorkspaceIds.has("ws-1")).toBe(true);
      expect(screen.queryByTestId("workspace-item-ws-1")).not.toBeInTheDocument();
    });

    it("hides on the first click when destructive confirmation is disabled", () => {
      useSettingsStore.getState().setConfirmDestructiveActions(false);
      render(<WorkspaceSelectorView />);
      fireEvent.mouseEnter(screen.getByTestId("workspace-item-ws-2"));
      fireEvent.click(screen.getByTestId("workspace-hide-ws-2"));

      expect(useUiStore.getState().hiddenWorkspaceIds.has("ws-2")).toBe(true);
    });

    it("disables hiding the last visible workspace", () => {
      useUiStore.getState().setWorkspaceHidden("ws-2", true);
      useUiStore.getState().setWorkspaceHidden("ws-3", true);
      render(<WorkspaceSelectorView />);
      fireEvent.mouseEnter(screen.getByTestId("workspace-item-ws-1"));

      const button = screen.getByTestId("workspace-hide-ws-1");
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute("title", "The last workspace cannot be hidden");
    });

    it("shows an undo snackbar for workspace hide and restores with a set action", () => {
      render(<WorkspaceSelectorView />);
      fireEvent.mouseEnter(screen.getByTestId("workspace-item-ws-2"));
      const hideButton = screen.getByTestId("workspace-hide-ws-2");
      fireEvent.click(hideButton);
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
      fireEvent.click(hideButton);

      expect(screen.getByRole("status")).toHaveTextContent("hidden from the list");
      fireEvent.click(screen.getByTestId("undo-snackbar-action"));
      expect(useUiStore.getState().hiddenWorkspaceIds.has("ws-2")).toBe(false);
    });

    it("숨김과 닫기 토스트는 selector 하단의 같은 스택과 모양을 사용한다", () => {
      render(<WorkspaceSelectorView />);
      fireEvent.mouseEnter(screen.getByTestId("workspace-item-ws-3"));
      fireEvent.click(screen.getByTestId("workspace-close-ws-3"));
      fireEvent.mouseEnter(screen.getByTestId("workspace-item-ws-2"));
      const hideButton = screen.getByTestId("workspace-hide-ws-2");
      fireEvent.click(hideButton);
      fireEvent.click(hideButton);
      const toasts = screen.getAllByRole("status");
      expect(toasts).toHaveLength(2);
      expect(toasts[0]).toHaveClass("undo-snackbar");
      expect(toasts[1]).toHaveClass("undo-snackbar");
      expect(toasts[0].parentElement).toBe(toasts[1].parentElement);
      expect(toasts[0].parentElement).toHaveClass("undo-snackbar-stack");
      expect(toasts[0].closest("[data-testid=workspace-selector]")).toBeInTheDocument();
    });

    it("restore all clears hidden workspaces and their evictions, leaving hidden panes alone", () => {
      useUiStore.getState().setWorkspaceHidden("ws-2", true);
      useUiStore.getState().setPaneHidden("pane-a", true);
      useUiStore.getState().setEvictedPaneIds(new Set(["p2"]));
      useUiStore.getState().setHiddenShelfOpen(true);
      render(<WorkspaceSelectorView />);

      fireEvent.click(screen.getByTestId("hidden-items-restore-all"));
      expect(useUiStore.getState().hiddenWorkspaceIds.size).toBe(0);
      // Individually-hidden panes stay hidden — they are controlled per pane.
      expect(useUiStore.getState().hiddenPaneIds.has("pane-a")).toBe(true);
      // ws-2's evicted pane is cleared by the workspace restore.
      expect(useUiStore.getState().evictedPaneIds.size).toBe(0);
      expect(screen.queryByTestId("hidden-items-shelf")).not.toBeInTheDocument();
    });

    it("returns focus to the chip when the shelf is explicitly closed", async () => {
      useUiStore.getState().setWorkspaceHidden("ws-2", true);
      render(<WorkspaceSelectorView />);
      const chip = screen.getByTestId("hidden-items-chip");
      fireEvent.click(chip);
      fireEvent.click(screen.getByTestId("hidden-items-close"));
      await waitFor(() => expect(chip).toHaveFocus());
    });

    it("moves focus to the next hidden row after a show-only restore", async () => {
      useUiStore.getState().setWorkspaceHidden("ws-2", true);
      useUiStore.getState().setWorkspaceHidden("ws-3", true);
      useUiStore.getState().setHiddenShelfOpen(true);
      render(<WorkspaceSelectorView />);

      const first = screen.getByTestId("hidden-workspace-show-only-ws-2");
      first.focus();
      fireEvent.click(first);
      await waitFor(() =>
        expect(screen.getByTestId("hidden-workspace-primary-ws-3")).toHaveFocus(),
      );
    });

    it.each([
      ["primary", "hidden-workspace-primary-ws-2"],
      ["show-only", "hidden-workspace-show-only-ws-2"],
    ])(
      "moves keyboard focus into the workspace controls after restoring the last item via %s",
      async (_, testId) => {
        const user = userEvent.setup();
        useUiStore.getState().setWorkspaceHidden("ws-2", true);
        useUiStore.getState().setHiddenShelfOpen(true);
        render(<WorkspaceSelectorView />);

        screen.getByTestId(testId).focus();
        await user.keyboard("{Enter}");

        await waitFor(() => expect(screen.getByTestId("sort-order-toggle")).toHaveFocus());
        expect(screen.queryByTestId("hidden-items-shelf")).not.toBeInTheDocument();
        expect(screen.queryByTestId("hidden-items-chip")).not.toBeInTheDocument();
      },
    );

    it("moves keyboard focus into the workspace controls after restoring all items", async () => {
      const user = userEvent.setup();
      useUiStore.getState().setWorkspaceHidden("ws-2", true);
      useUiStore.getState().setPaneHidden("pane-a", true);
      useUiStore.getState().setHiddenShelfOpen(true);
      render(<WorkspaceSelectorView />);

      screen.getByTestId("hidden-items-restore-all").focus();
      await user.keyboard("{Enter}");

      await waitFor(() => expect(screen.getByTestId("sort-order-toggle")).toHaveFocus());
      expect(screen.queryByTestId("hidden-items-shelf")).not.toBeInTheDocument();
      expect(screen.queryByTestId("hidden-items-chip")).not.toBeInTheDocument();
    });
  });

  // 드래그한 pane 을 워크스페이스 항목으로 드롭하면 그 워크스페이스로 이동한다 (issue #380).
  describe("pane drop onto workspace (issue #380)", () => {
    const PANE_DND_MIME = "application/x-laymux-pane";

    // jsdom dataTransfer 스텁: types/getData/dropEffect 지원.
    const makePaneDataTransfer = (paneId: string) => ({
      get types() {
        return Object.keys(this.data);
      },
      data: (paneId ? { [PANE_DND_MIME]: paneId } : {}) as Record<string, string>,
      getData(type: string) {
        return this.data[type] ?? "";
      },
      setData(type: string, val: string) {
        this.data[type] = val;
      },
      effectAllowed: "",
      dropEffect: "",
    });

    /** 워크스페이스를 단일 pane 으로 접는다(기본 레이아웃이 2분할이라 명시적 정규화 필요). */
    const collapseToSinglePane = (id: string) => {
      useWorkspaceStore.setState((state) => ({
        workspaces: state.workspaces.map((w) =>
          w.id === id ? { ...w, panes: [{ ...w.panes[0], x: 0, y: 0, w: 1, h: 1 }] } : w,
        ),
      }));
    };

    /** 활성 워크스페이스를 split(2 pane) 하고, 단일 pane 짜리 두 번째 워크스페이스를 추가한다. */
    const setup = () => {
      const srcId = useWorkspaceStore.getState().workspaces[0].id;
      useWorkspaceStore.getState().setActiveWorkspace(srcId);
      collapseToSinglePane(srcId);
      useWorkspaceStore.getState().splitPane(0, "vertical");
      useWorkspaceStore.getState().addWorkspace("Target", "default-layout");
      const tgtId = useWorkspaceStore.getState().workspaces[1].id;
      collapseToSinglePane(tgtId);
      return { srcId, tgtId };
    };

    it("moves the dragged pane to the workspace it is dropped on", () => {
      const { srcId, tgtId } = setup();
      const movedPaneId = useWorkspaceStore.getState().workspaces.find((w) => w.id === srcId)!
        .panes[1].id;

      render(<WorkspaceSelectorView />);
      const target = screen.getByTestId(`workspace-item-${tgtId}`);
      const dataTransfer = makePaneDataTransfer(movedPaneId);
      fireEvent.dragOver(target, { dataTransfer });
      fireEvent.drop(target, { dataTransfer });

      const afterSrc = useWorkspaceStore.getState().workspaces.find((w) => w.id === srcId)!;
      const afterTgt = useWorkspaceStore.getState().workspaces.find((w) => w.id === tgtId)!;
      expect(afterSrc.panes.some((p) => p.id === movedPaneId)).toBe(false);
      expect(afterTgt.panes.some((p) => p.id === movedPaneId)).toBe(true);
      expect(afterTgt.panes).toHaveLength(2);
    });

    it.each([
      ["before", 101],
      ["into", 150],
      ["after", 199],
      ["tail", 240],
    ] as const)("드래그한 목록 행의 %s 표시와 실제 목적지가 일치한다", (placement, clientY) => {
      const { srcId, tgtId } = setup();
      useSettingsStore.getState().setWorkspaceSelector({ sortOrder: "notification" });
      const slot = useWorkspaceStore.getState().getActiveWorkspace()!.panes[0];
      const outerDragOver = vi.fn();
      const outerDrop = vi.fn();
      render(
        <div onDragOver={outerDragOver} onDrop={outerDrop}>
          <WorkspaceSelectorView />
        </div>,
      );
      const dataTransfer = makePaneDataTransfer("");
      const row = screen.getByTestId("pane-row-" + slot.activeLayerId);
      expect(row.draggable).toBe(true);
      fireEvent.dragStart(row, { dataTransfer });
      expect(dataTransfer.getData(PANE_DND_MIME)).toBe(slot.id);
      expect(dataTransfer.getData("text/plain")).toBe("");
      const anchor = screen.getByTestId("workspace-item-" + tgtId);
      vi.spyOn(anchor, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 200, 100));
      const target = placement === "tail" ? screen.getByTestId("workspace-list-tail") : anchor;
      for (const type of ["dragover", "drop"]) {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY });
        Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
        fireEvent(target, event);
        if (type === "dragover")
          expect(anchor.querySelector("[data-pane-drop]")).toHaveAttribute(
            "data-pane-drop",
            placement === "tail" ? "after" : placement,
          );
      }
      expect(outerDragOver).not.toHaveBeenCalled();
      expect(outerDrop).not.toHaveBeenCalled();
      const state = useWorkspaceStore.getState();
      expect(state.activeWorkspaceId).toBe(srcId);
      const ordered = state.getOrderedWorkspaces();
      const index = ordered.findIndex((ws) => ws.id === tgtId);
      if (placement === "into") {
        expect(ordered[index].panes.map((p) => p.id)).toContain(slot.id);
        expect(useSettingsStore.getState().workspaceSelector.sortOrder).toBe("notification");
      } else {
        expect(ordered[index + (placement === "before" ? -1 : 1)].panes).toEqual([
          { ...slot, x: 0, y: 0, w: 1, h: 1 },
        ]);
        expect(useSettingsStore.getState().workspaceSelector.sortOrder).toBe("manual");
      }
      expect(anchor.querySelector("[data-pane-drop]")).toBeNull();
    });

    it("스택 탭 행을 끄는 동안 놓을 곳에 그 탭 한 장이 간다고 표시한다 (ADR-0393)", () => {
      const { tgtId } = setup();
      const base = useWorkspaceStore.getState().getActiveWorkspace()!.panes[0];
      useWorkspaceStore.getState().stackPane(0, { type: "MemoView" });
      render(<WorkspaceSelectorView />);
      const dataTransfer = makePaneDataTransfer("");
      const row = screen.getByTestId("pane-row-" + base.activeLayerId);
      fireEvent.dragStart(row, { dataTransfer });
      const target = screen.getByTestId("workspace-item-" + tgtId);
      fireEvent.dragOver(target, { dataTransfer });
      const hint = screen.getByTestId("workspace-pane-drop-hint-" + tgtId);
      expect(hint.dataset.unit).toBe("tab");
      expect(hint.dataset.paneDropHint).toBe("into");
      fireEvent.dragEnd(row, { dataTransfer });
      expect(screen.queryByTestId("workspace-pane-drop-hint-" + tgtId)).toBeNull();
    });

    it("단일 pane 드래그는 놓을 곳 문구 없이 기존 선만 보인다", () => {
      const { srcId, tgtId } = setup();
      const paneId = useWorkspaceStore.getState().workspaces.find((w) => w.id === srcId)!.panes[1]
        .id;
      render(<WorkspaceSelectorView />);
      const target = screen.getByTestId("workspace-item-" + tgtId);
      fireEvent.dragOver(target, { dataTransfer: makePaneDataTransfer(paneId) });
      expect(target.querySelector("[data-pane-drop]")).not.toBeNull();
      expect(screen.queryByTestId("workspace-pane-drop-hint-" + tgtId)).toBeNull();
    });

    it("목록의 비활성 탭 행을 마지막 여백에 드롭하면 그 탭만 새 워크스페이스에 담는다", () => {
      const { srcId } = setup();
      const store = useWorkspaceStore.getState();
      const base = store.getActiveWorkspace()!.panes[0];
      const activeId = store.stackPane(0, { type: "MemoView" })!;
      render(<WorkspaceSelectorView />);
      const dataTransfer = makePaneDataTransfer("");
      fireEvent.dragStart(screen.getByTestId("pane-row-" + base.activeLayerId), { dataTransfer });
      expect(dataTransfer.types).toEqual(["application/x-laymux-layer"]);
      const tail = screen.getByTestId("workspace-list-tail");
      fireEvent.dragOver(tail, { dataTransfer });
      fireEvent.drop(tail, { dataTransfer });
      const after = useWorkspaceStore.getState();
      expect(
        after.workspaces.find((ws) => ws.id === srcId)!.panes[0].layers.map((l) => l.id),
      ).toEqual([activeId]);
      expect(
        after
          .getOrderedWorkspaces()
          .at(-1)!
          .panes.map((slot) => slot.layers),
      ).toEqual([base.layers]);
    });

    it("does nothing when dropping a pane back onto its own (source) workspace", () => {
      const { srcId } = setup();
      const movedPaneId = useWorkspaceStore.getState().workspaces.find((w) => w.id === srcId)!
        .panes[1].id;

      render(<WorkspaceSelectorView />);
      const sourceItem = screen.getByTestId(`workspace-item-${srcId}`);
      const dataTransfer = makePaneDataTransfer(movedPaneId);
      fireEvent.dragOver(sourceItem, { dataTransfer });
      fireEvent.drop(sourceItem, { dataTransfer });

      const afterSrc = useWorkspaceStore.getState().workspaces.find((w) => w.id === srcId)!;
      expect(afterSrc.panes).toHaveLength(2);
    });
  });

  describe("workspace clear button (issue #726)", () => {
    /** Two terminal panes plus a memo-only workspace, with live PTY sessions. */
    const setup = () => {
      useWorkspaceStore.setState({
        activeWorkspaceId: "ws-term",
        workspaces: [
          {
            id: "ws-term",
            name: "Terminals",
            panes: [
              {
                id: "pane-a",
                x: 0,
                y: 0,
                w: 0.5,
                h: 1,
                layers: [{ id: "pane-a", view: { type: "TerminalView" } }],
                activeLayerId: "pane-a",
              },
              {
                id: "pane-b",
                x: 0.5,
                y: 0,
                w: 0.5,
                h: 1,
                layers: [{ id: "pane-b", view: { type: "TerminalView" } }],
                activeLayerId: "pane-b",
              },
            ],
          },
          {
            id: "ws-memo",
            name: "Notes",
            panes: [
              {
                id: "pane-m",
                x: 0,
                y: 0,
                w: 1,
                h: 1,
                layers: [{ id: "pane-m", view: { type: "MemoView" } }],
                activeLayerId: "pane-m",
              },
            ],
          },
        ],
      });
      for (const paneId of ["pane-a", "pane-b"]) {
        useTerminalStore.getState().registerInstance({
          id: `terminal-${paneId}`,
          profile: "PowerShell",
          syncGroup: "ws-term",
          workspaceId: "ws-term",
        });
        useTerminalStore.getState().updateInstanceInfo(`terminal-${paneId}`, {
          sessionReady: true,
        });
      }
    };

    it("broadcasts Ctrl+L only after the clear button is clicked twice", async () => {
      setup();
      render(<WorkspaceSelectorView />);
      fireEvent.mouseEnter(screen.getByTestId("workspace-item-ws-term"));
      const clearButton = screen.getByTestId("workspace-clear-ws-term");
      vi.mocked(writeToTerminal).mockClear();

      fireEvent.click(clearButton);
      expect(writeToTerminal).not.toHaveBeenCalled();
      expect(clearButton).toHaveAttribute("data-confirming", "true");
      expect(clearButton).toHaveAccessibleName("Click again to clear Terminals");

      fireEvent.click(clearButton);

      await waitFor(() => {
        expect(vi.mocked(writeToTerminal)).toHaveBeenCalledWith("terminal-pane-a", "\x0c");
      });
      expect(vi.mocked(writeToTerminal)).toHaveBeenCalledWith("terminal-pane-b", "\x0c");
    });

    it("clears on the first click when destructive confirmation is disabled", async () => {
      setup();
      useSettingsStore.getState().setConfirmDestructiveActions(false);
      render(<WorkspaceSelectorView />);
      fireEvent.mouseEnter(screen.getByTestId("workspace-item-ws-term"));
      vi.mocked(writeToTerminal).mockClear();

      fireEvent.click(screen.getByTestId("workspace-clear-ws-term"));

      await waitFor(() => {
        expect(vi.mocked(writeToTerminal)).toHaveBeenCalledWith("terminal-pane-a", "\x0c");
      });
      expect(vi.mocked(writeToTerminal)).toHaveBeenCalledWith("terminal-pane-b", "\x0c");
    });

    // The button would be a no-op there, and an inert control reads as broken.
    it("is not offered for a workspace without terminal panes", () => {
      setup();
      render(<WorkspaceSelectorView />);
      fireEvent.mouseEnter(screen.getByTestId("workspace-item-ws-memo"));
      expect(screen.queryByTestId("workspace-clear-ws-memo")).not.toBeInTheDocument();
    });
  });
});
