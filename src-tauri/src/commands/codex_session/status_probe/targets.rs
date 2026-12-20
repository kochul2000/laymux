#[cfg(test)]
mod discovery_tests;
mod inspection;

use self::inspection::{inspect_processes, ObservedProcesses};
use super::super::store::CodexSessionStore;
use crate::commands::session_attribution::ProviderSessionLookup;
use crate::lock_ext::MutexExt;
use crate::session_checkpoint::codex_status::{
    CodexStatusProcess, CodexStatusStep, CodexStatusTarget, DiscoveryFailure,
};
use crate::state::AppState;
use crate::wsl_probe::snapshot::GuestObservation;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
#[cfg(windows)]
use std::time::Duration;

/// The live Codex processes the exit `/status` verification acts on. The
/// verification steps here pass a fresh boundary — they exist to notice a
/// process that changed, which a reused guest view could hide. Attribution
/// passes its own observation through `verified_status_sessions` (ADR-0335).
pub(super) fn processes(
    state: &AppState,
    observation: GuestObservation,
) -> Result<HashMap<String, CodexStatusProcess>, String> {
    // 입력과 증거 재검사 모두 현재 프로세스와 정확히 일치해야 한다.
    // 확인에 실패한 ID만 제외하면 그 pane의 검증만 실패한다.
    Ok(inspect_processes(state, observation)?
        .into_iter()
        .filter_map(|(id, result)| result.ok().map(|process| (id, process)))
        .collect())
}

pub(super) fn require_current_process(
    state: &AppState,
    id: &str,
    expected: &CodexStatusProcess,
) -> Result<(), String> {
    if processes(state, GuestObservation::starting_now())?.get(id) != Some(expected) {
        return Err(format!("[{id}] Codex process changed during status query"));
    }
    Ok(())
}

type TargetBatch = (
    HashMap<String, CodexStatusTarget>,
    HashMap<String, DiscoveryFailure>,
);

fn codex_failure(reason: String) -> DiscoveryFailure {
    DiscoveryFailure {
        reason,
        confirmed_codex: true,
    }
}

pub(super) fn collect_targets(state: &AppState) -> Result<TargetBatch, String> {
    // Discovery and its hook selection describe one moment; the recheck at the
    // end needs a later observation of its own.
    let discovery = GuestObservation::starting_now();
    let candidates = inspect_processes(state, discovery)?;
    let prefer_hooks = crate::settings::load_settings().codex.state_detection
        == crate::settings::AgentStateDetection::Hooks;
    let selections = if prefer_hooks {
        Some(super::super::get_codex_session_lookup_impl(
            None, state, discovery,
        )?)
    } else {
        None
    };
    collect_with(
        state,
        candidates,
        selections.as_ref(),
        require_default_editor_config,
        || inspect_processes(state, GuestObservation::starting_now()),
    )
}

fn collect_with(
    state: &AppState,
    candidates: ObservedProcesses,
    selections: Option<&ProviderSessionLookup>,
    check_editor: impl Fn(&CodexStatusProcess, &Path) -> Result<(), String>,
    recheck: impl FnOnce() -> Result<ObservedProcesses, String>,
) -> Result<TargetBatch, String> {
    let terminals: HashMap<_, _> = state
        .terminals
        .lock_or_err()?
        .iter()
        .map(|(id, terminal)| {
            (
                id.clone(),
                (
                    terminal.cwd.clone(),
                    terminal.config.cols,
                    terminal.config.rows,
                ),
            )
        })
        .collect();
    let handles = state.pty_handles.lock_or_err()?.clone();
    let prepare = |id: &str, process: CodexStatusProcess| -> Result<_, String> {
        let terminal = terminals.get(id).ok_or("Codex terminal disappeared")?;
        let handle = handles.get(id).ok_or("Codex terminal disappeared")?;
        let hook = super::hooks::resolve(
            state,
            id,
            handle.terminal_generation(),
            &process,
            selections.and_then(|s| super::hooks::verified_selection(s, id)),
            None,
        )?;
        if hook.is_none() {
            let cwd = terminal
                .0
                .as_deref()
                .ok_or("Codex working directory is unknown")?;
            let cwd = if let Some(distro) = &process.distro {
                PathBuf::from(crate::path_utils::resolve_path_for_windows(
                    cwd,
                    Some(distro),
                ))
            } else {
                PathBuf::from(cwd)
            };
            check_editor(&process, &cwd)?;
        }
        let (hook_binding, proof) = match hook {
            Some((title, id, fresh)) => (Some(title), Some((id, fresh))),
            None => (None, None),
        };
        Ok(CodexStatusTarget {
            io: std::sync::Arc::new(std::sync::Mutex::new(())),
            generation: handle.terminal_generation(),
            process,
            original_cols: terminal.1,
            original_rows: terminal.2,
            resized: false,
            escape_sent: false,
            clear_batches: 0,
            next_step: if proof.is_some() {
                None
            } else {
                Some(CodexStatusStep::Clear)
            },
            output_start: None,
            moved_to_session: false,
            proof,
            hook_binding,
            status_title: None,
        })
    };
    let mut targets = HashMap::new();
    let mut failures = HashMap::new();
    for (id, candidate) in candidates {
        match candidate.and_then(|process| prepare(&id, process).map_err(codex_failure)) {
            Ok(target) => {
                targets.insert(id, target);
            }
            Err(failure) => {
                failures.insert(id, failure);
            }
        }
    }
    if !targets.is_empty() {
        let mut current = recheck()?;
        let handles = state.pty_handles.lock_or_err()?;
        let changed = "Codex process or terminal generation changed during target discovery";
        targets.retain(|id, target| {
            let reason = match current.remove(id) {
                Some(Ok(process))
                    if process == target.process
                        && handles
                            .get(id)
                            .is_some_and(|h| h.terminal_generation() == target.generation) =>
                {
                    return true
                }
                Some(Err(failure)) => failure.reason,
                _ => changed.to_owned(),
            };
            // 첫 관측에서 이미 Codex를 확인했다. 재검사 실패가 그 사실을 지우지 않는다.
            failures.insert(id.clone(), codex_failure(reason));
            false
        });
        // 키 설정 확인 뒤 등장한 프로세스에는 입력하지 않는다.
        // 앞에서 제외한 pane은 원래 실패 사유와 양쪽 관측의 제공자 정보를 보존한다.
        for (id, observed) in current {
            let failure = observed
                .err()
                .unwrap_or_else(|| codex_failure(changed.to_owned()));
            failures
                .entry(id)
                .and_modify(|first| first.confirmed_codex |= failure.confirmed_codex)
                .or_insert(failure);
        }
    }
    Ok((targets, failures))
}

pub(super) fn verify_session(process: &CodexStatusProcess, id: &str) -> Result<bool, String> {
    let store = if process.distro.is_some() {
        CodexSessionStore::for_guest(process.codex_home.clone())
    } else {
        CodexSessionStore::new(process.codex_home.clone(), process.sqlite_home.clone())
    };
    let fresh = store.verify_status_session(id)?;
    if fresh {
        if let Some(distro) = &process.distro {
            #[cfg(windows)]
            super::wsl_rollout::require_absent(distro, &process.codex_home, id)?;
            #[cfg(not(windows))]
            {
                let _ = distro;
                return Err("WSL is unavailable on this host".into());
            }
        }
    }
    Ok(fresh)
}

pub(super) fn remember_checkpoint_file(
    state: &AppState,
    terminal: &str,
    generation: u64,
    process: &CodexStatusProcess,
    id: &str,
) {
    let store = if process.distro.is_some() {
        CodexSessionStore::for_guest(process.codex_home.clone())
    } else {
        CodexSessionStore::new(process.codex_home.clone(), process.sqlite_home.clone())
    };
    if let Ok(Some(path)) = store.rollout_path_checked(id) {
        crate::session_checkpoint::receipt::remember_codex_file(
            state, terminal, generation, id, &path,
        );
    }
}

fn require_default_editor_config(process: &CodexStatusProcess, cwd: &Path) -> Result<(), String> {
    let args = process_arguments(process)?;
    if args.iter().skip(1).any(|arg| has_cli_override(arg)) {
        return Err(
            "Codex status verification requires the default local configuration (no CLI overrides)"
                .into(),
        );
    }
    if let Some(distro) = &process.distro {
        #[cfg(windows)]
        {
            let configs = super::wsl_config::read_editor_configs(
                distro,
                process.pid,
                &process.codex_home,
                cwd,
            )?;
            if configs.iter().any(|text| has_custom_editor_config(text)) {
                return Err("Codex status verification requires default editor keys; unsupported WSL configuration was found".into());
            }
            return Ok(());
        }
        #[cfg(not(windows))]
        {
            let _ = distro;
            return Err("WSL is unavailable on this host".into());
        }
    }
    let mut paths = vec![
        process.codex_home.join("config.toml"),
        process.codex_home.join("managed_config.toml"),
    ];
    paths.extend(cwd.ancestors().map(|path| path.join(".codex/config.toml")));
    {
        let native = super::process_context::read(process.pid)?;
        if native.codex_home != process.codex_home || native.sqlite_home != process.sqlite_home {
            return Err("Codex process storage paths changed".into());
        }
        paths.extend(
            native
                .cwd
                .ancestors()
                .map(|path| path.join(".codex/config.toml")),
        );
        #[cfg(not(windows))]
        paths.extend([
            PathBuf::from("/etc/codex/config.toml"),
            PathBuf::from("/etc/codex/managed_config.toml"),
            PathBuf::from("/etc/codex/requirements.toml"),
        ]);
        #[cfg(windows)]
        {
            let system = super::process_context::system_config_dir()?;
            paths.extend([system.join("config.toml"), system.join("requirements.toml")]);
        }
    }
    for path in paths {
        match std::fs::read_to_string(&path) {
            Ok(text) if has_custom_editor_config(&text) => return Err("Codex status verification requires default editor keys; unsupported keymap, Vim, or storage configuration was found".into()),
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("Could not verify Codex editor configuration: {error}")),
        }
    }
    Ok(())
}

fn has_cli_override(arg: &str) -> bool {
    ["-c", "-p", "-C"]
        .iter()
        .any(|prefix| arg.starts_with(prefix))
        || ["--config", "--profile", "--remote", "--cd"]
            .iter()
            .any(|name| {
                arg == *name
                    || arg
                        .strip_prefix(name)
                        .is_some_and(|tail| tail.starts_with('='))
            })
}

fn has_custom_editor_config(text: &str) -> bool {
    fn custom(value: &toml::Value) -> bool {
        match value {
            toml::Value::Table(table) => table.iter().any(|(key, value)| match key.as_str() {
                "keymap" => !has_only_chat_arrow_bindings(value),
                "vim_mode" | "vim_mode_default" => value.as_bool() != Some(false),
                "include" | "sqlite_home" => true,
                _ => custom(value),
            }),
            toml::Value::Array(array) => array.iter().any(custom),
            _ => false,
        }
    }
    toml::from_str::<toml::Value>(text).map_or(true, |value| custom(&value))
}

// Chat shortcuts on arrow keys do not change the default composer/editor or
// consume Ctrl+E/U/K, paste, or Enter. Everything else requires upstream runtime
// keymap introspection and is outside this optional probe's supported scope.
fn has_only_chat_arrow_bindings(value: &toml::Value) -> bool {
    fn arrow(value: &toml::Value) -> bool {
        let Some(spec) = value.as_str() else {
            return false;
        };
        let mut parts: Vec<_> = spec.split('-').collect();
        matches!(parts.pop(), Some("up" | "down" | "left" | "right"))
            && parts
                .iter()
                .all(|part| matches!(*part, "alt" | "shift" | "ctrl" | "super" | "meta"))
    }
    value.as_table().is_some_and(|contexts| {
        contexts.iter().all(|(context, actions)| {
            context == "chat"
                && actions.as_table().is_some_and(|actions| {
                    actions.values().all(|binding| {
                        if let Some(bindings) = binding.as_array() {
                            bindings.iter().all(arrow)
                        } else {
                            arrow(binding)
                        }
                    })
                })
        })
    })
}

fn process_arguments(process: &CodexStatusProcess) -> Result<Vec<String>, String> {
    #[cfg(windows)]
    {
        if let Some(distro) = &process.distro {
            let mut command = crate::process::headless_wsl_command();
            command.args([
                "-d",
                distro,
                "--exec",
                "cat",
                &format!("/proc/{}/cmdline", process.pid),
            ]);
            let output = crate::process::output_with_timeout(&mut command, Duration::from_secs(3))
                .map_err(|error| error.to_string())?;
            if !output.status.success() {
                return Err("Could not inspect Codex launch arguments".into());
            }
            return String::from_utf8(output.stdout)
                .map(|value| value.split_terminator('\0').map(str::to_owned).collect())
                .map_err(|_| "Could not decode WSL Codex launch arguments".into());
        }
    }
    Ok(super::process_context::read(process.pid)?.arguments)
}

#[cfg(test)]
mod tests {
    use super::has_custom_editor_config;
    #[test]
    fn attached_cli_overrides_cannot_bypass_editor_verification() {
        for arg in [
            "-ctui.keymap.composer.submit='ctrl-u'",
            "-pprofile",
            "-Celsewhere",
            "--cd=elsewhere",
            "--config=x",
            "--remote=ws://localhost",
        ] {
            assert!(super::has_cli_override(arg), "{arg}");
        }
        assert!(!super::has_cli_override("--no-alt-screen"));
    }
    #[test]
    fn custom_key_bindings_are_rejected_before_any_destructive_input() {
        assert!(has_custom_editor_config(
            "[tui.keymap.composer]\nsubmit = 'ctrl-u'"
        ));
        assert!(has_custom_editor_config(
            "tui = { keymap = { global = {} } }"
        ));
        assert!(has_custom_editor_config("[tui]\nvim_mode = true"));
        assert!(has_custom_editor_config("[tui]\nvim_mode_default = true"));
        assert!(!has_custom_editor_config("[tui]\nvim_mode_default = false"));
        assert!(!has_custom_editor_config(
            "[tui.keymap.chat]\nedit_queued_message = ['alt-shift-up', 'shift-left']"
        ));
        assert!(has_custom_editor_config(
            "[tui.keymap.chat]\nedit_queued_message = ['ctrl-u']"
        ));
        assert!(has_custom_editor_config(
            "[tui.keymap.editor]\nkill_line_start = []"
        ));
        assert!(!has_custom_editor_config(
            "# keymap example\nmodel = 'gpt-6'"
        ));
        assert!(!has_custom_editor_config(
            "developer_instructions = 'include tests for keymap support'"
        ));
        assert!(has_custom_editor_config(
            "[tui.\"key\\u006dap\".composer]\nsubmit = 'ctrl-u'"
        ));
    }
}
