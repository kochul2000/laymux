//! Target-scoped input admission for background terminal retirement.
use super::*;

#[derive(Default)]
pub(super) struct EvictionAdmission {
    pub(super) targets: HashSet<String>,
    active: HashMap<String, usize>,
    /// 지금 도는 회수. `targets`가 비어 있지 않은 동안만 있다 (ADR-0414).
    run: Option<EvictionRun>,
}

struct EvictionRun {
    reason: &'static str,
    started: Instant,
    phase: EvictionPhase,
    /// 이 회수 때문에 거절한 승인 수.
    refused: u32,
}

/// 회수가 지나는 단계.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum EvictionPhase {
    /// 대상의 입력과 이미 승인된 변경이 끝나기를 기다린다.
    Drain,
    /// 프런트엔드가 대상의 세션을 저장한다.
    Checkpoint,
    /// 대상 PTY를 닫는다.
    Close,
}

impl EvictionPhase {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Drain => "drain",
            Self::Checkpoint => "checkpoint",
            Self::Close => "close",
        }
    }
}

/// 거절한 쪽이 진단 기록에 싣는, 지금 도는 회수의 모습.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct EvictionInProgress {
    /// 숨김 자동 종료("eviction")인지 사용자가 요청한 다시 시작("restart")인지.
    pub(crate) reason: &'static str,
    pub(crate) phase: EvictionPhase,
    pub(crate) targets: usize,
    pub(crate) elapsed: Duration,
    /// 이 회수 앞에 이어진 숨김 회수 실패 수.
    pub(crate) failures: u32,
}

impl EvictionAdmission {
    /// 회수 때문에 승인을 거절한다. 통과할 때까지 되묻는 요청은 처음 거절될 때만 세도록
    /// 그 뒤로는 `count`를 거짓으로 넘긴다.
    pub(super) fn refuse(&mut self, count: bool) -> AppError {
        if let Some(run) = self.run.as_mut().filter(|_| count) {
            run.refused = run.refused.saturating_add(1);
        }
        AppError::HiddenTerminalEviction
    }
}

pub struct TerminalMutationPermit<'a> {
    runtime: &'a SessionCheckpointRuntime,
    terminal_id: String,
}

impl Drop for TerminalMutationPermit<'_> {
    fn drop(&mut self) {
        self.runtime
            .release_terminal_mutations(std::iter::once(self.terminal_id.as_str()));
    }
}

pub(super) struct EvictionGuard<'a> {
    runtime: &'a SessionCheckpointRuntime,
}
impl Drop for EvictionGuard<'_> {
    fn drop(&mut self) {
        {
            let mut admission = self
                .runtime
                .eviction
                .lock_or_recover_for_discard("releasing hidden eviction");
            admission.targets.clear();
            admission.run = None;
        }
        self.runtime.admission_changed.notify_waiters();
    }
}

impl EvictionGuard<'_> {
    /// 회수가 다음 단계로 넘어갔다. 단계는 진단 기록만 읽는다.
    pub(super) fn enter(&self, phase: EvictionPhase) {
        if let Ok(mut admission) = self.runtime.eviction.lock_or_err() {
            if let Some(run) = admission.run.as_mut() {
                run.phase = phase;
            }
        }
    }

    /// 이 회수가 지금까지 거절한 승인 수. 읽지 못하면 0이고 기록에 실리지 않는다.
    pub(super) fn refused(&self) -> u32 {
        self.runtime
            .eviction
            .lock_or_err()
            .ok()
            .and_then(|admission| admission.run.as_ref().map(|run| run.refused))
            .unwrap_or(0)
    }

    /// 대상의 입력과 이미 승인된 변경이 끝나기를 기다린다.
    pub(super) async fn drain(&self, state: &AppState, targets: &[String]) -> Result<(), String> {
        let runtime = self.runtime;
        // ponytail: generic multi-pane mutations still drain globally; scope
        // those separately if background eviction needs structural concurrency.
        // New input for unrelated panes does not join this drain.
        tokio::time::timeout(FINALIZATION_DRAIN_TIMEOUT, async {
            loop {
                let targets_drained = {
                    let admission = runtime.eviction.lock_or_err()?;
                    targets.iter().all(|id| !admission.active.contains_key(id))
                };
                let workers_drained = {
                    let handles = state.pty_handles.lock_or_err()?;
                    targets
                        .iter()
                        .filter_map(|id| handles.get(id))
                        .all(|handle| {
                            handle
                                .pending_control_completion()
                                .is_none_or(|completion| completion.is_complete())
                        })
                };
                if targets_drained
                    && workers_drained
                    && runtime.active_mutations.load(Ordering::Acquire) == 0
                {
                    return Ok::<(), String>(());
                }
                tokio::time::sleep(FINALIZATION_DRAIN_POLL).await;
            }
        })
        .await
        .map_err(|_| "hidden terminal mutation drain timed out".to_string())?
    }
}

impl SessionCheckpointRuntime {
    pub fn begin_terminal_mutation(
        &self,
        terminal_id: &str,
    ) -> Result<TerminalMutationPermit<'_>, String> {
        self.acquire_terminal_mutations(std::iter::once(terminal_id))?;
        Ok(TerminalMutationPermit {
            runtime: self,
            terminal_id: terminal_id.to_owned(),
        })
    }

    pub(super) fn acquire_terminal_mutations<'a>(
        &self,
        ids: impl Iterator<Item = &'a str> + Clone,
    ) -> Result<(), AppError> {
        self.admit_terminal_mutations(ids, true)
    }

    fn admit_terminal_mutations<'a>(
        &self,
        ids: impl Iterator<Item = &'a str> + Clone,
        count: bool,
    ) -> Result<(), AppError> {
        let mut admission = self.eviction.lock_or_err()?;
        if self.is_finalizing() {
            return Err(AppError::SessionFinalizing);
        }
        if ids.clone().any(|id| admission.targets.contains(id)) {
            return Err(admission.refuse(count));
        }
        for id in ids {
            *admission.active.entry(id.to_owned()).or_default() += 1;
        }
        Ok(())
    }

    pub(super) fn release_terminal_mutations<'a>(&self, ids: impl Iterator<Item = &'a str>) {
        let mut admission = self
            .eviction
            .lock_or_recover_for_discard("releasing terminal mutation");
        for id in ids {
            if let Some(count) = admission.active.get_mut(id) {
                *count -= 1;
                if *count == 0 {
                    admission.active.remove(id);
                }
            }
        }
    }

    /// PTY startup can outlive its frontend caller, so it takes its own permit.
    pub(crate) async fn begin_terminal_creation(
        &self,
        terminal_id: &str,
    ) -> TerminalMutationPermit<'_> {
        // 통과할 때까지 되묻는다. 회수가 돌려보낸 요청으로는 한 번만 센다.
        let mut count = true;
        loop {
            match self.admit_terminal_mutations(std::iter::once(terminal_id), count) {
                Ok(()) => {
                    return TerminalMutationPermit {
                        runtime: self,
                        terminal_id: terminal_id.to_owned(),
                    };
                }
                Err(AppError::HiddenTerminalEviction) => count = false,
                Err(_) => {}
            }
            tokio::time::sleep(FINALIZATION_DRAIN_POLL).await;
        }
    }

    pub(super) fn terminal_mutations_drained(&self) -> Result<bool, String> {
        let admission = self.eviction.lock_or_err()?;
        Ok(admission.active.is_empty() && admission.targets.is_empty())
    }

    /// 대상을 회수 중으로 표시한다. 돌려준 guard가 사라질 때 표시도 사라진다.
    pub(super) fn begin_eviction<'a>(
        &'a self,
        targets: &[String],
        reason: &'static str,
    ) -> Result<EvictionGuard<'a>, String> {
        let mut admission = self.eviction.lock_or_err()?;
        if self.finalizing.load(Ordering::Acquire) || !admission.targets.is_empty() {
            return Err("session finalization or hidden eviction is already in progress".into());
        }
        admission.targets.extend(targets.iter().cloned());
        admission.run = Some(EvictionRun {
            reason,
            started: Instant::now(),
            phase: EvictionPhase::Drain,
            refused: 0,
        });
        Ok(EvictionGuard { runtime: self })
    }

    /// 지금 도는 회수. 그 때문에 거절된 동작의 기록이 읽는다 (ADR-0414).
    pub(crate) fn eviction_in_progress(&self) -> Option<EvictionInProgress> {
        let mut in_progress = {
            let admission = self.eviction.lock_or_err().ok()?;
            let run = admission.run.as_ref()?;
            EvictionInProgress {
                reason: run.reason,
                phase: run.phase,
                targets: admission.targets.len(),
                elapsed: run.started.elapsed(),
                failures: 0,
            }
        };
        // 두 락을 함께 잡지 않는다.
        in_progress.failures = self
            .eviction_log
            .lock_or_err()
            .ok()?
            .failures(Instant::now());
        Some(in_progress)
    }
}
