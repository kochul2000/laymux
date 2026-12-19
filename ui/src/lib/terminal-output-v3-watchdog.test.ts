import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalOutputV3Watchdog } from "./terminal-output-v3-watchdog";
import { TerminalOutputPullWatchdogCadence } from "./terminal-output-pull-watchdog";
import { probeTerminalOutputEnvelopes } from "./tauri-api";

vi.mock("./tauri-api", () => ({ probeTerminalOutputEnvelopes: vi.fn() }));
const invoke = vi.mocked(probeTerminalOutputEnvelopes);
const request = (id: number) => ({
  terminalId: String(id),
  generation: 9,
  token: "lease",
  envelopeId: 2,
  grantId: null,
  seqStart: 22,
});

describe("데스크톱 v3 묶음 확인", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    invoke.mockReset().mockImplementation(async (requests) => requests.map(() => "idle"));
  });
  afterEach(() => vi.useRealTimers());

  it.each([
    [3_120, 4_000, 4_010],
    [2_620, 3_000, 3_620],
  ])("지연된 %i ms 틱 뒤 정규 틱과 유예 만료를 구분한다", async (delayed, regular, deadline) => {
    const watchdog = new TerminalOutputV3Watchdog();
    const first = new TerminalOutputPullWatchdogCadence(0);
    const second = new TerminalOutputPullWatchdogCadence(0);
    const polls: number[][] = [[], []];
    const timerNow = performance.now.bind(performance);
    let lag = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => timerNow() + lag);
    try {
      const stops = [first, second].map((cadence, id) =>
        watchdog.subscribe((probe) => {
          polls[id].push(performance.now());
          void probe(request(id));
        }, cadence),
      );
      // 첫 콜백은 10ms 늦고 두 번째는 메인 스레드가 막혔다가 복귀한다.
      lag = 10;
      await vi.advanceTimersByTimeAsync(1_000);
      second.requireNextPoll();
      lag = delayed - 1_990;
      await vi.advanceTimersByTimeAsync(990);
      await vi.advanceTimersByTimeAsync(regular - delayed);
      await vi.advanceTimersByTimeAsync(deadline - regular - 1);
      expect(polls).toEqual([[1_010], [1_010, delayed, regular]]);
      await vi.advanceTimersByTimeAsync(1);
      expect(polls).toEqual([
        [1_010, deadline],
        [1_010, delayed, regular],
      ]);
      expect(invoke).toHaveBeenLastCalledWith([request(0)]);
      await vi.advanceTimersByTimeAsync(regular + 1_000 - deadline);
      expect(invoke).toHaveBeenLastCalledWith([request(0), request(1)]);
      stops.forEach((stop) => stop());
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      clock.mockRestore();
    }
  });

  it.each([1, 8, 40])("터미널 %i개를 60초 동안 1초마다 최대 16개씩 분산한다", async (count) => {
    const watchdog = new TerminalOutputV3Watchdog();
    const ticks = Array.from({ length: count }, () => [] as number[]);
    const stops = ticks.map((times, id) =>
      watchdog.subscribe((probe) => {
        times.push(performance.now());
        void probe(request(id));
      }),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(invoke).toHaveBeenCalledTimes(60 * Math.ceil(count / 16));
    expect(invoke.mock.calls.every(([batch]) => batch.length <= 16)).toBe(true);
    expect(new Set(ticks.map(([first]) => first)).size).toBe(Math.ceil(count / 16));
    for (const times of ticks) {
      expect(times).toHaveLength(60);
      expect(times.slice(1).every((time, index) => time - times[index] === 1_000)).toBe(true);
    }
    stops.forEach((stop) => stop());
    expect(vi.getTimerCount()).toBe(0);
  });

  it("중간 구독자의 동기 오류가 앞뒤 터미널의 확인을 막지 않는다", async () => {
    const watchdog = new TerminalOutputV3Watchdog();
    const result = vi.fn();
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      watchdog.subscribe((probe) => void probe(request(1)).then(result));
      watchdog.subscribe(() => {
        throw new Error("구독 실패");
      });
      watchdog.subscribe((probe) => void probe(request(3)).then(result));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(invoke).toHaveBeenCalledWith([request(1), request(3)]);
      expect(result.mock.calls).toEqual([[true], [true]]);
      expect(errors).toHaveBeenCalledOnce();
    } finally {
      errors.mockRestore();
    }
  });

  it("중간 묶음이 사라진 뒤 새 묶음도 남은 묶음과 다른 시점에 확인한다", async () => {
    const watchdog = new TerminalOutputV3Watchdog();
    const phases = new Set<number>();
    const register = () =>
      watchdog.subscribe(() => {
        phases.add(performance.now());
      });
    const stops = Array.from({ length: 48 }, register);
    stops.slice(16, 32).forEach((stop) => stop());
    register();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(phases.size).toBe(3);
  });

  it("항목 오류는 격리하고 응답 유실과 묶음 오류는 개별 확인으로 넘긴다", async () => {
    const watchdog = new TerminalOutputV3Watchdog();
    const results: boolean[][] = [[], []];
    invoke
      .mockResolvedValueOnce(["idle", "invalid"] as never)
      .mockResolvedValueOnce(["idle"])
      .mockRejectedValueOnce(new Error("ipc"));
    results.forEach((values, id) =>
      watchdog.subscribe((probe) => void probe(request(id)).then((idle) => values.push(idle))),
    );
    await vi.advanceTimersByTimeAsync(4_000);
    expect(results).toEqual([
      [true, false, false, true],
      [false, false, false, true],
    ]);
  });

  it("미정산 묶음을 4개까지만 허용하고 정산하면 다시 묶는다", async () => {
    const watchdog = new TerminalOutputV3Watchdog();
    let release!: () => void;
    invoke.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve(["idle"]);
        }),
    );
    const result = vi.fn();
    watchdog.subscribe((probe) => void probe(request(1)).then(result));
    await vi.advanceTimersByTimeAsync(1_099);
    expect(result).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toHaveBeenCalledWith(false);
    await vi.advanceTimersByTimeAsync(4_900);
    expect(invoke).toHaveBeenCalledTimes(4);
    expect(result.mock.calls).toEqual(Array(6).fill([false]));
    release();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(invoke).toHaveBeenCalledTimes(5);
    expect(result).toHaveBeenCalledTimes(6);
  });
});
