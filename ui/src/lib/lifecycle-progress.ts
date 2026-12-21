import type { DockPosition } from "@/stores/types";
import type { CloseDetail } from "./close-progress";
import type { AppUpdateStatus } from "./tauri-api";
import { formatBytes } from "./preview/format";

export type LifecycleStage =
  | "downloading"
  | "preparing"
  | "handoff"
  | "checkpoint"
  | "interrupting"
  | "settling"
  | "caching"
  | "installing"
  | "closing";
export interface UpdateActivity {
  action: "observe" | "recheck" | "write" | "partial" | "outputs" | "cleanup" | "display";
  pane?: {
    number: number;
    workspace?: string;
    dock?: DockPosition;
  };
}
export interface ExitProgress {
  stage: LifecycleStage;
  completed: number;
  total: number | null;
  warning?: string | null;
  activity?: UpdateActivity;
  /** Desktop close only. Never sent as update progress. */
  detail?: CloseDetail;
  startedAt?: number;
}
export type ProgressReporter = (progress: ExitProgress) => void | Promise<void>;
export function progressPercent(
  progress: Pick<ExitProgress, "completed" | "total">,
): number | null {
  return progress.total && progress.total > 0
    ? Math.max(0, Math.min(100, Math.floor((progress.completed / progress.total) * 100)))
    : null;
}

/** PC와 Remote 모두 입력 차단 후 확정된 실제 인계 경로만 표시한다(ADR-0403). */
export function updateProgress(status: AppUpdateStatus | null): ExitProgress {
  if (status?.operation === "downloading") {
    return { stage: "downloading", completed: status.downloadedBytes, total: status.totalBytes };
  }
  if (status?.operation === "installing") {
    return { stage: "installing", completed: 0, total: null };
  }
  if (status?.forceInstall && status.operation === "preparing")
    return { stage: "preparing", completed: 0, total: null };
  return status?.preparation ?? { stage: "preparing", completed: 0, total: null };
}

/** 강행해도 설치 직전 입력 처리를 기다린다. 두 단계 구성에서만 설치 행에 표시한다. */
export function activeLifecycleStep(stage: LifecycleStage, skipPreparation: boolean) {
  if (stage === "preparing" && skipPreparation) return "installing";
  return stage === "settling" ? "interrupting" : stage;
}

export function lifecycleSteps(
  kind: "close" | "update",
  {
    cleanup = false,
    skipPreparation = false,
    preparation,
  }: { cleanup?: boolean; skipPreparation?: boolean; preparation?: LifecycleStage } = {},
): LifecycleStage[] {
  if (kind === "close") {
    return cleanup
      ? ["checkpoint", "interrupting", "caching", "closing"]
      : ["checkpoint", "caching", "closing"];
  }
  if (skipPreparation) return ["downloading", "installing"];
  if (preparation === "checkpoint" || preparation === "caching") {
    return ["downloading", "checkpoint", "caching", "installing"];
  }
  return ["downloading", preparation === "handoff" ? "handoff" : "preparing", "installing"];
}
export const lifecycleCopy = {
  ko: {
    startingDownload: "다운로드 준비 중",
    receiving: "다운로드 중",
    verifying: "설치 파일 검증 중",
    draining: "터미널 입력 처리 대기 중",
    checkingFolders: "작업 폴더 확인 중",
    observing: "작업 폴더와 대화 확인 중",
    rechecking: "세션 변경 여부 재확인 중",
    writing: "복원 정보 반영 중",
    writingPartial: "확인된 복원 정보 저장 중",
    savingHistory: "기록 저장 중",
    savedHistory: "기록 저장 완료",
    cleaning: "이전 기록 정리 중",
    savingDisplay: "표시 정보 저장 중",
    startingInstaller: "설치 프로그램 실행 중",
    stopped: "업데이트 준비 중단",
    leftDock: "왼쪽 Dock",
    rightDock: "오른쪽 Dock",
    topDock: "상단 Dock",
    bottomDock: "하단 Dock",
    downloading: "업데이트 다운로드 및 검증",
    preparing: "업데이트 준비",
    handoff: "터미널 인계 준비",
    checkpoint: "복원 정보 저장",
    interrupting: "터미널 작업 정리",
    settling: "마지막 출력 대기 중",
    caching: "터미널 기록 저장",
    installing: "설치 및 재시작",
    closing: "Laymux 종료",
    updateTitle: "Laymux 업데이트",
    closeTitle: "Laymux 종료 중",
    updateBusy: "Laymux 업데이트 중",
    subtitle: "실행 중인 작업을 정리하고 기록을 저장합니다.",
    ready: "업데이트 후 Laymux가 다시 시작됩니다.",
    updateKeepsTerminals: "데몬이 관리하는 터미널은 업데이트 중에도 계속 실행됩니다.",
    check: "업데이트 확인",
    install: "업데이트 후 재시작",
    later: "나중에",
    hide: "접어두기",
    details: "변경 사항",
    stable: "정식 채널",
    beta: "베타 채널",
    latest: "현재 최신 버전입니다.",
    dev: "개발 빌드에서는 실제 업데이트를 설치하지 않습니다.",
    checking: "업데이트 확인 중…",
    failure: "작업 실패",
    retry: "다시 시도",
    wait: "계속 기다리기",
    force: "손실 감수하고 종료",
    forceUpdate: "손실 감수하고 업데이트",
    preparationSkipped: "복원 정보 저장·터미널 기록 저장을 건너뛰고 업데이트합니다.",
    lossWarning:
      "저장하지 못한 작업·세션 복원 정보·터미널 기록이 사라질 수 있습니다. 강행하면 실행 중인 작업이 종료됩니다.",
    cancel: "종료 취소",
    waiting: "작업이 예상보다 지연되고 있습니다.",
    preview: "미리보기 · 실제 작업은 실행되지 않습니다",
    interrupted: "종료 신호 전달 중",
    shutdownWarning: "지금 종료하면 아직 저장하지 못한 기록이 사라질 수 있습니다.",
  },
  en: {
    startingDownload: "Preparing download",
    receiving: "Downloading",
    verifying: "Verifying package",
    draining: "Waiting for terminal input to finish",
    checkingFolders: "Checking working folders",
    observing: "Checking folders and conversations",
    rechecking: "Rechecking session changes",
    writing: "Updating restore information",
    writingPartial: "Saving verified restore information",
    savingHistory: "Saving history",
    savedHistory: "History saved",
    cleaning: "Clearing old history",
    savingDisplay: "Saving display context",
    startingInstaller: "Starting the installer",
    stopped: "Update preparation stopped",
    leftDock: "Left Dock",
    rightDock: "Right Dock",
    topDock: "Top Dock",
    bottomDock: "Bottom Dock",
    downloading: "Download and verify update",
    preparing: "Prepare update",
    handoff: "Prepare terminal handoff",
    checkpoint: "Save restore information",
    interrupting: "Clean up terminal tasks",
    settling: "Waiting for final output",
    caching: "Save terminal history",
    installing: "Install and restart",
    closing: "Close Laymux",
    updateTitle: "Laymux update",
    closeTitle: "Closing Laymux",
    updateBusy: "Updating Laymux",
    subtitle: "Cleaning up tasks and saving terminal history.",
    ready: "Laymux will restart after the update.",
    updateKeepsTerminals:
      "Terminal sessions managed by the daemon keep running through the update.",
    check: "Check for updates",
    install: "Update and restart",
    later: "Later",
    hide: "Minimize",
    details: "What's new",
    stable: "Stable channel",
    beta: "Beta channel",
    latest: "You're up to date.",
    dev: "Updates cannot be installed in a development build.",
    checking: "Checking for updates",
    failure: "Unable to continue",
    retry: "Try again",
    wait: "Keep waiting",
    force: "Accept loss and close",
    forceUpdate: "Accept loss and update",
    preparationSkipped: "Skipped saving restore information and terminal history.",
    lossWarning:
      "Unsaved work, session restore information and terminal history may be lost. Continuing will stop running tasks.",
    cancel: "Cancel closing",
    waiting: "This is taking longer than expected.",
    preview: "Preview · No tasks will run",
    interrupted: "Sending interrupt signals.",
    shutdownWarning: "Closing now may lose terminal history that has not been saved.",
  },
};

/** PC와 Remote가 같은 순서로 표시한다. Remote 번역 객체와 사용자 문자열을 섞지 않는다. */
export function updateLine(progress: ExitProgress, copy: typeof lifecycleCopy.en, failed = false) {
  const { stage, completed, total, activity } = progress;
  const percent = progressPercent(progress);
  function action() {
    if (failed) return copy.stopped;
    if (stage === "downloading") {
      if (!completed) return copy.startingDownload;
      return percent === 100 ? copy.verifying : copy.receiving;
    }
    if (stage === "preparing") return copy.draining;
    if (stage === "installing") return copy.startingInstaller;
    switch (activity?.action) {
      case "recheck":
        return copy.rechecking;
      case "write":
        return copy.writing;
      case "partial":
        return copy.writingPartial;
      case "cleanup":
        return copy.cleaning;
      case "display":
        return copy.savingDisplay;
    }
    if (activity?.action === "outputs" || stage === "caching" || (stage === "handoff" && total))
      return percent === 100 ? copy.savedHistory : copy.savingHistory;
    return stage === "handoff" ? copy.checkingFolders : copy.observing;
  }
  const pane =
    !failed && activity?.action === "outputs" && percent !== 100 ? activity.pane : undefined;
  return {
    action: action(),
    pane: pane ? `pane ${pane.number}` : "",
    location: pane?.workspace ?? (pane?.dock ? copy[`${pane.dock}Dock`] : ""),
    count:
      stage === "downloading"
        ? completed > 0
          ? formatBytes(completed)
          : ""
        : total
          ? `${completed}/${total}`
          : "",
    percent: percent === null ? "" : `${percent}%`,
  };
}
