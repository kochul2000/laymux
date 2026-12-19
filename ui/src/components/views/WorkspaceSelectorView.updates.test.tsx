import { act, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { makeSlot } from "@/lib/pane-layers";
import { observeTerminalTask } from "@/lib/terminal-task-observers";
import { subscribeTerminalTasks } from "@/lib/terminal-task-subscription";
import { computeWorkspaceSummary } from "@/lib/workspace-summary";
import { useGridStore } from "@/stores/grid-store";
import { useTerminalDisplayStore } from "@/stores/terminal-display-store";
import { useTerminalStore } from "@/stores/terminal-store";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { WorkspaceSelectorView } from "./WorkspaceSelectorView";
import { WorkspaceIdentity } from "./workspace-selector/WorkspaceIdentity";

vi.mock("@/lib/workspace-summary", { spy: true });
vi.mock("./workspace-selector/WorkspaceIdentity", { spy: true });
vi.mock("@/hooks/usePortDetection", () => {
  const ports = [{ port: 3001 }, { port: 3000 }, { port: 3001 }];
  return { usePortDetection: () => ports };
});

function slot(id: string) {
  return makeSlot(id, { x: 0, y: 0, w: 1, h: 1 }, { type: "TerminalView", profile: "PowerShell" });
}

const terminal = useTerminalStore.getState();
const workspace = useWorkspaceStore.getState();
const display = useTerminalDisplayStore.getState();

beforeEach(() => {
  vi.clearAllMocks();
  useWorkspaceStore.setState({
    ...useWorkspaceStore.getInitialState(),
    workspaces: [
      { id: "a", name: "A", panes: [slot("one")] },
      { id: "b", name: "B", panes: [slot("two")] },
    ],
    activeWorkspaceId: "a",
  });
  useTerminalStore.setState({ instances: [] });
  useTerminalDisplayStore.setState({ contexts: {} });
  useGridStore.setState({ focusedPaneIndex: 0 });
  terminal.registerInstance({
    id: "terminal-one",
    workspaceId: "a",
    profile: "PowerShell",
    syncGroup: "a",
  });
});

it("제목·CWD·활동·저장된 표시 문맥 변경은 해당 워크스페이스만 요약하고 렌더한다", () => {
  render(<WorkspaceSelectorView />);
  function checkUpdate(update: () => void, id: string) {
    vi.clearAllMocks();
    act(update);
    expect(vi.mocked(computeWorkspaceSummary).mock.calls.map(([wsId]) => wsId)).toEqual([id]);
    expect(vi.mocked(WorkspaceIdentity).mock.calls.map(([props]) => props.name)).toEqual([
      id.toUpperCase(),
    ]);
  }
  checkUpdate(() => terminal.updateInstanceInfo("terminal-one", { title: "제목" }), "a");
  checkUpdate(() => terminal.updateInstanceInfo("terminal-one", { cwd: "/변경" }), "a");
  expect(screen.getByTestId("pane-row-one")).toHaveTextContent("/변경");
  checkUpdate(
    () => terminal.updateInstanceInfo("terminal-one", { activity: { type: "running" } }),
    "a",
  );
  checkUpdate(
    () =>
      display.setContext("terminal-two", {
        version: 1,
        profile: "PowerShell",
        lastUserInput: "저장된 입력",
        lastUserInputAt: 1,
      }),
    "b",
  );
  expect(screen.getByTestId("pane-row-two")).toHaveTextContent("저장된 입력");
});

it("이동·삭제·프로필 교체 뒤 이전 인스턴스나 표시 문맥을 사용하지 않는다", () => {
  terminal.updateInstanceInfo("terminal-one", { cwd: "/이전" });
  display.setContext("terminal-two", {
    version: 1,
    profile: "PowerShell",
    lastUserInput: "이전 입력",
    lastUserInputAt: 1,
  });
  render(<WorkspaceSelectorView />);
  expect(screen.getByTestId("pane-row-two")).toHaveTextContent("이전 입력");
  act(() => {
    workspace.movePaneToWorkspace("one", "b");
    terminal.updateInstanceInfo("terminal-one", { workspaceId: "b", cwd: "/이동" });
    workspace.setActiveWorkspace("b");
  });
  expect(screen.getByTestId("workspace-item-a")).not.toHaveTextContent("/이전");
  const target = screen.getByTestId("workspace-item-b");
  expect(within(target).getByTestId("pane-row-one")).toHaveTextContent("/이동");
  expect(screen.getByTestId("pane-row-one").style.background).toBe("");
  act(() => useGridStore.getState().setFocusedPane(1));
  expect(screen.getByTestId("pane-row-one").style.background).toContain("var(--accent-12)");
  act(() => {
    workspace.removePaneById("one");
    terminal.unregisterInstance("terminal-one");
    workspace.setPaneView(0, { type: "TerminalView", profile: "WSL" });
  });
  expect(screen.queryByTestId("pane-row-one")).toBeNull();
  expect(target).not.toHaveTextContent("이전 입력");
  expect(screen.getByTestId("pane-row-two")).toHaveTextContent("WSL");
});

it("전환할 때만 새 활성 워크스페이스에 정렬한 포트 목록을 적용한다", () => {
  const ports = () =>
    vi
      .mocked(computeWorkspaceSummary)
      .mock.results.map(({ value }) => [value.workspaceId, value.ports]);
  render(<WorkspaceSelectorView />);
  expect(ports()).toEqual([
    ["a", [3000, 3001]],
    ["b", []],
  ]);
  vi.clearAllMocks();
  act(() => workspace.setActiveWorkspace("b"));
  expect(ports()).toEqual([
    ["a", []],
    ["b", [3000, 3001]],
  ]);
});

it("작업 관측이 만료되면 해당 행의 상태만 갱신한다", () => {
  vi.useFakeTimers();
  const stop = subscribeTerminalTasks();
  try {
    observeTerminalTask("terminal-one", { state: "running", expiresAfter: 1000 });
    render(<WorkspaceSelectorView />);
    vi.clearAllMocks();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(
      vi
        .mocked(computeWorkspaceSummary)
        .mock.calls.map(([id, instances]) => [id, instances[0].task?.observation]),
    ).toEqual([["a", "stale"]]);
  } finally {
    stop();
    vi.useRealTimers();
  }
});
