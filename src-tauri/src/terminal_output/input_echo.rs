//! 사람이 친 입력 뒤의 첫 출력이 호스트를 지나는 시각을 잰다 (ADR-0413).
//!
//! 프론트가 입력에 표본 번호를 붙여 보내면, 그 입력을 PTY에 넘기기 직전의 출력 순번을
//! 기억한다. 그 순번 뒤의 첫 바이트를 실은 봉투가 만들어질 때 호스트 쪽 구간을 계산하고,
//! 그 봉투의 알림에 붙여 보낸다. 표본이 걸려 있지 않으면 델타와 봉투마다 비교 한 번만 한다.
use std::sync::Arc;
use std::time::Instant;

use serde::Serialize;

use super::{
    terminal_output_session_for, DesktopOutputDelivery, SharedTerminalProtocolStates,
    TerminalOutputBinaryNotice, TerminalOutputDeltaEnvelopeV3, TerminalOutputEnvelopeEmitter,
    TerminalOutputSession,
};
use crate::lock_ext::MutexExt;

/// 한 입력의 호스트 쪽 구간. 길이는 명령이 시작된 때부터 잰 밀리초다.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalInputEchoMark {
    /// 프론트가 붙인 표본 번호.
    pub probe: u32,
    /// 명령이 시작된 벽시계 시각. 프론트가 보낸 시각과 맞대어 호스트 대기를 가른다.
    pub started_at_ms: f64,
    /// PTY가 입력을 받기까지.
    pub written_ms: f64,
    /// 입력 뒤의 첫 출력을 PTY에서 읽기까지. 입력보다 먼저 읽어 둔 출력이면 0이다.
    pub output_ms: f64,
    /// 그 출력을 실은 봉투가 만들어지기까지.
    pub emitted_ms: f64,
}

/// 명령이 시작된 때. 표본을 거는 쪽이 잰다.
#[derive(Debug, Clone, Copy)]
pub struct TerminalInputEchoStart {
    pub probe: u32,
    pub at: Instant,
    pub at_ms: f64,
}

impl TerminalInputEchoStart {
    pub fn now(probe: u32) -> Self {
        Self {
            probe,
            at: Instant::now(),
            at_ms: std::time::UNIX_EPOCH.elapsed().map_or(0.0, millis),
        }
    }
}

fn millis(duration: std::time::Duration) -> f64 {
    duration.as_micros() as f64 / 1_000.0
}

/// 세대마다 하나뿐인 표본. 새 표본이 앞의 것을 대신한다.
pub(super) struct InputEchoProbe {
    start: TerminalInputEchoStart,
    /// 이 순번 뒤의 바이트가 입력 뒤의 출력이다.
    seq: u64,
    written: Option<Instant>,
    /// 입력 뒤의 첫 출력을 PTY에서 읽은 때. 그 출력이 전달 큐에 들 때 남긴다.
    read: Option<Instant>,
    /// 만들고 있는 봉투가 그 출력을 실었는지.
    carried: bool,
    /// 그 출력을 실은 봉투와 구간. 같은 봉투를 다시 보내도 같은 값을 붙인다.
    mark: Option<(u64, TerminalInputEchoMark)>,
}

impl InputEchoProbe {
    pub(super) fn new(start: TerminalInputEchoStart, seq: u64) -> Self {
        Self {
            start,
            seq,
            written: None,
            read: None,
            carried: false,
            mark: None,
        }
    }

    /// 델타가 전달 큐에 들 때 부른다. `read_at`은 그 바이트를 PTY에서 읽은 때다.
    ///
    /// 읽은 출력이 크레딧과 큐의 자리를 기다린 시간은 프로그램이 아니라 앱이 쓴 시간이다.
    /// 그래서 큐에 든 때가 아니라 읽은 때를 남긴다. 입력보다 먼저 읽어 쥐고 있던 출력이면
    /// 그때가 명령의 시작보다 앞선다.
    pub(super) fn read(&mut self, seq_end: u64, read_at: Instant) {
        if self.read.is_none() && seq_end > self.seq {
            self.read = Some(read_at);
        }
    }

    /// 봉투에 넣는 델타마다 부른다.
    pub(super) fn queued(&mut self, seq_end: u64) {
        if self.mark.is_none() && seq_end > self.seq {
            self.carried = true;
        }
    }

    /// 봉투를 다 만들었을 때 부른다.
    pub(super) fn built(&mut self, envelope_id: u64, now: Instant) {
        if !std::mem::take(&mut self.carried) {
            return;
        }
        // 큐에 든 델타는 모두 읽은 때를 남겼다. 없으면 잴 수 없는 표본이다.
        let Some(read) = self.read else {
            return;
        };
        let since_start = |at: Instant| millis(at.saturating_duration_since(self.start.at));
        // 쓰기가 끝났다는 통지가 출력보다 늦게 닿을 수 있다. 그때는 출력을 읽은 때를 쓴다.
        let written = self.written.unwrap_or(read);
        self.mark = Some((
            envelope_id,
            TerminalInputEchoMark {
                probe: self.start.probe,
                started_at_ms: self.start.at_ms,
                written_ms: since_start(written),
                output_ms: since_start(read),
                emitted_ms: since_start(now),
            },
        ));
    }

    fn mark_for(&self, envelope_id: u64) -> Option<TerminalInputEchoMark> {
        self.mark
            .filter(|(marked, _)| *marked == envelope_id)
            .map(|(_, mark)| mark)
    }
}

impl DesktopOutputDelivery {
    /// `seq` 뒤의 출력을 기다리는 표본을 건다.
    pub(super) fn arm_input_echo(
        &self,
        start: TerminalInputEchoStart,
        seq: u64,
    ) -> Result<(), String> {
        self.inner.state.lock_or_err()?.input_echo = Some(InputEchoProbe::new(start, seq));
        Ok(())
    }

    /// PTY가 그 입력을 받았다.
    pub(super) fn input_echo_written(&self, probe: u32, at: Instant) -> Result<(), String> {
        let mut state = self.inner.state.lock_or_err()?;
        if let Some(armed) = state
            .input_echo
            .as_mut()
            .filter(|armed| armed.start.probe == probe)
        {
            armed.written.get_or_insert(at);
        }
        Ok(())
    }

    /// 쓰지 못한 입력의 표본을 거둔다.
    pub(super) fn disarm_input_echo(&self, probe: u32) -> Result<(), String> {
        let mut state = self.inner.state.lock_or_err()?;
        if state
            .input_echo
            .as_ref()
            .is_some_and(|armed| armed.start.probe == probe)
        {
            state.input_echo = None;
        }
        Ok(())
    }

    /// 이 봉투가 입력 뒤의 첫 출력을 실었으면 그 구간.
    pub(super) fn input_echo_mark(&self, envelope_id: u64) -> Option<TerminalInputEchoMark> {
        self.inner
            .state
            .lock_or_err()
            .ok()?
            .input_echo
            .as_ref()?
            .mark_for(envelope_id)
    }
}

/// 걸어 둔 표본. 쓰기가 끝났다고 알리지 않고 버리면 표본을 거둔다.
pub struct ArmedTerminalInputEcho {
    session: Arc<TerminalOutputSession>,
    probe: u32,
    settled: bool,
}

impl ArmedTerminalInputEcho {
    /// PTY가 입력을 받은 시각을 남긴다.
    pub fn written(mut self, at: Instant) {
        self.settled = true;
        let _ = self
            .session
            .desktop_delivery
            .input_echo_written(self.probe, at);
    }
}

impl Drop for ArmedTerminalInputEcho {
    fn drop(&mut self) {
        if !self.settled {
            let _ = self.session.desktop_delivery.disarm_input_echo(self.probe);
        }
    }
}

impl TerminalOutputSession {
    /// 지금까지의 출력 순번 뒤를 기다리는 표본을 건다. 입력을 PTY에 넘기기 전에 부른다.
    pub(crate) fn arm_input_echo(
        self: &Arc<Self>,
        start: TerminalInputEchoStart,
    ) -> Result<ArmedTerminalInputEcho, String> {
        let seq = self.output.write_seq()?;
        self.desktop_delivery.arm_input_echo(start, seq)?;
        Ok(ArmedTerminalInputEcho {
            session: Arc::clone(self),
            probe: start.probe,
            settled: false,
        })
    }

    /// 이 봉투의 알림에 붙일 구간.
    pub fn input_echo_mark(&self, envelope_id: u64) -> Option<TerminalInputEchoMark> {
        self.desktop_delivery.input_echo_mark(envelope_id)
    }
}

/// 전달 워커가 봉투마다 부르는 emitter를 만든다. `emit`이 그 봉투의 도착 알림을 내보낸다.
///
/// 입력 뒤의 첫 출력을 실은 봉투의 알림에는 그 구간이 붙는다.
pub fn desktop_notice_emitter(
    session: &Arc<TerminalOutputSession>,
    emit: impl Fn(&str, TerminalOutputBinaryNotice<'_>) -> Result<(), String> + Send + Sync + 'static,
) -> Arc<TerminalOutputEnvelopeEmitter> {
    // 세션이 전달 워커를 통해 이 emitter를 쥔다. 세션은 약하게 가리킨다.
    let session = Arc::downgrade(session);
    Arc::new(
        move |event: &str, envelope: &TerminalOutputDeltaEnvelopeV3| {
            let echo = session
                .upgrade()
                .and_then(|session| session.input_echo_mark(envelope.envelope_id));
            emit(
                event,
                TerminalOutputBinaryNotice::from(envelope).with_input_echo(echo),
            )
        },
    )
}

/// 쓰려는 세대의 세션에 표본을 건다. 걸지 못해도 입력은 그대로 쓴다.
pub fn arm_terminal_input_echo(
    protocol_states: &SharedTerminalProtocolStates,
    terminal_id: &str,
    generation: u64,
    start: TerminalInputEchoStart,
) -> Option<ArmedTerminalInputEcho> {
    let session = terminal_output_session_for(protocol_states, terminal_id).ok()??;
    if session.generation() != generation {
        return None;
    }
    session.arm_input_echo(start).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn start(at: Instant) -> TerminalInputEchoStart {
        TerminalInputEchoStart {
            probe: 7,
            at,
            at_ms: 1_000.5,
        }
    }

    fn after(at: Instant, ms: u64) -> Instant {
        at + Duration::from_millis(ms)
    }

    fn times(mark: Option<TerminalInputEchoMark>) -> Option<(f64, f64, f64)> {
        mark.map(|mark| (mark.written_ms, mark.output_ms, mark.emitted_ms))
    }

    #[test]
    fn the_first_output_after_the_input_is_timed_from_the_command_start() {
        let at = Instant::now();
        let mut probe = InputEchoProbe::new(start(at), 100);
        probe.written = Some(after(at, 2));

        // 입력 앞의 출력은 표본이 아니다.
        probe.read(100, after(at, 1));
        probe.queued(100);
        probe.built(1, after(at, 3));
        assert_eq!(probe.mark_for(1), None);

        probe.read(140, after(at, 9));
        probe.read(180, after(at, 11));
        probe.queued(140);
        probe.queued(180);
        probe.built(2, after(at, 14));

        assert_eq!(
            probe.mark_for(2),
            Some(TerminalInputEchoMark {
                probe: 7,
                started_at_ms: 1_000.5,
                written_ms: 2.0,
                output_ms: 9.0,
                emitted_ms: 14.0,
            })
        );
    }

    #[test]
    fn only_the_envelope_that_carried_the_output_is_marked() {
        let at = Instant::now();
        let mut probe = InputEchoProbe::new(start(at), 0);
        probe.written = Some(at);
        probe.read(10, after(at, 1));
        probe.queued(10);
        probe.built(5, after(at, 6));
        let mark = probe.mark_for(5);
        assert!(mark.is_some());

        // 뒤따르는 봉투는 표본을 바꾸지 않는다. 같은 봉투를 다시 보내면 같은 값이 붙는다.
        probe.read(20, after(at, 30));
        probe.queued(20);
        probe.built(6, after(at, 40));
        assert_eq!(probe.mark_for(6), None);
        assert_eq!(probe.mark_for(5), mark);
    }

    #[test]
    fn an_output_seen_before_the_write_was_confirmed_counts_as_the_write_itself() {
        let at = Instant::now();
        let mut probe = InputEchoProbe::new(start(at), 0);

        probe.read(10, after(at, 4));
        probe.queued(10);
        probe.built(1, after(at, 8));

        assert_eq!(times(probe.mark_for(1)), Some((4.0, 4.0, 8.0)));
    }

    #[test]
    fn the_time_an_output_waited_for_room_is_not_the_programs() {
        let at = Instant::now();
        let mut probe = InputEchoProbe::new(start(at), 0);
        probe.written = Some(after(at, 1));

        // 3 ms에 읽은 출력이 크레딧과 큐의 자리를 기다려 120 ms에야 봉투에 실렸다.
        probe.read(10, after(at, 3));
        probe.queued(10);
        probe.built(1, after(at, 120));

        assert_eq!(times(probe.mark_for(1)), Some((1.0, 3.0, 120.0)));
    }

    #[test]
    fn an_output_read_before_the_input_was_sent_took_the_program_no_time() {
        let earlier = Instant::now();
        let at = after(earlier, 50);
        let mut probe = InputEchoProbe::new(start(at), 0);
        probe.written = Some(after(at, 2));

        // 입력보다 먼저 읽어 쥐고 자리를 기다리던 출력이다.
        probe.read(10, after(earlier, 10));
        probe.queued(10);
        probe.built(1, after(at, 80));

        assert_eq!(times(probe.mark_for(1)), Some((2.0, 0.0, 80.0)));
    }
}
