//! WebView가 보낸 기록이 파일의 한 줄이 되기까지.
use super::{capture, count};
use crate::app_log::frontend::{emit, FrontendLog};
use crate::app_log::{Entry, FRONTEND};
use crate::constants::{
    APP_LOG_CALLSITE_SUSTAINED, FRONTEND_LIFECYCLE_PER_MINUTE, FRONTEND_LOG_LATE_MS,
    FRONTEND_LOG_MESSAGE_MAX_CHARS, FRONTEND_LOG_PER_MINUTE, FRONTEND_LOG_STACK_MAX_CHARS,
};

const NOW_MS: u64 = 1_798_156_800_000;

fn frontend_log(value: serde_json::Value) -> Result<FrontendLog, serde_json::Error> {
    serde_json::from_value(value)
}

#[test]
fn frontend_reports_land_under_the_frontend_target_with_their_level_and_stack() {
    let entries = capture(|| {
        emit(
            frontend_log(serde_json::json!({
                "level": "error", "message": "x is not a function",
                "stack": "TypeError: x is not a function\n    at a (index.js:1:2)",
                "suppressed": 4,
            }))
            .expect("valid"),
            NOW_MS,
        );
        emit(
            frontend_log(serde_json::json!({"level": "warn", "message": "slow"})).expect("valid"),
            NOW_MS,
        );
        emit(
            frontend_log(serde_json::json!({
                "level": "info", "message": "app close: forced by the user", "lifecycle": true,
            }))
            .expect("valid"),
            NOW_MS,
        );
    });

    assert_eq!(entries.len(), 3);
    assert!(entries.iter().all(|entry| entry.target == FRONTEND));
    assert_eq!(entries[0].level, "error");
    assert_eq!(entries[0].message, "x is not a function");
    assert!(entries[0].fields["stack"].contains("at a (index.js:1:2)"));
    assert_eq!(entries[0].suppressed, 4);
    assert!(!entries[0].fields.contains_key("suppressed"));
    assert_eq!(entries[1].level, "warn");
    assert!(entries[1].fields.is_empty());
    assert_eq!(entries[2].level, "info");
    // 종료 단계는 수명 주기 파일에도 간다. 표시는 파일의 내용이 아니다.
    let lifecycle: Vec<bool> = entries.iter().map(|entry| entry.lifecycle).collect();
    assert_eq!(lifecycle, [false, false, true]);
    assert!(entries[2].fields.is_empty());
    // 모두 같은 전달 지점을 지나므로 위치를 남기지 않는다.
    assert!(entries.iter().all(|entry| entry.src.is_none()));
}

#[test]
fn a_frontend_report_that_arrives_late_says_how_late() {
    let report = |at_ms: u64| {
        frontend_log(serde_json::json!({"level": "warn", "message": "slow", "atMs": at_ms}))
            .expect("valid")
    };
    let entries = capture(|| {
        emit(report(NOW_MS - FRONTEND_LOG_LATE_MS + 1), NOW_MS);
        emit(report(NOW_MS - 38_000), NOW_MS);
        // 앞선 시계는 늦은 것이 아니다.
        emit(report(NOW_MS + 5_000), NOW_MS);
    });

    assert!(entries[0].fields.is_empty());
    assert_eq!(entries[1].fields["late_ms"], "38000");
    assert!(entries[2].fields.is_empty());
}

#[test]
fn frontend_reports_are_cut_and_unknown_shapes_are_refused() {
    let entries = capture(|| {
        emit(
            frontend_log(serde_json::json!({
                "level": "error",
                "message": "m".repeat(FRONTEND_LOG_MESSAGE_MAX_CHARS + 10),
                "stack": "s".repeat(FRONTEND_LOG_STACK_MAX_CHARS + 10),
            }))
            .expect("valid"),
            NOW_MS,
        );
    });
    assert_eq!(
        entries[0].message.chars().count(),
        FRONTEND_LOG_MESSAGE_MAX_CHARS + 1
    );
    assert_eq!(
        entries[0].fields["stack"].chars().count(),
        FRONTEND_LOG_STACK_MAX_CHARS + 1
    );

    assert!(frontend_log(serde_json::json!({"level": "debug", "message": "x"})).is_err());
    assert!(frontend_log(serde_json::json!({"level": "warn"})).is_err());
    assert!(
        frontend_log(serde_json::json!({"level": "warn", "message": "x", "path": "C:/x"})).is_err()
    );
}

/// 저마다 다른 문구. 같은 문구는 1분 한도보다 먼저 한 시간 한도에 닿는다.
fn flood(index: u32) -> String {
    format!("flood {}", "x".repeat(index as usize + 1))
}

/// 프론트의 자체 제한이 깨져도 파일을 지킨다.
#[test]
fn frontend_reports_beyond_the_minute_budget_are_skipped_and_counted() {
    let entries = capture(|| {
        for index in 0..FRONTEND_LOG_PER_MINUTE + 3 {
            emit(
                frontend_log(serde_json::json!({"level": "warn", "message": flood(index)}))
                    .expect("valid"),
                NOW_MS,
            );
        }
    });

    let recorded = entries
        .iter()
        .filter(|entry| entry.message.starts_with("flood"))
        .count();
    assert_eq!(recorded, FRONTEND_LOG_PER_MINUTE as usize);
    let skipped = entries.last().expect("a summary");
    assert_eq!(skipped.message, "records skipped");
    assert_eq!(skipped.target, FRONTEND);
    assert_eq!(skipped.src, None);
    assert_eq!(skipped.fields["count"], "3");
}

#[test]
fn frontend_lifecycle_steps_do_not_share_the_console_budget() {
    let report = |value: serde_json::Value| emit(frontend_log(value).expect("valid"), NOW_MS);
    let step = || {
        report(serde_json::json!({
            "level": "info", "message": "app close: forced by the user", "lifecycle": true,
        }));
    };
    let entries = capture(|| {
        for index in 0..FRONTEND_LOG_PER_MINUTE + 3 {
            report(serde_json::json!({"level": "warn", "message": flood(index)}));
        }
        // 콘솔 기록이 한도를 다 써도 종료 단계는 남는다.
        for _ in 0..FRONTEND_LIFECYCLE_PER_MINUTE + 2 {
            step();
        }
    });

    assert_eq!(
        count(&entries, "app close: forced by the user"),
        FRONTEND_LIFECYCLE_PER_MINUTE as usize
    );
    let skipped: Vec<&Entry> = entries
        .iter()
        .filter(|entry| entry.message == "records skipped")
        .collect();
    assert_eq!(skipped.len(), 2);
    // 건너뛴 종료 단계의 수는 수명 주기 파일에도 남는다.
    let steps = skipped.iter().find(|entry| entry.lifecycle).expect("steps");
    assert_eq!(steps.target, FRONTEND);
    assert_eq!(steps.fields["count"], "2");
    let console = skipped
        .iter()
        .find(|entry| !entry.lifecycle)
        .expect("console");
    assert_eq!(console.fields["count"], "3");
}

#[test]
fn a_frontend_report_says_since_when_it_left_records_out() {
    let entries = capture(|| {
        emit(
            frontend_log(serde_json::json!({
                "level": "warn", "message": "slow", "suppressed": 2,
                "suppressedSinceMs": NOW_MS - 500,
            }))
            .expect("valid"),
            NOW_MS,
        );
        emit(
            frontend_log(serde_json::json!({
                "level": "warn", "message": "other", "suppressedSinceMs": NOW_MS - 500,
            }))
            .expect("valid"),
            NOW_MS,
        );
    });

    assert_eq!(entries[0].suppressed, 2);
    assert_eq!(
        entries[0].fields["suppressed_since_ms"],
        (NOW_MS - 500).to_string()
    );
    // 건너뛴 것이 없으면 시각도 뜻이 없다.
    assert!(entries[1].fields.is_empty());
}

/// 프론트는 같은 문구를 줄여 보내고 줄인 수를 다음 기록에 싣는다. 그 기록을 여기서 또 버려도
/// 발생 수는 남아야 한다.
#[test]
fn a_repeated_frontend_warning_keeps_every_count_and_does_not_silence_other_errors() {
    let sent = APP_LOG_CALLSITE_SUSTAINED + 10;
    let report = |level: &str, message: String, suppressed: u32| {
        let value = serde_json::json!({
            "level": level, "message": message, "suppressed": suppressed,
        });
        emit(frontend_log(value).expect("valid"), NOW_MS);
    };
    let entries = capture(|| {
        for index in 0..sent {
            report(
                "warn",
                format!("[sync] retry {index} for pane-4f{index}"),
                11,
            );
        }
        report("error", "x is not a function".into(), 0);
    });

    assert_eq!(count(&entries, "x is not a function"), 1);
    let repeated: Vec<&Entry> = entries
        .iter()
        .filter(|entry| entry.message.starts_with("[sync]"))
        .collect();
    assert_eq!(repeated.len(), APP_LOG_CALLSITE_SUSTAINED as usize);
    // 조용해지는 이유가 마지막 줄에 있다.
    let marked: Vec<bool> = repeated
        .iter()
        .map(|entry| entry.fields.contains_key("hourly_limit"))
        .collect();
    assert_eq!(marked.iter().filter(|marked| **marked).count(), 1);
    assert_eq!(marked.last(), Some(&true));
    let skipped: u32 = entries
        .iter()
        .filter(|entry| entry.message == "records skipped")
        .map(|entry| entry.fields["count"].parse::<u32>().expect("a count"))
        .sum();
    assert_eq!(skipped, 10 * (1 + 11));
}
