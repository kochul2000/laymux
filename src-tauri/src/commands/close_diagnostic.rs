//! 명시적 종료 디버깅용. 문자열 원문과 사용자 지정 경로를 IPC로 받지 않는다.
use crate::constants::{EXIT_LOG, EXIT_LOG_MAX_BYTES, EXIT_PREVIOUS_LOG};
use crate::{error::AppError, lock_ext::MutexExt, state::AppState};
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::sync::{Arc, Mutex};
use tauri::State;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Action {
    Geometry,
    Discover,
    Inspect,
    Interrupt,
    Dismiss,
    Resize,
    Clear,
    Select,
    Submit,
    Response,
    SessionTab,
    Seal,
    Reuse,
    Partial,
    Save,
    Observe,
    Recheck,
    Write,
    Complete,
    Release,
    Interrupting,
    Settling,
    Caching,
    Closing,
    Close,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Outcome {
    Start,
    Ok,
    Timeout,
    Failed,
    Cancelled,
    Forced,
    Warning,
    Limit,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Marker {
    Single,
    Double,
    Missing,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Composer {
    Empty,
    Draft,
    Continuation,
    Blocked,
    Missing,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CloseDiagnostic {
    attempt: u64,
    seq: u32,
    elapsed_ms: u64,
    action: Action,
    outcome: Outcome,
    #[serde(skip_serializing_if = "Option::is_none")]
    target: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    round: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    marker: Option<Marker>,
    #[serde(skip_serializing_if = "Option::is_none")]
    composer: Option<Composer>,
    #[serde(skip_serializing_if = "Option::is_none")]
    completed: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    total: Option<u32>,
}

#[tauri::command(async)]
pub fn record_close_diagnostic(
    state: State<'_, Arc<AppState>>,
    event: CloseDiagnostic,
) -> Result<(), String> {
    if !state.app_update.is_closing() {
        return Err("No active close".into());
    }
    let path = crate::local_state::state_path()?.with_file_name(EXIT_LOG);
    Ok(append(&path, &event, EXIT_LOG_MAX_BYTES)?)
}

fn append(path: &Path, event: &CloseDiagnostic, limit: u64) -> Result<(), AppError> {
    static WRITER: Mutex<()> = Mutex::new(());
    let mut line = serde_json::to_vec(event)?;
    line.push(b'\n');
    let _guard = WRITER.lock_or_err()?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    if path.try_exists()? && path.metadata()?.len() + line.len() as u64 > limit {
        fs::rename(path, path.with_file_name(EXIT_PREVIOUS_LOG))?;
    }
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)?
        .write_all(&line)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(seq: u32) -> CloseDiagnostic {
        serde_json::from_value(serde_json::json!({
            "attempt": 123456789, "seq": seq, "elapsedMs": 391,
            "action": "clear", "outcome": "timeout", "target": 1, "round": 2,
            "marker": "double", "composer": "draft", "completed": 0, "total": 1
        }))
        .unwrap()
    }

    #[test]
    fn log_rejects_untrusted_text_and_preserves_diagnostic_fields() {
        let value = serde_json::to_value(event(1)).unwrap();
        assert_eq!(value["marker"], "double");
        for key in [
            "action",
            "outcome",
            "marker",
            "composer",
            "terminalId",
            "error",
            "screen",
            "token",
            "target",
        ] {
            let mut bad = value.clone();
            bad[key] = "sensitive text".into();
            assert!(
                serde_json::from_value::<CloseDiagnostic>(bad).is_err(),
                "{key}"
            );
        }
    }

    #[test]
    fn rotation_keeps_two_bounded_files_with_complete_lines() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested").join(EXIT_LOG);
        let limit = (serde_json::to_vec(&event(1)).unwrap().len() as u64 + 1) * 2;
        for seq in 1..=5 {
            append(&path, &event(seq), limit).unwrap();
        }
        for (file, expected) in [
            (path.with_file_name(EXIT_PREVIOUS_LOG), vec![3, 4]),
            (path, vec![5]),
        ] {
            let contents = fs::read_to_string(file).unwrap();
            assert!(contents.ends_with('\n') && contents.len() as u64 <= limit);
            let seq: Vec<_> = contents
                .lines()
                .map(|line| serde_json::from_str::<CloseDiagnostic>(line).unwrap().seq)
                .collect();
            assert_eq!(seq, expected);
        }
    }
}
