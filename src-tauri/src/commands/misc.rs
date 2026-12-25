use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

use crate::activity;
use crate::automation_server::AutomationResponse;
use crate::constants::*;
use crate::error::AppError;
use crate::lock_ext::MutexExt;
use crate::state::AppState;
use crate::terminal::{TerminalActivity, TerminalNotification, TerminalStateInfo};

#[derive(Debug, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SettingsRecoveryAcknowledgeError {
    RecoveryDocumentRejected { message: String },
    RuntimeReconcileFailed { message: String },
}

#[tauri::command]
pub fn greet(name: &str) -> String {
    format!("Hello, {}! Welcome to Laymux.", name)
}

#[tauri::command]
pub fn get_automation_info(state: State<Arc<AppState>>) -> Result<serde_json::Value, String> {
    let port = state.automation_server.running_port()?.unwrap_or(0);

    Ok(serde_json::json!({
        "port": port,
    }))
}

#[tauri::command]
pub fn get_remote_control_status(
    state: State<Arc<AppState>>,
) -> Result<crate::remote_server::RemoteControlStatus, String> {
    crate::remote_server::get_remote_control_status(&state)
}

/// Synchronous on purpose: Tauri runs sync commands in arrival order, so a later
/// viewer report never loses to an earlier one (ADR-0291).
#[tauri::command]
pub fn report_file_viewer_signal(
    signal: crate::remote_server::FileViewerSignal,
    state: State<Arc<AppState>>,
) -> Result<(), String> {
    crate::remote_server::report_file_viewer_signal(&state, signal)
}

#[tauri::command]
pub fn get_remote_access_status(
    state: State<Arc<AppState>>,
) -> Result<crate::remote_server::RemoteAccessStatus, String> {
    crate::remote_server::get_remote_access_status(&state)
}

#[tauri::command]
pub fn set_remote_runtime_access(
    enabled: bool,
    auth_token: Option<String>,
    state: State<Arc<AppState>>,
    app: AppHandle,
) -> Result<crate::remote_server::RemoteAccessStatus, String> {
    let status =
        crate::remote_server::set_remote_runtime_access(&state, &app, enabled, auth_token)?;
    // Bind the cloud tunnel lifecycle to the remote-control gate: disabling
    // remote control drops any live tunnel (instance goes offline on the relay);
    // enabling it reconnects a paired instance. See ADR-0029.
    crate::cloud::tunnel::reconcile_cloud_tunnel_for_access(
        state.inner().clone(),
        app,
        status.effective_enabled,
    );
    Ok(status)
}

/// Whether the laymux process is currently attached to an OS remote-desktop
/// (RDP / Terminal Services) session. The UI pulls this on mount to auto-open
/// the Remote Access panel when launched inside a remote session; live
/// transitions arrive via the `remote-session-changed` event.
#[tauri::command]
pub fn get_remote_session_active() -> bool {
    crate::remote_session::is_remote_session()
}

#[tauri::command]
pub fn reclaim_remote_control(
    state: State<Arc<AppState>>,
    app: AppHandle,
) -> Result<crate::remote_server::RemoteControlStatus, String> {
    crate::remote_server::reclaim_remote_control(&state, &app)
}

#[tauri::command]
pub fn get_sync_group_terminals(
    group_name: String,
    state: State<Arc<AppState>>,
) -> Result<Vec<String>, String> {
    let groups = state.sync_groups.lock_or_err()?;

    Ok(groups
        .get(&group_name)
        .map(|g| g.terminal_ids.clone())
        .unwrap_or_default())
}

/// Checks whether a font is monospace by reading the `post` table's `isFixedPitch` field.
/// Falls back to comparing advance widths of 'i' and 'M'.
/// CJK-aware monospace fonts (e.g. JetBrainsMonoBigHangul) may set isFixedPitch=0
/// because they use half-width/full-width proportions, so we always verify with advance widths.
fn is_monospace(font: &font_kit::font::Font) -> bool {
    // Quick accept: if the post table says it's fixed-pitch, trust it
    if let Some(post_data) = font.load_font_table(u32::from_be_bytes(*b"post")) {
        let post: &[u8] = post_data.as_ref();
        if post.len() >= 16 {
            let is_fixed = u32::from_be_bytes([post[12], post[13], post[14], post[15]]);
            if is_fixed != 0 {
                return true;
            }
        }
    }
    // Fallback / CJK-aware check: compare advance widths of narrow vs wide Latin characters
    let glyphs: Vec<f32> = ['i', 'M']
        .iter()
        .filter_map(|&c| {
            let gid = font.glyph_for_char(c)?;
            font.advance(gid).ok().map(|v| v.x())
        })
        .collect();
    glyphs.len() == 2 && (glyphs[0] - glyphs[1]).abs() < 1.0
}

#[tauri::command(async)]
pub fn list_system_monospace_fonts() -> Result<Vec<String>, String> {
    use font_kit::source::SystemSource;
    let source = SystemSource::new();
    let families = source
        .all_families()
        .map_err(|e| format!("Failed to enumerate system fonts: {e}"))?;

    let mut result: Vec<String> = families
        .into_iter()
        .filter(|name| {
            source
                .select_family_by_name(name)
                .ok()
                .and_then(|fh| fh.fonts().first().cloned())
                .and_then(|h| h.load().ok())
                .map(|f| is_monospace(&f))
                .unwrap_or(false)
        })
        .collect();

    result.sort_unstable_by_key(|a| a.to_lowercase());
    result.dedup();
    Ok(result)
}

#[tauri::command(async)]
pub fn load_settings() -> Result<crate::settings::Settings, String> {
    crate::settings::load_settings_checked()
}

#[tauri::command(async)]
pub fn load_settings_validated() -> Result<crate::settings::SettingsLoadResult, String> {
    Ok(crate::settings::load_settings_validated())
}

#[tauri::command(async)]
pub fn reset_settings(
    state: State<Arc<AppState>>,
    app: AppHandle,
) -> Result<crate::settings::Settings, String> {
    let default_settings = crate::settings::Settings::default();
    crate::settings::save_settings(&default_settings)?;
    let default_settings = crate::settings::load_settings();
    // Reset can move the update channel (back to stable) without the frontend
    // settings-apply path ever running — the recovery modal reloads the page.
    // The process-global updater would otherwise keep the old channel and its
    // candidate until the next periodic check (ADR-0190).
    crate::app_update::schedule_channel_recheck(app.clone(), state.app_update.clone());
    reconcile_persistent_remote_runtime(state.inner(), &app, default_settings.remote.clone())?;
    Ok(default_settings)
}

#[tauri::command(async)]
pub fn acknowledge_settings_recovery(
    expected_recovery_revision: String,
    state: State<Arc<AppState>>,
    app: AppHandle,
) -> Result<crate::settings::Settings, SettingsRecoveryAcknowledgeError> {
    complete_settings_recovery(
        || crate::settings::acknowledge_settings_recovery(&expected_recovery_revision),
        |settings| {
            // The acknowledged file may have been edited while the modal was open.
            // Reconcile backend-owned state from the exact snapshot just committed
            // before the frontend is allowed to resume checkpoint writes.
            reconcile_persistent_remote_runtime(state.inner(), &app, settings.remote.clone())?;
            crate::app_update::schedule_channel_recheck(app.clone(), state.app_update.clone());
            Ok(())
        },
    )
}

#[tauri::command]
pub fn get_settings_path() -> Result<String, String> {
    Ok(crate::settings::settings_path().display().to_string())
}

#[tauri::command(async)]
pub fn save_settings(
    settings: crate::settings::Settings,
    state: State<Arc<AppState>>,
    app: AppHandle,
) -> Result<(), String> {
    let settings = crate::settings::save_frontend_settings(&settings)?;
    reconcile_persistent_remote_runtime(state.inner(), &app, settings.remote)?;
    Ok(())
}

#[tauri::command(async)]
pub fn set_composer_starred_entry(
    text: String,
    starred: bool,
    label: Option<String>,
    send: Option<bool>,
    previous_text: Option<String>,
    app: AppHandle,
) -> Result<Vec<crate::settings::ComposerStarredEntry>, String> {
    crate::settings::update_composer_starred_entry(
        &text,
        starred,
        label.as_deref(),
        send,
        previous_text.as_deref(),
        |entries| {
            if let Err(error) = app.emit(EVENT_COMPOSER_STARRED_ENTRIES_CHANGED, entries) {
                tracing::warn!(%error, "failed to emit composer starred entries change");
            }
        },
    )
}

fn reconcile_persistent_remote_runtime(
    state: &Arc<AppState>,
    app: &AppHandle,
    remote: crate::settings::models::RemoteSettings,
) -> Result<(), String> {
    let change = crate::remote_server::update_persistent_remote_settings(state, app, remote)?;
    if let Some(enabled) = change.effective_enabled {
        crate::cloud::tunnel::reconcile_cloud_tunnel_for_access(
            Arc::clone(state),
            app.clone(),
            enabled,
        );
    } else if change.cloud_access_mode_changed {
        crate::cloud::tunnel::restart_cloud_tunnel_for_policy_change(
            Arc::clone(state),
            app.clone(),
        );
    }
    Ok(())
}

fn complete_settings_recovery(
    acknowledge: impl FnOnce() -> Result<crate::settings::Settings, String>,
    reconcile_runtime: impl FnOnce(&crate::settings::Settings) -> Result<(), String>,
) -> Result<crate::settings::Settings, SettingsRecoveryAcknowledgeError> {
    let settings = acknowledge().map_err(|message| {
        SettingsRecoveryAcknowledgeError::RecoveryDocumentRejected { message }
    })?;
    reconcile_runtime(&settings)
        .map_err(|message| SettingsRecoveryAcknowledgeError::RuntimeReconcileFailed { message })?;
    Ok(settings)
}

#[tauri::command(async)]
pub fn load_memo(key: String) -> Result<String, String> {
    Ok(crate::settings::load_shared_memos()?
        .remove(&key)
        .unwrap_or_default())
}

#[tauri::command(async)]
pub fn save_memo(key: String, content: String, expected_content: String) -> Result<(), String> {
    crate::settings::save_shared_memo(&key, &content, &expected_content).map_err(
        |error| match error {
            crate::settings::MemoWriteError::Conflict => {
                "Memo changed on another device. Copy your draft, then reload.".to_string()
            }
            crate::settings::MemoWriteError::Storage(message) => message,
        },
    )
}

/// Split an `issueReporter.shell` prefix into tokens, respecting single and double quotes.
/// Unmatched trailing quotes treat the rest of the string as one token.
/// Note: backslash escapes (e.g. `\"`) are NOT supported.
pub(super) fn split_shell_prefix(input: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut chars = input.chars().peekable();
    while let Some(&ch) = chars.peek() {
        match ch {
            ' ' | '\t' => {
                if !current.is_empty() {
                    tokens.push(std::mem::take(&mut current));
                }
                chars.next();
            }
            '"' | '\'' => {
                let quote = ch;
                chars.next(); // consume opening quote
                while let Some(&c) = chars.peek() {
                    if c == quote {
                        chars.next(); // consume closing quote
                        break;
                    }
                    current.push(c);
                    chars.next();
                }
            }
            _ => {
                current.push(ch);
                chars.next();
            }
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

/// Build a `std::process::Command` for `gh`, optionally wrapped by a shell prefix.
/// When `shell_prefix` is empty, gh is invoked directly.
/// When set (e.g. `wsl.exe -d "My Distro" --`), gh is invoked as:
///   `wsl.exe -d "My Distro" -- gh {args...}`
/// Supports single/double-quoted arguments in the prefix.
///
/// A WSL prefix runs through [`crate::process::headless_wsl_command`]: the
/// GitHub view polls through here, so a console per run would be the same
/// per-run console leak as the internal probes (ADR-0334). Any other prefix
/// program is kept as written.
fn build_gh_command(shell_prefix: &str) -> std::process::Command {
    let parts = split_shell_prefix(shell_prefix);
    if parts.is_empty() {
        crate::process::headless_command("gh")
    } else {
        let mut cmd = if runs_through_console_less_wsl(&parts[0], cfg!(windows)) {
            crate::process::headless_wsl_command()
        } else {
            crate::process::headless_command(&parts[0])
        };
        for part in &parts[1..] {
            cmd.arg(part);
        }
        cmd.arg("gh");
        cmd
    }
}

/// Whether a gh prefix program is the WSL client to swap for the console-less
/// one (ADR-0334). Only on Windows: elsewhere the helper falls back to the bare
/// client name, which would drop a written path that is not on `PATH`.
fn runs_through_console_less_wsl(program: &str, windows: bool) -> bool {
    windows && crate::terminal::detect_shell_type(program) == crate::terminal::ShellType::Wsl
}

/// Build a `gh` CLI command that runs without a visible console window on Windows.
/// Shared with `github_repo` so every `gh` call honours the same configured
/// shell prefix (e.g. running gh inside WSL).
pub(crate) fn gh_command(shell_prefix: &str) -> std::process::Command {
    build_gh_command(shell_prefix)
}

/// Build the argument vector for `gh issue create`.
/// When `repo` is `Some("owner/repo")`, a `--repo owner/repo` flag is prepended so the
/// issue is created in the selected repository instead of the one detected from the cwd.
fn build_issue_create_args(repo: Option<&str>, title: &str, body: &str) -> Vec<String> {
    let mut args = vec!["issue".to_string(), "create".to_string()];
    if let Some(repo) = repo {
        args.push("--repo".to_string());
        args.push(repo.to_string());
    }
    args.push("--title".to_string());
    args.push(title.to_string());
    args.push("--body".to_string());
    args.push(body.to_string());
    args
}

/// Build the argument vector for `gh issue edit {num}`.
/// When `repo` is `Some("owner/repo")`, a `--repo owner/repo` flag is added.
fn build_issue_edit_args(repo: Option<&str>, num: &str, title: &str, body: &str) -> Vec<String> {
    let mut args = vec!["issue".to_string(), "edit".to_string(), num.to_string()];
    if let Some(repo) = repo {
        args.push("--repo".to_string());
        args.push(repo.to_string());
    }
    args.push("--title".to_string());
    args.push(title.to_string());
    args.push("--body".to_string());
    args.push(body.to_string());
    args
}

/// Upload a screenshot to the GitHub repo via the contents API.
/// Returns the raw download URL of the uploaded image.
fn upload_screenshot_to_github(
    path: &std::path::Path,
    shell_prefix: &str,
    repo: Option<&str>,
) -> Result<String, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("Failed to read screenshot: {e}"))?;
    let b64 = super::base64_encode(&bytes);

    let filename = path
        .file_name()
        .map(|f| f.to_string_lossy().to_string())
        .unwrap_or_else(|| "screenshot.png".to_string());

    // Resolve the target repo. When the caller selected one, use it directly;
    // otherwise detect it from the current working directory via `gh repo view`.
    let repo = match repo {
        Some(repo) => repo.to_string(),
        None => {
            let repo_out = gh_command(shell_prefix)
                .args([
                    "repo",
                    "view",
                    "--json",
                    "nameWithOwner",
                    "-q",
                    ".nameWithOwner",
                ])
                .output()
                .map_err(|e| format!("gh repo view failed: {e}"))?;
            if !repo_out.status.success() {
                return Err("Not in a GitHub repo or gh not configured".into());
            }
            String::from_utf8_lossy(&repo_out.stdout).trim().to_string()
        }
    };

    // Write JSON body to temp file (avoids command-line length limits)
    let json_body = format!(r#"{{"message":"Upload issue screenshot","content":"{b64}"}}"#);
    let temp_path = std::env::temp_dir().join("laymux_gh_upload.json");
    std::fs::write(&temp_path, &json_body)
        .map_err(|e| format!("Failed to write temp file: {e}"))?;

    // Upload via GitHub contents API
    let api_path = format!("repos/{repo}/contents/.github/issue-screenshots/{filename}");
    let upload_out = gh_command(shell_prefix)
        .args([
            "api",
            &api_path,
            "-X",
            "PUT",
            "--input",
            &temp_path.to_string_lossy(),
        ])
        .output()
        .map_err(|e| format!("gh api upload failed: {e}"))?;

    let _ = std::fs::remove_file(&temp_path);

    if !upload_out.status.success() {
        let stderr = String::from_utf8_lossy(&upload_out.stderr)
            .trim()
            .to_string();
        return Err(format!("GitHub upload failed: {stderr}"));
    }

    // The Contents API response includes the file's html_url on the branch it was
    // committed to (the repo's default branch), e.g.
    //   https://github.com/owner/repo/blob/master/.github/issue-screenshots/file.png
    // Convert `/blob/` → `/raw/` to get a renderable raw URL on the CORRECT branch.
    // We deliberately use the github.com/raw/ form (not raw.githubusercontent.com)
    // because it respects the viewer's session auth, so it renders for private repos.
    // Fall back to assuming `main` if the response can't be parsed.
    let stdout = String::from_utf8_lossy(&upload_out.stdout);
    let raw_url = serde_json::from_str::<serde_json::Value>(&stdout)
        .ok()
        .and_then(|v| {
            v.get("content")?
                .get("html_url")?
                .as_str()
                .map(|s| s.replacen("/blob/", "/raw/", 1))
        })
        .filter(|s| s.contains("/raw/"))
        .unwrap_or_else(|| {
            format!("https://github.com/{repo}/raw/main/.github/issue-screenshots/{filename}")
        });
    Ok(raw_url)
}

/// Normalize a caller-provided repo selection: trim surrounding whitespace and treat
/// an empty/whitespace-only string as "no selection" (so cwd-based detection kicks in).
/// Trimming matters because the value is passed verbatim to `gh --repo`, where stray
/// whitespace (e.g. " owner/repo ") would fail repo resolution.
fn normalize_repo(repo: Option<String>) -> Option<String> {
    repo.map(|r| r.trim().to_string()).filter(|r| !r.is_empty())
}

#[tauri::command]
pub async fn submit_github_issue(
    title: String,
    body: String,
    screenshot_path: Option<String>,
    issue_number: Option<u64>,
    repo: Option<String>,
) -> Result<String, String> {
    let settings = crate::settings::load_settings();
    let shell_prefix = &settings.issue_reporter.shell;
    // Trim and treat an empty string as "no selection" so cwd-based detection kicks in.
    let repo = normalize_repo(repo);
    let repo_ref = repo.as_deref();
    let mut full_body = body;

    // Upload screenshot to GitHub and embed the image in the body
    if let Some(ref path_str) = screenshot_path {
        let p = std::path::Path::new(path_str);
        if p.exists() {
            match upload_screenshot_to_github(p, shell_prefix, repo_ref) {
                Ok(image_url) => {
                    full_body = format!("{full_body}\n\n![Screenshot]({image_url})");
                }
                Err(e) => {
                    full_body = format!("{full_body}\n\n_Screenshot upload failed: {e}_");
                }
            }
        }
    }

    if let Some(num) = issue_number {
        // Update existing issue
        let num_str = num.to_string();
        let args = build_issue_edit_args(repo_ref, &num_str, &title, &full_body);
        let output = gh_command(shell_prefix).args(&args).output().map_err(|e| {
            format!("Failed to run gh CLI: {e}. Is gh installed and authenticated?")
        })?;

        if output.status.success() {
            // gh issue edit outputs the issue URL to stdout
            let url = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if url.is_empty() {
                // Some gh versions don't output URL on edit; construct it
                let repo_url = get_repo_url(shell_prefix, repo_ref).unwrap_or_default();
                Ok(format!("{repo_url}/issues/{num}"))
            } else {
                Ok(url)
            }
        } else {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            Err(format!("gh issue edit failed: {stderr}"))
        }
    } else {
        // Create new issue
        let args = build_issue_create_args(repo_ref, &title, &full_body);
        let output = gh_command(shell_prefix).args(&args).output().map_err(|e| {
            format!("Failed to run gh CLI: {e}. Is gh installed and authenticated?")
        })?;

        if output.status.success() {
            let url = String::from_utf8_lossy(&output.stdout).trim().to_string();
            Ok(url)
        } else {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            Err(format!("gh issue create failed: {stderr}"))
        }
    }
}

/// Get the GitHub repo URL (e.g., https://github.com/owner/repo)
/// When `repo` is `Some("owner/repo")`, the URL is built directly without invoking gh.
fn get_repo_url(shell_prefix: &str, repo: Option<&str>) -> Result<String, String> {
    if let Some(repo) = repo {
        return Ok(format!("https://github.com/{repo}"));
    }
    let output = gh_command(shell_prefix)
        .args(["repo", "view", "--json", "url", "-q", ".url"])
        .output()
        .map_err(|e| format!("gh repo view failed: {e}"))?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    } else {
        Err("Failed to get repo URL".into())
    }
}

#[tauri::command(async)]
pub fn get_listening_ports() -> Vec<crate::port_detect::ListeningPort> {
    crate::port_detect::get_listening_ports()
}

#[tauri::command(async)]
pub fn get_git_branch(working_dir: String) -> Option<String> {
    // A pane's stored cwd is in Linux form on Windows (PowerShell → `/mnt/d/…`,
    // WSL → `/home/…`). Convert to a Windows access path before touching the FS,
    // like stat_path/list_directory do (#441).
    let resolved = crate::path_utils::resolve_address_path_following_symlinks(&working_dir, None);
    let path = std::path::Path::new(&resolved);
    let git_dir = crate::git_watcher::find_git_dir(path)?;
    crate::git_watcher::read_git_branch(&git_dir)
}

/// Resolve a pane's git `origin` remote to its GitHub base URL
/// (`https://github.com/{owner}/{repo}`), or None when the path is not a
/// GitHub-backed repo. Used by the frontend to make plain-text `#123`
/// issue/PR references clickable (issue #439).
#[tauri::command(async)]
pub fn resolve_git_remote(path: String) -> Option<String> {
    crate::git_watcher::resolve_github_base_from_working_dir(&path)
}

#[tauri::command(async)]
pub fn send_os_notification(title: String, body: String) -> Result<(), String> {
    // OS notification via the system's built-in mechanism.
    // On Windows, uses tauri notification or powershell toast.
    #[cfg(target_os = "windows")]
    {
        let _ = crate::process::headless_command("powershell")
            .args([
                "-Command",
                &format!(
                    "[System.Reflection.Assembly]::LoadWithPartialName('System.Windows.Forms') | Out-Null; \
                     $n = New-Object System.Windows.Forms.NotifyIcon; \
                     $n.Icon = [System.Drawing.SystemIcons]::Information; \
                     $n.Visible = $true; \
                     $n.ShowBalloonTip(5000, '{}', '{}', 'Info'); \
                     Start-Sleep -Seconds 5; \
                     $n.Dispose()",
                    title.replace('\'', "''"),
                    body.replace('\'', "''"),
                ),
            ])
            .spawn();
        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("notify-send")
            .args([&title, &body])
            .spawn();
        Ok(())
    }
}

#[tauri::command]
pub fn automation_response(
    response_json: String,
    state: State<Arc<AppState>>,
) -> Result<(), String> {
    let response: AutomationResponse =
        serde_json::from_str(&response_json).map_err(|e| format!("Parse error: {e}"))?;

    dispatch_automation_response(response, state.inner().as_ref()).map_err(String::from)
}

fn dispatch_automation_response(
    response: AutomationResponse,
    state: &AppState,
) -> Result<(), AppError> {
    let request_id = response.request_id;
    state
        .session_checkpoint
        .finish_detached_mutation(&request_id)
        .map_err(AppError::Other)?;
    let value = if response.success {
        response.data.unwrap_or(serde_json::Value::Null)
    } else {
        serde_json::json!({
            "success": false,
            "error": response.error.unwrap_or_default(),
        })
    };

    let tx = {
        let mut channels = state.automation_channels.lock_or_err()?;
        channels.remove(&request_id)
    };

    match tx {
        Some(tx) => match tx.send(value) {
            Ok(()) => {
                // Finding a map entry is not enough: the HTTP request may have
                // dropped its receiver before its cleanup acquired the same
                // lock. Count a match only after the oneshot accepted the
                // response.
                state.frontend_health.note_response_matched();
            }
            Err(_) => note_orphaned_automation_response(
                state,
                &request_id,
                "the pending request receiver had already disconnected",
            ),
        },
        None => note_orphaned_automation_response(
            state,
            &request_id,
            "the pending request had already timed out or been removed",
        ),
    }

    Ok(())
}

fn note_orphaned_automation_response(state: &AppState, request_id: &str, reason: &str) {
    // The frontend paid the full main-thread cost of an answer but nobody
    // received it. Count and log both timeout cleanup and the narrower race in
    // which the sender remains in the map after its receiver has disconnected.
    let orphaned_total = state.frontend_health.note_response_orphaned();
    tracing::warn!(
        request_id,
        orphaned_total,
        reason,
        "discarded an undeliverable automation response"
    );
}

/// Tauri command: store the frontend's responsiveness report (issue #606).
///
/// A failed state write is returned to the WebView so diagnostics cannot
/// silently claim that the last successful report is current.
#[tauri::command]
pub fn report_frontend_health(
    report: serde_json::Value,
    state: State<Arc<AppState>>,
) -> Result<(), String> {
    state
        .frontend_health
        .store_report(report)
        .map_err(String::from)
}

/// Tauri command: get terminal state for all terminals.
#[tauri::command]
pub fn get_terminal_states(
    state: State<Arc<AppState>>,
) -> Result<std::collections::HashMap<String, TerminalStateInfo>, String> {
    activity::detect_all_terminal_states(&state).map_err(String::from)
}

/// Queue only these panes; the worker coalesces requests by execution domain.
#[tauri::command]
pub fn request_terminal_activity_refresh(ids: Vec<String>, state: State<Arc<AppState>>) {
    state.activity_reconcile.request(ids);
}

/// Tauri command: get CWD for all terminals from backend (single source of truth).
/// Returns a map of terminal_id → normalized CWD path.
///
/// 세션 체크포인트와 업데이트 인계가 이 응답을 기다린다(ADR-0411). 터미널 카탈로그 락은
/// 다른 스레드가 프로세스 열거를 하는 동안에도 잡혀 있을 수 있으므로 메인 스레드에서
/// 기다리지 않는다. 메인 스레드가 그 락에 묶이면 체크포인트 요청 이벤트도 전달되지 않는다.
#[tauri::command(async)]
pub fn get_terminal_cwds(
    state: State<Arc<AppState>>,
) -> Result<std::collections::HashMap<String, String>, String> {
    let terminals = state.terminals.lock_or_err()?;
    let mut result = std::collections::HashMap::new();
    for (id, session) in terminals.iter() {
        if let Some(ref cwd) = session.cwd {
            result.insert(id.clone(), cwd.clone());
        }
    }
    Ok(result)
}

/// Response for a single terminal in `get_terminal_summaries`.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalSummaryResponse {
    pub id: String,
    pub profile: String,
    pub title: String,
    pub cwd: Option<String>,
    pub branch: Option<String>,
    pub last_command: Option<String>,
    pub last_exit_code: Option<i32>,
    pub last_command_at: Option<u64>,
    pub command_running: bool,
    pub activity: TerminalActivity,
    pub is_claude: bool,
    pub claude_message: Option<String>,
    pub unread_notification_count: u32,
    pub latest_notification: Option<TerminalNotification>,
}

/// Tauri command: get comprehensive summary for requested terminals (single source of truth).
/// Returns all data needed to render WorkspaceSelectorView for the given terminal IDs.
///
/// Lock order: terminals → output_buffers → known_claude_terminals → notifications
/// (see `AppState` doc for the canonical ordering).
#[tauri::command]
pub fn get_terminal_summaries(
    terminal_ids: Vec<String>,
    state: State<Arc<AppState>>,
) -> Result<Vec<TerminalSummaryResponse>, String> {
    get_terminal_summaries_inner(&terminal_ids, &state)
}

/// Core implementation of `get_terminal_summaries` without Tauri State wrapper.
/// Used by both the Tauri command and tests.
///
/// Lock order: terminals → output_buffers → known_claude_terminals → notifications
/// (see `AppState` doc for the canonical ordering).
pub fn get_terminal_summaries_inner(
    terminal_ids: &[String],
    state: &AppState,
) -> Result<Vec<TerminalSummaryResponse>, String> {
    let terminals = state.terminals.lock_or_err()?;
    let buffers = state.output_buffers.lock_or_err()?;

    // Phase 1: detect activity WITHOUT holding known_claude_terminals.
    // `detect_terminal_state` → `is_claude_terminal_from_buffer` may call
    // `sync_known_caches`, which locks `known_claude_terminals`; holding that
    // lock here would self-deadlock (std `Mutex` is non-reentrant). Its internal
    // `known_*_terminals` (#3/#4) and `pty_handles` (#10) acquisitions are fresh
    // and respect the #1<#2<#3<#4<#10 order while we hold only #1/#2.
    let detected: Vec<_> = terminal_ids
        .iter()
        .filter_map(|tid| {
            terminals.get(tid.as_str()).map(|session| {
                let state_info =
                    activity::detect_terminal_state(state, tid.as_str(), buffers.get(tid.as_str()));
                (tid, session, state_info)
            })
        })
        .collect();

    // Phase 2: read the per-app cache + notifications. Acquired AFTER detection
    // so neither is ever held across the re-entrant detect path above.
    let known_claude = state.known_claude_terminals.lock_or_err()?;
    let notifications = state.notifications.lock_or_err()?;

    let mut result = Vec::with_capacity(detected.len());

    for (tid, session, state_info) in detected {
        let is_claude = known_claude.contains(tid.as_str());
        let term_notifs: Vec<&TerminalNotification> = notifications
            .iter()
            .filter(|n| n.terminal_id == *tid)
            .collect();
        let unread_count = term_notifs.iter().filter(|n| n.read_at.is_none()).count() as u32;
        let latest_unread = term_notifs
            .iter()
            .filter(|n| n.read_at.is_none())
            .max_by_key(|n| n.created_at)
            .map(|n| (*n).clone());

        result.push(TerminalSummaryResponse {
            id: tid.clone(),
            profile: session.config.profile.clone(),
            title: session.title.clone(),
            cwd: session.cwd.clone(),
            branch: session.branch.clone(),
            last_command: session.last_command.clone(),
            last_exit_code: session.last_exit_code,
            last_command_at: session.last_command_at,
            command_running: session.command_running,
            activity: state_info.activity,
            is_claude,
            claude_message: session.claude_message.clone(),
            unread_notification_count: unread_count,
            latest_notification: latest_unread,
        });
    }

    Ok(result)
}

/// Tauri command: mark notifications as read for the given terminal IDs.
#[tauri::command]
pub fn mark_notifications_read(
    terminal_ids: Vec<String>,
    state: State<Arc<AppState>>,
) -> Result<u32, String> {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let mut count = 0u32;
    if let Ok(mut notifs) = state.notifications.lock_or_err() {
        for n in notifs.iter_mut() {
            if terminal_ids.contains(&n.terminal_id) && n.read_at.is_none() {
                n.read_at = Some(now_ms);
                count += 1;
            }
        }
    }
    Ok(count)
}

/// Evict oldest read notifications when the list exceeds MAX_NOTIFICATIONS.
/// Unread notifications are never evicted. Only read (already consumed) entries are removed.
pub(crate) fn evict_old_notifications(notifs: &mut Vec<crate::terminal::TerminalNotification>) {
    if notifs.len() <= MAX_NOTIFICATIONS {
        return;
    }
    // Remove oldest read notifications first (smallest created_at with read_at set)
    let over = notifs.len() - MAX_NOTIFICATIONS;
    let mut read_indices: Vec<usize> = notifs
        .iter()
        .enumerate()
        .filter(|(_, n)| n.read_at.is_some())
        .map(|(i, _)| i)
        .collect();
    // Already sorted by insertion order (oldest first), take the first `over` entries
    read_indices.truncate(over);
    // Remove in reverse order to keep indices stable
    for &i in read_indices.iter().rev() {
        notifs.remove(i);
    }
}

/// Tauri command: smart paste — resolve clipboard files/images into paths.
#[tauri::command]
pub fn smart_paste(
    image_dir: String,
    profile: String,
) -> Result<crate::clipboard::SmartPasteResult, String> {
    crate::clipboard::smart_paste(&image_dir, &profile)
}

/// Tauri command: write text to the system clipboard.
#[tauri::command]
pub fn clipboard_write_text(text: String) -> Result<(), String> {
    crate::clipboard::write_text(&text)
}

#[tauri::command]
pub fn set_terminal_clipboard_focus(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, std::sync::Arc<crate::state::AppState>>,
    terminal_id: Option<String>,
    generation: Option<u64>,
) -> Result<(), String> {
    if window.label() != crate::constants::MAIN_WINDOW_LABEL {
        return Err("Terminal clipboard focus belongs to the main window".into());
    }
    #[cfg(windows)]
    {
        let handle = window.hwnd().map_err(|error| error.to_string())?;
        state
            .terminal_clipboard_focus
            .update(handle.0 as usize, terminal_id, generation)?;
    }
    #[cfg(not(windows))]
    let _ = (state, terminal_id, generation);
    Ok(())
}

fn sanitize_filename(s: &str) -> String {
    let sanitized: String = s
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '_'
            }
        })
        .collect();
    // Prevent path traversal via ".." components (use "__" to preserve length and avoid collisions)
    sanitized.replace("..", "__")
}

/// Inner implementation for saving terminal output cache, testable with arbitrary path.
fn save_terminal_output_cache_to(
    cache_dir: &std::path::Path,
    pane_id: &str,
    data: &str,
) -> Result<(), String> {
    if pane_id.is_empty() {
        return Err("Empty pane ID".into());
    }
    let dir = cache_dir.join("terminal-output");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create cache dir: {e}"))?;
    let path = dir.join(format!("{}.dat", sanitize_filename(pane_id)));
    std::fs::write(&path, data.as_bytes()).map_err(|e| format!("Failed to write cache: {e}"))
}

/// Inner implementation for loading terminal output cache, testable with arbitrary path.
fn load_terminal_output_cache_from(
    cache_dir: &std::path::Path,
    pane_id: &str,
) -> Result<String, String> {
    if pane_id.is_empty() {
        return Err("Empty pane ID".into());
    }
    let dir = cache_dir.join("terminal-output");
    let path = dir.join(format!("{}.dat", sanitize_filename(pane_id)));
    let bytes = std::fs::read(&path).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => format!("Cache not found: {}", path.display()),
        _ => format!("Failed to read cache: {e}"),
    })?;
    String::from_utf8(bytes).map_err(|e| format!("Invalid UTF-8 in cache: {e}"))
}

/// Inner implementation for cleaning orphaned cache files, testable with arbitrary path.
fn clean_terminal_output_cache_in(
    cache_dir: &std::path::Path,
    active_pane_ids: &[String],
) -> Result<u32, String> {
    let dir = cache_dir.join("terminal-output");
    if !dir.exists() {
        return Ok(0);
    }
    let active_set: std::collections::HashSet<String> = active_pane_ids
        .iter()
        .filter(|id| !id.is_empty())
        .map(|id| format!("{}.dat", sanitize_filename(id)))
        .collect();
    let mut removed = 0u32;
    for entry in std::fs::read_dir(&dir).map_err(|e| format!("Read dir: {e}"))? {
        let entry = entry.map_err(|e| format!("Dir entry: {e}"))?;
        let name = entry.file_name().to_string_lossy().to_string();
        if name.ends_with(".dat")
            && !active_set.contains(&name)
            && std::fs::remove_file(entry.path()).is_ok()
        {
            removed += 1;
        }
    }
    Ok(removed)
}

/// Save terminal output to the cache directory.
/// Accepts a string (xterm.js SerializeAddon output) and writes as UTF-8 bytes.
#[tauri::command(async)]
pub fn save_terminal_output_cache(pane_id: String, data: String) -> Result<(), String> {
    let cache_dir = crate::settings::cache_dir_path().ok_or("Cannot determine cache directory")?;
    save_terminal_output_cache_to(&cache_dir, &pane_id, &data)
}

/// Load terminal output from the cache directory.
/// Returns a string (to be written back via terminal.write()).
#[tauri::command(async)]
pub fn load_terminal_output_cache(pane_id: String) -> Result<String, String> {
    let cache_dir = crate::settings::cache_dir_path().ok_or("Cannot determine cache directory")?;
    load_terminal_output_cache_from(&cache_dir, &pane_id)
}

/// Remove orphaned cache files that don't correspond to any active pane.
#[tauri::command(async)]
pub fn clean_terminal_output_cache(active_pane_ids: Vec<String>) -> Result<u32, String> {
    let cache_dir = crate::settings::cache_dir_path().ok_or("Cannot determine cache directory")?;
    clean_terminal_output_cache_in(&cache_dir, &active_pane_ids)
}

/// Window geometry to persist across restarts.
#[derive(serde::Serialize, serde::Deserialize, Debug, Clone)]
pub struct WindowGeometry {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

fn window_geometry_path() -> Result<std::path::PathBuf, String> {
    let cache_dir = crate::settings::cache_dir_path().ok_or("Cannot determine cache directory")?;
    std::fs::create_dir_all(&cache_dir).map_err(|e| format!("Failed to create cache dir: {e}"))?;
    Ok(cache_dir.join("window-geometry.json"))
}

/// Save window geometry to cache.
#[tauri::command(async)]
pub fn save_window_geometry(
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    maximized: bool,
) -> Result<(), String> {
    let geo = WindowGeometry {
        x,
        y,
        width,
        height,
        maximized,
    };
    let json = serde_json::to_string(&geo).map_err(|e| format!("Serialize: {e}"))?;
    let path = window_geometry_path()?;
    std::fs::write(&path, json.as_bytes()).map_err(|e| format!("Write: {e}"))
}

/// Load window geometry from cache. Returns null if not found.
#[tauri::command(async)]
pub fn load_window_geometry() -> Result<Option<WindowGeometry>, String> {
    let path = match window_geometry_path() {
        Ok(p) => p,
        Err(_) => return Ok(None),
    };
    match std::fs::read(&path) {
        Ok(bytes) => {
            let s = String::from_utf8(bytes).map_err(|e| format!("UTF-8: {e}"))?;
            let geo: WindowGeometry =
                serde_json::from_str(&s).map_err(|e| format!("Deserialize: {e}"))?;
            Ok(Some(geo))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Read: {e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::terminal::{TerminalConfig, TerminalSession};

    fn automation_response_for(request_id: &str) -> AutomationResponse {
        AutomationResponse {
            request_id: request_id.into(),
            success: true,
            data: Some(serde_json::json!({ "answer": 42 })),
            error: None,
        }
    }

    #[test]
    fn dispatch_automation_response_counts_matched_only_after_delivery() {
        let state = AppState::new();
        state
            .session_checkpoint
            .begin_detached_mutation("matched")
            .unwrap();
        let (tx, rx) = tokio::sync::oneshot::channel();
        state
            .automation_channels
            .lock()
            .unwrap()
            .insert("matched".into(), tx);

        dispatch_automation_response(automation_response_for("matched"), &state).unwrap();

        assert_eq!(rx.blocking_recv().unwrap()["answer"], 42);
        let snapshot = state.frontend_health.snapshot().unwrap();
        assert_eq!(snapshot["bridge"]["responsesMatched"], 1);
        assert_eq!(snapshot["bridge"]["responsesOrphaned"], 0);
        assert!(!state
            .session_checkpoint
            .finish_detached_mutation("matched")
            .unwrap());
    }

    #[test]
    fn dispatch_automation_response_counts_dropped_receiver_as_orphan() {
        let state = AppState::new();
        let (tx, rx) = tokio::sync::oneshot::channel();
        drop(rx);
        state
            .automation_channels
            .lock()
            .unwrap()
            .insert("dropped".into(), tx);

        dispatch_automation_response(automation_response_for("dropped"), &state).unwrap();

        let snapshot = state.frontend_health.snapshot().unwrap();
        assert_eq!(snapshot["bridge"]["responsesMatched"], 0);
        assert_eq!(snapshot["bridge"]["responsesOrphaned"], 1);
    }

    #[test]
    fn dispatch_automation_response_counts_missing_channel_as_orphan() {
        let state = AppState::new();

        dispatch_automation_response(automation_response_for("missing"), &state).unwrap();

        let snapshot = state.frontend_health.snapshot().unwrap();
        assert_eq!(snapshot["bridge"]["responsesMatched"], 0);
        assert_eq!(snapshot["bridge"]["responsesOrphaned"], 1);
    }

    #[test]
    fn greet_returns_message() {
        let result = greet("Laymux");
        assert_eq!(result, "Hello, Laymux! Welcome to Laymux.");
    }

    #[test]
    fn recovery_acknowledgement_reconciles_the_exact_committed_snapshot() {
        let mut latest = crate::settings::Settings::default();
        latest.remote.enabled = false;
        latest.update.channel = "beta".into();
        let expected = latest.clone();
        let mut reconciled = None;

        let returned = complete_settings_recovery(
            || Ok(latest),
            |settings| {
                reconciled = Some(settings.clone());
                Ok(())
            },
        )
        .unwrap();

        assert_eq!(returned, expected);
        assert_eq!(reconciled, Some(expected));
    }

    #[test]
    fn recovery_acknowledgement_stays_failed_when_runtime_reconciliation_fails() {
        let result = complete_settings_recovery(
            || Ok(crate::settings::Settings::default()),
            |_| Err("runtime rejected recovered settings".into()),
        );

        assert_eq!(
            result.unwrap_err(),
            SettingsRecoveryAcknowledgeError::RuntimeReconcileFailed {
                message: "runtime rejected recovered settings".into()
            }
        );
    }

    #[test]
    fn recovery_acknowledgement_distinguishes_document_rejection_from_runtime_failure() {
        let result = complete_settings_recovery(
            || Err("recovery revision changed".into()),
            |_| panic!("runtime reconciliation must not run after document rejection"),
        );

        assert_eq!(
            result.unwrap_err(),
            SettingsRecoveryAcknowledgeError::RecoveryDocumentRejected {
                message: "recovery revision changed".into()
            }
        );
    }

    #[test]
    fn build_issue_create_args_without_repo() {
        let args = build_issue_create_args(None, "My title", "My body");
        assert_eq!(
            args,
            vec!["issue", "create", "--title", "My title", "--body", "My body"]
        );
    }

    #[test]
    fn build_issue_create_args_with_repo() {
        let args = build_issue_create_args(Some("owner/repo"), "My title", "My body");
        assert_eq!(
            args,
            vec![
                "issue",
                "create",
                "--repo",
                "owner/repo",
                "--title",
                "My title",
                "--body",
                "My body"
            ]
        );
    }

    #[test]
    fn build_issue_edit_args_without_repo() {
        let args = build_issue_edit_args(None, "42", "My title", "My body");
        assert_eq!(
            args,
            vec!["issue", "edit", "42", "--title", "My title", "--body", "My body"]
        );
    }

    #[test]
    fn build_issue_edit_args_with_repo() {
        let args = build_issue_edit_args(Some("owner/repo"), "42", "My title", "My body");
        assert_eq!(
            args,
            vec![
                "issue",
                "edit",
                "42",
                "--repo",
                "owner/repo",
                "--title",
                "My title",
                "--body",
                "My body"
            ]
        );
    }

    #[test]
    fn normalize_repo_none_stays_none() {
        assert_eq!(normalize_repo(None), None);
    }

    #[test]
    fn normalize_repo_blank_becomes_none() {
        assert_eq!(normalize_repo(Some(String::new())), None);
        assert_eq!(normalize_repo(Some("   ".to_string())), None);
        assert_eq!(normalize_repo(Some("\t\n".to_string())), None);
    }

    #[test]
    fn normalize_repo_trims_surrounding_whitespace() {
        // A value with stray whitespace would otherwise be passed verbatim to
        // `gh --repo " owner/repo "` and fail to resolve.
        assert_eq!(
            normalize_repo(Some("  owner/repo  ".to_string())),
            Some("owner/repo".to_string())
        );
    }

    #[test]
    fn normalize_repo_keeps_valid_value() {
        assert_eq!(
            normalize_repo(Some("owner/repo".to_string())),
            Some("owner/repo".to_string())
        );
    }

    #[test]
    fn get_repo_url_with_repo_builds_directly() {
        // When a repo is supplied, the URL is constructed without calling gh.
        let url = get_repo_url("", Some("owner/repo")).expect("should build url");
        assert_eq!(url, "https://github.com/owner/repo");
    }

    #[test]
    fn issue_reporter_settings_default_repositories() {
        // The laymux repo ships as the default target so issues land in the right place.
        let s = crate::settings::models::IssueReporterSettings::default();
        assert_eq!(s.repositories, vec!["kochul2000/laymux".to_string()]);
    }

    #[test]
    fn build_gh_command_direct_invocation() {
        let cmd = build_gh_command("");
        assert_eq!(cmd.get_program(), "gh");
        assert_eq!(cmd.get_args().collect::<Vec<_>>().len(), 0);
    }

    /// The program a WSL gh prefix runs: the console-less client on Windows,
    /// the program as written elsewhere (ADR-0334).
    fn wsl_prefix_program(written: &str) -> std::ffi::OsString {
        if cfg!(windows) {
            crate::process::headless_wsl_command()
                .get_program()
                .to_owned()
        } else {
            written.into()
        }
    }

    #[test]
    fn only_a_windows_wsl_prefix_is_swapped_for_the_console_less_client() {
        assert!(runs_through_console_less_wsl("wsl.exe", true));
        assert!(runs_through_console_less_wsl(
            r"C:\Windows\System32\WSL.EXE",
            true
        ));
        assert!(!runs_through_console_less_wsl("wsl-wrapper.exe", true));
        assert!(!runs_through_console_less_wsl("bash", true));
        // Elsewhere the written program is kept: the helper only knows the
        // bare Windows client name and would lose a path that is off `PATH`.
        assert!(!runs_through_console_less_wsl("/opt/tools/wsl.exe", false));
        assert!(!runs_through_console_less_wsl("wsl", false));
    }

    #[test]
    fn build_gh_command_with_shell_prefix() {
        let cmd = build_gh_command("wsl.exe -d Ubuntu --");
        assert_eq!(cmd.get_program(), wsl_prefix_program("wsl.exe"));
        let args: Vec<_> = cmd.get_args().collect();
        assert_eq!(args, vec!["-d", "Ubuntu", "--", "gh"]);
    }

    #[test]
    fn build_gh_command_full_path_wsl_prefix() {
        let written = r"C:\Windows\System32\wsl.exe";
        let cmd = build_gh_command(&format!("{written} -d Ubuntu --"));
        assert_eq!(cmd.get_program(), wsl_prefix_program(written));
        let args: Vec<_> = cmd.get_args().collect();
        assert_eq!(args, vec!["-d", "Ubuntu", "--", "gh"]);
    }

    #[test]
    fn build_gh_command_whitespace_only_prefix() {
        let cmd = build_gh_command("   ");
        assert_eq!(cmd.get_program(), "gh");
        assert_eq!(cmd.get_args().collect::<Vec<_>>().len(), 0);
    }

    #[test]
    fn build_gh_command_simple_shell() {
        let cmd = build_gh_command("bash");
        assert_eq!(cmd.get_program(), "bash");
        let args: Vec<_> = cmd.get_args().collect();
        assert_eq!(args, vec!["gh"]);
    }

    #[test]
    fn build_gh_command_double_quoted_arg() {
        let cmd = build_gh_command(r#"wsl.exe -d "My Distro" --"#);
        assert_eq!(cmd.get_program(), wsl_prefix_program("wsl.exe"));
        let args: Vec<_> = cmd.get_args().collect();
        assert_eq!(args, vec!["-d", "My Distro", "--", "gh"]);
    }

    #[test]
    fn build_gh_command_single_quoted_arg() {
        let cmd = build_gh_command("wsl.exe -d 'My Distro' --");
        assert_eq!(cmd.get_program(), wsl_prefix_program("wsl.exe"));
        let args: Vec<_> = cmd.get_args().collect();
        assert_eq!(args, vec!["-d", "My Distro", "--", "gh"]);
    }

    #[test]
    fn split_shell_prefix_basic() {
        assert_eq!(split_shell_prefix(""), Vec::<String>::new());
        assert_eq!(split_shell_prefix("   "), Vec::<String>::new());
        assert_eq!(split_shell_prefix("a b c"), vec!["a", "b", "c"]);
    }

    #[test]
    fn split_shell_prefix_quotes() {
        assert_eq!(split_shell_prefix(r#""hello world""#), vec!["hello world"]);
        assert_eq!(split_shell_prefix("'hello world'"), vec!["hello world"]);
        assert_eq!(
            split_shell_prefix(r#"cmd "arg one" 'arg two' plain"#),
            vec!["cmd", "arg one", "arg two", "plain"]
        );
    }

    #[test]
    fn split_shell_prefix_unclosed_quote() {
        // Unclosed quote: rest of string is one token
        assert_eq!(
            split_shell_prefix(r#"cmd "unclosed arg"#),
            vec!["cmd", "unclosed arg"]
        );
    }

    #[test]
    fn sanitize_filename_alphanumeric_preserved() {
        assert_eq!(sanitize_filename("pane-abc123"), "pane-abc123");
        assert_eq!(sanitize_filename("dp_test_1"), "dp_test_1");
    }

    #[test]
    fn sanitize_filename_special_chars_replaced() {
        assert_eq!(sanitize_filename("pane/../../etc"), "pane_______etc");
        assert_eq!(sanitize_filename("a b.c"), "a_b.c");
    }

    #[test]
    fn sanitize_filename_rejects_dot_dot_traversal() {
        assert_eq!(sanitize_filename(".."), "__");
        assert_eq!(sanitize_filename("foo..bar"), "foo__bar");
    }

    #[test]
    fn terminal_output_cache_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let data = "Hello terminal output \x1b[32mgreen\x1b[0m";
        save_terminal_output_cache_to(dir.path(), "pane-test123", data).unwrap();
        let loaded = load_terminal_output_cache_from(dir.path(), "pane-test123").unwrap();
        assert_eq!(loaded, data);
    }

    #[test]
    fn save_cache_rejects_empty_pane_id() {
        let dir = tempfile::tempdir().unwrap();
        let result = save_terminal_output_cache_to(dir.path(), "", "data");
        assert_eq!(result.unwrap_err(), "Empty pane ID");
    }

    #[test]
    fn load_cache_rejects_empty_pane_id() {
        let dir = tempfile::tempdir().unwrap();
        let result = load_terminal_output_cache_from(dir.path(), "");
        assert_eq!(result.unwrap_err(), "Empty pane ID");
    }

    #[test]
    fn clean_terminal_output_cache_removes_orphans() {
        let dir = tempfile::tempdir().unwrap();
        save_terminal_output_cache_to(dir.path(), "pane-keep", "data").unwrap();
        save_terminal_output_cache_to(dir.path(), "pane-orphan", "data").unwrap();
        save_terminal_output_cache_to(dir.path(), "pane-also-orphan", "data").unwrap();

        let removed = clean_terminal_output_cache_in(dir.path(), &["pane-keep".into()]).unwrap();
        assert_eq!(removed, 2);
        // Verify via load
        assert!(load_terminal_output_cache_from(dir.path(), "pane-keep").is_ok());
        assert!(load_terminal_output_cache_from(dir.path(), "pane-orphan").is_err());
    }

    #[test]
    fn clean_cache_skips_non_dat_files() {
        let dir = tempfile::tempdir().unwrap();
        save_terminal_output_cache_to(dir.path(), "pane-keep", "data").unwrap();
        // Create a non-.dat file in the terminal-output directory
        let non_dat = dir.path().join("terminal-output").join("readme.txt");
        std::fs::write(&non_dat, "do not delete").unwrap();

        let removed = clean_terminal_output_cache_in(dir.path(), &["pane-keep".into()]).unwrap();
        assert_eq!(removed, 0);
        // Non-.dat file should still exist
        assert!(non_dat.exists());
    }

    #[test]
    fn clean_cache_filters_empty_pane_ids() {
        let dir = tempfile::tempdir().unwrap();
        save_terminal_output_cache_to(dir.path(), "pane-a", "data").unwrap();
        // Empty string in active list should not match everything
        let removed =
            clean_terminal_output_cache_in(dir.path(), &["".into(), "pane-a".into()]).unwrap();
        assert_eq!(removed, 0);
    }

    // IPC dispatch tests moved to ipc_dispatch.rs
    // Remaining tests below are for functions that stay in mod.rs

    #[test]
    fn is_monospace_detects_consolas() {
        use font_kit::source::SystemSource;
        let source = SystemSource::new();
        // Consolas is always present on Windows
        if let Ok(family) = source.select_family_by_name("Consolas") {
            if let Some(handle) = family.fonts().first() {
                if let Ok(font) = handle.load() {
                    assert!(
                        is_monospace(&font),
                        "Consolas should be detected as monospace"
                    );
                }
            }
        }
    }

    #[test]
    fn is_monospace_rejects_arial() {
        use font_kit::source::SystemSource;
        let source = SystemSource::new();
        // Arial is always present on Windows and is proportional
        if let Ok(family) = source.select_family_by_name("Arial") {
            if let Some(handle) = family.fonts().first() {
                if let Ok(font) = handle.load() {
                    assert!(
                        !is_monospace(&font),
                        "Arial should not be detected as monospace"
                    );
                }
            }
        }
    }

    #[test]
    fn is_monospace_detects_cjk_monospace_font() {
        use font_kit::source::SystemSource;
        let source = SystemSource::new();
        // JetBrainsMonoBigHangul has isFixedPitch=0 in post table (CJK double-width)
        // but Latin chars 'i' and 'M' share the same advance width — it IS monospace
        if let Ok(family) = source.select_family_by_name("JetBrainsMonoBigHangul") {
            if let Some(handle) = family.fonts().first() {
                if let Ok(font) = handle.load() {
                    assert!(
                        is_monospace(&font),
                        "JetBrainsMonoBigHangul should be detected as monospace"
                    );
                }
            }
        }
    }

    #[test]
    fn list_system_monospace_fonts_returns_known_fonts() {
        let result = list_system_monospace_fonts().expect("should enumerate fonts");
        // Should contain at least one well-known monospace font per platform
        #[cfg(windows)]
        assert!(
            result.iter().any(|f| f == "Consolas"),
            "System monospace fonts should include Consolas, got: {:?}",
            &result[..result.len().min(10)]
        );
        #[cfg(not(windows))]
        assert!(
            result
                .iter()
                .any(|f| f.contains("Mono") || f.contains("mono")),
            "System monospace fonts should include at least one *Mono* font, got: {:?}",
            &result[..result.len().min(10)]
        );
        // Should NOT contain proportional fonts
        assert!(
            !result.iter().any(|f| f == "Arial"),
            "System monospace fonts should not include Arial"
        );
        // JetBrainsMonoBigHangul may not be installed on all systems
        #[cfg(windows)]
        assert!(
            result.iter().any(|f| f == "JetBrainsMonoBigHangul"),
            "System monospace fonts should include JetBrainsMonoBigHangul"
        );
    }

    // --- cwd_receive initialization tests ---

    #[test]
    fn terminal_session_defaults_cwd_receive_true() {
        let session = TerminalSession::new("t1".into(), TerminalConfig::default());
        assert!(
            session.cwd_receive,
            "New terminal should default to cwd_receive=true"
        );
    }

    // (moved tests removed — see ipc_dispatch.rs)

    // -- get_terminal_summaries tests --

    #[test]
    fn get_terminal_summaries_empty_ids() {
        let state = AppState::new();
        let result = get_terminal_summaries_inner(&[], &state).unwrap();
        assert!(result.is_empty());
    }

    #[test]
    fn get_terminal_summaries_returns_session_data() {
        let state = AppState::new();
        {
            let mut terminals = state.terminals.lock().unwrap();
            let mut session = TerminalSession::new("t1".into(), TerminalConfig::default());
            session.cwd = Some("/home/user".into());
            session.branch = Some("main".into());
            session.last_command = Some("cargo test".into());
            session.last_exit_code = Some(0);
            session.last_command_at = Some(12345);
            terminals.insert("t1".into(), session);
        }
        {
            let mut buffers = state.output_buffers.lock().unwrap();
            buffers.insert(
                "t1".into(),
                crate::output_buffer::TerminalOutputBuffer::default(),
            );
        }

        let result = get_terminal_summaries_inner(&["t1".into()], &state).unwrap();
        assert_eq!(result.len(), 1);
        let t = &result[0];
        assert_eq!(t.id, "t1");
        assert_eq!(t.cwd.as_deref(), Some("/home/user"));
        assert_eq!(t.branch.as_deref(), Some("main"));
        assert_eq!(t.last_command.as_deref(), Some("cargo test"));
        assert_eq!(t.last_exit_code, Some(0));
        assert_eq!(t.last_command_at, Some(12345));
        assert_eq!(t.profile, "PowerShell");
    }

    #[test]
    fn get_terminal_summaries_skips_missing_ids() {
        let state = AppState::new();
        let result = get_terminal_summaries_inner(&["nonexistent".into()], &state).unwrap();
        assert!(result.is_empty());
    }

    #[test]
    fn get_terminal_summaries_includes_claude_detection() {
        let state = AppState::new();
        {
            let mut terminals = state.terminals.lock().unwrap();
            terminals.insert(
                "t1".into(),
                TerminalSession::new("t1".into(), TerminalConfig::default()),
            );
        }
        {
            let mut buffers = state.output_buffers.lock().unwrap();
            buffers.insert(
                "t1".into(),
                crate::output_buffer::TerminalOutputBuffer::default(),
            );
        }
        state
            .known_claude_terminals
            .lock()
            .unwrap()
            .insert("t1".into());

        let result = get_terminal_summaries_inner(&["t1".into()], &state).unwrap();
        assert!(result[0].is_claude);
    }

    #[test]
    fn get_terminal_summaries_no_deadlock_with_claude_banner_and_cache() {
        // Regression (PR #292 review): get_terminal_summaries_inner held
        // known_claude_terminals (#3) while detect_terminal_state ->
        // detect_interactive_app_from_live_title -> sync_known_caches re-locked
        // the same mutex. std Mutex is non-reentrant, so that self-deadlocks.
        // A "Claude Code" OSC title in the buffer reaches sync_known_caches via
        // the direct-title path without needing a live process, reproducing the
        // hang deterministically. The earlier empty-buffer tests dodged it
        // because detect_terminal_state early-returns on an empty recent window.
        use std::sync::Arc;
        use std::time::{Duration, Instant};

        let state = Arc::new(AppState::new());
        {
            let mut terminals = state.terminals.lock().unwrap();
            terminals.insert(
                "t1".into(),
                TerminalSession::new("t1".into(), TerminalConfig::default()),
            );
        }
        {
            let mut buffers = state.output_buffers.lock().unwrap();
            let mut buf = crate::output_buffer::TerminalOutputBuffer::default();
            buf.push(b"\x1b]0;Claude Code\x07");
            buffers.insert("t1".into(), buf);
        }
        state
            .known_claude_terminals
            .lock()
            .unwrap()
            .insert("t1".into());

        // Run on a worker thread and assert completion within a timeout so a
        // regression surfaces as a test FAILURE, not an infinite CI hang.
        let worker = Arc::clone(&state);
        let handle =
            std::thread::spawn(move || get_terminal_summaries_inner(&["t1".into()], &worker));
        let start = Instant::now();
        while !handle.is_finished() {
            assert!(
                start.elapsed() < Duration::from_secs(10),
                "get_terminal_summaries_inner deadlocked while a terminal was in known_claude_terminals"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        let result = handle.join().unwrap().unwrap();
        assert_eq!(result.len(), 1);
        assert!(result[0].is_claude);
        assert!(matches!(
            result[0].activity,
            crate::terminal::TerminalActivity::InteractiveApp { .. }
        ));
    }

    #[test]
    fn detect_all_states_and_terminal_summaries_share_forward_lock_order() {
        use std::sync::{mpsc, Arc};
        use std::time::Duration;

        let state = Arc::new(AppState::new());
        state.terminals.lock().unwrap().insert(
            "t1".into(),
            TerminalSession::new("t1".into(), TerminalConfig::default()),
        );
        state.output_buffers.lock().unwrap().insert(
            "t1".into(),
            crate::output_buffer::TerminalOutputBuffer::default(),
        );

        let (detector_locked_tx, detector_locked_rx) = mpsc::channel();
        let (release_detector_tx, release_detector_rx) = mpsc::channel();
        let detector_state = Arc::clone(&state);
        let detector_hook_state = Arc::clone(&state);
        let detector = std::thread::spawn(move || {
            crate::activity::detect_all_terminal_states_after_terminals_lock(
                &detector_state,
                || {
                    assert!(
                        detector_hook_state.output_buffers.try_lock().is_ok(),
                        "detect-all must not acquire output_buffers before terminals"
                    );
                    detector_locked_tx.send(()).unwrap();
                    release_detector_rx.recv().unwrap();
                },
            )
        });
        detector_locked_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("detector must hold terminals before output_buffers");

        let (summary_started_tx, summary_started_rx) = mpsc::channel();
        let (summary_done_tx, summary_done_rx) = mpsc::channel();
        let summary_state = Arc::clone(&state);
        let summary = std::thread::spawn(move || {
            summary_started_tx.send(()).unwrap();
            let result = get_terminal_summaries_inner(&["t1".into()], &summary_state);
            summary_done_tx.send(()).unwrap();
            result
        });
        summary_started_rx
            .recv_timeout(Duration::from_secs(2))
            .unwrap();
        std::thread::sleep(Duration::from_millis(50));
        release_detector_tx.send(()).unwrap();

        assert!(detector.join().unwrap().is_ok());
        summary_done_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("opposite summary path must not deadlock with detect-all");
        assert!(summary.join().unwrap().is_ok());
    }

    #[test]
    fn get_terminal_summaries_includes_notifications() {
        let state = AppState::new();
        {
            let mut terminals = state.terminals.lock().unwrap();
            terminals.insert(
                "t1".into(),
                TerminalSession::new("t1".into(), TerminalConfig::default()),
            );
        }
        {
            let mut buffers = state.output_buffers.lock().unwrap();
            buffers.insert(
                "t1".into(),
                crate::output_buffer::TerminalOutputBuffer::default(),
            );
        }
        // Add 2 unread + 1 read notification
        {
            let mut notifs = state.notifications.lock().unwrap();
            notifs.push(TerminalNotification {
                id: 1,
                terminal_id: "t1".into(),
                message: "old".into(),
                level: "info".into(),
                created_at: 100,
                read_at: Some(200),
            });
            notifs.push(TerminalNotification {
                id: 2,
                terminal_id: "t1".into(),
                message: "unread1".into(),
                level: "error".into(),
                created_at: 300,
                read_at: None,
            });
            notifs.push(TerminalNotification {
                id: 3,
                terminal_id: "t1".into(),
                message: "unread2".into(),
                level: "warning".into(),
                created_at: 400,
                read_at: None,
            });
        }

        let result = get_terminal_summaries_inner(&["t1".into()], &state).unwrap();
        assert_eq!(result[0].unread_notification_count, 2);
        let latest = result[0].latest_notification.as_ref().unwrap();
        assert_eq!(latest.message, "unread2");
        assert_eq!(latest.created_at, 400);
    }

    // -- mark_notifications_read tests --

    #[test]
    fn mark_notifications_read_sets_read_at() {
        let state = AppState::new();
        {
            let mut notifs = state.notifications.lock().unwrap();
            notifs.push(TerminalNotification {
                id: 1,
                terminal_id: "t1".into(),
                message: "test".into(),
                level: "info".into(),
                created_at: 100,
                read_at: None,
            });
            notifs.push(TerminalNotification {
                id: 2,
                terminal_id: "t2".into(),
                message: "other".into(),
                level: "info".into(),
                created_at: 200,
                read_at: None,
            });
        }

        // Mark t1 as read
        let now_ms = 999u64;
        {
            let mut notifs = state.notifications.lock().unwrap();
            for n in notifs.iter_mut() {
                if n.terminal_id == "t1" && n.read_at.is_none() {
                    n.read_at = Some(now_ms);
                }
            }
        }

        let notifs = state.notifications.lock().unwrap();
        assert!(notifs[0].read_at.is_some()); // t1 marked
        assert!(notifs[1].read_at.is_none()); // t2 untouched
    }

    // -- evict_old_notifications tests --

    #[test]
    fn evict_removes_oldest_read_notifications() {
        let mut notifs: Vec<TerminalNotification> = Vec::new();
        // Fill with MAX_NOTIFICATIONS + 5 notifications, all read
        for i in 0..(MAX_NOTIFICATIONS + 5) {
            notifs.push(TerminalNotification {
                id: i as u64,
                terminal_id: "t1".into(),
                message: format!("msg-{i}"),
                level: "info".into(),
                created_at: i as u64,
                read_at: Some(1000),
            });
        }
        assert_eq!(notifs.len(), MAX_NOTIFICATIONS + 5);
        evict_old_notifications(&mut notifs);
        assert_eq!(notifs.len(), MAX_NOTIFICATIONS);
        // Oldest 5 should be removed
        assert_eq!(notifs[0].id, 5);
    }

    #[test]
    fn evict_preserves_unread_notifications() {
        let mut notifs: Vec<TerminalNotification> = Vec::new();
        // Fill with MAX_NOTIFICATIONS + 3: first 3 are unread, rest are read
        for i in 0..(MAX_NOTIFICATIONS + 3) {
            notifs.push(TerminalNotification {
                id: i as u64,
                terminal_id: "t1".into(),
                message: format!("msg-{i}"),
                level: "info".into(),
                created_at: i as u64,
                read_at: if i < 3 { None } else { Some(1000) },
            });
        }
        evict_old_notifications(&mut notifs);
        // All 3 unread should survive; 3 oldest read removed
        let unread_count = notifs.iter().filter(|n| n.read_at.is_none()).count();
        assert_eq!(unread_count, 3);
        assert_eq!(notifs.len(), MAX_NOTIFICATIONS);
    }

    #[test]
    fn evict_noop_under_limit() {
        let mut notifs: Vec<TerminalNotification> = vec![TerminalNotification {
            id: 1,
            terminal_id: "t1".into(),
            message: "msg".into(),
            level: "info".into(),
            created_at: 100,
            read_at: Some(200),
        }];
        evict_old_notifications(&mut notifs);
        assert_eq!(notifs.len(), 1);
    }

    // -- close_terminal cleans up notifications --

    #[test]
    fn close_terminal_removes_notifications() {
        let state = AppState::new();
        {
            let mut notifs = state.notifications.lock().unwrap();
            notifs.push(TerminalNotification {
                id: 1,
                terminal_id: "t1".into(),
                message: "test".into(),
                level: "info".into(),
                created_at: 100,
                read_at: None,
            });
            notifs.push(TerminalNotification {
                id: 2,
                terminal_id: "t2".into(),
                message: "other".into(),
                level: "info".into(),
                created_at: 200,
                read_at: None,
            });
        }
        // Simulate close_terminal_session cleanup for t1
        {
            let mut notifs = state.notifications.lock().unwrap();
            notifs.retain(|n| n.terminal_id != "t1");
        }
        let notifs = state.notifications.lock().unwrap();
        assert_eq!(notifs.len(), 1);
        assert_eq!(notifs[0].terminal_id, "t2");
    }

    // file_ops tests (FileViewerContent, list_directory) moved to file_ops.rs
}
