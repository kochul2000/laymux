//! 같은 호출 지점이 파일을 채우지 못하게 한다. 첫 발생과 건너뛴 수는 남는다.
//!
//! 구간은 둘이다. 짧은 구간은 한꺼번에 몰리는 기록을, 긴 구간은 몇 시간씩 이어지는 기록을 막는다.
use std::collections::HashMap;
use std::hash::Hash;
use std::time::{Duration, Instant};

use crate::constants::{APP_LOG_CALLSITE_SUSTAINED_WINDOW, APP_LOG_CALLSITE_WINDOW};

/// 한 지점이 남길 수 있는 줄 수.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Budget {
    /// 짧은 구간의 한도.
    pub(super) burst: u32,
    /// 긴 구간의 한도. 없으면 오래 이어져도 줄이지 않는다.
    pub(super) sustained: Option<u32>,
}

pub(super) struct Limiter<K> {
    burst: Tier<K>,
    sustained: Tier<K>,
}

/// 길이가 같은 구간들.
struct Tier<K> {
    length: Duration,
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

impl<K: Hash + Eq + Clone> Tier<K> {
    fn new(length: Duration) -> Self {
        Self {
            length,
            windows: HashMap::new(),
            swept: None,
        }
    }

    /// 끝난 구간을 닫고 거기서 건너뛴 수를 `ended`에 담는다.
    fn close_finished(&mut self, site: &K, now: Instant, ended: &mut Vec<Skipped<K>>) {
        let length = self.length;
        let over = |at: Instant| now.saturating_duration_since(at) >= length;
        // 조용해진 지점의 수는 스스로 나오지 않는다. 다른 사건이 올 때 함께 거둔다.
        // 긴 구간도 짧은 구간의 간격으로 살펴야 끝난 수가 제때 나온다.
        let due = self
            .swept
            .is_none_or(|at| now.saturating_duration_since(at) >= APP_LOG_CALLSITE_WINDOW);
        if due {
            self.swept = Some(now);
            self.windows.retain(|site, window| {
                let open = !over(window.started);
                if !open {
                    ended.extend(window.take_skipped(site.clone()));
                }
                open
            });
        } else if self
            .windows
            .get(site)
            .is_some_and(|window| over(window.started))
        {
            let finished = self.windows.remove(site);
            ended.extend(finished.and_then(|mut window| window.take_skipped(site.clone())));
        }
    }

    /// 한도를 다 썼으면 건너뛴 수에 더하고 참을 돌려준다.
    fn skip_if_spent(&mut self, site: &K, limit: u32) -> bool {
        match self.windows.get_mut(site) {
            Some(window) if window.recorded >= limit => {
                window.skipped = window.skipped.saturating_add(1);
                true
            }
            _ => false,
        }
    }

    fn count(&mut self, site: &K, now: Instant, now_ms: u64) {
        if let Some(window) = self.windows.get_mut(site) {
            window.recorded = window.recorded.saturating_add(1);
            return;
        }
        let window = Window {
            started: now,
            started_ms: now_ms,
            recorded: 1,
            skipped: 0,
        };
        self.windows.insert(site.clone(), window);
    }

    fn drain(&mut self) -> impl Iterator<Item = Skipped<K>> + '_ {
        self.windows
            .iter_mut()
            .filter_map(|(site, window)| window.take_skipped(site.clone()))
    }
}

impl<K: Hash + Eq + Clone> Limiter<K> {
    pub(super) fn new() -> Self {
        Self {
            burst: Tier::new(APP_LOG_CALLSITE_WINDOW),
            sustained: Tier::new(APP_LOG_CALLSITE_SUSTAINED_WINDOW),
        }
    }

    /// 남길 사건인지. 끝난 구간에서 건너뛴 수는 `ended`에 담는다.
    ///
    /// 건너뛴 사건은 두 구간 가운데 하나에서만 센다. 긴 구간의 한도를 다 쓴 지점은 짧은
    /// 구간마다 건너뛴 수를 알리지 않는다. 그 줄도 파일을 채운다.
    pub(super) fn admit(
        &mut self,
        site: &K,
        budget: Budget,
        now: Instant,
        now_ms: u64,
        ended: &mut Vec<Skipped<K>>,
    ) -> bool {
        self.burst.close_finished(site, now, ended);
        self.sustained.close_finished(site, now, ended);
        if budget
            .sustained
            .is_some_and(|limit| self.sustained.skip_if_spent(site, limit))
            || self.burst.skip_if_spent(site, budget.burst)
        {
            return false;
        }
        self.burst.count(site, now, now_ms);
        if budget.sustained.is_some() {
            self.sustained.count(site, now, now_ms);
        }
        true
    }

    /// 아직 알리지 않은 수를 모두 꺼낸다. 다음 사건을 기다릴 수 없을 때 부른다.
    pub(super) fn drain(&mut self) -> Vec<Skipped<K>> {
        self.burst.drain().chain(self.sustained.drain()).collect()
    }
}
