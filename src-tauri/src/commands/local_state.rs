use crate::local_state::{CheckpointCommit, LocalSessionSnapshot, LocalStateStore};
use crate::lock_ext::MutexExt;
use crate::session_checkpoint::CheckpointHints;
use crate::state::AppState;
use std::collections::HashMap;
use std::sync::Arc;

pub(crate) fn save_session_checkpoint_with_store(
    snapshot: &LocalSessionSnapshot,
    store: &LocalStateStore,
    hints: &CheckpointHints,
) -> Result<CheckpointCommit, String> {
    let commit = store.commit_session(snapshot).map_err(String::from)?;
    if commit.needs_retry {
        hints.request_retry();
    }
    Ok(commit)
}

// Capture before opening the SQLite transaction. Only titles from the live
// PTY generation can disqualify a saved conversation after a switch.
fn current_codex_titles(state: &AppState) -> Result<HashMap<String, String>, String> {
    let terminals = state.terminals.lock_or_err()?;
    let handles = state.pty_handles.lock_or_err()?;
    Ok(terminals
        .iter()
        .filter_map(|(id, terminal)| {
            let title = &terminal.codex_hook_title;
            let identity = title.identity.as_ref()?;
            if title.generation != handles.get(id)?.terminal_generation() {
                return None;
            }
            Some((id.strip_prefix("terminal-")?.into(), identity.clone()))
        })
        .collect())
}

#[tauri::command(async)]
pub fn save_session_checkpoint(
    snapshot: LocalSessionSnapshot,
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<CheckpointCommit, String> {
    let mut snapshot = snapshot;
    snapshot.live_codex_titles = current_codex_titles(&state)?;
    save_session_checkpoint_with_store(
        &snapshot,
        &LocalStateStore::new(crate::local_state::state_path().map_err(String::from)?),
        &state.session_checkpoint.hints,
    )
}

#[tauri::command(async)]
pub fn load_session_checkpoint() -> Result<Option<LocalSessionSnapshot>, String> {
    LocalStateStore::new(crate::local_state::state_path().map_err(String::from)?)
        .load_session()
        .map_err(String::from)
}
#[tauri::command(async)]
pub fn export_portable_settings() -> Result<serde_json::Value, String> {
    crate::local_state::portable_value(&crate::settings::load_settings_checked()?)
        .map_err(String::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_hooks::title::TitleBinding;
    use crate::pty::PtyHandle;
    use crate::terminal::{TerminalConfig, TerminalSession};

    #[test]
    fn only_a_title_from_the_current_pty_can_veto_preservation() {
        let state = AppState::new();
        let id = "terminal-a";
        let prefix = "01a0ec07-451a-7e61-ac51-bd98f";
        let mut terminal = TerminalSession::new(id.into(), TerminalConfig::default());
        terminal.codex_hook_title = TitleBinding {
            generation: 7,
            identity: Some(prefix.into()),
            revision: 1,
        };
        state.terminals.lock().unwrap().insert(id.into(), terminal);
        assert!(current_codex_titles(&state).unwrap().is_empty());
        for generation in [7, 8] {
            state.pty_handles.lock().unwrap().insert(
                id.into(),
                PtyHandle::from_test_writer_for_generation(Box::new(std::io::sink()), generation),
            );
            let titles = current_codex_titles(&state).unwrap();
            assert_eq!(
                titles.get("a").map(String::as_str),
                (generation == 7).then_some(prefix)
            );
        }
    }
}
