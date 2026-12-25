use super::*;

fn request(reason: &'static str) -> SessionCheckpointRequest {
    SessionCheckpointRequest {
        request_id: 23,
        reason,
        require_conclusive: false,
        terminal_ids: Some(vec!["terminal-private".into(), "terminal-other".into()]),
        daemon_handoff: reason == "update",
        timeout_ms: 40_000,
        requested_at_ms: 1_798_000_000_000,
    }
}

fn event(reason: &'static str, outcome: Outcome, error: Option<&str>) -> CheckpointDiagnostic {
    CheckpointDiagnostic::new(
        &request(reason),
        Duration::from_millis(35_012),
        outcome,
        error,
        None,
    )
}

#[test]
fn a_failed_update_records_where_the_frontend_stopped() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(CHECKPOINT_LOG);
    let error = "frontend session checkpoint timed out after 35s at checkpoint \
                 (unanswered: attribution 34s)";
    let mut failed = event("update", Outcome::Failed, Some(error));
    failed.preparation = Some(serde_json::json!({"stage": "handoff", "action": "observe"}));
    write(&path, &failed).unwrap();

    let line: serde_json::Value =
        serde_json::from_str(std::fs::read_to_string(&path).unwrap().trim()).unwrap();
    assert!(line["atMs"].as_u64().unwrap() > 0);
    assert_eq!(line["requestId"], 23);
    assert_eq!(line["reason"], "update");
    assert_eq!(line["daemonHandoff"], true);
    assert_eq!(line["terminalCount"], 2);
    assert_eq!(line["timeoutMs"], 40_000);
    assert_eq!(line["elapsedMs"], 35_012);
    assert_eq!(line["outcome"], "failed");
    assert_eq!(line["error"], error);
    assert_eq!(line["preparation"]["action"], "observe");
    // 터미널 ID는 개수로만 남는다.
    assert!(!line.to_string().contains("terminal-private"));
    // 프론트가 응답한 요청에는 메인 스레드 확인이 없다.
    assert!(line.get("mainThreadResponsive").is_none());
}

#[test]
fn a_silent_frontend_records_whether_the_main_thread_was_alive() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(CHECKPOINT_LOG);
    let silent = event("update", Outcome::Timeout, Some("no response within 40s"))
        .with_main_thread(Some(false));
    write(&path, &silent).unwrap();
    let line: serde_json::Value =
        serde_json::from_str(std::fs::read_to_string(&path).unwrap().trim()).unwrap();
    assert_eq!(line["outcome"], "timeout");
    assert_eq!(line["mainThreadResponsive"], false);
}

#[tokio::test]
async fn the_probe_reports_work_that_was_not_run_in_time() {
    let ran = responds_within(Duration::from_secs(5), |probe| {
        probe();
        true
    });
    assert!(ran.await);
    // 맡지 못했다.
    assert!(!responds_within(Duration::from_secs(5), |_| false).await);
    // 맡은 뒤 실행하지 않고 버렸다.
    assert!(
        !responds_within(Duration::from_secs(5), |probe| {
            drop(probe);
            true
        })
        .await
    );
    // 맡았지만 기한 안에 실행하지 않았다. 막힌 메인 스레드가 이렇게 보인다.
    let parked = std::sync::Arc::new(std::sync::Mutex::new(None));
    let keep = parked.clone();
    let blocked = responds_within(Duration::from_millis(20), move |probe| {
        *keep.lock().unwrap() = Some(probe);
        true
    });
    assert!(!blocked.await);
}

#[test]
fn a_late_acknowledgement_is_recorded_with_what_the_frontend_answered() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(CHECKPOINT_LOG);
    write_late_ack(
        &path,
        9,
        Some("session checkpoint request arrived 72s after it was sent"),
    )
    .unwrap();
    write_late_ack(&path, 10, None).unwrap();
    let lines: Vec<serde_json::Value> = std::fs::read_to_string(&path)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(lines[0]["requestId"], 9);
    assert_eq!(lines[0]["outcome"], "lateAck");
    assert_eq!(
        lines[0]["error"],
        "session checkpoint request arrived 72s after it was sent"
    );
    assert_eq!(lines[1]["requestId"], 10);
    assert!(lines[1].get("error").is_none());
    assert!(lines[1]["atMs"].as_u64().unwrap() > 0);
}

#[tokio::test]
async fn routine_successes_are_not_recorded_but_every_update_is() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(CHECKPOINT_LOG);
    let record = |event: CheckpointDiagnostic| {
        let path = path.clone();
        record_within(Duration::from_secs(5), event, move |event| {
            write(&path, event)
        })
    };
    for reason in ["completion", "watchdog", "eviction", "restart"] {
        record(event(reason, Outcome::Ok, None)).await;
    }
    assert!(!path.exists());

    record(event("update", Outcome::Ok, None)).await;
    record(event("watchdog", Outcome::Timeout, Some("no response"))).await;
    record(event("eviction", Outcome::Failed, Some("not conclusive"))).await;
    let outcomes: Vec<_> = std::fs::read_to_string(&path)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap())
        .map(|line| format!("{}:{}", line["reason"], line["outcome"]))
        .collect();
    assert_eq!(
        outcomes,
        [
            r#""update":"ok""#,
            r#""watchdog":"timeout""#,
            r#""eviction":"failed""#
        ]
    );
}

#[tokio::test]
async fn a_write_that_never_returns_does_not_hold_the_request() {
    let (release, blocked) = std::sync::mpsc::channel::<()>();
    let started = std::time::Instant::now();
    record_within(
        Duration::from_millis(20),
        event("update", Outcome::Ok, None),
        move |_| {
            let _ = blocked.recv();
            Ok(())
        },
    )
    .await;
    assert!(started.elapsed() < Duration::from_secs(2));
    drop(release);
}

#[test]
fn a_slow_stage_is_recorded_by_name_and_free_text_is_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(CHECKPOINT_LOG);
    let late: StageDiagnostic = serde_json::from_value(serde_json::json!({
        "stage": "attribution", "outcome": "lateOk", "elapsedMs": 55_471
    }))
    .unwrap();
    write_stage(&path, &late).unwrap();
    let line: serde_json::Value =
        serde_json::from_str(std::fs::read_to_string(&path).unwrap().trim()).unwrap();
    assert!(line["atMs"].as_u64().unwrap() > 0);
    assert_eq!(line["stage"], "attribution");
    assert_eq!(line["outcome"], "lateOk");
    assert_eq!(line["elapsedMs"], 55_471);

    for rejected in [
        serde_json::json!({"stage": "C:/private/path", "outcome": "lateOk", "elapsedMs": 1}),
        serde_json::json!({"stage": "cwd", "outcome": "anything", "elapsedMs": 1}),
        serde_json::json!({"stage": "cwd", "outcome": "lateOk", "elapsedMs": 1, "note": "x"}),
    ] {
        assert!(serde_json::from_value::<StageDiagnostic>(rejected).is_err());
    }
    for stage in [
        "receipt",
        "cwd",
        "attribution",
        "settings",
        "session",
        "receiptCommit",
        "outputs",
        "progress",
        "cleanup",
        "display",
    ] {
        let event =
            serde_json::json!({"stage": stage, "outcome": "unanswered", "elapsedMs": 10_000});
        assert!(
            serde_json::from_value::<StageDiagnostic>(event).is_ok(),
            "{stage}"
        );
    }
}

#[test]
fn a_long_frontend_error_is_bounded() {
    let long = "가".repeat(CHECKPOINT_LOG_ERROR_MAX_CHARS + 50);
    let recorded = event("update", Outcome::Failed, Some(&long)).error.unwrap();
    assert_eq!(recorded.chars().count(), CHECKPOINT_LOG_ERROR_MAX_CHARS);
}
