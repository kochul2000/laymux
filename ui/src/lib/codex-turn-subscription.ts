import { terminalIndex } from "@/lib/terminal-index";
import { getCodexTurnStates, type CodexTurnSnapshot } from "./tauri-api";
import { useTerminalStore, type TerminalInstance } from "@/stores/terminal-store";
import { observeTaskInput, observeTerminalTask } from "./terminal-task-observers";
import { taskSource } from "./terminal-task";
import { heuristicTask } from "./terminal-task-detection";
import { onTaskStateRefresh } from "./task-state-refresh";
import { correctTerminalInputFromAgent } from "./terminal-input-history";

const POLL_MS = 1000;
const STALE_MS = 6000;
const IDLE_POLL_MS = 3000;
const STABLE_POLLS = 4;

function isCodex(instance: TerminalInstance): boolean {
  return (
    instance.sessionReady !== false &&
    instance.activity?.type === "interactiveApp" &&
    instance.activity.name === "Codex"
  );
}

function sourceKey(turn: CodexTurnSnapshot): string {
  return `${turn.generation}:${turn.selectionKey ?? ""}:${turn.sessionId ?? ""}`;
}

/** One in-flight lookup for all panes. Output events keep their independent state. */
export function subscribeCodexTurnStates(): () => void {
  let disposed = false;
  let inFlight = false;
  let refreshPending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let stablePolls = 0;
  let epoch = 0;
  const epochs = new Map(
    useTerminalStore.getState().instances.map((instance) => [instance.id, ++epoch]),
  );

  function unknown(id: string) {
    const current = useTerminalStore.getState().instances.find((instance) => instance.id === id);
    if (!current || !isCodex(current)) return;
    observeTerminalTask(id, {
      source: heuristicTask(current)?.source,
      state: undefined,
    });
  }

  function schedule(delay = POLL_MS) {
    if (disposed || inFlight || timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      void poll();
    }, delay);
  }

  function wake() {
    if (stablePolls >= STABLE_POLLS) {
      clearTimeout(timer);
      timer = undefined;
      if (inFlight) refreshPending = true;
    }
    stablePolls = 0;
    schedule(0);
  }

  async function poll() {
    if (disposed || inFlight) return;
    const targets = useTerminalStore.getState().instances.filter(isCodex);
    if (targets.length === 0) {
      stablePolls = 0;
      return;
    }
    let unchanged = 0;
    inFlight = true;
    refreshPending = false;
    const stamps = new Map(
      targets.map((instance) => [
        instance.id,
        {
          epoch: epochs.get(instance.id) ?? 0,
          inputAt: instance.lastUserInputAt,
          clearedAt: instance.lastInputClearedAt,
          submittedAt: instance.lastInputSubmissionAt,
          taskEpoch: instance.taskEpoch,
        },
      ]),
    );
    function currentTarget(id: string): TerminalInstance | undefined {
      const current = useTerminalStore.getState().instances.find((instance) => instance.id === id);
      const stamp = stamps.get(id);
      return current &&
        stamp &&
        isCodex(current) &&
        stamp.epoch === (epochs.get(id) ?? 0) &&
        stamp.inputAt === current.lastUserInputAt &&
        stamp.clearedAt === current.lastInputClearedAt &&
        stamp.submittedAt === current.lastInputSubmissionAt &&
        stamp.taskEpoch === current.taskEpoch
        ? current
        : undefined;
    }
    expiry = setTimeout(() => {
      if (!disposed) for (const id of stamps.keys()) if (currentTarget(id)) unknown(id);
    }, STALE_MS);
    try {
      const snapshots = await getCodexTurnStates();
      // The timer reports observation delay; it does not invalidate a response.
      // Otherwise consistently slow lookups can never replace an old completion.
      // The per-target stamps below still reject replaced scopes and new input.
      if (disposed) return;
      for (const id of stamps.keys()) {
        const current = currentTarget(id);
        if (!current) continue;
        const snapshot = snapshots[id];
        if (
          snapshot &&
          current.generation !== undefined &&
          snapshot.generation !== current.generation
        )
          continue;
        if (!snapshot || snapshot.state === "unknown") {
          unknown(id);
          continue;
        }
        const source = sourceKey(snapshot);
        const task = heuristicTask(current);
        const taskId = snapshot.turnId ?? "idle";
        const deferred = current.deferredTaskInput;
        const changedTask = task?.source !== source || task?.taskId !== taskId;
        const previous = current.codexTurn;
        const settled =
          snapshot.state !== "running" &&
          !changedTask &&
          previous?.state === snapshot.state &&
          sourceKey(previous) === source &&
          previous.turnId === snapshot.turnId &&
          previous.submittedInput?.text === snapshot.submittedInput?.text &&
          previous.submittedInput?.timestamp === snapshot.submittedInput?.timestamp &&
          task?.observation === "confirmed" &&
          task.expiresAfter === undefined &&
          task.state === (snapshot.state === "idle" ? "idle" : "ended") &&
          (!current.agentHook || task.observedAt > current.agentHook.snapshot.observedAtMs);
        if (settled) {
          if (snapshot.submittedInput) correctTerminalInputFromAgent(id, snapshot.submittedInput);
          if (
            !current.outputActive &&
            current.task?.observation === "confirmed" &&
            (current.task?.state === "idle" || current.task?.state === "ended")
          )
            unchanged++;
          continue;
        }
        // A prompt can precede the first lifecycle lookup. Only the local, current
        // PTY/app scope may be rebound; a previous concrete session never transfers.
        const restoredWaiting =
          snapshot.state === "running" &&
          task?.state === "waiting" &&
          task.kind === "input" &&
          task.source === taskSource(current);
        useTerminalStore.getState().updateInstanceInfo(id, {
          codexTurn: snapshot,
          ...(changedTask ? { deferredTaskInput: undefined } : {}),
        });
        observeTerminalTask(id, {
          source,
          taskId,
          state: restoredWaiting
            ? "waiting"
            : snapshot.state === "running"
              ? "running"
              : snapshot.state === "idle"
                ? "idle"
                : "ended",
          result:
            snapshot.state === "completed"
              ? "success"
              : snapshot.state === "failed"
                ? "failure"
                : snapshot.state === "interrupted"
                  ? "interrupted"
                  : undefined,
        });
        if (snapshot.submittedInput) correctTerminalInputFromAgent(id, snapshot.submittedInput);
        if (
          deferred?.observation &&
          deferred.source === source &&
          deferred.taskId !== taskId &&
          deferred.inputAt === current.lastUserInputAt &&
          snapshot.state === "running"
        )
          observeTaskInput(id, true);
      }
    } catch {
      unchanged = 0;
      if (!disposed) for (const id of stamps.keys()) if (currentTarget(id)) unknown(id);
    } finally {
      clearTimeout(expiry);
      expiry = undefined;
      inFlight = false;
      stablePolls =
        !refreshPending && unchanged === targets.length
          ? Math.min(STABLE_POLLS, stablePolls + 1)
          : 0;
      schedule(refreshPending ? 0 : stablePolls >= STABLE_POLLS ? IDLE_POLL_MS : POLL_MS);
    }
  }

  const unsubscribe = useTerminalStore.subscribe((state, before) => {
    const currentById = terminalIndex(state.instances);
    const oldById = terminalIndex(before.instances);
    const ids = new Set([...currentById.keys(), ...oldById.keys()]);
    for (const id of ids) {
      const current = currentById.get(id);
      const old = oldById.get(id);
      if (
        !!current !== !!old ||
        (current &&
          old &&
          (isCodex(current) !== isCodex(old) ||
            current.sessionReady !== old.sessionReady ||
            current.taskEpoch !== old.taskEpoch))
      ) {
        if ((current && isCodex(current)) || (old && isCodex(old))) wake();
        if (current) epochs.set(id, ++epoch);
        else epochs.delete(id);
        if (current?.codexTurn)
          useTerminalStore.getState().updateInstanceInfo(id, { codexTurn: undefined });
      }
      if (
        current &&
        old &&
        isCodex(current) &&
        (current.lastUserInputAt !== old.lastUserInputAt ||
          current.lastInputSubmissionAt !== old.lastInputSubmissionAt ||
          (!old.outputActive && current.outputActive) ||
          (old.task?.observation !== "stale" && current.task?.observation === "stale") ||
          (current.agentHook !== old.agentHook &&
            (current.agentHook?.task.state === "running" ||
              current.agentHook?.task.state === "waiting")))
      ) {
        wake();
      }
    }
    if (state.instances.some(isCodex)) schedule(0);
  });
  schedule(0);
  const stopRefresh = onTaskStateRefresh((ids) => {
    if (!useTerminalStore.getState().instances.some((i) => ids.includes(i.id) && isCodex(i)))
      return;
    refreshPending = true;
    stablePolls = 0;
    clearTimeout(timer);
    timer = undefined;
    schedule(0);
  });
  return () => {
    disposed = true;
    unsubscribe();
    stopRefresh();
    clearTimeout(timer);
    clearTimeout(expiry);
  };
}
