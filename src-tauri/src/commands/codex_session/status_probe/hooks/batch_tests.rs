use super::*;
use crate::session_checkpoint::codex_status::{CodexStatusCheckpoint, CodexStatusTarget};
use crate::wsl_probe::snapshot::GuestObservation;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

fn fixture() -> (
    AppState,
    ProviderSessionLookup,
    HashMap<String, CodexStatusProcess>,
) {
    let state = AppState::new();
    state
        .session_checkpoint
        .begin_finalization_for_test()
        .unwrap();
    let mut targets = HashMap::new();
    let mut processes = HashMap::new();
    let mut lookup = ProviderSessionLookup::default();
    for index in 0..8 {
        let terminal = format!("pane-{index}");
        let id = format!("01a0ec06-451a-7e61-ac51-bd98fab4ed8{index}");
        let process = CodexStatusProcess {
            pid: 10 + index,
            started_at: 20,
            distro: None,
            codex_home: if cfg!(windows) {
                "C:\\isolated-codex".into()
            } else {
                "/isolated-codex".into()
            },
            sqlite_home: "unused".into(),
        };
        state.pty_handles.lock().unwrap().insert(
            terminal.clone(),
            crate::pty::PtyHandle::from_test_writer_for_generation(Box::new(std::io::sink()), 7),
        );
        processes.insert(terminal.clone(), process.clone());
        lookup
            .attributions
            .insert(terminal.clone(), Some(id.clone()));
        targets.insert(
            terminal,
            CodexStatusTarget {
                io: Arc::new(Mutex::new(())),
                generation: 7,
                process,
                original_cols: 80,
                original_rows: 24,
                resized: false,
                escape_sent: false,
                clear_batches: 0,
                next_step: None,
                output_start: None,
                moved_to_session: false,
                proof: Some((id, false)),
                hook_binding: Some(CodexHookBinding::Process(None)),
                status_title: None,
            },
        );
    }
    *state.session_checkpoint.codex_status.lock().unwrap() = Some(CodexStatusCheckpoint {
        token: "batch".into(),
        deadline: Instant::now() + Duration::from_secs(30),
        owns_fence: true,
        allow_task_interrupt: false,
        sealed: false,
        partial: false,
        completed: false,
        update_request_id: None,
        discovery_failures: HashMap::new(),
        targets,
    });
    (state, lookup, processes)
}

#[test]
fn sealed_screen_proof_cannot_hide_a_new_or_cleared_live_title_without_lifecycle_logs() {
    for change in ["unchanged", "different", "cleared"] {
        let (state, mut lookup, mut processes) = fixture();
        let home = tempfile::tempdir().unwrap();
        let terminal = "pane-0";
        let id = lookup.attributions[terminal].clone().unwrap();
        processes.retain(|key, _| key == terminal);
        let process = processes.get_mut(terminal).unwrap();
        process.codex_home = home.path().into();
        process.sqlite_home = home.path().into();
        let title = crate::agent_hooks::title::TitleBinding {
            generation: 7,
            revision: 1,
            identity: Some(id[..29].into()),
        };
        let mut session =
            crate::terminal::TerminalSession::new(terminal.into(), Default::default());
        session.codex_hook_title = title.clone();
        if change != "unchanged" {
            session.codex_hook_title.revision += 1;
            session.codex_hook_title.identity =
                (change == "different").then(|| "01a0ec07-451a-7e61-ac51-bd98f".into());
        }
        state
            .terminals
            .lock()
            .unwrap()
            .insert(terminal.into(), session);
        {
            let mut slot = state.session_checkpoint.codex_status.lock().unwrap();
            let checkpoint = slot.as_mut().unwrap();
            checkpoint.sealed = true;
            checkpoint.deadline = Instant::now();
            checkpoint.targets.retain(|key, _| key == terminal);
            let target = checkpoint.targets.get_mut(terminal).unwrap();
            target.process = process.clone();
            target.hook_binding = None;
            target.status_title = Some(title);
        }
        lookup.attributions.insert(terminal.into(), None);
        let result =
            verified_with_processes(&state, &lookup, GuestObservation::starting_now(), || {
                Ok(processes)
            });
        let result = result.unwrap();
        if change == "unchanged" {
            assert_eq!(result[terminal].as_ref().unwrap(), &(7, id, true));
        } else {
            assert!(
                result[terminal]
                    .as_ref()
                    .unwrap_err()
                    .reason
                    .contains("title"),
                "{change}"
            );
        }
    }
}

#[test]
fn sealed_proof_survives_acquisition_deadline_and_still_revalidates_conversations() {
    for changed in [false, true] {
        let (state, mut lookup, processes) = fixture();
        {
            let mut slot = state.session_checkpoint.codex_status.lock().unwrap();
            let checkpoint = slot.as_mut().unwrap();
            checkpoint.sealed = true;
            checkpoint.deadline = Instant::now();
        }
        if changed {
            lookup.attributions.insert("pane-0".into(), None);
        }
        let result =
            verified_with_processes(&state, &lookup, GuestObservation::starting_now(), || {
                Ok(processes)
            });
        let result = result.unwrap();
        assert_eq!(result.len(), 8);
        assert_eq!(result["pane-0"].is_err(), changed);
        assert_eq!(
            result.values().filter(|v| v.is_ok()).count(),
            if changed { 7 } else { 8 }
        );
    }
}

#[test]
fn eight_panes_share_process_discovery_and_the_already_collected_conversations() {
    let (state, lookup, processes) = fixture();
    let result = verified_with_processes(&state, &lookup, GuestObservation::starting_now(), || {
        Ok(processes)
    })
    .unwrap();
    assert_eq!(result.len(), 8);
    for (terminal, verification) in result {
        let (_, id, fresh) = verification.unwrap();
        assert_eq!(lookup.attributions[&terminal].as_deref(), Some(id.as_str()));
        assert!(!fresh);
    }
}

#[test]
fn a_failed_lost_or_changed_selection_cannot_be_overwritten_by_the_earlier_proof() {
    for change in ["failed", "lost", "different"] {
        let (state, mut lookup, processes) = fixture();
        match change {
            "failed" => {
                lookup.failed_terminal_ids.insert("pane-0".into());
            }
            "lost" => {
                lookup.attributions.insert("pane-0".into(), None);
            }
            _ => {
                lookup.attributions.insert(
                    "pane-0".into(),
                    Some("01a0ec07-451a-7e61-ac51-bd98fab4ed83".into()),
                );
            }
        }
        let result =
            verified_with_processes(&state, &lookup, GuestObservation::starting_now(), || {
                Ok(processes)
            })
            .unwrap();
        assert!(result["pane-0"].is_err(), "{change}");
        assert_eq!(result.values().filter(|v| v.is_ok()).count(), 7, "{change}");
    }
}

#[test]
fn current_pid_incarnation_and_terminal_generation_are_still_required() {
    for change in ["pid-reuse", "removed", "generation"] {
        let (state, lookup, mut processes) = fixture();
        {
            let mut slot = state.session_checkpoint.codex_status.lock().unwrap();
            let checkpoint = slot.as_mut().unwrap();
            checkpoint.sealed = true;
            checkpoint.deadline = Instant::now();
        }
        match change {
            "pid-reuse" => processes.get_mut("pane-0").unwrap().started_at += 1,
            "removed" => {
                processes.remove("pane-0");
            }
            _ => {
                state.pty_handles.lock().unwrap().insert(
                    "pane-0".into(),
                    crate::pty::PtyHandle::from_test_writer_for_generation(
                        Box::new(std::io::sink()),
                        8,
                    ),
                );
            }
        }
        let result =
            verified_with_processes(&state, &lookup, GuestObservation::starting_now(), || {
                Ok(processes)
            })
            .unwrap();
        assert_eq!(
            result["pane-0"].as_ref().unwrap_err().generation,
            Some(7),
            "{change}"
        );
        assert_eq!(result.values().filter(|v| v.is_ok()).count(), 7, "{change}");
    }
}

#[test]
fn sealed_partial_batch_keeps_verified_siblings_of_discovery_input_and_revalidation_failures() {
    let (state, lookup, mut processes) = fixture();
    {
        let mut slot = state.session_checkpoint.codex_status.lock().unwrap();
        let checkpoint = slot.as_mut().unwrap();
        checkpoint.sealed = true;
        checkpoint.partial = true;
        checkpoint.targets.remove("pane-0");
        checkpoint.discovery_failures.insert(
            "pane-0".into(),
            crate::session_checkpoint::codex_status::DiscoveryFailure {
                reason: "missing directory".into(),
                confirmed_codex: true,
            },
        );
        checkpoint.targets.get_mut("pane-1").unwrap().proof = None;
        checkpoint.targets.get_mut("pane-2").unwrap().next_step =
            Some(crate::session_checkpoint::codex_status::CodexStatusStep::Submit);
    }
    processes.remove("pane-3");
    let result = verified_with_processes(&state, &lookup, GuestObservation::starting_now(), || {
        Ok(processes)
    })
    .unwrap();
    assert_eq!(result.len(), 8);
    for i in 0..8 {
        let terminal = format!("pane-{i}");
        if i < 4 {
            assert!(result[&terminal].is_err(), "{terminal}");
        } else {
            assert_eq!(
                result[&terminal].as_ref().unwrap().1,
                lookup.attributions[&terminal].clone().unwrap()
            );
        }
    }
}

#[test]
fn missing_sealed_proof_blocks_resume_and_stays_in_coverage_after_the_pty_disappears() {
    use crate::commands::session_attribution::{
        get_terminal_session_attributions_impl, SessionAttributionState,
    };
    let (state, _, _) = fixture();
    {
        let mut slot = state.session_checkpoint.codex_status.lock().unwrap();
        let checkpoint = slot.as_mut().unwrap();
        checkpoint.partial = true;
        checkpoint.sealed = true;
        checkpoint
            .targets
            .retain(|id, _| id == "pane-1" || id == "pane-2");
        checkpoint.discovery_failures.insert(
            "pane-0".into(),
            crate::session_checkpoint::codex_status::DiscoveryFailure {
                reason: "failed discovery".into(),
                confirmed_codex: false,
            },
        );
        for target in checkpoint.targets.values_mut() {
            target.proof = None;
        }
    }
    {
        let mut handles = state.pty_handles.lock().unwrap();
        handles.clear();
        for i in [0, 1] {
            handles.insert(
                format!("pane-{i}"),
                crate::pty::PtyHandle::from_test_writer_for_generation(
                    Box::new(std::io::sink()),
                    7,
                )
                .with_session_restore(Some(("codex", format!("previous-{i}")))),
            );
        }
    }
    let result = get_terminal_session_attributions_impl(
        None,
        None,
        None,
        &state,
        GuestObservation::starting_now(),
    )
    .unwrap();
    assert_eq!(result.len(), 3);
    for i in 0..3 {
        let verdict = &result[&format!("pane-{i}")];
        assert_eq!(verdict.state, SessionAttributionState::Unknown);
        assert_eq!(verdict.provider, (i != 0).then_some("codex"));
        assert_eq!(verdict.generation, 7);
        assert_eq!(verdict.session_id, None);
    }
}

#[test]
fn failed_process_snapshot_invalidates_codex_proofs_without_aborting_other_providers() {
    let (state, lookup, _) = fixture();
    let result = verified_with_processes(&state, &lookup, GuestObservation::starting_now(), || {
        Err("process snapshot unavailable".into())
    })
    .unwrap();
    assert_eq!(result.len(), 8);
    assert!(result.values().all(Result::is_err));
}

#[test]
fn expiry_during_process_discovery_does_not_return_a_successful_proof() {
    let (state, lookup, processes) = fixture();
    let result = verified_with_processes(&state, &lookup, GuestObservation::starting_now(), || {
        state
            .session_checkpoint
            .codex_status
            .lock()
            .unwrap()
            .as_mut()
            .unwrap()
            .deadline = Instant::now();
        Ok(processes)
    });
    assert!(result.is_err());
}

#[test]
fn reusable_status_fallback_does_not_add_or_refresh_checkpoint_evidence() {
    let (state, lookup, mut processes) = fixture();
    let home = tempfile::tempdir().unwrap();
    let terminal = "pane-0";
    let id = lookup.attributions[terminal].as_ref().unwrap();
    let sessions = home.path().join("sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    let rollout = sessions.join(format!("rollout-test-{id}.jsonl"));
    let header = serde_json::json!({"type":"session_meta", "payload":{
        "id":id, "cwd":"/project", "source":"cli"
    }})
    .to_string()
        + "\n";
    std::fs::write(&rollout, &header).unwrap();
    processes.retain(|id, _| id == terminal);
    state
        .pty_handles
        .lock()
        .unwrap()
        .retain(|id, _| id == terminal);
    let process = processes.get_mut(terminal).unwrap();
    process.codex_home = home.path().into();
    process.sqlite_home = home.path().into();
    {
        let mut slot = state.session_checkpoint.codex_status.lock().unwrap();
        let targets = &mut slot.as_mut().unwrap().targets;
        targets.retain(|id, _| id == terminal);
        let target = targets.get_mut(terminal).unwrap();
        target.process = process.clone();
        target.hook_binding = None;
    }
    for id in processes.keys() {
        let mut session = crate::terminal::TerminalSession::new(
            id.clone(),
            crate::terminal::TerminalConfig::default(),
        );
        session.codex_hook_title.generation = 7;
        state
            .session_checkpoint
            .codex_status
            .lock()
            .unwrap()
            .as_mut()
            .unwrap()
            .targets
            .get_mut(id)
            .unwrap()
            .status_title = Some(session.codex_hook_title.clone());
        state.terminals.lock().unwrap().insert(id.clone(), session);
    }
    crate::session_checkpoint::receipt::capture(&state)
        .unwrap()
        .expect("a receipt capture is active during finalization");
    let current_proof = || {
        state
            .session_checkpoint
            .receipts
            .lock()
            .unwrap()
            .has_current_codex_file_for_test(terminal, &rollout)
    };
    // The same fallback can be visited by the hook poll and the final save.
    // Polling must neither create a proof nor overwrite a prior file stamp.
    for has_previous_proof in [false, true] {
        let result = verified_with_processes(&state, &lookup, GuestObservation::Reusable, || {
            Ok(processes.clone())
        })
        .unwrap();
        assert_eq!(result[terminal].as_ref().unwrap(), &(7, id.clone(), false));
        assert!(
            !current_proof(),
            "polling refreshed evidence: {has_previous_proof}"
        );
        verified_with_processes(&state, &lookup, GuestObservation::starting_now(), || {
            Ok(processes.clone())
        })
        .unwrap();
        assert!(current_proof(), "a new observation must record evidence");
        std::fs::write(&rollout, header.clone() + "{\"type\":\"event_msg\"}\n").unwrap();
    }
}
