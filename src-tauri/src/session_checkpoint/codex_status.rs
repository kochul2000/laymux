//! Short-lived proof owned by an explicit close/update checkpoint.
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Instant;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CodexStatusProcess {
    pub pid: u32,
    pub started_at: u64,
    pub distro: Option<String>,
    pub codex_home: PathBuf,
    pub sqlite_home: PathBuf,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CodexStatusStep {
    Interrupt,
    Dismiss,
    Clear,
    TypeStatus,
    Submit,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum CodexHookBinding {
    Title(crate::agent_hooks::title::TitleBinding),
    Process(Option<crate::agent_hooks::title::TitleBinding>),
}

#[derive(Clone, Debug)]
pub(crate) struct CodexStatusTarget {
    pub io: Arc<Mutex<()>>,
    pub generation: u64,
    pub process: CodexStatusProcess,
    pub original_cols: u16,
    pub original_rows: u16,
    pub resized: bool,
    pub escape_sent: bool,
    pub clear_batches: u16,
    pub next_step: Option<CodexStatusStep>,
    pub output_start: Option<u64>,
    /// Only a newer Session tab may supply evidence after leaving Overview.
    pub moved_to_session: bool,
    pub proof: Option<(String, bool)>,
    pub hook_binding: Option<CodexHookBinding>,
    /// The live title captured alongside the current `/status` screen.
    pub status_title: Option<crate::agent_hooks::title::TitleBinding>,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DiscoveryFailure {
    pub reason: String,
    /// Distinguish a known Codex TUI from an unavailable process inventory.
    pub confirmed_codex: bool,
}

pub(crate) struct CodexStatusCheckpoint {
    pub token: String,
    pub deadline: Instant,
    /// Acquisition is bounded; verified evidence then lives with the fence
    /// through persistence and exit cleanup (ADR-0366).
    pub sealed: bool,
    /// Partial evidence can be persisted but can never authorize teardown.
    pub partial: bool,
    pub discovery_failures: HashMap<String, DiscoveryFailure>,
    pub owns_fence: bool,
    pub allow_task_interrupt: bool,
    pub completed: bool,
    pub update_request_id: Option<u64>,
    pub targets: HashMap<String, CodexStatusTarget>,
}

impl CodexStatusCheckpoint {
    pub fn check(&self, token: &str) -> Result<(), String> {
        if self.token != token || (!self.sealed && Instant::now() >= self.deadline) {
            return Err("Codex status checkpoint expired or was cancelled".into());
        }
        Ok(())
    }

    pub fn check_acquisition(&self, token: &str) -> Result<(), String> {
        self.check(token)?;
        if self.sealed {
            return Err("Codex status acquisition is already sealed for saving".into());
        }
        Ok(())
    }
}
