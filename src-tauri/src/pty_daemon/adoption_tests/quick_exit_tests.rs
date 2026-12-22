//! 퀵 터미널은 실제 셸이 종료된 경우에만 닫혀야 한다.
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};

use super::{interactive_shell, list_sessions, raw_spawn, wait_detached, TestDaemon, TIMEOUT};
use crate::pty::{
    spawn_pty_on_with_startup_colors, PtyBackend, PtyHandle, PtyLifecycleHooks, PtyOutputControl,
};
use crate::pty_daemon::DaemonAdoption;
use crate::terminal::{TerminalConfig, TerminalSession};

fn backend(daemon: &TestDaemon, key: Option<&str>) -> PtyBackend {
    PtyBackend::Daemon {
        endpoint: daemon.endpoint.clone(),
        adopt: key.map(|key| DaemonAdoption {
            endpoint: daemon.endpoint.clone(),
            session_id: key.into(),
            missed_output: Default::default(),
        }),
    }
}

fn observe(
    backend: &PtyBackend,
    require_adoption: bool,
) -> Result<(PtyHandle, Receiver<u32>), String> {
    let session = TerminalSession::new(
        "quick-test".into(),
        TerminalConfig {
            command_line: if cfg!(windows) {
                "cmd.exe /d /q"
            } else {
                "/bin/sh"
            }
            .into(),
            starting_directory: std::env::current_dir()
                .unwrap()
                .to_string_lossy()
                .into_owned(),
            cols: 80,
            rows: 24,
            ..Default::default()
        },
    );
    let (tx, rx) = mpsc::channel();
    let hooks = PtyLifecycleHooks {
        require_adoption,
        on_child_exit: Some(Box::new(move |code| {
            let _ = tx.send(code);
        })),
        ..Default::default()
    };
    let spawned = spawn_pty_on_with_startup_colors(backend, &session, 1, None, hooks, |_| {
        PtyOutputControl::Continue
    })?;
    if require_adoption {
        assert!(
            spawned.resolved_cwd.is_none(),
            "프로필 기본 폴더를 기존 셸의 현재 경로로 보고하면 안 된다"
        );
    } else {
        assert!(spawned.resolved_cwd.is_some());
    }
    Ok((spawned.handle, rx))
}

fn assert_exit(handle: &PtyHandle, rx: Receiver<u32>) {
    // 이전 단절 대체 코드와 같은 1도 실제 셸이 보냈다면 전달해야 한다.
    handle
        .write(if cfg!(windows) {
            b"exit 1\r\n"
        } else {
            b"exit 1\n"
        })
        .unwrap();
    assert_eq!(rx.recv_timeout(TIMEOUT), Ok(1));
    assert_eq!(
        rx.recv_timeout(TIMEOUT),
        Err(RecvTimeoutError::Disconnected)
    );
}

#[test]
fn fresh_daemon_and_local_fallback_forward_real_exit() {
    let daemon = TestDaemon::start();
    let (handle, rx) = observe(&backend(&daemon, None), false).unwrap();
    assert!(handle.is_backend_owned());
    assert_exit(&handle, rx);
    daemon.wait_for_sessions(0);

    let mut unavailable = daemon.endpoint.clone();
    unavailable.endpoint.push_str(".offline");
    let (handle, rx) = observe(
        &PtyBackend::Daemon {
            endpoint: unavailable,
            adopt: None,
        },
        false,
    )
    .unwrap();
    assert!(!handle.is_backend_owned());
    assert_exit(&handle, rx);
}

#[test]
fn adopted_shell_forwards_real_exit() {
    let daemon = TestDaemon::start();
    let key = "quick-test#1";
    drop(raw_spawn(&daemon.endpoint, key, interactive_shell().0));
    wait_detached(&daemon.endpoint, key);
    let first = list_sessions(&daemon.endpoint).unwrap();
    let (handle, rx) = observe(&backend(&daemon, Some(key)), true).unwrap();
    assert_eq!(handle.child_pid(), first[0].child_pid);
    assert_exit(&handle, rx);
    daemon.wait_for_sessions(0);
}

#[test]
fn adoption_rollback_preserves_the_child_until_an_explicit_close() {
    let daemon = TestDaemon::start();
    let key = "quick-test#1";
    drop(raw_spawn(&daemon.endpoint, key, interactive_shell().0));
    wait_detached(&daemon.endpoint, key);
    let target = backend(&daemon, Some(key));
    let (pending, rx) = observe(&target, true).unwrap();
    let pid = pending.child_pid();
    // 등록 실패로 프록시만 폐기하면 같은 셸에 다시 붙을 수 있어야 한다.
    drop(pending);
    wait_detached(&daemon.endpoint, key);
    assert_eq!(
        rx.recv_timeout(TIMEOUT),
        Err(RecvTimeoutError::Disconnected)
    );
    let (attached, _rx) = observe(&target, true).unwrap();
    assert_eq!(attached.child_pid(), pid);
    attached.terminate().unwrap();
    daemon.wait_for_sessions(0);
}

#[test]
fn reconnect_drops_the_disconnected_observer_but_forwards_real_exit() {
    let daemon = TestDaemon::start();
    let (handle, old_rx) = observe(&backend(&daemon, None), false).unwrap();
    let owner = handle.display_context_owner.clone().unwrap();
    handle.detach_for_reconnect().unwrap();
    wait_detached(&daemon.endpoint, &owner.session_id);
    assert_eq!(
        old_rx.recv_timeout(TIMEOUT),
        Err(RecvTimeoutError::Disconnected)
    );
    let (recovered, rx) = observe(
        &PtyBackend::Reconnect {
            owner,
            missed_output: Default::default(),
        },
        true,
    )
    .unwrap();
    assert_eq!(handle.child_pid(), recovered.child_pid());
    assert_exit(&recovered, rx);
    daemon.wait_for_sessions(0);
}

#[test]
fn required_adoption_never_replaces_a_missing_or_claimed_shell() {
    let daemon = TestDaemon::start();
    assert!(observe(&PtyBackend::Local, true).is_err());
    assert!(observe(&backend(&daemon, None), true).is_err());
    assert!(observe(&backend(&daemon, Some("quick-test#missing")), true).is_err());
    daemon.wait_for_sessions(0);

    let (handle, rx) = observe(&backend(&daemon, None), false).unwrap();
    let key = &handle.display_context_owner.as_ref().unwrap().session_id;
    assert!(observe(&backend(&daemon, Some(key)), true).is_err());
    assert_eq!(list_sessions(&daemon.endpoint).unwrap().len(), 1);
    assert_exit(&handle, rx);
    daemon.wait_for_sessions(0);
}
