mod agent_clear;
mod agent_hooks;
mod agent_session_state;
mod agent_submitted_input;
mod android_pairing;
mod app_update;
mod archive_listing;
mod automation_server;
mod claude_session;
mod claude_turn_result;
mod close_checkpoint;
mod close_diagnostic;
mod codex_session;
mod codex_usage;
mod diagnostics;
mod file_ops;
mod file_viewer;
mod github_repo;
mod grok_session;
mod grok_usage;
mod ipc_dispatch;
mod local_state;
mod misc;
mod os_open;
mod power;
mod pty_sessions;
mod remote_hosts;
mod session_attribution;
mod spreadsheet_stream;
mod spreadsheet_viewer;
mod terminal;
mod terminal_display_context;
mod terminal_home;
mod terminal_inherited_cwd;
mod terminal_output_delivery;
mod terminal_output_surface;
mod terminal_reconnect;
mod terminal_reconnect_claim;
mod terminal_teardown;
mod usage;
mod viewer_startup;
mod worktrees;
mod wsl_agent_session;
mod wsl_client;

pub use crate::cloud::commands::*;
pub use agent_clear::*;
pub use agent_hooks::*;
pub use agent_session_state::*;
pub use android_pairing::*;
pub use app_update::*;
pub use archive_listing::*;
pub use automation_server::*;
pub use claude_session::*;
pub use claude_turn_result::*;
pub use close_checkpoint::*;
pub use close_diagnostic::*;
pub use codex_session::turns::*;
pub use codex_session::*;
pub use codex_usage::*;
pub use diagnostics::*;
pub use file_ops::*;
pub use file_viewer::*;
pub use github_repo::*;
pub use grok_session::*;
pub use grok_usage::*;
pub use ipc_dispatch::*;
pub use local_state::*;
pub use misc::*;
pub use os_open::*;
pub use power::*;
pub use pty_sessions::*;
pub use remote_hosts::*;
pub use session_attribution::*;
pub use spreadsheet_stream::*;
pub use spreadsheet_viewer::*;
pub use terminal::*;
pub use terminal_display_context::*;
pub use terminal_home::*;
pub use terminal_output_surface::*;
pub use terminal_reconnect::*;
pub(crate) use terminal_reconnect_claim::TerminalOutputReconnectClaims;
pub use usage::*;
pub use viewer_startup::*;
pub use worktrees::*;
pub use wsl_client::*;

/// Commands whose body reaches the filesystem, spawns a process or enumerates
/// a system resource must not run on the main thread (ADR-0202).
///
/// The choice is invisible at runtime — a main-thread stall looks like a laggy
/// window, not a failing test — so the attribute itself is the contract, and
/// this table is what keeps a later edit from silently dropping one back onto
/// the event loop.
#[cfg(test)]
mod main_thread_io {
    /// Commands that must use the async runtime or the sync threadpool.
    const OFF_MAIN_THREAD: &[(&str, &[&str])] = &[
        (
            include_str!("close_checkpoint.rs"),
            &["begin_close_checkpoint"],
        ),
        (
            include_str!("terminal_output_surface.rs"),
            &["repair_terminal_output_envelope"],
        ),
        (
            include_str!("agent_clear.rs"),
            &["begin_agent_clear", "agent_clear_input"],
        ),
        (
            include_str!("worktrees.rs"),
            &[
                "get_worktree_snapshot",
                "inspect_worktree",
                "remove_worktree",
            ],
        ),
        (
            include_str!("terminal_reconnect.rs"),
            &["reconnect_terminal_session"],
        ),
        (
            include_str!("local_state.rs"),
            &[
                "save_session_checkpoint",
                "load_session_checkpoint",
                "export_portable_settings",
            ],
        ),
        (
            include_str!("agent_hooks.rs"),
            &[
                "list_agent_hook_environments",
                "manage_agent_hooks",
                "manage_agent_mcp",
            ],
        ),
        (
            include_str!("agent_hooks/states.rs"),
            &["get_agent_hook_states"],
        ),
        (
            include_str!("spreadsheet_stream.rs"),
            &[
                "open_spreadsheet_for_viewer",
                "next_spreadsheet_for_viewer",
                "close_spreadsheet_for_viewer",
            ],
        ),
        (
            include_str!("spreadsheet_viewer.rs"),
            &["read_spreadsheet_for_viewer"],
        ),
        (
            include_str!("file_ops.rs"),
            &[
                "stat_path",
                "stat_paths",
                "get_home_directory",
                "list_directory",
                "open_settings_file",
            ],
        ),
        (
            include_str!("file_viewer.rs"),
            &["read_file_for_viewer", "read_file_for_download"],
        ),
        (
            include_str!("misc.rs"),
            &[
                "list_system_monospace_fonts",
                "load_settings",
                "load_settings_validated",
                "acknowledge_settings_recovery",
                "reset_settings",
                "save_settings",
                "set_composer_starred_entry",
                "load_memo",
                "save_memo",
                "get_listening_ports",
                "get_git_branch",
                "resolve_git_remote",
                "send_os_notification",
                "save_terminal_output_cache",
                "load_terminal_output_cache",
                "clean_terminal_output_cache",
                "save_window_geometry",
                "load_window_geometry",
                "get_terminal_cwds",
            ],
        ),
        (
            include_str!("claude_session.rs"),
            &["get_claude_session_ids"],
        ),
        (include_str!("codex_session.rs"), &["get_codex_session_ids"]),
        (
            include_str!("codex_session/turns.rs"),
            &["get_codex_turn_states"],
        ),
        (include_str!("grok_session.rs"), &["get_grok_session_ids"]),
        (
            include_str!("agent_session_state.rs"),
            &["get_agent_session_states"],
        ),
        (
            include_str!("claude_turn_result.rs"),
            &["begin_claude_turns", "get_claude_turn_results"],
        ),
        (
            include_str!("codex_usage.rs"),
            &["get_codex_usage_snapshot"],
        ),
        (
            include_str!("grok_usage.rs"),
            &["subscribe_grok_usage_probe", "refresh_grok_usage_probe"],
        ),
        (include_str!("usage.rs"), &["subscribe_usage_probe"]),
        (include_str!("os_open.rs"), &["open_in_os"]),
        (
            include_str!("terminal_home.rs"),
            &["get_terminal_home_directory"],
        ),
        (
            include_str!("close_diagnostic.rs"),
            &["record_close_diagnostic"],
        ),
        (
            include_str!("diagnostics.rs"),
            &[
                "record_frontend_log",
                "record_terminal_input_echo",
                "export_diagnostics",
            ],
        ),
        (include_str!("wsl_client.rs"), &["get_legacy_wsl_notice"]),
        (
            include_str!("../session_checkpoint/diagnostic.rs"),
            &["record_checkpoint_stage"],
        ),
    ];

    #[test]
    fn io_commands_stay_off_the_main_thread() {
        for (source, commands) in OFF_MAIN_THREAD {
            for command in *commands {
                let blocking = format!("#[tauri::command]\npub fn {command}(");
                let threadpool = format!("#[tauri::command(async)]\npub fn {command}(");
                let asynchronous = format!("#[tauri::command]\npub async fn {command}(");
                assert!(
                    !source.contains(&blocking),
                    "`{command}` must stay `#[tauri::command(async)]`: a plain command runs its \
                     filesystem/process work inline on the app's main thread and stalls the window"
                );
                assert!(
                    source.contains(&threadpool) || source.contains(&asynchronous),
                    "`{command}` no longer matches the `#[tauri::command(async)]\npub fn` shape \
                     this contract is checked against — update the table with it"
                );
            }
        }
    }
}
