use super::inspection::add_wsl_processes;
use super::*;
use crate::commands::wsl_agent_session::{WslAgentProcess, WslAgentProcessLookup};
use crate::pty::PtyHandle;
use crate::terminal::TerminalSession;

fn process(pid: u32) -> CodexStatusProcess {
    CodexStatusProcess {
        pid,
        started_at: 10,
        distro: None,
        codex_home: "test-home".into(),
        sqlite_home: "test-home".into(),
    }
}

#[test]
fn wsl_failures_leave_verified_native_and_guest_processes_available() {
    let guest = |pid, home: &str| {
        Some(WslAgentProcess {
            pid,
            distro: "Ubuntu".into(),
            home: "/home/me".into(),
            codex_home: Some(home.into()),
            grok_home: None,
            rollout_paths: Vec::new(),
        })
    };
    let lookup = WslAgentProcessLookup {
        attributions: HashMap::from([
            ("ambiguous".into(), None),
            ("failed".into(), None),
            ("invalid-home".into(), guest(2, "relative")),
            ("gone".into(), guest(3, "/home/me/.codex")),
            ("ok".into(), guest(4, "/home/me/.codex")),
        ]),
        failed_terminal_ids: ["failed".into(), "missing".into()].into(),
    };
    let mut result = HashMap::from([("native".to_owned(), Ok(process(1)))]);
    add_wsl_processes(&mut result, lookup, |pid, distro| {
        assert_eq!(distro, Some("Ubuntu"));
        match pid {
            3 => Err("exited".into()),
            4 => Ok(20),
            _ => panic!("a rejected process must not be inspected"),
        }
    });
    assert_eq!(result["native"], Ok(process(1)));
    assert_eq!(result["ok"].as_ref().unwrap().started_at, 20);
    assert!(result["ambiguous"]
        .as_ref()
        .unwrap_err()
        .contains("Ambiguous"));
    assert!(result["invalid-home"]
        .as_ref()
        .unwrap_err()
        .contains("home"));
    assert_eq!(result["gone"].as_ref().unwrap_err(), "exited");
    for failed in ["failed", "missing"] {
        assert!(result[failed]
            .as_ref()
            .unwrap_err()
            .contains("Could not verify"));
    }
}

#[test]
fn discovery_excludes_only_failed_or_changed_panes_before_any_input() {
    let state = AppState::new();
    let mut candidates = HashMap::from([("native-failure".into(), Err("unreadable".into()))]);
    for (id, pid) in [
        ("keymap", 1),
        ("cwd", 2),
        ("missing", 3),
        ("replaced", 4),
        ("recheck-failed", 5),
        ("generation", 6),
        ("ok", 7),
    ] {
        candidates.insert(id.to_owned(), Ok(process(pid)));
        if id == "missing" {
            continue;
        }
        let mut session = TerminalSession::new(id.into(), Default::default());
        session.cwd = (id != "cwd").then(|| "work".into());
        state.terminals.lock().unwrap().insert(id.into(), session);
        state.pty_handles.lock().unwrap().insert(
            id.into(),
            PtyHandle::from_test_writer_for_generation(Box::new(std::io::sink()), 7),
        );
    }
    let (targets, failures) = collect_with(
        &state,
        candidates,
        None,
        |process, _| match process.pid {
            1 => Err("unsupported keymap".into()),
            4..=7 => Ok(()),
            _ => panic!("a failed pane must not reach the keymap check"),
        },
        || {
            state.pty_handles.lock().unwrap().insert(
                "generation".into(),
                PtyHandle::from_test_writer_for_generation(Box::new(std::io::sink()), 8),
            );
            let mut reused_pid = process(4);
            reused_pid.started_at += 1;
            Ok(HashMap::from([
                ("replaced".into(), Ok(reused_pid)),
                ("recheck-failed".into(), Err("unreadable again".into())),
                ("generation".into(), Ok(process(6))),
                ("ok".into(), Ok(process(7))),
                ("arrived".into(), Ok(process(8))),
            ]))
        },
    )
    .unwrap();
    assert_eq!(targets.len(), 1);
    assert_eq!(targets["ok"].next_step, Some(CodexStatusStep::Clear));
    assert_eq!(failures.len(), 8);
    assert_eq!(failures["native-failure"], "unreadable");
    assert_eq!(failures["keymap"], "unsupported keymap");
    assert!(failures["cwd"].contains("directory"));
    assert!(failures["missing"].contains("disappeared"));
    assert_eq!(failures["recheck-failed"], "unreadable again");
    for changed in ["generation", "replaced", "arrived"] {
        assert!(failures[changed].contains("changed"));
    }
}
