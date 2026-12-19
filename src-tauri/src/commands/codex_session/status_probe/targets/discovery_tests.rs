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
    assert_eq!(result["native"].as_ref().unwrap(), &process(1));
    assert_eq!(result["ok"].as_ref().unwrap().started_at, 20);
    let failure = |id: &str| result[id].as_ref().unwrap_err();
    assert!(failure("ambiguous").reason.contains("Ambiguous"));
    assert!(!failure("ambiguous").confirmed_codex);
    assert!(failure("invalid-home").reason.contains("home"));
    assert!(failure("invalid-home").confirmed_codex);
    assert_eq!(failure("gone").reason, "exited");
    assert!(failure("gone").confirmed_codex);
    for failed in ["failed", "missing"] {
        assert!(failure(failed).reason.contains("Could not verify"));
        assert!(!failure(failed).confirmed_codex);
    }
}

#[test]
fn discovery_excludes_only_failed_or_changed_panes_before_any_input() {
    let state = AppState::new();
    let unclassified = || {
        Err(DiscoveryFailure {
            reason: "scan failed".into(),
            confirmed_codex: false,
        })
    };
    let mut candidates = HashMap::from([
        (
            "native-failure".into(),
            Err(DiscoveryFailure {
                reason: "unreadable".into(),
                confirmed_codex: true,
            }),
        ),
        ("unclassified".into(), unclassified()),
        ("later-codex".into(), unclassified()),
    ]);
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
                ("recheck-failed".into(), unclassified()),
                ("keymap".into(), unclassified()),
                ("generation".into(), Ok(process(6))),
                ("ok".into(), Ok(process(7))),
                ("arrived".into(), Ok(process(8))),
                ("later-codex".into(), Ok(process(9))),
                ("late-failure".into(), unclassified()),
            ]))
        },
    )
    .unwrap();
    assert_eq!(targets.len(), 1);
    assert_eq!(targets["ok"].next_step, Some(CodexStatusStep::Clear));
    assert_eq!(failures.len(), 11);
    assert_eq!(failures["native-failure"].reason, "unreadable");
    assert_eq!(failures["keymap"].reason, "unsupported keymap");
    assert!(failures["cwd"].reason.contains("directory"));
    assert!(failures["missing"].reason.contains("disappeared"));
    assert_eq!(failures["recheck-failed"].reason, "scan failed");
    for changed in ["generation", "replaced", "arrived"] {
        assert!(failures[changed].reason.contains("changed"));
    }
    for (id, failure) in &failures {
        assert_eq!(
            failure.confirmed_codex,
            !matches!(id.as_str(), "unclassified" | "late-failure"),
            "{id}"
        );
    }
}
