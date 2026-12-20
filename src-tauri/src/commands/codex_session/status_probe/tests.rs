use super::*;
use crate::session_checkpoint::codex_status::CodexStatusProcess;
use crate::wsl_probe::snapshot::GuestObservation;
use std::sync::Mutex;

fn install_probe(state: &AppState, owns_fence: bool, expired: bool) {
    state
        .session_checkpoint
        .begin_finalization_for_test()
        .unwrap();
    let target = CodexStatusTarget {
        io: Arc::new(Mutex::new(())),
        generation: 3,
        process: CodexStatusProcess {
            pid: 1,
            started_at: 7,
            distro: None,
            codex_home: "test-home".into(),
            sqlite_home: "test-home".into(),
        },
        original_cols: 60,
        original_rows: 20,
        resized: false,
        escape_sent: false,
        clear_batches: 0,
        next_step: None,
        output_start: Some(40),
        moved_to_session: false,
        proof: Some(("01a0e103-7bcb-7a20-89c0-2dc0472f2957".into(), false)),
        hook_binding: None,
        status_title: None,
    };
    *state.session_checkpoint.codex_status.lock().unwrap() = Some(CodexStatusCheckpoint {
        token: "test-token".into(),
        deadline: if expired {
            Instant::now() - Duration::from_secs(1)
        } else {
            Instant::now() + Duration::from_secs(5)
        },
        owns_fence,
        allow_task_interrupt: false,
        sealed: false,
        partial: false,
        discovery_failures: HashMap::new(),
        completed: false,
        update_request_id: None,
        targets: HashMap::from([("terminal-test".into(), target)]),
    });
}

#[test]
fn expiration_rejects_late_enter_before_process_or_pty_access() {
    let state = AppState::new();
    install_probe(&state, true, true);
    let error = input_inner(
        &state,
        "test-token",
        "terminal-test",
        CodexStatusStep::Submit,
    )
    .unwrap_err();
    assert!(error.contains("expired"));
    assert!(verified_status_sessions(
        &state,
        &Default::default(),
        GuestObservation::starting_now()
    )
    .unwrap()
    .is_empty());
    finish_inner(&state, "test-token").unwrap();
    assert!(state.session_checkpoint.ensure_mutations_allowed().is_ok());
}

#[test]
fn hook_proof_rejects_all_status_input_before_accessing_a_pty() {
    for binding in [
        crate::session_checkpoint::codex_status::CodexHookBinding::Title(Default::default()),
        crate::session_checkpoint::codex_status::CodexHookBinding::Process(None),
    ] {
        let state = AppState::new();
        install_probe(&state, true, false);
        state
            .session_checkpoint
            .codex_status
            .lock()
            .unwrap()
            .as_mut()
            .unwrap()
            .targets
            .get_mut("terminal-test")
            .unwrap()
            .hook_binding = Some(binding);
        for step in [
            CodexStatusStep::Interrupt,
            CodexStatusStep::Dismiss,
            CodexStatusStep::Clear,
            CodexStatusStep::TypeStatus,
            CodexStatusStep::Submit,
        ] {
            assert!(input_inner(&state, "test-token", "terminal-test", step)
                .unwrap_err()
                .contains("already verified through hooks"));
        }
        finish_inner(&state, "test-token").unwrap();
        assert!(state.session_checkpoint.ensure_mutations_allowed().is_ok());
    }
}

#[test]
fn task_interrupt_requires_close_ownership_and_enabled_cleanup_before_pty_access() {
    for (owns_fence, enabled, close_setting) in [
        (true, false, Some(true)),
        (false, true, Some(true)),
        (true, true, Some(false)),
        (true, true, None),
    ] {
        let state = AppState::new();
        install_probe(&state, owns_fence, false);
        state
            .session_checkpoint
            .codex_status
            .lock()
            .unwrap()
            .as_mut()
            .unwrap()
            .allow_task_interrupt = enabled;
        if let Some(interrupt_terminals) = close_setting {
            state.claim_app_close(interrupt_terminals).unwrap();
        }
        let error = input_inner(
            &state,
            "test-token",
            "terminal-test",
            CodexStatusStep::Interrupt,
        )
        .unwrap_err();
        assert!(error.contains("requires an explicit close"));
    }
}

#[test]
fn only_one_escape_is_admitted_before_the_status_command() {
    let state = AppState::new();
    install_probe(&state, true, false);
    change_target(&state, "test-token", "terminal-test", |target| {
        target.next_step = Some(CodexStatusStep::Clear);
        begin_input_step(target, CodexStatusStep::Interrupt)?;
        assert_eq!(target.next_step, None);
        target.next_step = Some(CodexStatusStep::Clear);
        assert!(begin_input_step(target, CodexStatusStep::Interrupt).is_err());
        assert!(begin_input_step(target, CodexStatusStep::Dismiss).is_err());
        begin_input_step(target, CodexStatusStep::Clear)
    })
    .unwrap();
}

#[test]
fn stale_tokens_cannot_release_a_new_checkpoint_fence() {
    let state = AppState::new();
    install_probe(&state, true, false);
    assert!(target_for(&state, "older-token", "terminal-test").is_err());
    finish_inner(&state, "older-token").unwrap();
    assert!(state.session_checkpoint.ensure_mutations_allowed().is_err());
    finish_inner(&state, "test-token").unwrap();
    assert!(state.session_checkpoint.ensure_mutations_allowed().is_ok());
    assert!(verified_status_sessions(
        &state,
        &Default::default(),
        GuestObservation::starting_now()
    )
    .unwrap()
    .is_empty());
}

#[test]
fn finishing_an_update_probe_preserves_the_updater_owned_fence() {
    let state = AppState::new();
    install_probe(&state, false, false);
    finish_inner(&state, "test-token").unwrap();
    assert!(state.session_checkpoint.ensure_mutations_allowed().is_err());
}

#[test]
fn native_update_request_must_still_own_the_fence() {
    let state = AppState::new();
    install_probe(&state, false, false);
    state
        .session_checkpoint
        .codex_status
        .lock()
        .unwrap()
        .as_mut()
        .unwrap()
        .update_request_id = Some(777);
    assert!(target_for(&state, "test-token", "terminal-test")
        .unwrap_err()
        .contains("fence"));
}

#[test]
fn expired_save_cannot_commit_or_release_a_fence_until_cleanup() {
    let state = AppState::new();
    install_probe(&state, true, true);
    assert!(complete_inner(&state, "test-token").is_err());
    assert!(state.session_checkpoint.ensure_mutations_allowed().is_err());
    finish_inner(&state, "test-token").unwrap();
    assert!(state.session_checkpoint.ensure_mutations_allowed().is_ok());
}

#[test]
fn successful_close_keeps_input_fenced_until_window_destruction() {
    let state = AppState::new();
    install_probe(&state, true, false);
    assert!(!state.session_checkpoint.close_cleanup_allowed());
    seal_inner(&state, "test-token", false).unwrap();
    complete_inner(&state, "test-token").unwrap();
    finish_inner(&state, "test-token").unwrap();
    assert!(state.session_checkpoint.ensure_mutations_allowed().is_err());
    assert!(state.session_checkpoint.close_cleanup_allowed());
    state.session_checkpoint.cancel_finalization();
    assert!(!state.session_checkpoint.close_cleanup_allowed());
}

#[test]
fn verified_empty_conversation_survives_a_slow_save_but_cannot_receive_late_input() {
    let state = AppState::new();
    install_probe(&state, true, false);
    seal_inner(&state, "test-token", false).unwrap();
    state
        .session_checkpoint
        .codex_status
        .lock()
        .unwrap()
        .as_mut()
        .unwrap()
        .deadline = Instant::now();
    for step in [
        CodexStatusStep::Clear,
        CodexStatusStep::TypeStatus,
        CodexStatusStep::Submit,
    ] {
        assert!(input_inner(&state, "test-token", "terminal-test", step)
            .unwrap_err()
            .contains("sealed"));
    }
    assert!(
        target_for(&state, "test-token", "terminal-test")
            .unwrap_err()
            .contains("sealed"),
        "late screen reads share acquisition admission"
    );
    complete_inner(&state, "test-token").unwrap();
    finish_inner(&state, "test-token").unwrap();
    assert!(state.session_checkpoint.close_cleanup_allowed());
    assert!(state.session_checkpoint.ensure_mutations_allowed().is_err());
}

#[test]
fn incomplete_or_expired_acquisition_cannot_be_sealed() {
    for failure in [
        "expired",
        "missing-proof",
        "pending-input",
        "lost-fence",
        "wrong-token",
    ] {
        let state = AppState::new();
        install_probe(&state, true, failure == "expired");
        if failure == "lost-fence" {
            state.session_checkpoint.cancel_finalization();
        }
        {
            let mut slot = state.session_checkpoint.codex_status.lock().unwrap();
            let target = slot
                .as_mut()
                .unwrap()
                .targets
                .get_mut("terminal-test")
                .unwrap();
            if failure == "missing-proof" {
                target.proof = None;
            }
            if failure == "pending-input" {
                target.next_step = Some(CodexStatusStep::Submit);
            }
        }
        assert!(
            seal_inner(
                &state,
                if failure == "wrong-token" {
                    "older-token"
                } else {
                    "test-token"
                },
                false
            )
            .is_err(),
            "{failure}"
        );
        assert!(
            !state
                .session_checkpoint
                .codex_status
                .lock()
                .unwrap()
                .as_ref()
                .unwrap()
                .sealed
        );
        finish_inner(&state, "test-token").unwrap();
        assert!(state.session_checkpoint.ensure_mutations_allowed().is_ok());
    }
}

#[test]
fn partial_save_keeps_verified_evidence_but_cannot_complete_or_send_more_input() {
    for failure in ["discovery", "input", "reported"] {
        let state = AppState::new();
        install_probe(&state, true, false);
        {
            let mut slot = state.session_checkpoint.codex_status.lock().unwrap();
            let checkpoint = slot.as_mut().unwrap();
            if failure == "discovery" {
                checkpoint.discovery_failures.insert(
                    "bad".into(),
                    DiscoveryFailure {
                        reason: "missing cwd".into(),
                        confirmed_codex: true,
                    },
                );
            } else if failure == "input" {
                let mut bad = checkpoint.targets["terminal-test"].clone();
                bad.proof = None;
                bad.next_step = Some(CodexStatusStep::Submit);
                checkpoint.targets.insert("bad".into(), bad);
            }
        }
        if failure != "reported" {
            assert!(seal_inner(&state, "test-token", false).is_err());
        }
        assert!(seal_inner(&state, "wrong-token", true).is_err());
        seal_inner(&state, "test-token", true).unwrap();
        assert!(seal_inner(&state, "test-token", false).is_err());
        assert!(target_for(&state, "test-token", "terminal-test").is_err());
        assert!(complete_inner(&state, "test-token").is_err());
        assert!(state.session_checkpoint.ensure_mutations_allowed().is_err());
        finish_inner(&state, "test-token").unwrap();
        assert!(state.session_checkpoint.ensure_mutations_allowed().is_ok());
    }
    let state = AppState::new();
    install_probe(&state, true, true);
    assert!(seal_inner(&state, "test-token", true).is_err());
}

#[test]
fn failed_save_after_sealing_releases_only_its_own_fence() {
    let state = AppState::new();
    install_probe(&state, true, false);
    assert!(
        complete_inner(&state, "test-token").is_err(),
        "unsealed proofs cannot commit"
    );
    seal_inner(&state, "test-token", false).unwrap();
    finish_inner(&state, "older-token").unwrap();
    assert!(state.session_checkpoint.ensure_mutations_allowed().is_err());
    finish_inner(&state, "test-token").unwrap();
    assert!(state.session_checkpoint.ensure_mutations_allowed().is_ok());
}

#[test]
fn status_id_is_validated_in_the_target_home_and_never_accepts_auxiliary_or_broken_rollouts() {
    let temp = tempfile::tempdir().unwrap();
    let process = CodexStatusProcess {
        pid: 1,
        started_at: 1,
        distro: None,
        codex_home: temp.path().join("actual-codex-home"),
        sqlite_home: temp.path().join("separate-sqlite-home"),
    };
    let id = "01a0e103-7bcb-7a20-89c0-2dc0472f2957";
    assert!(targets::verify_session(&process, id).unwrap());
    let sessions = process.codex_home.join("sessions/2026/09/27");
    std::fs::create_dir_all(&sessions).unwrap();
    let path = sessions.join(format!("rollout-{id}.jsonl"));
    let header = |source| {
        serde_json::json!({"type":"session_meta","payload":{"id":id,"cwd":"/project","source":source}}).to_string()
    };
    std::fs::write(&path, header("cli")).unwrap();
    assert!(!targets::verify_session(&process, id).unwrap());
    std::fs::write(&path, header("exec")).unwrap();
    assert!(targets::verify_session(&process, id).is_err());
    std::fs::write(&path, "broken header").unwrap();
    assert!(targets::verify_session(&process, id).is_err());
    std::fs::create_dir_all(&process.sqlite_home).unwrap();
    let db = rusqlite::Connection::open(process.sqlite_home.join("state_5.sqlite")).unwrap();
    db.execute_batch("CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT)")
        .unwrap();
    db.execute(
        "INSERT INTO threads VALUES (?1, ?2)",
        (
            id,
            temp.path().join("missing-rollout.jsonl").to_str().unwrap(),
        ),
    )
    .unwrap();
    assert!(
        targets::verify_session(&process, id).is_err(),
        "a state row with missing history must not become Fresh"
    );
}
