//! 명시적 종료의 입력 차단과 저장 완료 확인. 에이전트 화면에 입력하지 않는다.
use crate::lock_ext::MutexExt;
use crate::state::AppState;
use std::sync::Arc;
use tauri::State;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloseCheckpoint {
    token: String,
    reused_checkpoint: bool,
}

#[tauri::command]
pub async fn begin_close_checkpoint(
    committed_receipt_token: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<CloseCheckpoint, String> {
    begin(&state, committed_receipt_token).await
}

async fn begin(state: &Arc<AppState>, receipt: Option<String>) -> Result<CloseCheckpoint, String> {
    let runtime = &state.session_checkpoint;
    let token = uuid::Uuid::new_v4().to_string();
    {
        let mut active = runtime.close_token.lock_or_err()?;
        if active.is_some() {
            return Err("A close checkpoint is already active".into());
        }
        *active = Some(token.clone());
    }
    if let Err(error) = runtime.begin_finalization_and_drain(state).await {
        runtime.close_token.lock_or_err()?.take();
        return Err(error);
    }
    // 파일이나 DB를 확인하지 못하면 일반 저장 절차를 다시 수행한다.
    let reused_checkpoint = if let Some(receipt) = receipt {
        let state = Arc::clone(state);
        tauri::async_runtime::spawn_blocking(move || {
            crate::session_checkpoint::receipt::reusable(&state, &receipt).unwrap_or(false)
        })
        .await
        .unwrap_or(false)
    } else {
        false
    };
    Ok(CloseCheckpoint {
        token,
        reused_checkpoint,
    })
}

#[tauri::command]
pub fn finish_close_checkpoint(
    token: String,
    committed: bool,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    finish(&state, &token, committed)
}

fn finish(state: &AppState, token: &str, committed: bool) -> Result<(), String> {
    let runtime = &state.session_checkpoint;
    let mut active = runtime.close_token.lock_or_err()?;
    if active.as_deref() != Some(token) {
        return Err("Stale close checkpoint".into());
    }
    active.take();
    if !runtime.is_finalizing() {
        return Err("Close checkpoint lost its input fence".into());
    }
    if committed {
        runtime.commit_close_checkpoint();
    } else {
        runtime.cancel_finalization();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn failed_close_releases_input_and_only_current_save_can_allow_cleanup() {
        let state = Arc::new(AppState::new());
        let runtime = &state.session_checkpoint;
        let first = begin(&state, None).await.unwrap();
        assert!(!first.reused_checkpoint);
        assert!(runtime.ensure_mutations_allowed().is_err());
        assert!(!runtime.close_cleanup_allowed());
        assert!(begin(&state, None).await.is_err());
        finish(&state, &first.token, false).unwrap();
        assert!(runtime.ensure_mutations_allowed().is_ok());
        let next = begin(&state, Some("obsolete".into())).await.unwrap();
        assert!(!next.reused_checkpoint);
        assert!(finish(&state, &first.token, true).is_err());
        assert!(!runtime.close_cleanup_allowed());
        finish(&state, &next.token, true).unwrap();
        assert!(runtime.close_cleanup_allowed());
        assert!(runtime.ensure_mutations_allowed().is_err());
        assert!(finish(&state, &next.token, false).is_err());
        runtime.cancel_finalization();
        assert!(!runtime.close_cleanup_allowed());
    }

    #[tokio::test]
    async fn close_cannot_release_an_update_fence() {
        let state = Arc::new(AppState::new());
        let runtime = &state.session_checkpoint;
        runtime.begin_finalization_for_test().unwrap();
        assert!(begin(&state, None).await.is_err());
        assert!(runtime.is_finalizing());
        assert!(runtime.close_token.lock().unwrap().is_none());
    }
}
