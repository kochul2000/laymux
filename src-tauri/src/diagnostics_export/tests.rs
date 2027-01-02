use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use super::{export, utc_stamp, Sources};
use crate::app_log::Scrubber;
use crate::constants::{
    APP_LOG, CHECKPOINT_LOG, DIAGNOSTICS_EXPORT_FILE_MAX_BYTES, DIAGNOSTICS_EXPORT_KEEP,
    DIAGNOSTICS_EXPORT_PARTIAL_MAX_AGE, EXIT_LOG, LIFECYCLE_LOG,
};

/// 2026-12-25T00:00:00Z.
const NOW_MS: u64 = 1_798_156_800_000;

struct Install {
    root: tempfile::TempDir,
}

impl Install {
    fn new() -> Self {
        let root = tempfile::tempdir().expect("temp dir");
        for dir in ["state", "config/cache", "daemon/g7-abc"] {
            std::fs::create_dir_all(root.path().join(dir)).expect("create dir");
        }
        Self { root }
    }

    fn write(&self, relative: &str, content: impl AsRef<[u8]>) {
        std::fs::write(self.root.path().join(relative), content).expect("write file");
    }

    fn sources(&self) -> Sources {
        let root = self.root.path();
        Sources::from_dirs(
            &root.join("state"),
            Some(&root.join("config/cache")),
            Some(&root.join("config")),
            vec![("g7-abc".into(), root.join("daemon/g7-abc/daemon.log"))],
        )
    }

    fn out_dir(&self) -> PathBuf {
        self.root.path().join("state/diagnostics")
    }

    fn export_at(&self, now_ms: u64) -> super::Exported {
        let scrubber = Scrubber::new(Some("/srv/someone"));
        export(&self.sources(), &self.out_dir(), &scrubber, now_ms).expect("export")
    }

    fn left(&self) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(self.out_dir())
            .expect("out dir")
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }
}

fn entries(bundle: &Path) -> BTreeMap<String, String> {
    let file = std::fs::File::open(bundle).expect("open bundle");
    let mut archive = zip::ZipArchive::new(file).expect("read bundle");
    (0..archive.len())
        .map(|index| {
            let mut entry = archive.by_index(index).expect("entry");
            let mut content = String::new();
            entry.read_to_string(&mut content).expect("entry text");
            (entry.name().to_owned(), content)
        })
        .collect()
}

#[test]
fn the_bundle_holds_the_diagnostic_files_that_exist_and_nothing_else() {
    let install = Install::new();
    install.write(
        &format!("state/{APP_LOG}"),
        "{\"message\":\"app started\"}\n",
    );
    install.write(&format!("state/{EXIT_LOG}"), "{\"seq\":1}\n");
    install.write(
        &format!("state/{LIFECYCLE_LOG}"),
        "{\"message\":\"app started\"}\n",
    );
    install.write("config/cache/render-incidents.json", "{\"incidents\":[]}");
    install.write("config/crash.log", "panicked at src/lib.rs\n");
    install.write("config/crash.previous.log", "panicked earlier\n");
    install.write("daemon/g7-abc/daemon.log", "INFO PTY daemon ready\n");
    install.write("daemon/g7-abc/daemon.previous.log", "INFO earlier\n");
    // 사용자 구성과 세션, 터미널 출력은 후보가 아니다.
    install.write("state/state.db", "sqlite");
    install.write("config/settings.json", "{\"profiles\":[]}");
    install.write("config/cache/memo.json", "{\"memo\":\"private\"}");
    install.write("config/cache/terminal-output.bin", "ls -la");

    let exported = install.export_at(NOW_MS);

    assert_eq!(
        Path::new(&exported.path),
        install
            .out_dir()
            .join("laymux-diagnostics-20261225-000000.zip")
    );
    assert_eq!(exported.files, 8);
    let entries = entries(Path::new(&exported.path));
    assert_eq!(
        entries.keys().map(String::as_str).collect::<Vec<_>>(),
        [
            "app.jsonl",
            "crash.log",
            "crash.previous.log",
            "daemon/g7-abc/daemon.log",
            "daemon/g7-abc/daemon.previous.log",
            "exit.jsonl",
            "lifecycle.jsonl",
            "render-incidents.json",
            "summary.json",
        ]
    );
    assert_eq!(entries["exit.jsonl"], "{\"seq\":1}\n");

    let summary: serde_json::Value =
        serde_json::from_str(&entries["summary.json"]).expect("summary is JSON");
    assert_eq!(summary["app"], "laymux");
    assert_eq!(summary["version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(summary["exportedAtMs"], NOW_MS);
    assert_eq!(summary["os"], std::env::consts::OS);
    assert_eq!(summary["files"].as_array().expect("files").len(), 8);
    assert_eq!(summary["files"][0]["name"], "app.jsonl");
    assert_eq!(summary["files"][0]["bytes"], 26);
    assert_eq!(summary["files"][0]["truncated"], false);
    assert_eq!(
        summary["missing"],
        serde_json::json!([
            "app.previous.jsonl",
            "lifecycle.previous.jsonl",
            "exit.previous.jsonl",
            "checkpoint.jsonl",
            "checkpoint.previous.jsonl",
            "webview-recovery.json"
        ])
    );
    assert_eq!(summary["unreadable"], serde_json::json!([]));
    // 만드는 중이던 이름은 남지 않는다.
    assert_eq!(install.left(), ["laymux-diagnostics-20261225-000000.zip"]);
}

#[test]
fn every_text_is_scrubbed_in_the_way_its_format_allows() {
    let install = Install::new();
    install.write(
        &format!("state/{CHECKPOINT_LOG}"),
        concat!(
            "{\"error\":\"cannot read /srv/someone/state.db: token=abc123\",\"token\":12}\r\n",
            "cut in the middle /srv/someone/x token=abc123\n",
            "{\"error\":\"GET https://host/a?code=1 failed\"}",
        ),
    );
    install.write(
        "config/cache/render-incidents.json",
        "{\"incidents\":[{\"detail\":\"at /home/other/app password=hunter2\"}]}",
    );
    install.write(
        "config/cache/webview-recovery.json",
        "{\"broken\": /srv/someone/x",
    );
    install.write(
        "config/crash.log",
        "panicked: GET /remote/?token=abc123 from /srv/someone/app\n",
    );
    install.write(
        "daemon/g7-abc/daemon.log",
        "WARN spawn failed cwd=/srv/someone/work password=hunter2\n",
    );

    let entries = entries(Path::new(&install.export_at(NOW_MS).path));

    // JSON은 문자열 값만 가린다. 읽지 못한 줄은 경로만 바꾼다. 값을 가리면 형식이 깨질 수 있다.
    assert_eq!(
        entries["checkpoint.jsonl"],
        concat!(
            "{\"error\":\"cannot read ~/state.db: token=***\",\"token\":12}\n",
            "cut in the middle ~/x token=abc123\n",
            "{\"error\":\"GET https://host/a?*** failed\"}\n",
        )
    );
    let incidents: serde_json::Value =
        serde_json::from_str(&entries["render-incidents.json"]).expect("still JSON");
    assert_eq!(
        incidents,
        serde_json::json!({"incidents": [{"detail": "at ~/app password=***"}]})
    );
    assert_eq!(entries["webview-recovery.json"], "{\"broken\": ~/x");
    assert_eq!(
        entries["crash.log"],
        "panicked: GET /remote/?token=*** from ~/app\n"
    );
    assert_eq!(
        entries["daemon/g7-abc/daemon.log"],
        "WARN spawn failed cwd=~/work password=***\n"
    );
}

#[test]
fn an_oversized_file_contributes_only_its_tail() {
    let install = Install::new();
    let limit = DIAGNOSTICS_EXPORT_FILE_MAX_BYTES as usize;
    let mut content = vec![b'a'; 10];
    content.extend(std::iter::repeat_n(b'b', limit));
    install.write("config/crash.log", &content);

    let entries = entries(Path::new(&install.export_at(NOW_MS).path));

    assert_eq!(entries["crash.log"].len(), limit);
    assert!(entries["crash.log"].bytes().all(|byte| byte == b'b'));
    let summary: serde_json::Value =
        serde_json::from_str(&entries["summary.json"]).expect("summary is JSON");
    assert_eq!(summary["files"][0]["name"], "crash.log");
    assert_eq!(summary["files"][0]["truncated"], true);
}

#[test]
fn a_cut_file_starts_at_a_whole_line() {
    let install = Install::new();
    let limit = DIAGNOSTICS_EXPORT_FILE_MAX_BYTES as usize;
    let line = "{\"message\":\"한글 기록\"}\n";
    // 자른 자리가 줄과 글자의 가운데에 온다.
    let mut content = "가".repeat(limit / 3);
    content.push('\n');
    content.push_str(&line.repeat(3));
    install.write(&format!("state/{APP_LOG}"), &content);

    let entries = entries(Path::new(&install.export_at(NOW_MS).path));

    assert_eq!(entries["app.jsonl"], line.repeat(3));
}

#[test]
fn a_file_that_cannot_be_read_is_reported_and_the_rest_is_still_exported() {
    let install = Install::new();
    install.write(&format!("state/{APP_LOG}"), "{}\n");
    // 디렉터리는 파일로 열리지 않는다.
    std::fs::create_dir_all(install.root.path().join("config/crash.log")).expect("create dir");

    let exported = install.export_at(NOW_MS);

    assert_eq!(exported.files, 1);
    let entries = entries(Path::new(&exported.path));
    let summary: serde_json::Value =
        serde_json::from_str(&entries["summary.json"]).expect("summary is JSON");
    assert_eq!(summary["unreadable"][0]["name"], "crash.log");
    assert!(summary["unreadable"][0]["error"].is_string());
    assert!(!entries.contains_key("crash.log"));
}

#[test]
fn only_the_most_recent_bundles_are_kept() {
    let install = Install::new();
    std::fs::create_dir_all(install.out_dir()).expect("create dir");
    // 묶음이 아닌 파일은 지우지 않는다.
    std::fs::write(install.out_dir().join("notes.txt"), "keep").expect("write file");

    let paths: Vec<String> = (0..DIAGNOSTICS_EXPORT_KEEP as u64 + 2)
        .map(|index| install.export_at(NOW_MS + index * 1_000).path)
        .collect();

    let (removed, kept) = paths.split_at(2);
    assert!(removed.iter().all(|path| !Path::new(path).exists()));
    assert!(kept.iter().all(|path| Path::new(path).exists()));
    assert!(install.out_dir().join("notes.txt").exists());
}

#[test]
fn the_bundle_just_made_survives_a_clock_that_went_backwards() {
    let install = Install::new();
    for seconds in [3, 4, 5] {
        install.export_at(NOW_MS + seconds * 1_000);
    }

    let exported = install.export_at(NOW_MS);

    assert!(Path::new(&exported.path).exists());
    assert_eq!(
        install.left(),
        [
            "laymux-diagnostics-20261225-000000.zip",
            "laymux-diagnostics-20261225-000004.zip",
            "laymux-diagnostics-20261225-000005.zip",
        ]
    );
}

#[test]
fn files_the_user_renamed_are_neither_counted_nor_removed() {
    let install = Install::new();
    std::fs::create_dir_all(install.out_dir()).expect("create dir");
    let renamed = [
        "laymux-diagnostics-issue-1.zip",
        "laymux-diagnostics-zzz.zip",
        "laymux-diagnostics-20261225-000000 (1).zip",
    ];
    for name in renamed {
        std::fs::write(install.out_dir().join(name), "kept").expect("write file");
    }

    let first = install.export_at(NOW_MS);
    // 같은 초에 다시 만들면 같은 이름을 새 묶음으로 바꾼다.
    let second = install.export_at(NOW_MS + 999);

    assert_eq!(first.path, second.path);
    assert!(Path::new(&second.path).exists());
    assert_eq!(install.left().len(), renamed.len() + 1);
}

#[test]
fn bundles_abandoned_while_being_written_are_removed_once_they_are_old() {
    let install = Install::new();
    std::fs::create_dir_all(install.out_dir()).expect("create dir");
    let abandoned = install
        .out_dir()
        .join("laymux-diagnostics-20261224-000000.zip.4242.partial");
    let in_progress = install
        .out_dir()
        .join("laymux-diagnostics-20261225-000000.zip.4243.partial");
    for path in [&abandoned, &in_progress] {
        std::fs::write(path, "half").expect("write file");
    }
    let old = SystemTime::now() - DIAGNOSTICS_EXPORT_PARTIAL_MAX_AGE - Duration::from_secs(60);
    std::fs::File::options()
        .write(true)
        .open(&abandoned)
        .and_then(|file| file.set_modified(old))
        .expect("age the file");

    install.export_at(NOW_MS);

    assert!(!abandoned.exists());
    // 함께 뜬 다른 앱이 지금 만드는 중일 수 있다.
    assert!(in_progress.exists());
}

#[test]
fn bundle_names_carry_the_utc_time() {
    assert_eq!(utc_stamp(0), "19700101-000000");
    assert_eq!(utc_stamp(951_782_400), "20000229-000000");
    assert_eq!(utc_stamp(1_709_251_199), "20240229-235959");
    assert_eq!(utc_stamp(1_709_251_200), "20240301-000000");
    assert_eq!(utc_stamp(1_798_243_199), "20261225-235959");
    assert_eq!(utc_stamp(4_102_444_800), "21000101-000000");
}
