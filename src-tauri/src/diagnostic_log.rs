//! 크기 제한이 있는 JSONL 진단 파일. 가득 차면 직전 파일 하나만 남기고 교체한다.
use crate::{error::AppError, lock_ext::MutexExt};
use serde::Serialize;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::sync::Mutex;

/// Append one complete line. `previous` is the sibling file name kept on rotation.
pub(crate) fn append<T: Serialize>(
    path: &Path,
    previous: &str,
    event: &T,
    limit: u64,
) -> Result<(), AppError> {
    static WRITER: Mutex<()> = Mutex::new(());
    let mut line = serde_json::to_vec(event)?;
    line.push(b'\n');
    let _guard = WRITER.lock_or_err()?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    if path.try_exists()? && path.metadata()?.len() + line.len() as u64 > limit {
        fs::rename(path, path.with_file_name(previous))?;
    }
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)?
        .write_all(&line)?;
    Ok(())
}
