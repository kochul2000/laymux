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

use crate::constants::{APP_LOG, APP_LOG_FLUSH_TIMEOUT, BUILD_KIND, LIFECYCLE_LOG};
use crate::frontend_health::epoch_millis;
use crate::lock_ext::MutexExt;
use entry::{records, Site};
use limiter::{Admission, Limiter, Place};

/// WebView가 보낸 기록. 호출 지점이 하나라 한도를 따로 둔다. 수명 주기 단계는 그 안에서 또 따로 센다.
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
        let budget = site.budget();
        let whole = site.whole();
        let now_ms = epoch_millis();
        let mut ended = Vec::new();
        // 잠금 실패가 기록을 막지는 않는다.
        let admission = self
            .limiter
            .lock_or_err()
            .map_or(Admission::Recorded, |mut limiter| {
                let place = Place {
                    burst: &whole,
                    sustained: &site,
                };
                let now = (Instant::now(), now_ms);
                limiter.admit(place, budget, now, || site.weight(event), &mut ended)
            });
        for skipped in ended {
            self.queue.push(Entry::skipped(skipped, now_ms));
        }
        match admission {
            Admission::Skipped => {}
            Admission::Recorded => self.queue.push(Entry::from_event(event, site, now_ms)),
            Admission::LastOfWindow => self
                .queue
                .push(Entry::from_event(event, site, now_ms).last_of_window()),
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
                // 콘솔이 없는 빌드에서 쓰기 실패를 표준 오류로 알리려다 패닉하지 않는다.
                .log_internal_errors(false)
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
        keep_callsites_undecided();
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

/// 병렬로 도는 테스트에서 스레드의 구독자가 사건을 놓치지 않게 한다.
///
/// tracing은 호출 지점마다 받는 구독자가 있는지를 프로세스에 하나만 기억한다. 살아 있는
/// 구독자가 하나뿐이면 그 지점을 처음 지난 스레드의 구독자만 보고 정한다. 구독자 없이 도는
/// 다른 테스트가 같은 지점을 먼저 지나면 "없다"가 남고, 캡처하는 테스트는 그 지점의 사건을
/// 받지 못한다. 답을 미루는 구독자를 살려 두면 사건마다 그 스레드의 구독자에게 묻는다.
/// 하나뿐일 때의 지름길을 타지 않도록 둘을 둔다.
#[cfg(test)]
pub(crate) fn keep_callsites_undecided() {
    use tracing::span::{Attributes, Id, Record};
    use tracing::subscriber::Interest;

    struct Undecided;
    impl Subscriber for Undecided {
        fn register_callsite(&self, _: &'static Metadata<'static>) -> Interest {
            Interest::sometimes()
        }
        fn enabled(&self, _: &Metadata<'_>) -> bool {
            false
        }
        fn new_span(&self, _: &Attributes<'_>) -> Id {
            Id::from_u64(1)
        }
        fn record(&self, _: &Id, _: &Record<'_>) {}
        fn record_follows_from(&self, _: &Id, _: &Id) {}
        fn event(&self, _: &Event<'_>) {}
        fn enter(&self, _: &Id) {}
        fn exit(&self, _: &Id) {}
    }

    static KEPT: OnceLock<[tracing::Dispatch; 2]> = OnceLock::new();
    KEPT.get_or_init(|| {
        [
            tracing::Dispatch::new(Undecided),
            tracing::Dispatch::new(Undecided),
        ]
    });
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
