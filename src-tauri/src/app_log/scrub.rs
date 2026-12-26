//! 파일에 쓰기 전의 가림 처리 (ADR-0412).
//!
//! 알려진 형태만 잡는 보조 수단이다. 비밀 값을 로그에 넣지 않는 것은 호출 지점의 책임이다.
//! 경계는 모두 ASCII 바이트에서 찾으므로 여러 바이트 글자를 가르지 않는다.
mod paths;
mod secrets;

#[cfg(test)]
mod tests;

use std::ops::Range;

use serde_json::Value;

use super::Entry;
use paths::Pattern;

const MASK: &str = "***";
const HOME: &str = "~";

pub(crate) struct Scrubber {
    homes: Vec<Pattern>,
}

impl Scrubber {
    pub(crate) fn for_current_user() -> Self {
        let name = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
        Self::new(std::env::var(name).ok().as_deref())
    }

    pub(crate) fn new(home: Option<&str>) -> Self {
        Self {
            homes: paths::homes(home),
        }
    }

    pub(super) fn apply(&self, entry: &mut Entry) {
        entry.message = self.text(&entry.message);
        for (name, value) in &mut entry.fields {
            *value = if secrets::hides(name, value) {
                MASK.to_owned()
            } else {
                self.text(value)
            };
        }
    }

    /// 사용자 디렉터리만 `~`로 바꾼다. JSON 문서의 문자열 안에서도 형식을 깨지 않는다.
    pub(crate) fn paths(&self, text: &str) -> String {
        let bytes = text.as_bytes();
        let mut replaced = String::with_capacity(text.len());
        let (mut copied, mut at) = (0, 0);
        while at < bytes.len() {
            match self.homes.iter().find_map(|home| home.find(bytes, at)) {
                Some(found) => {
                    replaced.push_str(&text[copied..found.start]);
                    replaced.push_str(HOME);
                    copied = found.end;
                    at = found.end.max(at + 1);
                }
                None => at += 1,
            }
        }
        replaced.push_str(&text[copied..]);
        replaced
    }

    /// 경로를 바꾸고 URL의 자격 증명과 비밀 값의 형태를 가린다. 두 번 지나도 결과가 같다.
    pub(crate) fn text(&self, text: &str) -> String {
        let text = self.paths(text);
        let mut values = Vec::new();
        secrets::in_urls(&text, &mut values);
        secrets::after_names(&text, &mut values);
        mask(&text, values)
    }

    /// JSON 값 안의 문자열을 `text`로 가린다. 구조와 문자열이 아닌 값은 그대로다.
    pub(crate) fn json(&self, value: &mut Value) {
        match value {
            Value::String(text) => *text = self.text(text),
            Value::Array(items) => items.iter_mut().for_each(|item| self.json(item)),
            Value::Object(entries) => {
                for (name, value) in entries {
                    let hidden = match value {
                        Value::String(text) => secrets::hides(name, text),
                        // 비밀 이름 아래의 묶음은 안쪽 이름으로 가를 수 없다.
                        Value::Array(_) | Value::Object(_) => secrets::is_secret_name(name),
                        _ => false,
                    };
                    if hidden {
                        *value = MASK.into();
                    } else {
                        self.json(value);
                    }
                }
            }
            _ => {}
        }
    }
}

/// `at`부터 `matches`가 이어지는 동안 건너뛴 자리.
fn skip(bytes: &[u8], at: usize, matches: impl Fn(u8) -> bool) -> usize {
    at + bytes[at.min(bytes.len())..]
        .iter()
        .take_while(|byte| matches(**byte))
        .count()
}

/// 범위들을 가림 표시로 바꾼다. 겹친 범위는 하나로 친다.
fn mask(text: &str, mut values: Vec<Range<usize>>) -> String {
    if values.is_empty() {
        return text.to_owned();
    }
    values.sort_unstable_by_key(|value| value.start);
    let mut masked = String::with_capacity(text.len());
    let mut copied = 0;
    for value in values {
        if value.start >= copied {
            masked.push_str(&text[copied..value.start]);
            masked.push_str(MASK);
        }
        copied = copied.max(value.end);
    }
    masked.push_str(&text[copied..]);
    masked
}
