use super::pane_creation_tests::admit;
use super::*;
use crate::remote_server::HumanControlOrigin;
use std::future::pending;

impl SessionCheckpointRuntime {
    /// 회수를 시작하고 대상의 입력이 끝나기를 기다린다. 실제 회수의 앞 두 단계다.
    pub(super) async fn begin_eviction_and_drain<'a>(
        &'a self,
        state: &AppState,
        targets: &[String],
    ) -> Result<eviction::EvictionGuard<'a>, String> {
        let guard = self.begin_eviction(targets, "eviction")?;
        guard.drain(state, targets).await?;
        Ok(guard)
    }

    /// 다른 모듈의 테스트가 회수 중인 상태를 만든다. 돌려준 값을 버리면 회수가 끝난다.
    pub(crate) fn evict_for_test<'a>(&'a self, targets: &[String]) -> impl Drop + 'a {
        self.begin_eviction(targets, "eviction").unwrap()
    }
}

#[tokio::test]
async fn hidden_eviction_does_not_reject_remote_navigation() {
    let state = AppState::new();
    let eviction = state
        .session_checkpoint
        .begin_eviction_and_drain(&state, &["old-hidden-terminal".into()])
        .await
        .unwrap();
    for (index, (target, method)) in [
        ("terminals", "setFocus"),
        ("workspaces", "switchActive"),
        ("grid", "focusPane"),
        ("navigation", "spatialStep"),
        ("navigation", "directionStep"),
        ("navigation", "notificationStep"),
        ("notifications", "markRead"),
        ("notifications", "markTerminalRead"),
    ]
    .into_iter()
    .enumerate()
    {
        let request_id = format!("remote-navigation-{index}");
        assert!(
            admit(&state, &request_id, "action", target, method, pending(),)
                .await
                .unwrap(),
            "{target}.{method}"
        );
        assert!(state
            .session_checkpoint
            .finish_detached_mutation(&request_id)
            .unwrap());
    }
    for (target, method) in [
        ("terminals", "write"),
        ("workspaces", "create"),
        ("workspaces", "close"),
        ("panes", "activateLayer"),
        ("ui", "setPaneHidden"),
        ("navigation", "unknownFutureMutation"),
    ] {
        assert!(
            admit(
                &state,
                "structural-action",
                "action",
                target,
                method,
                pending(),
            )
            .await
            .is_err(),
            "{target}.{method}"
        );
    }
    drop(eviction);
}

#[tokio::test]
async fn remote_navigation_remains_tracked_for_update_but_does_not_delay_eviction() {
    let state = std::sync::Arc::new(AppState::new());
    admit(
        &state,
        "pending-focus",
        "action",
        "terminals",
        "setFocus",
        pending(),
    )
    .await
    .unwrap();
    assert!(state
        .session_checkpoint
        .begin_detached_mutation("pending-focus")
        .is_err());
    assert!(state
        .session_checkpoint
        .begin_detached_navigation("pending-focus")
        .is_err());
    // A delivered focus may still be waiting for readiness after HTTP timeout.
    let eviction = tokio::time::timeout(
        Duration::from_millis(200),
        state
            .session_checkpoint
            .begin_eviction_and_drain(&state, &["hidden".into()]),
    )
    .await
    .expect("navigation must not hold background retirement")
    .unwrap();
    drop(eviction);
    let task_state = state.clone();
    let drain = tokio::spawn(async move {
        task_state
            .session_checkpoint
            .begin_finalization_and_drain(&task_state)
            .await
    });
    tokio::time::timeout(Duration::from_secs(1), async {
        while !state.session_checkpoint.is_finalizing() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    assert!(!drain.is_finished());
    assert!(admit(
        &state,
        "late-focus",
        "action",
        "terminals",
        "setFocus",
        pending(),
    )
    .await
    .is_err());
    assert!(state
        .session_checkpoint
        .finish_detached_mutation("pending-focus")
        .unwrap());
    assert!(!state
        .session_checkpoint
        .finish_detached_mutation("pending-focus")
        .unwrap());
    drain.await.unwrap().unwrap();
    state.session_checkpoint.cancel_finalization();
}

#[tokio::test]
async fn restart_checkpoint_fence_blocks_target_input_through_teardown() {
    let state = AppState::new();
    for id in ["restarting", "unrelated"] {
        state.pty_handles.lock_or_err().unwrap().insert(
            id.into(),
            crate::pty::PtyHandle::from_test_writer(Box::new(Vec::<u8>::new())),
        );
        state
            .terminal_protocol_states
            .lock_or_err()
            .unwrap()
            .insert(id.into(), crate::terminal_output::new_protocol_gate());
    }
    // This is the same admission guard held by the shared native close
    // transaction while it waits for the checkpoint and the close worker.
    let fence = state
        .session_checkpoint
        .begin_eviction_and_drain(&state, &["restarting".into()])
        .await
        .unwrap();
    for phase in ["checkpoint pending", "teardown pending"] {
        for origin in [
            HumanControlOrigin::Local,
            HumanControlOrigin::Remote {
                lease_id: "remote-test".into(),
            },
        ] {
            let raw = crate::commands::write_to_terminal_inner(
                &state,
                "restarting",
                b"change conversation",
                origin.clone(),
            )
            .unwrap_err();
            assert!(raw.contains("eviction"), "{phase}: {raw}");
            let structured = crate::commands::write_terminal_input_inner(
                &state,
                "restarting",
                "change conversation",
                true,
                origin,
            )
            .unwrap_err();
            assert!(structured.contains("eviction"), "{phase}: {structured}");
        }
        crate::commands::write_to_terminal_inner(
            &state,
            "unrelated",
            b"continue work",
            HumanControlOrigin::Local,
        )
        .unwrap();
    }
    drop(fence);
    crate::commands::write_to_terminal_inner(
        &state,
        "restarting",
        b"retry after failure",
        HumanControlOrigin::Local,
    )
    .unwrap();
}

#[tokio::test]
async fn hidden_eviction_preserves_unrelated_raw_input_and_whole_paste() {
    let state = AppState::new();
    state.pty_handles.lock_or_err().unwrap().insert(
        "visible".into(),
        crate::pty::PtyHandle::from_test_writer(Box::new(Vec::<u8>::new())),
    );
    state
        .terminal_protocol_states
        .lock_or_err()
        .unwrap()
        .insert(
            "visible".into(),
            crate::terminal_output::new_protocol_gate(),
        );
    for _ in 0..3 {
        let eviction = state
            .session_checkpoint
            .begin_eviction_and_drain(&state, &["hidden".into()])
            .await
            .unwrap();
        crate::commands::write_to_terminal_inner(
            &state,
            "visible",
            b"a",
            HumanControlOrigin::Local,
        )
        .unwrap();
        crate::commands::write_terminal_input_inner(
            &state,
            "visible",
            "whole pasted sentence",
            false,
            HumanControlOrigin::Local,
        )
        .unwrap();
        assert!(state
            .session_checkpoint
            .begin_terminal_mutation("hidden")
            .is_err());
        assert!(state.session_checkpoint.begin_mutation().is_err());
        drop(eviction);
        assert!(state
            .session_checkpoint
            .begin_terminal_mutation("hidden")
            .is_ok());
    }
}

#[tokio::test]
async fn eviction_drains_target_input_but_not_unrelated_input() {
    let state = AppState::new();
    let visible = state
        .session_checkpoint
        .begin_terminal_mutation("visible")
        .unwrap();
    let hidden = state
        .session_checkpoint
        .begin_terminal_mutation("hidden")
        .unwrap();
    let targets = ["hidden".into()];
    let eviction = state
        .session_checkpoint
        .begin_eviction_and_drain(&state, &targets);
    tokio::pin!(eviction);
    assert!(
        tokio::time::timeout(Duration::from_millis(25), &mut eviction)
            .await
            .is_err()
    );
    assert!(state
        .session_checkpoint
        .begin_terminal_mutation("hidden")
        .is_err());
    drop(hidden);
    let guard = tokio::time::timeout(Duration::from_secs(1), eviction)
        .await
        .unwrap()
        .unwrap();
    drop(guard);
    drop(visible);
}

#[tokio::test]
async fn update_waits_for_eviction_and_then_keeps_its_global_input_fence() {
    let state = AppState::new();
    let eviction = state
        .session_checkpoint
        .begin_eviction_and_drain(&state, &["hidden".into()])
        .await
        .unwrap();
    let update = state
        .session_checkpoint
        .begin_finalization_and_drain(&state);
    tokio::pin!(update);
    assert!(tokio::time::timeout(Duration::from_millis(25), &mut update)
        .await
        .is_err());
    assert!(state
        .session_checkpoint
        .begin_terminal_mutation("visible")
        .is_err());
    drop(eviction);
    tokio::time::timeout(Duration::from_secs(1), update)
        .await
        .unwrap()
        .unwrap();
    assert!(state
        .session_checkpoint
        .begin_terminal_mutation("visible")
        .is_err());
    state.session_checkpoint.cancel_finalization();
    assert!(state
        .session_checkpoint
        .begin_terminal_mutation("visible")
        .is_ok());
}

#[tokio::test]
async fn dropping_an_eviction_during_drain_releases_its_targets() {
    let state = AppState::new();
    let pending = state
        .session_checkpoint
        .begin_terminal_mutation("hidden")
        .unwrap();
    assert!(tokio::time::timeout(
        Duration::from_millis(25),
        state
            .session_checkpoint
            .begin_eviction_and_drain(&state, &["hidden".into()])
    )
    .await
    .is_err());
    drop(pending);
    assert!(state
        .session_checkpoint
        .begin_terminal_mutation("hidden")
        .is_ok());
    assert!(state.session_checkpoint.begin_mutation().is_ok());
}

#[test]
fn an_eviction_in_progress_says_why_it_runs_and_where_it_is() {
    let state = AppState::new();
    assert_eq!(state.session_checkpoint.eviction_in_progress(), None);

    let targets = ["hidden-1".to_string(), "hidden-2".to_string()];
    let eviction = state
        .session_checkpoint
        .begin_eviction(&targets, "restart")
        .unwrap();
    let running = state.session_checkpoint.eviction_in_progress().unwrap();
    assert_eq!(running.reason, "restart");
    assert_eq!(running.phase, eviction::EvictionPhase::Drain);
    assert_eq!(running.targets, 2);
    assert_eq!(running.failures, 0);

    eviction.enter(eviction::EvictionPhase::Checkpoint);
    let running = state.session_checkpoint.eviction_in_progress().unwrap();
    assert_eq!(running.phase, eviction::EvictionPhase::Checkpoint);
    assert_eq!(running.phase.name(), "checkpoint");

    drop(eviction);
    assert_eq!(state.session_checkpoint.eviction_in_progress(), None);
}

#[test]
fn an_eviction_counts_every_admission_it_turned_away() {
    let state = AppState::new();
    let eviction = state
        .session_checkpoint
        .begin_eviction(&["hidden".to_string()], "eviction")
        .unwrap();
    assert_eq!(eviction.refused(), 0);

    // 대상이 아닌 터미널의 입력은 거절되지 않는다.
    drop(
        state
            .session_checkpoint
            .begin_terminal_mutation("visible")
            .unwrap(),
    );
    assert_eq!(eviction.refused(), 0);

    // 구조를 바꾸는 동작과 대상 터미널의 입력은 거절된다.
    assert!(state
        .session_checkpoint
        .begin_detached_mutation("close-pane")
        .is_err());
    assert!(state.session_checkpoint.begin_mutation().is_err());
    assert!(state
        .session_checkpoint
        .begin_terminal_mutation("hidden")
        .is_err());
    assert_eq!(eviction.refused(), 3);

    // 탐색은 회수 중에도 승인된다.
    state
        .session_checkpoint
        .begin_detached_navigation("focus")
        .unwrap();
    assert_eq!(eviction.refused(), 3);
}

#[test]
fn a_second_eviction_is_turned_away_without_disturbing_the_first() {
    let state = AppState::new();
    let first = state
        .session_checkpoint
        .begin_eviction(&["hidden".to_string()], "eviction")
        .unwrap();
    first.enter(eviction::EvictionPhase::Close);

    let error = state
        .session_checkpoint
        .begin_eviction(&["other".to_string()], "restart")
        .err()
        .unwrap();
    assert_eq!(
        error,
        "session finalization or hidden eviction is already in progress"
    );

    let running = state.session_checkpoint.eviction_in_progress().unwrap();
    assert_eq!(running.reason, "eviction");
    assert_eq!(running.phase, eviction::EvictionPhase::Close);
    assert_eq!(running.targets, 1);
}

#[tokio::test]
async fn a_terminal_start_that_waits_for_its_eviction_is_counted_once() {
    let state = AppState::new();
    let eviction = state
        .session_checkpoint
        .begin_eviction(&["hidden".to_string()], "eviction")
        .unwrap();

    // PTY 시작은 회수가 끝날 때까지 되묻는다. 되물은 횟수가 아니라 요청 하나로 센다.
    let waiting = tokio::time::timeout(
        std::time::Duration::from_millis(200),
        state.session_checkpoint.begin_terminal_creation("hidden"),
    )
    .await;
    assert!(waiting.is_err(), "the start should still be waiting");
    assert_eq!(eviction.refused(), 1);
}

#[tokio::test]
async fn a_close_that_waits_for_the_eviction_is_counted_once() {
    let state = AppState::new();
    let eviction = state
        .session_checkpoint
        .begin_eviction(&["hidden".to_string()], "eviction")
        .unwrap();

    // 언마운트된 터미널의 닫기는 회수가 끝날 때까지 되묻는다. 요청 하나로 센다.
    let waiting = tokio::time::timeout(
        std::time::Duration::from_millis(200),
        state.session_checkpoint.begin_mutation_after_finalization(),
    )
    .await;
    assert!(waiting.is_err(), "the close should still be waiting");
    assert_eq!(eviction.refused(), 1);
}

#[test]
fn a_poisoned_eviction_lock_is_not_recovered_for_the_record() {
    let state = AppState::new();
    let eviction = state
        .session_checkpoint
        .begin_eviction(&["hidden".to_string()], "eviction")
        .unwrap();
    assert!(state.session_checkpoint.ensure_mutations_allowed().is_err());
    assert_eq!(eviction.refused(), 1);
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _admission = state.session_checkpoint.eviction.lock().unwrap();
        panic!("intentional poison");
    }));

    // 단계와 거절 수는 진단 기록만 읽는다. 그 때문에 오염된 락을 되살리지 않는다 (ADR-0087).
    let captured = crate::app_log::Captured::start();
    eviction.enter(eviction::EvictionPhase::Close);
    assert_eq!(eviction.refused(), 0);
    assert!(captured.entries().is_empty());
}
