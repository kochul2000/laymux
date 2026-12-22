use std::collections::HashMap;
use std::path::PathBuf;

use super::{collect_rollout_paths_checked, CodexSessionStore};
use crate::constants::CODEX_SESSION_DIRECTORY_DEPTH;

/// 표시 요청 하나가 소유한다. 다른 조회, 저장, 종료 검증으로 목록을 넘기지 않는다.
#[derive(Default)]
pub(in crate::commands::codex_session) struct DisplayStores(HashMap<PathBuf, CodexSessionStore>);

impl DisplayStores {
    pub(in crate::commands::codex_session) fn guest(
        &mut self,
        home: PathBuf,
    ) -> &CodexSessionStore {
        self.0
            .entry(home)
            .or_insert_with_key(|path| CodexSessionStore {
                display_paths: Some(Default::default()),
                ..CodexSessionStore::for_guest(path.clone())
            })
    }
}

impl CodexSessionStore {
    pub(super) fn rollout_matches(&self, identity: &str) -> Result<Vec<PathBuf>, String> {
        let collect = |needle: &str| {
            let mut paths = Vec::new();
            collect_rollout_paths_checked(
                &self.sessions_dir(),
                CODEX_SESSION_DIRECTORY_DEPTH,
                needle,
                &mut paths,
            )?;
            Ok(paths)
        };
        let Some(cache) = &self.display_paths else {
            return collect(identity);
        };
        // 빈 검색어는 모든 rollout 이름과 일치한다. 헤더와 내용은 매번 다시 검증한다.
        let paths = cache
            .get_or_init(|| collect(""))
            .as_ref()
            .map_err(Clone::clone)?;
        Ok(paths
            .iter()
            .filter(|path| {
                path.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|name| name.contains(identity))
            })
            .cloned()
            .collect())
    }
}
