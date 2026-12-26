use std::collections::BTreeMap;
use std::sync::atomic::Ordering;
use std::time::Duration;

use tracing_subscriber::layer::{Layer, SubscriberExt};

use super::super::{policy, AppLogLayer, LIFECYCLE};
use super::{run, spawn, Entry, Files, Message, Queue, Scrubber, Sinks};
use crate::constants::{APP_LOG, LIFECYCLE_LOG};

fn files_in(dir: &std::path::Path) -> Files {
    Files {
        app: dir.join(APP_LOG),
        lifecycle: dir.join(LIFECYCLE_LOG),
    }
}

fn entry(message: &str) -> Entry {
    Entry {
        at_ms: 42,
        pid: 7,
        level: "info",
        target: "test".into(),
        src: None,
        message: message.into(),
        fields: BTreeMap::new(),
        suppressed: 0,
        lifecycle: false,
    }
}

fn read_lines(path: &std::path::Path) -> Vec<serde_json::Value> {
    std::fs::read_to_string(path)
        .unwrap_or_default()
        .lines()
        .map(|line| serde_json::from_str(line).expect("each line is one JSON object"))
        .collect()
}

fn messages(lines: &[serde_json::Value]) -> Vec<&str> {
    lines
        .iter()
        .map(|line| line["message"].as_str().expect("a message"))
        .collect()
}

#[test]
fn queued_entries_reach_the_file_as_one_scrubbed_json_object_per_line() {
    let dir = tempfile::tempdir().expect("temp dir");
    let files = files_in(dir.path());
    let (app, lifecycle) = (files.app.clone(), files.lifecycle.clone());
    let queue = spawn(files, Scrubber::new(Some("/srv/someone"))).expect("spawn");
    let layer = AppLogLayer::new(queue.clone()).with_filter(policy());

    tracing::subscriber::with_default(tracing_subscriber::registry().with(layer), || {
        tracing::info!(target: LIFECYCLE, version = "9.9.9", "app started");
        tracing::warn!(path = "/srv/someone/state.db", "cannot open\nsecond line");
    });
    assert!(queue.flush(Duration::from_secs(5)));

    let lines = read_lines(&app);
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[0]["level"], "info");
    assert_eq!(lines[0]["target"], "lifecycle");
    assert_eq!(lines[0]["message"], "app started");
    assert_eq!(lines[0]["fields"]["version"], "9.9.9");
    assert_eq!(lines[0]["pid"], std::process::id());
    assert!(lines[0]["atMs"].as_u64().is_some());
    assert!(lines[0].get("suppressed").is_none());
    assert!(lines[0].get("lifecycle").is_none());
    assert_eq!(lines[1]["message"], "cannot open\nsecond line");
    assert_eq!(lines[1]["fields"]["path"], "~/state.db");
    assert!(lines[1]["src"]
        .as_str()
        .expect("src")
        .starts_with("app_log/writer/tests.rs:"));
    // 수명 주기 단계는 다른 기록이 밀어내지 못하는 파일에도 같은 줄로 남는다.
    assert_eq!(read_lines(&lifecycle), [lines[0].clone()]);
}

#[test]
fn a_full_queue_drops_entries_and_marks_the_place_where_they_were_lost() {
    let dir = tempfile::tempdir().expect("temp dir");
    let files = files_in(dir.path());
    let (queue, receiver, dropped) = Queue::for_test(2);

    queue.push(entry("written before"));
    queue.push(entry("kept"));
    queue.push(entry("lost 1"));
    queue.push(entry("lost 2"));
    assert_eq!(dropped.load(Ordering::Relaxed), 2);
    // 쓰는 스레드가 없으면 기다리다 포기한다.
    assert!(!queue.flush(Duration::from_millis(30)));

    assert!(matches!(
        receiver.recv(),
        Ok(Message::Entry { lost: 0, .. })
    ));
    queue.push(entry("after the gap"));
    drop(queue);
    run(receiver, &files, &Scrubber::new(None), &dropped);

    let lines = read_lines(&files.app);
    assert_eq!(
        messages(&lines),
        ["kept", "entries dropped", "after the gap"]
    );
    assert_eq!(lines[1]["fields"]["count"], "2");
    assert_eq!(lines[1]["target"], "app_log");
    assert_eq!(dropped.load(Ordering::Relaxed), 0);
    // 버린 것 가운데 수명 주기 단계가 있었을 수 있다.
    assert_eq!(messages(&read_lines(&files.lifecycle)), ["entries dropped"]);
}

#[test]
fn a_flush_writes_the_count_that_no_later_entry_would_carry() {
    let dir = tempfile::tempdir().expect("temp dir");
    let files = files_in(dir.path());
    let (queue, receiver, dropped) = Queue::for_test(1);
    queue.push(entry("kept"));
    queue.push(entry("lost"));

    std::thread::scope(|scope| {
        scope.spawn(|| run(receiver, &files, &Scrubber::new(None), &dropped));
        assert!(queue.flush(Duration::from_secs(5)));
        drop(queue);
    });

    let lines = read_lines(&files.app);
    assert_eq!(messages(&lines), ["kept", "entries dropped"]);
    assert_eq!(lines[1]["fields"]["count"], "1");
}

#[test]
fn entries_that_could_not_be_written_are_counted_after_the_next_one_that_could() {
    let dir = tempfile::tempdir().expect("temp dir");
    let files = files_in(dir.path());
    // 파일 자리에 디렉터리가 있으면 쓰지 못한다.
    std::fs::create_dir(&files.app).expect("blocker");
    let mut sink = Sinks::new(&files);

    sink.write(&entry("lost 1"));
    sink.write(&entry("lost 2"));
    std::fs::remove_dir(&files.app).expect("unblock");
    sink.write(&entry("kept"));
    sink.write(&entry("next"));

    let lines = read_lines(&files.app);
    assert_eq!(messages(&lines), ["kept", "entries not written", "next"]);
    assert_eq!(lines[1]["fields"]["count"], "2");
}

#[test]
fn a_lifecycle_step_reaches_its_own_file_when_the_main_file_cannot_be_written() {
    let dir = tempfile::tempdir().expect("temp dir");
    let files = files_in(dir.path());
    std::fs::create_dir(&files.app).expect("blocker");
    let mut sink = Sinks::new(&files);
    let step = Entry {
        lifecycle: true,
        ..entry("update failed")
    };

    sink.write(&step);

    assert_eq!(messages(&read_lines(&files.lifecycle)), ["update failed"]);
    // 한 곳에라도 닿지 못한 기록은 센다.
    assert_eq!(sink.app.unwritten, 1);
}

#[test]
fn a_file_that_cannot_be_written_leaves_its_gap_only_in_that_file() {
    let dir = tempfile::tempdir().expect("temp dir");
    let files = files_in(dir.path());
    std::fs::create_dir(&files.lifecycle).expect("blocker");
    let mut sink = Sinks::new(&files);
    let step = |message: &str| Entry {
        lifecycle: true,
        ..entry(message)
    };

    sink.write(&step("lost step"));
    sink.write(&entry("one"));
    sink.write(&entry("two"));
    std::fs::remove_dir(&files.lifecycle).expect("unblock");
    sink.write(&step("kept step"));

    // 일반 파일은 한 줄도 잃지 않았다. 알릴 것이 없다.
    assert_eq!(
        messages(&read_lines(&files.app)),
        ["lost step", "one", "two", "kept step"]
    );
    let lifecycle = read_lines(&files.lifecycle);
    assert_eq!(messages(&lifecycle), ["kept step", "entries not written"]);
    assert_eq!(lifecycle[1]["fields"]["count"], "1");
}
