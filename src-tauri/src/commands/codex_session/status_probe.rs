//! Explicit, fenced Codex status queries for close/update checkpoints.
mod finalization;
mod hooks;
use finalization::finish_inner;
pub use finalization::*;
#[cfg(test)]
use finalization::{complete_inner, seal_inner};
pub(crate) use hooks::verified_status_sessions;
#[cfg(test)]
mod output;
pub(super) mod process_context;
mod screen;
mod targets;
#[cfg(test)]
mod tests;
#[cfg(windows)]
mod wsl_config;
#[cfg(windows)]
mod wsl_rollout;
#[cfg(all(test, windows))]
mod wsl_tests;

use crate::lock_ext::MutexExt;
use crate::session_checkpoint::codex_status::{
    CodexStatusCheckpoint, CodexStatusStep, CodexStatusTarget, DiscoveryFailure,
};
use crate::state::AppState;
use crate::terminal_output::{TerminalRenderCheckpoint, TerminalRenderCheckpointTarget};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::State;

const PROBE_TIMEOUT: Duration = Duration::from_secs(25);
const PROBE_COLS: u16 = 96;
const PROBE_ROWS: u16 = 40;
const CLEAR_ROUNDS: usize = 128;
const MAX_CLEAR_BATCHES: u16 = 32;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexStatusCheckpointStart {
    token: String,
    targets: Vec<CodexStatusCheckpointTerminal>,
    discovery_failures: HashMap<String, DiscoveryFailure>,
    reused_checkpoint: bool,
    allow_task_interrupt: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexStatusCheckpointTerminal {
    terminal_id: String,
    cols: u16,
    rows: u16,
}

#[tauri::command]
pub async fn begin_codex_status_checkpoint(
    update_request_id: Option<u64>,
    committed_receipt_token: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<CodexStatusCheckpointStart, String> {
    let state = Arc::clone(&state);
    if state
        .session_checkpoint
        .codex_status
        .lock_or_err()?
        .is_some()
    {
        return Err("A Codex status checkpoint is already active".into());
    }
    let owns_fence = update_request_id.is_none();
    if let Some(id) = update_request_id {
        if !state.session_checkpoint.owns_update_checkpoint(id)? {
            return Err("Codex status query requires the active update checkpoint".into());
        }
    } else {
        state
            .session_checkpoint
            .begin_finalization_and_drain(&state)
            .await?;
    }
    let allow_task_interrupt = owns_fence && state.app_update.close_interrupts_terminals();
    let token = uuid::Uuid::new_v4().to_string();
    {
        let mut slot = state.session_checkpoint.codex_status.lock_or_err()?;
        if slot.is_some() {
            return Err("A Codex status checkpoint is already active".into());
        }
        *slot = Some(CodexStatusCheckpoint {
            token: token.clone(),
            deadline: Instant::now() + PROBE_TIMEOUT,
            sealed: false,
            partial: false,
            discovery_failures: HashMap::new(),
            owns_fence,
            allow_task_interrupt,
            completed: false,
            update_request_id,
            targets: HashMap::new(),
        });
    }
    let worker_state = Arc::clone(&state);
    let worker_token = token.clone();
    // Start the deadline before discovery: inaccessible guest config paths must
    // not leave an unbounded global input fence while begin() is still pending.
    let worker = tauri::async_runtime::spawn_blocking(move || {
        if committed_receipt_token.as_deref().is_some_and(|receipt| {
            crate::session_checkpoint::receipt::reusable(&worker_state, receipt).unwrap_or(false)
        }) {
            let slot = worker_state.session_checkpoint.codex_status.lock_or_err()?;
            slot.as_ref()
                .ok_or("Codex status checkpoint was cancelled")?
                .check(&worker_token)?;
            tracing::info!("reusing committed Codex session checkpoint");
            return Ok::<_, String>((Vec::new(), HashMap::new(), true));
        }
        let (targets, failures) = targets::collect_targets(&worker_state)?;
        let terminals: Vec<_> = targets
            .iter()
            .filter(|(_, target)| target.proof.is_none())
            .map(|(id, target)| CodexStatusCheckpointTerminal {
                terminal_id: id.clone(),
                cols: target.original_cols.max(PROBE_COLS),
                rows: target.original_rows.max(PROBE_ROWS),
            })
            .collect();
        let mut slot = worker_state.session_checkpoint.codex_status.lock_or_err()?;
        let checkpoint = slot
            .as_mut()
            .ok_or("Codex status checkpoint was cancelled")?;
        checkpoint.check(&worker_token)?;
        checkpoint.targets = targets;
        checkpoint.discovery_failures.clone_from(&failures);
        Ok::<_, String>((terminals, failures, false))
    });
    let result = tokio::time::timeout(PROBE_TIMEOUT, worker)
        .await
        .map_err(|_| "Codex status target discovery timed out".to_owned())
        .and_then(|result| result.map_err(|error| error.to_string()))
        .and_then(|result| result);
    let (terminals, discovery_failures, reused_checkpoint) = match result {
        Ok(ids) => ids,
        Err(error) => {
            finish_inner(&state, &token)?;
            return Err(error);
        }
    };
    Ok(CodexStatusCheckpointStart {
        token,
        targets: terminals,
        discovery_failures,
        reused_checkpoint,
        allow_task_interrupt,
    })
}

fn target_for(state: &AppState, token: &str, id: &str) -> Result<CodexStatusTarget, String> {
    let slot = state.session_checkpoint.codex_status.lock_or_err()?;
    let checkpoint = slot
        .as_ref()
        .ok_or("Codex status checkpoint was cancelled")?;
    checkpoint.check_acquisition(token)?;
    if !state.session_checkpoint.is_finalizing()
        || checkpoint.update_request_id.is_some_and(|request| {
            !state
                .session_checkpoint
                .owns_update_checkpoint(request)
                .unwrap_or(false)
        })
    {
        return Err("Codex status checkpoint no longer owns its input fence".into());
    }
    checkpoint
        .targets
        .get(id)
        .cloned()
        .ok_or_else(|| "Terminal is not a Codex status target".into())
}

fn change_target(
    state: &AppState,
    token: &str,
    id: &str,
    change: impl FnOnce(&mut CodexStatusTarget) -> Result<(), String>,
) -> Result<(), String> {
    let mut slot = state.session_checkpoint.codex_status.lock_or_err()?;
    let checkpoint = slot
        .as_mut()
        .ok_or("Codex status checkpoint was cancelled")?;
    checkpoint.check_acquisition(token)?;
    change(
        checkpoint
            .targets
            .get_mut(id)
            .ok_or("Codex status target disappeared")?,
    )
}

fn current_handle(
    state: &AppState,
    id: &str,
    target: &CodexStatusTarget,
) -> Result<crate::pty::PtyHandle, String> {
    let handle = state
        .pty_handles
        .lock_or_err()?
        .get(id)
        .cloned()
        .ok_or("Codex terminal disappeared")?;
    if handle.terminal_generation() != target.generation {
        return Err("Codex terminal generation changed".into());
    }
    targets::require_current_process(state, id, &target.process)?;
    Ok(handle)
}

fn resize_target(
    state: &AppState,
    id: &str,
    target: &CodexStatusTarget,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let handle = state
        .pty_handles
        .lock_or_err()?
        .get(id)
        .cloned()
        .ok_or("Codex terminal disappeared")?;
    if handle.terminal_generation() != target.generation {
        return Err("Codex terminal generation changed".into());
    }
    {
        let mut terminals = state.terminals.lock_or_err()?;
        let terminal = terminals.get_mut(id).ok_or("Codex terminal disappeared")?;
        terminal.config.cols = cols;
        terminal.config.rows = rows;
    }
    crate::terminal_output::update_terminal_output_geometry(
        &state.terminal_protocol_states,
        id,
        cols,
        rows,
    )?;
    handle.resize(cols, rows)
}

#[tauri::command(async)]
pub fn codex_status_checkpoint_input(
    token: String,
    terminal_id: String,
    step: CodexStatusStep,
    state: State<'_, Arc<AppState>>,
) -> Result<Option<TerminalRenderCheckpointTarget>, String> {
    input_inner(&state, &token, &terminal_id, step)
}

fn input_inner(
    state: &AppState,
    token: &str,
    id: &str,
    step: CodexStatusStep,
) -> Result<Option<TerminalRenderCheckpointTarget>, String> {
    let target = target_for(state, token, id)?;
    if target.hook_binding.is_some() {
        return Err("Codex conversation was already verified through hooks".into());
    }
    let _io = target.io.lock_or_err()?;
    target_for(state, token, id)?;
    if step == CodexStatusStep::Interrupt {
        let slot = state.session_checkpoint.codex_status.lock_or_err()?;
        let checkpoint = slot
            .as_ref()
            .ok_or("Codex status checkpoint was cancelled")?;
        checkpoint.check_acquisition(token)?;
        if !checkpoint.allow_task_interrupt
            || !checkpoint.owns_fence
            || !state.app_update.close_interrupts_terminals()
        {
            return Err("Codex task interruption requires an explicit close with terminal interruption enabled".into());
        }
    }
    let handle = current_handle(state, id, &target)?;
    // Consume the step before I/O: duplicate/retried IPC must never send a second Enter.
    change_target(state, token, id, |target| begin_input_step(target, step))?;
    let mut submitted = None;
    let data = match step {
        CodexStatusStep::Interrupt | CodexStatusStep::Dismiss => vec![0x1b],
        CodexStatusStep::Clear => {
            if !target.resized {
                change_target(state, token, id, |target| {
                    target.resized = true;
                    Ok(())
                })?;
                resize_target(
                    state,
                    id,
                    &target,
                    target.original_cols.max(PROBE_COLS),
                    target.original_rows.max(PROBE_ROWS),
                )?;
            }
            // Delete on both sides of the cursor, including multiline drafts.
            // Backspace/Delete at the boundaries are no-ops; history is retained.
            b"\x7f\x1b[3~".repeat(CLEAR_ROUNDS)
        }
        // Keep the command name editable: native Codex can hide the popup for
        // an exact name. The frontend verifies the selected Status builtin.
        CodexStatusStep::TypeStatus => b"\x1b[200~/statu\x1b[201~".to_vec(),
        CodexStatusStep::Submit => {
            let boundary = crate::terminal_output::terminal_render_checkpoint_target(
                &state.terminal_protocol_states,
                id,
            )?;
            change_target(state, token, id, |target| {
                target.output_start = Some(boundary.seq);
                Ok(())
            })?;
            submitted = Some(boundary);
            b"\r".to_vec()
        }
    };
    handle.write_guarded(&data, || target_for(state, token, id).is_ok())?;
    change_target(state, token, id, |target| {
        target.next_step = match step {
            CodexStatusStep::Interrupt | CodexStatusStep::Dismiss => Some(CodexStatusStep::Clear),
            CodexStatusStep::Clear => Some(CodexStatusStep::TypeStatus),
            CodexStatusStep::TypeStatus => Some(CodexStatusStep::Submit),
            CodexStatusStep::Submit => None,
        };
        Ok(())
    })?;
    Ok(submitted)
}

fn begin_input_step(target: &mut CodexStatusTarget, step: CodexStatusStep) -> Result<(), String> {
    let escape = matches!(step, CodexStatusStep::Dismiss | CodexStatusStep::Interrupt)
        && target.next_step == Some(CodexStatusStep::Clear)
        && !target.escape_sent;
    let clearing =
        step == CodexStatusStep::Clear && target.next_step == Some(CodexStatusStep::TypeStatus);
    if target.next_step != Some(step) && !escape && !clearing {
        return Err("Unexpected Codex status query step".into());
    }
    if step == CodexStatusStep::Clear {
        if target.clear_batches >= MAX_CLEAR_BATCHES {
            return Err("Codex draft exceeds the supported deletion limit".into());
        }
        target.clear_batches += 1;
    }
    target.next_step = None;
    target.escape_sent |= escape;
    Ok(())
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum CodexStatusRead {
    Verified(String),
    SessionTab(TerminalRenderCheckpointTarget),
}

#[tauri::command(async)]
pub fn read_codex_status_checkpoint(
    token: String,
    terminal_id: String,
    screen: TerminalRenderCheckpoint,
    state: State<'_, Arc<AppState>>,
) -> Result<Option<CodexStatusRead>, String> {
    read_inner(&state, &token, &terminal_id, &screen)
}

fn read_inner(
    state: &AppState,
    token: &str,
    terminal_id: &str,
    screen: &TerminalRenderCheckpoint,
) -> Result<Option<CodexStatusRead>, String> {
    let io = target_for(state, token, terminal_id)?.io;
    let _guard = io.lock_or_err()?;
    let target = target_for(state, token, terminal_id)?;
    let start = target
        .output_start
        .ok_or("Codex status command was not submitted")?;
    let handle = current_handle(state, terminal_id, &target)?;
    let current = crate::terminal_output::terminal_render_checkpoint_target(
        &state.terminal_protocol_states,
        terminal_id,
    )?;
    if !screen::is_current_screen(screen, &current, target.generation, start)? {
        return Ok(None);
    }
    let id = match screen::parse_response(screen, target.moved_to_session) {
        None => return Ok(None),
        Some(screen::Response::Card(id)) => id,
        Some(screen::Response::Overview) => {
            // Consume navigation under the same per-target lock as Submit. A
            // replay of this frame cannot send Left a second time.
            change_target(state, token, terminal_id, |target| {
                target.moved_to_session = true;
                target.output_start = Some(current.seq);
                Ok(())
            })?;
            handle.write_guarded(b"\x1b[D", || target_for(state, token, terminal_id).is_ok())?;
            return Ok(Some(CodexStatusRead::SessionTab(current)));
        }
        Some(screen::Response::Session(id)) => {
            // Close only our own verified status dialog, even if the subsequent
            // rollout lookup fails and the user cancels the close.
            change_target(state, token, terminal_id, |target| {
                target.output_start = None;
                Ok(())
            })?;
            handle.write_guarded(b"\x1b", || target_for(state, token, terminal_id).is_ok())?;
            id
        }
    };
    let title = status_title(state, terminal_id, &id)?;
    let fresh = targets::verify_session(&target.process, &id)?;
    if status_title(state, terminal_id, &id)? != title {
        return Err(format!(
            "[{terminal_id}] Codex title changed during status verification"
        ));
    }
    if !fresh {
        targets::remember_checkpoint_file(
            state,
            terminal_id,
            target.generation,
            &target.process,
            &id,
        );
    }
    change_target(state, token, terminal_id, |target| {
        target.proof = Some((id.clone(), fresh));
        target.status_title = title;
        Ok(())
    })?;
    Ok(Some(CodexStatusRead::Verified(id)))
}

fn status_title(
    state: &AppState,
    terminal: &str,
    session_id: &str,
) -> Result<Option<crate::agent_hooks::title::TitleBinding>, String> {
    let title = state
        .terminals
        .lock_or_err()?
        .get(terminal)
        .map(|t| t.codex_hook_title.clone());
    if title
        .as_ref()
        .and_then(|t| t.identity.as_deref())
        .is_some_and(|identity| !session_id.starts_with(identity))
    {
        return Err(format!(
            "[{terminal}] Codex live title conflicts with its status proof"
        ));
    }
    Ok(title)
}
