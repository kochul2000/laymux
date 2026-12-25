import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PartialCheckpointError } from "@/lib/session-checkpoint-stability";

const unlisten = vi.fn();
vi.mock("./useWindowGeometry", () => ({
  captureWindowGeometry: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/codex-status-probe", () => ({
  withCodexStatusCheckpoint: vi.fn(
    (_enabled: boolean, _request: number, checkpoint: () => Promise<unknown>) => checkpoint(),
  ),
}));
let deferListenerRegistration = false;
let finishListenerRegistration: (() => void) | undefined;
let nativeListener:
  | ((request: {
      requestId: number;
      reason: "watchdog" | "update" | "eviction" | "restart";
      requireConclusive: boolean;
      terminalIds?: readonly string[];
      daemonHandoff?: boolean;
      timeoutMs?: number;
      requestedAtMs?: number;
    }) => void)
  | undefined;

vi.mock("@/lib/tauri-api", () => ({
  onSessionCheckpointRequested: vi.fn().mockImplementation((listener) => {
    nativeListener = listener;
    if (!deferListenerRegistration) return Promise.resolve(unlisten);
    return new Promise<() => void>((resolve) => {
      finishListenerRegistration = () => resolve(unlisten);
    });
  }),
  acknowledgeSessionCheckpoint: vi.fn().mockResolvedValue(undefined),
  onAppUpdateStatusChanged: vi.fn().mockResolvedValue(() => {}),

  reportAppUpdatePreparation: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/terminal-display-context", () => ({
  flushTerminalDisplayContexts: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/persist-session", () => ({
  flushSessionCheckpoint: vi.fn().mockResolvedValue({
    checkpointCommitId: 17,
    frontendMutationRevision: 4,
    coverage: [],
  }),
  prepareTerminalExit: vi.fn().mockResolvedValue(undefined),
  cacheTerminalOutputs: vi.fn().mockResolvedValue(undefined),
  cacheDaemonUpdateOutputs: vi.fn().mockResolvedValue(undefined),
  startUpdateOutputCache: vi.fn(),
  cancelUpdateOutputCache: vi.fn(),
  setPreparingUpdate: vi.fn(),
  markSessionCheckpointMutation: vi.fn(),
  markSessionDisplayMutation: vi.fn(),
  persistSession: vi.fn().mockResolvedValue(undefined),
  getReusableSessionCheckpointCommit: vi.fn().mockReturnValue(undefined),
  getCheckpointRunPasses: vi.fn().mockReturnValue(0),
}));

import {
  acknowledgeSessionCheckpoint,
  reportAppUpdatePreparation,
  onSessionCheckpointRequested,
  onAppUpdateStatusChanged,
  type AppUpdateStatus,
} from "@/lib/tauri-api";
import {
  flushSessionCheckpoint,
  prepareTerminalExit,
  cacheTerminalOutputs,
  cacheDaemonUpdateOutputs,
  startUpdateOutputCache,
  cancelUpdateOutputCache,
  setPreparingUpdate,
  markSessionCheckpointMutation,
  markSessionDisplayMutation,
  persistSession,
  getReusableSessionCheckpointCommit,
  getCheckpointRunPasses,
} from "@/lib/persist-session";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { useUiStore } from "@/stores/ui-store";
import { useSettingsStore } from "@/stores/settings-store";
import { claimHiddenEvictionEligibility } from "@/lib/hidden-eviction-eligibility";
import { useSessionCheckpointLifecycle } from "./useSessionCheckpointLifecycle";
import { withCodexStatusCheckpoint } from "@/lib/codex-status-probe";
import { captureWindowGeometry } from "./useWindowGeometry";
import { useTerminalDisplayStore } from "@/stores/terminal-display-store";
import { flushTerminalDisplayContexts } from "@/lib/terminal-display-context";
import {
  CHECKPOINT_STAGE_TIMEOUT_MS,
  _resetCheckpointWaits,
  withStageDeadline,
} from "@/lib/checkpoint-deadline";

describe("useSessionCheckpointLifecycle", () => {
  beforeEach(() => {
    nativeListener = undefined;
    deferListenerRegistration = false;
    finishListenerRegistration = undefined;
    vi.clearAllMocks();
    vi.mocked(getReusableSessionCheckpointCommit).mockReturnValue(undefined);
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
    useUiStore.setState(useUiStore.getInitialState());
    useSettingsStore.setState(useSettingsStore.getInitialState());
  });

  afterEach(() => {
    vi.useRealTimers();
  });
  it("invalidates a reusable close checkpoint when display/input history changes", () => {
    const { unmount } = renderHook(() => useSessionCheckpointLifecycle(true));
    vi.mocked(markSessionDisplayMutation).mockClear();
    act(() =>
      useTerminalDisplayStore.getState().setContext("terminal-pane", {
        version: 1,
        profile: "PowerShell",
        lastUserInput: "new input",
        lastUserInputAt: 123,
      }),
    );
    expect(markSessionDisplayMutation).toHaveBeenCalledTimes(1);
    unmount();
    act(() => useTerminalDisplayStore.getState().setContext("terminal-pane", undefined));
    expect(markSessionDisplayMutation).toHaveBeenCalledTimes(1);
  });
  it("blocks background persistence for a forced update without a checkpoint request", () => {
    renderHook(() => useSessionCheckpointLifecycle(true));
    const listener = vi.mocked(onAppUpdateStatusChanged).mock.calls[0][0];
    listener({ operation: "preparing" } as AppUpdateStatus);
    expect(setPreparingUpdate).toHaveBeenLastCalledWith(true);
    expect(flushSessionCheckpoint).not.toHaveBeenCalled();
    listener({ operation: "installing" } as AppUpdateStatus);
    expect(setPreparingUpdate).toHaveBeenLastCalledWith(true);
    listener({ operation: "idle" } as AppUpdateStatus);
    expect(setPreparingUpdate).toHaveBeenLastCalledWith(false);
  });

  it("acks a native update request only after the critical checkpoint commits", async () => {
    let finishCheckpoint!: () => void;
    vi.mocked(flushSessionCheckpoint).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishCheckpoint = () =>
            resolve({
              checkpointCommitId: 17,
              frontendMutationRevision: 4,
              coverage: [],
            });
        }),
    );
    renderHook(() => useSessionCheckpointLifecycle(true));
    await vi.waitFor(() => expect(onSessionCheckpointRequested).toHaveBeenCalledTimes(1));

    nativeListener?.({
      requestId: 9,
      reason: "update",
      requireConclusive: true,
      terminalIds: ["terminal-local-fallback"],
    });
    await vi.waitFor(() => expect(flushSessionCheckpoint).toHaveBeenCalled());
    expect(acknowledgeSessionCheckpoint).not.toHaveBeenCalled();
    expect(cacheTerminalOutputs).not.toHaveBeenCalled();
    finishCheckpoint();

    await vi.waitFor(() => expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(9, 17));
    expect(flushSessionCheckpoint).toHaveBeenCalledWith({
      reason: "update",
      updateActivity: expect.any(Function),
      requireConclusive: true,
      terminalIds: ["terminal-local-fallback"],
    });
  });

  it("표시 전용 알림의 실패나 지연은 인계 완료를 막지 않는다", async () => {
    vi.mocked(reportAppUpdatePreparation)
      .mockRejectedValueOnce(new Error("display only"))
      .mockImplementationOnce(() => new Promise(() => {}));
    vi.mocked(flushSessionCheckpoint).mockImplementationOnce(async (options) => {
      options?.updateActivity?.("observe");
      return { checkpointCommitId: 17, frontendMutationRevision: 4, coverage: [] };
    });
    renderHook(() => useSessionCheckpointLifecycle(true));
    nativeListener?.({
      requestId: 88,
      reason: "update",
      requireConclusive: false,
      terminalIds: [],
      daemonHandoff: true,
    });
    await vi.waitFor(() => expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(88, 17));
    expect(reportAppUpdatePreparation).toHaveBeenCalledWith(
      88,
      expect.objectContaining({
        stage: "handoff",
        activity: { action: "observe" },
      }),
    );
    expect(reportAppUpdatePreparation).toHaveBeenLastCalledWith(
      88,
      expect.objectContaining({
        stage: "handoff",
        activity: { action: "display" },
      }),
    );
  });

  it("saves the current layout on update even when a reusable close receipt exists", async () => {
    const committed = {
      checkpointCommitId: 31,
      frontendMutationRevision: 4,
      coverage: [],
      receiptToken: "saved-receipt",
    };
    vi.mocked(getReusableSessionCheckpointCommit).mockReturnValue(committed);
    renderHook(() => useSessionCheckpointLifecycle(true));
    await vi.waitFor(() => expect(onSessionCheckpointRequested).toHaveBeenCalledTimes(1));
    nativeListener?.({ requestId: 51, reason: "update", requireConclusive: true });
    await vi.waitFor(() => expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(51, 17));
    expect(withCodexStatusCheckpoint).not.toHaveBeenCalled();
    expect(flushSessionCheckpoint).toHaveBeenCalledOnce();
    expect(cacheTerminalOutputs).toHaveBeenCalledOnce();
    vi.mocked(getReusableSessionCheckpointCommit).mockReturnValue(undefined);
  });

  it("returns a persistence failure to the updater without tearing down tasks", async () => {
    const message = "session database write failed";
    vi.mocked(flushSessionCheckpoint).mockRejectedValueOnce(new Error(message));
    renderHook(() => useSessionCheckpointLifecycle(true));
    await vi.waitFor(() => expect(onSessionCheckpointRequested).toHaveBeenCalledTimes(1));
    nativeListener?.({ requestId: 29, reason: "update", requireConclusive: true });
    await vi.waitFor(() =>
      expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(29, undefined, message),
    );
    expect(flushSessionCheckpoint).toHaveBeenCalledOnce();
    expect(cacheTerminalOutputs).not.toHaveBeenCalled();
    expect(setPreparingUpdate).toHaveBeenLastCalledWith(false);
  });

  it("일부만 저장된 업데이트는 출력 기록을 남기고 실패로 응답한다", async () => {
    vi.mocked(flushSessionCheckpoint).mockRejectedValueOnce(
      new PartialCheckpointError("미확인 pane"),
    );
    renderHook(() => useSessionCheckpointLifecycle(true));
    await vi.waitFor(() => expect(onSessionCheckpointRequested).toHaveBeenCalledTimes(1));
    nativeListener?.({ requestId: 76, reason: "update", requireConclusive: true });
    await vi.waitFor(() =>
      expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(76, undefined, "미확인 pane"),
    );
    expect(cacheTerminalOutputs).toHaveBeenCalledOnce();
    expect(vi.mocked(cacheTerminalOutputs).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(acknowledgeSessionCheckpoint).mock.invocationCallOrder[0],
    );
  });

  it("does not recapture window geometry during update preparation", async () => {
    renderHook(() => useSessionCheckpointLifecycle(true));
    await vi.waitFor(() => expect(onSessionCheckpointRequested).toHaveBeenCalled());
    nativeListener?.({ requestId: 77, reason: "update", requireConclusive: false });
    await vi.waitFor(() => expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(77, 17));
    expect(captureWindowGeometry).not.toHaveBeenCalled();
  });

  it("일반 다운로드에서만 출력 준비를 시작하고 실패·강행·해제 때 취소한다", async () => {
    const { unmount } = renderHook(() => useSessionCheckpointLifecycle(true));
    const status = vi.mocked(onAppUpdateStatusChanged).mock.calls[0][0];
    status({ operation: "downloading" } as AppUpdateStatus);
    expect(startUpdateOutputCache).toHaveBeenCalledOnce();
    status({ operation: "idle" } as AppUpdateStatus);
    expect(cancelUpdateOutputCache).toHaveBeenCalledOnce();
    status({ operation: "downloading", forceInstall: true } as AppUpdateStatus);
    expect(startUpdateOutputCache).toHaveBeenCalledOnce();
    unmount();
    expect(vi.mocked(cancelUpdateOutputCache).mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("데몬 전용 인계는 변경된 출력 반영까지 ACK를 기다리고 전체 캐시를 생략한다", async () => {
    let finish!: () => void;
    vi.mocked(cacheDaemonUpdateOutputs).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    renderHook(() => useSessionCheckpointLifecycle(true));
    nativeListener?.({
      requestId: 81,
      reason: "update",
      requireConclusive: false,
      terminalIds: [],
      daemonHandoff: true,
    });
    await vi.waitFor(() => expect(cacheDaemonUpdateOutputs).toHaveBeenCalledOnce());
    expect(flushSessionCheckpoint).toHaveBeenCalledWith({
      reason: "update",
      updateActivity: expect.any(Function),
      requireConclusive: false,
      terminalIds: [],
      daemonHandoff: true,
    });
    expect(cacheTerminalOutputs).not.toHaveBeenCalled();
    expect(acknowledgeSessionCheckpoint).not.toHaveBeenCalled();
    finish();
    await vi.waitFor(() => expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(81, 17));
  });

  it("데몬 인계 중 출력 저장 실패를 설치 성공으로 처리하지 않는다", async () => {
    vi.mocked(cacheDaemonUpdateOutputs).mockRejectedValueOnce(new Error("disk full"));
    renderHook(() => useSessionCheckpointLifecycle(true));
    nativeListener?.({
      requestId: 82,
      reason: "update",
      requireConclusive: false,
      terminalIds: [],
      daemonHandoff: true,
    });
    await vi.waitFor(() =>
      expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(
        82,
        undefined,
        expect.stringContaining("disk full"),
      ),
    );
  });

  it("never probes Codex during update even when exit verification is enabled", async () => {
    useSettingsStore.setState((state) => ({
      codex: { ...state.codex, restoreSession: true, verifySessionOnExit: true },
    }));
    renderHook(() => useSessionCheckpointLifecycle(true));
    await vi.waitFor(() => expect(onSessionCheckpointRequested).toHaveBeenCalledTimes(1));
    nativeListener?.({
      requestId: 42,
      reason: "update",
      requireConclusive: false,
      terminalIds: [],
    });
    expect(setPreparingUpdate).toHaveBeenCalledWith(true);
    expect(withCodexStatusCheckpoint).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(42, 17));
    expect(flushSessionCheckpoint).toHaveBeenCalledWith({
      reason: "update",
      updateActivity: expect.any(Function),
      requireConclusive: false,
      terminalIds: [],
    });
  });

  it("does not inject status for a watchdog request even with the option enabled", async () => {
    useSettingsStore.setState((state) => ({
      codex: { ...state.codex, restoreSession: true, verifySessionOnExit: true },
    }));
    renderHook(() => useSessionCheckpointLifecycle(true));
    await vi.waitFor(() => expect(onSessionCheckpointRequested).toHaveBeenCalledTimes(1));
    nativeListener?.({ requestId: 43, reason: "watchdog", requireConclusive: false });
    await vi.waitFor(() => expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(43, 17));
    expect(withCodexStatusCheckpoint).not.toHaveBeenCalled();
  });

  it("error-acks a request delivered to a listener cancelled during StrictMode registration", async () => {
    deferListenerRegistration = true;
    const { unmount } = renderHook(() => useSessionCheckpointLifecycle(true));
    await vi.waitFor(() => expect(nativeListener).toBeDefined());
    unmount();

    nativeListener?.({ requestId: 12, reason: "update", requireConclusive: true });
    finishListenerRegistration?.();

    await vi.waitFor(() =>
      expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(
        12,
        undefined,
        "session checkpoint listener cancelled",
      ),
    );
    expect(flushSessionCheckpoint).not.toHaveBeenCalled();
  });

  it("acks an explicit restart for a visible terminal after its conclusive checkpoint", async () => {
    vi.mocked(flushSessionCheckpoint).mockResolvedValueOnce({
      checkpointCommitId: 18,
      frontendMutationRevision: 4,
      coverage: [
        {
          terminalId: "terminal-visible",
          state: "identified",
          provider: "claude",
          sessionId: "current",
        },
      ],
    });
    renderHook(() => useSessionCheckpointLifecycle(true));
    await vi.waitFor(() => expect(onSessionCheckpointRequested).toHaveBeenCalledTimes(1));
    nativeListener?.({
      requestId: 12,
      reason: "restart",
      requireConclusive: true,
      terminalIds: ["terminal-visible"],
    });
    await vi.waitFor(() => expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(12, 18));
    expect(flushSessionCheckpoint).toHaveBeenCalledWith({
      reason: "restart",
      requireConclusive: true,
      terminalIds: ["terminal-visible"],
    });
  });

  it("rejects an explicit restart when the DB did not confirm its target", async () => {
    vi.mocked(flushSessionCheckpoint).mockResolvedValueOnce({
      checkpointCommitId: 18,
      frontendMutationRevision: 4,
      coverage: [{ terminalId: "terminal-visible", state: "identified" }],
      unresolvedTerminalIds: ["terminal-visible"],
      needsRetry: true,
    });
    renderHook(() => useSessionCheckpointLifecycle(true));
    await vi.waitFor(() => expect(onSessionCheckpointRequested).toHaveBeenCalledTimes(1));
    nativeListener?.({
      requestId: 13,
      reason: "restart",
      requireConclusive: true,
      terminalIds: ["terminal-visible"],
    });
    await vi.waitFor(() =>
      expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(
        13,
        undefined,
        "restart session checkpoint is not conclusive",
      ),
    );
  });

  it("rejects an eviction checkpoint when its target became visible before ACK", async () => {
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 10 });
    renderHook(() => useSessionCheckpointLifecycle(true));
    await vi.waitFor(() => expect(onSessionCheckpointRequested).toHaveBeenCalledTimes(1));

    nativeListener?.({
      requestId: 10,
      reason: "eviction",
      requireConclusive: true,
      terminalIds: ["terminal-visible-pane"],
    });

    await vi.waitFor(() =>
      expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(
        10,
        undefined,
        "hidden terminal eviction target is no longer eligible",
      ),
    );
  });

  it("acks a targeted eviction while the pane remains hidden", async () => {
    const eligibility = claimHiddenEvictionEligibility();
    eligibility.publish(new Set(["p-hidden"]));
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 10 });
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-hidden",
          name: "Hidden",
          panes: [
            {
              id: "p-hidden",
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              layers: [{ id: "p-hidden", view: { type: "TerminalView" } }],
              activeLayerId: "p-hidden",
            },
          ],
        },
      ],
      activeWorkspaceId: null,
    });
    useUiStore.getState().setWorkspaceHidden("ws-hidden", true);
    renderHook(() => useSessionCheckpointLifecycle(true));
    await vi.waitFor(() => expect(onSessionCheckpointRequested).toHaveBeenCalledTimes(1));

    nativeListener?.({
      requestId: 11,
      reason: "eviction",
      requireConclusive: true,
      terminalIds: ["terminal-p-hidden"],
    });

    await vi.waitFor(() => expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(11, 17));
    expect(flushSessionCheckpoint).toHaveBeenCalledWith({
      reason: "eviction",
      requireConclusive: true,
      terminalIds: ["terminal-p-hidden"],
    });
    eligibility.release();
  });

  it("rejects an eviction when a longer timeout makes the target unexpired before ACK", async () => {
    let finishCheckpoint: (() => void) | undefined;
    vi.mocked(flushSessionCheckpoint).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishCheckpoint = () =>
            resolve({ checkpointCommitId: 17, frontendMutationRevision: 4, coverage: [] });
        }),
    );
    const eligibility = claimHiddenEvictionEligibility();
    eligibility.publish(new Set(["p-hidden"]));
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 10 });
    renderHook(() => useSessionCheckpointLifecycle(true));
    await vi.waitFor(() => expect(onSessionCheckpointRequested).toHaveBeenCalledTimes(1));

    nativeListener?.({
      requestId: 13,
      reason: "eviction",
      requireConclusive: true,
      terminalIds: ["terminal-p-hidden"],
    });
    eligibility.publish(new Set());
    finishCheckpoint?.();

    await vi.waitFor(() =>
      expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(
        13,
        undefined,
        "hidden terminal eviction target is no longer eligible",
      ),
    );
    eligibility.release();
  });

  it("marks structural revisions and checkpoints workspace entry", async () => {
    renderHook(() => useSessionCheckpointLifecycle(true));
    const workspace = useWorkspaceStore.getState().workspaces[0];
    act(() => useWorkspaceStore.getState().renameWorkspace(workspace.id, "Renamed"));
    expect(markSessionCheckpointMutation).toHaveBeenCalled();

    act(() => useWorkspaceStore.getState().addWorkspace("Second", "default-layout"));
    const second = useWorkspaceStore.getState().workspaces[1];
    act(() => useWorkspaceStore.getState().setActiveWorkspace(second.id));
    expect(persistSession).toHaveBeenCalledWith({ reason: "workspaceEntry" });
  });

  it("runs an initial workspace-entry catch-up after the resume grace", () => {
    vi.useFakeTimers();
    renderHook(() => useSessionCheckpointLifecycle(true));
    expect(persistSession).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(15_000));

    expect(persistSession).toHaveBeenCalledWith({ reason: "workspaceEntry" });
  });
});

it("does not ACK success until terminal history saving finishes", async () => {
  let finish!: () => void;
  vi.mocked(cacheTerminalOutputs).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  vi.mocked(acknowledgeSessionCheckpoint).mockClear();
  renderHook(() => useSessionCheckpointLifecycle(true));
  await vi.waitFor(() => expect(nativeListener).toBeDefined());
  nativeListener?.({ requestId: 91, reason: "update", requireConclusive: true });
  await vi.waitFor(() => expect(finish).toBeDefined());
  expect(setPreparingUpdate).toHaveBeenCalledWith(true);
  expect(cacheTerminalOutputs).toHaveBeenLastCalledWith(
    expect.any(Function),
    true,
    expect.objectContaining({ watch: expect.any(Function) }),
    expect.any(Function),
  );
  expect(acknowledgeSessionCheckpoint).not.toHaveBeenCalled();
  finish();
  await vi.waitFor(() => expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(91, 17));
});
// The PTY daemon keeps every session across an update (ADR-0308), so the
// explicit-exit Ctrl+C would only break the work the update preserves.
it("never interrupts terminals for an update, even with exit cleanup on", async () => {
  vi.mocked(acknowledgeSessionCheckpoint).mockClear();
  renderHook(() => useSessionCheckpointLifecycle(true));
  await vi.waitFor(() => expect(nativeListener).toBeDefined());
  nativeListener?.({ requestId: 93, reason: "update", requireConclusive: true });
  await vi.waitFor(() => expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(93, 17));
  expect(prepareTerminalExit).not.toHaveBeenCalled();
  expect(cacheTerminalOutputs).toHaveBeenCalled();
});
it("rejects installation when output preparation fails", async () => {
  vi.mocked(cacheTerminalOutputs).mockRejectedValueOnce(new Error("cache failed"));
  renderHook(() => useSessionCheckpointLifecycle(true));
  await vi.waitFor(() => expect(nativeListener).toBeDefined());
  nativeListener?.({ requestId: 92, reason: "update", requireConclusive: true });
  await vi.waitFor(() =>
    expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(92, undefined, "cache failed"),
  );
});

// ADR-0411. 요청마다 Rust 기한보다 먼저 끝나는 프론트 기한이 있다.
describe("요청 기한", () => {
  const handoffRequest = {
    reason: "update",
    requireConclusive: false,
    terminalIds: [],
    daemonHandoff: true,
    timeoutMs: 40_000,
  } as const;
  const commit = { checkpointCommitId: 17, frontendMutationRevision: 4, coverage: [] };

  beforeEach(() => {
    nativeListener = undefined;
    vi.clearAllMocks();
    _resetCheckpointWaits();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("기한이 지나면 실패로 응답하고, 늦게 끝난 저장은 전역 상태를 다시 바꾸지 않는다", async () => {
    let finishCheckpoint!: (value: typeof commit) => void;
    vi.mocked(flushSessionCheckpoint).mockReturnValueOnce(
      new Promise((resolve) => {
        finishCheckpoint = resolve;
      }),
    );
    renderHook(() => useSessionCheckpointLifecycle(true));
    nativeListener?.({ requestId: 5, ...handoffRequest });
    expect(setPreparingUpdate).toHaveBeenLastCalledWith(true);

    await vi.advanceTimersByTimeAsync(34_999);
    expect(acknowledgeSessionCheckpoint).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(
      5,
      undefined,
      "frontend session checkpoint timed out after 35s at checkpoint",
    );
    expect(setPreparingUpdate).toHaveBeenLastCalledWith(false);

    // Rust는 이미 포기했다. 지금 끝난 저장이 "업데이트 준비 중"을 다시 켜면
    // 이후의 모든 일반 저장이 거절된다(현장에서 저장이 멈춘 원인).
    const flagCalls = vi.mocked(setPreparingUpdate).mock.calls.length;
    finishCheckpoint(commit);
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.mocked(setPreparingUpdate).mock.calls.length).toBe(flagCalls);
    expect(cacheDaemonUpdateOutputs).not.toHaveBeenCalled();
    expect(acknowledgeSessionCheckpoint).toHaveBeenCalledOnce();
  });

  it("출력 저장 중 만료되면 응답하지 않은 단계를 밝히고 큐에 남은 저장을 무효로 만든다", async () => {
    vi.mocked(cacheDaemonUpdateOutputs).mockReturnValueOnce(new Promise(() => {}));
    void withStageDeadline("outputs", new Promise(() => {}), 60_000).catch(() => {});
    renderHook(() => useSessionCheckpointLifecycle(true));
    nativeListener?.({ requestId: 6, ...handoffRequest });
    await vi.advanceTimersByTimeAsync(0);
    const isCurrent = vi.mocked(cacheDaemonUpdateOutputs).mock.calls[0][2]!;
    expect(isCurrent()).toBe(true);

    await vi.advanceTimersByTimeAsync(35_000);
    expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(
      6,
      undefined,
      "frontend session checkpoint timed out after 35s at outputs (unanswered: outputs 35s)",
    );
    expect(isCurrent()).toBe(false);
  });

  it("변경이 저장보다 빨라 끝나지 않는 실행은 저장 횟수로 드러난다", async () => {
    vi.mocked(flushSessionCheckpoint).mockReturnValueOnce(new Promise(() => {}));
    vi.mocked(getCheckpointRunPasses).mockReturnValue(41);
    renderHook(() => useSessionCheckpointLifecycle(true));
    nativeListener?.({ requestId: 10, ...handoffRequest });
    await vi.advanceTimersByTimeAsync(35_000);
    expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(
      10,
      undefined,
      "frontend session checkpoint timed out after 35s at checkpoint (pass 41)",
    );
    vi.mocked(getCheckpointRunPasses).mockReturnValue(0);
  });

  it("Rust가 이미 포기했을 만큼 늦게 도착한 요청은 처리하지 않고 바로 실패로 응답한다", async () => {
    renderHook(() => useSessionCheckpointLifecycle(true));
    vi.mocked(setPreparingUpdate).mockClear();
    nativeListener?.({ requestId: 11, ...handoffRequest, requestedAtMs: Date.now() - 72_000 });
    await vi.advanceTimersByTimeAsync(0);
    expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(
      11,
      undefined,
      "session checkpoint request arrived 72s after it was sent",
    );
    // 끝난 요청이 일반 저장을 막거나 인계를 실행하지 않는다.
    expect(flushSessionCheckpoint).not.toHaveBeenCalled();
    expect(setPreparingUpdate).not.toHaveBeenCalled();
  });

  it("늦게 도착한 요청은 남은 시간만 기다리고 얼마나 늦었는지 밝힌다", async () => {
    vi.mocked(flushSessionCheckpoint).mockReturnValueOnce(new Promise(() => {}));
    renderHook(() => useSessionCheckpointLifecycle(true));
    nativeListener?.({ requestId: 12, ...handoffRequest, requestedAtMs: Date.now() - 20_000 });
    await vi.advanceTimersByTimeAsync(14_999);
    expect(acknowledgeSessionCheckpoint).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(
      12,
      undefined,
      "frontend session checkpoint timed out after 35s at checkpoint (arrived 20s late)",
    );
  });

  it("일반 요청도 Rust 기한보다 먼저 실패로 응답한다", async () => {
    vi.mocked(flushSessionCheckpoint).mockReturnValueOnce(new Promise(() => {}));
    renderHook(() => useSessionCheckpointLifecycle(true));
    nativeListener?.({
      requestId: 7,
      reason: "watchdog",
      requireConclusive: false,
      timeoutMs: 20_000,
    });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(
      7,
      undefined,
      "frontend session checkpoint timed out after 15s at checkpoint",
    );
    expect(setPreparingUpdate).not.toHaveBeenCalled();
  });

  it("기한 안에 응답한 요청은 뒤늦은 실패 응답을 남기지 않는다", async () => {
    renderHook(() => useSessionCheckpointLifecycle(true));
    nativeListener?.({ requestId: 8, ...handoffRequest });
    await vi.advanceTimersByTimeAsync(0);
    expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(8, 17);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(acknowledgeSessionCheckpoint).toHaveBeenCalledOnce();
    // 성공한 준비는 설치·재시작이 이어진다. 일반 저장은 계속 막아 둔다.
    expect(setPreparingUpdate).toHaveBeenLastCalledWith(true);
  });

  it("네이티브 상태가 준비 중이면 만료된 요청은 차단을 풀지 않고 네이티브 상태가 푼다", async () => {
    vi.mocked(flushSessionCheckpoint).mockReturnValueOnce(new Promise(() => {}));
    renderHook(() => useSessionCheckpointLifecycle(true));
    const status = vi.mocked(onAppUpdateStatusChanged).mock.calls[0][0];
    // 실제 업데이트에서는 요청보다 준비 상태가 먼저 도착한다.
    status({ operation: "preparing" } as AppUpdateStatus);
    nativeListener?.({ requestId: 13, ...handoffRequest });
    await vi.advanceTimersByTimeAsync(35_000);
    expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(
      13,
      undefined,
      "frontend session checkpoint timed out after 35s at checkpoint",
    );
    expect(setPreparingUpdate).toHaveBeenLastCalledWith(true);
    // 실패 응답을 받은 네이티브가 준비를 끝내며 일반 저장의 차단을 푼다.
    status({ operation: "idle" } as AppUpdateStatus);
    expect(setPreparingUpdate).toHaveBeenLastCalledWith(false);
  });

  it("겹친 업데이트 요청 하나가 만료돼도 다른 요청이 응답하기 전에는 차단을 풀지 않는다", async () => {
    vi.mocked(flushSessionCheckpoint)
      .mockReturnValueOnce(new Promise(() => {}))
      .mockReturnValueOnce(new Promise(() => {}));
    renderHook(() => useSessionCheckpointLifecycle(true));
    nativeListener?.({ requestId: 14, ...handoffRequest });
    await vi.advanceTimersByTimeAsync(10_000);
    nativeListener?.({ requestId: 15, ...handoffRequest });
    await vi.advanceTimersByTimeAsync(25_000);
    expect(acknowledgeSessionCheckpoint).toHaveBeenCalledOnce();
    expect(vi.mocked(acknowledgeSessionCheckpoint).mock.calls[0][0]).toBe(14);
    expect(setPreparingUpdate).toHaveBeenLastCalledWith(true);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(vi.mocked(acknowledgeSessionCheckpoint).mock.calls[1][0]).toBe(15);
    expect(setPreparingUpdate).toHaveBeenLastCalledWith(false);
  });

  it("성공 응답을 Rust가 받지 않으면 차단을 푼다", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(acknowledgeSessionCheckpoint).mockRejectedValueOnce(
      new Error("unknown session checkpoint request"),
    );
    renderHook(() => useSessionCheckpointLifecycle(true));
    nativeListener?.({ requestId: 16, ...handoffRequest });
    await vi.advanceTimersByTimeAsync(0);
    expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(16, 17);
    // 설치로 이어지지 않는 준비가 일반 저장을 계속 막으면 안 된다.
    expect(setPreparingUpdate).toHaveBeenLastCalledWith(false);
    warn.mockRestore();
  });

  it("표시 정보 저장이 끝나지 않으면 단계 이름으로 실패한다", async () => {
    vi.mocked(flushTerminalDisplayContexts).mockReturnValueOnce(new Promise(() => {}));
    renderHook(() => useSessionCheckpointLifecycle(true));
    nativeListener?.({ requestId: 9, ...handoffRequest });
    await vi.advanceTimersByTimeAsync(CHECKPOINT_STAGE_TIMEOUT_MS);
    expect(acknowledgeSessionCheckpoint).toHaveBeenCalledWith(
      9,
      undefined,
      'session checkpoint stage "display" did not respond within 10s',
    );
  });
});
