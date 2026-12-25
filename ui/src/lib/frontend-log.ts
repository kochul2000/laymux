// WebView의 오류와 경고를 앱의 진단 파일로 보낸다 (ADR-0412).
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
/** 값 하나를 문구로 바꿀 때 훑는 노드의 수. 넘으면 종류만 남긴다. */
const DESCRIBE_MAX_NODES = 200;

export type FrontendLogLevel = "error" | "warn" | "info";

export interface FrontendLogEntry {
  /** 이 사건을 잡은 시각. 늦게 닿으면 Rust가 그 차이를 남긴다. */
  atMs: number;
  level: FrontendLogLevel;
  message: string;
  stack?: string;
  /** 직전에 보낸 뒤로 보내지 않은 수. 같은 문구의 것과 구간 한도로 버린 것을 더한다. */
  suppressed?: number;
}

export interface FrontendLog {
  record: (level: FrontendLogLevel, parts: readonly unknown[], stack?: string) => void;
}

type Send = (entry: FrontendLogEntry) => Promise<unknown>;

class TooLarge extends Error {}

/** 콘솔에 넘긴 값 하나를 문구로 바꾼다. 값의 크기와 상관없이 정해진 만큼만 일한다. */
function describe(value: unknown): string {
  if (typeof value === "string") return value.slice(0, FRONTEND_LOG_MESSAGE_MAX_CHARS + 1);
  try {
    if (value instanceof Error) return `${value.name}: ${value.message}`;
    if (typeof value !== "object" && typeof value !== "function") return String(value);
    let visited = 0;
    const json = JSON.stringify(value, (_key, nested: unknown) => {
      visited += 1;
      if (visited > DESCRIBE_MAX_NODES) throw new TooLarge();
      return nested;
    });
    if (json !== undefined) return json;
  } catch {
    // 순환 참조, 던지는 접근자, 큰 값은 종류만 남긴다.
  }
  return Object.prototype.toString.call(value);
}

function clip(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const kept = text.slice(0, maxChars - 1);
  // 대리 쌍의 앞쪽 절반만 남기지 않는다.
  return `${/[\uD800-\uDBFF]$/.test(kept) ? kept.slice(0, -1) : kept}…`;
}

function stackOf(parts: readonly unknown[]): string | undefined {
  for (const part of parts) {
    if (part instanceof Error && part.stack) return part.stack;
  }
  return undefined;
}

interface MessageState {
  sent: number;
  suppressed: number;
  /** 건너뛴 수를 들고 구간을 한 번 넘겼다. */
  carried: boolean;
}

export function createFrontendLog(send: Send, now: () => number = Date.now): FrontendLog {
  // 새 문구는 보낼 수 있을 때만 들어오므로 크기가 구간 한도의 두 배를 넘지 않는다.
  const messages = new Map<string, MessageState>();
  let windowStart = now();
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

  return {
    record(level, parts, stack) {
      // 전송이 찍은 콘솔 출력을 다시 보내면 전송이 자기 자신을 부른다.
      if (sending) return;
      const at = now();
      if (at - windowStart >= FRONTEND_LOG_WINDOW_MS) startWindow(at);
      if (sentInWindow >= FRONTEND_LOG_PER_WINDOW) {
        // 보낼 수 없는 구간에서는 문구를 만들지 않는다.
        dropped += 1;
        return;
      }
      const message = clip(parts.map(describe).join(" "), FRONTEND_LOG_MESSAGE_MAX_CHARS);
      const key = `${level}:${message.slice(0, KEY_CHARS)}`;
      let state = messages.get(key);
      if (!state) {
        state = { sent: 0, suppressed: 0, carried: false };
        messages.set(key, state);
      }
      if (state.sent >= FRONTEND_LOG_PER_MESSAGE) {
        state.suppressed += 1;
        return;
      }
      state.sent += 1;
      sentInWindow += 1;
      const entry: FrontendLogEntry = { atMs: at, level, message };
      const trace = stack ?? stackOf(parts);
      if (trace) entry.stack = clip(trace, FRONTEND_LOG_STACK_MAX_CHARS);
      const suppressed = state.suppressed + dropped;
      if (suppressed > 0) entry.suppressed = suppressed;
      state.suppressed = 0;
      state.carried = false;
      dropped = 0;
      sending = true;
      try {
        // 전송 실패는 남길 곳이 없다.
        void send(entry).catch(() => {});
      } catch {
        // 위와 같다.
      } finally {
        sending = false;
      }
    },
  };
}

const appLog = createFrontendLog((entry) => invoke("record_frontend_log", { entry }));

/** 수명 주기의 프론트 쪽 단계와 실패 사유를 남긴다. */
export function logFrontend(level: FrontendLogLevel, message: string, error?: unknown): void {
  appLog.record(level, error === undefined ? [message] : [message, error]);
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
      thrown?.stack ?? (filename ? `${filename}:${lineno ?? 0}:${colno ?? 0}` : undefined),
    );
  };
  const onRejection = (event: Event) => {
    record("error", ["Unhandled rejection:", (event as { reason?: unknown }).reason]);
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
