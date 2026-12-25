//! Coalesced identity changes and partial commits; the checkpoint owns recovery.
use std::sync::atomic::{AtomicU64, Ordering};

#[derive(Default)]
pub(crate) struct CheckpointHints {
    revision: AtomicU64,
    retry_revision: AtomicU64,
    pub(super) changed: tokio::sync::Notify,
}

impl CheckpointHints {
    pub(crate) fn request(&self) {
        self.revision.fetch_add(1, Ordering::AcqRel);
        self.changed.notify_one();
    }

    pub(crate) fn revision(&self) -> u64 {
        self.revision.load(Ordering::Acquire)
    }
    /// A partial commit wakes recovery without resetting identity backoff.
    pub(crate) fn request_retry(&self) {
        self.retry_revision.fetch_add(1, Ordering::AcqRel);
        self.changed.notify_one();
    }

    fn retry_revision(&self) -> u64 {
        self.retry_revision.load(Ordering::Acquire)
    }
}

use std::time::Duration;
struct Timing {
    settle: Duration,
    retry: Duration,
    watchdog: Duration,
}
impl Default for Timing {
    fn default() -> Self {
        Self {
            settle: Duration::from_millis(500),
            retry: Duration::from_secs(1),
            watchdog: super::CHECKPOINT_WATCHDOG_INTERVAL,
        }
    }
}
impl Timing {
    /// 확인되지 않은 저장을 다시 시도하기까지의 간격. 두 배씩 늘어 watchdog 주기에
    /// 수렴한다. 풀리지 않는 pane이 있어도 조회 빈도는 평소의 watchdog보다 높아지지
    /// 않는다. 대화 변경 힌트가 오면 호출자가 횟수를 0으로 되돌린다.
    fn retry_delay(&self, attempts: u32) -> Duration {
        self.retry
            .saturating_mul(1u32.checked_shl(attempts).unwrap_or(u32::MAX))
            .min(self.watchdog)
    }
}
async fn run<F, Fut>(
    hints: &CheckpointHints,
    finalizing: impl Fn() -> bool,
    mut checkpoint: F,
    timing: Timing,
) where
    F: FnMut(&'static str) -> Fut,
    Fut: std::future::Future<Output = Result<bool, String>>,
{
    let mut saved_revision = 0;
    let mut saved_retry_revision = 0;
    let mut observed_revision = 0;
    let mut retry: Option<tokio::time::Instant> = None;
    let mut attempts = 0u32;
    loop {
        let deadline = retry.unwrap_or_else(|| tokio::time::Instant::now() + timing.watchdog);
        let hinted = tokio::select! {
            _=hints.changed.notified()=>true,
            _=tokio::time::sleep_until(deadline)=>false,
        };
        if hinted && hints.revision() != observed_revision {
            tokio::time::sleep(timing.settle).await;
        }
        let revision = hints.revision();
        let retry_revision = hints.retry_revision();
        let identity_changed = revision != observed_revision;
        if identity_changed {
            attempts = 0;
            observed_revision = revision;
        }
        if hinted && !identity_changed {
            if retry.is_some_and(|deadline| tokio::time::Instant::now() < deadline) {
                // The retry's own partial commit must not bypass or postpone its deadline.
                continue;
            }
            if retry.is_none() {
                if revision == saved_revision && retry_revision == saved_retry_revision {
                    continue;
                }
                if retry_revision != saved_retry_revision {
                    // The UI already attempted a partial checkpoint; recover after the first delay.
                    retry = Some(tokio::time::Instant::now() + timing.retry);
                    attempts = 1;
                    continue;
                }
            }
        }
        if finalizing() {
            retry = Some(tokio::time::Instant::now() + timing.retry);
            continue;
        }
        let reason = if hinted || retry.is_some() {
            "completion"
        } else {
            "watchdog"
        };
        let confirmed = match checkpoint(reason).await {
            Ok(confirmed) => confirmed,
            Err(error) => {
                tracing::warn!(%error,reason,"background session checkpoint failed");
                false
            }
        };
        if confirmed {
            saved_revision = revision;
            // Consume only hints observed before the save; a later partial commit stays pending.
            saved_retry_revision = retry_revision;
            retry = None;
            attempts = 0;
        } else {
            retry = Some(tokio::time::Instant::now() + timing.retry_delay(attempts));
            attempts = attempts.saturating_add(1);
        }
    }
}
pub(super) fn start(app: tauri::AppHandle, state: std::sync::Arc<crate::state::AppState>) {
    tauri::async_runtime::spawn(async move {
        run(
            &state.session_checkpoint.hints,
            || state.session_checkpoint.is_finalizing(),
            |reason| {
                let app = app.clone();
                let state = state.clone();
                async move {
                    let commit =
                        super::request_frontend_checkpoint(&app, &state, reason, false).await?;
                    tauri::async_runtime::spawn_blocking(move || {
                        let store = crate::local_state::LocalStateStore::new(
                            crate::local_state::state_path().map_err(String::from)?,
                        );
                        store
                            .checkpoint_needs_retry(commit)
                            .map(|retry| !retry)
                            .map_err(String::from)
                    })
                    .await
                    .map_err(|e| e.to_string())?
                }
            },
            Timing::default(),
        )
        .await;
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::FutureExt;

    #[tokio::test]
    async fn a_frontend_partial_commit_wakes_recovery_without_an_identity_hint() {
        use std::sync::{atomic::AtomicUsize, Arc};
        let temp = tempfile::tempdir().unwrap();
        let store = crate::local_state::LocalStateStore::new(temp.path().join("state.db"));
        let settings = crate::settings::Settings::default();
        let mut snapshot = crate::local_state::LocalSessionSnapshot {
            workspaces: settings.workspaces,
            docks: settings.docks,
            ..Default::default()
        };
        let pane_id = snapshot.workspaces[0].panes[0].id.clone();
        snapshot.coverage=serde_json::from_value(serde_json::json!([{"terminalId":format!("terminal-{pane_id}"),"generation":7,"provider":"codex","state":"unknown"}])).unwrap();
        let hints = Arc::new(CheckpointHints::default());
        let partial =
            crate::commands::save_session_checkpoint_with_store(&snapshot, &store, &hints).unwrap();
        assert!(partial.needs_retry);
        let calls = Arc::new(AtomicUsize::new(0));
        let worker_calls = calls.clone();
        let worker_hints = hints.clone();
        let worker_store = store.clone();
        let worker = tokio::spawn(async move {
            run(
                &worker_hints,
                || false,
                |_| {
                    snapshot.coverage[0].state = "identified".into();
                    snapshot.coverage[0].session_id = Some("recovered-conversation".into());
                    snapshot.workspaces[0].panes[0].content_views_mut()[0].extra
                        ["lastCodexSession"] = "recovered-conversation".into();
                    let commit = crate::commands::save_session_checkpoint_with_store(
                        &snapshot,
                        &worker_store,
                        &worker_hints,
                    )
                    .unwrap();
                    let confirmed = !worker_store
                        .checkpoint_needs_retry(commit.revision)
                        .unwrap();
                    worker_calls.fetch_add(1, Ordering::SeqCst);
                    async move { Ok(confirmed) }
                },
                Timing {
                    settle: Duration::from_millis(1),
                    retry: Duration::from_millis(2),
                    watchdog: Duration::from_secs(300),
                },
            )
            .await;
        });
        tokio::time::timeout(Duration::from_secs(1), async {
            while calls.load(Ordering::SeqCst) == 0 {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        })
        .await
        .expect("UI partial commit must wake recovery before watchdog");
        assert_eq!(
            store.load_session().unwrap().unwrap().workspaces[0].panes[0].content_views()[0]
                .1
                .extra["lastCodexSession"],
            "recovered-conversation"
        );
        worker.abort();
    }

    #[tokio::test]
    async fn a_partial_notification_after_confirmation_is_not_consumed_with_that_confirmation() {
        use std::sync::{atomic::AtomicUsize, Arc};
        let hints = Arc::new(CheckpointHints::default());
        let calls = Arc::new(AtomicUsize::new(0));
        let worker_hints = hints.clone();
        let worker_calls = calls.clone();
        let worker = tokio::spawn(async move {
            run(
                &worker_hints,
                || false,
                |_| {
                    if worker_calls.fetch_add(1, Ordering::SeqCst) == 0 {
                        worker_hints.request_retry();
                    }
                    async { Ok(true) }
                },
                Timing {
                    settle: Duration::from_millis(1),
                    retry: Duration::from_millis(2),
                    watchdog: Duration::from_secs(300),
                },
            )
            .await;
        });
        hints.request();
        tokio::time::timeout(Duration::from_secs(1), async {
            while calls.load(Ordering::SeqCst) < 2 {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        })
        .await
        .expect("a partial commit racing a confirmed read must remain pending");
        worker.abort();
    }

    #[tokio::test]
    async fn retry_commits_notify_without_resetting_or_bypassing_the_backoff() {
        use std::sync::Arc;
        let hints = Arc::new(CheckpointHints::default());
        let times = Arc::new(std::sync::Mutex::new(Vec::new()));
        let worker_hints = hints.clone();
        let worker_times = times.clone();
        let worker = tokio::spawn(async move {
            run(
                &worker_hints,
                || false,
                |_| {
                    let mut times = worker_times.lock().unwrap();
                    times.push(tokio::time::Instant::now());
                    let confirmed = times.len() >= 4;
                    if !confirmed {
                        worker_hints.request_retry();
                    }
                    async move { Ok(confirmed) }
                },
                Timing {
                    settle: Duration::from_millis(1),
                    retry: Duration::from_millis(20),
                    watchdog: Duration::from_secs(300),
                },
            )
            .await;
        });
        hints.request();
        tokio::time::timeout(Duration::from_secs(2), async {
            while times.lock().unwrap().len() < 4 {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        })
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(30)).await;
        let times = times.lock().unwrap();
        assert_eq!(times.len(), 4);
        for (pair, delay) in times.windows(2).zip([20, 40, 80]) {
            assert!(
                pair[1] - pair[0] >= Duration::from_millis(delay),
                "self notification must keep the retry deadline and exponential delay"
            );
        }
        worker.abort();
    }

    #[tokio::test]
    async fn database_partial_ack_recovers_an_unknown_pane_without_a_new_hint() {
        use crate::local_state::{LocalSessionSnapshot, LocalStateStore};
        use std::sync::{atomic::AtomicUsize, Arc};
        let temp = tempfile::tempdir().unwrap();
        let store = LocalStateStore::new(temp.path().join("state.db"));
        let settings = crate::settings::Settings::default();
        let mut snapshot = LocalSessionSnapshot {
            workspaces: settings.workspaces,
            docks: settings.docks,
            ..Default::default()
        };
        let pane_id = snapshot.workspaces[0].panes[0].id.clone();
        snapshot.workspaces[0].panes[0].content_views_mut()[0].extra["lastCodexSession"] =
            "previous-conversation".into();
        store.commit_session(&snapshot).unwrap();
        let hints = Arc::new(CheckpointHints::default());
        let calls = Arc::new(AtomicUsize::new(0));
        let worker_hints = hints.clone();
        let worker_calls = calls.clone();
        let worker_store = store.clone();
        let worker = tokio::spawn(async move {
            run(&worker_hints, || false, |_| {
                let partial = worker_calls.load(Ordering::SeqCst) == 0;
                snapshot.coverage = serde_json::from_value(serde_json::json!([{
                    "terminalId":format!("terminal-{pane_id}"), "state": if partial {"unknown"} else {"identified"},
                    "generation":3,"provider":"codex","sessionId":"latest-conversation"
                }])).unwrap();
                snapshot.workspaces[0].panes[0].content_views_mut()[0].extra["lastCodexSession"] = "latest-conversation".into();
                let commit = worker_store.commit_session(&snapshot).unwrap();
                let confirmed = !worker_store.checkpoint_needs_retry(commit.revision).unwrap();
                worker_calls.fetch_add(1, Ordering::SeqCst);
                async move { Ok(confirmed) }
            }, Timing { settle: Duration::from_millis(1), retry: Duration::from_millis(2), watchdog: Duration::from_secs(300) }).await;
        });
        hints.request();
        tokio::time::timeout(Duration::from_secs(1), async {
            while calls.load(Ordering::SeqCst) < 2 {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        })
        .await
        .unwrap();
        assert!(!store.checkpoint_needs_retry(2).unwrap());
        assert_eq!(
            store.load_session().unwrap().unwrap().workspaces[0].panes[0].content_views()[0]
                .1
                .extra["lastCodexSession"],
            "latest-conversation"
        );
        worker.abort();
    }

    #[test]
    fn hints_before_subscription_coalesce_and_changes_during_a_save_remain_pending() {
        let hints = CheckpointHints::default();
        for _ in 0..100 {
            hints.request();
        }
        assert!(hints.changed.notified().now_or_never().is_some());
        assert!(hints.changed.notified().now_or_never().is_none());
        let collecting_revision = hints.revision();
        hints.request();
        assert!(hints.revision() > collecting_revision);
        assert!(hints.changed.notified().now_or_never().is_some());
    }
    /// 풀리지 않는 pane 하나가 전체 귀속 조회를 짧은 간격으로 끝없이 반복시키지 않는다.
    #[tokio::test(start_paused = true)]
    async fn an_unresolved_checkpoint_widens_its_retry_to_the_watchdog_interval() {
        use std::sync::Arc;
        let hints = Arc::new(CheckpointHints::default());
        let times = Arc::new(std::sync::Mutex::new(Vec::new()));
        let worker_hints = hints.clone();
        let worker_times = times.clone();
        let worker = tokio::spawn(async move {
            run(
                &worker_hints,
                || false,
                |_| {
                    worker_times
                        .lock()
                        .unwrap()
                        .push(tokio::time::Instant::now());
                    // 미확정 pane이 남은 저장은 매번 부분 저장 알림을 낸다.
                    worker_hints.request_retry();
                    async { Ok(false) }
                },
                Timing::default(),
            )
            .await;
        });
        hints.request();
        tokio::time::sleep(Duration::from_secs(30 * 60)).await;
        worker.abort();
        let times = times.lock().unwrap();
        let gaps: Vec<u64> = times
            .windows(2)
            .map(|pair| (pair[1] - pair[0]).as_secs())
            .collect();
        assert_eq!(&gaps[..9], &[1, 2, 4, 8, 16, 32, 64, 128, 256], "{gaps:?}");
        let watchdog = Timing::default().watchdog.as_secs();
        assert!(gaps[9..].iter().all(|gap| *gap == watchdog), "{gaps:?}");
        // 30분 동안 30초 간격이면 60회를 넘는다.
        assert_eq!(times.len(), 14, "{gaps:?}");
    }

    /// 간격이 길어진 뒤에도 실제 대화 변경은 기다리지 않고 다시 확인한다.
    #[tokio::test(start_paused = true)]
    async fn an_identity_hint_during_a_long_backoff_checks_again_at_once() {
        use std::sync::{atomic::AtomicUsize, Arc};
        let hints = Arc::new(CheckpointHints::default());
        let calls = Arc::new(AtomicUsize::new(0));
        let worker_hints = hints.clone();
        let worker_calls = calls.clone();
        let worker = tokio::spawn(async move {
            run(
                &worker_hints,
                || false,
                |_| {
                    worker_calls.fetch_add(1, Ordering::SeqCst);
                    async { Ok(false) }
                },
                Timing::default(),
            )
            .await;
        });
        hints.request();
        // 0.5초에 첫 확인, 이후 간격이 5분까지 늘어난다. 600초 시점의 다음 확인은 811.5초다.
        tokio::time::sleep(Duration::from_secs(600)).await;
        let before = calls.load(Ordering::SeqCst);
        assert_eq!(before, 10);
        hints.request();
        // 정착 0.5초 뒤 한 번, 다시 1초·2초 간격으로 시작한다.
        tokio::time::sleep(Duration::from_secs(4)).await;
        assert_eq!(calls.load(Ordering::SeqCst) - before, 3);
        worker.abort();
    }

    #[tokio::test]
    async fn a_partial_success_retries_without_another_hint_and_stops_when_confirmed() {
        use std::sync::{atomic::AtomicUsize, Arc};
        let hints = Arc::new(CheckpointHints::default());
        let calls = Arc::new(AtomicUsize::new(0));
        let worker_hints = hints.clone();
        let worker_calls = calls.clone();
        let worker = tokio::spawn(async move {
            run(
                &worker_hints,
                || false,
                |_| {
                    let confirmed = worker_calls.fetch_add(1, Ordering::SeqCst) > 0;
                    async move { Ok(confirmed) }
                },
                Timing {
                    settle: Duration::from_millis(1),
                    retry: Duration::from_millis(2),
                    watchdog: Duration::from_secs(300),
                },
            )
            .await;
        });
        hints.request();
        tokio::time::timeout(Duration::from_secs(1), async {
            while calls.load(Ordering::SeqCst) < 2 {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        })
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(25)).await;
        assert_eq!(
            calls.load(Ordering::SeqCst),
            2,
            "confirmed checkpoint must not keep retrying"
        );
        worker.abort();
    }
}
