import { probeTerminalOutputEnvelopes, type TerminalOutputV3RepairRequest } from "./tauri-api";
import {
  TERMINAL_OUTPUT_PULL_WATCHDOG_PERIOD_MS as PERIOD_MS,
  TerminalOutputPullWatchdogCadence,
} from "./terminal-output-pull-watchdog";
import type { TerminalOutputIdleProbe } from "./terminal-output-v3-repair-transport";

const BATCH_SIZE = 16;
const PHASE_MS = 250;
const MAX_UNSETTLED_BATCHES = 4;
const PROBE_TIMEOUT_MS = 100;
type Tick = (probe: TerminalOutputIdleProbe) => void;
interface Group {
  members: Map<Tick, TerminalOutputPullWatchdogCadence>;
  slot: number;
  timer?: ReturnType<typeof setTimeout>;
}

/** WebView 내에서 주기만 공유한다. 확인 결과와 기한은 각 런타임이 소유한다. */
export class TerminalOutputV3Watchdog {
  private readonly groups = new Set<Group>();
  private origin = 0;
  private unsettled = 0;

  subscribe(
    tick: Tick,
    cadence = new TerminalOutputPullWatchdogCadence(performance.now()),
  ): () => void {
    const group =
      [...this.groups].find((entry) => entry.members.size < BATCH_SIZE) ?? this.createGroup();
    group.members.set(tick, cadence);
    return () => {
      group.members.delete(tick);
      if (group.members.size > 0) return;
      clearTimeout(group.timer);
      this.groups.delete(group);
    };
  }

  private createGroup(): Group {
    // 종료와 재연결로 중간 묶음이 비어도 남은 묶음의 위상은 유지한다.
    const counts = Array<number>(PERIOD_MS / PHASE_MS).fill(0);
    for (const group of this.groups) counts[group.slot]++;
    const slot = counts.indexOf(Math.min(...counts));
    const group: Group = { members: new Map(), slot };
    if (!this.groups.size) this.origin = performance.now();
    const phase = this.origin - slot * PHASE_MS;
    this.groups.add(group);
    const schedule = () => {
      const now = performance.now();
      const regular = now + PERIOD_MS - ((now - phase) % PERIOD_MS);
      // 원래 위상으로 돌아온 틱이 유예 만료 직전이면 다음 정규 틱은 너무 늦다.
      let next = regular;
      for (const cadence of group.members.values()) {
        next = Math.min(next, cadence.deferredDeadline ?? regular);
      }
      group.timer = setTimeout(
        () => {
          const fired = performance.now();
          this.tick(group, fired, next < regular && fired < regular);
          if (group.members.size) schedule();
        },
        Math.max(0, Math.ceil(next - now)),
      );
    };
    schedule();
    return group;
  }

  private tick(group: Group, now: number, deferredOnly: boolean): void {
    const requests: TerminalOutputV3RepairRequest[] = [];
    const completions: ((idle: boolean) => void)[] = [];
    const collect: TerminalOutputIdleProbe = (request) =>
      new Promise((resolve) => {
        requests.push(request);
        completions.push(resolve);
      });
    // 각 런타임이 첫 await 전에 요청을 등록하므로 별도의 수집 대기가 없다.
    for (const [tick, cadence] of group.members) {
      try {
        if (deferredOnly && (cadence.deferredDeadline ?? Infinity) > now) continue;
        if (!cadence.shouldPoll(now)) continue;
        tick(collect);
      } catch (error) {
        // 다른 터미널의 요청을 먼저 발행하고 실패한 구독자만 보고한다.
        queueMicrotask(() => console.error("[TerminalOutputV3Watchdog] 확인 실패", error));
      }
    }
    if (!requests.length) return;
    const finish = (result?: unknown) => {
      const answers = Array.isArray(result) && result.length === requests.length ? result : [];
      // 응답이 영영 오지 않아도 100ms 뒤 런타임으로 이어지는 참조를 모두 끊는다.
      completions.splice(0).forEach((resolve, index) => resolve(answers[index] === "idle"));
    };
    if (this.unsettled >= MAX_UNSETTLED_BATCHES) return finish();
    const timer = setTimeout(finish, PROBE_TIMEOUT_MS);
    void this.dispatch(requests).then((result) => {
      clearTimeout(timer);
      finish(result);
    });
  }

  private async dispatch(requests: TerminalOutputV3RepairRequest[]): Promise<unknown> {
    this.unsettled++;
    try {
      return await probeTerminalOutputEnvelopes(requests);
    } catch {
      // 전송 실패 시에도 개별 복구 명령만 실패를 판정한다.
      return undefined;
    } finally {
      this.unsettled--;
    }
  }
}

export const terminalOutputV3Watchdog = new TerminalOutputV3Watchdog();
