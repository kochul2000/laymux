//! Update preparation observed by desktop and Remote (ADR-0264).
use super::{AppCloseState, UpdateManager, UpdateOperation, UpdateStatus};
use crate::{app_log::LIFECYCLE, lock_ext::MutexExt, state::AppState};
use serde::{Deserialize, Serialize};
use std::sync::atomic::Ordering;
use tauri::AppHandle;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
/// An update never interrupts terminals: the PTY daemon keeps every session
/// across the restart (ADR-0308), so only an explicit close runs the Ctrl+C
/// cleanup (ADR-0314).
pub enum PreparationStage {
    Handoff,
    Checkpoint,
    Caching,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExitProgress {
    pub stage: PreparationStage,
    pub completed: u64,
    pub total: Option<u64>,
    pub warning: Option<String>,
    /// PC와 Remote의 표시 전용 정보. 종료 진단의 터미널 ID와 입력 내용은 포함하지 않는다.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub activity: Option<PreparationActivity>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparationActivity {
    action: PreparationAction,
    #[serde(skip_serializing_if = "Option::is_none")]
    pane: Option<PreparationPane>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum PreparationAction {
    Observe,
    Recheck,
    Write,
    Partial,
    Outputs,
    Cleanup,
    Display,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PreparationPane {
    number: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    workspace: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dock: Option<DockPosition>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum DockPosition {
    Left,
    Right,
    Top,
    Bottom,
}

impl AppState {
    pub(crate) fn claim_app_close(&self, interrupt_terminals: bool) -> Result<(), String> {
        if let Err(error) = self.app_update.claim_close(interrupt_terminals) {
            tracing::warn!(target: LIFECYCLE, %error, "app close refused");
            return Err(error);
        }
        tracing::info!(target: LIFECYCLE, interrupt_terminals, "app close started");
        self.session_checkpoint
            .pane_creation_stopped
            .notify_waiters();
        Ok(())
    }
}

impl UpdateManager {
    pub(crate) fn is_closing(&self) -> bool {
        self.close.load(Ordering::Acquire) != AppCloseState::Open as u8
    }

    pub(crate) fn close_interrupts_terminals(&self) -> bool {
        self.close.load(Ordering::Acquire) == AppCloseState::InterruptTerminals as u8
    }

    pub fn cancel_close(&self) -> bool {
        self.close.swap(AppCloseState::Open as u8, Ordering::AcqRel) != AppCloseState::Open as u8
    }

    pub(super) fn claim_close(&self, interrupt_terminals: bool) -> Result<(), String> {
        let status = self.status.lock_or_err()?;
        if matches!(
            status.operation,
            UpdateOperation::Downloading | UpdateOperation::Preparing | UpdateOperation::Installing
        ) {
            return Err("an update is already running".into());
        }
        let close = if interrupt_terminals {
            AppCloseState::InterruptTerminals
        } else {
            AppCloseState::PreserveTerminals
        };
        self.close
            .compare_exchange(
                AppCloseState::Open as u8,
                close as u8,
                Ordering::AcqRel,
                Ordering::Acquire,
            )
            .map_err(|_| "an app close is already running")?;
        Ok(())
    }

    pub(super) fn mark_preparing(&self) -> Result<UpdateStatus, String> {
        let mut status = self.status.lock_or_err()?;
        status.operation = UpdateOperation::Preparing;
        // The live owner set is authoritative only after the input drain.
        status.preparation = None;
        Ok(status.clone())
    }

    /// 진단 파일용 마지막 준비 상태 (ADR-0411). 워크스페이스 이름과 경고 문구 같은
    /// 표시 문자열은 싣지 않는다.
    pub(crate) fn preparation_diagnostic(&self) -> Option<serde_json::Value> {
        let status = self.status.lock_or_err().ok()?;
        let progress = status.preparation.as_ref()?;
        Some(serde_json::json!({
            "stage": progress.stage,
            "completed": progress.completed,
            "total": progress.total,
            "action": progress.activity.as_ref().map(|activity| activity.action),
        }))
    }

    fn report_preparation(&self, mut progress: ExitProgress) -> Result<UpdateStatus, String> {
        let mut status = self.status.lock_or_err()?;
        if status.operation != UpdateOperation::Preparing {
            return Err("update preparation is not active".into());
        }
        if let Some(previous) = &status.preparation {
            if progress.stage < previous.stage
                || (previous.stage == PreparationStage::Handoff
                    && progress.stage != PreparationStage::Handoff)
            {
                return Err("stale update preparation progress".into());
            }
            if progress.warning.is_none() {
                progress.warning = previous.warning.clone();
            }
        }
        status.preparation = Some(progress);
        Ok(status.clone())
    }
}

pub(crate) fn begin_scope(
    app: &AppHandle,
    state: &AppState,
    daemon_handoff: bool,
) -> Result<(), String> {
    let status = state.app_update.report_preparation(ExitProgress {
        stage: if daemon_handoff {
            PreparationStage::Handoff
        } else {
            PreparationStage::Checkpoint
        },
        completed: 0,
        total: None,
        warning: None,
        activity: None,
    })?;
    super::publish(app, &status);
    Ok(())
}

pub fn report(
    app: &AppHandle,
    state: &AppState,
    request_id: u64,
    progress: ExitProgress,
) -> Result<(), String> {
    if !state.session_checkpoint.has_pending_request(request_id)? {
        return Err("update preparation request expired".into());
    }
    let status = state.app_update.report_preparation(progress)?;
    super::publish(app, &status);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn preparation_preserves_the_legacy_wire_shape_without_activity() {
        let legacy = json!({
            "stage": "checkpoint", "completed": 0, "total": null, "warning": null,
        });
        let progress: ExitProgress = serde_json::from_value(legacy.clone()).unwrap();
        assert_eq!(serde_json::to_value(progress).unwrap(), legacy);
    }

    #[test]
    fn preparation_shares_only_display_fields_and_clears_the_previous_pane() {
        let manager = UpdateManager::default();
        manager.mark_preparing().unwrap();
        for (activity, expected) in [
            (
                json!({
                    "action": "outputs", "draft": "private",
                    "pane": {"number": 2, "workspace": "개발", "terminalId": "private"},
                }),
                json!({"action": "outputs", "pane": {"number": 2, "workspace": "개발"}}),
            ),
            (
                json!({"action": "outputs", "pane": {"number": 1, "dock": "bottom"}}),
                json!({"action": "outputs", "pane": {"number": 1, "dock": "bottom"}}),
            ),
            (
                json!({"action": "display", "pane": null}),
                json!({"action": "display"}),
            ),
        ] {
            let progress = serde_json::from_value(json!({
                "stage": "handoff", "completed": 1, "total": 3, "activity": activity,
            }))
            .unwrap();
            manager.report_preparation(progress).unwrap();
            let snapshot = serde_json::to_value(manager.snapshot().unwrap()).unwrap();
            assert_eq!(snapshot["preparation"]["activity"], expected);
        }
    }

    #[test]
    fn preparation_diagnostic_keeps_the_step_without_display_text() {
        let manager = UpdateManager::default();
        assert_eq!(manager.preparation_diagnostic(), None);
        manager.mark_preparing().unwrap();
        let progress = serde_json::from_value(json!({
            "stage": "handoff", "completed": 2, "total": 9, "warning": "비공개 경고",
            "activity": {"action": "outputs", "pane": {"number": 2, "workspace": "비공개 작업"}},
        }))
        .unwrap();
        manager.report_preparation(progress).unwrap();
        assert_eq!(
            manager.preparation_diagnostic(),
            Some(json!({"stage": "handoff", "completed": 2, "total": 9, "action": "outputs"}))
        );
    }

    #[test]
    fn close_keeps_the_first_confirmation_until_cancelled() {
        let manager = UpdateManager::default();
        manager.claim_close(false).unwrap();
        assert!(manager.is_closing());
        assert!(!manager.close_interrupts_terminals());
        assert!(manager.claim_close(true).is_err());
        assert!(!manager.close_interrupts_terminals());
        assert!(manager.cancel_close());
        manager.claim_close(true).unwrap();
        assert!(manager.close_interrupts_terminals());
        assert!(manager.cancel_close());
        assert!(!manager.close_interrupts_terminals());
    }

    #[test]
    fn preparation_waits_for_ownership_and_does_not_mix_handoff_with_disk_stages() {
        let manager = UpdateManager::default();
        assert!(manager.mark_preparing().unwrap().preparation.is_none());
        let mut progress = ExitProgress {
            stage: PreparationStage::Handoff,
            completed: 0,
            total: None,
            warning: None,
            activity: None,
        };
        let status = manager.report_preparation(progress.clone()).unwrap();
        assert_eq!(
            serde_json::to_value(status).unwrap()["preparation"]["stage"],
            "handoff"
        );
        progress.stage = PreparationStage::Caching;
        assert!(manager.report_preparation(progress).is_err());
        assert_eq!(
            manager
                .mark_installing()
                .unwrap()
                .preparation
                .unwrap()
                .stage,
            PreparationStage::Handoff
        );
    }

    #[test]
    fn preparation_reports_real_stage_and_survives_failure() {
        let manager = UpdateManager::default();
        manager.mark_preparing().unwrap();
        let progress = ExitProgress {
            stage: PreparationStage::Caching,
            completed: 300,
            total: Some(700),
            warning: None,
            activity: None,
        };
        let status = manager.report_preparation(progress.clone()).unwrap();
        let json = serde_json::to_value(&status).unwrap();
        assert_eq!(json["operation"], "preparing");
        assert_eq!(json["preparation"]["completed"], 300);
        assert_eq!(json["preparation"]["total"], 700);
        assert!(manager.claim_close(false).is_err());
        manager.fail_operation("cache failed".into()).unwrap();
        assert_eq!(
            manager.snapshot().unwrap().preparation,
            Some(progress.clone())
        );
        assert!(manager.report_preparation(progress).is_err());
        assert!(manager.claim_close(false).is_ok());
    }
}
