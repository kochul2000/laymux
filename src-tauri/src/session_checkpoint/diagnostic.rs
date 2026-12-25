//! 세션 체크포인트 요청의 결과를 `state.db` 옆 파일에 남긴다 (ADR-0411).
//!
//! 릴리스 GUI에는 콘솔이 없어 `tracing` 출력이 남지 않는다. 같은 문구의 시간
//! 초과가 반복돼도 어느 단계가 멈췄는지 알 방법이 없었다. 모든 업데이트 준비와
//! 실패한 요청을 기록해 다음 실패는 추측이 아니라 기록으로 진단한다.
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::SessionCheckpointRequest;
use crate::constants::{
    CHECKPOINT_LOG, CHECKPOINT_LOG_ERROR_MAX_CHARS, CHECKPOINT_LOG_MAX_BYTES,
    CHECKPOINT_PREVIOUS_LOG,
};
use crate::error::AppError;
use crate::lock_ext::MutexExt;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Outcome {
    Ok,
    /// 프론트가 실패로 응답했다. 사유에 멈춘 단계가 들어 있다.
    Failed,
    /// 프론트가 기한 안에 아무 응답도 하지 않았다.
    Timeout,
    /// 응답 채널이 닫혔다.
    Stopped,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CheckpointDiagnostic {
    at_ms: u64,
    request_id: u64,
    reason: &'static str,
    require_conclusive: bool,
    daemon_handoff: bool,
    /// 대상 터미널 수. ID는 남기지 않는다.
    #[serde(skip_serializing_if = "Option::is_none")]
    terminal_count: Option<usize>,
    timeout_ms: u64,
    elapsed_ms: u64,
    outcome: Outcome,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    /// 업데이트 준비가 마지막으로 보고한 진행 상태. 화면에 보이던 단계와 같다.
    #[serde(skip_serializing_if = "Option::is_none")]
    preparation: Option<serde_json::Value>,
    /// 프론트가 침묵했을 때만 잰다. false면 메인 스레드가 막혀 이벤트 전달과
    /// 동기 IPC가 멈춘 상태였다.
    #[serde(skip_serializing_if = "Option::is_none")]
    main_thread_responsive: Option<bool>,
    /// 직전 기록 뒤로 같은 종류(요청 종류와 결과)라서 남기지 않은 실패 수.
    #[serde(skip_serializing_if = "is_zero")]
    suppressed: u32,
}

fn is_zero(count: &u32) -> bool {
    *count == 0
}

/// 같은 종류의 실패가 되풀이될 때 한 줄만 남기는 간격. 숨김 회수처럼 몇 초마다 다시
/// 시도하는 요청이 계속 실패하면 파일이 몇 시간 만에 교체돼 업데이트 준비 기록이 밀려난다.
const REPEAT_WINDOW: Duration = Duration::from_secs(5 * 60);

/// 종류별로 실패를 마지막으로 남긴 시각과 그 뒤로 생략한 수.
#[derive(Default)]
struct Repeats(Vec<Repeat>);

struct Repeat {
    reason: &'static str,
    outcome: Outcome,
    recorded: Instant,
    suppressed: u32,
}

/// Rust가 포기한 뒤에 도착한 프론트 응답. 같은 `requestId`의 시간 초과 기록과 짝을 이룬다.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LateAck {
    at_ms: u64,
    request_id: u64,
    outcome: &'static str,
    /// 프론트가 실패로 답했을 때의 사유. 없으면 저장에 성공했다고 답했다.
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn bounded(text: &str) -> String {
    text.chars().take(CHECKPOINT_LOG_ERROR_MAX_CHARS).collect()
}

/// 기록 실패는 경고로만 남긴다. 응답 처리 결과를 바꾸지 않는다.
pub(super) fn record_late_ack(request_id: u64, error: Option<&str>) {
    let written = crate::local_state::state_path()
        .and_then(|state| write_late_ack(&state.with_file_name(CHECKPOINT_LOG), request_id, error));
    if let Err(error) = written {
        tracing::warn!(%error, "failed to record a late session checkpoint acknowledgement");
    }
}

fn write_late_ack(path: &Path, request_id: u64, error: Option<&str>) -> Result<(), AppError> {
    let line = LateAck {
        at_ms: now_ms(),
        request_id,
        outcome: "lateAck",
        error: error.map(bounded),
    };
    crate::diagnostic_log::append(
        path,
        CHECKPOINT_PREVIOUS_LOG,
        &line,
        CHECKPOINT_LOG_MAX_BYTES,
    )
}

/// `dispatch`에 맡긴 일이 기한 안에 실행되는지 본다. 맡지 못했거나 버려져도 false다.
pub(super) async fn responds_within(
    limit: Duration,
    dispatch: impl FnOnce(Box<dyn FnOnce() + Send>) -> bool,
) -> bool {
    let (ran, seen) = tokio::sync::oneshot::channel();
    let accepted = dispatch(Box::new(move || {
        let _ = ran.send(());
    }));
    accepted && matches!(tokio::time::timeout(limit, seen).await, Ok(Ok(())))
}

pub(super) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_millis() as u64)
}

/// 프론트가 응답을 기다리는 지점. 문자열 원문은 IPC로 받지 않는다.
#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Stage {
    Receipt,
    Cwd,
    Attribution,
    Settings,
    Session,
    ReceiptCommit,
    Outputs,
    Progress,
    Cleanup,
    Display,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum StageOutcome {
    /// 기한 안에 응답하지 않았다.
    Unanswered,
    /// 기한을 넘긴 뒤에 응답했다. `elapsedMs`가 실제로 걸린 시간이다.
    LateOk,
    LateError,
}

/// 기한을 넘긴 프론트 단계와 그 뒤의 늦은 응답. 요청이 저하 저장으로 성공해도
/// 무엇이 얼마나 느렸는지는 남긴다.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StageDiagnostic {
    stage: Stage,
    outcome: StageOutcome,
    elapsed_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StageLine<'a> {
    at_ms: u64,
    #[serde(flatten)]
    event: &'a StageDiagnostic,
}

#[tauri::command(async)]
pub fn record_checkpoint_stage(event: StageDiagnostic) -> Result<(), String> {
    let path = crate::local_state::state_path()?.with_file_name(CHECKPOINT_LOG);
    Ok(write_stage(&path, &event)?)
}

fn write_stage(path: &Path, event: &StageDiagnostic) -> Result<(), AppError> {
    let line = StageLine {
        at_ms: now_ms(),
        event,
    };
    crate::diagnostic_log::append(
        path,
        CHECKPOINT_PREVIOUS_LOG,
        &line,
        CHECKPOINT_LOG_MAX_BYTES,
    )
}

impl CheckpointDiagnostic {
    pub(super) fn new(
        request: &SessionCheckpointRequest,
        elapsed: Duration,
        outcome: Outcome,
        error: Option<&str>,
        preparation: Option<serde_json::Value>,
    ) -> Self {
        Self {
            at_ms: now_ms(),
            request_id: request.request_id,
            reason: request.reason,
            require_conclusive: request.require_conclusive,
            daemon_handoff: request.daemon_handoff,
            terminal_count: request.terminal_ids.as_ref().map(Vec::len),
            timeout_ms: request.timeout_ms,
            elapsed_ms: elapsed.as_millis() as u64,
            outcome,
            error: error.map(bounded),
            preparation,
            main_thread_responsive: None,
            suppressed: 0,
        }
    }

    pub(super) fn with_main_thread(mut self, responsive: Option<bool>) -> Self {
        self.main_thread_responsive = responsive;
        self
    }

    /// 남길 기록만 돌려준다. 업데이트 준비는 성공도 전부 남긴다. 걸린 시간의 추세가
    /// 다음 실패의 전조다. 그 밖의 요청은 평소에도 주기적으로 반복되므로 실패만 남기고,
    /// 같은 종류의 실패는 `REPEAT_WINDOW`에 한 줄로 묶어 생략한 수를 다음 줄에 싣는다.
    fn admitted(mut self, repeats: &mut Repeats, now: Instant) -> Option<Self> {
        if self.reason == "update" {
            return Some(self);
        }
        if self.outcome == Outcome::Ok {
            return None;
        }
        let known = repeats
            .0
            .iter_mut()
            .find(|repeat| repeat.reason == self.reason && repeat.outcome == self.outcome);
        match known {
            Some(repeat) if now.saturating_duration_since(repeat.recorded) < REPEAT_WINDOW => {
                repeat.suppressed = repeat.suppressed.saturating_add(1);
                None
            }
            Some(repeat) => {
                self.suppressed = std::mem::take(&mut repeat.suppressed);
                repeat.recorded = now;
                Some(self)
            }
            None => {
                repeats.0.push(Repeat {
                    reason: self.reason,
                    outcome: self.outcome,
                    recorded: now,
                    suppressed: 0,
                });
                Some(self)
            }
        }
    }
}

/// 기록을 기다리는 한도. 성공한 업데이트는 곧 재시작하므로 기록이 끝나길 잠깐
/// 기다리지만, 응답 없는 디스크가 요청 결과를 붙잡게 두지 않는다.
const RECORD_TIMEOUT: Duration = Duration::from_secs(2);

/// 진단은 요청의 결과를 바꾸지 않는다. 기록 실패와 지연은 경고로만 남긴다.
pub(super) async fn record(event: CheckpointDiagnostic) {
    static REPEATS: Mutex<Repeats> = Mutex::new(Repeats(Vec::new()));
    // 잠금 실패가 기록을 막지는 않는다.
    let admitted = match REPEATS.lock_or_err() {
        Ok(mut repeats) => event.admitted(&mut repeats, Instant::now()),
        Err(_) => Some(event),
    };
    let Some(event) = admitted else {
        return;
    };
    record_within(RECORD_TIMEOUT, event, |event| {
        crate::local_state::state_path()
            .and_then(|state| write(&state.with_file_name(CHECKPOINT_LOG), event))
    })
    .await;
}

async fn record_within(
    limit: Duration,
    event: CheckpointDiagnostic,
    write: impl FnOnce(&CheckpointDiagnostic) -> Result<(), AppError> + Send + 'static,
) {
    let writing = tokio::task::spawn_blocking(move || write(&event));
    match tokio::time::timeout(limit, writing).await {
        Ok(Ok(Ok(()))) => {}
        Ok(Ok(Err(error))) => {
            tracing::warn!(%error, "failed to record a session checkpoint diagnostic");
        }
        Ok(Err(error)) => {
            tracing::warn!(%error, "session checkpoint diagnostic writer stopped");
        }
        Err(_) => tracing::warn!("session checkpoint diagnostic write did not finish in time"),
    }
}

fn write(path: &Path, event: &CheckpointDiagnostic) -> Result<(), AppError> {
    crate::diagnostic_log::append(
        path,
        CHECKPOINT_PREVIOUS_LOG,
        event,
        CHECKPOINT_LOG_MAX_BYTES,
    )
}

#[cfg(test)]
#[path = "diagnostic_tests.rs"]
mod tests;
