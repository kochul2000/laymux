/**
 * ADR-0411. 세션 체크포인트와 업데이트 준비가 기다리는 모든 응답에는 기한이 있다.
 * 기한이 지나면 프론트가 먼저 포기하고, 응답하지 않은 단계의 이름을 남긴다.
 */
import { invoke } from "@tauri-apps/api/core";

/** 한 번의 저장·준비가 거치는 응답 대기 지점. 오류 문구와 진단에 그대로 쓰인다. */
export type CheckpointStage =
  | "receipt"
  | "cwd"
  | "attribution"
  | "settings"
  | "session"
  | "receiptCommit"
  | "outputs"
  | "progress"
  | "cleanup"
  | "display";

/**
 * 단계 하나가 응답을 기다리는 한도. 정상 응답은 수 ms~1초 안쪽이다.
 * Rust 요청 기한(일반 20초, 업데이트 40초)보다 짧아야 한 단계가 멈춰도
 * 같은 요청 안에서 저하 저장이나 이름 붙은 실패로 끝난다.
 */
export const CHECKPOINT_STAGE_TIMEOUT_MS = 10_000;

/**
 * 포기한 호출의 응답을 기다려 주는 첫 한도. 그 안에는 같은 호출을 다시 보내지 않는다.
 * 느린 백엔드에 같은 일을 겹쳐 시키지 않고, 늦게 도착한 옛 쓰기가 새 쓰기를 덮지 않게 한다.
 * 한도가 지나도 응답이 없으면 잃어버린 호출로 보고 한 번 다시 보낸다.
 */
export const CHECKPOINT_UNANSWERED_HOLD_MS = 60_000;
/** 다시 보낸 호출도 응답이 없으면 한도를 두 배씩 늘린다. 멈춘 백엔드에 호출이 쌓이지 않는다. */
const CHECKPOINT_UNANSWERED_HOLD_MAX_MS = 30 * 60_000;

/**
 * 응답을 받지 못하고 대기가 끝난 방식.
 * - `expired`: 기한까지 응답이 없었다.
 * - `unanswered`: 앞서 포기한 호출이 아직 응답하지 않아 이번에는 보내지 않았다.
 * - `dropped`: 결과가 더는 쓰이지 않아 기한 전에 대기를 끝냈다.
 */
type WaitEnd = "expired" | "unanswered" | "dropped";

export class CheckpointStageTimeoutError extends Error {
  readonly stage: CheckpointStage;

  constructor(stage: CheckpointStage, waitedMs: number, target?: string, end: WaitEnd = "expired") {
    const subject = `session checkpoint stage "${stage}"${target === undefined ? "" : ` (${target})`}`;
    const waited = Math.floor(waitedMs / 1000);
    super(
      end === "expired"
        ? `${subject} did not respond within ${Math.round(waitedMs / 1000)}s`
        : end === "unanswered"
          ? `${subject} is still unanswered after ${waited}s`
          : `${subject} was dropped after ${waited}s`,
    );
    this.name = "CheckpointStageTimeoutError";
    this.stage = stage;
  }
}

interface Wait {
  stage: CheckpointStage;
  since: number;
}

// 포기한 호출도 실제로 끝날 때까지 남긴다. 무엇이 아직 응답하지 않았는지가 진단의 핵심이다.
const waits = new Set<Wait>();

interface Abandoned {
  since: number;
  hold: number;
}

// 대기를 포기했고 아직 응답하지 않은 호출. 키는 단계 또는 "단계:대상".
const abandoned = new Map<string, Abandoned>();

/**
 * 기한을 넘긴 단계와 그 뒤의 늦은 응답을 진단 파일에 남긴다. 저하 저장으로 요청이
 * 성공해도 무엇이 얼마나 느렸는지는 남아야 한다. 기록의 응답은 기다리지 않는다.
 */
function recordStage(wait: Wait, outcome: "unanswered" | "lateOk" | "lateError"): void {
  const event = { stage: wait.stage, outcome, elapsedMs: Date.now() - wait.since };
  void Promise.resolve()
    .then(() => invoke("record_checkpoint_stage", { event }))
    .catch(() => {});
}

/** 백엔드 호출 한 건의 대기에만 있는 것. */
interface Call {
  /** 대기를 포기하는 순간 한 번 불린다. 응답 전 재호출을 막는다. */
  abandon: () => void;
  /** 중단되면 기한 전에 대기를 끝낸다. */
  drop?: AbortSignal;
}

function waitWithin<T>(
  stage: CheckpointStage,
  work: Promise<T>,
  timeoutMs: number,
  target?: string,
  call?: Call,
): Promise<T> {
  const wait: Wait = { stage, since: Date.now() };
  waits.add(wait);
  return new Promise<T>((resolve, reject) => {
    let overdue = false;
    let ended = false;
    const end = (error: CheckpointStageTimeoutError) => {
      if (ended) return;
      ended = true;
      call?.abandon();
      reject(error);
    };
    const drop = () =>
      end(new CheckpointStageTimeoutError(stage, Date.now() - wait.since, target, "dropped"));
    call?.drop?.addEventListener("abort", drop, { once: true });
    // 대기를 일찍 끝냈어도 타이머는 남긴다. 기한을 넘긴 호출은 이유와 무관하게 기록한다.
    const timer = setTimeout(() => {
      overdue = true;
      recordStage(wait, "unanswered");
      end(new CheckpointStageTimeoutError(stage, timeoutMs, target));
    }, timeoutMs);
    const answered = () => {
      clearTimeout(timer);
      waits.delete(wait);
      call?.drop?.removeEventListener("abort", drop);
    };
    work.then(
      (value) => {
        answered();
        if (overdue) recordStage(wait, "lateOk");
        resolve(value);
      },
      (error: unknown) => {
        answered();
        if (overdue) recordStage(wait, "lateError");
        reject(error);
      },
    );
  });
}

/**
 * 이미 시작한 작업을 기한 안에서만 기다린다. 기한이 지나도 작업을 취소하지는 못한다.
 * 여러 호출을 묶은 대기나 다시 보내도 쌓이지 않는 호출에 쓴다. IPC 한 건은 `callStage`.
 */
export function withStageDeadline<T>(
  stage: CheckpointStage,
  work: T | PromiseLike<T>,
  timeoutMs = CHECKPOINT_STAGE_TIMEOUT_MS,
): Promise<T> {
  return waitWithin(stage, Promise.resolve(work), timeoutMs);
}

/**
 * 백엔드 호출 한 건을 보내고 기한 안에서만 기다린다. 같은 단계(와 대상)의 앞선 호출이
 * 포기된 뒤 아직 응답하지 않았으면 새 호출을 보내지 않고 바로 실패한다.
 *
 * `drop`은 결과가 더는 쓰이지 않을 때 호출자가 중단하는 신호다. 중단되면 기한 전에
 * 대기를 끝내고, 이미 중단됐으면 호출도 보내지 않는다.
 */
export function callStage<T>(
  stage: CheckpointStage,
  start: () => T | PromiseLike<T>,
  target?: string,
  drop?: AbortSignal,
): Promise<T> {
  const key = target === undefined ? stage : `${stage}:${target}`;
  const held = abandoned.get(key);
  const since = Date.now();
  if (held && since - held.since < held.hold) {
    return Promise.reject(
      new CheckpointStageTimeoutError(stage, since - held.since, target, "unanswered"),
    );
  }
  if (drop?.aborted) {
    return Promise.reject(new CheckpointStageTimeoutError(stage, 0, target, "dropped"));
  }
  let work: Promise<T>;
  try {
    work = Promise.resolve(start());
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
  return waitWithin(stage, work, CHECKPOINT_STAGE_TIMEOUT_MS, target, {
    drop,
    abandon: () => {
      const entry: Abandoned = {
        since,
        hold: held
          ? Math.min(held.hold * 2, CHECKPOINT_UNANSWERED_HOLD_MAX_MS)
          : CHECKPOINT_UNANSWERED_HOLD_MS,
      };
      abandoned.set(key, entry);
      const forget = () => {
        if (abandoned.get(key) === entry) abandoned.delete(key);
      };
      void work.then(forget, forget);
    },
  });
}

/** 아직 응답하지 않은 단계를 오래된 순서로 나열한다. 없으면 빈 문자열. */
export function describeCheckpointWaits(now = Date.now()): string {
  return [...waits]
    .sort((left, right) => left.since - right.since)
    .map((wait) => `${wait.stage} ${Math.floor((now - wait.since) / 1000)}s`)
    .join(", ");
}

/** 테스트 전용: 끝나지 않는 모의 호출이 다음 테스트의 진단과 보류에 섞이지 않게 한다. */
export function _resetCheckpointWaits(): void {
  waits.clear();
  abandoned.clear();
}
