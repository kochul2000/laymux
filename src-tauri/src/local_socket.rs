//! Unix domain sockets that only the current user can connect to (ADR-0305).
//!
//! Used by the PTY daemon transport and the `lx` IPC server. Linux makes the
//! socket file 0600. Windows (AF_UNIX, Windows 10 1803+) gives it a protected
//! DACL for the current user and SYSTEM; connecting needs write access to the
//! file, so other local accounts are refused by the operating system.

use std::io;
use std::path::Path;

#[cfg(windows)]
mod windows;

#[cfg(unix)]
pub use std::os::unix::net::{UnixListener as Listener, UnixStream as Stream};
#[cfg(windows)]
pub use windows::{Listener, Stream};

/// Create `dir` (and parents) and make it private to the current user: 0700
/// on Linux, an inheritable current-user-and-SYSTEM DACL on Windows. Sockets,
/// tokens and locks are created inside it, so they are private from their
/// first moment and no other account can delete or replace them.
pub fn ensure_private_dir(dir: &Path) -> io::Result<()> {
    std::fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
    }
    #[cfg(windows)]
    {
        crate::win_acl::restrict_dir_to_current_user(dir)
    }
}

/// Bind `path`, replacing a stale socket file, and restrict it to the current
/// user. The caller must own the path (an instance lock or a per-process
/// name), since an existing file is removed. The socket's own permission is
/// a second layer under the private directory it should live in.
pub fn bind_user_only(path: &Path) -> io::Result<Listener> {
    match std::fs::remove_file(path) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    let listener = Listener::bind(path)?;
    restrict_to_user(path)?;
    Ok(listener)
}

fn restrict_to_user(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
    }
    #[cfg(windows)]
    {
        crate::win_acl::restrict_to_current_user(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};

    #[test]
    fn a_user_only_socket_carries_bytes_both_ways() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("probe.sock");
        // A stale file at the path is replaced.
        std::fs::write(&path, b"stale").unwrap();
        let listener = bind_user_only(&path).unwrap();
        let server = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut line = String::new();
            BufReader::new(&stream).read_line(&mut line).unwrap();
            (&stream).write_all(line.to_uppercase().as_bytes()).unwrap();
        });
        let mut client = Stream::connect(&path).unwrap();
        client.write_all(b"ping\n").unwrap();
        let mut reply = String::new();
        BufReader::new(&client).read_line(&mut reply).unwrap();
        assert_eq!(reply, "PING\n");
        server.join().unwrap();

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        #[cfg(windows)]
        {
            let dacl = crate::win_acl::dacl_sddl(&path).unwrap();
            let sid = crate::win_acl::current_user_sid().unwrap();
            assert!(dacl.starts_with("D:P"), "{dacl}");
            assert!(dacl.contains(&sid), "{dacl}");
            assert_eq!(dacl.matches("(A;").count(), 2, "{dacl}");
        }
    }

    /// Every reader must learn that its peer closed. On Windows a `recv`
    /// already waiting when the peer closes misses it about once in 2,000
    /// connections, and the daemon ran out of connection slots that way.
    #[test]
    fn readers_end_when_many_short_lived_peers_close() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;
        use std::time::{Duration, Instant};
        const CLIENTS: usize = 4;
        const CONNECTIONS_PER_CLIENT: usize = 2_500;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("churn.sock");
        let listener = bind_user_only(&path).unwrap();
        let open = Arc::new(AtomicUsize::new(0));
        let served = Arc::clone(&open);
        std::thread::spawn(move || loop {
            let Ok((stream, _)) = listener.accept() else {
                return;
            };
            served.fetch_add(1, Ordering::AcqRel);
            let served = Arc::clone(&served);
            std::thread::spawn(move || {
                // The daemon keeps separate handles for writing.
                let mut writer = stream.try_clone().unwrap();
                let mut reader = BufReader::new(stream);
                let mut line = String::new();
                while matches!(reader.read_line(&mut line), Ok(length) if length > 0) {
                    let _ = writer.write_all(line.as_bytes());
                    line.clear();
                }
                served.fetch_sub(1, Ordering::AcqRel);
            });
        });
        let clients: Vec<_> = (0..CLIENTS)
            .map(|_| {
                let path = path.clone();
                std::thread::spawn(move || {
                    let mut done = 0;
                    while done < CONNECTIONS_PER_CLIENT {
                        // The accept backlog is short; a refused connect is retried.
                        let Ok(stream) = Stream::connect(&path) else {
                            std::thread::yield_now();
                            continue;
                        };
                        let mut writer = stream.try_clone().unwrap();
                        let mut reader = BufReader::new(stream);
                        writer.write_all(b"ping\n").unwrap();
                        let mut reply = String::new();
                        reader.read_line(&mut reply).unwrap();
                        assert_eq!(reply, "ping\n");
                        done += 1;
                    }
                })
            })
            .collect();
        for client in clients {
            client.join().unwrap();
        }
        let deadline = Instant::now() + Duration::from_secs(5);
        while open.load(Ordering::Acquire) > 0 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(
            open.load(Ordering::Acquire),
            0,
            "readers never saw the close"
        );
    }

    /// The peer neither reads, writes nor closes, so only the shutdown can
    /// end these calls.
    #[test]
    fn a_shutdown_ends_calls_that_other_threads_are_blocked_in() {
        use std::io::Read;
        use std::net::Shutdown;
        use std::sync::mpsc;
        use std::time::Duration;
        type Call = fn(&mut Stream) -> io::Result<usize>;
        let read: Call = |stream| stream.read(&mut [0u8; 1]);
        let write_until_it_fails: Call = |stream| loop {
            stream.write_all(&[0u8; 64 * 1024])?;
        };

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("shutdown.sock");
        let listener = bind_user_only(&path).unwrap();
        for call in [read, write_until_it_fails] {
            let _silent_peer = Stream::connect(&path).unwrap();
            let (mut stream, _) = listener.accept().unwrap();
            let control = stream.try_clone().unwrap();
            let (ended, wait) = mpsc::channel();
            std::thread::spawn(move || {
                let first = call(&mut stream);
                // One that starts after the shutdown does not wait either.
                ended.send((first, stream.read(&mut [0u8; 1]))).unwrap();
            });
            std::thread::sleep(Duration::from_millis(300));
            control.shutdown(Shutdown::Both).unwrap();
            let (first, later) = wait
                .recv_timeout(Duration::from_secs(5))
                .expect("a shutdown must end the blocked call");
            // Windows fails the calls; Linux ends the reads as end of stream.
            assert!(!matches!(first, Ok(bytes) if bytes > 0), "{first:?}");
            assert!(!matches!(later, Ok(bytes) if bytes > 0), "{later:?}");
        }
    }

    /// The shutdown lands anywhere around the start of the read, also between
    /// its last check and its wait, when there is nothing to cancel yet.
    #[test]
    fn a_shutdown_racing_the_start_of_a_read_still_ends_it() {
        use std::io::Read;
        use std::net::Shutdown;
        use std::sync::{mpsc, Arc, Barrier};
        use std::time::{Duration, Instant};

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("race.sock");
        let listener = bind_user_only(&path).unwrap();
        let began = Instant::now();
        for round in 0..6_000u64 {
            // A busy machine gets through fewer rounds; 1,000 do.
            if began.elapsed() > Duration::from_secs(5) {
                break;
            }
            let _silent_peer = Stream::connect(&path).unwrap();
            let (mut stream, _) = listener.accept().unwrap();
            let control = stream.try_clone().unwrap();
            let start = Arc::new(Barrier::new(2));
            let reader_start = Arc::clone(&start);
            let (ended, wait) = mpsc::channel();
            std::thread::spawn(move || {
                reader_start.wait();
                let _ = ended.send(stream.read(&mut [0u8; 1]));
            });
            start.wait();
            let released = Instant::now();
            while released.elapsed() < Duration::from_nanos(round % 25 * 500) {
                std::hint::spin_loop();
            }
            control.shutdown(Shutdown::Both).unwrap();
            let read = wait
                .recv_timeout(Duration::from_secs(5))
                .unwrap_or_else(|_| panic!("round {round}: the read outlived the shutdown"));
            assert!(!matches!(read, Ok(bytes) if bytes > 0), "{read:?}");
        }
    }

    #[test]
    fn a_read_timeout_ends_the_wait_and_loses_no_bytes() {
        use std::io::{ErrorKind, Read};
        use std::time::{Duration, Instant};

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("timeout.sock");
        let listener = bind_user_only(&path).unwrap();
        let mut client = Stream::connect(&path).unwrap();
        let (mut server, _) = listener.accept().unwrap();
        server
            .set_read_timeout(Some(Duration::from_millis(50)))
            .unwrap();
        let mut buffer = [0u8; 8];
        let started = Instant::now();
        let error = server.read(&mut buffer).unwrap_err();
        assert!(
            matches!(error.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock),
            "{error}"
        );
        assert!(started.elapsed() >= Duration::from_millis(40));
        assert!(started.elapsed() < Duration::from_secs(5));

        client.write_all(b"late").unwrap();
        assert_eq!(server.read(&mut buffer).unwrap(), 4);
        assert_eq!(&buffer[..4], b"late");
        // Without a timeout the read waits for as long as it takes.
        server.set_read_timeout(None).unwrap();
        let writer = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(150));
            client.write_all(b"more").unwrap();
        });
        assert_eq!(server.read(&mut buffer).unwrap(), 4);
        assert_eq!(&buffer[..4], b"more");
        writer.join().unwrap();
        assert_eq!(server.read(&mut buffer).unwrap(), 0);
    }

    /// The boundary ADR-0305 relies on, checked without a second account: a
    /// socket whose DACL does not grant the caller write access refuses the
    /// caller's connect.
    #[cfg(windows)]
    #[test]
    fn the_operating_system_refuses_a_connect_the_dacl_does_not_grant() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("system-only.sock");
        let _listener = bind_user_only(&path).unwrap();
        crate::win_acl::apply_protected_dacl(&path, "D:P(A;;FA;;;SY)").unwrap();
        let error = Stream::connect(&path).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied, "{error}");
    }

    #[test]
    fn a_private_dir_hands_its_privacy_to_files_created_inside() {
        let dir = tempfile::tempdir().unwrap();
        let private = dir.path().join("a").join("private");
        ensure_private_dir(&private).unwrap();
        let file = private.join("token.json");
        std::fs::write(&file, b"{}").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&private).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o700);
        }
        #[cfg(windows)]
        {
            let sid = crate::win_acl::current_user_sid().unwrap();
            let dir_dacl = crate::win_acl::dacl_sddl(&private).unwrap();
            assert!(dir_dacl.starts_with("D:P"), "{dir_dacl}");
            // The new file inherits exactly the two grants and nothing else.
            let file_dacl = crate::win_acl::dacl_sddl(&file).unwrap();
            assert_eq!(file_dacl.matches("(A;").count(), 2, "{file_dacl}");
            assert!(file_dacl.contains(&sid), "{file_dacl}");
            assert!(file_dacl.contains(";SY)"), "{file_dacl}");
        }
    }
}
