use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::error::AppError;
use crate::lock_ext::MutexExt;
use crate::state::AppState;

mod close;
#[cfg(test)]
use close::run_hidden_close_batch;
pub use close::*;
pub(crate) mod codex_status;
pub(crate) mod diagnostic;
mod eviction;
mod eviction_record;
mod hints;
mod mutation;
pub(crate) use hints::CheckpointHints;
use mutation::DetachedMutationKind;
pub(crate) mod receipt;
pub(crate) mod update;
pub use eviction::TerminalMutationPermit;
#[cfg(test)]
mod eviction_tests;
#[cfg(test)]
mod pane_creation_tests;

pub const EVENT_SESSION_CHECKPOINT_REQUESTED: &str = "session-checkpoint-requested";
const CHECKPOINT_RESPONSE_TIMEOUT: Duration = Duration::from_secs(20);
const UPDATE_PREPARATION_TIMEOUT: Duration = Duration::from_secs(20);
const CHECKPOINT_WATCHDOG_INTERVAL: Duration = Duration::from_secs(5 * 60);
const FINALIZATION_DRAIN_TIMEOUT: Duration = Duration::from_secs(16);
const FINALIZATION_DRAIN_POLL: Duration = Duration::from_millis(10);

type CheckpointResponse = Result<u64, String>;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionCheckpointRequest {
    request_id: u64,
    reason: &'static str,
    require_conclusive: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    terminal_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    daemon_handoff: bool,
    /// How long Rust waits for the ACK. The frontend gives up earlier and
    /// reports the stage that did not answer (ADR-0411).
    timeout_ms: u64,
    /// Wall-clock send time. A frontend that receives the event late knows
    /// how much of the wait is left, or that nobody is waiting any more.
    requested_at_ms: u64,
}

/// 프론트가 침묵했을 때 메인 스레드가 살아 있는지 확인하는 한도.
const MAIN_THREAD_PROBE_TIMEOUT: Duration = Duration::from_secs(2);

fn response_timeout(reason: &str) -> Duration {
    if reason == "update" {
        CHECKPOINT_RESPONSE_TIMEOUT + UPDATE_PREPARATION_TIMEOUT
    } else {
        CHECKPOINT_RESPONSE_TIMEOUT
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HiddenTerminalEvictionResult {
    closed_terminal_ids: Vec<String>,
    failed_terminal_ids: Vec<String>,
}

/// Backend-owned request/ack rendezvous and destructive-finalization gate.
pub struct SessionCheckpointRuntime {
    pub(crate) receipts: Mutex<receipt::ReceiptRegistry>,
    pub(crate) hints: hints::CheckpointHints,
    pub(crate) codex_status: Mutex<Option<codex_status::CodexStatusCheckpoint>>,
    update_request_id: AtomicU64,
    next_request_id: AtomicU64,
    pending: Mutex<HashMap<u64, tokio::sync::oneshot::Sender<CheckpointResponse>>>,
    finalizing: AtomicBool,
    close_checkpoint_committed: AtomicBool,
    eviction: Mutex<eviction::EvictionAdmission>,
    /// 회수 시도의 연속 실패. 진단 기록이 되풀이를 한 줄로 줄이는 데 쓴다 (ADR-0414).
    eviction_log: Mutex<eviction_record::EvictionLog>,
    admission_changed: tokio::sync::Notify,
    pub(crate) pane_creation_stopped: tokio::sync::Notify,
    active_mutations: AtomicUsize,
    active_non_global_bridge_actions: AtomicUsize,
    detached_mutations: Mutex<HashMap<String, DetachedMutationKind>>,
    retired_pty_completions: Mutex<Vec<crate::pty_control::PtyControlCompletion>>,
}

/// Admission token held until an app-approved mutation has fully settled.
pub struct SessionMutationPermit<'a> {
    runtime: &'a SessionCheckpointRuntime,
}

impl Default for SessionCheckpointRuntime {
    fn default() -> Self {
        Self {
            receipts: Mutex::new(receipt::ReceiptRegistry::default()),
            hints: hints::CheckpointHints::default(),
            codex_status: Mutex::new(None),
            update_request_id: AtomicU64::new(0),
            next_request_id: AtomicU64::new(1),
            pending: Mutex::new(HashMap::new()),
            finalizing: AtomicBool::new(false),
            close_checkpoint_committed: AtomicBool::new(false),
            eviction: Mutex::new(eviction::EvictionAdmission::default()),
            eviction_log: Mutex::new(eviction_record::EvictionLog::default()),
            admission_changed: tokio::sync::Notify::new(),
            pane_creation_stopped: tokio::sync::Notify::new(),
            active_mutations: AtomicUsize::new(0),
            active_non_global_bridge_actions: AtomicUsize::new(0),
            detached_mutations: Mutex::new(HashMap::new()),
            retired_pty_completions: Mutex::new(Vec::new()),
        }
    }
}

impl Drop for SessionMutationPermit<'_> {
    fn drop(&mut self) {
        self.runtime.active_mutations.fetch_sub(1, Ordering::AcqRel);
    }
}

impl SessionCheckpointRuntime {
    pub(crate) fn is_finalizing(&self) -> bool {
        self.finalizing.load(Ordering::Acquire)
    }

    pub(crate) fn close_cleanup_allowed(&self) -> bool {
        self.is_finalizing() && self.close_checkpoint_committed.load(Ordering::Acquire)
    }

    pub(crate) fn commit_close_checkpoint(&self) {
        self.close_checkpoint_committed
            .store(true, Ordering::Release);
    }

    pub(crate) fn owns_update_checkpoint(&self, request_id: u64) -> Result<bool, String> {
        Ok(self.is_finalizing()
            && self.update_request_id.load(Ordering::Acquire) == request_id
            && self.has_pending_request(request_id)?)
    }
    pub fn has_pending_request(&self, request_id: u64) -> Result<bool, String> {
        Ok(self.pending.lock_or_err()?.contains_key(&request_id))
    }
    pub fn ensure_mutations_allowed(&self) -> Result<(), String> {
        self.check_mutation_admission(true).map_err(Into::into)
    }

    fn check_mutation_admission(&self, count: bool) -> Result<(), AppError> {
        if self.is_finalizing() {
            return Err(AppError::SessionFinalizing);
        }
        let mut admission = self.eviction.lock_or_err()?;
        if admission.targets.is_empty() {
            Ok(())
        } else {
            Err(admission.refuse(count))
        }
    }

    fn begin_finalization(&self) -> Result<(), String> {
        self.finalizing
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map_err(|_| "destructive session finalization is already in progress")?;
        self.pane_creation_stopped.notify_waiters();
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn begin_finalization_for_test(&self) -> Result<(), String> {
        self.begin_finalization()
    }

    pub fn cancel_finalization(&self) {
        self.close_checkpoint_committed
            .store(false, Ordering::Release);
        self.finalizing.store(false, Ordering::Release);
    }

    pub fn begin_mutation(&self) -> Result<SessionMutationPermit<'_>, String> {
        self.admit_mutation(true).map_err(Into::into)
    }

    fn admit_mutation(&self, count: bool) -> Result<SessionMutationPermit<'_>, AppError> {
        self.check_mutation_admission(count)?;
        self.active_mutations.fetch_add(1, Ordering::AcqRel);
        if let Err(error) = self.check_mutation_admission(count) {
            self.active_mutations.fetch_sub(1, Ordering::AcqRel);
            return Err(error);
        }
        Ok(SessionMutationPermit { runtime: self })
    }

    /// TerminalView cleanup cannot remain mounted to retry a close rejected by
    /// a transient destructive fence. Keep that close outside the admitted set
    /// until finalization is cancelled, then acquire the normal race-safe
    /// permit. A successful updater exits the process with the waiter still
    /// parked, while a failed checkpoint releases it to dispose the orphaned
    /// backend PTY.
    pub async fn begin_mutation_after_finalization(&self) -> SessionMutationPermit<'_> {
        // 통과할 때까지 되묻는다. 회수가 돌려보낸 요청으로는 한 번만 센다.
        let mut count = true;
        loop {
            match self.admit_mutation(count) {
                Ok(permit) => return permit,
                Err(AppError::HiddenTerminalEviction) => count = false,
                Err(_) => {}
            }
            tokio::time::sleep(FINALIZATION_DRAIN_POLL).await;
        }
    }

    /// Preserve a faulted worker acknowledgement after its handle leaves the
    /// live registry. The close mutation permit is still held while this is
    /// registered, so finalization cannot observe a gap between the two.
    pub(crate) fn quarantine_retired_pty_completion(
        &self,
        completion: crate::pty_control::PtyControlCompletion,
    ) -> Result<(), String> {
        if completion.is_complete() {
            return Ok(());
        }
        let mut completions = self.retired_pty_completions.lock_or_err()?;
        completions.retain(|pending| !pending.is_complete());
        completions.push(completion);
        Ok(())
    }

    pub async fn begin_finalization_and_drain(&self, state: &AppState) -> Result<(), String> {
        self.begin_finalization()?;
        let drained = tokio::time::timeout(FINALIZATION_DRAIN_TIMEOUT, async {
            loop {
                let local_drained = self.active_mutations.load(Ordering::Acquire) == 0
                    && self
                        .active_non_global_bridge_actions
                        .load(Ordering::Acquire)
                        == 0
                    && self.terminal_mutations_drained()?;
                let terminal_drained =
                    crate::remote_server::human_control_operations_drained(state)?;
                let pty_drained = pty_control_operations_drained(state)?;
                if local_drained && terminal_drained && pty_drained {
                    return Ok::<(), String>(());
                }
                tokio::time::sleep(FINALIZATION_DRAIN_POLL).await;
            }
        })
        .await;
        match drained {
            Ok(Ok(())) => Ok(()),
            Ok(Err(error)) => {
                self.cancel_finalization();
                Err(error)
            }
            Err(_) => {
                self.cancel_finalization();
                Err("destructive session mutation drain timed out".into())
            }
        }
    }

    /// Rust 쪽 대기. 프론트는 이보다 먼저 스스로 포기하고 멈춘 단계를 알린다
    /// (ADR-0411). 여기서 시간이 다 되면 프론트가 요청을 받지 못했거나 응답할
    /// 수 없는 상태다.
    async fn await_response(
        &self,
        request_id: u64,
        receiver: tokio::sync::oneshot::Receiver<CheckpointResponse>,
        timeout: Duration,
    ) -> (CheckpointResponse, diagnostic::Outcome) {
        match tokio::time::timeout(timeout, receiver).await {
            Ok(Ok(Ok(commit))) => (Ok(commit), diagnostic::Outcome::Ok),
            Ok(Ok(Err(error))) => (Err(error), diagnostic::Outcome::Failed),
            Ok(Err(_)) => (
                Err("frontend session checkpoint responder stopped".into()),
                diagnostic::Outcome::Stopped,
            ),
            Err(_) => {
                if let Ok(mut pending) = self.pending.lock_or_err() {
                    pending.remove(&request_id);
                }
                (
                    Err(format!(
                        "frontend session checkpoint timed out: no response within {}s",
                        timeout.as_secs()
                    )),
                    diagnostic::Outcome::Timeout,
                )
            }
        }
    }

    fn complete(&self, request_id: u64, response: CheckpointResponse) -> Result<(), String> {
        let sender = self
            .pending
            .lock_or_err()?
            .remove(&request_id)
            .ok_or_else(|| format!("session checkpoint request {request_id} is not pending"))?;
        sender
            .send(response)
            .map_err(|_| format!("session checkpoint request {request_id} is no longer waiting"))
    }
}

/// A direct PTY caller may have timed out after faulting the input while its
/// platform worker is still unwinding. Such a caller has already dropped its
/// lexical mutation permit, so finalization must also inspect every live PTY's
/// lifecycle completion before declaring the app quiescent.
fn pty_control_operations_drained(state: &AppState) -> Result<bool, String> {
    let handles: Vec<_> = state.pty_handles.lock_or_err()?.values().cloned().collect();
    let live_drained = handles.iter().all(|handle| {
        handle
            .pending_control_completion()
            .is_none_or(|completion| completion.is_complete())
    });
    if !live_drained {
        return Ok(false);
    }
    let mut retired = state
        .session_checkpoint
        .retired_pty_completions
        .lock_or_err()?;
    retired.retain(|completion| !completion.is_complete());
    Ok(retired.is_empty())
}

pub async fn request_frontend_checkpoint(
    app: &AppHandle,
    state: &AppState,
    reason: &'static str,
    require_conclusive: bool,
) -> Result<u64, String> {
    if reason == "update" {
        return update::request(app, state).await;
    }
    request_frontend_checkpoint_for_terminals(app, state, reason, require_conclusive, None, false)
        .await
}

async fn request_frontend_checkpoint_for_terminals(
    app: &AppHandle,
    state: &AppState,
    reason: &'static str,
    require_conclusive: bool,
    terminal_ids: Option<Vec<String>>,
    daemon_handoff: bool,
) -> Result<u64, String> {
    let request_id = state
        .session_checkpoint
        .next_request_id
        .fetch_add(1, Ordering::Relaxed);
    let (sender, receiver) = tokio::sync::oneshot::channel();
    state
        .session_checkpoint
        .pending
        .lock_or_err()?
        .insert(request_id, sender);

    if reason == "update" {
        state
            .session_checkpoint
            .update_request_id
            .store(request_id, Ordering::Release);
    }

    let timeout = response_timeout(reason);
    let request = SessionCheckpointRequest {
        request_id,
        reason,
        require_conclusive,
        terminal_ids,
        daemon_handoff,
        timeout_ms: timeout.as_millis() as u64,
        requested_at_ms: diagnostic::now_ms(),
    };
    if let Err(error) = app.emit(EVENT_SESSION_CHECKPOINT_REQUESTED, request.clone()) {
        let _ = state
            .session_checkpoint
            .pending
            .lock_or_err()?
            .remove(&request_id);
        return Err(format!(
            "failed to request a frontend session checkpoint: {error}"
        ));
    }

    let started = Instant::now();
    let (result, outcome) = state
        .session_checkpoint
        .await_response(request_id, receiver, timeout)
        .await;
    let elapsed = started.elapsed();
    // 프론트가 침묵한 이유를 가른다. 메인 스레드가 막혀 있으면 이벤트 전달과 동기
    // IPC가 함께 멈춰 프론트는 요청을 받지도 응답하지도 못한다.
    let main_thread = if outcome == diagnostic::Outcome::Timeout {
        let app = app.clone();
        let responsive = diagnostic::responds_within(MAIN_THREAD_PROBE_TIMEOUT, move |probe| {
            app.run_on_main_thread(probe).is_ok()
        });
        Some(responsive.await)
    } else {
        None
    };
    let event = diagnostic::CheckpointDiagnostic::new(
        &request,
        elapsed,
        outcome,
        result.as_ref().err().map(String::as_str),
        (reason == "update")
            .then(|| state.app_update.preparation_diagnostic())
            .flatten(),
    )
    .with_main_thread(main_thread);
    diagnostic::record(event).await;
    result
}

#[tauri::command(async)]
pub fn acknowledge_session_checkpoint(
    request_id: u64,
    checkpoint_commit_id: Option<u64>,
    error: Option<String>,
    state: State<'_, std::sync::Arc<AppState>>,
) -> Result<(), String> {
    let response = match (checkpoint_commit_id, error) {
        (Some(commit_id), None) => Ok(commit_id),
        (_, Some(error)) => Err(error),
        _ => Err("frontend did not provide a session checkpoint result".into()),
    };
    let answered = response.as_ref().err().cloned();
    let completed = state.session_checkpoint.complete(request_id, response);
    if completed.is_err() {
        // Rust는 이미 포기했다. 프론트가 살아 있었는지와 무엇을 답했는지를 남긴다.
        diagnostic::record_late_ack(request_id, answered.as_deref());
    }
    completed
}

pub fn start_watchdog(app: AppHandle, state: std::sync::Arc<AppState>) {
    hints::start(app, state);
}

#[cfg(test)]
mod tests;
