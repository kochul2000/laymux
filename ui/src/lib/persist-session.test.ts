import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { createCloseProgress } from "./close-progress";

let nextLocalRevision = 1;
function makeLocalCommit(
  settings: import("./tauri-api").Settings,
  coverage: import("./settings-snapshot").TerminalAttributionCoverage[] = [],
) {
  return {
    revision: nextLocalRevision++,
    needsRetry: false,
    unresolvedTerminalIds: [],
    snapshot: {
      workspaces: settings.workspaces,
      docks: settings.docks,
      workspaceDisplayOrder: settings.workspaceDisplayOrder,
      coverage,
      attributionLookupFailed: false,
      cwdLookupFailed: false,
    },
  };
}
vi.mock("./local-session", () => ({
  saveLocalSession: vi.fn(async (settings, coverage) => makeLocalCommit(settings, coverage)),
}));
vi.mock("./session-checkpoint-receipt", () => ({
  captureSessionReceipt: vi.fn().mockResolvedValue(undefined),
  commitSessionReceipt: vi.fn().mockResolvedValue(undefined),
}));
import { captureSessionReceipt, commitSessionReceipt } from "./session-checkpoint-receipt";
import { saveLocalSession } from "./local-session";
import { seedSessionConfiguration } from "./session-configuration";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string) => {
    if (command === "begin_close_checkpoint")
      return { token: "close-proof", reusedCheckpoint: false };
  }),
}));

vi.mock("@/lib/tauri-api", () => ({
  checkpointAndCloseTerminalForRestart: vi.fn(async (id: string) => {
    const { flushSessionCheckpoint } = await import("./persist-session");
    const commit = await flushSessionCheckpoint({
      reason: "restart",
      requireConclusive: true,
      terminalIds: [id],
    });
    if (commit.unresolvedTerminalIds?.includes(id))
      throw new Error("Session checkpoint is not conclusive");
  }),
  saveSettings: vi.fn().mockResolvedValue(undefined),
  loadSettings: vi.fn().mockResolvedValue({}),
  createTerminalSession: vi.fn().mockResolvedValue({}),
  writeToTerminal: vi.fn().mockResolvedValue(undefined),
  resizeTerminal: vi.fn().mockResolvedValue(undefined),
  closeTerminalSession: vi.fn().mockResolvedValue(undefined),
  getSyncGroupTerminals: vi.fn().mockResolvedValue([]),
  handleLxMessage: vi.fn().mockResolvedValue({}),
  onTerminalOutput: vi.fn().mockResolvedValue(() => {}),
  onSyncCwd: vi.fn().mockResolvedValue(() => {}),
  onSyncBranch: vi.fn().mockResolvedValue(() => {}),
  onLxNotify: vi.fn().mockResolvedValue(() => {}),
  onSetTabTitle: vi.fn().mockResolvedValue(() => {}),
  getListeningPorts: vi.fn().mockResolvedValue([]),
  getGitBranch: vi.fn().mockResolvedValue(null),
  sendOsNotification: vi.fn().mockResolvedValue(undefined),
  saveTerminalOutputCache: vi.fn().mockResolvedValue(undefined),
  cleanTerminalOutputCache: vi.fn().mockResolvedValue(0),
  getTerminalCwds: vi.fn().mockResolvedValue({}),
  getClaudeSessionIds: vi.fn().mockResolvedValue({}),
  getCodexSessionIds: vi.fn().mockResolvedValue({}),
  getGrokSessionIds: vi.fn().mockResolvedValue({}),
  getTerminalSessionAttributions: vi.fn().mockResolvedValue({}),
}));

vi.mock("@/lib/interrupt-terminals-on-exit", () => ({
  interruptTerminalsOnExit: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/terminal-serialize-registry", () => ({
  getTerminalSerializeMap: vi.fn().mockReturnValue(new Map()),
  getTerminalInspector: vi.fn(),
  registerTerminalSerializer: vi.fn(),
  unregisterTerminalSerializer: vi.fn(),
}));

import {
  persistSession,
  flushSessionCheckpoint,
  markSessionCheckpointMutation,
  markSessionDisplayMutation,
  saveBeforeClose,
  setBlockPersist,
  cacheTerminalOutputs,
  getCheckpointRunPasses,
  _resetClosingDown,
  truncateFromEnd,
} from "./persist-session";
import { CHECKPOINT_STAGE_TIMEOUT_MS, CHECKPOINT_UNANSWERED_HOLD_MS } from "./checkpoint-deadline";
import {
  saveSettings as saveUserSettings,
  saveTerminalOutputCache,
  cleanTerminalOutputCache,
  getTerminalCwds,
  getClaudeSessionIds,
  getCodexSessionIds,
  getGrokSessionIds,
  getTerminalSessionAttributions,
  checkpointAndCloseTerminalForRestart,
} from "@/lib/tauri-api";
import { interruptTerminalsOnExit } from "@/lib/interrupt-terminals-on-exit";
import { getTerminalSerializeMap } from "@/lib/terminal-serialize-registry";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useDockStore } from "@/stores/dock-store";
import { useTerminalStore, type TerminalActivityInfo } from "@/stores/terminal-store";
import { useTerminalRestartStore } from "@/stores/terminal-restart-store";
import { useNotificationStore } from "@/stores/notification-store";
import { restartPaneView } from "./pane-restart";

afterEach(() => {
  vi.useRealTimers();
});

/** Register a terminal instance the way a mounted TerminalView would. */
function registerLiveTerminal(
  terminalId: string,
  activity: TerminalActivityInfo,
  options: { sessionReady?: boolean } = {},
): void {
  const store = useTerminalStore.getState();
  store.registerInstance({
    id: terminalId,
    profile: "PowerShell",
    syncGroup: "ws-1",
    workspaceId: "ws-1",
  });
  store.updateInstanceInfo(terminalId, {
    sessionReady: options.sessionReady ?? true,
    activity,
  });
}

describe("persistSession", () => {
  it.each([
    ["workspace", "claude", "lastClaudeSession"],
    ["workspace", "codex", "lastCodexSession"],
    ["workspace", "grok", "lastGrokSession"],
    ["dock", "claude", "lastClaudeSession"],
    ["dock", "codex", "lastCodexSession"],
    ["dock", "grok", "lastGrokSession"],
  ] as const)(
    "Restart View checkpoints the current %s %s session before remount",
    async (surface, provider, field) => {
      useTerminalRestartStore.setState({ requests: {} });
      const view = { type: "TerminalView" as const, lastClaudeSession: "stale", lastCwd: "/old" };
      useWorkspaceStore.getState().setPaneView(0, view);
      const dockId = useDockStore.getState().getDock("left")!.panes[0].id;
      useDockStore.getState().setDockPaneView("left", dockId, view);
      const getPane = () =>
        surface === "workspace"
          ? useWorkspaceStore.getState().workspaces[0].panes[0].layers[0]
          : useDockStore.getState().getDock("left")!.panes[0];
      const paneId = getPane().id;
      const terminalId = `terminal-${paneId}`;
      registerLiveTerminal(terminalId, { type: "interactiveApp", name: provider });
      useTerminalStore.getState().updateInstanceInfo(terminalId, { generation: 1 });
      vi.mocked(getTerminalCwds).mockResolvedValue({ [terminalId]: "/current" });
      vi.mocked(getTerminalSessionAttributions).mockResolvedValue({
        [terminalId]: {
          generation: 1,
          state: "identified",
          provider,
          sessionId: "current-session",
        },
      });
      let release!: () => void;
      const saving = new Promise<void>((resolve) => {
        release = resolve;
      });
      vi.mocked(saveLocalSession).mockImplementation(async (settings, coverage) => {
        await saving;
        return makeLocalCommit(settings, coverage);
      });

      const pending = restartPaneView(paneId);
      const duplicate = restartPaneView(paneId);
      expect(useTerminalRestartStore.getState().requests[paneId]).toBeUndefined();
      release();
      expect(await pending).toBe(true);
      expect(await duplicate).toBe(true);
      expect(getPane().view).toEqual({
        type: "TerminalView",
        [field]: "current-session",
        lastCwd: "/current",
      });
      expect(useTerminalRestartStore.getState().requests[paneId]).toMatchObject({
        epoch: 1,
        fresh: true,
        cwd: "/current",
        restoreSession: true,
      });
      expect(saveLocalSession).toHaveBeenCalledOnce();
      expect(checkpointAndCloseTerminalForRestart).toHaveBeenCalledExactlyOnceWith(terminalId, 1);
    },
  );

  it.each([
    "unknown",
    "activeButUnidentified",
    "saveFailed",
    "replaced",
    "viewChanged",
    "unresolved",
  ] as const)("Restart View keeps the live PTY when %s", async (failure) => {
    useTerminalRestartStore.setState({ requests: {} });
    useNotificationStore.setState({ notifications: [] });
    useWorkspaceStore
      .getState()
      .setPaneView(0, { type: "TerminalView", lastClaudeSession: "stale" });
    const paneId = useWorkspaceStore.getState().workspaces[0].panes[0].layers[0].id;
    const terminalId = `terminal-${paneId}`;
    registerLiveTerminal(terminalId, { type: "interactiveApp", name: "Claude" });
    useTerminalStore.getState().updateInstanceInfo(terminalId, { generation: 1 });
    vi.mocked(getTerminalSessionAttributions).mockResolvedValue({
      [terminalId]: {
        generation: 1,
        state:
          failure === "unknown" || failure === "activeButUnidentified" ? failure : "identified",
        provider: "claude",
        sessionId: "current",
      },
    });
    if (failure === "saveFailed")
      vi.mocked(saveLocalSession).mockRejectedValueOnce(new Error("disk full"));
    if (failure === "replaced")
      vi.mocked(saveLocalSession).mockImplementationOnce(async (settings, coverage) => {
        useTerminalStore.getState().updateInstanceInfo(terminalId, { generation: 2 });
        return makeLocalCommit(settings, coverage);
      });
    if (failure === "viewChanged")
      vi.mocked(saveLocalSession).mockImplementationOnce(async (settings, coverage) => {
        useWorkspaceStore.getState().setPaneView(0, { type: "MemoView" });
        return makeLocalCommit(settings, coverage);
      });
    if (failure === "unresolved")
      vi.mocked(saveLocalSession).mockImplementationOnce(async (settings, coverage) => ({
        ...makeLocalCommit(settings, coverage),
        needsRetry: true,
        unresolvedTerminalIds: [terminalId],
      }));
    expect(await restartPaneView(paneId)).toBe(false);
    expect(useTerminalRestartStore.getState().requests[paneId]).toBeUndefined();
    if (failure !== "replaced" && failure !== "viewChanged")
      expect(useNotificationStore.getState().notifications).toHaveLength(1);
  });

  it("Restart View clears stale agent IDs when the current terminal is a shell", async () => {
    useTerminalRestartStore.setState({ requests: {} });
    useWorkspaceStore.getState().setPaneView(0, { type: "TerminalView", lastClaudeSession: "old" });
    const paneId = useWorkspaceStore.getState().workspaces[0].panes[0].layers[0].id;
    registerLiveTerminal(`terminal-${paneId}`, { type: "shell" });
    expect(await restartPaneView(paneId)).toBe(true);
    expect(useWorkspaceStore.getState().workspaces[0].panes[0].layers[0].view).not.toHaveProperty(
      "lastClaudeSession",
    );
  });

  it("Restart View recovers an unready terminal with the existing fresh-start path", async () => {
    useTerminalRestartStore.setState({ requests: {} });
    useWorkspaceStore.getState().setPaneView(0, { type: "TerminalView", lastClaudeSession: "old" });
    const paneId = useWorkspaceStore.getState().workspaces[0].panes[0].layers[0].id;
    registerLiveTerminal(`terminal-${paneId}`, { type: "shell" }, { sessionReady: false });
    expect(await restartPaneView(paneId)).toBe(true);
    expect(saveLocalSession).not.toHaveBeenCalled();
    expect(useTerminalRestartStore.getState().requests[paneId]).not.toHaveProperty(
      "restoreSession",
    );
  });

  it("writes a session checkpoint without rewriting seeded user configuration", async () => {
    _resetClosingDown();
    const { collectSettingsSnapshot } = await import("./settings-snapshot");
    seedSessionConfiguration(await collectSettingsSnapshot());
    vi.mocked(saveUserSettings).mockClear();
    await flushSessionCheckpoint({ reason: "completion" });
    expect(saveUserSettings).not.toHaveBeenCalled();
    expect(saveLocalSession).toHaveBeenCalledOnce();
  });
  beforeEach(() => {
    _resetClosingDown();
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
    useSettingsStore.setState(useSettingsStore.getInitialState());
    useDockStore.setState(useDockStore.getInitialState());
    useTerminalStore.setState({ instances: [] });
    vi.clearAllMocks();
    vi.mocked(saveLocalSession).mockImplementation(async (settings, coverage) =>
      makeLocalCommit(settings, coverage),
    );
    vi.mocked(getTerminalCwds).mockResolvedValue({});
    vi.mocked(getClaudeSessionIds).mockResolvedValue({});
    vi.mocked(getCodexSessionIds).mockResolvedValue({});
    vi.mocked(getGrokSessionIds).mockResolvedValue({});
    vi.mocked(getTerminalSessionAttributions).mockImplementation(
      async (claudeAge, codexAge, grokAge) => {
        const [claude, codex, grok] = await Promise.all([
          getClaudeSessionIds(claudeAge),
          getCodexSessionIds(codexAge),
          getGrokSessionIds(grokAge),
        ]);
        const terminalIds = new Set([
          ...useTerminalStore
            .getState()
            .instances.filter((instance) => instance.sessionReady !== false)
            .map((instance) => instance.id),
          ...Object.keys(claude),
          ...Object.keys(codex),
          ...Object.keys(grok),
        ]);
        return Object.fromEntries(
          [...terminalIds].map((terminalId) => {
            const claims = [
              ["claude", claude[terminalId]],
              ["codex", codex[terminalId]],
              ["grok", grok[terminalId]],
            ].filter(([, sessionId]) => sessionId !== undefined);
            if (claims.length === 1 && claims[0][1]) {
              return [
                terminalId,
                {
                  generation: 1,
                  state: "identified",
                  provider: claims[0][0],
                  sessionId: claims[0][1],
                },
              ];
            }
            if (claims.length > 0) {
              return [terminalId, { generation: 1, state: "activeButUnidentified" }];
            }
            const activity = useTerminalStore
              .getState()
              .instances.find((instance) => instance.id === terminalId)?.activity;
            return [
              terminalId,
              {
                generation: 1,
                state: activity?.type === "interactiveApp" ? "activeButUnidentified" : "noAgent",
              },
            ];
          }),
        );
      },
    );
    vi.mocked(interruptTerminalsOnExit).mockResolvedValue(undefined);
  });

  it.each(["codex", "claude", "grok"] as const)(
    "keeps the final %s checkpoint when native requests arrive during exit interrupts",
    async (provider) => {
      const pane = useWorkspaceStore.getState().workspaces[0].panes[0];
      const id = `terminal-${pane.id}`;
      useWorkspaceStore.getState().setPaneView(0, { type: "TerminalView" });
      registerLiveTerminal(id, { type: "interactiveApp", name: provider });
      vi.mocked(getTerminalSessionAttributions).mockResolvedValue({
        [id]: { generation: 1, state: "identified", provider, sessionId: "before-exit" },
      });
      vi.mocked(interruptTerminalsOnExit).mockImplementationOnce(async () => {
        // Real Ctrl+C can retire the process while the window is still settling.
        vi.mocked(getTerminalSessionAttributions).mockResolvedValue({
          [id]: { generation: 1, state: "noAgent" },
        });
        for (const reason of ["watchdog", "eviction", "update"] as const) {
          await expect(
            flushSessionCheckpoint({ reason, requireConclusive: reason !== "watchdog" }),
          ).rejects.toThrow("Window close is in progress");
        }
      });

      await saveBeforeClose();

      expect(getTerminalSessionAttributions).toHaveBeenCalledTimes(2);
      expect(saveLocalSession).toHaveBeenCalledTimes(1);
      const view = vi.mocked(saveLocalSession).mock.calls[0][0].workspaces[0].panes[0].view;
      const field = {
        codex: "lastCodexSession",
        claude: "lastClaudeSession",
        grok: "lastGrokSession",
      } as const;
      expect(view[field[provider]]).toBe("before-exit");
    },
  );

  it("crosses attribution verdicts with mounted, hidden, rendererless and retired panes five times", async () => {
    vi.useFakeTimers();
    let checks = 0;
    try {
      for (let repeat = 0; repeat < 5; repeat++) {
        for (const surface of [
          "focused",
          "unfocused",
          "hidden",
          "rendererless",
          "unvisited",
          "evicted",
        ]) {
          for (const state of [
            "fresh",
            "identified",
            "noAgent",
            "activeButUnidentified",
            "unknown",
          ] as const) {
            _resetClosingDown();
            vi.mocked(saveLocalSession).mockClear();
            useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
            useTerminalStore.setState({ instances: [] });
            const workspace = useWorkspaceStore.getState().workspaces[0];
            const pane = workspace.panes[0];
            useWorkspaceStore
              .getState()
              .setPaneView(0, { type: "TerminalView", lastCodexSession: "old" });
            const id = `terminal-${pane.id}`;
            if (["focused", "unfocused", "hidden", "evicted"].includes(surface)) {
              registerLiveTerminal(id, { type: "shell" });
              if (surface === "focused") useTerminalStore.getState().setTerminalFocus(id);
              if (surface === "evicted") useTerminalStore.getState().unregisterInstance(id);
              if (surface === "hidden") useWorkspaceStore.setState({ activeWorkspaceId: "other" });
            }
            const live = !["unvisited", "evicted"].includes(surface);
            vi.mocked(getTerminalSessionAttributions).mockResolvedValue(
              live
                ? {
                    [id]: {
                      generation: 1,
                      state,
                      ...(["fresh", "identified"].includes(state)
                        ? { provider: "codex", sessionId: "current" }
                        : {}),
                    },
                  }
                : {},
            );
            const result = flushSessionCheckpoint({
              reason: "update",
              requireConclusive: true,
            }).then(
              () => "saved",
              () => "rejected",
            );
            await vi.runAllTimersAsync();
            const rejected = live && ["unknown", "activeButUnidentified"].includes(state);
            expect(await result, `${repeat}/${surface}/${state}`).toBe(
              rejected ? "rejected" : "saved",
            );
            if (rejected) {
              expect(saveLocalSession).toHaveBeenCalledOnce();
              expect(vi.mocked(saveLocalSession).mock.calls[0][1]).toContainEqual(
                expect.objectContaining({ terminalId: id, state }),
              );
            } else {
              const view = vi.mocked(saveLocalSession).mock.calls.at(-1)![0].workspaces[0].panes[0]
                .view;
              expect(view.lastCodexSession).toBe(
                !live ? "old" : state === "identified" ? "current" : undefined,
              );
              expect(view.lastAgentFresh).toBe(live && state === "fresh" ? "codex" : undefined);
            }
            checks++;
          }
        }
      }
      expect(checks).toBe(150);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects every changed observation and permits a stable retry twenty times", async () => {
    vi.useFakeTimers();
    try {
      for (let repeat = 0; repeat < 20; repeat++) {
        for (const change of [
          "session",
          "provider",
          "generation",
          "exit",
          "unidentified",
          "failure",
        ] as const) {
          _resetClosingDown();
          vi.mocked(saveLocalSession).mockClear();
          const pane = useWorkspaceStore.getState().workspaces[0].panes[0];
          const id = `terminal-${pane.id}`;
          const before = {
            generation: 1,
            state: "identified" as const,
            provider: "codex" as const,
            sessionId: "a",
          };
          const after = {
            ...before,
            ...(change === "session" ? { sessionId: "b" } : {}),
            ...(change === "provider" ? { provider: "claude" as const } : {}),
            ...(change === "generation" ? { generation: 2 } : {}),
          };
          const lookup = vi.mocked(getTerminalSessionAttributions);
          lookup.mockReset().mockResolvedValueOnce({ [id]: before });
          if (change === "failure")
            lookup.mockRejectedValueOnce(new Error("injected probe failure"));
          else
            lookup.mockResolvedValueOnce({
              [id]:
                change === "exit"
                  ? { generation: 1, state: "noAgent" }
                  : change === "unidentified"
                    ? { generation: 1, state: "activeButUnidentified" }
                    : after,
            });
          const rejected = flushSessionCheckpoint({
            reason: "update",
            requireConclusive: true,
          }).then(
            () => false,
            () => true,
          );
          await vi.runAllTimersAsync();
          expect(await rejected, `${repeat}/${change}`).toBe(true);
          expect(saveLocalSession).toHaveBeenCalledOnce();
          expect(vi.mocked(saveLocalSession).mock.calls[0][1]).toContainEqual(
            expect.objectContaining({
              terminalId: id,
              state: change === "failure" ? "unknown" : "activeButUnidentified",
            }),
          );
          lookup.mockResolvedValue({ [id]: after });
          const retry = flushSessionCheckpoint({ reason: "update", requireConclusive: true });
          await vi.runAllTimersAsync();
          expect((await retry).coverage.find((entry) => entry.terminalId === id)?.sessionId).toBe(
            after.sessionId,
          );
          expect(saveLocalSession).toHaveBeenCalledTimes(2);
        }
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps update coverage when every checkpoint trigger overlaps in either order twenty times", async () => {
    vi.useFakeTimers();
    try {
      for (let repeat = 0; repeat < 20; repeat++) {
        for (const reason of [
          "mutation",
          "completion",
          "workspaceEntry",
          "watchdog",
          "eviction",
          "update",
        ] as const) {
          for (const updateFirst of [true, false]) {
            _resetClosingDown();
            vi.mocked(saveLocalSession).mockClear();
            const id = `terminal-${useWorkspaceStore.getState().workspaces[0].panes[0].id}`;
            let release!: () => void;
            const gate = new Promise<void>((resolve) => {
              release = resolve;
            });
            const lookup = vi.mocked(getTerminalSessionAttributions);
            const attribution = {
              [id]: {
                generation: 1,
                state: "identified" as const,
                provider: "codex" as const,
                sessionId: "current",
              },
            };
            lookup
              .mockReset()
              .mockImplementationOnce(async () => {
                await gate;
                return attribution;
              })
              .mockResolvedValue(attribution);
            const update = { reason: "update" as const, requireConclusive: true };
            const other = {
              reason,
              requireConclusive: reason === "eviction" || reason === "update",
              terminalIds: [id],
            };
            const first = flushSessionCheckpoint(updateFirst ? update : other);
            const second = flushSessionCheckpoint(updateFirst ? other : update);
            release();
            await vi.runAllTimersAsync();
            expect(await first).toEqual(await second);
            expect(saveLocalSession).toHaveBeenCalledTimes(2);
            expect(lookup.mock.calls.length).toBe(updateFirst || other.requireConclusive ? 4 : 3);
          }
        }
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["workspace", "claude", "lastClaudeSession"],
    ["workspace", "codex", "lastCodexSession"],
    ["workspace", "grok", "lastGrokSession"],
    ["dock", "claude", "lastClaudeSession"],
    ["dock", "codex", "lastCodexSession"],
    ["dock", "grok", "lastGrokSession"],
  ] as const)(
    "%s pane keeps the latest %s checkpoint after its PTY disappears",
    async (surface, provider, field) => {
      const view = {
        type: "TerminalView" as const,
        lastCodexSession: "old-session",
        lastCwd: "/old",
      };
      useWorkspaceStore.getState().setPaneView(0, view);
      const dock = useDockStore.getState().getDock("left")!;
      useDockStore.getState().setDockPaneView("left", dock.panes[0].id, view);
      const getPane = () =>
        surface === "workspace"
          ? useWorkspaceStore.getState().workspaces[0].panes[0].layers[0]
          : useDockStore.getState().getDock("left")!.panes[0];
      const id = `terminal-${getPane().id}`;
      vi.mocked(getTerminalCwds).mockResolvedValue({ [id]: "/latest" });
      vi.mocked(getTerminalSessionAttributions).mockResolvedValue({
        [id]: { generation: 1, state: "identified", provider, sessionId: "latest-session" },
      });
      await flushSessionCheckpoint({
        reason: "eviction",
        requireConclusive: true,
        terminalIds: [id],
      });

      // The backend has closed the hidden PTY; the next checkpoint has no attribution.
      vi.mocked(getTerminalCwds).mockResolvedValue({});
      vi.mocked(getTerminalSessionAttributions).mockResolvedValue({});
      await persistSession();
      const saved = vi.mocked(saveLocalSession).mock.calls.at(-1)![0];
      const savedPane =
        surface === "workspace"
          ? saved.workspaces[0].panes[0]
          : saved.docks!.find((entry) => entry.position === "left")!.panes![0];
      expect(savedPane.view).toEqual({
        type: "TerminalView",
        [field]: "latest-session",
        lastCwd: "/latest",
      });
      // A remount consumes the view from the live store, without reloading settings.json.
      expect(getPane().view).toEqual(savedPane.view);
    },
  );

  it.each(["noAgent", "activeButUnidentified"] as const)(
    "does not resurrect IDs cleared by a committed %s verdict when lookup later fails",
    async (state) => {
      const ws = useWorkspaceStore.getState();
      ws.setPaneView(0, {
        type: "TerminalView",
        lastClaudeSession: "old-claude",
        lastCodexSession: "old-codex",
        lastGrokSession: "old-grok",
      });
      const id = `terminal-${ws.workspaces[0].panes[0].id}`;
      vi.mocked(getTerminalSessionAttributions).mockResolvedValue({
        [id]: { generation: 1, state },
      });
      await persistSession();
      vi.mocked(getTerminalSessionAttributions).mockRejectedValueOnce(
        new Error("probe unavailable"),
      );
      await persistSession();
      expect(vi.mocked(saveLocalSession).mock.calls.at(-1)![0].workspaces[0].panes[0].view).toEqual(
        {
          type: "TerminalView",
        },
      );
      expect(useWorkspaceStore.getState().workspaces[0].panes[0].layers[0].view).toEqual({
        type: "TerminalView",
      });
    },
  );

  it("publishes metadata only after a successful save and preserves concurrent view edits", async () => {
    const ws = useWorkspaceStore.getState();
    ws.setPaneView(0, { type: "TerminalView", lastCodexSession: "old-session" });
    const getPane = () => useWorkspaceStore.getState().workspaces[0].panes[0].layers[0];
    const original = getPane().view;
    const id = `terminal-${getPane().id}`;
    vi.mocked(getTerminalSessionAttributions).mockResolvedValue({
      [id]: { generation: 1, state: "identified", provider: "codex", sessionId: "latest-session" },
    });
    vi.mocked(saveLocalSession).mockRejectedValueOnce(new Error("disk full"));
    await expect(persistSession()).rejects.toThrow("disk full");
    expect(getPane().view).toBe(original);

    let finishSave: (() => void) | undefined;
    vi.mocked(saveLocalSession).mockImplementationOnce(
      (settings, coverage) =>
        new Promise<Awaited<ReturnType<typeof saveLocalSession>>>((resolve) => {
          finishSave = () => resolve(makeLocalCommit(settings, coverage));
        }),
    );
    const pending = persistSession();
    await vi.waitFor(() => expect(finishSave).toBeDefined());
    expect(getPane().view).toBe(original);
    const replacement = {
      type: "TerminalView" as const,
      profile: "new-profile",
      lastCodexSession: "user-selected-session",
    };
    ws.setPaneView(0, replacement);
    finishSave!();
    await pending;
    expect(getPane().view).toBe(replacement);
  });

  it("settles metadata publication with lifecycle revision tracking and no redundant store updates", async () => {
    const ws = useWorkspaceStore.getState();
    ws.setPaneView(0, { type: "TerminalView", lastCodexSession: "old-session" });
    const id = `terminal-${ws.workspaces[0].panes[0].id}`;
    vi.mocked(getTerminalSessionAttributions).mockResolvedValue({
      [id]: { generation: 1, state: "identified", provider: "codex", sessionId: "latest-session" },
    });
    const onMutation = vi.fn(markSessionCheckpointMutation);
    const unsubscribe = useWorkspaceStore.subscribe(onMutation);
    try {
      await persistSession();
      expect(onMutation).toHaveBeenCalledTimes(1);
      expect(saveLocalSession).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });

  it("종료 시 대화 조회가 지연돼도 두 번째 관측 후 기록을 저장한다", async () => {
    vi.useFakeTimers();
    const ws = useWorkspaceStore.getState();
    ws.setPaneView(0, { type: "TerminalView", lastCodexSession: "old-session" });
    const paneId = ws.workspaces[0].panes[0].id;
    vi.mocked(getTerminalSessionAttributions).mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      return {
        [`terminal-${paneId}`]: {
          generation: 1,
          state: "identified",
          provider: "codex",
          sessionId: "latest-session",
        },
        "terminal-wsl": { generation: 2, state: "unknown" },
      };
    });
    vi.mocked(getTerminalSerializeMap).mockReturnValue(new Map([[paneId, () => "latest-output"]]));
    const unsubscribe = useWorkspaceStore.subscribe(markSessionCheckpointMutation);
    const closing = saveBeforeClose();
    try {
      await vi.advanceTimersByTimeAsync(6500);
      expect(saveTerminalOutputCache).toHaveBeenCalledWith(paneId, "latest-output");
      expect(getTerminalSessionAttributions).toHaveBeenCalledTimes(2);
    } finally {
      unsubscribe();
      await vi.runAllTimersAsync();
      await closing;
      vi.useRealTimers();
    }
  });

  it("still saves a trailing checkpoint for a view edit during disk commit", async () => {
    const ws = useWorkspaceStore.getState();
    ws.setPaneView(0, { type: "TerminalView", lastCodexSession: "old-session" });
    const id = `terminal-${ws.workspaces[0].panes[0].id}`;
    vi.mocked(getTerminalSessionAttributions).mockResolvedValue({
      [id]: { generation: 1, state: "identified", provider: "codex", sessionId: "latest-session" },
    });
    let finishSave: (() => void) | undefined;
    vi.mocked(saveLocalSession).mockImplementationOnce(
      (settings, coverage) =>
        new Promise<Awaited<ReturnType<typeof saveLocalSession>>>((resolve) => {
          finishSave = () => resolve(makeLocalCommit(settings, coverage));
        }),
    );
    const unsubscribe = useWorkspaceStore.subscribe(markSessionCheckpointMutation);
    const saving = persistSession();
    try {
      await vi.waitFor(() => expect(finishSave).toBeDefined());
      ws.setPaneView(1, { type: "MemoView", label: "new-view" });
      finishSave!();
      await saving;
      expect(saveLocalSession).toHaveBeenCalledTimes(2);
      expect(vi.mocked(saveLocalSession).mock.calls.at(-1)![0].workspaces[0].panes[1].view).toEqual(
        {
          type: "MemoView",
          label: "new-view",
        },
      );
    } finally {
      unsubscribe();
      finishSave?.();
      await saving;
    }
  });

  it("allows an update with a never-started pane and preserves its saved session", async () => {
    const ws = useWorkspaceStore.getState();
    ws.setPaneView(0, { type: "TerminalView", lastCodexSession: "saved-unvisited-session" });
    const id = `terminal-${ws.workspaces[0].panes[0].id}`;
    registerLiveTerminal(id, { type: "shell" }, { sessionReady: false });
    vi.mocked(getTerminalSessionAttributions).mockResolvedValue({});
    const commit = await flushSessionCheckpoint({ reason: "update", requireConclusive: true });
    expect(commit.coverage).toEqual([]);
    expect(
      vi.mocked(saveLocalSession).mock.calls.at(-1)?.[0].workspaces[0].panes[0].view,
    ).toMatchObject({ lastCodexSession: "saved-unvisited-session" });
  });

  it("checkpoints a proven empty Codex without retaining the old resume ID", async () => {
    const ws = useWorkspaceStore.getState();
    ws.setPaneView(0, { type: "TerminalView", lastCodexSession: "old-session" });
    const id = `terminal-${ws.workspaces[0].panes[0].id}`;
    vi.mocked(getTerminalSessionAttributions).mockResolvedValue({
      [id]: { generation: 7, provider: "codex", state: "fresh", sessionId: "new-empty" },
    });
    await flushSessionCheckpoint({ reason: "update", requireConclusive: true });
    const view = vi.mocked(saveLocalSession).mock.calls.at(-1)?.[0].workspaces[0].panes[0].view;
    expect(view).toMatchObject({ lastAgentFresh: "codex" });
    expect(view).not.toHaveProperty("lastCodexSession");
    expect(useWorkspaceStore.getState().workspaces[0].panes[0].layers[0].view).toMatchObject({
      lastAgentFresh: "codex",
    });
  });

  it("rejects two different empty sessions across the checkpoint barrier", async () => {
    const id = "terminal-fresh-race";
    vi.mocked(getTerminalSessionAttributions)
      .mockResolvedValueOnce({
        [id]: { generation: 7, provider: "codex", state: "fresh", sessionId: "empty-a" },
      })
      .mockResolvedValueOnce({
        [id]: { generation: 7, provider: "codex", state: "fresh", sessionId: "empty-b" },
      });
    await expect(
      flushSessionCheckpoint({ reason: "update", requireConclusive: true }),
    ).rejects.toThrow();
  });

  it("preserves an unconsumed resume and allows update without a frontend visit", async () => {
    const ws = useWorkspaceStore.getState();
    ws.setPaneView(0, { type: "TerminalView", lastCodexSession: "saved-session" });
    const id = `terminal-${ws.workspaces[0].panes[0].id}`;
    vi.mocked(getTerminalSessionAttributions).mockResolvedValue({
      [id]: {
        generation: 7,
        provider: "codex",
        state: "restorePending",
        sessionId: "saved-session",
      },
    });
    const commit = await flushSessionCheckpoint({ reason: "update", requireConclusive: true });
    expect(commit.coverage).toEqual([
      {
        terminalId: id,
        generation: 7,
        provider: "codex",
        state: "restorePending",
        sessionId: "saved-session",
      },
    ]);
    expect(
      vi.mocked(saveLocalSession).mock.calls.at(-1)?.[0].workspaces[0].panes[0].view,
    ).toMatchObject({ lastCodexSession: "saved-session" });
  });

  it.each(["generation", "sessionId", "state"] as const)(
    "rejects a pending resume whose %s changes across update observations",
    async (field) => {
      const id = "terminal-restore-race";
      const first = {
        generation: 7,
        provider: "codex" as const,
        state: "restorePending" as const,
        sessionId: "saved-session",
      };
      const changed = {
        ...first,
        [field]:
          field === "generation"
            ? 8
            : field === "sessionId"
              ? "different-session"
              : "activeButUnidentified",
      };
      vi.mocked(getTerminalSessionAttributions)
        .mockResolvedValueOnce({ [id]: first })
        .mockResolvedValueOnce({ [id]: changed });
      await expect(
        flushSessionCheckpoint({ reason: "update", requireConclusive: true }),
      ).rejects.toThrow();
      expect(saveLocalSession).toHaveBeenCalledOnce();
      expect(vi.mocked(saveLocalSession).mock.calls[0][1]).toContainEqual(
        expect.objectContaining({
          terminalId: id,
          state: field === "state" ? "unknown" : "activeButUnidentified",
        }),
      );
    },
  );

  it("saves every pane when daemon-only update attribution remains unidentified", async () => {
    useWorkspaceStore.getState().setPaneView(0, { type: "TerminalView", profile: "PowerShell" });
    const workspace = useWorkspaceStore.getState().getActiveWorkspace()!;
    const id = `terminal-${workspace.panes[0].layers[0].id}`;
    vi.mocked(getTerminalCwds).mockResolvedValue({ [id]: "D:/work" });
    vi.mocked(getTerminalSessionAttributions).mockResolvedValue({
      [id]: { generation: 1, provider: "codex", state: "activeButUnidentified" },
    });

    await flushSessionCheckpoint({ reason: "update", requireConclusive: false, terminalIds: [] });

    expect(saveLocalSession).toHaveBeenCalledOnce();
    const [snapshot, coverage] = vi.mocked(saveLocalSession).mock.calls[0];
    expect(snapshot.workspaces).toHaveLength(useWorkspaceStore.getState().workspaces.length);
    expect(snapshot.workspaces[0].panes[0].view.lastCwd).toBe("D:/work");
    expect(coverage).toContainEqual({
      terminalId: id,
      generation: 1,
      provider: "codex",
      state: "activeButUnidentified",
    });
    expect(invoke).not.toHaveBeenCalledWith("begin_close_checkpoint", expect.anything());
  });

  it("validates only local fallback PTYs while saving unidentified daemon panes too", async () => {
    vi.mocked(getTerminalSessionAttributions).mockResolvedValue({
      "terminal-daemon": { generation: 1, provider: "codex", state: "activeButUnidentified" },
      "terminal-local": { generation: 2, state: "noAgent" },
    });
    await flushSessionCheckpoint({
      reason: "update",
      requireConclusive: true,
      terminalIds: ["terminal-local"],
    });
    expect(getTerminalSessionAttributions).toHaveBeenCalledTimes(2);
    expect(vi.mocked(saveLocalSession).mock.calls[0][1]).toHaveLength(2);
  });

  it("blocks an update when a local fallback Codex has no durable session", async () => {
    const id = "terminal-unfocused-codex";
    // No frontend instance/focus is needed: the backend live catalog is authoritative.
    vi.mocked(getTerminalSessionAttributions).mockResolvedValue({
      [id]: { generation: 1, provider: "codex", state: "activeButUnidentified" },
    });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(
        flushSessionCheckpoint({ reason: "update", requireConclusive: true, terminalIds: [id] }),
      ).rejects.toThrow(`Session attribution is not conclusive for ${id}: activeButUnidentified`);
    }
    expect(saveLocalSession).toHaveBeenCalledTimes(3);
  });

  it.each(["update", "eviction"] as const)(
    "rejects %s when native process ownership is ambiguous even without a provider claim",
    async (reason) => {
      const ws = useWorkspaceStore.getState();
      ws.setPaneView(0, { type: "TerminalView", lastCodexSession: "last-proven-session" });
      const pane = useWorkspaceStore.getState().getActiveWorkspace()!.panes[0].layers[0];
      const id = `terminal-${pane.id}`;
      vi.mocked(getTerminalSessionAttributions).mockResolvedValue({
        [id]: { generation: 7, state: "activeButUnidentified" },
      });
      await expect(
        flushSessionCheckpoint({ reason, requireConclusive: true, terminalIds: [id] }),
      ).rejects.toThrow(`Session attribution is not conclusive for ${id}: activeButUnidentified`);
      expect(saveLocalSession).toHaveBeenCalledTimes(reason === "update" ? 1 : 0);
      expect(pane.view.lastCodexSession).toBe("last-proven-session");
    },
  );

  it("handles a background save joining a rejected barrier without hiding the critical failure", async () => {
    vi.mocked(getTerminalSessionAttributions).mockResolvedValue({
      "terminal-ambiguous": { generation: 7, state: "activeButUnidentified" },
    });
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const critical = flushSessionCheckpoint({ reason: "update", requireConclusive: true });
      // Event handlers intentionally do not await this workspace-entry hint.
      void persistSession({ reason: "workspaceEntry" });
      await expect(critical).rejects.toThrow("activeButUnidentified");
      await vi.waitFor(() =>
        expect(warning).toHaveBeenCalledWith(
          "[session-checkpoint] Failed to persist session:",
          expect.objectContaining({ message: expect.stringContaining("activeButUnidentified") }),
        ),
      );
      expect(saveLocalSession).toHaveBeenCalledTimes(2);
      expect(getTerminalSessionAttributions).toHaveBeenCalledTimes(4);
    } finally {
      warning.mockRestore();
    }
  });

  it("repeatedly refuses to evict a live hidden terminal whose attribution remains unknown", async () => {
    const id = "terminal-hidden-unknown";
    vi.mocked(getTerminalSessionAttributions).mockResolvedValue({
      [id]: { generation: 1, state: "unknown" },
    });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(
        flushSessionCheckpoint({
          reason: "eviction",
          requireConclusive: true,
          terminalIds: [id],
        }),
      ).rejects.toThrow(`Session attribution is not conclusive for ${id}: unknown`);
    }
    expect(saveLocalSession).not.toHaveBeenCalled();
  });

  it("calls saveLocalSession with current state from all stores", async () => {
    await persistSession();

    expect(saveLocalSession).toHaveBeenCalledTimes(1);
    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(savedArg).toHaveProperty("layouts");
    expect(savedArg).toHaveProperty("workspaces");
    expect(savedArg).toHaveProperty("docks");
    expect(savedArg).toHaveProperty("profiles");
    // font is now at profile level or profileDefaults, not root
    expect(savedArg).toHaveProperty("profileDefaults");
  });

  it("includes dock state in saved settings", async () => {
    useDockStore.getState().setDockActiveView("left", "SettingsView");

    await persistSession();

    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(savedArg.docks).toHaveLength(4);
    const leftDock = savedArg.docks.find((d: { position: string }) => d.position === "left");
    expect(leftDock.activeView).toBe("SettingsView");
    expect(leftDock.visible).toBe(true);
  });

  it("includes workspace and layout data", async () => {
    useWorkspaceStore.getState().addWorkspace("TestWS", "default-layout");

    await persistSession();

    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(savedArg.workspaces).toHaveLength(2);
    expect(savedArg.layouts).toHaveLength(1);
  });

  it("includes profileDefaults font in saved settings", async () => {
    useSettingsStore
      .getState()
      .setProfileDefaults({ font: { face: "Fira Code", size: 18, weight: "normal" } });

    await persistSession();

    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(savedArg.profileDefaults.font.face).toBe("Fira Code");
    expect(savedArg.profileDefaults.font.size).toBe(18);
  });

  it("includes remote settings in saved settings", async () => {
    useSettingsStore.getState().setRemote({
      enabled: true,
      allowedIps: ["100.64.0.0/10"],
      authToken: "secret",
      heartbeatTimeoutSeconds: 30,
      autoMobileModeMinWidth: 640,
    });

    await persistSession();

    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(savedArg.remote).toMatchObject({
      enabled: true,
      allowedIps: ["100.64.0.0/10"],
      authToken: "secret",
      heartbeatTimeoutSeconds: 30,
      autoMobileModeMinWidth: 640,
    });
  });

  it("includes per-profile font override in saved settings", async () => {
    useSettingsStore
      .getState()
      .updateProfile(0, { font: { face: "JetBrains Mono", size: 16, weight: "bold" } });

    await persistSession();

    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(savedArg.profiles[0].font.face).toBe("JetBrains Mono");
    expect(savedArg.profiles[0].font.size).toBe(16);
  });

  it("does not include font in profile when no override set", async () => {
    await persistSession();

    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(savedArg.profiles[0].font).toBeUndefined();
  });

  it("preserves startupCommand in profiles", async () => {
    useSettingsStore.getState().updateProfile(0, { startupCommand: "/home/user/init.sh" });

    await persistSession();

    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(savedArg.profiles[0].startupCommand).toBe("/home/user/init.sh");
  });

  it("MemoView pane does not store content in settings", async () => {
    // MemoView content is stored in memo.json, not in settings.json
    useWorkspaceStore.getState().setPaneView(0, {
      type: "MemoView",
    });

    await persistSession();

    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    const pane = savedArg.workspaces[0].panes[0];
    expect(pane.view.type).toBe("MemoView");
    expect(pane.view.content).toBeUndefined();
  });

  // -- Save → Load round-trip tests --

  describe("round-trip: save → loadFromSettings preserves state", () => {
    it("profile fields including font survive round-trip", async () => {
      useSettingsStore.getState().updateProfile(0, {
        font: { face: "JetBrains Mono", size: 18, weight: "bold" },
        startupCommand: "echo hi",
        colorScheme: "One Half Dark",
        startingDirectory: "~/projects",
        hidden: true,
        cursorShape: "filledBox",
        cursorBlink: false,
        stabilizeInteractiveCursor: false,
        padding: { top: 4, right: 4, bottom: 4, left: 4 },
        scrollbackLines: 5000,
        opacity: 80,
        tabTitle: "Dev",
        bellStyle: "none",
        closeOnExit: "always",
        antialiasingMode: "cleartype",
        suppressApplicationTitle: true,
        snapOnInput: false,
      });

      await persistSession();

      const saved = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];

      // Reset store and reload from saved payload
      useSettingsStore.setState(useSettingsStore.getInitialState());
      useSettingsStore.getState().loadFromSettings(saved);

      const profile = useSettingsStore.getState().profiles[0];
      expect(profile.font).toBeDefined();
      expect(profile.font!.face).toBe("JetBrains Mono");
      expect(profile.font!.size).toBe(18);
      expect(profile.font!.weight).toBe("bold");
      expect(profile.startupCommand).toBe("echo hi");
      expect(profile.colorScheme).toBe("One Half Dark");
      expect(profile.startingDirectory).toBe("~/projects");
      expect(profile.hidden).toBe(true);
      expect(profile.cursorShape).toBe("filledBox");
      expect(profile.cursorBlink).toBe(false);
      expect(profile.padding).toEqual({ top: 4, right: 4, bottom: 4, left: 4 });
      expect(profile.scrollbackLines).toBe(5000);
      expect(profile.opacity).toBe(80);
      expect(profile.tabTitle).toBe("Dev");
      expect(profile.bellStyle).toBe("none");
      expect(profile.closeOnExit).toBe("always");
      expect(profile.antialiasingMode).toBe("cleartype");
      expect(profile.suppressApplicationTitle).toBe(true);
      expect(profile.snapOnInput).toBe(false);
    });

    it("profileDefaults font survives round-trip", async () => {
      useSettingsStore.getState().setProfileDefaults({
        font: { face: "Fira Code", size: 20, weight: "semi-bold" },
      });

      await persistSession();

      const saved = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
      useSettingsStore.setState(useSettingsStore.getInitialState());
      useSettingsStore.getState().loadFromSettings(saved);

      const { font } = useSettingsStore.getState().profileDefaults;
      expect(font.face).toBe("Fira Code");
      expect(font.size).toBe(20);
      expect(font.weight).toBe("semi-bold");
    });

    it("grouped settings survive round-trip", async () => {
      useSettingsStore.getState().setPaste({ smart: false, imageDir: "/tmp/img" });
      useSettingsStore.getState().setControlBar({ hoverIdleSeconds: 5 });
      useSettingsStore.getState().setNotifications({ dismiss: "manual" });
      useSettingsStore.getState().setTerminal({ copyOnSelect: false });
      useSettingsStore.getState().setWorkspaceSelector({ pathEllipsis: "end" });

      await persistSession();

      const saved = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
      useSettingsStore.setState(useSettingsStore.getInitialState());
      useSettingsStore.getState().loadFromSettings(saved);

      const { paste, terminal, controlBar, notifications, workspaceSelector } =
        useSettingsStore.getState();
      expect(paste.smart).toBe(false);
      expect(paste.imageDir).toBe("/tmp/img");
      expect(controlBar.hoverIdleSeconds).toBe(5);
      expect(notifications.dismiss).toBe("manual");
      expect(terminal.copyOnSelect).toBe(false);
      expect(workspaceSelector.pathEllipsis).toBe("end");
    });

    it("claude settings survive round-trip", async () => {
      useSettingsStore.getState().setClaude({ syncCwd: "command" });

      await persistSession();

      const saved = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
      useSettingsStore.setState(useSettingsStore.getInitialState());
      useSettingsStore.getState().loadFromSettings(saved);

      expect(useSettingsStore.getState().claude.syncCwd).toBe("command");
    });

    it("codex settings survive round-trip", async () => {
      useSettingsStore.getState().setCodex({
        statusMessageMode: "title-bullet",
        statusMessageDelimiter: " | ",
      });

      await persistSession();

      const saved = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
      useSettingsStore.setState(useSettingsStore.getInitialState());
      useSettingsStore.getState().loadFromSettings(saved);

      expect(useSettingsStore.getState().codex.statusMessageMode).toBe("title-bullet");
      expect(useSettingsStore.getState().codex.statusMessageDelimiter).toBe(" | ");
    });
  });

  it("preserves dock panes with view config through save", async () => {
    // Set up a dock pane with a profile (TerminalView with WSL)
    useDockStore
      .getState()
      .setDockPaneView("left", useDockStore.getState().getDock("left")!.panes[0].id, {
        type: "TerminalView",
        profile: "WSL",
      });

    await persistSession();

    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    const leftDock = savedArg.docks.find((d: { position: string }) => d.position === "left");
    expect(leftDock).toBeDefined();
    expect(leftDock.panes).toBeDefined();
    expect(leftDock.panes.length).toBeGreaterThan(0);
    expect(leftDock.panes[0].view.type).toBe("TerminalView");
    expect(leftDock.panes[0].view.profile).toBe("WSL");
    expect(leftDock.panes[0].x).toBe(0);
    expect(leftDock.panes[0].y).toBe(0);
    expect(leftDock.panes[0].w).toBe(1);
    expect(leftDock.panes[0].h).toBe(1);
  });

  // -- restoreCwd / restoreOutput profile field tests --

  it("preserves restoreCwd and restoreOutput in profiles", async () => {
    useSettingsStore.getState().updateProfile(0, {
      restoreCwd: false,
      restoreOutput: false,
    });

    await persistSession();

    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(savedArg.profiles[0].restoreCwd).toBe(false);
    expect(savedArg.profiles[0].restoreOutput).toBe(false);
  });

  it("includes default restoreCwd/restoreOutput values (true) from profile defaults", async () => {
    // makeProfile spreads defaultProfileDefaults, so restoreCwd/restoreOutput
    // are true by default (not undefined).
    await persistSession();

    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(savedArg.profiles[0].restoreCwd).toBe(true);
    expect(savedArg.profiles[0].restoreOutput).toBe(true);
  });

  it("preserves restoreCwd/restoreOutput in profileDefaults", async () => {
    useSettingsStore.getState().setProfileDefaults({
      restoreCwd: false,
      restoreOutput: false,
    });

    await persistSession();

    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(savedArg.profileDefaults.restoreCwd).toBe(false);
    expect(savedArg.profileDefaults.restoreOutput).toBe(false);
  });

  it("restoreCwd/restoreOutput profile fields survive round-trip", async () => {
    useSettingsStore.getState().updateProfile(0, {
      restoreCwd: false,
      restoreOutput: true,
    });

    await persistSession();

    const saved = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    useSettingsStore.setState(useSettingsStore.getInitialState());
    useSettingsStore.getState().loadFromSettings(saved);

    const profile = useSettingsStore.getState().profiles[0];
    expect(profile.restoreCwd).toBe(false);
    expect(profile.restoreOutput).toBe(true);
  });

  // -- lastCwd injection tests --

  it("injects lastCwd into workspace TerminalView panes from backend CWDs", async () => {
    const wsState = useWorkspaceStore.getState();
    const paneId = wsState.workspaces[0].panes[0].id;
    wsState.setPaneView(0, { type: "TerminalView", profile: "WSL" });

    // Mock backend CWD (single source of truth)
    vi.mocked(getTerminalCwds).mockResolvedValue({
      [`terminal-${paneId}`]: "/home/user/project",
    });

    await persistSession();

    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(savedArg.workspaces[0].panes[0].view.lastCwd).toBe("/home/user/project");
    expect(getTerminalCwds).toHaveBeenCalledTimes(1);
  });

  it("injects lastCwd into dock TerminalView panes from backend CWDs", async () => {
    const dockState = useDockStore.getState();
    const dockPaneId = dockState.getDock("left")!.panes[0].id;
    dockState.setDockPaneView("left", dockPaneId, {
      type: "TerminalView",
      profile: "WSL",
    });

    // Mock backend CWD (single source of truth)
    vi.mocked(getTerminalCwds).mockResolvedValue({
      [`terminal-${dockPaneId}`]: "/tmp/dock-cwd",
    });

    await persistSession();

    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    const leftDock = savedArg.docks.find((d: { position: string }) => d.position === "left");
    expect(leftDock.panes[0].view.lastCwd).toBe("/tmp/dock-cwd");
  });

  it("injects lastClaudeSession into workspace TerminalView panes from backend", async () => {
    const wsState = useWorkspaceStore.getState();
    const paneId = wsState.workspaces[0].panes[0].id;
    wsState.setPaneView(0, { type: "TerminalView", profile: "WSL" });

    vi.mocked(getClaudeSessionIds).mockResolvedValue({
      [`terminal-${paneId}`]: "session-abc-123",
    });

    await persistSession();

    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(savedArg.workspaces[0].panes[0].view.lastClaudeSession).toBe("session-abc-123");
    expect(getClaudeSessionIds).toHaveBeenCalledTimes(1);
    // Verify sessionMaxAgeHours from settings is passed through
    expect(getClaudeSessionIds).toHaveBeenCalledWith(24);
  });

  it("injects lastClaudeSession into dock TerminalView panes from backend", async () => {
    const dockState = useDockStore.getState();
    const dockPaneId = dockState.getDock("left")!.panes[0].id;
    dockState.setDockPaneView("left", dockPaneId, {
      type: "TerminalView",
      profile: "WSL",
      lastCodexSession: "stale-codex-session",
    });

    vi.mocked(getClaudeSessionIds).mockResolvedValue({
      [`terminal-${dockPaneId}`]: "dock-session-xyz",
    });

    await persistSession();

    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    const leftDock = savedArg.docks.find((d: { position: string }) => d.position === "left");
    expect(leftDock.panes[0].view.lastClaudeSession).toBe("dock-session-xyz");
    expect(leftDock.panes[0].view).not.toHaveProperty("lastCodexSession");
  });

  it("injects lastCodexSession into workspace TerminalView panes from backend", async () => {
    const wsState = useWorkspaceStore.getState();
    const paneId = wsState.workspaces[0].panes[0].id;
    wsState.setPaneView(0, { type: "TerminalView", profile: "WSL" });

    vi.mocked(getCodexSessionIds).mockResolvedValue({
      [`terminal-${paneId}`]: "019fc0d8-a862-7241-a0f5-b6a66ef4ef6f",
    });

    await persistSession();

    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(savedArg.workspaces[0].panes[0].view.lastCodexSession).toBe(
      "019fc0d8-a862-7241-a0f5-b6a66ef4ef6f",
    );
    expect(getCodexSessionIds).toHaveBeenCalledWith(24);
  });

  it("removes a stale Claude session when a pane is now running Codex", async () => {
    const wsState = useWorkspaceStore.getState();
    const paneId = wsState.workspaces[0].panes[0].id;
    wsState.setPaneView(0, {
      type: "TerminalView",
      lastClaudeSession: "stale-claude-session",
    });
    vi.mocked(getCodexSessionIds).mockResolvedValue({
      [`terminal-${paneId}`]: "019fc0d8-a862-7241-a0f5-b6a66ef4ef6f",
    });

    await persistSession();

    const savedView = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0].workspaces[0]
      .panes[0].view;
    expect(savedView.lastCodexSession).toBe("019fc0d8-a862-7241-a0f5-b6a66ef4ef6f");
    expect(savedView.lastClaudeSession).toBeUndefined();
  });

  it("removes stale sessions when the active Codex pane cannot be attributed", async () => {
    const wsState = useWorkspaceStore.getState();
    const paneId = wsState.workspaces[0].panes[0].id;
    wsState.setPaneView(0, {
      type: "TerminalView",
      lastClaudeSession: "stale-claude-session",
      lastCodexSession: "stale-codex-session",
    });
    vi.mocked(getCodexSessionIds).mockResolvedValue({
      [`terminal-${paneId}`]: null,
    });

    await persistSession();

    const savedView = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0].workspaces[0]
      .panes[0].view;
    expect(savedView).not.toHaveProperty("lastClaudeSession");
    expect(savedView).not.toHaveProperty("lastCodexSession");
  });

  it("removes a stale Codex session when a pane is now running Claude", async () => {
    const wsState = useWorkspaceStore.getState();
    const paneId = wsState.workspaces[0].panes[0].id;
    wsState.setPaneView(0, {
      type: "TerminalView",
      lastCodexSession: "stale-codex-session",
    });
    vi.mocked(getClaudeSessionIds).mockResolvedValue({
      [`terminal-${paneId}`]: "current-claude-session",
    });

    await persistSession();

    const savedView = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0].workspaces[0]
      .panes[0].view;
    expect(savedView.lastClaudeSession).toBe("current-claude-session");
    expect(savedView).not.toHaveProperty("lastCodexSession");
  });

  it("removes stale sessions when the active Claude pane cannot be attributed", async () => {
    const wsState = useWorkspaceStore.getState();
    const paneId = wsState.workspaces[0].panes[0].id;
    wsState.setPaneView(0, {
      type: "TerminalView",
      lastClaudeSession: "stale-claude-session",
      lastCodexSession: "stale-codex-session",
    });
    vi.mocked(getClaudeSessionIds).mockResolvedValue({
      [`terminal-${paneId}`]: null,
    });

    await persistSession();

    const savedView = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0].workspaces[0]
      .panes[0].view;
    expect(savedView).not.toHaveProperty("lastClaudeSession");
    expect(savedView).not.toHaveProperty("lastCodexSession");
  });

  it("persists neither provider when backend attribution conflicts", async () => {
    const wsState = useWorkspaceStore.getState();
    const paneId = wsState.workspaces[0].panes[0].id;
    wsState.setPaneView(0, {
      type: "TerminalView",
      lastClaudeSession: "stale-claude-session",
      lastCodexSession: "stale-codex-session",
    });
    vi.mocked(getClaudeSessionIds).mockResolvedValue({
      [`terminal-${paneId}`]: "current-claude-session",
    });
    vi.mocked(getCodexSessionIds).mockResolvedValue({
      [`terminal-${paneId}`]: "current-codex-session",
    });

    await persistSession();

    const savedView = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0].workspaces[0]
      .panes[0].view;
    expect(savedView).not.toHaveProperty("lastClaudeSession");
    expect(savedView).not.toHaveProperty("lastCodexSession");
  });

  it("preserves prior ids when a provider lookup fails instead of treating it as no agent", async () => {
    const wsState = useWorkspaceStore.getState();
    const paneId = wsState.workspaces[0].panes[0].id;
    wsState.setPaneView(0, {
      type: "TerminalView",
      lastCodexSession: "last-proven-session",
    });
    registerLiveTerminal(`terminal-${paneId}`, { type: "shell" });
    vi.mocked(getCodexSessionIds).mockRejectedValueOnce(new Error("process snapshot failed"));

    await persistSession();

    const savedView = vi.mocked(saveLocalSession).mock.calls[0][0].workspaces[0].panes[0].view;
    expect(savedView.lastCodexSession).toBe("last-proven-session");
  });

  it("drops a stale agent session when the live pane is back to the shell", async () => {
    const wsState = useWorkspaceStore.getState();
    const paneId = wsState.workspaces[0].panes[0].id;
    wsState.setPaneView(0, {
      type: "TerminalView",
      lastClaudeSession: "stale-claude-session",
    });
    // No provider lists the pane: the agent exited and the detectors dropped it.
    registerLiveTerminal(`terminal-${paneId}`, { type: "shell" });

    await persistSession();

    const savedView = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0].workspaces[0]
      .panes[0].view;
    expect(savedView).not.toHaveProperty("lastClaudeSession");
  });

  it("does not clear a resume id while the restored agent is still starting", async () => {
    const wsState = useWorkspaceStore.getState();
    const paneId = wsState.workspaces[0].panes[0].id;
    wsState.setPaneView(0, {
      type: "TerminalView",
      lastCodexSession: "session-being-restored",
    });
    const terminalId = `terminal-${paneId}`;
    registerLiveTerminal(terminalId, { type: "shell" });
    useTerminalStore.getState().updateInstanceInfo(terminalId, {
      attributionPendingUntil: Date.now() + 15_000,
    });

    await persistSession();

    const savedView = vi.mocked(saveLocalSession).mock.calls[0][0].workspaces[0].panes[0].view;
    expect(savedView.lastCodexSession).toBe("session-being-restored");
  });

  it("시작 유예 중에도 확인된 충돌을 미확인으로 바꾸지 않는다", async () => {
    const ws = useWorkspaceStore.getState();
    const id = "terminal-" + ws.workspaces[0].panes[0].id;
    ws.setPaneView(0, { type: "TerminalView", lastCodexSession: "stale" });
    registerLiveTerminal(id, { type: "interactiveApp", name: "Codex" });
    useTerminalStore
      .getState()
      .updateInstanceInfo(id, { attributionPendingUntil: Date.now() + 15000 });
    vi.mocked(getTerminalSessionAttributions).mockResolvedValueOnce({
      [id]: { generation: 1, state: "activeButUnidentified" },
    });
    await persistSession();
    const [settings, coverage] = vi.mocked(saveLocalSession).mock.calls[0];
    expect(settings.workspaces[0].panes[0].view).not.toHaveProperty("lastCodexSession");
    expect(coverage).toContainEqual(
      expect.objectContaining({ terminalId: id, state: "activeButUnidentified" }),
    );
  });

  it("keeps a resume id when the agent is active but not identified during startup grace", async () => {
    const wsState = useWorkspaceStore.getState();
    const paneId = wsState.workspaces[0].panes[0].id;
    const terminalId = `terminal-${paneId}`;
    wsState.setPaneView(0, {
      type: "TerminalView",
      lastCodexSession: "session-being-restored",
    });
    registerLiveTerminal(terminalId, { type: "interactiveApp", name: "Codex" });
    useTerminalStore.getState().updateInstanceInfo(terminalId, {
      attributionPendingUntil: Date.now() + 15_000,
    });
    vi.mocked(getTerminalSessionAttributions).mockResolvedValueOnce({
      [terminalId]: {
        generation: 1,
        state: "activeButUnidentified",
        provider: "codex",
      },
    });

    await persistSession();

    const savedView = vi.mocked(saveLocalSession).mock.calls[0][0].workspaces[0].panes[0].view;
    expect(savedView.lastCodexSession).toBe("session-being-restored");
  });

  it("keeps the resume grace before PTY creation has marked the session ready", async () => {
    const wsState = useWorkspaceStore.getState();
    const paneId = wsState.workspaces[0].panes[0].id;
    const terminalId = `terminal-${paneId}`;
    wsState.setPaneView(0, {
      type: "TerminalView",
      lastCodexSession: "session-selected-for-startup",
    });
    registerLiveTerminal(terminalId, { type: "shell" }, { sessionReady: false });
    useTerminalStore.getState().updateInstanceInfo(terminalId, {
      attributionPendingUntil: Date.now() + 15_000,
    });
    vi.mocked(getTerminalSessionAttributions).mockResolvedValueOnce({
      [terminalId]: { generation: 1, state: "noAgent" },
    });

    await persistSession();

    const savedView = vi.mocked(saveLocalSession).mock.calls[0][0].workspaces[0].panes[0].view;
    expect(savedView.lastCodexSession).toBe("session-selected-for-startup");
  });

  it("keeps a stale agent session for a pane with no live terminal this run", async () => {
    const wsState = useWorkspaceStore.getState();
    wsState.setPaneView(0, {
      type: "TerminalView",
      lastClaudeSession: "stale-claude-session",
    });

    await persistSession();

    const savedView = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0].workspaces[0]
      .panes[0].view;
    expect(savedView.lastClaudeSession).toBe("stale-claude-session");
  });

  it("does not trust frontend activity when backend session attribution is unresolved", async () => {
    const wsState = useWorkspaceStore.getState();
    const paneId = wsState.workspaces[0].panes[0].id;
    wsState.setPaneView(0, {
      type: "TerminalView",
      lastClaudeSession: "stale-claude-session",
    });
    // Activity is only a hint. The backend proves the agent but no exact ID, so
    // a normal checkpoint must not keep a potentially wrong resume target.
    registerLiveTerminal(`terminal-${paneId}`, { type: "interactiveApp", name: "Claude" });

    await persistSession();

    const savedView = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0].workspaces[0]
      .panes[0].view;
    expect(savedView).not.toHaveProperty("lastClaudeSession");
  });

  it("keeps a stale agent session while the pane session is not ready yet", async () => {
    const wsState = useWorkspaceStore.getState();
    const paneId = wsState.workspaces[0].panes[0].id;
    wsState.setPaneView(0, {
      type: "TerminalView",
      lastClaudeSession: "stale-claude-session",
    });
    registerLiveTerminal(`terminal-${paneId}`, { type: "shell" }, { sessionReady: false });

    await persistSession();

    const savedView = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0].workspaces[0]
      .panes[0].view;
    expect(savedView.lastClaudeSession).toBe("stale-claude-session");
  });

  it("drops a stale agent session on a live dock pane back to the shell", async () => {
    const dockState = useDockStore.getState();
    const dockPaneId = dockState.getDock("left")!.panes[0].id;
    dockState.setDockPaneView("left", dockPaneId, {
      type: "TerminalView",
      lastCodexSession: "stale-codex-session",
    });
    registerLiveTerminal(`terminal-${dockPaneId}`, { type: "shell" });

    await persistSession();

    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    const leftDock = savedArg.docks.find((d: { position: string }) => d.position === "left");
    expect(leftDock.panes[0].view).not.toHaveProperty("lastCodexSession");
  });

  it("keeps collecting Codex attribution while restore is disabled", async () => {
    const wsState = useWorkspaceStore.getState();
    const paneId = wsState.workspaces[0].panes[0].id;
    wsState.setPaneView(0, {
      type: "TerminalView",
      lastCodexSession: "stale-codex-session",
    });
    useSettingsStore.getState().setCodex({ restoreSession: false });
    vi.mocked(getCodexSessionIds).mockResolvedValue({
      [`terminal-${paneId}`]: "current-codex-session",
    });

    await persistSession();

    const savedView = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0].workspaces[0]
      .panes[0].view;
    expect(getCodexSessionIds).toHaveBeenCalledWith(24);
    expect(savedView.lastCodexSession).toBe("current-codex-session");
  });

  it("injects lastGrokSession into workspace TerminalView panes from backend", async () => {
    const wsState = useWorkspaceStore.getState();
    const paneId = wsState.workspaces[0].panes[0].id;
    wsState.setPaneView(0, {
      type: "TerminalView",
      profile: "WSL",
      lastClaudeSession: "stale-claude-session",
      lastCodexSession: "stale-codex-session",
    });

    vi.mocked(getGrokSessionIds).mockResolvedValue({
      [`terminal-${paneId}`]: "019ffa7f-b8c1-7511-872f-911e8dc8d179",
    });

    await persistSession();

    const savedView = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0].workspaces[0]
      .panes[0].view;
    expect(savedView.lastGrokSession).toBe("019ffa7f-b8c1-7511-872f-911e8dc8d179");
    expect(savedView).not.toHaveProperty("lastClaudeSession");
    expect(savedView).not.toHaveProperty("lastCodexSession");
    expect(getGrokSessionIds).toHaveBeenCalledWith(24);
  });

  it("removes stale sessions when the active Grok pane cannot be attributed", async () => {
    const wsState = useWorkspaceStore.getState();
    const paneId = wsState.workspaces[0].panes[0].id;
    wsState.setPaneView(0, {
      type: "TerminalView",
      lastClaudeSession: "stale-claude-session",
      lastCodexSession: "stale-codex-session",
      lastGrokSession: "019ffa7f-b8c1-7511-872f-911e8dc8d179",
    });
    vi.mocked(getGrokSessionIds).mockResolvedValue({
      [`terminal-${paneId}`]: null,
    });

    await persistSession();

    const savedView = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0].workspaces[0]
      .panes[0].view;
    expect(savedView).not.toHaveProperty("lastClaudeSession");
    expect(savedView).not.toHaveProperty("lastCodexSession");
    expect(savedView).not.toHaveProperty("lastGrokSession");
  });

  it("persists neither provider when Claude and Grok attribution conflict", async () => {
    const wsState = useWorkspaceStore.getState();
    const paneId = wsState.workspaces[0].panes[0].id;
    wsState.setPaneView(0, {
      type: "TerminalView",
      lastClaudeSession: "stale-claude-session",
      lastGrokSession: "019ffa7f-b8c1-7511-872f-911e8dc8d179",
    });
    vi.mocked(getClaudeSessionIds).mockResolvedValue({
      [`terminal-${paneId}`]: "current-claude-session",
    });
    vi.mocked(getGrokSessionIds).mockResolvedValue({
      [`terminal-${paneId}`]: "019ffa7f-b8c1-7511-872f-911e8dc8d179",
    });

    await persistSession();

    const savedView = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0].workspaces[0]
      .panes[0].view;
    expect(savedView).not.toHaveProperty("lastClaudeSession");
    expect(savedView).not.toHaveProperty("lastCodexSession");
    expect(savedView).not.toHaveProperty("lastGrokSession");
  });

  it("does not inject lastClaudeSession for non-TerminalView panes", async () => {
    useWorkspaceStore.getState().setPaneView(0, { type: "MemoView" });

    vi.mocked(getClaudeSessionIds).mockResolvedValue({
      "terminal-some-id": "should-not-appear",
    });

    await persistSession();

    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(savedArg.workspaces[0].panes[0].view.lastClaudeSession).toBeUndefined();
  });

  it("does not inject lastCwd for non-TerminalView panes", async () => {
    useWorkspaceStore.getState().setPaneView(0, { type: "MemoView" });

    await persistSession();

    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(savedArg.workspaces[0].panes[0].view.lastCwd).toBeUndefined();
  });

  it("runs one trailing checkpoint when a mutation arrives during an in-flight save", async () => {
    let finishFirstSave: (() => void) | undefined;
    vi.mocked(saveLocalSession)
      .mockImplementationOnce(
        (settings, coverage) =>
          new Promise<Awaited<ReturnType<typeof saveLocalSession>>>((resolve) => {
            finishFirstSave = () => resolve(makeLocalCommit(settings, coverage));
          }),
      )
      .mockImplementationOnce(async (settings, coverage) => makeLocalCommit(settings, coverage));

    const first = persistSession({ reason: "mutation" });
    await vi.waitFor(() => expect(saveLocalSession).toHaveBeenCalledTimes(1));
    useWorkspaceStore
      .getState()
      .renameWorkspace(useWorkspaceStore.getState().workspaces[0].id, "Newest workspace");
    const second = persistSession({ reason: "workspaceEntry" });
    finishFirstSave?.();
    await Promise.all([first, second]);

    expect(saveLocalSession).toHaveBeenCalledTimes(2);
    expect(vi.mocked(saveLocalSession).mock.calls[1][0].workspaces[0].name).toBe(
      "Newest-workspace",
    );
  });

  it("does not downgrade a critical barrier when a normal request trails it", async () => {
    let finishFirstSave: (() => void) | undefined;
    vi.mocked(saveLocalSession)
      .mockImplementationOnce(
        (settings, coverage) =>
          new Promise<Awaited<ReturnType<typeof saveLocalSession>>>((resolve) => {
            finishFirstSave = () => resolve(makeLocalCommit(settings, coverage));
          }),
      )
      .mockImplementationOnce(async (settings, coverage) => makeLocalCommit(settings, coverage));

    const critical = flushSessionCheckpoint({ reason: "update", requireConclusive: true });
    await vi.waitFor(() => expect(saveLocalSession).toHaveBeenCalledTimes(1));
    const normal = persistSession({ reason: "completion" });
    finishFirstSave?.();
    await Promise.all([critical, normal]);

    expect(saveLocalSession).toHaveBeenCalledTimes(2);
    expect(getTerminalSessionAttributions).toHaveBeenCalledTimes(4);
  });

  it("부분 저장 중 들어온 변경도 저장한 뒤 업데이트 거절을 전달한다", async () => {
    const lookup = vi.mocked(getTerminalSessionAttributions).mockResolvedValue({
      "terminal-unknown": { generation: 1, state: "unknown" },
    });
    vi.mocked(saveLocalSession).mockImplementationOnce(async (settings, coverage) => {
      markSessionCheckpointMutation();
      return makeLocalCommit(settings, coverage);
    });
    await expect(
      flushSessionCheckpoint({ reason: "update", requireConclusive: true }),
    ).rejects.toThrow("terminal-unknown");
    expect(saveLocalSession).toHaveBeenCalledTimes(2);
    expect(lookup).toHaveBeenCalledTimes(4);
  });

  it("does not narrow an all-terminal update barrier to an overlapping eviction target", async () => {
    vi.mocked(getTerminalSessionAttributions).mockResolvedValue({
      "terminal-target": { generation: 1, state: "noAgent" },
      "terminal-unresolved": { generation: 1, state: "activeButUnidentified" },
    });
    let finishFirstSave: (() => void) | undefined;
    vi.mocked(saveLocalSession).mockImplementationOnce(
      (settings, coverage) =>
        new Promise<Awaited<ReturnType<typeof saveLocalSession>>>((resolve) => {
          finishFirstSave = () => resolve(makeLocalCommit(settings, coverage));
        }),
    );

    const eviction = flushSessionCheckpoint({
      reason: "eviction",
      requireConclusive: true,
      terminalIds: ["terminal-target"],
    });
    await vi.waitFor(() => expect(saveLocalSession).toHaveBeenCalledTimes(1));
    const update = flushSessionCheckpoint({ reason: "update", requireConclusive: true });
    finishFirstSave?.();

    await expect(Promise.all([eviction, update])).rejects.toThrow(
      "Session attribution is not conclusive for terminal-unresolved",
    );
    expect(saveLocalSession).toHaveBeenCalledTimes(2);
  });

  it("rejects a destructive checkpoint when an active agent has no stable session id", async () => {
    const paneId = useWorkspaceStore.getState().workspaces[0].panes[0].id;
    registerLiveTerminal(`terminal-${paneId}`, { type: "interactiveApp", name: "Codex" });
    vi.mocked(getCodexSessionIds).mockResolvedValue({ [`terminal-${paneId}`]: null });

    await expect(
      flushSessionCheckpoint({ reason: "update", requireConclusive: true }),
    ).rejects.toThrow("not conclusive");
    expect(saveLocalSession).toHaveBeenCalledOnce();
  });

  it("rejects a destructive checkpoint when attribution lookup fails before terminals register", async () => {
    vi.mocked(getTerminalSessionAttributions).mockRejectedValueOnce(
      new Error("attribution IPC unavailable"),
    );

    await expect(
      flushSessionCheckpoint({ reason: "update", requireConclusive: true }),
    ).rejects.toThrow("Session attribution lookup failed");
    expect(saveLocalSession).toHaveBeenCalledOnce();
  });

  it("rejects a destructive checkpoint when the authoritative CWD lookup fails", async () => {
    const paneId = useWorkspaceStore.getState().workspaces[0].panes[0].id;
    const terminalId = `terminal-${paneId}`;
    useWorkspaceStore.getState().setPaneView(0, {
      type: "TerminalView",
      lastCwd: "/old",
    });
    registerLiveTerminal(terminalId, { type: "shell" });
    vi.mocked(getTerminalCwds).mockRejectedValue(new Error("CWD IPC unavailable"));
    vi.mocked(getTerminalSessionAttributions).mockResolvedValue({
      [terminalId]: { generation: 1, state: "noAgent" },
    });

    await expect(
      flushSessionCheckpoint({ reason: "update", requireConclusive: true }),
    ).rejects.toThrow("Terminal CWD lookup failed");
    expect(saveLocalSession).toHaveBeenCalledOnce();
    expect(vi.mocked(saveLocalSession).mock.calls[0][3]).toBe(true);
  });

  it("is no-op after saveBeforeClose sets closingDown flag", async () => {
    vi.mocked(getTerminalSerializeMap).mockReturnValue(new Map());
    await saveBeforeClose();
    vi.mocked(saveLocalSession).mockClear();

    await persistSession();

    expect(saveLocalSession).not.toHaveBeenCalled();
  });

  it("includes stable pane id in saved workspace panes", async () => {
    await persistSession();

    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(savedArg.workspaces[0].panes[0].id).toBeDefined();
    expect(savedArg.workspaces[0].panes[0].id).not.toBe("");
  });

  it("preserves syncCwdDefaults in saved settings", async () => {
    useSettingsStore.getState().setSyncCwdDefaults({
      workspace: { send: true, receive: false },
      dock: { send: true, receive: true },
    });

    await persistSession();

    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(savedArg.syncCwdDefaults).toEqual({
      workspace: { send: true, receive: false },
      dock: { send: true, receive: true },
    });
  });

  it("preserves profile syncCwd in saved settings", async () => {
    useSettingsStore.getState().updateProfile(0, {
      syncCwd: { send: false, receive: false },
    });

    await persistSession();

    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(savedArg.profiles[0].syncCwd).toEqual({ send: false, receive: false });
  });

  it("preserves profile syncCwd 'default' value", async () => {
    // Default profiles have syncCwd: "default" from profileDefaults
    await persistSession();

    const savedArg = (saveLocalSession as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(savedArg.profiles[0].syncCwd).toBe("default");
  });
});

// -- saveBeforeClose tests --

describe("saveBeforeClose", () => {
  beforeEach(() => {
    _resetClosingDown();
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
    useSettingsStore.setState(useSettingsStore.getInitialState());
    useDockStore.setState(useDockStore.getInitialState());
    useTerminalStore.setState({ instances: [] });
    vi.clearAllMocks();
    vi.mocked(saveLocalSession).mockImplementation(async (settings, coverage) =>
      makeLocalCommit(settings, coverage),
    );
    vi.mocked(getTerminalCwds).mockResolvedValue({});
    vi.mocked(getTerminalSessionAttributions).mockResolvedValue({});
  });

  it("설정 복구가 끝나지 않으면 저장 없이 작업 정리를 승인하지 않는다", async () => {
    setBlockPersist(true);
    try {
      await expect(saveBeforeClose()).rejects.toThrow(/blocked/);
      expect(interruptTerminalsOnExit).not.toHaveBeenCalled();
      expect(saveLocalSession).not.toHaveBeenCalled();
      expect(invoke).toHaveBeenCalledWith("finish_close_checkpoint", {
        token: "close-proof",
        committed: false,
      });
    } finally {
      setBlockPersist(false);
    }
  });

  it("저장 도중 철회된 대화는 종료 진행에도 부분 저장으로 남긴다", async () => {
    const id = "terminal-switched";
    const known = {
      generation: 5,
      state: "identified" as const,
      provider: "codex" as const,
      sessionId: "old",
    };
    vi.mocked(getTerminalSessionAttributions).mockResolvedValue({ [id]: known });
    vi.mocked(saveLocalSession).mockImplementationOnce(async (settings) => ({
      ...makeLocalCommit(settings, [
        { terminalId: id, generation: 5, state: "activeButUnidentified" },
      ]),
      needsRetry: true,
      unresolvedTerminalIds: [id],
    }));
    const actions: (string | undefined)[] = [];
    await saveBeforeClose((progress) => {
      actions.push(progress.detail?.action);
    });
    expect(actions.filter((action) => action === "partial")).toHaveLength(1);
    expect(actions.at(-1)).toBe("complete");
    expect(commitSessionReceipt).not.toHaveBeenCalled();
  });

  it("종료는 상태창을 열지 않고 입력 차단 뒤 저장하고 마지막에 정리를 승인한다", async () => {
    await saveBeforeClose();
    expect(vi.mocked(invoke).mock.calls.map(([command]) => command)).toEqual([
      "begin_close_checkpoint",
      "finish_close_checkpoint",
    ]);
    expect(invoke).toHaveBeenCalledWith("finish_close_checkpoint", {
      token: "close-proof",
      committed: true,
    });
    const calls = vi.mocked(invoke).mock.invocationCallOrder;
    const saved = vi.mocked(saveLocalSession).mock.invocationCallOrder[0];
    expect(calls[0]).toBeLessThan(saved);
    expect(saved).toBeLessThan(vi.mocked(interruptTerminalsOnExit).mock.invocationCallOrder[0]);
    expect(calls[1]).toBeGreaterThan(saved);
  });

  it.each(["write", "complete", "caching"])(
    "정리 후에도 %s 실패를 표시하고 원래 단계에 기록한다",
    async (action) => {
      const display = vi.fn();
      const write = vi.fn(async () => {});
      const progress = createCloseProgress(display, write);
      const error = new Error("private failure");
      if (action === "write") {
        vi.mocked(saveLocalSession).mockRejectedValueOnce(error);
      } else if (action === "caching") {
        vi.mocked(getTerminalSerializeMap).mockReturnValueOnce(new Map([["pane", () => "data"]]));
        vi.mocked(saveTerminalOutputCache).mockRejectedValueOnce(error);
      } else {
        vi.mocked(invoke)
          .mockResolvedValueOnce({ token: "close-proof", targets: [] })
          .mockRejectedValueOnce(error);
      }
      await expect(saveBeforeClose(progress.report)).rejects.toThrow(
        action === "caching" ? "history" : error.message,
      );
      await progress.finish("failed");
      expect(display.mock.lastCall?.[0].detail).toEqual({ action, outcome: "failed" });
      expect(write).toHaveBeenCalledWith(expect.objectContaining({ action, outcome: "failed" }));
      if (action !== "complete")
        expect(invoke).toHaveBeenCalledWith("finish_close_checkpoint", {
          token: "close-proof",
          committed: false,
        });
      expect(JSON.stringify(write.mock.calls)).not.toContain(error.message);
    },
  );

  const daemonUpdate = {
    reason: "update",
    requireConclusive: false,
    terminalIds: [],
    daemonHandoff: true,
  } as const;

  it("복원 정보 일괄 저장은 실제 확인과 쓰기 시점만 알린다", async () => {
    const updateActivity = vi.fn();
    await flushSessionCheckpoint({ reason: "update", requireConclusive: true, updateActivity });
    expect(updateActivity.mock.calls).toEqual([["observe"], ["recheck"], ["write"]]);
    expect(saveLocalSession).toHaveBeenCalledOnce();
  });

  it("데몬 인계 시 동일한 레이아웃과 CWD는 마지막 DB 커밋을 사용하고 귀속 탐색을 생략한다", async () => {
    const saved = await flushSessionCheckpoint();
    vi.clearAllMocks();
    const updateActivity = vi.fn();
    const updated = await flushSessionCheckpoint({ ...daemonUpdate, updateActivity });
    expect(updateActivity.mock.calls).toEqual([["observe"]]);
    expect(updated.checkpointCommitId).toBe(saved.checkpointCommitId);
    expect(saveLocalSession).not.toHaveBeenCalled();
    expect(getTerminalSessionAttributions).not.toHaveBeenCalled();
    expect(captureSessionReceipt).not.toHaveBeenCalled();
    expect(getTerminalCwds).toHaveBeenCalledOnce();
  });

  it.each(["layout", "display", "cwd", "initial"])(
    "데몬 인계에서 누락·변경된 %s만 반영하고 다음 준비에서 재사용한다",
    async (change) => {
      const ws = useWorkspaceStore.getState();
      ws.setPaneView(0, { type: "TerminalView" });
      const id = "terminal-" + ws.workspaces[0].panes[0].id;
      registerLiveTerminal(id, { type: "shell" });
      if (change !== "initial") await flushSessionCheckpoint();
      vi.clearAllMocks();
      if (change === "layout") markSessionCheckpointMutation();
      if (change === "display") markSessionDisplayMutation();
      if (change === "cwd") vi.mocked(getTerminalCwds).mockResolvedValue({ [id]: "/after" });
      const updated = await flushSessionCheckpoint(daemonUpdate);
      expect(saveLocalSession).toHaveBeenCalledOnce();
      expect(getTerminalSessionAttributions).not.toHaveBeenCalled();
      expect(captureSessionReceipt).not.toHaveBeenCalled();
      expect(saveLocalSession).toHaveBeenCalledWith(
        expect.anything(),
        [expect.objectContaining({ terminalId: id, state: "unknown" })],
        false,
        false,
      );
      if (change === "cwd")
        expect(saveLocalSession).toHaveBeenCalledWith(
          expect.objectContaining({
            workspaces: expect.arrayContaining([
              expect.objectContaining({
                panes: expect.arrayContaining([
                  expect.objectContaining({ view: expect.objectContaining({ lastCwd: "/after" }) }),
                ]),
              }),
            ]),
          }),
          expect.anything(),
          false,
          false,
        );
      expect((await flushSessionCheckpoint(daemonUpdate)).checkpointCommitId).toBe(
        updated.checkpointCommitId,
      );
      expect(saveLocalSession).toHaveBeenCalledOnce();
    },
  );

  it("일반 저장에 데몬 인계가 합류하면 모든 요청에 가장 최근에 기록한 DB 번호를 돌려준다", async () => {
    const old = await flushSessionCheckpoint();
    registerLiveTerminal("terminal-latest", { type: "shell" });
    const normal = flushSessionCheckpoint({ reason: "watchdog" });
    const update = flushSessionCheckpoint(daemonUpdate);
    const [first, second] = await Promise.all([normal, update]);
    expect(first.checkpointCommitId).toBe(old.checkpointCommitId + 1);
    expect(second).toEqual(first);
    expect(second.coverage).toEqual([expect.objectContaining({ terminalId: "terminal-latest" })]);
    expect((await flushSessionCheckpoint(daemonUpdate)).checkpointCommitId).toBe(
      first.checkpointCommitId,
    );
    expect(saveLocalSession).toHaveBeenCalledTimes(2);
  });

  it("후속 인계의 CWD 조회가 실패해도 다음 준비가 오래된 커밋 번호를 재사용하지 않는다", async () => {
    const old = await flushSessionCheckpoint();
    vi.mocked(getTerminalCwds)
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error("CWD unavailable"));
    const normal = flushSessionCheckpoint({ reason: "watchdog" });
    const update = flushSessionCheckpoint(daemonUpdate);
    await expect(Promise.all([normal, update])).rejects.toThrow(/CWD/);
    const retry = await flushSessionCheckpoint(daemonUpdate);
    expect(retry.checkpointCommitId).toBeGreaterThan(old.checkpointCommitId);
    expect(retry.checkpointCommitId).toBe(nextLocalRevision - 1);
  });

  it("인계 중 CWD 조회가 실패하면 설치를 중단한다", async () => {
    await flushSessionCheckpoint();
    vi.mocked(getTerminalCwds).mockRejectedValueOnce(new Error("CWD unavailable"));
    await expect(flushSessionCheckpoint(daemonUpdate)).rejects.toThrow(/CWD/);
  });

  it("인계 표시가 잘못된 혼합 요청에도 로컬 세션 보호 검사를 생략하지 않는다", async () => {
    await flushSessionCheckpoint({
      ...daemonUpdate,
      requireConclusive: true,
      terminalIds: ["local"],
    });
    expect(getTerminalSessionAttributions).toHaveBeenCalledTimes(2);
    expect(saveLocalSession).toHaveBeenCalledOnce();
  });

  it.each(["unchanged", "frontend-change", "backend-change", "failed-save"])(
    "reuses only an unchanged successful commit (%s)",
    async (change) => {
      vi.mocked(captureSessionReceipt).mockResolvedValue("capture-token");
      vi.mocked(commitSessionReceipt).mockResolvedValue("saved-receipt");
      const id = "terminal-saved";
      registerLiveTerminal(id, { type: "interactiveApp", name: "Codex" });
      vi.mocked(getTerminalSessionAttributions).mockResolvedValue({
        [id]: {
          generation: 1,
          state: "identified",
          provider: "codex",
          sessionId: "01a0ec06-451a-7e61-ac51-bd98fab4ed82",
        },
      });
      vi.mocked(invoke).mockImplementation(async (command, args) => {
        if (command === "begin_close_checkpoint")
          return {
            token: "close-proof",
            targets: [],
            reusedCheckpoint:
              change !== "backend-change" && args?.committedReceiptToken === "saved-receipt",
          };
      });
      if (change === "failed-save") {
        vi.mocked(saveLocalSession).mockRejectedValueOnce(new Error("disk full"));
        await expect(flushSessionCheckpoint()).rejects.toThrow("disk full");
        expect(commitSessionReceipt).not.toHaveBeenCalled();
      } else {
        await flushSessionCheckpoint();
      }
      if (change === "frontend-change") markSessionCheckpointMutation();
      await saveBeforeClose();
      expect(getTerminalSessionAttributions).toHaveBeenCalledTimes(change === "unchanged" ? 1 : 3);
      expect(saveLocalSession).toHaveBeenCalledTimes(change === "unchanged" ? 1 : 2);
      expect(interruptTerminalsOnExit).toHaveBeenCalledOnce();
      vi.mocked(captureSessionReceipt).mockResolvedValue(undefined);
      vi.mocked(commitSessionReceipt).mockResolvedValue(undefined);
    },
  );

  it("CWD 조회 실패는 복원점을 보존하고 작업 정리를 중지한다", async () => {
    vi.mocked(getTerminalCwds).mockRejectedValueOnce(new Error("no cwd"));
    await expect(saveBeforeClose()).rejects.toThrow(/CWD/);
    expect(interruptTerminalsOnExit).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("finish_close_checkpoint", {
      token: "close-proof",
      committed: false,
    });
  });

  it.each(["close", "update"] as const)(
    "일부 대화가 미확인이면 저장 후 종료만 허용한다 (%s)",
    async (reason) => {
      const ws = useWorkspaceStore.getState();
      ws.setPaneView(0, { type: "TerminalView", lastCodexSession: "previous-a" });
      ws.setPaneView(1, { type: "TerminalView", lastCodexSession: "previous-b" });
      const [a, b] = ws.workspaces[0].panes.map((pane) => "terminal-" + pane.id);
      const known = {
        generation: 1,
        state: "identified" as const,
        provider: "codex" as const,
        sessionId: "latest-b",
      };
      vi.mocked(getTerminalSessionAttributions).mockResolvedValue({
        [a]: { generation: 1, state: "unknown" },
        [b]: known,
        "terminal-c": { generation: 1, state: "activeButUnidentified", provider: "claude" },
      });
      vi.mocked(captureSessionReceipt).mockResolvedValueOnce("proof");
      const pending =
        reason === "close"
          ? saveBeforeClose()
          : flushSessionCheckpoint({ reason, requireConclusive: true });
      if (reason === "close") await expect(pending).resolves.toBeUndefined();
      else await expect(pending).rejects.toThrow(a);
      expect(getTerminalSessionAttributions).toHaveBeenCalledTimes(2);
      expect(saveLocalSession).toHaveBeenCalledOnce();
      expect(
        vi.mocked(saveLocalSession).mock.calls[0][0].workspaces[0].panes[1].view.lastCodexSession,
      ).toBe("latest-b");
      expect(
        useWorkspaceStore.getState().workspaces[0].panes[1].layers[0].view.lastCodexSession,
      ).toBe("latest-b");
      expect(commitSessionReceipt).not.toHaveBeenCalled();
      expect(interruptTerminalsOnExit).toHaveBeenCalledTimes(reason === "close" ? 1 : 0);
    },
  );

  it("처음에는 프로세스만 확인되고 두 번째에 같은 제공자의 대화가 확인되면 저장한다", async () => {
    const id = "terminal-starting";
    const known = {
      generation: 4,
      provider: "claude" as const,
      state: "identified" as const,
      sessionId: "current",
    };
    vi.mocked(getTerminalSessionAttributions)
      .mockResolvedValueOnce({
        [id]: { generation: 4, provider: "claude", state: "activeButUnidentified" },
      })
      .mockResolvedValueOnce({ [id]: known });
    await saveBeforeClose();
    expect(vi.mocked(saveLocalSession).mock.calls[0][1]).toContainEqual({
      terminalId: id,
      ...known,
    });
  });

  it.each(["fresh", "restorePending"] as const)(
    "종료 중 %s에서 같은 대화의 기록이 확인되면 ID를 저장한다",
    async (state) => {
      const ws = useWorkspaceStore.getState();
      const id = "terminal-" + ws.workspaces[0].panes[0].id;
      ws.setPaneView(0, { type: "TerminalView", lastAgentFresh: "codex" });
      const known = {
        generation: 1,
        provider: "codex" as const,
        sessionId: "current",
        state: "identified" as const,
      };
      vi.mocked(getTerminalSessionAttributions)
        .mockResolvedValueOnce({ [id]: { ...known, state } })
        .mockResolvedValueOnce({ [id]: known });
      await saveBeforeClose();
      const [settings, coverage] = vi.mocked(saveLocalSession).mock.calls[0];
      expect(settings.workspaces[0].panes[0].view).toMatchObject({ lastCodexSession: "current" });
      expect(settings.workspaces[0].panes[0].view).not.toHaveProperty("lastAgentFresh");
      expect(coverage).toContainEqual({ ...known, terminalId: id });
    },
  );

  // DB 재조회 결과는 local_state/tests/live_titles.rs 가 같은 coverage로 확인한다 (#1410).
  it.each([
    { first: "fresh", second: "fresh", expected: "fresh" },
    { first: "fresh", second: "unknown", expected: "blank" },
    { first: "unknown", second: "fresh", expected: "blank" },
    { first: "unknown", second: "unknown", expected: "unknown" },
    { first: "identified", second: "unknown", expected: "recorded" },
    { first: "unknown", second: "identified", expected: "identified" },
    { first: "identified", second: "fresh", expected: "recorded" },
    { first: "fresh", second: "noAgent", expected: "conflict" },
  ] as const)(
    "종료 시 빈 Codex 관측을 기록이 있는 대화와 구분해 넘긴다 ($first → $second)",
    async ({ first, second, expected }) => {
      const ws = useWorkspaceStore.getState();
      const id = "terminal-" + ws.workspaces[0].panes[0].id;
      ws.setPaneView(0, { type: "TerminalView", lastAgentFresh: "codex" });
      const known = { generation: 3, provider: "codex" as const, sessionId: "blank" };
      const observe = (state: typeof first | typeof second) =>
        state === "unknown" || state === "noAgent" ? { generation: 3, state } : { ...known, state };
      vi.mocked(getTerminalSessionAttributions)
        .mockResolvedValueOnce({ [id]: observe(first) })
        .mockResolvedValueOnce({ [id]: observe(second) });
      await saveBeforeClose();
      const coverage = vi
        .mocked(saveLocalSession)
        .mock.calls[0][1].find((entry) => entry.terminalId === id);
      expect(coverage).toEqual(
        {
          fresh: { terminalId: id, ...known, state: "fresh" },
          identified: { terminalId: id, ...known, state: "identified" },
          blank: { terminalId: id, ...known, state: "unknown", freshOnly: true },
          recorded: { terminalId: id, ...known, state: "unknown" },
          unknown: { terminalId: id, generation: 3, state: "unknown" },
          conflict: { terminalId: id, generation: 3, state: "activeButUnidentified" },
        }[expected],
      );
    },
  );

  it.each(["handover", "identified"] as const)(
    "첫 관측이 제공자 전환의 증거이면 새 대화가 확인돼도 어느 ID도 저장하지 않는다 (%s)",
    async (first) => {
      const ws = useWorkspaceStore.getState();
      const id = "terminal-" + ws.workspaces[0].panes[0].id;
      ws.setPaneView(0, { type: "TerminalView", lastClaudeSession: "previous" });
      vi.mocked(getTerminalSessionAttributions)
        .mockResolvedValueOnce({
          [id]:
            first === "handover"
              ? { generation: 3, state: "activeButUnidentified" }
              : { generation: 3, state: "identified", provider: "claude", sessionId: "previous" },
        })
        .mockResolvedValueOnce({
          [id]: { generation: 3, state: "identified", provider: "codex", sessionId: "next" },
        });
      await saveBeforeClose();
      const [snapshot, coverage] = vi.mocked(saveLocalSession).mock.calls[0];
      expect(snapshot.workspaces[0].panes[0].view).toEqual({ type: "TerminalView" });
      expect(coverage.find((entry) => entry.terminalId === id)).toEqual({
        terminalId: id,
        generation: 3,
        state: "activeButUnidentified",
      });
    },
  );

  it("종료 시 관측 사이에 바뀐 새 대화는 보류하고 다른 pane의 확정값을 저장한다", async () => {
    const ws = useWorkspaceStore.getState();
    ws.setPaneView(0, { type: "TerminalView", lastCodexSession: "previous" });
    const id = "terminal-" + ws.workspaces[0].panes[0].id;
    const known = {
      generation: 1,
      state: "identified" as const,
      provider: "codex" as const,
      sessionId: "latest-b",
    };
    vi.mocked(getTerminalSessionAttributions)
      .mockResolvedValueOnce({ [id]: { ...known, sessionId: "first" }, "terminal-b": known })
      .mockResolvedValueOnce({
        [id]: { ...known, state: "fresh", sessionId: "second" },
        "terminal-b": known,
      });
    await saveBeforeClose();
    const [settings, coverage] = vi.mocked(saveLocalSession).mock.calls[0];
    expect(settings.workspaces[0].panes[0].view).not.toHaveProperty("lastAgentFresh");
    expect(coverage).toContainEqual({
      terminalId: id,
      generation: 1,
      state: "activeButUnidentified",
    });
    expect(coverage).toContainEqual({ ...known, terminalId: "terminal-b" });
  });

  it.each(["대화", "셸", "세대"] as const)(
    "종료 중 %s 전환을 확인하면 이전 Claude 대화를 보존하지 않는다",
    async (change) => {
      const id = "terminal-transition";
      const a = {
        generation: 7,
        provider: "claude" as const,
        state: "identified" as const,
        sessionId: "first",
      };
      const b =
        change === "셸"
          ? { generation: 7, state: "noAgent" as const }
          : change === "세대"
            ? { ...a, generation: 8 }
            : { ...a, sessionId: "second" };
      vi.mocked(getTerminalSessionAttributions)
        .mockResolvedValueOnce({ [id]: a })
        .mockResolvedValueOnce({ [id]: b });
      await saveBeforeClose();
      expect(vi.mocked(saveLocalSession).mock.calls[0][1]).toContainEqual({
        terminalId: id,
        generation: b.generation,
        state: "activeButUnidentified",
      });
    },
  );

  it.each([true, false])(
    "종료 시 대화 조회 한 번만 성공해도 다른 과거 ID를 허용하지 않는다 (먼저 성공 %s)",
    async (first) => {
      const id = "terminal-flaky";
      const known = {
        generation: 7,
        state: "identified" as const,
        provider: "claude" as const,
        sessionId: "new",
      };
      const failed = { generation: 7, state: "unknown" as const };
      vi.mocked(getTerminalSessionAttributions)
        .mockResolvedValueOnce({ [id]: first ? known : failed })
        .mockResolvedValueOnce({ [id]: first ? failed : known });
      await saveBeforeClose();
      expect(vi.mocked(saveLocalSession).mock.calls[0][1]).toContainEqual({
        terminalId: id,
        generation: 7,
        state: first ? "unknown" : "identified",
        provider: "claude",
        sessionId: "new",
      });
      expect(commitSessionReceipt).not.toHaveBeenCalled();
    },
  );

  it("대화 조회 전체가 실패해도 기존 ID 보존을 요청하고 캐시를 저장한다", async () => {
    vi.mocked(getTerminalSessionAttributions).mockRejectedValue(new Error("unavailable"));
    vi.mocked(getTerminalSerializeMap).mockReturnValueOnce(new Map([["b", () => "출력"]]));
    await saveBeforeClose();
    expect(vi.mocked(saveLocalSession).mock.calls[0][2]).toBe(true);
    expect(saveTerminalOutputCache).toHaveBeenCalledWith("b", "출력");
    expect(interruptTerminalsOnExit).toHaveBeenCalledOnce();
  });

  it.each(["update", "eviction", "restart"] as const)(
    "저장 직전 제목 충돌도 %s 검증에 반영한다",
    async (reason) => {
      const id = "terminal-late-switch";
      const known = {
        generation: 5,
        state: "identified" as const,
        provider: "codex" as const,
        sessionId: "old",
      };
      vi.mocked(getTerminalSessionAttributions).mockResolvedValue({ [id]: known });
      vi.mocked(saveLocalSession).mockImplementationOnce(async (settings) => ({
        ...makeLocalCommit(settings, [
          { terminalId: id, generation: 5, state: "activeButUnidentified" },
        ]),
        needsRetry: true,
        unresolvedTerminalIds: [id],
      }));
      await expect(
        flushSessionCheckpoint({ reason, requireConclusive: true, terminalIds: [id] }),
      ).rejects.toThrow(id);
      expect(commitSessionReceipt).not.toHaveBeenCalled();
    },
  );

  it("종료 저장과 겹친 회수의 엄격한 확인은 약화하지 않는다", async () => {
    vi.mocked(getTerminalSessionAttributions).mockResolvedValue({
      "terminal-t": { generation: 1, state: "unknown" },
    });
    const pending = flushSessionCheckpoint();
    const eviction = flushSessionCheckpoint({
      reason: "eviction",
      requireConclusive: true,
      terminalIds: ["terminal-t"],
    });
    const close = flushSessionCheckpoint({ reason: "close" });
    await expect(Promise.all([pending, eviction, close])).rejects.toThrow("not conclusive");
  });

  it("두 관측의 제공자가 충돌하면 이전 대화의 자동 복원을 막는다", async () => {
    const id = "terminal-change";
    vi.mocked(getTerminalSessionAttributions)
      .mockResolvedValueOnce({
        [id]: { generation: 2, state: "identified", provider: "claude", sessionId: "a" },
      })
      .mockResolvedValueOnce({
        [id]: { generation: 2, state: "identified", provider: "codex", sessionId: "b" },
      });
    await saveBeforeClose();
    expect(vi.mocked(saveLocalSession).mock.calls[0][1]).toContainEqual({
      terminalId: id,
      generation: 2,
      state: "activeButUnidentified",
    });
  });

  it("미확인 pane 하나가 전체 종료를 막지 않는다", async () => {
    vi.mocked(getTerminalSessionAttributions).mockResolvedValueOnce({
      "terminal-unknown": { generation: 1, state: "activeButUnidentified", provider: "codex" },
    });

    await saveBeforeClose();

    expect(saveLocalSession).toHaveBeenCalledOnce();
    expect(interruptTerminalsOnExit).toHaveBeenCalledOnce();
    expect(invoke).toHaveBeenCalledWith("finish_close_checkpoint", {
      token: "close-proof",
      committed: true,
    });
  });

  it("serializes terminal outputs and saves to cache", async () => {
    const mockSerialize = vi.fn().mockReturnValue("serialized-output");
    const mockMap = new Map([["pane-abc", mockSerialize]]);
    vi.mocked(getTerminalSerializeMap).mockReturnValue(mockMap);

    await saveBeforeClose();

    expect(mockSerialize).toHaveBeenCalledTimes(1);
    expect(saveTerminalOutputCache).toHaveBeenCalledWith("pane-abc", "serialized-output");
  });

  it("skips empty serializations", async () => {
    const mockMap = new Map([["pane-abc", () => ""]]);
    vi.mocked(getTerminalSerializeMap).mockReturnValue(mockMap);

    await saveBeforeClose();

    expect(saveTerminalOutputCache).not.toHaveBeenCalled();
  });

  it("calls persistSession (saveLocalSession) during close", async () => {
    vi.mocked(getTerminalSerializeMap).mockReturnValue(new Map());

    await saveBeforeClose();

    expect(saveLocalSession).toHaveBeenCalledTimes(1);
  });

  it("captures agent session IDs before interrupting terminals", async () => {
    let finishInterrupt: (() => void) | undefined;
    const callOrder: string[] = [];
    useSettingsStore.getState().setExit({
      interruptTerminals: true,
      interruptRounds: 1,
      settleMs: 0,
    });
    vi.mocked(getTerminalSessionAttributions).mockImplementation(async () => {
      callOrder.push("collect-attribution");
      return {};
    });
    vi.mocked(interruptTerminalsOnExit).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          callOrder.push("interrupt");
          finishInterrupt = resolve;
        }),
    );

    const saving = saveBeforeClose();
    await vi.waitFor(() => expect(interruptTerminalsOnExit).toHaveBeenCalledTimes(1));
    expect(callOrder).toEqual(["collect-attribution", "collect-attribution", "interrupt"]);
    expect(saveLocalSession).toHaveBeenCalledTimes(1);

    finishInterrupt?.();
    await saving;

    expect(saveLocalSession).toHaveBeenCalledTimes(1);
  });

  it("cleans orphaned cache files after save completes", async () => {
    vi.mocked(getTerminalSerializeMap).mockReturnValue(new Map());

    await saveBeforeClose();

    expect(cleanTerminalOutputCache).toHaveBeenCalledTimes(1);
  });

  it("awaits saves before cleaning orphans (ordering)", async () => {
    const callOrder: string[] = [];
    vi.mocked(saveLocalSession).mockImplementation(async (settings, coverage) => {
      callOrder.push("saveLocalSession");
      return makeLocalCommit(settings, coverage);
    });
    vi.mocked(cleanTerminalOutputCache).mockImplementation(async () => {
      callOrder.push("cleanCache");
      return 0;
    });
    vi.mocked(getTerminalSerializeMap).mockReturnValue(new Map());

    await saveBeforeClose();

    const saveIdx = callOrder.indexOf("saveLocalSession");
    const cleanIdx = callOrder.indexOf("cleanCache");
    expect(saveIdx).toBeLessThan(cleanIdx);
  });

  it("handles serialization errors gracefully", async () => {
    const mockMap = new Map<string, () => string>([
      [
        "pane-err",
        () => {
          throw new Error("serialize failed");
        },
      ],
      ["pane-ok", () => "good-data"],
    ]);
    vi.mocked(getTerminalSerializeMap).mockReturnValue(mockMap);

    await saveBeforeClose();

    expect(saveTerminalOutputCache).toHaveBeenCalledWith("pane-ok", "good-data");
    expect(saveTerminalOutputCache).toHaveBeenCalledTimes(1);
  });

  it("completes other saves when one saveTerminalOutputCache rejects (allSettled)", async () => {
    let callCount = 0;
    vi.mocked(saveTerminalOutputCache).mockImplementation(async (paneId: string) => {
      callCount++;
      if (paneId === "pane-fail") throw new Error("disk full");
    });
    const mockMap = new Map([
      ["pane-fail", () => "data-fail"],
      ["pane-ok", () => "data-ok"],
    ]);
    vi.mocked(getTerminalSerializeMap).mockReturnValue(mockMap);

    await saveBeforeClose();

    // Both saves were attempted despite one failing
    expect(callCount).toBe(2);
    // persistSession (saveLocalSession) was still called
    expect(saveLocalSession).toHaveBeenCalledTimes(1);
    // cleanup was still called
    expect(cleanTerminalOutputCache).toHaveBeenCalledTimes(1);
  });

  it("still completes when cleanTerminalOutputCache rejects", async () => {
    vi.mocked(getTerminalSerializeMap).mockReturnValue(new Map());
    vi.mocked(cleanTerminalOutputCache).mockRejectedValueOnce(new Error("permission denied"));

    // Should not throw
    await saveBeforeClose();

    expect(saveLocalSession).toHaveBeenCalledTimes(1);
  });

  it("truncates serializations exceeding 2MB keeping recent lines", async () => {
    // Build data: many lines, total > 2MB
    const line = "x".repeat(1000) + "\n";
    const lineCount = Math.ceil((2 * 1024 * 1024 + 100) / line.length);
    const largeData = line.repeat(lineCount);
    const mockMap = new Map([["pane-large", () => largeData]]);
    vi.mocked(getTerminalSerializeMap).mockReturnValue(mockMap);

    await saveBeforeClose();

    expect(saveTerminalOutputCache).toHaveBeenCalledTimes(1);
    const savedData = vi.mocked(saveTerminalOutputCache).mock.calls[0][1];
    expect(savedData.length).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(savedData.length).toBeGreaterThan(0);
  });

  it("filters empty pane IDs from activePaneIds before cleaning cache", async () => {
    vi.mocked(getTerminalSerializeMap).mockReturnValue(new Map());

    // Set up workspace with a pane that has an empty ID
    const wsState = useWorkspaceStore.getState();
    wsState.workspaces[0].panes[0].id = "";

    await saveBeforeClose();

    const cleanArgs = (cleanTerminalOutputCache as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(cleanArgs.every((id: string) => id !== "")).toBe(true);
  });
});

// -- truncateFromEnd tests --

describe("truncateFromEnd", () => {
  it("returns data unchanged when under limit", () => {
    const data = "line1\nline2\nline3";
    expect(truncateFromEnd(data, 1000)).toBe(data);
  });

  it("keeps most recent lines when over limit", () => {
    const data = "oldest\nmiddle\nnewest";
    // limit to 13 chars — "middle\nnewest" = 13
    expect(truncateFromEnd(data, 13)).toBe("middle\nnewest");
  });

  it("returns empty string when single line exceeds limit", () => {
    const data = "x".repeat(100);
    expect(truncateFromEnd(data, 50)).toBe("");
  });

  it("handles exact boundary correctly", () => {
    const data = "aaa\nbbb\nccc";
    // "aaa\nbbb\nccc" = 11 chars
    expect(truncateFromEnd(data, 11)).toBe(data);
  });

  it("preserves escape sequences in kept lines", () => {
    const lines = ["\x1b[31mold-red\x1b[0m", "\x1b[32mnew-green\x1b[0m"];
    const data = lines.join("\n");
    // Limit to only fit the last line
    const lastLine = lines[1];
    expect(truncateFromEnd(data, lastLine.length)).toBe(lastLine);
  });
});

// ADR-0411. 프론트의 어떤 응답 대기도 저장 코디네이터를 영구히 붙잡지 못한다.
describe("유한 대기", () => {
  const daemonUpdate = {
    reason: "update",
    requireConclusive: false,
    terminalIds: [],
    daemonHandoff: true,
  } as const;
  const never = <T>() => new Promise<T>(() => {});

  beforeEach(() => {
    _resetClosingDown();
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
    useSettingsStore.setState(useSettingsStore.getInitialState());
    useDockStore.setState(useDockStore.getInitialState());
    useTerminalStore.setState({ instances: [] });
    vi.clearAllMocks();
    vi.mocked(saveLocalSession).mockImplementation(async (settings, coverage) =>
      makeLocalCommit(settings, coverage),
    );
    vi.mocked(saveUserSettings).mockResolvedValue(undefined);
    vi.mocked(getTerminalCwds).mockResolvedValue({});
    vi.mocked(getTerminalSessionAttributions).mockResolvedValue({});
    vi.mocked(getTerminalSerializeMap).mockReturnValue(new Map());
    vi.useFakeTimers();
  });

  it("귀속 조회 중인 일반 저장에 합류한 데몬 인계는 그 조회를 기다리지 않는다", async () => {
    const baseline = await flushSessionCheckpoint();
    vi.mocked(getTerminalSessionAttributions).mockClear();
    vi.mocked(getTerminalSessionAttributions).mockImplementationOnce(() => never());
    markSessionCheckpointMutation();
    const hint = flushSessionCheckpoint({ reason: "completion" });
    await vi.advanceTimersByTimeAsync(0);
    expect(getTerminalSessionAttributions).toHaveBeenCalledTimes(1);

    // 인계는 귀속을 쓰지 않는다. 시간이 흐르지 않아도 끝난다.
    const update = await flushSessionCheckpoint(daemonUpdate);
    expect(update.checkpointCommitId).toBeGreaterThan(baseline.checkpointCommitId);
    // 일반 저장은 기존의 "조회 실패" 저하 경로로 레이아웃을 남기고 물러난다.
    await expect(hint).resolves.toBeDefined();
    expect(vi.mocked(saveLocalSession).mock.calls.at(1)?.slice(2)).toEqual([true, false]);

    // 끊긴 조회가 응답하기 전에는 다음 저장도 같은 조회를 겹쳐 보내지 않는다.
    markSessionCheckpointMutation();
    await flushSessionCheckpoint({ reason: "completion" });
    expect(getTerminalSessionAttributions).toHaveBeenCalledTimes(1);
  });

  it("인계가 먼저 합류했으면 진행 중인 일반 저장은 귀속 조회를 보내지도 않는다", async () => {
    await flushSessionCheckpoint();
    vi.mocked(getTerminalSessionAttributions).mockClear();
    markSessionCheckpointMutation();
    // 일반 저장이 귀속 조회에 이르기 전에 인계가 들어온다.
    const hint = flushSessionCheckpoint({ reason: "completion" });
    const update = flushSessionCheckpoint(daemonUpdate);
    await Promise.all([hint, update]);
    expect(getTerminalSessionAttributions).not.toHaveBeenCalled();
    expect(vi.mocked(saveLocalSession).mock.calls.at(1)?.slice(2)).toEqual([true, false]);
  });

  it("확정이 필요한 저장의 귀속 조회는 인계가 합류해도 끊지 않는다", async () => {
    await flushSessionCheckpoint();
    vi.mocked(getTerminalSessionAttributions).mockImplementationOnce(() => never());
    let settled = false;
    const done = () => (settled = true);
    void flushSessionCheckpoint({
      reason: "eviction",
      requireConclusive: true,
      terminalIds: ["terminal-x"],
    }).then(done, done);
    await vi.advanceTimersByTimeAsync(0);
    void flushSessionCheckpoint(daemonUpdate).then(done, done);

    // 이 조회의 결과가 곧 판정이다. 기한까지 기다린다.
    await vi.advanceTimersByTimeAsync(CHECKPOINT_STAGE_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    expect(saveLocalSession).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(settled).toBe(true);
  });

  /** 기한을 넘긴 뒤에야 응답하는 세션 저장. 반환한 함수가 그 응답을 도착시킨다. */
  function slowSessionSave(): () => void {
    let answer!: () => void;
    vi.mocked(saveLocalSession).mockImplementationOnce(
      (settings, coverage) =>
        new Promise((resolve) => {
          answer = () => resolve(makeLocalCommit(settings, coverage));
        }),
    );
    return () => answer();
  }

  it("세션 저장이 응답하지 않으면 단계 이름으로 실패하고 응답한 뒤에야 다시 저장한다", async () => {
    const answer = slowSessionSave();
    const stuck = flushSessionCheckpoint({ reason: "watchdog" });
    const failure = expect(stuck).rejects.toThrow(
      'session checkpoint stage "session" did not respond within 10s',
    );
    await vi.advanceTimersByTimeAsync(CHECKPOINT_STAGE_TIMEOUT_MS);
    await failure;

    // 늦게 도착할 옛 저장이 새 저장을 덮지 않도록 응답 전에는 다시 보내지 않는다.
    await expect(flushSessionCheckpoint({ reason: "watchdog" })).rejects.toThrow(
      'session checkpoint stage "session" is still unanswered',
    );
    expect(saveLocalSession).toHaveBeenCalledTimes(1);

    answer();
    await vi.advanceTimersByTimeAsync(0);
    const next = await flushSessionCheckpoint({ reason: "watchdog" });
    expect(next.checkpointCommitId).toBeGreaterThan(0);
    expect(saveLocalSession).toHaveBeenCalledTimes(2);
  });

  it("응답 없던 세션 저장 뒤의 인계는 이전 커밋 번호를 재사용하지 않는다", async () => {
    const old = await flushSessionCheckpoint();
    const answer = slowSessionSave();
    const stuck = flushSessionCheckpoint({ reason: "watchdog" });
    const failure = expect(stuck).rejects.toThrow('stage "session"');
    await vi.advanceTimersByTimeAsync(CHECKPOINT_STAGE_TIMEOUT_MS);
    await failure;

    // 포기한 쓰기가 뒤늦게 DB에 도착했다. 이전 번호는 더는 "마지막 커밋"이 아니다.
    answer();
    await vi.advanceTimersByTimeAsync(0);
    const handoff = await flushSessionCheckpoint(daemonUpdate);
    expect(handoff.checkpointCommitId).toBeGreaterThan(old.checkpointCommitId);
  });

  it("포기한 세션 저장이 다시 보낸 저장보다 늦게 도착하면 인계는 그 사이의 커밋을 재사용하지 않는다", async () => {
    await flushSessionCheckpoint();
    const answer = slowSessionSave();
    const stuck = flushSessionCheckpoint({ reason: "watchdog" });
    const failure = expect(stuck).rejects.toThrow('stage "session"');
    await vi.advanceTimersByTimeAsync(CHECKPOINT_STAGE_TIMEOUT_MS);
    await failure;

    // 보류가 끝나 다시 보낸 저장은 성공하고, 변경이 없는 인계는 그 커밋을 재사용한다.
    await vi.advanceTimersByTimeAsync(CHECKPOINT_UNANSWERED_HOLD_MS);
    const resent = await flushSessionCheckpoint({ reason: "watchdog" });
    expect((await flushSessionCheckpoint(daemonUpdate)).checkpointCommitId).toBe(
      resent.checkpointCommitId,
    );

    // 옛 저장이 이제야 DB에 도착해 다시 보낸 저장을 덮었다. 재사용하면 옛 내용으로 재시작한다.
    answer();
    await vi.advanceTimersByTimeAsync(0);
    const handoff = await flushSessionCheckpoint(daemonUpdate);
    expect(handoff.checkpointCommitId).toBeGreaterThan(resent.checkpointCommitId);
    // 다시 쓴 뒤에는 재사용한다.
    expect((await flushSessionCheckpoint(daemonUpdate)).checkpointCommitId).toBe(
      handoff.checkpointCommitId,
    );
  });

  it("포기한 설정 저장이 다시 보낸 저장보다 늦게 도착하면 다음 저장이 설정을 다시 쓴다", async () => {
    await flushSessionCheckpoint();
    useSettingsStore.setState({ language: "en" });
    let answer!: () => void;
    vi.mocked(saveUserSettings).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          answer = resolve;
        }),
    );
    const stuck = flushSessionCheckpoint({ reason: "mutation" });
    const failure = expect(stuck).rejects.toThrow('stage "settings"');
    await vi.advanceTimersByTimeAsync(CHECKPOINT_STAGE_TIMEOUT_MS);
    await failure;

    await vi.advanceTimersByTimeAsync(CHECKPOINT_UNANSWERED_HOLD_MS);
    await flushSessionCheckpoint({ reason: "mutation" });
    const written = vi.mocked(saveUserSettings).mock.calls.length;
    // 설정이 그대로면 다시 쓰지 않는다.
    await flushSessionCheckpoint({ reason: "mutation" });
    expect(saveUserSettings).toHaveBeenCalledTimes(written);

    // 옛 설정이 이제야 파일에 도착했다. 설정을 다시 바꾸지 않아도 다음 저장이 바로잡는다.
    answer();
    await vi.advanceTimersByTimeAsync(0);
    await flushSessionCheckpoint({ reason: "mutation" });
    expect(saveUserSettings).toHaveBeenCalledTimes(written + 1);
    await flushSessionCheckpoint({ reason: "mutation" });
    expect(saveUserSettings).toHaveBeenCalledTimes(written + 1);
  });

  it("끊긴 귀속 조회가 응답하기 전의 확정 저장은 조회를 겹쳐 보내지 않고 실패하며 응답한 뒤에는 조회한다", async () => {
    await flushSessionCheckpoint();
    vi.mocked(getTerminalSessionAttributions).mockClear();
    let answer!: () => void;
    vi.mocked(getTerminalSessionAttributions).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => resolve({});
        }),
    );
    markSessionCheckpointMutation();
    const hint = flushSessionCheckpoint({ reason: "completion" });
    await vi.advanceTimersByTimeAsync(0);
    await flushSessionCheckpoint(daemonUpdate);
    await hint;
    expect(getTerminalSessionAttributions).toHaveBeenCalledTimes(1);

    const eviction = {
      reason: "eviction",
      requireConclusive: true,
      terminalIds: ["terminal-x"],
    } as const;
    const refused = expect(flushSessionCheckpoint(eviction)).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(1_000);
    await refused;
    expect(getTerminalSessionAttributions).toHaveBeenCalledTimes(1);

    answer();
    await vi.advanceTimersByTimeAsync(0);
    const retried = flushSessionCheckpoint(eviction).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(1_000);
    await retried;
    expect(vi.mocked(getTerminalSessionAttributions).mock.calls.length).toBeGreaterThan(1);
  });

  it("앞선 귀속 조회가 아직 응답하지 않았으면 다음 저장은 조회를 겹쳐 보내지 않고 바로 저하 저장한다", async () => {
    await flushSessionCheckpoint();
    vi.mocked(getTerminalSessionAttributions).mockClear();
    vi.mocked(getTerminalSessionAttributions).mockImplementationOnce(() => never());
    markSessionCheckpointMutation();
    const first = flushSessionCheckpoint({ reason: "completion" });
    await vi.advanceTimersByTimeAsync(CHECKPOINT_STAGE_TIMEOUT_MS);
    await first;
    expect(getTerminalSessionAttributions).toHaveBeenCalledTimes(1);

    // 느린 백엔드에 같은 조회가 쌓이지 않는다. 기한을 다시 기다리지도 않는다.
    markSessionCheckpointMutation();
    const second = await flushSessionCheckpoint({ reason: "completion" });
    expect(getTerminalSessionAttributions).toHaveBeenCalledTimes(1);
    expect(second.checkpointCommitId).toBeGreaterThan(0);
  });

  it("설정 저장이 응답하지 않으면 단계 이름으로 실패한다", async () => {
    await flushSessionCheckpoint();
    useSettingsStore.setState({ language: "en" });
    vi.mocked(saveUserSettings).mockImplementationOnce(() => never());
    const stuck = flushSessionCheckpoint({ reason: "mutation" });
    const failure = expect(stuck).rejects.toThrow(
      'session checkpoint stage "settings" did not respond within 10s',
    );
    await vi.advanceTimersByTimeAsync(CHECKPOINT_STAGE_TIMEOUT_MS);
    await failure;
  });

  it("인계의 작업 폴더 조회가 응답하지 않으면 원인을 밝혀 설치를 중단한다", async () => {
    await flushSessionCheckpoint();
    vi.mocked(getTerminalCwds).mockImplementationOnce(() => never());
    const stuck = flushSessionCheckpoint(daemonUpdate);
    const failure = expect(stuck).rejects.toThrow(
      'CWD lookup failed during terminal handoff: session checkpoint stage "cwd" did not respond within 10s',
    );
    await vi.advanceTimersByTimeAsync(CHECKPOINT_STAGE_TIMEOUT_MS);
    await failure;
  });

  it("실패한 실행에 합류했던 파괴적 요청의 옵션은 다음 인계에 남지 않는다", async () => {
    await flushSessionCheckpoint();
    let failSave!: (error: Error) => void;
    vi.mocked(saveLocalSession).mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          failSave = reject;
        }),
    );
    markSessionCheckpointMutation();
    const first = flushSessionCheckpoint({ reason: "watchdog" });
    await vi.waitFor(() => expect(saveLocalSession).toHaveBeenCalledTimes(2));
    const joined = flushSessionCheckpoint({
      reason: "eviction",
      requireConclusive: true,
      terminalIds: ["terminal-hidden"],
    });
    failSave(new Error("disk full"));
    await expect(first).rejects.toThrow("disk full");
    await expect(joined).rejects.toThrow("disk full");

    vi.mocked(getTerminalSessionAttributions).mockClear();
    await flushSessionCheckpoint(daemonUpdate);
    expect(getTerminalSessionAttributions).not.toHaveBeenCalled();
  });

  it("실행이 끝나는 순간에 들어온 요청도 자기 옵션으로 한 번은 저장된다", async () => {
    // 마지막 응답과 같은 틱의 어느 마이크로태스크에서 요청하든 결과가 같아야 한다.
    for (let hops = 0; hops <= 40; hops += 1) {
      _resetClosingDown();
      const observed = vi.fn();
      let late: Promise<unknown> | undefined;
      vi.mocked(saveLocalSession).mockImplementationOnce((settings, coverage) => {
        const commit = Promise.resolve(makeLocalCommit(settings, coverage));
        let chain: Promise<unknown> = commit;
        for (let hop = 0; hop < hops; hop += 1) chain = chain.then(() => undefined);
        void chain.then(() => {
          late = flushSessionCheckpoint({ updateActivity: observed });
        });
        return commit;
      });
      markSessionCheckpointMutation();
      await flushSessionCheckpoint();
      await vi.advanceTimersByTimeAsync(0);
      await late;
      expect(observed, `hops=${hops}`).toHaveBeenCalledWith("observe");
    }
  });

  it("진행 중인 실행이 몇 번째 저장인지 알려 주고 끝나면 0으로 돌아간다", async () => {
    expect(getCheckpointRunPasses()).toBe(0);
    const seen: number[] = [];
    vi.mocked(saveLocalSession)
      .mockImplementationOnce(async (settings, coverage) => {
        seen.push(getCheckpointRunPasses());
        // 저장 중 들어온 변경은 같은 실행의 다음 저장으로 이어진다.
        markSessionCheckpointMutation();
        return makeLocalCommit(settings, coverage);
      })
      .mockImplementationOnce(async (settings, coverage) => {
        seen.push(getCheckpointRunPasses());
        return makeLocalCommit(settings, coverage);
      });
    await flushSessionCheckpoint();
    expect(seen).toEqual([1, 2]);
    expect(getCheckpointRunPasses()).toBe(0);
  });

  it("기록 저장 한 건이 응답하지 않아도 나머지 기록과 정리는 끝난다", async () => {
    vi.mocked(getTerminalSerializeMap).mockReturnValue(
      new Map([
        ["pane-stuck", () => "stuck"],
        ["pane-ok", () => "ok"],
      ]),
    );
    vi.mocked(saveTerminalOutputCache).mockImplementation((id) =>
      id === "pane-stuck" ? never() : Promise.resolve(),
    );
    const caching = cacheTerminalOutputs();
    await vi.advanceTimersByTimeAsync(CHECKPOINT_STAGE_TIMEOUT_MS);
    await expect(caching).resolves.toBeUndefined();
    expect(saveTerminalOutputCache).toHaveBeenCalledTimes(2);
    expect(cleanTerminalOutputCache).toHaveBeenCalledOnce();
    vi.mocked(saveTerminalOutputCache).mockResolvedValue(undefined);
  });
});
