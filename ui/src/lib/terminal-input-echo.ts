// 사람이 친 입력 뒤의 첫 출력이 그려지기까지의 지연을 구간별로 잰다 (ADR-0413).
//
// 입력과 출력의 처리 경로에서 불린다. 표본이 걸려 있지 않은 터미널에서는 맵을 한 번
// 찾아보고 끝난다. 재거나 보내다 난 오류는 터미널로 번지지 않는다.
import { invoke } from "@tauri-apps/api/core";

/**
 * 프로그램이 답하는 데 쓴 시간을 뺀 지연이 이보다 길면 구간을 진단 파일에 남긴다.
 * ADR-0095가 입력 뒤 출력의 p95에 둔 합격선이다.
 */
export const TERMINAL_INPUT_ECHO_SLOW_MS = 150;
/** 한 구간에 남기는 느린 표본의 수. 나머지는 수만 센다. */
export const TERMINAL_INPUT_ECHO_SLOW_PER_MINUTE = 6;
const SLOW_WINDOW_MS = 60_000;
/** 표본의 분포를 남기는 간격. 표본이 없으면 남기지 않는다. */
export const TERMINAL_INPUT_ECHO_SUMMARY_MS = 10 * 60_000;
/** 진단 묶음을 만들기 전에 남긴 분포가 호스트에 닿기를 기다리는 한도. */
export const TERMINAL_INPUT_ECHO_FLUSH_WAIT_MS = 500;
/** 한 구간이 담는 표본의 수. 다 차면 간격이 남아도 분포를 남긴다. */
const SUMMARY_MAX_SAMPLES = 4_096;
/** 출력이 오지 않은 입력을 이만큼 기다린 뒤에는 다음 입력을 표본으로 삼는다. */
export const TERMINAL_INPUT_ECHO_PENDING_MAX_MS = 10_000;
/**
 * 출력이 닿은 표본이 그려지기를 기다리는 한도. 가장 느린 입력이 이런 표본이라 더 오래 둔다.
 * 호스트가 봉투 하나의 영수증을 기다려 주는 40초보다 길다.
 */
export const TERMINAL_INPUT_ECHO_ARRIVED_MAX_MS = 60_000;
/** 이보다 긴 입력은 붙여넣기로 보고 표본으로 삼지 않는다. */
const SAMPLED_INPUT_MAX_LENGTH = 32;
/** 마우스와 포커스 보고. 타이핑이 아니고 답하는 출력이 없을 때가 많다. */
const REPORT = /^\x1b\[(?:<|M|[IO]$)/;
const PROBE_MAX = 0xffff_ffff;
/** 호스트가 잰 시간이 여기서 흐른 시간을 이만큼 넘으면 다른 표본의 값으로 본다. */
const MARK_SLACK_MS = 5;

/** 호스트가 입력 뒤의 첫 출력을 실은 봉투의 알림에 붙이는 값. 길이는 명령이 시작된 때부터다. */
export interface TerminalInputEchoMark {
  probe: number;
  /** 명령이 시작된 벽시계 시각. */
  startedAtMs: number;
  writtenMs: number;
  outputMs: number;
  emittedMs: number;
}

/** 기준을 넘은 한 입력. 구간을 모두 더하면 `totalMs`다. */
export interface SlowTerminalInputEcho {
  kind: "slow";
  terminalId: string;
  /** 입력 이벤트부터 그 출력을 그린 프레임까지. */
  totalMs: number;
  /** 입력 이벤트가 생긴 때부터 처리기가 돌기까지. 이벤트 밖에서 나온 입력에는 없다. */
  keyMs?: number;
  /** 입력을 보낸 때부터 호스트의 명령이 시작되기까지. */
  hostMs: number;
  /** PTY가 입력을 받기까지. */
  writeMs: number;
  /** 그 뒤 첫 출력이 읽히기까지. 프로그램과 PTY의 몫이고, 기준을 견줄 때는 뺀다. */
  ptyMs: number;
  /** 그 출력을 실은 봉투가 만들어지기까지. */
  deliveryMs: number;
  /** 봉투의 알림이 이 페이지에 닿기까지. */
  noticeMs: number;
  /** 봉투를 가져와 쓰기 큐에 넣기까지. */
  pullMs: number;
  /** 파서의 차례를 기다린 시간. */
  queueMs: number;
  /** 이 터미널의 쓰기가 xterm 안에 있던 시간. */
  parseMs: number;
  /** 다음 프레임까지. 그 프레임을 그릴 수 없었으면 없다. */
  renderMs?: number;
  /** 출력이 닿았을 때 이 터미널의 쓰기 큐에 쌓여 있던 바이트. */
  queuedBytes: number;
  /** 앞선 기록 뒤로 한도 때문에 보내지 않은 느린 표본의 수. */
  suppressed?: number;
}

/** 한 구간의 표본 분포. `own`은 `ptyMs`를 뺀 지연이다. */
export interface TerminalInputEchoSummaryReport {
  kind: "summary";
  windowMs: number;
  samples: number;
  slow: number;
  abandoned: number;
  p95Ms: number;
  ownP50Ms: number;
  ownP95Ms: number;
  ownMaxMs: number;
  ptyP95Ms: number;
}

export type TerminalInputEchoReport = SlowTerminalInputEcho | TerminalInputEchoSummaryReport;

export interface TerminalInputEchoEnvironment {
  /** 단조 시계. 이벤트의 `timeStamp`와 같은 기준이다. */
  now(): number;
  /** 호스트의 시계와 맞댈 벽시계. */
  wallNow(): number;
  /** 다음 프레임에 부른다. */
  frame(callback: () => void): void;
  /** `at`부터 지금까지 창이 가려진 적이 있는지. 가려진 동안에는 프레임이 오지 않는다. */
  hiddenSince(at: number): boolean;
  /** `ms` 뒤에 부른다. 돌려준 함수는 그 약속을 거둔다. */
  later(callback: () => void, ms: number): () => void;
}

/** 창이 마지막으로 가려진 때. 프레임을 처음 기다릴 때부터 지켜본다. */
let lastHiddenAt = Number.NEGATIVE_INFINITY;
let watchingVisibility = false;

function watchVisibility(): void {
  if (watchingVisibility) return;
  watchingVisibility = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") lastHiddenAt = performance.now();
  });
}

const browser: TerminalInputEchoEnvironment = {
  now: () => performance.now(),
  wallNow: () => Date.now(),
  frame: (callback) => {
    watchVisibility();
    requestAnimationFrame(() => callback());
  },
  hiddenSince: (at) => document.visibilityState === "hidden" || lastHiddenAt >= at,
  later: (callback, ms) => {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  },
};

interface Pending {
  probe: number;
  eventAt: number | undefined;
  dataAt: number;
  invokedWallMs: number;
  mark?: TerminalInputEchoMark;
  seqStart?: number;
  seqEnd?: number;
  noticeAt?: number;
  enqueuedAt?: number;
  queuedBytes: number;
  parseMs: number;
  parsedAt?: number;
}

function ascending(values: readonly number[]): number[] {
  return [...values].sort((left, right) => left - right);
}

function percentile(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)];
}

export function createTerminalInputEcho(
  send: (report: TerminalInputEchoReport) => unknown,
  environment: TerminalInputEchoEnvironment = browser,
) {
  const pending = new Map<string, Pending>();
  let nextProbe = 0;
  let samples = 0;
  let slow = 0;
  let abandoned = 0;
  // 분포를 남기는 구간. 첫 표본이 열고, 간격이 지나거나 다 차면 닫는다.
  let totals: number[] = [];
  let owns: number[] = [];
  let ptys: number[] = [];
  let windowStartedAt: number | undefined;
  let closeWindowLater: (() => void) | undefined;
  let windowSlow = 0;
  let windowAbandoned = 0;
  // 느린 표본의 한도를 세는 구간.
  let slowWindowStartedAt = Number.NEGATIVE_INFINITY;
  let slowSent = 0;
  let suppressed = 0;

  function deliver(report: TerminalInputEchoReport): Promise<void> {
    try {
      return Promise.resolve(send(report)).then(
        () => undefined,
        () => undefined,
      );
    } catch {
      return Promise.resolve();
    }
  }

  function measure() {
    const own = ascending(owns);
    return {
      p95Ms: percentile(ascending(totals), 0.95),
      ownP50Ms: percentile(own, 0.5),
      ownP95Ms: percentile(own, 0.95),
      ownMaxMs: own.at(-1) ?? 0,
      ptyP95Ms: percentile(ascending(ptys), 0.95),
    };
  }

  // 상태 보고가 초마다 읽는다. 표본이 그대로이면 다시 세지 않는다.
  let measured: ReturnType<typeof measure> | undefined;

  function distribution() {
    return (measured ??= measure());
  }

  function summarise(): Promise<void> {
    closeWindowLater?.();
    closeWindowLater = undefined;
    if (windowStartedAt === undefined) return Promise.resolve();
    const report: TerminalInputEchoSummaryReport = {
      kind: "summary",
      windowMs: environment.now() - windowStartedAt,
      samples: totals.length,
      slow: windowSlow,
      abandoned: windowAbandoned,
      ...distribution(),
    };
    totals = [];
    owns = [];
    ptys = [];
    measured = undefined;
    windowStartedAt = undefined;
    windowSlow = 0;
    windowAbandoned = 0;
    return deliver(report);
  }

  function openWindow(now: number): void {
    if (windowStartedAt !== undefined) return;
    windowStartedAt = now;
    closeWindowLater = environment.later(() => void summarise(), TERMINAL_INPUT_ECHO_SUMMARY_MS);
  }

  function abandon(now: number): void {
    abandoned += 1;
    openWindow(now);
    windowAbandoned += 1;
  }

  function reportSlow(echo: SlowTerminalInputEcho, now: number): void {
    if (now - slowWindowStartedAt >= SLOW_WINDOW_MS) {
      slowWindowStartedAt = now;
      slowSent = 0;
    }
    if (slowSent >= TERMINAL_INPUT_ECHO_SLOW_PER_MINUTE) {
      suppressed += 1;
      return;
    }
    slowSent += 1;
    if (suppressed > 0) echo.suppressed = suppressed;
    suppressed = 0;
    void deliver(echo);
  }

  function complete(terminalId: string, sample: Pending, frameAt: number | undefined): void {
    if (pending.get(terminalId) !== sample) return;
    pending.delete(terminalId);
    const { mark, noticeAt, enqueuedAt, parsedAt } = sample;
    if (!mark || noticeAt === undefined || enqueuedAt === undefined || parsedAt === undefined) {
      return;
    }
    const endAt = frameAt ?? parsedAt;
    const totalMs = endAt - (sample.eventAt ?? sample.dataAt);
    const written = Math.min(mark.writtenMs, mark.emittedMs);
    const output = Math.min(mark.outputMs, mark.emittedMs);
    const ptyMs = Math.max(0, output - written);
    // 보낸 때부터 알림까지에서 호스트가 잰 시간을 뺀 것이 오가는 길이다. 두 시계를 맞대는
    // 것은 그 길을 가는 쪽과 오는 쪽으로 가를 때뿐이라, 시계가 어긋나도 합은 그대로다.
    const transit = Math.max(0, noticeAt - sample.dataAt - mark.emittedMs);
    const hostMs = Math.min(transit, Math.max(0, mark.startedAtMs - sample.invokedWallMs));
    const waited = parsedAt - enqueuedAt;
    const parseMs = Math.min(waited, sample.parseMs);
    const echo: SlowTerminalInputEcho = {
      kind: "slow",
      terminalId,
      totalMs,
      ...(sample.eventAt === undefined ? {} : { keyMs: sample.dataAt - sample.eventAt }),
      hostMs,
      writeMs: written,
      ptyMs,
      deliveryMs: mark.emittedMs - Math.max(output, written),
      noticeMs: transit - hostMs,
      pullMs: enqueuedAt - noticeAt,
      queueMs: waited - parseMs,
      parseMs,
      ...(frameAt === undefined ? {} : { renderMs: frameAt - parsedAt }),
      queuedBytes: sample.queuedBytes,
    };
    // 프로그램이 답하지 않은 입력은 다음 출력까지 기다린 시간이 모두 `ptyMs`에 든다.
    const ownMs = totalMs - ptyMs;

    samples += 1;
    openWindow(endAt);
    totals.push(totalMs);
    owns.push(ownMs);
    ptys.push(ptyMs);
    measured = undefined;
    if (ownMs >= TERMINAL_INPUT_ECHO_SLOW_MS) {
      slow += 1;
      windowSlow += 1;
      reportSlow(echo, endAt);
    }
    if (totals.length >= SUMMARY_MAX_SAMPLES) void summarise();
  }

  function parsed(terminalId: string, sample: Pending): void {
    if (pending.get(terminalId) !== sample || sample.parsedAt !== undefined) return;
    const parsedAt = environment.now();
    sample.parsedAt = parsedAt;
    if (environment.hiddenSince(parsedAt)) {
      complete(terminalId, sample, undefined);
      return;
    }
    environment.frame(() => {
      // 기다리는 사이에 창이 가려졌으면 그 프레임은 이 출력을 그린 때가 아니다.
      const frameAt = environment.hiddenSince(parsedAt) ? undefined : environment.now();
      complete(terminalId, sample, frameAt);
    });
  }

  return {
    /**
     * 입력을 보내기 직전에 부른다. 표본으로 삼으면 입력과 함께 보낼 번호를 돌려준다.
     *
     * 터미널마다 한 번에 하나만 잰다. 앞선 입력의 출력이 아직 그려지지 않았으면 그 입력이
     * 가장 오래 기다린 것이므로 이번 입력은 재지 않는다.
     */
    begin(terminalId: string, data: string, eventAt: number | undefined): number | undefined {
      if (data.length === 0 || data.length > SAMPLED_INPUT_MAX_LENGTH || REPORT.test(data)) {
        return undefined;
      }
      const now = environment.now();
      const waiting = pending.get(terminalId);
      if (waiting) {
        // 출력이 닿은 표본은 그려지는 중이다. 오지 않은 출력보다 오래 기다린다.
        const stale =
          waiting.noticeAt === undefined
            ? now - waiting.dataAt >= TERMINAL_INPUT_ECHO_PENDING_MAX_MS
            : now - waiting.noticeAt >= TERMINAL_INPUT_ECHO_ARRIVED_MAX_MS;
        if (!stale) return undefined;
        abandon(now);
      }
      nextProbe = (nextProbe % PROBE_MAX) + 1;
      pending.set(terminalId, {
        probe: nextProbe,
        eventAt: eventAt !== undefined && eventAt <= now ? eventAt : undefined,
        dataAt: now,
        invokedWallMs: environment.wallNow(),
        queuedBytes: 0,
        parseMs: 0,
      });
      return nextProbe;
    },

    /** 입력을 쓰지 못했다. */
    cancel(terminalId: string, probe: number): void {
      if (pending.get(terminalId)?.probe === probe) pending.delete(terminalId);
    },

    /** 봉투의 알림이 입력 뒤의 첫 출력을 실었다고 알렸다. */
    noticed(
      terminalId: string,
      mark: TerminalInputEchoMark,
      seqStart: number,
      seqEnd: number,
    ): void {
      const sample = pending.get(terminalId);
      if (!sample || sample.mark || sample.probe !== mark.probe) return;
      const now = environment.now();
      const times = [mark.startedAtMs, mark.writtenMs, mark.outputMs, mark.emittedMs];
      if (!times.every((time) => Number.isFinite(time) && time >= 0)) return;
      if (mark.emittedMs > now - sample.dataAt + MARK_SLACK_MS) return;
      sample.mark = mark;
      sample.seqStart = seqStart;
      sample.seqEnd = seqEnd;
      sample.noticeAt = now;
    },

    /**
     * 출력 델타를 쓰기 큐에 넣을 때 부른다. 표본의 봉투에 든 델타이면 넣은 때를 잡고,
     * 그 봉투의 완료 콜백을 감싸 돌려준다. 다른 델타의 콜백은 그대로 돌려준다.
     */
    enqueued<Callback extends (() => void) | undefined>(
      terminalId: string,
      seqStart: number,
      seqEnd: number,
      queuedBytes: number,
      onParsed: Callback,
    ): Callback {
      const sample = pending.get(terminalId);
      if (
        !sample ||
        sample.seqStart === undefined ||
        sample.seqEnd === undefined ||
        seqStart < sample.seqStart ||
        seqEnd > sample.seqEnd
      ) {
        return onParsed;
      }
      if (sample.enqueuedAt === undefined) {
        sample.enqueuedAt = environment.now();
        sample.queuedBytes = queuedBytes;
      }
      if (!onParsed) return onParsed;
      return (() => {
        try {
          parsed(terminalId, sample);
        } catch {
          // 재지 못한 표본은 버린다. 출력의 완료는 막지 않는다.
          if (pending.get(terminalId) === sample) pending.delete(terminalId);
        }
        onParsed();
      }) as Callback;
    },

    /** 이 터미널의 물리 쓰기 하나가 파싱됐다. `submittedAt`은 그 쓰기를 xterm에 넘긴 때다. */
    wrote(terminalId: string, submittedAt: number): void {
      const sample = pending.get(terminalId);
      if (!sample || sample.enqueuedAt === undefined || sample.parsedAt !== undefined) return;
      sample.parseMs += Math.max(0, environment.now() - Math.max(submittedAt, sample.enqueuedAt));
    },

    /** 터미널이 사라졌다. */
    forget(terminalId: string): void {
      pending.delete(terminalId);
    },

    /**
     * 열려 있는 구간을 지금 남기고, 그 기록이 호스트에 닿기를 잠깐 기다린다.
     *
     * 진단 묶음을 만들기 직전에 부른다. 닿지 않는 기록이 묶음을 막지는 않는다.
     */
    flush(): Promise<void> {
      const landed = summarise();
      return new Promise((resolve) => {
        const stopWaiting = environment.later(resolve, TERMINAL_INPUT_ECHO_FLUSH_WAIT_MS);
        void landed.then(() => {
          stopWaiting();
          resolve();
        });
      });
    },

    /** 상태 보고에 싣는 값. 수는 시작부터, 분포는 아직 남기지 않은 구간의 것이다. */
    summary() {
      return { samples, slow, abandoned, pending: pending.size, ...distribution() };
    },
  };
}

export type TerminalInputEcho = ReturnType<typeof createTerminalInputEcho>;

/** 앱의 터미널이 함께 쓰는 측정기. */
export const terminalInputEcho = createTerminalInputEcho((report) =>
  invoke("record_terminal_input_echo", { report }),
);
