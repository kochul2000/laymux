//! Close verification is authoritative per pane. Failed proofs cannot fall
//! back to an ordinary provider claim, a shell verdict or a pending resume.
use super::{AppState, GuestObservation, HashMap, ProviderSessionLookup};
use crate::commands::codex_session::verified_status_sessions;

pub(super) fn merge(
    state: &AppState,
    observation: GuestObservation,
    terminals: &mut HashMap<String, u64>,
    codex: &mut ProviderSessionLookup,
) -> Result<(), String> {
    for (id, verification) in verified_status_sessions(state, codex, observation)? {
        let generation = match verification {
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
            Ok((generation, _, _)) => Some(generation),
            Err(failure) => {
                tracing::warn!(terminal_id = %id, error = %failure.reason, "Codex checkpoint verification failed");
                failure.generation
            }
        };
        // Keep vanished targets in the barrier and retain the original provider
        // claims for collision detection. Failed lookups always yield Unknown.
        if let Some(generation) = generation {
            terminals.entry(id.clone()).or_insert(generation);
        }
        codex.failed_terminal_ids.insert(id);
    }
    Ok(())
}
