import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import {
  CHECKPOINT_STAGE_TIMEOUT_MS,
  CHECKPOINT_UNANSWERED_HOLD_MS,
  CheckpointStageTimeoutError,
  _resetCheckpointWaits,
  callStage,
  describeCheckpointWaits,
  withStageDeadline,
} from "./checkpoint-deadline";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

describe("withStageDeadline", () => {
  beforeEach(() => {
    _resetCheckpointWaits();
    vi.useFakeTimers();
    vi.mocked(invoke).mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("응답한 대기는 값과 실패를 그대로 전달하고 기록을 남기지 않는다", async () => {
    await expect(withStageDeadline("cwd", Promise.resolve(7))).resolves.toBe(7);
    await expect(withStageDeadline("cwd", Promise.reject(new Error("no")))).rejects.toThrow("no");
    expect(describeCheckpointWaits()).toBe("");
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("기한을 넘긴 단계와 그 뒤의 늦은 응답을 걸린 시간과 함께 진단에 남긴다", async () => {
    let answer!: (value: string) => void;
    const slow = new Promise<string>((resolve) => {
      answer = resolve;
    });
    const waiting = expect(withStageDeadline("attribution", slow)).rejects.toThrow("attribution");
    await vi.advanceTimersByTimeAsync(CHECKPOINT_STAGE_TIMEOUT_MS);
    await waiting;
    expect(vi.mocked(invoke).mock.calls).toEqual([
      [
        "record_checkpoint_stage",
        { event: { stage: "attribution", outcome: "unanswered", elapsedMs: 10_000 } },
      ],
    ]);

    await vi.advanceTimersByTimeAsync(45_000);
    answer("late");
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.mocked(invoke).mock.lastCall).toEqual([
      "record_checkpoint_stage",
      { event: { stage: "attribution", outcome: "lateOk", elapsedMs: 55_000 } },
    ]);

    const failing = Promise.reject(new Error("late failure"));
    failing.catch(() => {});
    let fail!: () => void;
    const gate = new Promise<void>((resolve) => {
      fail = resolve;
    });
    const second = expect(
      withStageDeadline(
        "session",
        gate.then(() => failing),
      ),
    ).rejects.toThrow("session");
    await vi.advanceTimersByTimeAsync(CHECKPOINT_STAGE_TIMEOUT_MS);
    await second;
    fail();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.mocked(invoke).mock.lastCall).toEqual([
      "record_checkpoint_stage",
      { event: { stage: "session", outcome: "lateError", elapsedMs: 10_000 } },
    ]);
  });

  it("진단 기록이 실패하거나 응답하지 않아도 대기 결과는 바뀌지 않는다", async () => {
    vi.mocked(invoke).mockImplementation(() => {
      throw new Error("ipc unavailable");
    });
    const waiting = expect(withStageDeadline("cwd", new Promise(() => {}))).rejects.toBeInstanceOf(
      CheckpointStageTimeoutError,
    );
    await vi.advanceTimersByTimeAsync(CHECKPOINT_STAGE_TIMEOUT_MS);
    await waiting;
  });

  it("응답 없는 대기는 단계 이름과 함께 끝나고 응답할 때까지 미응답으로 남는다", async () => {
    let answer!: (value: string) => void;
    const hung = new Promise<string>((resolve) => {
      answer = resolve;
    });
    const waiting = withStageDeadline("attribution", hung);
    const outcome = expect(waiting).rejects.toMatchObject({
      name: "CheckpointStageTimeoutError",
      stage: "attribution",
      message: 'session checkpoint stage "attribution" did not respond within 10s',
    });
    await vi.advanceTimersByTimeAsync(CHECKPOINT_STAGE_TIMEOUT_MS - 1);
    expect(describeCheckpointWaits()).toBe("attribution 9s");
    await vi.advanceTimersByTimeAsync(1);
    await outcome;
    await expect(waiting).rejects.toBeInstanceOf(CheckpointStageTimeoutError);

    // 포기한 뒤에도 실제 호출은 살아 있다. 진단은 그 사실을 계속 보여준다.
    await vi.advanceTimersByTimeAsync(25_000);
    expect(describeCheckpointWaits()).toBe("attribution 35s");
    answer("late");
    await vi.advanceTimersByTimeAsync(0);
    expect(describeCheckpointWaits()).toBe("");
  });

  it("가장 오래 기다린 단계부터 나열한다", async () => {
    void withStageDeadline("session", new Promise(() => {}), 60_000).catch(() => {});
    await vi.advanceTimersByTimeAsync(3_000);
    void withStageDeadline("outputs", new Promise(() => {}), 60_000).catch(() => {});
    await vi.advanceTimersByTimeAsync(2_000);
    expect(describeCheckpointWaits()).toBe("session 5s, outputs 2s");
  });
});

describe("callStage", () => {
  const never = <T>() => new Promise<T>(() => {});

  beforeEach(() => {
    _resetCheckpointWaits();
    vi.useFakeTimers();
    vi.mocked(invoke).mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function abandon(start: () => Promise<unknown>, target?: string) {
    const waiting = expect(callStage("attribution", start, target)).rejects.toBeInstanceOf(
      CheckpointStageTimeoutError,
    );
    await vi.advanceTimersByTimeAsync(CHECKPOINT_STAGE_TIMEOUT_MS);
    await waiting;
  }

  it("응답한 호출은 값과 실패를 그대로 전달하고 시작 중 예외도 거절로 바꾼다", async () => {
    await expect(callStage("cwd", () => Promise.resolve(3))).resolves.toBe(3);
    await expect(callStage("cwd", () => 4)).resolves.toBe(4);
    await expect(callStage("cwd", () => Promise.reject(new Error("no")))).rejects.toThrow("no");
    await expect(
      callStage("cwd", () => {
        throw new Error("sync");
      }),
    ).rejects.toThrow("sync");
    // 실패는 응답이다. 다음 호출을 막지 않는다.
    await expect(callStage("cwd", () => Promise.resolve(5))).resolves.toBe(5);
  });

  it("기한을 넘긴 호출이 응답하기 전에는 같은 호출을 다시 보내지 않는다", async () => {
    let answer!: () => void;
    const slow = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          answer = resolve;
        }),
    );
    await abandon(slow);

    await vi.advanceTimersByTimeAsync(2_500);
    const again = vi.fn(() => Promise.resolve("fresh"));
    await expect(callStage("attribution", again)).rejects.toMatchObject({
      name: "CheckpointStageTimeoutError",
      stage: "attribution",
      message: 'session checkpoint stage "attribution" is still unanswered after 12s',
    });
    expect(again).not.toHaveBeenCalled();
    // 다른 단계는 막지 않는다.
    await expect(callStage("cwd", () => Promise.resolve("cwd"))).resolves.toBe("cwd");

    answer();
    await vi.advanceTimersByTimeAsync(0);
    await expect(callStage("attribution", again)).resolves.toBe("fresh");
    expect(again).toHaveBeenCalledTimes(1);
  });

  it("대상이 다르면 서로 막지 않고 오류는 대상을 밝힌다", async () => {
    const waiting = expect(callStage("outputs", () => never(), "pane-a")).rejects.toThrow(
      'session checkpoint stage "outputs" (pane-a) did not respond within 10s',
    );
    await vi.advanceTimersByTimeAsync(CHECKPOINT_STAGE_TIMEOUT_MS);
    await waiting;
    await expect(callStage("outputs", () => Promise.resolve("b"), "pane-b")).resolves.toBe("b");
    await expect(callStage("outputs", () => Promise.resolve("a"), "pane-a")).rejects.toThrow(
      'session checkpoint stage "outputs" (pane-a) is still unanswered after 10s',
    );
  });

  it("끝내 응답이 없으면 보류 뒤 한 번 다시 보내고 또 응답이 없으면 보류를 늘린다", async () => {
    const start = vi.fn(() => never<void>());
    await abandon(start);
    // 재시작 전까지 영영 막히지 않는다. 응답을 잃어버린 호출일 수 있다.
    await vi.advanceTimersByTimeAsync(CHECKPOINT_UNANSWERED_HOLD_MS - CHECKPOINT_STAGE_TIMEOUT_MS);
    await abandon(start);
    expect(start).toHaveBeenCalledTimes(2);

    // 응답 없는 백엔드에 호출을 쌓지 않도록 다음 시도는 더 늦춘다.
    await vi.advanceTimersByTimeAsync(CHECKPOINT_UNANSWERED_HOLD_MS - CHECKPOINT_STAGE_TIMEOUT_MS);
    await expect(callStage("attribution", start)).rejects.toThrow("is still unanswered after 60s");
    expect(start).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(CHECKPOINT_UNANSWERED_HOLD_MS);
    await abandon(start);
    expect(start).toHaveBeenCalledTimes(3);
  });

  it("결과가 더는 쓰이지 않으면 기한 전에 대기를 끝내고 응답 전에는 다시 보내지 않는다", async () => {
    let answer!: () => void;
    const slow = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          answer = resolve;
        }),
    );
    const stop = new AbortController();
    const waiting = expect(
      callStage("attribution", slow, undefined, stop.signal),
    ).rejects.toMatchObject({
      name: "CheckpointStageTimeoutError",
      message: 'session checkpoint stage "attribution" was dropped after 3s',
    });
    await vi.advanceTimersByTimeAsync(3_000);
    stop.abort();
    await waiting;

    const again = vi.fn(() => Promise.resolve("fresh"));
    await expect(callStage("attribution", again)).rejects.toThrow("is still unanswered after 3s");
    expect(again).not.toHaveBeenCalled();

    // 기한 안에 응답했으면 느린 호출이 아니다. 진단에 남기지 않는다.
    answer();
    await vi.advanceTimersByTimeAsync(CHECKPOINT_STAGE_TIMEOUT_MS);
    expect(invoke).not.toHaveBeenCalled();
    await expect(callStage("attribution", again)).resolves.toBe("fresh");
  });

  it("대기를 일찍 끝낸 호출도 기한을 넘기면 실제 걸린 시간으로 기록한다", async () => {
    let answer!: () => void;
    const stop = new AbortController();
    const waiting = expect(
      callStage(
        "attribution",
        () =>
          new Promise<void>((resolve) => {
            answer = resolve;
          }),
        undefined,
        stop.signal,
      ),
    ).rejects.toThrow("was dropped after 0s");
    stop.abort();
    await waiting;
    expect(describeCheckpointWaits()).toBe("attribution 0s");

    await vi.advanceTimersByTimeAsync(CHECKPOINT_STAGE_TIMEOUT_MS + 5_000);
    answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.mocked(invoke).mock.calls.map(([, args]) => args)).toEqual([
      { event: { stage: "attribution", outcome: "unanswered", elapsedMs: 10_000 } },
      { event: { stage: "attribution", outcome: "lateOk", elapsedMs: 15_000 } },
    ]);
    expect(describeCheckpointWaits()).toBe("");
  });

  it("이미 끝난 신호면 호출을 보내지 않고 다음 호출도 막지 않는다", async () => {
    const stop = new AbortController();
    stop.abort();
    const start = vi.fn(() => Promise.resolve(1));
    await expect(callStage("attribution", start, undefined, stop.signal)).rejects.toThrow(
      "was dropped after 0s",
    );
    expect(start).not.toHaveBeenCalled();
    await expect(callStage("attribution", start)).resolves.toBe(1);
  });

  it("먼저 포기한 호출의 늦은 응답은 나중에 포기한 호출의 보류를 풀지 않는다", async () => {
    let answerFirst!: () => void;
    const first = () =>
      new Promise<void>((resolve) => {
        answerFirst = resolve;
      });
    await abandon(first);
    await vi.advanceTimersByTimeAsync(CHECKPOINT_UNANSWERED_HOLD_MS - CHECKPOINT_STAGE_TIMEOUT_MS);
    await abandon(() => never());
    answerFirst();
    await vi.advanceTimersByTimeAsync(0);
    const start = vi.fn(() => Promise.resolve());
    await expect(callStage("attribution", start)).rejects.toThrow("is still unanswered");
    expect(start).not.toHaveBeenCalled();
  });
});
