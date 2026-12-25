//! 앱 본체의 경고·오류와 수명 주기 단계를 크기 제한이 있는 로컬 파일에 남긴다 (ADR-0412).
//!
//! 릴리스 빌드는 콘솔이 없어 `tracing` 출력이 버려진다. 이 계층은 같은 사건을
//! `state.db` 옆 `app.jsonl`에 남긴다. 기록하는 스레드는 파일을 쓰지 않는다.
mod frontend;
mod scrub;
mod writer;

#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::hash::Hash;
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use serde::Serialize;
use tracing::field::{Field, Visit};
use tracing::{Event, Level, Metadata, Subscriber};
use tracing_subscriber::filter::{filter_fn, FilterFn};
use tracing_subscriber::layer::{Context, Layer, SubscriberExt};
use tracing_subscriber::util::SubscriberInitExt;
use tracing_subscriber::EnvFilter;

use crate::constants::{
    APP_LOG, APP_LOG_CALLSITE_BURST, APP_LOG_CALLSITE_WINDOW, APP_LOG_FIELD_MAX_CHARS,
    APP_LOG_FLUSH_TIMEOUT, APP_LOG_MAX_FIELDS, APP_LOG_MESSAGE_MAX_CHARS,
};
use crate::lock_ext::MutexExt;

pub(crate) use frontend::{record_frontend, FrontendLog};
pub(crate) use scrub::Scrubber;

/// 시작·업데이트·종료 단계. 정보 수준도 남기고 폭주 억제를 받지 않는다.
pub const LIFECYCLE: &str = "lifecycle";
/// WebView가 보낸 기록. 건수는 프론트와 `frontend::record_frontend`가 제한한다.
pub(crate) const FRONTEND: &str = "frontend";

static QUEUE: OnceLock<writer::Queue> = OnceLock::new();

/// 파일의 한 줄.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Entry {
    at_ms: u64,
    level: &'static str,
    target: String,
    /// 호출 지점. 크레이트의 `src` 아래 경로와 줄.
    #[serde(skip_serializing_if = "Option::is_none")]
    src: Option<String>,
    message: String,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    fields: BTreeMap<String, String>,
    /// 직전 기록 뒤로 같은 지점에서 남기지 않은 수.
    #[serde(skip_serializing_if = "is_zero")]
    suppressed: u32,
}

fn is_zero(count: &u32) -> bool {
    *count == 0
}

impl Entry {
    fn from_event(event: &Event<'_>, at_ms: u64) -> Self {
        let metadata = event.metadata();
        let mut read = Fields::default();
        event.record(&mut read);
        // `log` 크레이트를 거친 사건은 원래 대상과 위치를 필드로 싣는다.
        let file = read.log_file.as_deref().or(metadata.file());
        let line = read.log_line.or(metadata.line().map(u64::from));
        let target = read
            .log_target
            .unwrap_or_else(|| metadata.target().to_owned());
        // 프론트의 기록은 모두 같은 전달 지점을 지난다. 위치가 뜻이 없다.
        let src = file.filter(|_| target != FRONTEND).map(|file| match line {
            Some(line) => format!("{}:{line}", source_file(file)),
            None => source_file(file),
        });
        Self {
            at_ms,
            level: level_name(metadata.level()),
            target,
            src,
            message: read.message,
            fields: read.fields,
            suppressed: read.suppressed,
        }
    }

    /// 큐가 가득 차 버린 기록을 대신하는 줄.
    fn dropped(count: u64, at_ms: u64) -> Self {
        Self {
            at_ms,
            level: "warn",
            target: "app_log".into(),
            src: None,
            message: "entries dropped".into(),
            fields: BTreeMap::from([("count".into(), count.to_string())]),
            suppressed: 0,
        }
    }
}

/// 크레이트의 `src` 아래 경로. 빌드한 기기의 절대 경로를 남기지 않는다.
fn source_file(file: &str) -> String {
    let file = file.replace('\\', "/");
    let relative = match file.rfind("/src/") {
        Some(at) => &file[at + "/src/".len()..],
        None => file
            .strip_prefix("src/")
            .unwrap_or_else(|| file.rsplit('/').next().unwrap_or(&file)),
    };
    relative.to_owned()
}

fn level_name(level: &Level) -> &'static str {
    match *level {
        Level::ERROR => "error",
        Level::WARN => "warn",
        Level::INFO => "info",
        Level::DEBUG => "debug",
        Level::TRACE => "trace",
    }
}

/// 글자 수로 자르고 잘린 자리를 표시한다.
pub(crate) fn clip(mut text: String, max_chars: usize) -> String {
    if let Some((cut, _)) = text.char_indices().nth(max_chars) {
        text.truncate(cut);
        text.push('…');
    }
    text
}

#[derive(Default)]
struct Fields {
    message: String,
    fields: BTreeMap<String, String>,
    suppressed: u32,
    log_target: Option<String>,
    log_file: Option<String>,
    log_line: Option<u64>,
}

impl Fields {
    fn put(&mut self, name: &str, value: String) {
        match name {
            "message" => self.message = clip(value, APP_LOG_MESSAGE_MAX_CHARS),
            "suppressed" => self.suppressed = value.parse().unwrap_or(0),
            "log.target" => self.log_target = Some(value),
            "log.file" => self.log_file = Some(value),
            "log.line" => self.log_line = value.parse().ok(),
            "log.module_path" => {}
            _ if self.fields.len() < APP_LOG_MAX_FIELDS => {
                self.fields
                    .insert(name.to_owned(), clip(value, APP_LOG_FIELD_MAX_CHARS));
            }
            _ => {}
        }
    }
}

impl Visit for Fields {
    fn record_str(&mut self, field: &Field, value: &str) {
        self.put(field.name(), value.to_owned());
    }

    fn record_debug(&mut self, field: &Field, value: &dyn fmt::Debug) {
        self.put(field.name(), format!("{value:?}"));
    }
}

/// 파일에 남길 사건인지. 수준과 대상만 보므로 호출 지점마다 한 번만 판정된다.
///
/// 정보 수준은 앱 자신의 모듈만 받는다. 서드파티의 정보 로그는 진단 가치에 비해
/// 세션 식별자 같은 값이 많다.
pub(crate) fn records(metadata: &Metadata<'_>) -> bool {
    if !metadata.is_event() {
        return false;
    }
    let level = *metadata.level();
    if level <= Level::WARN {
        return true;
    }
    let target = metadata.target();
    level == Level::INFO
        && (target == LIFECYCLE || target == FRONTEND || target.starts_with("laymux"))
}

/// 같은 호출 지점이 파일을 채우지 못하게 한다. 첫 발생과 빈도는 남는다.
struct Limiter<K>(HashMap<K, Window>);

struct Window {
    started: Instant,
    recorded: u32,
    suppressed: u32,
}

impl<K: Hash + Eq> Limiter<K> {
    fn new() -> Self {
        Self(HashMap::new())
    }

    /// 남길 사건이면 직전 기록 뒤로 건너뛴 수를 돌려준다.
    fn admit(&mut self, key: K, now: Instant) -> Option<u32> {
        let window = self.0.entry(key).or_insert(Window {
            started: now,
            recorded: 0,
            suppressed: 0,
        });
        if now.saturating_duration_since(window.started) >= APP_LOG_CALLSITE_WINDOW {
            window.started = now;
            window.recorded = 0;
        }
        if window.recorded >= APP_LOG_CALLSITE_BURST {
            window.suppressed = window.suppressed.saturating_add(1);
            return None;
        }
        window.recorded += 1;
        Some(std::mem::take(&mut window.suppressed))
    }
}

pub(crate) struct AppLogLayer {
    queue: writer::Queue,
    limiter: Mutex<Limiter<tracing::callsite::Identifier>>,
}

impl AppLogLayer {
    fn new(queue: writer::Queue) -> Self {
        Self {
            queue,
            limiter: Mutex::new(Limiter::new()),
        }
    }
}

impl<S: Subscriber> Layer<S> for AppLogLayer {
    fn on_event(&self, event: &Event<'_>, _ctx: Context<'_, S>) {
        let metadata = event.metadata();
        let target = metadata.target();
        let suppressed = if target == LIFECYCLE || target == FRONTEND {
            0
        } else {
            // `log` 크레이트를 거친 사건은 수준마다 호출 지점이 하나라 한도를 함께 쓴다.
            // 잠금 실패가 기록을 막지는 않는다.
            let admitted = match self.limiter.lock_or_err() {
                Ok(mut limiter) => limiter.admit(metadata.callsite(), Instant::now()),
                Err(_) => Some(0),
            };
            match admitted {
                Some(suppressed) => suppressed,
                None => return,
            }
        };
        let mut entry = Entry::from_event(event, crate::frontend_health::epoch_millis());
        entry.suppressed = entry.suppressed.saturating_add(suppressed);
        self.queue.push(entry);
    }
}

/// `records`를 파일 계층의 필터로 만든다.
///
/// 수준 상한을 알려야 전역 최대 수준이 정보에 머문다. 알리지 않으면 상한이 풀려
/// 의존성의 디버그·추적 호출과 `log` 크레이트 기록이 모두 구독자까지 온다.
fn policy() -> FilterFn {
    filter_fn(records as fn(&Metadata<'_>) -> bool).with_max_level_hint(Level::INFO)
}

fn file_layer() -> Option<AppLogLayer> {
    let path = crate::local_state::state_path()
        .ok()?
        .with_file_name(APP_LOG);
    let queue = writer::spawn(path, Scrubber::for_current_user()).ok()?;
    let _ = QUEUE.set(queue.clone());
    Some(AppLogLayer::new(queue))
}

/// 표준 출력과 로컬 파일로 가는 구독자.
fn subscriber(stdout: EnvFilter, file: Option<AppLogLayer>) -> impl Subscriber + Send + Sync {
    tracing_subscriber::registry()
        .with(
            tracing_subscriber::fmt::layer()
                .with_target(false)
                .with_filter(stdout),
        )
        .with(file.map(|layer| layer.with_filter(policy())))
}

/// 구독자를 설치하고 시작을 기록한다.
pub fn init() {
    subscriber(
        EnvFilter::from_default_env().add_directive(Level::INFO.into()),
        file_layer(),
    )
    .init();
    tracing::info!(
        target: LIFECYCLE,
        version = env!("CARGO_PKG_VERSION"),
        build = if cfg!(debug_assertions) { "dev" } else { "release" },
        pid = std::process::id(),
        "app started"
    );
}

/// 다른 모듈의 테스트가 이 스레드에서 남긴 기록을 파일의 형식으로 본다.
#[cfg(test)]
pub(crate) struct Captured {
    receiver: std::sync::mpsc::Receiver<writer::Message>,
    _subscriber: tracing::subscriber::DefaultGuard,
}

#[cfg(test)]
impl Captured {
    pub(crate) fn start() -> Self {
        let (queue, receiver, _dropped) = writer::Queue::for_test(256);
        let layer = AppLogLayer::new(queue).with_filter(policy());
        let subscriber = tracing_subscriber::registry().with(layer);
        Self {
            receiver,
            _subscriber: tracing::subscriber::set_default(subscriber),
        }
    }

    pub(crate) fn entries(&self) -> Vec<serde_json::Value> {
        self.receiver
            .try_iter()
            .filter_map(|message| match message {
                writer::Message::Entry(entry) => serde_json::to_value(entry).ok(),
                writer::Message::Flush(_) => None,
            })
            .collect()
    }
}

/// 프로세스 종료 경로의 시작.
pub fn exit_started() {
    tracing::info!(target: LIFECYCLE, "app exit started");
}

/// 종료 경로의 끝. 이 뒤의 사건은 파일에 닿지 않는다.
pub fn exit_finished() {
    tracing::info!(target: LIFECYCLE, "app exit finished");
    flush();
}

/// 큐에 든 기록이 파일에 닿기를 잠깐 기다린다. 프로세스가 곧 끝나는 지점에서만 부른다.
pub fn flush() {
    if let Some(queue) = QUEUE.get() {
        queue.flush(APP_LOG_FLUSH_TIMEOUT);
    }
}
