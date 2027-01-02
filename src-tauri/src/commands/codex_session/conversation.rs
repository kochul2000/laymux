//! Current conversation evidence shared by ordinary and final checkpoints.
use super::store::{CodexSessionStore, ProbeFailure, ResolvedSession, SelectionProbe};
use crate::agent_hooks::title::TitleBinding;
use crate::constants::CODEX_TITLE_SELECTION_PREFIX;
use crate::lock_ext::MutexExt;
use crate::state::AppState;
use std::collections::HashMap;

#[derive(PartialEq, Eq)]
struct Observation {
    generation: u64,
    title: Option<TitleBinding>,
    resume_id: Option<String>,
}

impl Observation {
    fn capture(
        handle: &crate::pty::PtyHandle,
        terminal: Option<&crate::terminal::TerminalSession>,
    ) -> Self {
        Self {
            generation: handle.terminal_generation(),
            title: terminal.map(|t| t.codex_hook_title.clone()),
            resume_id: handle
                .session_restore_request()
                .filter(|(provider, _)| *provider == "codex")
                .map(|(_, id)| id.to_owned()),
        }
    }
}

pub(super) struct ConversationLookup<'a> {
    state: &'a AppState,
    enabled: bool,
    before: HashMap<String, Observation>,
    /// Display polling may read a guest view older than this lookup
    /// (ADR-0335). Such a view must not become a receipt proof: it could
    /// overwrite the proof the checkpoint's own observation just recorded.
    records_evidence: bool,
}

impl<'a> ConversationLookup<'a> {
    pub(super) fn resolve_probe(
        &self,
        terminal: &str,
        store: &CodexSessionStore,
        distro: Option<&str>,
        probe: Result<SelectionProbe, ProbeFailure>,
        task_state: bool,
    ) -> Result<Option<ResolvedSession>, ProbeFailure> {
        let selected = match probe {
            // An observed transition, multiple surviving threads or an
            // ownership mismatch must never revive the previous conversation.
            Ok(SelectionProbe::Blocked) => {
                return Err(ProbeFailure::Conflict("Codex process selection blocked"))
            }
            Err(error @ ProbeFailure::Unavailable(_)) => {
                // A shared server may own all PID logs. The current process
                // and its store are already known. Only a proven hook/resume
                // binding can override the diagnostic error, never title alone.
                return self
                    .resolve(terminal, store, distro, None)?
                    .map(Some)
                    .ok_or(error);
            }
            Err(error) => return Err(error),
            Ok(selected) => selected,
        };
        if task_state {
            self.resolve_task(terminal, store, distro, selected)
        } else {
            self.resolve(terminal, store, distro, selected.into_session())
        }
    }

    /// Task recovery needs live identity, not just a saved resume request. A GUI
    /// restart loses hook memory, but the current OSC title and unique top-level
    /// rollout still identify the live TUI within its already proven process domain.
    pub(super) fn resolve_task(
        &self,
        terminal: &str,
        store: &CodexSessionStore,
        distro: Option<&str>,
        selected: SelectionProbe,
    ) -> Result<Option<ResolvedSession>, ProbeFailure> {
        if matches!(selected, SelectionProbe::Blocked) {
            return Ok(None);
        }
        let selected = selected.into_session();
        let selected = self.resolve(terminal, store, distro, selected)?;
        if selected.as_ref().is_some_and(|s| s.selection_key.is_some()) {
            return Ok(selected);
        }
        self.require_unchanged(terminal)?;
        let Some(title) = self
            .before
            .get(terminal)
            .and_then(|o| o.title.as_ref().filter(|t| t.generation == o.generation))
        else {
            return Ok(selected);
        };
        let Some(identity) = title.identity.as_deref() else {
            return Ok(selected);
        };
        let recovered = store.session_for_live_title(identity)?;
        let Some(id) = recovered else { return Ok(None) };
        if selected.as_ref().is_some_and(|s| s.id != id) {
            return Err(ProbeFailure::Conflict(
                "Codex live title conflicts with attributed conversation",
            ));
        }
        self.require_unchanged(terminal)?;
        Ok(Some(ResolvedSession {
            id,
            fresh: false,
            selection_key: Some(format!(
                "{CODEX_TITLE_SELECTION_PREFIX}{}:{}",
                title.generation, title.revision
            )),
        }))
    }

    pub(super) fn remember_checkpoint(
        &self,
        terminal: &str,
        store: &CodexSessionStore,
        session: &ResolvedSession,
    ) {
        if session.fresh
            || !self.records_evidence
            || self
                .state
                .session_checkpoint
                .receipts
                .lock_or_err()
                .is_ok_and(|r| !r.collecting())
        {
            return;
        }
        let Some(before) = self.before.get(terminal) else {
            return;
        };
        if let Ok(Some(path)) = store.rollout_path_checked(&session.id) {
            crate::session_checkpoint::receipt::remember_codex_file(
                self.state,
                terminal,
                before.generation,
                &session.id,
                &path,
            );
        }
    }
    pub(super) fn new(
        state: &'a AppState,
        enabled: bool,
        observation: crate::wsl_probe::snapshot::GuestObservation,
    ) -> Result<Self, String> {
        let terminals = state.terminals.lock_or_err()?;
        let handles = state.pty_handles.lock_or_err()?;
        let before = handles
            .iter()
            .map(|(id, handle)| (id.clone(), Observation::capture(handle, terminals.get(id))))
            .collect();
        Ok(Self {
            state,
            enabled,
            before,
            records_evidence: !observation.is_reusable(),
        })
    }

    pub(super) fn resolve(
        &self,
        terminal: &str,
        store: &CodexSessionStore,
        distro: Option<&str>,
        selected: Option<ResolvedSession>,
    ) -> Result<Option<ResolvedSession>, ProbeFailure> {
        if !self.enabled {
            return Ok(selected);
        }
        self.require_unchanged(terminal)?;
        let before = self
            .before
            .get(terminal)
            .ok_or_else(|| "Codex terminal disappeared".to_owned())?;
        let title = before
            .title
            .as_ref()
            .filter(|title| title.generation == before.generation)
            .and_then(|title| title.identity.as_deref().map(|id| (title, id)));
        let Some((title, identity)) = title else {
            if selected.is_none() && before.resume_id.is_some() {
                return Err(ProbeFailure::Rejected(
                    "Codex resume is awaiting its current live title".into(),
                ));
            }
            return Ok(selected);
        };
        if let Some(session) = selected {
            if !session.id.starts_with(identity) {
                return Err(ProbeFailure::Conflict(
                    "Codex live title conflicts with the current process conversation",
                ));
            }
            return Ok(Some(session));
        }
        let hook_id = self.hook_id(identity, store, distro)?;
        let resumed = before.resume_id.as_ref().filter(|id| {
            id.starts_with(identity)
                && uuid::Uuid::parse_str(id).is_ok_and(|value| value.to_string() == **id)
        });
        let Some(id) = hook_id.as_ref().or(resumed) else {
            return Ok(None);
        };
        // A hook can arrive before rollout creation, or the user can delete a
        // saved conversation. Neither proves an empty, safe-to-replace thread.
        // Check the full set matching the *displayed* prefix to also reject
        // two different IDs with the same abbreviated OSC title.
        match store.session_for_live_title(identity)? {
            Some(found) if found != *id => {
                return Err(ProbeFailure::Conflict(
                    "Codex rollout disagrees with the live conversation",
                ))
            }
            None => {
                return Err(ProbeFailure::Rejected(
                    "Codex current conversation has no resumable rollout yet".into(),
                ))
            }
            _ => {}
        }
        self.require_unchanged(terminal)?;
        if hook_id.is_some()
            && self.hook_id(identity, store, distro)?.as_deref() != Some(id.as_str())
        {
            return Err(ProbeFailure::Rejected(
                "Codex hook conversation changed during attribution".into(),
            ));
        }
        Ok(Some(ResolvedSession {
            id: id.clone(),
            fresh: false,
            selection_key: Some(format!(
                "{CODEX_TITLE_SELECTION_PREFIX}{}:{}",
                title.generation, title.revision
            )),
        }))
    }

    fn hook_id(
        &self,
        identity: &str,
        store: &CodexSessionStore,
        distro: Option<&str>,
    ) -> Result<Option<String>, String> {
        let registry = self.state.agent_hook_observations.lock_or_err()?;
        Ok(registry
            .codex_conversation(identity, distro)
            .filter(|o| o.event.agent_id.is_none())
            .filter(|o| {
                o.event.config_dir.as_deref().is_some_and(|root| {
                    std::path::Path::new(&crate::path_utils::resolve_path_for_windows(root, distro))
                        == store.codex_home()
                })
            })
            .map(|o| o.event.session_id.clone()))
    }

    fn require_unchanged(&self, id: &str) -> Result<(), String> {
        let terminals = self.state.terminals.lock_or_err()?;
        let handles = self.state.pty_handles.lock_or_err()?;
        let current = handles
            .get(id)
            .map(|h| Observation::capture(h, terminals.get(id)));
        if current.as_ref() != self.before.get(id) || current.is_none() {
            return Err(
                "Codex terminal generation or live title changed during attribution".into(),
            );
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
