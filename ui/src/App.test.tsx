import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, it, expect, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { App } from "./App";
import {
  acknowledgeSettingsRecovery,
  beginAppClose,
  loadSettingsValidated,
  reportFileViewerSignal,
} from "@/lib/tauri-api";
import { saveBeforeClose, setBlockPersist } from "@/lib/persist-session";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useLifecycleStore } from "@/stores/lifecycle-store";
import { useLocalMobileModeStore } from "@/stores/local-mobile-mode-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useUiStore } from "@/stores/ui-store";
import { useCloseConfirmationStore } from "@/stores/close-confirmation-store";

vi.mock("@/components/layout/LifecycleModal", () => ({ LifecycleModal: () => null }));

// Mock @tauri-apps/api/window for useWindowGeometry hook
vi.mock("@tauri-apps/api/window", () => {
  const unlisten = vi.fn();
  const mockWindow = {
    onMoved: vi.fn().mockResolvedValue(unlisten),
    onResized: vi.fn().mockResolvedValue(unlisten),
    onCloseRequested: vi.fn().mockResolvedValue(unlisten),
    setSize: vi.fn().mockResolvedValue(undefined),
    setPosition: vi.fn().mockResolvedValue(undefined),
    maximize: vi.fn().mockResolvedValue(undefined),
    minimize: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    destroy: vi.fn().mockResolvedValue(undefined),
    isMaximized: vi.fn().mockResolvedValue(false),
    isMinimized: vi.fn().mockResolvedValue(false),
    toggleMaximize: vi.fn().mockResolvedValue(undefined),
    outerPosition: vi.fn().mockResolvedValue({ x: 0, y: 0 }),
    innerSize: vi.fn().mockResolvedValue({ width: 1200, height: 770 }),
    outerSize: vi.fn().mockResolvedValue({ width: 1200, height: 800 }),
  };
  return {
    getCurrentWindow: vi.fn().mockReturnValue(mockWindow),
    availableMonitors: vi.fn().mockResolvedValue([]),
    PhysicalSize: class {
      width: number;
      height: number;
      constructor(w: number, h: number) {
        this.width = w;
        this.height = h;
      }
    },
    PhysicalPosition: class {
      x: number;
      y: number;
      constructor(x: number, y: number) {
        this.x = x;
        this.y = y;
      }
    },
  };
});

vi.mock("@/lib/persist-session", () => ({
  persistSession: vi.fn().mockResolvedValue(undefined),
  flushSessionCheckpoint: vi.fn().mockResolvedValue({ checkpointCommitId: 1, coverage: [] }),
  markSessionCheckpointMutation: vi.fn(),
  markSessionDisplayMutation: vi.fn(),
  cancelUpdateOutputCache: vi.fn(),
  saveBeforeClose: vi.fn().mockResolvedValue(undefined),
  setBlockPersist: vi.fn(),
}));

// Mock tauri-api to prevent unhandled errors in test environment
vi.mock("@/lib/tauri-api", () => {
  const unlisten = vi.fn();
  return {
    getLegacyWslNotice: vi.fn().mockResolvedValue(false),
    onSyncCwd: vi.fn().mockResolvedValue(unlisten),
    onSyncBranch: vi.fn().mockResolvedValue(unlisten),
    onLxNotify: vi.fn().mockResolvedValue(unlisten),
    onSetTabTitle: vi.fn().mockResolvedValue(unlisten),
    onCommandStatus: vi.fn().mockResolvedValue(unlisten),
    createTerminalSession: vi.fn().mockResolvedValue({}),
    writeToTerminal: vi.fn().mockResolvedValue(undefined),
    resizeTerminal: vi.fn().mockResolvedValue(undefined),
    closeTerminalSession: vi.fn().mockResolvedValue(undefined),
    beginAppClose: vi.fn().mockResolvedValue(undefined),
    cancelAppClose: vi.fn().mockResolvedValue(undefined),
    onTerminalOutput: vi.fn().mockResolvedValue(unlisten),
    onTerminalDisplayCleared: vi.fn().mockResolvedValue(unlisten),
    loadSettings: vi.fn().mockResolvedValue({
      defaultProfile: "PowerShell",
      profiles: [],
      colorSchemes: [],
      keybindings: [],
      layouts: [],
      workspaces: [],
      docks: [],
    }),
    loadSettingsValidated: vi.fn().mockResolvedValue({
      status: "ok",
      settings: {
        defaultProfile: "PowerShell",
        profiles: [],
        colorSchemes: [],
        keybindings: [],
        layouts: [],
        workspaces: [],
        docks: [],
      },
      warnings: [],
    }),
    saveSettings: vi.fn().mockResolvedValue(undefined),
    acknowledgeSettingsRecovery: vi.fn().mockResolvedValue(undefined),
    getListeningPorts: vi.fn().mockResolvedValue([]),
    getGitBranch: vi.fn().mockResolvedValue(null),
    sendOsNotification: vi.fn().mockResolvedValue(undefined),
    onAutomationRequest: vi.fn().mockResolvedValue(unlisten),
    automationResponse: vi.fn().mockResolvedValue(undefined),
    onClaudeTerminalDetected: vi.fn().mockResolvedValue(unlisten),
    onClaudeMessageChanged: vi.fn().mockResolvedValue(unlisten),
    onTerminalCwdChanged: vi.fn().mockResolvedValue(unlisten),
    onTerminalTitleChanged: vi.fn().mockResolvedValue(unlisten),
    markClaudeTerminal: vi.fn().mockResolvedValue(true),
    onTerminalOutputActivity: vi.fn().mockResolvedValue(unlisten),
    onTerminalActivityReconciled: vi.fn().mockResolvedValue(unlisten),
    onComposerStarredEntriesChanged: vi.fn().mockResolvedValue(unlisten),
    getRemoteControlStatus: vi.fn().mockResolvedValue({
      active: false,
      leaseId: null,
      remoteAddr: null,
      clientName: null,
      heartbeatTimeoutSeconds: 15,
    }),
    onRemoteControlChanged: vi.fn().mockResolvedValue(unlisten),
    getRemoteSessionActive: vi.fn().mockResolvedValue(false),
    onRemoteSessionChanged: vi.fn().mockResolvedValue(unlisten),
    reclaimRemoteControl: vi.fn().mockResolvedValue({
      active: false,
      leaseId: null,
      remoteAddr: null,
      clientName: null,
      heartbeatTimeoutSeconds: 15,
    }),
    getTerminalStates: vi.fn().mockResolvedValue({}),
    cleanTerminalOutputCache: vi.fn().mockResolvedValue(undefined),
    loadWindowGeometry: vi.fn().mockResolvedValue(null),
    saveWindowGeometry: vi.fn().mockResolvedValue(undefined),
    // The right dock now mounts MemoView and FileExplorerView on first launch.
    loadMemo: vi.fn().mockResolvedValue(""),
    saveMemo: vi.fn().mockResolvedValue(undefined),
    getHomeDirectory: vi.fn().mockResolvedValue("C:\\Users\\test"),
    listDirectory: vi.fn().mockResolvedValue([]),
    clipboardWriteText: vi.fn().mockResolvedValue(undefined),
    setSleepInhibit: vi.fn().mockResolvedValue(false),
    onSleepInhibitChanged: vi.fn().mockResolvedValue(() => {}),
    reportFileViewerSignal: vi.fn().mockResolvedValue(undefined),
    getAppUpdateStatus: vi.fn().mockResolvedValue({
      enabled: false,
      channel: "stable",
      currentVersion: "0.11.5",
      availableVersion: null,
      notes: null,
      publishedAt: null,
      operation: "idle",
      downloadedBytes: 0,
      totalBytes: null,
      checkedAtMs: null,
      lastError: null,
    }),
    onAppUpdateStatusChanged: vi.fn().mockResolvedValue(unlisten),
    onSessionCheckpointRequested: vi.fn().mockResolvedValue(unlisten),
    acknowledgeSessionCheckpoint: vi.fn().mockResolvedValue(undefined),
    reportFrontendHealth: vi.fn().mockResolvedValue(undefined),
  };
});

function loadedSettings(remote?: Partial<ReturnType<typeof useSettingsStore.getState>["remote"]>) {
  return {
    defaultProfile: "PowerShell",
    profiles: [],
    colorSchemes: [],
    keybindings: [],
    layouts: [],
    workspaces: [],
    docks: [],
    remote: {
      ...useSettingsStore.getInitialState().remote,
      ...remote,
    },
  };
}

describe("App", () => {
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute("open", "");
    };
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute("open");
    };
    useLifecycleStore.setState(useLifecycleStore.getInitialState());
    useCloseConfirmationStore.setState(useCloseConfirmationStore.getInitialState());
    useSettingsStore.setState(useSettingsStore.getInitialState());
    useUiStore.setState(useUiStore.getInitialState());
    useLocalMobileModeStore.setState(useLocalMobileModeStore.getInitialState());
    vi.mocked(loadSettingsValidated).mockResolvedValue({
      status: "ok",
      settings: loadedSettings(),
      warnings: [],
    });
    Object.defineProperty(window, "innerWidth", {
      value: 1200,
      configurable: true,
    });
  });

  it("renders the app root", () => {
    render(<App />);
    expect(screen.getByTestId("app-root")).toBeInTheDocument();
  });

  it("allows foreground cleanup to finish after the old five-second close deadline", async () => {
    const appWindow = getCurrentWindow();
    vi.mocked(appWindow.onCloseRequested).mockClear();
    vi.mocked(appWindow.destroy).mockClear();
    useLifecycleStore.setState({ error: null });
    render(<App />);
    await waitFor(() => expect(appWindow.onCloseRequested).toHaveBeenCalled());
    await screen.findByTestId("workspace-area");
    useSettingsStore.setState({
      codex: { ...useSettingsStore.getState().codex, verifySessionOnExit: false },
      exit: {
        ...useSettingsStore.getState().exit,
        confirmBeforeExit: false,
        interruptTerminals: false,
      },
    });
    const handler = vi.mocked(appWindow.onCloseRequested).mock.calls.at(-1)![0];
    vi.useFakeTimers();
    try {
      vi.mocked(saveBeforeClose).mockImplementationOnce(
        () => new Promise((resolve) => setTimeout(resolve, 12_000)),
      );
      let closing: Promise<void>;
      await act(async () => {
        closing = Promise.resolve(
          handler({ preventDefault: vi.fn() } as Parameters<typeof handler>[0]),
        );
        await vi.advanceTimersByTimeAsync(6000);
      });
      expect(useLifecycleStore.getState().error).toBeNull();
      expect(appWindow.destroy).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7000);
        await closing!;
      });
      expect(appWindow.destroy).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("종료 확인 중 중복 닫기를 합치며 취소 후 다시 확인하고 승인해야 정리를 시작한다", async () => {
    const quickKey = "laymux.quickTerminal.handoff";
    localStorage.setItem(quickKey, "open");
    const appWindow = getCurrentWindow();
    vi.mocked(appWindow.onCloseRequested).mockClear();
    vi.mocked(appWindow.destroy).mockClear();
    vi.mocked(beginAppClose).mockClear();
    vi.mocked(saveBeforeClose).mockClear();
    render(<App />);
    await screen.findByTestId("workspace-area");
    await waitFor(() => expect(appWindow.onCloseRequested).toHaveBeenCalled());
    const handler = vi.mocked(appWindow.onCloseRequested).mock.calls.at(-1)![0];
    let closing!: Promise<void>;
    await act(async () => {
      closing = Promise.resolve(
        handler({ preventDefault: vi.fn() } as Parameters<typeof handler>[0]),
      );
      await handler({ preventDefault: vi.fn() } as Parameters<typeof handler>[0]);
    });
    expect(useCloseConfirmationStore.getState().open).toBe(true);
    expect(beginAppClose).not.toHaveBeenCalled();
    expect(saveBeforeClose).not.toHaveBeenCalled();
    await act(async () => {
      useCloseConfirmationStore.getState().cancel();
      await closing;
    });
    expect(appWindow.destroy).not.toHaveBeenCalled();
    expect(localStorage.getItem(quickKey)).toBe("open");
    await act(async () => {
      closing = Promise.resolve(
        handler({ preventDefault: vi.fn() } as Parameters<typeof handler>[0]),
      );
    });
    expect(useCloseConfirmationStore.getState().open).toBe(true);
    await act(async () => {
      await useCloseConfirmationStore.getState().confirm();
      await closing;
    });
    expect(beginAppClose).toHaveBeenCalledOnce();
    expect(saveBeforeClose).toHaveBeenCalledOnce();
    expect(appWindow.destroy).toHaveBeenCalledOnce();
    expect(localStorage.getItem(quickKey)).toBeNull();
  });

  it("닫기를 확정할 때의 작업 중단 설정을 준비와 정리에 함께 사용한다", async () => {
    const appWindow = getCurrentWindow();
    vi.mocked(appWindow.onCloseRequested).mockClear();
    vi.mocked(beginAppClose).mockClear();
    vi.mocked(saveBeforeClose).mockClear();
    render(<App />);
    await screen.findByTestId("workspace-area");
    await waitFor(() => expect(appWindow.onCloseRequested).toHaveBeenCalled());
    const exit = {
      ...useSettingsStore.getState().exit,
      confirmBeforeExit: false,
      interruptTerminals: false,
    };
    useSettingsStore.setState({ exit });
    vi.mocked(beginAppClose).mockImplementationOnce(async () => {
      useSettingsStore.setState({ exit: { ...exit, interruptTerminals: true } });
    });
    const handler = vi.mocked(appWindow.onCloseRequested).mock.calls.at(-1)![0];
    await act(async () => {
      await handler({ preventDefault: vi.fn() } as Parameters<typeof handler>[0]);
    });
    expect(beginAppClose).toHaveBeenCalledWith(false);
    expect(saveBeforeClose).toHaveBeenCalledWith(expect.any(Function), exit);
  });

  it("mirrors the desktop viewer signal before the session finishes loading (ADR-0291)", () => {
    // Remote heartbeats read this mirror. Mounted under the loading gate, a
    // reloaded WebView would leave the previous epoch lit on Remote meanwhile.
    vi.mocked(loadSettingsValidated).mockReturnValueOnce(new Promise(() => {}));
    vi.mocked(reportFileViewerSignal).mockClear();
    render(<App />);
    expect(screen.queryByTestId("workspace-area")).not.toBeInTheDocument();
    expect(vi.mocked(reportFileViewerSignal)).toHaveBeenCalledWith(
      expect.objectContaining({ open: false }),
    );
  });

  it("shows loading screen then renders workspace area after settings load", async () => {
    render(<App />);
    // Initially shows loading screen
    expect(screen.getByTestId("app-root")).toBeInTheDocument();

    // After settings load (async), workspace area appears
    await screen.findByTestId("workspace-area", {}, { timeout: 3000 });
    expect(screen.getByTestId("workspace-area")).toBeInTheDocument();
  });

  it("does not auto-open Remote Access before disabled loaded settings hydrate", async () => {
    vi.mocked(loadSettingsValidated).mockResolvedValueOnce({
      status: "ok",
      settings: loadedSettings({ autoMobileModeMinWidth: 0 }),
      warnings: [],
    });
    Object.defineProperty(window, "innerWidth", {
      value: 320,
      configurable: true,
    });

    render(<App />);

    expect(useUiStore.getState().remoteAccessModalOpen).toBe(false);
    await screen.findByTestId("workspace-area", {}, { timeout: 3000 });
    expect(useUiStore.getState().remoteAccessModalOpen).toBe(false);
  });

  it("applies the backend's latest settings snapshot before recovery writes resume", async () => {
    vi.mocked(loadSettingsValidated).mockResolvedValueOnce({
      status: "recovered",
      settings: loadedSettings(),
      dropped: [],
      warnings: [],
      settingsPath: "C:\\config\\settings.json",
      recoveryRevision: "revision-a",
    });
    vi.mocked(acknowledgeSettingsRecovery).mockResolvedValueOnce({
      ...loadedSettings(),
      defaultProfile: "Command Prompt",
    });
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByTestId("settings-recovery-dismiss", {}, { timeout: 3000 }));

    expect(useSettingsStore.getState().defaultProfile).toBe("Command Prompt");
    expect(setBlockPersist).toHaveBeenLastCalledWith(false);
  });
});
