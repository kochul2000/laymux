import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import {
  FRONTEND_LOG_PER_MESSAGE,
  FRONTEND_LOG_PER_WINDOW,
  FRONTEND_LOG_WINDOW_MS,
  type FrontendLogEntry,
  createFrontendLog,
  installFrontendLog,
  logLifecycle,
} from "./frontend-log";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const START_MS = 1_000;

function harness() {
  const sent: Omit<FrontendLogEntry, "atMs">[] = [];
  const times: number[] = [];
  let wall = START_MS;
  let ticks = 0;
  const log = createFrontendLog(
    ({ atMs, ...entry }) => {
      times.push(atMs);
      sent.push(entry);
      return Promise.resolve();
    },
    { now: () => wall, ticks: () => ticks },
  );
  return {
    log,
    sent,
    times,
    advance: (ms: number) => {
      wall += ms;
      ticks += ms;
    },
    setWall: (ms: number) => {
      wall = ms;
    },
  };
}

/** 숫자가 없는 서로 다른 문구. 숫자만 다른 문구는 같은 문구로 센다. */
function distinct(index: number): string {
  let name = "";
  for (let rest = index; ; rest = Math.floor(rest / 26) - 1) {
    name = String.fromCharCode(97 + (rest % 26)) + name;
    if (rest < 26) break;
  }
  return `kind ${name}`;
}

/** 읽힌 횟수를 세는 값. 기록기가 값을 훑었는지 본다. */
function probe() {
  const reads = { count: 0 };
  const value = {
    get field() {
      reads.count += 1;
      return "read";
    },
  };
  return { value, reads };
}

function fakeConsole() {
  const error = vi.fn();
  const warn = vi.fn();
  return { sink: { error, warn }, error, warn };
}

describe("createFrontendLog", () => {
  it("값들을 한 문구로 잇고 첫 오류의 스택과 잡은 시각을 싣는다", () => {
    const { log, sent, times, advance } = harness();
    const error = new TypeError("x is not a function");

    log.record("warn", ["[TerminalView] paste failed:", error, { pane: 3 }]);
    advance(500);
    log.record("error", ["second"]);

    expect(sent).toEqual([
      {
        level: "warn",
        message: '[TerminalView] paste failed: TypeError: x is not a function {"pane":3}',
        stack: error.stack,
      },
      { level: "error", message: "second" },
    ]);
    expect(times).toEqual([START_MS, START_MS + 500]);
  });

  it("문구가 같으면 한 구간에 정한 수만 보내고 건너뛴 수와 그 첫 시각을 다음에 싣는다", () => {
    const { log, sent, advance } = harness();

    for (let index = 0; index < FRONTEND_LOG_PER_MESSAGE + 7; index += 1) {
      // 숫자만 다른 문구와 셋째 뒤의 값은 같은 문구로 센다.
      log.record("warn", [`deadline exceeded by ${index}ms`, "pane", { attempt: index }]);
      advance(10);
    }
    log.record("warn", ["other"]);
    log.record("error", ["deadline exceeded by 1ms", "pane"]);

    expect(sent.filter((entry) => entry.level === "warn").map((entry) => entry.message)).toEqual([
      ...Array.from(
        { length: FRONTEND_LOG_PER_MESSAGE },
        (_, index) => `deadline exceeded by ${index}ms pane {"attempt":${index}}`,
      ),
      "other",
    ]);
    // 다른 수준은 따로 센다.
    expect(sent.at(-1)).toEqual({ level: "error", message: "deadline exceeded by 1ms pane" });

    advance(FRONTEND_LOG_WINDOW_MS);
    log.record("warn", ["deadline exceeded by 99ms", "pane"]);
    log.record("warn", ["deadline exceeded by 100ms", "pane"]);

    expect(sent.at(-2)).toEqual({
      level: "warn",
      message: "deadline exceeded by 99ms pane",
      suppressed: 7,
      // 여섯째 호출이 처음 건너뛴 것이다.
      suppressedSinceMs: START_MS + FRONTEND_LOG_PER_MESSAGE * 10,
    });
    expect(sent.at(-1)).toEqual({ level: "warn", message: "deadline exceeded by 100ms pane" });
  });

  it("건너뛰는 호출은 인자의 속을 읽지 않는다", () => {
    const { log } = harness();
    const { value, reads } = probe();

    for (let index = 0; index < FRONTEND_LOG_PER_MESSAGE; index += 1) {
      log.record("warn", ["storm", value]);
    }
    const before = reads.count;
    log.record("warn", ["storm", value]);

    expect(before).toBe(FRONTEND_LOG_PER_MESSAGE);
    expect(reads.count).toBe(before);
  });

  it("문구가 모두 달라도 한 구간의 전체 수를 넘기지 않는다", () => {
    const { log, sent, advance } = harness();
    const { value, reads } = probe();

    for (let index = 0; index < FRONTEND_LOG_PER_WINDOW + 25; index += 1) {
      log.record("warn", [distinct(index), index < FRONTEND_LOG_PER_WINDOW ? index : value]);
    }
    expect(sent).toHaveLength(FRONTEND_LOG_PER_WINDOW);
    // 보낼 수 없는 구간에서는 값을 읽지 않는다.
    expect(reads.count).toBe(0);

    advance(FRONTEND_LOG_WINDOW_MS);
    log.record("warn", [distinct(0)]);
    log.record("warn", [distinct(FRONTEND_LOG_PER_WINDOW)]);

    // 버린 것은 문구를 모른다. 다음에 보내는 기록이 그 수를 싣는다.
    expect(sent.at(-2)).toEqual({
      level: "warn",
      message: distinct(0),
      suppressed: 25,
      suppressedSinceMs: START_MS,
    });
    expect(sent.at(-1)).toEqual({ level: "warn", message: distinct(FRONTEND_LOG_PER_WINDOW) });
  });

  it("다시 나오지 않는 문구의 건너뛴 수도 잃지 않는다", () => {
    const { log, sent, advance } = harness();

    for (let index = 0; index < FRONTEND_LOG_PER_MESSAGE + 3; index += 1) {
      log.record("warn", ["gone"]);
    }
    advance(FRONTEND_LOG_WINDOW_MS);
    log.record("warn", ["first"]);
    // 한 구간은 그 문구가 다시 나오기를 기다린다.
    expect(sent.at(-1)).toEqual({ level: "warn", message: "first" });

    advance(FRONTEND_LOG_WINDOW_MS);
    log.record("warn", ["second"]);

    expect(sent.at(-1)).toEqual({
      level: "warn",
      message: "second",
      suppressed: 3,
      suppressedSinceMs: START_MS,
    });
  });

  it("여러 구간에 걸쳐 문구가 쏟아져도 새 문구를 따로 센다", () => {
    const { log, sent, advance } = harness();

    for (let round = 0; round < 6; round += 1) {
      for (let index = 0; index < FRONTEND_LOG_PER_WINDOW * 2; index += 1) {
        log.record("warn", [distinct(round * 1_000 + index)]);
      }
      advance(FRONTEND_LOG_WINDOW_MS);
    }
    sent.length = 0;
    const fresh = Array.from({ length: FRONTEND_LOG_PER_MESSAGE + 1 }, (_, index) =>
      distinct(900_000 + index),
    );
    for (const message of fresh) log.record("warn", [message]);

    expect(sent.map((entry) => entry.message)).toEqual(fresh);
  });

  it("시스템 시각이 뒤로 가도 구간이 넘어간다", () => {
    const { log, sent, advance, setWall } = harness();

    for (let index = 0; index < FRONTEND_LOG_PER_WINDOW; index += 1) {
      log.record("warn", [distinct(index)]);
    }
    advance(FRONTEND_LOG_WINDOW_MS);
    setWall(-3_600_000);
    log.record("warn", ["after the clock went back"]);

    expect(sent.at(-1)?.message).toBe("after the clock went back");
  });

  it("스택은 그 문구가 이 구간에 실은 직전 스택과 다를 때만 싣는다", () => {
    const { log, sent, advance } = harness();
    const first = new Error("again");
    first.stack = "Error: again\n    at save (store.js:1:1)";
    const second = new Error("again");
    second.stack = "Error: again\n    at load (store.js:9:9)";

    log.record("error", ["save failed:", first]);
    log.record("error", ["save failed:", first]);
    // 문구가 같아도 다른 자리에서 난 오류다.
    log.record("error", ["save failed:", second]);
    log.record("error", ["save failed:", second]);
    advance(FRONTEND_LOG_WINDOW_MS);
    log.record("error", ["save failed:", second]);

    expect(sent.map((entry) => entry.stack)).toEqual([
      first.stack,
      undefined,
      second.stack,
      undefined,
      second.stack,
    ]);
  });

  it("건너뛴 수를 들고 구간을 넘긴 문구도 새 구간의 첫 건에 스택을 싣는다", () => {
    const { log, sent, advance } = harness();
    const error = new Error("again");

    for (let index = 0; index < FRONTEND_LOG_PER_MESSAGE + 1; index += 1) {
      log.record("error", ["save failed:", error]);
    }
    advance(FRONTEND_LOG_WINDOW_MS);
    log.record("error", ["save failed:", error]);

    expect(sent.at(-1)).toEqual({
      level: "error",
      message: "save failed: Error: again",
      stack: error.stack,
      suppressed: 1,
      suppressedSinceMs: START_MS,
    });
  });

  it("수명 주기 기록은 한도를 다 쓴 뒤에도 보내고 한도를 쓰지 않는다", () => {
    const { log, sent } = harness();
    const error = new Error("slow disk");

    for (let index = 0; index < FRONTEND_LOG_PER_WINDOW + 10; index += 1) {
      log.step("info", ["app close: save failed:", error]);
    }
    expect(sent).toHaveLength(FRONTEND_LOG_PER_WINDOW + 10);
    expect(sent.every((entry) => entry.stack === error.stack && entry.lifecycle)).toBe(true);
    sent.length = 0;

    for (let index = 0; index < FRONTEND_LOG_PER_WINDOW; index += 1) {
      log.record("warn", [distinct(index)]);
    }
    expect(sent).toHaveLength(FRONTEND_LOG_PER_WINDOW);
    // 콘솔의 기록은 수명 주기 표시를 싣지 않는다.
    expect(sent.some((entry) => "lifecycle" in entry)).toBe(false);
  });

  it("수명 주기 기록이 아직 싣지 못한 건너뛴 수를 모두 싣는다", () => {
    const { log, sent, advance } = harness();

    for (let index = 0; index < FRONTEND_LOG_PER_MESSAGE + 2; index += 1) {
      log.record("warn", ["storm"]);
    }
    advance(300);
    for (let index = 0; index < FRONTEND_LOG_PER_WINDOW + 4; index += 1) {
      log.record("warn", [distinct(index)]);
    }
    // 종료 단계가 마지막 기록일 수 있다. 이 뒤에 콘솔 호출이 없어도 수가 남아야 한다.
    log.step("warn", ["app close: cancelled by the user"]);
    log.step("info", ["app close: again"]);

    expect(sent.at(-2)).toEqual({
      level: "warn",
      message: "app close: cancelled by the user",
      lifecycle: true,
      // 같은 문구 2건, 구간 한도로 버린 9건.
      suppressed: 11,
      suppressedSinceMs: START_MS,
    });
    expect(sent.at(-1)).toEqual({ level: "info", message: "app close: again", lifecycle: true });

    advance(FRONTEND_LOG_WINDOW_MS);
    log.record("warn", ["storm"]);
    // 이미 실은 수를 다시 싣지 않는다.
    expect(sent.at(-1)).toEqual({ level: "warn", message: "storm" });
  });

  it("전송이 찍은 콘솔 출력은 세기만 하고 다시 보내지 않는다", () => {
    const sent: FrontendLogEntry[] = [];
    const log = createFrontendLog((entry) => {
      sent.push(entry);
      // 전송 계층이 실패를 콘솔에 찍는 경우.
      log.record("warn", ["transport complained about", entry.message]);
      log.step("warn", ["transport complained about", entry.message]);
      return Promise.resolve();
    });

    log.record("error", ["boom"]);
    log.step("error", ["step"]);
    log.record("error", ["after"]);

    expect(sent.map((entry) => [entry.message, entry.suppressed])).toEqual([
      ["boom", undefined],
      ["step", 2],
      ["after", 2],
    ]);
  });

  it("값을 읽는 도중에 찍힌 콘솔 출력은 세기만 하고 한도를 다시 쓰지 못한다", () => {
    const { log, sent } = harness();
    let traps = 0;
    const noisy: object = new Proxy(
      { id: 1 },
      {
        get(target, key, receiver) {
          traps += 1;
          // 값을 읽을 때마다 경고를 찍는 값. 그 경고가 같은 값을 다시 읽는다.
          if (traps <= 500) log.record("warn", ["trap fired for", noisy]);
          return Reflect.get(target, key, receiver) as unknown;
        },
      },
    );

    log.record("error", ["outer", noisy]);
    log.record("error", ["next"]);

    expect(traps).toBeLessThan(50);
    expect(sent).toEqual([
      { level: "error", message: 'outer {"id":1}', suppressed: traps, suppressedSinceMs: START_MS },
      { level: "error", message: "next" },
    ]);
  });

  it("전송이 거부되거나 던져도 호출자에게 전하지 않는다", async () => {
    const rejected = createFrontendLog(() => Promise.reject(new Error("ipc is gone")));
    const thrown = createFrontendLog(() => {
      throw new Error("no ipc at all");
    });
    const { proxy: revoked, revoke } = Proxy.revocable({}, {});
    revoke();

    expect(() => rejected.record("error", ["boom"])).not.toThrow();
    expect(() => thrown.record("error", ["boom"])).not.toThrow();
    expect(() => thrown.step("error", ["boom"])).not.toThrow();
    expect(() => rejected.record("error", [revoked, revoked], { thrown: revoked })).not.toThrow();
    expect(() => rejected.step("error", [revoked])).not.toThrow();
    // 처리되지 않은 거부가 남으면 테스트 실행기가 실패로 센다.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
});

describe("installFrontendLog", () => {
  it("console.error와 console.warn을 원래대로 출력하고 기록한다", () => {
    const { log, sent } = harness();
    const { sink, error, warn } = fakeConsole();
    const uninstall = installFrontendLog(new EventTarget(), sink, log);

    sink.error("failed:", new Error("no"));
    sink.warn("careful");

    expect(error).toHaveBeenCalledWith("failed:", expect.any(Error));
    expect(warn).toHaveBeenCalledWith("careful");
    expect(sent.map(({ level, message }) => ({ level, message }))).toEqual([
      { level: "error", message: "failed: Error: no" },
      { level: "warn", message: "careful" },
    ]);

    uninstall();
    sink.error("after");
    expect(sent).toHaveLength(2);
    expect(sink.error).toBe(error);
    expect(sink.warn).toBe(warn);
  });

  it("겹쳐 설치한 뒤 먼저 것을 되돌려도 나중 것은 남는다", () => {
    const first = harness();
    const second = harness();
    const { sink, error } = fakeConsole();
    const target = new EventTarget();
    const uninstallFirst = installFrontendLog(target, sink, first.log);
    const uninstallSecond = installFrontendLog(target, sink, second.log);

    uninstallFirst();
    sink.error("still wired");
    target.dispatchEvent(Object.assign(new Event("error"), { message: "Uncaught wired" }));

    expect(first.sent).toHaveLength(0);
    expect(second.sent.map((entry) => entry.message)).toEqual(["still wired", "Uncaught wired"]);
    expect(error).toHaveBeenCalledTimes(1);

    uninstallSecond();
    sink.error("after");
    expect(second.sent).toHaveLength(2);
    expect(error).toHaveBeenLastCalledWith("after");
  });

  it("처리되지 않은 오류를 문구와 스택으로 남긴다", () => {
    const { log, sent } = harness();
    const target = new EventTarget();
    const uninstall = installFrontendLog(target, fakeConsole().sink, log);
    const thrown = new RangeError("out of range");

    target.dispatchEvent(
      Object.assign(new Event("error"), {
        message: "Uncaught RangeError: out of range",
        error: thrown,
        filename: "http://tauri.localhost/assets/index.js",
        lineno: 12,
        colno: 34,
      }),
    );
    // 오류 객체가 없으면 위치만 남는다.
    target.dispatchEvent(
      Object.assign(new Event("error"), {
        message: "Script error.",
        filename: "http://tauri.localhost/assets/index.js",
        lineno: 12,
        colno: 34,
      }),
    );
    // 문구가 비어 있으면 던져진 값을 문구로 쓴다.
    target.dispatchEvent(Object.assign(new Event("error"), { message: "", error: { code: 7 } }));

    expect(sent).toEqual([
      { level: "error", message: "Uncaught RangeError: out of range", stack: thrown.stack },
      {
        level: "error",
        message: "Script error.",
        stack: "http://tauri.localhost/assets/index.js:12:34",
      },
      { level: "error", message: '{"code":7}' },
    ]);

    uninstall();
    target.dispatchEvent(Object.assign(new Event("error"), { message: "after" }));
    expect(sent).toHaveLength(3);
  });

  it("거부된 Promise를 사유마다 따로 세어 남긴다", () => {
    const { log, sent } = harness();
    const target = new EventTarget();
    installFrontendLog(target, fakeConsole().sink, log);
    const reason = new Error("checkpoint timed out");
    const reject = (value: unknown) =>
      target.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: value }));

    reject(reason);
    reject("plain");
    for (let index = 0; index < FRONTEND_LOG_PER_MESSAGE + 2; index += 1) reject("repeated");

    expect(sent.slice(0, 2)).toEqual([
      {
        level: "error",
        message: "Unhandled rejection: Error: checkpoint timed out",
        stack: reason.stack,
      },
      { level: "error", message: "Unhandled rejection: plain" },
    ]);
    // 사유가 다르면 다른 문구다. 같은 사유만 한도를 함께 쓴다.
    expect(sent.slice(2)).toHaveLength(FRONTEND_LOG_PER_MESSAGE);
  });

  it("건너뛰는 거부는 사유의 속을 읽지 않는다", () => {
    const { log } = harness();
    const target = new EventTarget();
    installFrontendLog(target, fakeConsole().sink, log);
    const { value, reads } = probe();
    const reject = () =>
      target.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: value }));

    for (let index = 0; index < FRONTEND_LOG_PER_MESSAGE; index += 1) reject();
    const before = reads.count;
    reject();

    expect(before).toBe(FRONTEND_LOG_PER_MESSAGE);
    expect(reads.count).toBe(before);
  });

  it("읽을 수 없는 값이 던져져도 듣는 쪽이 던지지 않는다", () => {
    const { log, sent } = harness();
    const target = new EventTarget();
    installFrontendLog(target, fakeConsole().sink, log);
    const { proxy: revoked, revoke } = Proxy.revocable({}, {});
    revoke();
    const uncaught = vi.fn();
    // 듣는 쪽이 던지면 jsdom이 그 예외를 창의 오류로 다시 알린다.
    window.addEventListener("error", uncaught);
    try {
      target.dispatchEvent(Object.assign(new Event("error"), { message: "", error: revoked }));
      target.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: revoked }));
    } finally {
      window.removeEventListener("error", uncaught);
    }

    expect(uncaught).not.toHaveBeenCalled();
    expect(sent.map((entry) => entry.message)).toEqual([
      "[unprintable]",
      "Unhandled rejection: [unprintable]",
    ]);
  });

  it("기록이 실패해도 console 호출자를 깨뜨리지 않는다", () => {
    const { sink, error } = fakeConsole();
    const broken = () => {
      throw new Error("logger bug");
    };
    installFrontendLog(new EventTarget(), sink, { record: broken, step: broken });

    expect(() => sink.error("still printed")).not.toThrow();
    expect(error).toHaveBeenCalledWith("still printed");
  });
});

describe("logLifecycle", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockResolvedValue(undefined);
  });

  it("앱 내부 IPC로 한 건을 보낸다", async () => {
    logLifecycle("info", "app close: saving", new Error("slow disk"));
    await Promise.resolve();

    expect(invoke).toHaveBeenCalledWith("record_frontend_log", {
      entry: {
        atMs: expect.any(Number),
        level: "info",
        message: "app close: saving Error: slow disk",
        stack: expect.stringContaining("slow disk"),
        lifecycle: true,
      },
    });
  });

  it("같은 단계를 여러 번 남겨도 건너뛰지 않는다", () => {
    for (let index = 0; index < FRONTEND_LOG_PER_WINDOW + 5; index += 1) {
      logLifecycle("info", "app close: still waiting");
    }

    expect(invoke).toHaveBeenCalledTimes(FRONTEND_LOG_PER_WINDOW + 5);
  });

  it("IPC가 없어도 호출자를 깨뜨리지 않는다", () => {
    vi.mocked(invoke).mockImplementation(() => {
      throw new TypeError("window.__TAURI_INTERNALS__ is undefined");
    });

    expect(() => logLifecycle("warn", "app close: save did not finish: timeout")).not.toThrow();
  });
});
