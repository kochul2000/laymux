import { renderHook, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useHiddenTerminalAutoClose } from "./useHiddenTerminalAutoClose";
import { useUiStore } from "@/stores/ui-store";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useTerminalStore } from "@/stores/terminal-store";
import { areHiddenPaneIdsEligible } from "@/lib/hidden-eviction-eligibility";
import type { Workspace } from "@/stores/types";

vi.mock("@/lib/tauri-api", () => ({
  checkpointAndCloseHiddenTerminals: vi.fn(),
}));

import { checkpointAndCloseHiddenTerminals } from "@/lib/tauri-api";

const wsA: Workspace = {
  id: "wsA",
  name: "A",
  panes: [
    {
      id: "p1",
      x: 0,
      y: 0,
      w: 1,
      h: 1,
      layers: [{ id: "p1", view: { type: "TerminalView" } }],
      activeLayerId: "p1",
    },
  ],
};
const wsB: Workspace = {
  id: "wsB",
  name: "B",
  panes: [
    {
      id: "p2",
      x: 0,
      y: 0,
      w: 1,
      h: 1,
      layers: [{ id: "p2", view: { type: "TerminalView" } }],
      activeLayerId: "p2",
    },
  ],
};

describe("useHiddenTerminalAutoClose", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    vi.clearAllMocks();
    useUiStore.setState(useUiStore.getInitialState());
    useSettingsStore.setState(useSettingsStore.getInitialState());
    useTerminalStore.setState({ instances: [] });
    useTerminalStore.getState().registerInstance({
      id: "terminal-p2",
      profile: "PowerShell",
      syncGroup: "wsB",
      workspaceId: "wsB",
    });
    useTerminalStore.getState().updateInstanceInfo("terminal-p2", { sessionReady: true });
    // Active workspace is wsA; wsB is in the background and eligible for eviction.
    useWorkspaceStore.setState({
      workspaces: [wsA, wsB],
      activeWorkspaceId: "wsA",
      pendingWorkspaceCloses: [],
    });
    vi.mocked(checkpointAndCloseHiddenTerminals).mockImplementation(async (terminalIds) => ({
      closedTerminalIds: [...terminalIds],
      failedTerminalIds: [],
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("닫기 대기 중 숨긴 pane도 자동 종료하지 않는다", async () => {
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 1 });
    useUiStore.getState().togglePaneHidden("p2");
    useWorkspaceStore.setState({
      pendingWorkspaceCloses: [{ id: "wsB", name: "B", expiresAt: 5000 }],
    });
    renderHook(() => useHiddenTerminalAutoClose());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4999);
    });
    expect(checkpointAndCloseHiddenTerminals).not.toHaveBeenCalled();
    expect(areHiddenPaneIdsEligible(["p2"])).toBe(false);
  });

  it("characterizes repeated failed eviction across two hours without revisiting the pane", async () => {
    // Model persistent checkpoint failure and retry occupancy, not input loss.
    // Scoped backend admission keeps unrelated input usable during requests.
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    let inFlight = false;
    let inFlightSamples = 0;
    let samples = 0;
    vi.mocked(checkpointAndCloseHiddenTerminals).mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          inFlight = true;
          setTimeout(() => {
            inFlight = false;
            reject(new Error("Session attribution is not conclusive for terminal-p2: unknown"));
          }, 3_000);
        }),
    );
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 600 });
    useUiStore.getState().toggleWorkspaceHidden("wsB");
    const { unmount } = renderHook(() => useHiddenTerminalAutoClose());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(599_000);
    });
    expect(checkpointAndCloseHiddenTerminals).not.toHaveBeenCalled();
    const sampleTimer = setInterval(() => {
      samples += 1;
      if (inFlight) inFlightSamples += 1;
    }, 100);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1_000);
    });
    clearInterval(sampleTimer);
    expect(vi.mocked(checkpointAndCloseHiddenTerminals).mock.calls.length).toBeGreaterThan(1_400);
    expect(inFlightSamples / samples).toBeGreaterThan(0.55);
    console.info("hidden-eviction diagnostic", {
      simulatedHours: 2,
      attempts: vi.mocked(checkpointAndCloseHiddenTerminals).mock.calls.length,
      inFlightSamples,
      samples,
      inFlightFraction: inFlightSamples / samples,
    });
    expect(useUiStore.getState().evictedPaneIds.has("p2")).toBe(false);
    unmount();
    await vi.advanceTimersByTimeAsync(5_000);
    warning.mockRestore();
  });

  it("records a repeating eviction failure once, and again when its reason changes", async () => {
    // 실패한 회수는 5초마다 다시 시도된다. 같은 사유를 시도마다 남기면 진단 기록이 그 줄로 찬다.
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    let reason = "Session attribution is not conclusive for terminal-p2: unknown";
    vi.mocked(checkpointAndCloseHiddenTerminals).mockImplementation(() =>
      Promise.reject(new Error(reason)),
    );
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 600 });
    useUiStore.getState().toggleWorkspaceHidden("wsB");
    const { unmount } = renderHook(() => useHiddenTerminalAutoClose());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(630_000);
    });
    expect(vi.mocked(checkpointAndCloseHiddenTerminals).mock.calls.length).toBeGreaterThan(3);
    expect(warning).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenLastCalledWith(
      "[hidden-auto-close] Session checkpoint failed; eviction deferred:",
      expect.objectContaining({ message: reason }),
    );

    reason = "frontend session checkpoint timed out";
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(warning).toHaveBeenCalledTimes(2);
    expect(warning).toHaveBeenLastCalledWith(
      "[hidden-auto-close] Session checkpoint failed; eviction deferred:",
      expect.objectContaining({ message: reason }),
    );
    unmount();
    warning.mockRestore();
  });

  it("treats eviction failures that differ only in their numbers as one failure", async () => {
    // 시간 초과의 사유는 시도마다 걸린 초가 다르다.
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    let attempt = 0;
    vi.mocked(checkpointAndCloseHiddenTerminals).mockImplementation(() => {
      attempt += 1;
      return Promise.reject(
        new Error(
          `frontend session checkpoint timed out after 15s (unanswered: attribution ${attempt}s)`,
        ),
      );
    });
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 600 });
    useUiStore.getState().toggleWorkspaceHidden("wsB");
    const { unmount } = renderHook(() => useHiddenTerminalAutoClose());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(630_000);
    });
    expect(attempt).toBeGreaterThan(3);
    expect(warning).toHaveBeenCalledTimes(1);
    unmount();
    warning.mockRestore();
  });

  it("folds eviction failures that take turns", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    let attempt = 0;
    vi.mocked(checkpointAndCloseHiddenTerminals).mockImplementation(() => {
      attempt += 1;
      return Promise.reject(
        new Error(attempt % 2 ? "frontend session checkpoint timed out" : "not conclusive"),
      );
    });
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 600 });
    useUiStore.getState().toggleWorkspaceHidden("wsB");
    const { unmount } = renderHook(() => useHiddenTerminalAutoClose());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(630_000);
    });
    expect(attempt).toBeGreaterThan(4);
    expect(warning).toHaveBeenCalledTimes(2);
    unmount();
    warning.mockRestore();
  });

  it("records a failure that keeps repeating once per five minutes", async () => {
    // 호스트가 줄을 남기지 않는 실패도 있다. 몇 시간 뒤에도 이어지는지는 이 줄로 안다.
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(checkpointAndCloseHiddenTerminals).mockImplementation(() =>
      Promise.reject(new Error("not conclusive")),
    );
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 600 });
    useUiStore.getState().toggleWorkspaceHidden("wsB");
    const { unmount } = renderHook(() => useHiddenTerminalAutoClose());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(630_000);
    });
    expect(warning).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(600_000);
    });
    expect(warning).toHaveBeenCalledTimes(3);
    unmount();
    warning.mockRestore();
  });

  it("keeps kept terminals apart even when their names differ only in a number", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    let attempt = 0;
    vi.mocked(checkpointAndCloseHiddenTerminals).mockImplementation(async () => {
      attempt += 1;
      return {
        closedTerminalIds: [],
        failedTerminalIds: [attempt % 2 ? "terminal-p2" : "terminal-p3"],
      };
    });
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 600 });
    useUiStore.getState().toggleWorkspaceHidden("wsB");
    const { unmount } = renderHook(() => useHiddenTerminalAutoClose());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(630_000);
    });
    expect(attempt).toBeGreaterThan(4);
    expect(warning).toHaveBeenCalledTimes(2);
    unmount();
    warning.mockRestore();
  });

  it("records kept terminals once while the backend keeps the same ones", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(checkpointAndCloseHiddenTerminals).mockImplementation(async (terminalIds) => ({
      closedTerminalIds: [],
      failedTerminalIds: [...terminalIds],
    }));
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 600 });
    useUiStore.getState().toggleWorkspaceHidden("wsB");
    const { unmount } = renderHook(() => useHiddenTerminalAutoClose());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(630_000);
    });
    expect(vi.mocked(checkpointAndCloseHiddenTerminals).mock.calls.length).toBeGreaterThan(3);
    expect(warning).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenLastCalledWith(
      "[hidden-auto-close] Backend kept terminals whose eviction could not complete:",
      ["terminal-p2"],
    );
    unmount();
    warning.mockRestore();
  });

  it("records the same eviction failure again after an eviction that completed", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const reason = "frontend session checkpoint timed out";
    let failing = true;
    vi.mocked(checkpointAndCloseHiddenTerminals).mockImplementation(async (terminalIds) => {
      if (failing) throw new Error(reason);
      return { closedTerminalIds: [...terminalIds], failedTerminalIds: [] };
    });
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 600 });
    useUiStore.getState().toggleWorkspaceHidden("wsB");
    const { unmount } = renderHook(() => useHiddenTerminalAutoClose());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(620_000);
    });
    expect(warning).toHaveBeenCalledTimes(1);

    failing = false;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(useUiStore.getState().evictedPaneIds.has("p2")).toBe(true);

    // 다시 보였다가 숨겨진 pane의 회수가 같은 사유로 실패하면 새 실패다.
    failing = true;
    act(() => useUiStore.getState().toggleWorkspaceHidden("wsB"));
    act(() => useUiStore.getState().toggleWorkspaceHidden("wsB"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(620_000);
    });
    expect(warning).toHaveBeenCalledTimes(2);
    unmount();
    warning.mockRestore();
  });

  it("does not request eviction for a never-started hidden pane", async () => {
    useTerminalStore.getState().updateInstanceInfo("terminal-p2", { sessionReady: false });
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(checkpointAndCloseHiddenTerminals).mockResolvedValue({
      closedTerminalIds: [],
      failedTerminalIds: ["terminal-p2"],
    });
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 10 });
    useUiStore.getState().toggleWorkspaceHidden("wsB");
    const { unmount } = renderHook(() => useHiddenTerminalAutoClose());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(checkpointAndCloseHiddenTerminals).not.toHaveBeenCalled();
    expect(useUiStore.getState().evictedPaneIds.has("p2")).toBe(false);
    unmount();
    warning.mockRestore();
  });

  it("does nothing when the timeout is disabled (0)", () => {
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 0 });
    useUiStore.getState().toggleWorkspaceHidden("wsB");
    renderHook(() => useHiddenTerminalAutoClose());
    act(() => vi.advanceTimersByTime(60_000));
    expect(useUiStore.getState().evictedPaneIds.size).toBe(0);
  });

  it("evicts a hidden background pane after the timeout", async () => {
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 10 });
    useUiStore.getState().toggleWorkspaceHidden("wsB");
    renderHook(() => useHiddenTerminalAutoClose());

    // Before the timeout: no eviction.
    act(() => vi.advanceTimersByTime(5_000));
    expect(useUiStore.getState().evictedPaneIds.has("p2")).toBe(false);

    // After the timeout: p2 is evicted, p1 (active workspace) never is.
    await act(async () => {
      vi.advanceTimersByTime(6_000);
      await Promise.resolve();
    });
    expect(useUiStore.getState().evictedPaneIds.has("p2")).toBe(true);
    expect(useUiStore.getState().evictedPaneIds.has("p1")).toBe(false);
  });

  it("never evicts panes in the active workspace even when flagged hidden", () => {
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 10 });
    useUiStore.getState().togglePaneHidden("p1"); // p1 is in active wsA
    renderHook(() => useHiddenTerminalAutoClose());
    act(() => vi.advanceTimersByTime(30_000));
    expect(useUiStore.getState().evictedPaneIds.has("p1")).toBe(false);
  });

  it("clears eviction when the pane is un-hidden", async () => {
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 10 });
    useUiStore.getState().toggleWorkspaceHidden("wsB");
    renderHook(() => useHiddenTerminalAutoClose());
    await act(async () => {
      vi.advanceTimersByTime(15_000);
      await Promise.resolve();
    });
    expect(useUiStore.getState().evictedPaneIds.has("p2")).toBe(true);

    // Un-hide wsB -> the store subscription drops the eviction immediately.
    act(() => {
      useUiStore.getState().toggleWorkspaceHidden("wsB");
    });
    expect(useUiStore.getState().evictedPaneIds.has("p2")).toBe(false);
  });

  it("resets the timestamp across hide → unhide → immediate re-hide", async () => {
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 10 });
    const { unmount } = renderHook(() => useHiddenTerminalAutoClose());

    act(() => useUiStore.getState().setWorkspaceHidden("wsB", true));
    await act(async () => {
      vi.advanceTimersByTime(10_000);
      await Promise.resolve();
    });
    expect(useUiStore.getState().evictedPaneIds.has("p2")).toBe(true);

    act(() => {
      useUiStore.getState().setWorkspaceHidden("wsB", false, ["p2"]);
      useUiStore.getState().setWorkspaceHidden("wsB", true);
    });
    expect(useUiStore.getState().evictedPaneIds.has("p2")).toBe(false);

    act(() => vi.advanceTimersByTime(5_000));
    expect(useUiStore.getState().evictedPaneIds.has("p2")).toBe(false);
    await act(async () => {
      vi.advanceTimersByTime(5_000);
      await Promise.resolve();
    });
    expect(useUiStore.getState().evictedPaneIds.has("p2")).toBe(true);
    unmount();
  });

  it("re-evaluates immediately when the active workspace changes", async () => {
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 10 });
    useUiStore.getState().setWorkspaceHidden("wsB", true);
    renderHook(() => useHiddenTerminalAutoClose());
    await act(async () => {
      vi.advanceTimersByTime(10_000);
      await Promise.resolve();
    });
    expect(useUiStore.getState().evictedPaneIds.has("p2")).toBe(true);

    act(() => useWorkspaceStore.getState().setActiveWorkspace("wsB"));
    expect(useUiStore.getState().evictedPaneIds.has("p2")).toBe(false);
  });

  it("clears prior evictions when the feature is disabled at runtime", async () => {
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 10 });
    useUiStore.getState().toggleWorkspaceHidden("wsB");
    renderHook(() => useHiddenTerminalAutoClose());
    await act(async () => {
      vi.advanceTimersByTime(15_000);
      await Promise.resolve();
    });
    expect(useUiStore.getState().evictedPaneIds.has("p2")).toBe(true);

    act(() => {
      useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 0 });
      vi.advanceTimersByTime(5_000);
    });
    expect(useUiStore.getState().evictedPaneIds.size).toBe(0);
  });

  it("does not evict after a pending barrier when the feature was disabled", async () => {
    let finishCheckpoint: (() => void) | undefined;
    vi.mocked(checkpointAndCloseHiddenTerminals).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishCheckpoint = () =>
            resolve({ closedTerminalIds: ["terminal-p2"], failedTerminalIds: [] });
        }),
    );
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 10 });
    useUiStore.getState().toggleWorkspaceHidden("wsB");
    renderHook(() => useHiddenTerminalAutoClose());
    act(() => vi.advanceTimersByTime(10_000));
    expect(checkpointAndCloseHiddenTerminals).toHaveBeenCalledWith(["terminal-p2"]);

    act(() => useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 0 }));
    await act(async () => {
      finishCheckpoint?.();
      await Promise.resolve();
      vi.advanceTimersByTime(0);
    });

    expect(useUiStore.getState().evictedPaneIds.size).toBe(0);
  });

  it("withdraws a pending target when the current timeout makes it unexpired", async () => {
    vi.mocked(checkpointAndCloseHiddenTerminals).mockImplementationOnce(
      () => new Promise(() => undefined),
    );
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 10 });
    useUiStore.getState().toggleWorkspaceHidden("wsB");
    renderHook(() => useHiddenTerminalAutoClose());

    act(() => vi.advanceTimersByTime(10_000));
    expect(areHiddenPaneIdsEligible(["p2"])).toBe(true);

    act(() => useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 3_600 }));
    expect(areHiddenPaneIdsEligible(["p2"])).toBe(false);
  });

  it("evicts only PTYs that the backend closed after its checkpoint transaction", async () => {
    vi.mocked(checkpointAndCloseHiddenTerminals).mockResolvedValueOnce({
      closedTerminalIds: [],
      failedTerminalIds: ["terminal-p2"],
    });
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 10 });
    useUiStore.getState().toggleWorkspaceHidden("wsB");
    renderHook(() => useHiddenTerminalAutoClose());

    await act(async () => {
      vi.advanceTimersByTime(10_000);
      await Promise.resolve();
    });

    expect(useUiStore.getState().evictedPaneIds.has("p2")).toBe(false);
  });

  it("records a backend close even if the hook unmounted while the transaction was pending", async () => {
    let finishEviction: (() => void) | undefined;
    vi.mocked(checkpointAndCloseHiddenTerminals).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishEviction = () =>
            resolve({ closedTerminalIds: ["terminal-p2"], failedTerminalIds: [] });
        }),
    );
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 10 });
    useUiStore.getState().toggleWorkspaceHidden("wsB");
    const { unmount } = renderHook(() => useHiddenTerminalAutoClose());
    act(() => vi.advanceTimersByTime(10_000));
    unmount();

    await act(async () => {
      finishEviction?.();
      await Promise.resolve();
    });

    expect(useUiStore.getState().evictedPaneIds.has("p2")).toBe(true);
  });

  it("remounts a no-longer-hidden pane when an earlier effect reports a late backend close", async () => {
    let finishEviction: (() => void) | undefined;
    vi.mocked(checkpointAndCloseHiddenTerminals).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishEviction = () =>
            resolve({ closedTerminalIds: ["terminal-p2"], failedTerminalIds: [] });
        }),
    );
    useSettingsStore.getState().setWorkspaceSelector({ hiddenAutoCloseSeconds: 10 });
    useUiStore.getState().toggleWorkspaceHidden("wsB");
    const first = renderHook(() => useHiddenTerminalAutoClose());
    act(() => vi.advanceTimersByTime(10_000));
    first.unmount();

    // Model StrictMode's effect restart, then make the pane ineligible before
    // the transaction started by the retired effect returns.
    const current = renderHook(() => useHiddenTerminalAutoClose());
    act(() => useUiStore.getState().toggleWorkspaceHidden("wsB"));
    await act(async () => {
      finishEviction?.();
      await Promise.resolve();
    });

    expect(useUiStore.getState().evictedPaneIds.has("p2")).toBe(false);
    current.unmount();
  });
});
