//! 숨김 회수와 다시 시작의 시도를 진단 기록에 남긴다 (ADR-0414).
//!
//! 회수가 도는 동안에는 다른 동작의 승인이 거절된다. 회수가 얼마나 자주, 얼마나 오래
//! 돌고 왜 끝나지 못했는지가 남아야 그 거절의 원인을 가를 수 있다. 실패한 숨김 회수는
//! 몇 초마다 다시 시도되므로 같은 단계의 되풀이는 한 줄로 줄인다.
use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::HiddenTerminalEvictionResult;
use crate::constants::{
    APP_LOG_EVICTION_TARGET, DIAGNOSTIC_ID_MAX_CHARS, DIAGNOSTIC_REASON_MAX_CHARS,
    EVICTION_FAILURE_STREAK_GAP, EVICTION_LOG_MAX_TERMINALS, EVICTION_LOG_REPEAT_WINDOW,
};
use crate::lock_ext::MutexExt;

/// 숨김 자동 종료가 요청한 회수. 실패하면 프런트엔드가 스스로 다시 시도한다.
pub(super) const REASON_HIDDEN: &str = "eviction";

/// 시작하지 못한 단계와, 닫은 터미널이 하나도 없는 시도의 사유.
pub(super) const STAGE_BUSY: &str = "busy";
pub(super) const STAGE_DRAIN: &str = "drain";
pub(super) const STAGE_TARGET: &str = "target";
pub(super) const STAGE_CHECKPOINT: &str = "checkpoint";
pub(super) const STAGE_CLOSE: &str = "close";
const NOTHING_CLOSED: &str = "no terminal was closed";

/// 한 번의 회수 시도가 지난 단계와 걸린 시간.
pub(super) struct EvictionTimeline {
    reason: &'static str,
    targets: usize,
    /// 대상 터미널. 되풀이해 실패하는 터미널을 가려낸다.
    terminals: String,
    started: Instant,
    /// 지금 있는 단계. 실패하면 이 단계에서 멈춘 것이다.
    pub(super) stage: &'static str,
    pub(super) drain: Option<Duration>,
    pub(super) checkpoint: Option<Duration>,
    pub(super) close: Option<Duration>,
    /// 이 회수가 도는 동안 거절한 승인 수.
    pub(super) refused: u32,
}

impl EvictionTimeline {
    pub(super) fn start(reason: &'static str, targets: &[String]) -> Self {
        Self {
            reason,
            targets: targets.len(),
            terminals: targets
                .iter()
                .take(EVICTION_LOG_MAX_TERMINALS)
                .map(|id| crate::app_log::clip(id.clone(), DIAGNOSTIC_ID_MAX_CHARS))
                .collect::<Vec<_>>()
                .join(","),
            started: Instant::now(),
            stage: STAGE_BUSY,
            drain: None,
            checkpoint: None,
            close: None,
            refused: 0,
        }
    }

    /// 시도의 결과를 기록할 모습으로 바꾼다.
    pub(super) fn finish(
        self,
        result: &Result<HiddenTerminalEvictionResult, String>,
    ) -> EvictionAttempt {
        let result = match result {
            Ok(closed) if !closed.closed_terminal_ids.is_empty() => {
                let closed = closed.closed_terminal_ids.len();
                AttemptResult::Closed {
                    closed,
                    // 요청한 쪽에 남은 것으로 돌아가는 터미널에는 PTY가 없어 대상이 아니었던
                    // 것도 있다. 대상 가운데 남은 수만 센다.
                    kept: self.targets.saturating_sub(closed),
                }
            }
            // 닫은 것이 없으면 대상이 그대로 남아 다음 주기에 다시 시도된다.
            Ok(_) => AttemptResult::Failed {
                stage: STAGE_CLOSE,
                error: NOTHING_CLOSED.into(),
            },
            Err(error) => AttemptResult::Failed {
                stage: self.stage,
                error: error.clone(),
            },
        };
        EvictionAttempt {
            reason: self.reason,
            targets: self.targets,
            terminals: self.terminals,
            drain: self.drain,
            checkpoint: self.checkpoint,
            close: self.close,
            total: self.started.elapsed(),
            refused: self.refused,
            result,
        }
    }
}

pub(super) struct EvictionAttempt {
    reason: &'static str,
    targets: usize,
    terminals: String,
    drain: Option<Duration>,
    checkpoint: Option<Duration>,
    close: Option<Duration>,
    total: Duration,
    refused: u32,
    result: AttemptResult,
}

enum AttemptResult {
    /// PTY를 닫는 데까지 갔다. `kept`는 대상 가운데 닫지 못해 남은 터미널 수다.
    Closed {
        closed: usize,
        kept: usize,
    },
    Failed {
        stage: &'static str,
        error: String,
    },
}

/// 숨김 회수의 연속 실패.
#[derive(Default)]
pub(super) struct EvictionLog {
    streak: Option<Streak>,
}

struct Streak {
    since: Instant,
    /// 마지막 실패의 시각.
    last: Instant,
    failures: u32,
    /// 마지막으로 남긴 줄의 단계와 시각.
    stage: &'static str,
    logged: Instant,
    /// 그 줄 뒤로 남기지 않은 실패 수.
    unlogged: u32,
}

impl Streak {
    /// 다시 시도가 멈춘 지 오래됐다. 그 뒤의 회수는 이 연속 실패와 이어지지 않는다.
    fn lapsed(&self, now: Instant) -> bool {
        now.saturating_duration_since(self.last) >= EVICTION_FAILURE_STREAK_GAP
    }
}

/// 줄에 싣는 연속 실패의 모습.
#[derive(Debug, PartialEq, Eq)]
struct Repeat {
    failures: u32,
    failing: Duration,
    unlogged: u32,
}

impl EvictionLog {
    /// 지금까지 이어진 숨김 회수 실패 수.
    pub(super) fn failures(&self, now: Instant) -> u32 {
        self.streak
            .as_ref()
            .filter(|streak| !streak.lapsed(now))
            .map_or(0, |streak| streak.failures)
    }

    /// 실패한 숨김 회수를 센다. 남길 줄이면 그 연속 실패의 모습을 돌려준다.
    fn failed(&mut self, stage: &'static str, now: Instant) -> Option<Repeat> {
        let Some(streak) = self.streak.as_mut().filter(|streak| !streak.lapsed(now)) else {
            self.streak = Some(Streak {
                since: now,
                last: now,
                failures: 1,
                stage,
                logged: now,
                unlogged: 0,
            });
            return Some(Repeat {
                failures: 1,
                failing: Duration::ZERO,
                unlogged: 0,
            });
        };
        streak.last = now;
        streak.failures = streak.failures.saturating_add(1);
        if streak.stage == stage
            && now.saturating_duration_since(streak.logged) < EVICTION_LOG_REPEAT_WINDOW
        {
            streak.unlogged = streak.unlogged.saturating_add(1);
            return None;
        }
        streak.stage = stage;
        streak.logged = now;
        Some(Repeat {
            failures: streak.failures,
            failing: now.saturating_duration_since(streak.since),
            unlogged: std::mem::take(&mut streak.unlogged),
        })
    }

    /// 숨김 회수가 끝났다. 앞선 연속 실패가 있었으면 그 모습을 돌려주고 지운다.
    fn recovered(&mut self, now: Instant) -> Option<Repeat> {
        self.streak
            .take()
            .filter(|streak| !streak.lapsed(now))
            .map(|streak| Repeat {
                failures: streak.failures,
                failing: now.saturating_duration_since(streak.since),
                unlogged: streak.unlogged,
            })
    }
}

fn millis(duration: Duration) -> u64 {
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

fn nonzero(count: u32) -> Option<u32> {
    (count > 0).then_some(count)
}

/// 시도 하나를 남긴다. 숨김 회수의 되풀이되는 실패는 한 줄로 줄인다.
pub(super) fn record(log: &Mutex<EvictionLog>, attempt: EvictionAttempt) {
    record_at(log, attempt, Instant::now());
}

fn record_at(log: &Mutex<EvictionLog>, attempt: EvictionAttempt, now: Instant) {
    let hidden = attempt.reason == REASON_HIDDEN;
    let drain_ms = attempt.drain.map(millis);
    let checkpoint_ms = attempt.checkpoint.map(millis);
    let total_ms = millis(attempt.total);
    let refused = nonzero(attempt.refused);
    match attempt.result {
        AttemptResult::Failed { stage, error } => {
            // 사용자가 요청한 다시 시작은 되풀이되지 않는다. 매번 남긴다.
            let repeat = if hidden {
                match log.lock_or_err() {
                    Ok(mut log) => log.failed(stage, now),
                    Err(_) => return,
                }
            } else {
                None
            };
            if hidden && repeat.is_none() {
                return;
            }
            let streak = repeat.filter(|repeat| repeat.failures > 1);
            tracing::warn!(
                target: APP_LOG_EVICTION_TARGET,
                reason = attempt.reason,
                stage,
                error = crate::app_log::clip(error, DIAGNOSTIC_REASON_MAX_CHARS),
                targets = attempt.targets,
                terminals = attempt.terminals,
                drain_ms,
                checkpoint_ms,
                total_ms,
                refused,
                failures = streak.as_ref().map(|repeat| repeat.failures),
                failing_ms = streak.as_ref().map(|repeat| millis(repeat.failing)),
                suppressed = streak.as_ref().and_then(|repeat| nonzero(repeat.unlogged)),
                "terminal eviction failed"
            );
        }
        AttemptResult::Closed { closed, kept } => {
            let streak = if hidden {
                log.lock_or_err()
                    .ok()
                    .and_then(|mut log| log.recovered(now))
            } else {
                None
            };
            tracing::info!(
                target: APP_LOG_EVICTION_TARGET,
                reason = attempt.reason,
                targets = attempt.targets,
                terminals = attempt.terminals,
                closed,
                kept = (kept > 0).then_some(kept),
                drain_ms,
                checkpoint_ms,
                close_ms = attempt.close.map(millis),
                total_ms,
                refused,
                after_failures = streak.as_ref().map(|repeat| repeat.failures),
                failing_ms = streak.as_ref().map(|repeat| millis(repeat.failing)),
                suppressed = streak.as_ref().and_then(|repeat| nonzero(repeat.unlogged)),
                "terminal eviction finished"
            );
        }
    }
}

#[cfg(test)]
mod tests;
