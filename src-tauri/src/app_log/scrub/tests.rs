use super::{is_secret_name, Scrubber};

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
    for plain in [
        "input_tokens",
        "tokens_used",
        "error",
        "cookies",
        "secretary",
        "stack",
    ] {
        assert!(!is_secret_name(plain), "{plain}");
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
