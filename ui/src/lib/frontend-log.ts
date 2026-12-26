// WebView의 오류와 경고를 앱의 진단 파일로 보낸다 (ADR-0412).
//
// 콘솔 호출마다 메인 스레드에서 돈다. 구간의 한도를 다 쓴 뒤의 호출은 값을 읽지 않는다.
// 그 전의 호출도 앞의 두 인자의 종류와 앞부분만 보고 보낼지를 정한다.
import { invoke } from "@tauri-apps/api/core";
import { clipStack, hashOf, keyOf, messageOf, stackOf } from "./frontend-log-text";

export const FRONTEND_LOG_WINDOW_MS = 60_000;
/** 같은 문구가 한 구간에 보내는 수. */
export const FRONTEND_LOG_PER_MESSAGE = 5;
/** 모든 문구가 한 구간에 보내는 수. */
export const FRONTEND_LOG_PER_WINDOW = 60;

export type FrontendLogLevel = "error" | "warn" | "info";

export interface FrontendLogEntry {
  /** 이 사건을 잡은 시각. 늦게 닿으면 Rust가 그 차이를 남긴다. */
  atMs: number;
  level: FrontendLogLevel;
  message: string;
  stack?: string;
  /**
   * 직전에 보낸 뒤로 보내지 않은 수. 같은 문구의 것, 구간 한도로 버린 것, 기록을 만드는
   * 동안 찍힌 것을 더한다.
   */
  suppressed?: number;
  /** 그 가운데 가장 이른 것의 시각. */
  suppressedSinceMs?: number;
  /** 수명 주기 단계. Rust가 수명 주기 파일에도 남긴다. */
  lifecycle?: true;
}

/** 문구에 넣지 않는 출처. */
export interface FrontendLogOrigin {
  /** 던져진 값. 스택을 여기서 먼저 찾는다. */
  thrown?: unknown;
  /** 스택이 없을 때 대신 싣는 위치. */
  location?: string;
}

export interface FrontendLog {
  /** 한도 안에서 남긴다. 콘솔과 전역 오류가 쓴다. */
  record: (level: FrontendLogLevel, parts: readonly unknown[], origin?: FrontendLogOrigin) => void;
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

/** 보내지 않은 기록의 수와 그 가운데 가장 이른 것의 시각. */
interface Skipped {
  count: number;
  sinceMs: number;
}

function add(total: Skipped, count: number, sinceMs: number): void {
  if (count === 0) return;
  total.sinceMs = total.count === 0 ? sinceMs : Math.min(total.sinceMs, sinceMs);
  total.count += count;
}

/** `from`을 `total`에 더하고 비운다. */
function move(total: Skipped, from: Skipped): void {
  add(total, from.count, from.sinceMs);
  from.count = 0;
}

interface MessageState {
  sent: number;
  skipped: Skipped;
  /** 건너뛴 수를 들고 구간을 한 번 넘겼다. */
  carried: boolean;
  /** 이 구간에 마지막으로 실은 스택. 없으면 0이다. */
  stack: number;
}

const SYSTEM_CLOCK: FrontendLogClock = {
  now: () => Date.now(),
  ticks: () => performance.now(),
};

export function createFrontendLog(send: Send, clock: FrontendLogClock = SYSTEM_CLOCK): FrontendLog {
  // 새 문구는 보낼 수 있을 때만 들어오므로 크기가 구간 한도의 두 배를 넘지 않는다.
  const messages = new Map<number, MessageState>();
  let windowStart = clock.ticks();
  let sentInWindow = 0;
  /** 문구를 붙이지 못하고 버린 것. 다음에 보내는 기록이 싣는다. */
  const dropped: Skipped = { count: 0, sinceMs: 0 };
  /** 기록을 만드는 중이다. 그동안 값이나 전송이 찍은 콘솔 출력은 세기만 한다. */
  let busy = false;

  function startWindow(at: number) {
    windowStart = at;
    sentInWindow = 0;
    for (const [key, state] of messages) {
      if (state.skipped.count > 0 && !state.carried) {
        // 그 문구가 다음 구간에 다시 나오면 건너뛴 수를 그 줄에 싣는다.
        state.sent = 0;
        state.stack = 0;
        state.carried = true;
        continue;
      }
      move(dropped, state.skipped);
      messages.delete(key);
    }
  }

  /** 문구 없이 버린 수를 기록에 싣고 비운다. */
  function attachDropped(entry: FrontendLogEntry) {
    if (dropped.count === 0) return;
    entry.suppressed = dropped.count;
    entry.suppressedSinceMs = dropped.sinceMs;
    dropped.count = 0;
  }

  function deliver(entry: FrontendLogEntry) {
    try {
      // 전송 실패는 남길 곳이 없다.
      void send(entry).catch(() => {});
    } catch {
      // 위와 같다.
    }
  }

  function limited(level: FrontendLogLevel, parts: readonly unknown[], origin?: FrontendLogOrigin) {
    const tick = clock.ticks();
    if (tick - windowStart >= FRONTEND_LOG_WINDOW_MS) startWindow(tick);
    if (sentInWindow >= FRONTEND_LOG_PER_WINDOW) {
      add(dropped, 1, clock.now());
      return;
    }
    const key = keyOf(level, parts);
    let state = messages.get(key);
    if (!state) {
      state = { sent: 0, skipped: { count: 0, sinceMs: 0 }, carried: false, stack: 0 };
      messages.set(key, state);
    }
    if (state.sent >= FRONTEND_LOG_PER_MESSAGE) {
      add(state.skipped, 1, clock.now());
      return;
    }
    // 값을 읽기 전에 센다. 값을 읽다 실패해도 한도는 쓴 것이다.
    state.sent += 1;
    sentInWindow += 1;
    const entry: FrontendLogEntry = { atMs: clock.now(), level, message: messageOf(parts) };
    const stack =
      stackOf([origin?.thrown]) ??
      stackOf(parts) ??
      (origin?.location ? clipStack(origin.location) : undefined);
    if (stack) {
      // 스택은 이 문구가 이 구간에 실은 직전 스택과 다를 때만 싣는다. 반복되는 오류는 스택이 같다.
      const mark = hashOf(stack);
      if (mark !== state.stack) entry.stack = stack;
      state.stack = mark;
    }
    move(dropped, state.skipped);
    state.carried = false;
    attachDropped(entry);
    deliver(entry);
  }

  function unlimited(level: FrontendLogLevel, parts: readonly unknown[]) {
    const entry: FrontendLogEntry = {
      atMs: clock.now(),
      level,
      message: messageOf(parts),
      lifecycle: true,
    };
    const stack = stackOf(parts);
    if (stack) entry.stack = stack;
    // 종료 단계가 마지막 기록일 수 있다. 아직 싣지 못한 수를 모두 싣는다.
    for (const state of messages.values()) move(dropped, state.skipped);
    attachDropped(entry);
    deliver(entry);
  }

  // 기록은 호출자의 흐름을 바꾸지 않는다. 읽을 수 없는 값은 그 기록만 잃는다.
  function guarded(run: () => void) {
    if (busy) {
      // 값을 읽거나 전송하다 찍힌 콘솔 출력이다. 보내면 기록이 자기 자신을 부른다.
      add(dropped, 1, clock.now());
      return;
    }
    busy = true;
    try {
      run();
    } catch {
      // 남길 곳이 없다.
    } finally {
      busy = false;
    }
  }

  return {
    record: (level, parts, origin) => guarded(() => limited(level, parts, origin)),
    step: (level, parts) => guarded(() => unlimited(level, parts)),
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
  let installed = true;
  // 기록의 실패가 호출자의 흐름을 바꾸지 않게 한다. 값은 기록기 안에서만 읽는다.
  const record: FrontendLog["record"] = (level, parts, origin) => {
    if (!installed) return;
    try {
      log.record(level, parts, origin);
    } catch {
      // 남길 곳이 없다.
    }
  };
  const onError = (event: Event) => {
    const { message, error, filename, lineno, colno } = event as ErrorLike;
    record("error", [message || error], {
      thrown: error,
      location: filename ? `${filename}:${lineno ?? 0}:${colno ?? 0}` : undefined,
    });
  };
  const onRejection = (event: Event) => {
    // 사유를 둘째 인자로 넘긴다. 서로 다른 거부를 따로 세고, 건너뛸 거부는 읽지 않는다.
    record("error", ["Unhandled rejection:", (event as { reason?: unknown }).reason]);
  };
  const original = { error: sink.error, warn: sink.warn };
  const wrapped = {
    error: (...parts: unknown[]) => {
      original.error.apply(sink, parts);
      record("error", parts);
    },
    warn: (...parts: unknown[]) => {
      original.warn.apply(sink, parts);
      record("warn", parts);
    },
  };
  sink.error = wrapped.error;
  sink.warn = wrapped.warn;
  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onRejection);
  return () => {
    installed = false;
    // 그 위에 다른 래퍼가 올라가 있으면 두고 간다. 되돌리면 그 래퍼까지 사라진다.
    if (sink.error === wrapped.error) sink.error = original.error;
    if (sink.warn === wrapped.warn) sink.warn = original.warn;
    target.removeEventListener("error", onError);
    target.removeEventListener("unhandledrejection", onRejection);
  };
}
