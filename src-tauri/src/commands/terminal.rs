use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};

use crate::activity;
use crate::claude_activity;
use crate::claude_bullet;
use crate::codex_activity;
use crate::constants::*;
use crate::lock_ext::MutexExt;
use crate::osc;
use crate::osc_hooks::{self, CommandStatusField, OscAction};
use crate::path_utils;
use crate::pty;
use crate::pty_geometry::{self, TerminalGeometryCapabilities};
use crate::pty_trace;
use crate::remote_server::{begin_human_control_operation, HumanControlOrigin, HumanControlPermit};
use crate::state::AppState;
use crate::terminal::{InitialExecutionHost, SyncGroup, TerminalConfig, TerminalSession};
use crate::terminal_output;
use crate::terminal_protocol::encode_terminal_input;

use super::terminal_output_delivery::start_production_terminal_output_delivery;

/// Resolve whether Claude Code is currently detected for `terminal_id`,
/// combining the per-terminal `claude_detected` atomic with the shared
/// `known_claude_terminals` set.
///
/// Two detection sources populate Claude state but do not share a single
/// sink:
/// - The PTY callback's title state machine (this file) sets the atomic AND
///   inserts into the set when it sees a "Claude Code" title.
/// - The `mark_claude_terminal` command (called by the frontend when it
///   recognizes a `claude` command from OSC 133;E) inserts into the set
///   only — the atomic stays false because it lives on per-terminal PTY
///   callback state that the command handler cannot reach.
///
/// Without this fallback, a command-detected session whose first title is a
/// spinner-only title (e.g. "✶ Task", "⠋ Working") would be invisible to
/// `process_claude_title`: `was_detected=false` means the working/idle
/// block is skipped, `claude_was_working` never becomes true, and the
/// eventual ✳ idle transition produces no completion notification.
///
/// When the atomic is false but the set contains the ID, the atomic is
/// synced so subsequent OSC 0/2 events on the same terminal take the fast
/// path without re-locking the set.
fn resolve_claude_detected(
    atomic: &AtomicBool,
    known: &Mutex<HashSet<String>>,
    terminal_id: &str,
) -> bool {
    if atomic.load(Ordering::Relaxed) {
        return true;
    }
    let in_known = known
        .lock_or_err()
        .map(|set| set.contains(terminal_id))
        .unwrap_or(false);
    if in_known {
        atomic.store(true, Ordering::Relaxed);
    }
    in_known
}

/// Apply a `ClaudeTitleResult` to a terminal session's Claude-related
/// fields. Pure mutation over `&mut TerminalSession` — no locks, no IPC.
/// The caller emits `EVENT_CLAUDE_MESSAGE_CHANGED` when the return value
/// is `true`.
///
/// Extracted from the PTY OSC 0/2 handler so the three cases
/// (exit / in-session working / in-session non-working) can be unit-tested
/// directly against `TerminalSession` without spinning up a PTY. The
/// function is a no-op for results that represent neither an exit nor an
/// active Claude session, mirroring the caller's outer guard — this
/// duplication is intentional defense-in-depth so a future caller that
/// forgets the guard cannot silently corrupt state.
///
/// `title` is the raw OSC 0/2 payload (including any spinner prefix) and
/// is stored in `claude_last_working_title` only when `cr.now_working` is
/// true. Any other non-exit title invalidates the remembered working
/// title so a later ✳ idle cannot reach into a stale value from before a
/// working→plain transition.
fn apply_claude_title_state(
    session: &mut TerminalSession,
    cr: &claude_activity::ClaudeTitleResult,
    title: &str,
    new_message: Option<&str>,
) -> bool {
    if !cr.exited && !cr.in_claude_session {
        return false;
    }
    let mut message_changed = false;
    if cr.exited {
        session.claude_was_working = false;
        session.claude_last_working_title = None;
        if session.claude_message.is_some() {
            session.claude_message = None;
            message_changed = true;
        }
    } else {
        session.claude_was_working = cr.now_working;
        session.claude_last_working_title = if cr.now_working {
            Some(title.to_string())
        } else {
            None
        };
        if let Some(msg) = new_message {
            if session.claude_message.as_deref() != Some(msg) {
                session.claude_message = Some(msg.to_string());
                message_changed = true;
            }
        }
    }
    message_changed
}

#[derive(Debug, Eq, PartialEq)]
enum ValidatedStartupOverride {
    Claude(String),
    Codex(String),
    CodexFresh(String),
    Grok(String),
}

impl ValidatedStartupOverride {
    fn session_restore(&self) -> Option<(&'static str, String)> {
        let (provider, command) = match self {
            Self::Claude(command) => ("claude", command),
            Self::Codex(command) => ("codex", command),
            Self::CodexFresh(_) => return None,
            Self::Grok(command) => ("grok", command),
        };
        // Validation already requires the final token to be one safe resume ID.
        command
            .split_whitespace()
            .last()
            .map(|id| (provider, id.to_owned()))
    }
}

#[derive(Debug, Eq, PartialEq)]
struct TerminalStartupPlan {
    command: String,
    arm_native_windows_codex_color_probe: bool,
}

fn plan_terminal_startup(
    viewer_startup: String,
    validated_override: Option<ValidatedStartupOverride>,
    profile_startup: String,
    initial_execution_host: InitialExecutionHost,
    windows: bool,
) -> TerminalStartupPlan {
    if !viewer_startup.is_empty() {
        return TerminalStartupPlan {
            command: viewer_startup,
            arm_native_windows_codex_color_probe: false,
        };
    }

    match validated_override {
        Some(
            ValidatedStartupOverride::Codex(command)
            | ValidatedStartupOverride::CodexFresh(command),
        ) => {
            let codex_launcher_host = InitialExecutionHost::classify_spawn_target(
                command.split_whitespace().next(),
                windows,
            );
            TerminalStartupPlan {
                command,
                arm_native_windows_codex_color_probe: initial_execution_host
                    == InitialExecutionHost::NativeWindows
                    && codex_launcher_host == InitialExecutionHost::NativeWindows,
            }
        }
        Some(ValidatedStartupOverride::Claude(command)) => TerminalStartupPlan {
            command,
            arm_native_windows_codex_color_probe: false,
        },
        Some(ValidatedStartupOverride::Grok(command)) => TerminalStartupPlan {
            command,
            arm_native_windows_codex_color_probe: false,
        },
        None => TerminalStartupPlan {
            command: profile_startup,
            arm_native_windows_codex_color_probe: false,
        },
    }
}

fn initial_execution_host_for_terminal(
    command_line: &str,
    profile: &str,
    windows: bool,
) -> InitialExecutionHost {
    let effective_command_line = if command_line.is_empty() {
        TerminalSession::profile_command_line(profile)
    } else {
        command_line
    };
    InitialExecutionHost::classify_spawn_target(
        effective_command_line.split_whitespace().next(),
        windows,
    )
}

// A daemon can replay the same Exit to a reconnecting output proxy.
// The old and new observers share one notification for this shell.
fn quick_exit_notifier(channel: tauri::ipc::Channel<u32>) -> Arc<dyn Fn(u32) + Send + Sync> {
    let sent = std::sync::Once::new();
    Arc::new(move |code| {
        sent.call_once(|| {
            let _ = channel.send(code);
        });
    })
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn create_terminal_session(
    id: String,
    profile: String,
    cols: u16,
    rows: u16,
    sync_group: String,
    cwd_send: Option<bool>,
    cwd_receive: Option<bool>,
    cwd: Option<String>,
    inherit_cwd_from_profile: Option<String>,
    startup_command_override: Option<String>,
    viewer: Option<super::ViewerStartupRequest>,
    startup_colors: Option<crate::terminal::StartupColorReplies>,
    quick_exit: Option<tauri::ipc::JavaScriptChannelId>,
    resume_quick: Option<bool>,
    webview: tauri::Webview,
    state: State<'_, Arc<AppState>>,
    app: AppHandle,
) -> Result<TerminalSession, String> {
    tracing::debug!(terminal_id = %id, ?cwd, ?inherit_cwd_from_profile, "planning inherited terminal CWD");
    let cwd = super::terminal_inherited_cwd::resolve(cwd, inherit_cwd_from_profile, &profile).await;
    create_terminal_session_inner(
        id,
        profile,
        cols,
        rows,
        sync_group,
        cwd_send,
        cwd_receive,
        cwd,
        startup_command_override,
        viewer,
        &state,
        app,
        None,
        startup_colors,
        quick_exit.map(|id| id.channel_on(webview)),
        resume_quick.unwrap_or(false),
    )
    .await
}

// Shared bring-up keeps OSC, credit, listener-first attach and adoption on the
// existing pipeline. Reconnect only changes lifecycle ownership and fallback.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn create_terminal_session_inner(
    id: String,
    profile: String,
    cols: u16,
    rows: u16,
    sync_group: String,
    cwd_send: Option<bool>,
    cwd_receive: Option<bool>,
    cwd: Option<String>,
    startup_command_override: Option<String>,
    viewer: Option<super::ViewerStartupRequest>,
    state: &Arc<AppState>,
    app: AppHandle,
    reconnect_generation: Option<u64>,
    startup_colors: Option<crate::terminal::StartupColorReplies>,
    quick_exit: Option<tauri::ipc::Channel<u32>>,
    resume_quick: bool,
) -> Result<TerminalSession, String> {
    if resume_quick && (quick_exit.is_none() || reconnect_generation.is_some()) {
        return Err("Quick terminal handoff requires its exit channel".into());
    }
    let _checkpoint_permit = state.session_checkpoint.begin_terminal_creation(&id).await;
    // Do not claim while queued behind a finalized close checkpoint: that
    // checkpoint's cleanup must be able to acquire this same lifecycle claim.
    let _reconnect_claim = reconnect_generation
        .map(|_| state.terminal_output_reconnects.reconnect(&id))
        .transpose()?;
    // Admit lifecycle mutation before human-control ownership. Waiting on
    // finalization while already holding a human permit would prevent that
    // finalization from draining the very operation waiting for it.
    let reconnect_control_permit = reconnect_generation
        .map(|_| begin_human_control_operation(state, HumanControlOrigin::Local, &id))
        .transpose()?;
    // Inject LX_ENDPOINT_FILE and LX_AUTOMATION_PORT env vars. Both stay
    // valid for a shell that outlives this GUI (ADR-0304).
    let mut env = Vec::new();
    if let Ok(path_lock) = state.ipc_socket_path.lock_or_err() {
        // The path is fixed, so a terminal created before this GUI publishes
        // the file still finds it once published.
        if path_lock.is_some() {
            if let Some(file) = crate::lx_endpoint::endpoint_file_path() {
                env.push((
                    ENV_LX_ENDPOINT_FILE.to_string(),
                    file.to_string_lossy().into_owned(),
                ));
            }
        }
    }
    // The destination is fixed even while the listener is unavailable. A
    // child spawned during a failure must work after an in-app server retry.
    env.push((
        ENV_LX_AUTOMATION_PORT.to_string(),
        crate::automation_server::automation_port().to_string(),
    ));

    // Look up the profile's command_line, startup_command, and starting_directory from settings
    let settings = crate::settings::load_settings();
    let matched_profile = settings.profiles.iter().find(|p| p.name == profile);
    let command_line = matched_profile
        .map(|p| p.command_line.clone())
        .unwrap_or_default();
    if viewer.is_some() && startup_command_override.is_some() {
        return Err("Viewer startup and startup command override are mutually exclusive".into());
    }

    let viewer_startup = if let Some(request) = viewer.as_ref() {
        let selected_profile = matched_profile
            .ok_or_else(|| format!("Terminal profile '{profile}' does not exist"))?;
        let default_wsl_distro =
            super::viewer_requires_default_wsl_distro(request, selected_profile)
                .then(path_utils::get_default_wsl_distro)
                .flatten();
        super::build_viewer_startup(
            request,
            selected_profile,
            &settings.file_explorer.extension_viewers,
            default_wsl_distro.as_deref(),
        )?
    } else {
        String::new()
    };

    // The unstructured override is reserved for exact Claude/Codex resume
    // commands. The launch command prefix is re-derived from settings here, so a
    // caller cannot smuggle flags the user did not configure.
    let validated_override = startup_command_override.and_then(|command| {
        if command
            == crate::settings::agent_command::resolve_agent_command(
                &settings.codex.command,
                crate::settings::agent_command::DEFAULT_CODEX_COMMAND,
            )
        {
            Some(ValidatedStartupOverride::CodexFresh(command))
        } else if super::is_valid_claude_startup_command_override(
            &command,
            &settings.claude.command,
        ) {
            Some(ValidatedStartupOverride::Claude(command))
        } else if super::is_valid_codex_startup_command_override(&command, &settings.codex.command)
        {
            Some(ValidatedStartupOverride::Codex(command))
        } else if super::is_valid_grok_startup_command_override(&command, &settings.grok.command) {
            Some(ValidatedStartupOverride::Grok(command))
        } else {
            None
        }
    });
    let session_restore = if viewer_startup.is_empty() {
        validated_override
            .as_ref()
            .and_then(ValidatedStartupOverride::session_restore)
    } else {
        None
    };
    let profile_startup = matched_profile
        .filter(|_| quick_exit.is_none())
        .map(|p| p.startup_command.clone())
        .unwrap_or_default();
    // Match the same effective executable that the PTY spawn path classifies.
    // Only a validated native Windows Codex restore arms the one-shot stale
    // OSC 10/11 reply guard; launch timing remains unchanged on every host.
    let initial_execution_host =
        initial_execution_host_for_terminal(&command_line, &profile, cfg!(windows));
    let startup_plan = plan_terminal_startup(
        viewer_startup,
        validated_override,
        profile_startup,
        initial_execution_host,
        cfg!(windows),
    );
    let starting_directory = cwd.filter(|c| !c.is_empty()).unwrap_or_else(|| {
        matched_profile
            .map(|p| p.starting_directory.clone())
            .unwrap_or_default()
    });

    let config = TerminalConfig {
        profile,
        command_line,
        startup_command: startup_plan.command,
        starting_directory,
        cols,
        rows,
        sync_group: sync_group.clone(),
        env,
        advertise_true_color: settings.terminal.advertise_true_color,
    };

    // Resolve the PTY owner before reserving anything, so an unreachable
    // daemon fails this create without a generation to roll back. Starting a
    // daemon may block briefly, so keep it off the async executor.
    // Only the first create of an id in this GUI process may adopt: later
    // creates are restarts, profile changes or remounts that want a fresh
    // child, never a session this GUI already let go of.
    let allow_adopt = !state.pty_daemon_adoption_seen.lock_or_err()?.contains(&id);
    let backend_terminal_id = id.clone();
    let backend_profile = config.profile.clone();
    // A daemon keeps sessions this long with no GUI (ADR-0312); its
    // presence connection reports a changed value.
    crate::pty_daemon::set_grace_minutes(settings.terminal.pty_daemon_grace_minutes);
    let mut quick_exit = quick_exit.map(quick_exit_notifier);
    let backend = if let Some(generation) = reconnect_generation {
        let handle = state
            .pty_handles
            .lock_or_err()?
            .get(&id)
            .cloned()
            .ok_or("Terminal no longer exists")?;
        if handle.terminal_generation() != generation {
            return Err("Terminal generation changed before reconnect".into());
        }
        quick_exit = handle.quick_exit.clone();
        let owner = handle
            .display_context_owner
            .clone()
            .ok_or("This terminal has no PTY daemon session to reconnect")?;
        pty::PtyBackend::Reconnect {
            owner,
            missed_output: Arc::default(),
        }
    } else {
        // Quick IDs are unique per shell. Only a startup handoff may adopt
        // one, and a failed handoff must never create a different child.
        let allow_adopt = allow_adopt && quick_exit.is_none();
        tokio::task::spawn_blocking(move || {
            if resume_quick {
                crate::pty_daemon::resume_quick_backend(&backend_terminal_id, &backend_profile)
            } else {
                Ok(crate::pty_daemon::terminal_backend(
                    &backend_terminal_id,
                    &backend_profile,
                    allow_adopt,
                ))
            }
        })
        .await
        .map_err(|error| format!("PTY backend selection panicked: {error}"))??
    };
    let codex_startup_color_probe = startup_plan
        .arm_native_windows_codex_color_probe
        .then(|| Arc::new(crate::terminal::NativeWindowsCodexColorProbeGuard::armed()));
    let startup_colors = startup_colors
        .filter(|_| {
            startup_plan.arm_native_windows_codex_color_probe && reconnect_generation.is_none()
        })
        .and_then(crate::terminal::StartupColorReplies::validated);
    let bootstrap_da_reply =
        cfg!(windows).then(|| Arc::new(crate::terminal::TerminalBootstrapDaReplyGuard::armed()));
    let mut session = TerminalSession::new(id.clone(), config);
    session.config.env.push((
        laymux_agent_hook::runtime::ENV_TOKEN.into(),
        session.agent_hook_token.clone(),
    ));
    session.cwd_send = cwd_send.unwrap_or(true);
    session.cwd_receive = cwd_receive.unwrap_or(true);

    // Check and reserve while holding the terminal catalog lock. Close takes
    // the same lock before selecting a generation, so it cannot observe an
    // empty output registry and then tear down this newly-created id.
    let (output_registration, reconnect_retirement) = {
        let terminals = state.terminals.lock_or_err()?;
        let mut retirement = None;
        if let Some(generation) = reconnect_generation {
            let handles = state.pty_handles.lock_or_err()?;
            if !terminals.contains_key(&id)
                || handles
                    .get(&id)
                    .is_none_or(|handle| handle.terminal_generation() != generation)
            {
                return Err("Terminal changed during reconnect".into());
            }
            drop(handles);
            retirement = terminal_output::begin_terminal_output_retirement_for_close(
                &state.terminal_protocol_states,
                &state.output_buffers,
                &id,
            )?;
        } else if terminals.contains_key(&id) {
            return Err(format!("Session '{id}' already exists"));
        }

        // Install one generation-scoped protocol/ring session before PTY
        // output can arrive. Any error before `commit()` rolls this exact
        // generation back without touching a replacement session.
        let registration = terminal_output::register_terminal_output_session_with_geometry(
            &state.terminal_protocol_states,
            &state.output_buffers,
            &id,
            terminal_output::TerminalGeometry::new(session.config.cols, session.config.rows)?,
        )?;
        (registration, retirement)
    };
    if let Some(retirement) = reconnect_retirement {
        retirement.finish();
    }
    if let Some(generation) = reconnect_generation {
        let handle = state
            .pty_handles
            .lock_or_err()?
            .get(&id)
            .cloned()
            .filter(|handle| handle.terminal_generation() == generation)
            .ok_or("Terminal changed before detach")?;
        // Retirement first wakes a callback blocked on output credit. Shutdown
        // and reader completion happen outside every AppState lock.
        tokio::task::spawn_blocking(move || handle.detach_for_reconnect())
            .await
            .map_err(|e| format!("PTY detach failed: {e}"))??;
    }
    let output_session = output_registration.session();
    let delivery_app = app.clone();
    let fail_stop_app = app.clone();
    start_production_terminal_output_delivery(
        &output_session,
        state.render_incidents.clone(),
        terminal_output::desktop_notice_emitter(&output_session, move |event, notice| {
            delivery_app
                .emit(event, notice)
                .map_err(|error| format!("failed to emit terminal output v3 envelope: {error}"))
        }),
        Arc::new(move |notice| {
            if let Err(error) = fail_stop_app.emit(EVENT_TERMINAL_OUTPUT_FAIL_STOPPED, notice) {
                tracing::error!(
                    terminal_id = %notice.terminal_id,
                    generation = notice.generation,
                    reason = %notice.reason,
                    %error,
                    "failed to emit terminal output surface fail-stop notice"
                );
            }
        }),
    )?;
    // The listener is registered before create, but a startup command may emit
    // before the first attach RPC returns. Bootstrap credit makes that race
    // finite; the first desktop attach atomically replaces this lease.
    output_session.begin_desktop_output_bootstrap(TERMINAL_OUTPUT_DESKTOP_FLOW_WINDOW_BYTES)?;

    // Spawn PTY with unified OSC processing in the output callback.
    let terminal_id = id.clone();
    let app_clone = app.clone();
    let state_for_pty = Arc::clone(state);
    let burst = settings.terminal.output_activity_burst.sanitized();
    let pty_cb_state = Arc::new(activity::PtyCallbackState::new(
        burst.window_ms,
        burst.threshold,
        burst.throttle_ms,
        burst.volume_window_ms,
        burst.volume_threshold_bytes,
    ));
    // Published below, once the id-keyed tables are installed — see the
    // `terminals.insert` block. Registering here instead would leak the entry on
    // every spawn failure, because nothing has committed yet and no close will
    // run for this id.
    let registered_callback_state = Arc::clone(&pty_cb_state);
    let missed_output = match &backend {
        pty::PtyBackend::Daemon {
            adopt: Some(adoption),
            ..
        } => Some(Arc::clone(&adoption.missed_output)),
        pty::PtyBackend::Reconnect { missed_output, .. } => Some(Arc::clone(missed_output)),
        _ => None,
    };
    // An adopting terminal holds its OSC facts until it is registered below:
    // the missed backlog arrives at once, before the session is in the table
    // the facts update (ADR-0309).
    let osc_pass = Arc::new(TerminalOscPass {
        state: Arc::clone(state),
        app: app.clone(),
        terminal_id: id.clone(),
        terminal_generation: output_session.generation(),
        callback_state: Arc::clone(&pty_cb_state),
        presets: osc_hooks::default_presets(),
        gate: OscOutputGate::new(missed_output.is_some()),
        stream: Mutex::new(osc::OscStream::default()),
        #[cfg(windows)]
        output_session: Arc::clone(&output_session),
        missed_ring: Mutex::new(
            missed_output
                .is_some()
                .then(crate::output_buffer::TerminalOutputBuffer::default),
        ),
    });
    let callback_osc_pass = Arc::clone(&osc_pass);
    let callback_missed_output = missed_output;
    let pty_output_session = Arc::clone(&output_session);
    let callback_codex_startup_color_probe = codex_startup_color_probe.clone();
    let callback_bootstrap_da_reply = bootstrap_da_reply.clone();
    // Owned by the callback (no `Arc`): the closure is the only reader.
    let output_record_failures = AtomicU64::new(0);
    let terminal_generation = output_session.generation();
    let on_output = move |data: Vec<u8>| {
        // Retirement may wake a callback parked in the fatal record-error gate
        // just before close terminates the PTY handle. Drop any final queued
        // master reads without re-locking poisoned protocol state or emitting
        // repeated fatal diagnostics during that cleanup window.
        if pty_output_session.is_terminal_output_retired() {
            return crate::terminal_shutdown::retired_output_control(&pty_output_session);
        }
        // An adopted terminal's first bytes may be the backlog it missed
        // while detached: OSC facts only, never shown (ADR-0309).
        let missed_len = callback_missed_output
            .as_ref()
            .map_or(0, |missed| missed.take(data.len()));
        let (missed, data) = if missed_len == 0 {
            (Vec::new(), data)
        } else {
            let mut data = data;
            let live = data.split_off(missed_len);
            (data, live)
        };
        if data.is_empty() {
            callback_osc_pass.submit(&missed, &data, None);
            return pty::PtyOutputControl::Continue;
        }
        // Capture permission before waiting for desktop output credit. A pane
        // gaining focus during that wait cannot authorize earlier bytes.
        let clipboard_epoch = callback_osc_pass.live_clipboard_epoch();
        if pty_trace::is_pty_trace_enabled() {
            let signals = pty_trace::detect_terminal_signals(&data);
            tracing::info!(
                target: pty_trace::TARGET,
                terminal_id = %terminal_id,
                direction = "pty->ui",
                bytes = data.len(),
                signals = ?signals,
                preview = %pty_trace::summarize_terminal_bytes(&data),
                "PTY chunk"
            );
        }

        // This observation must precede publication to the desktop delivery
        // worker. Otherwise xterm can parse the query and race its response
        // back to the PTY before the startup guard knows which reply is stale.
        if let Some(guard) = callback_codex_startup_color_probe.as_ref() {
            if let Err(error) = guard.observe_output(&data) {
                if guard.should_report_observation_failure() {
                    tracing::error!(
                        terminal_id = %terminal_id,
                        %error,
                        "native Windows Codex startup color probe observation failed"
                    );
                }
            }
        }
        if let Some(guard) = callback_bootstrap_da_reply.as_ref() {
            if let Err(error) = guard.observe_output(&data) {
                if guard.should_report_observation_failure() {
                    tracing::error!(
                        terminal_id = %terminal_id,
                        %error,
                        "terminal bootstrap Primary DA query observation failed"
                    );
                }
            }
        }

        // The protocol gate and output ring are intentionally nested in the
        // documented protocol → output order so attach observes one prefix.
        // Every other AppState lock below remains independent of that pair.

        // Parse protocol modes, append bytes under one prefix gate, and enqueue
        // them for the bounded v3 delivery worker. Startup bytes remain in the
        // bootstrap ring until attach; this callback emits no per-read event.
        match pty_output_session.record_desktop_output(&data) {
            Ok(Some(_)) => {}
            Ok(None) => {
                tracing::debug!(
                    terminal_id = %terminal_id,
                    generation = pty_output_session.generation(),
                    "dropped PTY output from retired terminal generation"
                );
                return crate::terminal_shutdown::retired_output_control(&pty_output_session);
            }
            Err(err) => {
                if pty_output_session.is_terminal_output_retired() {
                    return crate::terminal_shutdown::retired_output_control(&pty_output_session);
                }
                // These bytes never reached the ring, so no sequence gap will
                // ever expose them and no repair can recover them. Continuing
                // with legacy events/OSC would make both producer boundedness
                // and exactly-once output false, so this generation fails
                // closed until close/rollback retires it.
                let dropped_total = output_record_failures.fetch_add(1, Ordering::Relaxed) + 1;
                tracing::warn!(
                    terminal_id = %terminal_id,
                    bytes = data.len(),
                    dropped_total,
                    error = %err,
                    "failed to record PTY output"
                );
                if err.requires_generation_teardown() {
                    return super::terminal_teardown::request_terminal_output_fatal_teardown(
                        &state_for_pty,
                        &app_clone,
                        &terminal_id,
                        &pty_output_session,
                        "record_desktop_output",
                    );
                }
                return pty::PtyOutputControl::Stop;
            }
        }

        // ── Output activity detection: two independent signals (ADR-0147) ──
        // DEC 2026 frame burst — see activity::BurstDetector for sliding window
        // + throttle logic. The scanner carries a 7-byte tail across calls so
        // markers straddling PTY chunk boundaries are still detected (see #232).
        //
        // Output volume — the app-agnostic floor. The frame path only sees apps
        // that draw fast enough to clear its threshold; Claude Code's 960ms
        // title spinner produces ~2 frames per 2s window and misses it entirely,
        // and no frame path exists for a plain shell spewing build logs. Both
        // are the same "pane is working" verdict, so both emit the same event
        // and either one alone keeps the frontend's 2s timer alive.
        //
        // Evaluate volume unconditionally (not in an `else`): a chunk can carry
        // both a frame marker and bulk output, and `record_bytes` has to see
        // every byte for its window sum to mean anything.
        let frame_burst =
            pty_cb_state.scan_dec_sync_marker(&data) && pty_cb_state.burst_detector.record_hit();
        let volume_burst = pty_cb_state.volume_detector.record_bytes(data.len());
        if frame_burst || volume_burst {
            // Keep rendering/volume activity independent of task lifecycle.
            // Codex decorations also redraw while idle; its completion comes
            // from the attributed rollout, never from this burst (ADR-0248).
            let source = if frame_burst { "frame" } else { "volume" };
            let _ = app_clone.emit(
                EVENT_TERMINAL_OUTPUT_ACTIVITY,
                serde_json::json!({ "terminalId": terminal_id, "source": source }),
            );
        }

        callback_osc_pass.submit(&missed, &data, clipboard_epoch);

        // Claude Code status message is updated in two places:
        // 1. Working title → strip spinner prefix → claude_message (in OSC title handler below)
        // 2. Task completion (working→idle) → extract from output buffer via claude_bullet (below)

        pty::PtyOutputControl::Continue
    };
    let spawned_pty = pty::spawn_pty_on_with_startup_colors(
        &backend,
        &session,
        terminal_generation,
        startup_colors,
        pty::PtyLifecycleHooks {
            require_adoption: resume_quick,
            on_child_exit: quick_exit
                .clone()
                .map(|notify| Box::new(move |code| notify(code)) as Box<dyn FnOnce(u32) + Send>),
            ..Default::default()
        },
        on_output,
    )?;
    session.initial_execution_host = spawned_pty.initial_execution_host;
    if let Some(metadata) = spawned_pty.adopted.as_ref() {
        super::terminal_display_context::restore(&mut session, metadata);
        // The adopted child authenticates its hooks with the token it was
        // started with.
        if let Some(token) = metadata.get(PTY_DAEMON_METADATA_AGENT_HOOK_TOKEN) {
            session.agent_hook_token = token.clone();
        } else if spawned_pty.handle.is_wsl_backed() {
            // A freshly generated token cannot disprove ownership of a child
            // we did not spawn. Keep such an adoption unverified.
            session.agent_hook_token.clear();
        }
        tracing::info!(terminal_id = %id, "adopted a running PTY daemon session");
    }
    // Adopting continues the child an earlier GUI left running: its resume
    // already happened and its startup probe is long over (ADR-0301). Decided
    // by the outcome, since the daemon may refuse an adoption and the
    // terminal then starts the requested child after all.
    let adopted = spawned_pty.adopted.is_some();
    let session_restore = session_restore.filter(|_| !adopted);
    if adopted {
        if let Some(guard) = codex_startup_color_probe.as_ref() {
            guard.disarm();
        }
        // The notify gate holds back startup noise, which an adopted child
        // left behind long ago; what it reported while detached is real
        // (ADR-0309).
        session.notify_gate_armed = true;
        // The title its agent set before an update handoff is not in the
        // missed output, and an idle agent sets no new one (ADR-0319).
        if let Some(title) = crate::update_title_handoff::take(&id, spawned_pty.handle.child_pid())
            .or_else(|| session.osc_title.clone())
        {
            osc_pass
                .gate
                .prepend_missed(crate::update_title_handoff::osc_title_sequence(&title));
        }
    }
    // Seed the CWD from the directory the PTY was actually started in. OSC 7 is
    // only accepted while the terminal is a plain shell (issue #215), so a pane
    // restored straight into `claude --resume` / `codex resume` is classified as
    // an interactive app from its first byte and would otherwise never register
    // a CWD at all — leaving every follower (sync-group `cd`, `GitHubView`,
    // MCP summaries) without a directory for the whole session.
    session.cwd = spawned_pty.resolved_cwd;
    let mut pty_handle = spawned_pty
        .handle
        .with_codex_startup_color_probe(codex_startup_color_probe)
        .with_bootstrap_da_reply(bootstrap_da_reply)
        .with_session_restore(session_restore);
    pty_handle.quick_exit = quick_exit;

    // Startup output can fail before the spawned handle is published. The
    // callback has already stopped its reader and marked this exact generation;
    // its registration guard owns rollback while this create path owns the
    // still-uninstalled OS handle.
    if output_session.fatal_teardown_requested() {
        return Err(terminate_uninstalled_pty(
            &pty_handle,
            format!(
                "terminal output generation {} failed during PTY creation",
                output_session.generation()
            ),
        ));
    }

    // Start notify gate fallback timer: arms the gate after NOTIFY_GATE_FALLBACK_MS
    // for shells without preexec (e.g., PowerShell without PSReadLine).
    {
        let state_for_timer = Arc::clone(state);
        let timer_terminal_id = id.clone();
        let timer_output_session = Arc::clone(&output_session);
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(NOTIFY_GATE_FALLBACK_MS));
            if let Ok(mut terms) = state_for_timer.terminals.lock_or_err() {
                let same_generation = terminal_output::terminal_output_session_for(
                    &state_for_timer.terminal_protocol_states,
                    &timer_terminal_id,
                )
                .ok()
                .flatten()
                .is_some_and(|current| Arc::ptr_eq(&current, &timer_output_session));
                if same_generation {
                    let Some(session) = terms.get_mut(&timer_terminal_id) else {
                        return;
                    };
                    session.notify_gate_armed = true;
                }
            }
        });
    }

    // Store session and PTY handle
    let mut result = TerminalSession::new(
        id.clone(),
        TerminalConfig {
            profile: session.config.profile.clone(),
            command_line: session.config.command_line.clone(),
            startup_command: session.config.startup_command.clone(),
            starting_directory: session.config.starting_directory.clone(),
            cols: session.config.cols,
            rows: session.config.rows,
            sync_group: session.config.sync_group.clone(),
            env: session.config.env.clone(),
            advertise_true_color: session.config.advertise_true_color,
        },
    );
    result.initial_execution_host = session.initial_execution_host;
    // The frontend store learns a CWD from `terminal-cwd-changed`, which only
    // fires on a *change*; the spawn seed has no event, so it rides back on the
    // create reply instead.
    result.cwd = session.cwd.clone();

    // Publish every id-keyed table and commit the output generation while the
    // terminal catalog lock excludes close/create for this id. In particular,
    // close cannot retire the generation between the terminal and PTY inserts.
    let mut terminals = match state.terminals.lock_or_err() {
        Ok(terminals) => terminals,
        Err(error) => {
            return Err(terminate_uninstalled_pty(&pty_handle, error.to_string()));
        }
    };
    if output_session.fatal_teardown_requested() {
        drop(terminals);
        return Err(terminate_uninstalled_pty(
            &pty_handle,
            format!(
                "terminal output generation {} failed before PTY handle installation",
                output_session.generation()
            ),
        ));
    }
    let mut groups = match state.sync_groups.lock_or_err() {
        Ok(groups) => groups,
        Err(error) => {
            drop(terminals);
            return Err(terminate_uninstalled_pty(&pty_handle, error.to_string()));
        }
    };
    let mut ptys = match state.pty_handles.lock_or_err() {
        Ok(ptys) => ptys,
        Err(error) => {
            drop(groups);
            drop(terminals);
            return Err(terminate_uninstalled_pty(&pty_handle, error.to_string()));
        }
    };
    if let Some(generation) = reconnect_generation {
        // Close/profile replacement may have won while attach was pending.
        if !terminals.contains_key(&id)
            || ptys
                .get(&id)
                .is_none_or(|handle| handle.terminal_generation() != generation)
        {
            drop(ptys);
            drop(groups);
            drop(terminals);
            let _ = pty_handle.detach_for_reconnect();
            return Err("Terminal changed during reconnect".into());
        }
    }
    let pending_group = match state.pending_terminal_groups.lock_or_err() {
        Ok(mut pending) => pending.remove(&id),
        Err(error) => {
            drop(ptys);
            drop(groups);
            drop(terminals);
            return Err(terminate_uninstalled_pty(&pty_handle, error.to_string()));
        }
    };
    if reconnect_generation.is_some() {
        // Keep all existing hook/task/title state. The adopting OSC gate opens
        // below only after this swap, so missed facts update the retained state.
        if let Some(mut previous) = terminals.remove(&id) {
            previous.config.cols = cols;
            previous.config.rows = rows;
            previous.display_context = session.display_context;
            session = previous;
        }
    }
    install_terminal_sync_group(&mut groups, &mut session, pending_group);
    let sync_group = session.config.sync_group.clone();
    result.config.sync_group.clone_from(&sync_group);
    terminals.insert(id.clone(), session);
    // Only a create that actually produced a terminal uses up this id's one
    // adoption chance; a failed attempt may still adopt on retry. Leaf lock.
    if let Ok(mut seen) = state.pty_daemon_adoption_seen.lock_or_err() {
        seen.insert(id.clone());
    }
    let previous_pty = ptys.insert(id.clone(), pty_handle);
    // Published with the other id-keyed tables so an exit noticed outside the
    // PTY callback — the reconcile worker, for an app that never emitted an exit
    // title — can reach the same detection flags (ADR-0135 §4-2, ADR-0136 §6).
    // From here on close and fatal teardown own its removal; before here, no
    // cleanup path knows this id.
    let previous_callback = state
        .pty_callback_states
        .lock_or_err()
        .ok()
        .and_then(|mut callbacks| callbacks.insert(id.clone(), registered_callback_state));
    drop(ptys);
    drop(groups);

    // The terminal/session/PTY tables are now fully installed. From this point
    // normal close owns retirement; the create rollback guard is disarmed.
    if let Err(error) = output_registration.commit() {
        let handle = state
            .pty_handles
            .lock_or_err()
            .ok()
            .and_then(|mut ptys| ptys.remove(&id));
        let installed_session = terminals.remove(&id);
        if reconnect_generation.is_some() {
            // A late output failure must not consume the only retry/close
            // owner of the running daemon child. Keep the catalog and shared
            // epoch even though this output registration rolled back.
            if let Some(session) = installed_session {
                terminals.insert(id.clone(), session);
            }
            if let Some(previous) = previous_pty {
                state
                    .pty_handles
                    .lock_or_err()?
                    .insert(id.clone(), previous);
            }
            if let Some(previous) = previous_callback {
                if let Ok(mut callbacks) = state.pty_callback_states.lock_or_err() {
                    callbacks.insert(id.clone(), previous);
                }
            }
            drop(terminals);
            return Err(match handle {
                Some(handle) => terminate_uninstalled_pty(&handle, error),
                None => error,
            });
        }
        if let Ok(mut callback_states) = state.pty_callback_states.lock_or_err() {
            callback_states.remove(&id);
        }
        if !sync_group.is_empty() {
            if let Ok(mut groups) = state.sync_groups.lock_or_err() {
                if let Some(group) = groups.get_mut(&sync_group) {
                    group.remove_terminal(&id);
                    if group.terminal_ids.is_empty() {
                        groups.remove(&sync_group);
                    }
                }
            }
        }
        drop(terminals);
        return Err(match handle {
            Some(handle) => terminate_uninstalled_pty(&handle, error),
            None => format!("{error}; failed to recover the uncommitted PTY handle"),
        });
    }
    drop(terminals);
    osc_pass.open();
    // The missed output may have moved the CWD (ADR-0309). The frontend seeds
    // its store from this reply, after the change event, so the reply must
    // not carry the spawn directory over it.
    if let Ok(terminals) = state.terminals.lock_or_err() {
        if let Some(session) = terminals.get(&id) {
            result.cwd = session.cwd.clone();
        }
    }

    // Notify MCP resource bridge that the terminal catalog grew. This drives
    // `notifications/resources/list_changed` on all subscribed peers (advertised
    // via `enable_resources_list_changed`).
    if let Err(e) = app.emit(
        EVENT_TERMINALS_LIST_CHANGED,
        serde_json::json!({ "op": "created", "terminalId": id }),
    ) {
        tracing::warn!(error = %e, terminal_id = %id, "failed to emit terminals-list-changed on create");
    }

    if let Some(permit) = reconnect_control_permit {
        permit.finish()?;
    }
    Ok(result)
}

fn terminate_uninstalled_pty(handle: &pty::PtyHandle, error: impl std::fmt::Display) -> String {
    let error = error.to_string();
    let cleanup = if handle
        .daemon_reconnect_control
        .as_ref()
        .is_some_and(|control| control.preserve_on_drop.load(Ordering::Acquire))
    {
        handle.detach_for_reconnect()
    } else {
        handle.terminate()
    };
    match cleanup {
        Ok(()) => error,
        Err(cleanup_error) => {
            format!("{error}; failed to terminate uninstalled PTY: {cleanup_error}")
        }
    }
}

#[tauri::command]
pub fn get_terminal_geometry_capabilities() -> TerminalGeometryCapabilities {
    pty_geometry::production_geometry_capabilities()
}

fn validate_exact_geometry_request(exact: bool) -> Result<(), String> {
    if exact {
        pty_geometry::reject_unavailable_exact_geometry()
    } else {
        Ok(())
    }
}

#[tauri::command]
pub fn resize_terminal(
    id: String,
    cols: u16,
    rows: u16,
    exact: Option<bool>,
    state: State<Arc<AppState>>,
) -> Result<(), String> {
    // Reject before logical geometry publication, permit registration, FIFO
    // enqueue, or `MasterPty::resize()`.
    validate_exact_geometry_request(exact.unwrap_or(false))?;
    resize_terminal_inner(&state, &id, cols, rows, HumanControlOrigin::Local)
}

pub fn resize_terminal_inner(
    state: &AppState,
    id: &str,
    cols: u16,
    rows: u16,
    origin: HumanControlOrigin,
) -> Result<(), String> {
    if cols == 0 || rows == 0 {
        return Err("terminal size must be positive".into());
    }
    let permit = begin_human_control_operation(state, origin, id)?;
    permit.ensure_current()?;
    {
        let mut terminals = state.terminals.lock_or_err()?;
        let session = terminals
            .get_mut(id)
            .ok_or_else(|| format!("Session '{id}' not found"))?;
        // A same-size resize still costs a window-size event: ConPTY re-signals
        // the attached app and TUIs redraw their frame from it. The PTY size is
        // the state this call owns, so a request that cannot change it stops
        // here — after the owner gate, so permission answers are unchanged
        // (ADR-0133).
        if session.config.cols == cols && session.config.rows == rows {
            drop(terminals);
            return permit.finish();
        }
        session.config.cols = cols;
        session.config.rows = rows;
    }
    // Sequence PTY geometry against output callbacks before asking the OS to
    // resize. The first callback that wins after this boundary carries the new
    // geometry, so rendererless Remote checkpoint xterms resize before parsing
    // those bytes.
    terminal_output::update_terminal_output_geometry(
        &state.terminal_protocol_states,
        id,
        cols,
        rows,
    )?;

    let handle = state.pty_handles.lock_or_err()?.get(id).cloned();
    permit.ensure_current()?;
    if let Some(handle) = handle {
        // Never retain the terminal or PTY map lock across platform I/O.
        let deadline = permit.deadline();
        let pending = permit.enqueue_pty_job(|| handle.enqueue_resize(cols, rows, deadline))?;
        let result = handle.await_enqueued_control_job(pending, deadline, || permit.is_current());
        // Resize is a single synchronous platform operation. A post-check
        // reports an owner change during it as ambiguous; owner transitions
        // are otherwise barred while this permit remains registered.
        return finish_human_control_io(permit, &handle, result);
    }

    permit.finish()
}

/// Finish one owner-checked physical operation without publishing a false
/// cancellation acknowledgement. A platform call that outlives bounded PTY
/// teardown transfers its worker completion token into the owner barrier.
pub(super) fn finish_human_control_io<T>(
    permit: HumanControlPermit<'_>,
    handle: &pty::PtyHandle,
    result: Result<T, String>,
) -> Result<T, String> {
    match result {
        Ok(outcome) => permit.finish().map(|()| outcome),
        Err(error) => {
            if let Some(completion) = handle.pending_control_completion() {
                permit
                    .quarantine(completion)
                    .map_err(|quarantine_error| {
                        format!(
                            "{error}; failed to retain terminal cancellation barrier: {quarantine_error}"
                        )
                    })?;
            }
            Err(error)
        }
    }
}

#[tauri::command]
pub fn write_to_terminal(
    id: String,
    data: String,
    echo_probe: Option<u32>,
    state: State<Arc<AppState>>,
) -> Result<(), String> {
    // 표본은 이 명령이 실행을 시작한 때부터 잰다 (ADR-0413).
    let echo = echo_probe.map(terminal_output::TerminalInputEchoStart::now);
    write_raw_terminal_inner(
        &state,
        &id,
        data.as_bytes(),
        HumanControlOrigin::Local,
        None,
        echo,
    )
}

/// Write an xterm `onBinary` human-input report without passing through a Rust
/// UTF-8 `String`. The desktop adapter serializes each xterm code unit as one
/// array element, and this command binds the report to the surface's PTY
/// generation before entering the normal Local-owner input FIFO.
#[tauri::command]
pub fn write_terminal_binary_input(
    id: String,
    generation: u64,
    data: Vec<u8>,
    state: State<Arc<AppState>>,
) -> Result<(), String> {
    write_terminal_binary_input_inner(&state, &id, generation, &data, HumanControlOrigin::Local)
}

/// Write an xterm-generated terminal protocol reply to the PTY. Unlike human
/// keyboard, paste, mouse, focus, and resize input, this is a response to live
/// PTY output and must continue while a remote client owns human control.
#[tauri::command]
pub fn write_terminal_protocol_reply(
    id: String,
    generation: u64,
    data: String,
    state: State<Arc<AppState>>,
) -> Result<(), String> {
    write_terminal_protocol_reply_inner(&state, &id, generation, data.as_bytes())
}

pub fn write_terminal_protocol_reply_inner(
    state: &AppState,
    id: &str,
    generation: u64,
    data: &[u8],
) -> Result<(), String> {
    let _checkpoint_permit = state.session_checkpoint.begin_terminal_mutation(id)?;
    // Resolve the exact generation-bound writer once. A late xterm callback
    // from a retired surface must neither write into nor consume one-shot state
    // from a replacement session that reused the same terminal id.
    let handle = state
        .pty_handles
        .lock_or_err()?
        .get(id)
        .cloned()
        .ok_or_else(|| format!("Session '{id}' not found"))?;
    let active_generation = handle.terminal_generation();
    if generation != active_generation {
        return Err(format!(
            "stale terminal protocol reply for '{id}': generation {generation}, active {active_generation}"
        ));
    }

    let filtered_reply = match handle.codex_startup_color_probe() {
        Some(guard) => guard.filter_protocol_reply(data)?,
        None => None,
    };
    let data = if let Some(filtered) = filtered_reply.as_ref() {
        tracing::info!(
            terminal_id = %id,
            direction = "ui-protocol-suppressed",
            osc_10 = filtered.suppressed_mask & crate::terminal::OSC_10_REPLY_BIT != 0,
            osc_11 = filtered.suppressed_mask & crate::terminal::OSC_11_REPLY_BIT != 0,
            "suppressed late native Windows Codex startup color reply"
        );
        filtered.bytes.as_slice()
    } else {
        data
    };
    if data.is_empty() {
        return Ok(());
    }

    if let Some(guard) = handle.bootstrap_da_reply() {
        if guard.should_suppress_live_reply(data)? {
            tracing::info!(
                terminal_id = %id,
                direction = "ui-protocol-suppressed",
                "suppressed live Primary DA reply already claimed by bootstrap replay"
            );
            return Ok(());
        }
    }

    if pty_trace::is_pty_trace_enabled() {
        tracing::info!(
            target: pty_trace::TARGET,
            terminal_id = %id,
            direction = "ui-protocol->pty",
            bytes = data.len(),
            signals = ?pty_trace::detect_terminal_signals(data),
            preview = %pty_trace::summarize_terminal_bytes(data),
            "terminal protocol reply"
        );
    }
    handle.write_protocol_reply(data)
}

/// Offer xterm's Primary Device Attributes response generated while parsing an
/// attach replay. The exact generation-bound backend guard writes it only when
/// the current PTY recently emitted the matching ConPTY bootstrap query.
#[tauri::command]
pub fn write_terminal_bootstrap_protocol_reply(
    id: String,
    generation: u64,
    data: String,
    state: State<Arc<AppState>>,
) -> Result<bool, String> {
    write_terminal_bootstrap_protocol_reply_inner(&state, &id, generation, data.as_bytes())
}

pub fn write_terminal_bootstrap_protocol_reply_inner(
    state: &AppState,
    id: &str,
    generation: u64,
    data: &[u8],
) -> Result<bool, String> {
    let _checkpoint_permit = state.session_checkpoint.begin_terminal_mutation(id)?;
    let handle = state
        .pty_handles
        .lock_or_err()?
        .get(id)
        .cloned()
        .ok_or_else(|| format!("Session '{id}' not found"))?;
    let active_generation = handle.terminal_generation();
    if generation != active_generation {
        return Err(format!(
            "stale terminal bootstrap protocol reply for '{id}': generation {generation}, active {active_generation}"
        ));
    }

    let Some(guard) = handle.bootstrap_da_reply() else {
        return Ok(false);
    };
    if !guard.authorize_reply(data)? {
        return Ok(false);
    }

    if pty_trace::is_pty_trace_enabled() {
        tracing::info!(
            target: pty_trace::TARGET,
            terminal_id = %id,
            direction = "ui-bootstrap-protocol->pty",
            bytes = data.len(),
            signals = ?pty_trace::detect_terminal_signals(data),
            preview = %pty_trace::summarize_terminal_bytes(data),
            "terminal bootstrap protocol reply"
        );
    }
    handle.write_protocol_reply(data)?;
    Ok(true)
}

/// Shutdown-only Ctrl+C (issue #451). Writes ETX (0x03) straight onto the PTY
/// FIFO, bypassing the human-control owner gate. The normal `write_to_terminal`
/// path runs as `HumanControlOrigin::Local` and is rejected while a remote
/// client holds the control lease or a claim reservation — which would silently
/// drop the kill-on-exit interrupt. On app exit the local process legitimately
/// interrupts its own child processes regardless of remote ownership, so this
/// path requires the confirmed close setting. It can only ever send ETX.
#[tauri::command]
pub fn interrupt_terminal_on_exit(id: String, state: State<Arc<AppState>>) -> Result<(), String> {
    if !state.app_update.close_interrupts_terminals() || !state.session_checkpoint.is_finalizing() {
        return Err("Exit interrupt requires a confirmed close".into());
    }
    let handle = state
        .pty_handles
        .lock_or_err()?
        .get(&id)
        .cloned()
        .ok_or_else(|| format!("Session '{id}' not found"))?;
    handle.write(b"\x03")
}

pub fn write_to_terminal_inner(
    state: &AppState,
    id: &str,
    data: &[u8],
    origin: HumanControlOrigin,
) -> Result<(), String> {
    write_raw_terminal_inner(state, id, data, origin, None, None)
}

pub(crate) fn write_remote_terminal_raw(
    app_handle: &AppHandle,
    state: &AppState,
    id: &str,
    data: &[u8],
    lease_id: String,
) -> Result<(), String> {
    write_raw_terminal_inner(
        state,
        id,
        data,
        HumanControlOrigin::Remote { lease_id },
        Some(app_handle),
        None,
    )
}

fn write_raw_terminal_inner(
    state: &AppState,
    id: &str,
    data: &[u8],
    origin: HumanControlOrigin,
    display_observer: Option<&AppHandle>,
    echo: Option<terminal_output::TerminalInputEchoStart>,
) -> Result<(), String> {
    if pty_trace::is_pty_trace_enabled() {
        tracing::info!(
            target: pty_trace::TARGET,
            terminal_id = %id,
            direction = "ui->pty",
            bytes = data.len(),
            signals = ?pty_trace::detect_terminal_signals(data),
            preview = %pty_trace::summarize_terminal_bytes(data),
            "PTY write"
        );
    }

    write_human_terminal_bytes_inner(state, id, data, origin, None, display_observer, echo)
}

pub fn write_terminal_binary_input_inner(
    state: &AppState,
    id: &str,
    generation: u64,
    data: &[u8],
    origin: HumanControlOrigin,
) -> Result<(), String> {
    validate_xterm_default_mouse_binary_input(data)?;

    if pty_trace::is_pty_trace_enabled() {
        tracing::info!(
            target: pty_trace::TARGET,
            terminal_id = %id,
            direction = "ui-binary->pty",
            generation,
            bytes = data.len(),
            signals = ?pty_trace::detect_terminal_signals(data),
            preview = %pty_trace::summarize_terminal_bytes(data),
            "binary PTY input"
        );
    }

    write_human_terminal_bytes_inner(state, id, data, origin, Some(generation), None, None)
}

fn validate_xterm_default_mouse_binary_input(data: &[u8]) -> Result<(), String> {
    if data.len() != XTERM_DEFAULT_MOUSE_REPORT_LEN
        || !data.starts_with(XTERM_DEFAULT_MOUSE_REPORT_PREFIX)
    {
        return Err("unsupported xterm binary input: expected CSI M Pb Px Py".into());
    }

    #[cfg(windows)]
    if data[XTERM_DEFAULT_MOUSE_REPORT_PREFIX.len()..]
        .iter()
        .any(|byte| *byte > XTERM_DEFAULT_MOUSE_CONPTY_MAX_BYTE)
    {
        return Err(
            "legacy DEFAULT mouse input exceeds the ConPTY UTF-8 boundary; use SGR mouse encoding"
                .into(),
        );
    }

    Ok(())
}

fn write_human_terminal_bytes_inner(
    state: &AppState,
    id: &str,
    data: &[u8],
    origin: HumanControlOrigin,
    expected_generation: Option<u64>,
    display_observer: Option<&AppHandle>,
    echo: Option<terminal_output::TerminalInputEchoStart>,
) -> Result<(), String> {
    let permit = begin_human_control_operation(state, origin, id)?;
    let handle = state
        .pty_handles
        .lock_or_err()?
        .get(id)
        .cloned()
        .ok_or_else(|| format!("Session '{id}' not found"))?;
    if let Some(generation) = expected_generation {
        let active_generation = handle.terminal_generation();
        if generation != active_generation {
            return Err(format!(
                "stale terminal binary input for '{id}': generation {generation}, active {active_generation}"
            ));
        }
    }

    // 입력을 넘기기 전에 건다. 그래야 그 입력의 출력이 표본보다 먼저 읽히지 않는다.
    let echo = echo.and_then(|start| {
        terminal_output::arm_terminal_input_echo(
            &state.terminal_protocol_states,
            id,
            handle.terminal_generation(),
            start,
        )
    });
    let deadline = permit.deadline();
    let (pending, submitted_at) = permit.enqueue_pty_job(|| {
        let submitted_at = display_observer.map(|_| {
            std::time::UNIX_EPOCH
                .elapsed()
                .unwrap_or_default()
                .as_millis() as u64
        });
        Ok((handle.enqueue_write(data, false, deadline)?, submitted_at))
    })?;
    let result = handle.await_write_display_clear(pending, deadline, || permit.is_current());
    let written_at = std::time::Instant::now();
    let clear = finish_human_control_io(permit, &handle, result)?;
    if let Some(echo) = echo {
        echo.written(written_at);
    }
    if let (Some(app_handle), Some(submitted_at), Some(clear)) =
        (display_observer, submitted_at, clear)
    {
        if let Err(error) = app_handle.emit_to(
            MAIN_WINDOW_LABEL,
            EVENT_TERMINAL_DISPLAY_CLEARED,
            serde_json::json!({
                "terminalId": id,
                "generation": handle.terminal_generation(),
                "submittedAt": submitted_at,
                "discardDraft": clear == pty::remote_clear_input::DisplayClear::Command,
            }),
        ) {
            tracing::warn!(%error, terminal_id = %id, "Remote clear display event failed");
        }
    }
    Ok(())
}

#[tauri::command]
pub fn write_terminal_input(
    id: String,
    text: String,
    submit: bool,
    state: State<Arc<AppState>>,
) -> Result<(), String> {
    write_terminal_input_inner(&state, &id, &text, submit, HumanControlOrigin::Local)
}

/// Raw write for a desktop-executed action that the Remote lease holder
/// requested (ADR-0271). The write carries that lease, so the human-control
/// owner check accepts it only while the lease is still the active one.
#[tauri::command]
pub fn write_to_terminal_for_remote(
    id: String,
    data: String,
    lease_id: String,
    state: State<Arc<AppState>>,
) -> Result<(), String> {
    write_to_terminal_inner(
        &state,
        &id,
        data.as_bytes(),
        HumanControlOrigin::Remote { lease_id },
    )
}

/// Structured input for a desktop-executed action that the Remote lease holder
/// requested (ADR-0271). See [`write_to_terminal_for_remote`].
#[tauri::command]
pub fn write_terminal_input_for_remote(
    id: String,
    text: String,
    submit: bool,
    lease_id: String,
    state: State<Arc<AppState>>,
) -> Result<(), String> {
    write_terminal_input_inner(
        &state,
        &id,
        &text,
        submit,
        HumanControlOrigin::Remote { lease_id },
    )
}

pub fn write_terminal_input_inner(
    state: &AppState,
    id: &str,
    text: &str,
    submit: bool,
    origin: HumanControlOrigin,
) -> Result<(), String> {
    let permit = begin_human_control_operation(state, origin, id)?;
    permit.ensure_current()?;
    let protocol_gate = terminal_output::protocol_gate_for(&state.terminal_protocol_states, id)?;
    let bracketed_paste = {
        let protocol = protocol_gate.lock_or_err()?;
        protocol.bracketed_paste()
    };
    // Strip a trailing newline before a submit so the body never carries its own
    // line break into the separate submit CR (which would land an extra empty
    // Enter). Internal newlines are preserved for multi-line input. Matches the
    // MCP path (#314).
    let body_text = if submit {
        text.trim_end_matches(['\n', '\r'])
    } else {
        text
    };
    // Encode only the body. The submit CR is appended by the PTY worker after a
    // short gap, within this same FIFO job, so a TUI (Codex/Claude Code) or
    // shell (PowerShell/PSReadLine, WSL) registers a distinct Enter instead of
    // folding the CR into the body's bracketed paste — and no other write on
    // this terminal can slip between the body and its CR (#490).
    let body = encode_terminal_input(
        body_text,
        false,
        bracketed_paste,
        TERMINAL_STRUCTURED_INPUT_MAX_BYTES,
    )
    .map_err(|err| err.to_string())?;
    permit.ensure_current()?;
    if body.is_empty() && !submit {
        return permit.finish();
    }

    let handle = state
        .pty_handles
        .lock_or_err()?
        .get(id)
        .cloned()
        .ok_or_else(|| format!("Session '{id}' not found"))?;
    let deadline = permit.deadline();
    let pending = permit.enqueue_pty_job(|| handle.enqueue_write(&body, submit, deadline))?;
    let result = handle.await_enqueued_control_job(pending, deadline, || permit.is_current());
    finish_human_control_io(permit, &handle, result)
}

#[tauri::command]
pub fn acknowledge_terminal_output(
    id: String,
    generation: u64,
    token: String,
    seq: u64,
    state: State<Arc<AppState>>,
) -> Result<bool, String> {
    terminal_output::acknowledge_desktop_terminal_output(
        &state.terminal_protocol_states,
        &id,
        generation,
        &token,
        seq,
    )
}

/// Splice the exact byte range a surface lost to a `terminal-output-v2`
/// delivery gap ([ADR-0072]). `None` means the range is no longer bridgeable
/// and the caller must fall back to `attach_terminal_output`.
///
/// [ADR-0072]: ../../../docs/adr/0072-terminal-output-gap-sequence-exact-repair.md
#[tauri::command]
pub fn resume_terminal_output(
    id: String,
    generation: u64,
    seq: u64,
    state: State<Arc<AppState>>,
) -> Result<Option<terminal_output::TerminalOutputDelta>, String> {
    terminal_output::resume_terminal_output(&state.terminal_protocol_states, &id, generation, seq)
}

#[tauri::command]
pub async fn close_terminal_session(
    id: String,
    state: State<'_, Arc<AppState>>,
    app: AppHandle,
) -> Result<(), String> {
    // A committed app-close checkpoint keeps input fenced through destruction.
    // Its own terminal teardown is the only mutation admitted in that phase.
    let _checkpoint_permit = if state.session_checkpoint.close_cleanup_allowed() {
        None
    } else {
        Some(
            state
                .session_checkpoint
                .begin_mutation_after_finalization()
                .await,
        )
    };
    let close_state = Arc::clone(state.inner());
    tokio::task::spawn_blocking(move || close_terminal_session_inner(&id, &close_state, &app))
        .await
        .map_err(|error| format!("Terminal close worker failed: {error}"))?
}

/// Close one terminal after the caller has established an equivalent or
/// stronger lifecycle gate. Hidden eviction uses this while owning the target
/// lifecycle fence, so reacquiring a normal mutation permit would
/// reject the transaction that owns the fence.
pub(crate) fn close_terminal_session_inner(
    id: &str,
    state: &AppState,
    app: &AppHandle,
) -> Result<(), String> {
    // Serialize with the backend work itself, not its possibly lost IPC reply.
    // On timeout preserve catalog/handle so replacement create cannot spawn.
    let _lifecycle_claim = state.terminal_output_reconnects.close(id)?;
    // Hold the terminal catalog from generation selection through all
    // id-keyed cleanup. Create performs its duplicate check and generation
    // reservation under the same lock, so close cannot consume state from a
    // newer terminal that reused this id.
    let mut terminals = state
        .terminals
        .lock_or_recover_for_discard("closing terminal catalog entry");
    let output_retirement = terminal_output::begin_terminal_output_retirement_for_graceful_close(
        &state.terminal_protocol_states,
        &state.output_buffers,
        id,
    )?;

    state
        .pending_terminal_groups
        .lock_or_recover_for_discard("closing pending terminal group")
        .remove(id);
    let Some(session) = terminals.remove(id) else {
        drop(terminals);
        if let Some(retirement) = output_retirement {
            retirement.finish();
        }
        return Err(format!("Session '{id}' not found"));
    };
    let handle = take_pty_handle_for_close(state, id);

    // Remove from sync group
    if !session.config.sync_group.is_empty() {
        if let Ok(mut groups) = state.sync_groups.lock_or_err() {
            if let Some(group) = groups.get_mut(&session.config.sync_group) {
                group.remove_terminal(id);
                if group.terminal_ids.is_empty() {
                    groups.remove(&session.config.sync_group);
                }
            }
        }
    }

    // Clean up propagation flag
    if let Ok(mut propagated) = state.propagated_terminals.lock_or_err() {
        propagated.remove(id);
    }

    // Clean up Claude terminal tracking
    if let Ok(mut known) = state.known_claude_terminals.lock_or_err() {
        known.remove(id);
    }

    // Clean up Codex terminal tracking
    if let Ok(mut known) = state.known_codex_terminals.lock_or_err() {
        known.remove(id);
    }

    // Clean up Grok terminal tracking
    if let Ok(mut known) = state.known_grok_terminals.lock_or_err() {
        known.remove(id);
    }

    // Drop the PTY callback's detection flags. The callback closure is gone with
    // the PTY, so keeping the entry would only pin dead state and grow the table
    // over a long session.
    if let Ok(mut callback_states) = state.pty_callback_states.lock_or_err() {
        callback_states.remove(id);
    }

    // Clean up the per-terminal write/exec lock (#427). The table is now
    // process-global on AppState, so without this it would grow unbounded as
    // terminals open and close over a long session.
    if let Ok(mut locks) = state.exec_locks.lock_or_err() {
        locks.remove(id);
    }

    // Clean up interactive-app grace window (#237) so a new terminal that
    // happens to reuse this ID does not inherit stale detection.
    activity::clear_interactive_app_grace_window(state, id);
    state.agent_usage.forget(id);
    // Mirror cleanup for the recently-exited marker so a fresh terminal
    // reusing this ID does not start under a stale Claude/Codex exit
    // suppression.
    activity::clear_interactive_app_exit_marker(state, id);
    // Same reason for the guest liveness verdict, which is bound to the PTY
    // generation that produced it (ADR-0134).
    crate::wsl_liveness::forget(id);
    crate::commands::forget_hook_binding(state, id, "");

    // Clean up notifications for this terminal
    if let Ok(mut notifs) = state.notifications.lock_or_err() {
        notifs.retain(|n| n.terminal_id != id);
    }

    // Notify MCP resource bridge that the terminal catalog shrank so clients
    // re-query `resources/list` and drop the stale `terminal://{id}` entry.
    if let Err(e) = app.emit(
        EVENT_TERMINALS_LIST_CHANGED,
        serde_json::json!({ "op": "closed", "terminalId": id }),
    ) {
        tracing::warn!(error = %e, terminal_id = %id, "failed to emit terminals-list-changed on close");
    }

    // The old handle was selected while create was excluded, but potentially
    // blocking platform shutdown happens only after every AppState lock is
    // released. A replacement generation may now start without being mistaken
    // for the process being terminated here.
    drop(terminals);
    if let Some(retirement) = output_retirement {
        retirement.finish();
    }
    if let Some(handle) = handle {
        let quarantine_result = state
            .session_checkpoint
            .quarantine_retired_pty_completion(handle.control_completion());
        let terminate_result = handle.terminate_gracefully();
        match (terminate_result, quarantine_result) {
            (Err(terminate), Err(quarantine)) => {
                return Err(format!("{terminate}; {quarantine}"));
            }
            (Err(error), Ok(())) | (Ok(()), Err(error)) => return Err(error),
            (Ok(()), Ok(())) => {}
        }
    }

    Ok(())
}

/// Extract a PTY handle solely so explicit close can terminate it.
///
/// A poisoned registry is never returned to normal operation: the guard stays
/// poisoned, future operational access still fails, and the extracted handle
/// is used only for irreversible resource disposal.
fn take_pty_handle_for_close(state: &AppState, id: &str) -> Option<pty::PtyHandle> {
    state
        .pty_handles
        .lock_or_recover_for_discard("closing PTY handle registry entry")
        .remove(id)
}

/// One shadow-cursor trace sample emitted by the UI. The UI batches
/// events for the duration of a single `requestAnimationFrame` tick so
/// the hot render path pays one IPC hop per frame instead of one per
/// event. The payload is a JSON-stringified snapshot so the Rust side
/// does not need to mirror every shadow-cursor field type.
#[derive(Deserialize)]
pub struct CursorTraceEvent {
    #[serde(alias = "ts")]
    pub timestamp: String,
    pub event: String,
    #[serde(default)]
    pub payload: Option<String>,
}

/// Diagnostic-only: flush a rAF-batched window of UI shadow-cursor
/// events into the same `tracing` stream that carries the PTY trace,
/// so the two layers interleave naturally in the log. Gated by
/// `LAYMUX_CURSOR_TRACE` (or `LAYMUX_PTY_TRACE` implicitly). A no-op
/// when either the flag is off or the batch is empty, so production
/// builds pay nothing beyond the UI-side gate that would have stopped
/// the `invoke` in the first place.
#[tauri::command]
pub fn log_terminal_trace_batch(
    terminal_id: String,
    events: Vec<CursorTraceEvent>,
) -> Result<(), String> {
    if !pty_trace::is_cursor_trace_enabled() {
        return Ok(());
    }
    for ev in events {
        tracing::info!(
            target: pty_trace::TARGET,
            terminal_id = %terminal_id,
            ts = %ev.timestamp,
            event = %ev.event,
            payload = ev.payload.as_deref().unwrap_or(""),
            "UI cursor trace"
        );
    }
    Ok(())
}

/// Register a terminal as running Claude Code (single source of truth).
/// Called by the frontend when it detects Claude from command text (OSC 133 E).
/// The PTY callback also populates this from title detection, but the frontend
/// may detect earlier via command text (e.g., user typed "claude").
///
/// Three-step seeding so the strict-signal helpers (which reject cache-
/// only hits — see `is_claude_terminal_from_buffer` doc) still classify
/// the pane correctly during the multi-second Claude startup window
/// before the first "Claude Code" title arrives:
///
/// 1. Insert into `known_claude_terminals` (consumed by the cache + live
///    Claude-title disambiguator once spinner frames start).
/// 2. `sync_known_caches` mutual-excludes any stale `known_codex_terminals`
///    entry left over from a previous Codex session in this pane (PTY
///    Codex exit path may not have fired).
/// 3. Seed the grace window so the helpers' "no live signal" verdict
///    falls through to step 3 of `detect_interactive_app_from_live_title`,
///    which still reports Claude until the window expires.
pub fn mark_claude_terminal_inner(
    state: &AppState,
    id: &str,
) -> Result<bool, crate::error::AppError> {
    let inserted = {
        let mut known = state.known_claude_terminals.lock_or_err()?;
        known.insert(id.to_string())
    };
    activity::sync_known_caches(state, id, "Claude");
    activity::record_interactive_app_detection(state, id, "Claude");
    Ok(inserted)
}

#[tauri::command]
pub fn mark_claude_terminal(id: String, state: State<Arc<AppState>>) -> Result<bool, String> {
    mark_claude_terminal_inner(&state, &id).map_err(|e| e.to_string())
}

/// Register a terminal as running Codex (OpenAI Codex CLI).
///
/// Mirrors `mark_claude_terminal` for command-text detection. Codex resume can
/// enter directly into a restored TUI without first emitting an `OpenAI Codex`
/// title/banner in the recent scan window, so the frontend seeds the backend
/// tracker when OSC 133;E identifies a `codex ...` command.
#[tauri::command]
pub fn mark_codex_terminal(id: String, state: State<Arc<AppState>>) -> Result<bool, String> {
    mark_codex_terminal_inner(&state, &id).map_err(|e| e.to_string())
}

pub fn mark_codex_terminal_inner(
    state: &AppState,
    id: &str,
) -> Result<bool, crate::error::AppError> {
    let inserted = {
        let mut known = state.known_codex_terminals.lock_or_err()?;
        known.insert(id.to_string())
    };
    activity::sync_known_caches(state, id, "Codex");
    activity::record_interactive_app_detection(state, id, "Codex");
    Ok(inserted)
}

/// Check if a terminal is registered as running Claude Code.
#[tauri::command]
pub fn is_claude_terminal(id: String, state: State<Arc<AppState>>) -> Result<bool, String> {
    let known = state.known_claude_terminals.lock_or_err()?;
    Ok(known.contains(&id))
}

/// Check if a terminal is registered as running Codex.
#[tauri::command]
pub fn is_codex_terminal(id: String, state: State<Arc<AppState>>) -> Result<bool, String> {
    let known = state.known_codex_terminals.lock_or_err()?;
    Ok(known.contains(&id))
}

#[tauri::command]
pub fn mark_grok_terminal(id: String, state: State<Arc<AppState>>) -> Result<bool, String> {
    mark_grok_terminal_inner(&state, &id).map_err(|e| e.to_string())
}

pub fn mark_grok_terminal_inner(
    state: &AppState,
    id: &str,
) -> Result<bool, crate::error::AppError> {
    let inserted = {
        let mut known = state.known_grok_terminals.lock_or_err()?;
        known.insert(id.to_string())
    };
    activity::sync_known_caches(state, id, "Grok");
    activity::record_interactive_app_detection(state, id, "Grok");
    Ok(inserted)
}

#[tauri::command]
pub fn is_grok_terminal(id: String, state: State<Arc<AppState>>) -> Result<bool, String> {
    let known = state.known_grok_terminals.lock_or_err()?;
    Ok(known.contains(&id))
}

#[tauri::command]
pub fn set_terminal_cwd_send(
    terminal_id: String,
    send: bool,
    state: State<Arc<AppState>>,
) -> Result<(), String> {
    let mut terminals = state.terminals.lock_or_err()?;
    if let Some(session) = terminals.get_mut(&terminal_id) {
        session.cwd_send = send;
    }
    Ok(())
}

#[tauri::command]
pub fn set_terminal_cwd_receive(
    terminal_id: String,
    receive: bool,
    state: State<Arc<AppState>>,
) -> Result<(), String> {
    let mut terminals = state.terminals.lock_or_err()?;
    if let Some(session) = terminals.get_mut(&terminal_id) {
        session.cwd_receive = receive;
    }
    Ok(())
}

/// 1회성 CWD 전파 (issue #293).
///
/// 컨트롤 패널의 "현재 CWD 1회 전파" 버튼이 호출한다. 소스 터미널의 현재
/// `session.cwd` 와 sync group 을 읽어 `do_sync_cwd(force=true)` 로 그룹에 한 번
/// 밀어넣는다. 지속 동기화(cwd_send/cwd_receive 토글)와 달리, 평소 동기화를 꺼둔
/// file explorer/viewer 도 이 순간의 CWD 로 따라오게 만드는 것이 목적이다.
///
/// 소스 터미널에 CWD 가 아직 없으면(예: OSC 7 미발행 셸) 전파할 것이 없으므로
/// no-op 으로 Ok 를 돌려준다.
#[tauri::command]
pub fn propagate_cwd_once(
    terminal_id: String,
    state: State<Arc<AppState>>,
    app: AppHandle,
) -> Result<(), String> {
    let Some((cwd, sync_group)) = resolve_propagate_source(&state, &terminal_id)? else {
        // 전파할 CWD 가 없음 — 사용자에게 에러를 던질 필요는 없다.
        return Ok(());
    };

    super::ipc_dispatch::do_sync_cwd(
        &state,
        &app,
        &terminal_id,
        &sync_group,
        &cwd,
        false,
        None,
        true,
    )
    .map(|_| ())
}

/// `propagate_cwd_once` 의 소스 해석 단계만 분리한 순수 헬퍼 (AppHandle 불필요).
///
/// - 세션 없음 → `Err`
/// - 세션은 있으나 CWD 가 없거나 빈 문자열 → `Ok(None)` (전파 no-op)
/// - 그 외 → `Ok(Some((cwd, sync_group)))`
///
fn resolve_propagate_source(
    state: &AppState,
    terminal_id: &str,
) -> Result<Option<(String, String)>, String> {
    let cwd = {
        let terminals = state.terminals.lock_or_err()?;
        let session = terminals
            .get(terminal_id)
            .ok_or_else(|| format!("Session '{terminal_id}' not found"))?;
        session.cwd.clone().filter(|c| !c.is_empty())
    };

    let Some(cwd) = cwd else {
        return Ok(None);
    };

    // 현재 멤버십 기준으로 이 terminal 이 속한 그룹을 찾는다(권위 소스).
    // 그룹에 속하지 않으면 빈 문자열 — do_sync_cwd 가 group_id 로 받아 no-op 대상이 된다.
    let sync_group = {
        let groups = state.sync_groups.lock_or_err()?;
        groups
            .iter()
            .find(|(_, g)| g.terminal_ids.iter().any(|id| id == terminal_id))
            .map(|(name, _)| name.clone())
            .unwrap_or_default()
    };

    Ok(Some((cwd, sync_group)))
}

#[tauri::command]
pub fn update_terminal_sync_group(
    terminal_id: String,
    new_group: String,
    state: State<Arc<AppState>>,
) -> Result<(), String> {
    set_terminal_sync_group(&state, &terminal_id, &new_group)
}

fn set_terminal_sync_group(state: &AppState, id: &str, new_group: &str) -> Result<(), String> {
    let mut terminals = state.terminals.lock_or_err()?;
    let Some(session) = terminals.get_mut(id) else {
        // 생성이 끝날 때까지 미설치 터미널을 동기화 대상으로 공개하지 않는다.
        state
            .pending_terminal_groups
            .lock_or_err()?
            .insert(id.to_owned(), new_group.to_owned());
        return Ok(());
    };
    let mut groups = state.sync_groups.lock_or_err()?;
    if session.config.sync_group != new_group {
        if let Some(old) = groups.get_mut(&session.config.sync_group) {
            old.remove_terminal(id);
            if old.terminal_ids.is_empty() {
                groups.remove(&session.config.sync_group);
            }
        }
        session.config.sync_group = new_group.to_owned();
    }
    add_sync_group_member(&mut groups, session);
    Ok(())
}

// 호출자는 카탈로그와 그룹 락을 함께 잡고 있다. 재연결 시 session은 기존 카탈로그의 세션이다.
fn install_terminal_sync_group(
    groups: &mut HashMap<String, SyncGroup>,
    session: &mut TerminalSession,
    pending_group: Option<String>,
) {
    if let Some(pending) = pending_group {
        session.config.sync_group = pending;
    }
    add_sync_group_member(groups, session);
}

fn add_sync_group_member(groups: &mut HashMap<String, SyncGroup>, session: &TerminalSession) {
    let name = &session.config.sync_group;
    if !name.is_empty() {
        groups
            .entry(name.clone())
            .or_insert_with(|| SyncGroup::new(name.clone()))
            .add_terminal(session.id.clone());
    }
}

/// Holds a terminal's output for the OSC pass until the terminal is
/// registered, then passes it through in stream order (ADR-0309).
struct OscOutputGate {
    /// While `Some`, output waits here, flagged missed or live.
    pending: Mutex<Option<Vec<PendingOscOutput>>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OscOutputSource {
    Missed,
    Live(Option<u64>),
}

type PendingOscOutput = (Vec<u8>, OscOutputSource);

impl OscOutputGate {
    fn new(closed: bool) -> Self {
        Self {
            pending: Mutex::new(closed.then(Vec::new)),
        }
    }

    /// Missed output first: it precedes `live` in the stream.
    fn submit(
        &self,
        missed: &[u8],
        live: &[u8],
        clipboard_epoch: Option<u64>,
        mut pass: impl FnMut(&[u8], OscOutputSource),
    ) {
        let Ok(mut pending) = self.pending.lock_or_err() else {
            return;
        };
        let segments = [
            (missed, OscOutputSource::Missed),
            (live, OscOutputSource::Live(clipboard_epoch)),
        ];
        if let Some(queue) = pending.as_mut() {
            queue.extend(
                segments
                    .into_iter()
                    .filter(|(data, _)| !data.is_empty())
                    .map(|(data, source)| (data.to_vec(), source)),
            );
            return;
        }
        // Under the lock, so nothing overtakes what `open` is still draining.
        for (data, source) in segments {
            if !data.is_empty() {
                pass(data, source);
            }
        }
    }

    /// Missed output from before everything the daemon handed over: the title
    /// the previous GUI saw last (ADR-0319). Only while the gate is closed.
    fn prepend_missed(&self, data: Vec<u8>) {
        if let Ok(mut pending) = self.pending.lock_or_err() {
            if let Some(queue) = pending.as_mut() {
                queue.insert(0, (data, OscOutputSource::Missed));
            }
        }
    }

    /// Run what waited, then pass output through.
    fn open(&self, mut pass: impl FnMut(&[u8], OscOutputSource)) {
        let Ok(mut pending) = self.pending.lock_or_err() else {
            return;
        };
        for (data, source) in pending.take().unwrap_or_default() {
            pass(&data, source);
        }
    }
}

/// The OSC single pass over one terminal generation's output (ADR-0001).
/// The live output callback runs it on every read; an adopted terminal also
/// runs it once over the backlog it missed while detached (ADR-0309).
struct TerminalOscPass {
    state: Arc<AppState>,
    app: AppHandle,
    terminal_id: String,
    terminal_generation: u64,
    callback_state: Arc<activity::PtyCallbackState>,
    presets: Vec<osc_hooks::OscHookDef>,
    gate: OscOutputGate,
    stream: Mutex<osc::OscStream>,
    #[cfg(windows)]
    output_session: Arc<terminal_output::TerminalOutputSession>,
    /// The missed output so far, as the live ring would hold it: what the
    /// state the missed facts depend on (CWD gate, interactive app, a
    /// finished task's message) is judged by, since missed output never
    /// enters the ring (ADR-0309). Only for an adopting terminal, and dropped
    /// once live output begins.
    missed_ring: Mutex<Option<crate::output_buffer::TerminalOutputBuffer>>,
}

impl TerminalOscPass {
    fn live_clipboard_epoch(&self) -> Option<u64> {
        #[cfg(windows)]
        {
            self.state
                .terminal_clipboard_focus
                .epoch_for(&self.terminal_id, self.terminal_generation)
        }
        #[cfg(not(windows))]
        None
    }

    fn submit(&self, missed: &[u8], live: &[u8], clipboard_epoch: Option<u64>) {
        self.gate
            .submit(missed, live, clipboard_epoch, |data, source| {
                self.process(data, source)
            });
    }

    /// The terminal is registered: the facts it waited for can land.
    fn open(&self) {
        self.gate.open(|data, source| self.process(data, source));
    }

    /// Missed output can reconstruct facts but has no clipboard authority.
    /// It also suppresses SyncCwd, which would type cd into other terminals.
    fn process(&self, data: &[u8], source: OscOutputSource) {
        if data.is_empty() {
            return;
        }
        let state_for_pty = Arc::clone(&self.state);
        let app_clone = self.app.clone();
        let terminal_id = self.terminal_id.clone();
        let terminal_generation = self.terminal_generation;
        let pty_cb_state = &self.callback_state;
        let presets = &self.presets;
        let (missed, epoch) = match source {
            OscOutputSource::Missed => (true, None),
            OscOutputSource::Live(epoch) => (false, epoch),
        };
        let mut missed_ring = self.missed_ring.lock_or_err().ok();
        if !missed {
            // Live output has begun; no missed output follows it.
            if let Some(ring) = missed_ring.as_mut() {
                ring.take();
            }
        }
        let missed_buffer = missed
            .then(|| missed_ring.as_deref().and_then(Option::as_ref))
            .flatten();
        if let Some(ring) = missed_buffer {
            if let Err(error) = ring.push_sequenced(data) {
                tracing::warn!(terminal_id, %error, "missed output could not be judged");
            }
        }
        // ── Unified OSC processing loop ──
        // Single pass: parse all OSC sequences, match against presets, dispatch actions,
        // and emit structured events. Replaces the old per-code extraction blocks.
        let mut events = Vec::new();
        if let Ok(mut stream) = self.stream.lock_or_err() {
            stream.push(data, epoch, |event, epoch| events.push((event, epoch)));
        }
        for (event, clipboard_epoch) in events {
            if event.code == osc::OSC_CLIPBOARD_CODE {
                #[cfg(windows)]
                if let Some(epoch) = clipboard_epoch {
                    self.state.terminal_clipboard_focus.write(
                        &self.terminal_id,
                        &self.output_session,
                        epoch,
                        &event.data,
                    );
                }
                #[cfg(not(windows))]
                let _ = clipboard_epoch;
                continue;
            }
            if let Ok(mut terms) = state_for_pty.terminals.lock_or_err() {
                if let Some(session) = terms.get_mut(&terminal_id) {
                    if session
                        .codex_hook_title
                        .observe(&event, terminal_generation)
                    {
                        state_for_pty.session_checkpoint.hints.request();
                    }
                    if event.code == 0 || event.code == 2 {
                        session.osc_title = Some(event.data.clone());
                    }
                }
            }
            // Arm notify gate on user command observation (OSC 133;C or 133;E)
            if osc_hooks::should_arm_notify_gate(&event) {
                if let Ok(mut terms) = state_for_pty.terminals.lock_or_err() {
                    if let Some(session) = terms.get_mut(&terminal_id) {
                        session.notify_gate_armed = true;
                    }
                }
            }

            // Propagated to the `terminal-title-changed` payload below so the
            // frontend's title handler can distinguish "the OSC 0 title just
            // happens to read like a shell prompt" (issue #234 — keep Claude
            // pinned) from "the PTY callback's Claude/Codex state machine
            // just confirmed exit" (must clear the interactive-app pin).
            let mut interactive_app_exited = false;

            // ── Claude Code title state machine (single pass) ──
            // Handles entry/exit detection, working→idle task completion,
            // and known_claude_terminals tracking for OSC 0/2 title changes.
            //
            // Lock strategy: each mutex is acquired and RELEASED before the next
            // is taken — no overlapping holds, so the #1 → #3 numerical ordering
            // rule (which prevents deadlock between concurrent threads holding
            // multiple locks) does not apply. In order:
            // 1. `resolve_claude_detected` briefly takes `known_claude_terminals`
            //    (#3) to check the command-detection fallback; released on return.
            // 2. `terminals` (#1) is taken to read was_working/prev_working_title.
            // 3. Terminals lock is re-acquired later to write back state via
            //    `apply_claude_title_state`.
            // 4. On `cr.entered` or `cr.exited`, `known_claude_terminals` (#3) is
            //    taken again to insert/remove the terminal ID.
            // This layout keeps non-Claude terminals off the #1 lock when possible.
            if event.code == 0 || event.code == 2 {
                let was_detected = resolve_claude_detected(
                    &pty_cb_state.claude_detected,
                    &state_for_pty.known_claude_terminals,
                    &terminal_id,
                );
                let (was_working, prev_working_title) = if was_detected {
                    if let Ok(terms) = state_for_pty.terminals.lock_or_err() {
                        match terms.get(&terminal_id) {
                            Some(s) => (s.claude_was_working, s.claude_last_working_title.clone()),
                            None => (false, None),
                        }
                    } else {
                        (false, None)
                    }
                } else {
                    (false, None)
                };

                let mut cr = claude_activity::process_claude_title(
                    &event.data,
                    was_detected,
                    was_working,
                    prev_working_title.as_deref(),
                );

                // False-exit suppression (ADR-0009). `process_claude_title`
                // reports `exited` whenever the new title is not Claude-shaped
                // — but a transient non-Claude title (a subprocess's OSC title,
                // a path-like prompt, a compaction frame) is NOT Claude exiting
                // if the claude process is still alive under this PTY. The
                // process tree is ground truth: when it still sees `claude`,
                // neutralize the exit so detection, the cache, the grace window,
                // and `claude_was_working` survive untouched, and no spurious
                // "task completed" notification fires. The genuine exit (process
                // gone) flows through unchanged.
                if cr.exited
                    && crate::process_tree::suppresses_false_exit(
                        "Claude",
                        crate::process_tree::interactive_app_in_pty_fresh(
                            &state_for_pty,
                            &terminal_id,
                        ),
                    )
                {
                    cr.exited = false;
                    cr.task_completed = None;
                }

                if cr.entered {
                    pty_cb_state
                        .claude_detected
                        .store(true, std::sync::atomic::Ordering::Relaxed);
                    if let Ok(mut known) = state_for_pty.known_claude_terminals.lock_or_err() {
                        known.insert(terminal_id.clone());
                    }
                    state_for_pty.agent_usage.observe(&terminal_id, "Claude");
                    // A fresh entry invalidates any pending exit marker from
                    // a previous session in the same pane — otherwise the
                    // buffer-scan strong-signal suppression would mis-block
                    // an immediate Claude relaunch. It also invalidates any
                    // exit verdict already in flight about the session this
                    // one replaces, which the epoch carries (ADR-0136 §5).
                    activity::clear_interactive_app_exit_marker(&state_for_pty, &terminal_id);
                    activity::record_interactive_app_entry(&state_for_pty, &terminal_id);
                    let _ = app_clone.emit(EVENT_CLAUDE_TERMINAL_DETECTED, &terminal_id);
                }

                // Determine claude_message before acquiring the terminals lock
                let new_message = if cr.exited {
                    None // will clear in the block below
                } else if cr.task_completed.is_some() {
                    // Task completed (working→idle): extract from output buffer
                    if let Ok(buffers) = state_for_pty.output_buffers.lock_or_err() {
                        missed_buffer.or(buffers.get(&terminal_id)).and_then(|buf| {
                            buf.recent_bytes(ACTIVITY_SCAN_BYTES)
                                .ok()
                                .and_then(|recent| {
                                    claude_bullet::extract_claude_status_message(&recent)
                                })
                        })
                    } else {
                        None
                    }
                } else if cr.now_working {
                    // Working: use title text (strip spinner prefix)
                    let text = claude_activity::strip_claude_spinner_prefix(&event.data);
                    if text.is_empty() || text == "Claude Code" {
                        None
                    } else {
                        Some(text.to_string())
                    }
                } else {
                    None
                };

                // Outer guard keeps non-Claude terminals out of the terminals
                // lock entirely. `apply_claude_title_state` is also guarded
                // internally (defense in depth — see its doc comment).
                let mut message_changed = false;
                if cr.exited || cr.in_claude_session {
                    if let Ok(mut terms) = state_for_pty.terminals.lock_or_err() {
                        if let Some(session) = terms.get_mut(&terminal_id) {
                            message_changed = apply_claude_title_state(
                                session,
                                &cr,
                                &event.data,
                                new_message.as_deref(),
                            );
                        }
                    }
                }

                if cr.exited {
                    // Detection flag, known-terminal set, grace window and
                    // exit marker, all scoped to Claude. Shared with the
                    // reconcile worker so an exit it notices first leaves the
                    // same state behind (ADR-0135 §4-2). Each lock inside is
                    // taken and released on its own, so this keeps the
                    // callback's no-overlapping-holds layout.
                    activity::apply_interactive_app_exit(
                        &state_for_pty,
                        &terminal_id,
                        "Claude",
                        None,
                    );
                    // Tell the frontend's title-changed handler to drop the
                    // interactive-app pin even though
                    // `ClaudeActivityHandler.shouldPreserveActivityOnTitleReset`
                    // would otherwise hold it across title resets (issue #234).
                    interactive_app_exited = true;
                }

                if message_changed {
                    let msg_payload = if cr.exited { None } else { new_message.clone() };
                    let _ = app_clone.emit(
                        EVENT_CLAUDE_MESSAGE_CHANGED,
                        serde_json::json!({
                            "terminalId": terminal_id,
                            "message": msg_payload,
                        }),
                    );
                }
                // ADR-0250: titles are observations only. The frontend owns task
                // transitions; no synthetic success, output activity or notification.
            }

            // ── Codex (OpenAI Codex CLI) title state machine ──
            // Mirror of the Claude block above but simpler: no working/idle
            // tracking, only entry + exit. Without this branch Codex sessions
            // had no way to clear `known_codex_terminals` once they ended,
            // so a pane that previously ran Codex stayed pinned as
            // InteractiveApp{Codex} forever (PR 242 follow-up).
            //
            // Lock note: `sync_known_caches` and `known_codex_terminals.lock`
            // each acquire and release the relevant mutex independently —
            // no overlap with the Claude-block locks above.
            if event.code == 0 || event.code == 2 {
                let was_detected = pty_cb_state.codex_detected.load(Ordering::Relaxed)
                    || state_for_pty
                        .known_codex_terminals
                        .lock_or_err()
                        .map(|known| known.contains(&terminal_id))
                        .unwrap_or(false);

                let mut cr_codex = codex_activity::process_codex_title(&event.data, was_detected);

                // False-exit suppression (ADR-0009), mirror of the Claude path:
                // a non-Codex title while the `codex` process is still alive
                // under this PTY is a transient title, not an exit.
                if cr_codex.exited
                    && crate::process_tree::suppresses_false_exit(
                        "Codex",
                        crate::process_tree::interactive_app_in_pty_fresh(
                            &state_for_pty,
                            &terminal_id,
                        ),
                    )
                {
                    cr_codex.exited = false;
                }

                if cr_codex.entered {
                    pty_cb_state.codex_detected.store(true, Ordering::Relaxed);
                    // Mutually-exclusive: also clears any stale Claude
                    // membership left over from a previous session in this
                    // pane (and inserts into known_codex_terminals). It
                    // also clears the recently-exited marker as part of
                    // its confirmed-detection contract.
                    activity::sync_known_caches(&state_for_pty, &terminal_id, "Codex");
                    // Mirror of the Claude entry: invalidate any exit verdict
                    // in flight about the session this one replaces.
                    activity::record_interactive_app_entry(&state_for_pty, &terminal_id);
                }

                if cr_codex.exited {
                    if let Ok(mut terms) = state_for_pty.terminals.lock_or_err() {
                        if let Some(session) = terms.get_mut(&terminal_id) {
                            session.codex_hook_title.clear();
                            state_for_pty.session_checkpoint.hints.request();
                        }
                    }
                    // Mirror of the Claude exit above, through the same shared
                    // helper — the Codex banner is likewise still resident in
                    // the 16KB window that `recent_buffer_contains` scans.
                    activity::apply_interactive_app_exit(
                        &state_for_pty,
                        &terminal_id,
                        "Codex",
                        None,
                    );
                    // Mirror of the Claude exit flag: tell the frontend to
                    // unpin the interactive-app activity even though Codex's
                    // handler also preserves across title resets.
                    interactive_app_exited = true;
                }
            }

            // ── Grok Build title state machine (ADR-0156) ──
            if event.code == 0 || event.code == 2 {
                let was_detected = pty_cb_state.grok_detected.load(Ordering::Relaxed)
                    || state_for_pty
                        .known_grok_terminals
                        .lock_or_err()
                        .map(|known| known.contains(&terminal_id))
                        .unwrap_or(false);

                let mut cr_grok =
                    crate::grok_activity::process_grok_title(&event.data, was_detected);

                if cr_grok.exited
                    && crate::process_tree::suppresses_false_exit(
                        "Grok",
                        crate::process_tree::interactive_app_in_pty_fresh(
                            &state_for_pty,
                            &terminal_id,
                        ),
                    )
                {
                    cr_grok.exited = false;
                }

                if cr_grok.entered {
                    pty_cb_state.grok_detected.store(true, Ordering::Relaxed);
                    activity::sync_known_caches(&state_for_pty, &terminal_id, "Grok");
                    activity::record_interactive_app_entry(&state_for_pty, &terminal_id);
                }

                if cr_grok.exited {
                    activity::apply_interactive_app_exit(
                        &state_for_pty,
                        &terminal_id,
                        "Grok",
                        None,
                    );
                    interactive_app_exited = true;
                }
            }

            // Emit structured title change event (OSC 0/2) for frontend activity detection.
            //
            // `detect_interactive_app_from_live_title` already walks every
            // fallback layer: direct title match → known_claude_terminals
            // fast path → Codex spinner+banner → grace window (#237). The
            // callback therefore only needs to call it once and emit the
            // result.
            if event.code == 0 || event.code == 2 {
                // Taken before the activity is derived, not before it is
                // emitted: the reconcile worker derives from a snapshot and
                // emits much later, so only a derivation-time stamp tells the
                // frontend which of the two verdicts is actually newer
                // (`activity_order`).
                let activity_sequence = crate::activity_order::next_activity_sequence();
                let interactive_app =
                    if let Ok(buffers) = state_for_pty.output_buffers.lock_or_err() {
                        activity::detect_interactive_app_from_live_title(
                            &state_for_pty,
                            &terminal_id,
                            &event.data,
                            missed_buffer.or(buffers.get(&terminal_id)),
                        )
                    } else {
                        activity::detect_interactive_app_from_live_title(
                            &state_for_pty,
                            &terminal_id,
                            &event.data,
                            None,
                        )
                    };
                let notify_gate_armed = if let Ok(terms) = state_for_pty.terminals.lock_or_err() {
                    terms.get(&terminal_id).is_some_and(|s| s.notify_gate_armed)
                } else {
                    false
                };
                let _ = app_clone.emit(
                    EVENT_TERMINAL_TITLE_CHANGED,
                    serde_json::json!({
                        "terminalId": terminal_id,
                        "title": event.data,
                        "generation": terminal_generation,
                        "appSession": pty_cb_state.detection_epoch.load(Ordering::Relaxed),
                        "interactiveApp": interactive_app,
                        "notifyGateArmed": notify_gate_armed,
                        // True iff the Claude/Codex title state machine just
                        // observed an exit. Frontend uses this to override
                        // its `shouldPreserveActivityOnTitleReset` guard
                        // (which would otherwise keep the pane pinned as
                        // InteractiveApp{Claude} after `/exit`, since the
                        // following PowerShell-prompt title still passes
                        // the heuristic guard from issue #234).
                        "interactiveAppExited": interactive_app_exited,
                        // Orders this verdict against the reconcile worker's.
                        // Only the activity fields are ordered by it — the
                        // title itself is always current.
                        "activitySequence": activity_sequence,
                    }),
                );
                pty_cb_state.record_observation(activity_sequence);
            }

            // Proactive CWD update (single source of truth in session.cwd).
            // Interactive apps can trigger shell prompt/title repaints that
            // re-emit stale OSC 7/9;9 values, and a running command can emit
            // OSC 7 of its own; both are noise that must not mutate the local
            // CWD. Apply the same source-activity gate (Shell-only) before
            // local state is mutated or events are emitted.
            //
            // Missed output never reached the output ring, so it is judged by
            // the state it leaves the shell in itself: a CWD it reports is
            // taken only if it ends at a prompt (ADR-0309).
            if event.code == 7 || (event.code == 9 && event.param.as_deref() == Some("9")) {
                let accept_source_cwd = match state_for_pty.output_buffers.lock_or_err() {
                    Ok(buffers) => super::ipc_dispatch::should_accept_source_cwd_event(
                        &state_for_pty,
                        &terminal_id,
                        missed_buffer.or(buffers.get(&terminal_id)),
                    )
                    .unwrap_or_else(|error| {
                        tracing::warn!(terminal_id, %error, "terminal cwd update blocked by degraded activity state");
                        false
                    }),
                    Err(error) => {
                        tracing::warn!(terminal_id, %error, "terminal cwd update blocked by poisoned output registry");
                        false
                    }
                };
                if !accept_source_cwd {
                    tracing::debug!(
                        terminal_id,
                        cwd = %event.data,
                        "terminal cwd update suppressed: source terminal has non-shell activity"
                    );
                    continue;
                }

                // Both OSC 7 and OSC 9;9 provide CWD in event.data
                // (OSC 9;9 "9;" prefix is already stripped by iter_osc_events)
                let raw_cwd = &event.data;
                let normalized = path_utils::normalize_wsl_path(raw_cwd);
                let mut changed = false;
                let mut first_distro = false;
                let mut source_cwd_send = true;
                if let Ok(mut terms) = state_for_pty.terminals.lock_or_err() {
                    if let Some(session) = terms.get_mut(&terminal_id) {
                        source_cwd_send = session.cwd_send;
                        if session.cwd.as_deref() != Some(&normalized) {
                            if session.wsl_distro.is_none() {
                                if let Some(distro) =
                                    path_utils::extract_wsl_distro_from_path(raw_cwd)
                                {
                                    session.wsl_distro = Some(distro);
                                    first_distro = true;
                                }
                            }
                            session.cwd = Some(normalized.clone());
                            changed = true;
                        }
                    }
                }
                super::ipc_dispatch::notify_agent_usage_environment(
                    &state_for_pty,
                    &app_clone,
                    &terminal_id,
                    first_distro,
                );
                if changed {
                    let _ = app_clone.emit(
                        EVENT_TERMINAL_CWD_CHANGED,
                        serde_json::json!({
                            "terminalId": terminal_id,
                            "cwd": normalized,
                            "cwdSend": source_cwd_send,
                        }),
                    );
                }
            }

            // Lifecycle has a distinct phase even when OSC 133 D has no exit code.
            // The original command-status hooks below retain command metadata.
            if event.code == 133
                && !super::ipc_dispatch::is_propagated(&state_for_pty, &terminal_id).unwrap_or(true)
            {
                if let Some(lifecycle) = osc_hooks::task_lifecycle(&event) {
                    let activity_sequence = crate::activity_order::next_activity_sequence();
                    let mut payload = serde_json::json!({
                        "terminalId": terminal_id,
                        "generation": terminal_generation,
                        "phase": lifecycle.phase,
                        "activitySequence": activity_sequence,
                    });
                    if let Some(code) = lifecycle.exit_code {
                        payload["exitCode"] = serde_json::json!(code);
                    }
                    if lifecycle.interrupted {
                        payload["result"] = serde_json::json!("interrupted");
                    }
                    let _ = app_clone.emit(EVENT_COMMAND_STATUS, payload);
                    pty_cb_state.record_observation(activity_sequence);
                }
            }

            // Match hooks and dispatch actions
            let matched = osc_hooks::match_hooks(&event, presets);
            for hook in matched {
                if missed && matches!(hook.action, OscAction::SyncCwd) {
                    continue;
                }
                // Automatic OSC 133 task alerts are published by the common frontend transition.
                if event.code == 133 && osc_hooks::is_notify_action(&hook.action) {
                    continue;
                }
                // Check notify gate for notification actions
                if osc_hooks::is_notify_action(&hook.action) {
                    let armed = if let Ok(terms) = state_for_pty.terminals.lock_or_err() {
                        terms.get(&terminal_id).is_some_and(|s| s.notify_gate_armed)
                    } else {
                        false
                    };
                    if !armed {
                        continue;
                    }
                }

                dispatch_osc_action(
                    &state_for_pty,
                    &app_clone,
                    &terminal_id,
                    &hook.action,
                    &event,
                );
            }
        }
    }
}

/// Dispatch an OSC hook action from the PTY callback.
/// Called for each matched hook after OSC parsing.
/// All locks are acquired and released independently to prevent deadlock.
fn dispatch_osc_action(
    state: &AppState,
    app: &AppHandle,
    terminal_id: &str,
    action: &OscAction,
    event: &osc::OscEvent,
) {
    match action {
        OscAction::SyncCwd => {
            // CWD sync — delegate to the shared do_sync_cwd function.
            // The proactive CWD update (session.cwd) already happened above,
            // so this handles group propagation.
            let _ = super::ipc_dispatch::do_sync_cwd(
                state,
                app,
                terminal_id,
                "",
                &event.data,
                false,
                None,
                false,
            );
        }
        OscAction::SyncBranch => {
            if let Some(branch) = osc_hooks::extract_branch_from_command(&event.data) {
                let _ = super::ipc_dispatch::do_sync_branch(state, app, terminal_id, "", &branch);
            }
        }
        OscAction::Notify { level } => {
            let message = osc_hooks::extract_notify_message(event);
            let _ =
                super::ipc_dispatch::do_notify(state, app, terminal_id, &message, level.as_deref());
        }
        OscAction::SetTabTitle => {
            let _ = super::ipc_dispatch::do_set_tab_title(state, app, terminal_id, &event.data);
        }
        OscAction::SetWslDistro => {
            let _ = super::ipc_dispatch::do_set_wsl_distro(state, app, terminal_id, &event.data);
        }
        OscAction::SetCommandStatus(field) => {
            // Skip all command status updates for propagated terminals (LX_PROPAGATED=1 cd).
            // Command text (133;E) is also filtered by the preset condition
            // (CommandDoesNotStartWith), but we check is_propagated() here as
            // defense-in-depth in case custom hooks bypass the preset condition.
            match super::ipc_dispatch::is_propagated(state, terminal_id) {
                Ok(true) => return,
                Err(e) => {
                    tracing::warn!(terminal_id, error = %e, "is_propagated check failed");
                }
                _ => {}
            }

            match field {
                CommandStatusField::Command => {
                    let _ = super::ipc_dispatch::do_set_command_status(
                        state,
                        app,
                        terminal_id,
                        Some(&event.data),
                        None,
                    );
                }
                CommandStatusField::ExitCode => {
                    // One D reading for both paths: an interruption has no exit code.
                    let exit_code =
                        osc_hooks::task_lifecycle(event).and_then(|lifecycle| lifecycle.exit_code);
                    let _ = super::ipc_dispatch::do_set_command_status(
                        state,
                        app,
                        terminal_id,
                        None,
                        exit_code,
                    );
                }
                CommandStatusField::Preexec => {
                    let _ = super::ipc_dispatch::do_set_command_status(
                        state,
                        app,
                        terminal_id,
                        Some("__preexec__"),
                        None,
                    );
                }
            }
        }
    }
}

#[cfg(test)]
#[path = "terminal_input_echo_tests.rs"]
mod input_echo_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude_activity::ClaudeTitleResult;
    use crate::remote_server::RemoteControlLease;
    use std::io::Write;
    use std::sync::mpsc;
    use std::thread;
    use std::time::{Duration, Instant};

    #[test]
    fn quick_exit_is_delivered_once_across_reconnected_proxies() {
        let (tx, rx) = mpsc::channel();
        let first = quick_exit_notifier(tauri::ipc::Channel::new(move |_| {
            tx.send(()).unwrap();
            Ok(())
        }));
        let reconnected = first.clone();
        first(1);
        reconnected(1);
        assert_eq!(rx.try_iter().count(), 1);
    }

    #[test]
    fn a_closed_osc_gate_keeps_stream_order_until_it_opens() {
        let gate = OscOutputGate::new(true);
        let mut seen = Vec::new();
        gate.submit(b"missed-1", b"", None, |data, source| {
            seen.push((data.to_vec(), source))
        });
        gate.submit(b"missed-2", b"live-1", Some(4), |data, source| {
            seen.push((data.to_vec(), source))
        });
        assert!(
            seen.is_empty(),
            "nothing passes before the terminal is registered"
        );
        gate.open(|data, source| seen.push((data.to_vec(), source)));
        gate.submit(b"", b"live-2", Some(5), |data, source| {
            seen.push((data.to_vec(), source))
        });
        let expected = vec![
            (b"missed-1".to_vec(), OscOutputSource::Missed),
            (b"missed-2".to_vec(), OscOutputSource::Missed),
            (b"live-1".to_vec(), OscOutputSource::Live(Some(4))),
            (b"live-2".to_vec(), OscOutputSource::Live(Some(5))),
        ];
        assert_eq!(seen, expected);
    }

    #[test]
    fn a_handed_title_goes_ahead_of_output_the_gate_already_holds() {
        let gate = OscOutputGate::new(true);
        let mut seen = Vec::new();
        gate.submit(b"missed", b"live", None, |data, source| {
            seen.push((data.to_vec(), source))
        });
        gate.prepend_missed(b"title".to_vec());
        gate.open(|data, source| seen.push((data.to_vec(), source)));
        // Once open, nothing can go ahead of output that already passed.
        gate.prepend_missed(b"late".to_vec());
        let expected = vec![
            (b"title".to_vec(), OscOutputSource::Missed),
            (b"missed".to_vec(), OscOutputSource::Missed),
            (b"live".to_vec(), OscOutputSource::Live(None)),
        ];
        assert_eq!(seen, expected);
    }

    #[test]
    fn an_open_osc_gate_passes_output_straight_through() {
        let gate = OscOutputGate::new(false);
        let mut seen = Vec::new();
        gate.submit(b"", b"live", None, |data, source| {
            seen.push((data.to_vec(), source))
        });
        assert_eq!(seen, vec![(b"live".to_vec(), OscOutputSource::Live(None))]);
    }

    struct SharedTestWriter(Arc<Mutex<Vec<u8>>>);

    impl Write for SharedTestWriter {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(bytes);
            Ok(bytes.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn poisoned_pty_registry_is_recovered_only_to_terminate_on_close() {
        let state = AppState::new();
        state.pty_handles.lock_or_err().unwrap().insert(
            "t1".into(),
            pty::PtyHandle::from_test_writer(Box::new(SharedTestWriter(Arc::new(Mutex::new(
                Vec::new(),
            ))))),
        );
        assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _handles = state.pty_handles.lock().unwrap();
            panic!("poison PTY registry");
        }))
        .is_err());

        assert!(state.pty_handles.lock_or_err().is_err());
        let handle = take_pty_handle_for_close(&state, "t1").expect("handle for disposal");
        handle.terminate().unwrap();
        assert!(state.pty_handles.lock_or_err().is_err());
    }

    struct BlockingTestWriter {
        started: Option<mpsc::Sender<()>>,
        release: mpsc::Receiver<()>,
    }

    impl Write for BlockingTestWriter {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            if let Some(started) = self.started.take() {
                let _ = started.send(());
            }
            self.release
                .recv_timeout(Duration::from_secs(5))
                .map_err(std::io::Error::other)?;
            Ok(bytes.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    fn enable_test_remote_access(state: &AppState) {
        let mut runtime = state.remote_access.lock_or_err().unwrap();
        runtime.enabled = true;
        runtime.auth_token = Some("test-token".into());
    }

    fn set_test_remote_lease(state: &AppState, lease_id: &str) {
        state.remote_control.lock_or_err().unwrap().lease = Some(RemoteControlLease {
            lease_id: lease_id.into(),
            remote_addr: "127.0.0.1:1".into(),
            client_name: None,
            last_heartbeat: Instant::now(),
        });
    }

    fn remote_origin(lease_id: &str) -> HumanControlOrigin {
        HumanControlOrigin::Remote {
            lease_id: lease_id.into(),
        }
    }

    fn test_session() -> TerminalSession {
        TerminalSession::new("t1".into(), TerminalConfig::default())
    }

    #[test]
    fn only_native_windows_codex_restore_arms_the_color_probe_guard() {
        let codex = "codex resume 019fc0d8-a862-7241-a0f5-b6a66ef4ef6f";
        let native_codex = plan_terminal_startup(
            String::new(),
            Some(ValidatedStartupOverride::Codex(codex.into())),
            "profile-startup".into(),
            InitialExecutionHost::NativeWindows,
            true,
        );
        assert_eq!(native_codex.command, codex);
        assert!(native_codex.arm_native_windows_codex_color_probe);

        let wsl_codex = plan_terminal_startup(
            String::new(),
            Some(ValidatedStartupOverride::Codex(codex.into())),
            "profile-startup".into(),
            InitialExecutionHost::Wsl,
            true,
        );
        assert_eq!(wsl_codex.command, codex);
        assert!(!wsl_codex.arm_native_windows_codex_color_probe);

        let native_claude = plan_terminal_startup(
            String::new(),
            Some(ValidatedStartupOverride::Claude(
                "claude --resume session-1".into(),
            )),
            "profile-startup".into(),
            InitialExecutionHost::NativeWindows,
            true,
        );
        assert_eq!(native_claude.command, "claude --resume session-1");
        assert!(!native_claude.arm_native_windows_codex_color_probe);

        let profile = plan_terminal_startup(
            String::new(),
            None,
            "profile-startup".into(),
            InitialExecutionHost::NativeWindows,
            true,
        );
        assert_eq!(profile.command, "profile-startup");
        assert!(!profile.arm_native_windows_codex_color_probe);

        let wsl_launcher_from_native_shell = plan_terminal_startup(
            String::new(),
            Some(ValidatedStartupOverride::Codex(format!(
                "wsl.exe -d Ubuntu codex resume {}",
                codex.rsplit_once(' ').unwrap().1
            ))),
            String::new(),
            InitialExecutionHost::NativeWindows,
            true,
        );
        assert!(!wsl_launcher_from_native_shell.arm_native_windows_codex_color_probe);

        let ssh_launcher_from_native_shell = plan_terminal_startup(
            String::new(),
            Some(ValidatedStartupOverride::Codex(format!(
                "ssh.exe host codex resume {}",
                codex.rsplit_once(' ').unwrap().1
            ))),
            String::new(),
            InitialExecutionHost::NativeWindows,
            true,
        );
        assert!(!ssh_launcher_from_native_shell.arm_native_windows_codex_color_probe);

        assert_eq!(
            initial_execution_host_for_terminal("powershell.exe -NoLogo", "ignored", true),
            InitialExecutionHost::NativeWindows
        );
        assert_eq!(
            initial_execution_host_for_terminal("wsl.exe -d Ubuntu", "ignored", true),
            InitialExecutionHost::Wsl
        );
        assert_eq!(
            initial_execution_host_for_terminal("powershell.exe", "ignored", false),
            InitialExecutionHost::NonWindows
        );
    }

    #[test]
    fn human_raw_structured_and_resize_paths_share_the_same_owner_gate() {
        let state = AppState::new();
        enable_test_remote_access(&state);
        state
            .terminals
            .lock_or_err()
            .unwrap()
            .insert("t1".into(), test_session());
        terminal_output::register_terminal_output_session(
            &state.terminal_protocol_states,
            &state.output_buffers,
            "t1",
        )
        .unwrap()
        .commit()
        .unwrap();
        let written = Arc::new(Mutex::new(Vec::new()));
        state.pty_handles.lock_or_err().unwrap().insert(
            "t1".into(),
            pty::PtyHandle::from_test_writer(Box::new(SharedTestWriter(Arc::clone(&written)))),
        );

        write_to_terminal_inner(&state, "t1", b"local-raw", HumanControlOrigin::Local).unwrap();
        write_terminal_input_inner(&state, "t1", "local-input", true, HumanControlOrigin::Local)
            .unwrap();

        set_test_remote_lease(&state, "lease-1");
        assert!(write_to_terminal_inner(
            &state,
            "t1",
            b"rejected-local",
            HumanControlOrigin::Local,
        )
        .is_err());
        assert!(write_terminal_input_inner(
            &state,
            "t1",
            "rejected-local",
            true,
            HumanControlOrigin::Local,
        )
        .is_err());
        assert!(write_to_terminal_inner(&state, "t1", b"wrong", remote_origin("wrong")).is_err());
        assert!(
            write_terminal_input_inner(&state, "t1", "wrong", true, remote_origin("wrong"),)
                .is_err()
        );

        write_to_terminal_inner(&state, "t1", b"remote-raw", remote_origin("lease-1")).unwrap();
        write_terminal_input_inner(&state, "t1", "remote-input", true, remote_origin("lease-1"))
            .unwrap();

        // Config-only resize still passes through the exact same owner gate
        // when a PTY handle is absent (session restoration window).
        state.pty_handles.lock_or_err().unwrap().remove("t1");
        assert!(resize_terminal_inner(&state, "t1", 90, 30, HumanControlOrigin::Local).is_err());
        assert!(resize_terminal_inner(&state, "t1", 90, 30, remote_origin("wrong")).is_err());
        resize_terminal_inner(&state, "t1", 120, 40, remote_origin("lease-1")).unwrap();

        let session = state.terminals.lock_or_err().unwrap();
        let session = session.get("t1").unwrap();
        assert_eq!((session.config.cols, session.config.rows), (120, 40));
        assert_eq!(
            terminal_output::terminal_render_checkpoint_target(
                &state.terminal_protocol_states,
                "t1"
            )
            .unwrap()
            .geometry,
            terminal_output::TerminalGeometry {
                revision: 1,
                cols: 120,
                rows: 40,
            }
        );
        assert_eq!(
            &*written.lock().unwrap(),
            b"local-rawlocal-input\rremote-rawremote-input\r"
        );
    }

    #[test]
    fn binary_input_is_generation_bound_owner_gated_and_byte_preserving() {
        let state = AppState::new();
        enable_test_remote_access(&state);
        let written = Arc::new(Mutex::new(Vec::new()));
        state.pty_handles.lock_or_err().unwrap().insert(
            "t1".into(),
            pty::PtyHandle::from_test_writer_for_generation(
                Box::new(SharedTestWriter(Arc::clone(&written))),
                7,
            ),
        );
        let safe_report = [0x1b, b'[', b'M', 0x20, 0x7e, 0x7f];

        write_terminal_binary_input_inner(&state, "t1", 7, &safe_report, HumanControlOrigin::Local)
            .unwrap();
        assert_eq!(written.lock().unwrap().as_slice(), safe_report);

        let high_bit_report = [0x1b, b'[', b'M', 0x20, 0x80, 0xff];
        #[cfg(windows)]
        {
            let unsupported = write_terminal_binary_input_inner(
                &state,
                "t1",
                7,
                &high_bit_report,
                HumanControlOrigin::Local,
            )
            .unwrap_err();
            assert!(unsupported.contains("ConPTY UTF-8 boundary"));
            assert_eq!(written.lock().unwrap().as_slice(), safe_report);
        }
        #[cfg(not(windows))]
        {
            write_terminal_binary_input_inner(
                &state,
                "t1",
                7,
                &high_bit_report,
                HumanControlOrigin::Local,
            )
            .unwrap();
            assert_eq!(
                written.lock().unwrap().as_slice(),
                [safe_report.as_slice(), high_bit_report.as_slice()].concat()
            );
        }

        let before_rejections = written.lock().unwrap().clone();
        let malformed = write_terminal_binary_input_inner(
            &state,
            "t1",
            7,
            b"not-mouse",
            HumanControlOrigin::Local,
        )
        .unwrap_err();
        assert!(malformed.contains("expected CSI M Pb Px Py"));
        assert_eq!(*written.lock().unwrap(), before_rejections);

        let stale = write_terminal_binary_input_inner(
            &state,
            "t1",
            6,
            &safe_report,
            HumanControlOrigin::Local,
        )
        .unwrap_err();
        assert!(stale.contains("stale terminal binary input"));
        assert_eq!(*written.lock().unwrap(), before_rejections);

        set_test_remote_lease(&state, "lease-1");
        assert!(write_terminal_binary_input_inner(
            &state,
            "t1",
            7,
            &safe_report,
            HumanControlOrigin::Local,
        )
        .is_err());
        assert_eq!(*written.lock().unwrap(), before_rejections);
    }

    #[test]
    fn remote_input_consumes_resume_but_protocol_and_rejected_local_input_do_not() {
        let state = AppState::new();
        enable_test_remote_access(&state);
        let handle = pty::PtyHandle::from_test_writer_for_generation(Box::new(std::io::sink()), 7)
            .with_session_restore(Some(("codex", "saved-session".into())));
        state
            .pty_handles
            .lock_or_err()
            .unwrap()
            .insert("t1".into(), handle.clone());
        set_test_remote_lease(&state, "lease-1");
        write_terminal_protocol_reply_inner(&state, "t1", 7, b"\x1b[0n").unwrap();
        assert!(handle.unconsumed_session_restore().is_some());
        assert!(
            write_to_terminal_inner(&state, "t1", b"rejected", HumanControlOrigin::Local).is_err()
        );
        assert!(handle.unconsumed_session_restore().is_some());
        write_to_terminal_inner(&state, "t1", b"new work", remote_origin("lease-1")).unwrap();
        assert!(handle.unconsumed_session_restore().is_none());
    }

    #[test]
    fn a_same_size_resize_stops_after_the_owner_gate_instead_of_touching_the_pty() {
        let state = AppState::new();
        enable_test_remote_access(&state);
        state
            .terminals
            .lock_or_err()
            .unwrap()
            .insert("t1".into(), test_session());
        terminal_output::register_terminal_output_session(
            &state.terminal_protocol_states,
            &state.output_buffers,
            "t1",
        )
        .unwrap()
        .commit()
        .unwrap();
        // A test handle carries no master, so any request that reaches the
        // physical path fails. That failure is what separates "skipped" from
        // "sent" here.
        state.pty_handles.lock_or_err().unwrap().insert(
            "t1".into(),
            pty::PtyHandle::from_test_writer(Box::new(SharedTestWriter(Arc::new(Mutex::new(
                Vec::new(),
            ))))),
        );
        let (cols, rows) = {
            let terminals = state.terminals.lock_or_err().unwrap();
            let session = terminals.get("t1").unwrap();
            (session.config.cols, session.config.rows)
        };

        // Ownership is still decided before the size comparison: a non-owner
        // gets the same refusal it always did, size match or not.
        set_test_remote_lease(&state, "lease-1");
        assert!(
            resize_terminal_inner(&state, "t1", cols, rows, HumanControlOrigin::Local).is_err()
        );

        // Same size: nothing to change, so the closed master is never asked.
        resize_terminal_inner(&state, "t1", cols, rows, remote_origin("lease-1")).unwrap();
        assert_eq!(
            terminal_output::terminal_render_checkpoint_target(
                &state.terminal_protocol_states,
                "t1"
            )
            .unwrap()
            .geometry,
            terminal_output::TerminalGeometry {
                revision: 0,
                cols,
                rows,
            }
        );

        // A real change still goes all the way down and surfaces the failure.
        assert!(
            resize_terminal_inner(&state, "t1", cols + 1, rows, remote_origin("lease-1")).is_err()
        );
    }

    #[test]
    fn exact_resize_entry_rejects_before_the_legacy_resize_path() {
        assert!(validate_exact_geometry_request(false).is_ok());
        let error = validate_exact_geometry_request(true).unwrap_err();
        assert!(error.contains("#636"));
        assert!(!get_terminal_geometry_capabilities().exact_geometry_cutover);
    }

    #[test]
    fn terminal_protocol_reply_bypasses_human_owner_and_terminal_catalog() {
        let state = AppState::new();
        enable_test_remote_access(&state);
        set_test_remote_lease(&state, "lease-1");
        let written = Arc::new(Mutex::new(Vec::new()));
        state.pty_handles.lock_or_err().unwrap().insert(
            "t1".into(),
            pty::PtyHandle::from_test_writer(Box::new(SharedTestWriter(Arc::clone(&written)))),
        );

        assert!(
            write_to_terminal_inner(&state, "t1", b"blocked-human", HumanControlOrigin::Local,)
                .is_err()
        );
        assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _terminals = state.terminals.lock().unwrap();
            panic!("poison unrelated terminal catalog");
        }))
        .is_err());
        write_terminal_protocol_reply_inner(&state, "t1", 0, b"\x1b]10;rgb:ffff/ffff/ffff\x1b\\")
            .unwrap();

        assert_eq!(
            written.lock().unwrap().as_slice(),
            b"\x1b]10;rgb:ffff/ffff/ffff\x1b\\"
        );
    }

    #[test]
    fn finalization_fence_rejects_terminal_protocol_replies() {
        let state = AppState::new();
        state.pty_handles.lock().unwrap().insert(
            "t1".into(),
            pty::PtyHandle::from_test_writer_for_generation(Box::new(Vec::<u8>::new()), 4),
        );
        state
            .session_checkpoint
            .begin_finalization_for_test()
            .unwrap();

        let result = write_terminal_protocol_reply_inner(&state, "t1", 4, b"\x1b[?1;2c");

        assert!(result.is_err());
        state.session_checkpoint.cancel_finalization();
    }

    #[test]
    fn native_windows_codex_startup_color_replies_are_generation_bound_and_suppressed_once() {
        let state = AppState::new();
        let guard = Arc::new(crate::terminal::NativeWindowsCodexColorProbeGuard::armed());
        guard
            .observe_output(b"\x1b]10;?\x1b\\\x1b]11;?\x1b\\")
            .unwrap();
        let written = Arc::new(Mutex::new(Vec::new()));
        let handle = pty::PtyHandle::from_test_writer_for_generation(
            Box::new(SharedTestWriter(Arc::clone(&written))),
            2,
        )
        .with_codex_startup_color_probe(Some(Arc::clone(&guard)));
        state
            .pty_handles
            .lock_or_err()
            .unwrap()
            .insert("t1".into(), handle);

        assert!(write_terminal_protocol_reply_inner(
            &state,
            "t1",
            1,
            b"\x1b]10;rgb:f0f0/f0f0/f0f0\x1b\\",
        )
        .is_err());
        assert!(written.lock().unwrap().is_empty());

        write_terminal_protocol_reply_inner(
            &state,
            "t1",
            2,
            b"\x1b[I\x1b]10;rgb:f0f0/f0f0/f0f0\x1b\\\x1b]11;rgb:0c0c/0c0c/0c0c\x1b\\tail",
        )
        .unwrap();
        assert_eq!(written.lock().unwrap().as_slice(), b"\x1b[Itail");

        write_terminal_protocol_reply_inner(&state, "t1", 2, b"\x1b]10;rgb:ffff/ffff/ffff\x1b\\")
            .unwrap();
        assert_eq!(
            written.lock().unwrap().as_slice(),
            b"\x1b[Itail\x1b]10;rgb:ffff/ffff/ffff\x1b\\"
        );
    }

    #[test]
    fn bootstrap_da_reply_is_generation_bound_query_proven_and_one_shot() {
        let state = AppState::new();
        let guard = Arc::new(crate::terminal::TerminalBootstrapDaReplyGuard::armed());
        guard.observe_output(b"\x1b[c").unwrap();
        let written = Arc::new(Mutex::new(Vec::new()));
        let handle = pty::PtyHandle::from_test_writer_for_generation(
            Box::new(SharedTestWriter(Arc::clone(&written))),
            4,
        )
        .with_bootstrap_da_reply(Some(Arc::clone(&guard)));
        state
            .pty_handles
            .lock_or_err()
            .unwrap()
            .insert("t1".into(), handle);

        assert!(
            write_terminal_bootstrap_protocol_reply_inner(&state, "t1", 3, b"\x1b[?1;2c",).is_err()
        );
        assert!(
            !write_terminal_bootstrap_protocol_reply_inner(&state, "t1", 4, b"\x1b[O",).unwrap()
        );
        assert!(
            write_terminal_bootstrap_protocol_reply_inner(&state, "t1", 4, b"\x1b[?1;2c",).unwrap()
        );
        assert!(
            !write_terminal_bootstrap_protocol_reply_inner(&state, "t1", 4, b"\x1b[?1;2c",)
                .unwrap()
        );
        assert_eq!(written.lock().unwrap().as_slice(), b"\x1b[?1;2c");
    }

    #[test]
    fn live_da_reply_disarms_the_bootstrap_fallback() {
        let state = AppState::new();
        let guard = Arc::new(crate::terminal::TerminalBootstrapDaReplyGuard::armed());
        guard.observe_output(b"\x1b[c").unwrap();
        let written = Arc::new(Mutex::new(Vec::new()));
        let handle = pty::PtyHandle::from_test_writer_for_generation(
            Box::new(SharedTestWriter(Arc::clone(&written))),
            4,
        )
        .with_bootstrap_da_reply(Some(guard));
        state
            .pty_handles
            .lock_or_err()
            .unwrap()
            .insert("t1".into(), handle);

        write_terminal_protocol_reply_inner(&state, "t1", 4, b"\x1b[?1;2c").unwrap();
        assert!(
            !write_terminal_bootstrap_protocol_reply_inner(&state, "t1", 4, b"\x1b[?1;2c",)
                .unwrap()
        );
        assert_eq!(written.lock().unwrap().as_slice(), b"\x1b[?1;2c");
    }

    #[test]
    fn bootstrap_da_reply_suppresses_a_racing_live_duplicate() {
        let state = AppState::new();
        let guard = Arc::new(crate::terminal::TerminalBootstrapDaReplyGuard::armed());
        guard.observe_output(b"\x1b[c").unwrap();
        let written = Arc::new(Mutex::new(Vec::new()));
        let handle = pty::PtyHandle::from_test_writer_for_generation(
            Box::new(SharedTestWriter(Arc::clone(&written))),
            4,
        )
        .with_bootstrap_da_reply(Some(guard));
        state
            .pty_handles
            .lock_or_err()
            .unwrap()
            .insert("t1".into(), handle);

        assert!(
            write_terminal_bootstrap_protocol_reply_inner(&state, "t1", 4, b"\x1b[?1;2c",).unwrap()
        );
        write_terminal_protocol_reply_inner(&state, "t1", 4, b"\x1b[?1;2c").unwrap();
        assert_eq!(written.lock().unwrap().as_slice(), b"\x1b[?1;2c");
    }

    #[test]
    fn structured_and_raw_writes_enqueue_in_permit_registration_order() {
        let state = Arc::new(AppState::new());
        let protocol_gate = terminal_output::new_protocol_gate();
        state
            .terminal_protocol_states
            .lock_or_err()
            .unwrap()
            .insert("t1".into(), Arc::clone(&protocol_gate));
        let written = Arc::new(Mutex::new(Vec::new()));
        state.pty_handles.lock_or_err().unwrap().insert(
            "t1".into(),
            pty::PtyHandle::from_test_writer(Box::new(SharedTestWriter(Arc::clone(&written)))),
        );

        // Keep the first structured operation between permit registration and
        // PTY enqueue. A later raw key must not overtake it in the worker FIFO.
        let protocol_guard = protocol_gate.lock_or_err().unwrap();
        let structured_state = Arc::clone(&state);
        let structured = thread::spawn(move || {
            write_terminal_input_inner(
                &structured_state,
                "t1",
                "structured",
                false,
                HumanControlOrigin::Local,
            )
        });

        let registration_deadline = Instant::now() + Duration::from_secs(2);
        loop {
            if state
                .remote_control
                .lock_or_err()
                .unwrap()
                .has_active_operations()
            {
                break;
            }
            assert!(
                Instant::now() < registration_deadline,
                "structured input did not register its permit"
            );
            thread::yield_now();
        }

        let (raw_started_tx, raw_started_rx) = mpsc::channel();
        let (raw_result_tx, raw_result_rx) = mpsc::channel();
        let raw_state = Arc::clone(&state);
        let raw = thread::spawn(move || {
            raw_started_tx.send(()).unwrap();
            let result =
                write_to_terminal_inner(&raw_state, "t1", b"raw", HumanControlOrigin::Local);
            raw_result_tx.send(result).unwrap();
        });
        raw_started_rx
            .recv_timeout(Duration::from_secs(1))
            .expect("raw writer thread should start");

        assert!(
            matches!(
                raw_result_rx.recv_timeout(Duration::from_millis(100)),
                Err(mpsc::RecvTimeoutError::Timeout)
            ),
            "later raw input must wait for the earlier structured enqueue"
        );
        assert!(written.lock().unwrap().is_empty());

        drop(protocol_guard);
        structured.join().unwrap().unwrap();
        raw_result_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("raw input should finish after structured enqueue")
            .unwrap();
        raw.join().unwrap();
        assert_eq!(&*written.lock().unwrap(), b"structuredraw");
    }

    #[test]
    fn structured_write_holds_no_app_state_table_lock_during_pty_io() {
        let state = Arc::new(AppState::new());
        let protocol_gate = terminal_output::new_protocol_gate();
        state
            .terminal_protocol_states
            .lock_or_err()
            .unwrap()
            .insert("t1".into(), Arc::clone(&protocol_gate));
        let (started_tx, started_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        state.pty_handles.lock_or_err().unwrap().insert(
            "t1".into(),
            pty::PtyHandle::from_test_writer(Box::new(BlockingTestWriter {
                started: Some(started_tx),
                release: release_rx,
            })),
        );

        let worker_state = Arc::clone(&state);
        // submit=false so the body is a single blocking write; a submit would
        // add a second, delayed CR write (#490) that the one-shot BlockingTest-
        // Writer release channel can't serve. The no-table-lock-during-I/O
        // invariant is identical for both writes.
        let worker = thread::spawn(move || {
            write_terminal_input_inner(
                &worker_state,
                "t1",
                "blocking input",
                false,
                HumanControlOrigin::Local,
            )
        });
        started_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("test writer should enter physical I/O");

        assert!(state.pty_handles.try_lock().is_ok());
        assert!(state.terminals.try_lock().is_ok());
        assert!(state.terminal_protocol_states.try_lock().is_ok());
        assert!(protocol_gate.try_lock().is_ok());
        assert!(state.remote_access.try_lock().is_ok());
        assert!(state.remote_control.try_lock().is_ok());

        release_tx.send(()).unwrap();
        worker.join().unwrap().unwrap();
    }

    /// #490: a submit must reach the PTY as the body followed by a *separate*
    /// CR write, not one fused `text\r` buffer. Fusing them makes a TUI/shell
    /// fold the CR into a bracketed paste of the body, typing the line without
    /// submitting it. A per-write recorder proves the two are distinct writes.
    #[test]
    fn structured_submit_writes_body_and_cr_as_separate_pty_writes() {
        #[derive(Clone)]
        struct ChunkRecordingWriter(Arc<Mutex<Vec<Vec<u8>>>>);
        impl Write for ChunkRecordingWriter {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                self.0.lock().unwrap().push(bytes.to_vec());
                Ok(bytes.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }

        let write_chunks = |text: &str, submit: bool| -> Vec<Vec<u8>> {
            let state = AppState::new();
            state
                .terminals
                .lock_or_err()
                .unwrap()
                .insert("t1".into(), test_session());
            state
                .terminal_protocol_states
                .lock_or_err()
                .unwrap()
                .insert("t1".into(), terminal_output::new_protocol_gate());
            let chunks = Arc::new(Mutex::new(Vec::new()));
            state.pty_handles.lock_or_err().unwrap().insert(
                "t1".into(),
                pty::PtyHandle::from_test_writer(Box::new(ChunkRecordingWriter(Arc::clone(
                    &chunks,
                )))),
            );
            write_terminal_input_inner(&state, "t1", text, submit, HumanControlOrigin::Local)
                .unwrap();
            let recorded = chunks.lock().unwrap().clone();
            recorded
        };

        // Body + submit → two distinct writes, CR last and by itself.
        assert_eq!(
            write_chunks("hi", true),
            vec![b"hi".to_vec(), b"\r".to_vec()]
        );
        // Lone submit → a single CR write (no empty body write ahead of it).
        assert_eq!(write_chunks("", true), vec![b"\r".to_vec()]);
        // No submit → body only, never a trailing CR.
        assert_eq!(write_chunks("hi", false), vec![b"hi".to_vec()]);
    }

    #[test]
    fn owner_transition_waits_for_a_blocked_pty_worker_to_acknowledge_cancellation() {
        let state = Arc::new(AppState::new());
        enable_test_remote_access(&state);
        set_test_remote_lease(&state, "lease-1");

        let (started_tx, started_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        state.pty_handles.lock_or_err().unwrap().insert(
            "t1".into(),
            pty::PtyHandle::from_test_writer(Box::new(BlockingTestWriter {
                started: Some(started_tx),
                release: release_rx,
            })),
        );

        let worker_state = Arc::clone(&state);
        let worker = thread::spawn(move || {
            write_to_terminal_inner(
                &worker_state,
                "t1",
                b"blocked remote write",
                remote_origin("lease-1"),
            )
        });
        started_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("test writer should enter physical I/O");

        let transition = state
            .remote_control
            .lock_or_err()
            .unwrap()
            .begin_remote_owner_transition(Instant::now());
        assert!(transition.is_some());

        let error = worker
            .join()
            .unwrap()
            .expect_err("the stale remote write must fail closed");
        assert!(error.contains("ownership changed"));

        {
            let control = state.remote_control.lock_or_err().unwrap();
            assert!(control.transitioning);
            assert!(control.has_active_operations());
        }
        assert!(begin_human_control_operation(&state, HumanControlOrigin::Local, "t1").is_err());

        release_tx.send(()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            let status = crate::remote_server::get_remote_control_status(&state).unwrap();
            if !status.transitioning {
                assert!(!status.active);
                break;
            }
            assert!(
                Instant::now() < deadline,
                "PTY worker acknowledgement timed out"
            );
            thread::sleep(Duration::from_millis(10));
        }

        let permit =
            begin_human_control_operation(&state, HumanControlOrigin::Local, "t1").unwrap();
        permit.finish().unwrap();
    }

    // ── resolve_propagate_source (issue #293) ──

    #[test]
    fn resolve_propagate_source_errors_for_unknown_terminal() {
        let state = AppState::new();
        assert!(resolve_propagate_source(&state, "missing").is_err());
    }

    #[test]
    fn resolve_propagate_source_errors_for_file_explorer_id() {
        // 회귀(issue #293): file explorer 페인은 PTY 세션이 없어
        // `file-explorer-<paneId>` id 가 state.terminals 에 존재하지 않는다.
        // 따라서 `propagate_cwd_once` 의 백엔드 경로는 Err 가 되며, 무음 no-op 대신
        // 프론트(FileExplorerView)의 force sync-cwd 경로로 처리해야 함을 명시한다.
        let state = AppState::new();
        assert!(resolve_propagate_source(&state, "file-explorer-pane-x").is_err());
    }

    #[test]
    fn resolve_propagate_source_noop_when_cwd_absent() {
        let state = AppState::new();
        {
            let mut terminals = state.terminals.lock().unwrap();
            // CWD 가 한 번도 갱신되지 않은 갓 생성된 세션
            terminals.insert(
                "t1".into(),
                TerminalSession::new("t1".into(), TerminalConfig::default()),
            );
        }
        assert_eq!(resolve_propagate_source(&state, "t1").unwrap(), None);
    }

    #[test]
    fn resolve_propagate_source_noop_when_cwd_empty() {
        let state = AppState::new();
        {
            let mut terminals = state.terminals.lock().unwrap();
            let mut session = TerminalSession::new("t1".into(), TerminalConfig::default());
            session.cwd = Some(String::new());
            terminals.insert("t1".into(), session);
        }
        assert_eq!(resolve_propagate_source(&state, "t1").unwrap(), None);
    }

    #[test]
    fn resolve_propagate_source_returns_cwd_and_group() {
        // 그룹은 권위 소스인 state.sync_groups 멤버십에서 해석한다(P2).
        let state = AppState::new();
        {
            let mut terminals = state.terminals.lock().unwrap();
            let mut session = TerminalSession::new("t1".into(), TerminalConfig::default());
            session.cwd = Some("/home/user/project".into());
            terminals.insert("t1".into(), session);
        }
        {
            let mut groups = state.sync_groups.lock().unwrap();
            let mut group = crate::terminal::SyncGroup::new("ws-1".into());
            group.add_terminal("t1".into());
            groups.insert("ws-1".into(), group);
        }
        assert_eq!(
            resolve_propagate_source(&state, "t1").unwrap(),
            Some(("/home/user/project".into(), "ws-1".into()))
        );
    }

    #[test]
    fn resolve_propagate_source_empty_group_when_not_in_any_group() {
        // 어떤 그룹에도 속하지 않은 터미널 → 그룹은 빈 문자열(do_sync_cwd no-op 대상).
        let state = AppState::new();
        {
            let mut terminals = state.terminals.lock().unwrap();
            let mut session = TerminalSession::new("t1".into(), TerminalConfig::default());
            session.cwd = Some("/home/user/project".into());
            terminals.insert("t1".into(), session);
        }
        assert_eq!(
            resolve_propagate_source(&state, "t1").unwrap(),
            Some(("/home/user/project".into(), String::new()))
        );
    }

    #[test]
    fn resolve_propagate_source_uses_current_group_after_change() {
        let state = AppState::new();
        let mut session = TerminalSession::new("t1".into(), TerminalConfig::default());
        session.cwd = Some("/home/user/project".into());
        state.terminals.lock().unwrap().insert("t1".into(), session);
        set_terminal_sync_group(&state, "t1", "old-group").unwrap();
        set_terminal_sync_group(&state, "t1", "new-group").unwrap();
        let terminals = state.terminals.lock().unwrap();
        assert_eq!(terminals["t1"].config.sync_group, "new-group");
        drop(terminals);
        let groups = state.sync_groups.lock().unwrap();
        assert!(!groups.contains_key("old-group"));
        assert_eq!(groups["new-group"].terminal_ids, ["t1"]);
        drop(groups);
        assert_eq!(
            resolve_propagate_source(&state, "t1").unwrap(),
            Some(("/home/user/project".into(), "new-group".into()))
        );
    }

    #[test]
    fn move_before_pty_install_uses_latest_group_even_when_ungrouped() {
        for destination in ["new-group", ""] {
            let state = AppState::new();
            set_terminal_sync_group(&state, "t1", "old-group").unwrap();
            set_terminal_sync_group(&state, "t1", destination).unwrap();
            assert!(state.sync_groups.lock().unwrap().is_empty());
            let mut session = TerminalSession::new(
                "t1".into(),
                TerminalConfig {
                    sync_group: "old-group".into(),
                    ..Default::default()
                },
            );
            let pending = state.pending_terminal_groups.lock().unwrap().remove("t1");
            install_terminal_sync_group(
                &mut state.sync_groups.lock().unwrap(),
                &mut session,
                pending,
            );
            assert_eq!(session.config.sync_group, destination);
            let groups = state.sync_groups.lock().unwrap();
            assert!(!groups.contains_key("old-group"));
            assert_eq!(groups.contains_key(destination), !destination.is_empty());
        }
    }

    // ── resolve_claude_detected ──

    #[test]
    fn resolve_returns_true_when_atomic_set() {
        let atomic = AtomicBool::new(true);
        let known = Mutex::new(HashSet::new());
        assert!(resolve_claude_detected(&atomic, &known, "t1"));
    }

    #[test]
    fn resolve_falls_back_to_known_set_and_syncs_atomic() {
        // Command-detection path: atomic was never set because
        // `mark_claude_terminal` only touches `known_claude_terminals`.
        // The resolver must still report detected=true and lift the
        // atomic so subsequent title changes skip the locked lookup.
        let atomic = AtomicBool::new(false);
        let mut set = HashSet::new();
        set.insert("t1".to_string());
        let known = Mutex::new(set);

        assert!(resolve_claude_detected(&atomic, &known, "t1"));
        assert!(
            atomic.load(Ordering::Relaxed),
            "atomic must be synced so the next call takes the fast path"
        );
    }

    #[test]
    fn resolve_returns_false_when_neither_source_has_id() {
        let atomic = AtomicBool::new(false);
        let known = Mutex::new(HashSet::new());
        assert!(!resolve_claude_detected(&atomic, &known, "t1"));
        assert!(
            !atomic.load(Ordering::Relaxed),
            "a non-Claude terminal must not be promoted to detected"
        );
    }

    #[test]
    fn resolve_ignores_other_ids_in_known_set() {
        let atomic = AtomicBool::new(false);
        let mut set = HashSet::new();
        set.insert("someone-else".to_string());
        let known = Mutex::new(set);
        assert!(!resolve_claude_detected(&atomic, &known, "t1"));
        assert!(!atomic.load(Ordering::Relaxed));
    }

    #[test]
    fn mark_codex_terminal_seeds_backend_detection_for_resume_command() {
        let state = AppState::new();
        let tid = "t-codex-resume";

        state
            .known_claude_terminals
            .lock()
            .unwrap()
            .insert(tid.to_string());

        assert!(
            mark_codex_terminal_inner(&state, tid).unwrap(),
            "first Codex mark should report a new insert"
        );
        assert!(
            state.known_codex_terminals.lock().unwrap().contains(tid),
            "command-detected Codex must seed the persistent Codex tracker"
        );
        assert!(
            !state.known_claude_terminals.lock().unwrap().contains(tid),
            "Codex mark must clear stale Claude membership for the same pane"
        );
        assert_eq!(
            activity::detect_interactive_app_from_live_title(&state, tid, "", None),
            Some("Codex".to_string()),
            "grace window must classify Codex before a title/banner arrives"
        );
    }

    #[test]
    fn mark_codex_terminal_returns_false_on_duplicate_mark() {
        let state = AppState::new();
        let tid = "t-codex-duplicate";

        assert!(mark_codex_terminal_inner(&state, tid).unwrap());
        assert!(
            !mark_codex_terminal_inner(&state, tid).unwrap(),
            "second Codex mark should not report a new insert"
        );
    }

    // ── apply_claude_title_state ──

    #[test]
    fn apply_exit_clears_all_claude_state_and_reports_message_change() {
        let mut session = test_session();
        session.claude_was_working = true;
        session.claude_last_working_title = Some("\u{2736} Task".into());
        session.claude_message = Some("Task".into());

        let cr = ClaudeTitleResult {
            exited: true,
            ..Default::default()
        };
        let changed = apply_claude_title_state(&mut session, &cr, "bash", None);

        assert!(!session.claude_was_working);
        assert!(session.claude_last_working_title.is_none());
        assert!(session.claude_message.is_none());
        assert!(changed, "message was Some → caller must emit change event");
    }

    #[test]
    fn apply_exit_with_no_prior_message_returns_false() {
        let mut session = test_session();
        session.claude_was_working = true;
        session.claude_last_working_title = Some("\u{2736} Task".into());
        // claude_message already None

        let cr = ClaudeTitleResult {
            exited: true,
            ..Default::default()
        };
        let changed = apply_claude_title_state(&mut session, &cr, "bash", None);

        assert!(!session.claude_was_working);
        assert!(session.claude_last_working_title.is_none());
        assert!(
            !changed,
            "no prior message → no EVENT_CLAUDE_MESSAGE_CHANGED needed"
        );
    }

    #[test]
    fn apply_working_sets_state_and_remembers_full_title() {
        let mut session = test_session();
        let cr = ClaudeTitleResult {
            in_claude_session: true,
            now_working: true,
            ..Default::default()
        };
        let changed =
            apply_claude_title_state(&mut session, &cr, "\u{2736} Fix bug", Some("Fix bug"));

        assert!(session.claude_was_working);
        assert_eq!(
            session.claude_last_working_title.as_deref(),
            Some("\u{2736} Fix bug"),
            "full title (spinner prefix included) is stored so a later idle \
             transition can strip the prefix for the completion notification"
        );
        assert_eq!(session.claude_message.as_deref(), Some("Fix bug"));
        assert!(changed);
    }

    #[test]
    fn apply_idle_resets_working_and_clears_remembered_title() {
        let mut session = test_session();
        session.claude_was_working = true;
        session.claude_last_working_title = Some("\u{2736} Old".into());

        let cr = ClaudeTitleResult {
            in_claude_session: true,
            now_idle: true,
            ..Default::default()
        };
        apply_claude_title_state(&mut session, &cr, "\u{2733} Claude Code", None);

        assert!(!session.claude_was_working);
        assert!(session.claude_last_working_title.is_none());
    }

    #[test]
    fn apply_plain_title_resets_working_bug1_regression_guard() {
        // Bug #1 regression guard at the session-mutation layer: a plain
        // "Claude Code" title (no spinner, no ✳) between spinner and idle
        // MUST reset was_working=false and clear the remembered title. If
        // this regresses, the next ✳ idle will fire a spurious
        // "task completed" notification based on stale state.
        let mut session = test_session();
        session.claude_was_working = true;
        session.claude_last_working_title = Some("\u{2736} Working on task".into());

        let cr = ClaudeTitleResult {
            in_claude_session: true,
            now_working: false,
            now_idle: false,
            ..Default::default()
        };
        apply_claude_title_state(&mut session, &cr, "Claude Code", None);

        assert!(
            !session.claude_was_working,
            "plain title must reset was_working"
        );
        assert!(
            session.claude_last_working_title.is_none(),
            "plain title must invalidate the remembered working title"
        );
    }

    #[test]
    fn apply_message_update_only_when_different() {
        let mut session = test_session();
        session.claude_message = Some("Task".into());

        let cr = ClaudeTitleResult {
            in_claude_session: true,
            now_working: true,
            ..Default::default()
        };
        let changed = apply_claude_title_state(&mut session, &cr, "\u{2736} Task", Some("Task"));

        assert_eq!(session.claude_message.as_deref(), Some("Task"));
        assert!(
            !changed,
            "identical message must not emit spurious change event"
        );
    }

    #[test]
    fn apply_no_op_when_not_in_session_and_not_exited() {
        // Defense in depth: a result with both `exited=false` and
        // `in_claude_session=false` must not mutate session state even if
        // a future caller forgets the outer `cr.exited || cr.in_claude_session`
        // guard.
        let mut session = test_session();
        session.claude_was_working = true;
        session.claude_last_working_title = Some("\u{2736} Keep me".into());
        session.claude_message = Some("Keep me".into());

        let cr = ClaudeTitleResult::default(); // all flags false
        let changed = apply_claude_title_state(&mut session, &cr, "bash", None);

        assert!(session.claude_was_working, "state must be preserved");
        assert_eq!(
            session.claude_last_working_title.as_deref(),
            Some("\u{2736} Keep me")
        );
        assert_eq!(session.claude_message.as_deref(), Some("Keep me"));
        assert!(!changed);
    }

    #[test]
    fn apply_working_plain_idle_chain_session_end_state_is_clean() {
        // Chain the three session mutations in order (mirrors the PTY
        // callback's per-title loop). After step 2 (plain title), session
        // state must be clean so step 3 (idle) cannot consume a stale
        // working title.
        let mut session = test_session();

        // Step 1: working
        apply_claude_title_state(
            &mut session,
            &ClaudeTitleResult {
                in_claude_session: true,
                now_working: true,
                ..Default::default()
            },
            "\u{2736} Fix bug",
            Some("Fix bug"),
        );
        assert!(session.claude_was_working);
        assert_eq!(
            session.claude_last_working_title.as_deref(),
            Some("\u{2736} Fix bug")
        );

        // Step 2: plain "Claude Code"
        apply_claude_title_state(
            &mut session,
            &ClaudeTitleResult {
                in_claude_session: true,
                ..Default::default()
            },
            "Claude Code",
            None,
        );
        assert!(!session.claude_was_working);
        assert!(session.claude_last_working_title.is_none());

        // Step 3: idle ✳. new_message=None because process_claude_title
        // would see was_working=false from step 2 and not emit
        // task_completed.
        apply_claude_title_state(
            &mut session,
            &ClaudeTitleResult {
                in_claude_session: true,
                now_idle: true,
                ..Default::default()
            },
            "\u{2733} Claude Code",
            None,
        );
        assert!(!session.claude_was_working);
        assert!(session.claude_last_working_title.is_none());
    }

    #[test]
    fn apply_overwrites_remembered_title_on_each_working_event() {
        // Two successive working titles: the second must overwrite, not
        // append. Guards against accidental accumulation if the
        // `Some(...)` branch is ever restructured.
        let mut session = test_session();

        apply_claude_title_state(
            &mut session,
            &ClaudeTitleResult {
                in_claude_session: true,
                now_working: true,
                ..Default::default()
            },
            "\u{2736} First",
            None,
        );
        apply_claude_title_state(
            &mut session,
            &ClaudeTitleResult {
                in_claude_session: true,
                now_working: true,
                ..Default::default()
            },
            "\u{2736} Second",
            None,
        );

        assert_eq!(
            session.claude_last_working_title.as_deref(),
            Some("\u{2736} Second")
        );
    }
}
