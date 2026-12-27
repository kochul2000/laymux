import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./tauri-api", () => ({
  writeToTerminal: vi.fn().mockResolvedValue(undefined),
  writeToTerminalForRemote: vi.fn().mockResolvedValue(undefined),
}));

import { writeToTerminal, writeToTerminalForRemote } from "./tauri-api";
import {
  CTRL_L,
  clearWorkspace,
  isNoOpClearResult,
  summarizeClearResult,
  terminalPaneIdsForWorkspace,
} from "./workspace-clear";
import { useTerminalStore } from "@/stores/terminal-store";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { selectTerminalLastInput } from "./terminal-last-input";

function seedWorkspace() {
  useWorkspaceStore.setState({
    workspaces: [
      {
        id: "ws-1",
        name: "Clear",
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
          {
            id: "pane-m",
            x: 0,
            y: 1,
            w: 1,
            h: 0,
            layers: [{ id: "pane-m", view: { type: "MemoView" } }],
            activeLayerId: "pane-m",
          },
        ],
      },
    ],
    activeWorkspaceId: "ws-1",
    workspaceDisplayOrder: [],
  });
}

describe("terminalPaneIdsForWorkspace", () => {
  beforeEach(() => {
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
  });

  it("lists only TerminalView panes, in layout order", () => {
    seedWorkspace();
    expect(terminalPaneIdsForWorkspace("ws-1")).toEqual(["pane-a", "pane-b"]);
  });

  it("returns nothing for an unknown workspace", () => {
    expect(terminalPaneIdsForWorkspace("ws-missing")).toEqual([]);
  });
});

describe("clearWorkspace", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(writeToTerminal).mockResolvedValue(undefined);
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
    useTerminalStore.setState(useTerminalStore.getInitialState());
  });

  function registerReady(paneId: string) {
    useTerminalStore.getState().registerInstance({
      id: `terminal-${paneId}`,
      profile: "PowerShell",
      syncGroup: "ws-1",
      workspaceId: "ws-1",
    });
    useTerminalStore.getState().updateInstanceInfo(`terminal-${paneId}`, { sessionReady: true });
  }

  // ADR-0271: the Remote lease holder's request writes as that holder.
  it.each(["shell", "unknown", "running", "interactiveApp"] as const)(
    "clears input history after a successful write regardless of %s activity",
    async (type) => {
      seedWorkspace();
      registerReady("pane-a");
      useTerminalStore.getState().updateInstanceInfo("terminal-pane-a", {
        activity: { type },
        lastUserInput: "previous",
        lastUserInputAt: 10,
      });
      await clearWorkspace("ws-1");
      expect(selectTerminalLastInput(useTerminalStore.getState().instances[0])).toBeUndefined();
      expect(useTerminalStore.getState().instances[0].lastInputClearedAt).toBeGreaterThan(0);
    },
  );

  it("preserves history when the clear write fails", async () => {
    seedWorkspace();
    registerReady("pane-a");
    useTerminalStore.getState().updateInstanceInfo("terminal-pane-a", {
      lastUserInput: "previous",
      lastUserInputAt: 10,
    });
    vi.mocked(writeToTerminal).mockRejectedValueOnce(new Error("failed"));
    await clearWorkspace("ws-1");
    expect(selectTerminalLastInput(useTerminalStore.getState().instances[0])).toBe("previous");
  });

  it("keeps a newer OSC command when a pending clear write settles", async () => {
    seedWorkspace();
    registerReady("pane-a");
    let finish!: () => void;
    vi.mocked(writeToTerminal).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    const clearing = clearWorkspace("ws-1");
    useTerminalStore.getState().updateInstanceInfo("terminal-pane-a", {
      lastCommand: "new command",
      lastCommandAt: Date.now(),
    });
    finish();
    await clearing;
    expect(selectTerminalLastInput(useTerminalStore.getState().instances[0])).toBe("new command");
  });

  it("broadcasts as the Remote lease holder when one requested the clear", async () => {
    seedWorkspace();
    registerReady("pane-a");

    const result = await clearWorkspace("ws-1", { remoteLeaseId: "lease-1" });

    expect(vi.mocked(writeToTerminalForRemote)).toHaveBeenCalledExactlyOnceWith(
      "terminal-pane-a",
      CTRL_L,
      "lease-1",
    );
    expect(vi.mocked(writeToTerminal)).not.toHaveBeenCalled();
    expect(result.cleared).toEqual(["terminal-pane-a"]);
  });

  it("broadcasts Ctrl+L to every ready terminal pane", async () => {
    seedWorkspace();
    registerReady("pane-a");
    registerReady("pane-b");

    const result = await clearWorkspace("ws-1");

    expect(vi.mocked(writeToTerminal).mock.calls).toEqual([
      ["terminal-pane-a", CTRL_L],
      ["terminal-pane-b", CTRL_L],
    ]);
    expect(result.cleared).toEqual(["terminal-pane-a", "terminal-pane-b"]);
  });

  it("still clears a busy pane — Ctrl+L is safe to send anytime", async () => {
    seedWorkspace();
    registerReady("pane-a");
    useTerminalStore.getState().updateInstanceInfo("terminal-pane-a", {
      activity: { type: "running" },
    });

    const result = await clearWorkspace("ws-1");

    expect(vi.mocked(writeToTerminal)).toHaveBeenCalledWith("terminal-pane-a", CTRL_L);
    expect(result.cleared).toEqual(["terminal-pane-a"]);
  });

  it("skips a pane with no PTY session yet", async () => {
    seedWorkspace();
    useTerminalStore.getState().registerInstance({
      id: "terminal-pane-a",
      profile: "PowerShell",
      syncGroup: "ws-1",
      workspaceId: "ws-1",
    });
    useTerminalStore.getState().updateInstanceInfo("terminal-pane-a", { sessionReady: false });
    registerReady("pane-b");

    const result = await clearWorkspace("ws-1");

    expect(vi.mocked(writeToTerminal)).toHaveBeenCalledExactlyOnceWith("terminal-pane-b", CTRL_L);
    expect(result.skipped).toEqual([{ terminalId: "terminal-pane-a", reason: "notReady" }]);
  });

  it("reports a pane with no registered terminal as not ready", async () => {
    seedWorkspace();
    registerReady("pane-a");
    // pane-b never registered.

    const result = await clearWorkspace("ws-1");

    expect(result.skipped).toEqual([{ terminalId: "terminal-pane-b", reason: "notReady" }]);
  });

  it("keeps clearing other panes when one write fails", async () => {
    seedWorkspace();
    registerReady("pane-a");
    registerReady("pane-b");
    vi.mocked(writeToTerminal).mockImplementation(async (id) => {
      if (id === "terminal-pane-a") throw new Error("terminal is gone");
    });

    const result = await clearWorkspace("ws-1");

    expect(result.cleared).toEqual(["terminal-pane-b"]);
    expect(result.failed).toEqual([{ terminalId: "terminal-pane-a", error: "terminal is gone" }]);
  });

  it("reports an unknown workspace as an empty run rather than throwing", async () => {
    const result = await clearWorkspace("ws-missing");
    expect(result.cleared).toEqual([]);
    expect(vi.mocked(writeToTerminal)).not.toHaveBeenCalled();
  });
});

// 어느 입구로 왔든 다 하지 못한 실행은 남는다 (ADR-0414).
describe("clearWorkspace diagnostic record", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(writeToTerminal).mockResolvedValue(undefined);
    vi.mocked(writeToTerminalForRemote).mockResolvedValue(undefined);
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
    useTerminalStore.setState(useTerminalStore.getInitialState());
  });

  function registerReady(paneId: string) {
    useTerminalStore.getState().registerInstance({
      id: `terminal-${paneId}`,
      profile: "PowerShell",
      syncGroup: "ws-1",
      workspaceId: "ws-1",
    });
    useTerminalStore.getState().updateInstanceInfo(`terminal-${paneId}`, { sessionReady: true });
  }

  it("stays quiet when every terminal was cleared", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    seedWorkspace();
    registerReady("pane-a");
    registerReady("pane-b");

    await clearWorkspace("ws-1");

    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("records a Remote-requested run whose writes were all rejected", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    seedWorkspace();
    registerReady("pane-a");
    vi.mocked(writeToTerminalForRemote).mockRejectedValue(new Error("lease expired"));

    await clearWorkspace("ws-1", { remoteLeaseId: "lease-1" });

    expect(warn.mock.calls).toEqual([
      ["[workspace clear] ws-1: nothing cleared — cleared 0, skipped 1, failed 1"],
      ["[workspace clear] terminal-pane-a: lease expired"],
    ]);
    warn.mockRestore();
  });

  it("records a partial run without calling it a no-op", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    seedWorkspace();
    registerReady("pane-a");

    await clearWorkspace("ws-1");

    expect(warn.mock.calls).toEqual([["[workspace clear] ws-1: cleared 1, skipped 1"]]);
    warn.mockRestore();
  });
});

describe("isNoOpClearResult / summarizeClearResult", () => {
  it("is a no-op only when nothing was cleared", () => {
    expect(isNoOpClearResult({ cleared: [], skipped: [], failed: [] })).toBe(true);
    expect(isNoOpClearResult({ cleared: ["a"], skipped: [], failed: [] })).toBe(false);
  });

  it("names the skip and failure counts", () => {
    expect(
      summarizeClearResult({
        cleared: ["a"],
        skipped: [{ terminalId: "b", reason: "notReady" }],
        failed: [{ terminalId: "c", error: "boom" }],
      }),
    ).toBe("cleared 1, skipped 1, failed 1");
  });

  it("stays short when everything worked", () => {
    expect(summarizeClearResult({ cleared: ["a", "b"], skipped: [], failed: [] })).toBe(
      "cleared 2",
    );
  });
});
