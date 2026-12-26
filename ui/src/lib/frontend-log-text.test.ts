import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import {
  FRONTEND_LOG_KEY_CHARS,
  FRONTEND_LOG_MESSAGE_MAX_CHARS,
  FRONTEND_LOG_STACK_MAX_CHARS,
  keyOf,
  messageOf,
  stackOf,
} from "./frontend-log-text";

describe("messageOf", () => {
  it("문자열·오류·객체를 한 문구로 잇는다", () => {
    const error = new TypeError("x is not a function");

    expect(messageOf(["[TerminalView] paste failed:", error, { pane: 3 }, undefined, 7])).toBe(
      '[TerminalView] paste failed: TypeError: x is not a function {"pane":3} undefined 7',
    );
  });

  it("바이트 묶음은 크기만 남기고 내용을 싣지 않는다", () => {
    const output = new TextEncoder().encode("Password: hunter2\r\n");

    expect(
      messageOf([
        "[TerminalView] terminal output gap during attach",
        { expectedSeq: 5, chunks: [output], segments: [{ data: new Uint8Array(4) }] },
        output.buffer,
        new DataView(new ArrayBuffer(2)),
        output,
      ]),
    ).toBe(
      "[TerminalView] terminal output gap during attach " +
        '{"expectedSeq":5,"chunks":[[Uint8Array(19)]],"segments":[{"data":[Uint8Array(4)]}]} ' +
        "[ArrayBuffer(19)] [DataView(2)] [Uint8Array(19)]",
    );
  });

  it("숫자 배열로 옮긴 바이트도 크기만 남긴다", () => {
    const output = Array.from(new TextEncoder().encode("Password: hunter2\r\n"));

    expect(messageOf(["write failed", { data: output }, output])).toBe(
      'write failed {"data":[Array(19)]} [Array(19)]',
    );
    // 짧은 배열과 바이트가 아닌 수가 든 배열은 그대로 읽는다.
    expect(messageOf([[1, 2, 3]])).toBe("[1,2,3]");
    const sizes = Array.from({ length: 20 }, (_, index) => index * 100);
    expect(messageOf([sizes])).toBe(`[${sizes.join(",")}]`);
    const ratios = Array.from({ length: 20 }, () => 0.5);
    expect(messageOf([ratios])).toBe(`[${ratios.join(",")}]`);
  });

  it("값이 아무리 커도 정해진 만큼만 읽는다", () => {
    let reads = 0;
    const huge = new Proxy(
      Array.from({ length: 50_000 }, (_, index) => index * 1_000),
      {
        get(target, key, receiver) {
          reads += 1;
          return Reflect.get(target, key, receiver) as unknown;
        },
      },
    );

    const message = messageOf(["big", huge, { text: "t".repeat(10_000) }, new Uint8Array(8 << 20)]);

    expect(reads).toBeLessThan(400);
    expect(message.startsWith("big [0,1000,2000,")).toBe(true);
    // 다 읽지 못한 자리를 표시한다.
    expect(message).toContain(",…]");
    expect(message).toContain(`{"text":"${"t".repeat(200)}…"}`);
    expect(message.length).toBeLessThanOrEqual(FRONTEND_LOG_MESSAGE_MAX_CHARS);
  });

  it("오류의 문구와 객체의 키, 기호의 설명도 정해진 길이만 남긴다", () => {
    const loud = new Error("m".repeat(8 << 20));

    const alone = messageOf([loud]);
    expect(alone.length).toBeLessThanOrEqual(FRONTEND_LOG_MESSAGE_MAX_CHARS);
    expect(alone.startsWith("Error: mmm")).toBe(true);
    // 객체 안의 오류는 객체 안의 문자열만큼만 남긴다.
    expect(messageOf([{ cause: loud }])).toBe(`{"cause":Error: ${"m".repeat(200)}…}`);
    expect(messageOf([{ ["k".repeat(10_000)]: 1 }])).toBe(`{"${"k".repeat(200)}…":1}`);
    expect(messageOf([Symbol("s".repeat(10_000))])).toBe(`Symbol(${"s".repeat(200)}…)`);
    expect(messageOf([Symbol()])).toBe("Symbol()");
  });

  it("문자열로 바꾸는 데 오래 걸리는 큰 정수는 종류만 남긴다", () => {
    expect(messageOf([10n, -(2n ** 63n), 2n ** 63n - 1n])).toBe(
      "10 -9223372036854775808 9223372036854775807",
    );
    expect(messageOf([2n ** 63n, 10n ** 5_000n, { n: -(10n ** 5_000n) }])).toBe(
      '[bigint] [bigint] {"n":[bigint]}',
    );
  });

  it("깊은 값과 순환하는 값은 종류만 남긴다", () => {
    const circular: Record<string, unknown> = { id: 1 };
    circular.self = circular;

    expect(messageOf(["deep", { a: { b: { c: { d: { e: 1 } } } } }, circular, new Map()])).toBe(
      'deep {"a":{"b":{"c":{"d":[object Object]}}}} {"id":1,"self":[object Object]} [object Map]',
    );
  });

  it("순환하지 않고 여러 번 나오는 값은 나올 때마다 읽는다", () => {
    const shared = { id: 7 };

    expect(messageOf([{ first: shared, second: shared, list: [shared, shared] }])).toBe(
      '{"first":{"id":7},"second":{"id":7},"list":[{"id":7},{"id":7}]}',
    );
  });

  it("읽을 수 없는 값에서도 던지지 않고 나머지를 남긴다", () => {
    const hostile = {
      get boom(): never {
        throw new Error("getter");
      },
    };
    const { proxy: revoked, revoke } = Proxy.revocable({}, {});
    revoke();

    expect(messageOf(["bad", hostile, revoked, Symbol("s"), new Error("strange")])).toBe(
      "bad [object Object] [unprintable] Symbol(s) Error: strange",
    );
    expect(messageOf([revoked])).toBe("[unprintable]");
  });

  it("다른 창에서 만든 오류와 화면 요소를 알아본다", () => {
    const foreign = runInNewContext("new RangeError('other realm')") as Error;
    expect(foreign instanceof Error).toBe(false);

    expect(messageOf(["failed:", foreign])).toBe("failed: RangeError: other realm");
    expect(stackOf([foreign])).toBe(foreign.stack);
    // 화면 요소에는 프레임워크가 붙인 큰 내부 값이 달려 있다. 속을 읽지 않는다.
    const element = Object.assign(document.createElement("div"), { __fiber: { huge: "x" } });
    expect(messageOf([element, { target: element }])).toBe(
      '[object HTMLDivElement] {"target":[object HTMLDivElement]}',
    );
  });

  it("긴 문구를 상한에 맞춰 자르고 쪼개진 문자를 남기지 않는다", () => {
    const message = messageOf(["m".repeat(FRONTEND_LOG_MESSAGE_MAX_CHARS - 2) + "😀😀"]);

    expect(message.length).toBeLessThanOrEqual(FRONTEND_LOG_MESSAGE_MAX_CHARS);
    expect(message.endsWith("…")).toBe(true);
    expect(/[\uD800-\uDBFF]…$/.test(message)).toBe(false);
    // 이런 문자가 남으면 Rust가 요청 전체를 거절한다.
    expect(messageOf(["preview \uD83D cut, whole 😀"])).toBe("preview \uFFFD cut, whole 😀");
  });
});

describe("stackOf", () => {
  it("스택을 가진 첫 오류의 스택을 상한에 맞춰 돌려준다", () => {
    const plain = new Error("no stack");
    Object.defineProperty(plain, "stack", { value: 42 });
    const long = new Error("long");
    long.stack = "s".repeat(FRONTEND_LOG_STACK_MAX_CHARS + 500);
    const broken = new Error("cut");
    broken.stack = "at \uDE00 here";

    expect(stackOf(["text", { stack: "not an error" }, plain])).toBeUndefined();
    const clipped = stackOf([plain, long, broken]);
    expect(clipped).toHaveLength(FRONTEND_LOG_STACK_MAX_CHARS);
    expect(clipped?.endsWith("…")).toBe(true);
    expect(stackOf([broken])).toBe("at \uFFFD here");
  });

  it("스택을 읽다 던지는 오류는 건너뛴다", () => {
    const hostile = new Error("hostile");
    Object.defineProperty(hostile, "stack", {
      get(): never {
        throw new Error("stack getter");
      },
    });
    const next = new Error("next");

    expect(stackOf([hostile])).toBeUndefined();
    expect(stackOf([hostile, next])).toBe(next.stack);
  });
});

describe("keyOf", () => {
  it("숫자와 식별자만 다른 문구는 같은 문구로 본다", () => {
    const key = keyOf("warn", ["deadline exceeded by 12ms on terminal-pane-a1b2c3d4"]);

    expect(keyOf("warn", ["deadline exceeded by 7ms on terminal-pane-9f8e7d6c"])).toBe(key);
    expect(keyOf("warn", ["deadline exceeded by 7ms on terminal-pane-9f8e7d6c", 3])).not.toBe(key);
    // 숫자가 없는 낱말은 16진 글자로만 되어 있어도 낱말이다.
    expect(keyOf("warn", ["feed added"])).not.toBe(keyOf("warn", ["dead beef"]));
    // 수준이 다르면 다른 문구다.
    expect(keyOf("error", ["deadline exceeded by 12ms on terminal-pane-a1b2c3d4"])).not.toBe(key);
  });

  it("앞의 두 인자까지만 보고 각 인자는 앞부분만 본다", () => {
    const head = "h".repeat(FRONTEND_LOG_KEY_CHARS - 1);

    expect(keyOf("warn", [`${head}a-tail`])).toBe(keyOf("warn", [`${head}a-other`]));
    expect(keyOf("warn", [`${head}a`])).not.toBe(keyOf("warn", [`${head}b`]));
    expect(keyOf("warn", ["save failed:", "disk"])).not.toBe(
      keyOf("warn", ["save failed:", "network"]),
    );
    expect(keyOf("warn", ["save failed:", "disk", "one"])).toBe(
      keyOf("warn", ["save failed:", "disk", "two"]),
    );
  });

  it("오류는 이름과 문구로, 그 밖의 값은 종류로 구분한다", () => {
    const disk = keyOf("error", [new Error("disk full on volume 1")]);

    expect(keyOf("error", [new Error("disk full on volume 2")])).toBe(disk);
    expect(keyOf("error", [new Error("network down")])).not.toBe(disk);
    expect(keyOf("error", [new TypeError("disk full on volume 1")])).not.toBe(disk);
    expect(keyOf("error", ["save failed:", new Error("disk full on volume 1")])).not.toBe(
      keyOf("error", ["save failed:", new Error("network down")]),
    );
    expect(keyOf("warn", [{ a: 1 }])).toBe(keyOf("warn", [{ b: "other" }]));
    expect(keyOf("warn", [{ a: 1 }])).not.toBe(keyOf("warn", [[1]]));
  });

  it("속을 읽지 않고, 읽을 수 없는 값에서도 던지지 않는다", () => {
    let reads = 0;
    const counted = {
      get field() {
        reads += 1;
        return "read";
      },
    };
    const { proxy: revoked, revoke } = Proxy.revocable({}, {});
    revoke();
    const hostile = new Error("hostile");
    Object.defineProperty(hostile, "message", {
      get(): never {
        throw new Error("message getter");
      },
    });

    keyOf("warn", ["storm", counted]);
    expect(reads).toBe(0);
    expect(() => keyOf("warn", [revoked, hostile])).not.toThrow();
    expect(keyOf("warn", [revoked, hostile])).toBe(keyOf("warn", [revoked, hostile]));
  });

  it("아주 긴 문자열에서도 앞부분만 본다", () => {
    const big = "x".repeat(8 << 20);
    const started = performance.now();

    for (let index = 0; index < 1_000; index += 1) keyOf("warn", [big, big]);

    // 길이에 비례하면 초 단위가 걸린다.
    expect(performance.now() - started).toBeLessThan(500);
  });
});
