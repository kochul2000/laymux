// WebView의 오류와 경고를 앱의 진단 파일로 보낸다 (ADR-0412).
//
// 콘솔 호출마다 메인 스레드에서 돈다. 건너뛰는 호출은 값을 읽지 않고, 남기는 호출도
// 값의 크기와 상관없이 정해진 만큼만 읽는다.
import { invoke } from "@tauri-apps/api/core";

// Rust의 `FRONTEND_LOG_*` 상한과 같다.
export const FRONTEND_LOG_MESSAGE_MAX_CHARS = 1_000;
export const FRONTEND_LOG_STACK_MAX_CHARS = 2_000;
export const FRONTEND_LOG_WINDOW_MS = 60_000;
/** 같은 문구가 한 구간에 보내는 수. */
export const FRONTEND_LOG_PER_MESSAGE = 5;
/** 모든 문구가 한 구간에 보내는 수. */
export const FRONTEND_LOG_PER_WINDOW = 60;
/** 문구를 구분하는 앞부분의 길이. */
const KEY_CHARS = 200;
/** 값 하나를 문구로 바꿀 때 들르는 값의 수와 깊이. */
const DESCRIBE_MAX_VALUES = 100;
const DESCRIBE_MAX_DEPTH = 4;
/** 객체 안에 든 문자열 하나에서 남기는 길이. */
const DESCRIBE_STRING_CHARS = 200;
const UNPRINTABLE = "[unprintable]";
const SURROGATES = /[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g;

export type FrontendLogLevel = "error" | "warn" | "info";

export interface FrontendLogEntry {
  /** 이 사건을 잡은 시각. 늦게 닿으면 Rust가 그 차이를 남긴다. */
  atMs: number;
  level: FrontendLogLevel;
  message: string;
  stack?: string;
  /** 직전에 보낸 뒤로 보내지 않은 수. 같은 문구의 것과 구간 한도로 버린 것을 더한다. */
  suppressed?: number;
  /** 수명 주기 단계. Rust가 수명 주기 파일에도 남긴다. */
  lifecycle?: true;
}

export interface FrontendLog {
  /** 한도 안에서 남긴다. 콘솔과 전역 오류가 쓴다. */
  record: (level: FrontendLogLevel, parts: readonly unknown[], stack?: string) => void;
  /** 수명 주기 단계를 한도와 무관하게 남긴다. 드물게 일어나는 일에만 쓴다. */
  step: (level: FrontendLogLevel, parts: readonly unknown[]) => void;
}

export interface FrontendLogClock {
  /** 기록에 싣는 시각. */
  now: () => number;
  /** 구간을 재는 시계. 시스템 시각이 바뀌어도 뒤로 가지 않는다. */
  ticks: () => number;
}

type Send = (entry: FrontendLogEntry) => Promise<unknown>;

function kindOf(value: unknown): string {
  try {
    return Object.prototype.toString.call(value);
  } catch {
    return UNPRINTABLE;
  }
}

/** 다른 창에서 온 값과 취소된 Proxy에서도 던지지 않는다. */
function isError(value: unknown): value is Error {
  try {
    return value instanceof Error || kindOf(value) === "[object Error]";
  } catch {
    return false;
  }
}

/** 예산 안에서 값을 JSON에 가까운 문구로 바꾼다. */
function render(
  value: unknown,
  depth: number,
  budget: { left: number },
  seen: Set<object>,
): string {
  budget.left -= 1;
  if (value === null) return "null";
  if (typeof value === "string") {
    const short = value.length > DESCRIBE_STRING_CHARS;
    return JSON.stringify(short ? `${value.slice(0, DESCRIBE_STRING_CHARS)}…` : value);
  }
  if (typeof value === "function") return "[Function]";
  if (typeof value === "symbol") return value.toString();
  if (typeof value !== "object") return String(value);
  // 바이트 묶음은 크기만 남긴다. 터미널 입출력이 들어 있을 수 있다.
  if (ArrayBuffer.isView(value)) return `[${kindOf(value).slice(8, -1)}(${value.byteLength})]`;
  const kind = kindOf(value);
  if (kind === "[object ArrayBuffer]" || kind === "[object SharedArrayBuffer]") {
    return `[${kind.slice(8, -1)}(${(value as ArrayBuffer).byteLength})]`;
  }
  if (isError(value)) return `${String(value.name)}: ${String(value.message)}`;
  // DOM 노드에는 프레임워크가 붙인 큰 내부 값이 달려 있다.
  if (typeof Node !== "undefined" && value instanceof Node) return kind;
  if (depth >= DESCRIBE_MAX_DEPTH || seen.has(value)) return kind;
  seen.add(value);
  if (Array.isArray(value)) {
    const items: string[] = [];
    for (let index = 0; index < value.length; index += 1) {
      if (budget.left <= 0) {
        items.push("…");
        break;
      }
      items.push(render(value[index], depth + 1, budget, seen));
    }
    return `[${items.join(",")}]`;
  }
  // 키 목록은 통째로 만들어진다. 키가 아주 많은 객체는 그만큼 든다.
  const keys = Object.keys(value);
  const prototype: unknown = Object.getPrototypeOf(value);
  // 자기 속성이 없는 Map·Set·Date 같은 값은 종류가 더 많이 알려 준다.
  if (keys.length === 0 && prototype !== Object.prototype && prototype !== null) return kind;
  const fields: string[] = [];
  for (const key of keys) {
    if (budget.left <= 0) {
      fields.push("…");
      break;
    }
    const field = (value as Record<string, unknown>)[key];
    fields.push(`${JSON.stringify(key)}:${render(field, depth + 1, budget, seen)}`);
  }
  return `{${fields.join(",")}}`;
}

/** 콘솔에 넘긴 값 하나를 문구로 바꾼다. */
function describe(value: unknown): string {
  try {
    if (typeof value === "string") return value.slice(0, FRONTEND_LOG_MESSAGE_MAX_CHARS + 1);
    return render(value, 0, { left: DESCRIBE_MAX_VALUES }, new Set());
  } catch {
    return kindOf(value);
  }
}

function compose(parts: readonly unknown[]): string {
  let message = "";
  for (const part of parts) {
    if (message.length > FRONTEND_LOG_MESSAGE_MAX_CHARS) break;
    message += (message ? " " : "") + describe(part);
  }
  return message;
}

/**
 * 한도를 함께 쓰는 문구의 이름. 값을 읽지 않고 첫 인자만 본다.
 *
 * 숫자는 지운다. `exceeded by 12ms`와 `exceeded by 13ms`는 같은 문구다.
 */
function keyOf(level: FrontendLogLevel, parts: readonly unknown[]): string {
  const first = parts[0];
  let head: string;
  if (typeof first === "string") head = first;
  else if (isError(first)) head = `${String(first.name)}: ${String(first.message)}`;
  else head = kindOf(first);
  return `${level}:${head.slice(0, KEY_CHARS).replace(/\d+/g, "#")}`;
}

/** 짝 없는 대리 문자가 남으면 Rust가 요청 전체를 거절한다. */
function wellFormed(text: string): string {
  return text.replace(SURROGATES, (match) => (match.length === 2 ? match : "\uFFFD"));
}

function clip(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const kept = text.slice(0, maxChars - 1);
  // 대리 쌍의 앞쪽 절반만 남기지 않는다.
  return `${/[\uD800-\uDBFF]$/.test(kept) ? kept.slice(0, -1) : kept}…`;
}

function stackOf(parts: readonly unknown[]): string | undefined {
  for (const part of parts) {
    if (isError(part) && typeof part.stack === "string" && part.stack) return part.stack;
  }
  return undefined;
}

interface MessageState {
  sent: number;
  suppressed: number;
  /** 건너뛴 수를 들고 구간을 한 번 넘겼다. */
  carried: boolean;
}

const SYSTEM_CLOCK: FrontendLogClock = {
  now: () => Date.now(),
  ticks: () => performance.now(),
};

export function createFrontendLog(send: Send, clock: FrontendLogClock = SYSTEM_CLOCK): FrontendLog {
  // 새 문구는 보낼 수 있을 때만 들어오므로 크기가 구간 한도의 두 배를 넘지 않는다.
  const messages = new Map<string, MessageState>();
  let windowStart = clock.ticks();
  let sentInWindow = 0;
  /** 문구를 붙이지 못하고 버린 수. 다음에 보내는 기록이 싣는다. */
  let dropped = 0;
  let sending = false;

  function startWindow(at: number) {
    windowStart = at;
    sentInWindow = 0;
    for (const [key, state] of messages) {
      if (state.suppressed > 0 && !state.carried) {
        // 그 문구가 다음 구간에 다시 나오면 건너뛴 수를 그 줄에 싣는다.
        state.sent = 0;
        state.carried = true;
        continue;
      }
      dropped += state.suppressed;
      messages.delete(key);
    }
  }

  function build(
    level: FrontendLogLevel,
    parts: readonly unknown[],
    stack: string | undefined,
  ): FrontendLogEntry {
    const message = clip(wellFormed(compose(parts)), FRONTEND_LOG_MESSAGE_MAX_CHARS);
    const entry: FrontendLogEntry = { atMs: clock.now(), level, message };
    if (stack) entry.stack = clip(wellFormed(stack), FRONTEND_LOG_STACK_MAX_CHARS);
    return entry;
  }

  function deliver(entry: FrontendLogEntry) {
    sending = true;
    try {
      // 전송 실패는 남길 곳이 없다.
      void send(entry).catch(() => {});
    } catch {
      // 위와 같다.
    } finally {
      sending = false;
    }
  }

  function limited(level: FrontendLogLevel, parts: readonly unknown[], stack?: string) {
    const tick = clock.ticks();
    if (tick - windowStart >= FRONTEND_LOG_WINDOW_MS) startWindow(tick);
    if (sentInWindow >= FRONTEND_LOG_PER_WINDOW) {
      dropped += 1;
      return;
    }
    const key = keyOf(level, parts);
    let state = messages.get(key);
    if (!state) {
      state = { sent: 0, suppressed: 0, carried: false };
      messages.set(key, state);
    }
    if (state.sent >= FRONTEND_LOG_PER_MESSAGE) {
      state.suppressed += 1;
      return;
    }
    // 스택은 같은 문구의 구간 첫 건에만 싣는다. 반복되는 오류는 스택이 같다.
    const trace = state.sent === 0 ? (stack ?? stackOf(parts)) : undefined;
    const entry = build(level, parts, trace);
    state.sent += 1;
    sentInWindow += 1;
    const suppressed = state.suppressed + dropped;
    if (suppressed > 0) entry.suppressed = suppressed;
    state.suppressed = 0;
    state.carried = false;
    dropped = 0;
    deliver(entry);
  }

  // 기록은 호출자의 흐름을 바꾸지 않는다. 읽을 수 없는 값은 그 기록만 잃는다.
  // 전송이 찍은 콘솔 출력을 다시 보내면 전송이 자기 자신을 부른다.
  return {
    record(level, parts, stack) {
      if (sending) return;
      try {
        limited(level, parts, stack);
      } catch {
        // 남길 곳이 없다.
      }
    },
    step(level, parts) {
      if (sending) return;
      try {
        deliver({ ...build(level, parts, stackOf(parts)), lifecycle: true });
      } catch {
        // 남길 곳이 없다.
      }
    },
  };
}

const appLog = createFrontendLog((entry) => invoke("record_frontend_log", { entry }));

/**
 * 수명 주기의 프론트 쪽 단계와 실패 사유를 남긴다.
 *
 * 콘솔의 한도를 함께 쓰지 않는다. 경고가 쏟아진 뒤의 종료 단계가 버려지면 안 된다.
 */
export function logLifecycle(level: FrontendLogLevel, message: string, error?: unknown): void {
  appLog.step(level, error === undefined ? [message] : [message, error]);
}

interface ErrorLike {
  message?: string;
  error?: unknown;
  filename?: string;
  lineno?: number;
  colno?: number;
}

/**
 * 처리되지 않은 오류와 `console.error`·`console.warn`을 진단 파일로 보낸다.
 * console 출력은 그대로 둔다. 돌려준 함수가 설치를 되돌린다.
 */
export function installFrontendLog(
  target: Pick<EventTarget, "addEventListener" | "removeEventListener"> = window,
  sink: Pick<Console, "error" | "warn"> = console,
  log: FrontendLog = appLog,
): () => void {
  // 기록의 실패가 호출자의 흐름을 바꾸지 않게 한다.
  const record: FrontendLog["record"] = (level, parts, stack) => {
    try {
      log.record(level, parts, stack);
    } catch {
      // 남길 곳이 없다.
    }
  };
  const onError = (event: Event) => {
    const { message, error, filename, lineno, colno } = event as ErrorLike;
    const thrown = error instanceof Error ? error : undefined;
    record(
      "error",
      [message || describe(error)],
      stackOf([thrown]) ?? (filename ? `${filename}:${lineno ?? 0}:${colno ?? 0}` : undefined),
    );
  };
  const onRejection = (event: Event) => {
    const reason = (event as { reason?: unknown }).reason;
    // 사유를 첫 문구에 넣어야 서로 다른 거부를 따로 센다.
    record("error", [`Unhandled rejection: ${describe(reason)}`], stackOf([reason]));
  };
  const original = { error: sink.error, warn: sink.warn };
  sink.error = (...parts: unknown[]) => {
    original.error.apply(sink, parts);
    record("error", parts);
  };
  sink.warn = (...parts: unknown[]) => {
    original.warn.apply(sink, parts);
    record("warn", parts);
  };
  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onRejection);
  return () => {
    sink.error = original.error;
    sink.warn = original.warn;
    target.removeEventListener("error", onError);
    target.removeEventListener("unhandledrejection", onRejection);
  };
}
