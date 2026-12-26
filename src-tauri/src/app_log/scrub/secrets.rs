//! URL의 자격 증명과 이름이 붙은 비밀 값의 자리를 찾는다.
use std::ops::Range;

use super::skip;

/// 값이 어디까지인지.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Form {
    /// 구분자 뒤의 줄 끝까지. 한 줄에 여러 값을 싣는다.
    Line,
    /// 구분자 뒤의 공백까지. 암호에는 어떤 글자든 올 수 있다.
    Phrase,
    /// 구분자 뒤의 구두점까지. 토큰은 글자 구성이 좁다.
    Token,
    /// 구분자 없이 공백 뒤에 오는 자격 증명.
    Bearer,
}

/// 숫자만인 값을 개수로 보는 이름.
#[derive(Clone, Copy)]
enum Counts {
    /// 값은 언제나 비밀이다.
    Never,
    /// 낱말 뒤에 다른 낱말이 붙은 이름 (`token_count=5`). 낱말로 끝나면 값의 이름이다.
    Suffixed,
    /// 복수형은 개수를 세는 이름으로도 쓰인다 (`secrets=3`).
    Always,
}

#[derive(Clone, Copy)]
struct Secret {
    form: Form,
    /// 이 이름 아래의 숫자만인 값은 개수다. 가리지 않는다.
    counted: bool,
}

/// 이름에 들어 있으면 뒤따르는 값을 가리는 낱말. 앞의 것이 먼저다.
///
/// 복수형은 따로 적는다. 적지 않은 복수형(`tokens`)은 비밀의 이름이 아니다.
const WORDS: [(&str, Form, Counts); 16] = [
    ("authorization", Form::Line, Counts::Never),
    ("cookie", Form::Line, Counts::Never),
    ("cookies", Form::Line, Counts::Always),
    ("password", Form::Phrase, Counts::Never),
    ("passwords", Form::Phrase, Counts::Always),
    ("passwd", Form::Phrase, Counts::Never),
    ("passphrase", Form::Phrase, Counts::Never),
    ("secret", Form::Phrase, Counts::Never),
    ("secrets", Form::Phrase, Counts::Always),
    ("token", Form::Token, Counts::Suffixed),
    ("api_key", Form::Token, Counts::Never),
    ("api-key", Form::Token, Counts::Never),
    ("apikey", Form::Token, Counts::Never),
    ("signature", Form::Token, Counts::Never),
    ("credential", Form::Token, Counts::Never),
    ("credentials", Form::Token, Counts::Always),
];
const BEARER: &str = "bearer";
/// 이보다 짧으면 자격 증명이 아니라 문장의 낱말이다.
const BEARER_MIN_BYTES: usize = 8;
/// 명령줄 인자의 머리. 공백으로 값을 잇는다.
const FLAG: char = '-';

/// 이름만으로 값을 가릴 필드인지.
pub(super) fn is_secret_name(name: &str) -> bool {
    secret_of(name).is_some()
}

/// 이 이름 아래의 값을 통째로 가릴지.
pub(super) fn hides(name: &str, value: &str) -> bool {
    secret_of(name).is_some_and(|secret| !(secret.counted && is_count(value.as_bytes())))
}

fn secret_of(name: &str) -> Option<Secret> {
    if name.eq_ignore_ascii_case(BEARER) {
        return Some(Secret {
            form: Form::Bearer,
            counted: false,
        });
    }
    WORDS.iter().find_map(|(word, form, counts)| {
        let end = word_end(name, word)?;
        Some(Secret {
            form: *form,
            counted: match counts {
                Counts::Never => false,
                Counts::Suffixed => end < name.len(),
                Counts::Always => true,
            },
        })
    })
}

/// 이름에 든 낱말이 끝나는 자리. 소문자가 이어지면 다른 낱말이다 (`tokens`, `secretary`).
fn word_end(name: &str, word: &str) -> Option<usize> {
    let (name, word) = (name.as_bytes(), word.as_bytes());
    name.windows(word.len())
        .enumerate()
        .map(|(at, found)| (at + word.len(), found))
        .find(|(end, found)| {
            found.eq_ignore_ascii_case(word) && !name.get(*end).is_some_and(u8::is_ascii_lowercase)
        })
        .map(|(end, _)| end)
}

fn is_count(value: &[u8]) -> bool {
    !value.is_empty() && value.iter().all(u8::is_ascii_digit)
}

fn is_blank(byte: u8) -> bool {
    matches!(byte, b' ' | b'\t')
}

/// URL의 사용자 정보와 질의·조각. 이름을 모르는 매개변수도 자격 증명을 싣는다.
pub(super) fn in_urls(text: &str, found: &mut Vec<Range<usize>>) {
    let bytes = text.as_bytes();
    // 권한 부분은 글자 구성이 좁다.
    let ends_authority = |byte: u8| {
        byte.is_ascii_whitespace()
            || matches!(
                byte,
                b'"' | b'\'' | b'`' | b'<' | b'>' | b'\\' | b'/' | b'?' | b'#'
            )
    };
    // 주소 안에 `://`가 또 나와도 같은 구간을 다시 훑지 않는다.
    // `scanned`는 그 안의 어느 자리에서 출발해도 첫 질의·조각이 `scanned.end`인 구간이다.
    let mut scanned = 0..0;
    // 마지막으로 가린 질의·조각. 그 안의 주소는 이미 가려졌다.
    let mut masked = 0..0;
    for (scheme_end, _) in text.match_indices("://") {
        if masked.contains(&scheme_end)
            || scheme_end == 0
            || !bytes[scheme_end - 1].is_ascii_alphanumeric()
        {
            continue;
        }
        let authority = scheme_end + 3;
        let path = skip(bytes, authority, |byte| !ends_authority(byte));
        let user = bytes[authority..path]
            .iter()
            .rposition(|byte| *byte == b'@');
        if let Some(user) = user.filter(|user| *user > 0) {
            found.push(authority..authority + user);
        }
        if !(scanned.start <= path && path <= scanned.end) {
            scanned = path..url_part_end(bytes, path, |byte| matches!(byte, b'?' | b'#'));
        }
        let first = scanned.end;
        // 같은 주소의 경로에 든 `://`다. 질의는 앞에서 가렸다.
        if first < masked.end {
            continue;
        }
        let mut at = first;
        while let Some(mark @ (b'?' | b'#')) = bytes.get(at).copied() {
            let start = at + 1;
            at = url_part_end(bytes, start, |byte| mark == b'?' && byte == b'#');
            if at > start {
                found.push(start..at);
            }
        }
        masked = first..at;
    }
}

/// 주소의 경로나 질의가 끝나는 자리. 공백과 큰따옴표, 그리고 `stops`에서 끝난다.
///
/// 작은따옴표와 역슬래시는 질의 안에도 온다 (`?q=it's`, `?path=C:\x`).
fn url_part_end(bytes: &[u8], from: usize, stops: impl Fn(u8) -> bool) -> usize {
    let mut at = from;
    while let Some(byte) = bytes.get(at).copied() {
        // 디버그 출력은 닫는 따옴표 앞에 역슬래시를 붙인다.
        let quote = byte == b'"' || (byte == b'\\' && bytes.get(at + 1) == Some(&b'"'));
        if byte.is_ascii_whitespace() || quote || stops(byte) {
            break;
        }
        at += 1;
    }
    at
}

/// `key=value`, `key: value`, `"key":"value"`, `--key value`, `Bearer value`의 값.
pub(super) fn after_names(text: &str, found: &mut Vec<Range<usize>>) {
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
        let value = secret_of(name)
            .and_then(|secret| value_after(bytes, end, secret, name.starts_with(FLAG)));
        if let Some(value) = value {
            at = value.end;
            found.push(value);
        }
    }
}

/// 이름 바로 뒤에서 값의 바이트 범위를 찾는다.
fn value_after(bytes: &[u8], from: usize, secret: Secret, flag: bool) -> Option<Range<usize>> {
    // 이름을 닫는 따옴표. 디버그 출력은 역슬래시를 붙인다.
    let named = skip(bytes, from, |byte| matches!(byte, b'"' | b'\'' | b'\\'));
    let spaced = skip(bytes, named, is_blank);
    // `Token::Eof`의 `::`는 경로다.
    let delimiter = bytes
        .get(spaced)
        .copied()
        .filter(|byte| matches!(byte, b'=' | b':') && bytes.get(spaced + 1) != Some(&b':'));
    let mut at = match delimiter {
        Some(_) => skip(bytes, spaced + 1, is_blank),
        None if (flag || secret.form == Form::Bearer) && spaced > named => spaced,
        None => return None,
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
        _ => {
            let end = unquoted_end(bytes, at, secret.form);
            let value = &bytes[at..end];
            let plain = match secret.form {
                // `Bearer authentication required`
                Form::Bearer => {
                    value.len() < BEARER_MIN_BYTES || value.iter().all(u8::is_ascii_lowercase)
                }
                Form::Token => delimiter == Some(b':') && is_prose(bytes, at..end),
                Form::Line | Form::Phrase => false,
            };
            if plain || (secret.counted && is_count(value)) {
                return None;
            }
            end
        }
    };
    (end > at).then_some(at..end)
}

/// 따옴표 없는 값이 끝나는 자리.
fn unquoted_end(bytes: &[u8], at: usize, form: Form) -> usize {
    match form {
        Form::Line => skip(bytes, at, |byte| !matches!(byte, b'\n' | b'\r')),
        Form::Phrase => {
            let end = skip(bytes, at, |byte| !byte.is_ascii_whitespace());
            // 값을 감싼 괄호와 뒤따르는 쉼표는 값이 아니다.
            let closes =
                |byte: &u8| matches!(byte, b')' | b'}' | b']' | b',' | b';' | b'"' | b'\'');
            at + bytes[at..end]
                .iter()
                .rposition(|byte| !closes(byte))
                .map_or(0, |last| last + 1)
        }
        Form::Token | Form::Bearer => skip(bytes, at, |byte| {
            !byte.is_ascii_whitespace()
                && !matches!(
                    byte,
                    b'&' | b'"' | b'\'' | b'\\' | b',' | b';' | b')' | b'}' | b']'
                )
        }),
    }
}

/// 값 자리에 문장이 왔는지. `token: expired at 12:00`, `token: Error: ...`
fn is_prose(bytes: &[u8], value: Range<usize>) -> bool {
    let word = &bytes[value.clone()];
    let letters = word.strip_suffix(b":").unwrap_or(word);
    // 첫 글자만 대문자일 수 있다. 대소문자가 섞였거나 대문자뿐이면 값이다.
    let written = letters.split_first().is_some_and(|(first, rest)| {
        first.is_ascii_alphabetic() && rest.iter().all(u8::is_ascii_lowercase)
    });
    if !written || letters.len() < 2 {
        return false;
    }
    if letters.len() < word.len() {
        return true;
    }
    // 낱말 하나뿐이면 값일 수 있다. 뒤에 낱말이 이어져야 문장이다.
    let next = skip(bytes, value.end, is_blank);
    next > value.end && bytes.get(next).is_some_and(u8::is_ascii_alphanumeric)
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
