//! 크기 제한이 있는 진단 파일. 가득 차면 직전 파일 하나만 남기고 교체한다.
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

/// JSON이 아닌 기록 하나를 통째로 덧붙인다. 부르는 쪽이 줄바꿈까지 담는다.
pub(crate) fn append_text(
    path: &Path,
    previous: &str,
    text: &[u8],
    limit: u64,
) -> Result<(), AppError> {
    write_line(path, previous, text, limit)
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
    let restart = full && !rotate(path, &path.with_file_name(previous));
    let mut options = OpenOptions::new();
    if restart {
        // 다른 기록자가 방금 옮겨 갔으면 파일이 없다.
        options.create(true).write(true).truncate(true);
    } else {
        options.create(true).append(true);
    }
    options.open(path)?.write_all(line)?;
    Ok(())
}

/// 가득 찬 파일을 직전 파일로 옮긴다. 옮기지 못했으면 거짓이고, 호출한 쪽이 파일을 비운다.
fn rotate(path: &Path, kept: &Path) -> bool {
    if fs::rename(path, kept).is_ok() {
        return true;
    }
    // 파일을 읽고 있는 프로그램은 이름 바꾸기만 막는 일이 많다. 내용을 베껴 둔다.
    let _ = fs::copy(path, kept);
    false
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

    /// 기록을 따라 읽는 프로그램은 파일의 이름 바꾸기만 막는다 (`Get-Content -Wait`).
    #[cfg(windows)]
    #[test]
    fn a_file_that_is_being_read_keeps_its_lines_in_the_previous_file() {
        use std::os::windows::fs::OpenOptionsExt;
        const SHARE_READ_WRITE: u32 = 0x1 | 0x2;

        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("events.jsonl");
        append_unshared(&path, PREVIOUS, &"first", 20).expect("append");
        let reader = OpenOptions::new()
            .read(true)
            .share_mode(SHARE_READ_WRITE)
            .open(&path)
            .expect("reader");

        for event in ["second", "third"] {
            append_unshared(&path, PREVIOUS, &event, 20).expect("append");
        }
        drop(reader);

        assert_eq!(lines(&path), [r#""third""#]);
        assert_eq!(
            lines(&path.with_file_name(PREVIOUS)),
            [r#""first""#, r#""second""#]
        );
    }
}
