import { invoke } from "@tauri-apps/api/core";
import type { ExitProgress } from "./lifecycle-progress";

export const closeActions = {
  geometry: ["창 위치 저장", "Saving window position"],
  reuse: ["저장된 복원 정보 재사용", "Reusing saved sessions"],
  partial: ["확인된 세션부터 저장", "Saving verified sessions"],
  save: ["세션 저장 준비", "Preparing to save sessions"],
  observe: ["터미널별 대화 확인", "Identifying terminal sessions"],
  recheck: ["대화 변경 여부 재확인", "Rechecking terminal sessions"],
  write: ["복원 정보 기록", "Writing restore data"],
  complete: ["저장 결과 확인", "Checking saved sessions"],
  interrupting: ["종료 신호 전달", "Sending interrupts"],
  settling: ["마지막 출력 대기", "Waiting for final output"],
  caching: ["터미널 기록 저장", "Saving terminal history"],
  closing: ["터미널 닫기", "Closing terminals"],
  close: ["창 닫기", "Closing window"],
} as const;
type Outcome = "start" | "ok" | "failed" | "timeout" | "limit" | "warning" | "cancelled" | "forced";
export interface CloseDetail {
  action: keyof typeof closeActions;
  terminalId?: string;
  outcome?: Outcome;
}
type LogEvent = Omit<CloseDetail, "terminalId"> & {
  attempt: number;
  seq: number;
  elapsedMs: number;
  target?: number;
  completed?: number;
  total?: number | null;
};

export function checkpointDetail(
  detail: CloseDetail,
  completed = 0,
  total: number | null = null,
): ExitProgress {
  return { stage: "checkpoint", completed, total, detail };
}

// One instance per confirmed close. Neither progress nor logging is part of
// the proof that authorizes exit. The host accepts only enums and numbers.
export function createCloseProgress(
  display: (progress: ExitProgress) => void,
  write: (event: LogEvent) => Promise<void> = (event) =>
    invoke("record_close_diagnostic", { event }),
) {
  const startedAt = Date.now();
  const targets = new Map<string, number>();
  const pending = new Map<string, CloseDetail>();
  let tail = Promise.resolve();
  let seq = 0;
  let failed: ExitProgress | undefined;
  let last: ExitProgress | undefined;

  function record(detail: CloseDetail, progress?: ExitProgress) {
    const { terminalId, action, outcome = "start" } = detail;
    if (terminalId && !targets.has(terminalId)) targets.set(terminalId, targets.size + 1);
    const event: LogEvent = {
      attempt: startedAt,
      seq: ++seq,
      elapsedMs: Math.max(0, Date.now() - startedAt),
      action,
      outcome,
      target: terminalId ? targets.get(terminalId) : undefined,
      completed: progress?.completed,
      total: progress?.total,
    };
    tail = tail.then(() => write(event)).catch(() => {});
  }

  function report(progress: ExitProgress) {
    const { stage, completed, total } = progress;
    const detail: CloseDetail = progress.detail ?? {
      action:
        stage === "interrupting" ||
        stage === "settling" ||
        stage === "caching" ||
        stage === "closing"
          ? stage
          : "save",
    };
    const { terminalId, outcome } = detail;
    // Avoid a disk write on every 100 ms settle tick and every history item.
    if (
      progress.detail ||
      stage !== last?.stage ||
      stage === "interrupting" ||
      progress.warning ||
      (total !== null && completed === total && completed !== last?.completed)
    ) {
      record(progress.warning ? { ...detail, outcome: "warning" } : detail, progress);
    }
    if (outcome === "failed" || outcome === "timeout" || outcome === "limit") {
      failed ??= { ...progress, startedAt };
    }
    if (terminalId) {
      if (outcome) pending.delete(terminalId);
      else pending.set(terminalId, detail);
    }
    // A fast pane finishing must not hide one that is still waiting.
    last = { ...progress, startedAt, detail: pending.values().next().value ?? detail };
    display(last);
  }

  async function finish(outcome: Outcome) {
    if (outcome === "failed" && failed) display(failed);
    record({ action: "close", outcome });
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      tail,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 150);
      }),
    ]);
    clearTimeout(timer);
  }
  return { report, finish };
}
