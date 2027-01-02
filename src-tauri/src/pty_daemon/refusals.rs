//! What the accept loop reports about its connection limit: how full it has
//! been, and the connections it refuses.
//!
//! Refused clients come back at once. One line per refusal filled 170 MB in a
//! day and a half, and would push everything else out of a bounded log.

use std::time::{Duration, Instant};

use crate::constants::{PTY_DAEMON_CONNECTION_MARKS, PTY_DAEMON_REFUSAL_LOG_INTERVAL_MS};

/// Marks of `PTY_DAEMON_CONNECTION_MARKS` already reported. Each is reported
/// once per daemon: the time between them shows how fast connections leak.
#[derive(Default)]
pub(super) struct HighWater {
    passed: usize,
}

impl HighWater {
    /// The mark `open` connections reached for the first time, if any.
    pub(super) fn reached(&mut self, open: usize) -> Option<usize> {
        let passed = PTY_DAEMON_CONNECTION_MARKS
            .iter()
            .filter(|mark| open >= **mark)
            .count();
        if passed <= self.passed {
            return None;
        }
        self.passed = passed;
        Some(PTY_DAEMON_CONNECTION_MARKS[passed - 1])
    }
}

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
    fn each_connection_mark_is_reported_once() {
        let mut high_water = HighWater::default();
        let marks: Vec<usize> = (1..=crate::constants::PTY_DAEMON_MAX_CONNECTIONS)
            .filter_map(|open| high_water.reached(open))
            .collect();
        assert_eq!(marks, PTY_DAEMON_CONNECTION_MARKS);
        assert_eq!(high_water.reached(1), None);
        assert_eq!(high_water.reached(PTY_DAEMON_CONNECTION_MARKS[2]), None);
    }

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
