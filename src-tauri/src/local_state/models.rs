use crate::settings::{DockSetting, Workspace};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, PartialEq, schemars::JsonSchema, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalUiState {
    /// Display-only history, excluded from portable settings and live task policy.
    #[serde(default)]
    pub terminal_display_contexts: std::collections::BTreeMap<String, serde_json::Value>,
    pub active_workspace_id: Option<String>,
    pub file_viewer: Option<FileViewerRestore>,
}
#[derive(Clone, Debug, Default, PartialEq, schemars::JsonSchema, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileViewerRestore {
    pub open: bool,
    pub path: String,
    pub maximized: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttributionCoverage {
    pub terminal_id: String,
    pub state: String,
    pub generation: Option<u64>,
    pub provider: Option<String>,
    pub session_id: Option<String>,
    /// 미확인 상태에 딸린 `session_id`가 기록이 없는 빈 대화로만 관측됐다는 뜻이다.
    /// 이번 저장의 보존 판정에만 쓰고 DB에는 남기지 않는다.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub fresh_only: bool,
}

impl AttributionCoverage {
    pub(super) fn unresolved(&self) -> bool {
        matches!(self.state.as_str(), "unknown" | "activeButUnidentified")
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSessionSnapshot {
    /// Trusted, in-memory vetoes for this write. Never accept these from the
    /// webview, persist them, or use them to select a conversation.
    #[serde(skip)]
    pub(crate) live_codex_titles: std::collections::HashMap<String, String>,
    pub workspaces: Vec<Workspace>,
    pub docks: Vec<DockSetting>,
    #[serde(default)]
    pub workspace_display_order: Vec<String>,
    #[serde(default)]
    pub coverage: Vec<AttributionCoverage>,
    #[serde(default)]
    pub attribution_lookup_failed: bool,
    #[serde(default)]
    pub cwd_lookup_failed: bool,
    #[serde(default)]
    pub ui_state: LocalUiState,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointCommit {
    pub revision: u64,
    pub unresolved_terminal_ids: Vec<String>,
    pub needs_retry: bool,
    pub snapshot: LocalSessionSnapshot,
}
