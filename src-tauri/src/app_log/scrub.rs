//! 파일에 쓰기 전의 가림 처리 (ADR-0412).
//!
//! 알려진 형태만 잡는 보조 수단이다. 비밀 값을 로그에 넣지 않는 것은 호출 지점의 책임이다.
use super::Entry;

/// 뒤따르는 값을 가릴 이름. 소문자로 비교한다.
const SECRET_KEYS: [&str; 8] = [
    "token",
    "secret",
    "password",
    "passwd",
    "authorization",
    "api_key",
    "apikey",
    "cookie",
];
/// 구분자 없이 공백 뒤에 값이 오는 이름.
const BEARER: &str = "bearer";
const MASK: &str = "***";

pub(crate) struct Scrubber {
    /// 홈 디렉터리의 표기들. 구분자 방향과 디버그 출력의 이스케이프가 다르다.
    homes: Vec<String>,
}

impl Scrubber {
    pub(crate) fn for_current_user() -> Self {
        let name = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
        Self::new(std::env::var(name).ok().as_deref())
    }

    pub(crate) fn new(home: Option<&str>) -> Self {
        let mut homes = Vec::new();
        // 루트나 드라이브만 남는 짧은 값은 모든 경로에 걸린다.
        let home = home
            .map(|home| home.trim_end_matches(['/', '\\']))
            .filter(|home| home.len() > 3);
        if let Some(home) = home {
            let forms = [
                home.replace('\\', "\\\\"),
                home.to_owned(),
                home.replace('\\', "/"),
            ];
            for form in forms {
                if !homes.contains(&form) {
                    homes.push(form);
                }
            }
        }
        Self { homes }
    }

    pub(super) fn apply(&self, entry: &mut Entry) {
        entry.message = self.text(&entry.message);
        for (name, value) in &mut entry.fields {
            *value = if is_secret_name(name) {
                MASK.to_owned()
            } else {
                self.text(value)
            };
        }
    }

    /// 홈 디렉터리 경로만 바꾼다. JSON 문서의 문자열 안에서도 형식을 깨지 않는다.
    pub(crate) fn paths(&self, text: &str) -> String {
        let mut text = text.to_owned();
        for home in &self.homes {
            text = replace_ignoring_ascii_case(&text, home, "~");
        }
        text
    }

    /// 경로를 바꾸고 비밀 값의 형태를 가린다.
    pub(crate) fn text(&self, text: &str) -> String {
        mask_secrets(&self.paths(text))
    }
}

/// 이름만으로 값을 가릴 필드인지.
fn is_secret_name(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    name.contains(BEARER) || SECRET_KEYS.iter().any(|key| name.contains(key))
}

fn replace_ignoring_ascii_case(text: &str, needle: &str, with: &str) -> String {
    let lower = text.to_ascii_lowercase();
    let needle = needle.to_ascii_lowercase();
    let mut replaced = String::with_capacity(text.len());
    let mut copied = 0;
    // 소문자화는 ASCII만 바꾸므로 두 문자열의 바이트 위치가 같다.
    for (at, _) in lower.match_indices(&needle) {
        if at < copied {
            continue;
        }
        replaced.push_str(&text[copied..at]);
        replaced.push_str(with);
        copied = at + needle.len();
    }
    replaced.push_str(&text[copied..]);
    replaced
}

/// `key=value`, `key: value`, `"key":"value"`, `Bearer value`의 값을 가린다.
fn mask_secrets(text: &str) -> String {
    let lower = text.to_ascii_lowercase();
    let mut values: Vec<(usize, usize)> = Vec::new();
    for key in SECRET_KEYS {
        for (at, _) in lower.match_indices(key) {
            values.extend(value_after(&lower, at + key.len(), true));
        }
    }
    for (at, _) in lower.match_indices(BEARER) {
        values.extend(value_after(&lower, at + BEARER.len(), false));
    }
    if values.is_empty() {
        return text.to_owned();
    }
    values.sort_unstable();
    let mut masked = String::with_capacity(text.len());
    let mut copied = 0;
    for (start, end) in values {
        if start < copied {
            continue;
        }
        masked.push_str(&text[copied..start]);
        masked.push_str(MASK);
        copied = end;
    }
    masked.push_str(&text[copied..]);
    masked
}

/// 이름 바로 뒤에서 값의 바이트 범위를 찾는다. 경계는 모두 ASCII 바이트다.
fn value_after(text: &str, from: usize, needs_separator: bool) -> Option<(usize, usize)> {
    let bytes = text.as_bytes();
    let quote = |byte: u8| matches!(byte, b'"' | b'\'' | b'\\');
    let mut at = from;
    while at < bytes.len() && quote(bytes[at]) {
        at += 1;
    }
    let spaced = at;
    while at < bytes.len() && bytes[at] == b' ' {
        at += 1;
    }
    if needs_separator {
        if at >= bytes.len() || !matches!(bytes[at], b'=' | b':') {
            return None;
        }
        at += 1;
        while at < bytes.len() && bytes[at] == b' ' {
            at += 1;
        }
    } else if at == spaced {
        return None;
    }
    while at < bytes.len() && quote(bytes[at]) {
        at += 1;
    }
    let start = at;
    while at < bytes.len()
        && !bytes[at].is_ascii_whitespace()
        && !matches!(
            bytes[at],
            b'&' | b'"' | b'\'' | b'\\' | b',' | b';' | b')' | b'}' | b']'
        )
    {
        at += 1;
    }
    (at > start).then_some((start, at))
}
