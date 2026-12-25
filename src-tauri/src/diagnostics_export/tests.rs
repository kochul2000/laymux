use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};

use super::{export, utc_stamp, Sources};
use crate::app_log::Scrubber;
use crate::constants::{
    APP_LOG, CHECKPOINT_LOG, DIAGNOSTICS_EXPORT_FILE_MAX_BYTES, DIAGNOSTICS_EXPORT_KEEP, EXIT_LOG,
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
        let scrubber = Scrubber::new(Some("/home/someone"));
        export(&self.sources(), &self.out_dir(), &scrubber, now_ms).expect("export")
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
    install.write("config/cache/render-incidents.json", "{\"incidents\":[]}");
    install.write("config/crash.log", "panicked at src/lib.rs\n");
    install.write("daemon/g7-abc/daemon.log", "INFO PTY daemon ready\n");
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
    assert_eq!(exported.files, 5);
    let entries = entries(Path::new(&exported.path));
    assert_eq!(
        entries.keys().map(String::as_str).collect::<Vec<_>>(),
        [
            "app.jsonl",
            "crash.log",
            "daemon/g7-abc/daemon.log",
            "exit.jsonl",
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
    assert_eq!(summary["files"].as_array().expect("files").len(), 5);
    assert_eq!(summary["files"][0]["name"], "app.jsonl");
    assert_eq!(summary["files"][0]["bytes"], 26);
    assert_eq!(summary["files"][0]["truncated"], false);
    assert_eq!(
        summary["missing"],
        serde_json::json!([
            "app.previous.jsonl",
            "exit.previous.jsonl",
            "checkpoint.jsonl",
            "checkpoint.previous.jsonl",
            "webview-recovery.json"
        ])
    );
    assert_eq!(summary["unreadable"], serde_json::json!([]));
    // 만드는 중이던 이름은 남지 않는다.
    let left: Vec<_> = std::fs::read_dir(install.out_dir())
        .expect("out dir")
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(left, ["laymux-diagnostics-20261225-000000.zip"]);
}

#[test]
fn home_paths_are_shortened_everywhere_and_secrets_are_masked_in_free_text() {
    let install = Install::new();
    install.write(
        &format!("state/{CHECKPOINT_LOG}"),
        "{\"error\":\"cannot read /home/someone/state.db\",\"token\":12}\n",
    );
    install.write(
        "config/crash.log",
        "panicked: GET /remote/?token=abc123 from /home/someone/app\n",
    );
    install.write(
        "daemon/g7-abc/daemon.log",
        "WARN spawn failed cwd=/home/someone/work password=hunter2\n",
    );

    let entries = entries(Path::new(&install.export_at(NOW_MS).path));

    // JSON은 경로만 바꾼다. 값을 가리면 숫자 자리에서 형식이 깨진다.
    assert_eq!(
        entries["checkpoint.jsonl"],
        "{\"error\":\"cannot read ~/state.db\",\"token\":12}\n"
    );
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
fn bundle_names_carry_the_utc_time() {
    assert_eq!(utc_stamp(0), "19700101-000000");
    assert_eq!(utc_stamp(951_782_400), "20000229-000000");
    assert_eq!(utc_stamp(1_709_251_199), "20240229-235959");
    assert_eq!(utc_stamp(1_709_251_200), "20240301-000000");
    assert_eq!(utc_stamp(1_798_243_199), "20261225-235959");
    assert_eq!(utc_stamp(4_102_444_800), "21000101-000000");
}
