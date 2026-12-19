use std::sync::Arc;

use crate::terminal_output;

/// Install the sole production PTY-output event path.
///
/// The emitter receives bounded v3 envelopes. Per-read v2 and legacy raw
/// events remain frontend compatibility inputs for old backends and fixtures,
/// but this backend never produces them.
pub(super) fn start_production_terminal_output_delivery(
    session: &Arc<terminal_output::TerminalOutputSession>,
    incidents: crate::render_incidents::Recorder,
    emitter: Arc<terminal_output::TerminalOutputEnvelopeEmitter>,
    notifier: Arc<terminal_output::TerminalOutputFailStopNotifier>,
) -> Result<(), String> {
    // 세대별 한 번만 오는 통지에서 새 세대로 교체되기 전에 원래 세대를 읽는다.
    let weak = Arc::downgrade(session);
    session.start_desktop_output_delivery_with_notifier(
        emitter,
        Arc::new(move |notice| {
            if let Some(session) = weak.upgrade() {
                // 화면 정리도 ADR-0095의 fail-stop을 전달하되 최초 종료 사유로만 기록을 분류한다.
                if !matches!(
                    session.delivery_failure(),
                    Some(terminal_output::TerminalOutputDeliveryCloseReason::SurfaceDisposed)
                ) {
                    incidents.output(notice.generation, &notice.reason, session.render_progress());
                }
            }
            notifier(notice);
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::{mpsc, Mutex};
    use std::thread;
    use std::time::Duration;

    use crate::constants::{
        EVENT_TERMINAL_OUTPUT_V2_PREFIX, EVENT_TERMINAL_OUTPUT_V3_PREFIX,
        TERMINAL_ATTACH_SNAPSHOT_MAX_BYTES, TERMINAL_OUTPUT_DESKTOP_FLOW_WINDOW_BYTES,
        TERMINAL_OUTPUT_ENVELOPE_MAX_BYTES, TERMINAL_OUTPUT_ENVELOPE_MAX_DELTAS,
        TERMINAL_OUTPUT_ENVELOPE_MAX_WIRE_BYTES,
    };

    #[test]
    fn disposal_keeps_the_fail_stop_notice_but_only_the_first_actual_failure_is_saved() {
        let dir = tempfile::tempdir().unwrap();
        let recorder =
            crate::render_incidents::Recorder::start(Some(dir.path().into()), Arc::default());
        let protocol = terminal_output::SharedTerminalProtocolStates::default();
        let buffers = Arc::new(Mutex::new(HashMap::new()));
        for (id, disposed) in [("closed", true), ("failed", false)] {
            let registration =
                terminal_output::register_terminal_output_session(&protocol, &buffers, id).unwrap();
            let (tx, rx) = mpsc::channel();
            start_production_terminal_output_delivery(
                &registration.session(),
                recorder.clone(),
                Arc::new(|_, _| Ok(())),
                Arc::new(move |notice| tx.send(notice.reason.clone()).unwrap()),
            )
            .unwrap();
            let session = registration.commit().unwrap();
            let token = terminal_output::attach_desktop_terminal_output(&protocol, id, 32, 4)
                .unwrap()
                .flow_control
                .token;
            for cleanup in [disposed, !disposed] {
                assert!(terminal_output::fail_stop_desktop_terminal_output_surface(
                    &protocol,
                    id,
                    session.generation(),
                    &token,
                    "surface_unavailable",
                    cleanup
                )
                .unwrap());
            }
            assert_eq!(rx.try_recv().unwrap(), "surface_unavailable");
            assert!(rx.try_recv().is_err());
            let diagnostics = session.desktop_output_diagnostics().unwrap();
            assert_eq!(diagnostics.desktop_output_state, "failStopped");
            assert_eq!(diagnostics.reason.as_deref(), Some("surface_unavailable"));
            terminal_output::retire_terminal_output_session(&protocol, &buffers, id, &session)
                .unwrap();
        }
        let path = dir.path().join("render-incidents.json");
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        let history = loop {
            if let Ok(text) = std::fs::read_to_string(&path) {
                break serde_json::from_str::<Vec<serde_json::Value>>(&text).unwrap();
            }
            assert!(std::time::Instant::now() < deadline);
            thread::sleep(Duration::from_millis(5));
        };
        assert_eq!(history.len(), 1);
        assert_eq!(history[0]["event"]["generation"], 2);
        assert_eq!(history[0]["event"]["reason"], "surface_unavailable");
    }

    #[test]
    fn incident_only_on_first_stop_not_idle_or_transient_backpressure() {
        let dir = tempfile::tempdir().unwrap();
        let recorder =
            crate::render_incidents::Recorder::start(Some(dir.path().into()), Arc::default());
        let protocol = terminal_output::SharedTerminalProtocolStates::default();
        let buffers = Arc::new(Mutex::new(HashMap::new()));
        let id = "secret-terminal-id";
        let registration =
            terminal_output::register_terminal_output_session(&protocol, &buffers, id).unwrap();
        let session = registration.session();
        start_production_terminal_output_delivery(
            &session,
            recorder.clone(),
            Arc::new(|_, _| Ok(())),
            Arc::new(|_| {}),
        )
        .unwrap();
        session.begin_desktop_output_bootstrap(4).unwrap();
        let session = registration.commit().unwrap();
        let attached =
            terminal_output::attach_desktop_terminal_output(&protocol, id, 32, 4).unwrap();
        let token = attached.flow_control.token;
        let generation = session.generation();
        let path = dir.path().join("render-incidents.json");
        assert!(!path.exists());
        session.record_desktop_output(b"secret").unwrap();
        let producer = session.clone();
        let task = thread::spawn(move || producer.record_desktop_output(b"tail"));
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        while session
            .desktop_output_diagnostics()
            .unwrap()
            .desktop_output_state
            != "backpressured"
        {
            assert!(std::time::Instant::now() < deadline);
            thread::yield_now();
        }
        assert!(session
            .acknowledge_desktop_output(generation, &token, 6)
            .unwrap());
        task.join().unwrap().unwrap();
        assert_eq!(
            session
                .desktop_output_diagnostics()
                .unwrap()
                .desktop_output_state,
            "healthy"
        );
        for _ in 0..2 {
            assert!(session
                .fail_stop_desktop_surface(generation, &token, "surface_unavailable")
                .unwrap());
        }
        terminal_output::retire_terminal_output_session(&protocol, &buffers, id, &session).unwrap();
        // 같은 기록 큐의 다음 사건이 보이면 앞선 모든 쓰기가 완료됐다.
        recorder.webview(
            crate::webview_recovery::FailureKind::BrowserProcessExited,
            None,
        );
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        let history = loop {
            if let Ok(text) = std::fs::read_to_string(&path) {
                if text.contains("BrowserProcessExited") {
                    assert!(!text.contains("secret"));
                    break serde_json::from_str::<Vec<serde_json::Value>>(&text).unwrap();
                }
            }
            assert!(std::time::Instant::now() < deadline);
            thread::sleep(Duration::from_millis(5));
        };
        assert_eq!(history.len(), 2);
        let event = &history[0]["event"];
        assert_eq!(event["generation"], generation);
        assert_eq!(event["reason"], "surface_unavailable");
        assert_eq!(event["unparsedBytes"], 4);
        assert!(event["lastParsedAtMs"].is_u64());
    }

    #[test]
    fn production_output_wiring_emits_only_bounded_v3_envelopes_for_many_panes() {
        const PANE_COUNT: usize = 4;
        const BOOTSTRAP_CHUNKS_PER_PANE: usize = 1_000;
        const CHUNK: &[u8] = b"0123456789abcdef";

        let protocol_states = terminal_output::SharedTerminalProtocolStates::default();
        let output_buffers = Arc::new(Mutex::new(HashMap::new()));
        let (event_tx, event_rx) = mpsc::channel();
        let mut sessions = Vec::new();

        for pane_index in 0..PANE_COUNT {
            let terminal_id = format!("event-count-{pane_index}");
            let registration = terminal_output::register_terminal_output_session(
                &protocol_states,
                &output_buffers,
                &terminal_id,
            )
            .unwrap();
            let session = registration.session();
            let tx = event_tx.clone();
            start_production_terminal_output_delivery(
                &session,
                Default::default(),
                Arc::new(
                    move |event: &str,
                          envelope: &terminal_output::TerminalOutputDeltaEnvelopeV3| {
                        tx.send((event.to_string(), envelope.clone())).unwrap();
                        Ok(())
                    },
                ),
                Arc::new(|_| {}),
            )
            .unwrap();
            session
                .begin_desktop_output_bootstrap(TERMINAL_OUTPUT_DESKTOP_FLOW_WINDOW_BYTES)
                .unwrap();
            let session = registration.commit().unwrap();

            for _ in 0..BOOTSTRAP_CHUNKS_PER_PANE {
                session.record_desktop_output(CHUNK).unwrap();
            }
            sessions.push((terminal_id, session));
        }

        thread::sleep(Duration::from_millis(30));
        assert!(
            event_rx.try_recv().is_err(),
            "bootstrap ingress must stay ring-only instead of emitting per-chunk events"
        );

        for (terminal_id, session) in &sessions {
            let attached = terminal_output::attach_desktop_terminal_output(
                &protocol_states,
                terminal_id,
                TERMINAL_ATTACH_SNAPSHOT_MAX_BYTES,
                TERMINAL_OUTPUT_DESKTOP_FLOW_WINDOW_BYTES,
            )
            .unwrap();
            assert_eq!(
                attached.attachment.snapshot.len(),
                BOOTSTRAP_CHUNKS_PER_PANE * CHUNK.len()
            );
            session.record_desktop_output(b"hot").unwrap();
        }

        let mut events = Vec::new();
        for _ in 0..PANE_COUNT {
            events.push(event_rx.recv_timeout(Duration::from_secs(1)).unwrap());
        }
        assert!(event_rx.try_recv().is_err());
        assert_eq!(events.len(), PANE_COUNT);
        assert!(
            events.len() < PANE_COUNT * (BOOTSTRAP_CHUNKS_PER_PANE + 1),
            "event cost must follow bounded envelopes, not PTY chunk count"
        );
        for (event, envelope) in &events {
            assert!(event.starts_with(EVENT_TERMINAL_OUTPUT_V3_PREFIX));
            assert!(!event.starts_with(EVENT_TERMINAL_OUTPUT_V2_PREFIX));
            assert!(!event.starts_with("terminal-output-event-count-"));
            assert_eq!(envelope.data, b"hot");
            assert!(envelope.data.len() <= TERMINAL_OUTPUT_ENVELOPE_MAX_BYTES);
            assert!(envelope.delta_ends.len() <= TERMINAL_OUTPUT_ENVELOPE_MAX_DELTAS);
            assert!(
                serde_json::to_vec(envelope).unwrap().len()
                    < TERMINAL_OUTPUT_ENVELOPE_MAX_WIRE_BYTES
            );
        }

        for (terminal_id, session) in sessions {
            terminal_output::retire_terminal_output_session(
                &protocol_states,
                &output_buffers,
                &terminal_id,
                &session,
            )
            .unwrap();
        }
    }
}
