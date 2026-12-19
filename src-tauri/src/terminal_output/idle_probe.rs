use super::SharedTerminalProtocolStates;
use crate::constants::TERMINAL_OUTPUT_IDLE_PROBE_MAX_REQUESTS;
use serde::{Deserialize, Serialize};

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalOutputProbeRequest {
    pub(super) terminal_id: String,
    pub(super) generation: u64,
    pub(super) token: String,
    pub(super) envelope_id: u64,
    pub(super) grant_id: Option<String>,
    pub(super) seq_start: u64,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TerminalOutputProbeResult {
    Idle,
    Repair,
}

pub fn probe_desktop_terminal_output_envelopes(
    states: &SharedTerminalProtocolStates,
    requests: &[TerminalOutputProbeRequest],
) -> Result<Vec<TerminalOutputProbeResult>, String> {
    if !(1..=TERMINAL_OUTPUT_IDLE_PROBE_MAX_REQUESTS).contains(&requests.len()) {
        return Err("invalid terminal output probe batch size".into());
    }
    Ok(requests
        .iter()
        .map(|request| probe_one(states, request))
        .collect())
}

fn probe_one(
    states: &SharedTerminalProtocolStates,
    request: &TerminalOutputProbeRequest,
) -> TerminalOutputProbeResult {
    use TerminalOutputProbeResult::{Idle, Repair};

    // 등록부에서 세션을 빌려 마지막 Arc 해제에 따른 worker 종료 대기를 피한다.
    // 어느 잠금이든 경합·손상 시 기존 개별 명령에서만 최종 판정한다.
    let Ok(registry) = states.sessions.try_lock() else {
        return Repair;
    };
    let Some(session) = registry.active.get(&request.terminal_id) else {
        return Repair;
    };
    let Ok(_control) = session.desktop_control_gate.try_lock() else {
        return Repair;
    };
    let Ok(state) = session.desktop_delivery.inner.state.try_lock() else {
        return Repair;
    };
    if !state.closed
        && session.generation() == request.generation
        && state
            .lease
            .as_ref()
            .is_some_and(|lease| lease.token == request.token && lease.grant_id == request.grant_id)
        && state.in_flight.is_none()
        && state.matches_next_delivery(request.envelope_id, request.seq_start)
    {
        Idle
    } else {
        Repair
    }
}
