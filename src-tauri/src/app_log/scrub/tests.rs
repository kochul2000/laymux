use super::secrets::{hides, is_secret_name};
use super::Scrubber;

fn text(home: Option<&str>, input: &str) -> String {
    let scrubber = Scrubber::new(home);
    let once = scrubber.text(input);
    // 쓸 때 한 번, 내보낼 때 한 번 더 지난다.
    assert_eq!(scrubber.text(&once), once, "not stable: {input}");
    once
}

fn masked(input: &str) -> String {
    text(None, input)
}

#[test]
fn the_home_directory_is_written_as_a_tilde_in_every_spelling() {
    let home = Some(r"D:\Profiles\Some One");
    assert_eq!(
        text(home, r"cannot open D:\Profiles\Some One\work\a.txt"),
        r"cannot open ~\work\a.txt"
    );
    assert_eq!(
        text(home, "cannot open d:/profiles/some one/work/a.txt"),
        "cannot open ~/work/a.txt"
    );
    // 디버그 출력은 역슬래시를 겹쳐 쓰고, 한 번 더 감싸면 또 겹친다.
    assert_eq!(
        text(home, r#"path "D:\\Profiles\\Some One\\한글 폴더""#),
        r#"path "~\\한글 폴더""#
    );
    assert_eq!(
        text(
            home,
            r"D:\\\\Profiles\\\\Some One\\\\x and D:\Profiles/Some One\y"
        ),
        r"~\\\\x and ~\y"
    );
    assert_eq!(
        text(
            Some("/srv/people/someone/"),
            "at /srv/people/someone/src and /srv/people/someone"
        ),
        "at ~/src and ~"
    );
    // 루트나 드라이브뿐인 홈은 모든 경로를 지운다. 쓰지 않는다.
    assert_eq!(text(Some("/"), "at /var/log"), "at /var/log");
    assert_eq!(text(Some(r"C:\"), r"at C:\Windows"), r"at C:\Windows");
    assert_eq!(text(None, "at /var/log"), "at /var/log");
}

#[test]
fn a_longer_name_that_starts_like_the_home_directory_is_left_alone() {
    let home = Some(r"D:\Profiles\Kim");
    assert_eq!(
        text(
            home,
            r"D:\Profiles\Kimberly\a.txt and D:\Profiles\Kim2\b and D:\Profiles\Kim한\c"
        ),
        r"D:\Profiles\Kimberly\a.txt and D:\Profiles\Kim2\b and D:\Profiles\Kim한\c"
    );
    assert_eq!(text(home, r"(D:\Profiles\Kim) D:\Profiles\Kim."), "(~) ~.");
    let home = Some("/srv/people/kim");
    assert_eq!(
        text(home, "/srv/people/kim-old/x /data/srv/people/kim/x"),
        "/srv/people/kim-old/x /data/srv/people/kim/x"
    );
}

#[test]
fn user_directories_in_their_usual_places_are_hidden_whoever_they_belong_to() {
    assert_eq!(masked(r"C:\Users\Someone\work\a.txt"), r"~\work\a.txt");
    assert_eq!(masked(r#""c:\\users\\한글이름\\x""#), r#""~\\x""#);
    assert_eq!(masked("cwd /home/someone/proj/a b"), "cwd ~/proj/a b");
    assert_eq!(masked("open /Users/someone/Library/x"), "open ~/Library/x");
    assert_eq!(masked("wsl /mnt/c/Users/Someone/x"), "wsl ~/x");
    assert_eq!(masked("file:///home/someone/x"), "file://~/x");
    assert_eq!(
        masked(r"\\wsl.localhost\Ubuntu\home\someone\proj"),
        r"\\wsl.localhost\Ubuntu\~\proj"
    );
    assert_eq!(
        masked(r"\\wsl$\Ubuntu-22.04\home\someone"),
        r"\\wsl$\Ubuntu-22.04\~"
    );
    assert_eq!(masked("/home/someone"), "~");
}

#[test]
fn ordinary_directories_named_like_user_roots_are_left_alone() {
    for kept in [
        "src/users/model.rs",
        "https://example.com/home/dashboard",
        "https://example.com/users/42",
        "/var/home",
        "/home/",
        r"C:\Users",
        "docs/home/index.md",
    ] {
        assert_eq!(masked(kept), kept);
    }
}

#[test]
fn values_after_secret_names_are_masked() {
    assert_eq!(
        masked(r#"body {"access_token":"abc.def","user":"한글"}"#),
        r#"body {"access_token":"***","user":"한글"}"#
    );
    // 따옴표 안의 값은 닫는 따옴표까지다.
    assert_eq!(
        masked(r#"debug {\"password\": \"p@ss w0rd\"} next"#),
        r#"debug {\"password\": \"***\"} next"#
    );
    assert_eq!(
        masked(r#"password="a \" b" tail"#),
        r#"password="***" tail"#
    );
    assert_eq!(masked("password='never closed"), "password='***");
    assert_eq!(masked("api_key = k-1; next"), "api_key = ***; next");
    assert_eq!(masked("X-Api-Key: abcdef"), "X-Api-Key: ***");
    assert_eq!(
        masked("api-key=abc passphrase=def"),
        "api-key=*** passphrase=***"
    );
    // 이름에 꼬리가 붙어도 같은 이름이다.
    assert_eq!(
        masked("AWS_SECRET_ACCESS_KEY=abc SECRET_KEY=abc123 token_value=abc123 csrfToken=x authToken: y"),
        "AWS_SECRET_ACCESS_KEY=*** SECRET_KEY=*** token_value=*** csrfToken=*** authToken: ***"
    );
    // 디버그 출력의 포장을 건너뛴다.
    assert_eq!(
        masked(r#"Config { token: Some("s3cr3t"), port: 80 }"#),
        r#"Config { token: Some("***"), port: 80 }"#
    );
    assert_eq!(
        masked(r#"Auth { password: Password("hunter2") }"#),
        r#"Auth { password: Password("***") }"#
    );
    assert_eq!(masked("token: Some(abc123)"), "token: Some(***)");
    // 명령줄 인자는 공백으로 값을 잇는다.
    assert_eq!(
        masked("gh --with-token ghp_abc --password hunter2 --token=x run"),
        "gh --with-token *** --password *** --token=*** run"
    );
}

#[test]
fn credential_headers_are_masked_to_the_end_of_the_line() {
    assert_eq!(
        masked("Authorization: Basic dXNlcjpwYXNz"),
        "Authorization: ***"
    );
    assert_eq!(
        masked("header Authorization: Bearer abc.def-ghi end\nnext line"),
        "header Authorization: ***\nnext line"
    );
    assert_eq!(
        masked("Cookie: theme=dark; session=SECRETSESSION; csrftoken=zzz"),
        "Cookie: ***"
    );
    assert_eq!(
        masked(r#"{"set-cookie":"a=b; c=d","accept":"x"}"#),
        r#"{"set-cookie":"***","accept":"x"}"#
    );
    assert_eq!(masked("sent Bearer abcdefgh12345 ok"), "sent Bearer *** ok");
}

#[test]
fn urls_lose_their_credentials_query_and_fragment() {
    assert_eq!(
        masked("GET https://host/remote/?token=abc123&tab=2 failed"),
        "GET https://host/remote/?*** failed"
    );
    assert_eq!(
        masked("open https://user:hunter2@host:8443/a/b?code=1,2&x=y#access=z end"),
        "open https://***@host:8443/a/b?***#*** end"
    );
    assert_eq!(
        masked(r#"{"url":"http://h/p?key=v"}"#),
        r#"{"url":"http://h/p?***"}"#
    );
    assert_eq!(
        masked("see https://host/a/b#section."),
        "see https://host/a/b#***"
    );
    assert_eq!(
        masked("plain http://127.0.0.1:19281/api/v1/health ok"),
        "plain http://127.0.0.1:19281/api/v1/health ok"
    );
    assert_eq!(masked("ssh://git@host/repo"), "ssh://***@host/repo");
    // 스킴이 없으면 URL이 아니다.
    assert_eq!(masked("a ://b?c"), "a ://b?c");
}

#[test]
fn ordinary_words_keep_their_text() {
    for kept in [
        "tokens_match failed for token bucket",
        "secret",
        "Failed to refresh token: Error: network down",
        "unexpected Token::Eof",
        "bearer token is missing",
        "input_tokens=120 tokens_used: 7 cookies=3",
        "the password was rejected",
        "한글 토큰: 값",
    ] {
        assert_eq!(masked(kept), kept);
    }
}

#[test]
fn a_field_is_secret_by_its_name_only_when_the_word_stands_alone() {
    for secret in [
        "auth_token",
        "Cookie",
        "apiKey",
        "API-KEY",
        "bearer",
        "clientSecret",
    ] {
        assert!(is_secret_name(secret), "{secret}");
    }
    for plain in ["input_tokens", "tokens_used", "error", "secretary", "stack"] {
        assert!(!is_secret_name(plain), "{plain}");
    }
}

#[test]
fn a_number_under_a_name_that_also_counts_is_not_a_secret() {
    for (name, value) in [("token_count", "42"), ("cookies", "3"), ("secrets", "10")] {
        assert!(!hides(name, value), "{name}={value}");
    }
    for (name, value) in [
        ("token", "abc"),
        ("token", "123456"),
        ("access_token", "123456"),
        ("cookies", "a=b"),
        ("password", "1234"),
        ("bearer", "12345678"),
    ] {
        assert!(hides(name, value), "{name}={value}");
    }
}

#[test]
fn json_strings_are_scrubbed_without_touching_the_structure() {
    let mut value = serde_json::json!({
        "atMs": 1,
        "error": "open /home/someone/x?y failed: token=abc",
        "nested": [{"token": "abc", "tokens": 3, "note": "https://h/p?q=1"}],
        "ok": true,
    });

    Scrubber::new(None).json(&mut value);

    assert_eq!(
        value,
        serde_json::json!({
            "atMs": 1,
            "error": "open ~/x?y failed: token=***",
            "nested": [{"token": "***", "tokens": 3, "note": "https://h/p?***"}],
            "ok": true,
        })
    );
}

#[test]
fn the_home_directory_is_hidden_when_another_environment_spells_it() {
    let home = Some(r"C:\Users\Some One");
    // 공백이 든 이름은 자리만으로는 첫 낱말에서 끊긴다.
    assert_eq!(
        text(home, "/mnt/c/Users/Some One/Documents/a.txt"),
        "~/Documents/a.txt"
    );
    assert_eq!(
        text(home, r"\\wsl.localhost\Ubuntu\mnt\c\Users\Some One\x"),
        r"\\wsl.localhost\Ubuntu\~\x"
    );
    assert_eq!(masked("bash /c/Users/someone/x"), "bash ~/x");
    assert_eq!(masked("cyg /cygdrive/d/Users/someone/x"), "cyg ~/x");
    // 셸과 PowerShell이 붙이는 머리 뒤에서도 알아본다.
    assert_eq!(
        masked(
            r"Microsoft.PowerShell.Core\FileSystem::\\wsl.localhost\Ubuntu-22.04\home\someone\proj"
        ),
        r"Microsoft.PowerShell.Core\FileSystem::\\wsl.localhost\Ubuntu-22.04\~\proj"
    );
    assert_eq!(
        masked(r"cwd:\\wsl.localhost\Ubuntu\home\someone"),
        r"cwd:\\wsl.localhost\Ubuntu\~"
    );
    assert_eq!(
        masked(r"\\?\UNC\wsl.localhost\Ubuntu\home\someone\a"),
        r"\\?\UNC\wsl.localhost\Ubuntu\~\a"
    );
    assert_eq!(
        masked(r"\\wsl.localhost\Ubuntu\mnt\c\Users\someone"),
        r"\\wsl.localhost\Ubuntu\~"
    );
    assert_eq!(
        masked("osc file://DESKTOP-ABC/home/someone/proj"),
        "osc file://DESKTOP-ABC/~/proj"
    );
    // UNC 경로를 주소로 적은 꼴. 호스트 자리에 WSL 호스트가 온다.
    assert_eq!(
        masked("open file://wsl.localhost/Ubuntu/home/someone/proj"),
        "open file://wsl.localhost/Ubuntu/~/proj"
    );
    assert_eq!(masked("https://home/someone/x"), "https://home/someone/x");
}

#[test]
fn a_hidden_home_directory_stays_hidden_on_the_second_pass() {
    assert_eq!(masked("/home/me/users/list.txt"), "~/users/list.txt");
    assert_eq!(
        masked("open /home/me/home/x.txt failed"),
        "open ~/home/x.txt failed"
    );
    assert_eq!(masked("~/Users/shared/x"), "~/Users/shared/x");
}

#[test]
fn a_query_is_masked_to_its_end_whatever_it_contains() {
    assert_eq!(
        masked("GET https://h/search?q=it's&code=SECRET tail"),
        "GET https://h/search?*** tail"
    );
    assert_eq!(
        masked(r"open http://127.0.0.1:19281/api/v1/open?path=C:\work\x&key=abc"),
        "open http://127.0.0.1:19281/api/v1/open?***"
    );
    assert_eq!(masked("see <https://h/a'b?x=1>"), "see <https://h/a'b?***");
    // 디버그 출력의 닫는 따옴표는 주소가 아니다.
    assert_eq!(
        masked(r#"{\"url\":\"http://h/p?key=v\"}"#),
        r#"{\"url\":\"http://h/p?***\"}"#
    );
}

#[test]
fn a_password_is_masked_to_the_next_space() {
    assert_eq!(masked("password=p@ss,word next"), "password=*** next");
    assert_eq!(masked("password=abc)def"), "password=***");
    assert_eq!(masked(r"password=D:\vault\pw.txt"), "password=***");
    assert_eq!(masked("password:\thunter2"), "password:\t***");
    // 값을 감싼 괄호와 뒤따르는 쉼표는 남긴다.
    assert_eq!(
        masked("call(password=abc) and {secret: x1, user: bob}"),
        "call(password=***) and {secret: ***, user: bob}"
    );
    assert_eq!(
        masked("pwsh -Password hunter2 -Token abc123 -Name x"),
        "pwsh -Password *** -Token *** -Name x"
    );
}

#[test]
fn plural_names_hold_secrets_too() {
    assert_eq!(masked("credentials=abc next"), "credentials=*** next");
    assert_eq!(
        masked(r#"{"credentials":"user:pass","secrets":"a b"}"#),
        r#"{"credentials":"***","secrets":"***"}"#
    );
    assert_eq!(masked("Cookies: a=b; c=d"), "Cookies: ***");
}

#[test]
fn sentences_and_counts_after_secret_names_keep_their_text() {
    for kept in [
        "invalid token: expired at 12:00",
        "Failed to refresh token: network down",
        "api_key: missing or invalid",
        "tokenCount: 42 token_count=5 token-ttl: 3600",
        "secrets=3 passwords: 2 credentials=10 cookies=4",
        "Bearer authentication required",
    ] {
        assert_eq!(masked(kept), kept);
    }
    // 숫자만인 값도 이름이 값의 이름이면 비밀이다.
    assert_eq!(
        masked("token=123456 access_token: 987654 next"),
        "token=*** access_token: *** next"
    );
    // 대소문자가 섞인 낱말은 문장이 아니다.
    assert_eq!(masked("token: AbCdEfGh more"), "token: *** more");
    assert_eq!(masked("token: QWERTYUI more"), "token: *** more");
}

#[test]
fn long_unbroken_input_is_scrubbed_in_linear_time() {
    let started = std::time::Instant::now();
    for (unit, tail) in [
        ("a://", ""),
        ("token=", ":"),
        ("x://h/?a://", ""),
        ("bearer:", ""),
        ("/home/", ""),
    ] {
        let input = unit.repeat(512 * 1024 / unit.len()) + tail;
        let _ = Scrubber::new(Some("/home/someone")).text(&input);
    }
    // 제곱 시간이면 분 단위가 걸린다.
    assert!(
        started.elapsed() < std::time::Duration::from_secs(10),
        "took {:?}",
        started.elapsed()
    );
}

#[test]
fn everything_under_a_secret_name_is_masked_in_json() {
    let mut value = serde_json::json!({
        "credential": {"user": "a", "pass": "b"},
        "token": ["a", "b"],
        "token_count": 12,
        "cookies": "3",
        "passwords": "hunter2",
    });

    Scrubber::new(None).json(&mut value);

    assert_eq!(
        value,
        serde_json::json!({
            "credential": "***",
            "token": "***",
            "token_count": 12,
            "cookies": "3",
            "passwords": "***",
        })
    );
}
