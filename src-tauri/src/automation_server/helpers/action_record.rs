//! 실행되지 못한 브리지 동작을 진단 기록에 남긴다 (ADR-0414).
//!
//! Remote·Automation·MCP의 동작은 프런트엔드에 닿기 전에 세션 승인에서 거절되거나,
//! 프런트엔드가 기한 안에 답하지 못하거나, 프런트엔드가 스스로 거절한다. 호출자는 오류
//! 문구 하나만 받고 앱에는 아무것도 남지 않았다. 어느 동작이 어디서 왜 멈췄는지를 남겨
//! "눌렀는데 안 된다"는 신고를 가른다.
use std::time::{Duration, Instant};

use axum::http::StatusCode;
use axum::Json;
use serde_json::Value;

use crate::app_log::clip;
use crate::constants::{
    APP_LOG_ACTION_TARGET_AUTOMATION, APP_LOG_ACTION_TARGET_MCP, APP_LOG_ACTION_TARGET_REMOTE,
    DIAGNOSTIC_ID_MAX_CHARS, DIAGNOSTIC_REASON_MAX_CHARS,
};
use crate::session_checkpoint::SessionCheckpointRuntime;

/// 브리지 요청을 보낸 표면.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BridgeOrigin {
    /// REST Automation API.
    Automation,
    Mcp,
    /// 휴대폰과 브라우저의 Remote 화면. 사람이 누른 동작이다.
    Remote,
}

/// 동작이 겨눈 대상을 가리키는 매개변수. 앞의 것이 더 좁은 대상이다.
const SUBJECT_KEYS: [&str; 4] = ["paneId", "terminalId", "workspaceId", "id"];
const UNKNOWN_ERROR: &str = "unknown";

/// 동작이 겨눈 대상. 매개변수가 프런트엔드로 넘어가기 전에 읽어 둔다.
fn subject(params: &Value) -> Option<String> {
    SUBJECT_KEYS
        .iter()
        .find_map(|key| params.get(*key)?.as_str())
        .map(|id| clip(id.to_owned(), DIAGNOSTIC_ID_MAX_CHARS))
}

/// 프런트엔드로 보낸 동작 하나. 결과가 정해지면 `finish`로 남긴다.
pub(super) struct Pending<'a> {
    origin: BridgeOrigin,
    target: &'a str,
    method: &'a str,
    subject: Option<String>,
    started: Instant,
}

/// 동작이면 보내기 전의 모습을 잡아 둔다. 조회는 남기지 않는다. 화면이 주기적으로 보내고,
/// 실패해도 바뀌는 것이 없다.
pub(super) fn begin<'a>(
    origin: BridgeOrigin,
    (category, target, method): (&str, &'a str, &'a str),
    params: &Value,
) -> Option<Pending<'a>> {
    (category == "action").then(|| Pending {
        origin,
        target,
        method,
        subject: subject(params),
        started: Instant::now(),
    })
}

impl Pending<'_> {
    /// 실행되지 못했으면 남긴다.
    pub(super) fn finish(
        self,
        checkpoint: &SessionCheckpointRuntime,
        result: &Result<Value, (StatusCode, Json<Value>)>,
    ) {
        record(
            checkpoint,
            Action {
                origin: self.origin,
                target: self.target,
                method: self.method,
                subject: self.subject,
                waited: self.started.elapsed(),
            },
            result,
        );
    }
}

/// 기록할 동작 하나.
struct Action<'a> {
    origin: BridgeOrigin,
    target: &'a str,
    method: &'a str,
    subject: Option<String>,
    waited: Duration,
}

fn error_of(body: &Value) -> String {
    clip(
        body.get("error")
            .and_then(Value::as_str)
            .unwrap_or(UNKNOWN_ERROR)
            .to_owned(),
        DIAGNOSTIC_REASON_MAX_CHARS,
    )
}

fn millis(duration: Duration) -> u64 {
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

/// 표면마다 기록 대상을 따로 쓴다. 기록 한도는 대상과 위치로 세므로, 에이전트의 동작이
/// 되풀이해 실패해도 사람이 누른 동작의 줄이 그 한도에 밀리지 않는다.
macro_rules! warn_by_origin {
    ($origin:expr, $($event:tt)*) => {
        match $origin {
            BridgeOrigin::Automation => {
                tracing::warn!(target: APP_LOG_ACTION_TARGET_AUTOMATION, $($event)*)
            }
            BridgeOrigin::Mcp => tracing::warn!(target: APP_LOG_ACTION_TARGET_MCP, $($event)*),
            BridgeOrigin::Remote => {
                tracing::warn!(target: APP_LOG_ACTION_TARGET_REMOTE, $($event)*)
            }
        }
    };
}

/// 실행되지 못한 동작을 남긴다. 실행된 동작은 남기지 않는다.
fn record(
    checkpoint: &SessionCheckpointRuntime,
    action: Action<'_>,
    result: &Result<Value, (StatusCode, Json<Value>)>,
) {
    let name = format!("{}.{}", action.target, action.method);
    let waited_ms = millis(action.waited);
    let subject = action.subject;
    match result {
        Ok(data) if data.get("success").and_then(Value::as_bool) == Some(false) => {
            warn_by_origin!(
                action.origin,
                action = name,
                subject,
                error = error_of(data),
                waited_ms,
                "bridge action failed in the frontend"
            );
        }
        Ok(_) => {}
        Err((status, Json(body))) => {
            // 회수가 도는 동안의 거절과 무응답은 그 회수가 원인이거나 원인을 나눠 가진다.
            let eviction = checkpoint.eviction_in_progress();
            let eviction_reason = eviction.map(|eviction| eviction.reason);
            let eviction_phase = eviction.map(|eviction| eviction.phase.name());
            let eviction_ms = eviction.map(|eviction| millis(eviction.elapsed));
            let eviction_targets = eviction.map(|eviction| eviction.targets);
            let eviction_failures = eviction
                .map(|eviction| eviction.failures)
                .filter(|failures| *failures > 0);
            if *status == StatusCode::CONFLICT {
                // 승인이 거절했거나 발행 전에 취소됐다. 프런트엔드가 실행하지 않았다.
                warn_by_origin!(
                    action.origin,
                    action = name,
                    subject,
                    error = error_of(body),
                    waited_ms,
                    eviction_reason,
                    eviction_phase,
                    eviction_ms,
                    eviction_targets,
                    eviction_failures,
                    "bridge action was refused"
                );
            } else {
                // 기한 안에 답이 없었거나 전달하지 못했다. 늦게 실행됐을 수 있다.
                warn_by_origin!(
                    action.origin,
                    action = name,
                    subject,
                    status = status.as_u16(),
                    error = error_of(body),
                    waited_ms,
                    eviction_reason,
                    eviction_phase,
                    eviction_ms,
                    eviction_targets,
                    eviction_failures,
                    "bridge action did not complete"
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::AppState;
    use serde_json::json;

    fn action<'a>(origin: BridgeOrigin, target: &'a str, method: &'a str) -> Action<'a> {
        Action {
            origin,
            target,
            method,
            subject: Some("pane-1".into()),
            waited: Duration::from_millis(3),
        }
    }

    fn refusal(error: &str) -> Result<Value, (StatusCode, Json<Value>)> {
        Err((
            StatusCode::CONFLICT,
            Json(json!({ "success": false, "error": error })),
        ))
    }

    #[test]
    fn a_query_is_not_recorded() {
        assert!(begin(
            BridgeOrigin::Remote,
            ("query", "workspaces", "list"),
            &json!({ "id": "ws-1" })
        )
        .is_none());
    }

    #[test]
    fn a_refused_action_is_recorded_as_the_request_it_started_as() {
        let captured = crate::app_log::Captured::start();
        let state = AppState::new();

        let pending = begin(
            BridgeOrigin::Remote,
            ("action", "panes", "closeById"),
            &json!({ "paneId": "pane-7", "remoteLeaseId": "lease" }),
        )
        .unwrap();
        pending.finish(
            &state.session_checkpoint,
            &refusal("hidden terminal eviction is in progress"),
        );

        let entries = captured.entries();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["target"], "laymux::action::remote");
        assert_eq!(entries[0]["message"], "bridge action was refused");
        assert_eq!(entries[0]["fields"]["action"], "panes.closeById");
        assert_eq!(entries[0]["fields"]["subject"], "pane-7");
    }

    #[test]
    fn a_completed_action_is_not_recorded() {
        let captured = crate::app_log::Captured::start();
        let state = AppState::new();

        record(
            &state.session_checkpoint,
            action(BridgeOrigin::Remote, "panes", "closeById"),
            &Ok(json!({ "success": true, "data": { "paneId": "pane-1" } })),
        );
        // 성공 표시가 없는 답도 실패가 아니다.
        record(
            &state.session_checkpoint,
            action(BridgeOrigin::Mcp, "panes", "clear"),
            &Ok(json!({ "cleared": [] })),
        );

        assert!(captured.entries().is_empty());
    }

    #[test]
    fn an_action_refused_during_an_eviction_carries_what_that_eviction_was_doing() {
        let captured = crate::app_log::Captured::start();
        let state = AppState::new();
        let targets = ["hidden-1".to_string(), "hidden-2".to_string()];
        let eviction = state.session_checkpoint.evict_for_test(&targets);
        let error = state
            .session_checkpoint
            .begin_detached_mutation("close-request")
            .unwrap_err();

        record(
            &state.session_checkpoint,
            action(BridgeOrigin::Remote, "panes", "closeById"),
            &refusal(&error),
        );
        drop(eviction);

        let entries = captured.entries();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["level"], "warn");
        assert_eq!(entries[0]["target"], "laymux::action::remote");
        assert_eq!(entries[0]["message"], "bridge action was refused");
        let fields = &entries[0]["fields"];
        assert_eq!(fields["action"], "panes.closeById");
        assert_eq!(fields["subject"], "pane-1");
        assert_eq!(fields["error"], "hidden terminal eviction is in progress");
        assert_eq!(fields["waited_ms"], "3");
        assert_eq!(fields["eviction_reason"], "eviction");
        assert_eq!(fields["eviction_phase"], "drain");
        assert_eq!(fields["eviction_targets"], "2");
        assert!(fields["eviction_ms"]
            .as_str()
            .unwrap()
            .parse::<u64>()
            .is_ok());
        assert!(fields.get("eviction_failures").is_none());
        assert!(fields.get("status").is_none());
    }

    #[test]
    fn a_refusal_with_no_eviction_running_carries_no_eviction_fields() {
        let captured = crate::app_log::Captured::start();
        let state = AppState::new();

        record(
            &state.session_checkpoint,
            action(BridgeOrigin::Automation, "panes", "split"),
            &refusal("pane creation timed out waiting for hidden terminal eviction"),
        );

        let entries = captured.entries();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["target"], "laymux::action::automation");
        assert_eq!(
            entries[0]["fields"],
            json!({
                "action": "panes.split",
                "subject": "pane-1",
                "error": "pane creation timed out waiting for hidden terminal eviction",
                "waited_ms": "3",
            })
        );
    }

    #[test]
    fn an_action_the_frontend_never_answered_is_recorded_with_its_status() {
        let captured = crate::app_log::Captured::start();
        let state = AppState::new();

        record(
            &state.session_checkpoint,
            Action {
                subject: None,
                waited: Duration::from_millis(5_004),
                ..action(BridgeOrigin::Mcp, "panes", "clear")
            },
            &Err((
                StatusCode::GATEWAY_TIMEOUT,
                Json(json!({ "success": false, "error": "Frontend response timeout" })),
            )),
        );

        let entries = captured.entries();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["target"], "laymux::action::mcp");
        assert_eq!(entries[0]["message"], "bridge action did not complete");
        assert_eq!(
            entries[0]["fields"],
            json!({
                "action": "panes.clear",
                "status": "504",
                "error": "Frontend response timeout",
                "waited_ms": "5004",
            })
        );
    }

    #[test]
    fn an_action_the_frontend_rejected_is_recorded_with_its_reason() {
        let captured = crate::app_log::Captured::start();
        let state = AppState::new();

        record(
            &state.session_checkpoint,
            action(BridgeOrigin::Remote, "panes", "closeById"),
            &Ok(json!({ "success": false, "error": "Pane 'pane-1' not found" })),
        );
        record(
            &state.session_checkpoint,
            action(BridgeOrigin::Remote, "panes", "closeById"),
            &Ok(json!({ "success": false })),
        );

        let entries = captured.entries();
        assert_eq!(entries.len(), 2);
        assert_eq!(
            entries[0]["message"],
            "bridge action failed in the frontend"
        );
        assert_eq!(entries[0]["fields"]["error"], "Pane 'pane-1' not found");
        assert_eq!(entries[1]["fields"]["error"], "unknown");
    }

    #[test]
    fn a_long_reason_and_a_long_subject_are_cut() {
        let captured = crate::app_log::Captured::start();
        let state = AppState::new();

        record(
            &state.session_checkpoint,
            Action {
                subject: subject(&json!({ "paneId": "p".repeat(500) })),
                ..action(BridgeOrigin::Mcp, "panes", "closeById")
            },
            &refusal(&"e".repeat(5_000)),
        );

        let fields = &captured.entries()[0]["fields"];
        let chars = |name: &str| fields[name].as_str().unwrap().chars().count();
        assert_eq!(chars("subject"), DIAGNOSTIC_ID_MAX_CHARS + 1);
        assert_eq!(chars("error"), DIAGNOSTIC_REASON_MAX_CHARS + 1);
    }

    #[test]
    fn the_subject_is_the_narrowest_target_the_request_names() {
        assert_eq!(
            subject(&json!({ "id": "ws-1", "paneId": "pane-9" })),
            Some("pane-9".into())
        );
        assert_eq!(
            subject(&json!({ "terminalId": "terminal-pane-2", "workspaceId": "ws-1" })),
            Some("terminal-pane-2".into())
        );
        assert_eq!(subject(&json!({ "id": "ws-1" })), Some("ws-1".into()));
        assert_eq!(subject(&json!({ "paneId": 3, "direction": "left" })), None);
        assert_eq!(subject(&json!({})), None);
    }

    #[test]
    fn one_surface_failing_repeatedly_does_not_push_out_another_surface() {
        let captured = crate::app_log::Captured::start();
        let state = AppState::new();
        let burst = crate::constants::APP_LOG_CALLSITE_BURST as usize;

        // 에이전트가 한도를 넘겨 실패한다.
        for _ in 0..burst * 2 {
            record(
                &state.session_checkpoint,
                action(BridgeOrigin::Mcp, "panes", "stack"),
                &refusal("hidden terminal eviction is in progress"),
            );
        }
        let programmatic = captured.entries().len();
        // 그 뒤에 사람이 누른 동작이 거절된다.
        record(
            &state.session_checkpoint,
            action(BridgeOrigin::Remote, "panes", "closeById"),
            &refusal("hidden terminal eviction is in progress"),
        );

        assert_eq!(programmatic, burst);
        let entries = captured.entries();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["target"], "laymux::action::remote");
        assert_eq!(entries[0]["fields"]["action"], "panes.closeById");
    }
}
