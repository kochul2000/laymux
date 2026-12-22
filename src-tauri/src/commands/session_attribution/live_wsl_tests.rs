//! Explicit, read-only diagnostic against an already running WSL pane.
//! No PTY is spawned, written, closed, or attached to the user's application.

use super::*;

#[test]
#[ignore = "requires LAYMUX_TEST_WSL_DISTRO, LAYMUX_TEST_TERMINAL_ID and LAYMUX_TEST_SESSION_ID"]
fn live_wsl_claude_attribution_matches_its_session_file() {
    assert_live_wsl_attribution("claude", SessionAttributionState::Identified);
}

#[test]
#[ignore = "requires LAYMUX_TEST_WSL_DISTRO, LAYMUX_TEST_TERMINAL_ID and LAYMUX_TEST_SESSION_ID"]
fn live_wsl_codex_settings_only_session_is_fresh() {
    assert_live_wsl_attribution("codex", SessionAttributionState::Fresh);
}

#[test]
#[ignore = "requires LAYMUX_TEST_WSL_DISTRO, LAYMUX_TEST_TERMINAL_ID and LAYMUX_TEST_SESSION_ID"]
fn live_wsl_codex_attribution_matches_its_session_file() {
    assert_live_wsl_attribution("codex", SessionAttributionState::Identified);
}

fn assert_live_wsl_attribution(provider: &str, expected_state: SessionAttributionState) {
    let distro = std::env::var("LAYMUX_TEST_WSL_DISTRO").unwrap();
    let terminal_id = std::env::var("LAYMUX_TEST_TERMINAL_ID").unwrap();
    let expected = std::env::var("LAYMUX_TEST_SESSION_ID").unwrap();
    let state = AppState::new();
    let mut terminal = crate::terminal::TerminalSession::new(
        terminal_id.clone(),
        crate::terminal::TerminalConfig {
            profile: "WSL".into(),
            command_line: "wsl.exe".into(),
            ..Default::default()
        },
    );
    terminal.initial_execution_host = crate::terminal::InitialExecutionHost::Wsl;
    terminal.diagnostic_wsl_owner = Some(
        crate::wsl_liveness::diagnostic_owners(&distro)
            .remove(&terminal_id)
            .filter(|digest| !digest.is_empty())
            .expect("live diagnostic needs one unambiguous PTY owner"),
    );
    terminal.wsl_distro = Some(distro);
    state
        .terminals
        .lock()
        .unwrap()
        .insert(terminal_id.clone(), terminal);
    state.pty_handles.lock().unwrap().insert(
        terminal_id.clone(),
        crate::pty::PtyHandle::from_test_writer_for_generation(Box::new(std::io::sink()), 7)
            .with_wsl_backed(true),
    );
    // Two independent observations exercise the same stability requirement as
    // the critical checkpoint, without writing the user's settings or PTY.
    for _ in 0..2 {
        let observation = GuestObservation::starting_now();
        let (claude, codex, grok) = collect_provider_session_lookups(
            || {
                super::super::claude_session::get_claude_session_lookup_impl(
                    Some(24),
                    &state,
                    observation,
                )
            },
            || {
                super::super::codex_session::get_codex_session_lookup_impl(
                    Some(24),
                    &state,
                    observation,
                )
                .map_err(|error| error.to_string())
            },
            || {
                super::super::grok_session::get_grok_session_lookup_impl(
                    Some(24),
                    &state,
                    observation,
                )
            },
        )
        .unwrap();
        crate::wsl_liveness::refresh(&state);
        let attribution = classify_attribution(
            7,
            &terminal_id,
            &claude.attributions,
            &codex.attributions,
            &grok.attributions,
            crate::wsl_liveness::liveness(&terminal_id, 7),
            provider_lookup_failed_for_terminal(&terminal_id, &[&claude, &codex, &grok]),
        );
        let attribution = apply_fresh(attribution, codex.fresh_sessions.get(&terminal_id));
        println!("{}", serde_json::to_string(&attribution).unwrap());
        assert_eq!(attribution.state, expected_state);
        assert_eq!(attribution.provider, Some(provider));
        assert_eq!(attribution.session_id.as_deref(), Some(expected.as_str()));
    }
}
