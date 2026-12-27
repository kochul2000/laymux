import { afterEach, describe, expect, it, vi } from "vitest";
import type { TerminalInstance } from "@/stores/terminal-store";
import { describeClearEvidence, recordPaneClearOutcome } from "./pane-clear-record";

const NOW = 1_000_000;

function instance(overrides: Partial<TerminalInstance> = {}): TerminalInstance {
  return {
    id: "terminal-pane-a",
    profile: "PowerShell",
    syncGroup: "ws",
    workspaceId: "ws",
    label: "a",
    ...overrides,
  } as TerminalInstance;
}

function task(overrides: Partial<NonNullable<TerminalInstance["task"]>> = {}) {
  return {
    source: "1:1:Claude",
    taskId: "t",
    sequence: 1,
    state: "running",
    observation: "confirmed",
    observedAt: NOW - 12_000,
    notificationId: 0,
    ...overrides,
  } as NonNullable<TerminalInstance["task"]>;
}

describe("describeClearEvidence", () => {
  it("says there is no instance when the terminal is not registered", () => {
    expect(describeClearEvidence(undefined, NOW)).toBe("no terminal instance");
  });

  it("lists what the clear decision reads for a busy agent", () => {
    const evidence = describeClearEvidence(
      instance({
        sessionReady: true,
        activity: { type: "interactiveApp", name: "Claude" },
        task: task(),
        outputActive: true,
      }),
      NOW,
    );

    expect(evidence).toBe(
      "ready true, activity interactiveApp/Claude, task running, observation confirmed, " +
        "output active, observed 12s ago",
    );
  });

  it("reports an observation that outlived its validity as stale", () => {
    const evidence = describeClearEvidence(
      instance({
        sessionReady: true,
        activity: { type: "interactiveApp", name: "Codex" },
        task: task({ state: "idle", expiresAfter: 5_000 }),
      }),
      NOW,
    );

    expect(evidence).toContain("task idle, observation stale");
  });

  it("shows whether a shell's liveness was confirmed, which its clear exception needs", () => {
    const shell = { sessionReady: true, activity: { type: "shell" } } as const;

    expect(describeClearEvidence(instance(shell), NOW)).toBe(
      "ready true, activity shell, task none, observation unknown, output quiet, " +
        "liveness unconfirmed",
    );
    expect(describeClearEvidence(instance({ ...shell, livenessConfirmed: true }), NOW)).toContain(
      "liveness confirmed",
    );
  });

  it("marks a terminal whose readiness and activity were never reported", () => {
    expect(describeClearEvidence(instance(), NOW)).toBe(
      "ready unset, activity none, task none, observation unknown, output quiet",
    );
  });

  it("gives the age of the last agent hook check", () => {
    const evidence = describeClearEvidence(
      instance({
        sessionReady: true,
        activity: { type: "interactiveApp", name: "Claude" },
        agentHook: { verifiedAt: NOW - 7_400 } as TerminalInstance["agentHook"],
      }),
      NOW,
    );

    expect(evidence).toContain("hook verified 7s ago");
  });

  it("cuts an app name that is too long for one line", () => {
    const evidence = describeClearEvidence(
      instance({ activity: { type: "interactiveApp", name: "x".repeat(200) } }),
      NOW,
    );

    expect(evidence).toContain(`activity interactiveApp/${"x".repeat(32)}…,`);
  });
});

describe("recordPaneClearOutcome", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const busy = instance({ sessionReady: true, activity: { type: "running" } });
  const base = {
    paneId: "pane-a",
    skipped: [],
    failed: [],
    judged: busy,
    judgedAt: NOW,
    current: busy,
    busyPolicy: "skip",
    remote: false,
  };

  it("stays quiet when the clear did everything it was asked", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    recordPaneClearOutcome(base, NOW);

    expect(warn).not.toHaveBeenCalled();
  });

  it("records a skipped clear with the reason first and the evidence after it", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    recordPaneClearOutcome({ ...base, skipped: [{ reason: "busy" }], remote: true }, NOW);

    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "[pane clear] skipped: busy",
      "pane-a (remote, policy skip): ready true, activity running, task none, " +
        "observation unknown, output quiet",
    );
  });

  it("records a failed clear with the state it was judged on and the state it ended in", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const idle = instance({
      sessionReady: true,
      activity: { type: "interactiveApp", name: "Claude" },
      task: task({ state: "idle" }),
    });
    const running = { ...idle, task: task({ state: "running", observedAt: NOW - 1_000 }) };

    recordPaneClearOutcome(
      {
        ...base,
        failed: [{ error: "Agent clear did not observe an idle task before the deadline" }],
        judged: idle,
        current: running,
        busyPolicy: "interrupt",
      },
      NOW,
    );

    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "[pane clear] failed",
      "pane-a (local, policy interrupt): Agent clear did not observe an idle task before the " +
        "deadline; judged: ready true, activity interactiveApp/Claude, task idle, " +
        "observation confirmed, output quiet, observed 12s ago; now: ready true, " +
        "activity interactiveApp/Claude, task running, observation confirmed, output quiet, " +
        "observed 1s ago",
    );
  });

  it("describes the judged state as it stood when it was judged", () => {
    // 6초 동안만 유효한 관측을 3초 지난 때 읽고 판정했다. 실패는 그 4초 뒤에 남는다.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const judged = instance({
      sessionReady: true,
      activity: { type: "interactiveApp", name: "Claude" },
      task: task({ observedAt: NOW - 7_000, expiresAfter: 6_000 }),
    });

    recordPaneClearOutcome(
      {
        ...base,
        failed: [{ error: "deadline" }],
        judged,
        judgedAt: NOW - 4_000,
        current: judged,
        busyPolicy: "interrupt",
      },
      NOW,
    );

    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "[pane clear] failed",
      "pane-a (local, policy interrupt): deadline; judged: ready true, " +
        "activity interactiveApp/Claude, task running, observation confirmed, output quiet, " +
        "observed 3s ago; now: ready true, activity interactiveApp/Claude, task running, " +
        "observation stale, output quiet, observed 7s ago",
    );
  });

  it("puts a failure ahead of a skip and cuts a long error", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    recordPaneClearOutcome(
      { ...base, skipped: [{ reason: "busy" }], failed: [{ error: "e".repeat(1_000) }] },
      NOW,
    );

    expect(warn).toHaveBeenCalledOnce();
    const [head, detail] = warn.mock.calls[0] as [string, string];
    expect(head).toBe("[pane clear] failed");
    expect(detail).toContain(`: ${"e".repeat(300)}…; judged: `);
  });
});
