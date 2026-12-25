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
    let line = line_of(event)?;
    let _guard = WRITER.lock_or_err()?;
    write_line(path, previous, &line, limit)
}

/// 이 파일에 쓰는 스레드가 하나뿐일 때 쓴다. 다른 진단 파일의 쓰기를 기다리지 않는다.
pub(crate) fn append_unshared<T: Serialize>(
    path: &Path,
    previous: &str,
    event: &T,
    limit: u64,
) -> Result<(), AppError> {
    write_line(path, previous, &line_of(event)?, limit)
}

fn line_of<T: Serialize>(event: &T) -> Result<Vec<u8>, AppError> {
    let mut line = serde_json::to_vec(event)?;
    line.push(b'\n');
    Ok(line)
}

fn write_line(path: &Path, previous: &str, line: &[u8], limit: u64) -> Result<(), AppError> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let full = path.try_exists()? && path.metadata()?.len() + line.len() as u64 > limit;
    // 직전 파일을 바꾸지 못해도 기록을 멈추지 않는다. 가장 최근의 기록이 남아야 한다.
    let restart = full && fs::rename(path, path.with_file_name(previous)).is_err();
    let mut options = OpenOptions::new();
    if restart {
        options.write(true).truncate(true);
    } else {
        options.create(true).append(true);
    }
    options.open(path)?.write_all(line)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const PREVIOUS: &str = "events.previous.jsonl";

    fn lines(path: &Path) -> Vec<String> {
        fs::read_to_string(path)
            .unwrap_or_default()
            .lines()
            .map(str::to_owned)
            .collect()
    }

    #[test]
    fn a_full_file_becomes_the_previous_file_and_a_new_one_starts() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("nested").join("events.jsonl");
        for event in ["first", "second", "third"] {
            append(&path, PREVIOUS, &event, 20).expect("append");
        }

        assert_eq!(lines(&path), [r#""third""#]);
        assert_eq!(
            lines(&path.with_file_name(PREVIOUS)),
            [r#""first""#, r#""second""#]
        );
    }

    #[test]
    fn recording_continues_when_the_previous_file_cannot_be_replaced() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("events.jsonl");
        // 파일을 디렉터리 위로 옮길 수는 없다.
        let blocker = dir.path().join(PREVIOUS);
        fs::create_dir(&blocker).expect("blocker");
        fs::write(blocker.join("held"), "x").expect("held");

        for event in ["first", "second", "third"] {
            append_unshared(&path, PREVIOUS, &event, 20).expect("append");
        }

        assert_eq!(lines(&path), [r#""third""#]);
        assert!(blocker.join("held").exists());
    }
}
