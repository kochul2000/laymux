import {
  getMaxCacheChars,
  truncateFromEnd,
  withFullOutputSave,
  activeOutputIds,
  saveOutputCache,
} from "./daemon-update-outputs";
import { saveSettings, cleanTerminalOutputCache } from "@/lib/tauri-api";
import type { ExitSettings } from "@/lib/tauri-api";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { invoke } from "@tauri-apps/api/core";
import { useDockStore } from "@/stores/dock-store";
import type { DockPane, ViewInstanceConfig, WorkspacePane } from "@/stores/types";
import { getTerminalSerializeMap } from "@/lib/terminal-serialize-registry";
import {
  collectSessionCheckpoint,
  maskUnverifiedSessions,
  type CollectedSessionCheckpoint,
  type TerminalAttributionCoverage,
} from "@/lib/settings-snapshot";
import { interruptTerminalsOnExit } from "@/lib/interrupt-terminals-on-exit";
import { isSettingsWriteBlocked } from "@/lib/settings-write-guard";
import type { ExitProgress, ProgressReporter } from "@/lib/lifecycle-progress";
import { checkpointDetail } from "./close-progress";
import type { UpdateObserver } from "./update-activity";
import { captureSessionReceipt, commitSessionReceipt } from "./session-checkpoint-receipt";
import { saveLocalSession } from "./local-session";
import {
  compareCheckpointObservations,
  PartialCheckpointError,
} from "./session-checkpoint-stability";
import {
  configurationNeedsSave,
  seedSessionConfiguration,
  resetSessionConfiguration,
} from "./session-configuration";
import {
  CheckpointStageTimeoutError,
  _resetCheckpointWaits,
  callStage,
  withStageDeadline,
} from "./checkpoint-deadline";

export { setBlockPersist } from "@/lib/settings-write-guard";

export {
  startUpdateOutputCache,
  cancelUpdateOutputCache,
  cacheDaemonUpdateOutputs,
  truncateFromEnd,
} from "./daemon-update-outputs";

/** True once saveBeforeClose() starts — prevents duplicate persistSession() calls during teardown. */
let closingDown = false;
let preparingUpdate = false;
export function setPreparingUpdate(value: boolean): void {
  preparingUpdate = value;
}

export interface SessionCheckpointOptions {
  reason?:
    | "mutation"
    | "completion"
    | "workspaceEntry"
    | "watchdog"
    | "eviction"
    | "close"
    | "update"
    | "restart";
  requireConclusive?: boolean;
  terminalIds?: readonly string[];
  daemonHandoff?: boolean;
  /** Only supplied by the user-confirmed desktop close. */
  closeReport?: ProgressReporter;
  updateActivity?: UpdateObserver["checkpoint"];
}

export interface SessionCheckpointCommit {
  observedCwds?: Record<string, string>;
  checkpointCommitId: number;
  frontendMutationRevision: number;
  /** Display-only changes invalidate reuse without restarting attribution collection. */
  displayMutationRevision?: number;
  coverage: TerminalAttributionCoverage[];
  receiptToken?: string;
  needsRetry?: boolean;
  unresolvedTerminalIds?: string[];
}

const CRITICAL_OBSERVATION_SETTLE_MS = 150;
const SESSION_VIEW_FIELDS = [
  "lastCwd",
  "lastClaudeSession",
  "lastCodexSession",
  "lastGrokSession",
  "lastAgentFresh",
] as const;
let activeCheckpoint: Promise<SessionCheckpointCommit> | null = null;
let trailingCheckpointRequested = false;
let pendingOptions: SessionCheckpointOptions = {};
let frontendMutationRevision = 0;
let displayMutationRevision = 0;
let lastCommittedCheckpoint: SessionCheckpointCommit | undefined;
let runPasses = 0;
/**
 * 진행 중인 일반 저장의 귀속 조회를 끊는 손잡이. 실행 중이 아니거나 그 조회가 곧
 * 판정인 저장(확정 필요)에는 없다.
 */
let attributionSkip: AbortController | undefined;

/**
 * 포기한 쓰기가 나중에 도착했고 그 뒤로 같은 대상을 다시 쓰지 않았으면 true (ADR-0411).
 * 늦게 도착한 옛 쓰기는 그 사이에 성공한 쓰기를 덮는다. 저장된 내용이 최신이라고 믿고
 * 쓰기를 건너뛰는 판단(설정 변경 없음, 커밋 재사용)을 다음 쓰기까지 막는다.
 */
const staleWrite = { settings: false, session: false };

/** 쓰기 한 건을 기한 안에서 기다린다. 포기한 쓰기가 끝내 도착하면 그 대상을 다시 쓰게 한다. */
function sendWrite<T>(target: keyof typeof staleWrite, write: () => Promise<T>): Promise<T> {
  let sent: Promise<T> | undefined;
  return callStage(target, () => {
    // 지금 보내는 쓰기는 이미 도착한 옛 쓰기보다 나중에 반영된다.
    staleWrite[target] = false;
    sent = write();
    return sent;
  }).catch((error: unknown) => {
    if (error instanceof CheckpointStageTimeoutError && sent) {
      const landed = () => {
        staleWrite[target] = true;
        if (target === "settings") resetSessionConfiguration();
        else lastCommittedCheckpoint = undefined;
      };
      void sent.then(landed, landed);
    }
    throw error;
  });
}

/**
 * 데몬 인계 저장. 프로세스가 재시작을 넘어 살아 있으므로 귀속을 다시 확인하지 않고
 * 레이아웃과 CWD만 맞춘다 (ADR-0403).
 */
function isDaemonHandoff(options: SessionCheckpointOptions): boolean {
  return options.reason === "update" && !!options.daemonHandoff && !options.requireConclusive;
}

/**
 * 진행 중인 실행이 시작한 저장 횟수. 실행 중이 아니면 0. 변경이 저장보다 빨라
 * 후속 저장이 끝없이 이어지는 경우를 "한 호출이 멈춤"과 구분해 진단한다 (ADR-0411).
 */
export function getCheckpointRunPasses(): number {
  return runPasses;
}

export function getReusableSessionCheckpointCommit(): SessionCheckpointCommit | undefined {
  if (
    activeCheckpoint ||
    lastCommittedCheckpoint?.displayMutationRevision !== displayMutationRevision ||
    lastCommittedCheckpoint?.frontendMutationRevision !== frontendMutationRevision
  )
    return undefined;
  return lastCommittedCheckpoint?.receiptToken ? lastCommittedCheckpoint : undefined;
}

export function markSessionCheckpointMutation(): void {
  frontendMutationRevision += 1;
}

export function markSessionDisplayMutation(): void {
  displayMutationRevision += 1;
}

/** Reset closingDown flag (for tests only). */
export function _resetClosingDown(): void {
  closingDown = false;
  preparingUpdate = false;
  activeCheckpoint = null;
  trailingCheckpointRequested = false;
  pendingOptions = {};
  runPasses = 0;
  attributionSkip = undefined;
  staleWrite.settings = false;
  staleWrite.session = false;
  frontendMutationRevision = 0;
  displayMutationRevision = 0;
  lastCommittedCheckpoint = undefined;
  resetSessionConfiguration();
  _resetCheckpointWaits();
}

function mergeCheckpointOptions(
  current: SessionCheckpointOptions,
  next: SessionCheckpointOptions,
): SessionCheckpointOptions {
  const currentCritical = Boolean(current.requireConclusive);
  const nextCritical = Boolean(next.requireConclusive);
  let terminalIds: string[] | undefined;
  if (currentCritical && nextCritical) {
    // Missing/empty targets mean every live terminal. "All" dominates a
    // narrower eviction scope when an update barrier overlaps it.
    terminalIds =
      !current.terminalIds?.length || !next.terminalIds?.length
        ? undefined
        : Array.from(new Set([...current.terminalIds, ...next.terminalIds]));
  } else if (currentCritical) {
    terminalIds = current.terminalIds?.length ? [...current.terminalIds] : undefined;
  } else if (nextCritical) {
    terminalIds = next.terminalIds?.length ? [...next.terminalIds] : undefined;
  } else if (current.terminalIds || next.terminalIds) {
    terminalIds = Array.from(
      new Set([...(current.terminalIds ?? []), ...(next.terminalIds ?? [])]),
    );
  }
  return {
    reason: [current.reason, next.reason].includes("close")
      ? "close"
      : [current.reason, next.reason].includes("update")
        ? "update"
        : (next.reason ?? current.reason),
    closeReport: next.closeReport ?? current.closeReport,
    updateActivity: next.updateActivity ?? current.updateActivity,
    requireConclusive: currentCritical || nextCritical,
    daemonHandoff:
      !currentCritical &&
      !nextCritical &&
      (current.daemonHandoff || next.daemonHandoff) &&
      terminalIds?.length === 0,
    terminalIds,
  };
}

async function collectStableCheckpoint(
  options: SessionCheckpointOptions,
  skipAttribution?: AbortSignal,
): Promise<{
  checkpoint: CollectedSessionCheckpoint;
  errors: string[];
  partial?: boolean;
}> {
  options.closeReport?.(checkpointDetail({ action: "observe" }));
  options.updateActivity?.("observe");
  if (isDaemonHandoff(options)) {
    const checkpoint = await collectSessionCheckpoint({ daemonHandoff: true });
    if (checkpoint.cwdLookupFailed) {
      const cause = checkpoint.cwdLookupError;
      const reason = cause instanceof Error ? cause.message : cause ? String(cause) : "";
      throw new Error(`CWD lookup failed during terminal handoff${reason && `: ${reason}`}`);
    }
    return { checkpoint, errors: [] };
  }
  const first = await collectSessionCheckpoint({ skipAttribution });
  if (!options.requireConclusive && options.reason !== "close")
    return { checkpoint: first, errors: [] };
  await new Promise((resolve) => setTimeout(resolve, CRITICAL_OBSERVATION_SETTLE_MS));
  options.closeReport?.(checkpointDetail({ action: "recheck" }));
  options.updateActivity?.("recheck");
  const second = await collectSessionCheckpoint();
  const { unknown, errors } = compareCheckpointObservations(
    first,
    second,
    options.reason === "close" ? undefined : options.terminalIds,
    options.reason === "close" && !options.requireConclusive,
  );
  if (errors.length && options.reason !== "close" && options.reason !== "update") {
    throw new Error(errors.join("\n"));
  }
  if (unknown.size) {
    // The DB chooses the previous matching commit. Never let an unstable
    // second observation supersede it with a new Fresh marker.
    maskUnverifiedSessions(second, unknown);
  }
  // 명시적 종료는 대화가 불확실한 pane만 보류한다. 업데이트와 회수의
  // 검증 범위를 완화하지 않으며 CWD나 실제 쓰기 실패는 여전히 보고한다.
  if (
    options.reason === "close" &&
    !options.requireConclusive &&
    !first.cwdLookupFailed &&
    !second.cwdLookupFailed
  ) {
    return { checkpoint: second, errors: [], partial: errors.length > 0 };
  }
  return { checkpoint: second, errors };
}

async function persistSessionCore(
  options: SessionCheckpointOptions,
  previous: SessionCheckpointCommit | undefined,
  skipAttribution?: AbortSignal,
): Promise<{ commit: SessionCheckpointCommit; errors: string[] }> {
  const collectedRevision = frontendMutationRevision;
  const handoff = isDaemonHandoff(options);
  const capturedReceipt = handoff ? undefined : await captureSessionReceipt();
  // Content views keyed by content id: workspace layers (ADR-0297) and dock panes.
  const sourceViews = new Map<string, ViewInstanceConfig>([
    ...useWorkspaceStore
      .getState()
      .workspaces.flatMap((workspace) => workspace.panes.flatMap((pane) => pane.layers))
      .map((layer) => [layer.id, layer.view] as const),
    ...useDockStore
      .getState()
      .docks.flatMap((dock) => dock.panes)
      .map((pane) => [pane.id, pane.view] as const),
  ]);
  const {
    checkpoint,
    errors,
    partial: incomplete,
  } = await collectStableCheckpoint(options, skipAttribution);
  // ADR-0403. This is a layout revision, never proof of agent attribution.
  // A native CWD change need not have triggered a frontend store subscription.
  const cwds = checkpoint.observedCwds;
  const savedCwds = previous?.observedCwds;
  if (
    handoff &&
    previous &&
    cwds &&
    savedCwds &&
    previous.frontendMutationRevision === collectedRevision &&
    previous.displayMutationRevision === displayMutationRevision &&
    !configurationNeedsSave(checkpoint.settings) &&
    Object.keys(cwds).length === Object.keys(savedCwds).length &&
    Object.entries(cwds).every(([id, cwd]) => savedCwds[id] === cwd)
  ) {
    return { commit: previous, errors: [] };
  }
  const partial = errors.length > 0 || !!incomplete;
  options.closeReport?.(checkpointDetail({ action: partial ? "partial" : "write" }));
  options.updateActivity?.(partial ? "partial" : "write");
  if (configurationNeedsSave(checkpoint.settings)) {
    await sendWrite("settings", () => saveSettings(checkpoint.settings));
    // 그 사이 옛 쓰기가 도착했으면 파일 내용을 알 수 없다. 다음 저장이 다시 쓴다.
    if (!staleWrite.settings) seedSessionConfiguration(checkpoint.settings);
  }
  // saveLocalSession captures display synchronously. Animation after this point
  // prevents reuse but must not make close/update wait for titles to go quiet.
  const capturedDisplayRevision = displayMutationRevision;
  const durable = await sendWrite("session", () =>
    saveLocalSession(
      checkpoint.settings,
      checkpoint.coverage,
      checkpoint.attributionLookupFailed,
      checkpoint.cwdLookupFailed,
    ),
  ).catch((error: unknown) => {
    // 포기한 쓰기가 나중에 DB에 도착할 수 있다. 이전 커밋을 "마지막"으로 재사용하지 않는다.
    if (error instanceof CheckpointStageTimeoutError) lastCommittedCheckpoint = undefined;
    throw error;
  });
  // 저장 직전 새 제목이 관측되면 SQLite가 대화 확정을 철회할 수 있다.
  // 실제 저장 결과를 기준으로 엄격한 검증 대상만 거절한다.
  if (options.requireConclusive && !errors.length) {
    for (const id of durable.unresolvedTerminalIds) {
      if (!options.terminalIds?.length || options.terminalIds.includes(id)) {
        errors.push(`Session attribution is not conclusive for ${id} after commit`);
      }
    }
  }
  checkpoint.settings.workspaces = durable.snapshot.workspaces;
  checkpoint.settings.docks = durable.snapshot.docks;
  // The database has advanced even if a trailing pass subsequently fails.
  // Publish a new reusable commit only after the coordinator succeeds.
  lastCommittedCheckpoint = undefined;
  const receiptToken =
    capturedReceipt && !partial && !durable.needsRetry
      ? await commitSessionReceipt(capturedReceipt, checkpoint.coverage, durable.revision)
      : undefined;
  // Unknown attribution and hidden-pane remounts read these views. Publish only
  // committed metadata, otherwise a later save can resurrect startup-era IDs.
  const savedViews = new Map<string, { [key: string]: unknown }>();
  for (const workspace of checkpoint.settings.workspaces) {
    for (const pane of workspace.panes ?? []) {
      if (pane.layers?.length) {
        for (const layer of pane.layers) savedViews.set(layer.id, layer.view);
      } else if (pane.id && pane.view) {
        savedViews.set(pane.id, pane.view);
      }
    }
  }
  for (const dock of checkpoint.settings.docks ?? []) {
    for (const pane of dock.panes ?? []) savedViews.set(pane.id, pane.view);
  }
  /** The view with committed session fields published, or the same object. */
  function publishedView(id: string, view: ViewInstanceConfig): ViewInstanceConfig {
    const saved = savedViews.get(id);
    if (
      view.type !== "TerminalView" ||
      view !== sourceViews.get(id) ||
      !saved ||
      SESSION_VIEW_FIELDS.every((key) => view[key] === saved[key])
    )
      return view;
    const next: ViewInstanceConfig = { ...view };
    for (const key of SESSION_VIEW_FIELDS) {
      if (saved[key] === undefined) delete next[key];
      else next[key] = saved[key];
    }
    return next;
  }
  function updateSlot(pane: WorkspacePane): WorkspacePane {
    const layers = pane.layers.map((layer) => {
      const view = publishedView(layer.id, layer.view);
      return view === layer.view ? layer : { ...layer, view };
    });
    return layers.every((layer, index) => layer === pane.layers[index])
      ? pane
      : { ...pane, layers };
  }
  function updateDockPane(pane: DockPane): DockPane {
    const view = publishedView(pane.id, pane.view);
    return view === pane.view ? pane : { ...pane, view };
  }
  function updateGroups<P, T extends { panes: P[] }>(groups: T[], update: (pane: P) => P): T[] {
    const updated = groups.map((group) => {
      const panes = group.panes.map(update);
      return panes.every((pane, index) => pane === group.panes[index])
        ? group
        : { ...group, panes };
    });
    return updated.every((group, index) => group === groups[index]) ? groups : updated;
  }
  const revisionBeforePublication = frontendMutationRevision;
  useWorkspaceStore.setState((state) => {
    const workspaces = updateGroups(state.workspaces, updateSlot);
    return workspaces === state.workspaces ? state : { workspaces };
  });
  useDockStore.setState((state) => {
    const docks = updateGroups(state.docks, updateDockPane);
    return docks === state.docks ? state : { docks };
  });
  // These synchronous notifications publish metadata already saved above.
  // Count them in this commit so slow probes do not run twice at close. Any
  // mutation during collection/save still differs and requires a trailing pass.
  const publicationRevision = frontendMutationRevision - revisionBeforePublication;
  return {
    errors,
    commit: {
      checkpointCommitId: durable.revision,
      observedCwds: checkpoint.observedCwds,
      frontendMutationRevision: collectedRevision + publicationRevision,
      displayMutationRevision: capturedDisplayRevision,
      coverage: durable.snapshot.coverage,
      needsRetry: durable.needsRetry,
      unresolvedTerminalIds: durable.unresolvedTerminalIds,
      ...(receiptToken ? { receiptToken } : {}),
    },
  };
}

async function runCheckpointCoordinator(): Promise<SessionCheckpointCommit> {
  try {
    let commit = lastCommittedCheckpoint;
    const failures = new Set<string>();
    do {
      runPasses += 1;
      trailingCheckpointRequested = false;
      const options = pendingOptions;
      pendingOptions = {};
      attributionSkip = options.requireConclusive ? undefined : new AbortController();
      const saved = await persistSessionCore(
        options,
        failures.size ? undefined : commit,
        attributionSkip?.signal,
      );
      commit = saved.commit;
      for (const error of saved.errors) failures.add(error);
      if (commit.frontendMutationRevision !== frontendMutationRevision) {
        trailingCheckpointRequested = true;
      }
      // A normal trigger arriving behind a destructive barrier must not weaken
      // the trailing pass that every waiter ultimately observes.
      if (trailingCheckpointRequested) {
        pendingOptions = mergeCheckpointOptions(pendingOptions, options);
      }
    } while (trailingCheckpointRequested);
    // A partial commit can need a trailing pass too. Never acknowledge the
    // destructive action or hand out a reusable receipt after such a failure.
    if (failures.size) {
      lastCommittedCheckpoint = undefined;
      throw new PartialCheckpointError([...failures].join("\n"));
    }
    // 이 실행의 쓰기 뒤에 옛 쓰기가 도착했으면 DB가 이 커밋과 다를 수 있다. 재사용하지 않는다.
    lastCommittedCheckpoint = staleWrite.session ? undefined : commit;
    return commit;
  } finally {
    // 마지막 판정과 같은 동기 구간에서 비운다. 그 사이에 합류할 틈이 없어야 끝난 실행의
    // 결과를 받는 요청이 생기지 않는다. 실패한 실행에 합류한 요청은 같은 거절을 받았으므로
    // 그 옵션(파괴적 범위, 만료된 업데이트의 보고 콜백)이 다음 실행에 섞이면 안 된다.
    activeCheckpoint = null;
    trailingCheckpointRequested = false;
    pendingOptions = {};
    runPasses = 0;
    attributionSkip = undefined;
  }
}

/** Coalesce overlap into one in-flight write plus one trailing checkpoint. */
export function flushSessionCheckpoint(
  options: SessionCheckpointOptions = {},
): Promise<SessionCheckpointCommit> {
  // Native watchdog/update/eviction requests bypass persistSession(). Once
  // closing starts, only the pre-interrupt close checkpoint may collect state.
  if (
    (preparingUpdate && options.reason !== "update") ||
    (closingDown && options.reason !== "close")
  ) {
    return Promise.reject(new Error("Window close is in progress"));
  }
  if (isSettingsWriteBlocked()) {
    return Promise.reject(
      new Error("Settings persistence is blocked until recovery is acknowledged"),
    );
  }
  pendingOptions = mergeCheckpointOptions(pendingOptions, options);
  if (activeCheckpoint) {
    trailingCheckpointRequested = true;
    // ADR-0403·0411. 뒤따를 저장이 데몬 인계면 귀속을 쓰지 않는다. 진행 중인 일반 저장의
    // 귀속 조회를 끊어 인계가 남의 조회를 기다리지 않게 한다. 그 저장은 조회 실패와
    // 같은 경로(이전 값 보존)로 레이아웃을 남기고 물러난다.
    if (isDaemonHandoff(pendingOptions)) attributionSkip?.abort();
    return activeCheckpoint;
  }
  activeCheckpoint = runCheckpointCoordinator();
  return activeCheckpoint;
}

/**
 * Gathers state from all stores and persists to settings.json via Tauri backend.
 * Called by workspace store save actions and other persistence triggers.
 * No-op if saveBeforeClose() is already in progress (prevents duplicate saves during teardown).
 */
export function persistSession(options: SessionCheckpointOptions = {}): Promise<void> {
  if (closingDown || preparingUpdate || isSettingsWriteBlocked()) return Promise.resolve();
  const pending = flushSessionCheckpoint(options).then(() => {});
  // Background hints may join a failing critical barrier. Handle their rejected
  // promise while preserving the rejection for callers that explicitly await it.
  void pending.catch((error: unknown) => {
    console.warn("[session-checkpoint] Failed to persist session:", error);
  });
  return pending;
}

/**
 * Serialize all terminal outputs and persist session state before window close.
 * Sets closingDown flag to suppress any concurrent persistSession() calls
 * that store actions might trigger during teardown.
 */
export async function saveBeforeClose(
  report?: ProgressReporter,
  exit?: ExitSettings,
): Promise<void> {
  closingDown = true;
  await report?.(checkpointDetail({ action: "save" }));
  let cleanupStarted = false;
  let current = checkpointDetail({ action: "save" });
  const track = (progress: ExitProgress) => {
    current = progress;
    return report?.(progress);
  };
  try {
    const committed = getReusableSessionCheckpointCommit();
    const { token, reusedCheckpoint } = await invoke<{ token: string; reusedCheckpoint: boolean }>(
      "begin_close_checkpoint",
      { committedReceiptToken: committed?.receiptToken },
    );
    let completed = false;
    try {
      if (!isSettingsWriteBlocked()) {
        if (reusedCheckpoint && committed && committed === getReusableSessionCheckpointCommit()) {
          track(checkpointDetail({ action: "reuse" }));
        } else {
          await flushSessionCheckpoint({
            reason: "close",
            closeReport: track,
          });
        }
      }
      cleanupStarted = true;
      await prepareTerminalExit(report && track, exit);
      completed = true;
      track(checkpointDetail({ action: "complete" }));
    } finally {
      await invoke("finish_close_checkpoint", { token, committed: completed });
    }
  } catch (error) {
    const action =
      error instanceof PartialCheckpointError
        ? "recheck"
        : (current.detail?.action ?? (current.stage === "caching" ? "caching" : "interrupting"));
    report?.({ ...current, detail: { action, outcome: "failed" } });
    try {
      // Preserve the other panes' history even on a failed close. Never
      // interrupt running tasks or repeat cleanup that already began.
      if (!cleanupStarted) await cacheTerminalOutputs(report, false);
    } catch (cacheError) {
      throw new Error([String(error), String(cacheError)].join("\n"), { cause: cacheError });
    } finally {
      closingDown = false;
    }
    throw error;
  }
}

/**
 * Explicit-exit preparation after the checkpoint: the optional Ctrl+C
 * cleanup, then the history cache. Never recollect attribution after Ctrl+C.
 * An update must not use this: the PTY daemon keeps every session across the
 * restart (ADR-0308), so interrupting would end the work the update
 * preserves (ADR-0314). Updates use the output cache without this cleanup.
 */
export async function prepareTerminalExit(
  report?: ProgressReporter,
  exit?: ExitSettings,
): Promise<void> {
  await interruptTerminalsOnExit(report, exit);
  await cacheTerminalOutputs(report);
}

/** Serialize and cache every terminal's history for the next launch. */
export async function cacheTerminalOutputs(
  report?: ProgressReporter,
  cleanOrphans = true,
  activity?: UpdateObserver,
  /** 요청이 만료된 뒤 큐에서 차례가 온 저장은 아무것도 쓰지 않는다. */
  isCurrent: () => boolean = () => true,
): Promise<void> {
  return withFullOutputSave(() => {
    if (!isCurrent()) return Promise.reject(new Error("update preparation request expired"));
    return saveAllTerminalOutputs(report, cleanOrphans, activity);
  }, activity);
}

async function saveAllTerminalOutputs(
  report: ProgressReporter | undefined,
  cleanOrphans: boolean,
  activity?: UpdateObserver,
): Promise<void> {
  // 일부 저장 후에는 기존처럼 보고 성공 여부가 실패 ACK나 정리를 바꾸지 않는다.
  const send = report ?? activity?.backgroundReport;
  const progress = send && ((value: ExitProgress) => withStageDeadline("progress", send(value)));
  await progress?.({ stage: "caching", completed: 0, total: null });

  // When settings had a parse error, don't overwrite the user's original file with defaults.
  // Terminal output caching is still safe — only settings.json persistence is blocked.
  if (isSettingsWriteBlocked()) return;

  const activePaneIds = activeOutputIds();

  // 1. Serialize and cache terminal outputs
  const serializeMap = getTerminalSerializeMap();
  const cachePromises: Promise<void>[] = [];
  let completed = 0;
  let serializationFailed = false;
  for (const [paneId, serializeFn] of serializeMap.entries()) {
    try {
      let data = serializeFn();
      if (!data || data.length === 0) {
        completed++;
        continue;
      }
      const maxChars = getMaxCacheChars();
      if (data.length > maxChars) {
        data = truncateFromEnd(data, maxChars);
      }
      if (data.length > 0) {
        const writing = saveOutputCache(paneId, data);
        activity?.watch(paneId, writing, serializeMap.size);
        cachePromises.push(
          writing.then(async () => {
            completed++;
            await progress?.({ stage: "caching", completed, total: serializeMap.size });
          }),
        );
      } else {
        completed++;
      }
    } catch (err) {
      serializationFailed = true;
      console.warn(`[saveBeforeClose] Failed to serialize pane ${paneId}:`, err);
    }
  }

  // Wait for cache writes before cleaning — otherwise clean may race and
  // delete files that are still being written.
  const results = await Promise.allSettled(cachePromises);
  if (report && (serializationFailed || results.some((result) => result.status === "rejected"))) {
    throw new Error(
      "Terminal history could not be saved. Tasks may already have been interrupted.",
    );
  }
  await progress?.({ stage: "caching", completed, total: serializeMap.size });

  // Failed close may have left the previous layout on disk.
  if (!cleanOrphans) return;
  // Clean orphaned cache files after all cache writes have completed.
  activity?.cleanup();
  try {
    await callStage("cleanup", () => cleanTerminalOutputCache(activePaneIds));
  } catch (err) {
    console.warn("[saveBeforeClose] Failed to clean orphaned cache:", err);
  }
}
