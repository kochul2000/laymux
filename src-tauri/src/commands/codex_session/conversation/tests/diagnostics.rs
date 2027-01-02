use super::super::super::{restore_evidence, CodexRestoreEvidence};
use super::*;

fn evidence_after_lookup(
    f: &Fixture,
    guest: bool,
    probe: Result<SelectionProbe, ProbeFailure>,
) -> CodexRestoreEvidence {
    let store = if guest {
        CodexSessionStore::for_guest(f.home.path().into())
    } else {
        f.store()
    };
    let lookup = ConversationLookup::new(&f.state, true, GuestObservation::starting_now()).unwrap();
    let resolution = lookup.resolve_probe("pane", &store, None, probe, false);
    assert!(resolution.is_err());
    restore_evidence(guest, &resolution)
}

#[test]
fn resolved_process_title_conflict_blocks_old_restore_on_both_platforms() {
    let f = Fixture::new();
    f.rollout(ID, "cli".into());
    f.rollout(OTHER, "cli".into());
    for guest in [false, true] {
        let probe = Ok(SelectionProbe::Selected(selected(OTHER, false).unwrap()));
        assert_eq!(
            evidence_after_lookup(&f, guest, probe),
            CodexRestoreEvidence::Blocked
        );
    }
}

#[test]
fn resolved_title_collision_blocks_old_restore_on_both_platforms() {
    let f = Fixture::new();
    f.rollout(ID, "cli".into());
    f.rollout("01a0ec06-451a-7e61-ac51-bd98fab4ed83", "cli".into());
    for guest in [false, true] {
        assert_eq!(
            evidence_after_lookup(&f, guest, missing_rows()),
            CodexRestoreEvidence::Blocked
        );
    }
}

#[test]
fn unresolved_rollout_or_io_failure_is_not_a_conflicting_conversation() {
    let f = Fixture::new();
    for guest in [false, true] {
        assert_ne!(
            evidence_after_lookup(&f, guest, missing_rows()),
            CodexRestoreEvidence::Blocked
        );
    }
    std::fs::write(f.home.path().join("sessions"), "unreadable directory").unwrap();
    for guest in [false, true] {
        assert_ne!(
            evidence_after_lookup(&f, guest, missing_rows()),
            CodexRestoreEvidence::Blocked
        );
    }
}

fn missing_rows() -> Result<SelectionProbe, ProbeFailure> {
    Err(ProbeFailure::Unavailable(
        "WSL Codex process has no usable diagnostic log".into(),
    ))
}

#[test]
fn native_hook_and_resume_validate_the_indexed_rollout_and_title_uniqueness() {
    for f in [Fixture::new(), resume_fixture()] {
        let store = f.store();
        let lookup =
            ConversationLookup::new(&f.state, true, GuestObservation::starting_now()).unwrap();
        let resolve = || lookup.resolve_probe("pane", &store, None, missing_rows(), false);
        let indexed = f.home.path().join("rollout-without-id.jsonl");
        std::fs::rename(f.rollout(ID, "cli".into()), &indexed).unwrap();
        let db = rusqlite::Connection::open(f.home.path().join("state_5.sqlite")).unwrap();
        db.execute_batch("CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL);")
            .unwrap();
        db.execute(
            "INSERT INTO threads VALUES (?1, ?2)",
            (ID, indexed.to_str().unwrap()),
        )
        .unwrap();
        assert_eq!(resolve().unwrap().unwrap().id, ID);
        let other = "01a0ec06-451a-7e61-ac51-bd98fab4ed83";
        let collision = f.rollout(other, "cli".into());
        assert!(resolve().is_err());
        std::fs::remove_file(collision).unwrap();
        db.execute(
            "INSERT INTO threads VALUES (?1, ?2)",
            (other, "other.jsonl"),
        )
        .unwrap();
        assert!(resolve().is_err());
    }
}

#[test]
fn native_hook_rejects_a_conflicting_index_even_if_one_filename_matches() {
    let f = Fixture::new();
    f.rollout(ID, "cli".into());
    let indexed = f.rollout(OTHER, "cli".into());
    let db = rusqlite::Connection::open(f.home.path().join("state_5.sqlite")).unwrap();
    db.execute_batch("CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL);")
        .unwrap();
    db.execute(
        "INSERT INTO threads VALUES (?1, ?2)",
        (ID, indexed.to_str().unwrap()),
    )
    .unwrap();
    let lookup = ConversationLookup::new(&f.state, true, GuestObservation::starting_now()).unwrap();
    assert!(lookup
        .resolve_probe("pane", &f.store(), None, missing_rows(), false)
        .is_err());
}

#[test]
fn broken_native_logs_do_not_hide_a_valid_hook_or_mask_a_storage_error() {
    let f = Fixture::new();
    let store = f.store();
    std::fs::write(f.home.path().join("logs_2.sqlite"), "not sqlite").unwrap();
    let lookup = ConversationLookup::new(&f.state, true, GuestObservation::starting_now()).unwrap();
    let resolve = || {
        let probe = store.probe_selection_for_pid_checked(42, None, false);
        assert!(matches!(probe, Err(ProbeFailure::Unavailable(_))));
        lookup.resolve_probe("pane", &store, None, probe, false)
    };
    assert!(resolve().is_err());
    f.rollout(ID, "cli".into());
    assert_eq!(resolve().unwrap().unwrap().id, ID);
}

#[test]
fn missing_pid_log_allows_verified_shared_server_hook_or_resume() {
    for f in [Fixture::new(), resume_fixture()] {
        let path = f.rollout(ID, "vscode".into());
        // 0.180 stores history separately and still emits a top-level session_meta.
        std::fs::write(
            path,
            serde_json::json!({
                "type":"session_meta",
                "payload":{"id": ID, "session_id": ID, "history_mode":"paginated",
                           "source":"vscode", "cwd":"/project"}
            })
            .to_string(),
        )
        .unwrap();
        let store = CodexSessionStore::for_guest(f.home.path().into());
        let lookup =
            ConversationLookup::new(&f.state, true, GuestObservation::starting_now()).unwrap();
        for task in [false, true] {
            let session = lookup
                .resolve_probe("pane", &store, None, missing_rows(), task)
                .unwrap()
                .expect("verified current conversation");
            assert_eq!(session.id, ID);
            assert!(!session.fresh);
            if task {
                assert_eq!(session.selection_key.as_deref(), Some("title:7:1"));
            }
        }
    }
}

#[test]
fn missing_pid_log_without_independent_proof_is_still_unknown() {
    for change in [
        "heuristic",
        "no-hook",
        "no-title",
        "changed",
        "wrong-home",
        "collision",
        "auxiliary",
    ] {
        let f = Fixture::new();
        f.rollout(
            ID,
            if change == "auxiliary" {
                serde_json::json!({"subagent":{}})
            } else {
                "cli".into()
            },
        );
        if change == "no-hook" {
            *f.state.agent_hook_observations.lock().unwrap() = Default::default();
        }
        if change == "no-title" {
            f.state
                .terminals
                .lock()
                .unwrap()
                .get_mut("pane")
                .unwrap()
                .codex_hook_title
                .clear();
        }
        if change == "collision" {
            f.rollout("01a0ec06-451a-7e61-ac51-bd98fab4ed83", "cli".into());
        }
        let store = if change == "wrong-home" {
            CodexSessionStore::for_guest(f.home.path().join("other"))
        } else {
            f.store()
        };
        let lookup = ConversationLookup::new(
            &f.state,
            change != "heuristic",
            GuestObservation::starting_now(),
        )
        .unwrap();
        if change == "changed" {
            f.state
                .terminals
                .lock()
                .unwrap()
                .get_mut("pane")
                .unwrap()
                .codex_hook_title
                .revision += 2;
        }
        for task in [false, true] {
            assert!(
                lookup
                    .resolve_probe("pane", &store, None, missing_rows(), task)
                    .is_err(),
                "{change}"
            );
        }
    }
}

#[test]
fn blocked_or_conflicting_process_selection_vetoes_even_a_valid_hook() {
    let f = Fixture::new();
    f.rollout(ID, "cli".into());
    let lookup = ConversationLookup::new(&f.state, true, GuestObservation::starting_now()).unwrap();
    for task in [false, true] {
        let conflict = SelectionProbe::Selected(selected(OTHER, false).unwrap());
        assert!(lookup
            .resolve_probe("pane", &f.store(), None, Ok(conflict), task)
            .is_err());
        let invalid = ProbeFailure::Conflict("WSL Codex diagnostic process identity mismatch");
        assert!(lookup
            .resolve_probe("pane", &f.store(), None, Err(invalid), task)
            .is_err());
        assert!(matches!(
            lookup.resolve_probe("pane", &f.store(), None, Ok(SelectionProbe::Blocked), task),
            Err(ProbeFailure::Conflict(_))
        ));
    }
}
