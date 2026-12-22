use super::*;
use std::cell::Cell;
use std::time::Duration;

fn db(root: &Path, auto: bool) -> Connection {
    let db = Connection::open(root.join("logs_2.sqlite")).unwrap();
    let mode = if auto { "AUTOINCREMENT" } else { "" };
    db.execute_batch(&format!("CREATE TABLE logs(id INTEGER PRIMARY KEY {mode}, process_uuid TEXT, thread_id TEXT);
        INSERT INTO logs VALUES(1,'pid:8:previous',NULL),(2,'pid:8:now','kept'),(3,'pid:8:now',NULL);")).unwrap();
    db
}

#[test]
fn display_revalidates_the_bound_and_does_not_keep_a_sqlite_handle() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("logs_2.sqlite");
    let db = db(dir.path(), true);
    let reads = Cell::new(0);
    let read = |uuid: &str, at: Instant| {
        with_creation_time(
            &db,
            Some((&path, Some(SystemTime::UNIX_EPOCH))),
            uuid,
            at,
            || {
                reads.set(reads.get() + 1);
                db.query_row(
                    "SELECT MIN(id) FROM logs WHERE process_uuid=?1",
                    [uuid],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())
            },
        )
        .unwrap()
    };
    let t = Instant::now();
    assert_eq!(read("pid:8:now", t), 2);
    db.execute("INSERT INTO logs(process_uuid) VALUES('pid:8:now')", [])
        .unwrap();
    assert_eq!(read("pid:8:now", t + Duration::from_secs(1)), 2);
    assert_eq!(reads.get(), 1);
    db.execute("DELETE FROM logs WHERE id=2", []).unwrap();
    assert_eq!(read("pid:8:now", t + Duration::from_secs(2)), 3);
    assert_eq!(read("pid:8:previous", t + Duration::from_secs(2)), 1);
    assert_eq!(read("pid:8:now", t + Duration::from_secs(33)), 3);
    assert_eq!(reads.get(), 4);
    drop(db);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn separate_databases_control_and_legacy_schema_never_borrow_display_hints() {
    let roots = [
        tempfile::tempdir().unwrap(),
        tempfile::tempdir().unwrap(),
        tempfile::tempdir().unwrap(),
    ];
    let now = Instant::now();
    let uuid = "pid:8:now";
    for (i, root) in roots.iter().enumerate() {
        let db = db(root.path(), i != 2);
        let path = root.path().join("logs_2.sqlite");
        let ran = Cell::new(false);
        assert_eq!(
            with_creation_time(
                &db,
                Some((&path, Some(SystemTime::UNIX_EPOCH))),
                uuid,
                now,
                || {
                    ran.set(true);
                    Ok(2)
                }
            )
            .unwrap(),
            2
        );
        assert!(ran.get());
        assert!(with_creation_time(&db, None, uuid, now, || Err("fresh".into())).is_err());
        for _ in 0..2 {
            assert!(
                with_creation_time(&db, Some((&path, None)), uuid, now, || Err(
                    "missing creation time".into()
                ))
                .is_err()
            );
        }
        if i == 2 {
            assert!(with_creation_time(
                &db,
                Some((&path, Some(SystemTime::UNIX_EPOCH))),
                uuid,
                now,
                || Err("legacy".into())
            )
            .is_err());
        }
    }
}
