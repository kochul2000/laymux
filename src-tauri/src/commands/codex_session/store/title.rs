use super::{parse_rollout_identity_checked, CodexSessionStore, ProbeFailure, RolloutIdentity};
use std::path::PathBuf;

impl CodexSessionStore {
    /// Only called for the current process domain's live, managed OSC identity.
    /// File age and CWD never select a conversation. Duplicate paths also fail.
    pub(in crate::commands::codex_session) fn session_for_live_title(
        &self,
        identity: &str,
    ) -> Result<Option<String>, ProbeFailure> {
        const COLLISION: ProbeFailure =
            ProbeFailure::Conflict("Codex title has multiple rollout candidates");
        let paths = self.rollout_matches(identity)?;
        if paths.len() > 1 {
            return Err(COLLISION);
        }
        // 네이티브 DB에는 파일명에 ID가 없는 롤아웃도 있다. 다른 ID 또는
        // 다른 경로가 같은 축약 제목에 대응하면 어떤 후보도 채택하지 않는다.
        let indexed = if let Some(state) = self.native_state()? {
            let indexed = (|| -> rusqlite::Result<_> {
                let mut query = state
                    .prepare("SELECT id, rollout_path FROM threads WHERE id GLOB ?1 LIMIT 2")?;
                let rows = query.query_map([format!("{identity}*")], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        PathBuf::from(row.get::<_, String>(1)?),
                    ))
                })?;
                rows.collect::<rusqlite::Result<Vec<_>>>()
            })()
            .map_err(|e| format!("failed to query Codex title: {e}"))?;
            if indexed.len() > 1 {
                return Err(COLLISION);
            }
            indexed.into_iter().next()
        } else {
            None
        };
        let (expected, path) = match (indexed, paths.into_iter().next()) {
            (Some((id, path)), candidate) => {
                if let Some(candidate) = candidate {
                    if candidate != path
                        && std::fs::canonicalize(candidate).map_err(|e| e.to_string())?
                            != std::fs::canonicalize(&path).map_err(|e| e.to_string())?
                    {
                        return Err(COLLISION);
                    }
                }
                (Some(id), path)
            }
            (None, Some(path)) => (None, path),
            (None, None) => return Ok(None),
        };
        match parse_rollout_identity_checked(&path, None)? {
            RolloutIdentity::TopLevel(id)
                if id.starts_with(identity) && expected.as_ref().is_none_or(|db| *db == id) =>
            {
                Ok(Some(id))
            }
            RolloutIdentity::Rejected => Ok(None),
            _ => Err(ProbeFailure::Conflict(
                "Codex rollout header conflicts with the title or index",
            )),
        }
    }
}
