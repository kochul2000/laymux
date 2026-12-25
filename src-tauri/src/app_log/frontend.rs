//! WebView가 보낸 오류와 경고를 같은 파일로 보낸다 (ADR-0412).
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Deserialize;

use super::{clip, FRONTEND};
use crate::constants::{
    FRONTEND_LOG_LATE_MS, FRONTEND_LOG_MESSAGE_MAX_CHARS, FRONTEND_LOG_PER_MINUTE,
    FRONTEND_LOG_STACK_MAX_CHARS,
};
use crate::lock_ext::MutexExt;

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
    /// 프론트가 같은 문구라서 보내지 않은 수.
    #[serde(default)]
    suppressed: u32,
    /// 프론트가 이 사건을 잡은 시각.
    #[serde(default)]
    at_ms: Option<u64>,
}

const BUDGET_WINDOW: Duration = Duration::from_secs(60);

/// 한 구간에 받은 수와 그 뒤로 버린 수. 프론트의 자체 제한이 깨져도 파일을 지킨다.
pub(super) struct Budget {
    started: Instant,
    used: u32,
    refused: u32,
}

/// 받을 요청이면 직전에 버린 수를 돌려준다.
pub(super) fn admit(budget: &mut Option<Budget>, now: Instant) -> Option<u32> {
    let budget = budget.get_or_insert(Budget {
        started: now,
        used: 0,
        refused: 0,
    });
    if now.saturating_duration_since(budget.started) >= BUDGET_WINDOW {
        budget.started = now;
        budget.used = 0;
    }
    if budget.used >= FRONTEND_LOG_PER_MINUTE {
        budget.refused = budget.refused.saturating_add(1);
        return None;
    }
    budget.used += 1;
    Some(std::mem::take(&mut budget.refused))
}

pub(crate) fn record_frontend(entry: FrontendLog) {
    static BUDGET: Mutex<Option<Budget>> = Mutex::new(None);
    // 잠금 실패가 기록을 막지는 않는다.
    let refused = match BUDGET.lock_or_err() {
        Ok(mut budget) => match admit(&mut budget, Instant::now()) {
            Some(refused) => refused,
            None => return,
        },
        Err(_) => 0,
    };
    emit(entry, refused, crate::frontend_health::epoch_millis());
}

pub(super) fn emit(entry: FrontendLog, refused: u32, now_ms: u64) {
    let message = clip(entry.message, FRONTEND_LOG_MESSAGE_MAX_CHARS);
    let stack = entry
        .stack
        .map(|stack| clip(stack, FRONTEND_LOG_STACK_MAX_CHARS));
    let stack = stack.as_deref();
    let suppressed = entry.suppressed.saturating_add(refused);
    let suppressed = (suppressed > 0).then_some(suppressed);
    // 메인 스레드가 막히면 IPC가 닿지 않는다. 기록은 막힘이 풀린 뒤에 한꺼번에 온다.
    let late_ms = entry
        .at_ms
        .and_then(|at_ms| now_ms.checked_sub(at_ms))
        .filter(|late_ms| *late_ms >= FRONTEND_LOG_LATE_MS);
    match entry.level {
        FrontendLevel::Error => {
            tracing::error!(target: FRONTEND, stack, suppressed, late_ms, "{message}")
        }
        FrontendLevel::Warn => {
            tracing::warn!(target: FRONTEND, stack, suppressed, late_ms, "{message}")
        }
        FrontendLevel::Info => {
            tracing::info!(target: FRONTEND, stack, suppressed, late_ms, "{message}")
        }
    }
}
