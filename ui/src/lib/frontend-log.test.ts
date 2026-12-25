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
  logFrontend,
} from "./frontend-log";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

function harness() {
  const sent: Omit<FrontendLogEntry, "atMs">[] = [];
  const times: number[] = [];
  let now = 1_000;
  const log = createFrontendLog(
    ({ atMs, ...entry }) => {
      times.push(atMs);
      sent.push(entry);
      return Promise.resolve();
    },
    () => now,
  );
  return {
    log,
    sent,
    times,
    advance: (ms: number) => {
      now += ms;
    },
  };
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

  it("문자열로 바꿀 수 없는 값에서도 던지지 않는다", () => {
    const { log, sent } = harness();
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    expect(() => log.record("error", ["bad", circular, 10n])).not.toThrow();

    expect(sent[0].message).toBe("bad [object Object] 10");
  });

  it("긴 문구와 스택을 상한에 맞춰 자르고 쪼개진 문자를 남기지 않는다", () => {
    const { log, sent } = harness();
    const error = new Error("long");
    error.stack = "s".repeat(FRONTEND_LOG_STACK_MAX_CHARS + 500);

    log.record("error", ["m".repeat(FRONTEND_LOG_MESSAGE_MAX_CHARS - 2) + "😀😀", error]);

    const [entry] = sent;
    expect(entry.message.length).toBeLessThanOrEqual(FRONTEND_LOG_MESSAGE_MAX_CHARS);
    expect(entry.message.endsWith("…")).toBe(true);
    // 잘린 자리에 대리 쌍의 앞쪽 절반만 남으면 Rust가 요청 전체를 거절한다.
    expect(/[\uD800-\uDBFF]…$/.test(entry.message)).toBe(false);
    expect(entry.stack).toHaveLength(FRONTEND_LOG_STACK_MAX_CHARS);
    expect(entry.stack?.endsWith("…")).toBe(true);
  });

  it("같은 문구는 한 구간에 정한 수만 보내고 건너뛴 수를 다음에 싣는다", () => {
    const { log, sent, advance } = harness();

    for (let index = 0; index < FRONTEND_LOG_PER_MESSAGE + 7; index += 1) {
      log.record("warn", ["storm"]);
    }
    log.record("warn", ["other"]);
    log.record("error", ["storm"]);

    expect(
      sent.filter((entry) => entry.message === "storm" && entry.level === "warn"),
    ).toHaveLength(FRONTEND_LOG_PER_MESSAGE);
    // 다른 문구와 다른 수준은 따로 센다.
    expect(sent.at(-2)).toEqual({ level: "warn", message: "other" });
    expect(sent.at(-1)).toEqual({ level: "error", message: "storm" });

    advance(FRONTEND_LOG_WINDOW_MS);
    log.record("warn", ["storm"]);
    log.record("warn", ["storm"]);

    expect(sent.at(-2)).toEqual({ level: "warn", message: "storm", suppressed: 7 });
    expect(sent.at(-1)).toEqual({ level: "warn", message: "storm" });
  });

  it("문구가 모두 달라도 한 구간의 전체 수를 넘기지 않는다", () => {
    const { log, sent, advance } = harness();

    for (let index = 0; index < FRONTEND_LOG_PER_WINDOW + 25; index += 1) {
      log.record("warn", [`distinct ${index}`]);
    }
    expect(sent).toHaveLength(FRONTEND_LOG_PER_WINDOW);

    advance(FRONTEND_LOG_WINDOW_MS);
    log.record("warn", ["distinct 0"]);
    log.record("warn", [`distinct ${FRONTEND_LOG_PER_WINDOW}`]);

    // 한도를 넘겨 버린 것은 문구를 만들지 않는다. 다음에 보내는 기록이 그 수를 싣는다.
    expect(sent.at(-2)).toEqual({ level: "warn", message: "distinct 0", suppressed: 25 });
    expect(sent.at(-1)).toEqual({
      level: "warn",
      message: `distinct ${FRONTEND_LOG_PER_WINDOW}`,
    });
  });

  it("보낼 수 없는 구간에서는 값을 문자열로 바꾸지 않는다", () => {
    const { log } = harness();
    const probe = { toJSON: vi.fn(() => "probe") };

    for (let index = 0; index < FRONTEND_LOG_PER_WINDOW; index += 1) {
      log.record("warn", [`distinct ${index}`]);
    }
    log.record("warn", ["late", probe]);

    expect(probe.toJSON).not.toHaveBeenCalled();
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

  it("문구가 아무리 많이 바뀌어도 새 문구를 계속 따로 센다", () => {
    const { log, sent, advance } = harness();

    // 여러 구간에 걸쳐 서로 다른 문구가 한도를 넘겨 쏟아진다.
    for (let round = 0; round < 6; round += 1) {
      for (let index = 0; index < FRONTEND_LOG_PER_WINDOW * 2; index += 1) {
        log.record("warn", [`round ${round} message ${index}`]);
      }
      advance(FRONTEND_LOG_WINDOW_MS);
    }
    sent.length = 0;
    for (let index = 0; index < FRONTEND_LOG_PER_MESSAGE + 1; index += 1) {
      log.record("warn", [`fresh ${index}`]);
    }

    expect(sent.map((entry) => entry.message)).toEqual(
      Array.from({ length: FRONTEND_LOG_PER_MESSAGE + 1 }, (_, index) => `fresh ${index}`),
    );
  });

  it("전송이 찍은 콘솔 출력은 다시 보내지 않는다", () => {
    const sent: string[] = [];
    const log = createFrontendLog((entry) => {
      sent.push(entry.message);
      // 전송 계층이 실패를 콘솔에 찍는 경우.
      log.record("warn", ["transport complained about", entry.message]);
      return Promise.resolve();
    });

    log.record("error", ["boom"]);
    log.record("error", ["after"]);

    expect(sent).toEqual(["boom", "after"]);
  });

  it("큰 값과 읽을 수 없는 값은 훑지 않고 종류만 남긴다", () => {
    const { log, sent } = harness();
    const huge = Array.from({ length: 50_000 }, (_, index) => ({ index }));
    const hostile = {
      get boom(): never {
        throw new Error("getter");
      },
    };
    const bare = Object.create(null) as Record<string, unknown>;
    bare.toString = undefined;

    expect(() => log.record("warn", ["big", huge, hostile, bare, Symbol("s")])).not.toThrow();

    expect(sent[0].message).toBe("big [object Array] [object Object] {} Symbol(s)");
  });

  it("전송이 거부되거나 던져도 호출자에게 전하지 않는다", async () => {
    const rejected = createFrontendLog(() => Promise.reject(new Error("ipc is gone")));
    const thrown = createFrontendLog(() => {
      throw new Error("no ipc at all");
    });

    expect(() => rejected.record("error", ["boom"])).not.toThrow();
    expect(() => thrown.record("error", ["boom"])).not.toThrow();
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

    expect(sent).toEqual([
      { level: "error", message: "Uncaught RangeError: out of range", stack: thrown.stack },
      {
        level: "error",
        message: "Script error.",
        stack: "http://tauri.localhost/assets/index.js:12:34",
      },
    ]);

    uninstall();
    target.dispatchEvent(Object.assign(new Event("error"), { message: "after" }));
    expect(sent).toHaveLength(2);
  });

  it("거부된 Promise를 사유와 함께 남긴다", () => {
    const { log, sent } = harness();
    const target = new EventTarget();
    installFrontendLog(target, fakeConsole().sink, log);
    const reason = new Error("checkpoint timed out");

    target.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason }));
    target.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: "plain" }));

    expect(sent).toEqual([
      {
        level: "error",
        message: "Unhandled rejection: Error: checkpoint timed out",
        stack: reason.stack,
      },
      { level: "error", message: "Unhandled rejection: plain" },
    ]);
  });

  it("기록이 실패해도 console 호출자를 깨뜨리지 않는다", () => {
    const { sink, error } = fakeConsole();
    installFrontendLog(new EventTarget(), sink, {
      record: () => {
        throw new Error("logger bug");
      },
    });

    expect(() => sink.error("still printed")).not.toThrow();
    expect(error).toHaveBeenCalledWith("still printed");
  });
});

describe("logFrontend", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockResolvedValue(undefined);
  });

  it("앱 내부 IPC로 한 건을 보낸다", async () => {
    logFrontend("info", "app close: saving", new Error("slow disk"));
    await Promise.resolve();

    expect(invoke).toHaveBeenCalledWith("record_frontend_log", {
      entry: {
        atMs: expect.any(Number),
        level: "info",
        message: "app close: saving Error: slow disk",
        stack: expect.stringContaining("slow disk"),
      },
    });
  });
});
