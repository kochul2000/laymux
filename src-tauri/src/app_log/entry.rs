//! 파일의 한 줄과, 사건에서 그 줄을 읽어 내는 방법.
use std::collections::BTreeMap;
use std::fmt;
use std::hash::{DefaultHasher, Hash, Hasher};

use serde::Serialize;
use tracing::field::{Field, Visit};
use tracing::{Event, Level, Metadata};

use super::limiter::{Budget, Skipped};
use super::{FRONTEND, LIFECYCLE};
use crate::constants::{
    APP_LOG_CALLSITE_BURST, APP_LOG_CALLSITE_SUSTAINED, APP_LOG_FIELD_MAX_CHARS,
    APP_LOG_MAX_FIELDS, APP_LOG_MESSAGE_MAX_CHARS, APP_LOG_OWN_TARGET_PREFIX,
    FRONTEND_LIFECYCLE_PER_MINUTE, FRONTEND_LOG_PER_MINUTE,
};

/// 기록 체계가 스스로 남기는 줄의 대상.
const OWN_TARGET: &str = "app_log";
const DROPPED: &str = "entries dropped";
const UNWRITTEN: &str = "entries not written";
const SKIPPED: &str = "records skipped";
/// `tracing-log`가 `log` 크레이트의 기록을 옮길 때 쓰는 대상과 이름.
const LOG_BRIDGE: (&str, &str) = ("log", "log event");
/// 사건의 문구가 실리는 필드.
const MESSAGE_FIELD: &str = "message";
/// 프론트의 전달 지점이 기록에 붙여 보내는 필드. 다른 대상에서는 평범한 필드다.
const SUPPRESSED_FIELD: &str = "suppressed";
const LIFECYCLE_FIELD: &str = "lifecycle";
/// 한 시간 한도를 다 쓴 마지막 줄에 붙인다. 없으면 조용해진 것과 멈춘 것을 가르지 못한다.
const HOURLY_LIMIT_FIELD: &str = "hourly_limit";
const HOURLY_LIMIT_REACHED: &str = "reached";

/// 파일의 한 줄.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Entry {
    pub(super) at_ms: u64,
    /// 쓴 프로세스. 업데이트 앞뒤의 두 앱과 함께 뜬 창들이 같은 파일에 쓴다.
    pub(super) pid: u32,
    pub(super) level: &'static str,
    pub(super) target: String,
    /// 호출 지점. 크레이트의 `src` 아래 경로와 줄.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) src: Option<String>,
    pub(super) message: String,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub(super) fields: BTreeMap<String, String>,
    /// 프론트가 직전에 보낸 기록 뒤로 한도 때문에 보내지 않은 수.
    #[serde(skip_serializing_if = "is_zero")]
    pub(super) suppressed: u32,
    /// 수명 주기 파일에도 남긴다.
    #[serde(skip)]
    pub(super) lifecycle: bool,
}

fn is_zero(count: &u32) -> bool {
    *count == 0
}

impl Entry {
    pub(super) fn from_event(event: &Event<'_>, site: Site, at_ms: u64) -> Self {
        let mut read = Fields::of(&site);
        event.record(&mut read);
        Self {
            at_ms,
            pid: std::process::id(),
            level: level_name(event.metadata().level()),
            lifecycle: site.lifecycle || site.target == LIFECYCLE,
            target: site.target,
            src: site.src,
            message: read.message.unwrap_or_default(),
            fields: read.fields,
            suppressed: read.suppressed,
        }
    }

    /// 이 줄을 끝으로 그 지점은 한 시간 구간이 끝날 때까지 남지 않는다.
    pub(super) fn last_of_window(mut self) -> Self {
        self.fields
            .insert(HOURLY_LIMIT_FIELD.into(), HOURLY_LIMIT_REACHED.into());
        self
    }

    /// 큐가 가득 차 버린 기록을 대신하는 줄.
    pub(super) fn dropped(count: u64, at_ms: u64) -> Self {
        Self::counted(OWN_TARGET.into(), None, DROPPED, count, at_ms, true)
    }

    /// 한 파일에 쓰지 못한 기록을 대신하는 줄. 그 파일에만 남긴다.
    pub(super) fn unwritten(count: u64, at_ms: u64) -> Self {
        Self::counted(OWN_TARGET.into(), None, UNWRITTEN, count, at_ms, false)
    }

    /// 한도를 넘어 남기지 않은 기록을 대신하는 줄. 그 지점의 대상과 위치를 쓴다.
    pub(super) fn skipped(skipped: Skipped<Site>, at_ms: u64) -> Self {
        let Site {
            target,
            src,
            lifecycle,
            topic: _,
        } = skipped.site;
        let lifecycle = lifecycle || target == LIFECYCLE;
        let count = u64::from(skipped.count);
        let mut entry = Self::counted(target, src, SKIPPED, count, at_ms, lifecycle);
        entry
            .fields
            .insert("since_ms".into(), skipped.since_ms.to_string());
        entry
    }

    fn counted(
        target: String,
        src: Option<String>,
        message: &str,
        count: u64,
        at_ms: u64,
        lifecycle: bool,
    ) -> Self {
        Self {
            at_ms,
            pid: std::process::id(),
            level: level_name(&Level::WARN),
            target,
            src,
            message: message.into(),
            fields: BTreeMap::from([("count".into(), count.to_string())]),
            suppressed: 0,
            lifecycle,
        }
    }
}

/// 한도를 따로 세는 호출 지점.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(super) struct Site {
    pub(super) target: String,
    pub(super) src: Option<String>,
    /// 프론트가 보낸 수명 주기 단계. 콘솔 기록이 한도를 다 써도 남는다.
    pub(super) lifecycle: bool,
    /// 프론트 콘솔 기록의 문구. 긴 구간만 문구마다 센다.
    pub(super) topic: Option<u64>,
}

impl Site {
    pub(super) fn of(event: &Event<'_>) -> Self {
        let metadata = event.metadata();
        // `log` 크레이트를 거친 사건은 수준마다 호출 지점이 하나다. 원래 위치는 필드에 있다.
        let mut origin = LogOrigin::default();
        if (metadata.target(), metadata.name()) == LOG_BRIDGE {
            event.record(&mut origin);
        }
        let file = origin.file.as_deref().or(metadata.file());
        let line = origin.line.or(metadata.line().map(u64::from));
        let target = origin
            .target
            .unwrap_or_else(|| metadata.target().to_owned());
        let frontend = target == FRONTEND;
        // 프론트의 기록은 모두 같은 전달 지점을 지난다. 위치가 뜻이 없다.
        let src = file.filter(|_| !frontend).map(|file| match line {
            Some(line) => format!("{}:{line}", source_file(file)),
            None => source_file(file),
        });
        let mut step = FrontendStep::default();
        if frontend {
            event.record(&mut step);
        }
        Self {
            target,
            src,
            lifecycle: step.lifecycle,
            topic: step.topic.filter(|_| !step.lifecycle),
        }
    }

    /// 문구를 가리지 않은 지점. 짧은 구간은 이것으로 센다.
    pub(super) fn whole(&self) -> Self {
        Self {
            topic: None,
            ..self.clone()
        }
    }

    /// 건너뛸 사건이 대신하는 발생 수. 앱의 기록은 앞서 싣지 못한 수를 함께 나른다.
    pub(super) fn weight(&self, event: &Event<'_>) -> u32 {
        let mut carried = Carried(0);
        if self.target == FRONTEND || self.target.starts_with(APP_LOG_OWN_TARGET_PREFIX) {
            event.record(&mut carried);
        }
        carried.0.saturating_add(1)
    }

    /// 이 지점이 남길 수 있는 줄 수. 수명 주기 단계는 오래 이어져도 줄이지 않는다.
    pub(super) fn budget(&self) -> Budget {
        let (burst, sustained) = match (self.target == FRONTEND, self.lifecycle) {
            (true, true) => (FRONTEND_LIFECYCLE_PER_MINUTE, None),
            (true, false) => (FRONTEND_LOG_PER_MINUTE, Some(APP_LOG_CALLSITE_SUSTAINED)),
            (false, _) if self.target == LIFECYCLE => (APP_LOG_CALLSITE_BURST, None),
            (false, _) => (APP_LOG_CALLSITE_BURST, Some(APP_LOG_CALLSITE_SUSTAINED)),
        };
        Budget { burst, sustained }
    }
}

/// 프론트가 보낸 기록이 수명 주기 단계인지와 어느 문구인지.
#[derive(Default)]
struct FrontendStep {
    lifecycle: bool,
    topic: Option<u64>,
}

impl Visit for FrontendStep {
    fn record_bool(&mut self, field: &Field, value: bool) {
        if field.name() == LIFECYCLE_FIELD {
            self.lifecycle = value;
        }
    }

    fn record_debug(&mut self, field: &Field, value: &dyn fmt::Debug) {
        if field.name() == MESSAGE_FIELD && self.topic.is_none() {
            self.topic = Some(topic_of(&format!("{value:?}")));
        }
    }
}

/// 숫자가 든 토막(횟수, 식별자)만 다른 문구는 같은 문구다.
fn topic_of(message: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    message
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty() && !word.contains(|c: char| c.is_ascii_digit()))
        .for_each(|word| word.hash(&mut hasher));
    hasher.finish()
}

/// 기록이 싣고 온 `suppressed`. 건너뛰는 기록과 함께 사라지면 안 된다.
struct Carried(u32);

impl Visit for Carried {
    fn record_u64(&mut self, field: &Field, value: u64) {
        if field.name() == SUPPRESSED_FIELD {
            self.0 = u32::try_from(value).unwrap_or(u32::MAX);
        }
    }

    fn record_debug(&mut self, _field: &Field, _value: &dyn fmt::Debug) {}
}

/// `log` 크레이트의 기록이 싣고 온 원래 위치. 문구는 여기서 만들지 않는다.
#[derive(Default)]
struct LogOrigin {
    target: Option<String>,
    file: Option<String>,
    line: Option<u64>,
}

impl Visit for LogOrigin {
    fn record_str(&mut self, field: &Field, value: &str) {
        match field.name() {
            "log.target" => self.target = Some(value.to_owned()),
            "log.file" => self.file = Some(value.to_owned()),
            _ => {}
        }
    }

    fn record_u64(&mut self, field: &Field, value: u64) {
        if field.name() == "log.line" {
            self.line = Some(value);
        }
    }

    fn record_debug(&mut self, _field: &Field, _value: &dyn fmt::Debug) {}
}

/// 크레이트의 `src` 아래 경로. 빌드한 기기의 절대 경로를 남기지 않는다.
pub(super) fn source_file(file: &str) -> String {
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

struct Fields {
    /// 프론트가 보낸 기록. 전달 지점이 붙인 필드가 함께 온다.
    frontend: bool,
    message: Option<String>,
    fields: BTreeMap<String, String>,
    suppressed: u32,
}

impl Fields {
    fn of(site: &Site) -> Self {
        Self {
            frontend: site.target == FRONTEND,
            message: None,
            fields: BTreeMap::new(),
            suppressed: 0,
        }
    }

    fn put(&mut self, name: &str, value: String) {
        match name {
            // 문구가 가장 먼저 온다. 뒤에 오는 같은 이름은 호출 지점이 붙인 필드다.
            MESSAGE_FIELD if self.message.is_none() => {
                self.message = Some(clip(value, APP_LOG_MESSAGE_MAX_CHARS));
            }
            SUPPRESSED_FIELD if self.frontend => self.suppressed = value.parse().unwrap_or(0),
            // `Site`가 읽는다.
            LIFECYCLE_FIELD if self.frontend => {}
            // `log` 크레이트가 싣는 원래 위치. `Site`가 읽는다.
            _ if name.starts_with("log.") => {}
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

/// 파일에 남길 사건인지. 사건마다 불릴 수 있으므로 수준과 대상만 본다.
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
        && (target == LIFECYCLE
            || target == FRONTEND
            || target.starts_with(APP_LOG_OWN_TARGET_PREFIX))
}
