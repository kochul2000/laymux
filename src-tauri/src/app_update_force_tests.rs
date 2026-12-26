use super::*;

fn candidate() -> UpdateManager {
    let manager = UpdateManager::default();
    let mut status = manager.status.lock().unwrap();
    status.enabled = true;
    status.available_version = Some("1.2.3".into());
    drop(status);
    manager
}

#[test]
fn only_a_failed_preparation_authorizes_one_forced_install() {
    let manager = candidate();
    assert!(manager
        .begin_install_with_force(UpdateChannel::Stable, true)
        .is_err());
    manager.begin_install(UpdateChannel::Stable).unwrap();
    manager.fail_operation("download failed".into()).unwrap();
    assert!(manager
        .begin_install_with_force(UpdateChannel::Stable, true)
        .is_err());
    manager.begin_install(UpdateChannel::Stable).unwrap();
    manager.mark_preparing().unwrap();
    let failed = manager
        .fail_operation("pane status unknown".into())
        .unwrap();
    assert!(failed.can_force_install);
    let accepted = manager
        .begin_install_with_force(UpdateChannel::Stable, true)
        .unwrap();
    assert!(!accepted.can_force_install);
    assert!(accepted.force_install);
    assert!(manager.mark_preparing().unwrap().force_install);
    assert!(manager.mark_installing().unwrap().force_install);
    assert_eq!(accepted.operation, UpdateOperation::Downloading);
    assert!(manager
        .begin_install_with_force(UpdateChannel::Stable, true)
        .is_err());
    manager.fail_operation("signature failed".into()).unwrap();
    assert!(!manager.snapshot().unwrap().can_force_install);
    assert!(
        !manager
            .begin_install(UpdateChannel::Stable)
            .unwrap()
            .force_install
    );
}

#[test]
fn a_new_check_revokes_the_loss_override_even_for_the_same_version() {
    let manager = candidate();
    manager.mark_preparing().unwrap();
    manager
        .fail_operation("checkpoint timed out".into())
        .unwrap();
    manager.begin_check(UpdateChannel::Stable).unwrap();
    manager
        .finish_check(Some(AvailableUpdate {
            version: "1.2.3".into(),
            notes: None,
            published_at: None,
        }))
        .unwrap();
    assert!(manager
        .begin_install_with_force(UpdateChannel::Stable, true)
        .is_err());
}

#[test]
fn force_preserves_dev_channel_and_close_guards() {
    let manager = candidate();
    manager.mark_preparing().unwrap();
    manager
        .fail_operation("pane status unknown".into())
        .unwrap();
    assert!(manager
        .begin_install_with_force(UpdateChannel::Beta, true)
        .is_err());
    manager.claim_close(false).unwrap();
    assert!(manager
        .begin_install_with_force(UpdateChannel::Stable, true)
        .is_err());
    manager.cancel_close();
    manager.status.lock().unwrap().enabled = false;
    assert!(manager
        .begin_install_with_force(UpdateChannel::Stable, true)
        .is_err());
}

#[tokio::test]
async fn forced_preparation_skips_the_failing_probe_but_keeps_the_input_fence() {
    let state = AppState::new();
    let failed = install::prepare(&state, false, || async {
        Err("pane status unknown".into())
    })
    .await;
    assert!(failed.is_err());
    assert!(!state.session_checkpoint.is_finalizing());
    install::prepare(&state, true, || async {
        panic!("forced update must not probe panes")
    })
    .await
    .unwrap();
    assert!(state.session_checkpoint.is_finalizing());
    assert!(state.session_checkpoint.begin_mutation().is_err());
    state.session_checkpoint.cancel_finalization();
}

#[tokio::test]
async fn force_never_steals_an_existing_finalization() {
    let state = AppState::new();
    state
        .session_checkpoint
        .begin_finalization_for_test()
        .unwrap();
    assert!(install::prepare(&state, true, || async { Ok(0) })
        .await
        .is_err());
    assert!(state.session_checkpoint.is_finalizing());
}

/// The dialog shows only the reason. Where the update stopped is kept in the
/// diagnostic file (ADR-0412).
#[test]
fn a_failure_records_the_stage_it_stopped_at() {
    let manager = candidate();
    let captured = crate::app_log::Captured::start();

    manager.begin_install(UpdateChannel::Stable).unwrap();
    manager.mark_preparing().unwrap();
    manager
        .fail_operation("frontend session checkpoint timed out".into())
        .unwrap();

    let entries = captured.entries();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0]["target"], "lifecycle");
    assert_eq!(entries[0]["level"], "warn");
    assert_eq!(entries[0]["message"], "update failed");
    assert_eq!(
        entries[0]["fields"],
        serde_json::json!({
            "stage": "Preparing",
            "error": "frontend session checkpoint timed out",
        })
    );
}

/// The reason must not be lost with the state it could not be stored in.
#[test]
fn a_failure_is_recorded_even_when_the_status_cannot_be_changed() {
    let manager = candidate();
    let poisoned = std::thread::scope(|scope| {
        scope
            .spawn(|| {
                let _status = manager.status.lock().unwrap();
                panic!("poison the update status");
            })
            .join()
    });
    assert!(poisoned.is_err());
    let captured = crate::app_log::Captured::start();

    assert!(manager.fail_operation("signature failed".into()).is_err());

    let entries = captured.entries();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0]["target"], "lifecycle");
    assert_eq!(entries[0]["level"], "error");
    assert_eq!(entries[0]["message"], "update failed");
    assert_eq!(entries[0]["fields"]["error"], "signature failed");
    assert!(entries[0]["fields"]["lock_error"].is_string());
}

/// A request from Remote or Automation leaves nothing on screen when it is refused.
#[test]
fn a_refused_install_request_records_why() {
    let manager = candidate();
    manager.begin_install(UpdateChannel::Stable).unwrap();
    let captured = crate::app_log::Captured::start();

    assert!(manager
        .begin_install_with_force(UpdateChannel::Stable, true)
        .is_err());

    let entries = captured.entries();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0]["target"], "lifecycle");
    assert_eq!(entries[0]["level"], "warn");
    assert_eq!(entries[0]["message"], "update install refused");
    assert_eq!(
        entries[0]["fields"],
        serde_json::json!({
            "error": "another update operation is already running",
            "force": "true",
        })
    );
}

#[test]
fn a_finished_check_records_its_channel_and_candidate() {
    let manager = candidate();
    let captured = crate::app_log::Captured::start();

    manager.begin_check(UpdateChannel::Stable).unwrap();
    manager
        .finish_check(Some(AvailableUpdate {
            version: "1.2.4".into(),
            notes: None,
            published_at: None,
        }))
        .unwrap();
    manager.begin_check(UpdateChannel::Stable).unwrap();
    manager.finish_check(None).unwrap();

    let entries = captured.entries();
    assert_eq!(entries[0]["message"], "update check finished");
    assert_eq!(
        entries[0]["fields"],
        serde_json::json!({"channel": "stable", "available": "1.2.4"})
    );
    assert_eq!(
        entries[1]["fields"],
        serde_json::json!({"channel": "stable"})
    );
}

#[tokio::test]
async fn preparation_records_the_drain_and_whether_a_checkpoint_followed() {
    let state = AppState::new();
    let captured = crate::app_log::Captured::start();

    install::prepare(&state, false, || async { Ok(7) })
        .await
        .unwrap();
    state.session_checkpoint.cancel_finalization();
    install::prepare(&state, true, || async { Ok(7) })
        .await
        .unwrap();
    state.session_checkpoint.cancel_finalization();

    let steps: Vec<(String, serde_json::Value)> = captured
        .entries()
        .into_iter()
        .filter(|entry| entry["target"] == "lifecycle")
        .map(|entry| {
            (
                entry["message"].as_str().unwrap_or_default().to_owned(),
                entry["fields"].clone(),
            )
        })
        .collect();
    assert_eq!(
        steps,
        [
            (
                "terminal input drained".to_owned(),
                serde_json::json!({"checkpoint": "true"})
            ),
            (
                "session checkpoint saved".to_owned(),
                serde_json::Value::Null
            ),
            (
                "terminal input drained".to_owned(),
                serde_json::json!({"checkpoint": "false"})
            ),
        ]
    );
}

#[test]
fn a_close_records_its_start_and_a_refused_second_request() {
    let state = AppState::new();
    let captured = crate::app_log::Captured::start();

    state.claim_app_close(true).unwrap();
    assert!(state.claim_app_close(false).is_err());

    let entries = captured.entries();
    assert_eq!(entries[0]["message"], "app close started");
    assert_eq!(
        entries[0]["fields"],
        serde_json::json!({"interrupt_terminals": "true"})
    );
    assert_eq!(entries[1]["level"], "warn");
    assert_eq!(entries[1]["message"], "app close refused");
    assert_eq!(
        entries[1]["fields"],
        serde_json::json!({"error": "an app close is already running"})
    );
}
