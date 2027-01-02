//! 명시적 종료의 입력 차단과 저장 완료 확인. 에이전트 화면에 입력하지 않는다.
use crate::lock_ext::MutexExt;
use crate::state::AppState;
use std::sync::Arc;
use std::time::Duration;
use tauri::State;

const RECEIPT_CHECK_TIMEOUT: Duration = Duration::from_secs(2);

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
        let check = tauri::async_runtime::spawn_blocking(move || {
            crate::session_checkpoint::receipt::reusable(&state, &receipt).unwrap_or(false)
        });
        // WSL 파일 조회는 기한 뒤에도 끝날 수 있다. 작업은 읽기만 하고,
        // 입력 차단과 저장 승인은 이 요청의 finish에서만 변경한다.
        matches!(
            tokio::time::timeout(RECEIPT_CHECK_TIMEOUT, check).await,
            Ok(Ok(true))
        )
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
    async fn observing_and_finalizing_never_write_to_the_pty() {
        let state = Arc::new(AppState::new());
        let id = "terminal-idle";
        let handle =
            crate::pty::PtyHandle::from_test_writer_for_generation(Box::new(std::io::sink()), 1);
        let before = handle.checkpoint_input_revision();
        state
            .pty_handles
            .lock()
            .unwrap()
            .insert(id.into(), handle.clone());
        let close = begin(&state, None).await.unwrap();
        for _ in 0..2 {
            let observations = crate::commands::get_terminal_session_attributions_scoped(
                None,
                None,
                None,
                &state,
                crate::wsl_probe::snapshot::GuestObservation::starting_now(),
                None,
            )
            .unwrap();
            assert_eq!(observations[id].generation, 1);
        }
        finish(&state, &close.token, true).unwrap();
        assert_eq!(handle.checkpoint_input_revision(), before);
    }

    #[tokio::test(start_paused = true)]
    async fn stalled_receipt_falls_back_without_releasing_the_close_fence() {
        let state = Arc::new(AppState::new());
        let runtime = &state.session_checkpoint;
        let (locked, ready) = std::sync::mpsc::channel();
        let (release, wait) = std::sync::mpsc::channel();
        let blocked = Arc::clone(&state);
        let holder = std::thread::spawn(move || {
            let _guard = blocked.session_checkpoint.receipts.lock().unwrap();
            locked.send(()).unwrap();
            let _ = wait.recv();
        });
        ready.recv().unwrap();
        let close =
            tokio::time::timeout(Duration::from_secs(3), begin(&state, Some("slow".into())))
                .await
                .expect("저장 증거 확인이 멈춰도 일반 저장으로 전환해야 한다")
                .unwrap();
        assert!(!close.reused_checkpoint);
        assert!(!runtime.close_cleanup_allowed());
        assert!(runtime.ensure_mutations_allowed().is_err());
        finish(&state, &close.token, false).unwrap();
        let next = begin(&state, None).await.unwrap();
        release.send(()).unwrap();
        holder.join().unwrap();
        // 이전 조회의 AppState 참조가 사라질 때까지 기다린 뒤 새 요청을 확인한다.
        tokio::time::resume();
        tokio::time::timeout(Duration::from_secs(3), async {
            while Arc::strong_count(&state) > 1 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert!(runtime.ensure_mutations_allowed().is_err());
        assert!(!runtime.close_cleanup_allowed());
        finish(&state, &next.token, false).unwrap();
    }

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
