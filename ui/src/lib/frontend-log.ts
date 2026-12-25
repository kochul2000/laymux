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
/** 한 구간에 따로 세는 문구의 수. 넘는 문구는 한 묶음으로 센다. */
const MAX_TRACKED_MESSAGES = 200;
const UNTRACKED = "\u0000untracked";
const KEY_CHARS = 200;

export type FrontendLogLevel = "error" | "warn" | "info";

export interface FrontendLogEntry {
  /** 이 사건을 잡은 시각. 늦게 닿으면 Rust가 그 차이를 남긴다. */
  atMs: number;
  level: FrontendLogLevel;
  message: string;
  stack?: string;
  /** 직전에 보낸 뒤로 같은 문구를 보내지 않은 수. */
  suppressed?: number;
}

export interface FrontendLog {
  record: (level: FrontendLogLevel, parts: readonly unknown[], stack?: string) => void;
}

type Send = (entry: FrontendLogEntry) => Promise<unknown>;

function describe(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  try {
    const json = JSON.stringify(value);
    if (json !== undefined) return json;
  } catch {
    // 순환 참조와 BigInt는 JSON으로 바꿀 수 없다.
  }
  return String(value);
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

export function createFrontendLog(send: Send, now: () => number = Date.now): FrontendLog {
  const messages = new Map<string, { sent: number; suppressed: number }>();
  let windowStart = now();
  let sentInWindow = 0;

  return {
    record(level, parts, stack = stackOf(parts)) {
      const at = now();
      if (at - windowStart >= FRONTEND_LOG_WINDOW_MS) {
        windowStart = at;
        sentInWindow = 0;
        for (const [key, state] of messages) {
          // 건너뛴 수는 그 문구가 다시 나올 때 싣는다.
          if (state.suppressed === 0) messages.delete(key);
          else state.sent = 0;
        }
      }
      const message = clip(parts.map(describe).join(" "), FRONTEND_LOG_MESSAGE_MAX_CHARS);
      const exact = `${level}:${message.slice(0, KEY_CHARS)}`;
      const key = messages.has(exact) || messages.size < MAX_TRACKED_MESSAGES ? exact : UNTRACKED;
      let state = messages.get(key);
      if (!state) {
        state = { sent: 0, suppressed: 0 };
        messages.set(key, state);
      }
      if (state.sent >= FRONTEND_LOG_PER_MESSAGE || sentInWindow >= FRONTEND_LOG_PER_WINDOW) {
        state.suppressed += 1;
        return;
      }
      state.sent += 1;
      sentInWindow += 1;
      const entry: FrontendLogEntry = { atMs: at, level, message };
      if (stack) entry.stack = clip(stack, FRONTEND_LOG_STACK_MAX_CHARS);
      if (state.suppressed > 0) entry.suppressed = state.suppressed;
      state.suppressed = 0;
      // 전송 실패를 다시 기록하면 실패가 자기 자신을 부른다.
      try {
        void send(entry).catch(() => {});
      } catch {
        // 남길 곳이 없다.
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
