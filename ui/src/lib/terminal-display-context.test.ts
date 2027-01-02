import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { useTerminalStore } from "@/stores/terminal-store";
import { useTerminalDisplayStore } from "@/stores/terminal-display-store";
import { selectTerminalLastInputEntry } from "./terminal-last-input";
import {
  projectTerminalDisplay,
  startTerminalDisplayContextSync,
  flushTerminalDisplayContexts,
} from "./terminal-display-context";
import { CHECKPOINT_STAGE_TIMEOUT_MS } from "./checkpoint-deadline";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(true) }));
const history = {
  version: 1 as const,
  profile: "PowerShell",
  lastUserInput: "private question",
  lastUserInputAt: 100,
  lastExitCode: 0,
  activityMessage: "finished",
  activity: { type: "shell" as const },
  task: {
    source: "old",
    taskId: "1",
    sequence: 2,
    state: "ended" as const,
    result: "success" as const,
    observation: "confirmed" as const,
    observedAt: 100,
    notificationId: 3,
  },
};
function register() {
  const store = useTerminalStore.getState();
  store.registerInstance({ id: "t", profile: "PowerShell", workspaceId: "ws", syncGroup: "ws" });
  store.updateInstanceInfo("t", { generation: 7, sessionReady: true });
  return store;
}
describe("daemon display context", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useTerminalStore.setState(useTerminalStore.getInitialState());
    useTerminalDisplayStore.setState({ contexts: {} });
    vi.mocked(invoke).mockImplementation(async (command) =>
      command === "get_terminal_display_context" ? history : true,
    );
  });
  it("keeps historical status in the display model without changing live task authority", () => {
    register();
    const instance = useTerminalStore.getState().instances[0];
    const projected = projectTerminalDisplay(instance, history);
    expect(projected.lastUserInput).toBe("private question");
    expect(projected.activityMessage).toBe("finished");
    expect(projected.task).toMatchObject({ state: "ended", observation: "stale" });
    expect(useTerminalStore.getState().instances[0].task).toBeUndefined();
  });
  it("does not overwrite newer input or use another profile's history", () => {
    register();
    const instance = {
      ...useTerminalStore.getState().instances[0],
      lastUserInput: "new question",
      lastUserInputAt: 200,
    };
    expect(projectTerminalDisplay(instance, history).lastUserInput).toBe("new question");
    expect(
      projectTerminalDisplay({ ...instance, profile: "WSL" }, history).activityMessage,
    ).toBeUndefined();
  });

  it("keeps cleared disk history cleared when an older daemon context arrives", async () => {
    useTerminalDisplayStore.getState().setContext("t", { ...history, lastInputClearedAt: 200 });
    register();
    const stop = startTerminalDisplayContextSync();
    try {
      await flushTerminalDisplayContexts();
      const context = useTerminalDisplayStore.getState().contexts.t;
      expect(context.lastInputClearedAt).toBe(200);
      expect(useTerminalStore.getState().instances[0].lastInputClearedAt).toBe(200);
      expect(selectTerminalLastInputEntry(context)).toBeUndefined();
    } finally {
      stop();
    }
  });

  it("shows saved activity during unknown recovery and replaces saved tasks with live idle", () => {
    register();
    const instance = useTerminalStore.getState().instances[0];
    const recovering = projectTerminalDisplay(
      { ...instance, activity: { type: "unknown" } },
      history,
    );
    expect(recovering.activity).toEqual({ type: "shell" });
    expect(recovering.task).toMatchObject({ state: "ended", observation: "stale" });
    const refreshed = projectTerminalDisplay(
      { ...instance, task: { ...history.task, state: "idle" } },
      history,
    );
    expect(refreshed.task?.state).toBe("idle");
    expect(refreshed.lastUserInput).toBe(history.lastUserInput);
  });
  it("does not retimestamp a saved command when the initial prompt only reports a result", () => {
    register();
    const instance = useTerminalStore.getState().instances[0];
    const saved = { ...history, lastCommand: "codex --yolo", lastCommandAt: 50 };
    const displayed = projectTerminalDisplay(
      { ...instance, activity: { type: "shell" }, lastCommandAt: 300, lastExitCode: 0 },
      saved,
    );
    expect(selectTerminalLastInputEntry(displayed)).toEqual({
      text: history.lastUserInput,
      timestamp: 100,
    });
    expect(displayed.lastCommandAt).toBe(50);
    const newCommand = projectTerminalDisplay(
      { ...instance, lastCommand: "npm test", lastCommandAt: 400 },
      saved,
    );
    expect(selectTerminalLastInputEntry(newCommand)).toEqual({ text: "npm test", timestamp: 400 });
  });

  it("keeps disk history when a new daemon has no display context", async () => {
    useTerminalDisplayStore.getState().setContext("t", history);
    vi.mocked(invoke).mockImplementation(async (command) =>
      command === "get_terminal_display_context" ? null : false,
    );
    const store = register();
    const stop = startTerminalDisplayContextSync();
    try {
      await flushTerminalDisplayContexts();
      expect(useTerminalDisplayStore.getState().contexts.t.lastUserInput).toBe(
        history.lastUserInput,
      );
      expect(useTerminalStore.getState().instances[0].task).toBeUndefined();
      store.updateInstanceInfo("t", { lastUserInput: "new question", lastUserInputAt: 900 });
      await flushTerminalDisplayContexts();
      expect(useTerminalDisplayStore.getState().contexts.t.lastUserInput).toBe("new question");
    } finally {
      stop();
    }
  });
  it("retains saved display across hidden terminal unmounts", async () => {
    const store = register();
    const stop = startTerminalDisplayContextSync();
    try {
      await flushTerminalDisplayContexts();
      store.unregisterInstance("t");
      expect(useTerminalDisplayStore.getState().contexts.t.lastUserInput).toBe(
        history.lastUserInput,
      );
    } finally {
      stop();
    }
  });

  it("does not resurrect messages or results explicitly cleared by a live event", () => {
    register();
    const instance = {
      ...useTerminalStore.getState().instances[0],
      activityMessage: undefined,
      lastExitCode: undefined,
    };
    const projected = projectTerminalDisplay(instance, history);
    expect(projected.activityMessage).toBeUndefined();
    expect(projected.lastExitCode).toBeUndefined();
  });

  it("coalesces title bursts and flushes only the most recent context", async () => {
    const store = register();
    const stop = startTerminalDisplayContextSync();
    try {
      await flushTerminalDisplayContexts();
      const before = vi
        .mocked(invoke)
        .mock.calls.filter((c) => c[0] === "save_terminal_display_context").length;
      store.updateInstanceInfo("t", { title: "Working A" });
      store.updateInstanceInfo("t", { title: "Working B" });
      store.updateInstanceInfo("t", { title: "Working C" });
      expect(
        vi.mocked(invoke).mock.calls.filter((c) => c[0] === "save_terminal_display_context"),
      ).toHaveLength(before);
      await flushTerminalDisplayContexts();
      const saves = vi
        .mocked(invoke)
        .mock.calls.filter((c) => c[0] === "save_terminal_display_context");
      expect(saves).toHaveLength(before + 1);
      expect(saves.at(-1)?.[1]).toMatchObject({ context: { title: "Working C" } });
    } finally {
      stop();
    }
  });

  it("bounds retained input without truncating the live input", async () => {
    const store = register();
    const stop = startTerminalDisplayContextSync();
    try {
      await flushTerminalDisplayContexts();
      const input = "🔐".repeat(8192);
      store.updateInstanceInfo("t", { lastUserInput: input, lastUserInputAt: 500 });
      await flushTerminalDisplayContexts();
      const saved = vi
        .mocked(invoke)
        .mock.calls.filter((c) => c[0] === "save_terminal_display_context")
        .at(-1)?.[1] as { context: { lastUserInput: string } };
      expect(Array.from(saved.context.lastUserInput)).toHaveLength(2048);
      expect(new TextEncoder().encode(JSON.stringify(saved.context)).length).toBeLessThan(
        64 * 1024,
      );
      expect(useTerminalStore.getState().instances[0].lastUserInput).toBe(input);
    } finally {
      stop();
    }
  });

  it("does not let a delayed restore overwrite a newly submitted question", async () => {
    const store = register();
    let finish!: () => void;
    vi.mocked(invoke).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(history);
        }),
    );
    const stop = startTerminalDisplayContextSync();
    try {
      store.updateInstanceInfo("t", { lastUserInput: "new question", lastUserInputAt: 900 });
      finish();
      await flushTerminalDisplayContexts();
      expect(useTerminalStore.getState().instances[0].lastUserInput).toBe("new question");
      expect(useTerminalDisplayStore.getState().contexts.t.lastUserInput).toBe("new question");
    } finally {
      stop();
    }
  });
  it("does not replace newer disk input with an older daemon input during entry", async () => {
    useTerminalDisplayStore
      .getState()
      .setContext("t", { ...history, lastUserInput: "saved latest input", lastUserInputAt: 500 });
    register();
    const stop = startTerminalDisplayContextSync();
    try {
      await flushTerminalDisplayContexts();
      expect(useTerminalStore.getState().instances[0]).toMatchObject({
        lastUserInput: "saved latest input",
        lastUserInputAt: 500,
      });
    } finally {
      stop();
    }
  });
  it("prefers the newer disk history over a context the daemon kept while refusing", async () => {
    const daemon = { ...history, title: "old", lastCommand: "old", lastActivityAt: 100 };
    vi.mocked(invoke).mockImplementation(async (command) =>
      command === "get_terminal_display_context" ? daemon : true,
    );
    for (const [diskAt, expected] of [
      [200, "new"],
      [50, "old"],
    ] as const) {
      useTerminalStore.setState(useTerminalStore.getInitialState());
      useTerminalDisplayStore.getState().setContext("t", {
        ...daemon,
        title: "new",
        lastCommand: "new",
        lastActivityAt: diskAt,
      });
      register();
      const stop = startTerminalDisplayContextSync();
      try {
        await flushTerminalDisplayContexts();
        expect(useTerminalDisplayStore.getState().contexts.t).toMatchObject({
          lastCommand: expected,
          lastUserInput: "private question",
        });
      } finally {
        stop();
      }
    }
  });
  it("hydrates the adopted input, mirrors only display changes, and flushes pending transfers", async () => {
    const store = register();
    const stop = startTerminalDisplayContextSync();
    try {
      await flushTerminalDisplayContexts();
      expect(useTerminalStore.getState().instances[0].lastUserInput).toBe("private question");
      const calls = vi
        .mocked(invoke)
        .mock.calls.filter((c) => c[0] === "save_terminal_display_context").length;
      store.updateInstanceInfo("t", { outputActive: true });
      await flushTerminalDisplayContexts();
      expect(
        vi.mocked(invoke).mock.calls.filter((c) => c[0] === "save_terminal_display_context"),
      ).toHaveLength(calls);
      let finish!: () => void;
      vi.mocked(invoke).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(true);
          }),
      );
      store.updateInstanceInfo("t", { lastUserInput: "next question", lastUserInputAt: 300 });
      let flushed = false;
      const pending = flushTerminalDisplayContexts().then(() => {
        flushed = true;
      });
      await vi.waitFor(() => expect(finish).toBeDefined());
      expect(flushed).toBe(false);
      finish();
      await pending;
      expect(invoke).toHaveBeenLastCalledWith(
        "save_terminal_display_context",
        expect.objectContaining({
          id: "t",
          generation: 7,
          context: expect.objectContaining({ lastUserInput: "next question" }),
        }),
      );
    } finally {
      stop();
    }
  });

  it("응답 없는 전송은 flush를 붙잡지 못하고 응답한 뒤에는 최신 문맥을 보낸다", async () => {
    const store = register();
    const stop = startTerminalDisplayContextSync();
    try {
      await flushTerminalDisplayContexts();
      vi.useFakeTimers();
      let answer!: (supported: boolean) => void;
      vi.mocked(invoke).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      );
      store.updateInstanceInfo("t", { lastUserInput: "stuck", lastUserInputAt: 300 });
      const stuck = flushTerminalDisplayContexts();
      const failure = expect(stuck).rejects.toThrow(
        'session checkpoint stage "display" (t) did not respond within 10s',
      );
      await vi.advanceTimersByTimeAsync(CHECKPOINT_STAGE_TIMEOUT_MS);
      await failure;

      // 응답하기 전에는 같은 터미널에 다시 보내지 않는다. 늦게 도착한 옛 문맥이 새 문맥을 덮지 못한다.
      store.updateInstanceInfo("t", { lastUserInput: "after", lastUserInputAt: 400 });
      const sent = vi.mocked(invoke).mock.calls.length;
      await expect(flushTerminalDisplayContexts()).rejects.toThrow("is still unanswered");
      expect(invoke).toHaveBeenCalledTimes(sent);

      // 응답한 뒤의 flush는 최신 문맥을 전송한다.
      answer(true);
      await vi.advanceTimersByTimeAsync(0);
      await flushTerminalDisplayContexts();
      expect(invoke).toHaveBeenLastCalledWith(
        "save_terminal_display_context",
        expect.objectContaining({ context: expect.objectContaining({ lastUserInput: "after" }) }),
      );
    } finally {
      vi.useRealTimers();
      stop();
    }
  });
});
