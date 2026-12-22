//! ADR-0405. 네이티브 턴 표시에서만, 정리된 행도 있는 로그의 탐색 하한을 기억한다.
use crate::constants::{CODEX_LOG_FLOOR_CAPACITY, CODEX_LOG_FLOOR_TTL};
use crate::lock_ext::MutexExt;
use rusqlite::Connection;
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Instant, SystemTime};

#[derive(PartialEq)]
struct Key {
    path: PathBuf,
    created: SystemTime,
    process: String,
}

struct Floor {
    key: Key,
    first: i64,
    checked_at: Instant,
}

static FLOORS: LazyLock<Mutex<VecDeque<Floor>>> = LazyLock::new(Default::default);

pub(super) fn first_row(
    connection: &Connection,
    path: Option<&Path>,
    uuid: &str,
    now: Instant,
    scan: impl FnOnce() -> Result<i64, String>,
) -> Result<i64, String> {
    with_creation_time(
        connection,
        path.map(|p| (p, p.metadata().and_then(|m| m.created()).ok())),
        uuid,
        now,
        scan,
    )
}

fn with_creation_time(
    connection: &Connection,
    database: Option<(&Path, Option<SystemTime>)>,
    uuid: &str,
    now: Instant,
    scan: impl FnOnce() -> Result<i64, String>,
) -> Result<i64, String> {
    let Some((path, Some(created))) = database else {
        return scan();
    };
    // Codex가 자동 증가 키로 추가하는 스키마에서만 기존 번호가 하한이다.
    let supported = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='logs'
         AND instr(upper(sql),'AUTOINCREMENT')>0
         AND EXISTS (SELECT 1 FROM pragma_table_info('logs') WHERE name='id' AND pk=1 AND upper(type)='INTEGER'))",
        [], |row| row.get::<_,bool>(0));
    if !matches!(supported, Ok(true)) {
        return scan();
    }
    let key = Key {
        path: path.to_owned(),
        created,
        process: uuid.to_owned(),
    };
    let candidate = FLOORS.lock_or_err().ok().and_then(|entries| {
        entries
            .iter()
            .find(|entry| {
                entry.key == key
                    && now.saturating_duration_since(entry.checked_at) < CODEX_LOG_FLOOR_TTL
            })
            .map(|entry| entry.first)
    });
    if let Some(id) = candidate {
        // 최신 PID 귀속을 읽은 트랜잭션 안에서 확인한다. 정리된 첫 행은 신뢰하지 않는다.
        let retained = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM logs WHERE id=?1 AND process_uuid=?2)",
                (id, uuid),
                |row| row.get::<_, bool>(0),
            )
            .map_err(|error| error.to_string())?;
        if retained {
            return Ok(id);
        }
    }
    let first = scan()?;
    if let Ok(mut entries) = FLOORS.lock_or_err() {
        entries.retain(|entry| {
            entry.key != key
                && now.saturating_duration_since(entry.checked_at) < CODEX_LOG_FLOOR_TTL
        });
        if entries.len() >= CODEX_LOG_FLOOR_CAPACITY {
            entries.pop_front();
        }
        entries.push_back(Floor {
            key,
            first,
            checked_at: now,
        });
    }
    Ok(first)
}

#[cfg(test)]
mod tests;
