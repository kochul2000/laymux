import { invoke } from "@tauri-apps/api/core";
import type { ExitProgress } from "./lifecycle-progress";

export const closeActions = {
  geometry: ["창 위치 저장 중", "Saving window position"],
  discover: ["Codex 대화와 실행 프로세스 확인 중", "Identifying Codex sessions"],
  inspect: ["Codex 입력 상태 확인 중", "Checking Codex input"],
  interrupt: ["Codex 작업 중단 대기 중", "Waiting for Codex to stop"],
  dismiss: ["Codex 메뉴 닫는 중", "Closing Codex menu"],
  resize: ["터미널 크기 조정 중", "Resizing terminal"],
  clear: ["빈 입력칸 확인 중", "Checking for empty input"],
  select: ["/status 선택 확인 중", "Checking /status selection"],
  submit: ["/status 실행 중", "Running /status"],
  response: ["/status 응답 확인 중", "Reading /status"],
  sessionTab: ["Session 탭 확인 중", "Reading Session tab"],
  seal: ["대화 확인 결과 확정 중", "Finalizing session checks"],
  reuse: ["저장된 복원 정보 재사용 중", "Reusing saved sessions"],
  partial: ["확인된 세션부터 저장 중", "Saving verified sessions"],
  save: ["세션 저장 준비 중", "Preparing to save sessions"],
  observe: ["터미널별 대화 확인 중", "Identifying terminal sessions"],
  recheck: ["대화 변경 여부 재확인 중", "Rechecking terminal sessions"],
  write: ["복원 정보 기록 중", "Writing restore data"],
  complete: ["저장 결과 확인 중", "Checking saved sessions"],
  release: ["터미널 크기 복구 중", "Restoring terminal sizes"],
  interrupting: ["종료 신호 전달 중", "Sending interrupts"],
  settling: ["마지막 출력 대기 중", "Waiting for final output"],
  caching: ["터미널 기록 저장 중", "Saving terminal history"],
  closing: ["터미널 닫는 중", "Closing terminals"],
  close: ["창 닫는 중", "Closing window"],
} as const;
type Outcome = "start" | "ok" | "failed" | "timeout" | "limit" | "warning" | "cancelled" | "forced";
export interface CloseDetail {
  action: keyof typeof closeActions;
  terminalId?: string;
  outcome?: Outcome;
  round?: number;
  marker?: "single" | "double" | "missing";
  composer?: "empty" | "draft" | "continuation" | "blocked" | "missing";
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
    const { terminalId, action, outcome = "start", marker, composer, round } = detail;
    if (terminalId && !targets.has(terminalId)) targets.set(terminalId, targets.size + 1);
    const event: LogEvent = {
      attempt: startedAt,
      seq: ++seq,
      elapsedMs: Math.max(0, Date.now() - startedAt),
      action,
      outcome,
      marker,
      composer,
      round,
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
        stage === "checkpoint" || stage === "downloading" || stage === "installing"
          ? "save"
          : stage,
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
