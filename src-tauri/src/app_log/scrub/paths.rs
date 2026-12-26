//! 사용자 디렉터리의 모양. 이름을 몰라도 놓인 자리로 알아본다.
use std::ops::Range;

use super::skip;

/// 사용자 디렉터리를 모아 두는 디렉터리의 이름.
const USERS: &str = "users";
const HOME_ROOT: &str = "home";
/// WSL과 Cygwin이 Windows 드라이브를 붙이는 자리.
const DRIVE_MOUNTS: [&str; 2] = ["mnt", "cygdrive"];
/// WSL 배포판의 파일을 Windows에서 여는 호스트 이름.
const WSL_HOSTS: [&str; 2] = ["wsl.localhost", "wsl$"];
/// 호스트 뒤에 파일 경로가 오는 주소의 머리. 셸이 작업 디렉터리를 이 꼴로 알린다.
const FILE_SCHEME: &[u8] = b"file://";
/// 호스트 이름의 최대 길이. 경로 앞의 호스트를 이보다 멀리 되짚지 않는다.
const HOST_MAX_BYTES: usize = 255;

/// 가릴 사용자 디렉터리의 모양들. 앞의 것이 먼저 맞는다.
pub(super) fn homes(home: Option<&str>) -> Vec<Pattern> {
    // 이 사용자의 홈이 먼저다. 이름에 공백이 있어도 통째로 맞춘다.
    let exact = home.and_then(Pattern::exact);
    // 같은 홈이 다른 환경에서는 다른 철자로 나온다 (`/mnt/c/Users/<이름>`).
    // 자리만으로는 공백에서 끊기는 이름을 통째로 맞춘다.
    let spaced = exact
        .as_ref()
        .and(home)
        .and_then(|home| home.rsplit(is_separator_char).find(|part| !part.is_empty()))
        .filter(|name| !name.bytes().all(names_a_directory));
    let mut homes: Vec<Pattern> = exact.into_iter().collect();
    if let Some(name) = spaced {
        homes.extend(usual_places(|| Part::Word(name.to_owned())));
    }
    // 다른 사용자와 WSL 배포판의 홈은 이름을 모른다.
    homes.extend(usual_places(|| Part::Name));
    homes
}

/// 사용자 디렉터리가 놓이는 관례 위치. `user`가 이름 자리를 채운다.
fn usual_places(user: impl Fn() -> Part) -> Vec<Pattern> {
    let word = |text: &str| Part::Word(text.to_owned());
    let mut places = vec![Pattern::drive(vec![Part::Drive, word(USERS), user()])];
    for mount in DRIVE_MOUNTS {
        places.push(Pattern::rooted(vec![
            word(mount),
            Part::Letter,
            word(USERS),
            user(),
        ]));
    }
    places.extend([
        // Git Bash는 드라이브를 뿌리 바로 아래에 둔다.
        Pattern::rooted(vec![Part::Letter, word(USERS), user()]),
        Pattern::rooted(vec![word(HOME_ROOT), user()]),
        Pattern::rooted(vec![word(USERS), user()]),
    ]);
    for host in WSL_HOSTS {
        places.push(Pattern::hosted(vec![
            word(host),
            Part::Name,
            word(HOME_ROOT),
            user(),
        ]));
        places.push(Pattern::hosted(vec![
            word(host),
            Part::Name,
            word(DRIVE_MOUNTS[0]),
            Part::Letter,
            word(USERS),
            user(),
        ]));
    }
    places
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
pub(super) struct Pattern {
    parts: Vec<Part>,
    /// 구분자로 시작한다. 드라이브로 시작하는 경로는 그렇지 않다.
    rooted: bool,
    /// 앞에서 그대로 둘 조각 수.
    keep: usize,
    /// 더 긴 경로의 가운데에서도 시작한다. 호스트 이름으로 시작하는 모양이 그렇다.
    anywhere: bool,
}

impl Pattern {
    fn drive(parts: Vec<Part>) -> Self {
        Self {
            parts,
            rooted: false,
            keep: 0,
            anywhere: false,
        }
    }

    fn rooted(parts: Vec<Part>) -> Self {
        Self {
            rooted: true,
            ..Self::drive(parts)
        }
    }

    /// 호스트와 배포판 이름은 남긴다.
    fn hosted(parts: Vec<Part>) -> Self {
        Self {
            keep: 2,
            anywhere: true,
            ..Self::rooted(parts)
        }
    }

    /// 환경이 알려 준 홈 디렉터리. 루트나 드라이브뿐이면 모든 경로에 걸리므로 쓰지 않는다.
    fn exact(home: &str) -> Option<Self> {
        let parts: Vec<Part> = home
            .split(is_separator_char)
            .filter(|part| !part.is_empty())
            .map(|part| Part::Word(part.to_owned()))
            .collect();
        let rooted = home.starts_with(is_separator_char);
        (parts.len() > usize::from(!rooted)).then_some(Self {
            rooted,
            ..Self::drive(parts)
        })
    }

    /// `at`에서 시작하는 경로가 이 모양이면 `~`로 바꿀 범위를 돌려준다.
    pub(super) fn find(&self, bytes: &[u8], at: usize) -> Option<Range<usize>> {
        let before = at.checked_sub(1).map(|index| bytes[index]);
        // 겹친 구분자는 첫 구분자에서, 드라이브는 낱말의 처음에서만 시작한다.
        let midway = before.is_some_and(|before| {
            if self.rooted {
                is_separator(before)
            } else {
                continues_a_path(before)
            }
        });
        if midway {
            return None;
        }
        let (mut cursor, mut start) = (at, at);
        for (index, part) in self.parts.iter().enumerate() {
            if index > 0 || self.rooted {
                let after = skip(bytes, cursor, is_separator);
                // `https://home/x`의 `//`는 경로의 뿌리가 아니다. 호스트 이름으로 시작하는
                // 모양은 그 자리가 호스트다 (`file://wsl.localhost/Ubuntu/home/x`).
                let authority = index == 0
                    && !self.anywhere
                    && before == Some(b':')
                    && bytes[at..after] == *b"//";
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
        if bytes
            .get(cursor)
            .is_some_and(|byte| continues_a_name(*byte))
        {
            return None;
        }
        // 더 긴 경로의 가운데에서는 시작하지 않는다. `file://<호스트>` 바로 뒤는 경로의 뿌리다.
        if self.rooted && !self.anywhere && before.is_some_and(continues_a_path) {
            if !follows_a_file_host(bytes, at) {
                return None;
            }
            // 호스트와 경로 사이의 구분자는 남긴다.
            start += 1;
        }
        Some(start..cursor)
    }
}

/// `at` 앞이 `file://<호스트>`인지.
fn follows_a_file_host(bytes: &[u8], at: usize) -> bool {
    let floor = at.saturating_sub(HOST_MAX_BYTES);
    let host = bytes[floor..at]
        .iter()
        .rposition(|byte| !names_a_host(*byte))
        .map_or(floor, |index| floor + index + 1);
    host < at
        && host >= FILE_SCHEME.len()
        && bytes[host - FILE_SCHEME.len()..host].eq_ignore_ascii_case(FILE_SCHEME)
}

fn names_a_host(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_') || !byte.is_ascii()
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

/// 앞 글자가 이것이면 경로가 이미 시작됐다. `~`는 이미 바꾼 홈이다.
fn continues_a_path(byte: u8) -> bool {
    continues_a_name(byte) || matches!(byte, b'.' | b'~')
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
