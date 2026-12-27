use super::*;
use serde_json::json;

fn failed(reason: &'static str, stage: &'static str, error: &str) -> EvictionAttempt {
    EvictionAttempt {
        reason,
        targets: 2,
        terminals: "terminal-a,terminal-b".into(),
        drain: Some(Duration::from_millis(12)),
        checkpoint: Some(Duration::from_millis(3_400)),
        close: None,
        total: Duration::from_millis(3_415),
        refused: 4,
        result: AttemptResult::Failed {
            stage,
            error: error.into(),
        },
    }
}

fn closed(reason: &'static str, closed: usize, kept: usize) -> EvictionAttempt {
    EvictionAttempt {
        reason,
        targets: closed + kept,
        terminals: "terminal-a,terminal-b".into(),
        drain: Some(Duration::from_millis(1)),
        checkpoint: Some(Duration::from_millis(250)),
        close: Some(Duration::from_millis(900)),
        total: Duration::from_millis(1_152),
        refused: 0,
        result: AttemptResult::Closed { closed, kept },
    }
}

fn after(start: Instant, seconds: u64) -> Instant {
    start + Duration::from_secs(seconds)
}

#[test]
fn a_failed_eviction_is_recorded_with_the_stage_it_stopped_at_and_its_cost() {
    let captured = crate::app_log::Captured::start();
    let log = Mutex::new(EvictionLog::default());

    record(
        &log,
        failed(REASON_HIDDEN, STAGE_CHECKPOINT, "checkpoint timed out"),
    );

    let entries = captured.entries();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0]["level"], "warn");
    assert_eq!(entries[0]["target"], "laymux::eviction");
    assert_eq!(entries[0]["message"], "terminal eviction failed");
    assert_eq!(
        entries[0]["fields"],
        json!({
            "reason": "eviction",
            "stage": "checkpoint",
            "error": "checkpoint timed out",
            "targets": "2",
            "terminals": "terminal-a,terminal-b",
            "drain_ms": "12",
            "checkpoint_ms": "3400",
            "total_ms": "3415",
            "refused": "4",
        })
    );
    assert_eq!(log.lock().unwrap().failures(Instant::now()), 1);
}

#[test]
fn a_hidden_eviction_that_keeps_failing_at_one_stage_is_recorded_once_per_window() {
    let captured = crate::app_log::Captured::start();
    let log = Mutex::new(EvictionLog::default());
    let start = Instant::now();

    // 5초마다 다시 시도해 5분 동안 60번 실패한다.
    for attempt in 0..60 {
        record_at(
            &log,
            failed(REASON_HIDDEN, STAGE_CHECKPOINT, "not conclusive"),
            after(start, attempt * 5),
        );
    }
    assert_eq!(captured.entries().len(), 1);
    assert_eq!(log.lock().unwrap().failures(after(start, 295)), 60);

    record_at(
        &log,
        failed(REASON_HIDDEN, STAGE_CHECKPOINT, "not conclusive"),
        after(start, 300),
    );

    let entries = captured.entries();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0]["fields"]["failures"], "61");
    assert_eq!(entries[0]["fields"]["failing_ms"], "300000");
    assert_eq!(entries[0]["fields"]["suppressed"], "59");
}

#[test]
fn a_failure_at_another_stage_is_recorded_without_waiting_for_the_window() {
    let captured = crate::app_log::Captured::start();
    let log = Mutex::new(EvictionLog::default());
    let start = Instant::now();

    record_at(
        &log,
        failed(REASON_HIDDEN, STAGE_CHECKPOINT, "not conclusive"),
        start,
    );
    record_at(
        &log,
        failed(REASON_HIDDEN, STAGE_DRAIN, "drain timed out"),
        after(start, 5),
    );

    let entries = captured.entries();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[1]["fields"]["stage"], "drain");
    assert_eq!(entries[1]["fields"]["failures"], "2");
    assert!(entries[1]["fields"].get("suppressed").is_none());
}

#[test]
fn the_eviction_that_ends_a_run_of_failures_says_how_long_it_lasted() {
    let captured = crate::app_log::Captured::start();
    let log = Mutex::new(EvictionLog::default());
    let start = Instant::now();
    for attempt in 0..3 {
        record_at(
            &log,
            failed(REASON_HIDDEN, STAGE_CHECKPOINT, "not conclusive"),
            after(start, attempt * 5),
        );
    }
    captured.entries();

    record_at(&log, closed(REASON_HIDDEN, 2, 0), after(start, 15));

    let entries = captured.entries();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0]["level"], "info");
    assert_eq!(entries[0]["message"], "terminal eviction finished");
    assert_eq!(
        entries[0]["fields"],
        json!({
            "reason": "eviction",
            "targets": "2",
            "terminals": "terminal-a,terminal-b",
            "closed": "2",
            "drain_ms": "1",
            "checkpoint_ms": "250",
            "close_ms": "900",
            "total_ms": "1152",
            "after_failures": "3",
            "failing_ms": "15000",
            "suppressed": "2",
        })
    );
    assert_eq!(log.lock().unwrap().failures(after(start, 15)), 0);
}

#[test]
fn an_eviction_with_no_failures_before_it_carries_no_streak() {
    let captured = crate::app_log::Captured::start();
    let log = Mutex::new(EvictionLog::default());

    record(&log, closed(REASON_HIDDEN, 1, 1));

    let entries = captured.entries();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0]["fields"]["kept"], "1");
    assert!(entries[0]["fields"].get("after_failures").is_none());
}

#[test]
fn a_restart_the_user_asked_for_is_recorded_every_time_and_leaves_the_streak_alone() {
    let captured = crate::app_log::Captured::start();
    let log = Mutex::new(EvictionLog::default());
    let start = Instant::now();
    record_at(
        &log,
        failed(REASON_HIDDEN, STAGE_CHECKPOINT, "not conclusive"),
        start,
    );
    captured.entries();

    for attempt in 1..=3 {
        record_at(
            &log,
            failed("restart", STAGE_BUSY, "already in progress"),
            after(start, attempt),
        );
    }
    record_at(&log, closed("restart", 1, 0), after(start, 4));

    let entries = captured.entries();
    assert_eq!(entries.len(), 4);
    assert_eq!(entries[0]["fields"]["reason"], "restart");
    assert!(entries[0]["fields"].get("failures").is_none());
    assert!(entries[3]["fields"].get("after_failures").is_none());
    assert_eq!(log.lock().unwrap().failures(after(start, 4)), 1);
}

#[test]
fn a_long_error_is_cut() {
    let captured = crate::app_log::Captured::start();
    let log = Mutex::new(EvictionLog::default());

    record(
        &log,
        failed("restart", STAGE_CHECKPOINT, &"x".repeat(5_000)),
    );

    let error = captured.entries()[0]["fields"]["error"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(error.chars().count() <= DIAGNOSTIC_REASON_MAX_CHARS + 1);
}

fn ids(count: usize) -> Vec<String> {
    (0..count)
        .map(|index| format!("terminal-{index}"))
        .collect()
}

#[test]
fn a_timeline_names_its_targets_up_to_a_limit_and_counts_them_all() {
    let attempt = EvictionTimeline::start(REASON_HIDDEN, &ids(2)).finish(&Err("x".into()));
    assert_eq!(attempt.targets, 2);
    assert_eq!(attempt.terminals, "terminal-0,terminal-1");

    let attempt = EvictionTimeline::start(REASON_HIDDEN, &ids(20)).finish(&Err("x".into()));
    assert_eq!(attempt.targets, 20);
    assert_eq!(
        attempt.terminals.split(',').count(),
        EVICTION_LOG_MAX_TERMINALS
    );
}

#[test]
fn a_timeline_that_never_started_reports_the_busy_stage() {
    // 다른 회수가 돌고 있으면 시작하지 못한다.
    let attempt =
        EvictionTimeline::start("restart", &ids(1)).finish(&Err("already in progress".into()));
    assert!(matches!(
        attempt.result,
        AttemptResult::Failed {
            stage: STAGE_BUSY,
            ..
        }
    ));
    assert!(attempt.drain.is_none());
}

fn result(closed: &[&str], failed: &[&str]) -> HiddenTerminalEvictionResult {
    HiddenTerminalEvictionResult {
        closed_terminal_ids: closed.iter().map(|id| id.to_string()).collect(),
        failed_terminal_ids: failed.iter().map(|id| id.to_string()).collect(),
    }
}

#[test]
fn a_timeline_turns_the_outcome_of_an_attempt_into_what_is_recorded() {
    let mut timeline = EvictionTimeline::start(REASON_HIDDEN, &ids(2));
    timeline.stage = STAGE_CHECKPOINT;
    timeline.refused = 3;
    let attempt = timeline.finish(&Err("checkpoint failed".into()));
    assert!(matches!(
        attempt.result,
        AttemptResult::Failed { stage: STAGE_CHECKPOINT, ref error } if error == "checkpoint failed"
    ));
    assert_eq!(attempt.refused, 3);

    let timeline = EvictionTimeline::start(REASON_HIDDEN, &ids(2));
    let attempt = timeline.finish(&Ok(result(&["a"], &["b"])));
    assert!(matches!(
        attempt.result,
        AttemptResult::Closed { closed: 1, kept: 1 }
    ));
}

#[test]
fn an_attempt_that_closed_nothing_counts_as_a_failure_at_close() {
    // 닫지 못한 대상은 그대로 남아 프런트엔드가 다음 주기에 다시 요청한다.
    let timeline = EvictionTimeline::start(REASON_HIDDEN, &ids(1));
    let attempt = timeline.finish(&Ok(result(&[], &["a"])));
    assert!(matches!(
        attempt.result,
        AttemptResult::Failed { stage: STAGE_CLOSE, ref error } if error == NOTHING_CLOSED
    ));
}

#[test]
fn a_terminal_that_was_never_a_target_is_not_counted_as_kept() {
    // PTY가 없어 대상이 아니었던 터미널도 요청한 쪽에는 남은 것으로 돌아간다. 대상은 둘 다 닫혔다.
    let timeline = EvictionTimeline::start(REASON_HIDDEN, &ids(2));
    let attempt = timeline.finish(&Ok(result(&["a", "b"], &["never-started"])));
    assert!(matches!(
        attempt.result,
        AttemptResult::Closed { closed: 2, kept: 0 }
    ));
}

fn three_failures(log: &Mutex<EvictionLog>, start: Instant) {
    for attempt in 0..3 {
        record_at(
            log,
            failed(REASON_HIDDEN, STAGE_CHECKPOINT, "not conclusive"),
            after(start, attempt * 5),
        );
    }
}

#[test]
fn a_run_of_failures_ends_when_the_retries_stop() {
    let captured = crate::app_log::Captured::start();
    let log = Mutex::new(EvictionLog::default());
    let start = Instant::now();
    three_failures(&log, start);
    captured.entries();

    assert_eq!(log.lock().unwrap().failures(after(start, 10)), 3);
    // 숨김을 풀어 다시 시도가 멈췄다. 네 시간 뒤의 실패는 앞의 실패와 이어지지 않는다.
    assert_eq!(log.lock().unwrap().failures(after(start, 4 * 3600)), 0);
    record_at(
        &log,
        failed(REASON_HIDDEN, STAGE_CHECKPOINT, "not conclusive"),
        after(start, 4 * 3600),
    );

    let entries = captured.entries();
    assert_eq!(entries.len(), 1);
    assert!(entries[0]["fields"].get("failures").is_none());
    assert!(entries[0]["fields"].get("failing_ms").is_none());
    assert_eq!(log.lock().unwrap().failures(after(start, 4 * 3600)), 1);
}

#[test]
fn an_eviction_long_after_the_last_failure_carries_no_streak() {
    let captured = crate::app_log::Captured::start();
    let log = Mutex::new(EvictionLog::default());
    let start = Instant::now();
    three_failures(&log, start);
    captured.entries();

    record_at(&log, closed(REASON_HIDDEN, 2, 0), after(start, 4 * 3600));

    let entries = captured.entries();
    assert_eq!(entries.len(), 1);
    assert!(entries[0]["fields"].get("after_failures").is_none());
    assert!(entries[0]["fields"].get("failing_ms").is_none());
}
