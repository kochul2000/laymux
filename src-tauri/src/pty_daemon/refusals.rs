//! How often the accept loop reports the connections it refuses.
//!
//! Refused clients come back at once, and the log is only cut when a daemon
//! starts. One line per refusal filled 170 MB in a day and a half.

use std::time::{Duration, Instant};

use crate::constants::PTY_DAEMON_REFUSAL_LOG_INTERVAL_MS;

#[derive(Default)]
pub(super) struct Refusals {
    reported_at: Option<Instant>,
    unreported: u64,
}

impl Refusals {
    /// Count one refusal. Returns how many to report now, this one included:
    /// the first at once, later ones together once per interval.
    pub(super) fn refused(&mut self, now: Instant) -> Option<u64> {
        self.unreported += 1;
        self.due(now)
    }

    /// How many refusals to report now. Also asked when a connection is
    /// accepted, so the end of a flood is reported without another refusal.
    pub(super) fn due(&mut self, now: Instant) -> Option<u64> {
        if self.unreported == 0 {
            return None;
        }
        let interval = Duration::from_millis(PTY_DAEMON_REFUSAL_LOG_INTERVAL_MS);
        if self
            .reported_at
            .is_some_and(|at| now.duration_since(at) < interval)
        {
            return None;
        }
        self.reported_at = Some(now);
        Some(std::mem::take(&mut self.unreported))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_refusal_is_reported_at_once_and_a_flood_once_per_interval() {
        let interval = Duration::from_millis(PTY_DAEMON_REFUSAL_LOG_INTERVAL_MS);
        let start = Instant::now();
        let mut refusals = Refusals::default();
        assert_eq!(refusals.refused(start), Some(1));
        for _ in 0..500 {
            assert_eq!(refusals.refused(start + interval / 2), None);
        }
        // The next report carries everything held back since the last one.
        assert_eq!(refusals.refused(start + interval), Some(501));
        assert_eq!(refusals.refused(start + interval), None);
        assert_eq!(refusals.refused(start + interval * 3), Some(2));
    }

    #[test]
    fn the_end_of_a_flood_is_reported_without_another_refusal() {
        let interval = Duration::from_millis(PTY_DAEMON_REFUSAL_LOG_INTERVAL_MS);
        let start = Instant::now();
        let mut refusals = Refusals::default();
        assert_eq!(refusals.due(start), None);
        assert_eq!(refusals.refused(start), Some(1));
        assert_eq!(refusals.refused(start), None);
        // Accepting again does not break the interval either.
        assert_eq!(refusals.due(start + interval / 2), None);
        assert_eq!(refusals.due(start + interval), Some(1));
        assert_eq!(refusals.due(start + interval * 2), None);
    }
}
