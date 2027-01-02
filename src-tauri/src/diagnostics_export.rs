//! 진단 파일들을 한 묶음으로 내보낸다 (ADR-0412).
//!
//! 넣을 파일과 만들 위치는 여기서 정한다. 호출자는 경로를 고르지 못한다.
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

use serde::Serialize;

use crate::app_log::Scrubber;
use crate::constants::{
    APP_LOG, APP_PREVIOUS_LOG, BUILD_KIND, CHECKPOINT_LOG, CHECKPOINT_PREVIOUS_LOG, CRASH_LOG,
    CRASH_PREVIOUS_LOG, DIAGNOSTICS_EXPORT_APP, DIAGNOSTICS_EXPORT_DIR,
    DIAGNOSTICS_EXPORT_FILE_MAX_BYTES, DIAGNOSTICS_EXPORT_KEEP, DIAGNOSTICS_EXPORT_PARTIAL_MAX_AGE,
    DIAGNOSTICS_EXPORT_PREFIX, EXIT_LOG, EXIT_PREVIOUS_LOG, LIFECYCLE_LOG, LIFECYCLE_PREVIOUS_LOG,
    PTY_DAEMON_LOG_FILE, PTY_DAEMON_PREVIOUS_LOG_FILE, WEBVIEW_RECOVERY_HISTORY_FILE,
};
use crate::error::AppError;
use crate::lock_ext::MutexExt;

#[cfg(test)]
mod tests;

const SUMMARY: &str = "summary.json";
const BUNDLE_EXTENSION: &str = ".zip";
const PARTIAL_EXTENSION: &str = ".partial";
/// 묶음 이름에 넣는 시각의 길이. `YYYYMMDD-HHMMSS`.
const STAMP_LENGTH: usize = 15;

/// 파일의 형식. 묶음에 넣기 전에 내용을 가리는 방법이 다르다.
#[derive(Clone, Copy)]
enum Kind {
    /// 줄마다 JSON 값 하나.
    JsonLines,
    /// JSON 문서 하나.
    Json,
    /// 자유 문구.
    Text,
}

/// 묶음에 넣을 후보 하나.
struct Source {
    /// 묶음 안의 이름.
    name: String,
    path: PathBuf,
    kind: Kind,
}

/// 묶음에 넣을 후보의 전체 목록. 여기에 없는 파일은 묶음에 들어가지 않는다.
pub(crate) struct Sources(Vec<Source>);

impl Sources {
    /// `daemon_logs`는 `(세대 이름, 로그 경로)`다.
    fn from_dirs(
        state_dir: &Path,
        cache_dir: Option<&Path>,
        config_dir: Option<&Path>,
        daemon_logs: Vec<(String, PathBuf)>,
    ) -> Self {
        let mut sources = Vec::new();
        let mut add =
            |name: String, path: PathBuf, kind: Kind| sources.push(Source { name, path, kind });
        for name in [
            APP_LOG,
            APP_PREVIOUS_LOG,
            LIFECYCLE_LOG,
            LIFECYCLE_PREVIOUS_LOG,
            EXIT_LOG,
            EXIT_PREVIOUS_LOG,
            CHECKPOINT_LOG,
            CHECKPOINT_PREVIOUS_LOG,
        ] {
            add(name.to_owned(), state_dir.join(name), Kind::JsonLines);
        }
        if let Some(cache_dir) = cache_dir {
            for name in [
                crate::render_incidents::FILE_NAME,
                WEBVIEW_RECOVERY_HISTORY_FILE,
            ] {
                add(name.to_owned(), cache_dir.join(name), Kind::Json);
            }
        }
        if let Some(config_dir) = config_dir {
            for name in [CRASH_LOG, CRASH_PREVIOUS_LOG] {
                add(name.to_owned(), config_dir.join(name), Kind::Text);
            }
        }
        for (generation, path) in daemon_logs {
            for name in [PTY_DAEMON_LOG_FILE, PTY_DAEMON_PREVIOUS_LOG_FILE] {
                add(
                    format!("daemon/{generation}/{name}"),
                    path.with_file_name(name),
                    Kind::Text,
                );
            }
        }
        Self(sources)
    }

    fn for_current_install(state_dir: &Path) -> Self {
        let daemon_logs = crate::pty_daemon::DaemonRoot::for_current_build()
            .map(|root| root.generations())
            .unwrap_or_default()
            .into_iter()
            .map(|generation| (generation.generation(), generation.log_file()))
            .collect();
        Self::from_dirs(
            state_dir,
            crate::settings::cache_dir_path().as_deref(),
            crate::settings::dirs_config_path().as_deref(),
            daemon_logs,
        )
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Exported {
    /// 만든 묶음의 절대 경로.
    pub path: String,
    /// 묶음에 넣은 진단 파일 수.
    pub files: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    app: &'static str,
    version: &'static str,
    build: &'static str,
    os: &'static str,
    arch: &'static str,
    exported_at_ms: u64,
    files: Vec<Included>,
    /// 후보였지만 없던 파일.
    missing: Vec<String>,
    /// 있었지만 읽지 못한 파일.
    unreadable: Vec<Unreadable>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Included {
    name: String,
    bytes: u64,
    /// 상한을 넘어 끝부분만 넣었다.
    truncated: bool,
}

#[derive(Serialize)]
struct Unreadable {
    name: String,
    error: String,
}

/// 실행 중인 앱의 진단 파일을 묶는다.
pub fn export_current() -> Result<Exported, AppError> {
    // 같은 초의 두 요청은 같은 이름을 쓴다. 차례로 만든다.
    static EXPORTING: Mutex<()> = Mutex::new(());
    let _exporting = EXPORTING.lock_or_err()?;
    // 방금 일어난 일까지 묶음에 들어가게 한다.
    crate::app_log::flush();
    let state = crate::local_state::state_path()?;
    let state_dir = state
        .parent()
        .ok_or_else(|| AppError::Other("the state file has no directory".into()))?;
    export(
        &Sources::for_current_install(state_dir),
        &state_dir.join(DIAGNOSTICS_EXPORT_DIR),
        &Scrubber::for_current_user(),
        crate::frontend_health::epoch_millis(),
    )
}

fn export(
    sources: &Sources,
    dir: &Path,
    scrubber: &Scrubber,
    now_ms: u64,
) -> Result<Exported, AppError> {
    std::fs::create_dir_all(dir)?;
    let name = format!(
        "{DIAGNOSTICS_EXPORT_PREFIX}{}{BUNDLE_EXTENSION}",
        utc_stamp(now_ms / 1_000)
    );
    let path = dir.join(&name);
    // 완성된 묶음만 그 이름으로 보이게 한다. 함께 뜬 다른 앱과 만드는 중인 파일을 나눠 쓰지 않는다.
    let partial = dir.join(format!("{name}.{}{PARTIAL_EXTENSION}", std::process::id()));
    let written = write_bundle(sources, &partial, scrubber, now_ms)
        .and_then(|files| Ok(std::fs::rename(&partial, &path).map(|()| files)?));
    let files = match written {
        Ok(files) => files,
        Err(error) => {
            let _ = std::fs::remove_file(&partial);
            return Err(error);
        }
    };
    prune(dir, &path, SystemTime::now());
    Ok(Exported {
        path: path.to_string_lossy().into_owned(),
        files,
    })
}

fn write_bundle(
    sources: &Sources,
    path: &Path,
    scrubber: &Scrubber,
    now_ms: u64,
) -> Result<usize, AppError> {
    let zip_error = |error: zip::result::ZipError| AppError::Other(error.to_string());
    let options =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let mut bundle = zip::ZipWriter::new(File::create(path)?);
    let mut summary = Summary {
        app: DIAGNOSTICS_EXPORT_APP,
        version: env!("CARGO_PKG_VERSION"),
        build: BUILD_KIND,
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        exported_at_ms: now_ms,
        files: Vec::new(),
        missing: Vec::new(),
        unreadable: Vec::new(),
    };
    for source in &sources.0 {
        let (bytes, truncated) = match read_tail(&source.path, DIAGNOSTICS_EXPORT_FILE_MAX_BYTES) {
            Ok(read) => read,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                summary.missing.push(source.name.clone());
                continue;
            }
            Err(error) => {
                summary.unreadable.push(Unreadable {
                    name: source.name.clone(),
                    error: error.to_string(),
                });
                continue;
            }
        };
        let text = String::from_utf8_lossy(&bytes);
        // 자른 내용은 줄과 글자의 가운데에서 시작한다. 첫 줄바꿈까지 버린다.
        let text = match text.find('\n') {
            Some(newline) if truncated => &text[newline + 1..],
            _ => &text,
        };
        let text = scrubbed(text, source.kind, scrubber);
        bundle
            .start_file(source.name.as_str(), options)
            .map_err(zip_error)?;
        bundle.write_all(text.as_bytes())?;
        summary.files.push(Included {
            name: source.name.clone(),
            bytes: text.len() as u64,
            truncated,
        });
    }
    bundle.start_file(SUMMARY, options).map_err(zip_error)?;
    bundle.write_all(&serde_json::to_vec_pretty(&summary)?)?;
    bundle.finish().map_err(zip_error)?;
    Ok(summary.files.len())
}

/// 묶음에 넣을 내용. 문자열마다 경로와 URL, 비밀 값의 형태를 가린다.
fn scrubbed(text: &str, kind: Kind, scrubber: &Scrubber) -> String {
    // 읽지 못한 JSON은 경로만 바꾼다. 문구 밖의 값을 가리면 형식이 깨진다.
    let json = |text: &str, pretty: bool| {
        let Ok(mut value) = serde_json::from_str::<serde_json::Value>(text) else {
            return scrubber.paths(text);
        };
        scrubber.json(&mut value);
        let written = if pretty {
            serde_json::to_string_pretty(&value)
        } else {
            serde_json::to_string(&value)
        };
        written.unwrap_or_else(|_| scrubber.paths(text))
    };
    match kind {
        Kind::Text => scrubber.text(text),
        Kind::Json => json(text, true),
        Kind::JsonLines => text.lines().map(|line| json(line, false) + "\n").collect(),
    }
}

/// 파일의 끝에서 `limit`바이트까지 읽는다. 잘랐는지도 돌려준다.
fn read_tail(path: &Path, limit: u64) -> std::io::Result<(Vec<u8>, bool)> {
    let mut file = File::open(path)?;
    let length = file.metadata()?.len();
    let truncated = length > limit;
    if truncated {
        file.seek(SeekFrom::Start(length - limit))?;
    }
    let mut bytes = Vec::new();
    // 읽는 동안 파일이 자라도 상한을 넘기지 않는다.
    file.take(limit).read_to_end(&mut bytes)?;
    Ok((bytes, truncated))
}

/// 최근 묶음만 남긴다. 이름의 시각이 시간순이다.
///
/// 방금 만든 것은 시계가 뒤로 갔어도 남긴다. 이 모듈이 짓지 않은 이름은 건드리지 않는다.
fn prune(dir: &Path, created: &Path, now: SystemTime) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut earlier = Vec::new();
    for path in entries.flatten().map(|entry| entry.path()) {
        let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        let Some(rest) = name.strip_prefix(DIAGNOSTICS_EXPORT_PREFIX) else {
            continue;
        };
        if rest.strip_suffix(BUNDLE_EXTENSION).is_some_and(is_stamp) {
            if path != created {
                earlier.push(path);
            }
        } else if rest.ends_with(PARTIAL_EXTENSION) && is_abandoned(&path, now) {
            let _ = std::fs::remove_file(&path);
        }
    }
    earlier.sort();
    let excess = (earlier.len() + 1).saturating_sub(DIAGNOSTICS_EXPORT_KEEP);
    for old in earlier.iter().take(excess) {
        let _ = std::fs::remove_file(old);
    }
}

fn is_stamp(stamp: &str) -> bool {
    stamp.len() == STAMP_LENGTH
        && stamp.bytes().enumerate().all(|(at, byte)| match at {
            8 => byte == b'-',
            _ => byte.is_ascii_digit(),
        })
}

/// 만들다 만 묶음인지. 함께 뜬 다른 앱이 지금 쓰는 파일은 최근에 바뀌었다.
fn is_abandoned(partial: &Path, now: SystemTime) -> bool {
    let modified = partial.metadata().and_then(|metadata| metadata.modified());
    modified.is_ok_and(|modified| {
        now.duration_since(modified)
            .is_ok_and(|age| age >= DIAGNOSTICS_EXPORT_PARTIAL_MAX_AGE)
    })
}

/// `YYYYMMDD-HHMMSS` (UTC).
fn utc_stamp(epoch_secs: u64) -> String {
    let second_of_day = epoch_secs % 86_400;
    // Howard Hinnant의 `civil_from_days`. 0000-03-01을 기준으로 센다.
    let days = epoch_secs / 86_400 + 719_468;
    let day_of_era = days % 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 {
        shifted_month + 3
    } else {
        shifted_month - 9
    };
    let year = year_of_era + days / 146_097 * 400 + u64::from(month <= 2);
    format!(
        "{year:04}{month:02}{day:02}-{:02}{:02}{:02}",
        second_of_day / 3_600,
        second_of_day % 3_600 / 60,
        second_of_day % 60
    )
}
