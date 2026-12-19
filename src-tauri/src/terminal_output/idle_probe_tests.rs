use super::*;
use crate::constants::TERMINAL_OUTPUT_IDLE_PROBE_MAX_REQUESTS;
use TerminalOutputProbeResult::{Idle, Repair};

fn attach(
    states: &SharedTerminalProtocolStates,
    id: &str,
) -> (Arc<TerminalOutputSession>, TerminalOutputProbeRequest) {
    let buffers = Arc::new(Mutex::new(HashMap::new()));
    let session = register_terminal_output_session(states, &buffers, id)
        .unwrap()
        .commit()
        .unwrap();
    session.begin_desktop_output_bootstrap(1024).unwrap();
    let flow = session.attach_desktop(1024, 1024).unwrap().flow_control;
    let request = serde_json::from_value(serde_json::json!({
        "terminalId": id,
        "generation": session.generation(),
        "token": flow.token,
        "envelopeId": flow.next_envelope_id,
        "grantId": null,
        "seqStart": 0,
    }))
    .unwrap();
    (session, request)
}

#[test]
fn idle_probe_checks_the_entire_frontier_and_limits_batch_size() {
    let states = SharedTerminalProtocolStates::default();
    let (_session, request) = attach(&states, "live");
    let mut requests = vec![request.clone(); 7];
    requests[0].generation += 1;
    requests[1].token.push('x');
    requests[2].terminal_id = "retired".into();
    requests[3].seq_start += 1;
    requests[4].envelope_id += 1;
    requests[5].grant_id = Some("stale-grant".into());
    let result = probe_desktop_terminal_output_envelopes(&states, &requests).unwrap();
    assert_eq!(
        result,
        [Repair, Repair, Repair, Repair, Repair, Repair, Idle]
    );
    assert_eq!(
        serde_json::to_value(&result[5..]).unwrap(),
        serde_json::json!(["repair", "idle"])
    );
    assert!(probe_desktop_terminal_output_envelopes(&states, &[]).is_err());
    let too_many = vec![request; TERMINAL_OUTPUT_IDLE_PROBE_MAX_REQUESTS + 1];
    assert!(probe_desktop_terminal_output_envelopes(&states, &too_many).is_err());
}

#[test]
fn idle_probe_never_waits_for_a_neighbor_or_assumes_poison_is_idle() {
    let states = SharedTerminalProtocolStates::default();
    let (slow, first) = attach(&states, "slow");
    let (_other, second) = attach(&states, "other");
    let requests = [first, second];
    let probe = || probe_desktop_terminal_output_envelopes(&states, &requests).unwrap();
    let control = slow.desktop_control_gate.lock().unwrap();
    assert_eq!(probe(), [Repair, Idle]);
    drop(control);
    let delivery = slow.desktop_delivery.inner.state.lock().unwrap();
    assert_eq!(probe(), [Repair, Idle]);
    drop(delivery);
    let registry = states.sessions.lock().unwrap();
    assert_eq!(probe(), [Repair, Repair]);
    drop(registry);
    assert_eq!(probe(), [Idle, Idle]);
    let _ = std::panic::catch_unwind(|| {
        let _guard = slow.desktop_control_gate.lock().unwrap();
        panic!("제어 잠금 손상");
    });
    assert_eq!(probe(), [Repair, Idle]);
}

#[test]
fn idle_probe_does_not_consume_attempts_or_extend_a_lost_last_envelope() {
    let states = SharedTerminalProtocolStates::default();
    let (session, request) = attach(&states, "hidden");
    let (tx, rx) = std::sync::mpsc::channel();
    session
        .start_desktop_output_delivery(Arc::new(move |_, _| {
            tx.send(()).unwrap();
            Ok(())
        }))
        .unwrap();
    session.record_desktop_output(b"last").unwrap();
    rx.recv_timeout(std::time::Duration::from_secs(2)).unwrap();
    let frozen = || {
        let state = session.desktop_delivery.inner.state.lock().unwrap();
        let entry = state.in_flight.as_ref().unwrap();
        (entry.repair_attempts, entry.expires_at)
    };
    let before = frozen();
    for _ in 0..8 {
        assert_eq!(
            probe_desktop_terminal_output_envelopes(&states, std::slice::from_ref(&request))
                .unwrap(),
            [Repair]
        );
    }
    assert_eq!(frozen(), before);
    session.retire(false).unwrap();
}
