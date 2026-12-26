//! 사람 입력에 붙은 표본이 그 입력 뒤의 출력에만 걸리는지 본다 (ADR-0413).
use std::io::Write;
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

use super::*;
use crate::terminal_output::{TerminalInputEchoStart, TerminalOutputSession};

struct Sink(Arc<Mutex<Vec<u8>>>);

impl Write for Sink {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

struct Refusing;

impl Write for Refusing {
    fn write(&mut self, _bytes: &[u8]) -> std::io::Result<usize> {
        Err(std::io::Error::other("the PTY refused the input"))
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// 운영 emitter가 WebView로 보내는 도착 알림.
type Notices = mpsc::Receiver<serde_json::Value>;

/// 운영과 같은 emitter로 알림을 받는 세션과, 그 세대에 쓰는 PTY.
fn terminal(writer: Box<dyn Write + Send>) -> (AppState, Arc<TerminalOutputSession>, Notices) {
    let state = AppState::new();
    let registration = terminal_output::register_terminal_output_session(
        &state.terminal_protocol_states,
        &state.output_buffers,
        "t1",
    )
    .unwrap();
    let session = registration.session();
    let (tx, rx) = mpsc::channel();
    session
        .start_desktop_output_delivery(terminal_output::desktop_notice_emitter(
            &session,
            move |_, notice| {
                tx.send(serde_json::to_value(&notice).unwrap()).unwrap();
                Ok(())
            },
        ))
        .unwrap();
    session
        .begin_desktop_output_bootstrap(TERMINAL_OUTPUT_DESKTOP_FLOW_WINDOW_BYTES)
        .unwrap();
    let session = registration.commit().unwrap();
    terminal_output::attach_desktop_terminal_output(&state.terminal_protocol_states, "t1", 32, 4)
        .unwrap();
    state.pty_handles.lock_or_err().unwrap().insert(
        "t1".into(),
        pty::PtyHandle::from_test_writer_for_generation(writer, session.generation()),
    );
    (state, session, rx)
}

fn retire(state: &AppState, session: &Arc<TerminalOutputSession>) {
    terminal_output::retire_terminal_output_session(
        &state.terminal_protocol_states,
        &state.output_buffers,
        "t1",
        session,
    )
    .unwrap();
}

fn local_input(state: &AppState, echo: Option<u32>) -> Result<(), String> {
    write_raw_terminal_inner(
        state,
        "t1",
        b"a",
        HumanControlOrigin::Local,
        None,
        echo.map(TerminalInputEchoStart::now),
    )
}

fn next(notices: &Notices) -> serde_json::Value {
    notices.recv_timeout(Duration::from_secs(1)).unwrap()
}

#[test]
fn a_probed_input_marks_the_first_output_that_follows_it() {
    let written = Arc::new(Mutex::new(Vec::new()));
    let (state, session, notices) = terminal(Box::new(Sink(Arc::clone(&written))));

    local_input(&state, Some(41)).unwrap();
    assert_eq!(*written.lock().unwrap(), b"a");
    // 프로그램이 답하는 데 걸린 시간이다.
    std::thread::sleep(Duration::from_millis(5));
    session.record_desktop_output(b"a").unwrap();

    let notice = next(&notices);
    let mark = &notice["echo"];
    assert_eq!(mark["probe"], 41);
    // 명령이 쓰기를 끝낸 때를 알렸으므로 그때는 출력을 읽은 때보다 앞선다.
    let written_ms = mark["writtenMs"].as_f64().unwrap();
    let output_ms = mark["outputMs"].as_f64().unwrap();
    assert!(written_ms + 4.0 < output_ms, "{mark}");
    retire(&state, &session);
}

#[test]
fn an_input_without_a_probe_marks_nothing() {
    let (state, session, notices) = terminal(Box::new(Sink(Arc::default())));

    local_input(&state, None).unwrap();
    session.record_desktop_output(b"a").unwrap();

    assert_eq!(next(&notices).get("echo"), None);
    retire(&state, &session);
}

#[test]
fn an_input_the_pty_refused_leaves_no_probe_behind() {
    let (state, session, notices) = terminal(Box::new(Refusing));

    assert!(local_input(&state, Some(41)).is_err());
    session.record_desktop_output(b"unrelated").unwrap();

    assert_eq!(next(&notices).get("echo"), None);
    retire(&state, &session);
}
