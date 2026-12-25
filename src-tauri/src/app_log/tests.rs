use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use tracing_subscriber::filter::filter_fn;
use tracing_subscriber::layer::{Layer, SubscriberExt};

use super::frontend::{admit, emit, FrontendLog};
use super::scrub::Scrubber;
use super::writer::{self, Message, Queue};
use super::{
    clip, records, source_file, subscriber, AppLogLayer, Captured, Entry, Limiter, FRONTEND,
    LIFECYCLE,
};
use crate::constants::{
    APP_LOG, APP_LOG_CALLSITE_BURST, APP_LOG_CALLSITE_WINDOW, APP_LOG_FIELD_MAX_CHARS,
    APP_LOG_MAX_FIELDS, APP_LOG_MESSAGE_MAX_CHARS, FRONTEND_LOG_LATE_MS,
    FRONTEND_LOG_MESSAGE_MAX_CHARS, FRONTEND_LOG_PER_MINUTE, FRONTEND_LOG_STACK_MAX_CHARS,
};

/// 이 스레드의 사건만 받는 구독자로 실행하고 큐에 들어간 기록을 돌려준다.
fn capture(run: impl FnOnce()) -> Vec<Entry> {
    let (queue, receiver, _dropped) = Queue::for_test(256);
    let layer = AppLogLayer::new(queue).with_filter(filter_fn(records));
    tracing::subscriber::with_default(tracing_subscriber::registry().with(layer), run);
    receiver
        .try_iter()
        .filter_map(|message| match message {
            Message::Entry(entry) => Some(entry),
            Message::Flush(_) => None,
        })
        .collect()
}

#[test]
fn other_modules_see_their_records_in_the_file_format() {
    let captured = Captured::start();
    tracing::warn!(target: LIFECYCLE, stage = "Preparing", "update failed");

    assert_eq!(
        captured.entries()[0]["fields"],
        serde_json::json!({"stage": "Preparing"})
    );
}

fn messages(entries: &[Entry]) -> Vec<&str> {
    entries.iter().map(|entry| entry.message.as_str()).collect()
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
fn a_call_site_that_keeps_firing_leaves_a_burst_then_the_count_it_skipped() {
    let started = Instant::now();
    let mut limiter = Limiter::new();
    for _ in 0..APP_LOG_CALLSITE_BURST {
        assert_eq!(limiter.admit("noisy", started), Some(0));
    }
    for _ in 0..7 {
        assert_eq!(
            limiter.admit("noisy", started + Duration::from_secs(1)),
            None
        );
    }
    // 다른 지점은 영향을 받지 않는다.
    assert_eq!(limiter.admit("quiet", started), Some(0));

    let next = started + APP_LOG_CALLSITE_WINDOW;
    assert_eq!(limiter.admit("noisy", next), Some(7));
    assert_eq!(limiter.admit("noisy", next), Some(0));
}

#[test]
fn lifecycle_steps_are_never_limited_and_ordinary_bursts_are() {
    let repeats = APP_LOG_CALLSITE_BURST + 10;
    let entries = capture(|| {
        for _ in 0..repeats {
            tracing::info!(target: LIFECYCLE, "step");
        }
        for _ in 0..repeats {
            tracing::warn!("storm");
        }
    });

    let count = |message: &str| entries.iter().filter(|e| e.message == message).count();
    assert_eq!(count("step"), repeats as usize);
    assert_eq!(count("storm"), APP_LOG_CALLSITE_BURST as usize);
}

fn scrubbed(home: Option<&str>, message: &str) -> String {
    let mut entry = Entry::dropped(0, 0);
    entry.message = message.into();
    entry.fields.insert("detail".into(), message.into());
    Scrubber::new(home).apply(&mut entry);
    assert_eq!(entry.fields["detail"], entry.message);
    entry.message
}

#[test]
fn the_home_directory_is_written_as_a_tilde_in_every_spelling() {
    let home = Some(r"C:\Users\Someone");
    assert_eq!(
        scrubbed(home, r"cannot open C:\Users\Someone\work\a.txt"),
        r"cannot open ~\work\a.txt"
    );
    assert_eq!(
        scrubbed(home, "cannot open c:/users/someone/work/a.txt"),
        "cannot open ~/work/a.txt"
    );
    // 디버그 출력은 역슬래시를 겹쳐 쓴다.
    assert_eq!(
        scrubbed(home, r#"path "C:\\Users\\Someone\\한글 폴더""#),
        r#"path "~\\한글 폴더""#
    );
    assert_eq!(
        scrubbed(
            Some("/home/someone/"),
            "at /home/someone/src and /home/someone"
        ),
        "at ~/src and ~"
    );
    // 루트나 드라이브뿐인 홈은 모든 경로를 지운다. 쓰지 않는다.
    assert_eq!(scrubbed(Some("/"), "at /var/log"), "at /var/log");
    assert_eq!(scrubbed(None, "at /var/log"), "at /var/log");
}

#[test]
fn values_after_secret_names_are_masked_and_ordinary_words_are_kept() {
    let home = None;
    assert_eq!(
        scrubbed(home, "GET https://host/remote/?token=abc123&tab=2 failed"),
        "GET https://host/remote/?token=***&tab=2 failed"
    );
    assert_eq!(
        scrubbed(home, r#"body {"access_token":"abc.def","user":"한글"}"#),
        r#"body {"access_token":"***","user":"한글"}"#
    );
    assert_eq!(
        scrubbed(home, r#"debug {\"password\": \"p@ss w0rd\"}"#),
        r#"debug {\"password\": \"*** w0rd\"}"#
    );
    assert_eq!(
        scrubbed(home, "header Authorization: Bearer abc.def-ghi end"),
        "header Authorization: *** *** end"
    );
    assert_eq!(scrubbed(home, "api_key = k-1; next"), "api_key = ***; next");
    // 이름 뒤에 구분자가 없으면 값이 아니다.
    assert_eq!(
        scrubbed(home, "tokens_match failed for token bucket"),
        "tokens_match failed for token bucket"
    );
    assert_eq!(scrubbed(home, "secret"), "secret");
}

#[test]
fn a_field_named_like_a_secret_is_masked_whatever_it_holds() {
    let mut entry = Entry::dropped(0, 0);
    entry.fields.clear();
    entry.fields.insert("auth_token".into(), "abc123".into());
    entry.fields.insert("Cookie".into(), "sid=1".into());
    entry
        .fields
        .insert("error".into(), "token bucket is empty".into());

    Scrubber::new(None).apply(&mut entry);

    assert_eq!(entry.fields["auth_token"], "***");
    assert_eq!(entry.fields["Cookie"], "***");
    assert_eq!(entry.fields["error"], "token bucket is empty");
}

fn read_lines(path: &std::path::Path) -> Vec<serde_json::Value> {
    std::fs::read_to_string(path)
        .unwrap_or_default()
        .lines()
        .map(|line| serde_json::from_str(line).expect("each line is one JSON object"))
        .collect()
}

#[test]
fn queued_entries_reach_the_file_as_one_scrubbed_json_object_per_line() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join(APP_LOG);
    let queue = writer::spawn(path.clone(), Scrubber::new(Some("/home/someone"))).expect("spawn");
    let layer = AppLogLayer::new(queue.clone()).with_filter(filter_fn(records));

    tracing::subscriber::with_default(tracing_subscriber::registry().with(layer), || {
        tracing::info!(target: LIFECYCLE, version = "9.9.9", "app started");
        tracing::warn!(path = "/home/someone/state.db", "cannot open\nsecond line");
    });
    assert!(queue.flush(Duration::from_secs(5)));

    let lines = read_lines(&path);
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[0]["level"], "info");
    assert_eq!(lines[0]["target"], "lifecycle");
    assert_eq!(lines[0]["message"], "app started");
    assert_eq!(lines[0]["fields"]["version"], "9.9.9");
    assert!(lines[0]["atMs"].as_u64().is_some());
    assert!(lines[0].get("suppressed").is_none());
    assert_eq!(lines[1]["message"], "cannot open\nsecond line");
    assert_eq!(lines[1]["fields"]["path"], "~/state.db");
    assert!(lines[1]["src"]
        .as_str()
        .expect("src")
        .starts_with("app_log/tests.rs:"));
}

#[test]
fn a_full_queue_drops_entries_and_the_next_line_says_how_many() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join(APP_LOG);
    let (queue, receiver, dropped) = Queue::for_test(1);
    let entry = |message: &str| {
        let mut entry = Entry::dropped(0, 42);
        entry.message = message.into();
        entry
    };

    queue.push(entry("kept"));
    queue.push(entry("lost 1"));
    queue.push(entry("lost 2"));
    assert_eq!(dropped.load(Ordering::Relaxed), 2);
    // 쓰는 스레드가 없으면 기다리다 포기한다.
    assert!(!queue.flush(Duration::from_millis(30)));

    drop(queue);
    writer::run(receiver, &path, &Scrubber::new(None), &dropped);

    let lines = read_lines(&path);
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[0]["message"], "entries dropped");
    assert_eq!(lines[0]["fields"]["count"], "2");
    assert_eq!(lines[1]["message"], "kept");
    assert_eq!(dropped.load(Ordering::Relaxed), 0);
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
            3,
            NOW_MS,
        );
        emit(
            frontend_log(serde_json::json!({"level": "warn", "message": "slow"})).expect("valid"),
            0,
            NOW_MS,
        );
        emit(
            frontend_log(serde_json::json!({"level": "info", "message": "close started"}))
                .expect("valid"),
            0,
            NOW_MS,
        );
    });

    assert_eq!(entries.len(), 3);
    assert!(entries.iter().all(|entry| entry.target == FRONTEND));
    assert_eq!(entries[0].level, "error");
    assert_eq!(entries[0].message, "x is not a function");
    assert!(entries[0].fields["stack"].contains("at a (index.js:1:2)"));
    // 프론트가 건너뛴 수와 Rust가 버린 수를 더한다.
    assert_eq!(entries[0].suppressed, 7);
    assert!(!entries[0].fields.contains_key("suppressed"));
    assert_eq!(entries[1].level, "warn");
    assert!(entries[1].fields.is_empty());
    assert_eq!(entries[2].level, "info");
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
        emit(report(NOW_MS - FRONTEND_LOG_LATE_MS + 1), 0, NOW_MS);
        emit(report(NOW_MS - 38_000), 0, NOW_MS);
        // 앞선 시계는 늦은 것이 아니다.
        emit(report(NOW_MS + 5_000), 0, NOW_MS);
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
            0,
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

#[test]
fn frontend_reports_beyond_the_minute_budget_are_refused_and_counted() {
    let started = Instant::now();
    let mut budget = None;
    for _ in 0..FRONTEND_LOG_PER_MINUTE {
        assert_eq!(admit(&mut budget, started), Some(0));
    }
    assert_eq!(admit(&mut budget, started + Duration::from_secs(59)), None);
    assert_eq!(admit(&mut budget, started + Duration::from_secs(59)), None);
    assert_eq!(
        admit(&mut budget, started + Duration::from_secs(60)),
        Some(2)
    );
    assert_eq!(
        admit(&mut budget, started + Duration::from_secs(60)),
        Some(0)
    );
}
