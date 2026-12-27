use std::time::Duration;

use axum::http::StatusCode;
use axum::Json;
use tauri::Emitter;

use crate::constants::*;
use crate::lock_ext::MutexExt;

use super::types::{AutomationRequest, PaneCreationTarget};
use super::ServerState;

mod action_record;
mod dispatch;
pub use action_record::BridgeOrigin;
#[cfg(test)]
pub(crate) use dispatch::PANE_CREATION_ADMISSION_TIMEOUT;
pub(crate) use dispatch::{admit_bridge_mutation, bridge_interruption};

/// How long a bridge request waits for the frontend to answer.
///
/// This is the ceiling every async bridge handler shares, including the waits a
/// handler performs itself before answering. Shrinking it below
/// `LONGEST_HANDLER_WAIT` + render slack turns slow-but-successful handlers into
/// `504 Frontend response timeout`.
const FRONTEND_RESPONSE_TIMEOUT: Duration = Duration::from_secs(5);

async fn wait_for_frontend_response_until<T>(
    deadline: tokio::time::Instant,
    receiver: tokio::sync::oneshot::Receiver<T>,
) -> Result<Result<T, tokio::sync::oneshot::error::RecvError>, tokio::time::error::Elapsed> {
    tokio::time::timeout_at(deadline, receiver).await
}

/// The longest wait a single async bridge handler performs inside one request
/// is 3.5 seconds: `WORKSPACE_SWITCH_LANDING_READY_TIMEOUT_MS`, or Remote render
/// checkpoint provider discovery (0.5s) plus model catch-up (3s). Mirrored here
/// — and asserted against the budget below — because the numbers live in
/// different languages with nothing else tying them together.
/// `BRIDGE_REQUEST_BUDGET_MS` mirrors this budget on that side.
#[cfg(test)]
const LONGEST_HANDLER_WAIT: Duration = Duration::from_millis(3_500);

/// Send a request to the frontend via Tauri event and wait for the response.
pub async fn bridge_request(
    state: &ServerState,
    category: &str,
    target: &str,
    method: &str,
    params: serde_json::Value,
) -> Result<serde_json::Value, (StatusCode, Json<serde_json::Value>)> {
    bridge_request_from(
        state,
        BridgeOrigin::Automation,
        category,
        target,
        method,
        params,
    )
    .await
}

/// 요청을 보낸 표면을 밝힌 브리지 요청. 실행되지 못한 동작의 기록이 그 표면을 싣는다.
pub async fn bridge_request_from(
    state: &ServerState,
    origin: BridgeOrigin,
    category: &str,
    target: &str,
    method: &str,
    params: serde_json::Value,
) -> Result<serde_json::Value, (StatusCode, Json<serde_json::Value>)> {
    bridge_request_with_cancel(
        state,
        origin,
        category,
        target,
        method,
        params,
        std::future::pending(),
    )
    .await
}

pub(super) async fn bridge_request_with_cancel(
    state: &ServerState,
    origin: BridgeOrigin,
    category: &str,
    target: &str,
    method: &str,
    params: serde_json::Value,
    cancelled: impl std::future::Future<Output = ()>,
) -> Result<serde_json::Value, (StatusCode, Json<serde_json::Value>)> {
    let pending = action_record::begin(origin, (category, target, method), &params);
    let interrupted = bridge_interruption(&state.app_state, category, target, method, cancelled);
    tokio::pin!(interrupted);
    let mut budget = dispatch::BridgeBudget::new(FRONTEND_RESPONSE_TIMEOUT);
    let result = if dispatch::is_pane_creation(category, target, method) {
        dispatch::create_pane(state, method, params, interrupted, &mut budget).await
    } else {
        bridge_request_once(
            state,
            (category, target, method),
            params,
            None,
            interrupted,
            &mut budget,
        )
        .await
    };
    if let Some(pending) = pending {
        pending.finish(&state.app_state.session_checkpoint, &result);
    }
    result
}

async fn bridge_request_once(
    state: &ServerState,
    (category, target, method): (&str, &str, &str),
    params: serde_json::Value,
    pane_creation_target: Option<PaneCreationTarget>,
    mut interrupted: std::pin::Pin<&mut impl std::future::Future<Output = crate::error::AppError>>,
    budget: &mut dispatch::BridgeBudget,
) -> Result<serde_json::Value, (StatusCode, Json<serde_json::Value>)> {
    use tokio::time::Instant;
    if budget.frontend.is_zero() {
        return Err((
            StatusCode::GATEWAY_TIMEOUT,
            Json(err_json("Frontend response timeout")),
        ));
    }
    let request_id = uuid::Uuid::new_v4().to_string();
    let admission_start = Instant::now();
    let tracks_mutation = admit_bridge_mutation(
        &state.app_state.session_checkpoint,
        &request_id,
        (category, target, method),
        pane_creation_target
            .as_ref()
            .map(|scope| (scope.terminal_ids.as_slice(), budget.admission)),
        params.get("id").and_then(serde_json::Value::as_str),
        interrupted.as_mut(),
    )
    .await
    .map_err(|error| (StatusCode::CONFLICT, Json(err_json(&error))))?;
    if category == "action" && pane_creation_target.is_some() {
        budget.admission = budget.admission.saturating_sub(admission_start.elapsed());
    }

    let (tx, rx) = tokio::sync::oneshot::channel();

    // Store the channel
    {
        let mut channels = match state.app_state.automation_channels.lock_or_err() {
            Ok(channels) => channels,
            Err(_) => {
                if tracks_mutation {
                    let _ = state
                        .app_state
                        .session_checkpoint
                        .finish_detached_mutation(&request_id);
                }
                return Err((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(err_json("Lock error")),
                ));
            }
        };
        channels.insert(request_id.clone(), tx);
    }

    // Emit event to frontend. The deadline travels with the request so the
    // frontend can tell a request it can still answer from one whose HTTP caller
    // has already been given up on (issue #606) — without it, a WebView that fell
    // behind spends main-thread time producing answers this function has already
    // stopped waiting for.
    // The wall-clock value travels to JavaScript, while the monotonic deadline
    // controls Rust's waiter. Capture both before emit so time spent emitting or
    // queued for delivery consumes the same one-shot budget instead of starting
    // a second five-second window afterwards.
    let response_start = Instant::now();
    let response_deadline = response_start + budget.frontend;
    let emitted_at_ms = crate::frontend_health::epoch_millis();
    let request = AutomationRequest {
        request_id: request_id.clone(),
        category: category.into(),
        target: target.into(),
        method: method.into(),
        params,
        pane_creation_target,
        emitted_at_ms,
        deadline_ms: emitted_at_ms.saturating_add(budget.frontend.as_millis() as u64),
    };

    dispatch::emit_admitted_request(
        &state.app_state,
        &request_id,
        tracks_mutation,
        interrupted.as_mut(),
        || state.app_handle.emit(EVENT_AUTOMATION_REQUEST, &request),
    )?;
    state.app_state.frontend_health.note_request_emitted();

    // Wait only through the absolute deadline captured before emit. Starting a
    // fresh relative timeout here would make `deadlineMs` lie to the frontend.
    let response = dispatch::wait_for_response(
        &state.app_state,
        &request_id,
        category,
        interrupted,
        wait_for_frontend_response_until(response_deadline, rx),
    )
    .await?;
    budget.frontend = budget.frontend.saturating_sub(response_start.elapsed());
    match response {
        Ok(Ok(data)) => Ok(data),
        Ok(Err(_)) => {
            // Channel dropped without response — clean up orphaned entry
            state.app_state.frontend_health.note_request_disconnect();
            if let Ok(mut channels) = state.app_state.automation_channels.lock_or_err() {
                channels.remove(&request_id);
            }
            Err((
                StatusCode::SERVICE_UNAVAILABLE,
                Json(err_json("Frontend bridge not connected")),
            ))
        }
        Err(_) => {
            // Timeout
            state.app_state.frontend_health.note_request_timeout();
            if let Ok(mut channels) = state.app_state.automation_channels.lock_or_err() {
                channels.remove(&request_id);
            }
            Err((
                StatusCode::GATEWAY_TIMEOUT,
                Json(err_json("Frontend response timeout")),
            ))
        }
    }
}

pub fn ok_json(msg: &str) -> serde_json::Value {
    serde_json::json!({ "success": true, "message": msg })
}

pub fn err_json(msg: &str) -> serde_json::Value {
    serde_json::json!({ "success": false, "error": msg })
}

/// Simple base64 decoder (no external crate needed).
pub fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    fn val(c: u8) -> Result<u8, String> {
        match c {
            b'A'..=b'Z' => Ok(c - b'A'),
            b'a'..=b'z' => Ok(c - b'a' + 26),
            b'0'..=b'9' => Ok(c - b'0' + 52),
            b'+' => Ok(62),
            b'/' => Ok(63),
            _ => Err(format!("Invalid base64 char: {c}")),
        }
    }

    let input: Vec<u8> = input
        .bytes()
        .filter(|&b| b != b'\n' && b != b'\r' && b != b' ')
        .collect();
    let mut out = Vec::with_capacity(input.len() * 3 / 4);

    let chunks = input.chunks(4);
    for chunk in chunks {
        let len = chunk.iter().filter(|&&b| b != b'=').count();
        if len < 2 {
            break;
        }

        let a = val(chunk[0])?;
        let b = val(chunk[1])?;
        out.push((a << 2) | (b >> 4));

        if len > 2 {
            let c = val(chunk[2])?;
            out.push((b << 4) | (c >> 2));
            if len > 3 {
                let d = val(chunk[3])?;
                out.push((c << 6) | d);
            }
        }
    }

    Ok(out)
}

/// Strip ANSI escape sequences from terminal output, returning plain text.
///
/// Removes CSI sequences (`\x1b[...X`), OSC sequences (`\x1b]...ST`),
/// and other escape sequences. Preserves printable text content.
pub fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();

    while let Some(c) = chars.next() {
        if c == '\x1b' {
            // ESC
            match chars.peek() {
                Some('[') => {
                    // CSI sequence: ESC [ ... (final byte 0x40-0x7E)
                    chars.next();
                    loop {
                        match chars.next() {
                            Some(c) if ('@'..='~').contains(&c) => break,
                            None => break,
                            _ => {}
                        }
                    }
                }
                Some(']') => {
                    // OSC sequence: ESC ] ... (terminated by BEL or ST)
                    chars.next();
                    loop {
                        match chars.next() {
                            Some('\x07') => break, // BEL
                            Some('\x1b') => {
                                // possible ST (ESC \)
                                if chars.peek() == Some(&'\\') {
                                    chars.next();
                                }
                                break;
                            }
                            None => break,
                            _ => {}
                        }
                    }
                }
                Some('(' | ')' | '*' | '+') => {
                    // Designate character set: ESC ( X
                    chars.next();
                    chars.next(); // skip the charset designator
                }
                Some(_) => {
                    // Other two-char escape: ESC X
                    chars.next();
                }
                None => {}
            }
        } else if c < '\x20' && c != '\n' && c != '\r' && c != '\t' {
            // Skip other control characters (but keep newline, CR, tab)
        } else {
            out.push(c);
        }
    }

    out
}

/// Process C-style escape sequences in a string into actual control characters.
///
/// MCP clients pass tool parameters as literal text, so `\r\n` arrives as the
/// four characters `\`, `r`, `\`, `n` rather than CR+LF.  This function converts
/// common escape sequences to their real byte values before writing to the PTY.
///
/// Supported sequences: `\\`, `\r`, `\n`, `\t`, `\0`, `\uXXXX` (4-digit hex).
pub fn unescape_terminal_input(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();

    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('\\') => out.push('\\'),
                Some('r') => out.push('\r'),
                Some('n') => out.push('\n'),
                Some('t') => out.push('\t'),
                Some('0') => out.push('\0'),
                Some('u') => {
                    let hex: String = chars.by_ref().take(4).collect();
                    if hex.len() == 4 {
                        if let Ok(code) = u32::from_str_radix(&hex, 16) {
                            if let Some(ch) = char::from_u32(code) {
                                out.push(ch);
                                continue;
                            }
                        }
                    }
                    // Invalid sequence — emit as-is
                    out.push('\\');
                    out.push('u');
                    out.push_str(&hex);
                }
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    out
}

#[cfg(test)]
mod tests;
