use super::*;

#[test]
fn an_earlier_session_claim_cannot_override_fresh_exit_or_provider_handover() {
    let codex = HashMap::from([("t".into(), Some("earlier-codex-session".into()))]);
    for (liveness, expected) in [
        (PtyAppLiveness::NoneAlive, SessionAttributionState::NoAgent),
        (PtyAppLiveness::Unknown, SessionAttributionState::Unknown),
        (
            PtyAppLiveness::Running("Claude"),
            SessionAttributionState::ActiveButUnidentified,
        ),
        (
            PtyAppLiveness::Running("Grok"),
            SessionAttributionState::ActiveButUnidentified,
        ),
    ] {
        let result = classify_attribution(
            7,
            "t",
            &HashMap::new(),
            &codex,
            &HashMap::new(),
            liveness,
            false,
        );
        assert_eq!(result.state, expected, "{liveness:?}");
        assert!(result.provider.is_none());
        assert!(result.session_id.is_none());
    }
}

/// 분류 결과를 실제 SQLite에 커밋하고 다시 읽는다. 분류 직후에 ID가 없다는 것만으로는
/// DB의 보존 규칙이 과거 ID를 되살리지 않는다는 보장이 없다 (#1410).
#[test]
fn a_provider_handover_never_restores_the_previous_providers_id_from_disk() {
    use crate::local_state::{LocalSessionSnapshot, LocalStateStore};

    for (previous, field, live, keep) in [
        (
            "claude",
            "lastClaudeSession",
            PtyAppLiveness::Running("Codex"),
            false,
        ),
        (
            "codex",
            "lastCodexSession",
            PtyAppLiveness::Running("Claude"),
            false,
        ),
        // 생존 앱 자체를 모르는 조회 불능은 전환의 증거가 아니다.
        ("claude", "lastClaudeSession", PtyAppLiveness::Unknown, true),
        ("codex", "lastCodexSession", PtyAppLiveness::Unknown, true),
    ] {
        let temp = tempfile::tempdir().unwrap();
        let store = LocalStateStore::new(temp.path().join("state.db"));
        let mut settings = crate::settings::Settings::default();
        settings.workspaces[0].panes[0].id = "native".into();
        settings.workspaces[0].panes[0].content_views_mut()[0].extra[field] = "a".into();
        let snapshot = |attribution: &TerminalSessionAttribution| {
            let mut coverage = serde_json::to_value(attribution).unwrap();
            coverage["terminalId"] = "terminal-native".into();
            LocalSessionSnapshot {
                workspaces: settings.workspaces.clone(),
                docks: settings.docks.clone(),
                coverage: vec![serde_json::from_value(coverage).unwrap()],
                ..Default::default()
            }
        };
        let claim = HashMap::from([("t".into(), Some("a".into()))]);
        let empty = HashMap::new();
        let classify = |live| {
            let (claude, codex) = if previous == "claude" {
                (&claim, &empty)
            } else {
                (&empty, &claim)
            };
            classify_attribution(7, "t", claude, codex, &empty, live, false)
        };
        let owner = if previous == "claude" {
            "Claude"
        } else {
            "Codex"
        };
        store
            .commit_session(&snapshot(&classify(PtyAppLiveness::Running(owner))))
            .unwrap();
        let commit = store.commit_session(&snapshot(&classify(live))).unwrap();
        assert!(commit.needs_retry);

        let saved = store.load_session().unwrap().unwrap();
        let view = saved.workspaces[0].panes[0].content_views()[0].1;
        assert_eq!(
            view.extra[field].as_str(),
            keep.then_some("a"),
            "{previous} {live:?}"
        );
    }
}

#[test]
fn ambiguous_native_liveness_rejects_prior_provider_claims_and_pending_resume() {
    for provider in ["claude", "codex", "grok"] {
        for prior_claim in [false, true] {
            let claimed = if prior_claim {
                HashMap::from([("t".into(), Some("earlier-session".into()))])
            } else {
                HashMap::new()
            };
            let empty = HashMap::new();
            let attribution = classify_attribution(
                7,
                "t",
                if provider == "claude" {
                    &claimed
                } else {
                    &empty
                },
                if provider == "codex" {
                    &claimed
                } else {
                    &empty
                },
                if provider == "grok" { &claimed } else { &empty },
                PtyAppLiveness::Ambiguous,
                false,
            );
            assert_eq!(
                attribution.state,
                SessionAttributionState::ActiveButUnidentified
            );
            assert_eq!(attribution.provider, None);
            assert_eq!(attribution.session_id, None);
            let handle = crate::pty::PtyHandle::from_test_writer_for_generation(
                Box::new(std::io::sink()),
                7,
            )
            .with_session_restore(Some((provider, "saved-session".into())));
            let attribution = apply_unconsumed_restore(
                attribution,
                &handle,
                Some(CodexRestoreEvidence::MissingRolloutFd),
            );
            assert_eq!(
                attribution.state,
                SessionAttributionState::ActiveButUnidentified
            );
            assert!(handle.unconsumed_session_restore().is_none());
        }
    }
}

#[test]
fn fresh_requires_exact_noncolliding_codex_identity() {
    let id = "new-empty".to_owned();
    let identified = TerminalSessionAttribution {
        generation: 7,
        state: SessionAttributionState::Identified,
        provider: Some("codex"),
        session_id: Some(id.clone()),
    };
    assert_eq!(
        apply_fresh(identified.clone(), Some(&id)).state,
        SessionAttributionState::Fresh
    );
    assert_eq!(
        apply_fresh(identified, Some(&"different".into())).state,
        SessionAttributionState::Identified
    );
    let unknown = unknown_attribution(7);
    assert_eq!(
        apply_fresh(unknown, Some(&id)).state,
        SessionAttributionState::Unknown
    );
}

#[test]
fn startup_between_probe_and_liveness_does_not_consume_resume() {
    let handle =
        crate::pty::PtyHandle::from_test_writer_for_generation(Box::new(std::io::sink()), 7)
            .with_session_restore(Some(("codex", "saved-session".into())));
    let between_observations = classify_attribution(
        7,
        "t",
        &HashMap::new(),
        &HashMap::new(),
        &HashMap::new(),
        PtyAppLiveness::Running("Codex"),
        false,
    );
    assert_eq!(
        apply_unconsumed_restore(between_observations, &handle, None).state,
        SessionAttributionState::Unknown
    );
    assert!(handle.unconsumed_session_restore().is_some());
    let observed = classify_attribution(
        7,
        "t",
        &HashMap::new(),
        &HashMap::from([("t".into(), None)]),
        &HashMap::new(),
        PtyAppLiveness::Running("Codex"),
        false,
    );
    assert_eq!(
        apply_unconsumed_restore(
            observed,
            &handle,
            Some(CodexRestoreEvidence::MissingRolloutFd)
        )
        .state,
        SessionAttributionState::RestorePending
    );
}

#[test]
fn blocked_selection_vetoes_pending_restore_and_previous_session_preservation() {
    for (live, expected) in [
        (
            PtyAppLiveness::Running("Codex"),
            SessionAttributionState::ActiveButUnidentified,
        ),
        (PtyAppLiveness::NoneAlive, SessionAttributionState::NoAgent),
    ] {
        for pending in [None, Some(("codex", "saved-session".into()))] {
            let handle = crate::pty::PtyHandle::from_test_writer_for_generation(
                Box::new(std::io::sink()),
                7,
            )
            .with_session_restore(pending);
            let unresolved = classify_attribution(
                7,
                "t",
                &HashMap::new(),
                &HashMap::from([("t".into(), None)]),
                &HashMap::new(),
                live,
                false,
            );
            let evidence = CodexRestoreEvidence::Blocked;
            let result = apply_unconsumed_restore(unresolved, &handle, Some(evidence));
            assert_eq!(result.state, expected);
            assert_eq!(result.provider, None);
            assert_eq!(result.session_id, None);
            assert!(handle.unconsumed_session_restore().is_none());
        }
    }
}

#[test]
fn unidentified_is_not_itself_evidence_of_a_missing_rollout() {
    let handle =
        crate::pty::PtyHandle::from_test_writer_for_generation(Box::new(std::io::sink()), 7)
            .with_session_restore(Some(("codex", "saved-session".into())));
    let unresolved = classify_attribution(
        7,
        "t",
        &HashMap::new(),
        &HashMap::from([("t".into(), None)]),
        &HashMap::new(),
        PtyAppLiveness::Running("Codex"),
        false,
    );
    assert_eq!(
        apply_unconsumed_restore(unresolved, &handle, Some(CodexRestoreEvidence::Observed)).state,
        SessionAttributionState::ActiveButUnidentified
    );
    assert!(handle.unconsumed_session_restore().is_none());
}

#[test]
fn pending_resume_cannot_claim_another_panes_session() {
    for other_state in [
        SessionAttributionState::Identified,
        SessionAttributionState::RestorePending,
    ] {
        let handles: HashMap<_, _> = ["a", "b"]
            .into_iter()
            .map(|id| {
                (
                    id.to_string(),
                    crate::pty::PtyHandle::from_test_writer_for_generation(
                        Box::new(std::io::sink()),
                        7,
                    )
                    .with_session_restore(Some(("codex", "same-session".into()))),
                )
            })
            .collect();
        let mut attributions = HashMap::from([
            (
                "a".into(),
                TerminalSessionAttribution {
                    generation: 7,
                    state: SessionAttributionState::RestorePending,
                    provider: Some("codex"),
                    session_id: Some("same-session".into()),
                },
            ),
            (
                "b".into(),
                TerminalSessionAttribution {
                    generation: 7,
                    state: other_state.clone(),
                    provider: Some("codex"),
                    session_id: Some("same-session".into()),
                },
            ),
        ]);
        reject_duplicate_restore_checkpoints(&mut attributions, &handles);
        assert_eq!(
            attributions["a"].state,
            SessionAttributionState::ActiveButUnidentified
        );
        assert_eq!(attributions["a"].session_id, None);
        assert!(handles["a"].unconsumed_session_restore().is_none());
        if other_state == SessionAttributionState::Identified {
            assert_eq!(attributions["b"].state, SessionAttributionState::Identified);
        } else {
            assert_eq!(
                attributions["b"].state,
                SessionAttributionState::ActiveButUnidentified
            );
            assert!(handles["b"].unconsumed_session_restore().is_none());
        }
    }
}

#[test]
fn unconsumed_resume_survives_missing_attribution_but_not_input() {
    let handle =
        crate::pty::PtyHandle::from_test_writer_for_generation(Box::new(std::io::sink()), 7)
            .with_session_restore(Some(("codex", "saved-session".into())));
    let pending = || {
        classify_attribution(
            7,
            "t",
            &HashMap::new(),
            &HashMap::from([("t".into(), None)]),
            &HashMap::new(),
            PtyAppLiveness::Running("Codex"),
            false,
        )
    };
    let verdict = apply_unconsumed_restore(
        pending(),
        &handle,
        Some(CodexRestoreEvidence::MissingRolloutFd),
    );
    assert_eq!(verdict.state, SessionAttributionState::RestorePending);
    assert_eq!(verdict.session_id.as_deref(), Some("saved-session"));
    handle.write_protocol_reply(b"\x1b[0n").unwrap();
    assert_eq!(
        apply_unconsumed_restore(
            pending(),
            &handle,
            Some(CodexRestoreEvidence::MissingRolloutFd)
        )
        .state,
        SessionAttributionState::RestorePending
    );
    // Same writer used by local, Remote and Automation; no focus involved.
    handle.clone().write(b"new work\r").unwrap();
    assert_eq!(
        apply_unconsumed_restore(
            pending(),
            &handle,
            Some(CodexRestoreEvidence::MissingRolloutFd)
        )
        .state,
        SessionAttributionState::ActiveButUnidentified
    );
}

#[test]
fn observed_session_consumes_resume_and_never_falls_back_afterwards() {
    let handle =
        crate::pty::PtyHandle::from_test_writer_for_generation(Box::new(std::io::sink()), 7)
            .with_session_restore(Some(("codex", "saved-session".into())));
    let identified = classify_attribution(
        7,
        "t",
        &HashMap::new(),
        &HashMap::from([("t".into(), Some("current-session".into()))]),
        &HashMap::new(),
        PtyAppLiveness::Running("Codex"),
        false,
    );
    assert_eq!(
        apply_unconsumed_restore(
            identified,
            &handle,
            Some(CodexRestoreEvidence::MissingRolloutFd)
        )
        .session_id
        .as_deref(),
        Some("current-session")
    );
    let missing = classify_attribution(
        7,
        "t",
        &HashMap::new(),
        &HashMap::from([("t".into(), None)]),
        &HashMap::new(),
        PtyAppLiveness::Running("Codex"),
        false,
    );
    assert_eq!(
        apply_unconsumed_restore(
            missing,
            &handle,
            Some(CodexRestoreEvidence::MissingRolloutFd)
        )
        .state,
        SessionAttributionState::ActiveButUnidentified
    );
}

#[test]
fn exact_claim_wins_and_is_bound_to_generation() {
    let attribution = classify_attribution(
        7,
        "terminal-a",
        &HashMap::new(),
        &HashMap::from([("terminal-a".into(), Some("session-2".into()))]),
        &HashMap::new(),
        PtyAppLiveness::Running("Codex"),
        false,
    );
    assert_eq!(attribution.generation, 7);
    assert_eq!(attribution.state, SessionAttributionState::Identified);
    assert_eq!(attribution.session_id.as_deref(), Some("session-2"));
}

#[test]
fn resume_does_not_bypass_unknown_conflict_or_replacement_generation() {
    let handle =
        crate::pty::PtyHandle::from_test_writer_for_generation(Box::new(std::io::sink()), 7)
            .with_session_restore(Some(("codex", "saved-session".into())));
    assert_eq!(
        apply_unconsumed_restore(
            unknown_attribution(7),
            &handle,
            Some(CodexRestoreEvidence::MissingRolloutFd)
        )
        .state,
        SessionAttributionState::Unknown
    );
    assert!(handle.unconsumed_session_restore().is_some());
    let shell = classify_attribution(
        7,
        "t",
        &HashMap::new(),
        &HashMap::new(),
        &HashMap::new(),
        PtyAppLiveness::NoneAlive,
        false,
    );
    assert_eq!(
        apply_unconsumed_restore(
            shell.clone(),
            &handle,
            Some(CodexRestoreEvidence::MissingRolloutFd)
        )
        .state,
        SessionAttributionState::RestorePending
    );
    let replacement =
        crate::pty::PtyHandle::from_test_writer_for_generation(Box::new(std::io::sink()), 8)
            .with_session_restore(Some(("codex", "replacement".into())));
    assert_eq!(
        apply_unconsumed_restore(
            shell,
            &replacement,
            Some(CodexRestoreEvidence::MissingRolloutFd)
        )
        .state,
        SessionAttributionState::Unknown
    );
    assert!(replacement.unconsumed_session_restore().is_some());
    let conflicting = classify_attribution(
        7,
        "t",
        &HashMap::from([("t".into(), None)]),
        &HashMap::from([("t".into(), None)]),
        &HashMap::new(),
        PtyAppLiveness::Running("Codex"),
        false,
    );
    assert_eq!(
        apply_unconsumed_restore(
            conflicting,
            &handle,
            Some(CodexRestoreEvidence::MissingRolloutFd)
        )
        .state,
        SessionAttributionState::ActiveButUnidentified
    );
    assert!(handle.unconsumed_session_restore().is_none());
}

#[test]
fn unknown_process_snapshot_is_not_collapsed_to_no_agent() {
    let attribution = classify_attribution(
        3,
        "terminal-a",
        &HashMap::new(),
        &HashMap::new(),
        &HashMap::new(),
        PtyAppLiveness::Unknown,
        false,
    );
    assert_eq!(attribution.state, SessionAttributionState::Unknown);
}

#[test]
fn provider_lookup_failure_is_not_collapsed_to_destructive_absence() {
    let attribution = classify_attribution(
        4,
        "terminal-a",
        &HashMap::from([("terminal-a".into(), None)]),
        &HashMap::new(),
        &HashMap::new(),
        PtyAppLiveness::Running("Claude"),
        true,
    );

    assert_eq!(attribution.state, SessionAttributionState::Unknown);
    assert_eq!(attribution.session_id, None);
}

#[test]
fn failed_lookup_does_not_preserve_an_unrelated_provider() {
    let failed = HashMap::from([("t".into(), None)]);
    let empty = HashMap::new();
    for (live, other, expected, provider) in [
        (
            PtyAppLiveness::Running("Codex"),
            &empty,
            SessionAttributionState::Unknown,
            Some("codex"),
        ),
        (
            PtyAppLiveness::Unknown,
            &empty,
            SessionAttributionState::Unknown,
            Some("codex"),
        ),
        (
            PtyAppLiveness::Running("Claude"),
            &empty,
            SessionAttributionState::ActiveButUnidentified,
            None,
        ),
        (
            PtyAppLiveness::Ambiguous,
            &empty,
            SessionAttributionState::ActiveButUnidentified,
            None,
        ),
        (
            PtyAppLiveness::Unknown,
            &failed,
            SessionAttributionState::ActiveButUnidentified,
            None,
        ),
    ] {
        let result = classify_attribution(3, "t", other, &failed, &empty, live, true);
        assert_eq!((result.state, result.provider), (expected, provider));
        assert!(result.session_id.is_none());
    }
}

#[test]
fn provider_lookup_failure_is_scoped_to_the_affected_terminal() {
    let failed = ProviderSessionLookup {
        attributions: HashMap::from([("terminal-b".into(), None)]),
        failed_terminal_ids: HashSet::from(["terminal-b".into()]),
        codex_restore: HashMap::new(),
        fresh_sessions: HashMap::new(),
    };
    let healthy = ProviderSessionLookup {
        attributions: HashMap::from([("terminal-a".into(), Some("session-a".into()))]),
        failed_terminal_ids: HashSet::new(),
        codex_restore: HashMap::new(),
        fresh_sessions: HashMap::new(),
    };

    assert!(!provider_lookup_failed_for_terminal(
        "terminal-a",
        &[&failed, &healthy]
    ));
    assert!(provider_lookup_failed_for_terminal(
        "terminal-b",
        &[&failed, &healthy]
    ));
}

#[test]
fn stale_activity_caches_do_not_claim_an_absent_native_provider() {
    let state = AppState::new();
    let terminal_id = "stale-native";
    state.pty_handles.lock().unwrap().insert(
        terminal_id.into(),
        crate::pty::PtyHandle::from_test_writer(Box::new(std::io::sink()))
            .with_child_pid(Some(u32::MAX)),
    );
    for cache in [
        &state.known_claude_terminals,
        &state.known_codex_terminals,
        &state.known_grok_terminals,
    ] {
        cache.lock().unwrap().insert(terminal_id.into());
    }
    let claude = super::super::claude_session::get_claude_session_lookup_impl(
        None,
        &state,
        GuestObservation::starting_now(),
    )
    .unwrap();
    let codex = super::super::codex_session::get_codex_session_lookup_impl(
        None,
        &state,
        GuestObservation::starting_now(),
    )
    .unwrap();
    let grok = super::super::grok_session::get_grok_session_lookup_impl(
        None,
        &state,
        GuestObservation::starting_now(),
    )
    .unwrap();
    for lookup in [claude, codex, grok] {
        assert!(lookup.attributions.is_empty());
        assert!(lookup.failed_terminal_ids.is_empty());
    }
}

#[test]
fn provider_domains_include_live_ptys_without_activity_cache_entries() {
    let state = AppState::new();
    state.pty_handles.lock().unwrap().extend([
        (
            "uncached-native".into(),
            crate::pty::PtyHandle::from_test_writer(Box::new(std::io::sink()))
                .with_child_pid(Some(101)),
        ),
        (
            "uncached-wsl".into(),
            crate::pty::PtyHandle::from_test_writer(Box::new(std::io::sink()))
                .with_child_pid(Some(202))
                .with_wsl_backed(true),
        ),
    ]);
    assert!(state.known_claude_terminals.lock().unwrap().is_empty());
    assert!(state.known_codex_terminals.lock().unwrap().is_empty());
    assert!(state.known_grok_terminals.lock().unwrap().is_empty());

    let domains = provider_terminal_domains_scoped(&state, None).unwrap();
    assert_eq!(domains.native_roots, vec![("uncached-native".into(), 101)]);
    assert_eq!(
        domains.wsl_terminal_ids,
        HashSet::from(["uncached-wsl".into()])
    );
}

#[test]
fn provider_domains_keep_wsl_terminals_out_of_native_snapshot_failures() {
    let state = AppState::new();
    state.pty_handles.lock().unwrap().extend([
        (
            "terminal-native".into(),
            crate::pty::PtyHandle::from_test_writer(Box::new(std::io::sink()))
                .with_child_pid(Some(101)),
        ),
        (
            "terminal-wsl".into(),
            crate::pty::PtyHandle::from_test_writer(Box::new(std::io::sink()))
                .with_child_pid(Some(202))
                .with_wsl_backed(true),
        ),
    ]);

    let domains = provider_terminal_domains_scoped(&state, None).unwrap();

    assert_eq!(domains.native_roots, vec![("terminal-native".into(), 101)]);
    assert_eq!(
        domains.wsl_terminal_ids,
        HashSet::from(["terminal-wsl".into()])
    );
}

#[test]
fn generation_change_degrades_to_unknown() {
    let attribution = require_current_generation(
        TerminalSessionAttribution {
            generation: 8,
            state: SessionAttributionState::Identified,
            provider: Some("codex"),
            session_id: Some("session-before-restart".into()),
        },
        Some(9),
    );
    assert_eq!(attribution.generation, 8);
    assert_eq!(attribution.state, SessionAttributionState::Unknown);
    assert_eq!(attribution.session_id, None);
}

#[test]
fn provider_lookups_start_concurrently_within_one_close_budget() {
    let gate = Arc::new((std::sync::Mutex::new(false), std::sync::Condvar::new()));
    let (started_tx, started_rx) = std::sync::mpsc::channel();
    let lookup = |started: std::sync::mpsc::Sender<()>,
                  gate: Arc<(std::sync::Mutex<bool>, std::sync::Condvar)>| {
        move || {
            started.send(()).unwrap();
            let (released, wake) = &*gate;
            let mut released = released.lock().unwrap();
            while !*released {
                released = wake.wait(released).unwrap();
            }
            Ok(ProviderSessionLookup {
                attributions: HashMap::new(),
                failed_terminal_ids: HashSet::new(),
                codex_restore: HashMap::new(),
                fresh_sessions: HashMap::new(),
            })
        }
    };
    let worker_gate = Arc::clone(&gate);
    let worker = std::thread::spawn(move || {
        collect_provider_session_lookups(
            lookup(started_tx.clone(), Arc::clone(&worker_gate)),
            lookup(started_tx.clone(), Arc::clone(&worker_gate)),
            lookup(started_tx, worker_gate),
        )
    });

    let mut started = 0;
    for _ in 0..3 {
        if started_rx
            .recv_timeout(std::time::Duration::from_secs(1))
            .is_ok()
        {
            started += 1;
        } else {
            break;
        }
    }
    let (released, wake) = &*gate;
    *released.lock().unwrap() = true;
    wake.notify_all();

    assert!(worker.join().unwrap().is_ok());
    assert_eq!(
        started, 3,
        "all provider lookups must share the time budget"
    );
}
