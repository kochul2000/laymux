//! 앱 본체의 경고·오류와 수명 주기 단계를 크기 제한이 있는 로컬 파일에 남긴다 (ADR-0412).
//!
//! 릴리스 빌드는 콘솔이 없어 `tracing` 출력이 버려진다. 이 계층은 같은 사건을
//! `state.db` 옆 `app.jsonl`에 남긴다. 기록하는 스레드는 파일을 쓰지 않는다.
mod entry;
mod frontend;
mod limiter;
mod scrub;
mod writer;

#[cfg(test)]
mod tests;

use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

use tracing::{Event, Level, Metadata, Subscriber};
use tracing_subscriber::filter::{filter_fn, FilterFn};
use tracing_subscriber::layer::{Context, Layer, SubscriberExt};
use tracing_subscriber::util::SubscriberInitExt;
use tracing_subscriber::EnvFilter;

use crate::constants::{
    APP_LOG, APP_LOG_CALLSITE_BURST, APP_LOG_FLUSH_TIMEOUT, BUILD_KIND, FRONTEND_LOG_PER_MINUTE,
    LIFECYCLE_LOG,
};
use crate::frontend_health::epoch_millis;
use crate::lock_ext::MutexExt;
use entry::{records, Site};
use limiter::Limiter;

/// WebView가 보낸 기록. 호출 지점이 하나라 한도를 따로 둔다.
pub(crate) use crate::constants::APP_LOG_FRONTEND_TARGET as FRONTEND;
/// 시작·업데이트·종료 단계. 정보 수준도 남기고 수명 주기 파일에도 쓴다.
pub use crate::constants::APP_LOG_LIFECYCLE_TARGET as LIFECYCLE;
pub(crate) use entry::{clip, Entry};
pub(crate) use frontend::{record_frontend, FrontendLog};
pub(crate) use scrub::Scrubber;

/// 구독자의 계층과 종료 경로가 함께 쓰는 상태.
struct Shared {
    queue: writer::Queue,
    limiter: Mutex<Limiter<Site>>,
}

impl Shared {
    fn record(&self, event: &Event<'_>) {
        let site = Site::of(event);
        let burst = if site.target == FRONTEND {
            FRONTEND_LOG_PER_MINUTE
        } else {
            APP_LOG_CALLSITE_BURST
        };
        let now_ms = epoch_millis();
        let mut ended = Vec::new();
        // 잠금 실패가 기록을 막지는 않는다.
        let admitted = self.limiter.lock_or_err().map_or(true, |mut limiter| {
            limiter.admit(&site, burst, Instant::now(), now_ms, &mut ended)
        });
        for skipped in ended {
            self.queue.push(Entry::skipped(skipped, now_ms));
        }
        if admitted {
            self.queue.push(Entry::from_event(event, site, now_ms));
        }
    }

    /// 한도 때문에 남기지 않은 수를 지금 남긴다.
    fn report_skipped(&self) {
        let Ok(skipped) = self
            .limiter
            .lock_or_err()
            .map(|mut limiter| limiter.drain())
        else {
            return;
        };
        let now_ms = epoch_millis();
        for skipped in skipped {
            self.queue.push(Entry::skipped(skipped, now_ms));
        }
    }
}

static SHARED: OnceLock<Arc<Shared>> = OnceLock::new();

pub(crate) struct AppLogLayer(Arc<Shared>);

impl AppLogLayer {
    fn new(queue: writer::Queue) -> Self {
        Self(Arc::new(Shared {
            queue,
            limiter: Mutex::new(Limiter::new()),
        }))
    }
}

impl<S: Subscriber> Layer<S> for AppLogLayer {
    fn on_event(&self, event: &Event<'_>, _ctx: Context<'_, S>) {
        self.0.record(event);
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
    let state = crate::local_state::state_path().ok()?;
    let files = writer::Files {
        app: state.with_file_name(APP_LOG),
        lifecycle: state.with_file_name(LIFECYCLE_LOG),
    };
    let layer = AppLogLayer::new(writer::spawn(files, Scrubber::for_current_user()).ok()?);
    let _ = SHARED.set(Arc::clone(&layer.0));
    Some(layer)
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
        build = BUILD_KIND,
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
                writer::Message::Entry { entry, .. } => serde_json::to_value(entry).ok(),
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

/// 큐에 든 기록이 파일에 닿기를 잠깐 기다린다. 프로세스가 곧 끝나거나 파일을 읽으려는 지점에서만 부른다.
pub fn flush() {
    if let Some(shared) = SHARED.get() {
        shared.report_skipped();
        shared.queue.flush(APP_LOG_FLUSH_TIMEOUT);
    }
}
