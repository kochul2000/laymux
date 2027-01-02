//! `laymux --pty-daemon`: the daemon process entry point.

use std::fs::{OpenOptions, TryLockError};
use std::io::{self, Write};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use super::discovery::{
    generate_token, remove_discovery_if_owned, write_discovery, DaemonPaths, Discovery,
};
use super::server::DaemonServer;
use super::transport::Listener;
use super::wire::PROTOCOL_VERSION;
use crate::constants::{
    PTY_DAEMON_IDLE_EXIT_MS, PTY_DAEMON_LAUNCH_POLL_MS, PTY_DAEMON_LOG_MAX_BYTES,
    PTY_DAEMON_PREVIOUS_LOG_FILE,
};

/// Short retries before concluding another daemon owns the directory.
const LOCK_RETRIES: u32 = 10;

/// Run the daemon until it goes idle. Returns the process exit code.
pub fn run_daemon_main() -> i32 {
    match run() {
        Ok(()) => 0,
        Err(error) => {
            tracing::error!(%error, "PTY daemon failed");
            1
        }
    }
}

fn run() -> Result<(), String> {
    // `laymux --pty-daemon <dir>`: the launcher always names the directory.
    let paths = match std::env::args_os().nth(2) {
        Some(dir) => DaemonPaths::in_dir(dir),
        None => DaemonPaths::for_current_build()?,
    };
    paths
        .ensure_dir()
        .map_err(|error| format!("cannot create PTY daemon directory: {error}"))?;
    init_logging(&paths);

    // One daemon per directory. The kernel releases this lock when the
    // process dies, so a crashed daemon never blocks its successor and a
    // stale PID in discovery never matters.
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(paths.lock_file())
        .map_err(|error| format!("cannot open PTY daemon lock: {error}"))?;
    // A GUI probing liveness holds the lock for an instant; only a lock that
    // stays held means another daemon.
    let mut attempt = lock.try_lock();
    for _ in 0..LOCK_RETRIES {
        if !matches!(attempt, Err(TryLockError::WouldBlock)) {
            break;
        }
        std::thread::sleep(Duration::from_millis(PTY_DAEMON_LAUNCH_POLL_MS));
        attempt = lock.try_lock();
    }
    match attempt {
        Ok(()) => {}
        Err(TryLockError::WouldBlock) => {
            tracing::info!("another PTY daemon owns this directory; exiting");
            return Ok(());
        }
        Err(TryLockError::Error(error)) => {
            return Err(format!("cannot lock PTY daemon directory: {error}"))
        }
    }

    let token = generate_token()?;
    let (listener, endpoint) = Listener::bind(paths.dir())
        .map_err(|error| format!("cannot bind PTY daemon endpoint: {error}"))?;
    let server = DaemonServer::new(token.clone());
    let pid = std::process::id();
    write_discovery(
        &paths,
        &Discovery {
            pid,
            endpoint: endpoint.clone(),
            token,
            protocol_version: PROTOCOL_VERSION,
        },
    )
    .map_err(|error| format!("cannot publish PTY daemon discovery: {error}"))?;
    tracing::info!(pid, %endpoint, "PTY daemon ready");

    let served = server.run(
        listener,
        endpoint,
        Some(Duration::from_millis(PTY_DAEMON_IDLE_EXIT_MS)),
    );
    remove_discovery_if_owned(&paths, pid);
    drop(lock);
    served.map_err(|error| format!("PTY daemon accept loop failed: {error}"))
}

/// `daemon.log` and the one previous file kept beside it (ADR-0417).
///
/// The file is opened for every line instead of being held: a second process
/// started for this directory logs here too until it finds the lock taken,
/// and neither may keep writing to a file the other has moved away.
struct DaemonLog(PathBuf);

impl Write for DaemonLog {
    /// One call carries one whole log line.
    fn write(&mut self, line: &[u8]) -> io::Result<usize> {
        crate::diagnostic_log::append_text(
            &self.0,
            PTY_DAEMON_PREVIOUS_LOG_FILE,
            line,
            PTY_DAEMON_LOG_MAX_BYTES,
        )
        .map_err(io::Error::other)?;
        Ok(line.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn init_logging(paths: &DaemonPaths) {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::from_default_env()
                .add_directive(tracing::Level::INFO.into()),
        )
        .with_ansi(false)
        .with_target(false)
        // The daemon has no console: reporting a failed write there could panic.
        .log_internal_errors(false)
        .with_writer(Mutex::new(DaemonLog(paths.log_file())))
        .try_init();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_running_daemon_keeps_its_log_within_two_bounded_files() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("daemon.log");
        let previous = dir.path().join(PTY_DAEMON_PREVIOUS_LOG_FILE);
        let mut log = DaemonLog(path.clone());
        let line = [vec![b'x'; 1024 * 1024 - 1], vec![b'\n']].concat();

        for _ in 0..11 {
            log.write_all(&line).expect("log line");
        }

        let size = |path: &PathBuf| std::fs::metadata(path).expect("log file").len();
        assert_eq!(size(&previous), PTY_DAEMON_LOG_MAX_BYTES);
        assert_eq!(size(&path), 3 * 1024 * 1024);
    }

    #[test]
    fn two_processes_on_one_directory_both_reach_the_current_file() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("daemon.log");
        let (mut owner, mut second) = (DaemonLog(path.clone()), DaemonLog(path.clone()));
        let filler = vec![b'x'; PTY_DAEMON_LOG_MAX_BYTES as usize];

        owner.write_all(&filler).expect("fill");
        second.write_all(b"second\n").expect("second");
        owner.write_all(b"owner\n").expect("owner");

        assert_eq!(
            std::fs::read_to_string(&path).expect("log"),
            "second\nowner\n"
        );
    }
}
