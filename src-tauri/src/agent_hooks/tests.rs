use super::*;
use crate::terminal::{TerminalConfig, TerminalSession};

#[test]
fn installation_discovery_is_once_per_top_level_target_including_shared_server_metadata() {
    let (state, mut event) = fixture();
    event.token = "historical-server-token".into();
    assert!(accept(&state, event.clone()).unwrap());
    assert!(!accept(&state, event.clone()).unwrap());
    event.config_dir = Some("/second".into());
    event.agent_id = Some("child".into());
    assert!(!accept(&state, event.clone()).unwrap());
    event.agent_id = None;
    assert!(accept(&state, event).unwrap());
}

#[test]
fn accepted_top_level_codex_metadata_requests_an_ordinary_checkpoint() {
    let (state, event) = fixture();
    let before = state.session_checkpoint.hints.revision();
    accept(&state, event.clone()).unwrap();
    assert!(state.session_checkpoint.hints.revision() > before);
    let after = state.session_checkpoint.hints.revision();
    let mut child = event.clone();
    child.agent_id = Some("child".into());
    accept(&state, child).unwrap();
    assert_eq!(state.session_checkpoint.hints.revision(), after);
    let mut invalid = event;
    invalid.emitted_at_ms = 0;
    assert!(accept(&state, invalid).is_err());
    assert_eq!(state.session_checkpoint.hints.revision(), after);
}

#[test]
fn claude_session_changes_prompt_a_checkpoint_without_checkpointing_each_tool() {
    let (state, mut event) = fixture();
    event.provider = "claude".into();
    let revision = || state.session_checkpoint.hints.revision();
    let before = revision();
    accept(&state, event.clone()).unwrap();
    let started = revision();
    assert!(started > before);

    for name in ["UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"] {
        event.event = name.into();
        event.emitted_at_ms += 1;
        accept(&state, event.clone()).unwrap();
        assert_eq!(revision(), started, "{name}");
    }
    // A new conversation may first be seen through an ordinary hook.
    event.session_id = "session-b".into();
    event.event = "UserPromptSubmit".into();
    event.agent_id = Some("child".into());
    accept(&state, event.clone()).unwrap();
    assert_eq!(revision(), started);
    event.agent_id = None;
    accept(&state, event.clone()).unwrap();
    let switched = revision();
    assert!(switched > started);
    for name in ["SessionEnd", "SessionStart"] {
        let before = revision();
        event.event = name.into();
        event.emitted_at_ms += 1;
        accept(&state, event.clone()).unwrap();
        assert!(revision() > before, "{name}");
    }
}

#[test]
fn ordinary_codex_task_hooks_do_not_request_process_checkpoints_again() {
    let (state, mut event) = fixture();
    accept(&state, event.clone()).unwrap();
    let before = state.session_checkpoint.hints.revision();
    for name in ["UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"] {
        event.event = name.into();
        event.emitted_at_ms += 1;
        accept(&state, event.clone()).unwrap();
        assert_eq!(state.session_checkpoint.hints.revision(), before, "{name}");
    }
    event.event = "SessionEnd".into();
    event.emitted_at_ms += 1;
    accept(&state, event).unwrap();
    assert!(state.session_checkpoint.hints.revision() > before);
}

fn fixture() -> (AppState, HookEvent) {
    let state = AppState::new();
    let session = TerminalSession::new("pane".into(), TerminalConfig::default());
    let mut event = laymux_agent_hook::runtime::parse_event(
        "codex",
        &json!({"session_id":"session-a","hook_event_name":"SessionStart","source":"resume"}),
        "pane".into(),
        session.agent_hook_token.clone(),
    )
    .unwrap();
    event.emitted_at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    event.config_dir = Some("/fixture".into());
    state
        .terminals
        .lock_or_err()
        .unwrap()
        .insert("pane".into(), session);
    (state, event)
}

#[test]
fn accepts_current_generation_and_redacts_token_from_status() {
    let (state, event) = fixture();
    let token = event.token.clone();
    accept(&state, event).unwrap();
    let status = connections(&state).unwrap();
    assert_eq!(status.len(), 1);
    assert_eq!(status[0]["sessionId"], "session-a");
    assert!(!serde_json::to_string(&status).unwrap().contains(&token));
}

#[test]
fn restart_and_late_previous_session_end_cannot_replace_current_session() {
    let (state, old) = fixture();
    accept(&state, old.clone()).unwrap();
    let mut new = old.clone();
    new.session_id = "session-b".into();
    accept(&state, new).unwrap();
    let mut end = old.clone();
    end.event = "SessionEnd".into();
    accept(&state, end).unwrap();
    assert_eq!(
        state.terminals.lock_or_err().unwrap()["pane"]
            .agent_hook
            .as_ref()
            .unwrap()
            .session_id,
        "session-b"
    );
    state.terminals.lock_or_err().unwrap().insert(
        "pane".into(),
        TerminalSession::new("pane".into(), TerminalConfig::default()),
    );
    accept(&state, old).unwrap();
    assert!(state.terminals.lock_or_err().unwrap()["pane"]
        .agent_hook
        .is_none());
}

#[test]
fn subagents_and_expired_observations_do_not_bind_a_pane() {
    let (state, mut event) = fixture();
    event.agent_id = Some("child".into());
    accept(&state, event.clone()).unwrap();
    assert!(connections(&state).unwrap().is_empty());
    event.agent_id = None;
    event.emitted_at_ms = 0;
    assert!(accept(&state, event).is_err());
}
