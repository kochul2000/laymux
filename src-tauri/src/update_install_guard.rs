//! Hand the update installer a directory it can actually write (ADR-0201).
//!
//! The installer is started by this process and this process disappears
//! immediately afterwards, so nothing else is left to clean up the terminals it
//! spawned. On Windows the bundled ConPTY runtime lives in the install
//! directory (ADR-0066/0067) and every open terminal keeps `OpenConsole.exe`
//! mapped, which makes the installer fail with a sharing violation on a file
//! this app owns. The install path therefore terminates its own children and
//! waits for those files to become writable before handing over. PTY daemon
//! sessions are the exception: they are handed to the updated GUI (ADR-0308).
//!
//! Images this process maps itself are not waited on. They stay mapped until
//! it exits, which is after the installer has been started.

#[cfg(any(windows, test))]
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::app_log::LIFECYCLE;
use crate::state::AppState;

/// Extensions a running child can hold open in the install directory. Data
/// files are not mapped as images and never produce a sharing violation.
#[cfg(any(windows, test))]
const LOCKABLE_IMAGE_EXTENSIONS: [&str; 2] = ["exe", "dll"];

/// Terminate this app's child processes and wait for the install directory to
/// become writable, then return so the caller can start the installer.
///
/// Best effort by construction: a wait that times out logs and returns rather
/// than cancelling the update, because refusing to install is worse than the
/// installer's own retry prompt.
pub fn release_installer_file_locks(state: &AppState) {
    // Daemon sessions are handed to the updated GUI rather than ended. The
    // daemon runs from a staged copy under its own image name, so it holds
    // nothing in the install directory and the installer leaves it alone
    // (ADR-0308).
    let started = Instant::now();
    tracing::info!(target: LIFECYCLE, "installer teardown started");
    state.begin_update_handoff();
    let titles = crate::update_title_handoff::begin(state);
    state.terminate_child_processes();
    let children_ms = started.elapsed().as_millis();
    wait_for_install_directory(
        Duration::from_millis(crate::constants::UPDATE_INSTALL_LOCK_RELEASE_TIMEOUT_MS),
        Duration::from_millis(crate::constants::UPDATE_INSTALL_LOCK_RELEASE_POLL_MS),
    );
    // The detached sessions report to this GUI until the installer starts,
    // so the titles are written last (ADR-0319).
    titles.save(state);
    tracing::info!(
        target: LIFECYCLE,
        children_ms,
        total_ms = started.elapsed().as_millis(),
        "installer teardown finished; the installer starts next"
    );
    // The process ends right after this returns; nothing else writes the queue out.
    crate::app_log::flush();
}

/// Only Windows refuses to overwrite a mapped image; elsewhere the installer
/// replaces files regardless of who has them open, so the teardown above is the
/// whole job.
#[cfg(not(windows))]
fn wait_for_install_directory(_timeout: Duration, _poll: Duration) {}

#[cfg(windows)]
fn wait_for_install_directory(timeout: Duration, poll: Duration) {
    let current_exe = match std::env::current_exe() {
        Ok(path) => path,
        Err(error) => {
            tracing::warn!(%error, "cannot locate the install directory to wait on");
            return;
        }
    };
    let Some(install_dir) = current_exe.parent() else {
        tracing::warn!("the running executable has no parent directory");
        return;
    };
    let mut mapped_here = images_mapped_here();
    // Left out even when the module list could not be read.
    mapped_here.push(current_exe.clone());
    let candidates = lockable_images_in(install_dir, &mapped_here);
    if candidates.is_empty() {
        return;
    }

    let released = wait_until(
        || candidates.iter().all(|path| is_writable(path)),
        timeout,
        poll,
    );
    if !released {
        let held: Vec<String> = candidates
            .iter()
            .filter(|path| !is_writable(path))
            .filter_map(|path| path.file_name().map(|name| name.to_string_lossy().into()))
            .collect();
        tracing::warn!(
            held = ?held,
            timeout_ms = timeout.as_millis(),
            "install targets are still locked; the installer may prompt to retry"
        );
    }
}

/// Files in `dir` a surviving child could still be holding.
///
/// Images this process maps are excluded: the running executable, and the
/// bundled `conpty.dll` once this process has created a PTY itself. The probe
/// cannot tell its own mapping from a child's, and the mapping lasts until the
/// process exits, so waiting on them would only burn the entire timeout —
/// and replacing them after the app is gone is the one case that already works.
#[cfg(any(windows, test))]
fn lockable_images_in(dir: &Path, mapped_here: &[PathBuf]) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mapped_here: Vec<PathBuf> = mapped_here.iter().map(|path| resolved(path)).collect();
    entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.extension().is_some_and(|extension| {
                LOCKABLE_IMAGE_EXTENSIONS
                    .iter()
                    .any(|known| extension.eq_ignore_ascii_case(known))
            })
        })
        .filter(|path| !mapped_here.contains(&resolved(path)))
        .collect()
}

/// The images mapped into this process, as the loader names them.
///
/// Empty when the list cannot be read; the caller then waits as if nothing
/// were mapped, which costs time but never skips a file a child holds.
#[cfg(windows)]
fn images_mapped_here() -> Vec<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_BAD_LENGTH, HANDLE, INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Module32FirstW, Module32NextW, MODULEENTRY32W, TH32CS_SNAPMODULE,
    };

    /// Closes the snapshot on every way out.
    struct Snapshot(HANDLE);
    impl Drop for Snapshot {
        fn drop(&mut self) {
            // SAFETY: the handle came from `CreateToolhelp32Snapshot` and is closed once.
            unsafe {
                CloseHandle(self.0);
            }
        }
    }

    let mut snapshot = None;
    for _ in 0..crate::constants::UPDATE_INSTALL_MODULE_SNAPSHOT_ATTEMPTS {
        // SAFETY: no pointers are passed; process id 0 names the calling process.
        let handle = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPMODULE, 0) };
        if handle != INVALID_HANDLE_VALUE {
            snapshot = Some(Snapshot(handle));
            break;
        }
        // The loader was changing the list while it was being copied.
        // SAFETY: reads the calling thread's last error value.
        if unsafe { GetLastError() } != ERROR_BAD_LENGTH {
            break;
        }
    }
    let Some(snapshot) = snapshot else {
        tracing::warn!("cannot list the images this process maps");
        return Vec::new();
    };

    let mut images = Vec::new();
    // SAFETY: `MODULEENTRY32W` is plain data for which all-zero is a valid value.
    let mut entry: MODULEENTRY32W = unsafe { std::mem::zeroed() };
    entry.dwSize = std::mem::size_of::<MODULEENTRY32W>() as u32;
    // SAFETY: the snapshot is open and `entry` is writable with `dwSize` set.
    let mut more = unsafe { Module32FirstW(snapshot.0, &mut entry) } != 0;
    while more {
        let length = entry
            .szExePath
            .iter()
            .position(|unit| *unit == 0)
            .unwrap_or(entry.szExePath.len());
        images.push(PathBuf::from(std::ffi::OsString::from_wide(
            &entry.szExePath[..length],
        )));
        // SAFETY: as above.
        more = unsafe { Module32NextW(snapshot.0, &mut entry) } != 0;
    }
    images
}

/// The name the file system gives `path`, so that letter case and short names
/// do not make one file look like two. A path that cannot be resolved stands
/// for itself.
#[cfg(any(windows, test))]
fn resolved(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

/// Whether the installer could open `path` for writing right now.
///
/// The probe is the installer's own failure condition rather than a process
/// scan: enumerating by image name would both miss holders this app does not
/// know about and mistake another application's console host for one of ours.
/// A missing file cannot be locked, and an error that is not a sharing
/// violation (a permission problem, say) will not be resolved by waiting.
#[cfg(any(windows, test))]
fn is_writable(path: &Path) -> bool {
    match std::fs::OpenOptions::new().write(true).open(path) {
        Ok(_) => true,
        Err(error) => !is_sharing_violation(&error),
    }
}

/// Windows reports a file another process holds as `ERROR_SHARING_VIOLATION`
/// (32). That is the only failure a wait can resolve.
#[cfg(any(windows, test))]
fn is_sharing_violation(error: &std::io::Error) -> bool {
    error.raw_os_error() == Some(32)
}

/// Poll `ready` until it holds or `timeout` elapses. Returns whether it held.
///
/// `ready` is always evaluated once before any sleep so a zero timeout still
/// answers the question instead of reporting a failure that never happened.
fn wait_until(mut ready: impl FnMut() -> bool, timeout: Duration, poll: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        if ready() {
            return true;
        }
        let now = Instant::now();
        if now >= deadline {
            return false;
        }
        std::thread::sleep(poll.min(deadline - now));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn ready_condition_is_not_slept_on() {
        let calls = Cell::new(0);
        let held = wait_until(
            || {
                calls.set(calls.get() + 1);
                true
            },
            Duration::from_secs(30),
            Duration::from_secs(30),
        );
        assert!(held);
        assert_eq!(calls.get(), 1);
    }

    #[test]
    fn polling_continues_until_the_condition_holds() {
        let calls = Cell::new(0);
        let held = wait_until(
            || {
                calls.set(calls.get() + 1);
                calls.get() >= 3
            },
            Duration::from_secs(5),
            Duration::from_millis(1),
        );
        assert!(held);
        assert_eq!(calls.get(), 3);
    }

    #[test]
    fn a_condition_that_never_holds_gives_up_at_the_deadline() {
        let held = wait_until(
            || false,
            Duration::from_millis(10),
            Duration::from_millis(1),
        );
        assert!(!held);
    }

    /// A zero timeout must still answer, or an already-free directory would be
    /// reported as locked.
    #[test]
    fn a_zero_timeout_still_evaluates_the_condition_once() {
        let calls = Cell::new(0);
        let held = wait_until(
            || {
                calls.set(calls.get() + 1);
                true
            },
            Duration::ZERO,
            Duration::from_millis(1),
        );
        assert!(held);
        assert_eq!(calls.get(), 1);
    }

    /// An install directory as the bundle lays it out.
    fn install_dir() -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect("temp dir");
        for name in [
            "Laymux.exe",
            "OpenConsole.exe",
            "conpty.dll",
            "settings.json",
            "THIRD_PARTY_NOTICES.md",
        ] {
            std::fs::write(dir.path().join(name), b"x").expect("fixture file");
        }
        dir
    }

    fn waited_names(dir: &Path, mapped_here: &[PathBuf]) -> Vec<String> {
        let mut names: Vec<String> = lockable_images_in(dir, mapped_here)
            .iter()
            .filter_map(|path| path.file_name().map(|name| name.to_string_lossy().into()))
            .collect();
        names.sort();
        names
    }

    #[test]
    fn only_images_other_than_the_running_executable_are_waited_on() {
        let dir = install_dir();

        let names = waited_names(dir.path(), &[dir.path().join("Laymux.exe")]);

        assert_eq!(names, vec!["OpenConsole.exe", "conpty.dll"]);
    }

    /// The GUI loads the bundled `conpty.dll` the first time it creates a PTY
    /// itself and keeps it until it exits, so the probe on it can never succeed.
    #[test]
    fn a_library_this_process_maps_is_not_waited_on() {
        let dir = install_dir();
        let mapped_here = [dir.path().join("Laymux.exe"), dir.path().join("conpty.dll")];

        assert_eq!(
            waited_names(dir.path(), &mapped_here),
            vec!["OpenConsole.exe"]
        );
    }

    /// The loader reports a module by the spelling it was loaded with.
    #[cfg(windows)]
    #[test]
    fn a_mapped_image_is_recognised_whatever_its_spelling() {
        let dir = install_dir();
        let mapped_here = [dir.path().join("LAYMUX.EXE"), dir.path().join("CONPTY.DLL")];

        assert_eq!(
            waited_names(dir.path(), &mapped_here),
            vec!["OpenConsole.exe"]
        );
    }

    /// A library of the same name loaded from another directory is a different
    /// file; the one in the install directory can still be held by a child.
    #[test]
    fn a_library_of_the_same_name_mapped_from_elsewhere_is_still_waited_on() {
        let dir = install_dir();
        let elsewhere = tempfile::tempdir().expect("temp dir");
        let other = elsewhere.path().join("conpty.dll");
        std::fs::write(&other, b"x").expect("fixture file");

        let names = waited_names(dir.path(), &[dir.path().join("Laymux.exe"), other]);

        assert_eq!(names, vec!["OpenConsole.exe", "conpty.dll"]);
    }

    #[test]
    fn a_directory_that_cannot_be_read_yields_no_candidates() {
        let dir = tempfile::tempdir().expect("temp dir");
        let missing = dir.path().join("does-not-exist");
        assert!(lockable_images_in(&missing, &[missing.join("Laymux.exe")]).is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn this_process_reports_the_images_it_maps() {
        let mapped = images_mapped_here();
        let exe = std::env::current_exe().expect("current exe");

        assert!(mapped.iter().any(|path| resolved(path) == resolved(&exe)));
        assert!(mapped.iter().any(|path| path
            .file_name()
            .is_some_and(|name| name.eq_ignore_ascii_case("ntdll.dll"))));
    }

    /// The reason mapped images are left out: the probe cannot tell this
    /// process's own mapping from a child's, and it lasts until the process ends.
    #[cfg(windows)]
    #[test]
    fn an_image_this_process_maps_is_not_writable_and_is_left_out() {
        let exe = std::env::current_exe().expect("current exe");
        assert!(!is_writable(&exe));

        let dir = exe.parent().expect("exe directory");
        let waited = lockable_images_in(dir, &images_mapped_here());

        assert!(!waited.iter().any(|path| resolved(path) == resolved(&exe)));
    }

    #[test]
    fn an_unlocked_file_is_writable() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("OpenConsole.exe");
        std::fs::write(&path, b"x").expect("fixture file");
        assert!(is_writable(&path));
    }

    /// Nothing holds a file that is not there, so waiting for it would be a
    /// guaranteed timeout.
    #[test]
    fn a_missing_file_is_not_a_lock() {
        let dir = tempfile::tempdir().expect("temp dir");
        assert!(is_writable(&dir.path().join("absent.exe")));
    }

    /// Only the sharing violation is worth waiting out; anything else is a
    /// standing condition the installer will hit too.
    #[test]
    fn only_sharing_violations_are_worth_waiting_for() {
        assert!(is_sharing_violation(&std::io::Error::from_raw_os_error(32)));
        assert!(!is_sharing_violation(&std::io::Error::from_raw_os_error(5)));
        assert!(!is_sharing_violation(&std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "denied",
        )));
    }
}
