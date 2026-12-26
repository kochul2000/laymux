//! 사람 입력 뒤 첫 출력이 그려지기까지의 지연을 진단 기록에 남긴다 (ADR-0413).
//!
//! 표본을 재고 기준과 견주는 일은 WebView가 한다. 여기서는 받은 값을 파일의 한 줄로
//! 바꾸기만 한다.
use serde::Deserialize;

use crate::constants::{
    APP_LOG_INPUT_ECHO_TARGET as TARGET, INPUT_ECHO_MAX_MS, INPUT_ECHO_TERMINAL_ID_MAX_CHARS,
};

/// 기준을 넘은 한 입력. 구간은 밀리초이고 모두 더하면 `total_ms`다.
///
/// 기준과 견주는 것은 `total_ms`에서 `pty_ms`를 뺀 값이다.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SlowTerminalInputEcho {
    terminal_id: String,
    total_ms: f64,
    /// 키 이벤트가 생긴 때부터 그 처리기가 돌기까지. IME 확정처럼 이벤트 밖에서 나온 입력에는 없다.
    #[serde(default)]
    key_ms: Option<f64>,
    host_ms: f64,
    write_ms: f64,
    pty_ms: f64,
    delivery_ms: f64,
    notice_ms: f64,
    pull_ms: f64,
    queue_ms: f64,
    parse_ms: f64,
    /// 창이 가려져 그릴 프레임이 없으면 없다.
    #[serde(default)]
    render_ms: Option<f64>,
    queued_bytes: u64,
    /// 앞선 기록 뒤로 프론트가 한도 때문에 보내지 않은 느린 표본의 수.
    #[serde(default)]
    suppressed: u32,
}

/// 한 구간의 표본 분포. `own`은 PTY 쪽 시간을 뺀 지연이다.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TerminalInputEchoSummary {
    window_ms: f64,
    samples: u32,
    slow: u32,
    /// 출력이 오지 않아 재기를 그만둔 입력의 수.
    abandoned: u32,
    p95_ms: f64,
    own_p50_ms: f64,
    own_p95_ms: f64,
    own_max_ms: f64,
    pty_p95_ms: f64,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TerminalInputEchoReport {
    Slow(SlowTerminalInputEcho),
    Summary(TerminalInputEchoSummary),
}

/// 파일에 남길 밀리초. WebView가 보낸 값이라 범위를 믿지 않는다.
fn whole_ms(value: f64) -> u64 {
    value.clamp(0.0, INPUT_ECHO_MAX_MS).round() as u64
}

pub(crate) fn record(report: TerminalInputEchoReport) {
    match report {
        TerminalInputEchoReport::Slow(echo) => {
            let terminal_id =
                crate::app_log::clip(echo.terminal_id, INPUT_ECHO_TERMINAL_ID_MAX_CHARS);
            let total_ms = whole_ms(echo.total_ms);
            let key_ms = echo.key_ms.map(whole_ms);
            let host_ms = whole_ms(echo.host_ms);
            let write_ms = whole_ms(echo.write_ms);
            let pty_ms = whole_ms(echo.pty_ms);
            let delivery_ms = whole_ms(echo.delivery_ms);
            let notice_ms = whole_ms(echo.notice_ms);
            let pull_ms = whole_ms(echo.pull_ms);
            let queue_ms = whole_ms(echo.queue_ms);
            let parse_ms = whole_ms(echo.parse_ms);
            let render_ms = echo.render_ms.map(whole_ms);
            let queued_bytes = echo.queued_bytes;
            let suppressed = (echo.suppressed > 0).then_some(echo.suppressed);
            tracing::warn!(
                target: TARGET,
                terminal_id,
                total_ms,
                key_ms,
                host_ms,
                write_ms,
                pty_ms,
                delivery_ms,
                notice_ms,
                pull_ms,
                queue_ms,
                parse_ms,
                render_ms,
                queued_bytes,
                suppressed,
                "terminal input echo was slow"
            );
        }
        TerminalInputEchoReport::Summary(summary) => {
            let window_ms = whole_ms(summary.window_ms);
            let p95_ms = whole_ms(summary.p95_ms);
            let own_p50_ms = whole_ms(summary.own_p50_ms);
            let own_p95_ms = whole_ms(summary.own_p95_ms);
            let own_max_ms = whole_ms(summary.own_max_ms);
            let pty_p95_ms = whole_ms(summary.pty_p95_ms);
            tracing::info!(
                target: TARGET,
                window_ms,
                samples = summary.samples,
                slow = summary.slow,
                abandoned = summary.abandoned,
                p95_ms,
                own_p50_ms,
                own_p95_ms,
                own_max_ms,
                pty_p95_ms,
                "terminal input echo summary"
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn report(value: serde_json::Value) -> TerminalInputEchoReport {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn a_slow_input_is_recorded_with_every_stage_in_whole_milliseconds() {
        let captured = crate::app_log::Captured::start();

        record(report(json!({
            "kind": "slow",
            "terminalId": "terminal-pane-1",
            "totalMs": 312.4,
            "keyMs": 2.2,
            "hostMs": 180.6,
            "writeMs": 0.4,
            "ptyMs": 11.0,
            "deliveryMs": 5.5,
            "noticeMs": 40.0,
            "pullMs": 20.0,
            "queueMs": 35.0,
            "parseMs": 4.0,
            "renderMs": 13.7,
            "queuedBytes": 65536,
            "suppressed": 3,
        })));

        let entries = captured.entries();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["level"], "warn");
        assert_eq!(entries[0]["target"], "laymux::input_echo");
        assert_eq!(entries[0]["message"], "terminal input echo was slow");
        assert_eq!(
            entries[0]["fields"],
            json!({
                "terminal_id": "terminal-pane-1",
                "total_ms": "312",
                "key_ms": "2",
                "host_ms": "181",
                "write_ms": "0",
                "pty_ms": "11",
                "delivery_ms": "6",
                "notice_ms": "40",
                "pull_ms": "20",
                "queue_ms": "35",
                "parse_ms": "4",
                "render_ms": "14",
                "queued_bytes": "65536",
                "suppressed": "3",
            })
        );
    }

    #[test]
    fn stages_that_were_not_measured_are_left_out() {
        let captured = crate::app_log::Captured::start();

        record(report(json!({
            "kind": "slow",
            "terminalId": "t",
            "totalMs": 200.0,
            "hostMs": 0.0,
            "writeMs": 0.0,
            "ptyMs": 0.0,
            "deliveryMs": 0.0,
            "noticeMs": 0.0,
            "pullMs": 0.0,
            "queueMs": 200.0,
            "parseMs": 0.0,
            "queuedBytes": 0,
        })));

        let fields = &captured.entries()[0]["fields"];
        for absent in ["key_ms", "render_ms", "suppressed"] {
            assert!(fields.get(absent).is_none(), "{absent} in {fields}");
        }
        assert_eq!(fields["queue_ms"], "200");
    }

    #[test]
    fn values_the_page_could_not_have_measured_are_bounded() {
        let captured = crate::app_log::Captured::start();

        record(report(json!({
            "kind": "slow",
            "terminalId": "x".repeat(500),
            "totalMs": 1e300,
            "hostMs": -5.0,
            "writeMs": 0.0,
            "ptyMs": 0.0,
            "deliveryMs": 0.0,
            "noticeMs": 0.0,
            "pullMs": 0.0,
            "queueMs": 0.0,
            "parseMs": 0.0,
            "queuedBytes": 0,
        })));

        let fields = &captured.entries()[0]["fields"];
        assert_eq!(fields["total_ms"], "3600000");
        assert_eq!(fields["host_ms"], "0");
        assert_eq!(fields["terminal_id"].as_str().unwrap().chars().count(), 65);
    }

    #[test]
    fn a_summary_is_recorded_at_the_information_level() {
        let captured = crate::app_log::Captured::start();

        record(report(json!({
            "kind": "summary",
            "windowMs": 600_000.0,
            "samples": 812,
            "slow": 2,
            "abandoned": 1,
            "p95Ms": 31.5,
            "ownP50Ms": 9.4,
            "ownP95Ms": 22.0,
            "ownMaxMs": 410.0,
            "ptyP95Ms": 12.2,
        })));

        let entries = captured.entries();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["level"], "info");
        assert_eq!(entries[0]["target"], "laymux::input_echo");
        assert_eq!(entries[0]["message"], "terminal input echo summary");
        assert_eq!(
            entries[0]["fields"],
            json!({
                "window_ms": "600000",
                "samples": "812",
                "slow": "2",
                "abandoned": "1",
                "p95_ms": "32",
                "own_p50_ms": "9",
                "own_p95_ms": "22",
                "own_max_ms": "410",
                "pty_p95_ms": "12",
            })
        );
    }

    #[test]
    fn a_report_with_a_field_this_build_does_not_know_is_refused() {
        let unknown = serde_json::from_value::<TerminalInputEchoReport>(json!({
            "kind": "summary",
            "windowMs": 1.0,
            "samples": 1,
            "slow": 0,
            "abandoned": 0,
            "p95Ms": 1.0,
            "ownP50Ms": 1.0,
            "ownP95Ms": 1.0,
            "ownMaxMs": 1.0,
            "ptyP95Ms": 1.0,
            "typed": "secret",
        }));
        assert!(unknown.is_err());
    }
}
