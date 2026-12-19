export interface TerminalWriteFairTurnContext {
  /** Another effect owner is queued or parsing in a Worker. */
  contended: boolean;
  /** 전송한 Worker의 응답까지 이 차례를 보유하면서 다른 owner의 진입을 허용한다. */
  waitForWorker?: () => void;
}

export type TerminalWriteFairTurn = (
  release: () => void,
  context: TerminalWriteFairTurnContext,
) => void;
export type TerminalWriteFairOwner = symbol;
export type TerminalWritePriority = "focused" | "foreground" | "background";
export type TerminalWritePriorityResolver = () => TerminalWritePriority;

export type TerminalWriteClassShare = Record<TerminalWritePriority, number>;

/**
 * Share of parser admission turns each priority class receives (ADR-0101).
 *
 * The share belongs to the class, not to a pane. A per-pane weight divides the
 * active workspace's share by however many hidden panes exist, so a large hidden
 * crowd erases it (issue #686); a class share does not. The sum is the cycle
 * length in turns when all three classes have pending panes, so `5/3/2` means
 * 50% focused, 30% for the rest of the active workspace, 20% for every hidden
 * pane together. Panes inside one class then take turns round-robin.
 */
export const TERMINAL_WRITE_DEFAULT_CLASS_SHARE: TerminalWriteClassShare = {
  focused: 5,
  foreground: 3,
  background: 2,
};

/** Hidden panes must keep making progress, so no class may be starved to zero. */
export const TERMINAL_WRITE_MIN_CLASS_SHARE = 1;

/** Bounds the cycle length a settings file can ask the scheduler to honour. */
export const TERMINAL_WRITE_MAX_CLASS_SHARE = 1000;

/**
 * A pending class is served after this many consecutive turns went elsewhere,
 * whatever the shares say.
 *
 * Share balances alone bound a class's gap only while the competing set stays
 * fixed: classes drain and re-enter, and an allowed ratio (1000:1) would stretch
 * the hidden class's share-driven gap past the parsed-progress and checkpoint
 * catch-up contracts. This floor is absolute and share-independent. With the
 * default shares the share-driven gap (at most 5 turns) always arrives first, so
 * the floor only rescues extreme configurations and class churn.
 */
export const TERMINAL_WRITE_CLASS_MAX_SKIPPED_TURNS = 32;

const TERMINAL_WRITE_PRIORITY_CLASSES: readonly TerminalWritePriority[] = [
  "focused",
  "foreground",
  "background",
];

/** Reduce a settings-provided share table to integers the scheduler can use. */
export function sanitizeTerminalWriteClassShare(share: unknown): TerminalWriteClassShare {
  const source = (share ?? {}) as Partial<Record<TerminalWritePriority, unknown>>;
  const sanitized = { ...TERMINAL_WRITE_DEFAULT_CLASS_SHARE };
  for (const priority of TERMINAL_WRITE_PRIORITY_CLASSES) {
    const value = Number(source[priority]);
    if (!Number.isFinite(value)) continue;
    sanitized[priority] = Math.min(
      TERMINAL_WRITE_MAX_CLASS_SHARE,
      Math.max(TERMINAL_WRITE_MIN_CLASS_SHARE, Math.floor(value)),
    );
  }
  return sanitized;
}

/** Let non-MessageChannel browser task sources compete at least once per pane round. */
export const TERMINAL_WRITE_CONTROL_YIELD_INTERVAL_TURNS = 8;

/** Create an identity token scoped to one TerminalView xterm effect lifetime. */
export function createTerminalWriteFairOwner(debugLabel?: string): TerminalWriteFairOwner {
  return Symbol(debugLabel);
}

type ScheduleMacrotask = (task: () => void) => void;

function createTerminalWriteMacrotaskScheduler(): ScheduleMacrotask {
  const tasks: Array<() => void> = [];
  let channel: MessageChannel | undefined;
  let channelUnavailable = false;
  let messageHandoffsSinceControlYield = 0;
  const postMessageTask = (task: () => void): boolean => {
    const MessageChannelConstructor =
      typeof window === "undefined" ? undefined : window.MessageChannel;
    if (!channelUnavailable && typeof MessageChannelConstructor === "function") {
      try {
        if (!channel) {
          channel = new MessageChannelConstructor();
          channel.port1.onmessage = () => tasks.shift()?.();
        }
        tasks.push(task);
        channel.port2.postMessage(undefined);
        return true;
      } catch {
        tasks.length = 0;
        channel?.port1.close();
        channel?.port2.close();
        channel = undefined;
        channelUnavailable = true;
      }
    }
    return false;
  };
  return (task) => {
    if (messageHandoffsSinceControlYield >= TERMINAL_WRITE_CONTROL_YIELD_INTERVAL_TURNS - 1) {
      messageHandoffsSinceControlYield = 0;
      // The timer is only a gate. Run the parser turn from a subsequent
      // MessageChannel task so xterm's own timer chain starts non-nested.
      setTimeout(() => {
        if (!postMessageTask(task)) task();
      }, 0);
      return;
    }
    if (postMessageTask(task)) {
      messageHandoffsSinceControlYield += 1;
      return;
    }
    messageHandoffsSinceControlYield = 0;
    setTimeout(task, 0);
  };
}

type ActiveTurn = {
  owner: TerminalWriteFairOwner;
  waitingForWorker: boolean;
};

type PendingTurn = {
  turn: TerminalWriteFairTurn;
  resolvePriority: TerminalWritePriorityResolver;
};

/**
 * App-wide two-tier admission for physical xterm writes.
 *
 * A TerminalView keeps ownership of its byte FIFO and parse completion. This
 * scheduler admits one main-thread parser and at most two owners in total.
 * A pane holds its bounded turn through its parse callback(s), even when a
 * Worker lets a different pane make progress. The next pane always starts
 * in a fresh macrotask so input, paint, and control work can run between turns.
 *
 * Turns go first to a priority class by its configured share, then to the
 * longest-waiting pane of that class. So the active workspace keeps its share
 * whether three or three hundred hidden panes are flooding.
 */
export class TerminalWriteFairScheduler {
  private readonly pendingTurns = new Map<TerminalWriteFairOwner, PendingTurn>();
  private readonly classBalances = new Map<TerminalWritePriority, number>();
  private readonly classSkippedTurns = new Map<TerminalWritePriority, number>();
  private classShare: TerminalWriteClassShare = { ...TERMINAL_WRITE_DEFAULT_CLASS_SHARE };
  private pendingOwners: TerminalWriteFairOwner[] = [];
  private readonly activeTurns = new Map<TerminalWriteFairOwner, ActiveTurn>();
  private macrotaskScheduled = false;
  private macrotaskGeneration = 0;

  constructor(
    private readonly scheduleMacrotask: ScheduleMacrotask = createTerminalWriteMacrotaskScheduler(),
  ) {}

  /** Queue at most one future turn for a mounted terminal pane. */
  request(
    owner: TerminalWriteFairOwner,
    turn: TerminalWriteFairTurn,
    resolvePriority: TerminalWritePriorityResolver = () => "foreground",
  ): void {
    if (this.pendingTurns.has(owner)) return;
    this.pendingTurns.set(owner, { turn, resolvePriority });
    this.pendingOwners.push(owner);
    // Preserve the existing zero-backlog path: terminal.write admission itself
    // is cheap and xterm schedules parsing internally. Fairness is needed once a
    // pane already owns a parse or another pane is waiting.
    if (this.activeTurns.size === 0 && !this.macrotaskScheduled) {
      this.runNext();
      return;
    }
    this.scheduleNext();
  }

  /**
   * Adopt the configured class shares (`terminal.parserAdmission` in
   * settings.json). Invalid or missing entries fall back to the defaults.
   */
  setClassShare(share: unknown): void {
    this.classShare = sanitizeTerminalWriteClassShare(share);
    // Balances are denominated in the old shares. Drop them so the next cycle
    // starts from the new ratio instead of paying off a rescaled debt. Skip
    // counts stay: they bound how long a pending class has already waited.
    this.classBalances.clear();
  }

  /** Remove only a future turn while preserving an accepted active write. */
  cancelPending(owner: TerminalWriteFairOwner): void {
    if (!this.pendingTurns.delete(owner)) return;
    this.pendingOwners = this.pendingOwners.filter((pending) => pending !== owner);
    if (this.pendingTurns.size === 0 && this.macrotaskScheduled) {
      // The host timer API does not expose a common cancellation handle. Make
      // its callback stale instead, so a later idle request need not wait for it.
      this.macrotaskScheduled = false;
      this.macrotaskGeneration += 1;
    }
  }

  /**
   * Remove a pane's queued turn and release an in-flight scheduler lease.
   *
   * This does not cancel an xterm write that was already accepted. Its late
   * callback still owns the local FIFO outcome, while the idempotent release it
   * captured can no longer disturb a newer global turn.
   */
  cancel(owner: TerminalWriteFairOwner): void {
    this.cancelPending(owner);
    const active = this.activeTurns.get(owner);
    if (active) this.release(active);
  }

  /** Test/diagnostic visibility of the shares currently in force. */
  classShareForTests(): TerminalWriteClassShare {
    return { ...this.classShare };
  }

  /** Test/diagnostic visibility without exposing mutable scheduler state. */
  isIdleForTests(): boolean {
    return (
      this.pendingTurns.size === 0 &&
      this.pendingOwners.length === 0 &&
      this.activeTurns.size === 0 &&
      !this.macrotaskScheduled
    );
  }

  /** 다른 터미널이 대기 또는 파싱 중이면 경쟁 시의 byte 상한을 적용한다. */
  hasPendingOtherOwner(owner: TerminalWriteFairOwner): boolean {
    for (const activeOwner of this.activeTurns.keys()) {
      if (activeOwner !== owner) return true;
    }
    for (const pendingOwner of this.pendingTurns.keys()) {
      if (pendingOwner !== owner) return true;
    }
    return false;
  }

  /** Test-only isolation for the app-global scheduler fixture. */
  resetForTests(): void {
    this.activeTurns.clear();
    this.pendingTurns.clear();
    this.classBalances.clear();
    this.classSkippedTurns.clear();
    this.classShare = { ...TERMINAL_WRITE_DEFAULT_CLASS_SHARE };
    this.pendingOwners.length = 0;
    this.macrotaskScheduled = false;
    // Host timers have no shared cancellation API. Invalidate every callback
    // that was scheduled before this reset so it cannot enter the next test.
    this.macrotaskGeneration += 1;
  }

  private canStartTurn(): boolean {
    if (this.pendingTurns.size === 0 || this.activeTurns.size >= 2) return false;
    for (const active of this.activeTurns.values()) {
      if (!active.waitingForWorker) return false;
      // 같은 owner가 미리 등록한 다음 차례는 현재 응답과 겹칠 수 없다.
      if (this.pendingTurns.size === 1 && this.pendingTurns.has(active.owner)) return false;
    }
    return true;
  }

  private scheduleNext(): void {
    if (this.macrotaskScheduled || !this.canStartTurn()) return;
    this.macrotaskScheduled = true;
    const generation = ++this.macrotaskGeneration;
    this.scheduleMacrotask(() => {
      if (generation !== this.macrotaskGeneration) return;
      this.macrotaskScheduled = false;
      this.runNext();
    });
  }

  private runNext(): void {
    if (!this.canStartTurn()) return;

    const selected = this.selectNextOwner();
    if (!selected) return;
    const { owner, priority } = selected;
    const pending = this.pendingTurns.get(owner);
    if (pending === undefined) return;

    this.pendingTurns.delete(owner);
    const ownerIndex = this.pendingOwners.indexOf(owner);
    if (ownerIndex >= 0) this.pendingOwners.splice(ownerIndex, 1);
    const activeTurn: ActiveTurn = { owner, waitingForWorker: false };
    this.activeTurns.set(owner, activeTurn);
    const release = () => this.release(activeTurn);
    try {
      pending.turn(release, {
        contended: this.hasPendingOtherOwner(owner),
        waitForWorker: () => {
          // 포커스된 셸의 다음 echo가 추가로 시작한 다른 화면 뒤에 밀리지 않게 한다.
          if (priority === "focused") return;
          if (this.activeTurns.get(owner) !== activeTurn) return;
          activeTurn.waitingForWorker = true;
          this.scheduleNext();
        },
      });
    } catch (error) {
      release();
      throw error;
    }
  }

  private selectNextOwner():
    { owner: TerminalWriteFairOwner; priority: TerminalWritePriority } | undefined {
    // Tier 1 picks a class by its share; tier 2 picks that class's
    // longest-waiting pane. Only classes that actually have a pending pane join
    // the cycle, so an idle class lends its share to the busy ones.
    const longestWaitingPerClass = new Map<TerminalWritePriority, TerminalWriteFairOwner>();
    for (const owner of this.pendingOwners) {
      if (this.activeTurns.has(owner)) continue;
      const pending = this.pendingTurns.get(owner);
      if (!pending) continue;
      const priority = this.resolvePriority(pending);
      if (!longestWaitingPerClass.has(priority)) longestWaitingPerClass.set(priority, owner);
    }
    if (longestWaitingPerClass.size === 0) return undefined;
    // A class that stopped competing keeps neither debt nor credit: carrying it
    // across an absence would let a re-entering class jump the cycle or serve a
    // sentence, and either one breaks the other classes' gap bound.
    for (const priority of this.classBalances.keys()) {
      if (!longestWaitingPerClass.has(priority)) this.classBalances.delete(priority);
    }
    for (const priority of this.classSkippedTurns.keys()) {
      if (!longestWaitingPerClass.has(priority)) this.classSkippedTurns.delete(priority);
    }

    const selectedClass =
      this.overdueClass(longestWaitingPerClass) ?? this.highestBalanceClass(longestWaitingPerClass);
    if (selectedClass === undefined) return undefined;
    for (const priority of longestWaitingPerClass.keys()) {
      if (priority === selectedClass) {
        this.classSkippedTurns.set(priority, 0);
        continue;
      }
      this.classSkippedTurns.set(
        priority,
        Math.min(
          TERMINAL_WRITE_CLASS_MAX_SKIPPED_TURNS,
          (this.classSkippedTurns.get(priority) ?? 0) + 1,
        ),
      );
    }
    const owner = longestWaitingPerClass.get(selectedClass);
    return owner === undefined ? undefined : { owner, priority: selectedClass };
  }

  /** The absolute floor: whichever pending class has waited out its bound. */
  private overdueClass(
    pendingClasses: Map<TerminalWritePriority, TerminalWriteFairOwner>,
  ): TerminalWritePriority | undefined {
    for (const priority of pendingClasses.keys()) {
      if ((this.classSkippedTurns.get(priority) ?? 0) >= TERMINAL_WRITE_CLASS_MAX_SKIPPED_TURNS) {
        // Neither debt nor credit for a rescued class, so the floor cannot turn
        // into extra long-run share the way per-pane promotion did (issue #686).
        this.classBalances.set(priority, 0);
        return priority;
      }
    }
    return undefined;
  }

  private highestBalanceClass(
    pendingClasses: Map<TerminalWritePriority, TerminalWriteFairOwner>,
  ): TerminalWritePriority | undefined {
    let selectedClass: TerminalWritePriority | undefined;
    let selectedBalance = Number.NEGATIVE_INFINITY;
    let totalShare = 0;
    for (const priority of pendingClasses.keys()) {
      const share = this.classShare[priority];
      totalShare += share;
      const balance = (this.classBalances.get(priority) ?? 0) + share;
      this.classBalances.set(priority, balance);
      if (balance > selectedBalance) {
        selectedClass = priority;
        selectedBalance = balance;
      }
    }
    if (selectedClass !== undefined) {
      this.classBalances.set(selectedClass, selectedBalance - totalShare);
    }
    return selectedClass;
  }

  private resolvePriority(pending: PendingTurn): TerminalWritePriority {
    try {
      const priority = pending.resolvePriority();
      if (priority === "focused" || priority === "foreground" || priority === "background") {
        return priority;
      }
    } catch {
      // Visibility diagnostics must not strand parser admission.
    }
    return "background";
  }

  private release(turn: ActiveTurn): void {
    if (this.activeTurns.get(turn.owner) !== turn) return;
    this.activeTurns.delete(turn.owner);
    this.scheduleNext();
    // Class balances and skip counts only mean something while classes compete.
    // Once the app drains, a later burst starts from an even cycle.
    if (this.activeTurns.size === 0 && this.pendingTurns.size === 0) {
      this.classBalances.clear();
      this.classSkippedTurns.clear();
    }
  }
}

export const terminalWriteFairScheduler = new TerminalWriteFairScheduler();
