//! Inspect the selected native TUI, never Laymux's inherited environment.
//! sysinfo owns the OS-specific process-memory/procfs reads. Environment values
//! are neither logged nor retained; only Codex's two storage paths leave here.
use crate::constants::{ENV_CODEX_HOME, ENV_CODEX_SQLITE_HOME};
use std::collections::HashMap;
use std::path::PathBuf;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

pub(super) struct NativeContext {
    pub codex_home: PathBuf,
    pub sqlite_home: PathBuf,
}

pub(super) fn read(pid: u32) -> Result<NativeContext, String> {
    let pid = Pid::from_u32(pid);
    let mut system = System::new();
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[pid]),
        true,
        ProcessRefreshKind::nothing().with_environ(UpdateKind::Always),
    );
    let process = system.process(pid).ok_or("Codex process disappeared")?;
    let mut environment = HashMap::new();
    for entry in process.environ() {
        let entry = entry
            .to_str()
            .ok_or("Could not decode Codex process environment")?;
        if let Some((key, value)) = entry.split_once('=') {
            environment.insert(key, value);
        }
    }
    if environment.is_empty() {
        return Err("Could not inspect Codex process environment".into());
    }
    let value = |name: &str| {
        environment
            .iter()
            .find(|(key, _)| {
                if cfg!(windows) {
                    key.eq_ignore_ascii_case(name)
                } else {
                    **key == name
                }
            })
            .map(|(_, value)| *value)
            .filter(|value| !value.trim().is_empty())
    };
    let codex_home = match value(ENV_CODEX_HOME) {
        Some(path) => PathBuf::from(path),
        None => PathBuf::from(
            value(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
                .ok_or("Could not resolve the Codex process home")?,
        )
        .join(".codex"),
    };
    let sqlite_home = value(ENV_CODEX_SQLITE_HOME)
        .map(PathBuf::from)
        .unwrap_or_else(|| codex_home.clone());
    if !codex_home.is_absolute() || !sqlite_home.is_absolute() {
        return Err("Codex session lookup requires absolute storage paths".into());
    }
    Ok(NativeContext {
        codex_home,
        sqlite_home,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::process::Stdio;

    #[test]
    fn uses_child_environment_even_when_laymux_has_a_different_home() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().join("codex-home");
        let sqlite = temp.path().join("sqlite-home");
        #[cfg(windows)]
        let mut command = crate::process::headless_command("cmd.exe");
        #[cfg(windows)]
        command.args(["/c", "echo LAYMUX_CONTEXT_READY& pause"]);
        #[cfg(not(windows))]
        let mut command = crate::process::headless_command("sh");
        #[cfg(not(windows))]
        command.args(["-c", "printf 'LAYMUX_CONTEXT_READY\\n'; read value"]);
        let mut child = command
            .env("CODEX_HOME", &home)
            .env("CODEX_SQLITE_HOME", &sqlite)
            .current_dir(temp.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        // CreateProcess can return before the child's process parameters are
        // readable. Wait for the fixture itself, not an arbitrary sleep.
        let mut stdout = BufReader::new(child.stdout.take().unwrap());
        let mut ready = String::new();
        stdout.read_line(&mut ready).unwrap();
        assert_eq!(ready.trim(), "LAYMUX_CONTEXT_READY");
        let result = read(child.id());
        let _ = child.kill();
        let _ = child.wait();
        let context = result.unwrap();
        assert_eq!(context.codex_home, home);
        assert_eq!(context.sqlite_home, sqlite);
    }

    #[test]
    fn missing_process_does_not_fall_back_to_laymux_environment() {
        assert!(read(u32::MAX).is_err());
    }
}
