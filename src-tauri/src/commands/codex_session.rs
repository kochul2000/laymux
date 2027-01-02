mod conversation;
mod lifecycle;
mod process_context;
mod store;
pub(crate) mod turns;
mod wsl;

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use tauri::State;

use super::claude_session::is_valid_session_id;
use super::session_attribution::{
    provider_terminal_domains_scoped, CodexRestoreEvidence, ProviderSessionLookup,
};
use super::wsl_agent_session::{resolve_wsl_agent_processes_scoped, WslAgentProvider};
use crate::process_tree::match_interactive_app_process;
use crate::state::AppState;
use crate::wsl_probe::snapshot::GuestObservation;

use self::store::CodexSessionStore;

fn restore_evidence(
    missing_rollout: bool,
    resolution: &Result<Option<store::ResolvedSession>, store::ProbeFailure>,
) -> CodexRestoreEvidence {
    match resolution {
        Err(store::ProbeFailure::Conflict(_)) => CodexRestoreEvidence::Blocked,
        _ if missing_rollout => CodexRestoreEvidence::MissingRolloutFd,
        _ => CodexRestoreEvidence::Observed,
    }
}

/// Resolve Codex CLI session IDs only when the owning pane can be proven.
///
/// Native terminals use the PTY child tree and Codex diagnostics DB. Windows
/// WSL terminals use the inherited pane marker and process-scoped SQLite
/// lifecycle rows inside the distro. CWD is deliberately not a fallback.
#[tauri::command(async)]
pub fn get_codex_session_ids(
    session_max_age_hours: Option<u64>,
    state: State<Arc<AppState>>,
) -> Result<HashMap<String, Option<String>>, String> {
    get_codex_session_ids_impl(
        session_max_age_hours,
        &state,
        GuestObservation::starting_now(),
    )
    .map_err(|error| error.to_string())
}

pub(crate) fn get_codex_session_ids_impl(
    session_max_age_hours: Option<u64>,
    state: &AppState,
    observation: GuestObservation,
) -> Result<HashMap<String, Option<String>>, crate::error::AppError> {
    let mut lookup = get_codex_session_lookup_impl(session_max_age_hours, state, observation)?;
    // The legacy ID-only command cannot express a fresh launch. Never expose
    // an unpersisted ID as a resumable conversation through that projection.
    for terminal_id in lookup.fresh_sessions.keys() {
        if let Some(id) = lookup.attributions.get_mut(terminal_id) {
            *id = None;
        }
    }
    Ok(lookup.attributions)
}

pub(crate) fn get_codex_session_lookup_impl(
    session_max_age_hours: Option<u64>,
    state: &AppState,
    observation: GuestObservation,
) -> Result<ProviderSessionLookup, crate::error::AppError> {
    get_codex_session_lookup_scoped(session_max_age_hours, state, observation, None)
}

pub(crate) fn get_codex_session_lookup_scoped(
    session_max_age_hours: Option<u64>,
    state: &AppState,
    observation: GuestObservation,
    scope: Option<&HashSet<String>>,
) -> Result<ProviderSessionLookup, crate::error::AppError> {
    lookup_with_observer(
        session_max_age_hours,
        state,
        observation,
        false,
        scope,
        |_, _, _| {},
    )
}

/// `observation` is the freshness the WSL process scan and the Codex
/// diagnostics must both have (ADR-0335).
fn lookup_with_observer(
    session_max_age_hours: Option<u64>,
    state: &AppState,
    observation: GuestObservation,
    task_state: bool,
    scope: Option<&HashSet<String>>,
    mut observe: impl FnMut(&str, &CodexSessionStore, &store::ResolvedSession),
) -> Result<ProviderSessionLookup, crate::error::AppError> {
    let conversations = conversation::ConversationLookup::new(
        state,
        crate::settings::load_settings().codex.state_detection
            == crate::settings::AgentStateDetection::Hooks,
        observation,
    )
    .map_err(crate::error::AppError::Other)?;
    let domains = provider_terminal_domains_scoped(state, scope)?;
    let terminal_roots = domains.native_roots;
    let native_terminal_ids: HashSet<String> = terminal_roots
        .iter()
        .map(|(terminal_id, _)| terminal_id.clone())
        .collect();
    let mut failed_terminal_ids = HashSet::new();
    let mut codex_restore = HashMap::new();
    let mut fresh_sessions = HashMap::new();
    let terminal_codex_pids: Vec<(String, u32)> = if terminal_roots.is_empty() {
        Vec::new()
    } else {
        match crate::process_tree::session_processes(state, observation) {
            Ok(snapshot) => terminal_roots
                .into_iter()
                .filter_map(|(terminal_id, root_pid)| {
                    let (pid, app) = match_interactive_app_process(&snapshot, root_pid)?;
                    (app == "Codex").then_some((terminal_id, pid))
                })
                .collect(),
            Err(error) => {
                failed_terminal_ids.extend(native_terminal_ids);
                tracing::warn!(%error, "native Codex process attribution failed");
                Vec::new()
            }
        }
    };

    let mut candidates = Vec::new();
    for (terminal_id, pid) in &terminal_codex_pids {
        // A user can select CODEX_HOME for one CLI without changing Laymux's
        // environment. Read the actual TUI's roots.
        let store = match process_context::read(*pid) {
            Ok(context) => CodexSessionStore::new(context.codex_home, context.sqlite_home),
            Err(error) => {
                failed_terminal_ids.insert(terminal_id.clone());
                tracing::warn!(pid, %error, "native Codex storage context unavailable");
                continue;
            }
        };
        // Native candidates are observed, but have no WSL missing-FD evidence.
        let probe = store.probe_selection_for_pid_checked(
            *pid,
            session_max_age_hours,
            task_state && observation.is_reusable(),
        );
        let resolution = conversations.resolve_probe(terminal_id, &store, None, probe, task_state);
        codex_restore.insert(terminal_id.clone(), restore_evidence(false, &resolution));
        match resolution {
            Ok(Some(session)) => {
                conversations.remember_checkpoint(terminal_id, &store, &session);
                observe(terminal_id, &store, &session);
                if session.fresh {
                    fresh_sessions.insert(terminal_id.clone(), session.id.clone());
                }
                candidates.push((terminal_id.clone(), session.id));
            }
            Ok(None) => tracing::debug!(
                pid,
                "Codex PID could not be attributed to a valid top-level thread"
            ),
            Err(error) => {
                failed_terminal_ids.insert(terminal_id.clone());
                tracing::warn!(pid, %error, "native Codex session lookup failed");
            }
        }
    }
    let exact = candidates.into_iter().collect();
    let observed: Vec<String> = terminal_codex_pids
        .iter()
        .map(|(id, _)| id.clone())
        .collect();
    let mut result = crate::process_tree::complete_agent_session_attributions(&observed, exact);
    // Native DB I/O must not consume the guest's process + diagnostics budget.
    let deadline = std::time::Instant::now() + crate::constants::WSL_AGENT_PROBE_TIMEOUT;
    match resolve_wsl_agent_processes_scoped(state, WslAgentProvider::Codex, observation, scope) {
        Ok(lookup) => {
            let mut process_rows =
                wsl::read_rows_batch(state, &lookup.attributions, observation, deadline);
            failed_terminal_ids.extend(lookup.failed_terminal_ids);
            let mut display = store::DisplayStores::default();
            for (terminal_id, process) in lookup.attributions {
                codex_restore.insert(terminal_id.clone(), CodexRestoreEvidence::Observed);
                let session_id = match process {
                    Some(process) => {
                        let selection = process
                            .codex_home_dir()
                            .ok_or_else(|| "invalid WSL Codex home".to_owned())
                            .and_then(|home| {
                                let fresh;
                                let store = if task_state
                                    && matches!(observation, GuestObservation::Reusable)
                                {
                                    display.guest(home)
                                } else {
                                    fresh = CodexSessionStore::for_guest(home);
                                    &fresh
                                };
                                let probe = match process_rows.remove(&terminal_id) {
                                    Some(Ok(rows)) => Ok(store.probe_process_rows(&rows)?),
                                    Some(Err(error)) => Err(error),
                                    None => return Err("WSL Codex diagnostics missing".into()),
                                };
                                let resolution = conversations.resolve_probe(
                                    &terminal_id,
                                    store,
                                    Some(&process.distro),
                                    probe,
                                    task_state,
                                );
                                codex_restore.insert(
                                    terminal_id.clone(),
                                    restore_evidence(process.rollout_paths.is_empty(), &resolution),
                                );
                                let session = resolution.map_err(|e| e.to_string())?;
                                if let Some(session) = &session {
                                    conversations.remember_checkpoint(&terminal_id, store, session);
                                    observe(&terminal_id, store, session);
                                }
                                Ok(session)
                            });
                        match selection {
                            Ok(Some(session)) => {
                                if session.fresh {
                                    fresh_sessions.insert(terminal_id.clone(), session.id.clone());
                                }
                                Some(session.id)
                            }
                            Ok(None) => None,
                            Err(error) => {
                                failed_terminal_ids.insert(terminal_id.clone());
                                tracing::warn!(%error, "WSL Codex rollout lookup failed");
                                None
                            }
                        }
                    }
                    None => None,
                };
                result.insert(terminal_id, session_id);
            }
        }
        Err(error) => {
            failed_terminal_ids.extend(domains.wsl_terminal_ids);
            tracing::warn!(%error, "WSL Codex attribution failed");
        }
    }
    reject_duplicate_candidates(&mut result, &mut codex_restore);
    Ok(ProviderSessionLookup {
        attributions: result,
        failed_terminal_ids,
        codex_restore,
        fresh_sessions,
    })
}

fn reject_duplicate_candidates(
    candidates: &mut HashMap<String, Option<String>>,
    evidence: &mut HashMap<String, CodexRestoreEvidence>,
) {
    let mut unique = HashSet::new();
    let mut duplicates = HashSet::new();
    for session_id in candidates.values().flatten() {
        if !unique.insert(session_id.clone()) {
            duplicates.insert(session_id.clone());
        }
    }
    if !duplicates.is_empty() {
        tracing::warn!(
            ?duplicates,
            "Codex session attribution collision; skipping restore"
        );
    }
    for (terminal, session) in candidates {
        if session.as_ref().is_some_and(|id| duplicates.contains(id)) {
            *session = None;
            evidence.insert(terminal.clone(), CodexRestoreEvidence::Blocked);
        }
    }
}

/// Build a one-to-one terminal/session assignment and reject any collision.
/// A duplicate is evidence that attribution is not exact, so every pane in
/// that collision is omitted instead of guessing which one owns the thread.
#[cfg(test)]
fn assign_exact_sessions(
    terminals: &[(String, u32)],
    mut find_session: impl FnMut(u32) -> Option<String>,
) -> HashMap<String, String> {
    let mut candidates = terminals
        .iter()
        .filter_map(|(terminal_id, pid)| {
            find_session(*pid).map(|session_id| (terminal_id.clone(), Some(session_id)))
        })
        .collect();
    reject_duplicate_candidates(&mut candidates, &mut HashMap::new());
    candidates
        .into_iter()
        .filter_map(|(terminal, id)| id.map(|id| (terminal, id)))
        .collect()
}

/// Accept only the exact `<configured codex command> resume <safe-id>` form.
/// The command prefix comes from settings on disk (`codex.command`, normalized),
/// never from the caller.
pub(crate) fn is_valid_codex_startup_command_override(
    command: &str,
    configured_command: &str,
) -> bool {
    let agent = crate::settings::agent_command::resolve_agent_command(
        configured_command,
        crate::settings::agent_command::DEFAULT_CODEX_COMMAND,
    );
    command
        .strip_prefix(&format!("{agent} resume "))
        .is_some_and(is_valid_session_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn blocked_selection_vetoes_a_missing_rollout_fd() {
        for missing in [true, false] {
            assert_eq!(
                restore_evidence(missing, &Err(store::ProbeFailure::Conflict("blocked"))),
                CodexRestoreEvidence::Blocked
            );
        }
    }

    #[test]
    fn duplicate_candidates_cannot_restore_prior_ids() {
        let mut candidates = HashMap::from([
            ("a".into(), Some("shared".into())),
            ("b".into(), Some("shared".into())),
            ("c".into(), Some("different".into())),
        ]);
        let mut evidence = HashMap::new();
        reject_duplicate_candidates(&mut candidates, &mut evidence);
        assert_eq!(candidates["c"].as_deref(), Some("different"));
        for pane in ["a", "b"] {
            assert_eq!(evidence[pane], CodexRestoreEvidence::Blocked);
            assert_eq!(candidates[pane], None);
        }
    }

    #[test]
    fn exact_pid_assignment_keeps_same_cwd_panes_distinct() {
        let terminals = vec![("pane-a".into(), 101), ("pane-b".into(), 202)];
        let result = assign_exact_sessions(&terminals, |pid| match pid {
            101 => Some("session-a".into()),
            202 => Some("session-b".into()),
            _ => None,
        });

        assert_eq!(result.get("pane-a").map(String::as_str), Some("session-a"));
        assert_eq!(result.get("pane-b").map(String::as_str), Some("session-b"));
    }

    #[test]
    fn duplicate_session_attribution_fails_closed_for_every_colliding_pane() {
        let terminals = vec![("pane-a".into(), 101), ("pane-b".into(), 202)];
        let result = assign_exact_sessions(&terminals, |_| Some("same-session".into()));
        assert!(result.is_empty());
    }

    #[test]
    fn missing_pid_attribution_does_not_guess() {
        let terminals = vec![("pane-a".into(), 101), ("pane-b".into(), 202)];
        let result =
            assign_exact_sessions(&terminals, |pid| (pid == 101).then(|| "session-a".into()));
        assert_eq!(result.len(), 1);
        assert_eq!(result.get("pane-a").map(String::as_str), Some("session-a"));
    }

    #[test]
    fn startup_override_accepts_only_exact_safe_resume_form() {
        assert!(is_valid_codex_startup_command_override(
            "codex resume 019fc0d8-a862-7241-a0f5-b6a66ef4ef6f",
            "codex"
        ));
        for invalid in [
            "codex resume --last",
            "codex resume bad;echo-pwned",
            "codex resume $(whoami)",
            "codex --resume abc",
            "claude --resume abc",
            "",
        ] {
            assert!(!is_valid_codex_startup_command_override(invalid, "codex"));
        }
    }

    #[test]
    fn startup_override_follows_the_configured_launch_command() {
        assert!(is_valid_codex_startup_command_override(
            "codex --yolo resume 019fc0d8-a862-7241-a0f5-b6a66ef4ef6f",
            "codex --yolo"
        ));
        // Flags the user did not configure are not accepted from the caller.
        assert!(!is_valid_codex_startup_command_override(
            "codex --yolo resume 019fc0d8-a862-7241-a0f5-b6a66ef4ef6f",
            "codex"
        ));
        // An unsafe setting falls back to the bare default.
        assert!(is_valid_codex_startup_command_override(
            "codex resume 019fc0d8",
            "codex && echo pwned"
        ));
        assert!(!is_valid_codex_startup_command_override(
            "codex && echo pwned resume 019fc0d8",
            "codex && echo pwned"
        ));
    }

    #[test]
    fn codex_and_sqlite_roots_are_independent() {
        let codex_home = PathBuf::from("D:/codex");
        let sqlite_home = PathBuf::from("D:/codex-state");
        let store = CodexSessionStore::new(codex_home.clone(), sqlite_home.clone());
        assert_eq!(store.sessions_dir(), codex_home.join("sessions"));
        assert_eq!(store.sqlite_home(), sqlite_home.as_path());
    }
}
