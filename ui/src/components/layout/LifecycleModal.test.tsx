import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppUpdateStatus } from "@/lib/tauri-api";
import { useLifecycleStore } from "@/stores/lifecycle-store";
import { useSettingsStore } from "@/stores/settings-store";

const api = vi.hoisted(() => ({ check: vi.fn(), install: vi.fn(), get: vi.fn(), listen: vi.fn() }));
vi.mock("@/lib/tauri-api", () => ({
  checkAppUpdate: api.check,
  installAppUpdate: api.install,
  getAppUpdateStatus: api.get,
  onAppUpdateStatusChanged: api.listen,
}));
import { LifecycleModal } from "./LifecycleModal";
const status: AppUpdateStatus = {
  enabled: true,
  channel: "beta",
  currentVersion: "1.0.0",
  availableVersion: "1.1.0-beta.1",
  notes: "Release notes",
  publishedAt: null,
  operation: "idle",
  downloadedBytes: 0,
  totalBytes: null,
  checkedAtMs: null,
  lastError: null,
};
beforeEach(() => {
  vi.clearAllMocks();
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  api.listen.mockResolvedValue(() => {});
  api.get.mockResolvedValue(status);
  api.install.mockResolvedValue({ ...status, operation: "downloading" });
  api.check.mockResolvedValue(status);
  useLifecycleStore.setState({
    open: true,
    kind: "update",
    status,
    progress: null,
    preview: false,
    error: null,
    forceClose: null,
  });
});
describe("LifecycleModal", () => {
  it("업데이트 중 현재 작업과 기록을 저장 중인 pane만 표시한다", () => {
    const statusChanged = (preparation: AppUpdateStatus["preparation"]) =>
      act(() =>
        useLifecycleStore
          .getState()
          .receiveStatus({ ...status, operation: "preparing", preparation }),
      );
    const view = render(<LifecycleModal />);
    const line = () => view.container.querySelector(".lifecycle-step-detail");
    statusChanged({
      stage: "checkpoint",
      completed: 0,
      total: null,
      activity: { action: "observe" },
    });
    expect(line()).toHaveTextContent("Checking folders and conversations");
    expect(line()).not.toHaveTextContent("%");
    statusChanged({
      stage: "caching",
      completed: 1,
      total: 4,
      activity: { action: "outputs", pane: { number: 2, workspace: "mdb-workspace" } },
    });
    expect(view.container.querySelectorAll(".lifecycle-step-detail")).toHaveLength(1);
    for (const text of ["Saving history", "pane 2", "mdb-workspace", "1/4", "25%"])
      expect(line()).toHaveTextContent(text);
    statusChanged({ stage: "caching", completed: 4, total: 4, activity: { action: "display" } });
    expect(line()).toHaveTextContent("Saving display context");
    expect(line()).not.toHaveTextContent("pane 2");
  });
  it("종료 시 현재 pane과 세부 작업, 누적 시간을 같은 줄에서 갱신한다", () => {
    vi.useFakeTimers();
    try {
      useLifecycleStore.setState({
        kind: "close",
        progress: {
          stage: "checkpoint",
          completed: 1,
          total: 3,
          startedAt: Date.now(),
          detail: { action: "closing", terminalId: "test-pane" },
        },
      });
      const view = render(<LifecycleModal />);
      const detail = view.container.querySelector(".lifecycle-step-detail")!;
      expect(detail).toHaveTextContent("Closing terminals");
      expect(detail).toHaveTextContent("test-pane");
      act(() => vi.advanceTimersByTime(3000));
      expect(detail).toHaveTextContent("3s");
      expect(detail).toHaveTextContent("1/3");
      act(() => {
        useLifecycleStore.setState({
          error: "verification failed",
          progress: {
            ...useLifecycleStore.getState().progress!,
            detail: { action: "closing", terminalId: "test-pane", outcome: "timeout" },
          },
        });
      });
      expect(detail).toHaveTextContent("Timed out");
      expect(screen.queryByRole("progressbar")).toBeNull();
      act(() => vi.advanceTimersByTime(2000));
      expect(detail).toHaveTextContent("3s");
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
  it("restores the real host status after dismissing a shutdown preview", async () => {
    useLifecycleStore.setState({
      kind: "close",
      preview: true,
      cleanup: true,
      progress: { stage: "settling", completed: 200, total: 700 },
      status: { ...status, operation: "preparing" },
    });
    render(<LifecycleModal />);
    fireEvent.click(screen.getByRole("button", { name: "Minimize" }));
    await waitFor(() => expect(useLifecycleStore.getState().status?.operation).toBe("idle"));
    expect(useLifecycleStore.getState().kind).toBe("update");
    expect(useLifecycleStore.getState().preview).toBe(false);
    expect(useLifecycleStore.getState().open).toBe(false);
    expect(api.install).not.toHaveBeenCalled();
  });
  it("확인 화면에서는 데몬이 관리하는 터미널만 계속 실행된다고 안내한다", async () => {
    useSettingsStore.setState({
      exit: { interruptTerminals: true, interruptRounds: 3, settleMs: 700 },
    });
    render(<LifecycleModal />);
    expect(screen.getByText("Beta channel")).toBeInTheDocument();
    expect(
      screen.getByText(/Terminal sessions managed by the daemon keep running/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/interrupted/)).toBeNull();
    expect(api.install).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Update and restart" }));
    await waitFor(() => expect(screen.getByText("Updating Laymux")).toBeInTheDocument());
    expect(api.install).toHaveBeenCalledOnce();
  });
  it("다운로드부터 인계와 설치까지 저장 단계를 표시하지 않는다", () => {
    useLifecycleStore.setState({ status: { ...status, operation: "downloading" } });
    render(<LifecycleModal />);
    const expectNoSaveSteps = () => {
      expect(screen.queryByText("Save restore information")).toBeNull();
      expect(screen.queryByText("Save terminal history")).toBeNull();
      expect(screen.queryByText(/Skipped saving/)).toBeNull();
    };
    expectNoSaveSteps();
    act(() => useLifecycleStore.getState().receiveStatus({ ...status, operation: "preparing" }));
    expect(screen.getByRole("progressbar", { name: "Prepare update" })).toBeInTheDocument();
    const preparation = { stage: "handoff" as const, completed: 1, total: 2 };
    act(() =>
      useLifecycleStore
        .getState()
        .receiveStatus({ ...status, operation: "preparing", preparation }),
    );
    expectNoSaveSteps();
    expect(screen.getByRole("progressbar", { name: "Prepare terminal handoff" })).toHaveAttribute(
      "aria-valuenow",
      "50",
    );
    act(() =>
      useLifecycleStore
        .getState()
        .receiveStatus({ ...status, operation: "installing", preparation }),
    );
    expectNoSaveSteps();
    expect(screen.getByText("Prepare terminal handoff")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Install and restart" })).toBeInTheDocument();
  });
  it("keeps a minimized download running and reopens for preparation", async () => {
    api.get.mockResolvedValue({ ...status, operation: "downloading" });
    useLifecycleStore.setState({ status: { ...status, operation: "downloading" } });
    render(<LifecycleModal />);
    fireEvent.click(screen.getByRole("button", { name: "Minimize" }));
    expect(useLifecycleStore.getState().open).toBe(false);
    act(() =>
      useLifecycleStore.getState().receiveStatus({
        ...status,
        operation: "preparing",
        preparation: { stage: "caching", completed: 1, total: 2 },
      }),
    );
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
    expect(screen.getByText("Save restore information")).toBeInTheDocument();
    expect(screen.getByText("Save terminal history")).toBeInTheDocument();
    fireEvent(screen.getByTestId("lifecycle-modal"), new Event("cancel", { cancelable: true }));
    expect(useLifecycleStore.getState().open).toBe(true);
    expect(api.install).not.toHaveBeenCalled();
    act(() =>
      useLifecycleStore.getState().receiveStatus({
        ...status,
        operation: "installing",
        preparation: { stage: "caching", completed: 2, total: 2 },
      }),
    );
    expect(screen.getByText("Save terminal history")).toBeInTheDocument();
  });
  it("does not show invented percentages for installer work", () => {
    useLifecycleStore.setState({ status: { ...status, operation: "installing" } });
    render(<LifecycleModal />);
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
  });
  it("강행해도 실제 설치 전까지 입력 처리 대기를 표시한다", () => {
    useLifecycleStore.setState({
      status: { ...status, operation: "preparing", forceInstall: true },
    });
    render(<LifecycleModal />);
    expect(screen.getByText("Waiting for terminal input to finish")).toBeInTheDocument();
    expect(screen.queryByText("Starting the installer")).toBeNull();
    expect(screen.queryAllByRole("listitem")).toHaveLength(2);
  });

  it("does not claim skipped preparation succeeded during a forced install", () => {
    useLifecycleStore.setState({
      status: { ...status, operation: "installing", forceInstall: true },
    });
    render(<LifecycleModal />);
    expect(screen.queryByText("Save restore information")).toBeNull();
    expect(screen.queryByText("Save terminal history")).toBeNull();
    expect(screen.getByText("Install and restart")).toBeInTheDocument();
    expect(screen.getByText(/Skipped saving restore information/)).toBeInTheDocument();
  });
  it("offers an explicit loss override after pane preparation fails", async () => {
    const failed = {
      ...status,
      canForceInstall: true,
      lastError: "Cannot identify pane 2",
      preparation: { stage: "checkpoint" as const, completed: 0, total: null },
    };
    api.get.mockResolvedValue(failed);
    useLifecycleStore.setState({ status: failed, error: failed.lastError });
    render(<LifecycleModal />);
    expect(screen.getByRole("alert")).toHaveTextContent(/Unsaved work/);
    expect(api.install).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Accept loss and update" }));
    await waitFor(() => expect(api.install).toHaveBeenCalledWith(true));
  });
  it("does not offer the override for a download failure", () => {
    useLifecycleStore.setState({ error: "Download failed" });
    render(<LifecycleModal />);
    expect(screen.queryByRole("button", { name: "Accept loss and update" })).toBeNull();
  });
  it("keeps the loss warning when reopening a failed update", () => {
    useLifecycleStore.setState({
      status: { ...status, canForceInstall: true, lastError: "Cannot identify pane 2" },
    });
    useLifecycleStore.getState().openUpdate();
    render(<LifecycleModal />);
    expect(screen.getByRole("alert")).toHaveTextContent("Unsaved work");
  });
  it("keeps close cancellation and explicit loss override available after pane failure", () => {
    const forceClose = vi.fn();
    const cancelClose = vi.fn();
    useLifecycleStore.setState({
      kind: "close",
      error: "Cannot identify pane 2",
      forceClose,
      cancelClose,
    });
    render(<LifecycleModal />);
    expect(screen.getByRole("button", { name: "Cancel closing" })).toBeEnabled();
    expect(screen.getByRole("alert")).toHaveTextContent(/Unsaved work/);
    fireEvent.click(screen.getByRole("button", { name: "Accept loss and close" }));
    expect(forceClose).toHaveBeenCalledOnce();
    expect(cancelClose).not.toHaveBeenCalled();
  });
  it("does not surface a background check error as an explicit action failure", async () => {
    api.get.mockResolvedValue({ ...status, lastError: "background network error" });
    render(<LifecycleModal />);
    await act(async () => {});
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    api.check.mockResolvedValue({ ...status, lastError: "explicit check failed" });
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("explicit check failed");
  });
});
