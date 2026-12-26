use std::sync::{mpsc as std_mpsc, Arc};
use std::time::{Duration, Instant};

use super::*;
use crate::constants::{
    TERMINAL_OUTPUT_DESKTOP_FLOW_WINDOW_BYTES, TERMINAL_OUTPUT_ENVELOPE_MAX_BYTES,
    TERMINAL_OUTPUT_MAX_READ_CHUNK_BYTES,
};

/// 운영 emitter가 WebView로 보내는 도착 알림.
type Notices = std_mpsc::Receiver<serde_json::Value>;

/// 운영과 같은 emitter로 알림을 받는 세션.
fn live_session() -> (Arc<TerminalOutputSession>, Notices) {
    live_session_with_credit(32)
}

/// `credit`은 화면이 파싱했다고 알리기 전에 받아 둘 수 있는 출력의 바이트 수다.
fn live_session_with_credit(credit: usize) -> (Arc<TerminalOutputSession>, Notices) {
    let session = Arc::new(TerminalOutputSession::new(
        "t1".into(),
        1,
        TerminalOutputBuffer::default(),
        TerminalGeometry::default(),
    ));
    session.commit_creation().unwrap();
    let (tx, rx) = std_mpsc::channel();
    session
        .start_desktop_output_delivery(desktop_notice_emitter(&session, move |_, notice| {
            tx.send(serde_json::to_value(&notice).unwrap()).unwrap();
            Ok(())
        }))
        .unwrap();
    session
        .begin_desktop_output_bootstrap(TERMINAL_OUTPUT_DESKTOP_FLOW_WINDOW_BYTES)
        .unwrap();
    session.attach_desktop(32, credit).unwrap();
    (session, rx)
}

/// 알림이 가리킨 봉투를 받았다고 알린다. 그래야 그다음 봉투가 나온다.
fn acknowledge(session: &TerminalOutputSession, notice: &serde_json::Value) {
    session
        .acknowledge_desktop_envelope(
            &TerminalOutputEnvelopeIdentity {
                generation: notice["generation"].as_u64().unwrap(),
                lease_token: notice["leaseToken"].as_str().unwrap().into(),
                envelope_id: notice["envelopeId"].as_u64().unwrap(),
                grant_id: notice["grantId"].as_str().map(Into::into),
            },
            notice["seqEnd"].as_u64().unwrap(),
        )
        .unwrap();
}

fn next(session: &TerminalOutputSession, notices: &Notices) -> serde_json::Value {
    let notice = notices.recv_timeout(Duration::from_secs(1)).unwrap();
    acknowledge(session, &notice);
    notice
}

fn ms(mark: &serde_json::Value, field: &str) -> f64 {
    mark[field].as_f64().unwrap()
}

#[test]
fn the_notice_of_the_envelope_carrying_the_first_output_after_an_input_is_marked() {
    let (session, notices) = live_session();
    session.record_desktop_output(b"before").unwrap();
    assert_eq!(next(&session, &notices).get("echo"), None);

    let start = TerminalInputEchoStart {
        probe: 7,
        at: Instant::now(),
        at_ms: 1_000.5,
    };
    let armed = session.arm_input_echo(start).unwrap();
    // PTY가 입력을 받은 때는 쓰기를 끝낸 쪽이 알린다.
    armed.written(start.at + Duration::from_millis(3));
    std::thread::sleep(Duration::from_millis(10));
    session.record_desktop_output(b"echo").unwrap();

    let notice = next(&session, &notices);
    assert_eq!(notice["seqStart"], 6);
    let mark = &notice["echo"];
    assert_eq!(mark["probe"], 7);
    assert_eq!(mark["startedAtMs"], 1_000.5);
    assert_eq!(mark["writtenMs"], 3.0);
    assert!(ms(mark, "outputMs") >= 10.0, "{mark}");
    assert!(ms(mark, "outputMs") <= ms(mark, "emittedMs"), "{mark}");

    session.record_desktop_output(b"later").unwrap();
    assert_eq!(next(&session, &notices).get("echo"), None);
    session.retire(false).unwrap();
}

#[test]
fn output_that_waited_for_room_in_the_app_is_not_charged_to_the_program() {
    let (session, notices) = live_session_with_credit(TERMINAL_OUTPUT_DESKTOP_FLOW_WINDOW_BYTES);
    // 봉투 하나가 영수증을 기다리고, 그다음 봉투를 채울 만큼이 큐에 쌓여 있다.
    session.record_desktop_output(b"a").unwrap();
    let in_flight = notices.recv_timeout(Duration::from_secs(1)).unwrap();
    let chunk = vec![b'b'; TERMINAL_OUTPUT_MAX_READ_CHUNK_BYTES];
    for _ in 0..TERMINAL_OUTPUT_ENVELOPE_MAX_BYTES / chunk.len() {
        session.record_desktop_output(&chunk).unwrap();
    }
    // 리더는 다음 바이트를 읽어 쥔 채 자리를 기다린다.
    let (entered_tx, entered_rx) = std_mpsc::channel();
    let reader = {
        let session = Arc::clone(&session);
        std::thread::spawn(move || {
            entered_tx.send(()).unwrap();
            session.record_desktop_output(b"c").unwrap();
        })
    };
    entered_rx.recv_timeout(Duration::from_secs(1)).unwrap();
    std::thread::sleep(Duration::from_millis(50));

    let armed = session
        .arm_input_echo(TerminalInputEchoStart::now(7))
        .unwrap();
    armed.written(Instant::now());
    std::thread::sleep(Duration::from_millis(30));
    acknowledge(&session, &in_flight);

    assert_eq!(next(&session, &notices).get("echo"), None);
    let notice = next(&session, &notices);
    reader.join().unwrap();
    let mark = &notice["echo"];
    assert_eq!(mark["probe"], 7);
    // 입력보다 먼저 읽은 출력이다. 자리를 기다린 30 ms는 봉투를 만들기까지에 든다.
    assert_eq!(mark["outputMs"], 0.0);
    assert!(ms(mark, "emittedMs") >= 30.0, "{mark}");
    session.retire(false).unwrap();
}

#[test]
fn an_input_that_was_never_written_marks_nothing() {
    let (session, notices) = live_session();
    // 쓰기가 실패하면 명령은 끝났다고 알리지 않고 표본을 버린다.
    drop(
        session
            .arm_input_echo(TerminalInputEchoStart::now(7))
            .unwrap(),
    );

    session.record_desktop_output(b"unrelated").unwrap();

    assert_eq!(next(&session, &notices).get("echo"), None);
    session.retire(false).unwrap();
}

#[test]
fn a_newer_input_replaces_the_one_still_waiting() {
    let (session, notices) = live_session();
    let earlier = session
        .arm_input_echo(TerminalInputEchoStart::now(7))
        .unwrap();
    let later = session
        .arm_input_echo(TerminalInputEchoStart::now(8))
        .unwrap();
    // 앞선 표본을 거두어도 뒤의 것은 남는다.
    drop(earlier);
    later.written(Instant::now());

    session.record_desktop_output(b"echo").unwrap();

    assert_eq!(next(&session, &notices)["echo"]["probe"], 8);
    session.retire(false).unwrap();
}

#[test]
fn a_surface_that_attaches_again_starts_without_the_earlier_probe() {
    let (session, notices) = live_session();
    let armed = session
        .arm_input_echo(TerminalInputEchoStart::now(7))
        .unwrap();
    armed.written(Instant::now());
    // 그 입력의 출력은 새 화면의 스냅샷에 실려 간다. 뒤의 출력은 그 입력의 것이 아니다.
    session.attach_desktop(32, 32).unwrap();

    session.record_desktop_output(b"later").unwrap();

    assert_eq!(next(&session, &notices).get("echo"), None);
    session.retire(false).unwrap();
}

#[test]
fn a_command_arms_the_probe_only_on_the_generation_it_writes_to() {
    let protocol = SharedTerminalProtocolStates::default();
    let buffers = Arc::new(std::sync::Mutex::new(std::collections::HashMap::new()));
    let session = register_terminal_output_session(&protocol, &buffers, "t1")
        .unwrap()
        .commit()
        .unwrap();
    let start = TerminalInputEchoStart::now(7);

    assert!(arm_terminal_input_echo(&protocol, "missing", session.generation(), start).is_none());
    assert!(arm_terminal_input_echo(&protocol, "t1", session.generation() + 1, start).is_none());
    assert!(arm_terminal_input_echo(&protocol, "t1", session.generation(), start).is_some());
}
