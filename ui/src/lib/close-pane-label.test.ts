import { beforeEach, expect, it } from "vitest";
import i18n from "@/i18n";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { useDockStore } from "@/stores/dock-store";
import { paneLabel } from "./close-pane-label";

beforeEach(async () => {
  await i18n.changeLanguage("ko");
  useWorkspaceStore.setState({
    workspaces: [
      {
        id: "ws",
        name: "백엔드",
        panes: [
          {
            id: "right",
            x: 0.5,
            y: 0,
            w: 0.5,
            h: 1,
            layers: [{ id: "right", view: { type: "TerminalView" } }],
            activeLayerId: "right",
          },
          {
            id: "left",
            x: 0,
            y: 0,
            w: 0.5,
            h: 1,
            layers: [{ id: "left", view: { type: "TerminalView" } }],
            activeLayerId: "left",
          },
        ],
      },
    ],
  });
  useDockStore.setState({ docks: [] });
});

it("종료 대상의 워크스페이스와 공간 순번을 표시한다", () => {
  expect(paneLabel("terminal-right")).toBe("pane 2 · 백엔드");
  expect(paneLabel("terminal-left")).toBe("pane 1 · 백엔드");
  expect(paneLabel("terminal-other")).toBe("terminal-other");
});
