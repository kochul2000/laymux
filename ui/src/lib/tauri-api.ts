import { Channel, invoke } from "@tauri-apps/api/core";
import type { TerminalStartupColors } from "./terminal-startup-colors";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open as openInDefaultApp } from "@tauri-apps/plugin-shell";
import { forgetTerminalOutputRecoveryCounters } from "./terminal-output-recovery-metrics";
import { forgetTerminalOutputPipelineCounters } from "./terminal-output-pipeline-metrics";
import { forgetTerminalInputDeliveryCounters } from "./terminal-input-delivery-metrics";
import type { TerminalOutputEnvelopePayload } from "./terminal-output-envelope";
import {
  TerminalOutputBinaryReceiver,
  inputEchoOf,
  type TerminalOutputBinaryNotice,
} from "./terminal-output-binary";
import { terminalInputEcho, type TerminalInputEchoMark } from "./terminal-input-echo";
import type { SyncCwdConfig, SyncCwdDefaults } from "./sync-cwd-config";
import type { TerminalActivityInfo } from "@/stores/terminal-store";
import type { InitialExecutionHost } from "./terminal-execution-host";
import { assertSettingsWriteAllowed } from "./settings-write-guard";
import {
  normalizeComposerStarredEntries,
  type ComposerStarredEntry,
  type ComposerStarredEntryInput,
} from "./terminal-input-composer-state";

export type { SyncCwdConfig, SyncCwdDefaults } from "./sync-cwd-config";

export interface TerminalSessionResult {
  id: string;
  title: string;
  initialExecutionHost: InitialExecutionHost;
  /** Directory the PTY was started in; absent when none could be applied. */
  cwd?: string;
  config: {
    profile: string;
    cols: number;
    rows: number;
    sync_group: string;
    env: [string, string][];
    advertise_true_color: boolean;
  };
}

export interface ViewerStartupRequest {
  command: string;
  path: string;
}

export type TerminalStartupRequest = string | ViewerStartupRequest;

// React effect cleanup cannot await an async close before a replacement
// effect starts. Serialize create/close for each terminal id so an unmount
// during create becomes create→close, and an immediate remount becomes
// create→close→create instead of racing two backend lifecycle commands.
const terminalLifecycleChains = new Map<string, Promise<void>>();

function enqueueTerminalLifecycle<T>(id: string, task: () => Promise<T>): Promise<T> {
  const previous = terminalLifecycleChains.get(id) ?? Promise.resolve();
  const result = previous.catch(() => undefined).then(task);
  const settled = result.then(
    () => undefined,
    () => undefined,
  );
  terminalLifecycleChains.set(id, settled);
  void settled.finally(() => {
    if (terminalLifecycleChains.get(id) === settled) terminalLifecycleChains.delete(id);
  });
  return result;
}

export async function createTerminalSession(
  id: string,
  profile: string,
  cols: number,
  rows: number,
  syncGroup: string,
  cwdSend: boolean = true,
  cwdReceive: boolean = true,
  cwd?: string,
  startup?: TerminalStartupRequest,
  inheritCwdFromProfile?: string,
  startupColors?: TerminalStartupColors,
  onQuickExit?: () => void,
  resumeQuick?: boolean,
): Promise<TerminalSessionResult> {
  const quickExit = onQuickExit ? new Channel<number>(onQuickExit) : undefined;
  const startupCommandOverride = typeof startup === "string" ? startup : null;
  const viewer = startup && typeof startup === "object" ? startup : null;
  return enqueueTerminalLifecycle(id, () =>
    invoke("create_terminal_session", {
      id,
      profile,
      cols,
      rows,
      syncGroup,
      cwdSend,
      cwdReceive,
      cwd: cwd ?? null,
      startupCommandOverride,
      viewer,
      ...(inheritCwdFromProfile ? { inheritCwdFromProfile } : {}),
      ...(quickExit ? { quickExit } : {}),
      ...(resumeQuick ? { resumeQuick: true } : {}),
      ...(startupColors ? { startupColors } : {}),
    }),
  );
}

/**
 * `echoProbe`는 이 입력 뒤의 첫 출력까지를 재려는 표본의 번호다 (ADR-0413).
 * 호스트가 그 출력을 실은 봉투의 알림에 같은 번호를 붙여 돌려준다.
 */
export async function writeToTerminal(id: string, data: string, echoProbe?: number): Promise<void> {
  return invoke(
    "write_to_terminal",
    echoProbe === undefined ? { id, data } : { id, data, echoProbe },
  );
}

/** Rebuild output only; never starts or resumes a child process. */
export function reconnectTerminalSession(
  id: string,
  generation: number,
  cols: number,
  rows: number,
): Promise<number> {
  // A lost reconnect reply must not pin explicit close/restart behind it.
  // The backend claim and exact generation checks arbitrate close/replacement;
  // the mount owner still joins one uncertain reconnect for manual retry.
  return invoke("reconnect_terminal_session", { id, generation, cols, rows });
}

/**
 * Preserve xterm's binary-string contract across JSON IPC. Each UTF-16 code
 * unit represents one raw byte; passing the string itself would UTF-8 encode
 * values above 0x7f in Rust's `String::as_bytes()` path.
 */
export async function writeTerminalBinaryInput(
  id: string,
  generation: number,
  binary: string,
): Promise<void> {
  const data = Array.from(binary, (character) => {
    const value = character.charCodeAt(0);
    if (value > 0xff) {
      throw new Error("xterm binary input contains a non-byte code unit");
    }
    return value;
  });
  return invoke("write_terminal_binary_input", { id, generation, data });
}

export async function writeTerminalProtocolReply(
  id: string,
  generation: number,
  data: string,
): Promise<void> {
  return invoke("write_terminal_protocol_reply", { id, generation, data });
}

export async function writeTerminalBootstrapProtocolReply(
  id: string,
  generation: number,
  data: string,
): Promise<boolean> {
  return invoke("write_terminal_bootstrap_protocol_reply", { id, generation, data });
}

/**
 * Shutdown-only Ctrl+C (issue #451). Sends ETX bypassing the human-control
 * owner gate so kill-on-exit still fires while a remote client holds the
 * control lease. Only ever sends ETX; not a general write path.
 */
export async function interruptTerminalOnExit(id: string): Promise<void> {
  return invoke("interrupt_terminal_on_exit", { id });
}

export async function writeTerminalInput(id: string, text: string, submit: boolean): Promise<void> {
  return invoke("write_terminal_input", { id, text, submit });
}

/**
 * Raw write for a desktop-executed action the Remote lease holder requested
 * (ADR-0271). It carries that lease, so it is accepted only while the lease is
 * active; the Local writes above are rejected while any lease is held.
 */
export async function writeToTerminalForRemote(
  id: string,
  data: string,
  leaseId: string,
): Promise<void> {
  return invoke("write_to_terminal_for_remote", { id, data, leaseId });
}

/** Structured-input form of {@link writeToTerminalForRemote} (ADR-0271). */
export async function writeTerminalInputForRemote(
  id: string,
  text: string,
  submit: boolean,
  leaseId: string,
): Promise<void> {
  return invoke("write_terminal_input_for_remote", { id, text, submit, leaseId });
}

export interface TerminalAttachState {
  version: number;
  generation: number;
  snapshotStartSeq: number;
  snapshotSeq: number;
  sourceStartSeq: number;
  sourceSeq: number;
  snapshotKind: "raw";
  protocolRevision: number;
  modes: { bracketedPaste: boolean };
  geometry: { revision: number; cols: number; rows: number };
}

export interface TerminalOutputAttachmentPayload {
  state: TerminalAttachState;
  snapshot: number[];
  flowControl: {
    token: string;
    windowBytes: number;
    nextEnvelopeId?: number;
  };
}

export interface TerminalOutputAttachFailStoppedPayload {
  kind: "failStopped";
  terminalId: string;
  generation: number;
  reason: string;
}

export type TerminalOutputAttachResult =
  TerminalOutputAttachmentPayload | TerminalOutputAttachFailStoppedPayload;

export interface TerminalOutputDeltaPayload {
  generation: number;
  seqStart: number;
  seqEnd: number;
  data: number[];
  geometry: { revision: number; cols: number; rows: number };
}

export async function attachTerminalOutput(id: string): Promise<TerminalOutputAttachResult> {
  return invoke("attach_terminal_output", { id });
}

export async function acknowledgeTerminalOutput(
  id: string,
  generation: number,
  token: string,
  seq: number,
): Promise<boolean> {
  return invoke("acknowledge_terminal_output", { id, generation, token, seq });
}

export async function acknowledgeTerminalOutputEnvelope(
  id: string,
  generation: number,
  token: string,
  envelopeId: number,
  grantId: string | null,
  seqEnd: number,
): Promise<boolean> {
  return invoke("acknowledge_terminal_output_envelope", {
    id,
    generation,
    token,
    envelopeId,
    grantId,
    seqEnd,
  });
}

export type TerminalOutputEnvelopeRepairStatus =
  | "idle"
  | "eventPending"
  | "exact"
  | "stale"
  | "alreadyReceipted"
  | "receiptAdvanced"
  | "mismatch"
  | "exhausted";

export interface TerminalOutputEnvelopeRepairResponse {
  status: TerminalOutputEnvelopeRepairStatus;
  envelope: TerminalOutputEnvelopePayload | null;
}

export interface TerminalOutputV3RepairRequest {
  terminalId: string;
  generation: number;
  token: string;
  envelopeId: number;
  grantId: string | null;
  seqStart: number;
}

export async function probeTerminalOutputEnvelopes(
  requests: readonly TerminalOutputV3RepairRequest[],
): Promise<("idle" | "repair")[]> {
  return invoke("probe_terminal_output_envelopes", { requests });
}

export async function repairTerminalOutputEnvelope(
  id: string,
  generation: number,
  token: string,
  envelopeId: number,
  grantId: string | null,
  seqStart: number,
): Promise<TerminalOutputEnvelopeRepairResponse> {
  return invoke("repair_terminal_output_envelope", {
    id,
    generation,
    token,
    envelopeId,
    grantId,
    seqStart,
  });
}

export async function holdTerminalOutputContinuation(
  id: string,
  generation: number,
  token: string,
  envelopeId: number,
  grantId: string,
  frameStartSeq: number,
): Promise<boolean> {
  return invoke("hold_terminal_output_continuation", {
    id,
    generation,
    token,
    envelopeId,
    grantId,
    frameStartSeq,
  });
}

export async function closeTerminalOutputContinuation(
  id: string,
  generation: number,
  token: string,
  envelopeId: number,
  grantId: string,
  closeSeq: number,
  reason: string,
): Promise<boolean> {
  return invoke("close_terminal_output_continuation", {
    id,
    generation,
    token,
    envelopeId,
    grantId,
    closeSeq,
    reason,
  });
}

export type TerminalOutputSurfaceFailStopReason =
  "surface_unavailable" | "control_orphan_cap" | "surface_disposed";

export interface TerminalOutputSurfaceFailStoppedPayload {
  terminalId: string;
  generation: number;
  /** Bootstrap/pre-attach failures have no desktop lease yet. */
  leaseToken: string | null;
  /** Backend delivery has a wider typed failure set than the two report inputs. */
  reason: string;
}

/** Best-effort publication of a current desktop v3 surface failure. */
export async function failStopTerminalOutputSurface(
  id: string,
  generation: number,
  token: string,
  reason: TerminalOutputSurfaceFailStopReason,
): Promise<boolean> {
  if (reason === "surface_disposed") {
    return invoke("fail_stop_terminal_output_surface", {
      id,
      generation,
      token,
      reason: "surface_unavailable",
      surfaceDisposed: true,
    });
  }
  return invoke("fail_stop_terminal_output_surface", { id, generation, token, reason });
}

/**
 * Pull the exact byte range this surface lost to a `terminal-output-v2` delivery
 * gap (ADR-0072). `null` means the backend ring can no longer bridge `seq` — the
 * caller must fall back to `attachTerminalOutput`.
 */
export async function resumeTerminalOutput(
  id: string,
  generation: number,
  seq: number,
): Promise<TerminalOutputDeltaPayload | null> {
  return invoke("resume_terminal_output", { id, generation, seq });
}

export interface TerminalGeometryCapabilities {
  exactGeometryCutover: boolean;
  interruptibleRead: boolean;
  followUpIssue: number;
}

export async function getTerminalGeometryCapabilities(): Promise<TerminalGeometryCapabilities> {
  return invoke("get_terminal_geometry_capabilities");
}

export async function resizeTerminal(
  id: string,
  cols: number,
  rows: number,
  exact = false,
): Promise<void> {
  return invoke("resize_terminal", { id, cols, rows, exact });
}

export async function closeTerminalSession(id: string): Promise<void> {
  // A surface that requested close is already gone from the input owner's
  // perspective. Fence its diagnostics before the serialized backend close
  // starts so a prior IPC completion cannot settle into a retired/reused id.
  forgetTerminalInputDeliveryCounters(id);
  terminalInputEcho.forget(id);
  return enqueueTerminalLifecycle(id, async () => {
    try {
      await invoke<void>("close_terminal_session", { id });
    } finally {
      // The output ring, the generation and every sequence the recovery totals
      // describe die with the session, so the diagnostic entry has nothing left
      // to describe. Dropped in `finally` because a failed close still means
      // this id's session is gone as far as the surface is concerned, and a
      // surviving entry would leak one map slot per terminal the window ever
      // opened (issue #607).
      forgetTerminalOutputRecoveryCounters(id);
      forgetTerminalOutputPipelineCounters(id);
      forgetTerminalInputDeliveryCounters(id);
    }
  });
}

export interface HiddenTerminalEvictionResult {
  closedTerminalIds: string[];
  failedTerminalIds: string[];
}

/**
 * Let the backend own the full mutation-drain -> critical checkpoint -> close
 * transaction for hidden PTYs. The returned IDs are the only panes safe to
 * unmount; failures remain live and are retried by the timer.
 */
export async function checkpointAndCloseHiddenTerminals(
  terminalIds: readonly string[],
): Promise<HiddenTerminalEvictionResult> {
  return invoke("checkpoint_and_close_hidden_terminals", { terminalIds });
}

/** Reuse the target-scoped checkpoint/close transaction for an explicit restart. */
export function checkpointAndCloseTerminalForRestart(
  id: string,
  generation?: number,
): Promise<void> {
  return invoke("checkpoint_and_close_terminal_for_restart", {
    id,
    generation: generation ?? null,
  });
}

export async function getSyncGroupTerminals(groupName: string): Promise<string[]> {
  return invoke("get_sync_group_terminals", { groupName });
}

export interface RemoteControlStatus {
  active: boolean;
  leaseId?: string | null;
  remoteAddr?: string | null;
  clientName?: string | null;
  heartbeatTimeoutSeconds: number;
}

export interface RemoteAccessStatus {
  effectiveEnabled: boolean;
  persistentEnabled: boolean;
  runtimeEnabled: boolean;
  authTokenConfigured: boolean;
  effectiveAuthToken: string;
}

export interface CloudStatus {
  connected: boolean;
  instanceId?: string | null;
  lastError?: string | null;
}

export interface AndroidPairingStatus {
  paired: boolean;
  phase: "none" | "pending" | "confirmed";
  endpoint?: string | null;
  instanceId?: string | null;
  expiresAt?: number | null;
  confirmedAt?: number | null;
}

export interface AndroidPairingQr {
  status: AndroidPairingStatus;
  qrSvg: string;
  pairingPayload: string;
}

export async function getRemoteAccessStatus(): Promise<RemoteAccessStatus> {
  return invoke("get_remote_access_status");
}

export async function getAndroidPairingStatus(): Promise<AndroidPairingStatus> {
  return invoke("get_android_pairing_status");
}

export async function createAndroidPairingQr(): Promise<AndroidPairingQr> {
  return invoke("create_android_pairing_qr");
}

export async function revokeAndroidPairing(): Promise<AndroidPairingStatus> {
  return invoke("revoke_android_pairing");
}

export async function setRemoteRuntimeAccess(
  enabled: boolean,
  authToken?: string | null,
): Promise<RemoteAccessStatus> {
  return invoke("set_remote_runtime_access", {
    enabled,
    authToken: authToken ?? null,
  });
}

export async function getRemoteControlStatus(): Promise<RemoteControlStatus> {
  return invoke("get_remote_control_status");
}

export interface HostCandidate {
  kind: "loopback" | "tailscale" | "lan";
  host: string;
  label: string;
}

export async function getRemoteHostCandidates(): Promise<HostCandidate[]> {
  return invoke("get_remote_host_candidates");
}

export async function getCloudStatus(): Promise<CloudStatus> {
  return invoke("get_cloud_status");
}

export async function cloudConnectStart(): Promise<CloudStatus> {
  return invoke("cloud_connect_start");
}

export async function cloudDisconnect(): Promise<CloudStatus> {
  return invoke("cloud_disconnect");
}

export async function reclaimRemoteControl(): Promise<RemoteControlStatus> {
  return invoke("reclaim_remote_control");
}

/** Whether the window is currently viewed over an OS remote-desktop (RDP) session. */
export async function getRemoteSessionActive(): Promise<boolean> {
  return invoke("get_remote_session_active");
}

/** Listen for OS remote-desktop (RDP) session connect/disconnect transitions. */
export function onRemoteSessionChanged(callback: (active: boolean) => void): Promise<UnlistenFn> {
  return listen<boolean>("remote-session-changed", (event) => {
    callback(event.payload);
  });
}

export interface TerminalStateInfo {
  activity: TerminalActivityInfo;
}

/**
 * Snapshot of every live terminal's backend-detected activity. Unlike the
 * `terminal-title-changed` event stream (which only fires on new OSC titles),
 * this is a pull of the current truth — used on mount/reload to re-seed the
 * activity store for already-running interactive apps that emit no further
 * events (e.g. an idle Claude after a webview reload). See ADR-0009.
 */
export async function getTerminalStates(): Promise<Record<string, TerminalStateInfo>> {
  return invoke("get_terminal_states");
}

export interface LxResponse {
  success: boolean;
  data: string | null;
  error: string | null;
}

export async function handleLxMessage(messageJson: string): Promise<LxResponse> {
  return invoke("handle_lx_message", { messageJson });
}

export async function loadSettings(): Promise<Settings> {
  return invoke("load_settings");
}

export interface ValidationWarning {
  path: string;
  message: string;
  repaired: boolean;
}

export type SettingsLoadResult =
  | { status: "ok"; settings: Settings; warnings: ValidationWarning[] }
  | { status: "repaired"; settings: Settings; warnings: ValidationWarning[] }
  /**
   * Type-error paths were dropped in favour of their defaults (ADR-0119).
   * User-authored values were lost, so settings writes stay blocked until the
   * user acknowledges the listed paths.
   *
   * `dropped` are values the user wrote and lost; `warnings` are structures the
   * loader fixed up. They stay apart so "N items removed" counts only losses.
   */
  | {
      status: "recovered";
      settings: Settings;
      dropped: ValidationWarning[];
      warnings: ValidationWarning[];
      settingsPath: string;
      /** SHA-256 of the exact source whose dropped paths were reviewed. */
      recoveryRevision: string;
    }
  | {
      status: "parse_error";
      settings: Settings;
      error: string;
      settingsPath: string;
      storageKind?: "localState";
    };

export async function loadSettingsValidated(): Promise<SettingsLoadResult> {
  return invoke("load_settings_validated");
}

export async function resetSettings(): Promise<Settings> {
  return invoke("reset_settings");
}

export async function acknowledgeSettingsRecovery(
  expectedRecoveryRevision: string,
): Promise<Settings> {
  return invoke("acknowledge_settings_recovery", { expectedRecoveryRevision });
}

export type SettingsRecoveryAcknowledgeError =
  | { kind: "recoveryDocumentRejected"; message: string }
  | { kind: "runtimeReconcileFailed"; message: string };

export function isSettingsRecoveryAcknowledgeError(
  error: unknown,
): error is SettingsRecoveryAcknowledgeError {
  if (!error || typeof error !== "object") return false;
  const candidate = error as Record<string, unknown>;
  return (
    typeof candidate.message === "string" &&
    (candidate.kind === "recoveryDocumentRejected" || candidate.kind === "runtimeReconcileFailed")
  );
}

export async function getSettingsPath(): Promise<string> {
  return invoke("get_settings_path");
}

export async function saveSettings(settings: Settings): Promise<void> {
  assertSettingsWriteAllowed();
  return invoke("save_settings", { settings });
}

export type ComposerStarredEntryPatch = {
  text: string;
  starred: boolean;
  label?: string;
  send?: boolean;
  previousText?: string;
};

export async function setComposerStarredEntry(
  text: string | ComposerStarredEntryPatch,
  starred?: boolean,
): Promise<ComposerStarredEntry[]> {
  const patch: ComposerStarredEntryPatch =
    typeof text === "string" ? { text, starred: starred === true } : text;
  const entries = await invoke<ComposerStarredEntryInput[]>("set_composer_starred_entry", patch);
  return normalizeComposerStarredEntries(entries);
}

export function onComposerStarredEntriesChanged(
  callback: (entries: ComposerStarredEntry[]) => void,
): Promise<UnlistenFn> {
  return listen<ComposerStarredEntryInput[]>("composer-starred-entries-changed", (event) =>
    callback(normalizeComposerStarredEntries(event.payload)),
  );
}

export interface TerminalSessionAttribution {
  generation: number;
  state:
    "identified" | "restorePending" | "fresh" | "noAgent" | "activeButUnidentified" | "unknown";
  provider?: "claude" | "codex" | "grok";
  sessionId?: string;
}

export async function getTerminalSessionAttributions(
  claudeSessionMaxAgeHours?: number,
  codexSessionMaxAgeHours?: number,
  grokSessionMaxAgeHours?: number,
): Promise<Record<string, TerminalSessionAttribution>> {
  return invoke("get_terminal_session_attributions", {
    claudeSessionMaxAgeHours,
    codexSessionMaxAgeHours,
    grokSessionMaxAgeHours,
  });
}

export interface SessionCheckpointRequest {
  requestId: number;
  reason: "watchdog" | "update" | "eviction" | "restart";
  requireConclusive: boolean;
  terminalIds?: string[];
  /** True only for an entirely daemon-owned, nonempty PTY registry after drain. */
  daemonHandoff?: boolean;
  /** How long Rust waits for the ACK. The frontend gives up first (ADR-0411). */
  timeoutMs: number;
  /** Wall-clock time Rust sent the request. A request delivered late has less time left. */
  requestedAtMs: number;
}

export function onSessionCheckpointRequested(
  listener: (request: SessionCheckpointRequest) => void,
): Promise<UnlistenFn> {
  return listen<SessionCheckpointRequest>("session-checkpoint-requested", (event) => {
    listener(event.payload);
  });
}

export async function acknowledgeSessionCheckpoint(
  requestId: number,
  checkpointCommitId?: number,
  error?: string,
): Promise<void> {
  return invoke("acknowledge_session_checkpoint", {
    requestId,
    checkpointCommitId,
    error,
  });
}

export async function loadMemo(key: string): Promise<string> {
  return invoke("load_memo", { key });
}

export async function saveMemo(
  key: string,
  content: string,
  expectedContent: string,
): Promise<void> {
  return invoke("save_memo", { key, content, expectedContent });
}

// ── Claude usage probe (ADR-0102) ────────────────────────────────

/** One usage limit row. `reset` is verbatim Claude Code text, not parsed here. */
export interface UsageLimit {
  percent: number | null;
  reset: string | null;
}

/**
 * Why a probe is or is not reporting numbers. Only `ready` means the
 * percentages are meaningful.
 */
export type UsageProbeStatus =
  | { type: "idle" }
  | { type: "starting" }
  | { type: "ready" }
  | { type: "claudeMissing" }
  | { type: "startupTimeout" }
  | { type: "parseFailed" }
  | { type: "upstreamError"; message: string }
  | { type: "failed"; message: string };

export interface UsageSnapshot {
  /** `CLAUDE_CONFIG_DIR` this snapshot describes; empty = default config dir. */
  configDir: string;
  status: UsageProbeStatus;
  session: UsageLimit;
  weekAll: UsageLimit;
  /**
   * Per-model weekly row. Claude Code names it after the account's model
   * (`Current week (Fable)`, `Current week (Sonnet only)`), so the label travels
   * with it instead of being assumed.
   */
  weekModel: UsageLimit;
  weekModelLabel: string | null;
  plan: string | null;
  model: string | null;
  capturedAtMs: number | null;
  nextQueryAtMs: number | null;
  /** Last captured screen, for diagnosing an upstream TUI change. */
  rawScreen: string | null;
}

export type CodexUsageStatus =
  | { type: "ready" }
  | { type: "codexMissing" }
  | { type: "unauthorized" }
  | { type: "failed"; message: string };

/** Which window of a quota family a limit row describes. */
export type CodexUsageWindowKind = "primary" | "secondary";

export interface CodexUsageLimit {
  key: string;
  label: string;
  kind: CodexUsageWindowKind;
  usedPercent: number;
  windowDurationMins: number;
  resetsAtSecs: number;
}

export interface CodexUsageSnapshot {
  status: CodexUsageStatus;
  limits: CodexUsageLimit[];
  plan: string | null;
  capturedAtMs: number | null;
}

/**
 * Keep a probe alive for `configDir` on behalf of one view instance. Resolves
 * with whatever snapshot is already cached, which may predate this call.
 */
export async function subscribeUsageProbe(
  subscriberId: string,
  configDir: string,
): Promise<UsageSnapshot> {
  return invoke("subscribe_usage_probe", { subscriberId, configDir });
}

/** Release a view instance's claim; the probe stops when none remain. */
export async function unsubscribeUsageProbe(subscriberId: string): Promise<void> {
  return invoke("unsubscribe_usage_probe", { subscriberId });
}

/** Read the cached snapshot without starting a probe. */
export async function getUsageSnapshot(configDir: string): Promise<UsageSnapshot> {
  return invoke("get_usage_snapshot", { configDir });
}

/** Ask a running probe to query now. `false` = no probe was running. */
export async function refreshUsageProbe(configDir: string): Promise<boolean> {
  return invoke("refresh_usage_probe", { configDir });
}

/** Read one local Codex CLI account's structured rate limits. */
export async function getCodexUsageSnapshot(configDir = ""): Promise<CodexUsageSnapshot> {
  return invoke("get_codex_usage_snapshot", { configDir });
}

export type GrokUsageStatus =
  | { type: "idle" }
  | { type: "starting" }
  | { type: "ready" }
  | { type: "grokMissing" }
  | { type: "startupTimeout" }
  | { type: "parseFailed" }
  | { type: "failed"; message: string };

export interface GrokUsageSnapshot {
  configDir: string;
  status: GrokUsageStatus;
  rows: {
    key: string;
    percent: number | null;
    remaining: number | null;
    reset: string | null;
  }[];
  capturedAtMs: number | null;
  nextQueryAtMs: number | null;
  rawScreen: string | null;
}

export async function subscribeGrokUsageProbe(
  subscriberId: string,
  configDir: string,
): Promise<GrokUsageSnapshot> {
  return invoke("subscribe_grok_usage_probe", { subscriberId, configDir });
}

export async function unsubscribeGrokUsageProbe(subscriberId: string): Promise<void> {
  return invoke("unsubscribe_grok_usage_probe", { subscriberId });
}

export async function getGrokUsageSnapshot(configDir = ""): Promise<GrokUsageSnapshot> {
  return invoke("get_grok_usage_snapshot", { configDir });
}

export async function refreshGrokUsageProbe(configDir: string): Promise<boolean> {
  return invoke("refresh_grok_usage_probe", { configDir });
}

export function onGrokUsageSnapshotChanged(
  callback: (snapshot: GrokUsageSnapshot) => void,
): Promise<UnlistenFn> {
  return listen<GrokUsageSnapshot>("grok-usage-snapshot-changed", (event) => {
    callback(event.payload);
  });
}

// -- GitHub issue/PR list (issue #708) --

export type GithubRepoStatus =
  | { type: "ready" }
  /** A read for this repo is already in flight and nothing is cached yet. */
  | { type: "pending" }
  | { type: "notAGithubRepo" }
  | { type: "ghMissing" }
  | { type: "unauthorized" }
  | { type: "failed"; message: string };

export interface GithubItem {
  number: number;
  title: string;
  author: string;
  url: string;
  updatedAt: string;
  labels: string[];
  isDraft: boolean;
  /** Source branch of a PR. Empty for issues, which have no branch. */
  headRefName: string;
}

export interface GithubRepoSnapshot {
  status: GithubRepoStatus;
  /** `owner/repo`, or null when the working dir is not a GitHub repo. */
  repo: string | null;
  repoUrl: string | null;
  issues: GithubItem[];
  pulls: GithubItem[];
  fetchedAtMs: number | null;
}

/** Every mutating action the GitHub view may ask the backend to run. */
export type GithubItemAction =
  "issue.close" | "issue.closeNotPlanned" | "pr.merge" | "pr.squash" | "pr.rebase" | "pr.close";

/**
 * Read the shared open issue/PR snapshot for the repository containing
 * `workingDir`. The backend serves one repository's snapshot from a registry,
 * so polling panes that watch the same repo do not each run `gh`.
 * `force` skips that refresh window for an explicit user refresh.
 */
export async function getGithubRepoSnapshot(
  workingDir: string,
  force = false,
): Promise<GithubRepoSnapshot> {
  return invoke("get_github_repo_snapshot", { workingDir, force });
}

/** Close/merge one issue or PR through `gh`. Rejects with gh's message. */
export async function runGithubItemAction(
  workingDir: string,
  action: GithubItemAction,
  number: number,
): Promise<void> {
  return invoke("run_github_item_action", { workingDir, action, number });
}

/** Listen for fresh usage captures so the view need not poll. */
export function onUsageSnapshotChanged(
  callback: (snapshot: UsageSnapshot) => void,
): Promise<UnlistenFn> {
  return listen<UsageSnapshot>("usage-snapshot-changed", (event) => {
    callback(event.payload);
  });
}

/**
 * Listen for sleep inhibitor changes nobody asked for (ADR-0114).
 *
 * The watchdog can acquire or lose one on its own. The frontend only sends
 * *changes*, so without this the UI would keep showing whatever the last
 * request returned — lit over a machine that is no longer protected, or failed
 * over one that has since recovered.
 */
export function onSleepInhibitChanged(
  callback: (state: { active: boolean; satisfied: boolean }) => void,
): Promise<UnlistenFn> {
  return listen<{ active: boolean; satisfied: boolean }>("sleep-inhibit-changed", (event) => {
    callback(event.payload);
  });
}

export async function saveTerminalOutputCache(paneId: string, data: string): Promise<void> {
  return invoke("save_terminal_output_cache", { paneId, data });
}

export async function loadTerminalOutputCache(paneId: string): Promise<string> {
  return invoke("load_terminal_output_cache", { paneId });
}

export async function cleanTerminalOutputCache(activePaneIds: string[]): Promise<number> {
  return invoke("clean_terminal_output_cache", { activePaneIds });
}

export interface WindowGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
}

export async function saveWindowGeometry(geo: WindowGeometry): Promise<void> {
  return invoke("save_window_geometry", { ...geo });
}

export async function loadWindowGeometry(): Promise<WindowGeometry | null> {
  return invoke("load_window_geometry");
}

export type ClaudeSyncCwdMode = "skip" | "command";
export type ClaudeStatusMessageMode = "bullet" | "title" | "title-bullet" | "bullet-title";
export type CodexStatusMessageMode = ClaudeStatusMessageMode;

export interface ClaudeSettings {
  stateDetection?: "heuristic" | "hooks";
  syncCwd: ClaudeSyncCwdMode;
  /**
   * Command that launches Claude Code (default: "claude"). Flags belong here —
   * session restore appends `--resume <id>` to it.
   */
  command: string;
  /** Whether to restore Claude Code sessions on app restart (default: true). */
  restoreSession: boolean;
  /** Maximum age (hours) for Claude session files. 0 = no limit. Default: 24. */
  sessionMaxAgeHours: number;
  /** Status message display mode (default: "bullet-title"). */
  statusMessageMode: ClaudeStatusMessageMode;
  /** Delimiter between bullet and title when both shown (default: " · "). */
  statusMessageDelimiter: string;
  /** Auto-send a resume message after a session-limit reset (default: true). */
  sessionLimitAutoResume: boolean;
  /** Seconds to wait after the reset time before resuming (default: 60). */
  sessionLimitResumeDelaySeconds: number;
  /** Message sent to resume work after the limit resets (default: "go on"). */
  sessionLimitResumeMessage: string;
}

export interface CodexSettings {
  stateDetection?: "heuristic" | "hooks";
  /** Discard unsent text and verify /status before close/update (default: true). */
  verifySessionOnExit: boolean;
  /**
   * Command that launches the Codex CLI (default: "codex"). Flags belong here —
   * session restore appends `resume <id>` to it.
   */
  command: string;
  /** Whether to restore Codex CLI sessions on app restart (default: true). */
  restoreSession: boolean;
  /** Maximum age (hours) for Codex rollout files. 0 = no limit. Default: 24. */
  sessionMaxAgeHours: number;
  /** Navigate a visible normal-buffer transcript with pointer scrolling (default: true). */
  transcriptScrollEnabled: boolean;
  /** Status message display mode (default: "bullet-title"). */
  statusMessageMode: CodexStatusMessageMode;
  /** Delimiter between bullet and title when both shown (default: " · "). */
  statusMessageDelimiter: string;
}

export async function cancelAppClose(): Promise<void> {
  return invoke("cancel_app_close");
}

export type GrokStatusMessageMode = CodexStatusMessageMode;

export interface GrokSettings {
  stateDetection?: "heuristic" | "hooks";
  command: string;
  restoreSession: boolean;
  sessionMaxAgeHours: number;
  statusMessageMode: GrokStatusMessageMode;
  statusMessageDelimiter: string;
}

/** App-exit behavior (issue #451). */
export interface ExitSettings {
  /** Ask before a desktop window close. Default: true. */
  confirmBeforeExit: boolean;
  /** Send Ctrl+C to all terminals on app exit. Default: false (opt-in). */
  interruptTerminals: boolean;
  /** How many Ctrl+C presses to send per terminal. Clamped 1..=10. Default: 3. */
  interruptRounds: number;
  /** Delay (ms) after the last Ctrl+C so agents can print their session id. Clamped 0..=10000. Default: 700. */
  settleMs: number;
}

export type PaneClearBusyPolicy = "skip" | "interrupt" | "restart";

/** Focused-pane activity-aware clear settings (ADR-0158). */
export interface PaneClearSettings {
  /** Command submitted to a plain shell. Use `cls` for cmd.exe. */
  shellCommand: string;
  /** What to do when the focused activity is busy. */
  busyPolicy: PaneClearBusyPolicy;
  /** Raw Ctrl+C presses before `/clear`/shell clear under `interrupt`. */
  interruptRounds: number;
  /** Prompt repaint delay after the final Ctrl+C. */
  settleMs: number;
}

export interface IssueReporterSettings {
  shell: string;
  paddingTop: number;
  paddingRight: number;
  paddingBottom: number;
  paddingLeft: number;
  fontFamily: string;
  fontSize: number;
  fontWeight: string;
  /** Repository list ("owner/repo"). First entry is the default selection. */
  repositories: string[];
}

export interface MemoParagraphCopySettings {
  enabled: boolean;
  minBlankLines: number;
}

export interface MemoSettings {
  paddingTop: number;
  paddingRight: number;
  paddingBottom: number;
  paddingLeft: number;
  /** Paragraph copy feature: show copy button on hover for paragraphs separated by N+ blank lines. */
  paragraphCopy: MemoParagraphCopySettings;
  /** Automatically copy selected text to clipboard (like terminal copyOnSelect). */
  copyOnSelect: boolean;
  /** Triple-click to select entire paragraph (requires paragraphCopy enabled). */
  tripleClickParagraphSelect: boolean;
  /** Tab indent size (number of spaces). */
  indentSize: number;
  fontFamily: string;
  fontSize: number;
  fontWeight: string;
}

export interface ExtensionViewer {
  extensions: string[];
  command: string;
  profile: string;
}

export interface FileExplorerSettings {
  shellProfile: string;
  paddingTop: number;
  paddingRight: number;
  paddingBottom: number;
  paddingLeft: number;
  fontFamily: string;
  fontSize: number;
  copyOnSelect: boolean;
  extensionViewers: ExtensionViewer[];
}

/** FileViewer body settings — independent of FileExplorerSettings (the directory listing). */
export interface ViewerSettings {
  paddingTop: number;
  paddingRight: number;
  paddingBottom: number;
  paddingLeft: number;
  /** Font family. Empty string = inherit the app base font. */
  fontFamily: string;
  /** Font size. 0 = inherit the app base font size. */
  fontSize: number;
}

/** Palette tokens offered for the `#123` emphasis. Names, so themes still own the hue. */
export type GithubNumberColor =
  "yellow" | "accent" | "green" | "red" | "primary" | "secondary" | "muted";

export interface GithubSettings {
  /** Tab shown when the view first mounts. */
  defaultTab: "issues" | "pulls";
  /** Seconds between snapshot polls. Values below the backend's own refresh
   *  window just re-read its cache instead of hitting `gh` again. */
  refreshSeconds: number;
  /** Hide draft pull requests from the pulls tab. */
  hideDraftPulls: boolean;
  /** Row typeface; "" means the app UI font. */
  fontFamily: string;
  /** Row font size in px for the number and title; secondary columns derive from it. */
  fontSize: number;
  /** Palette token that paints `#123` — a name, never a raw color. */
  numberColor: GithubNumberColor;
  showAuthor: boolean;
  showUpdated: boolean;
  showDraftBadge: boolean;
  /** Labels shown per row; `0` hides the column. */
  labelMaxCount: number;
  /** Widest one label chip may get, in px. */
  labelMaxWidth: number;
}

/** One entry of an archive listing; mirrors Rust `commands::ArchiveEntry`. */
export interface ArchiveEntry {
  name: string;
  size: number;
  compressedSize: number;
  isDirectory: boolean;
}

/**
 * What `read_file_for_viewer` decided a file is. Hand-mirrored from the Rust
 * `FileViewerContent` enum (`commands/file_viewer.rs`) — there is no codegen,
 * so a new variant has to be added on both sides.
 */
export type FileViewerContent =
  | { kind: "text"; content: string; truncated: boolean }
  | { kind: "image"; dataUrl: string }
  | { kind: "pdf"; dataUrl: string }
  | {
      kind: "archive";
      /** `"zip" | "tar" | "tar.gz"`. */
      format: string;
      entries: ArchiveEntry[];
      /** Entries in the archive, which exceeds `entries.length` when capped. */
      totalEntries: number;
      /** Uncompressed bytes across every entry, not only the listed ones. */
      totalBytes: number;
      truncated: boolean;
    }
  | { kind: "binary"; size: number };

/**
 * A whole file for download. Hand-mirrored from the Rust `FileDownloadContent`
 * struct (`commands/file_viewer.rs`).
 */
export type FileDownloadContent = {
  /** File name only — never the host path. */
  name: string;
  mediaType: string;
  base64: string;
  size: number;
};

export type {
  AppearanceSettings,
  PasteSettings,
  TerminalSettings,
  ControlBarSettings,
  DockSettings,
  NotificationSettings,
  WorkspaceDisplaySettings,
  WorkspaceSelectorSettings,
} from "@/stores/settings-store";

export interface ProfileDefaults {
  colorScheme?: string;
  cursorShape?: string;
  cursorBlink?: boolean;
  stabilizeInteractiveCursor?: boolean;
  padding?: PaddingSettings;
  scrollbackLines?: number;
  opacity?: number;
  bellStyle?: string;
  closeOnExit?: string;
  antialiasingMode?: string;
  suppressApplicationTitle?: boolean;
  snapOnInput?: boolean;
  font?: FontSettings;
  restoreCwd?: boolean;
  restoreOutput?: boolean;
  maxOutputCacheKB?: number;
  syncCwd?: SyncCwdConfig;
}

export type CloudAccessMode = "browserAndE2e" | "androidE2eOnly";

export interface RemoteSettings {
  enabled: boolean;
  bindAddress: string;
  allowedOrigins: string[];
  allowedIps: string[];
  tailscaleOnly: boolean;
  authToken: string;
  heartbeatTimeoutSeconds: number;
  /** Android E2E controller lease grace after the app enters background (0..900 seconds). */
  androidBackgroundLeaseSeconds: number;
  autoMobileModeMinWidth: number;
  preferredHost: string;
  customHosts: string[];
  cloudEnabled: boolean;
  relayBaseUrl: string;
  cloudInstanceId?: string | null;
  cloudTunnelUrl?: string | null;
  cloudServerBaseUrl?: string | null;
  cloudAutoReconnect: boolean;
  cloudAccessMode: CloudAccessMode;
  /** Send the desktop terminal font file to remote browsers (ADR-0077). */
  serveTerminalFont: boolean;
  /** Mirror the desktop's placed widgets onto the remote strip (ADR-0124). */
  widgets: boolean;
  /** Largest Remote attachment a client may upload, in MiB (1..10). */
  attachmentMaxMib: number;
  /** Accept any file type as an opaque binary attachment. */
  attachmentAllowAllExtensions: boolean;
  /** Extra extensions stored as opaque binaries beyond image/text/PDF/DOCX/PPTX (lowercase, no dot). */
  attachmentExtraExtensions: string[];
}

export interface Settings {
  localUiState?: import("./local-session").LocalSessionSnapshot["uiState"];
  /** App UI language: "system" (OS locale), "ko", or "en". */
  language?: import("@/stores/settings-store").LanguageSetting;
  /** Two-activation gate for destructive click controls (ADR-0333). */
  confirmDestructiveActions?: boolean;
  colorSchemes: ColorScheme[];
  profiles: Profile[];
  keybindings: Keybinding[];
  defaultProfile: string;
  profileDefaults?: ProfileDefaults;
  syncCwdDefaults?: SyncCwdDefaults;
  viewOrder?: string[];
  appearance: import("@/stores/settings-store").AppearanceSettings;
  layouts: SettingsLayout[];
  workspaces: SettingsWorkspace[];
  docks: DockSetting[];
  workspaceDisplayOrder?: string[];
  paste: import("@/stores/settings-store").PasteSettings;
  terminal: import("@/stores/settings-store").TerminalSettings;
  controlBar: import("@/stores/settings-store").ControlBarSettings;
  usage: import("@/stores/settings-store").UsageSettings;
  widgets: import("@/lib/widget-placement").WidgetsSettings;
  dock: import("@/stores/settings-store").DockSettings;
  paneStack?: import("@/stores/settings-store").PaneStackSettings;
  notifications: import("@/stores/settings-store").NotificationSettings;
  power?: import("@/stores/settings-store").PowerSettings;
  /** Release channel this install follows (ADR-0190). */
  update?: import("@/stores/settings-store").UpdateSettings;
  workspaceSelector: import("@/stores/settings-store").WorkspaceSelectorSettings;
  claude: ClaudeSettings;
  codex?: CodexSettings;
  grok?: GrokSettings;
  exit?: ExitSettings;
  paneClear?: PaneClearSettings;
  memo: MemoSettings;
  issueReporter: IssueReporterSettings;
  fileExplorer: FileExplorerSettings;
  viewer?: ViewerSettings;
  github?: GithubSettings;
  remote?: RemoteSettings;
}

export interface ColorScheme {
  name: string;
  foreground: string;
  background: string;
  cursorColor: string;
  selectionBackground: string;
  black?: string;
  red?: string;
  green?: string;
  yellow?: string;
  blue?: string;
  purple?: string;
  cyan?: string;
  white?: string;
  brightBlack?: string;
  brightRed?: string;
  brightGreen?: string;
  brightYellow?: string;
  brightBlue?: string;
  brightPurple?: string;
  brightCyan?: string;
  brightWhite?: string;
  [key: string]: string | undefined;
}

export interface PaddingSettings {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface Profile {
  name: string;
  commandLine: string;
  startupCommand?: string;
  colorScheme: string;
  startingDirectory: string;
  hidden: boolean;
  cursorShape?: string;
  cursorBlink?: boolean;
  stabilizeInteractiveCursor?: boolean;
  padding?: PaddingSettings;
  scrollbackLines?: number;
  opacity?: number;
  tabTitle?: string;
  bellStyle?: string;
  closeOnExit?: string;
  antialiasingMode?: string;
  suppressApplicationTitle?: boolean;
  snapOnInput?: boolean;
  font?: FontSettings;
  restoreCwd?: boolean;
  restoreOutput?: boolean;
  syncCwd?: SyncCwdConfig;
}

export interface Keybinding {
  keys: string;
  command: string;
}

export interface FontSettings {
  face: string;
  size: number;
  weight?: string;
}

export interface SettingsLayout {
  id: string;
  name: string;
  panes: {
    x: number;
    y: number;
    w: number;
    h: number;
    viewType: string;
    viewConfig?: { type: string; [key: string]: unknown };
    /** Stacked template slot (ADR-0297). */
    layers?: { viewType: string; viewConfig?: { type: string; [key: string]: unknown } }[];
    activeLayerIndex?: number;
  }[];
}

/**
 * On-disk workspace pane (ADR-0297): the legacy compact `view` form, or the
 * stacked `layers` + `activeLayerId` form.
 */
export interface SettingsWorkspacePane {
  id?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  view?: { type: string; [key: string]: unknown };
  layers?: { id: string; view: { type: string; [key: string]: unknown } }[];
  activeLayerId?: string;
}

export interface SettingsWorkspace {
  id: string;
  name: string;
  layoutId?: string; // deprecated — kept for backward compat with old settings.json
  panes: SettingsWorkspacePane[];
}

export interface DockPaneSetting {
  id: string;
  view: { type: string; [key: string]: unknown };
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DockSetting {
  position: string;
  activeView: string | null;
  views: string[];
  visible: boolean;
  size?: number;
  panes?: DockPaneSetting[];
}

export interface SmartPasteResult {
  pasteType: string; // "path" | "text" | "none"
  content: string;
  /** All resolved file paths when the clipboard holds files (issue #325). */
  paths?: string[];
}

/** Perform smart paste: check clipboard for files/images, return path or "none". */
export async function smartPaste(imageDir: string, profile: string): Promise<SmartPasteResult> {
  return invoke("smart_paste", { imageDir, profile });
}

/** Write text to the system clipboard via Tauri backend. */
export async function clipboardWriteText(text: string): Promise<void> {
  return invoke("clipboard_write_text", { text });
}

export async function setTerminalClipboardFocus(
  terminalId: string | null,
  generation: number | null,
): Promise<void> {
  return invoke("set_terminal_clipboard_focus", { terminalId, generation });
}

/** A single directory entry returned by the Rust backend. */
export interface DirEntry {
  name: string;
  isDirectory: boolean;
  isSymlink: boolean;
  isExecutable: boolean;
  size: number;
}

/** List directory contents via Rust std::fs::read_dir. */
export async function listDirectory(
  path: string,
  wslDistro?: string,
  maxEntries?: number,
): Promise<DirEntry[]> {
  return invoke("list_directory", {
    path,
    wslDistro: wslDistro ?? null,
    maxEntries: maxEntries ?? null,
  });
}

/** Filesystem facts about a path (used by the File Explorer address bar, #278). */
export interface PathInfo {
  exists: boolean;
  isDirectory: boolean;
}

/**
 * Resolve a path (WSL/Windows translation handled by the backend) and report
 * whether it exists and is a directory. Never throws on a missing path —
 * returns `{ exists: false }` so the caller can show validation feedback.
 */
export async function statPath(path: string, wslDistro?: string): Promise<PathInfo> {
  return invoke("stat_path", { path, wslDistro: wslDistro ?? null });
}

/** Validate a bounded path-link batch in input order with one WSL resolution pass. */
export async function statPaths(paths: string[], wslDistro?: string): Promise<PathInfo[]> {
  return invoke("stat_paths", { paths, wslDistro: wslDistro ?? null });
}

/**
 * Hand a verified path-link target to the host desktop (issue #687, ADR-0100).
 * `open` uses the host file association (file) or file manager (directory);
 * `reveal` shows the target inside its parent directory.
 *
 * Only a spawn failure rejects — the host decides everything after that, so an
 * "how do you want to open this file?" dialog is a success, not an error.
 */
export async function openInOs(path: string, mode: "open" | "reveal"): Promise<void> {
  return invoke("open_in_os", { path, wslDistro: null, mode });
}

export interface ExportedDiagnostics {
  /** 만든 묶음의 절대 경로. */
  path: string;
  files: number;
}

/**
 * 진단 파일들을 한 묶음으로 만든다 (ADR-0412). 대상과 위치는 Rust가 정한다.
 *
 * 아직 남기지 않은 입력 지연의 분포를 먼저 남겨 묶음에 들게 한다 (ADR-0413).
 */
export async function exportDiagnostics(): Promise<ExportedDiagnostics> {
  await terminalInputEcho.flush();
  return invoke("export_diagnostics");
}

/** Resolve the user's home directory (fallback CWD for File Explorer). */
export async function getHomeDirectory(): Promise<string> {
  return invoke("get_home_directory");
}

/**
 * The directory a pane's shell means by `~` (ADR-0288): the Linux `$HOME` for a
 * WSL pane, the host home otherwise. `null` when it lives elsewhere (direct SSH)
 * or cannot be resolved.
 */
export async function getTerminalHomeDirectory(terminalId: string): Promise<string | null> {
  return invoke("get_terminal_home_directory", { terminalId });
}

/**
 * Whether laymux's WSL runs fall back to the inbox (legacy) WSL client, which
 * creates a console per run, while a WSL terminal is open (ADR-0337).
 */
export async function getLegacyWslNotice(): Promise<boolean> {
  return invoke("get_legacy_wsl_notice");
}

/** Read a file and classify it for the file viewer. */
export async function readFileForViewer(
  path: string,
  maxBytes?: number,
): Promise<FileViewerContent> {
  return invoke("read_file_for_viewer", { path, maxBytes: maxBytes ?? null });
}

/** Path-less desktop viewer signal that Remote heartbeats carry (ADR-0291). */
export interface FileViewerSignal {
  /** A file (not the empty prompt) is on the desktop viewer. */
  open: boolean;
  epoch: string;
  revision: number;
}

export async function reportFileViewerSignal(signal: FileViewerSignal): Promise<void> {
  return invoke("report_file_viewer_signal", { signal });
}

export interface SpreadsheetContent {
  sheetNames: string[];
  sheet: string;
  cells: { row: number; column: number; value: string }[];
  totalRows: number;
  totalColumns: number;
  truncated: boolean;
}

export async function readSpreadsheetForViewer(
  path: string,
  sheet?: string,
): Promise<SpreadsheetContent> {
  return invoke("read_spreadsheet_for_viewer", { path, sheet: sheet ?? null });
}

export interface SpreadsheetWindow {
  sessionId: string;
  content: SpreadsheetContent;
  loadedRows: number;
  hasMore: boolean;
}

export function openSpreadsheetForViewer(path: string, sheet?: string): Promise<SpreadsheetWindow> {
  return invoke("open_spreadsheet_for_viewer", { path, sheet: sheet ?? null });
}

export function nextSpreadsheetForViewer(sessionId: string): Promise<SpreadsheetWindow> {
  return invoke("next_spreadsheet_for_viewer", { sessionId });
}

export function closeSpreadsheetForViewer(sessionId: string): Promise<void> {
  return invoke("close_spreadsheet_for_viewer", { sessionId });
}

/**
 * Read a whole file for handing to the user (ADR-0185). Rejects rather than
 * truncating: a partial save is a corrupt file.
 */
export async function readFileForDownload(
  path: string,
  maxBytes?: number,
): Promise<FileDownloadContent> {
  return invoke("read_file_for_download", { path, maxBytes: maxBytes ?? null });
}

/** Update whether a terminal sends CWD changes to other terminals. */
export async function setTerminalCwdSend(terminalId: string, send: boolean): Promise<void> {
  return invoke("set_terminal_cwd_send", { terminalId, send });
}

/** Update whether a terminal accepts CWD sync from other terminals. */
export async function setTerminalCwdReceive(terminalId: string, receive: boolean): Promise<void> {
  return invoke("set_terminal_cwd_receive", { terminalId, receive });
}

/**
 * 1회성 CWD 전파 (issue #293). 해당 터미널의 현재 CWD 를 sync group 에 한 번 밀어넣는다.
 * 지속 동기화 토글(cwdSend/cwdReceive)과 무관하게, 평소 동기화를 꺼둔 file explorer/viewer 도
 * 이 순간의 CWD 로 따라오게 만든다. 전파할 CWD 가 없으면 백엔드에서 no-op 으로 처리된다.
 */
export async function propagateCwdOnce(terminalId: string): Promise<void> {
  return invoke("propagate_cwd_once", { terminalId });
}

/** Move a terminal to a different sync group in the backend. */
export async function updateTerminalSyncGroup(terminalId: string, newGroup: string): Promise<void> {
  return invoke("update_terminal_sync_group", { terminalId, newGroup });
}

/** Open a URL in the user's default browser via Tauri shell plugin. */
export async function openExternal(url: string): Promise<void> {
  try {
    await openInDefaultApp(url);
  } catch (e) {
    console.error("Failed to open external URL:", url, e);
  }
}

/** Listen for terminal output events from the backend. */
export function onTerminalOutput(
  terminalId: string,
  callback: (data: Uint8Array) => void,
): Promise<UnlistenFn> {
  return listen<number[]>(`terminal-output-${terminalId}`, (event) => {
    callback(new Uint8Array(event.payload));
  });
}

/** Listen for sequenced terminal output used by listener-before-attach surfaces. */
export function onTerminalOutputV2(
  terminalId: string,
  callback: (delta: TerminalOutputDeltaPayload) => void,
): Promise<UnlistenFn> {
  return listen<TerminalOutputDeltaPayload>(`terminal-output-v2-${terminalId}`, (event) => {
    callback(event.payload);
  });
}

/**
 * Listen for bounded v3 terminal output envelopes without copying their payload.
 *
 * `onInputEcho`는 알림이 닿은 그 자리에서 불린다. 봉투를 읽어 오기 전이다 (ADR-0413).
 */
export async function onTerminalOutputV3(
  terminalId: string,
  callback: (envelope: TerminalOutputEnvelopePayload) => void,
  onInvalid: (error: Error) => void = (error) => console.error(error),
  onInputEcho?: (echo: TerminalInputEchoMark, seqStart: number, seqEnd: number) => void,
): Promise<UnlistenFn> {
  const receiver = new TerminalOutputBinaryReceiver(
    (notice) =>
      invoke<ArrayBuffer | number[]>("read_terminal_output_envelope_binary", {
        id: terminalId,
        generation: notice.generation,
        token: notice.leaseToken,
        envelopeId: notice.envelopeId,
        grantId: notice.grantId,
        seqStart: notice.seqStart,
        seqEnd: notice.seqEnd,
      }),
    callback,
    onInvalid,
  );
  try {
    const unlisten = await listen<TerminalOutputEnvelopePayload | TerminalOutputBinaryNotice>(
      `terminal-output-v3-${terminalId}`,
      (event) => {
        // 읽기를 먼저 건다. 재는 일이 출력의 전달을 막지 않는다.
        receiver.accept(event.payload);
        const echo = inputEchoOf(event.payload);
        if (echo && onInputEcho) onInputEcho(echo, event.payload.seqStart, event.payload.seqEnd);
      },
    );
    return () => {
      receiver.dispose();
      unlisten();
    };
  } catch (error) {
    receiver.dispose();
    throw error;
  }
}

/** Listen for the backend delivery owner fail-stopping a v3 surface. */
export function onTerminalOutputFailStopped(
  callback: (failure: TerminalOutputSurfaceFailStoppedPayload) => void,
): Promise<UnlistenFn> {
  return listen<TerminalOutputSurfaceFailStoppedPayload>("terminal-output-fail-stopped", (event) =>
    callback(event.payload),
  );
}

/**
 * Listen for sync-cwd events from the backend.
 *
 * `force`(issue #293): 컨트롤 패널의 "1회 전파" 버튼이 `propagate_cwd_once`(force=true)
 * 로 트리거한 전파에는 true 가 실린다. 평소 동기화를 꺼둔 file explorer 가 이 1회 전파에는
 * 따라오도록 프론트 게이트를 우회하는 데 사용한다.
 */
export function onSyncCwd(
  callback: (data: {
    path: string;
    terminalId: string;
    groupId: string;
    targets: string[];
    force?: boolean;
  }) => void,
): Promise<UnlistenFn> {
  return listen("sync-cwd", (event) => {
    callback(
      event.payload as {
        path: string;
        terminalId: string;
        groupId: string;
        targets: string[];
        force?: boolean;
      },
    );
  });
}

/** Listen for sync-branch events from the backend. */
export function onSyncBranch(
  callback: (data: { branch: string; terminalId: string; groupId: string }) => void,
): Promise<UnlistenFn> {
  return listen("sync-branch", (event) => {
    callback(
      event.payload as {
        branch: string;
        terminalId: string;
        groupId: string;
      },
    );
  });
}

/** Listen for Lx notification events. */
export function onLxNotify(
  callback: (data: { message: string; terminalId: string; level?: string }) => void,
): Promise<UnlistenFn> {
  return listen("lx-notify", (event) => {
    callback(event.payload as { message: string; terminalId: string; level?: string });
  });
}

/** Listen for tab title change events. */
export function onSetTabTitle(
  callback: (data: { title: string; terminalId: string }) => void,
): Promise<UnlistenFn> {
  return listen("set-tab-title", (event) => {
    callback(event.payload as { title: string; terminalId: string });
  });
}

export interface TerminalDisplayClearedEvent {
  terminalId: string;
  generation: number;
  submittedAt: number;
  discardDraft: boolean;
}

export function onTerminalDisplayCleared(
  callback: (data: TerminalDisplayClearedEvent) => void,
): Promise<UnlistenFn> {
  return listen<TerminalDisplayClearedEvent>(
    "terminal-display-cleared",
    (event) => callback(event.payload),
    { target: "main" },
  );
}

/** Command metadata and generation-scoped OSC 133 A/C/D task boundaries. */
export function onCommandStatus(
  callback: (data: {
    terminalId: string;
    command?: string;
    exitCode?: number;
    phase?: "start" | "end" | "prompt";
    /** On `end`: the shell recorded the command as stopped by Ctrl+C (ADR-0341). */
    result?: "interrupted";
    generation?: number;
    activitySequence?: number;
  }) => void,
): Promise<UnlistenFn> {
  return listen("command-status", (event) => {
    callback(
      event.payload as {
        terminalId: string;
        command?: string;
        exitCode?: number;
      },
    );
  });
}

export interface ListeningPort {
  port: number;
  pid: number | null;
  process_name: string | null;
}

/** Get currently listening TCP ports. */
export async function getListeningPorts(): Promise<ListeningPort[]> {
  return invoke("get_listening_ports");
}

/** Get the current git branch for a working directory. */
export async function getGitBranch(workingDir: string): Promise<string | null> {
  return invoke("get_git_branch", { workingDir });
}

/**
 * Resolve a path's git `origin` remote to its GitHub base URL
 * (`https://github.com/{owner}/{repo}`), or null when it is not a
 * GitHub-backed repo. Used to make plain-text `#123` references clickable
 * (issue #439).
 */
export async function resolveGitRemote(path: string): Promise<string | null> {
  return invoke("resolve_git_remote", { path });
}

/** Listen for open-file events from the backend. */
export function onOpenFile(
  callback: (data: { path: string; terminalId: string }) => void,
): Promise<UnlistenFn> {
  return listen("open-file", (event) => {
    callback(event.payload as { path: string; terminalId: string });
  });
}

/** Send an OS-level notification. */
export async function sendOsNotification(title: string, body: string): Promise<void> {
  return invoke("send_os_notification", { title, body });
}

// -- Automation API --

export interface PaneCreationTarget {
  workspaceId: string;
  slotId: string;
  layerIds: string[];
  origin: [string, string];
  terminalIds: string[];
}

export interface AutomationRequest {
  requestId: string;
  category: string;
  target: string;
  method: string;
  params: Record<string, unknown>;
  paneCreationTarget?: PaneCreationTarget;
  /** Wall-clock ms when Rust emitted this request. `Date.now()` − this = queue depth. */
  emittedAtMs: number;
  /**
   * Wall-clock ms after which `bridge_request` has stopped waiting. Past this
   * point a query's answer is worthless, so producing it only takes main-thread
   * time away from catching up (issue #606).
   */
  deadlineMs: number;
}

/** Listen for automation requests from the backend HTTP server. */
export function onAutomationRequest(
  callback: (data: AutomationRequest) => void,
): Promise<UnlistenFn> {
  return listen<AutomationRequest>("automation-request", (event) => {
    callback(event.payload);
  });
}

/** Listen for Direct Remote Mode controller lease changes. */
export function onRemoteControlChanged(
  callback: (data: RemoteControlStatus) => void,
): Promise<UnlistenFn> {
  return listen<RemoteControlStatus>("remote-control-changed", (event) => {
    callback(event.payload);
  });
}

/** Send automation response back to the backend. */
export async function automationResponse(
  requestId: string,
  success: boolean,
  data?: unknown,
  error?: string,
): Promise<void> {
  const responseJson = JSON.stringify({
    requestId,
    success,
    data: data ?? null,
    error: error ?? null,
  });
  return invoke("automation_response", { responseJson });
}

/**
 * Push the frontend's responsiveness vitals into Rust state (issue #606).
 *
 * Served back out by `GET /api/v1/diagnostics/frontend`, which is the only way to
 * read the frontend's condition while its main thread is too busy to answer an
 * `automation-request`.
 */
export async function reportFrontendHealth(report: Record<string, unknown>): Promise<void> {
  return invoke("report_frontend_health", { report });
}

// -- Claude terminal detection (single source of truth in backend) --

/** Listen for Claude Code terminal detection events from the backend PTY callback. */
export function onClaudeTerminalDetected(
  callback: (terminalId: string) => void,
): Promise<UnlistenFn> {
  return listen<string>("claude-terminal-detected", (event) => {
    callback(event.payload);
  });
}

/** Which backend detector armed a `terminal-output-activity` event (ADR-0147).
 *
 *  - `"frame"` — DEC 2026 synchronized-frame burst: the app redrew its own UI.
 *  - `"volume"` — sustained raw PTY byte volume: the pane is producing output,
 *    but nothing says the app redrew anything. Absent on `active: false` and on
 *    the title-spinner path.
 *
 *  Both mean "busy". They differ where a consumer needs the stronger reading —
 *  `markInteractiveAppSuccessOnIdle` treats a working→idle transition as a
 *  finished task, which only follows from the app's own redraw cycle. */
export type TerminalOutputActivitySource = "frame" | "volume";

/** Listen for output activity events from the backend PTY callback.
 *  Emitted (throttled, max 1/sec per terminal per detector) when a pane redraws
 *  its screen or sustains enough raw output volume (ADR-0147).
 *  active=false is sent when a TUI app transitions from working→idle (e.g., task completion). */
export function onTerminalOutputActivity(
  callback: (data: {
    terminalId: string;
    active?: boolean;
    source?: TerminalOutputActivitySource;
  }) => void,
): Promise<UnlistenFn> {
  return listen<{
    terminalId: string;
    active?: boolean;
    source?: TerminalOutputActivitySource;
  }>("terminal-output-activity", (event) => {
    callback(event.payload);
  });
}

/** One pane whose authoritative activity no longer matches what was published. */
export interface ReconciledActivity {
  terminalId: string;
  activity: TerminalActivityInfo;
  /**
   * When the backend derived this verdict, on the same counter the live title
   * path stamps. Taken at snapshot time, so a title resolved while the pass was
   * still walking terminals carries a higher stamp and wins even though this
   * event may arrive after it.
   */
  activitySequence: number;
}

/**
 * Listen for the backend's periodic activity reconcile (ADR-0135).
 *
 * Only panes whose activity changed since the last publish are included. The
 * backend derives these from the authoritative output rings and process/guest
 * liveness, so they are as fresh as the live event path and may be applied the
 * same way — including downgrading a pane the event path left classified as an
 * interactive app after it exited.
 */
export function onTerminalActivityReconciled(
  callback: (entries: ReconciledActivity[]) => void,
): Promise<UnlistenFn> {
  return listen<ReconciledActivity[]>("terminal-activity-reconciled", (event) => {
    callback(event.payload);
  });
}

/** Listen for Claude Code white-● message changes from the backend. */
export function onClaudeMessageChanged(
  callback: (data: { terminalId: string; message: string }) => void,
): Promise<UnlistenFn> {
  return listen<{ terminalId: string; message: string }>("claude-message-changed", (event) => {
    callback(event.payload);
  });
}

/** Register a terminal as running Claude Code in the backend (single source of truth).
 *  Called when the frontend detects Claude from command text (OSC 133 E). */
export async function markClaudeTerminal(id: string): Promise<boolean> {
  return invoke("mark_claude_terminal", { id });
}

/** Register a terminal as running Codex in the backend.
 *  Called when the frontend detects Codex from command text (OSC 133 E). */
export async function markCodexTerminal(id: string): Promise<boolean> {
  return invoke("mark_codex_terminal", { id });
}

/** Register a terminal as running Grok Build in the backend. */
export async function markGrokTerminal(id: string): Promise<boolean> {
  return invoke("mark_grok_terminal", { id });
}

/** Check if a terminal is registered as Claude Code in the backend. */
export async function isClaudeTerminal(id: string): Promise<boolean> {
  return invoke("is_claude_terminal", { id });
}

/** Check if a terminal is registered as Codex in the backend. */
export async function isCodexTerminal(id: string): Promise<boolean> {
  return invoke("is_codex_terminal", { id });
}

/** Resolve Claude Code session IDs for all known Claude terminals.
 *  Returns a map of terminal_id → Claude session ID, or null when the pane is
 *  known to be running Claude but exact session attribution failed closed.
 *  @param sessionMaxAgeHours - Max session age in hours. 0 disables the filter. */
export async function getClaudeSessionIds(
  sessionMaxAgeHours?: number,
): Promise<Record<string, string | null>> {
  return invoke("get_claude_session_ids", {
    sessionMaxAgeHours: sessionMaxAgeHours ?? null,
  });
}

/** Resolve Codex CLI session IDs for all known Codex terminals.
 *  A null value means Codex is active but exact attribution failed closed. */
export async function getCodexSessionIds(
  sessionMaxAgeHours?: number,
): Promise<Record<string, string | null>> {
  return invoke("get_codex_session_ids", {
    sessionMaxAgeHours: sessionMaxAgeHours ?? null,
  });
}

export interface CodexTurnSnapshot {
  generation: number;
  sessionId?: string;
  selectionKey?: string;
  turnId?: string;
  state: "running" | "completed" | "failed" | "interrupted" | "idle" | "unknown";
  submittedInput?: { text: string; timestamp: string };
}

export async function getCodexTurnStates(): Promise<Record<string, CodexTurnSnapshot>> {
  return invoke("get_codex_turn_states");
}

/** Task state an agent recorded in its own session file (ADR-0321). */
export interface AgentSessionState {
  generation: number;
  sessionId: string;
  status: "running" | "idle" | "waiting" | "ended";
  result?: "success" | "interrupted";
  turnId?: string;
  submittedInput?: { text: string; timestamp: string };
}

/** A terminal is missing when its session or recorded state is not known. */
export async function getAgentSessionStates(
  claudeTerminalIds: string[],
  grokTerminalIds: string[],
  inputTerminalIds?: string[],
): Promise<Record<string, AgentSessionState>> {
  return invoke("get_agent_session_states", {
    claudeTerminalIds,
    grokTerminalIds,
    inputTerminalIds,
  });
}

export interface ClaudeTurnRequest {
  terminalId: string;
  key: string;
}

export type ClaudeTurnOutcome = "pending" | "success" | "failure" | "interrupted" | "unknown";

export interface ClaudeTurnResult extends ClaudeTurnRequest {
  outcome: ClaudeTurnOutcome;
}

/** ADR-0340: record each started task's transcript baseline; returns those recorded. */
export async function beginClaudeTurns(
  requests: ClaudeTurnRequest[],
): Promise<ClaudeTurnRequest[]> {
  return invoke("begin_claude_turns", { requests });
}

/** A request is missing when no baseline belongs to it. */
export async function getClaudeTurnResults(
  requests: ClaudeTurnRequest[],
): Promise<ClaudeTurnResult[]> {
  return invoke("get_claude_turn_results", { requests });
}

export async function getGrokSessionIds(
  sessionMaxAgeHours?: number,
): Promise<Record<string, string | null>> {
  return invoke("get_grok_session_ids", {
    sessionMaxAgeHours: sessionMaxAgeHours ?? null,
  });
}

// -- Terminal CWD (single source of truth in backend) --

/** Get CWD for all terminals from backend (single source of truth).
 *  Returns a map of terminal_id → normalized CWD path. */
export async function getTerminalCwds(): Promise<Record<string, string>> {
  return invoke("get_terminal_cwds");
}

/** Listen for CWD change events detected directly from PTY output in the backend. */
export function onTerminalCwdChanged(
  callback: (data: { terminalId: string; cwd: string; cwdSend?: boolean }) => void,
): Promise<UnlistenFn> {
  return listen<{ terminalId: string; cwd: string; cwdSend?: boolean }>(
    "terminal-cwd-changed",
    (event) => {
      callback(event.payload);
    },
  );
}

export interface TerminalTitleChangedData {
  terminalId: string;
  generation?: number;
  appSession?: number;
  title: string;
  interactiveApp: string | null;
  notifyGateArmed: boolean;
  /**
   * True when the backend's Claude/Codex title state machine just
   * observed an explicit exit. Title handlers must drop the
   * `InteractiveApp{Claude|Codex}` pin even if their
   * `shouldPreserveActivityOnTitleReset` heuristic would normally hold
   * it across a shell-prompt title (issue #234 was the reason that
   * heuristic returns `true` unconditionally; this flag is the override
   * that re-introduces a real exit signal).
   */
  interactiveAppExited?: boolean;
  /**
   * When the backend derived the `interactiveApp` / `interactiveAppExited`
   * fields above, on the same counter the reconcile worker stamps. Only the
   * activity is ordered by it — the title itself is always the current one.
   */
  activitySequence?: number;
}

export function onTerminalTitleChanged(
  callback: (data: TerminalTitleChangedData) => void,
): Promise<UnlistenFn> {
  return listen<TerminalTitleChangedData>("terminal-title-changed", (event) => {
    callback(event.payload);
  });
}

// -- Terminal summaries (single source of truth for workspace list) --

export interface TerminalNotificationResponse {
  id: number;
  terminalId: string;
  message: string;
  level: string;
  createdAt: number;
  readAt: number | null;
}

export interface TerminalSummaryResponse {
  id: string;
  profile: string;
  title: string;
  cwd: string | null;
  branch: string | null;
  lastCommand: string | null;
  lastExitCode: number | null;
  lastCommandAt: number | null;
  commandRunning: boolean;
  activity: { type: "shell" } | { type: "running" } | { type: "interactiveApp"; name: string };
  isClaude: boolean;
  claudeMessage: string | null;
  unreadNotificationCount: number;
  latestNotification: TerminalNotificationResponse | null;
}

/** Get comprehensive summary for requested terminals from backend (single source of truth).
 *  Returns all data needed to render WorkspaceSelectorView. */
export async function getTerminalSummaries(
  terminalIds: string[],
): Promise<TerminalSummaryResponse[]> {
  return invoke("get_terminal_summaries", { terminalIds });
}

/**
 * Hold or release the OS sleep inhibitor (ADR-0114). Idempotent — the backend
 * only touches the OS when the state actually changes. Resolves to the state
 * in effect afterwards.
 */
export async function setSleepInhibit(enabled: boolean): Promise<boolean> {
  return invoke("set_sleep_inhibit", { enabled });
}

export type AppUpdateOperation = "idle" | "checking" | "downloading" | "preparing" | "installing";

export type AppUpdateChannel = "stable" | "beta";

export interface AppUpdateStatus {
  /** One attempt after a failed preparation; never bypasses package verification. */
  canForceInstall?: boolean;
  forceInstall?: boolean;
  preparation?: import("./lifecycle-progress").ExitProgress | null;
  enabled: boolean;
  /** Release channel the backend used for the last check (ADR-0190). */
  channel: AppUpdateChannel;
  currentVersion: string;
  availableVersion: string | null;
  notes: string | null;
  publishedAt: string | null;
  operation: AppUpdateOperation;
  downloadedBytes: number;
  totalBytes: number | null;
  checkedAtMs: number | null;
  lastError: string | null;
}

export async function getAppUpdateStatus(): Promise<AppUpdateStatus> {
  return invoke("get_app_update_status");
}

export async function checkAppUpdate(): Promise<AppUpdateStatus> {
  return invoke("check_app_update");
}

export async function installAppUpdate(force = false): Promise<AppUpdateStatus> {
  return invoke("install_app_update", { force });
}

export async function beginAppClose(interruptTerminals: boolean): Promise<void> {
  return invoke("begin_app_close", { interruptTerminals });
}
export async function reportAppUpdatePreparation(
  requestId: number,
  progress: import("./lifecycle-progress").ExitProgress,
): Promise<void> {
  return invoke("report_app_update_preparation", { requestId, progress });
}

export function onAppUpdateStatusChanged(
  callback: (status: AppUpdateStatus) => void,
): Promise<UnlistenFn> {
  return listen<AppUpdateStatus>("app-update-status-changed", (event) => {
    callback(event.payload);
  });
}

/** Mark notifications as read for the given terminal IDs. Returns count of marked. */
export async function markNotificationsRead(terminalIds: string[]): Promise<number> {
  return invoke("mark_notifications_read", { terminalIds });
}
