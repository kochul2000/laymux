use std::sync::Arc;
use std::time::{Duration, Instant};

use tracing_subscriber::layer::{Layer, SubscriberExt};

use super::entry::source_file;
use super::frontend::{emit, FrontendLog};
use super::limiter::{Limiter, Skipped};
use super::writer::{Message, Queue};
use super::{clip, policy, subscriber, AppLogLayer, Captured, Entry, FRONTEND, LIFECYCLE};
use crate::constants::{
    APP_LOG_CALLSITE_BURST, APP_LOG_CALLSITE_WINDOW, APP_LOG_FIELD_MAX_CHARS, APP_LOG_MAX_FIELDS,
    APP_LOG_MESSAGE_MAX_CHARS, FRONTEND_LOG_LATE_MS, FRONTEND_LOG_MESSAGE_MAX_CHARS,
    FRONTEND_LOG_PER_MINUTE, FRONTEND_LOG_STACK_MAX_CHARS,
};

/// 이 스레드의 사건만 받는 프로덕션 계층으로 실행하고 큐에 들어간 기록을 돌려준다.
/// `flush`가 하듯 끝에서 남기지 않은 수를 거둔다.
fn capture(run: impl FnOnce()) -> Vec<Entry> {
    let (queue, receiver, _dropped) = Queue::for_test(1024);
    let layer = AppLogLayer::new(queue);
    let shared = Arc::clone(&layer.0);
    let subscriber = tracing_subscriber::registry().with(layer.with_filter(policy()));
    tracing::subscriber::with_default(subscriber, run);
    shared.report_skipped();
    receiver
        .try_iter()
        .filter_map(|message| match message {
            Message::Entry { entry, .. } => Some(entry),
            Message::Flush(_) => None,
        })
        .collect()
}

fn messages(entries: &[Entry]) -> Vec<&str> {
    entries.iter().map(|entry| entry.message.as_str()).collect()
}

fn count(entries: &[Entry], message: &str) -> usize {
    entries
        .iter()
        .filter(|entry| entry.message == message)
        .count()
}

#[test]
fn other_modules_see_their_records_in_the_file_format() {
    let captured = Captured::start();
    tracing::warn!(target: LIFECYCLE, stage = "Preparing", "update failed");

    let entries = captured.entries();
    assert_eq!(
        entries[0]["fields"],
        serde_json::json!({"stage": "Preparing"})
    );
    assert_eq!(entries[0]["pid"], std::process::id());
    // 어느 파일로 갈지는 파일의 내용이 아니다.
    assert!(entries[0].get("lifecycle").is_none());
}

#[test]
fn warnings_and_errors_are_recorded_from_any_crate_but_information_only_from_the_app() {
    let entries = capture(|| {
        tracing::error!(target: "wry::webview", "third party error");
        tracing::warn!(target: "rmcp::service", "third party warning");
        tracing::info!(target: "rmcp::service", "third party information");
        tracing::info!("app information");
        tracing::info!(target: LIFECYCLE, "lifecycle step");
        tracing::debug!("app debug");
        tracing::debug!(target: LIFECYCLE, "lifecycle debug");
    });

    assert_eq!(
        messages(&entries),
        [
            "third party error",
            "third party warning",
            "app information",
            "lifecycle step"
        ]
    );
    assert_eq!(entries[0].level, "error");
    assert_eq!(entries[1].level, "warn");
    assert_eq!(entries[2].level, "info");
    assert_eq!(entries[0].target, "wry::webview");
    assert!(entries[2].target.starts_with("laymux"));
    // 수명 주기 단계만 수명 주기 파일에도 간다.
    let lifecycle: Vec<bool> = entries.iter().map(|entry| entry.lifecycle).collect();
    assert_eq!(lifecycle, [false, false, false, true]);
}

#[test]
fn terminal_byte_traces_stay_out_of_the_file() {
    let entries = capture(|| {
        tracing::info!(target: crate::pty_trace::TARGET, preview = "typed text", "PTY write");
    });

    assert!(entries.is_empty());
}

#[test]
fn an_entry_keeps_the_message_the_fields_and_the_call_site() {
    let error = std::io::Error::other("disk is gone");
    let line = line!() + 2;
    let entries = capture(|| {
        tracing::warn!(%error, attempts = 3, stage = ?Some("download"), name = "plain", "update failed");
    });

    let entry = &entries[0];
    assert_eq!(entry.message, "update failed");
    assert_eq!(
        entry.src.as_deref(),
        Some(format!("app_log/tests.rs:{line}").as_str())
    );
    assert_eq!(entry.fields["error"], "disk is gone");
    assert_eq!(entry.fields["attempts"], "3");
    assert_eq!(entry.fields["stage"], "Some(\"download\")");
    assert_eq!(entry.fields["name"], "plain");
    assert_eq!(entry.suppressed, 0);
    assert_eq!(entry.pid, std::process::id());
    assert!(entry.at_ms > 1_600_000_000_000);
}

/// 힌트가 풀리면 `log` 크레이트의 추적 기록까지 구독자에 닿아 뜨거운 경로가 느려진다.
#[test]
fn the_file_layer_keeps_the_global_level_at_info() {
    use tracing::level_filters::LevelFilter;
    use tracing::Subscriber;
    use tracing_subscriber::EnvFilter;

    let (queue, _receiver, _dropped) = Queue::for_test(1);
    let with_file = subscriber(EnvFilter::new("info"), Some(AppLogLayer::new(queue)));
    let without_file = subscriber(EnvFilter::new("info"), None);

    assert_eq!(with_file.max_level_hint(), Some(LevelFilter::INFO));
    assert_eq!(without_file.max_level_hint(), Some(LevelFilter::INFO));
}

#[test]
fn the_call_site_is_a_path_inside_its_crate() {
    assert_eq!(
        source_file(r"src-tauri\src\commands\app_update.rs"),
        "commands/app_update.rs"
    );
    assert_eq!(source_file("src/lib.rs"), "lib.rs");
    // 의존성의 위치는 빌드한 기기의 절대 경로다.
    assert_eq!(
        source_file("/home/builder/.cargo/registry/src/index-1/rmcp-1.0/src/service/server.rs"),
        "service/server.rs"
    );
    assert_eq!(source_file(r"C:\build\generated.rs"), "generated.rs");
}

#[test]
fn long_text_and_extra_fields_are_cut() {
    let long = "가".repeat(APP_LOG_FIELD_MAX_CHARS + 50);
    let entries = capture(|| {
        tracing::warn!(
            f01 = 1,
            f02 = 2,
            f03 = 3,
            f04 = 4,
            f05 = 5,
            f06 = 6,
            f07 = 7,
            f08 = 8,
            f09 = 9,
            f10 = 10,
            f11 = 11,
            f12 = 12,
            f13 = 13,
            f14 = 14,
            f15 = 15,
            f16 = 16,
            f17 = 17,
            f18 = 18,
            "{}",
            "나".repeat(APP_LOG_MESSAGE_MAX_CHARS + 50)
        );
        tracing::warn!(detail = %long, "short");
    });

    assert_eq!(
        entries[0].message.chars().count(),
        APP_LOG_MESSAGE_MAX_CHARS + 1
    );
    assert!(entries[0].message.ends_with('…'));
    assert_eq!(entries[0].fields.len(), APP_LOG_MAX_FIELDS);
    assert!(!entries[0].fields.contains_key("f17"));
    assert_eq!(
        entries[1].fields["detail"].chars().count(),
        APP_LOG_FIELD_MAX_CHARS + 1
    );
    assert_eq!(clip("짧다".into(), 2), "짧다");
    assert_eq!(clip("짧다!".into(), 2), "짧다…");
}

#[test]
fn a_site_that_keeps_firing_leaves_a_burst_and_then_the_count_it_skipped() {
    let started = Instant::now();
    let mut limiter = Limiter::new();
    let mut ended = Vec::new();
    for _ in 0..3 {
        assert!(limiter.admit(&"noisy", 3, started, 1_000, &mut ended));
    }
    for _ in 0..7 {
        let later = started + Duration::from_secs(1);
        assert!(!limiter.admit(&"noisy", 3, later, 2_000, &mut ended));
    }
    // 다른 지점은 영향을 받지 않는다.
    assert!(limiter.admit(&"quiet", 3, started, 1_000, &mut ended));
    assert!(ended.is_empty());

    let next = started + APP_LOG_CALLSITE_WINDOW;
    assert!(limiter.admit(&"noisy", 3, next, 61_000, &mut ended));
    let skipped = Skipped {
        site: "noisy",
        count: 7,
        since_ms: 1_000,
    };
    assert_eq!(ended, [skipped]);
    // 알린 수는 다시 알리지 않는다.
    assert!(limiter.drain().is_empty());
}

#[test]
fn a_site_that_went_quiet_is_reported_when_any_other_site_records() {
    let started = Instant::now();
    let mut limiter = Limiter::new();
    let mut ended = Vec::new();
    assert!(limiter.admit(&"noisy", 1, started, 1_000, &mut ended));
    for _ in 0..4 {
        assert!(!limiter.admit(&"noisy", 1, started, 1_000, &mut ended));
    }

    let later = started + APP_LOG_CALLSITE_WINDOW;
    assert!(limiter.admit(&"other", 1, later, 61_000, &mut ended));

    assert_eq!(ended.len(), 1);
    assert_eq!((ended[0].site, ended[0].count), ("noisy", 4));
}

#[test]
fn a_site_reports_its_own_finished_window_between_sweeps() {
    let started = Instant::now();
    let at = |seconds: u64| started + Duration::from_secs(seconds);
    let mut limiter = Limiter::new();
    let mut ended = Vec::new();
    assert!(limiter.admit(&"first", 1, at(0), 0, &mut ended));
    assert!(limiter.admit(&"late", 1, at(30), 30_000, &mut ended));
    assert!(!limiter.admit(&"late", 1, at(31), 31_000, &mut ended));
    // 거두는 때가 와도 아직 열린 구간은 남는다.
    assert!(limiter.admit(&"first", 1, at(60), 60_000, &mut ended));
    assert!(ended.is_empty());

    assert!(limiter.admit(&"late", 1, at(90), 90_000, &mut ended));

    assert_eq!(ended.len(), 1);
    assert_eq!(
        (ended[0].site, ended[0].count, ended[0].since_ms),
        ("late", 1, 30_000)
    );
}

#[test]
fn counts_not_yet_reported_can_be_taken_before_the_window_ends() {
    let started = Instant::now();
    let mut limiter = Limiter::new();
    let mut ended = Vec::new();
    assert!(limiter.admit(&"noisy", 1, started, 5, &mut ended));
    assert!(!limiter.admit(&"noisy", 1, started, 5, &mut ended));
    assert!(!limiter.admit(&"noisy", 1, started, 5, &mut ended));

    let taken = limiter.drain();

    assert_eq!(taken.len(), 1);
    assert_eq!((taken[0].count, taken[0].since_ms), (2, 5));
    assert!(limiter.drain().is_empty());
    // 구간은 그대로다. 한도는 다시 열리지 않는다.
    assert!(!limiter.admit(&"noisy", 1, started, 5, &mut ended));
}

#[test]
fn a_storm_leaves_a_burst_and_one_line_that_says_how_many_were_skipped() {
    let repeats = APP_LOG_CALLSITE_BURST + 10;
    let entries = capture(|| {
        for _ in 0..repeats {
            tracing::warn!("storm");
        }
        // 수명 주기 단계도 한 지점이 파일을 채우지는 못한다.
        for _ in 0..repeats {
            tracing::info!(target: LIFECYCLE, "step");
        }
        tracing::warn!("once");
    });

    assert_eq!(count(&entries, "storm"), APP_LOG_CALLSITE_BURST as usize);
    assert_eq!(count(&entries, "step"), APP_LOG_CALLSITE_BURST as usize);
    assert_eq!(count(&entries, "once"), 1);
    let skipped: Vec<&Entry> = entries
        .iter()
        .filter(|entry| entry.message == "records skipped")
        .collect();
    assert_eq!(skipped.len(), 2);
    for summary in skipped {
        // 건너뛴 지점의 대상과 위치를 그대로 쓴다.
        let recorded = entries
            .iter()
            .find(|entry| entry.src == summary.src && entry.message != summary.message)
            .expect("the site recorded before it was limited");
        assert!(["storm", "step"].contains(&recorded.message.as_str()));
        assert_eq!(summary.target, recorded.target);
        assert_eq!(summary.lifecycle, recorded.lifecycle);
        assert_eq!(summary.level, "warn");
        assert_eq!(summary.fields["count"], "10");
        assert!(summary.fields["since_ms"].parse::<u64>().expect("a time") > 1_600_000_000_000);
    }
}

fn log_record(target: &str, file: &str, line: u32, message: &str) {
    tracing_log::format_trace(
        &log::Record::builder()
            .args(format_args!("{message}"))
            .level(log::Level::Warn)
            .target(target)
            .file(Some(file))
            .line(Some(line))
            .build(),
    )
    .expect("dispatched");
}

/// `log` 크레이트의 기록은 수준마다 호출 지점 하나를 함께 쓴다.
#[test]
fn records_from_the_log_crate_keep_their_own_place_and_their_own_limit() {
    let window = "/cargo/registry/src/index-1/tao-0.30.0/src/platform_impl/window.rs";
    let entries = capture(|| {
        for _ in 0..APP_LOG_CALLSITE_BURST + 5 {
            log_record("tao::window", window, 42, "noisy");
        }
        log_record("tauri_plugin_updater", "src/updater.rs", 7, "quiet");
    });

    assert_eq!(count(&entries, "noisy"), APP_LOG_CALLSITE_BURST as usize);
    assert_eq!(count(&entries, "quiet"), 1);
    let noisy = &entries[0];
    assert_eq!(noisy.target, "tao::window");
    assert_eq!(noisy.src.as_deref(), Some("platform_impl/window.rs:42"));
    assert!(noisy.fields.is_empty());
    let quiet = entries
        .iter()
        .find(|entry| entry.message == "quiet")
        .expect("recorded");
    assert_eq!(quiet.target, "tauri_plugin_updater");
    assert_eq!(quiet.src.as_deref(), Some("updater.rs:7"));
    let skipped = entries
        .iter()
        .find(|entry| entry.message == "records skipped")
        .expect("reported");
    assert_eq!(skipped.target, "tao::window");
    assert_eq!(skipped.fields["count"], "5");
}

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

/// 프론트의 자체 제한이 깨져도 파일을 지킨다.
#[test]
fn frontend_reports_beyond_the_minute_budget_are_skipped_and_counted() {
    let entries = capture(|| {
        for _ in 0..FRONTEND_LOG_PER_MINUTE + 3 {
            emit(
                frontend_log(serde_json::json!({"level": "warn", "message": "flood"}))
                    .expect("valid"),
                NOW_MS,
            );
        }
    });

    assert_eq!(count(&entries, "flood"), FRONTEND_LOG_PER_MINUTE as usize);
    let skipped = entries.last().expect("a summary");
    assert_eq!(skipped.message, "records skipped");
    assert_eq!(skipped.target, FRONTEND);
    assert_eq!(skipped.src, None);
    assert_eq!(skipped.fields["count"], "3");
}
