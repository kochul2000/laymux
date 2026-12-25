//! ADR-0397. 실패를 알리는 스레드에는 파일 I/O나 UI 왕복을 추가하지 않는다.

use std::collections::VecDeque;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc};

use serde::de::value::{Error as DecodeError, StrDeserializer};
use serde::{Deserialize, Serialize};

use crate::error::AppError;
use crate::frontend_health::{epoch_millis, FrontendHealthState, RenderSummary};
#[cfg(any(windows, test))]
use crate::webview_recovery::{FailureKind, FailureReason};

pub(crate) const FILE_NAME: &str = "render-incidents.json";
const MAX_INCIDENTS: usize = 32;
const MAX_BYTES: usize = 8 * 1024;

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Incident {
    at_ms: u64,
    ui: RenderSummary,
    event: Event,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Event {
    Output {
        generation: u64,
        reason: Option<OutputReason>,
        unparsed_bytes: Option<u64>,
        last_parsed_at_ms: Option<u64>,
    },
    #[cfg(any(windows, test))]
    WebView2 {
        kind: FailureKind,
        reason: Option<FailureReason>,
    },
}

// 알림의 고정 코드만 허용한다. 이전 파일을 다시 읽을 때도 자유 텍스트가 들어올 수 없다.
#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum OutputReason {
    EmitFailure,
    ReceiptTimeout,
    ContinuationExpired,
    ParsedProgressExpired,
    DesktopSnapshotIncomplete,
    IdentityConflict,
    SurfaceUnavailable,
    ControlOrphanCap,
    WorkerShutdownTimeout,
}

#[derive(Clone, Default)]
pub(crate) struct Recorder(Option<(mpsc::SyncSender<Incident>, Arc<FrontendHealthState>)>);

impl Recorder {
    pub(crate) fn start(cache: Option<PathBuf>, health: Arc<FrontendHealthState>) -> Self {
        let Some(cache) = cache else {
            return Self::default();
        };
        let file = cache.join(FILE_NAME);
        let (tx, rx) = mpsc::sync_channel(MAX_INCIDENTS);
        let worker = std::thread::Builder::new()
            .name("render-incidents".into())
            .spawn(move || {
                for incident in rx {
                    if append(&file, incident).is_err() {
                        tracing::warn!("렌더링 진단 기록을 저장하지 못했습니다");
                    }
                }
            });
        if worker.is_err() {
            tracing::warn!("렌더링 진단 기록 스레드를 시작하지 못했습니다");
            return Self::default();
        }
        Self(Some((tx, health)))
    }

    pub(crate) fn output(
        &self,
        generation: u64,
        reason: &str,
        progress: (Option<u64>, Option<u64>),
    ) {
        self.record(Event::Output {
            generation,
            reason: OutputReason::deserialize(StrDeserializer::<DecodeError>::new(reason)).ok(),
            unparsed_bytes: progress.0,
            last_parsed_at_ms: progress.1,
        });
    }

    #[cfg(any(windows, test))]
    pub(crate) fn webview(&self, kind: FailureKind, reason: Option<FailureReason>) {
        self.record(Event::WebView2 { kind, reason });
    }

    fn record(&self, event: Event) {
        let Some((tx, health)) = &self.0 else { return };
        let at_ms = epoch_millis();
        let ui = health.render_summary(at_ms);
        if tx.try_send(Incident { at_ms, ui, event }).is_err() {
            tracing::warn!("렌더링 진단 대기열에 사건을 추가하지 못했습니다");
        }
    }
}

fn read(path: &Path) -> Result<VecDeque<Incident>, AppError> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(VecDeque::new()),
        Err(error) => return Err(error.into()),
    };
    let mut bytes = Vec::new();
    file.take(MAX_BYTES as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > MAX_BYTES {
        return Ok(VecDeque::new());
    }
    Ok(serde_json::from_slice(&bytes).unwrap_or_default())
}

fn append(path: &Path, incident: Incident) -> Result<(), AppError> {
    let mut history = read(path)?;
    history.push_back(incident);
    while history.len() > MAX_INCIDENTS {
        history.pop_front();
    }
    let mut bytes = serde_json::to_vec(&history)?;
    while bytes.len() > MAX_BYTES {
        history.pop_front();
        bytes = serde_json::to_vec(&history)?;
    }
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let staged = path.with_extension("json.tmp");
    if let Err(error) = fs::write(&staged, bytes).and_then(|()| fs::rename(&staged, path)) {
        let _ = fs::remove_file(staged);
        return Err(error.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests;
