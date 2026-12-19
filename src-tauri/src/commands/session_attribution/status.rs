//! Close verification is authoritative per pane. Failed proofs cannot fall
//! back to an ordinary provider claim, a shell verdict or a pending resume.
use super::{AppState, GuestObservation, HashMap, HashSet, ProviderSessionLookup};
use crate::commands::codex_session::verified_status_sessions;

pub(super) fn merge(
    state: &AppState,
    observation: GuestObservation,
    terminals: &mut HashMap<String, u64>,
    codex: &mut ProviderSessionLookup,
) -> Result<HashSet<String>, String> {
    let mut unverified_codex = HashSet::new();
    for (id, verification) in verified_status_sessions(state, codex, observation)? {
        let (generation, confirmed_codex) = match verification {
            Ok((generation, session_id, fresh)) if terminals.get(&id) == Some(&generation) => {
                codex
                    .attributions
                    .insert(id.clone(), Some(session_id.clone()));
                codex.failed_terminal_ids.remove(&id);
                if fresh {
                    codex.fresh_sessions.insert(id, session_id);
                } else {
                    codex.fresh_sessions.remove(&id);
                }
                continue;
            }
            Ok((generation, _, _)) => (Some(generation), true),
            Err(failure) => {
                tracing::warn!(terminal_id = %id, error = %failure.reason, "Codex checkpoint verification failed");
                (failure.generation, failure.confirmed_codex)
            }
        };
        // Keep vanished targets in the barrier and retain the original provider
        // claims for collision detection. Failed lookups always yield Unknown.
        if let Some(generation) = generation {
            terminals.entry(id.clone()).or_insert(generation);
        }
        if confirmed_codex {
            unverified_codex.insert(id.clone());
        }
        codex.failed_terminal_ids.insert(id);
    }
    Ok(unverified_codex)
}

/// The Codex process observed at discovery may have yielded the same PTY
/// to another provider. Do not restore either side of a conflicting handoff.
pub(super) fn constrain_failed_codex(
    verdict: &mut super::TerminalSessionAttribution,
    id: &str,
    live: super::PtyAppLiveness,
    claude: &ProviderSessionLookup,
    grok: &ProviderSessionLookup,
) {
    use super::PtyAppLiveness::{Ambiguous, Running};
    if claude.attributions.contains_key(id)
        || grok.attributions.contains_key(id)
        || matches!(live, Running("Claude" | "Grok") | Ambiguous)
    {
        verdict.state = super::SessionAttributionState::ActiveButUnidentified;
        verdict.provider = None;
    } else {
        verdict.provider = Some("codex");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::session_attribution::{unknown_attribution, SessionAttributionState};
    use crate::process_tree::PtyAppLiveness::{Ambiguous, Running, Unknown};

    #[test]
    fn failed_codex_verification_cannot_resurrect_codex_after_a_provider_handover() {
        for (provider, live, conflict) in [
            (Some("claude"), Unknown, true),
            (Some("grok"), Running("Codex"), true),
            (None, Running("Claude"), true),
            (None, Running("Grok"), true),
            (None, Ambiguous, true),
            (None, Running("Codex"), false),
            (None, Unknown, false),
        ] {
            let mut claude = ProviderSessionLookup::default();
            let mut grok = ProviderSessionLookup::default();
            if let Some(provider) = provider {
                let next = if provider == "claude" {
                    &mut claude
                } else {
                    &mut grok
                };
                next.attributions.insert("pane".into(), Some("next".into()));
            }
            let mut verdict = unknown_attribution(3);
            constrain_failed_codex(&mut verdict, "pane", live, &claude, &grok);
            assert_eq!(verdict.generation, 3);
            assert_eq!(verdict.session_id, None);
            if conflict {
                assert_eq!(
                    verdict.state,
                    SessionAttributionState::ActiveButUnidentified
                );
                assert_eq!(verdict.provider, None);
            } else {
                assert_eq!(verdict.state, SessionAttributionState::Unknown);
                assert_eq!(verdict.provider, Some("codex"));
            }
        }
    }
}
