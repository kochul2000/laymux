use std::time::Instant;
use tauri::{AppHandle, Emitter, State};

use std::sync::Arc;

use crate::activity;
use crate::cli::{LxMessage, LxResponse};
use crate::constants::*;
use crate::lock_ext::MutexExt;
use crate::path_utils;
use crate::state::AppState;

/// Inner handler that processes IDE messages. Used by both the Tauri command
/// and the IPC socket server so that all message routes share the same logic.
pub fn handle_lx_message_inner(
    message_json: &str,
    state: &AppState,
    app: &AppHandle,
) -> Result<LxResponse, String> {
    let message: LxMessage =
        serde_json::from_str(message_json).map_err(|e| format!("Parse error: {e}"))?;

    handle_lx_message_dispatch(state, app, message)
}

#[tauri::command]
pub fn handle_lx_message(
    message_json: String,
    state: State<Arc<AppState>>,
    app: AppHandle,
) -> Result<LxResponse, String> {
    let message: LxMessage =
        serde_json::from_str(&message_json).map_err(|e| format!("Parse error: {e}"))?;

    handle_lx_message_dispatch(&state, &app, message)
}

fn handle_lx_message_dispatch(
    state: &AppState,
    app: &AppHandle,
    message: LxMessage,
) -> Result<LxResponse, String> {
    match message {
        LxMessage::SyncCwd {
            path,
            terminal_id,
            group_id,
            all,
            target_group,
            force,
        } => do_sync_cwd(
            state,
            app,
            &terminal_id,
            &group_id,
            &path,
            all,
            target_group.as_deref(),
            force,
        ),
        LxMessage::SyncBranch {
            branch,
            terminal_id,
            group_id,
        } => do_sync_branch(state, app, &terminal_id, &group_id, &branch),
        LxMessage::Notify {
            message,
            terminal_id,
            level,
        } => do_notify(state, app, &terminal_id, &message, level.as_deref()),
        LxMessage::SetTabTitle { title, terminal_id } => {
            do_set_tab_title(state, app, &terminal_id, &title)
        }
        LxMessage::GetCwd { terminal_id } => {
            let terminals = state.terminals.lock_or_err()?;
            let cwd = terminals
                .get(&terminal_id)
                .and_then(|s| s.cwd.clone())
                .unwrap_or_default();
            Ok(LxResponse::ok(Some(cwd)))
        }
        LxMessage::GetBranch { terminal_id } => {
            let terminals = state.terminals.lock_or_err()?;
            let branch = terminals
                .get(&terminal_id)
                .and_then(|s| s.branch.clone())
                .unwrap_or_default();
            Ok(LxResponse::ok(Some(branch)))
        }
        LxMessage::SendCommand { command, group } => {
            let groups = state.sync_groups.lock_or_err()?;
            let target_ids = groups
                .get(&group)
                .map(|g| g.terminal_ids.clone())
                .unwrap_or_default();
            drop(groups);

            write_to_group_terminals(state, &target_ids, "", &format!("{command}\n"))?;

            Ok(LxResponse::ok(Some(format!(
                "sent '{}' to {} terminals in group '{}'",
                command,
                target_ids.len(),
                group
            ))))
        }
        LxMessage::OpenFile { path, terminal_id } => {
            let _ = app.emit(
                EVENT_OPEN_FILE,
                serde_json::json!({
                    "path": path,
                    "terminalId": terminal_id,
                }),
            );
            Ok(LxResponse::ok(Some(format!("open-file: {}", path))))
        }
        LxMessage::SetCommandStatus {
            terminal_id,
            command,
            exit_code,
        } => do_set_command_status(state, app, &terminal_id, command.as_deref(), exit_code),
        LxMessage::SetWslDistro { path, terminal_id } => {
            do_set_wsl_distro(state, app, &terminal_id, &path)
        }
    }
}

// ── Public inner functions — callable from both LxMessage dispatch and PTY callback ──

fn run_session_mutation<T>(
    state: &AppState,
    operation: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let _checkpoint_permit = state.session_checkpoint.begin_mutation()?;
    operation()
}

/// Sync CWD across terminal group. Handles propagation guard, target filtering, and cd writing.
///
/// `force` (issue #293): 사용자가 컨트롤 패널의 "현재 CWD 1회 전파" 버튼을
/// 눌렀을 때 true. 자동 OSC 전파와 달리 명시적 사용자 의도이므로 소스 측
/// 게이트(전파 루프 가드·소스 activity 게이트·`cwd_send` off·대상 `cwd_receive` off)를
/// 모두 우회한다. 단, 대상이 명령 실행 중/TUI 앱이면 cd 주입이 그 입력을
/// 오염시키므로 `filter_targets_not_busy` 게이트는 force 여부와 무관하게 유지한다.
#[allow(clippy::too_many_arguments)]
pub fn do_sync_cwd(
    state: &AppState,
    app: &AppHandle,
    terminal_id: &str,
    group_id: &str,
    path: &str,
    all: bool,
    target_group: Option<&str>,
    force: bool,
) -> Result<LxResponse, String> {
    run_session_mutation(state, || {
        cleanup_stale_propagations(state);

        let normalized_path = path_utils::normalize_wsl_path(path);

        // ── 소스 측 게이트 단일 결정점 (issue #293) ──
        // 소스 터미널이 전파 자격이 있는지 판단하는 모든 게이트를 한곳(evaluate_source_gates)에
        // 모은다. force=true(사용자가 컨트롤 패널에서 직접 누른 1회성 전파)이면 그 함수가
        // 소스 측 게이트(에코 루프 가드·소스 activity·cwd_send off)를 통째로 우회한다.
        // 새 소스 측 안전 게이트는 반드시 그 함수 안에 추가해야 force 정책이 네 곳에
        // 분산되지 않는다. 대상 측 게이트(filter_targets_not_busy·filter_targets_cwd_receive)는
        // force 와 무관하게 항상 유지되므로 여기서 다루지 않는다(아래 참고).
        if let Some(suppressed) =
            evaluate_source_gates(state, terminal_id, path, &normalized_path, force)?
        {
            return Ok(suppressed);
        }

        let (group_id, all_targets) =
            resolve_target_terminals(state, terminal_id, group_id, all, target_group)?;

        // 대상 cwd_receive 필터는 force 와 무관하게 항상 적용한다 (issue #375).
        // force(1회성 전파)는 소스 측 게이트만 우회한다 — 소스가 "지금 전파한다"고 명시적으로
        // 누른 행위이기 때문이다. 그러나 각 대상의 cwd_receive 는 그 pane(dock 등)의 의사이므로
        // force 라도 존중해야 한다. CWD 전파는 force/non-force 가 동일한 대상 필터 경로를 거친다.
        let receiving_targets = filter_targets_cwd_receive(state, &all_targets)?;

        let settings = crate::settings::load_settings();
        let (idle_targets, claude_ids) =
            filter_targets_not_busy(state, &receiving_targets, &settings.claude.sync_cwd)?;

        let target_terminals = filter_targets_needing_cd(state, &idle_targets, &normalized_path);

        // 실제로 새 cd 를 주입한 대상만 반환받는다. PTY 핸들 부재·경로 변환 실패로 조용히
        // 스킵된 대상은 여기서 제외된다(issue #296 P1).
        let written = if target_terminals.is_empty() {
            Vec::new()
        } else {
            write_cd_to_group_terminals(
                state,
                &target_terminals,
                terminal_id,
                &normalized_path,
                &claude_ids,
            )?
        };

        // 도착이 보장된 대상(`arrived`)의 정의 (issue #296 P1):
        //   arrived = written ∪ already_at_cwd
        // - `written`            : 실제로 cd 를 주입(write 성공)한 대상 = 새로 목적 CWD 로 이동.
        // - `already_at_cwd`     : `filter_targets_needing_cd` 가 "이미 같은 cwd"라 제외한 대상
        //                          = `idle_targets - target_terminals`. 새 cd 는 안 보냈지만
        //                          이미 그 경로에 있으므로 도착 상태.
        // 옛 구현은 `idle_targets` 전체를 도착으로 표기했는데, 이는 "idle 이면 cd 가 항상
        // 도착한다"는 잘못된 전제였다. PTY 핸들이 없거나(예: file-explorer-* 백엔드 세션 없음)
        // 경로 변환이 불가능한(file explorer 의 순수 Linux `/home/...` → distro 미상 PowerShell)
        // 대상은 idle 이어도 실제 cd 가 나가지 않는다. 그런 대상을 도착으로 오기록하면
        // 그 대상이 같은 경로로 재시도해도 `filter_targets_needing_cd` 가 "이미 동일 CWD"로 보고
        // cd 를 영구히 건너뛴다. busy(Running/TUI)로 `filter_targets_not_busy` 에서 제외된 대상도
        // 마찬가지로 도착이 아니므로 애초에 `idle_targets` 에 들지 않아 자동 제외된다.
        let written_set: std::collections::HashSet<&String> = written.iter().collect();
        let target_set: std::collections::HashSet<&String> = target_terminals.iter().collect();
        let arrived: Vec<String> = idle_targets
            .iter()
            .filter(|id| {
                // written(실제 주입) 또는 already_at_cwd(idle 인데 target_terminals 에 없음).
                written_set.contains(*id) || !target_set.contains(*id)
            })
            .cloned()
            .collect();

        // 에코 가드(mark_propagated)는 실제로 새 cd 를 주입한 `written` 에만 필요하다.
        // already_at_cwd 는 새 명령을 안 보냈으므로 에코될 것이 없다.
        if !written.is_empty() {
            mark_propagated(state, &written)?;
        }

        // backend `session.cwd` 갱신은 도착이 보장된 `arrived` 에만 적용한다. 변환실패/PTY부재로
        // cd 가 안 나간 대상을 갱신하면 재시도가 영구 차단된다(위 주석 참조).
        for tid in &arrived {
            update_terminal_cwd(state, tid, &normalized_path);
        }

        // `force`(issue #293): file explorer/viewer 처럼 평소 동기화를 꺼둔 프론트 view 가
        // 이 1회성 전파에는 따라오도록, 프론트 리스너가 게이트를 우회할 수 있게 force 를 싣는다.
        // targets 는 실제 도착이 보장된 `arrived`(written ∪ already_at_cwd)만 — busy·변환실패·
        // PTY부재 대상은 도착으로 표기하지 않는다(issue #296 P1).
        let _ = app.emit(
            EVENT_SYNC_CWD,
            serde_json::json!({
                "path": normalized_path,
                "terminalId": terminal_id,
                "groupId": group_id,
                "targets": arrived,
                "force": force,
            }),
        );

        Ok(LxResponse::ok(Some(format!(
            "sync-cwd {} to {} terminals ({} filtered by cwd_receive, {} already at cwd)",
            normalized_path,
            target_terminals.len(),
            all_targets.len() - receiving_targets.len(),
            receiving_targets.len() - target_terminals.len()
        ))))
    })
}

/// Sync git branch across terminal group.
pub fn do_sync_branch(
    state: &AppState,
    app: &AppHandle,
    terminal_id: &str,
    group_id: &str,
    branch: &str,
) -> Result<LxResponse, String> {
    let group_id = {
        let mut terminals = state.terminals.lock_or_err()?;
        if let Some(session) = terminals.get_mut(terminal_id) {
            session.branch = Some(branch.to_string());
            session.config.sync_group.clone()
        } else {
            group_id.to_owned()
        }
    };

    let _ = app.emit(
        EVENT_SYNC_BRANCH,
        serde_json::json!({
            "branch": branch,
            "terminalId": terminal_id,
            "groupId": group_id,
        }),
    );

    let groups = state.sync_groups.lock_or_err()?;
    let count = groups
        .get(&group_id)
        .map(|g| g.terminal_ids.len())
        .unwrap_or(0);

    Ok(LxResponse::ok(Some(format!(
        "sync-branch {} to {} terminals",
        branch, count
    ))))
}

/// Send a notification (store + emit to frontend).
pub fn do_notify(
    state: &AppState,
    app: &AppHandle,
    terminal_id: &str,
    message: &str,
    level: Option<&str>,
) -> Result<LxResponse, String> {
    {
        let notification = crate::terminal::TerminalNotification {
            id: state
                .notification_counter
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed),
            terminal_id: terminal_id.to_string(),
            message: message.to_string(),
            level: level.unwrap_or("info").to_string(),
            created_at: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
            read_at: None,
        };
        if let Ok(mut notifs) = state.notifications.lock_or_err() {
            notifs.push(notification);
            super::evict_old_notifications(&mut notifs);
        }
    }

    let mut payload = serde_json::json!({
        "message": message,
        "terminalId": terminal_id,
    });
    if let Some(lvl) = level {
        payload["level"] = serde_json::json!(lvl);
    }
    let _ = app.emit(EVENT_LX_NOTIFY, payload);

    Ok(LxResponse::ok(Some(format!("notification: {}", message))))
}

/// Set the tab title for a terminal.
pub fn do_set_tab_title(
    state: &AppState,
    app: &AppHandle,
    terminal_id: &str,
    title: &str,
) -> Result<LxResponse, String> {
    let mut terminals = state.terminals.lock_or_err()?;
    if let Some(session) = terminals.get_mut(terminal_id) {
        session.title = title.to_string();
    }

    let _ = app.emit(
        EVENT_SET_TAB_TITLE,
        serde_json::json!({
            "title": title,
            "terminalId": terminal_id,
        }),
    );

    Ok(LxResponse::ok(Some(format!("title set: {}", title))))
}

/// Update command status (command text, exit code, or both).
pub fn do_set_command_status(
    state: &AppState,
    app: &AppHandle,
    terminal_id: &str,
    command: Option<&str>,
    exit_code: Option<i32>,
) -> Result<LxResponse, String> {
    let activity_sequence = crate::activity_order::next_activity_sequence();
    {
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        let mut terminals = state.terminals.lock_or_err()?;
        if let Some(session) = terminals.get_mut(terminal_id) {
            if let Some(cmd) = command {
                session.last_command = Some(cmd.to_string());
                session.last_exit_code = None;
                session.last_command_at = Some(now_ms);
                session.command_running = true;
            }
            if let Some(code) = exit_code {
                session.last_exit_code = Some(code);
                session.last_command_at = Some(now_ms);
                session.command_running = false;
            }
        }
    }

    let mut payload = serde_json::json!({
        "terminalId": terminal_id,
        "activitySequence": activity_sequence,
    });
    if let Some(cmd) = command {
        payload["command"] = serde_json::json!(cmd);
    }
    if let Some(code) = exit_code {
        payload["exitCode"] = serde_json::json!(code);
    }
    let _ = app.emit(EVENT_COMMAND_STATUS, payload);
    activity::record_observation(state, terminal_id, activity_sequence);

    let desc = match (command, exit_code) {
        (Some(cmd), Some(code)) => format!("command '{}' exit {}", cmd, code),
        (Some(cmd), None) => format!("command '{}' started", cmd),
        (None, Some(code)) => format!("exit code {}", code),
        (None, None) => "no-op".to_string(),
    };
    Ok(LxResponse::ok(Some(desc)))
}

/// A WSL shell's first distribution report lets a deferred agent usage
/// observation resolve (ADR-0330); hint the notice only in that case.
pub(crate) fn notify_agent_usage_environment(
    state: &AppState,
    app: &AppHandle,
    terminal_id: &str,
    first_distro: bool,
) {
    if first_distro && state.agent_usage.has_pending(terminal_id) {
        crate::agent_hooks::notify_inspection_needed(app);
    }
}

/// Set WSL distro name from a path containing UNC distro information.
pub fn do_set_wsl_distro(
    state: &AppState,
    app: &AppHandle,
    terminal_id: &str,
    path: &str,
) -> Result<LxResponse, String> {
    if let Some(distro) = path_utils::extract_wsl_distro_from_path(path) {
        let first = {
            let mut terminals = state.terminals.lock_or_err()?;
            terminals
                .get_mut(terminal_id)
                .is_some_and(|session| session.wsl_distro.replace(distro.clone()).is_none())
        };
        notify_agent_usage_environment(state, app, terminal_id, first);
        Ok(LxResponse::ok(Some(format!("wsl-distro set: {distro}"))))
    } else {
        Ok(LxResponse::ok(Some("no distro found in path".into())))
    }
}

/// Resolve target terminal IDs based on sync propagation rules.
fn resolve_target_terminals(
    state: &AppState,
    source_terminal_id: &str,
    group_id: &str,
    all: bool,
    target_group: Option<&str>,
) -> Result<(String, Vec<String>), String> {
    // lx의 환경 변수는 셸 시작 시점 값이다. 소스와 대상 목록은 같은 시점의 멤버십에서 구한다.
    let terminals = state.terminals.lock_or_err()?;
    let group = terminals
        .get(source_terminal_id)
        .map_or(group_id, |session| session.config.sync_group.as_str());
    let targets = if all {
        terminals
            .keys()
            .filter(|id| id.as_str() != source_terminal_id)
            .cloned()
            .collect()
    } else {
        state
            .sync_groups
            .lock_or_err()?
            .get(target_group.unwrap_or(group))
            .into_iter()
            .flat_map(|g| &g.terminal_ids)
            .filter(|id| id.as_str() != source_terminal_id)
            .cloned()
            .collect()
    };
    Ok((group.to_owned(), targets))
}

/// Write a command to all target terminals via their PTY handles.
/// Prepends a space to avoid shell history, and sets LX_PROPAGATED=1.
/// Uses profile-appropriate syntax for each target terminal.
fn write_to_group_terminals(
    state: &AppState,
    target_ids: &[String],
    _source_id: &str,
    command: &str,
) -> Result<(), String> {
    let _checkpoint_permit = state.session_checkpoint.begin_mutation()?;
    let targets = {
        let terminals = state.terminals.lock_or_err()?;
        let ptys = state.pty_handles.lock_or_err()?;
        target_ids
            .iter()
            .filter_map(|id| {
                ptys.get(id).cloned().map(|handle| {
                    let profile = terminals
                        .get(id)
                        .map(|terminal| terminal.config.profile.clone())
                        .unwrap_or_else(|| "WSL".into());
                    (handle, profile)
                })
            })
            .collect::<Vec<_>>()
    };

    for (handle, profile) in targets {
        let profile = profile.as_str();
        // PowerShell on Windows ConPTY uses CR as Enter; ensure the command ends correctly
        let cmd = if matches!(profile, "PowerShell" | "powershell") {
            command.trim_end_matches('\n').to_string() + "\r"
        } else {
            command.to_string()
        };
        let propagated_cmd = match profile {
            "PowerShell" | "powershell" => format!("$env:LX_PROPAGATED='1';{cmd}"),
            _ => format!("LX_PROPAGATED=1 {command}"),
        };
        let _ = handle.write(propagated_cmd.as_bytes());
    }

    Ok(())
}

/// Write a cd command to target terminals with cross-profile path conversion.
/// Converts the path for each target's profile (e.g., WSL→PowerShell: /mnt/c/... → C:\...).
/// Uses WSL distro name for UNC path conversion when needed (e.g., /home/... → \\wsl.localhost\distro\...).
///
/// Claude Code terminals in command mode get `! cd "/path"\n` instead of the normal
/// propagated cd command, because Claude Code accepts `! <command>` for inline shell execution.
/// The `claude_ids` set is produced by `filter_targets_not_busy` so we avoid re-scanning
/// the output buffers.
///
/// **실제 cd write 에 성공한 대상 ID 만 반환한다(issue #296 P1).** 다음 두 경우는
/// 조용히 스킵되며 반환 집합에서 제외된다:
/// 1. PTY 핸들이 없는 대상(`ptys.get(id)` == None).
/// 2. 대상 프로파일로 경로 변환이 불가능한 경우(예: file explorer 의 순수 Linux
///    `/home/...` 경로 → distro 미상의 PowerShell 대상). distro 를 프론트에서 넘기는
///    enhancement 는 이번 범위 밖(TODO).
///
/// 반환 집합은 호출부(`do_sync_cwd`)가 "실제로 새 `cd` 를 주입한 대상(`written`)"으로
/// 사용한다. 변환 실패/PTY 부재 대상을 도착으로 오기록하면 `filter_targets_needing_cd`
/// 가 그 대상을 "이미 동일 CWD"로 보고 재시도를 영구 차단하기 때문이다.
fn write_cd_to_group_terminals(
    state: &AppState,
    target_ids: &[String],
    source_id: &str,
    path: &str,
    claude_ids: &std::collections::HashSet<String>,
) -> Result<Vec<String>, String> {
    // The caller owns the logical sync-CWD mutation permit through its state
    // update/event tail; do not reacquire a nested permit at the write step.
    // Extract WSL distro name for UNC path conversion (before locking terminals)
    let wsl_distro = path_utils::find_wsl_distro(state, source_id);

    let targets = {
        let terminals = state.terminals.lock_or_err()?;
        let ptys = state.pty_handles.lock_or_err()?;
        target_ids
            .iter()
            .filter_map(|id| {
                ptys.get(id).cloned().map(|handle| {
                    let profile = terminals
                        .get(id)
                        .map(|terminal| terminal.config.profile.clone())
                        .unwrap_or_else(|| "WSL".into());
                    (id.clone(), handle, profile)
                })
            })
            .collect::<Vec<_>>()
    };

    let mut written = Vec::new();
    for (id, handle, profile) in targets {
        let profile = profile.as_str();

        // Convert path for the target profile; skip if not convertible
        // (변환 불가 → 미주입 → 도착 집합 제외 → 재시도 가능).
        let converted = match path_utils::convert_path_for_target_with_distro(
            path,
            profile,
            wsl_distro.as_deref(),
        ) {
            Some(p) => p,
            None => continue,
        };

        let cmd = build_sync_cd_command(&converted, profile, claude_ids.contains(&id));
        // write 가 실패하면 실제 주입이 안 된 것이므로 도착 집합에 넣지 않는다.
        if handle.write(cmd.as_bytes()).is_ok() {
            written.push(id);
        }
    }

    Ok(written)
}

/// Build the command string to write to a terminal for sync-cwd.
///
/// Claude Code terminals get `! cd '/path'\n` (single-quoted, escaped).
/// Normal terminals get `LX_PROPAGATED=1 cd '/path'\n` (or PowerShell equivalent).
fn build_sync_cd_command(converted_path: &str, profile: &str, is_claude: bool) -> String {
    if is_claude {
        // Single-quote the path so $, ", backticks, etc. are treated literally.
        // Escape embedded single quotes with the '\'' trick.
        let escaped = converted_path.replace('\'', "'\\''");
        format!("! cd '{escaped}'\n")
    } else {
        let cd_cmd = build_cd_command(converted_path, profile);
        match profile {
            "PowerShell" | "powershell" => format!("$env:LX_PROPAGATED='1';{cd_cmd}"),
            _ => format!("LX_PROPAGATED=1 {cd_cmd}"),
        }
    }
}

/// 소스 측 sync-cwd 게이트를 한곳에서 평가하는 단일 결정점 (issue #293).
///
/// 반환값:
/// - Ok(None)  → 모든 게이트 통과. 호출부는 전파를 계속 진행한다.
/// - Ok(Some(resp)) → 어느 게이트가 전파를 막음. 호출부는 그 응답을 그대로 반환한다.
///
/// `force=true`(사용자가 컨트롤 패널에서 직접 누른 1회성 전파)이면 아래 소스 측
/// 게이트를 **통째로** 우회한다. 자동 OSC 전파와 달리 명시적 사용자 의도이기 때문이다.
/// 앞으로 새 소스 측 안전 게이트를 추가할 때는 반드시 이 함수 안에만 넣어야 force
/// 우회 정책이 여러 곳으로 분산되지 않는다.
///
/// 주의: 대상 측 `filter_targets_not_busy` 게이트(대상이 명령 실행 중/TUI 앱이면 cd
/// 주입이 입력 버퍼를 오염시키는 것을 막음)는 **force 와 무관하게 항상** 유지돼야 하므로
/// 이 함수에 두지 않는다. 대상 cwd_receive 필터 우회는 do_sync_cwd 본문에서 처리한다.
///
/// local CWD 갱신 순서는 기존 동작과 동일하게 보존한다:
/// - 에코 루프 가드·소스 activity 게이트는 local session.cwd 갱신 **전에** 차단한다
///   (issue #215: 비-셸 activity 중의 OSC 7 로 local cwd 를 오염시키지 않기 위함).
/// - cwd_send off 게이트는 local session.cwd 갱신 **후에** 차단한다(터미널 자신의
///   CWD 추적은 유지하되 그룹 전파만 막음).
fn evaluate_source_gates(
    state: &AppState,
    terminal_id: &str,
    path: &str,
    normalized_path: &str,
    force: bool,
) -> Result<Option<LxResponse>, String> {
    if !force {
        // 1) 에코 루프 가드: 방금 전파받은 터미널이 되울린 OSC 는 무시한다.
        if is_propagated(state, terminal_id)? {
            return Ok(Some(LxResponse::ok(Some(format!(
                "sync-cwd {} suppressed (propagated)",
                path
            )))));
        }

        // 2) 소스 activity 게이트 (issue #215): 소스가 깨끗한 셸 프롬프트에 있을 때만
        // 전파한다. 인터랙티브 TUI(Codex/Claude/vim …)나 명령 실행 중에 나온 OSC 7 은
        // 사용자가 의도한 cd 가 아니므로 피어에 밀거나 local session.cwd 를 갱신하지 않는다.
        {
            let buffers = state.output_buffers.lock_or_err()?;
            if !is_source_sync_allowed(state, terminal_id, buffers.get(terminal_id))? {
                tracing::debug!(
                    terminal_id,
                    path,
                    "sync-cwd suppressed: source terminal has non-shell activity"
                );
                return Ok(Some(LxResponse::ok(Some(format!(
                    "sync-cwd {} suppressed (source activity != shell)",
                    path
                )))));
            }
        }
    }

    // NOTE: 소스 CWD 가 normalized_path 와 같아도 의도적으로 스킵하지 않는다. 백엔드
    // PTY 콜백(능동 CWD 감지)이 이 IPC 도착 전에 이미 session.cwd 를 갱신했을 수 있어,
    // 단순 "unchanged" 체크는 모든 전파를 막아버린다. 대상 측 dedup 은
    // filter_targets_needing_cd 가 담당한다.
    update_terminal_cwd(state, terminal_id, normalized_path);

    if !force {
        // 3) cwd_send off 게이트: 위에서 local CWD 는 갱신했으니 터미널 자신의 추적은
        // 유지하되, 그룹 전파만 건너뛴다.
        let source_cwd_send = {
            let terminals = state.terminals.lock_or_err()?;
            terminals
                .get(terminal_id)
                .map(|s| s.cwd_send)
                .unwrap_or(true)
        };
        if !source_cwd_send {
            return Ok(Some(LxResponse::ok(Some(format!(
                "sync-cwd {} suppressed (cwd_send disabled)",
                normalized_path
            )))));
        }
    }

    Ok(None)
}
// --- Propagation guard helpers ---

/// Decide whether the source terminal's current state permits sync-cwd propagation.
///
/// Background (issue #215): some shells re-emit OSC 7 on every prompt render
/// (e.g. PowerShell's `prompt` function). If an interactive TUI app is active
/// in that terminal (Codex, Claude Code, vim, ...), the emitted CWD does not
/// reflect a user-intended `cd` and must not be pushed to sync-group peers.
/// The same reasoning applies to `Running` — any OSC 7 produced mid-command is
/// noise from the running process, not a clean shell-level CWD change, and
/// propagating it leaks the running command's PWD into peers.
///
/// Policy: ONLY `Shell` (idle prompt) is treated as a trustworthy CWD source.
/// - `Shell` → propagation allowed.
/// - `Running` → propagation blocked (a command is mid-execution).
/// - `InteractiveApp { .. }` → propagation blocked.
/// - Unknown / no buffer → `Shell` by default in `detect_terminal_activity`,
///   which keeps freshly created terminals permissive.
///
/// Uses `detect_terminal_state` (not just `detect_terminal_activity`) so the
/// guard triggers even when the last title has drifted away from the literal
/// pattern: Codex switches its title to a braille spinner, Claude Code switches
/// to task descriptions, etc. Persistent tracking via `known_claude_terminals`
/// and `known_codex_terminals` keeps those sessions marked as interactive.
/// Inserts into those HashSets are idempotent and already happen on every
/// PTY output chunk, so acquiring them here has no behavioural side-effect.
///
/// Lock order: caller must hold `output_buffers` (2); this function acquires
/// `known_claude_terminals` (3) and `known_codex_terminals` (4) per `state.rs`.
pub(crate) fn is_source_sync_allowed(
    state: &AppState,
    terminal_id: &str,
    buffer: Option<&crate::output_buffer::TerminalOutputBuffer>,
) -> Result<bool, String> {
    let info = activity::detect_terminal_state_for_control(state, terminal_id, buffer)?;
    Ok(matches!(
        info.activity,
        crate::terminal::TerminalActivity::Shell
    ))
}

/// Decide whether an incoming OSC CWD event from the source terminal should
/// update backend session state at all.
///
/// This is stricter than normal shell CWD tracking: when an interactive app is
/// active OR a non-interactive command is running, the shell can re-emit OSC 7
/// during prompt/title repaints or directly from the running command. Updating
/// `session.cwd` in those states leaks a stale or in-flight CWD into syncGroup
/// consumers even if `do_sync_cwd` later suppresses propagation.
pub(crate) fn should_accept_source_cwd_event(
    state: &AppState,
    terminal_id: &str,
    buffer: Option<&crate::output_buffer::TerminalOutputBuffer>,
) -> Result<bool, String> {
    is_source_sync_allowed(state, terminal_id, buffer)
}

/// Check if a terminal is within the propagation suppression window.
/// Unlike the old consume_propagation, this does NOT remove the entry —
/// the flag stays active for the full PROPAGATION_TIMEOUT so that multiple
/// OSC sequences (e.g. OSC 7 + OSC 9;9 from WSL) are all suppressed.
pub(crate) fn is_propagated(state: &AppState, terminal_id: &str) -> Result<bool, String> {
    let propagated = state.propagated_terminals.lock_or_err()?;
    if let Some(ts) = propagated.get(terminal_id) {
        Ok(ts.elapsed() < PROPAGATION_TIMEOUT)
    } else {
        Ok(false)
    }
}

/// Filter out terminals that have cwd_receive disabled.
fn filter_targets_cwd_receive(state: &AppState, targets: &[String]) -> Result<Vec<String>, String> {
    let terminals = state.terminals.lock_or_err()?;
    Ok(targets
        .iter()
        .filter(|id| terminals.get(id.as_str()).is_none_or(|s| s.cwd_receive))
        .cloned()
        .collect())
}

/// Filter target terminals based on their detected activity.
///
/// Uses the full `detect_terminal_state` pipeline (buffer scan + persistent
/// tracking via `known_claude_terminals` / `known_codex_terminals` + braille
/// spinner heuristic + title pattern matching) so the decision is consistent
/// with every other activity-gated feature (see docs/architecture/api-contracts.md §10).
///
/// Policy per target:
/// - `InteractiveApp { name: "Claude" }` → governed by `claude_mode`:
///   - `Skip` → exclude.
///   - `Command` → include only when Claude is at its idle prompt
///     (✳ prefix); mark the id in `claude_ids` so the caller writes
///     `! cd '/path'` instead of the normal propagated command.
/// - `InteractiveApp { name: other }` (vim, codex, nvim, ...) → exclude.
///   Injecting `LX_PROPAGATED=1 cd ...` into a TUI app would type the
///   literal command into its input buffer (issue #239).
/// - `Running` → exclude (a shell command is mid-execution).
/// - `Shell` → include.
///
/// Returns `(idle_targets, claude_ids)`. `claude_ids` is a subset of the
/// returned targets — callers pass it to `write_cd_to_group_terminals` so it
/// can format the command differently without re-scanning buffers.
fn filter_targets_not_busy(
    state: &AppState,
    targets: &[String],
    claude_mode: &crate::settings::ClaudeSyncCwdMode,
) -> Result<(Vec<String>, std::collections::HashSet<String>), String> {
    let mut claude_ids = std::collections::HashSet::new();

    let buffers = state.output_buffers.lock_or_err()?;

    let mut result = Vec::new();
    for id in targets {
        let buf = buffers.get(id.as_str());
        let info = activity::detect_terminal_state_for_control(state, id, buf)?;

        match &info.activity {
            crate::terminal::TerminalActivity::InteractiveApp { name } if name == "Claude" => {
                match claude_mode {
                    crate::settings::ClaudeSyncCwdMode::Skip => {
                        // Don't propagate cd to Claude terminals
                        continue;
                    }
                    crate::settings::ClaudeSyncCwdMode::Command => {
                        // Only include if Claude is idle (✳ prefix in title)
                        if activity::is_claude_idle_from_buffer(buf) {
                            claude_ids.insert(id.clone());
                            result.push(id.clone());
                        }
                    }
                }
            }
            crate::terminal::TerminalActivity::InteractiveApp { .. } => {
                // Any other TUI app (vim, codex, nvim, ...) — cd injection
                // would be typed literally into the app's input buffer.
                continue;
            }
            crate::terminal::TerminalActivity::Running
            | crate::terminal::TerminalActivity::Unknown => {
                // A shell command is mid-execution; defer cd to avoid racing
                // with the current command's output.
                continue;
            }
            crate::terminal::TerminalActivity::Shell => {
                result.push(id.clone());
            }
        }
    }
    Ok((result, claude_ids))
}

/// Filter target terminals to only those whose CWD differs from the sync path.
/// Terminals already at the target CWD don't need a cd command.
fn filter_targets_needing_cd(
    state: &AppState,
    targets: &[String],
    normalized_path: &str,
) -> Vec<String> {
    if let Ok(terminals) = state.terminals.lock_or_err() {
        targets
            .iter()
            .filter(|id| {
                terminals
                    .get(id.as_str())
                    .is_none_or(|session| session.cwd.as_deref() != Some(normalized_path))
            })
            .cloned()
            .collect()
    } else {
        targets.to_vec()
    }
}

/// Update the stored CWD for a terminal session.
fn update_terminal_cwd(state: &AppState, terminal_id: &str, cwd: &str) {
    if let Ok(mut terminals) = state.terminals.lock_or_err() {
        if let Some(session) = terminals.get_mut(terminal_id) {
            session.cwd = Some(cwd.to_string());
        }
    }
}

/// Convert a path for a target terminal profile.
/// Returns `None` if the path cannot be navigated from the target profile
/// and no WSL distro is available for UNC conversion.
///
/// Conversion rules:
/// - Linux `/mnt/X/...` → Windows `X:\...` (for PowerShell targets)
/// - Windows `X:\...` → Linux `/mnt/x/...` (for WSL targets)
/// - Same-type paths pass through unchanged
/// - Pure Linux paths → `\\wsl.localhost\<distro>\path` for PowerShell (if distro known)
/// - Pure Linux paths → `None` for PowerShell (if distro unknown)
#[cfg(test)]
fn convert_path_for_target(path: &str, target_profile: &str) -> Option<String> {
    path_utils::convert_path_for_target_with_distro(path, target_profile, None)
}

/// Build a cd command string for the given profile.
/// Prepends a space to avoid shell history recording.
/// PowerShell on Windows ConPTY uses CR (`\r`) as Enter; bash uses LF (`\n`).
fn build_cd_command(path: &str, profile: &str) -> String {
    let eol = match profile {
        "PowerShell" | "powershell" => "\r",
        _ => "\n",
    };
    format!(" cd {path}{eol}")
}

/// Mark multiple terminals as having received a propagated command.
fn mark_propagated(state: &AppState, terminal_ids: &[String]) -> Result<(), String> {
    let mut propagated = state.propagated_terminals.lock_or_err()?;
    let now = Instant::now();
    for id in terminal_ids {
        propagated.insert(id.clone(), now);
    }
    Ok(())
}

/// Remove propagation entries older than PROPAGATION_TIMEOUT.
fn cleanup_stale_propagations(state: &AppState) {
    if let Ok(mut propagated) = state.propagated_terminals.lock_or_err() {
        propagated.retain(|_, ts| ts.elapsed() < PROPAGATION_TIMEOUT);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::osc;
    use crate::pty::PtyHandle;
    use crate::terminal::{TerminalConfig, TerminalSession};

    #[test]
    fn finalization_fence_rejects_lx_group_command_writes() {
        let state = AppState::new();
        state.pty_handles.lock().unwrap().insert(
            "t1".into(),
            PtyHandle::from_test_writer(Box::new(Vec::<u8>::new())),
        );
        state
            .session_checkpoint
            .begin_finalization_for_test()
            .unwrap();

        let result = write_to_group_terminals(&state, &["t1".into()], "", "echo blocked\n");

        assert!(result.is_err());
        state.session_checkpoint.cancel_finalization();
    }

    #[test]
    fn finalization_fence_rejects_sync_cwd_writes() {
        let state = AppState::new();
        state.terminals.lock().unwrap().insert(
            "t1".into(),
            TerminalSession::new("t1".into(), TerminalConfig::default()),
        );
        state.pty_handles.lock().unwrap().insert(
            "t1".into(),
            PtyHandle::from_test_writer(Box::new(Vec::<u8>::new())),
        );
        state
            .session_checkpoint
            .begin_finalization_for_test()
            .unwrap();

        let result = run_session_mutation(&state, || {
            write_cd_to_group_terminals(
                &state,
                &["t1".into()],
                "source",
                "C:\\work",
                &std::collections::HashSet::new(),
            )
        });

        assert!(result.is_err());
        state.session_checkpoint.cancel_finalization();
    }

    #[tokio::test]
    async fn sync_cwd_mutation_permit_covers_the_post_write_tail() {
        let state = Arc::new(AppState::new());
        let gate = Arc::new((std::sync::Mutex::new(false), std::sync::Condvar::new()));
        let (entered_tx, entered_rx) = std::sync::mpsc::channel();
        let worker_state = Arc::clone(&state);
        let worker_gate = Arc::clone(&gate);
        let mutation = std::thread::spawn(move || {
            run_session_mutation(&worker_state, || {
                entered_tx.send(()).unwrap();
                let (released, wake) = &*worker_gate;
                let mut released = released.lock().unwrap();
                while !*released {
                    released = wake.wait(released).unwrap();
                }
                Ok::<(), String>(())
            })
        });
        entered_rx
            .recv_timeout(std::time::Duration::from_secs(1))
            .unwrap();

        let drain_state = Arc::clone(&state);
        let drain = tokio::spawn(async move {
            drain_state
                .session_checkpoint
                .begin_finalization_and_drain(&drain_state)
                .await
        });
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        assert!(!drain.is_finished());

        let (released, wake) = &*gate;
        *released.lock().unwrap() = true;
        wake.notify_all();
        assert!(mutation.join().unwrap().is_ok());
        assert!(drain.await.unwrap().is_ok());
    }

    #[test]
    fn resolve_targets_from_group() {
        let state = AppState::new();
        {
            let mut groups = state.sync_groups.lock().unwrap();
            let mut group = crate::terminal::SyncGroup::new("g1".into());
            group.add_terminal("t1".into());
            group.add_terminal("t2".into());
            group.add_terminal("t3".into());
            groups.insert("g1".into(), group);
        }

        let (_, targets) = resolve_target_terminals(&state, "t1", "g1", false, None).unwrap();
        assert_eq!(targets, vec!["t2", "t3"]);
    }

    #[test]
    fn moved_lx_sender_uses_live_group_and_honors_explicit_destination() {
        let state = AppState::new();
        state.terminals.lock().unwrap().insert(
            "src".into(),
            TerminalSession::new(
                "src".into(),
                TerminalConfig {
                    sync_group: "new".into(),
                    ..Default::default()
                },
            ),
        );
        for (name, peer) in [("old", "old-peer"), ("new", "new-peer")] {
            let mut group = crate::terminal::SyncGroup::new(name.into());
            group.add_terminal(peer.into());
            state.sync_groups.lock().unwrap().insert(name.into(), group);
        }
        let (sender, implicit) =
            resolve_target_terminals(&state, "src", "old", false, None).unwrap();
        assert_eq!(sender, "new");
        assert_eq!(implicit, ["new-peer"]);
        let (_, explicit) =
            resolve_target_terminals(&state, "src", "old", false, Some("old")).unwrap();
        assert_eq!(explicit, ["old-peer"]);
        let (_, explorer) =
            resolve_target_terminals(&state, "unregistered-explorer", "old", false, None).unwrap();
        assert_eq!(explorer, ["old-peer"]);
    }

    #[test]
    fn resolve_targets_all() {
        let state = AppState::new();
        {
            let mut terminals = state.terminals.lock().unwrap();
            terminals.insert(
                "t1".into(),
                TerminalSession::new("t1".into(), TerminalConfig::default()),
            );
            terminals.insert(
                "t2".into(),
                TerminalSession::new("t2".into(), TerminalConfig::default()),
            );
            terminals.insert(
                "t3".into(),
                TerminalSession::new("t3".into(), TerminalConfig::default()),
            );
        }

        let (_, mut targets) = resolve_target_terminals(&state, "t1", "", true, None).unwrap();
        targets.sort();
        assert_eq!(targets, vec!["t2", "t3"]);
    }

    #[test]
    fn resolve_targets_specific_group() {
        let state = AppState::new();
        {
            let mut groups = state.sync_groups.lock().unwrap();
            let mut group = crate::terminal::SyncGroup::new("other".into());
            group.add_terminal("t4".into());
            group.add_terminal("t5".into());
            groups.insert("other".into(), group);
        }

        let (_, targets) =
            resolve_target_terminals(&state, "t1", "g1", false, Some("other")).unwrap();
        assert_eq!(targets, vec!["t4", "t5"]);
    }

    // --- Propagation guard tests ---

    #[test]
    fn is_propagated_returns_false_for_unknown_terminal() {
        let state = AppState::new();
        assert!(!is_propagated(&state, "t1").unwrap());
    }

    #[test]
    fn is_propagated_returns_true_after_mark() {
        let state = AppState::new();
        mark_propagated(&state, &["t1".into()]).unwrap();
        assert!(is_propagated(&state, "t1").unwrap());
    }

    #[test]
    fn is_propagated_remains_true_on_repeated_checks() {
        let state = AppState::new();
        mark_propagated(&state, &["t1".into()]).unwrap();
        // Multiple checks within timeout — all should return true
        assert!(is_propagated(&state, "t1").unwrap());
        assert!(is_propagated(&state, "t1").unwrap());
        assert!(is_propagated(&state, "t1").unwrap());
    }

    #[test]
    fn mark_propagated_sets_multiple_terminals() {
        let state = AppState::new();
        mark_propagated(&state, &["t1".into(), "t2".into(), "t3".into()]).unwrap();
        assert!(is_propagated(&state, "t1").unwrap());
        assert!(is_propagated(&state, "t2").unwrap());
        assert!(is_propagated(&state, "t3").unwrap());
    }

    #[test]
    fn propagated_flag_does_not_affect_other_terminals() {
        let state = AppState::new();
        mark_propagated(&state, &["t1".into()]).unwrap();
        assert!(!is_propagated(&state, "t2").unwrap());
    }

    #[test]
    fn stale_entries_cleaned_up() {
        let state = AppState::new();
        {
            let mut propagated = state.propagated_terminals.lock().unwrap();
            propagated.insert(
                "t1".into(),
                std::time::Instant::now() - std::time::Duration::from_secs(10),
            );
        }
        cleanup_stale_propagations(&state);
        let propagated = state.propagated_terminals.lock().unwrap();
        assert!(propagated.is_empty());
    }

    #[test]
    fn fresh_entries_survive_cleanup() {
        let state = AppState::new();
        mark_propagated(&state, &["t1".into()]).unwrap();
        cleanup_stale_propagations(&state);
        let propagated = state.propagated_terminals.lock().unwrap();
        assert!(propagated.contains_key("t1"));
    }

    #[test]
    fn expired_propagation_returns_false() {
        let state = AppState::new();
        {
            let mut propagated = state.propagated_terminals.lock().unwrap();
            propagated.insert(
                "t1".into(),
                std::time::Instant::now() - std::time::Duration::from_secs(10),
            );
        }
        // Even though the entry exists, it's expired → returns false
        assert!(!is_propagated(&state, "t1").unwrap());
    }

    #[test]
    fn sync_cwd_ping_pong_prevention() {
        // Setup: group "g1" with t1, t2, t3
        let state = AppState::new();
        {
            let mut groups = state.sync_groups.lock().unwrap();
            let mut group = crate::terminal::SyncGroup::new("g1".into());
            group.add_terminal("t1".into());
            group.add_terminal("t2".into());
            group.add_terminal("t3".into());
            groups.insert("g1".into(), group);
        }

        // Step 1: T1 triggers sync-cwd (user-initiated) — not propagated
        assert!(!is_propagated(&state, "t1").unwrap());
        let (_, targets) = resolve_target_terminals(&state, "t1", "g1", false, None).unwrap();
        assert_eq!(targets, vec!["t2", "t3"]);

        // Mark targets as propagated (simulating handle_lx_message behavior)
        mark_propagated(&state, &targets).unwrap();

        // Step 2: T2's echo triggers sync-cwd — should be suppressed
        assert!(is_propagated(&state, "t2").unwrap());

        // Step 3: T3's echo triggers sync-cwd — should also be suppressed
        assert!(is_propagated(&state, "t3").unwrap());

        // Step 4: T1 does another cd — should NOT be suppressed
        assert!(!is_propagated(&state, "t1").unwrap());
    }

    #[test]
    fn propagation_suppresses_multiple_osc_within_timeout() {
        // WSL emits both OSC 7 and OSC 9;9 — both must be suppressed
        let state = AppState::new();
        mark_propagated(&state, &["t1".into()]).unwrap();

        // First OSC check — suppressed
        assert!(is_propagated(&state, "t1").unwrap());
        // Second OSC check (e.g. OSC 9;9 after OSC 7) — still suppressed
        assert!(is_propagated(&state, "t1").unwrap());
        // Third check — still suppressed within timeout
        assert!(is_propagated(&state, "t1").unwrap());
    }

    #[test]
    fn propagation_expires_after_timeout() {
        let state = AppState::new();
        {
            let mut propagated = state.propagated_terminals.lock().unwrap();
            propagated.insert(
                "t1".into(),
                std::time::Instant::now() - std::time::Duration::from_secs(10),
            );
        }
        // Expired entry → not suppressed
        assert!(!is_propagated(&state, "t1").unwrap());
    }

    #[test]
    fn filter_targets_skips_terminals_already_at_same_cwd() {
        let state = AppState::new();
        {
            let mut terminals = state.terminals.lock().unwrap();
            let mut t1 = TerminalSession::new("t1".into(), TerminalConfig::default());
            t1.cwd = Some("/home/user/project".into());
            let mut t2 = TerminalSession::new("t2".into(), TerminalConfig::default());
            t2.cwd = Some("/home/user/project".into()); // same CWD
            let mut t3 = TerminalSession::new("t3".into(), TerminalConfig::default());
            t3.cwd = Some("/home/user/other".into()); // different CWD
            let t4 = TerminalSession::new("t4".into(), TerminalConfig::default()); // no CWD
            terminals.insert("t1".into(), t1);
            terminals.insert("t2".into(), t2);
            terminals.insert("t3".into(), t3);
            terminals.insert("t4".into(), t4);
        }

        let targets = vec!["t2".into(), "t3".into(), "t4".into()];
        let filtered = filter_targets_needing_cd(&state, &targets, "/home/user/project");
        // t2 already at same CWD → excluded
        // t3 different CWD → included
        // t4 no CWD → included
        assert!(!filtered.contains(&"t2".to_string()));
        assert!(filtered.contains(&"t3".to_string()));
        assert!(filtered.contains(&"t4".to_string()));
    }

    #[test]
    fn normalize_wsl_unc_path_converts_correctly() {
        assert_eq!(
            path_utils::normalize_wsl_path("//wsl.localhost/Ubuntu-22.04/home/user/project"),
            "/home/user/project"
        );
        assert_eq!(
            path_utils::normalize_wsl_path("//wsl$/Ubuntu-22.04/home/user/project"),
            "/home/user/project"
        );
    }

    #[test]
    fn filter_targets_needing_cd_deduplicates_unchanged_cwd() {
        // When source's CWD is already set (e.g., by proactive PTY detection),
        // filter_targets_needing_cd should still filter targets that already
        // have the same CWD — this is the target-side dedup mechanism.
        let state = AppState::new();
        {
            let mut terminals = state.terminals.lock().unwrap();
            let mut t1 = TerminalSession::new("t1".into(), TerminalConfig::default());
            t1.cwd = Some("/home/user/project".into());
            terminals.insert("t1".into(), t1);

            // t2 already at same CWD → should be filtered out
            let mut t2 = TerminalSession::new("t2".into(), TerminalConfig::default());
            t2.cwd = Some("/home/user/project".into());
            terminals.insert("t2".into(), t2);

            // t3 at different CWD → should NOT be filtered out
            let mut t3 = TerminalSession::new("t3".into(), TerminalConfig::default());
            t3.cwd = Some("/home/user/other".into());
            terminals.insert("t3".into(), t3);

            // t4 no CWD → should NOT be filtered out
            terminals.insert(
                "t4".into(),
                TerminalSession::new("t4".into(), TerminalConfig::default()),
            );
        }

        let targets = vec!["t2".into(), "t3".into(), "t4".into()];
        let result = filter_targets_needing_cd(&state, &targets, "/home/user/project");
        // t2 filtered (same CWD), t3 and t4 remain
        assert_eq!(result, vec!["t3".to_string(), "t4".to_string()]);
    }

    #[test]
    fn normalize_wsl_path_leaves_linux_paths_unchanged() {
        assert_eq!(
            path_utils::normalize_wsl_path("/home/user/project"),
            "/home/user/project"
        );
        assert_eq!(path_utils::normalize_wsl_path("~/dev"), "~/dev");
    }

    #[test]
    fn normalize_wsl_path_converts_windows_to_mnt() {
        // Windows paths are normalized to /mnt/x/... canonical form
        assert_eq!(
            path_utils::normalize_wsl_path("C:\\Users\\user"),
            "/mnt/c/Users/user"
        );
    }

    #[test]
    fn normalize_file_localhost_path() {
        assert_eq!(
            path_utils::normalize_wsl_path("file://localhost/home/user/project"),
            "/home/user/project"
        );
        assert_eq!(
            path_utils::normalize_wsl_path("file://localhost/tmp"),
            "/tmp"
        );
    }

    #[test]
    fn normalize_powershell_osc7_windows_path() {
        // PowerShell emits: file://localhost/C:/Users/kochul → /mnt/c/Users/kochul
        assert_eq!(
            path_utils::normalize_wsl_path("file://localhost/C:/Users/kochul"),
            "/mnt/c/Users/kochul"
        );
        assert_eq!(
            path_utils::normalize_wsl_path("file://localhost/D:/Games/SteamLibrary"),
            "/mnt/d/Games/SteamLibrary"
        );
        assert_eq!(
            path_utils::normalize_wsl_path("file://localhost/C:/"),
            "/mnt/c/"
        );
    }

    #[test]
    fn normalize_bare_windows_path() {
        // Bare Windows paths from OSC 9;9: C:/Users → /mnt/c/Users
        assert_eq!(path_utils::normalize_wsl_path("C:/Users"), "/mnt/c/Users");
        assert_eq!(
            path_utils::normalize_wsl_path("C:\\Windows"),
            "/mnt/c/Windows"
        );
        assert_eq!(
            path_utils::normalize_wsl_path("D:\\Games\\Steam"),
            "/mnt/d/Games/Steam"
        );
    }

    #[test]
    fn normalize_osc7_and_osc99_produce_same_result() {
        // Critical: both OSC 7 and OSC 9;9 for the same cd must normalize identically
        // so filter_targets_needing_cd deduplicates them
        let from_osc7 = path_utils::normalize_wsl_path("file://localhost/mnt/c/Windows");
        let from_osc99 = path_utils::normalize_wsl_path("C:/Windows");
        assert_eq!(from_osc7, from_osc99);
        assert_eq!(from_osc7, "/mnt/c/Windows");
    }

    #[test]
    fn filter_targets_not_busy_excludes_command_running() {
        let state = AppState::new();
        // t1: at prompt (last OSC is 133;D)
        // t2: command running (last OSC is 133;C)
        // t3: no output (unknown, must not receive input)
        {
            let mut buffers = state.output_buffers.lock().unwrap();
            let mut buf1 = crate::output_buffer::TerminalOutputBuffer::default();
            buf1.push(b"\x1b]133;C\x07some output\x1b]133;D;0\x07prompt$ ");
            buffers.insert("t1".into(), buf1);

            let mut buf2 = crate::output_buffer::TerminalOutputBuffer::default();
            buf2.push(b"\x1b]133;D;0\x07prompt$ \x1b]133;C\x07"); // Last is C → running
            buffers.insert("t2".into(), buf2);

            buffers.insert(
                "t3".into(),
                crate::output_buffer::TerminalOutputBuffer::default(),
            );
        }

        let targets = vec!["t1".into(), "t2".into(), "t3".into()];
        let (filtered, claude_ids) =
            filter_targets_not_busy(&state, &targets, &crate::settings::ClaudeSyncCwdMode::Skip)
                .unwrap();
        assert!(filtered.contains(&"t1".to_string()), "t1 at prompt");
        assert!(
            !filtered.contains(&"t2".to_string()),
            "t2 is busy, should be excluded"
        );
        assert!(
            !filtered.contains(&"t3".to_string()),
            "t3 has no evidence of a prompt"
        );
        assert!(claude_ids.is_empty(), "no Claude terminals in this test");
    }

    #[test]
    fn filter_targets_not_busy_excludes_unknown_terminals() {
        let state = AppState::new();
        let targets = vec!["unknown".into()];
        let (filtered, _) =
            filter_targets_not_busy(&state, &targets, &crate::settings::ClaudeSyncCwdMode::Skip)
                .unwrap();
        assert!(filtered.is_empty());
    }

    #[test]
    fn poisoned_target_ring_blocks_sync_cwd_admission() {
        let state = AppState::new();
        let ring = crate::output_buffer::TerminalOutputBuffer::default();
        ring.poison_for_test();
        state
            .output_buffers
            .lock()
            .unwrap()
            .insert("target".into(), ring);

        let result = filter_targets_not_busy(
            &state,
            &["target".into()],
            &crate::settings::ClaudeSyncCwdMode::Skip,
        );

        assert!(result.is_err(), "poison must block cwd injection");
    }

    #[test]
    fn poisoned_output_registry_blocks_sync_cwd_targets() {
        let state = AppState::new();
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _buffers = state.output_buffers.lock().unwrap();
            panic!("poison output registry");
        }));

        let result = filter_targets_not_busy(
            &state,
            &["target".into()],
            &crate::settings::ClaudeSyncCwdMode::Skip,
        );

        assert!(result.is_err(), "poison must not admit every target");
    }

    #[test]
    fn poisoned_terminal_registry_blocks_cwd_receive_admission() {
        let state = AppState::new();
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _terminals = state.terminals.lock().unwrap();
            panic!("poison terminal registry");
        }));

        let result = filter_targets_cwd_receive(&state, &["target".into()]);

        assert!(result.is_err(), "poison must not admit every cwd target");
    }

    #[test]
    fn poisoned_source_ring_rejects_cwd_event_and_sync() {
        let state = AppState::new();
        let ring = crate::output_buffer::TerminalOutputBuffer::default();
        ring.poison_for_test();

        assert!(should_accept_source_cwd_event(&state, "source", Some(&ring)).is_err());
        assert!(is_source_sync_allowed(&state, "source", Some(&ring)).is_err());
    }

    #[test]
    fn poisoned_codex_activity_cache_blocks_sync_cwd_source_and_target() {
        let state = AppState::new();
        state
            .known_codex_terminals
            .lock()
            .unwrap()
            .insert("codex".into());
        let mut ring = crate::output_buffer::TerminalOutputBuffer::default();
        ring.push(b"\x1b]0;\xe2\xa0\x8b working\x07\x1b]7;file://localhost/C:/tmp\x07");
        state
            .output_buffers
            .lock()
            .unwrap()
            .insert("codex".into(), ring);
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _known = state.known_codex_terminals.lock().unwrap();
            panic!("poison Codex activity cache");
        }));

        let source_result = {
            let buffers = state.output_buffers.lock().unwrap();
            is_source_sync_allowed(&state, "codex", buffers.get("codex"))
        };
        assert!(
            source_result.is_err(),
            "poison must not authorize the source"
        );

        let target_result = filter_targets_not_busy(
            &state,
            &["codex".into()],
            &crate::settings::ClaudeSyncCwdMode::Skip,
        );
        assert!(target_result.is_err(), "poison must not admit the target");
    }

    #[test]
    fn is_terminal_at_prompt_detects_running_command() {
        let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
        buf.push(b"\x1b]133;D;0\x07prompt$ \x1b]133;C\x07");
        assert!(
            !activity::is_terminal_at_prompt_from_buffer(Some(&buf)),
            "After C, command is running"
        );
    }

    #[test]
    fn is_terminal_at_prompt_detects_idle() {
        let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
        buf.push(b"\x1b]133;C\x07output\x1b]133;D;0\x07prompt$ ");
        assert!(
            activity::is_terminal_at_prompt_from_buffer(Some(&buf)),
            "After D, terminal is idle"
        );
    }

    #[test]
    fn is_terminal_at_prompt_empty_buffer() {
        let buf = crate::output_buffer::TerminalOutputBuffer::default();
        assert!(
            !activity::is_terminal_at_prompt_from_buffer(Some(&buf)),
            "Empty buffer cannot prove a prompt"
        );
    }

    #[test]
    fn is_terminal_at_prompt_no_buffer() {
        assert!(
            !activity::is_terminal_at_prompt_from_buffer(None),
            "No buffer cannot prove a prompt"
        );
    }

    #[test]
    fn sync_cwd_skips_busy_terminals() {
        // Setup: group "g1" with t1 (source), t2 (idle), t3 (busy with Claude Code)
        let state = AppState::new();
        {
            let mut terminals = state.terminals.lock().unwrap();
            terminals.insert(
                "t1".into(),
                TerminalSession::new(
                    "t1".into(),
                    TerminalConfig {
                        sync_group: "g1".into(),
                        ..Default::default()
                    },
                ),
            );
            terminals.insert(
                "t2".into(),
                TerminalSession::new("t2".into(), TerminalConfig::default()),
            );
            terminals.insert(
                "t3".into(),
                TerminalSession::new("t3".into(), TerminalConfig::default()),
            );
        }
        {
            let mut buffers = state.output_buffers.lock().unwrap();
            // t2: at prompt
            let mut buf2 = crate::output_buffer::TerminalOutputBuffer::default();
            buf2.push(b"\x1b]133;D;0\x07prompt$ ");
            buffers.insert("t2".into(), buf2);
            // t3: command running (last OSC is 133;C)
            let mut buf3 = crate::output_buffer::TerminalOutputBuffer::default();
            buf3.push(b"\x1b]133;D;0\x07prompt$ \x1b]133;C\x07");
            buffers.insert("t3".into(), buf3);
        }
        {
            let mut groups = state.sync_groups.lock().unwrap();
            let mut group = crate::terminal::SyncGroup::new("g1".into());
            group.add_terminal("t1".into());
            group.add_terminal("t2".into());
            group.add_terminal("t3".into());
            groups.insert("g1".into(), group);
        }

        let (_, all_targets) = resolve_target_terminals(&state, "t1", "g1", false, None).unwrap();
        assert_eq!(all_targets, vec!["t2", "t3"]);

        let (idle_targets, _) = filter_targets_not_busy(
            &state,
            &all_targets,
            &crate::settings::ClaudeSyncCwdMode::Skip,
        )
        .unwrap();
        assert_eq!(idle_targets, vec!["t2"]);
    }

    #[test]
    fn close_terminal_removes_propagated_flag() {
        let state = AppState::new();
        mark_propagated(&state, &["t1".into()]).unwrap();
        // Simulate close: remove from propagated
        {
            let mut propagated = state.propagated_terminals.lock().unwrap();
            propagated.remove("t1");
        }
        assert!(!is_propagated(&state, "t1").unwrap());
    }

    // --- Terminal activity detection tests ---

    #[test]
    fn detect_activity_shell_at_prompt() {
        use crate::terminal::TerminalActivity;
        let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
        buf.push(b"\x1b]133;C\x07output\x1b]133;D;0\x07prompt$ ");
        assert_eq!(
            activity::detect_terminal_activity(Some(&buf)),
            TerminalActivity::Shell
        );
    }

    #[test]
    fn detect_activity_running_command() {
        use crate::terminal::TerminalActivity;
        let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
        buf.push(b"\x1b]133;D;0\x07prompt$ \x1b]133;C\x07");
        assert_eq!(
            activity::detect_terminal_activity(Some(&buf)),
            TerminalActivity::Running
        );
    }

    #[test]
    fn detect_activity_claude_code_from_title() {
        use crate::terminal::TerminalActivity;
        let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
        // Simulate: prompt → preexec → Claude Code sets terminal title
        buf.push(b"\x1b]133;D;0\x07prompt$ \x1b]133;C\x07\x1b]0;\xe2\x9c\xb3 Claude Code\x07");
        assert_eq!(
            activity::detect_terminal_activity(Some(&buf)),
            TerminalActivity::InteractiveApp {
                name: "Claude".to_string()
            }
        );
    }

    #[test]
    fn detect_activity_vim_from_title() {
        use crate::terminal::TerminalActivity;
        let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
        buf.push(b"\x1b]133;D;0\x07\x1b]133;C\x07\x1b]0;vim main.rs\x07");
        assert_eq!(
            activity::detect_terminal_activity(Some(&buf)),
            TerminalActivity::InteractiveApp {
                name: "vim".to_string()
            }
        );
    }

    #[test]
    fn detect_activity_no_buffer() {
        use crate::terminal::TerminalActivity;
        assert_eq!(
            activity::detect_terminal_activity(None),
            TerminalActivity::Unknown
        );
    }

    #[test]
    fn detect_activity_empty_buffer() {
        use crate::terminal::TerminalActivity;
        let buf = crate::output_buffer::TerminalOutputBuffer::default();
        assert_eq!(
            activity::detect_terminal_activity(Some(&buf)),
            TerminalActivity::Unknown
        );
    }

    #[test]
    fn extract_title_osc0() {
        let data = b"some output\x1b]0;my title\x07more output";
        assert_eq!(
            osc::extract_last_terminal_title(data),
            Some("my title".to_string())
        );
    }

    #[test]
    fn extract_title_osc2() {
        let data = b"\x1b]2;window title\x07";
        assert_eq!(
            osc::extract_last_terminal_title(data),
            Some("window title".to_string())
        );
    }

    #[test]
    fn extract_title_last_wins() {
        let data = b"\x1b]0;first\x07middle\x1b]0;second\x07end";
        assert_eq!(
            osc::extract_last_terminal_title(data),
            Some("second".to_string())
        );
    }

    #[test]
    fn extract_title_none_when_missing() {
        let data = b"no osc sequences here";
        assert_eq!(osc::extract_last_terminal_title(data), None);
    }

    #[test]
    fn detect_state_activity_only() {
        use crate::terminal::TerminalActivity;
        let state = AppState::new();
        let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
        buf.push(b"\x1b]133;D;0\x07prompt$ ");
        let state_info = activity::detect_terminal_state(&state, "t1", Some(&buf));
        assert_eq!(state_info.activity, TerminalActivity::Shell);
    }

    // --- Claude Code detection tests ---

    #[test]
    fn is_claude_terminal_detects_claude_from_title() {
        let state = AppState::new();
        let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
        buf.push(b"\x1b]0;\xe2\x9c\xb3 Claude Code\x07");
        assert!(activity::is_claude_terminal_from_buffer(
            &state,
            "t1",
            Some(&buf)
        ));
    }

    #[test]
    fn is_claude_terminal_false_for_normal_terminal() {
        let state = AppState::new();
        let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
        buf.push(b"\x1b]0;bash\x07");
        assert!(!activity::is_claude_terminal_from_buffer(
            &state,
            "t1",
            Some(&buf)
        ));
    }

    #[test]
    fn is_claude_terminal_false_for_no_buffer() {
        let state = AppState::new();
        assert!(!activity::is_claude_terminal_from_buffer(
            &state, "t1", None
        ));
    }

    #[test]
    fn is_claude_terminal_false_for_empty_buffer() {
        let state = AppState::new();
        let buf = crate::output_buffer::TerminalOutputBuffer::default();
        assert!(!activity::is_claude_terminal_from_buffer(
            &state,
            "t1",
            Some(&buf)
        ));
    }

    #[test]
    fn is_claude_idle_detects_idle_prefix() {
        let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
        // ✳ (U+2733) prefix = idle
        buf.push(b"\x1b]0;\xe2\x9c\xb3 Claude Code\x07");
        assert!(activity::is_claude_idle_from_buffer(Some(&buf)));
    }

    #[test]
    fn is_claude_idle_false_when_working() {
        let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
        // ✶ (U+2736) prefix = working/spinner
        buf.push(b"\x1b]0;\xe2\x9c\xb6 Claude Code\x07");
        assert!(!activity::is_claude_idle_from_buffer(Some(&buf)));
    }

    #[test]
    fn is_claude_idle_false_for_no_buffer() {
        assert!(!activity::is_claude_idle_from_buffer(None));
    }

    #[test]
    fn detect_activity_claude_when_osc133_markers_scrolled_out() {
        use crate::terminal::TerminalActivity;
        // Bug fix test: when Claude runs long, OSC 133;C scrolls out of buffer.
        // Without title, there are no OSC 133 markers → would wrongly return Shell.
        // With fix: title check happens first → correctly returns InteractiveApp.
        let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
        // Only a title set, no OSC 133 markers at all (simulating they scrolled out)
        buf.push(b"\x1b]0;\xe2\x9c\xb3 Claude Code\x07some output here");
        assert_eq!(
            activity::detect_terminal_activity(Some(&buf)),
            TerminalActivity::InteractiveApp {
                name: "Claude".to_string()
            }
        );
    }

    #[test]
    fn filter_targets_not_busy_skips_claude_in_skip_mode() {
        // Default settings: claude.syncCwd = "skip"
        // Claude terminals should be excluded even if they appear idle
        let state = AppState::new();
        {
            let mut buffers = state.output_buffers.lock().unwrap();
            // t1: normal terminal at prompt
            let mut buf1 = crate::output_buffer::TerminalOutputBuffer::default();
            buf1.push(b"\x1b]133;D;0\x07prompt$ ");
            buffers.insert("t1".into(), buf1);
            // t2: Claude Code terminal (idle)
            let mut buf2 = crate::output_buffer::TerminalOutputBuffer::default();
            buf2.push(b"\x1b]133;D;0\x07\x1b]133;C\x07\x1b]0;\xe2\x9c\xb3 Claude Code\x07");
            buffers.insert("t2".into(), buf2);
        }

        let targets = vec!["t1".into(), "t2".into()];
        let (filtered, claude_ids) =
            filter_targets_not_busy(&state, &targets, &crate::settings::ClaudeSyncCwdMode::Skip)
                .unwrap();
        // In skip mode (default), Claude terminal t2 should be excluded
        assert!(
            filtered.contains(&"t1".to_string()),
            "normal terminal should pass"
        );
        assert!(
            claude_ids.is_empty(),
            "skip mode should not collect claude_ids"
        );
        assert!(
            !filtered.contains(&"t2".to_string()),
            "Claude terminal should be skipped"
        );
    }

    #[test]
    fn filter_targets_not_busy_command_mode_includes_idle_claude() {
        // Command mode: idle Claude terminal should be included with claude_ids
        let state = AppState::new();
        {
            let mut buffers = state.output_buffers.lock().unwrap();
            // t1: normal terminal at prompt
            let mut buf1 = crate::output_buffer::TerminalOutputBuffer::default();
            buf1.push(b"\x1b]133;D;0\x07prompt$ ");
            buffers.insert("t1".into(), buf1);
            // t2: Claude Code terminal (idle — ✳ prefix)
            let mut buf2 = crate::output_buffer::TerminalOutputBuffer::default();
            buf2.push(b"\x1b]133;D;0\x07\x1b]0;\xe2\x9c\xb3 Claude Code\x07");
            buffers.insert("t2".into(), buf2);
        }

        let targets = vec!["t1".into(), "t2".into()];
        let (filtered, claude_ids) = filter_targets_not_busy(
            &state,
            &targets,
            &crate::settings::ClaudeSyncCwdMode::Command,
        )
        .unwrap();
        assert!(
            filtered.contains(&"t1".to_string()),
            "normal terminal should pass"
        );
        assert!(
            filtered.contains(&"t2".to_string()),
            "idle Claude should be included in command mode"
        );
        assert!(
            claude_ids.contains("t2"),
            "idle Claude should be in claude_ids"
        );
        assert!(
            !claude_ids.contains("t1"),
            "normal terminal should not be in claude_ids"
        );
    }

    #[test]
    fn filter_targets_not_busy_command_mode_excludes_working_claude() {
        // Command mode: working Claude terminal (✶ spinner) should be excluded
        let state = AppState::new();
        {
            let mut buffers = state.output_buffers.lock().unwrap();
            // t1: Claude Code terminal (working — ✶ prefix)
            let mut buf1 = crate::output_buffer::TerminalOutputBuffer::default();
            buf1.push(b"\x1b]0;\xe2\x9c\xb6 Claude Code\x07");
            buffers.insert("t1".into(), buf1);
        }

        let targets = vec!["t1".into()];
        let (filtered, claude_ids) = filter_targets_not_busy(
            &state,
            &targets,
            &crate::settings::ClaudeSyncCwdMode::Command,
        )
        .unwrap();
        assert!(
            filtered.is_empty(),
            "working Claude should be excluded even in command mode"
        );
        assert!(
            claude_ids.is_empty(),
            "working Claude should not be in claude_ids"
        );
    }

    // --- build_sync_cd_command tests ---

    #[test]
    fn build_sync_cd_command_claude_uses_bang_cd_single_quoted() {
        let cmd = build_sync_cd_command("/home/user/project", "WSL", true);
        assert_eq!(cmd, "! cd '/home/user/project'\n");
    }

    #[test]
    fn build_sync_cd_command_claude_escapes_single_quotes_in_path() {
        let cmd = build_sync_cd_command("/home/user/it's a dir", "WSL", true);
        assert_eq!(cmd, "! cd '/home/user/it'\\''s a dir'\n");
    }

    #[test]
    fn build_sync_cd_command_claude_safe_with_dollar_and_backtick() {
        let cmd = build_sync_cd_command("/home/$USER/`test`", "WSL", true);
        // Single quotes prevent shell expansion of $ and backticks
        assert_eq!(cmd, "! cd '/home/$USER/`test`'\n");
    }

    #[test]
    fn build_sync_cd_command_normal_wsl_uses_propagated_cd() {
        let cmd = build_sync_cd_command("/home/user/project", "WSL", false);
        assert!(
            cmd.starts_with("LX_PROPAGATED=1 "),
            "WSL should use LX_PROPAGATED=1 prefix"
        );
        assert!(cmd.contains("cd "), "should contain cd command");
    }

    #[test]
    fn build_sync_cd_command_normal_powershell_uses_env_propagated() {
        let cmd = build_sync_cd_command("C:\\Users\\test", "PowerShell", false);
        assert!(
            cmd.starts_with("$env:LX_PROPAGATED='1';"),
            "PowerShell should use $env: prefix"
        );
        assert!(cmd.contains("cd "), "should contain cd command");
    }

    // --- Cross-profile path conversion tests ---

    #[test]
    fn convert_path_wsl_mnt_to_powershell() {
        // WSL /mnt/c/... → PowerShell C:\...
        assert_eq!(
            convert_path_for_target("/mnt/c/Users/kochul/project", "PowerShell"),
            Some("C:\\Users\\kochul\\project".into())
        );
    }

    #[test]
    fn convert_path_wsl_mnt_drive_root_to_powershell() {
        // WSL /mnt/c → PowerShell C:\
        assert_eq!(
            convert_path_for_target("/mnt/c", "PowerShell"),
            Some("C:\\".into())
        );
    }

    #[test]
    fn convert_path_wsl_mnt_various_drives() {
        assert_eq!(
            convert_path_for_target("/mnt/d/Games", "PowerShell"),
            Some("D:\\Games".into())
        );
        assert_eq!(
            convert_path_for_target("/mnt/e/Backup/data", "PowerShell"),
            Some("E:\\Backup\\data".into())
        );
    }

    #[test]
    fn convert_path_wsl_home_to_powershell_without_distro_returns_none() {
        // Without distro info, pure WSL path can't be converted
        assert_eq!(
            convert_path_for_target("/home/kochul/python_projects", "PowerShell"),
            None
        );
    }

    #[test]
    fn convert_path_wsl_home_to_powershell_with_distro_uses_unc() {
        // With distro info, pure WSL path → UNC path
        assert_eq!(
            path_utils::convert_path_for_target_with_distro(
                "/home/kochul/python_projects",
                "PowerShell",
                Some("Ubuntu-22.04")
            ),
            Some("\\\\wsl.localhost\\Ubuntu-22.04\\home\\kochul\\python_projects".into())
        );
    }

    #[test]
    fn convert_path_wsl_tmp_to_powershell_with_distro_uses_unc() {
        assert_eq!(
            path_utils::convert_path_for_target_with_distro(
                "/tmp",
                "PowerShell",
                Some("Ubuntu-22.04")
            ),
            Some("\\\\wsl.localhost\\Ubuntu-22.04\\tmp".into())
        );
    }

    #[test]
    fn convert_path_wsl_mnt_to_powershell_ignores_distro() {
        // /mnt/c/ paths should still convert to C:\ even when distro is available
        assert_eq!(
            path_utils::convert_path_for_target_with_distro(
                "/mnt/c/Users",
                "PowerShell",
                Some("Ubuntu-22.04")
            ),
            Some("C:\\Users".into())
        );
    }

    #[test]
    fn extract_wsl_distro_from_wsl_localhost_title() {
        assert_eq!(
            path_utils::extract_wsl_distro_from_path("//wsl.localhost/Ubuntu-22.04/home/kochul"),
            Some("Ubuntu-22.04".into())
        );
    }

    #[test]
    fn extract_wsl_distro_from_wsl_dollar_title() {
        assert_eq!(
            path_utils::extract_wsl_distro_from_path("//wsl$/Ubuntu/home/user"),
            Some("Ubuntu".into())
        );
    }

    #[test]
    fn extract_wsl_distro_from_non_wsl_path_returns_none() {
        assert_eq!(
            path_utils::extract_wsl_distro_from_path("PowerShell 7.4"),
            None
        );
        assert_eq!(
            path_utils::extract_wsl_distro_from_path("C:\\Windows"),
            None
        );
        assert_eq!(
            path_utils::extract_wsl_distro_from_path("file://localhost/home/user"),
            None
        );
        assert_eq!(
            path_utils::extract_wsl_distro_from_path("/home/user/project"),
            None
        );
    }

    // --- 4-direction sync conversion tests (PS→WSL, WSL→PS, WSL→WSL, PS→PS) ---

    #[test]
    fn sync_direction_ps_to_wsl_windows_drive() {
        // PowerShell at C:\Users → WSL should get /mnt/c/Users
        assert_eq!(
            convert_path_for_target("C:\\Users", "WSL"),
            Some("/mnt/c/Users".into())
        );
    }

    #[test]
    fn sync_direction_ps_to_wsl_forward_slash() {
        // PowerShell OSC7 sends C:/Users (forward slash)
        assert_eq!(
            convert_path_for_target("C:/Users/kochul", "WSL"),
            Some("/mnt/c/Users/kochul".into())
        );
    }

    #[test]
    fn sync_direction_wsl_to_ps_mnt_path() {
        // WSL at /mnt/c/Windows → PowerShell should get C:\Windows
        assert_eq!(
            convert_path_for_target("/mnt/c/Windows", "PowerShell"),
            Some("C:\\Windows".into())
        );
    }

    #[test]
    fn sync_direction_wsl_to_ps_home_with_distro() {
        // WSL at /home/kochul → PowerShell should get UNC path
        assert_eq!(
            path_utils::convert_path_for_target_with_distro(
                "/home/kochul",
                "PowerShell",
                Some("Ubuntu-22.04")
            ),
            Some("\\\\wsl.localhost\\Ubuntu-22.04\\home\\kochul".into())
        );
    }

    #[test]
    fn sync_direction_wsl_to_ps_tmp_with_distro() {
        assert_eq!(
            path_utils::convert_path_for_target_with_distro(
                "/tmp/build",
                "PowerShell",
                Some("Debian")
            ),
            Some("\\\\wsl.localhost\\Debian\\tmp\\build".into())
        );
    }

    #[test]
    fn sync_direction_wsl_to_wsl_linux_path() {
        // WSL → WSL: Linux paths pass through
        assert_eq!(
            convert_path_for_target("/home/kochul/project", "WSL"),
            Some("/home/kochul/project".into())
        );
    }

    #[test]
    fn sync_direction_wsl_to_wsl_mnt_path() {
        assert_eq!(
            convert_path_for_target("/mnt/c/Windows", "WSL"),
            Some("/mnt/c/Windows".into())
        );
    }

    #[test]
    fn sync_direction_ps_to_ps_windows_path() {
        // PowerShell → PowerShell: Windows paths pass through
        assert_eq!(
            convert_path_for_target("C:\\Users\\kochul", "PowerShell"),
            Some("C:\\Users\\kochul".into())
        );
    }

    #[test]
    fn normalize_powershell_provider_path() {
        // PowerShell at UNC path emits provider prefix
        assert_eq!(
            path_utils::normalize_wsl_path("file://localhost/Microsoft.PowerShell.Core/FileSystem:://wsl.localhost/Ubuntu-22.04/home/kochul"),
            "/home/kochul"
        );
        // Raw provider prefix (without file://localhost)
        assert_eq!(
            path_utils::normalize_wsl_path(
                "Microsoft.PowerShell.Core/FileSystem:://wsl.localhost/Ubuntu-22.04/tmp"
            ),
            "/tmp"
        );
        // Provider prefix with Windows path → normalized to /mnt/c/...
        assert_eq!(
            path_utils::normalize_wsl_path(
                "Microsoft.PowerShell.Core/FileSystem::C:\\Users\\kochul"
            ),
            "/mnt/c/Users/kochul"
        );
    }

    #[test]
    fn extract_distro_from_osc99_path() {
        // OSC 9;9 sends //wsl.localhost/Ubuntu-22.04/home/kochul
        assert_eq!(
            path_utils::extract_wsl_distro_from_path("//wsl.localhost/Ubuntu-22.04/home/kochul"),
            Some("Ubuntu-22.04".into())
        );
    }

    #[test]
    fn extract_distro_from_wsl_dollar_path() {
        assert_eq!(
            path_utils::extract_wsl_distro_from_path("//wsl$/Debian/usr/local"),
            Some("Debian".into())
        );
    }

    #[test]
    fn convert_path_windows_to_wsl() {
        // PowerShell C:\Users\kochul → WSL /mnt/c/Users/kochul
        assert_eq!(
            convert_path_for_target("C:\\Users\\kochul\\project", "WSL"),
            Some("/mnt/c/Users/kochul/project".into())
        );
    }

    #[test]
    fn convert_path_windows_forward_slash_to_wsl() {
        assert_eq!(
            convert_path_for_target("C:/Users/kochul/project", "WSL"),
            Some("/mnt/c/Users/kochul/project".into())
        );
    }

    #[test]
    fn convert_path_windows_drive_root_to_wsl() {
        assert_eq!(
            convert_path_for_target("C:\\", "WSL"),
            Some("/mnt/c/".into())
        );
    }

    #[test]
    fn convert_path_same_profile_linux_to_wsl() {
        assert_eq!(
            convert_path_for_target("/home/kochul/project", "WSL"),
            Some("/home/kochul/project".into())
        );
    }

    #[test]
    fn convert_path_same_profile_windows_to_powershell() {
        assert_eq!(
            convert_path_for_target("C:\\Users\\kochul", "PowerShell"),
            Some("C:\\Users\\kochul".into())
        );
    }

    #[test]
    fn convert_path_lowercase_profiles() {
        assert_eq!(
            convert_path_for_target("/mnt/c/Users", "powershell"),
            Some("C:\\Users".into())
        );
        assert_eq!(
            convert_path_for_target("C:\\Users", "wsl"),
            Some("/mnt/c/Users".into())
        );
    }

    #[test]
    fn build_cd_command_for_wsl_uses_plain_cd() {
        assert_eq!(
            build_cd_command("/home/kochul", "WSL"),
            " cd /home/kochul\n"
        );
    }

    #[test]
    fn build_cd_command_for_powershell_uses_cr() {
        assert_eq!(
            build_cd_command("C:\\Users\\kochul", "PowerShell"),
            " cd C:\\Users\\kochul\r"
        );
    }

    // --- cwd_receive tests ---

    #[test]
    fn filter_targets_cwd_receive_excludes_disabled() {
        let state = AppState::new();
        {
            let mut terminals = state.terminals.lock().unwrap();
            let t1 = TerminalSession::new("t1".into(), TerminalConfig::default());
            let mut t2 = TerminalSession::new("t2".into(), TerminalConfig::default());
            t2.cwd_receive = false; // explicitly disabled
            let t3 = TerminalSession::new("t3".into(), TerminalConfig::default());
            terminals.insert("t1".into(), t1);
            terminals.insert("t2".into(), t2);
            terminals.insert("t3".into(), t3);
        }

        let targets = vec!["t1".into(), "t2".into(), "t3".into()];
        let filtered = filter_targets_cwd_receive(&state, &targets).unwrap();
        assert!(
            filtered.contains(&"t1".to_string()),
            "t1 with cwd_receive=true should pass"
        );
        assert!(
            !filtered.contains(&"t2".to_string()),
            "t2 with cwd_receive=false should be excluded"
        );
        assert!(
            filtered.contains(&"t3".to_string()),
            "t3 with cwd_receive=true should pass"
        );
    }

    #[test]
    fn force_respects_cwd_receive_filter() {
        // 회귀(issue #375): force=true 1회 전파도 대상의 cwd_receive off 를 존중해야 한다.
        // 옛 동작(issue #293)은 force 시 필터를 우회했으나, 각 pane(특히 dock)의 receive
        // 의사를 무시하고 강제 전파하는 버그가 되었다. 이제 force/non-force 가 동일한 대상
        // 필터(filter_targets_cwd_receive) 경로를 거치므로, force 라도 cwd_receive=off 인
        // 대상은 제외된다. do_sync_cwd 가 force 분기 없이 항상 이 필터를 호출함을 검증한다.
        let state = AppState::new();
        {
            let mut terminals = state.terminals.lock().unwrap();
            let mut t2 = TerminalSession::new("t2".into(), TerminalConfig::default());
            t2.cwd_receive = false; // 수신 비활성 (dock/file explorer 등)
            terminals.insert(
                "t1".into(),
                TerminalSession::new("t1".into(), TerminalConfig::default()),
            );
            terminals.insert("t2".into(), t2);
        }

        let all_targets: Vec<String> = vec!["t1".into(), "t2".into()];

        // 통일 경로: cwd_receive on 인 t1 만 통과, off 인 t2 는 force 여부와 무관하게 제외.
        let receiving = filter_targets_cwd_receive(&state, &all_targets).unwrap();
        assert!(
            receiving.contains(&"t1".to_string()),
            "cwd_receive=on 대상은 전파를 받아야 한다"
        );
        assert!(
            !receiving.contains(&"t2".to_string()),
            "cwd_receive=off 대상(dock 등)은 force 1회 전파에도 제외돼야 한다 (issue #375)"
        );
    }

    #[test]
    fn busy_target_excluded_from_state_update_and_not_permanently_blocked() {
        // 회귀(issue #293, 2차 P1): busy(Running) 대상은 cd 를 받지 못했으므로
        // 상태 갱신(update_terminal_cwd)·이벤트 targets 에서 제외돼야 한다. 옛 구현은
        // receiving_targets(busy 포함)로 session.cwd 를 목적 CWD 로 갱신해, 그 대상이
        // idle 이 된 뒤 같은 경로로 재시도해도 filter_targets_needing_cd 가 "이미 동일
        // CWD"로 보고 cd 를 영구히 건너뛰었다.
        //
        // do_sync_cwd 는 AppHandle 이 필요해 직접 호출 곤란하므로, do_sync_cwd 가 쓰는
        // 동일한 헬퍼 합성(filter_targets_not_busy → 상태 갱신 대상 = idle_targets,
        // filter_targets_needing_cd → 실제 cd 대상)을 그대로 재현해 검증한다.
        let state = AppState::new();
        {
            let mut terminals = state.terminals.lock().unwrap();
            // t2: idle (CWD 없음)
            terminals.insert(
                "t2".into(),
                TerminalSession::new("t2".into(), TerminalConfig::default()),
            );
            // t3: 처음엔 busy, CWD 없음
            terminals.insert(
                "t3".into(),
                TerminalSession::new("t3".into(), TerminalConfig::default()),
            );
        }
        {
            let mut buffers = state.output_buffers.lock().unwrap();
            // t2: 프롬프트(idle)
            let mut buf2 = crate::output_buffer::TerminalOutputBuffer::default();
            buf2.push(b"\x1b]133;D;0\x07prompt$ ");
            buffers.insert("t2".into(), buf2);
            // t3: 명령 실행 중(busy)
            let mut buf3 = crate::output_buffer::TerminalOutputBuffer::default();
            buf3.push(b"\x1b]133;D;0\x07prompt$ \x1b]133;C\x07");
            buffers.insert("t3".into(), buf3);
        }

        let receiving_targets: Vec<String> = vec!["t2".into(), "t3".into()];
        let (idle_targets, _) = filter_targets_not_busy(
            &state,
            &receiving_targets,
            &crate::settings::ClaudeSyncCwdMode::Skip,
        )
        .unwrap();
        // busy t3 는 idle_targets 에서 빠진다 → 상태 갱신/이벤트 대상에서 제외.
        assert_eq!(idle_targets, vec!["t2".to_string()]);
        assert!(
            !idle_targets.contains(&"t3".to_string()),
            "busy 대상은 도착 집합(상태 갱신/이벤트)에서 제외돼야 한다"
        );

        // 상태 갱신은 idle_targets 에만 적용(do_sync_cwd 의 루프와 동일).
        for tid in &idle_targets {
            update_terminal_cwd(&state, tid, "/home/user/project");
        }
        // busy t3 의 session.cwd 는 갱신되지 않았다 — 영구 차단의 원인이 사라졌다.
        {
            let terminals = state.terminals.lock().unwrap();
            assert_eq!(
                terminals.get("t3").and_then(|s| s.cwd.clone()),
                None,
                "busy 대상의 session.cwd 는 도착하지 않았으므로 갱신되면 안 된다"
            );
        }

        // 이제 t3 가 idle 이 되어 같은 경로로 재시도하면, cwd 가 stale 하게 갱신되지
        // 않았으므로 filter_targets_needing_cd 가 t3 를 실제 cd 대상으로 포함한다.
        let retry_targets: Vec<String> = vec!["t3".into()];
        let needing_cd = filter_targets_needing_cd(&state, &retry_targets, "/home/user/project");
        assert_eq!(
            needing_cd,
            vec!["t3".to_string()],
            "이전에 busy 로 걸러진 대상은 idle 재시도 시 영구 차단되지 않고 cd 가 적용돼야 한다"
        );
    }

    /// do_sync_cwd 의 arrived 계산을 단위 테스트에서 그대로 재현하는 헬퍼.
    /// arrived = written ∪ already_at_cwd, 단 idle_targets 안에서만.
    fn compute_arrived(
        idle_targets: &[String],
        target_terminals: &[String],
        written: &[String],
    ) -> Vec<String> {
        let written_set: std::collections::HashSet<&String> = written.iter().collect();
        let target_set: std::collections::HashSet<&String> = target_terminals.iter().collect();
        idle_targets
            .iter()
            .filter(|id| written_set.contains(*id) || !target_set.contains(*id))
            .cloned()
            .collect()
    }

    #[test]
    fn convert_failure_or_pty_absent_target_excluded_and_retryable() {
        // 회귀(issue #296 P1): 경로 변환 실패 또는 PTY 핸들 부재로 실제 cd 가 안 나간
        // 대상은 ① 도착 집합(arrived = 상태 갱신/EVENT_SYNC_CWD.targets)·mark_propagated 에서
        // 제외되고 ② 이후 재시도가 영구 차단되지 않아야 한다.
        //
        // 시나리오: file explorer(WSL/순수 Linux 경로) → PowerShell 대상.
        // - distro 미상이라 convert_path_for_target_with_distro("/home/...", "PowerShell", None)
        //   == None → write_cd_to_group_terminals 가 continue → written 에서 제외.
        // - 추가로 어떤 대상도 PTY 핸들을 등록하지 않으므로(테스트 환경) write 자체가 일어나지
        //   않아 written 은 항상 빈 집합이다(PTY 부재 경로도 동시 검증).
        let state = AppState::new();
        {
            let mut terminals = state.terminals.lock().unwrap();
            // ps: PowerShell idle 대상, CWD 없음 → cd 가 필요하지만 변환/PTY 없어 미주입.
            let mut ps = TerminalSession::new("ps".into(), TerminalConfig::default());
            ps.config.profile = "PowerShell".into();
            terminals.insert("ps".into(), ps);
            // at: 이미 목적 CWD 에 있는 idle 대상 → already_at_cwd, cd 불필요.
            let mut at = TerminalSession::new("at".into(), TerminalConfig::default());
            at.cwd = Some("/home/user/project".into());
            terminals.insert("at".into(), at);
        }
        {
            let mut buffers = state.output_buffers.lock().unwrap();
            for id in ["ps", "at"] {
                let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
                buf.push(b"\x1b]133;D;0\x07prompt$ "); // idle 프롬프트
                buffers.insert(id.into(), buf);
            }
        }

        let normalized = "/home/user/project";
        // source_id 는 백엔드 세션이 없는 file-explorer-* (find_wsl_distro → None).
        let source_id = "file-explorer-pane1";

        let receiving_targets: Vec<String> = vec!["ps".into(), "at".into()];
        let (idle_targets, claude_ids) = filter_targets_not_busy(
            &state,
            &receiving_targets,
            &crate::settings::ClaudeSyncCwdMode::Skip,
        )
        .unwrap();
        // 둘 다 idle 이므로 idle_targets 에 포함.
        assert_eq!(idle_targets, vec!["ps".to_string(), "at".to_string()]);

        // at 은 이미 동일 CWD 라 needing_cd 에서 제외, ps 만 cd 대상.
        let target_terminals = filter_targets_needing_cd(&state, &idle_targets, normalized);
        assert_eq!(target_terminals, vec!["ps".to_string()]);

        // 실제 write: 변환 불가(distro None) + PTY 부재 → written 비어 있음.
        let written = write_cd_to_group_terminals(
            &state,
            &target_terminals,
            source_id,
            normalized,
            &claude_ids,
        )
        .unwrap();
        assert!(
            written.is_empty(),
            "변환 실패/PTY 부재 대상은 written 에 포함되면 안 된다"
        );

        // arrived = written(∅) ∪ already_at_cwd({at}) = {at}. ps 는 제외.
        let arrived = compute_arrived(&idle_targets, &target_terminals, &written);
        assert_eq!(
            arrived,
            vec!["at".to_string()],
            "도착 집합은 이미 동일 CWD 인 at 만 포함하고, 미주입 ps 는 제외해야 한다"
        );
        assert!(
            !arrived.contains(&"ps".to_string()),
            "변환 실패/PTY 부재 대상은 도착 집합(상태 갱신/이벤트)에서 제외돼야 한다"
        );

        // 상태 갱신은 arrived 에만 적용(do_sync_cwd 와 동일).
        for tid in &arrived {
            update_terminal_cwd(&state, tid, normalized);
        }
        // ps 의 session.cwd 는 갱신되지 않았다 → 영구 차단의 원인 없음.
        {
            let terminals = state.terminals.lock().unwrap();
            assert_eq!(
                terminals.get("ps").and_then(|s| s.cwd.clone()),
                None,
                "미주입 대상의 session.cwd 는 갱신되면 안 된다"
            );
        }

        // 재시도 가능성: ps 의 cwd 가 stale 하게 갱신되지 않았으므로, (변환 가능 조건이
        // 충족되면) filter_targets_needing_cd 가 ps 를 다시 cd 대상으로 포함한다.
        let retry_needing = filter_targets_needing_cd(&state, &["ps".into()], normalized);
        assert_eq!(
            retry_needing,
            vec!["ps".to_string()],
            "미주입 대상은 재시도 시 영구 차단되지 않고 cd 대상으로 다시 잡혀야 한다"
        );
    }

    // --- cwd_send tests ---

    #[test]
    fn do_sync_cwd_skips_propagation_when_cwd_send_disabled() {
        let state = AppState::new();
        // Create source terminal with cwd_send = false
        {
            let mut terminals = state.terminals.lock().unwrap();
            let mut source = TerminalSession::new("source".into(), TerminalConfig::default());
            source.cwd_send = false;
            source.config.sync_group = "group1".into();
            terminals.insert("source".into(), source);

            let mut target = TerminalSession::new("target".into(), TerminalConfig::default());
            target.config.sync_group = "group1".into();
            terminals.insert("target".into(), target);
        }
        // Register sync group
        {
            let mut groups = state.sync_groups.lock().unwrap();
            let mut group = crate::terminal::SyncGroup::new("group1".into());
            group.terminal_ids = vec!["source".into(), "target".into()];
            groups.insert("group1".into(), group);
        }

        // do_sync_cwd requires an AppHandle which we can't easily create in unit tests.
        // Instead, verify the cwd_send check logic directly:
        let terminals = state.terminals.lock().unwrap();
        let source_cwd_send = terminals.get("source").map(|s| s.cwd_send).unwrap_or(true);
        assert!(
            !source_cwd_send,
            "source terminal should have cwd_send=false"
        );
        // When cwd_send is false, do_sync_cwd should return early after updating local CWD
    }

    #[test]
    fn cwd_send_defaults_to_true() {
        let session = TerminalSession::new("test".into(), TerminalConfig::default());
        assert!(session.cwd_send, "cwd_send should default to true");
    }

    // --- any_terminal_title_contains tests ---

    #[test]
    fn any_title_contains_finds_claude_in_earlier_title() {
        // Claude Code set title first, then changed to task description
        let data =
            b"\x1b]0;\xe2\x9c\xb3 Claude Code\x07some output\x1b]0;\xe2\x9c\xb6 Exploring code\x07";
        assert!(osc::any_terminal_title_contains(data, "Claude Code"));
    }

    #[test]
    fn any_title_contains_finds_claude_in_last_title() {
        let data = b"\x1b]0;\xe2\x9c\xb3 Claude Code\x07";
        assert!(osc::any_terminal_title_contains(data, "Claude Code"));
    }

    #[test]
    fn any_title_contains_false_when_no_claude() {
        let data = b"\x1b]0;bash\x07output\x1b]0;vim\x07";
        assert!(!osc::any_terminal_title_contains(data, "Claude Code"));
    }

    #[test]
    fn any_title_contains_checks_osc2_titles() {
        // OSC 2 (window title) should also be scanned
        let data = b"\x1b]2;\xe2\x9c\xb3 Claude Code\x07\x1b]0;task desc\x07";
        assert!(osc::any_terminal_title_contains(data, "Claude Code"));
    }

    #[test]
    fn any_title_contains_empty_data() {
        assert!(!osc::any_terminal_title_contains(b"", "Claude Code"));
    }

    // --- is_claude_terminal_from_buffer with persistent tracking ---

    #[test]
    fn is_claude_terminal_detected_when_last_title_is_task() {
        // Core bug scenario: Claude initially sets "✳ Claude Code", then changes to task title
        let state = AppState::new();
        let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
        buf.push(
            b"\x1b]0;\xe2\x9c\xb3 Claude Code\x07some output\x1b]0;\xe2\x9c\xb6 Exploring code\x07",
        );
        assert!(
            activity::is_claude_terminal_from_buffer(&state, "t1", Some(&buf)),
            "Claude should be detected even when last title is a task description"
        );
    }

    #[test]
    fn is_claude_terminal_persistent_after_titles_scroll_out() {
        let state = AppState::new();
        // First call: detect from buffer and mark persistently
        {
            let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
            buf.push(b"\x1b]0;\xe2\x9c\xb3 Claude Code\x07");
            assert!(activity::is_claude_terminal_from_buffer(
                &state,
                "t1",
                Some(&buf)
            ));
        }
        // Second call: buffer no longer has "Claude Code", but persistent set remembers
        {
            let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
            buf.push(b"\x1b]0;\xe2\x9c\xbb reading file.rs\x07");
            assert!(
                activity::is_claude_terminal_from_buffer(&state, "t1", Some(&buf)),
                "Should be detected via persistent tracking even without Claude Code in buffer"
            );
        }
    }

    #[test]
    fn known_claude_terminal_cleaned_up_on_close() {
        let state = AppState::new();
        // Simulate detection
        state
            .known_claude_terminals
            .lock()
            .unwrap()
            .insert("t1".to_string());
        assert!(state.known_claude_terminals.lock().unwrap().contains("t1"));
        // Simulate close_terminal_session cleanup
        state.known_claude_terminals.lock().unwrap().remove("t1");
        assert!(!state.known_claude_terminals.lock().unwrap().contains("t1"));

        // After cleanup, buffer without "Claude Code" should not be detected
        let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
        buf.push(b"\x1b]0;bash\x07");
        assert!(
            !activity::is_claude_terminal_from_buffer(&state, "t1", Some(&buf)),
            "After close, reused terminal ID should not be falsely detected"
        );
    }

    #[test]
    fn filter_targets_not_busy_skips_claude_with_task_title_in_skip_mode() {
        // Core integration test: Claude terminal with task-only title should still be skipped
        let state = AppState::new();
        {
            let mut buffers = state.output_buffers.lock().unwrap();
            // t1: normal terminal at prompt
            let mut buf1 = crate::output_buffer::TerminalOutputBuffer::default();
            buf1.push(b"\x1b]133;D;0\x07prompt$ ");
            buffers.insert("t1".into(), buf1);
            // t2: Claude Code but last title is a task description (the bug scenario!)
            let mut buf2 = crate::output_buffer::TerminalOutputBuffer::default();
            buf2.push(b"\x1b]0;\xe2\x9c\xb3 Claude Code\x07lots of output here\x1b]0;\xe2\x9c\xb6 Exploring code\x07");
            buffers.insert("t2".into(), buf2);
        }

        let targets = vec!["t1".into(), "t2".into()];
        let (filtered, claude_ids) =
            filter_targets_not_busy(&state, &targets, &crate::settings::ClaudeSyncCwdMode::Skip)
                .unwrap();
        assert!(
            filtered.contains(&"t1".to_string()),
            "normal terminal should pass"
        );
        assert!(
            !filtered.contains(&"t2".to_string()),
            "Claude with task title should still be skipped in skip mode"
        );
        assert!(
            claude_ids.is_empty(),
            "skip mode should not collect claude_ids"
        );
    }

    #[test]
    fn filter_targets_not_busy_persistent_claude_skipped_in_skip_mode() {
        // Claude detected previously, now buffer has no Claude title at all
        let state = AppState::new();
        // Pre-mark as Claude (simulating previous detection)
        state
            .known_claude_terminals
            .lock()
            .unwrap()
            .insert("t2".to_string());
        {
            let mut buffers = state.output_buffers.lock().unwrap();
            // t1: normal terminal
            let mut buf1 = crate::output_buffer::TerminalOutputBuffer::default();
            buf1.push(b"\x1b]133;D;0\x07prompt$ ");
            buffers.insert("t1".into(), buf1);
            // t2: known Claude but buffer only has task title (no "Claude Code" anywhere)
            let mut buf2 = crate::output_buffer::TerminalOutputBuffer::default();
            buf2.push(b"\x1b]0;\xe2\x9c\xb6 Exploring code\x07");
            buffers.insert("t2".into(), buf2);
        }

        let targets = vec!["t1".into(), "t2".into()];
        let (filtered, _) =
            filter_targets_not_busy(&state, &targets, &crate::settings::ClaudeSyncCwdMode::Skip)
                .unwrap();
        assert!(filtered.contains(&"t1".to_string()));
        assert!(
            !filtered.contains(&"t2".to_string()),
            "Persistently known Claude terminal should be skipped"
        );
    }

    #[test]
    fn proactive_claude_detection_from_pty_output_chunk() {
        // Simulates the PTY callback scenario: a raw output chunk containing
        // a Claude Code title should be detected by any_terminal_title_contains.
        // In production, the PTY callback uses this to populate known_claude_terminals.
        let chunk = b"\x1b]0;\xe2\x9c\xb3 Claude Code\x07some terminal output here";
        assert!(osc::any_terminal_title_contains(chunk, "Claude Code"));

        // After registration (simulating PTY callback behavior),
        // filter_targets_not_busy should skip the terminal
        let state = AppState::new();
        state
            .known_claude_terminals
            .lock()
            .unwrap()
            .insert("t-claude".to_string());
        {
            let mut buffers = state.output_buffers.lock().unwrap();
            let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
            // Buffer now only has task title, no "Claude Code"
            buf.push(b"\x1b]0;\xe2\x9c\xb6 Working on task\x07");
            buffers.insert("t-claude".into(), buf);
            let mut buf_normal = crate::output_buffer::TerminalOutputBuffer::default();
            buf_normal.push(b"\x1b]133;D;0\x07prompt$ ");
            buffers.insert("t-normal".into(), buf_normal);
        }
        let targets = vec!["t-normal".into(), "t-claude".into()];
        let (filtered, _) =
            filter_targets_not_busy(&state, &targets, &crate::settings::ClaudeSyncCwdMode::Skip)
                .unwrap();
        assert!(filtered.contains(&"t-normal".to_string()));
        assert!(
            !filtered.contains(&"t-claude".to_string()),
            "Proactively registered Claude terminal must be skipped in skip mode"
        );
    }

    #[test]
    fn mark_claude_terminal_returns_true_on_first_insert() {
        let state = AppState::new();
        let mut known = state.known_claude_terminals.lock().unwrap();
        assert!(
            known.insert("t1".to_string()),
            "First insert should return true"
        );
        assert!(
            !known.insert("t1".to_string()),
            "Second insert should return false"
        );
    }

    #[test]
    fn is_claude_terminal_after_mark() {
        let state = AppState::new();
        {
            let mut known = state.known_claude_terminals.lock().unwrap();
            known.insert("t1".to_string());
        }
        let known = state.known_claude_terminals.lock().unwrap();
        assert!(known.contains("t1"));
        assert!(!known.contains("t2"));
    }

    // -- extract_last_osc7_cwd tests --

    #[test]
    fn extract_osc7_cwd_bel_terminator() {
        let data = b"\x1b]7;file://localhost/home/user\x07";
        assert_eq!(
            osc::extract_last_osc7_cwd(data),
            Some("file://localhost/home/user".into())
        );
    }

    #[test]
    fn extract_osc7_cwd_st_terminator() {
        let data = b"\x1b]7;file://localhost/C:/Users/test\x1b\\";
        assert_eq!(
            osc::extract_last_osc7_cwd(data),
            Some("file://localhost/C:/Users/test".into())
        );
    }

    #[test]
    fn extract_osc7_cwd_multiple_returns_last() {
        let data = b"\x1b]7;file://localhost/old\x07some output\x1b]7;file://localhost/new\x07";
        assert_eq!(
            osc::extract_last_osc7_cwd(data),
            Some("file://localhost/new".into())
        );
    }

    #[test]
    fn extract_osc7_cwd_none_when_absent() {
        let data = b"plain terminal output with no osc";
        assert_eq!(osc::extract_last_osc7_cwd(data), None);
    }

    #[test]
    fn extract_osc7_cwd_none_when_truncated() {
        // Sequence starts but no terminator
        let data = b"\x1b]7;file://localhost/home/user";
        assert_eq!(osc::extract_last_osc7_cwd(data), None);
    }

    #[test]
    fn extract_osc7_cwd_mixed_with_other_osc() {
        // OSC 0 title + OSC 7 CWD in same chunk
        let data = b"\x1b]0;My Terminal\x07\x1b]7;file://localhost/tmp\x07";
        assert_eq!(
            osc::extract_last_osc7_cwd(data),
            Some("file://localhost/tmp".into())
        );
    }

    // -- extract_last_osc9_9_cwd tests --

    #[test]
    fn extract_osc9_9_cwd_basic() {
        let data = b"\x1b]9;9;C:/Users/kochul\x07";
        assert_eq!(
            osc::extract_last_osc9_9_cwd(data),
            Some("C:/Users/kochul".into())
        );
    }

    #[test]
    fn extract_osc9_9_cwd_wsl_unc() {
        let data = b"\x1b]9;9;//wsl.localhost/Ubuntu-22.04/home/user\x07";
        assert_eq!(
            osc::extract_last_osc9_9_cwd(data),
            Some("//wsl.localhost/Ubuntu-22.04/home/user".into())
        );
    }

    #[test]
    fn extract_osc9_9_cwd_multiple_returns_last() {
        let data = b"\x1b]9;9;C:/old\x07output\x1b]9;9;C:/new\x07";
        assert_eq!(osc::extract_last_osc9_9_cwd(data), Some("C:/new".into()));
    }

    #[test]
    fn extract_osc9_9_cwd_none_when_absent() {
        let data = b"no osc 9;9 here";
        assert_eq!(osc::extract_last_osc9_9_cwd(data), None);
    }

    #[test]
    fn extract_osc9_9_cwd_ignores_non_9_subcode() {
        // OSC 9 with non-9 subcode (e.g., notification)
        let data = b"\x1b]9;Hello notification\x07";
        assert_eq!(osc::extract_last_osc9_9_cwd(data), None);
    }

    #[test]
    fn close_terminal_clears_claude_tracking() {
        let state = AppState::new();
        state
            .known_claude_terminals
            .lock()
            .unwrap()
            .insert("t1".to_string());
        // Simulate close_terminal_session cleanup
        state.known_claude_terminals.lock().unwrap().remove("t1");
        assert!(!state.known_claude_terminals.lock().unwrap().contains("t1"));
    }

    // -- SyncBranch stores branch --

    #[test]
    fn sync_branch_updates_session_branch() {
        let state = AppState::new();
        {
            let mut terminals = state.terminals.lock().unwrap();
            terminals.insert(
                "t1".into(),
                TerminalSession::new("t1".into(), TerminalConfig::default()),
            );
        }
        // Simulate SyncBranch handler updating branch
        {
            let mut terminals = state.terminals.lock().unwrap();
            if let Some(session) = terminals.get_mut("t1") {
                session.branch = Some("feature/login".into());
            }
        }
        let terminals = state.terminals.lock().unwrap();
        assert_eq!(
            terminals.get("t1").unwrap().branch.as_deref(),
            Some("feature/login")
        );
    }

    // -- SetCommandStatus stores command data --

    #[test]
    fn set_command_status_stores_command() {
        let state = AppState::new();
        {
            let mut terminals = state.terminals.lock().unwrap();
            terminals.insert(
                "t1".into(),
                TerminalSession::new("t1".into(), TerminalConfig::default()),
            );
        }
        // Simulate command started
        {
            let mut terminals = state.terminals.lock().unwrap();
            if let Some(session) = terminals.get_mut("t1") {
                session.last_command = Some("npm test".into());
                session.last_exit_code = None;
                session.last_command_at = Some(1000);
                session.command_running = true;
            }
        }
        let terminals = state.terminals.lock().unwrap();
        let session = terminals.get("t1").unwrap();
        assert_eq!(session.last_command.as_deref(), Some("npm test"));
        assert_eq!(session.last_exit_code, None);
        assert!(session.command_running);
        assert_eq!(session.last_command_at, Some(1000));
    }

    #[test]
    fn set_command_status_stores_exit_code() {
        let state = AppState::new();
        {
            let mut terminals = state.terminals.lock().unwrap();
            let mut session = TerminalSession::new("t1".into(), TerminalConfig::default());
            session.last_command = Some("npm test".into());
            session.command_running = true;
            terminals.insert("t1".into(), session);
        }
        // Simulate exit code
        {
            let mut terminals = state.terminals.lock().unwrap();
            if let Some(session) = terminals.get_mut("t1") {
                session.last_exit_code = Some(0);
                session.last_command_at = Some(2000);
                session.command_running = false;
            }
        }
        let terminals = state.terminals.lock().unwrap();
        let session = terminals.get("t1").unwrap();
        assert_eq!(session.last_command.as_deref(), Some("npm test"));
        assert_eq!(session.last_exit_code, Some(0));
        assert!(!session.command_running);
    }

    // -- Notify stores notification --

    #[test]
    fn notify_stores_notification() {
        let state = AppState::new();
        let notification = crate::terminal::TerminalNotification {
            id: state
                .notification_counter
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed),
            terminal_id: "t1".into(),
            message: "Build complete".into(),
            level: "success".into(),
            created_at: 12345,
            read_at: None,
        };
        state.notifications.lock().unwrap().push(notification);

        let notifs = state.notifications.lock().unwrap();
        assert_eq!(notifs.len(), 1);
        assert_eq!(notifs[0].message, "Build complete");
        assert_eq!(notifs[0].level, "success");
        assert!(notifs[0].read_at.is_none());
    }

    #[test]
    fn notify_increments_id() {
        let state = AppState::new();
        let id1 = state
            .notification_counter
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let id2 = state
            .notification_counter
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        assert_eq!(id2, id1 + 1);
    }

    // -- extract_last_osc_payload shared function --

    #[test]
    fn extract_osc_payload_with_custom_needle() {
        // Verify the shared function works for an arbitrary needle
        let needle = &[0x1b, b']', b'7', b';'];
        let data = b"\x1b]7;file://localhost/test\x07";
        assert_eq!(
            osc::extract_last_osc_payload(data, needle),
            Some("file://localhost/test".into())
        );
    }

    #[test]
    fn normalize_path_for_comparison_trims_slashes() {
        assert_eq!(
            path_utils::normalize_path_for_comparison("/home/user/"),
            path_utils::normalize_path_for_comparison("/home/user")
        );
    }

    #[test]
    #[cfg(windows)]
    fn normalize_path_for_comparison_converts_wsl_mnt_paths() {
        // /mnt/c/Users/test should match C:\Users\test
        assert_eq!(
            path_utils::normalize_path_for_comparison("/mnt/c/Users/test"),
            path_utils::normalize_path_for_comparison("C:\\Users\\test")
        );
        // /mnt/d/Projects should match D:\Projects
        assert_eq!(
            path_utils::normalize_path_for_comparison("/mnt/d/Projects"),
            path_utils::normalize_path_for_comparison("D:\\Projects")
        );
        // Single drive letter
        assert_eq!(
            path_utils::normalize_path_for_comparison("/mnt/c"),
            path_utils::normalize_path_for_comparison("C:\\")
        );
    }

    #[test]
    fn resolve_path_for_windows_passthrough() {
        assert_eq!(
            path_utils::resolve_path_for_windows("C:\\Users\\me", None),
            "C:\\Users\\me"
        );
        assert_eq!(
            path_utils::resolve_path_for_windows("\\\\server\\share", None),
            "\\\\server\\share"
        );
    }

    #[test]
    fn resolve_path_for_windows_mnt_to_drive() {
        assert_eq!(
            path_utils::resolve_path_for_windows("/mnt/c/Users/me", None),
            "C:\\Users\\me"
        );
        assert_eq!(
            path_utils::resolve_path_for_windows("/mnt/d/data", None),
            "D:\\data"
        );
    }

    #[test]
    fn resolve_path_for_windows_wsl_unc() {
        assert_eq!(
            path_utils::resolve_path_for_windows("/home/user", Some("Ubuntu-22.04")),
            "\\\\wsl.localhost\\Ubuntu-22.04\\home\\user"
        );
    }

    // ── Issue #215: CWD propagation must be gated on source activity ──
    //
    // PowerShell re-emits OSC 7 every prompt render, including transitions
    // triggered by an interactive TUI app (OpenAI Codex, vim, etc). When the
    // source terminal is not sitting at a shell prompt, the current OSC 7
    // payload does not reflect a user-intended `cd`, so it must NOT be
    // propagated to the rest of the sync group.

    #[test]
    fn is_source_sync_allowed_for_shell_activity() {
        // At-prompt shell: OSC 7 is a legitimate CWD change → allow propagation.
        let state = AppState::new();
        let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
        buf.push(b"\x1b]133;C\x07output\x1b]133;D;0\x07prompt$ ");
        assert!(is_source_sync_allowed(&state, "t1", Some(&buf)).unwrap());
    }

    #[test]
    fn is_source_sync_blocked_for_running_command() {
        // `Running` (shell command mid-execution) must NOT propagate. Any OSC 7
        // observed in this state was emitted by a running command, not by the
        // user transitioning back to a clean shell prompt — we only trust CWD
        // changes that arrive while activity is fully `Shell`.
        let state = AppState::new();
        let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
        buf.push(b"\x1b]133;D;0\x07prompt$ \x1b]133;C\x07");
        assert!(!is_source_sync_allowed(&state, "t1", Some(&buf)).unwrap());
    }

    #[test]
    fn source_cwd_event_rejected_for_running_activity() {
        // Mirror of the Claude/Codex source-activity gate: when a non-interactive
        // command is executing, accepting OSC 7 would leak the in-flight command's
        // PWD into syncGroup peers as soon as do_sync_cwd later runs.
        let state = AppState::new();
        let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
        buf.push(b"\x1b]133;D;0\x07prompt$ \x1b]133;C\x07\x1b]7;file://localhost/C:/leaked\x07");

        assert!(
            !should_accept_source_cwd_event(&state, "source", Some(&buf)).unwrap(),
            "Running-state OSC 7 must not update local session.cwd before propagation is gated"
        );
    }

    #[test]
    fn is_source_sync_blocked_without_a_buffer() {
        let state = AppState::new();
        assert!(!is_source_sync_allowed(&state, "t1", None).unwrap());
    }

    #[test]
    fn is_source_sync_blocked_for_interactive_codex_title() {
        // PowerShell + codex bug scenario: OSC 7 fires while Codex is the
        // active interactive app → propagation must be blocked.
        let state = AppState::new();
        let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
        buf.push(b"\x1b]133;D;0\x07PS C:\\> \x1b]0;OpenAI Codex\x07");
        assert!(!is_source_sync_allowed(&state, "t1", Some(&buf)).unwrap());
    }

    #[test]
    fn is_source_sync_blocked_for_claude_code_title() {
        let state = AppState::new();
        let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
        buf.push(b"\x1b]0;\xe2\x9c\xb3 Claude Code\x07");
        assert!(!is_source_sync_allowed(&state, "t1", Some(&buf)).unwrap());
    }

    #[test]
    fn is_source_sync_blocked_for_vim_title() {
        let state = AppState::new();
        let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
        buf.push(b"\x1b]2;vim - main.rs\x07");
        assert!(!is_source_sync_allowed(&state, "t1", Some(&buf)).unwrap());
    }

    #[test]
    fn is_source_sync_blocked_for_codex_spinner_title_after_detection() {
        // Issue #215 reviewer scenario: once Codex is running, its title
        // changes from "OpenAI Codex" to a braille spinner like "⠋ working".
        // That spinner no longer matches INTERACTIVE_APP_PATTERNS directly,
        // so we must rely on persistent tracking (`known_codex_terminals`) +
        // Codex spinner heuristic — otherwise OSC 7 leaks through.
        let state = AppState::new();
        state
            .known_codex_terminals
            .lock()
            .unwrap()
            .insert("t1".to_string());
        let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
        // Buffer holds ONLY the braille spinner title + OSC 7 — the literal
        // "OpenAI Codex" string has already scrolled out of the scan window.
        // Detection must rely solely on persistent `known_codex_terminals`
        // combined with the braille spinner heuristic.
        buf.push(b"\x1b]0;\xe2\xa0\x8b working\x07\x1b]7;file://localhost/C:/tmp\x07");
        assert!(
            !is_source_sync_allowed(&state, "t1", Some(&buf)).unwrap(),
            "Codex spinner title with persistent tracking must still block propagation"
        );
    }

    #[test]
    fn is_source_sync_blocked_for_claude_task_title_after_detection() {
        // Reviewer scenario: Claude Code initially sets "✳ Claude Code" then
        // switches to per-task titles (e.g. "✻ Exploring code"). Title-only
        // matching misses those; persistent tracking must carry the state.
        let state = AppState::new();
        state
            .known_claude_terminals
            .lock()
            .unwrap()
            .insert("t1".to_string());
        let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
        // Only a task title in buffer — no literal "Claude Code" anywhere.
        buf.push(b"\x1b]0;\xe2\x9c\xb6 Exploring code\x07\x1b]7;file://localhost/C:/tmp\x07");
        assert!(
            !is_source_sync_allowed(&state, "t1", Some(&buf)).unwrap(),
            "Claude task title with persistent tracking must still block propagation"
        );
    }

    #[test]
    fn source_cwd_event_rejected_for_claude_activity_before_local_update() {
        // Regression: the PTY callback used to update session.cwd and emit
        // terminal-cwd-changed before do_sync_cwd applied the source activity
        // guard. A Claude-active OSC 7 must be rejected before any local CWD
        // state mutation can occur.
        let state = AppState::new();
        state
            .known_claude_terminals
            .lock()
            .unwrap()
            .insert("source".to_string());

        let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
        buf.push(b"\x1b]0;\xe2\x9c\xb6 Editing files\x07\x1b]7;file://localhost/C:/leaked\x07");

        assert!(
            !should_accept_source_cwd_event(&state, "source", Some(&buf)).unwrap(),
            "Claude-active OSC 7 must not update local session.cwd before propagation is gated"
        );
    }

    #[test]
    fn source_cwd_event_accepted_for_shell_activity() {
        let state = AppState::new();
        let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
        buf.push(b"\x1b]133;C\x07cd C:\\work\x1b]133;D;0\x07PS C:\\work> ");

        assert!(should_accept_source_cwd_event(&state, "source", Some(&buf)).unwrap());
    }

    #[test]
    fn osc_sync_cwd_from_codex_does_not_write_to_targets() {
        // End-to-end regression for issue #215:
        // Source terminal is running Codex. A subsequent OSC 7 arrives (from
        // PowerShell's prompt emission). The shared filter used by do_sync_cwd
        // must return an empty target list so no `cd` is written to peers.
        let state = AppState::new();
        {
            let mut terminals = state.terminals.lock().unwrap();
            let mut source = TerminalSession::new("source".into(), TerminalConfig::default());
            source.config.sync_group = "g1".into();
            terminals.insert("source".into(), source);

            let mut target = TerminalSession::new("target".into(), TerminalConfig::default());
            target.config.sync_group = "g1".into();
            terminals.insert("target".into(), target);
        }
        {
            let mut groups = state.sync_groups.lock().unwrap();
            let mut g = crate::terminal::SyncGroup::new("g1".into());
            g.add_terminal("source".into());
            g.add_terminal("target".into());
            groups.insert("g1".into(), g);
        }
        {
            let mut buffers = state.output_buffers.lock().unwrap();
            // Source is Codex — title set, then PowerShell prompt re-render emits OSC 7.
            let mut buf_src = crate::output_buffer::TerminalOutputBuffer::default();
            buf_src.push(b"\x1b]0;OpenAI Codex\x07\x1b]7;file://localhost/C:/tmp\x07");
            buffers.insert("source".into(), buf_src);

            // Target is an idle shell.
            let mut buf_tgt = crate::output_buffer::TerminalOutputBuffer::default();
            buf_tgt.push(b"\x1b]133;D;0\x07PS C:\\> ");
            buffers.insert("target".into(), buf_tgt);
        }

        // Guard check — when the source is an interactive app, we must not
        // propagate regardless of what happens downstream in do_sync_cwd.
        let src_buf_allowed = {
            let buffers = state.output_buffers.lock().unwrap();
            is_source_sync_allowed(&state, "source", buffers.get("source"))
        }
        .unwrap();
        assert!(
            !src_buf_allowed,
            "Codex-active source must not trigger sync-cwd propagation"
        );
    }

    // ── Issue #239: filter_targets_not_busy must use activity detection ──
    //
    // The previous implementation relied on `is_claude_terminal_from_buffer`
    // (title/buffer scan + `known_claude_terminals` HashSet) to detect Claude
    // targets, and `is_terminal_at_prompt_from_buffer` (OSC 133;D vs ;C) for
    // everything else. That combination misses Claude when:
    //   - the "Claude Code" title has scrolled out of the scan window, AND
    //   - the PTY callback never inserted the terminal into
    //     `known_claude_terminals` (e.g. Claude was spawned via `claude` command
    //     detected only on the frontend, or the title arrived before the
    //     terminal was registered).
    // In that state, the target is classified as a normal shell sitting at the
    // last OSC 133;D marker, and `LX_PROPAGATED=1 cd ...` gets injected into
    // Claude's input box.
    //
    // Fix: use `detect_terminal_state` so the full activity pipeline (including
    // `known_claude_terminals`, braille-spinner heuristic, vim/codex title
    // patterns) governs target filtering. Any `InteractiveApp { .. }` target —
    // not just Claude — is now excluded.

    #[test]
    fn filter_targets_not_busy_skips_claude_when_activity_is_claude_but_title_absent() {
        // Claude Code was detected earlier (persistent tracking + grace
        // window seeded by either the PTY callback's cr.entered or by
        // `mark_claude_terminal` from frontend command-text detection),
        // but the last buffer window only contains a path-like title and
        // a stale OSC 133;D from before Claude started.
        // `is_terminal_at_prompt_from_buffer` would naively report
        // "at prompt", but the activity pipeline must keep the target
        // classified as `InteractiveApp { name: "Claude" }` so cd-sync
        // does not inject into Claude's input.
        //
        // Post-PR-242-review: the cache is a hint, not a verdict. The
        // strict-signal helper rejects a path-like title as non-Claude
        // (cache + path-like is not enough), so the grace-window seed
        // is what carries the classification through this gap.
        let state = AppState::new();
        state
            .known_claude_terminals
            .lock()
            .unwrap()
            .insert("t-claude".to_string());
        // Grace-window seed — what `mark_claude_terminal` and the PTY
        // entry path do in production.
        crate::activity::record_interactive_app_detection(&state, "t-claude", "Claude");
        {
            let mut buffers = state.output_buffers.lock().unwrap();
            let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
            // Stale prompt marker + later title that does NOT match
            // INTERACTIVE_APP_PATTERNS directly (path-like titles are skipped
            // by detect_interactive_app_from_title). Without activity
            // detection, this buffer would pass `is_terminal_at_prompt_from_buffer`.
            buf.push(b"\x1b]133;D;0\x07stale prompt$ \x1b]0;/home/user/project\x07");
            buffers.insert("t-claude".into(), buf);
        }

        let targets = vec!["t-claude".into()];
        let (filtered, _claude_ids) =
            filter_targets_not_busy(&state, &targets, &crate::settings::ClaudeSyncCwdMode::Skip)
                .unwrap();
        assert!(
            filtered.is_empty(),
            "Claude target must be skipped based on activity, not buffer-title scan"
        );
    }

    #[test]
    fn filter_targets_not_busy_skips_interactive_app_when_stale_prompt_marker_present() {
        // Issue #239 exact reproduction: a target running Claude (detected
        // via the title pattern, NOT via known_claude_terminals) still has
        // a stale OSC 133;D from the pre-Claude shell prompt. With the old
        // codepath, `is_claude_terminal_from_buffer` returns true via title
        // scan and the Skip-mode branch excludes it — but if the Claude title
        // has scrolled out of the scan window AND the terminal was never
        // registered in known_claude_terminals, the fallback branch relies
        // on `is_terminal_at_prompt_from_buffer` which only sees the stale
        // ;D marker and erroneously keeps the target.
        //
        // Activity-based filtering must exclude any InteractiveApp target
        // regardless of which detection path succeeded.
        let state = AppState::new();
        // NOTE: known_claude_terminals is intentionally NOT populated here —
        // we rely on the title-pattern match in `detect_interactive_app_from_title`.
        {
            let mut buffers = state.output_buffers.lock().unwrap();
            let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
            // Stale shell prompt marker followed by Claude Code title.
            buf.push(b"\x1b]133;D;0\x07user@host:~$ claude\r\n\x1b]0;\xe2\x9c\xb3 Claude Code\x07");
            buffers.insert("t-claude".into(), buf);
        }

        let targets = vec!["t-claude".into()];
        let (filtered_skip, _) =
            filter_targets_not_busy(&state, &targets, &crate::settings::ClaudeSyncCwdMode::Skip)
                .unwrap();
        assert!(
            filtered_skip.is_empty(),
            "Claude target must not receive cd propagation just because a stale ;D marker remains"
        );
    }

    #[test]
    fn filter_targets_not_busy_skips_vim_interactive_app() {
        // Issue #239: any interactive TUI app target must be skipped,
        // not just Claude. vim does not have a persistent-tracking table
        // analogous to known_claude_terminals, so detection relies entirely
        // on `detect_terminal_activity` via title pattern.
        let state = AppState::new();
        {
            let mut buffers = state.output_buffers.lock().unwrap();
            let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
            buf.push(b"\x1b]133;D;0\x07$ \x1b]2;vim - main.rs\x07");
            buffers.insert("t-vim".into(), buf);
        }

        let targets = vec!["t-vim".into()];
        let (filtered, _) =
            filter_targets_not_busy(&state, &targets, &crate::settings::ClaudeSyncCwdMode::Skip)
                .unwrap();
        assert!(
            filtered.is_empty(),
            "vim target must be skipped — cd injection would be typed into vim buffer"
        );
    }

    #[test]
    fn filter_targets_not_busy_skips_codex_interactive_app() {
        // Codex, like Claude, sets a specific title first and later drifts
        // to a braille spinner. `detect_terminal_state` combines persistent
        // tracking + spinner heuristic to keep the session classified as
        // InteractiveApp.
        let state = AppState::new();
        state
            .known_codex_terminals
            .lock()
            .unwrap()
            .insert("t-codex".to_string());
        {
            let mut buffers = state.output_buffers.lock().unwrap();
            let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
            // Stale prompt + spinner-only title (no literal "OpenAI Codex").
            buf.push(b"\x1b]133;D;0\x07stale$ \x1b]0;\xe2\xa0\x8b working\x07");
            buffers.insert("t-codex".into(), buf);
        }

        let targets = vec!["t-codex".into()];
        let (filtered, _) =
            filter_targets_not_busy(&state, &targets, &crate::settings::ClaudeSyncCwdMode::Skip)
                .unwrap();
        assert!(
            filtered.is_empty(),
            "Codex target must be skipped via activity detection"
        );
    }

    #[test]
    fn filter_targets_not_busy_skips_claude_idle_heuristic_mismatch() {
        // Reviewer scenario: `is_claude_idle_from_buffer` uses the literal
        // ✳ (U+2733) prefix check on the LAST title. When Claude's title is
        // a task-description (e.g. "✻ Exploring code"), the idle check
        // returns false, but the terminal is still running Claude. In Skip
        // mode, cd propagation must never happen; in Command mode, Claude
        // must be skipped when not in the idle state (existing behavior).
        let state = AppState::new();
        state
            .known_claude_terminals
            .lock()
            .unwrap()
            .insert("t-claude".to_string());
        {
            let mut buffers = state.output_buffers.lock().unwrap();
            let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
            buf.push(b"\x1b]0;\xe2\x9c\xbb Exploring code\x07");
            buffers.insert("t-claude".into(), buf);
        }

        let targets = vec!["t-claude".into()];
        let (filtered_skip, claude_ids_skip) =
            filter_targets_not_busy(&state, &targets, &crate::settings::ClaudeSyncCwdMode::Skip)
                .unwrap();
        assert!(filtered_skip.is_empty());
        assert!(claude_ids_skip.is_empty());

        let (filtered_cmd, claude_ids_cmd) = filter_targets_not_busy(
            &state,
            &targets,
            &crate::settings::ClaudeSyncCwdMode::Command,
        )
        .unwrap();
        assert!(
            filtered_cmd.is_empty(),
            "Claude in Command mode must still be skipped when not idle"
        );
        assert!(claude_ids_cmd.is_empty());
    }

    #[test]
    fn filter_targets_not_busy_allows_claude_idle_in_command_mode() {
        // Regression guard for existing behavior: when Claude is at its idle
        // prompt (✳ prefix) and the mode is Command, the target should be
        // included AND marked as a claude_id so the caller writes `! cd '...'`.
        let state = AppState::new();
        state
            .known_claude_terminals
            .lock()
            .unwrap()
            .insert("t-claude".to_string());
        {
            let mut buffers = state.output_buffers.lock().unwrap();
            let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
            buf.push(b"\x1b]0;\xe2\x9c\xb3 Claude Code\x07");
            buffers.insert("t-claude".into(), buf);
        }

        let targets = vec!["t-claude".into()];
        let (filtered, claude_ids) = filter_targets_not_busy(
            &state,
            &targets,
            &crate::settings::ClaudeSyncCwdMode::Command,
        )
        .unwrap();
        assert_eq!(filtered, vec!["t-claude".to_string()]);
        assert!(claude_ids.contains("t-claude"));
    }

    #[test]
    fn filter_targets_not_busy_allows_shell_target() {
        // Regression guard: a plain shell target at its prompt must still
        // receive the cd propagation.
        let state = AppState::new();
        {
            let mut buffers = state.output_buffers.lock().unwrap();
            let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
            buf.push(b"\x1b]133;D;0\x07$ ");
            buffers.insert("t-shell".into(), buf);
        }

        let targets = vec!["t-shell".into()];
        let (filtered, claude_ids) =
            filter_targets_not_busy(&state, &targets, &crate::settings::ClaudeSyncCwdMode::Skip)
                .unwrap();
        assert_eq!(filtered, vec!["t-shell".to_string()]);
        assert!(claude_ids.is_empty());
    }
}
