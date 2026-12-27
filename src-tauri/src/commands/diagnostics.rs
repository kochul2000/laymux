//! 진단 기록의 앱 내부 IPC (ADR-0412, ADR-0413). Automation·Remote·MCP에는 내지 않는다.
use crate::app_log::FrontendLog;
use crate::diagnostics_export::Exported;
use crate::terminal_input_echo::TerminalInputEchoReport;

/// WebView의 오류와 경고를 진단 파일로 보낸다.
#[tauri::command(async)]
pub fn record_frontend_log(entry: FrontendLog) -> Result<(), String> {
    crate::app_log::record_frontend(entry);
    Ok(())
}

/// 사람 입력 뒤 첫 출력까지의 지연 표본을 진단 파일로 보낸다 (ADR-0413).
#[tauri::command(async)]
pub fn record_terminal_input_echo(report: TerminalInputEchoReport) -> Result<(), String> {
    crate::terminal_input_echo::record(report);
    Ok(())
}

/// 진단 파일들을 한 묶음으로 만들고 그 경로를 돌려준다. 대상과 위치는 Rust가 정한다.
#[tauri::command(async)]
pub fn export_diagnostics() -> Result<Exported, String> {
    Ok(crate::diagnostics_export::export_current()?)
}
