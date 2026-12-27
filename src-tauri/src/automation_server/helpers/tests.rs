use super::*;

#[tokio::test]
async fn frontend_response_deadline_spends_time_elapsed_before_waiting() {
    // A deadline that elapsed before the receiver is polled must expire
    // immediately. A relative timeout started inside the helper would hang
    // for the full bridge budget instead.
    let deadline = tokio::time::Instant::now() - Duration::from_millis(1);
    let (_sender, receiver) = tokio::sync::oneshot::channel::<()>();
    assert!(wait_for_frontend_response_until(deadline, receiver)
        .await
        .is_err());
}

/// The frontend's own waits happen *inside* this budget, and the handler
/// still has to switch workspaces (lazy mount + React render) before its
/// wait starts. Keep visible slack so that work cannot push a successful
/// handler past the budget and into a `504`.
#[test]
fn frontend_response_timeout_leaves_slack_for_the_longest_handler_wait() {
    assert!(
        FRONTEND_RESPONSE_TIMEOUT >= LONGEST_HANDLER_WAIT + Duration::from_millis(1_000),
        "bridge budget {FRONTEND_RESPONSE_TIMEOUT:?} leaves no slack over the longest \
         handler wait {LONGEST_HANDLER_WAIT:?} — shrink the frontend workspace/checkpoint \
         wait constants first (and this mirror)"
    );
}

#[test]
fn ok_json_format() {
    let j = ok_json("done");
    assert_eq!(j["success"], true);
    assert_eq!(j["message"], "done");
}

#[test]
fn err_json_format() {
    let j = err_json("fail");
    assert_eq!(j["success"], false);
    assert_eq!(j["error"], "fail");
}

#[test]
fn base64_decode_simple() {
    let encoded = "SGVsbG8="; // "Hello"
    let decoded = base64_decode(encoded).unwrap();
    assert_eq!(decoded, b"Hello");
}

#[test]
fn base64_decode_no_padding() {
    let encoded = "SGk"; // "Hi"
    let decoded = base64_decode(encoded).unwrap();
    assert_eq!(decoded, b"Hi");
}

#[test]
fn unescape_cr_lf() {
    assert_eq!(unescape_terminal_input(r"ls\r\n"), "ls\r\n");
}

#[test]
fn unescape_tab_and_null() {
    assert_eq!(unescape_terminal_input(r"a\tb\0c"), "a\tb\0c");
}

#[test]
fn unescape_backslash() {
    assert_eq!(unescape_terminal_input(r"path\\file"), "path\\file");
}

#[test]
fn unescape_unicode() {
    // \u0003 = ETX (Ctrl+C)
    assert_eq!(unescape_terminal_input(r"\u0003"), "\u{0003}");
}

#[test]
fn unescape_unicode_korean() {
    assert_eq!(unescape_terminal_input(r"\uD55C"), "한");
}

#[test]
fn unescape_no_escapes() {
    assert_eq!(unescape_terminal_input("hello world"), "hello world");
}

#[test]
fn unescape_trailing_backslash() {
    assert_eq!(unescape_terminal_input(r"end\"), "end\\");
}

#[test]
fn unescape_unknown_sequence_preserved() {
    assert_eq!(unescape_terminal_input(r"\x41"), "\\x41");
}

#[test]
fn unescape_mixed() {
    assert_eq!(unescape_terminal_input(r"echo hello\r\n"), "echo hello\r\n");
}

#[test]
fn unescape_real_control_chars_pass_through() {
    // If the string already contains real CR+LF (from JSON deserialization),
    // they should pass through unchanged.
    assert_eq!(unescape_terminal_input("ls\r\n"), "ls\r\n");
}

#[test]
fn strip_ansi_plain_text() {
    assert_eq!(strip_ansi("hello world"), "hello world");
}

#[test]
fn strip_ansi_csi_sequences() {
    // Color codes, cursor movement
    assert_eq!(strip_ansi("\x1b[32mgreen\x1b[0m"), "green");
    assert_eq!(strip_ansi("\x1b[14;3Htext"), "text");
    assert_eq!(strip_ansi("\x1b[Kcleared"), "cleared");
}

#[test]
fn strip_ansi_osc_sequences() {
    // Title setting (BEL terminated)
    assert_eq!(strip_ansi("\x1b]0;title\x07text"), "text");
    // ST terminated
    assert_eq!(strip_ansi("\x1b]0;title\x1b\\text"), "text");
}

#[test]
fn strip_ansi_preserves_newlines() {
    assert_eq!(strip_ansi("line1\nline2\r\n"), "line1\nline2\r\n");
}

#[test]
fn strip_ansi_mode_sequences() {
    assert_eq!(strip_ansi("\x1b[?25h\x1b[?2026hvisible"), "visible");
}

#[test]
fn strip_ansi_utf8_korean() {
    assert_eq!(strip_ansi("안녕하세요"), "안녕하세요");
}

#[test]
fn strip_ansi_utf8_with_escapes() {
    assert_eq!(strip_ansi("\x1b[32m한글\x1b[0m텍스트"), "한글텍스트");
}

#[test]
fn strip_ansi_utf8_mixed() {
    assert_eq!(strip_ansi("hello \x1b[1m世界\x1b[0m 🌍"), "hello 世界 🌍");
}
