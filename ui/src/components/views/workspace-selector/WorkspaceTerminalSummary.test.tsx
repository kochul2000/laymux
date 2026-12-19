import { act, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { observeTask } from "@/lib/terminal-task";
import { computeWorkspaceSummary } from "@/lib/workspace-summary";
import { useSettingsStore } from "@/stores/settings-store";
import { WorkspaceTerminalSummary } from "./WorkspaceTerminalSummary";

it("제목·CWD·작업 상태와 포커스만 바뀌면 새 좌표 배열에서도 미니맵을 다시 그리지 않는다", () => {
  const panes = [
    { x: 0, y: 0, w: 0.5, h: 1 },
    { x: 0.5, y: 0, w: 0.5, h: 1 },
  ];
  const terminal = computeWorkspaceSummary(
    "ws",
    [
      {
        id: "t",
        workspaceId: "ws",
        label: "WSL",
        profile: "WSL",
        syncGroup: "ws",
        lastActivityAt: 0,
        isFocused: false,
      },
    ],
    new Map(),
    [],
  ).terminalSummaries[0];
  const props = { terminal, isActive: true, paneIndex: 1, pathEllipsis: "start" as const };
  // PaneMinimap 본체는 렌더마다 입력 배열의 map으로 각 슬롯의 SVG rect를 만든다.
  const draw = vi.spyOn(panes, "map");
  const { rerender } = render(<WorkspaceTerminalSummary {...props} minimapPanes={panes} />);
  expect(draw).toHaveBeenCalledOnce();
  function update(change: Partial<typeof terminal>, focused = false) {
    const next = structuredClone(panes);
    const redraw = vi.spyOn(next, "map");
    rerender(
      <WorkspaceTerminalSummary
        {...props}
        terminal={{ ...terminal, ...change }}
        minimapPanes={next}
        isFocusedPane={focused}
      />,
    );
    expect(redraw).not.toHaveBeenCalled();
  }
  update({ title: "test" });
  update({ cwd: "/repo" });
  expect(screen.getByText("/repo")).toBeInTheDocument();
  const task = observeTask(
    undefined,
    { source: "shell", taskId: "1", sequence: 1, state: "running" },
    0,
  );
  update({ task });
  expect(
    screen.getByTestId("pane-cmd-badge-t").querySelector('[data-status-icon="working"]'),
  ).toBeInTheDocument();
  expect(screen.getByTestId("pane-minimap-t")).toHaveStyle({ opacity: "0.5" });
  update({ task }, true);
  expect(screen.getByTestId("pane-minimap-t")).toHaveStyle({ opacity: "1" });

  const { display } = useSettingsStore.getState().workspaceSelector;
  act(() =>
    useSettingsStore.getState().setWorkspaceSelector({ display: { ...display, minimap: false } }),
  );
  expect(screen.queryByTestId("pane-minimap")).not.toBeInTheDocument();
  act(() => useSettingsStore.getState().setWorkspaceSelector({ display }));
  expect(
    screen.getByTestId("pane-minimap").querySelector('[data-highlighted="true"]'),
  ).toHaveAttribute("x", "9");
});
