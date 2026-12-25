import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import {
  FRONTEND_LOG_MESSAGE_MAX_CHARS,
  FRONTEND_LOG_PER_MESSAGE,
  FRONTEND_LOG_PER_WINDOW,
  FRONTEND_LOG_STACK_MAX_CHARS,
  FRONTEND_LOG_WINDOW_MS,
  type FrontendLogEntry,
  createFrontendLog,
  installFrontendLog,
  logLifecycle,
} from "./frontend-log";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

function harness() {
  const sent: Omit<FrontendLogEntry, "atMs">[] = [];
  const times: number[] = [];
  let wall = 1_000;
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
  it("문자열·오류·객체를 한 문구로 잇고 첫 오류의 스택을 싣는다", () => {
    const { log, sent } = harness();
    const error = new TypeError("x is not a function");

    log.record("warn", ["[TerminalView] paste failed:", error, { pane: 3 }, undefined, 7]);

    expect(sent).toEqual([
      {
        level: "warn",
        message:
          '[TerminalView] paste failed: TypeError: x is not a function {"pane":3} undefined 7',
        stack: error.stack,
      },
    ]);
  });

  it("사건을 잡은 시각을 싣는다", () => {
    const { log, times, advance } = harness();

    log.record("warn", ["first"]);
    advance(500);
    log.record("warn", ["second"]);

    expect(times).toEqual([1_000, 1_500]);
  });

  it("바이트 묶음은 크기만 남기고 내용을 싣지 않는다", () => {
    const { log, sent } = harness();
    const output = new TextEncoder().encode("Password: hunter2\r\n");

    log.record("warn", [
      "[TerminalView] terminal output gap during attach",
      { expectedSeq: 5, chunks: [output], segments: [{ data: new Uint8Array(4) }] },
      output.buffer,
      new DataView(new ArrayBuffer(2)),
      output,
    ]);

    expect(sent[0].message).toBe(
      "[TerminalView] terminal output gap during attach " +
        '{"expectedSeq":5,"chunks":[[Uint8Array(19)]],"segments":[{"data":[Uint8Array(4)]}]} ' +
        "[ArrayBuffer(19)] [DataView(2)] [Uint8Array(19)]",
    );
  });

  it("값이 아무리 커도 정해진 만큼만 읽는다", () => {
    const { log, sent } = harness();
    let reads = 0;
    const huge = new Proxy(
      Array.from({ length: 50_000 }, (_, index) => index),
      {
        get(target, key, receiver) {
          reads += 1;
          return Reflect.get(target, key, receiver) as unknown;
        },
      },
    );

    log.record("warn", ["big", huge, { text: "t".repeat(10_000) }, new Uint8Array(8 << 20)]);

    expect(reads).toBeLessThan(400);
    const [entry] = sent;
    expect(entry.message.startsWith("big [0,1,2,")).toBe(true);
    // 다 읽지 못한 자리를 표시한다.
    expect(entry.message).toContain(",…]");
    expect(entry.message).toContain(`{"text":"${"t".repeat(200)}…"}`);
    expect(entry.message.length).toBeLessThanOrEqual(FRONTEND_LOG_MESSAGE_MAX_CHARS);
  });

  it("깊은 값과 순환하는 값은 종류만 남긴다", () => {
    const { log, sent } = harness();
    const circular: Record<string, unknown> = { id: 1 };
    circular.self = circular;

    log.record("warn", ["deep", { a: { b: { c: { d: { e: 1 } } } } }, circular, new Map()]);

    expect(sent[0].message).toBe(
      'deep {"a":{"b":{"c":{"d":[object Object]}}}} {"id":1,"self":[object Object]} [object Map]',
    );
  });

  it("읽을 수 없는 값에서도 던지지 않고 나머지를 남긴다", () => {
    const { log, sent } = harness();
    const hostile = {
      get boom(): never {
        throw new Error("getter");
      },
    };
    const { proxy: revoked, revoke } = Proxy.revocable({}, {});
    revoke();
    const strange = new Error("strange");
    Object.defineProperty(strange, "stack", { value: 42 });

    expect(() =>
      log.record("error", ["bad", hostile, revoked, Symbol("s"), 10n, strange]),
    ).not.toThrow();
    expect(() => log.record("error", [revoked])).not.toThrow();
    expect(() => log.step("error", [revoked])).not.toThrow();

    expect(sent.map((entry) => entry.message)).toEqual([
      "bad [object Object] [unprintable] Symbol(s) 10 Error: strange",
      "[unprintable]",
      "[unprintable]",
    ]);
    expect(sent[0].stack).toBeUndefined();
  });

  it("긴 문구와 스택을 상한에 맞춰 자르고 쪼개진 문자를 남기지 않는다", () => {
    const { log, sent } = harness();
    const error = new Error("long");
    error.stack = "s".repeat(FRONTEND_LOG_STACK_MAX_CHARS + 500);

    log.record("error", ["m".repeat(FRONTEND_LOG_MESSAGE_MAX_CHARS - 2) + "😀😀", error]);

    const [entry] = sent;
    expect(entry.message.length).toBeLessThanOrEqual(FRONTEND_LOG_MESSAGE_MAX_CHARS);
    expect(entry.message.endsWith("…")).toBe(true);
    expect(/[\uD800-\uDBFF]…$/.test(entry.message)).toBe(false);
    expect(entry.stack).toHaveLength(FRONTEND_LOG_STACK_MAX_CHARS);
    expect(entry.stack?.endsWith("…")).toBe(true);
  });

  it("짝 없는 대리 문자를 바꿔서 보낸다", () => {
    const { log, sent } = harness();
    const error = new Error("cut");
    error.stack = "at \uDE00 here";

    // 이런 문자가 남으면 Rust가 요청 전체를 거절한다.
    log.record("warn", ["preview \uD83D cut, whole 😀", error]);

    expect(sent[0]).toEqual({
      level: "warn",
      message: "preview \uFFFD cut, whole 😀 Error: cut",
      stack: "at \uFFFD here",
    });
  });

  it("첫 문구가 같으면 한 구간에 정한 수만 보내고 건너뛴 수를 다음에 싣는다", () => {
    const { log, sent, advance } = harness();

    for (let index = 0; index < FRONTEND_LOG_PER_MESSAGE + 7; index += 1) {
      // 뒤따르는 값과 숫자만 다른 문구는 같은 문구로 센다.
      log.record("warn", [`deadline exceeded by ${index}ms`, { attempt: index }]);
    }
    log.record("warn", ["other"]);
    log.record("error", ["deadline exceeded by 1ms"]);

    expect(sent.filter((entry) => entry.level === "warn").map((entry) => entry.message)).toEqual([
      ...Array.from(
        { length: FRONTEND_LOG_PER_MESSAGE },
        (_, index) => `deadline exceeded by ${index}ms {"attempt":${index}}`,
      ),
      "other",
    ]);
    // 다른 수준은 따로 센다.
    expect(sent.at(-1)).toEqual({ level: "error", message: "deadline exceeded by 1ms" });

    advance(FRONTEND_LOG_WINDOW_MS);
    log.record("warn", ["deadline exceeded by 99ms"]);
    log.record("warn", ["deadline exceeded by 100ms"]);

    expect(sent.at(-2)).toEqual({
      level: "warn",
      message: "deadline exceeded by 99ms",
      suppressed: 7,
    });
    expect(sent.at(-1)).toEqual({ level: "warn", message: "deadline exceeded by 100ms" });
  });

  it("건너뛰는 호출은 값을 읽지 않는다", () => {
    const { log } = harness();
    const { value, reads } = probe();

    for (let index = 0; index < FRONTEND_LOG_PER_MESSAGE; index += 1) {
      log.record("warn", ["storm"]);
    }
    log.record("warn", ["storm", value]);

    expect(reads.count).toBe(0);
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
    expect(sent.at(-2)).toEqual({ level: "warn", message: distinct(0), suppressed: 25 });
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

    expect(sent.at(-1)).toEqual({ level: "warn", message: "second", suppressed: 3 });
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

  it("스택은 같은 문구의 구간 첫 건에만 싣는다", () => {
    const { log, sent, advance } = harness();
    const error = new Error("again");

    log.record("error", ["save failed:", error]);
    log.record("error", ["save failed:", error]);
    advance(FRONTEND_LOG_WINDOW_MS);
    log.record("error", ["save failed:", error]);

    expect(sent.map((entry) => entry.stack)).toEqual([error.stack, undefined, error.stack]);
  });

  it("수명 주기 기록은 한도를 다 쓴 뒤에도 보내고 한도를 쓰지 않는다", () => {
    const { log, sent } = harness();
    const error = new Error("slow disk");

    for (let index = 0; index < FRONTEND_LOG_PER_WINDOW + 10; index += 1) {
      log.step("info", ["app close: save failed:", error]);
    }
    expect(sent).toHaveLength(FRONTEND_LOG_PER_WINDOW + 10);
    expect(sent.every((entry) => entry.stack === error.stack)).toBe(true);
    sent.length = 0;

    for (let index = 0; index < FRONTEND_LOG_PER_WINDOW + 1; index += 1) {
      log.record("warn", [distinct(index)]);
    }
    expect(sent).toHaveLength(FRONTEND_LOG_PER_WINDOW);
    log.step("warn", ["app close: cancelled by the user"]);

    // 수명 주기 파일에도 남기라는 표시를 싣는다. 콘솔의 기록은 싣지 않는다.
    expect(sent.at(-1)).toEqual({
      level: "warn",
      message: "app close: cancelled by the user",
      lifecycle: true,
    });
    expect(sent.slice(0, -1).some((entry) => "lifecycle" in entry)).toBe(false);
  });

  it("전송이 찍은 콘솔 출력은 다시 보내지 않는다", () => {
    const sent: string[] = [];
    const log = createFrontendLog((entry) => {
      sent.push(entry.message);
      // 전송 계층이 실패를 콘솔에 찍는 경우.
      log.record("warn", ["transport complained about", entry.message]);
      log.step("warn", ["transport complained about", entry.message]);
      return Promise.resolve();
    });

    log.record("error", ["boom"]);
    log.step("error", ["step"]);
    log.record("error", ["after"]);

    expect(sent).toEqual(["boom", "step", "after"]);
  });

  it("전송이 거부되거나 던져도 호출자에게 전하지 않는다", async () => {
    const rejected = createFrontendLog(() => Promise.reject(new Error("ipc is gone")));
    const thrown = createFrontendLog(() => {
      throw new Error("no ipc at all");
    });

    expect(() => rejected.record("error", ["boom"])).not.toThrow();
    expect(() => thrown.record("error", ["boom"])).not.toThrow();
    expect(() => thrown.step("error", ["boom"])).not.toThrow();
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
