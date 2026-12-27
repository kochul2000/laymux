// 클리어가 터미널을 건드리지 않았을 때 그 판정의 근거를 진단 기록에 남긴다 (ADR-0414).
//
// 클리어는 터미널의 상태를 읽고 보낼지를 정한다. 건너뛰거나 실패한 클리어는 사용자에게
// "눌렀는데 안 된다"로 보이는데, 남는 것은 사유 한 단어였다. 판정이 읽은 값을 함께 남겨야
// 그 판정이 옳았는지, 상태 관측이 틀렸는지를 가를 수 있다.
//
// `console.warn`이 진단 파일로 가는 길(ADR-0412)을 그대로 쓴다. 첫 인자는 결과와 사유만
// 담아, 같은 사유의 되풀이가 그 길의 한도로 묶이게 한다.
import type { TerminalInstance } from "@/stores/terminal-store";
import { terminalTaskPolicy } from "./terminal-task";

/** 앱 이름과 오류 문구가 한 줄을 넘기지 않게 하는 상한. */
const NAME_MAX_CHARS = 32;
const ERROR_MAX_CHARS = 300;

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function secondsSince(at: number, now: number): number {
  return Math.max(0, Math.round((now - at) / 1000));
}

/** 클리어 판정이 읽는 터미널 상태를 한 줄로 적는다. */
export function describeClearEvidence(
  instance: TerminalInstance | undefined,
  now = Date.now(),
): string {
  if (!instance) return "no terminal instance";
  const { activity, task } = instance;
  const policy = terminalTaskPolicy(instance, now);
  const parts = [
    `ready ${instance.sessionReady ?? "unset"}`,
    `activity ${
      activity
        ? activity.name
          ? `${activity.type}/${clip(activity.name, NAME_MAX_CHARS)}`
          : activity.type
        : "none"
    }`,
    `task ${policy.state ?? "none"}`,
    `observation ${policy.observation}`,
    `output ${policy.outputActive ? "active" : "quiet"}`,
  ];
  // 셸의 예외는 현재 liveness 조회가 성공해야 열린다.
  if (activity?.type === "shell") {
    parts.push(`liveness ${instance.livenessConfirmed === true ? "confirmed" : "unconfirmed"}`);
  }
  if (task) parts.push(`observed ${secondsSince(task.observedAt, now)}s ago`);
  if (instance.agentHook) {
    parts.push(`hook verified ${secondsSince(instance.agentHook.verifiedAt, now)}s ago`);
  }
  return parts.join(", ");
}

export interface PaneClearOutcome {
  paneId: string;
  skipped: readonly { reason: string }[];
  failed: readonly { error: string }[];
  /** 판정에 쓰인 상태. 클리어가 시작할 때의 것이다. */
  judged: TerminalInstance | undefined;
  /** 판정한 때. 관측이 낡았는지와 지난 시간은 이때를 기준으로 적는다. */
  judgedAt: number;
  /** 지금의 상태. 실패는 판정 뒤에 일어나므로 둘이 다를 수 있다. */
  current: TerminalInstance | undefined;
  busyPolicy: string;
  /** Remote lease를 든 요청인지. */
  remote: boolean;
}

/** 건너뛰거나 실패한 클리어를 판정의 근거와 함께 남긴다. 다 된 클리어는 남기지 않는다. */
export function recordPaneClearOutcome(outcome: PaneClearOutcome, now = Date.now()): void {
  const failure = outcome.failed[0];
  const skip = outcome.skipped[0];
  if (!failure && !skip) return;
  const scope = `${outcome.paneId} (${outcome.remote ? "remote" : "local"}, policy ${outcome.busyPolicy})`;
  const judged = describeClearEvidence(outcome.judged, outcome.judgedAt);
  if (failure) {
    console.warn(
      "[pane clear] failed",
      `${scope}: ${clip(failure.error, ERROR_MAX_CHARS)}; judged: ${judged}; now: ${describeClearEvidence(outcome.current, now)}`,
    );
    return;
  }
  console.warn(`[pane clear] skipped: ${skip.reason}`, `${scope}: ${judged}`);
}
