//! WebView가 보낸 오류와 경고를 같은 파일로 보낸다 (ADR-0412).
use serde::Deserialize;

use super::{clip, FRONTEND};
use crate::constants::{
    FRONTEND_LOG_LATE_MS, FRONTEND_LOG_MESSAGE_MAX_CHARS, FRONTEND_LOG_STACK_MAX_CHARS,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FrontendLevel {
    Error,
    Warn,
    Info,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FrontendLog {
    level: FrontendLevel,
    message: String,
    #[serde(default)]
    stack: Option<String>,
    /// 프론트가 직전에 보낸 기록 뒤로 한도 때문에 보내지 않은 수.
    #[serde(default)]
    suppressed: u32,
    /// 그 수를 세기 시작한 시각.
    #[serde(default)]
    suppressed_since_ms: Option<u64>,
    /// 프론트가 이 사건을 잡은 시각.
    #[serde(default)]
    at_ms: Option<u64>,
    /// 종료 같은 수명 주기 단계. 수명 주기 파일에도 남긴다.
    #[serde(default)]
    lifecycle: bool,
}

/// 건수는 기록 계층이 `FRONTEND` 대상의 한도로 제한한다. 수명 주기 단계는 따로 센다.
pub(crate) fn record_frontend(entry: FrontendLog) {
    emit(entry, crate::frontend_health::epoch_millis());
}

pub(super) fn emit(entry: FrontendLog, now_ms: u64) {
    let message = clip(entry.message, FRONTEND_LOG_MESSAGE_MAX_CHARS);
    let stack = entry
        .stack
        .map(|stack| clip(stack, FRONTEND_LOG_STACK_MAX_CHARS));
    let stack = stack.as_deref();
    let suppressed = (entry.suppressed > 0).then_some(entry.suppressed);
    let suppressed_since_ms = suppressed.and(entry.suppressed_since_ms);
    let lifecycle = entry.lifecycle.then_some(true);
    // 메인 스레드가 막히면 IPC가 닿지 않는다. 기록은 막힘이 풀린 뒤에 한꺼번에 온다.
    let late_ms = entry
        .at_ms
        .and_then(|at_ms| now_ms.checked_sub(at_ms))
        .filter(|late_ms| *late_ms >= FRONTEND_LOG_LATE_MS);
    match entry.level {
        FrontendLevel::Error => tracing::error!(
            target: FRONTEND, stack, suppressed, suppressed_since_ms, lifecycle, late_ms,
            "{message}"
        ),
        FrontendLevel::Warn => tracing::warn!(
            target: FRONTEND, stack, suppressed, suppressed_since_ms, lifecycle, late_ms,
            "{message}"
        ),
        FrontendLevel::Info => tracing::info!(
            target: FRONTEND, stack, suppressed, suppressed_since_ms, lifecycle, late_ms,
            "{message}"
        ),
    }
}
