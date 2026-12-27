import { describe, expect, it, vi } from "vitest";
import {
  TERMINAL_INPUT_ECHO_ARRIVED_MAX_MS,
  TERMINAL_INPUT_ECHO_FLUSH_WAIT_MS,
  TERMINAL_INPUT_ECHO_PENDING_MAX_MS,
  TERMINAL_INPUT_ECHO_SLOW_MS,
  TERMINAL_INPUT_ECHO_SLOW_PER_MINUTE,
  TERMINAL_INPUT_ECHO_SUMMARY_MS,
  type TerminalInputEchoReport,
  createTerminalInputEcho,
} from "./terminal-input-echo";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const TERMINAL = "terminal-pane-1";

function harness(landed: () => Promise<void> = () => Promise.resolve()) {
  let mono = 1_000;
  let wall = 50_000;
  let hidden = false;
  let hiddenAt = Number.NEGATIVE_INFINITY;
  const frames: Array<() => void> = [];
  const timers: Array<{ at: number; callback: () => void }> = [];
  const sent: TerminalInputEchoReport[] = [];
  const echo = createTerminalInputEcho(
    (report) => {
      sent.push(report);
      return landed();
    },
    {
      now: () => mono,
      wallNow: () => wall,
      frame: (callback) => {
        frames.push(callback);
      },
      hiddenSince: (at) => hidden || hiddenAt >= at,
      later: (callback, ms) => {
        const timer = { at: mono + ms, callback };
        timers.push(timer);
        return () => {
          const index = timers.indexOf(timer);
          if (index >= 0) timers.splice(index, 1);
        };
      },
    },
  );
  return {
    echo,
    sent,
    mono: () => mono,
    wall: () => wall,
    timers: () => timers.length,
    advance: (ms: number) => {
      mono += ms;
      wall += ms;
      for (const timer of timers.filter(({ at }) => at <= mono)) {
        timers.splice(timers.indexOf(timer), 1);
        timer.callback();
      }
    },
    paint: () => {
      for (const frame of frames.splice(0)) frame();
    },
    hide: () => {
      hidden = true;
      hiddenAt = mono;
    },
    show: () => {
      hidden = false;
    },
  };
}

type Harness = ReturnType<typeof harness>;

interface Stages {
  key?: number;
  host?: number;
  written?: number;
  output?: number;
  emitted?: number;
  notice?: number;
  pull?: number;
  queue?: number;
  parse?: number;
  render?: number;
}

/**
 * 한 입력이 화면에 그려지기까지를 주어진 길이대로 흘린다.
 *
 * 기본값은 이벤트부터 프레임까지 92 ms이고, 그 가운데 5 ms가 프로그램의 몫이다.
 */
function type(h: Harness, stages: Stages = {}, terminal = TERMINAL) {
  const s = {
    key: 10,
    host: 30,
    written: 1,
    output: 6,
    emitted: 11,
    notice: 9,
    pull: 5,
    queue: 7,
    parse: 8,
    render: 12,
    ...stages,
  };
  const eventAt = h.mono();
  h.advance(s.key);
  const probe = h.echo.begin(terminal, "a", eventAt);
  if (probe === undefined) throw new Error("the input was not sampled");
  const startedAtMs = h.wall() + s.host;
  h.advance(s.host + s.emitted + s.notice);
  h.echo.noticed(
    terminal,
    {
      probe,
      startedAtMs,
      writtenMs: s.written,
      outputMs: s.output,
      emittedMs: s.emitted,
    },
    100,
    200,
  );
  h.advance(s.pull);
  const original = vi.fn();
  const parsed = h.echo.enqueued(terminal, 100, 200, 2_048, original);
  h.advance(s.queue);
  const submittedAt = h.mono();
  h.advance(s.parse);
  h.echo.wrote(terminal, submittedAt);
  parsed?.();
  expect(original).toHaveBeenCalledTimes(1);
  h.advance(s.render);
  h.paint();
  return probe;
}

/** 프로그램의 몫을 뺀 지연이 기준을 넘는 입력. */
const SLOW = { host: 130 };

describe("terminal input echo", () => {
  it("splits a slow input into stages that add up to the whole delay", () => {
    const h = harness();

    type(h, SLOW);

    expect(h.sent).toEqual([
      {
        kind: "slow",
        terminalId: TERMINAL,
        totalMs: 192,
        keyMs: 10,
        hostMs: 130,
        writeMs: 1,
        ptyMs: 5,
        deliveryMs: 5,
        noticeMs: 9,
        pullMs: 5,
        queueMs: 7,
        parseMs: 8,
        renderMs: 12,
        queuedBytes: 2_048,
      },
    ]);
    const slow = h.sent[0];
    if (slow.kind !== "slow") throw new Error("expected a slow record");
    const { totalMs, keyMs = 0, renderMs = 0 } = slow;
    expect(
      keyMs +
        slow.hostMs +
        slow.writeMs +
        slow.ptyMs +
        slow.deliveryMs +
        slow.noticeMs +
        slow.pullMs +
        slow.queueMs +
        slow.parseMs +
        renderMs,
    ).toBe(totalMs);
  });

  it("sends nothing for an input that stays under the limit", () => {
    const h = harness();

    type(h);

    expect(h.sent).toEqual([]);
    expect(h.echo.summary()).toMatchObject({
      samples: 1,
      slow: 0,
      abandoned: 0,
      p95Ms: 92,
      ownMaxMs: 87,
    });
  });

  it("judges the delay without the time the program took to answer", () => {
    const h = harness();
    const atTheLimit = 30 + (TERMINAL_INPUT_ECHO_SLOW_MS - 87);

    type(h, { host: atTheLimit - 1 });
    expect(h.sent).toEqual([]);

    type(h, { host: atTheLimit });
    expect(h.sent).toHaveLength(1);
  });

  it("does not record an input whose program was slow to answer", () => {
    const h = harness();

    type(h, { output: 506, emitted: 511 });

    expect(h.sent).toEqual([]);
    expect(h.echo.summary()).toMatchObject({
      samples: 1,
      slow: 0,
      p95Ms: 592,
      ownMaxMs: 87,
      ptyP95Ms: 505,
    });
  });

  it("samples one input at a time per terminal", () => {
    const h = harness();
    const first = h.echo.begin(TERMINAL, "a", undefined);

    expect(first).toBeTypeOf("number");
    expect(h.echo.begin(TERMINAL, "b", undefined)).toBeUndefined();
    expect(h.echo.begin("terminal-pane-2", "b", undefined)).not.toBe(first);
  });

  it("gives every sample its own number", () => {
    const h = harness();

    const first = type(h);
    const second = type(h);

    expect(second).not.toBe(first);
  });

  it("gives up on an input whose output never came once it is old", () => {
    const h = harness();
    const stuck = h.echo.begin(TERMINAL, "a", undefined);
    h.advance(TERMINAL_INPUT_ECHO_PENDING_MAX_MS - 1);
    expect(h.echo.begin(TERMINAL, "b", undefined)).toBeUndefined();

    h.advance(1);
    const next = h.echo.begin(TERMINAL, "c", undefined);

    expect(next).toBeTypeOf("number");
    expect(next).not.toBe(stuck);
    expect(h.echo.summary()).toMatchObject({ samples: 0, abandoned: 1 });
  });

  it("keeps waiting for an input whose output arrived but is not drawn yet", () => {
    const h = harness();
    const probe = h.echo.begin(TERMINAL, "a", undefined) ?? 0;
    h.advance(40);
    h.echo.noticed(
      TERMINAL,
      { probe, startedAtMs: h.wall() - 30, writtenMs: 1, outputMs: 2, emittedMs: 10 },
      0,
      1,
    );
    const parsed = h.echo.enqueued(TERMINAL, 0, 1, 0, () => {});
    // 파서가 밀려 그 출력이 한참 뒤에야 그려진다. 그 사이의 입력이 이 표본을 밀어내지 않는다.
    const stalled = TERMINAL_INPUT_ECHO_PENDING_MAX_MS + 2_000;
    h.advance(stalled);
    expect(h.echo.begin(TERMINAL, "b", undefined)).toBeUndefined();
    parsed?.();
    h.paint();

    expect(h.echo.summary()).toMatchObject({ samples: 1, slow: 1, abandoned: 0 });
    expect(h.sent).toEqual([
      expect.objectContaining({ kind: "slow", totalMs: 40 + stalled, queueMs: stalled }),
    ]);
  });

  it("gives up on an output that arrived but was never drawn", () => {
    const h = harness();
    const probe = h.echo.begin(TERMINAL, "a", undefined) ?? 0;
    h.advance(40);
    h.echo.noticed(
      TERMINAL,
      { probe, startedAtMs: h.wall() - 30, writtenMs: 1, outputMs: 2, emittedMs: 10 },
      0,
      1,
    );
    h.advance(TERMINAL_INPUT_ECHO_ARRIVED_MAX_MS - 1);
    expect(h.echo.begin(TERMINAL, "b", undefined)).toBeUndefined();

    h.advance(1);

    expect(h.echo.begin(TERMINAL, "c", undefined)).toBeTypeOf("number");
    expect(h.echo.summary()).toMatchObject({ samples: 0, abandoned: 1, pending: 1 });
  });

  it("drops the sample of an input that could not be written", () => {
    const h = harness();
    const failed = h.echo.begin(TERMINAL, "a", undefined);

    h.echo.cancel(TERMINAL, failed ?? -1);

    expect(h.echo.begin(TERMINAL, "b", undefined)).toBeTypeOf("number");
    expect(h.echo.summary()).toMatchObject({ samples: 0, abandoned: 0 });
  });

  it("ignores a cancellation meant for an earlier sample", () => {
    const h = harness();
    const current = h.echo.begin(TERMINAL, "a", undefined);

    h.echo.cancel(TERMINAL, (current ?? 0) + 1);

    expect(h.echo.begin(TERMINAL, "b", undefined)).toBeUndefined();
  });

  it("ignores a mark that answers another sample", () => {
    const h = harness();
    const probe = h.echo.begin(TERMINAL, "a", undefined) ?? 0;
    const original = vi.fn();
    h.advance(10);

    h.echo.noticed(
      TERMINAL,
      { probe: probe + 1, startedAtMs: h.wall(), writtenMs: 0, outputMs: 1, emittedMs: 2 },
      100,
      200,
    );

    expect(h.echo.enqueued(TERMINAL, 100, 200, 0, original)).toBe(original);
  });

  it("ignores a mark that claims more time than has passed here", () => {
    const h = harness();
    const probe = h.echo.begin(TERMINAL, "a", undefined) ?? 0;
    const original = vi.fn();
    h.advance(20);

    // 같은 번호를 쓴 예전 표본의 값이다. 호스트가 잰 시간이 여기서 흐른 시간보다 길 수는 없다.
    h.echo.noticed(
      TERMINAL,
      { probe, startedAtMs: h.wall() - 9_000, writtenMs: 1, outputMs: 8_990, emittedMs: 9_000 },
      100,
      200,
    );

    expect(h.echo.enqueued(TERMINAL, 100, 200, 0, original)).toBe(original);
  });

  it("refuses a mark whose numbers cannot be times", () => {
    const h = harness();
    const probe = h.echo.begin(TERMINAL, "a", undefined) ?? 0;
    const original = vi.fn();
    h.advance(10);

    h.echo.noticed(
      TERMINAL,
      { probe, startedAtMs: Number.NaN, writtenMs: 0, outputMs: 1, emittedMs: 2 },
      100,
      200,
    );

    expect(h.echo.enqueued(TERMINAL, 100, 200, 0, original)).toBe(original);
  });

  it("leaves output outside the marked envelope alone", () => {
    const h = harness();
    const probe = h.echo.begin(TERMINAL, "a", undefined) ?? 0;
    const before = vi.fn();
    const after = vi.fn();
    expect(h.echo.enqueued(TERMINAL, 0, 100, 0, before)).toBe(before);
    h.advance(10);

    h.echo.noticed(
      TERMINAL,
      { probe, startedAtMs: h.wall(), writtenMs: 0, outputMs: 1, emittedMs: 2 },
      100,
      200,
    );

    expect(h.echo.enqueued(TERMINAL, 200, 300, 0, after)).toBe(after);
    expect(h.echo.enqueued(TERMINAL, 100, 150, 0, undefined)).toBeUndefined();
    expect(h.echo.enqueued(TERMINAL, 150, 200, 0, before)).not.toBe(before);
  });

  it("ends at the parse when no frame will be drawn", () => {
    const h = harness();
    h.hide();

    type(h, SLOW);

    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ kind: "slow", totalMs: 180 });
    expect(h.sent[0]).not.toHaveProperty("renderMs");
  });

  it("does not count the wait for a frame the page could not draw", () => {
    const h = harness();
    const probe = h.echo.begin(TERMINAL, "a", undefined) ?? 0;
    h.advance(160);
    h.echo.noticed(
      TERMINAL,
      { probe, startedAtMs: h.wall() - 150, writtenMs: 1, outputMs: 2, emittedMs: 10 },
      0,
      1,
    );
    h.echo.enqueued(TERMINAL, 0, 1, 0, () => {})?.();
    // 프레임을 기다리는 사이에 창이 가려졌다가 한참 뒤에 돌아왔다.
    h.advance(1);
    h.hide();
    h.advance(60_000);
    h.show();
    h.paint();

    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ kind: "slow", totalMs: 160 });
    expect(h.sent[0]).not.toHaveProperty("renderMs");
  });

  it("measures from the handler when the input has no event of its own", () => {
    const h = harness();
    const probe = h.echo.begin(TERMINAL, "한", undefined) ?? 0;
    const startedAtMs = h.wall() + 160;
    h.advance(175);
    h.echo.noticed(
      TERMINAL,
      { probe, startedAtMs, writtenMs: 1, outputMs: 2, emittedMs: 10 },
      0,
      3,
    );
    h.echo.enqueued(TERMINAL, 0, 3, 0, () => {})?.();
    h.paint();

    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ kind: "slow", totalMs: 175, hostMs: 160, noticeMs: 5 });
    expect(h.sent[0]).not.toHaveProperty("keyMs");
  });

  it("does not take an event time from another clock", () => {
    const h = harness();
    const probe = h.echo.begin(TERMINAL, "a", h.mono() + 1_000_000) ?? 0;
    h.advance(175);
    h.echo.noticed(
      TERMINAL,
      { probe, startedAtMs: h.wall() - 10, writtenMs: 1, outputMs: 2, emittedMs: 10 },
      0,
      1,
    );
    h.echo.enqueued(TERMINAL, 0, 1, 0, () => {})?.();
    h.paint();

    expect(h.sent[0]).toMatchObject({ totalMs: 175 });
    expect(h.sent[0]).not.toHaveProperty("keyMs");
  });

  it.each([
    ["an SGR mouse report", "\x1b[<0;10;5M"],
    ["a legacy mouse report", "\x1b[M !!"],
    ["a focus-in report", "\x1b[I"],
    ["a focus-out report", "\x1b[O"],
    ["a paste", "x".repeat(33)],
    ["nothing", ""],
  ])("does not sample %s", (_name, data) => {
    const h = harness();

    expect(h.echo.begin(TERMINAL, data, undefined)).toBeUndefined();
  });

  it.each([
    ["a letter", "a"],
    ["an arrow key", "\x1b[A"],
    ["an application-mode arrow key", "\x1bOA"],
    ["return", "\r"],
    ["a committed syllable", "한글"],
  ])("samples %s", (_name, data) => {
    const h = harness();

    expect(h.echo.begin(TERMINAL, data, undefined)).toBeTypeOf("number");
  });

  it("charges output that was already flowing to the delivery, not to the program", () => {
    const h = harness();

    // 쓰기가 끝나기 전에 읽힌 출력이다.
    type(h, { ...SLOW, written: 8, output: 3, emitted: 11 });

    expect(h.sent[0]).toMatchObject({ writeMs: 8, ptyMs: 0, deliveryMs: 3 });
  });

  it("keeps the host wait inside the time the round trip actually took", () => {
    const early = harness();
    // 벽시계가 뒤로 갔다. 호스트 대기를 알 수 없으니 알림 쪽에 둔다.
    type(early, { host: -40, notice: 200 });
    expect(early.sent[0]).toMatchObject({ hostMs: 0, noticeMs: 160 });

    const late = harness();
    const probe = late.echo.begin(TERMINAL, "a", undefined) ?? 0;
    const startedAtMs = late.wall() + 5_000;
    late.advance(200);
    late.echo.noticed(
      TERMINAL,
      { probe, startedAtMs, writtenMs: 0, outputMs: 0, emittedMs: 20 },
      0,
      1,
    );
    late.echo.enqueued(TERMINAL, 0, 1, 0, () => {})?.();
    late.paint();
    expect(late.sent[0]).toMatchObject({ hostMs: 180, noticeMs: 0 });
  });

  it("only counts the parsing that happened after the output arrived", () => {
    const h = harness();
    const probe = h.echo.begin(TERMINAL, "a", undefined) ?? 0;
    const startedAtMs = h.wall();
    // 앞서 쌓인 출력을 파싱하는 쓰기가 이미 돌고 있다.
    const earlier = h.mono();
    h.advance(100);
    h.echo.wrote(TERMINAL, earlier);
    h.echo.noticed(TERMINAL, { probe, startedAtMs, writtenMs: 0, outputMs: 0, emittedMs: 1 }, 0, 1);
    const parsed = h.echo.enqueued(TERMINAL, 0, 1, 0, () => {});
    h.advance(60);
    h.echo.wrote(TERMINAL, earlier);
    const submittedAt = h.mono();
    h.advance(5);
    h.echo.wrote(TERMINAL, submittedAt);
    parsed?.();
    h.paint();

    expect(h.sent[0]).toMatchObject({ totalMs: 165, queueMs: 0, parseMs: 65 });
  });

  it("limits slow records per minute and says how many it held back", () => {
    const h = harness();
    for (let index = 0; index < TERMINAL_INPUT_ECHO_SLOW_PER_MINUTE + 3; index += 1) {
      type(h, SLOW);
    }
    expect(h.sent).toHaveLength(TERMINAL_INPUT_ECHO_SLOW_PER_MINUTE);
    expect(h.sent.every((report) => !("suppressed" in report))).toBe(true);

    h.advance(60_000);
    type(h, SLOW);

    expect(h.sent).toHaveLength(TERMINAL_INPUT_ECHO_SLOW_PER_MINUTE + 1);
    expect(h.sent.at(-1)).toMatchObject({ kind: "slow", suppressed: 3 });
    expect(h.echo.summary()).toMatchObject({ slow: TERMINAL_INPUT_ECHO_SLOW_PER_MINUTE + 4 });
  });

  it("summarises a period once it is over, even when nothing more is typed", () => {
    const h = harness();
    for (let index = 0; index < 18; index += 1) type(h);
    type(h, SLOW);
    type(h, { output: 506, emitted: 511 });
    h.sent.length = 0;
    // 구간은 첫 표본이 끝난 때에 열렸다.
    const sinceOpened = 17 * 92 + 192 + 592;

    h.advance(TERMINAL_INPUT_ECHO_SUMMARY_MS - sinceOpened - 1);
    expect(h.sent).toEqual([]);
    h.advance(1);

    expect(h.sent).toEqual([
      {
        kind: "summary",
        windowMs: TERMINAL_INPUT_ECHO_SUMMARY_MS,
        samples: 20,
        slow: 1,
        abandoned: 0,
        p95Ms: 192,
        ownP50Ms: 87,
        ownP95Ms: 87,
        ownMaxMs: 187,
        ptyP95Ms: 5,
      },
    ]);
    // 수는 시작부터 센 것이고, 분포는 새 구간의 것이다.
    expect(h.echo.summary()).toMatchObject({ samples: 20, slow: 1, p95Ms: 0, ownMaxMs: 0 });
    expect(h.timers()).toBe(0);

    h.sent.length = 0;
    type(h);
    expect(h.sent).toEqual([]);
    expect(h.timers()).toBe(1);
  });

  it("reports the distribution of the samples so far each time it is asked", () => {
    const h = harness();
    type(h);
    expect(h.echo.summary()).toMatchObject({
      samples: 1,
      p95Ms: 92,
      ownP50Ms: 87,
      ownP95Ms: 87,
      ownMaxMs: 87,
      ptyP95Ms: 5,
    });

    // 읽은 뒤에 끝난 표본도 다음에 읽을 때 들어 있다.
    type(h, { output: 26, emitted: 31 });
    type(h, { host: 60 });

    expect(h.echo.summary()).toMatchObject({
      samples: 3,
      p95Ms: 122,
      ownP50Ms: 87,
      ownP95Ms: 117,
      ownMaxMs: 117,
      ptyP95Ms: 25,
    });
  });

  it("summarises on request and has nothing to say without samples", async () => {
    const h = harness();
    await h.echo.flush();
    expect(h.sent).toEqual([]);

    type(h);
    await h.echo.flush();

    expect(h.sent).toEqual([
      expect.objectContaining({ kind: "summary", samples: 1, windowMs: 0, ownMaxMs: 87 }),
    ]);
    expect(h.timers()).toBe(0);
    await h.echo.flush();
    expect(h.sent).toHaveLength(1);
  });

  it("waits for the summary it sent, but not for long", async () => {
    const h = harness(() => new Promise<void>(() => {}));
    type(h);
    let flushed = false;

    const flush = h.echo.flush().then(() => {
      flushed = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sent).toEqual([expect.objectContaining({ kind: "summary", samples: 1 })]);
    expect(flushed).toBe(false);

    h.advance(TERMINAL_INPUT_ECHO_FLUSH_WAIT_MS);
    await flush;

    expect(flushed).toBe(true);
    expect(h.timers()).toBe(0);
  });

  it("reports inputs that never saw output even when none was timed", () => {
    const h = harness();
    h.echo.begin(TERMINAL, "a", undefined);
    h.advance(TERMINAL_INPUT_ECHO_PENDING_MAX_MS);
    h.echo.begin(TERMINAL, "b", undefined);

    h.advance(TERMINAL_INPUT_ECHO_SUMMARY_MS);

    expect(h.sent).toEqual([
      expect.objectContaining({ kind: "summary", samples: 0, abandoned: 1, ownMaxMs: 0 }),
    ]);
  });

  it("forgets the sample of a terminal that went away", () => {
    const h = harness();
    const probe = h.echo.begin(TERMINAL, "a", undefined);

    h.echo.forget(TERMINAL);

    expect(h.echo.begin(TERMINAL, "b", undefined)).not.toBe(probe);
    expect(h.echo.summary()).toMatchObject({ abandoned: 0, pending: 1 });
  });

  it("does not finish a sample whose terminal went away before the frame", () => {
    const h = harness();
    const probe = h.echo.begin(TERMINAL, "a", undefined) ?? 0;
    h.advance(200);
    h.echo.noticed(
      TERMINAL,
      { probe, startedAtMs: h.wall() - 190, writtenMs: 0, outputMs: 0, emittedMs: 1 },
      0,
      1,
    );
    h.echo.enqueued(TERMINAL, 0, 1, 0, () => {})?.();

    h.echo.forget(TERMINAL);
    h.paint();

    expect(h.sent).toEqual([]);
    expect(h.echo.summary()).toMatchObject({ samples: 0 });
  });

  it("keeps the terminal working when the record cannot be sent", async () => {
    let mono = 0;
    const failing = createTerminalInputEcho(
      () => {
        throw new Error("the bridge is gone");
      },
      {
        now: () => mono,
        wallNow: () => mono,
        frame: (callback) => callback(),
        hiddenSince: () => false,
        later: () => () => {},
      },
    );
    const original = vi.fn();
    const probe = failing.begin(TERMINAL, "a", undefined) ?? 0;
    mono = 400;
    failing.noticed(
      TERMINAL,
      { probe, startedAtMs: 0, writtenMs: 0, outputMs: 0, emittedMs: 1 },
      0,
      1,
    );

    expect(() => failing.enqueued(TERMINAL, 0, 1, 0, original)?.()).not.toThrow();
    expect(original).toHaveBeenCalledTimes(1);
    expect(failing.summary()).toMatchObject({ samples: 1, slow: 1 });
    await expect(failing.flush()).resolves.toBeUndefined();
  });

  it("lets the output finish when the frame cannot be asked for", () => {
    let mono = 0;
    const frameless = createTerminalInputEcho(() => undefined, {
      now: () => mono,
      wallNow: () => mono,
      frame: () => {
        throw new Error("no frames here");
      },
      hiddenSince: () => false,
      later: () => () => {},
    });
    const original = vi.fn();
    const probe = frameless.begin(TERMINAL, "a", undefined) ?? 0;
    mono = 10;
    frameless.noticed(
      TERMINAL,
      { probe, startedAtMs: 0, writtenMs: 0, outputMs: 0, emittedMs: 1 },
      0,
      1,
    );

    expect(() => frameless.enqueued(TERMINAL, 0, 1, 0, original)?.()).not.toThrow();
    expect(original).toHaveBeenCalledTimes(1);
  });
});
