import { describe, expect, it, vi } from "vitest";
import { createCloseProgress } from "./close-progress";

describe("명시적 종료 진단", () => {
  it("병렬 대상에서 아직 기다리는 pane을 표시하고 로그에는 순번만 남긴다", async () => {
    const display = vi.fn();
    const write = vi.fn(async () => {});
    const close = createCloseProgress(display, write);
    const progress = { stage: "checkpoint" as const, completed: 0, total: 2 };
    const slow = {
      action: "clear" as const,
      terminalId: "private-terminal",
      round: 2,
      marker: "double" as const,
    };
    close.report({ ...progress, detail: slow });
    const other = { action: "response" as const, terminalId: "private-other" };
    close.report({ ...progress, detail: other });
    close.report({ ...progress, completed: 1, detail: { ...other, outcome: "ok" } });
    expect(display).toHaveBeenLastCalledWith(
      expect.objectContaining({ detail: slow, completed: 1 }),
    );
    close.report({ ...progress, completed: 2, detail: { ...slow, outcome: "timeout" } });
    close.report({ stage: "caching", completed: 0, total: null, warning: "private-warning" });
    await close.finish("failed");
    expect(JSON.stringify(write.mock.calls)).not.toContain("private");
    expect(write).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "clear",
        target: 1,
        round: 2,
        marker: "double",
        outcome: "timeout",
      }),
    );
    expect(write).toHaveBeenCalledWith(
      expect.objectContaining({ action: "response", target: 2, outcome: "ok" }),
    );
    expect(display.mock.lastCall?.[0].detail.action).toBe("clear");
  });

  it("진단 쓰기가 실패하거나 멈춰도 UI와 종료가 진행된다", async () => {
    vi.useFakeTimers();
    try {
      const write = vi
        .fn()
        .mockRejectedValueOnce(new Error("disk"))
        .mockReturnValue(new Promise(() => {}));
      const display = vi.fn();
      const close = createCloseProgress(display, write);
      close.report({ stage: "closing", completed: 0, total: 1 });
      const done = close.finish("ok");
      await vi.advanceTimersByTimeAsync(250);
      await done;
      expect(display).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
