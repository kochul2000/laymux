use super::*;

#[test]
fn display_lists_a_guest_home_once_but_rechecks_headers_and_next_poll() {
    let a = tempfile::tempdir().unwrap();
    let b = tempfile::tempdir().unwrap();
    let first = write_rollout(a.path(), SESSION_A, "");
    let other = write_rollout(b.path(), SESSION_A, "");
    let mut batch = DisplayStores::default();
    let store = batch.guest(a.path().into());
    assert_eq!(
        store
            .session_for_live_title(&SESSION_A[..10])
            .unwrap()
            .as_deref(),
        Some(SESSION_A)
    );
    std::fs::write(&first, "bad header\n").unwrap();
    assert!(!matches!(
        store.validate_session_checked(SESSION_A, None),
        Ok(Some(true))
    ));
    let new = write_rollout(a.path(), SESSION_B, "");
    assert_eq!(
        batch
            .guest(a.path().into())
            .rollout_path_checked(SESSION_B)
            .unwrap(),
        None
    );
    assert_eq!(
        batch
            .guest(b.path().into())
            .rollout_path_checked(SESSION_A)
            .unwrap(),
        Some(other)
    );
    // A save/exit check and the next display request must see the new file.
    assert_eq!(
        CodexSessionStore::for_guest(a.path().into())
            .rollout_path_checked(SESSION_B)
            .unwrap(),
        Some(new.clone())
    );
    let mut next = DisplayStores::default();
    assert_eq!(
        next.guest(a.path().into())
            .rollout_path_checked(SESSION_B)
            .unwrap(),
        Some(new)
    );
}

#[test]
fn display_rejects_duplicate_paths_and_ambiguous_titles() {
    let temp = tempfile::tempdir().unwrap();
    let first = write_rollout(temp.path(), SESSION_A, "");
    write_rollout(temp.path(), SESSION_B, "");
    std::fs::copy(
        &first,
        first.with_file_name(format!("rollout-duplicate-{SESSION_A}.jsonl")),
    )
    .unwrap();
    let mut batch = DisplayStores::default();
    let store = batch.guest(temp.path().into());
    assert_eq!(store.rollout_path_checked(SESSION_A).unwrap(), None);
    assert!(matches!(
        store.session_for_live_title(&SESSION_A[..4]),
        Err(ProbeFailure::Conflict(_))
    ));
    assert!(matches!(
        store.session_for_live_title(SESSION_A),
        Err(ProbeFailure::Conflict(_))
    ));
    assert_eq!(
        store.validate_session_checked(SESSION_B, None).unwrap(),
        Some(true)
    );
}
