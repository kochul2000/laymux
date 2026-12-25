//! 파일에 쓰기 전의 가림 처리 (ADR-0412).
//!
//! 알려진 형태만 잡는 보조 수단이다. 비밀 값을 로그에 넣지 않는 것은 호출 지점의 책임이다.
//! 경계는 모두 ASCII 바이트에서 찾으므로 여러 바이트 글자를 가르지 않는다.
use std::ops::Range;

use super::Entry;

#[cfg(test)]
mod tests;

const MASK: &str = "***";
const HOME: &str = "~";
/// 이름에 들어 있으면 뒤따르는 값을 가리는 낱말.
const SECRET_WORDS: [&str; 10] = [
    "token",
    "secret",
    "password",
    "passwd",
    "passphrase",
    "api_key",
    "api-key",
    "apikey",
    "signature",
    "credential",
];
/// 값이 줄 끝까지 이어지는 이름. 한 줄에 여러 값을 싣는다.
const LINE_SECRET_WORDS: [&str; 2] = ["authorization", "cookie"];
/// 구분자 없이 공백 뒤에 자격 증명이 오는 낱말.
const BEARER: &str = "bearer";
/// 이보다 짧으면 자격 증명이 아니라 문장의 낱말이다.
const BEARER_MIN_BYTES: usize = 8;
/// 명령줄 인자의 머리. 공백으로 값을 잇는다.
const FLAG: &str = "--";

pub(crate) struct Scrubber {
    homes: Vec<Pattern>,
}

impl Scrubber {
    pub(crate) fn for_current_user() -> Self {
        let name = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
        Self::new(std::env::var(name).ok().as_deref())
    }

    pub(crate) fn new(home: Option<&str>) -> Self {
        let word = |text: &str| Part::Word(text.to_owned());
        let pattern = |rooted: bool, keep: usize, parts: Vec<Part>| Pattern {
            parts,
            rooted,
            keep,
        };
        // 이 사용자의 홈이 먼저다. 이름에 공백이 있어도 통째로 맞춘다.
        let mut homes: Vec<Pattern> = home.and_then(Pattern::exact).into_iter().collect();
        // 다른 사용자와 WSL 배포판의 홈은 이름을 모른다. 자리로 알아본다.
        homes.extend([
            pattern(false, 0, vec![Part::Drive, word("users"), Part::Name]),
            pattern(
                true,
                0,
                vec![word("mnt"), Part::Letter, word("users"), Part::Name],
            ),
            pattern(true, 0, vec![word("home"), Part::Name]),
            pattern(true, 0, vec![word("users"), Part::Name]),
            pattern(
                true,
                2,
                vec![word("wsl.localhost"), Part::Name, word("home"), Part::Name],
            ),
            pattern(
                true,
                2,
                vec![word("wsl$"), Part::Name, word("home"), Part::Name],
            ),
        ]);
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
        url_secrets(&text, &mut values);
        named_secrets(&text, &mut values);
        mask(&text, values)
    }

    /// JSON 값 안의 문자열을 `text`로 가린다. 구조와 문자열이 아닌 값은 그대로다.
    pub(crate) fn json(&self, value: &mut serde_json::Value) {
        match value {
            serde_json::Value::String(text) => *text = self.text(text),
            serde_json::Value::Array(items) => items.iter_mut().for_each(|item| self.json(item)),
            serde_json::Value::Object(entries) => {
                for (name, value) in entries {
                    if value.is_string() && is_secret_name(name) {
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

/// 경로의 한 조각을 맞추는 규칙.
enum Part {
    /// 대소문자를 가리지 않는 고정 이름.
    Word(String),
    /// `C:`
    Drive,
    /// `/mnt/c`의 드라이브 글자.
    Letter,
    /// 사용자나 배포판의 이름처럼 미리 알 수 없는 조각.
    Name,
}

impl Part {
    /// `at`에서 시작한 이 조각이 끝나는 자리.
    fn end(&self, bytes: &[u8], at: usize) -> Option<usize> {
        let rest = bytes.get(at..)?;
        let length = match self {
            Self::Word(word) => rest
                .get(..word.len())
                .filter(|found| found.eq_ignore_ascii_case(word.as_bytes()))?
                .len(),
            Self::Drive => {
                let drive = rest.get(..2)?;
                (drive[0].is_ascii_alphabetic() && drive[1] == b':').then_some(2)?
            }
            Self::Letter => usize::from(rest.first()?.is_ascii_alphabetic()),
            Self::Name => rest
                .iter()
                .position(|byte| !names_a_directory(*byte))
                .unwrap_or(rest.len()),
        };
        (length > 0).then_some(at + length)
    }
}

/// 사용자 디렉터리 하나의 모양. 조각 사이의 구분자는 방향과 겹침을 가리지 않는다.
struct Pattern {
    parts: Vec<Part>,
    /// 구분자로 시작한다. 드라이브로 시작하는 경로는 그렇지 않다.
    rooted: bool,
    /// 앞에서 그대로 둘 조각 수.
    keep: usize,
}

impl Pattern {
    /// 환경이 알려 준 홈 디렉터리. 루트나 드라이브뿐이면 모든 경로에 걸리므로 쓰지 않는다.
    fn exact(home: &str) -> Option<Self> {
        let parts: Vec<Part> = home
            .split(is_separator_char)
            .filter(|part| !part.is_empty())
            .map(|part| Part::Word(part.to_owned()))
            .collect();
        let rooted = home.starts_with(is_separator_char);
        (parts.len() > usize::from(!rooted)).then_some(Self {
            parts,
            rooted,
            keep: 0,
        })
    }

    /// `at`에서 시작하는 경로가 이 모양이면 `~`로 바꿀 범위를 돌려준다.
    fn find(&self, bytes: &[u8], at: usize) -> Option<Range<usize>> {
        // 더 긴 경로나 낱말의 가운데에서는 시작하지 않는다.
        let inside = |before: u8| continues_a_path(before) || (self.rooted && is_separator(before));
        if at > 0 && inside(bytes[at - 1]) {
            return None;
        }
        let (mut cursor, mut start) = (at, at);
        for (index, part) in self.parts.iter().enumerate() {
            if index > 0 || self.rooted {
                let after = skip(bytes, cursor, is_separator);
                // `https://home/x`의 `//`는 경로의 뿌리가 아니다.
                let authority = index == 0 && at > 0 && bytes[at - 1] == b':' && after - at == 2;
                if after == cursor || authority {
                    return None;
                }
                // 겹친 구분자는 마지막 하나만 바꾼다. `file:///home/x`는 `file://~`가 된다.
                if index == 0 {
                    start = after - 1;
                }
                cursor = after;
            }
            if index > 0 && index == self.keep {
                start = cursor;
            }
            cursor = part.end(bytes, cursor)?;
        }
        // `Kim`은 `Kimberly`의 앞부분이 아니다.
        let whole = bytes
            .get(cursor)
            .is_none_or(|byte| !continues_a_name(*byte));
        whole.then_some(start..cursor)
    }
}

fn is_separator(byte: u8) -> bool {
    matches!(byte, b'/' | b'\\')
}

fn is_separator_char(character: char) -> bool {
    matches!(character, '/' | '\\')
}

fn continues_a_name(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-') || !byte.is_ascii()
}

fn continues_a_path(byte: u8) -> bool {
    continues_a_name(byte) || byte == b'.'
}

/// 디렉터리 이름에 올 수 있는 바이트. 공백에서 끝낸다.
fn names_a_directory(byte: u8) -> bool {
    !is_separator(byte)
        && !byte.is_ascii_whitespace()
        && !byte.is_ascii_control()
        && !matches!(
            byte,
            b'"' | b'\''
                | b'`'
                | b','
                | b';'
                | b':'
                | b'*'
                | b'?'
                | b'<'
                | b'>'
                | b'|'
                | b'('
                | b')'
                | b'['
                | b']'
                | b'{'
                | b'}'
                | b'='
                | b'&'
        )
}

/// `at`부터 `matches`가 이어지는 동안 건너뛴 자리.
fn skip(bytes: &[u8], at: usize, matches: impl Fn(u8) -> bool) -> usize {
    at + bytes[at.min(bytes.len())..]
        .iter()
        .take_while(|byte| matches(**byte))
        .count()
}

/// 값을 가리는 방식.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Secret {
    /// 구분자 뒤의 값 하나.
    Value,
    /// 줄 끝까지.
    Line,
    /// 공백 뒤의 자격 증명.
    Bearer,
}

/// 이름만으로 값을 가릴 필드인지.
pub(super) fn is_secret_name(name: &str) -> bool {
    secret_kind(name).is_some()
}

fn secret_kind(name: &str) -> Option<Secret> {
    if name.eq_ignore_ascii_case(BEARER) {
        Some(Secret::Bearer)
    } else if LINE_SECRET_WORDS.iter().any(|word| has_word(name, word)) {
        Some(Secret::Line)
    } else if SECRET_WORDS.iter().any(|word| has_word(name, word)) {
        Some(Secret::Value)
    } else {
        None
    }
}

/// 이름에 낱말이 들어 있는지. 소문자가 이어지면 다른 낱말이다 (`tokens`, `secretary`).
fn has_word(name: &str, word: &str) -> bool {
    let (name, word) = (name.as_bytes(), word.as_bytes());
    name.windows(word.len()).enumerate().any(|(at, found)| {
        found.eq_ignore_ascii_case(word)
            && !name
                .get(at + word.len())
                .is_some_and(u8::is_ascii_lowercase)
    })
}

/// URL의 사용자 정보와 질의·조각. 이름을 모르는 매개변수도 자격 증명을 싣는다.
fn url_secrets(text: &str, found: &mut Vec<Range<usize>>) {
    let bytes = text.as_bytes();
    let ends = |byte: u8| {
        byte.is_ascii_whitespace() || matches!(byte, b'"' | b'\'' | b'`' | b'<' | b'>' | b'\\')
    };
    for (scheme_end, _) in text.match_indices("://") {
        if scheme_end == 0 || !bytes[scheme_end - 1].is_ascii_alphanumeric() {
            continue;
        }
        let authority = scheme_end + 3;
        let path = skip(bytes, authority, |byte| {
            !ends(byte) && !matches!(byte, b'/' | b'?' | b'#')
        });
        match bytes[authority..path]
            .iter()
            .rposition(|byte| *byte == b'@')
        {
            Some(user) if user > 0 => found.push(authority..authority + user),
            _ => {}
        }
        let mut at = skip(bytes, path, |byte| {
            !ends(byte) && !matches!(byte, b'?' | b'#')
        });
        while let Some(mark @ (b'?' | b'#')) = bytes.get(at).copied() {
            let start = at + 1;
            at = skip(bytes, start, |byte| {
                !ends(byte) && (mark != b'?' || byte != b'#')
            });
            if at > start {
                found.push(start..at);
            }
        }
    }
}

/// `key=value`, `key: value`, `"key":"value"`, `--key value`, `Bearer value`의 값.
fn named_secrets(text: &str, found: &mut Vec<Range<usize>>) {
    let bytes = text.as_bytes();
    let names = |byte: u8| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-');
    let mut at = 0;
    while at < bytes.len() {
        let end = skip(bytes, at, names);
        if end == at {
            at += 1;
            continue;
        }
        let name = &text[at..end];
        at = end;
        let value = secret_kind(name)
            .and_then(|kind| value_after(bytes, end, kind, name.starts_with(FLAG)));
        if let Some(value) = value {
            at = value.end;
            found.push(value);
        }
    }
}

/// 이름 바로 뒤에서 값의 바이트 범위를 찾는다.
fn value_after(bytes: &[u8], from: usize, kind: Secret, flag: bool) -> Option<Range<usize>> {
    // 이름을 닫는 따옴표. 디버그 출력은 역슬래시를 붙인다.
    let named = skip(bytes, from, |byte| matches!(byte, b'"' | b'\'' | b'\\'));
    let spaced = skip(bytes, named, |byte| byte == b' ');
    // `Token::Eof`의 `::`는 경로다.
    let separated =
        matches!(bytes.get(spaced), Some(b'=' | b':')) && bytes.get(spaced + 1) != Some(&b':');
    let mut at = if separated {
        skip(bytes, spaced + 1, |byte| byte == b' ')
    } else if (flag || kind == Secret::Bearer) && spaced > named {
        spaced
    } else {
        return None;
    };
    // `Some(`나 `Password(` 같은 디버그 출력의 포장.
    loop {
        let word = skip(bytes, at, |byte| {
            byte.is_ascii_alphanumeric() || byte == b'_'
        });
        if word == at || !bytes[at].is_ascii_uppercase() || bytes.get(word) != Some(&b'(') {
            break;
        }
        at = word + 1;
    }
    let escapes = skip(bytes, at, |byte| byte == b'\\') - at;
    let end = match bytes.get(at + escapes) {
        Some(quote @ (b'"' | b'\'')) => {
            at += escapes + 1;
            closing_quote(bytes, at, *quote, escapes)
        }
        _ if kind == Secret::Line => skip(bytes, at, |byte| !matches!(byte, b'\n' | b'\r')),
        _ => {
            let end = skip(bytes, at, |byte| {
                !byte.is_ascii_whitespace()
                    && !matches!(
                        byte,
                        b'&' | b'"' | b'\'' | b'\\' | b',' | b';' | b')' | b'}' | b']'
                    )
            });
            // `token: Error: ...`의 `Error:`는 값이 아니라 이어지는 문장이다.
            let sentence = end > at && bytes[end - 1] == b':';
            if sentence || (kind == Secret::Bearer && end - at < BEARER_MIN_BYTES) {
                return None;
            }
            end
        }
    };
    (end > at).then_some(at..end)
}

/// 따옴표로 연 값이 끝나는 자리. 닫는 따옴표가 없으면 줄 끝이다.
fn closing_quote(bytes: &[u8], from: usize, quote: u8, escapes: usize) -> usize {
    let mut at = from;
    while at < bytes.len() && !matches!(bytes[at], b'\n' | b'\r') {
        if bytes[at] == quote {
            let run = bytes[from..at]
                .iter()
                .rev()
                .take_while(|byte| **byte == b'\\')
                .count();
            // 여는 따옴표와 같은 깊이로 감싼 것이 닫는 따옴표다. 더 깊으면 값 안의 따옴표다.
            if escapes == 0 && run % 2 == 0 {
                return at;
            }
            if escapes > 0 && run == escapes {
                return at - run;
            }
        }
        at += 1;
    }
    at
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
