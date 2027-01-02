use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use serde::Serialize;
use tauri::State;

use crate::lock_ext::MutexExt;
use crate::process_tree::PtyAppLiveness;
use crate::state::AppState;
use crate::wsl_probe::snapshot::GuestObservation;

mod liveness;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SessionAttributionState {
    Identified,
    RestorePending,
    Fresh,
    NoAgent,
    ActiveButUnidentified,
    Unknown,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalSessionAttribution {
    pub(crate) generation: u64,
    pub(crate) state: SessionAttributionState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) provider: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) session_id: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CodexRestoreEvidence {
    Observed,
    MissingRolloutFd,
    Blocked,
}

#[derive(Default)]
pub(crate) struct ProviderSessionLookup {
    pub attributions: HashMap<String, Option<String>>,
    pub failed_terminal_ids: HashSet<String>,
    pub codex_restore: HashMap<String, CodexRestoreEvidence>,
    pub fresh_sessions: HashMap<String, String>,
}

pub(crate) struct ProviderTerminalDomains {
    pub native_roots: Vec<(String, u32)>,
    pub wsl_terminal_ids: HashSet<String>,
}

pub(crate) fn provider_terminal_domains_scoped(
    state: &AppState,
    scope: Option<&HashSet<String>>,
) -> Result<ProviderTerminalDomains, crate::error::AppError> {
    let ptys = state.pty_handles.lock_or_err()?;
    let mut native_roots = Vec::new();
    let mut wsl_terminal_ids = HashSet::new();
    // Display caches can lag a provider handover. Every live PTY must reach
    // the process-tree lookup even when its current provider was never cached.
    for (terminal_id, handle) in ptys.iter() {
        if scope.is_some_and(|ids| !ids.contains(terminal_id)) {
            continue;
        }
        if handle.is_wsl_backed() {
            wsl_terminal_ids.insert(terminal_id.clone());
        } else if let Some(child_pid) = handle.child_pid() {
            native_roots.push((terminal_id.clone(), child_pid));
        }
    }
    Ok(ProviderTerminalDomains {
        native_roots,
        wsl_terminal_ids,
    })
}

fn provider_lookup_failed_for_terminal(
    terminal_id: &str,
    lookups: &[&ProviderSessionLookup],
) -> bool {
    lookups
        .iter()
        .any(|lookup| lookup.failed_terminal_ids.contains(terminal_id))
}

fn classify_attribution(
    generation: u64,
    terminal_id: &str,
    claude: &HashMap<String, Option<String>>,
    codex: &HashMap<String, Option<String>>,
    grok: &HashMap<String, Option<String>>,
    liveness: PtyAppLiveness,
    lookup_failed: bool,
) -> TerminalSessionAttribution {
    let claims = [
        ("claude", claude.get(terminal_id)),
        ("codex", codex.get(terminal_id)),
        ("grok", grok.get(terminal_id)),
    ];
    let active: Vec<_> = claims
        .into_iter()
        .filter_map(|(provider, session)| session.map(|session| (provider, session)))
        .collect();
    if lookup_failed {
        // A failed read is not proof of exit. Keep compatible history only
        // when providers agree, including the independently observed live app.
        let live = match liveness {
            PtyAppLiveness::Running("Claude") => Some("claude"),
            PtyAppLiveness::Running("Codex") => Some("codex"),
            PtyAppLiveness::Running("Grok") => Some("grok"),
            _ => None,
        };
        let provider = live.or_else(|| active.first().map(|(name, _)| *name));
        let conflict = liveness == PtyAppLiveness::Ambiguous
            || active.iter().any(|(name, _)| Some(*name) != provider);
        return TerminalSessionAttribution {
            generation,
            state: if conflict {
                SessionAttributionState::ActiveButUnidentified
            } else {
                SessionAttributionState::Unknown
            },
            provider: if conflict { None } else { provider },
            session_id: None,
        };
    }
    // The fresh tree may have become ambiguous after an earlier provider lookup.
    // Its conflict must not be hidden by a previously exact session claim.
    if active.len() == 1 && liveness != PtyAppLiveness::Ambiguous {
        let (provider, session) = active[0];
        let expected_app = match provider {
            "claude" => "Claude",
            "codex" => "Codex",
            _ => "Grok",
        };
        if liveness == PtyAppLiveness::NoneAlive {
            return TerminalSessionAttribution {
                generation,
                state: SessionAttributionState::NoAgent,
                provider: None,
                session_id: None,
            };
        }
        if liveness == PtyAppLiveness::Unknown {
            return unknown_attribution(generation);
        }
        // 다른 제공자가 살아 있으면 조회 불능이 아니라 전환을 확인한 것이다. 일반
        // Unknown으로 낮추면 DB가 이전 제공자의 ID를 보존하므로 충돌로 남긴다 (#1410).
        if liveness != PtyAppLiveness::Running(expected_app) {
            return TerminalSessionAttribution {
                generation,
                state: SessionAttributionState::ActiveButUnidentified,
                provider: None,
                session_id: None,
            };
        }
        if let Some(session_id) = session.clone() {
            return TerminalSessionAttribution {
                generation,
                state: SessionAttributionState::Identified,
                provider: Some(provider),
                session_id: Some(session_id),
            };
        }
        return TerminalSessionAttribution {
            generation,
            state: SessionAttributionState::ActiveButUnidentified,
            provider: Some(provider),
            session_id: None,
        };
    }
    if active.len() > 1 {
        return TerminalSessionAttribution {
            generation,
            state: SessionAttributionState::ActiveButUnidentified,
            provider: None,
            session_id: None,
        };
    }

    let (state, provider) = match liveness {
        PtyAppLiveness::Running("Claude") => (
            SessionAttributionState::ActiveButUnidentified,
            Some("claude"),
        ),
        PtyAppLiveness::Running("Codex") => (
            SessionAttributionState::ActiveButUnidentified,
            Some("codex"),
        ),
        PtyAppLiveness::Running("Grok") => {
            (SessionAttributionState::ActiveButUnidentified, Some("grok"))
        }
        PtyAppLiveness::Running(_) => (SessionAttributionState::NoAgent, None),
        PtyAppLiveness::Ambiguous => (SessionAttributionState::ActiveButUnidentified, None),
        PtyAppLiveness::NoneAlive => (SessionAttributionState::NoAgent, None),
        PtyAppLiveness::Unknown => (SessionAttributionState::Unknown, None),
    };
    TerminalSessionAttribution {
        generation,
        state,
        provider,
        session_id: None,
    }
}

fn unknown_attribution(generation: u64) -> TerminalSessionAttribution {
    TerminalSessionAttribution {
        generation,
        state: SessionAttributionState::Unknown,
        provider: None,
        session_id: None,
    }
}

fn apply_unconsumed_restore(
    mut attribution: TerminalSessionAttribution,
    handle: &crate::pty::PtyHandle,
    evidence: Option<CodexRestoreEvidence>,
) -> TerminalSessionAttribution {
    if handle.terminal_generation() != attribution.generation {
        return unknown_attribution(attribution.generation);
    }
    // 전환 또는 모호성을 실제 관찰한 경우에는 초기 실행 유예와 DB의 이전
    // 대화 보존을 모두 차단한다. 이후 확인한 프로세스 종료는 그대로 둔다.
    if evidence == Some(CodexRestoreEvidence::Blocked) {
        handle.consume_session_restore();
        if attribution.state != SessionAttributionState::NoAgent {
            attribution.state = SessionAttributionState::ActiveButUnidentified;
            attribution.provider = None;
            attribution.session_id = None;
        }
        return attribution;
    }
    let Some((provider, session_id)) = handle.unconsumed_session_restore() else {
        return attribution;
    };
    match attribution.state {
        SessionAttributionState::NoAgent => {}
        SessionAttributionState::ActiveButUnidentified
            if attribution.provider == Some(provider)
                && evidence == Some(CodexRestoreEvidence::MissingRolloutFd) => {}
        SessionAttributionState::ActiveButUnidentified
            if provider == "codex"
                && attribution.provider == Some(provider)
                && evidence.is_none() =>
        {
            return unknown_attribution(attribution.generation);
        }
        SessionAttributionState::Unknown => return attribution,
        _ => {
            handle.consume_session_restore();
            return attribution;
        }
    }
    attribution.state = SessionAttributionState::RestorePending;
    attribution.provider = Some(provider);
    attribution.session_id = Some(session_id.to_owned());
    attribution
}

fn reject_duplicate_restore_checkpoints(
    attributions: &mut HashMap<String, TerminalSessionAttribution>,
    handles: &HashMap<String, crate::pty::PtyHandle>,
) {
    let mut counts = HashMap::new();
    for attribution in attributions.values() {
        if let (Some(provider), Some(id)) = (attribution.provider, &attribution.session_id) {
            *counts.entry((provider, id.clone())).or_insert(0) += 1;
        }
    }
    for (terminal_id, attribution) in attributions {
        if attribution.state == SessionAttributionState::RestorePending
            && attribution
                .provider
                .zip(attribution.session_id.clone())
                .is_some_and(|key| counts.get(&key).is_some_and(|count| *count > 1))
        {
            if let Some(handle) = handles.get(terminal_id) {
                handle.consume_session_restore();
            }
            attribution.state = SessionAttributionState::ActiveButUnidentified;
            attribution.session_id = None;
        }
    }
}

fn require_current_generation(
    attribution: TerminalSessionAttribution,
    current_generation: Option<u64>,
) -> TerminalSessionAttribution {
    if current_generation == Some(attribution.generation) {
        attribution
    } else {
        unknown_attribution(attribution.generation)
    }
}

fn collect_provider_session_lookups<Claude, Codex, Grok>(
    claude_lookup: Claude,
    codex_lookup: Codex,
    grok_lookup: Grok,
) -> Result<
    (
        ProviderSessionLookup,
        ProviderSessionLookup,
        ProviderSessionLookup,
    ),
    String,
>
where
    Claude: FnOnce() -> Result<ProviderSessionLookup, String> + Send,
    Codex: FnOnce() -> Result<ProviderSessionLookup, String> + Send,
    Grok: FnOnce() -> Result<ProviderSessionLookup, String> + Send,
{
    std::thread::scope(|scope| {
        let claude = scope.spawn(claude_lookup);
        let codex = scope.spawn(codex_lookup);
        let grok = scope.spawn(grok_lookup);
        let claude = claude
            .join()
            .map_err(|_| "Claude session lookup worker panicked".to_string())??;
        let codex = codex
            .join()
            .map_err(|_| "Codex session lookup worker panicked".to_string())??;
        let grok = grok
            .join()
            .map_err(|_| "Grok session lookup worker panicked".to_string())??;
        Ok((claude, codex, grok))
    })
}

/// Return one generation-bound attribution verdict for every live PTY.
///
/// This is the session checkpoint's observation (persist-session, close,
/// update, eviction), so the guest must be read after the command began: a
/// shared scan from before it could save an agent that has since exited as
/// live (ADR-0335).
#[tauri::command(async)]
pub fn get_terminal_session_attributions(
    claude_session_max_age_hours: Option<u64>,
    codex_session_max_age_hours: Option<u64>,
    grok_session_max_age_hours: Option<u64>,
    state: State<Arc<AppState>>,
) -> Result<HashMap<String, TerminalSessionAttribution>, String> {
    get_terminal_session_attributions_impl(
        claude_session_max_age_hours,
        codex_session_max_age_hours,
        grok_session_max_age_hours,
        &state,
        GuestObservation::starting_now(),
    )
}

/// `observation` is taken once, before the provider lookups start, so all
/// three read the same guest scan of each distribution.
pub(crate) fn get_terminal_session_attributions_impl(
    claude_session_max_age_hours: Option<u64>,
    codex_session_max_age_hours: Option<u64>,
    grok_session_max_age_hours: Option<u64>,
    state: &AppState,
    observation: GuestObservation,
) -> Result<HashMap<String, TerminalSessionAttribution>, String> {
    get_terminal_session_attributions_scoped(
        claude_session_max_age_hours,
        codex_session_max_age_hours,
        grok_session_max_age_hours,
        state,
        observation,
        None,
    )
}

pub(crate) fn get_terminal_session_attributions_scoped(
    claude_session_max_age_hours: Option<u64>,
    codex_session_max_age_hours: Option<u64>,
    grok_session_max_age_hours: Option<u64>,
    state: &AppState,
    observation: GuestObservation,
    selected: Option<&HashSet<String>>,
) -> Result<HashMap<String, TerminalSessionAttribution>, String> {
    // A reused guest view may predate the capture; only the checkpoint's own
    // observation may vouch for NoAgent in its receipt.
    let receipt_capture = if observation.is_reusable() || selected.is_some() {
        None
    } else {
        crate::session_checkpoint::receipt::collection_token(state)
    };
    // Capture generations before provider I/O. A terminal can be closed and
    // recreated under the same id while those lookups run; the second catalog
    // snapshot below rejects any result that crossed that boundary.
    let terminals: HashMap<String, u64> = state
        .pty_handles
        .lock_or_err()?
        .iter()
        .filter(|(id, _)| selected.is_none_or(|ids| ids.contains(*id)))
        .map(|(terminal_id, handle)| (terminal_id.clone(), handle.terminal_generation()))
        .collect();
    // Each provider owns a bounded WSL wait. Run the three independent
    // lookups together so the command consumes one probe budget rather than
    // serially multiplying it past the five-second window-close deadline.
    // They share one guest scan per distribution (ADR-0335).
    let lookup = || {
        collect_provider_session_lookups(
            || {
                super::claude_session::get_claude_session_lookup_scoped(
                    claude_session_max_age_hours,
                    state,
                    observation,
                    selected,
                )
            },
            || {
                super::codex_session::get_codex_session_lookup_scoped(
                    codex_session_max_age_hours,
                    state,
                    observation,
                    selected,
                )
                .map_err(|error| error.to_string())
            },
            || {
                super::grok_session::get_grok_session_lookup_scoped(
                    grok_session_max_age_hours,
                    state,
                    observation,
                    selected,
                )
            },
        )
    };
    #[cfg(windows)]
    let ((claude, codex, grok), guest) = std::thread::scope(|scope| {
        let ids = terminals.keys().cloned().collect();
        let guest = (selected.is_none() && !observation.is_reusable()).then(|| {
            scope.spawn(move || {
                let started = std::time::Instant::now();
                (crate::wsl_liveness::observe_selected(state, &ids), started)
            })
        });
        let result = lookup();
        let guest = guest
            .map(|task| task.join())
            .transpose()
            .map_err(|_| "WSL control liveness observer panicked".to_string())?;
        result.map(|lookups| (lookups, guest))
    })?;
    #[cfg(not(windows))]
    let (claude, codex, grok) = lookup()?;
    #[cfg(not(windows))]
    let guest: Option<(crate::wsl_liveness::WslLivenessSnapshot, std::time::Instant)> = None;
    let observed_handles = state
        .pty_handles
        .lock_or_err()?
        .iter()
        .filter(|(id, _)| selected.is_none_or(|ids| ids.contains(*id)))
        .map(|(id, handle)| (id.clone(), handle.clone()))
        .collect();
    let liveness = liveness::collect(
        &observed_handles,
        [&claude, &codex, &grok],
        guest
            .as_ref()
            .map(|(snapshot, started)| (snapshot, started.elapsed())),
        || crate::process_tree::session_processes(state, observation).unwrap_or_default(),
    );
    let observations: Vec<(String, u64, PtyAppLiveness)> = terminals
        .into_iter()
        .map(|(terminal_id, generation)| {
            let observed = liveness
                .get(&terminal_id)
                .copied()
                .unwrap_or(PtyAppLiveness::Unknown);
            (terminal_id, generation, observed)
        })
        .collect();
    let current_handles = state.pty_handles.lock_or_err()?.clone();

    let mut attributions = observations
        .into_iter()
        .map(|(terminal_id, generation, liveness)| {
            let attribution = liveness::classify_lookups(
                generation,
                &terminal_id,
                [&claude, &codex, &grok],
                liveness,
            );
            let attribution = apply_fresh(attribution, codex.fresh_sessions.get(&terminal_id));
            let attribution = require_current_generation(
                attribution,
                current_handles
                    .get(&terminal_id)
                    .map(|handle| handle.terminal_generation()),
            );
            let attribution = match current_handles.get(&terminal_id) {
                Some(handle) => apply_unconsumed_restore(
                    attribution,
                    handle,
                    codex.codex_restore.get(&terminal_id).copied(),
                ),
                None => attribution,
            };
            (terminal_id, attribution)
        })
        .collect();
    reject_duplicate_restore_checkpoints(&mut attributions, &current_handles);
    if let Some(token) = receipt_capture {
        for (id, attribution) in &attributions {
            if attribution.state == SessionAttributionState::NoAgent {
                crate::session_checkpoint::receipt::remember_no_agent(
                    state,
                    &token,
                    id,
                    attribution.generation,
                );
            }
        }
    }
    Ok(attributions)
}

fn apply_fresh(
    mut attribution: TerminalSessionAttribution,
    fresh: Option<&String>,
) -> TerminalSessionAttribution {
    if attribution.state == SessionAttributionState::Identified
        && attribution.provider == Some("codex")
        && fresh.is_some()
        && attribution.session_id.as_ref() == fresh
    {
        attribution.state = SessionAttributionState::Fresh;
    }
    attribution
}

#[cfg(test)]
mod tests;

#[cfg(all(test, windows))]
mod live_wsl_tests;

#[cfg(all(test, windows))]
mod live_wsl_load_tests;

#[cfg(all(test, windows))]
mod live_native_tests;
