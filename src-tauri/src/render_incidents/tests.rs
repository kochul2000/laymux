use super::*;
use serde_json::json;

fn webview(at_ms: u64) -> Incident {
    Incident {
        at_ms,
        ui: RenderSummary::default(),
        event: Event::WebView2 {
            kind: FailureKind::RenderProcessUnresponsive,
            reason: Some(FailureReason::Unresponsive),
        },
    }
}

#[test]
fn history_keeps_newest_events_by_count_and_size_after_reopening() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join(FILE_NAME);
    for at in 1..=50 {
        append(&file, webview(at)).unwrap();
    }
    let history = read(&file).unwrap();
    assert_eq!(history.len(), MAX_INCIDENTS);
    assert_eq!(history.front().unwrap().at_ms, 19);
    let mut large = webview(u64::MAX);
    large.event = Event::Output {
        generation: u64::MAX,
        reason: Some(OutputReason::DesktopSnapshotIncomplete),
        unparsed_bytes: Some(u64::MAX),
        last_parsed_at_ms: Some(u64::MAX),
    };
    for _ in 0..MAX_INCIDENTS {
        append(&file, large).unwrap();
    }
    assert!(std::fs::metadata(&file).unwrap().len() <= MAX_BYTES as u64);
    assert!(read(&file).unwrap().len() < MAX_INCIDENTS);
    append(&file, webview(99)).unwrap();
    assert_eq!(read(&file).unwrap().back().unwrap().at_ms, 99);
}

#[test]
fn corrupt_or_oversized_history_is_replaced_and_write_failure_is_isolated() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join(FILE_NAME);
    for input in [b"bad".to_vec(), vec![b' '; MAX_BYTES + 1]] {
        std::fs::write(&file, input).unwrap();
        append(&file, webview(1)).unwrap();
        assert_eq!(read(&file).unwrap().len(), 1);
    }
    assert!(append(&file.join("blocked"), webview(2)).is_err());
    assert_eq!(read(&file).unwrap().len(), 1);
}

#[test]
fn webview_kinds_are_distinct_without_a_report_and_queue_is_bounded() {
    let (tx, rx) = std::sync::mpsc::sync_channel(2);
    let recorder = Recorder(Some((tx, Arc::default())));
    recorder.webview(
        FailureKind::RenderProcessUnresponsive,
        Some(FailureReason::Unresponsive),
    );
    recorder.webview(FailureKind::RenderProcessExited, None);
    recorder.webview(
        FailureKind::BrowserProcessExited,
        Some(FailureReason::Crashed),
    );
    let first = serde_json::to_value(rx.try_recv().unwrap()).unwrap();
    let second = serde_json::to_value(rx.try_recv().unwrap()).unwrap();
    assert_eq!(first["event"]["kind"], "RenderProcessUnresponsive");
    assert_eq!(first["event"]["reason"], "Unresponsive");
    assert!(first["ui"]["lastReportAgeMs"].is_null());
    assert_eq!(second["event"]["kind"], "RenderProcessExited");
    assert!(second["event"]["reason"].is_null());
    assert!(rx.try_recv().is_err());
}

#[test]
fn no_free_text_or_identifiers_reach_disk_even_if_injected() {
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let health = Arc::new(FrontendHealthState::default());
    health.store_report(json!({
        "render": {"terminals": 3, "visibleTerminals": 1, "webglLosses60s": 2, "title": "secret"},
        "terminalOutputV3": {"secret": {"leaseToken": "secret", "cwd": "secret"}},
        "command": "secret", "text": "secret", "auth": "secret"
    })).unwrap();
    let recorder = Recorder(Some((tx, health)));
    recorder.output(9, "secret", (Some(42), None));
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(FILE_NAME);
    append(&path, rx.try_recv().unwrap()).unwrap();
    let text = std::fs::read_to_string(path).unwrap();
    assert!(!text.contains("secret"));
    let events: serde_json::Value = serde_json::from_str(&text).unwrap();
    assert_eq!(events[0]["ui"]["terminals"], 3);
    assert_eq!(events[0]["ui"]["visibleTerminals"], 1);
    assert_eq!(events[0]["ui"]["webglLosses60s"], 2);
    assert_eq!(events[0]["event"]["generation"], 9);
    assert_eq!(events[0]["event"]["unparsedBytes"], 42);
    assert!(events[0]["event"]["lastParsedAtMs"].is_null());
    assert!(events[0]["event"]["reason"].is_null());
}
