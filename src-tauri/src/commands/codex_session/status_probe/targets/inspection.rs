//! PTY별로 확인 결과를 보존한다. Codex TUI가 없는 pane만 결과에서 빠진다.
use super::super::process_context;
use super::codex_failure;
use crate::commands::wsl_agent_session::{
    resolve_wsl_agent_processes, WslAgentProcessLookup, WslAgentProvider,
};
use crate::session_checkpoint::codex_status::{CodexStatusProcess, DiscoveryFailure};
use crate::state::AppState;
use crate::wsl_probe::snapshot::GuestObservation;
use std::collections::HashMap;
#[cfg(windows)]
use std::time::Duration;

pub(super) type ObservedProcesses = HashMap<String, Result<CodexStatusProcess, DiscoveryFailure>>;

fn unclassified_failure(reason: String) -> DiscoveryFailure {
    DiscoveryFailure {
        reason,
        confirmed_codex: false,
    }
}

pub(super) fn inspect_processes(
    state: &AppState,
    observation: GuestObservation,
) -> Result<ObservedProcesses, String> {
    let domains = crate::commands::session_attribution::provider_terminal_domains(state)?;
    let mut result = HashMap::new();
    if !domains.native_roots.is_empty() {
        match crate::process_tree::try_snapshot_processes() {
            Ok(snapshot) => {
                for (id, root) in domains.native_roots {
                    if let Some((pid, "Codex")) =
                        crate::process_tree::match_interactive_app_process(&snapshot, root)
                    {
                        result.insert(id, native_process(pid).map_err(codex_failure));
                    }
                }
            }
            Err(error) => {
                for (id, _) in domains.native_roots {
                    result.insert(id, Err(unclassified_failure(error.clone())));
                }
            }
        }
    }
    let wsl = resolve_wsl_agent_processes(state, WslAgentProvider::Codex, observation)?;
    add_wsl_processes(&mut result, wsl, process_start);
    Ok(result)
}

fn native_process(pid: u32) -> Result<CodexStatusProcess, String> {
    let context = process_context::read(pid)?;
    Ok(CodexStatusProcess {
        pid,
        started_at: process_start(pid, None)?,
        distro: None,
        codex_home: context.codex_home,
        sqlite_home: context.sqlite_home,
    })
}

pub(super) fn add_wsl_processes(
    result: &mut ObservedProcesses,
    mut lookup: WslAgentProcessLookup,
    started_at: impl Fn(u32, Option<&str>) -> Result<u64, String>,
) {
    for id in lookup.failed_terminal_ids {
        lookup.attributions.remove(&id);
        result.insert(
            id,
            Err(unclassified_failure(
                "Could not verify WSL Codex processes".into(),
            )),
        );
    }
    for (id, process) in lookup.attributions {
        let observed = process
            .ok_or_else(|| unclassified_failure("Ambiguous WSL Codex process".into()))
            .and_then(|process| {
                let codex_home = process
                    .codex_home_dir()
                    .ok_or_else(|| codex_failure("Could not resolve WSL Codex home".into()))?;
                Ok(CodexStatusProcess {
                    pid: process.pid,
                    started_at: started_at(process.pid, Some(&process.distro))
                        .map_err(codex_failure)?,
                    distro: Some(process.distro),
                    sqlite_home: codex_home.clone(),
                    codex_home,
                })
            });
        result.insert(id, observed);
    }
}

fn process_start(pid: u32, distro: Option<&str>) -> Result<u64, String> {
    #[cfg(windows)]
    if distro.is_none() {
        use windows_sys::Win32::Foundation::{CloseHandle, FILETIME};
        use windows_sys::Win32::System::Threading::{
            GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        // A kernel creation timestamp distinguishes PID reuse during the probe.
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process.is_null() {
                return Err("Could not verify Codex process creation time".into());
            }
            let mut creation: FILETIME = std::mem::zeroed();
            let mut exit: FILETIME = std::mem::zeroed();
            let mut kernel: FILETIME = std::mem::zeroed();
            let mut user: FILETIME = std::mem::zeroed();
            let ok = GetProcessTimes(process, &mut creation, &mut exit, &mut kernel, &mut user);
            CloseHandle(process);
            if ok == 0 {
                return Err("Could not verify Codex process creation time".into());
            }
            return Ok(
                (u64::from(creation.dwHighDateTime) << 32) | u64::from(creation.dwLowDateTime)
            );
        }
    }
    #[cfg(windows)]
    let stat = {
        let mut command = crate::process::headless_wsl_command();
        command.args([
            "-d",
            distro.ok_or("Missing WSL distro")?,
            "--exec",
            "cat",
            &format!("/proc/{pid}/stat"),
        ]);
        let output = crate::process::output_with_timeout(&mut command, Duration::from_secs(3))
            .map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err("Could not verify WSL Codex process creation time".into());
        }
        String::from_utf8(output.stdout).map_err(|e| e.to_string())?
    };
    #[cfg(not(windows))]
    let stat = {
        let _ = distro;
        std::fs::read_to_string(format!("/proc/{pid}/stat")).map_err(|e| e.to_string())?
    };
    stat.rsplit_once(')')
        .and_then(|(_, fields)| fields.split_whitespace().nth(19))
        .and_then(|value| value.parse().ok())
        .ok_or_else(|| "Invalid Codex process creation time".into())
}
