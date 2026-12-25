//! 같은 호출 지점이 파일을 채우지 못하게 한다. 첫 발생과 건너뛴 수는 남는다.
use std::collections::HashMap;
use std::hash::Hash;
use std::time::Instant;

use crate::constants::APP_LOG_CALLSITE_WINDOW;

pub(super) struct Limiter<K> {
    windows: HashMap<K, Window>,
    /// 끝난 구간을 마지막으로 거둔 때.
    swept: Option<Instant>,
}

struct Window {
    started: Instant,
    started_ms: u64,
    recorded: u32,
    skipped: u32,
}

impl Window {
    fn over(&self, now: Instant) -> bool {
        now.saturating_duration_since(self.started) >= APP_LOG_CALLSITE_WINDOW
    }

    /// 남기지 않은 수를 꺼낸다. 없으면 알릴 것이 없다.
    fn take_skipped<K>(&mut self, site: K) -> Option<Skipped<K>> {
        let count = std::mem::take(&mut self.skipped);
        (count > 0).then_some(Skipped {
            site,
            count,
            since_ms: self.started_ms,
        })
    }
}

/// 한 지점이 한 구간에 남기지 않은 기록.
#[derive(Debug, PartialEq, Eq)]
pub(super) struct Skipped<K> {
    pub(super) site: K,
    pub(super) count: u32,
    /// 그 구간이 시작한 시각.
    pub(super) since_ms: u64,
}

impl<K: Hash + Eq + Clone> Limiter<K> {
    pub(super) fn new() -> Self {
        Self {
            windows: HashMap::new(),
            swept: None,
        }
    }

    /// 남길 사건인지. 끝난 구간에서 건너뛴 수는 `ended`에 담는다.
    pub(super) fn admit(
        &mut self,
        site: &K,
        burst: u32,
        now: Instant,
        now_ms: u64,
        ended: &mut Vec<Skipped<K>>,
    ) -> bool {
        let due = self
            .swept
            .is_none_or(|at| now.saturating_duration_since(at) >= APP_LOG_CALLSITE_WINDOW);
        if due {
            // 조용해진 지점의 수는 스스로 나오지 않는다. 다른 사건이 올 때 함께 거둔다.
            self.swept = Some(now);
            self.windows.retain(|site, window| {
                let open = !window.over(now);
                if !open {
                    ended.extend(window.take_skipped(site.clone()));
                }
                open
            });
        } else if self
            .windows
            .get(site)
            .is_some_and(|window| window.over(now))
        {
            let finished = self.windows.remove(site);
            ended.extend(finished.and_then(|mut window| window.take_skipped(site.clone())));
        }
        match self.windows.get_mut(site) {
            Some(window) if window.recorded >= burst => {
                window.skipped = window.skipped.saturating_add(1);
                false
            }
            Some(window) => {
                window.recorded += 1;
                true
            }
            None => {
                let window = Window {
                    started: now,
                    started_ms: now_ms,
                    recorded: 1,
                    skipped: 0,
                };
                self.windows.insert(site.clone(), window);
                true
            }
        }
    }

    /// 아직 알리지 않은 수를 모두 꺼낸다. 다음 사건을 기다릴 수 없을 때 부른다.
    pub(super) fn drain(&mut self) -> Vec<Skipped<K>> {
        self.windows
            .iter_mut()
            .filter_map(|(site, window)| window.take_skipped(site.clone()))
            .collect()
    }
}
