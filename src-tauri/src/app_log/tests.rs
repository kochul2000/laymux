use std::sync::Arc;
use std::time::{Duration, Instant};

use tracing_subscriber::layer::{Layer, SubscriberExt};

use super::entry::{source_file, Site};
use super::limiter::{Admission, Budget, Limiter, Place, Skipped};
use super::writer::{Message, Queue};
use super::{clip, policy, subscriber, AppLogLayer, Captured, Entry, FRONTEND, LIFECYCLE};
use crate::constants::{
    APP_LOG_CALLSITE_BURST, APP_LOG_CALLSITE_SUSTAINED_WINDOW, APP_LOG_CALLSITE_WINDOW,
    APP_LOG_FIELD_MAX_CHARS, APP_LOG_MAX_FIELDS, APP_LOG_MESSAGE_MAX_CHARS,
};

mod frontend;

/// 이 스레드의 사건만 받는 프로덕션 계층으로 실행하고 큐에 들어간 기록을 돌려준다.
/// `flush`가 하듯 끝에서 남기지 않은 수를 거둔다.
fn capture(run: impl FnOnce()) -> Vec<Entry> {
    super::keep_callsites_undecided();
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

/// 한 지점의 사건 하나. 남겼는지를 돌려준다.
fn admit(
    limiter: &mut Limiter<&'static str>,
    site: &'static str,
    budget: Budget,
    now: Instant,
    now_ms: u64,
    ended: &mut Vec<Skipped<&'static str>>,
) -> bool {
    let place = Place {
        burst: &site,
        sustained: &site,
    };
    limiter.admit(place, budget, (now, now_ms), || 1, ended) != Admission::Skipped
}

/// 긴 구간의 한도가 없는 지점.
fn burst(burst: u32) -> Budget {
    Budget {
        burst,
        sustained: None,
    }
}

#[test]
fn a_site_that_keeps_firing_leaves_a_burst_and_then_the_count_it_skipped() {
    let started = Instant::now();
    let mut limiter = Limiter::new();
    let mut ended = Vec::new();
    for _ in 0..3 {
        assert!(admit(
            &mut limiter,
            "noisy",
            burst(3),
            started,
            1_000,
            &mut ended
        ));
    }
    for _ in 0..7 {
        let later = started + Duration::from_secs(1);
        assert!(!admit(
            &mut limiter,
            "noisy",
            burst(3),
            later,
            2_000,
            &mut ended
        ));
    }
    // 다른 지점은 영향을 받지 않는다.
    assert!(admit(
        &mut limiter,
        "quiet",
        burst(3),
        started,
        1_000,
        &mut ended
    ));
    assert!(ended.is_empty());

    let next = started + APP_LOG_CALLSITE_WINDOW;
    assert!(admit(
        &mut limiter,
        "noisy",
        burst(3),
        next,
        61_000,
        &mut ended
    ));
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
    assert!(admit(
        &mut limiter,
        "noisy",
        burst(1),
        started,
        1_000,
        &mut ended
    ));
    for _ in 0..4 {
        assert!(!admit(
            &mut limiter,
            "noisy",
            burst(1),
            started,
            1_000,
            &mut ended
        ));
    }

    let later = started + APP_LOG_CALLSITE_WINDOW;
    assert!(admit(
        &mut limiter,
        "other",
        burst(1),
        later,
        61_000,
        &mut ended
    ));

    assert_eq!(ended.len(), 1);
    assert_eq!((ended[0].site, ended[0].count), ("noisy", 4));
}

#[test]
fn a_site_reports_its_own_finished_window_between_sweeps() {
    let started = Instant::now();
    let at = |seconds: u64| started + Duration::from_secs(seconds);
    let mut limiter = Limiter::new();
    let mut ended = Vec::new();
    assert!(admit(&mut limiter, "first", burst(1), at(0), 0, &mut ended));
    assert!(admit(
        &mut limiter,
        "late",
        burst(1),
        at(30),
        30_000,
        &mut ended
    ));
    assert!(!admit(
        &mut limiter,
        "late",
        burst(1),
        at(31),
        31_000,
        &mut ended
    ));
    // 거두는 때가 와도 아직 열린 구간은 남는다.
    assert!(admit(
        &mut limiter,
        "first",
        burst(1),
        at(60),
        60_000,
        &mut ended
    ));
    assert!(ended.is_empty());

    assert!(admit(
        &mut limiter,
        "late",
        burst(1),
        at(90),
        90_000,
        &mut ended
    ));

    assert_eq!(ended.len(), 1);
    assert_eq!(
        (ended[0].site, ended[0].count, ended[0].since_ms),
        ("late", 1, 30_000)
    );
}

/// 매초 실패하는 조회가 몇 시간 이어져도 파일을 채우지 않는다 (#1413).
#[test]
fn a_site_that_fires_for_hours_leaves_few_lines_and_every_skipped_count() {
    let started = Instant::now();
    let mut limiter = Limiter::new();
    let mut ended = Vec::new();
    let budget = Budget {
        burst: 20,
        sustained: Some(60),
    };
    let seconds = 5 * 60 * 60;

    let recorded = (0..seconds)
        .filter(|second| {
            let now = started + Duration::from_secs(*second);
            admit(
                &mut limiter,
                "noisy",
                budget,
                now,
                second * 1_000,
                &mut ended,
            )
        })
        .count();
    let reported = ended.len();
    ended.extend(limiter.drain());

    assert_eq!(recorded, 5 * 60);
    // 한 시간에 짧은 구간 셋과 긴 구간 하나가 건너뛴 수를 알린다.
    assert!(reported <= 5 * 4, "{reported} lines");
    let skipped: u64 = ended.iter().map(|skipped| u64::from(skipped.count)).sum();
    assert_eq!(recorded as u64 + skipped, seconds);
}

#[test]
fn a_spent_hour_of_one_site_does_not_touch_another() {
    let started = Instant::now();
    let mut limiter = Limiter::new();
    let mut ended = Vec::new();
    let budget = Budget {
        burst: 5,
        sustained: Some(2),
    };
    for admitted in [true, true, false] {
        assert_eq!(
            admit(&mut limiter, "noisy", budget, started, 0, &mut ended),
            admitted
        );
    }
    assert!(admit(&mut limiter, "quiet", budget, started, 0, &mut ended));

    // 조용해진 지점의 긴 구간도 다른 지점이 기록할 때 거둔다.
    let later = started + APP_LOG_CALLSITE_SUSTAINED_WINDOW;
    assert!(admit(&mut limiter, "quiet", budget, later, 9, &mut ended));
    assert_eq!(
        ended,
        [Skipped {
            site: "noisy",
            count: 1,
            since_ms: 0
        }]
    );
}

#[test]
fn the_last_line_of_a_spent_hour_says_so() {
    let started = Instant::now();
    let mut limiter = Limiter::new();
    let budget = Budget {
        burst: 5,
        sustained: Some(2),
    };
    let admissions: Vec<Admission> = (0..3)
        .map(|_| {
            let place = Place {
                burst: &"noisy",
                sustained: &"noisy",
            };
            limiter.admit(place, budget, (started, 0), || 1, &mut Vec::new())
        })
        .collect();
    assert_eq!(
        admissions,
        [
            Admission::Recorded,
            Admission::LastOfWindow,
            Admission::Skipped
        ]
    );
}

#[test]
fn lifecycle_steps_have_no_hourly_limit() {
    let site = |target: &str, lifecycle| Site {
        target: target.into(),
        src: None,
        lifecycle,
        topic: None,
    };
    assert_eq!(site(LIFECYCLE, false).budget().sustained, None);
    assert_eq!(site(FRONTEND, true).budget().sustained, None);
    assert!(site(FRONTEND, false).budget().sustained.is_some());
    assert!(site("laymux_lib::commands", false)
        .budget()
        .sustained
        .is_some());
}

#[test]
fn counts_not_yet_reported_can_be_taken_before_the_window_ends() {
    let started = Instant::now();
    let mut limiter = Limiter::new();
    let mut ended = Vec::new();
    assert!(admit(
        &mut limiter,
        "noisy",
        burst(1),
        started,
        5,
        &mut ended
    ));
    assert!(!admit(
        &mut limiter,
        "noisy",
        burst(1),
        started,
        5,
        &mut ended
    ));
    assert!(!admit(
        &mut limiter,
        "noisy",
        burst(1),
        started,
        5,
        &mut ended
    ));

    let taken = limiter.drain();

    assert_eq!(taken.len(), 1);
    assert_eq!((taken[0].count, taken[0].since_ms), (2, 5));
    assert!(limiter.drain().is_empty());
    // 구간은 그대로다. 한도는 다시 열리지 않는다.
    assert!(!admit(
        &mut limiter,
        "noisy",
        burst(1),
        started,
        5,
        &mut ended
    ));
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

#[test]
fn a_field_named_message_does_not_replace_the_event_text() {
    let entries = capture(|| {
        let message = "address already in use";
        tracing::warn!(%message, "server start failed");
    });

    assert_eq!(entries[0].message, "server start failed");
    assert_eq!(entries[0].fields["message"], "address already in use");
}

#[test]
fn names_the_frontend_reserves_are_ordinary_fields_elsewhere() {
    let entries = capture(|| tracing::warn!(suppressed = 3, lifecycle = true, "elsewhere"));

    assert_eq!(entries[0].suppressed, 0);
    assert!(!entries[0].lifecycle);
    assert_eq!(entries[0].fields["suppressed"], "3");
    assert_eq!(entries[0].fields["lifecycle"], "true");
}

/// 구독자가 없는 스레드와 캡처하는 스레드가 함께 지나는 지점.
fn shared_callsite() {
    tracing::info!(target: LIFECYCLE, "shared callsite");
}

#[test]
fn a_callsite_first_reached_by_a_thread_without_a_subscriber_is_still_captured() {
    let captured = Captured::start();

    // 병렬로 도는 다른 테스트가 구독자 없이 같은 지점을 먼저 지난다.
    std::thread::spawn(shared_callsite).join().unwrap();
    shared_callsite();

    assert_eq!(captured.entries().len(), 1);
}
