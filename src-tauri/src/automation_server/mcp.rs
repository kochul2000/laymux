//! Embedded MCP (Model Context Protocol) server using the official `rmcp` SDK.
//!
//! Uses `#[tool]` derive macros for automatic tool definition and JSON-RPC 2.0
//! handling. Mounted via `nest_service("/mcp", ...)` in the existing axum router.

use axum::Json;
use rmcp::handler::server::{router::tool::ToolRouter, tool::ToolCallContext, wrapper::Parameters};
use rmcp::model::{
    CallToolRequestParams, CallToolResult, Content, ListResourceTemplatesResult,
    ListResourcesResult, ListToolsResult, PaginatedRequestParams, ReadResourceRequestParams,
    ReadResourceResult, ServerCapabilities, ServerInfo, SubscribeRequestParams, Tool,
    UnsubscribeRequestParams,
};
use rmcp::service::{NotificationContext, RequestContext, RoleServer};
use rmcp::transport::streamable_http_server::session::local::LocalSessionManager;
use rmcp::transport::streamable_http_server::{StreamableHttpServerConfig, StreamableHttpService};
use rmcp::{schemars, tool, tool_handler, tool_router, ErrorData, ServerHandler};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::Mutex as TokioMutex;

use crate::constants::MCP_SERVER_NAME;
use crate::error::AppError;
use crate::lock_ext::MutexExt;
use crate::settings::contract::{
    describe_settings as describe_settings_contract, redact_settings, select_settings_paths,
    settings_revision,
};

use super::helpers::{
    bridge_request, bridge_request_from, bridge_request_with_cancel, BridgeOrigin,
};
use super::mcp_resources::{
    self, bridge_read_failed, new_peer_id, read_result_json, read_result_text, resource_not_found,
    resource_templates, static_resources, PeerId, ResourceUri, SharedSubscriptionRegistry,
};
use super::settings_bridge::{
    apply_profile_patch, apply_settings_patch, get_settings_snapshot, validate_settings_patch,
    SettingsBridgeError,
};
use super::worktree_usage::WorktreeUsageParam;
use super::ServerState;

mod pane_params;
use pane_params::*;

/// Exactly one of layer_id / terminal_id, as the bridge's layer params.
fn layer_target_json(
    layer_id: Option<String>,
    terminal_id: Option<String>,
) -> Result<serde_json::Value, CallToolResult> {
    match (layer_id, terminal_id) {
        (Some(layer_id), None) => Ok(json!({ "layerId": layer_id })),
        (None, Some(terminal_id)) => Ok(json!({ "terminalId": terminal_id })),
        _ => Err(CallToolResult::error(vec![Content::text(
            "Provide exactly one of layer_id or terminal_id",
        )])),
    }
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "lowercase")]
enum NotificationLevel {
    Info,
    Error,
    Warning,
    Success,
}

impl std::fmt::Display for NotificationLevel {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            NotificationLevel::Info => write!(f, "info"),
            NotificationLevel::Error => write!(f, "error"),
            NotificationLevel::Warning => write!(f, "warning"),
            NotificationLevel::Success => write!(f, "success"),
        }
    }
}

// ── Parameter types ───────────────────────────────────────────────

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct ListTerminalsParam {
    /// Filter by workspace ID (optional — omit to list all terminals)
    workspace_id: Option<String>,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct TerminalIdParam {
    /// Terminal ID (e.g. "terminal-pane-abc12345")
    terminal_id: String,
}

/// Target a terminal by stable ID or by spatial pane number (issue #256).
#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct TerminalTargetParam {
    /// Stable terminal ID. Provide this, `pane_ref`, or `pane_number` (terminal_id wins).
    terminal_id: Option<String>,
    /// Pane locator copied from a pane badge, e.g. `lx:pane:Default:1`.
    pane_ref: Option<String>,
    /// Spatial pane number (1-based reading order, same as the control bar badge).
    /// Resolved within `workspace_id` at call time. Prefer `terminal_id` for durable refs.
    pane_number: Option<u64>,
    /// Workspace to resolve `pane_number` in. Defaults to the active workspace.
    workspace_id: Option<String>,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct ScrollTerminalParam {
    /// Stable terminal ID whose live xterm viewport should move.
    terminal_id: String,
    /// Relative row count. Negative scrolls up; positive scrolls down.
    lines: i32,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct DumpTerminalBufferParam {
    /// Stable terminal ID whose live xterm buffer should be inspected.
    terminal_id: String,
    /// Max trailing rows to return. Zero returns the whole buffer; omitted defaults to 300.
    limit: Option<usize>,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct WriteTerminalParam {
    /// Stable terminal ID (e.g. "terminal-pane-abc12345"). Preferred — survives
    /// layout changes. Provide this, `pane_ref`, or `pane_number`; `terminal_id` wins
    /// if multiple selectors are given.
    terminal_id: Option<String>,
    /// Pane locator copied from a pane badge, e.g. `lx:pane:Default:1`.
    pane_ref: Option<String>,
    /// Spatial pane number (1-based, screen reading order — same as the control
    /// bar badge). Convenient for "write to pane 3", but the number changes when
    /// the layout changes, so it is resolved at call time. Use `terminal_id` for
    /// durable references. Resolved within `workspace_id` (default: active workspace).
    pane_number: Option<u64>,
    /// Workspace to resolve `pane_number` in. Defaults to the active workspace.
    workspace_id: Option<String>,
    /// Text to send.
    data: String,
    /// When true, C-style escape sequences in `data` are converted to real
    /// control characters before writing (e.g. `\r\n` → CR+LF, `\u0003` → Ctrl+C).
    /// Default is false — data is sent as-is, preserving literal backslashes
    /// (important for Windows paths like `C:\new\tmp`).
    #[serde(default)]
    escape: bool,
    /// When true (default), append CR (\\r) after data to simulate pressing
    /// Enter — reliably submits in PowerShell, bash, Claude Code, Codex, etc.
    /// Set to `false` to type without submitting (e.g. inserting text mid-line
    /// in vim, composing a multi-line prompt). Works regardless of `escape`.
    #[serde(default = "default_true")]
    enter: bool,
    /// Reply address for agent-to-agent messaging. Pass your own terminal ID
    /// (from $LX_TERMINAL_ID) and a standardized reply-to footer is appended
    /// to `data`, instructing the receiving LLM agent to send its result back
    /// to you via `write_to_terminal`. Only use when the target pane runs an
    /// LLM agent — the footer would garble input to shells or editors.
    reply_to: Option<String>,
    /// When set, wait this many milliseconds after writing, then include the
    /// target's new output (produced since the write) as `response` in the
    /// return — ANSI-stripped and tail-truncated. Useful to immediately catch a
    /// pane you assumed was an agent but was a bare shell: the shell echoes your
    /// text and errors (e.g. `command not found`), and that shows up in
    /// `response`. Clamped to 10000ms. Omit (default) for a non-blocking write.
    capture_ms: Option<u64>,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct WriteToNeighborParam {
    /// Your terminal ID (the caller). Use $LX_TERMINAL_ID.
    terminal_id: String,
    /// Direction of the neighbor to write to.
    direction: NeighborDirection,
    /// Text to send.
    data: String,
    /// When true, C-style escape sequences are converted (same as write_to_terminal).
    #[serde(default)]
    escape: bool,
    /// When true (default), append CR after data to simulate Enter. Set to
    /// `false` to type without submitting. See `write_to_terminal` for details.
    #[serde(default = "default_true")]
    enter: bool,
    /// Reply address for agent-to-agent messaging — typically your own
    /// `terminal_id`. When set, a standardized reply-to footer is appended to
    /// `data` so the receiving LLM agent knows where to send its result.
    /// See `write_to_terminal` for details.
    reply_to: Option<String>,
    /// Wait this many ms after writing, then include the neighbor's new output
    /// as `response` (ANSI-stripped, tail-truncated). See `write_to_terminal`.
    /// Clamped to 10000ms. Omit for a non-blocking write.
    capture_ms: Option<u64>,
}

fn default_true() -> bool {
    true
}

/// Result of [`McpHandler::write_input`]: bytes sent plus the pre-write state
/// sampled atomically under the per-terminal exec lock (`activity` always;
/// `before_seq` only when capture was requested).
#[derive(Debug)]
struct WriteOutcome {
    bytes: usize,
    activity: serde_json::Value,
    before_seq: Option<u64>,
}

/// Generation identity captured before acquiring the async per-terminal lock.
/// The identity must be revalidated at physical-write admission because the
/// terminal can close and reuse the same id while this caller awaits the lock.
struct TerminalExecTicket {
    generation: u64,
    lock: Arc<TokioMutex<()>>,
}

/// Get or create the per-terminal serialization lock from a shared table.
/// Same `(terminal_id, generation)` → the same `Arc` (so all callers
/// serialize); a reused id with a new generation replaces the old entry even
/// if stale holders still own its Arc. The outer table mutex is `std` and held
/// only for this get/insert (never across `.await`).
fn get_or_create_terminal_lock(
    locks: &crate::state::SharedExecLocks,
    terminal_id: &str,
    generation: u64,
) -> Result<Arc<TokioMutex<()>>, crate::error::AppError> {
    let mut map = locks.lock_or_err()?;
    let entry =
        map.entry(terminal_id.to_string())
            .or_insert_with(|| crate::state::TerminalExecLockEntry {
                generation,
                lock: Arc::new(TokioMutex::new(())),
            });
    if entry.generation > generation {
        return Err(crate::error::AppError::Other(format!(
            "Terminal '{terminal_id}' generation changed before exec lock acquisition"
        )));
    }
    if entry.generation < generation {
        *entry = crate::state::TerminalExecLockEntry {
            generation,
            lock: Arc::new(TokioMutex::new(())),
        };
    }
    Ok(Arc::clone(&entry.lock))
}

fn terminal_exec_ticket_in_with_hook(
    app_state: &crate::state::AppState,
    terminal_id: &str,
    after_generation_read: impl FnOnce(u64),
) -> Result<TerminalExecTicket, CallToolResult> {
    let output_session = crate::terminal_output::terminal_output_session_for(
        &app_state.terminal_protocol_states,
        terminal_id,
    )
    .map_err(|error| CallToolResult::error(vec![Content::text(error)]))?
    .ok_or_else(|| {
        CallToolResult::error(vec![Content::text(format!(
            "Terminal '{terminal_id}' not found"
        ))])
    })?;
    let generation = output_session.generation();
    after_generation_read(generation);
    let lock = get_or_create_terminal_lock(&app_state.exec_locks, terminal_id, generation)
        .map_err(|error| CallToolResult::error(vec![Content::text(error.to_string())]))?;
    Ok(TerminalExecTicket { generation, lock })
}

/// Remove `terminal_id`'s entry, but only if it is still the exact `expected`
/// lock. A stale write that saw the terminal vanish must not delete a *different*
/// lock that a same-id terminal recreated in the meantime (id reuse + close
/// race), which would split serialization for the new terminal (#427).
fn remove_terminal_lock_if(
    locks: &crate::state::SharedExecLocks,
    terminal_id: &str,
    expected: &Arc<TokioMutex<()>>,
) -> Result<(), crate::error::AppError> {
    let mut map = locks.lock_or_err()?;
    let is_ours = map
        .get(terminal_id)
        .map(|current| Arc::ptr_eq(&current.lock, expected))
        .unwrap_or(false);
    if is_ours {
        map.remove(terminal_id);
    }
    Ok(())
}

#[derive(Debug, PartialEq, Eq)]
struct PaneLocator {
    workspace_name: String,
    pane_number: u64,
}

fn parse_pane_locator(value: &str) -> Result<Option<PaneLocator>, String> {
    let Some(rest) = value.strip_prefix("lx:pane:") else {
        return Ok(None);
    };
    // The pane number is the final `:`-delimited segment, so split from the right.
    // Workspace names only have whitespace normalized out (not colons), so a name like
    // `API:v2` is valid storage; splitting on the last `:` keeps such names round-trippable.
    let Some((workspace_name, pane_number)) = rest.rsplit_once(':') else {
        return Err("Pane locator format is lx:pane:<workspaceName>:<paneNumber>".to_string());
    };
    if workspace_name.is_empty() {
        return Err("Pane locator must include a workspace name".to_string());
    }
    if pane_number.is_empty() {
        return Err("Pane locator must include a pane number".to_string());
    }
    if workspace_name.chars().any(char::is_whitespace) {
        return Err("Pane locator workspace name must not contain whitespace".to_string());
    }
    let pane_number = pane_number
        .parse::<u64>()
        .map_err(|_| "Pane locator pane number must be an integer".to_string())?;
    if pane_number == 0 {
        return Err("Pane locator pane number must be greater than 0".to_string());
    }
    Ok(Some(PaneLocator {
        workspace_name: workspace_name.to_string(),
        pane_number,
    }))
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "lowercase")]
enum NeighborDirection {
    Left,
    Right,
    Above,
    Below,
}

impl std::fmt::Display for NeighborDirection {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            NeighborDirection::Left => write!(f, "left"),
            NeighborDirection::Right => write!(f, "right"),
            NeighborDirection::Above => write!(f, "above"),
            NeighborDirection::Below => write!(f, "below"),
        }
    }
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct ReadOutputParam {
    /// Stable terminal ID. Provide this, `pane_ref`, or `pane_number` (terminal_id wins).
    terminal_id: Option<String>,
    /// Pane locator copied from a pane badge, e.g. `lx:pane:Default:1`.
    pane_ref: Option<String>,
    /// Spatial pane number (1-based reading order, same as the control bar badge).
    /// Resolved within `workspace_id` at call time. Prefer `terminal_id` for durable refs.
    pane_number: Option<u64>,
    /// Workspace to resolve `pane_number` in. Defaults to the active workspace.
    workspace_id: Option<String>,
    /// Number of lines to read (default: 100)
    lines: Option<u64>,
    /// Output format: "raw" (default, with ANSI escapes) or "text" (plain text, ANSI stripped).
    format: Option<String>,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct WorkspaceIdParam {
    /// Workspace ID
    workspace_id: String,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct SwitchWorkspaceParam {
    /// Workspace ID (e.g. "ws-abc12345")
    workspace_id: Option<String>,
    /// Workspace name (alternative to workspace_id)
    name: Option<String>,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct ListWorkspacesParam {
    /// When true, returns id, name, paneCount (stacked layers), and isActive per workspace.
    #[serde(default)]
    summary: Option<bool>,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct RenameWorkspaceParam {
    /// Workspace ID
    workspace_id: String,
    /// New name for the workspace
    name: String,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct ListNotificationsParam {
    /// Filter by workspace ID (optional)
    workspace_id: Option<String>,
    /// Filter by terminal ID (optional)
    terminal_id: Option<String>,
    /// Only return unread notifications
    #[serde(default)]
    unread_only: Option<bool>,
    /// Maximum number of notifications to return
    limit: Option<u64>,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct ClearNotificationsParam {
    /// Specific notification IDs to clear. Mutually exclusive with `before`.
    #[serde(default)]
    ids: Option<Vec<String>>,
    /// Clear notifications created strictly before this epoch ms.
    /// Mutually exclusive with `ids`.
    #[serde(default)]
    before: Option<u64>,
    /// Combined with `before`: when true, only already-read notifications
    /// (readAt != null) older than the timestamp are cleared. Unread older
    /// notifications are preserved. Ignored when `ids` is used. Default false.
    #[serde(default)]
    read_only: Option<bool>,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct SearchOutputParam {
    /// Terminal ID
    terminal_id: String,
    /// Search pattern (plain text substring match)
    pattern: String,
    /// Number of context lines before and after each match (default: 2)
    context_lines: Option<usize>,
    /// Maximum number of matches to return (default: 10)
    max_results: Option<usize>,
    /// Maximum number of recent lines to search (default: 1000)
    max_lines: Option<usize>,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct BroadcastWriteParam {
    /// Terminal IDs to send to
    terminal_ids: Vec<String>,
    /// Text to send
    data: String,
    /// When true, process C-style escape sequences
    #[serde(default)]
    escape: bool,
    /// When true (default), append CR after data to submit (simulate Enter) —
    /// same submit semantics as `write_to_terminal`, including the #314
    /// paste-burst-safe delay between body and CR. Set false to type without
    /// submitting.
    #[serde(default = "default_true")]
    enter: bool,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct CreateWorkspaceParam {
    /// Workspace name
    name: String,
    /// Layout ID to use as template (optional)
    layout_id: Option<String>,
    /// Initial working directory for terminals in the new workspace (optional)
    cwd: Option<String>,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct ScreenshotParam {
    /// Capture a pane by its 0-based slot index (optional — omit for the full IDE).
    pane_index: Option<u64>,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct SetEditModeParam {
    /// Enable or disable grid edit mode.
    enabled: bool,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct SimulateHoverParam {
    /// Pane index to mark as hovered. Omit or pass null to clear automation hover.
    pane_index: Option<u64>,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct SendNotificationParam {
    /// Terminal ID (optional — omit for workspace-level notification)
    terminal_id: Option<String>,
    /// Workspace ID (optional — defaults to active workspace)
    workspace_id: Option<String>,
    /// Notification message
    message: String,
    /// Notification level (default: info)
    level: Option<NotificationLevel>,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct OpenFileViewerParam {
    /// Absolute file path accessible to the laymux host, e.g. C:/work/chart.png
    /// or /home/user/chart.png on Linux. On Windows, /mnt/c/... maps to C:/...;
    /// /home/... uses the default WSL distro. Use an explicit WSL UNC path
    /// (\\wsl.localhost\Ubuntu\home\user\chart.png) to select another distro.
    /// Text, images, PDFs, and other supported files are recognized automatically;
    /// configured extension viewers take precedence. A URL is not a file path.
    path: String,
    /// When true, maximize the viewer within the existing laymux window.
    /// When false (default) it opens as a large centered floating overlay.
    #[serde(default)]
    new_window: bool,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct ShowImageParam {
    /// Base64-encoded image bytes. A `data:` URI prefix
    /// (e.g. `data:image/png;base64,...`) is accepted and stripped automatically.
    /// Displays the image to the user in laymux. For an existing host file,
    /// pass its path to open_file_viewer instead of base64-encoding it.
    data: String,
    /// MIME type of the image (e.g. "image/png", "image/jpeg", "image/gif",
    /// "image/webp", "image/bmp", "image/svg+xml"). Optional — defaults to
    /// "image/png". Determines the temp file extension so the viewer renders it.
    /// Ignored when `data` is a `data:` URI carrying its own MIME type.
    #[serde(default)]
    mime_type: Option<String>,
    /// When true, maximize the viewer within the existing laymux window.
    /// When false (default) it opens as a large centered floating overlay.
    #[serde(default)]
    new_window: bool,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct MemoKeyParam {
    /// Exact memo storage key from list_memos (pane memos use "memo-<paneId>").
    /// Use `list_memos` to discover available keys.
    key: String,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct ExecuteCommandParam {
    /// Terminal ID
    terminal_id: String,
    /// Single-line shell command to execute (Enter is appended automatically). CR/LF are rejected.
    command: String,
    /// Timeout in milliseconds (default: 10000, max: 60000)
    timeout_ms: Option<u64>,
    /// Output format: "raw" (default) or "text" (ANSI stripped)
    format: Option<String>,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct GetSettingsParam {
    /// JSON Pointer paths to return. Omit or pass an empty array for the full settings object.
    #[serde(default)]
    paths: Vec<String>,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct DescribeSettingsParam {
    /// JSON Pointer paths such as /terminal or /profileDefaults/font. Omit for a section guide; then request relevant paths for full field details.
    #[serde(default)]
    paths: Vec<String>,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct ValidateSettingsParam {
    /// Partial settings object. Objects are merged recursively and arrays are replaced.
    #[schemars(with = "serde_json::Map<String, Value>")]
    patch: Value,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct UpdateSettingsParam {
    /// Partial settings object. Objects are merged recursively and arrays are replaced.
    #[schemars(with = "serde_json::Map<String, Value>")]
    patch: Value,
    /// Revision returned by get_settings. A mismatch prevents overwriting a newer change.
    #[serde(alias = "expectedRevision")]
    expected_revision: Option<String>,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct UpdateRemoteSettingsParam {
    /// clientId from get_remote_settings. Pins the connected Remote device; never guess.
    #[serde(alias = "clientId")]
    client_id: String,
    /// revision from get_remote_settings. A stale value is rejected by both host and device.
    #[serde(alias = "expectedRevision")]
    expected_revision: String,
    /// Flat device settings patch, e.g. {"terminalFontSize":20,"touchScrollSensitivity":2}. Describe first.
    #[schemars(with = "serde_json::Map<String, Value>")]
    patch: Value,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct SetAppThemeParam {
    /// App theme ID, e.g. "catppuccin-mocha" or "dracula".
    theme_id: String,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct UpdateProfileParam {
    /// Profile index in settings.profiles.
    index: u64,
    /// Partial profile object to merge into the selected profile.
    data: Value,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct SetProfileDefaultsParam {
    /// Partial profileDefaults object to merge into settings.profileDefaults.
    data: Value,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct NavigateSettingsParam {
    /// Settings section key. Defaults to "startup" when omitted.
    section: Option<String>,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct SetHiddenItemsOpenParam {
    /// Whether the WorkspaceSelector hidden-items shelf must be open.
    open: bool,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct ToggleWorkspaceHiddenParam {
    /// Workspace ID to toggle in the selector list.
    workspace_id: String,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
struct TogglePaneHiddenParam {
    /// Pane summary ID to toggle in the selector list.
    pane_id: String,
}

const DEV_ONLY_TOOLS: &[&str] = &[
    "create_android_pairing_payload",
    "set_app_theme",
    "update_profile",
    "set_profile_defaults",
    "open_settings",
    "close_settings",
    "toggle_settings",
    "navigate_settings",
    "toggle_remote_access",
    "open_remote_access",
    "close_remote_access",
    "toggle_notification_panel",
    "set_hidden_items_open",
    "toggle_pane_hidden",
    "toggle_workspace_hidden",
    "simulate_hover",
    "set_edit_mode",
    "set_pane_view",
    "scroll_terminal",
    "dump_terminal_buffer",
];

// ── MCP Handler ───────────────────────────────────────────────────

/// MCP server handler embedded in the Automation API.
///
/// Each tool method delegates to either:
/// - `bridge_request()` for frontend state (workspaces, grid, notifications)
/// - `AppState` direct access for backend state (PTY write, output buffer, activity)
#[derive(Clone)]
pub struct McpHandler {
    state: ServerState,
    #[allow(dead_code)]
    tool_router: ToolRouter<Self>,
    is_dev: bool,
    /// Shared subscription registry: tracks `resources/subscribe` requests so
    /// the Tauri→MCP event bridge can push `notifications/resources/updated`
    /// to the correct peers.
    subscriptions: SharedSubscriptionRegistry,
    /// Process-unique id of the MCP peer this handler instance serves. Used
    /// as the key inside [`subscriptions`].
    peer_id: PeerId,
}

impl McpHandler {
    fn settings_bridge_error((_status, Json(body)): SettingsBridgeError) -> CallToolResult {
        CallToolResult::error(vec![Content::text(
            serde_json::to_string_pretty(&body).unwrap_or_else(|_| body.to_string()),
        )])
    }

    pub fn new(
        state: ServerState,
        subscriptions: SharedSubscriptionRegistry,
        is_dev: bool,
    ) -> Self {
        Self {
            state,
            tool_router: Self::tool_router(),
            is_dev,
            subscriptions,
            peer_id: new_peer_id(),
        }
    }

    /// Get or create a per-terminal lock serializing execute_command and
    /// write_input (so a split body+CR sequence is not interleaved by another
    /// concurrent write/exec to the same terminal — #314). The table lives on
    /// the shared `Arc<AppState>` (see [`crate::state::SharedExecLocks`]) so this
    /// holds across MCP sessions, not just within one handler (#427).
    async fn terminal_exec_lock(
        &self,
        terminal_id: &str,
    ) -> Result<TerminalExecTicket, CallToolResult> {
        terminal_exec_ticket_in_with_hook(&self.state.app_state, terminal_id, |_| {})
    }

    /// 제출(`enter=true`) 시 텍스트와 종료 CR 사이의 지연(ms).
    ///
    /// Issue #314: Codex TUI는 paste-burst 감지를 한다 — 짧은 시간 창 안에 여러
    /// 바이트(텍스트+CR)가 한꺼번에 도착하면 붙여넣기로 간주해 CR을 컴포저 내
    /// 줄바꿈으로 처리하고 제출하지 않는다. CR을 그 시간 창보다 큰 간격을 두고
    /// 별도 write로 보내면 독립된 Enter 키 입력으로 인식된다.
    ///
    /// 검증(실측): WSL PTY는 ~40ms 분리로도 제출됐으나, Windows ConPTY는 입력
    /// 전달을 더 크게 묶어 ~200ms 미만에서는 두 write가 codex의 burst 창 안에
    /// 합쳐졌다(제출 실패). 양 환경 모두 안전하도록 여유 마진을 둔다. 셸/
    /// PowerShell/Claude Code 에는 무해하다(추가 지연만 발생).
    ///
    /// 컴포저 send 경로(`write_terminal_input_inner`, #490)도 같은 값을 공유한다.
    const ENTER_CR_DELAY_MS: u64 = crate::constants::ENTER_SUBMIT_CR_DELAY_MS;

    /// Upper bound for `capture_ms` — the caller blocks for at most this long
    /// waiting to snapshot the target's post-write output.
    const CAPTURE_MS_MAX: u64 = 10_000;

    /// Max characters returned in a `capture_ms` `response`; the tail is kept so
    /// shell errors near the prompt survive truncation.
    const CAPTURE_RESPONSE_MAX_CHARS: usize = 2000;

    /// 입력 본문(타이핑될 텍스트)을 준비한다 — 제출용 CR은 포함하지 않는다.
    /// CR은 `write_input`이 별도 write로 보낸다([`Self::ENTER_CR_DELAY_MS`] 참조).
    ///
    /// Issue #314: 제출(`enter=true`) 시에는 후행 개행을 제거해 정규화한다.
    /// 클라이언트가 보낸 `data`가 이미 `\n`/`\r\n`/`\r`로 끝나는 경우(예:
    /// `escape=true` + `"ls\\n"`, 또는 멀티라인 텍스트의 마지막 줄), 후행 개행이
    /// 남으면 별도 CR과 합쳐져 `...\n\r` 가 되어 Windows ConPTY/PSReadLine에서
    /// 줄바꿈만 삽입하고 제출되지 않는다. 따라서 후행 개행을 제거한다. 내부(중간)
    /// 개행은 멀티라인 입력 의도를 위해 보존한다. `enter=false`면 사용자가 보낸
    /// 개행을 손대지 않는다.
    ///
    /// `reply_to`가 주어지면(에이전트 간 메시징) 표준 회신 푸터를 본문 끝에
    /// 부착한다 — 후행 개행 정리보다 먼저 적용되므로 푸터는 본문과 함께
    /// 한 메시지로 제출된다.
    fn prepare_input_body(data: &str, escape: bool, enter: bool, reply_to: Option<&str>) -> String {
        let mut result = if escape {
            super::helpers::unescape_terminal_input(data)
        } else {
            data.to_string()
        };
        if let Some(reply_to) = reply_to.filter(|s| !s.is_empty()) {
            result.push_str(&format!(
                "\n\n[reply-to: when done, send your result back by calling the \
                 mcp__laymux__write_to_terminal tool with terminal_id=\"{reply_to}\"]"
            ));
        }
        if enter {
            while result.ends_with('\n') || result.ends_with('\r') {
                result.pop();
            }
        }
        result
    }

    /// 입력을 보낼 때 PTY로 순서대로 write 할 바이트 청크 목록을 계획한다.
    /// 본문(비어 있지 않으면)과 제출용 CR(`enter=true`)을 **분리된 청크**로 나눠
    /// 반환한다 — `write_input`이 청크 사이에 지연을 넣어 Codex paste 오인을
    /// 막는다(#314). 순수 함수라 호출 패턴(본문+CR / CR만 / 본문만 / 둘 다 없음)을
    /// 단위 테스트로 고정한다.
    fn plan_input_writes(
        data: &str,
        escape: bool,
        enter: bool,
        reply_to: Option<&str>,
    ) -> Vec<Vec<u8>> {
        let body = Self::prepare_input_body(data, escape, enter, reply_to);
        let mut chunks: Vec<Vec<u8>> = Vec::new();
        if !body.is_empty() {
            chunks.push(body.into_bytes());
        }
        if enter {
            chunks.push(b"\r".to_vec());
        }
        chunks
    }

    fn require_object_param(value: Value, field: &str) -> Result<Value, CallToolResult> {
        if value.is_object() {
            Ok(value)
        } else {
            Err(CallToolResult::error(vec![Content::text(format!(
                "'{field}' must be a JSON object"
            ))]))
        }
    }

    fn is_dev_only_tool(name: &str) -> bool {
        DEV_ONLY_TOOLS.contains(&name)
    }

    fn is_tool_visible(&self, name: &str) -> bool {
        self.is_dev || !Self::is_dev_only_tool(name)
    }

    fn visible_tools_from_router(router: &ToolRouter<Self>, is_dev: bool) -> Vec<Tool> {
        let mut tools = router.list_all();
        if !is_dev {
            tools.retain(|tool| !Self::is_dev_only_tool(tool.name.as_ref()));
        }
        tools
    }

    fn visible_tools(&self) -> Vec<Tool> {
        Self::visible_tools_from_router(&self.tool_router, self.is_dev)
    }

    fn tool_not_found() -> ErrorData {
        ErrorData::invalid_params("tool not found", None)
    }

    /// 터미널에 입력을 보낸다. 본문 텍스트와 제출용 CR을 **분리된 write**로 보내며,
    /// 청크 사이에 [`Self::ENTER_CR_DELAY_MS`] 지연을 둔다(#314 — Codex paste 오인
    /// 방지). 같은 터미널에 대한 write/execute 는 per-terminal 락으로 직렬화하여,
    /// 분리된 body+CR 시퀀스 사이에 다른 호출이 끼어들어 `bodyA bodyB \r \r` 처럼
    /// 인터리브되는 것을 막는다.
    ///
    /// 쓰기 직전 pane activity 와 (capture 시) 출력 버퍼 seq 를 **락 안에서** 샘플링해
    /// [`WriteOutcome`]에 담아 돌려준다. 락 밖에서 샘플링하면 다른 write 가 락을
    /// 먼저 잡아 그 사이에 끼어들 수 있어, activity/seq 가 실제 "이 write 직전"이
    /// 아니게 된다. 락 안 샘플링으로 그 경합을 막는다. 락 테이블이 프로세스 전역
    /// (`AppState::exec_locks`)이라 직렬화는 MCP 세션과 무관하게 성립한다(#427).
    async fn write_input(
        &self,
        terminal_id: &str,
        data: &str,
        escape: bool,
        enter: bool,
        reply_to: Option<&str>,
        capture: bool,
    ) -> Result<WriteOutcome, CallToolResult> {
        let chunks = Self::plan_input_writes(data, escape, enter, reply_to);
        // 존재하지 않는 터미널이면 락 엔트리를 만들기 전에 거른다 — 전역 exec_locks
        // 테이블이 무효/닫힌 id 호출만으로 커지지 않도록(#427). write_pty 도 동일한
        // not-found 를 내지만, 그 전에 이미 락이 삽입된 뒤다.
        if !self.terminal_exists(terminal_id)? {
            // The id may belong to a real pane whose TerminalView has not yet
            // passed the staggered reveal queue. The frontend temporarily
            // reveals it and responds only after backend PTY creation succeeds.
            let _ = self
                .bridge_raw(
                    "action",
                    "terminals",
                    "prepareForAutomation",
                    json!({ "id": terminal_id }),
                )
                .await?;
            if !self.terminal_exists(terminal_id)? {
                return Err(CallToolResult::error(vec![Content::text(format!(
                    "Terminal '{}' not found",
                    terminal_id
                ))]));
            }
        }
        // body+CR 시퀀스를 원자적으로 보내기 위해 execute_command 와 동일한
        // per-terminal 락으로 직렬화한다.
        let ticket = self.terminal_exec_lock(terminal_id).await?;
        let _guard = ticket.lock.lock().await;
        let outcome = Self::write_input_after_lock_from_state(
            &self.state.app_state,
            terminal_id,
            ticket.generation,
            &chunks,
            capture,
        )
        .await;
        if outcome.is_err() {
            match Self::generation_is_current_in(
                &self.state.app_state,
                terminal_id,
                ticket.generation,
            ) {
                Ok(false) => self.remove_terminal_lock(terminal_id, &ticket.lock),
                Ok(true) => {}
                Err(error) => {
                    tracing::warn!(terminal_id, error = ?error, "failed to verify terminal generation after write error");
                }
            }
        }
        outcome
    }

    async fn write_input_after_lock_from_state(
        app_state: &crate::state::AppState,
        terminal_id: &str,
        expected_generation: u64,
        chunks: &[Vec<u8>],
        capture: bool,
    ) -> Result<WriteOutcome, CallToolResult> {
        let _mutation = app_state
            .session_checkpoint
            .begin_terminal_mutation(terminal_id)
            .map_err(|error| CallToolResult::error(vec![Content::text(error)]))?;
        // 락을 잡은 뒤, 쓰기 직전 상태를 원자적으로 샘플링한다.
        let (activity, before_seq) =
            Self::sample_activity_and_seq_from_state(app_state, terminal_id, capture)?;
        let handle = Self::capture_pty_handle_for_generation_in(
            app_state,
            terminal_id,
            expected_generation,
        )?;
        let mut total = 0usize;
        for (i, chunk) in chunks.iter().enumerate() {
            // 청크(=본문 다음의 CR) 앞에만 지연을 둔다. lone CR/본문만일 때는
            // 청크가 하나뿐이라 지연이 발생하지 않는다.
            if i > 0 {
                tokio::time::sleep(std::time::Duration::from_millis(Self::ENTER_CR_DELAY_MS)).await;
            }
            total += Self::write_captured_pty(&handle, chunk)?;
        }
        Ok(WriteOutcome {
            bytes: total,
            activity,
            before_seq,
        })
    }

    /// True if the terminal has a live PTY handle. Used to reject writes to
    /// unknown/closed ids before an `exec_locks` entry is created (#427). A
    /// poisoned lock is returned as a tool error rather than not-found.
    fn terminal_exists(&self, terminal_id: &str) -> Result<bool, CallToolResult> {
        Self::terminal_exists_in(&self.state.app_state, terminal_id)
    }

    fn terminal_exists_in(
        app_state: &crate::state::AppState,
        terminal_id: &str,
    ) -> Result<bool, CallToolResult> {
        app_state
            .pty_handles
            .lock_or_err()
            .map(|ptys| ptys.contains_key(terminal_id))
            .map_err(|error| CallToolResult::error(vec![Content::text(error.to_string())]))
    }

    /// Drop the per-terminal lock `held` for `terminal_id` when a write finds the
    /// terminal vanished mid-flight — the pre-write `terminal_exists` check can
    /// race a concurrent `close_terminal_session`, leaving an entry we recreated.
    /// Only removes when the table still holds *our* lock (`Arc::ptr_eq`), so a
    /// same-id terminal recreated after us keeps its own lock (#427). Safe under
    /// the per-terminal guard: the guard keeps its `Arc`; the map drops a ref.
    fn remove_terminal_lock(&self, terminal_id: &str, held: &Arc<TokioMutex<()>>) {
        if let Err(error) =
            remove_terminal_lock_if(&self.state.app_state.exec_locks, terminal_id, held)
        {
            tracing::warn!(terminal_id, %error, "failed to clean terminal exec lock");
        }
    }

    /// Revalidate a captured output generation and clone its PTY handle while
    /// close/create are excluded by the terminal catalog lock. The returned
    /// handle, rather than a later id lookup, owns every physical write in the
    /// operation so same-id recreation cannot redirect stale input.
    fn capture_pty_handle_for_generation_in(
        app_state: &crate::state::AppState,
        terminal_id: &str,
        expected_generation: u64,
    ) -> Result<crate::pty::PtyHandle, CallToolResult> {
        // Global lock order: terminals (1) -> output session registry (2) ->
        // pty_handles (12). All guards are released before platform I/O.
        let terminals = app_state
            .terminals
            .lock_or_err()
            .map_err(|error| CallToolResult::error(vec![Content::text(error.to_string())]))?;
        if !terminals.contains_key(terminal_id) {
            return Err(CallToolResult::error(vec![Content::text(format!(
                "Terminal '{terminal_id}' not found"
            ))]));
        }
        let current = crate::terminal_output::terminal_output_session_for(
            &app_state.terminal_protocol_states,
            terminal_id,
        )
        .map_err(|error| CallToolResult::error(vec![Content::text(error)]))?
        .ok_or_else(|| {
            CallToolResult::error(vec![Content::text(format!(
                "Terminal '{terminal_id}' not found"
            ))])
        })?;
        if current.generation() != expected_generation {
            return Err(CallToolResult::error(vec![Content::text(format!(
                "Terminal '{terminal_id}' generation changed before PTY write admission"
            ))]));
        }
        let ptys = app_state
            .pty_handles
            .lock_or_err()
            .map_err(|e| CallToolResult::error(vec![Content::text(e.to_string())]))?;
        ptys.get(terminal_id).cloned().ok_or_else(|| {
            CallToolResult::error(vec![Content::text(format!(
                "Terminal '{}' not found",
                terminal_id
            ))])
        })
    }

    fn write_captured_pty(
        handle: &crate::pty::PtyHandle,
        data: &[u8],
    ) -> Result<usize, CallToolResult> {
        handle
            .write(data)
            .map(|_| data.len())
            .map_err(|error| CallToolResult::error(vec![Content::text(error)]))
    }

    fn generation_is_current_in(
        app_state: &crate::state::AppState,
        terminal_id: &str,
        expected_generation: u64,
    ) -> Result<bool, CallToolResult> {
        let terminals = app_state
            .terminals
            .lock_or_err()
            .map_err(|error| CallToolResult::error(vec![Content::text(error.to_string())]))?;
        if !terminals.contains_key(terminal_id) {
            return Ok(false);
        }
        crate::terminal_output::terminal_output_session_for(
            &app_state.terminal_protocol_states,
            terminal_id,
        )
        .map(|current| current.is_some_and(|session| session.generation() == expected_generation))
        .map_err(|error| CallToolResult::error(vec![Content::text(error)]))
    }

    /// Revalidate every activity authority immediately before an
    /// `execute_command` PTY write, then commit the write only for a proven
    /// shell prompt. The initial existence check happens before the async exec
    /// lock, so this second strict snapshot is also the TOCTOU barrier for
    /// registry poison while the call was waiting.
    fn execute_command_prewrite_and_write_from_state(
        app_state: &crate::state::AppState,
        terminal_id: &str,
        expected_generation: u64,
        data: &[u8],
    ) -> Result<(u64, usize), CallToolResult> {
        let _mutation = app_state
            .session_checkpoint
            .begin_terminal_mutation(terminal_id)
            .map_err(|error| CallToolResult::error(vec![Content::text(error)]))?;
        let before_seq = {
            let buffers = app_state
                .output_buffers
                .lock_or_err()
                .map_err(|error| CallToolResult::error(vec![Content::text(error.to_string())]))?;
            let buffer = buffers.get(terminal_id).ok_or_else(|| {
                CallToolResult::error(vec![Content::text(format!(
                    "Terminal '{}' not found",
                    terminal_id
                ))])
            })?;
            let info = crate::activity::detect_terminal_state_for_control(
                app_state,
                terminal_id,
                Some(buffer),
            )
            .map_err(|error| CallToolResult::error(vec![Content::text(error.to_string())]))?;
            if !matches!(info.activity, crate::terminal::TerminalActivity::Shell) {
                return Err(CallToolResult::error(vec![Content::text(
                    "Terminal is not at a shell prompt (command running or TUI app active)",
                )]));
            }
            buffer
                .write_seq()
                .map_err(|error| CallToolResult::error(vec![Content::text(error.to_string())]))?
        };

        let handle = Self::capture_pty_handle_for_generation_in(
            app_state,
            terminal_id,
            expected_generation,
        )?;
        let bytes = Self::write_captured_pty(&handle, data)?;
        Ok((before_seq, bytes))
    }

    /// Resolve a terminal target (stable ID or spatial pane number) to a terminal ID.
    /// `terminal_id` wins when both are given; otherwise `pane_number` is resolved via
    /// the frontend bridge within `workspace_id` (default: active workspace). Issue #256.
    async fn resolve_terminal_id(
        &self,
        terminal_id: Option<&str>,
        pane_ref: Option<&str>,
        pane_number: Option<u64>,
        workspace_id: Option<&str>,
    ) -> Result<String, CallToolResult> {
        if let Some(id) = terminal_id {
            if !id.is_empty() {
                match parse_pane_locator(id) {
                    Ok(Some(locator)) => {
                        let workspace_id = self
                            .resolve_workspace_id_by_name(&locator.workspace_name)
                            .await?;
                        return self
                            .resolve_pane_number_to_terminal_id(
                                locator.pane_number,
                                Some(&workspace_id),
                            )
                            .await;
                    }
                    Ok(None) => {}
                    Err(msg) => {
                        return Err(CallToolResult::error(vec![Content::text(msg)]));
                    }
                }
                return Ok(id.to_string());
            }
        }
        if let Some(locator_text) = pane_ref {
            match parse_pane_locator(locator_text) {
                Ok(Some(locator)) => {
                    let workspace_id = self
                        .resolve_workspace_id_by_name(&locator.workspace_name)
                        .await?;
                    return self
                        .resolve_pane_number_to_terminal_id(
                            locator.pane_number,
                            Some(&workspace_id),
                        )
                        .await;
                }
                Ok(None) => {
                    return Err(CallToolResult::error(vec![Content::text(
                        "pane_ref must use lx:pane:<workspaceName>:<paneNumber>".to_string(),
                    )]));
                }
                Err(msg) => {
                    return Err(CallToolResult::error(vec![Content::text(msg)]));
                }
            }
        }
        let Some(number) = pane_number else {
            return Err(CallToolResult::error(vec![Content::text(
                "Provide terminal_id, pane_ref, or pane_number".to_string(),
            )]));
        };
        self.resolve_pane_number_to_terminal_id(number, workspace_id)
            .await
    }

    async fn resolve_pane_number_to_terminal_id(
        &self,
        number: u64,
        workspace_id: Option<&str>,
    ) -> Result<String, CallToolResult> {
        let mut params = json!({ "number": number });
        if let Some(ws) = workspace_id {
            params["workspaceId"] = json!(ws);
        }
        let data = self
            .bridge_raw("query", "terminals", "resolveByNumber", params)
            .await?;
        data.get("terminalId")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .ok_or_else(|| {
                CallToolResult::error(vec![Content::text(
                    "resolveByNumber returned no terminalId".to_string(),
                )])
            })
    }

    async fn resolve_workspace_id_by_name(
        &self,
        workspace_name: &str,
    ) -> Result<String, CallToolResult> {
        let data = self
            .bridge_raw("query", "workspaces", "list", json!({}))
            .await?;
        let matches: Vec<&Value> = data
            .get("workspaces")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter(|ws| ws.get("name").and_then(|v| v.as_str()) == Some(workspace_name))
                    .collect()
            })
            .unwrap_or_default();
        match matches.len() {
            0 => Err(CallToolResult::error(vec![Content::text(format!(
                "Workspace '{}' not found",
                workspace_name
            ))])),
            1 => matches[0]
                .get("id")
                .and_then(|v| v.as_str())
                .map(|id| id.to_string())
                .ok_or_else(|| {
                    CallToolResult::error(vec![Content::text(format!(
                        "Workspace '{}' has no id",
                        workspace_name
                    ))])
                }),
            _ => Err(CallToolResult::error(vec![Content::text(format!(
                "Workspace name '{}' is not unique",
                workspace_name
            ))])),
        }
    }

    /// Bridge request returning raw Value on success, or CallToolResult error.
    /// Use this when you need to transform the result before returning.
    async fn bridge_raw(
        &self,
        category: &str,
        target: &str,
        method: &str,
        params: Value,
    ) -> Result<Value, CallToolResult> {
        Self::decode_bridge_response(
            bridge_request_from(
                &self.state,
                BridgeOrigin::Mcp,
                category,
                target,
                method,
                params,
            )
            .await,
        )
    }

    fn decode_bridge_response(
        response: Result<Value, (axum::http::StatusCode, Json<Value>)>,
    ) -> Result<Value, CallToolResult> {
        let data = response.map_err(|(_status, Json(body))| {
            let msg = body
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("Bridge request failed");
            CallToolResult::error(vec![Content::text(msg)])
        })?;
        Self::require_bridge_success(data)
    }

    async fn create_bridge_pane(
        &self,
        method: &str,
        params: Value,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let response = bridge_request_with_cancel(
            &self.state,
            BridgeOrigin::Mcp,
            "action",
            "panes",
            method,
            params,
            context.ct.cancelled(),
        )
        .await;
        Ok(match Self::decode_bridge_response(response) {
            Ok(data) => json_result(&data),
            Err(error) => error,
        })
    }

    fn require_bridge_success(data: Value) -> Result<Value, CallToolResult> {
        if data.get("success").and_then(Value::as_bool) == Some(false) {
            return Err(CallToolResult::error(vec![Content::text(
                data.get("error")
                    .and_then(Value::as_str)
                    .filter(|message| !message.is_empty())
                    .unwrap_or("Frontend rejected the request"),
            )]));
        }
        Ok(data)
    }

    /// Bridge request, transform the JSON payload in-place, then return a normal JSON tool result.
    async fn bridge_transform<F>(
        &self,
        category: &str,
        target: &str,
        method: &str,
        params: Value,
        transform: F,
    ) -> Result<CallToolResult, ErrorData>
    where
        F: FnOnce(&mut Value) -> Result<(), CallToolResult>,
    {
        let mut data = match self.bridge_raw(category, target, method, params).await {
            Ok(data) => data,
            Err(e) => return Ok(e),
        };
        if let Err(error) = transform(&mut data) {
            return Ok(error);
        }
        Ok(json_result(&data))
    }

    /// Bridge request to frontend via Tauri event.
    /// Returns json_result on success, CallToolResult::error on failure.
    async fn bridge(
        &self,
        category: &str,
        target: &str,
        method: &str,
        params: Value,
    ) -> Result<CallToolResult, ErrorData> {
        match self.bridge_raw(category, target, method, params).await {
            Ok(data) => Ok(json_result(&data)),
            Err(e) => Ok(e),
        }
    }

    /// Close-grace bridge action shared with REST `/workspaces/{id}/close|restore-close`:
    /// on success it emits the same workspace-state-changed event so `workspace://list`
    /// and `workspace://active` subscribers see the pending list change.
    async fn workspace_close_action(
        &self,
        method: &str,
        workspace_id: String,
    ) -> Result<CallToolResult, ErrorData> {
        let detail = json!({ "id": workspace_id });
        match self
            .bridge_raw("action", "workspaces", method, detail.clone())
            .await
        {
            Ok(data) => {
                super::handlers_bridge::emit_workspace_state_changed(&self.state, method, detail);
                Ok(json_result(&data))
            }
            Err(e) => Ok(e),
        }
    }

    /// Lock output_buffers mutex, returning a tool error on poisoned lock.
    fn lock_output_buffers(
        &self,
    ) -> Result<
        std::sync::MutexGuard<'_, HashMap<String, crate::output_buffer::TerminalOutputBuffer>>,
        CallToolResult,
    > {
        self.state
            .app_state
            .output_buffers
            .lock_or_err()
            .map_err(|e| CallToolResult::error(vec![Content::text(e.to_string())]))
    }

    /// Read recent lines for a terminal, standardizing lock and not-found handling.
    fn recent_output_lines(
        &self,
        terminal_id: &str,
        lines: usize,
    ) -> Result<(String, usize), CallToolResult> {
        let buffers = self.lock_output_buffers()?;
        match buffers.get(terminal_id) {
            Some(buf) => {
                let output = buf.recent_lines(lines).map_err(|error| {
                    CallToolResult::error(vec![Content::text(error.to_string())])
                })?;
                let len = buf.len().map_err(|error| {
                    CallToolResult::error(vec![Content::text(error.to_string())])
                })?;
                Ok((output, len))
            }
            None => Err(CallToolResult::error(vec![Content::text(format!(
                "Terminal '{}' not found",
                terminal_id
            ))])),
        }
    }

    /// Sample a terminal's pre-write state in a single `output_buffers` lock:
    /// its activity (unknown / shell / running / interactiveApp) as JSON, and — when
    /// `want_seq` — the current output-buffer write sequence to bracket a
    /// `capture_ms` window. Call this while holding the per-terminal exec lock so
    /// the sample is atomic w.r.t. this terminal's write ordering. A poisoned
    /// registry or ring returns a tool error before any PTY side effect.
    fn sample_activity_and_seq_from_state(
        app_state: &crate::state::AppState,
        terminal_id: &str,
        want_seq: bool,
    ) -> Result<(serde_json::Value, Option<u64>), CallToolResult> {
        let buffers = app_state
            .output_buffers
            .lock_or_err()
            .map_err(|error| CallToolResult::error(vec![Content::text(error.to_string())]))?;
        let buf = buffers.get(terminal_id).ok_or_else(|| {
            CallToolResult::error(vec![Content::text(format!(
                "Terminal '{}' has no authoritative output ring",
                terminal_id
            ))])
        })?;
        let info =
            crate::activity::detect_terminal_state_for_control(app_state, terminal_id, Some(buf))
                .map_err(|error| CallToolResult::error(vec![Content::text(error.to_string())]))?;
        let activity = serde_json::to_value(&info.activity).map_err(|error| {
            CallToolResult::error(vec![Content::text(format!(
                "Failed to serialize terminal activity: {error}"
            ))])
        })?;
        let seq =
            if want_seq {
                Some(buf.write_seq().map_err(|error| {
                    CallToolResult::error(vec![Content::text(error.to_string())])
                })?)
            } else {
                None
            };
        Ok((activity, seq))
    }

    /// Copy the raw bytes produced since `before_seq` under the buffer lock, then
    /// release it before the (potentially large) ANSI strip + tail truncation so
    /// a noisy TUI's snapshot doesn't stall PTY callbacks pushing into the buffer.
    /// Returns `(response, truncated)` and preserves registry/ring failures.
    fn capture_response_since(
        &self,
        terminal_id: &str,
        before_seq: u64,
    ) -> Result<(String, bool), String> {
        Self::capture_response_since_state(&self.state.app_state, terminal_id, before_seq)
    }

    fn capture_response_since_state(
        app_state: &crate::state::AppState,
        terminal_id: &str,
        before_seq: u64,
    ) -> Result<(String, bool), String> {
        let raw = {
            let buffers = app_state.output_buffers.lock_or_err()?;
            match buffers.get(terminal_id) {
                Some(buf) => buf.bytes_since(before_seq)?,
                None => {
                    return Err(format!(
                        "Terminal '{}' has no authoritative output ring",
                        terminal_id
                    ))
                }
            }
        }; // buffer lock released here
        let text = super::helpers::strip_ansi(&String::from_utf8_lossy(&raw));
        Ok(Self::truncate_tail(
            text.trim(),
            Self::CAPTURE_RESPONSE_MAX_CHARS,
        ))
    }

    fn capture_failed_after_write(
        result: &serde_json::Value,
        terminal_id: &str,
        error: impl ToString,
    ) -> CallToolResult {
        let error = error.to_string();
        let mut payload = result.clone();
        if let Some(object) = payload.as_object_mut() {
            object.insert("captureFailed".to_string(), json!(true));
            object.insert("captureError".to_string(), json!(error));
            object.insert(
                "sideEffect".to_string(),
                json!("terminal input was written before output capture failed"),
            );
            object
                .entry("terminalId".to_string())
                .or_insert_with(|| json!(terminal_id));
        }
        CallToolResult::error(vec![Content::text(
            serde_json::to_string(&payload).unwrap_or_else(|_| {
                "terminal input was written before output capture failed".to_string()
            }),
        )])
    }

    /// Keep at most `max` trailing chars of `s`. Returns `(text, truncated)`.
    /// The tail is kept so shell errors near the prompt survive truncation.
    fn truncate_tail(s: &str, max: usize) -> (String, bool) {
        let total = s.chars().count();
        if total > max {
            (s.chars().skip(total - max).collect(), true)
        } else {
            (s.to_string(), false)
        }
    }

    /// If `capture_ms` was requested, block up to `CAPTURE_MS_MAX`, then inject
    /// `captureMs` plus `response` / `responseTruncated` into a write tool's
    /// result. Failure after the write returns a tool error whose JSON content
    /// retains `written`, byte counts, target id, and the capture failure, so a
    /// caller never retries an already-committed side effect as if nothing ran.
    /// No-op when `capture_ms` is unset.
    async fn apply_capture(
        &self,
        result: &mut serde_json::Value,
        terminal_id: &str,
        capture_ms: Option<u64>,
        before_seq: Option<u64>,
    ) -> Result<(), CallToolResult> {
        let Some(ms) = capture_ms else {
            return Ok(());
        };
        let ms = ms.min(Self::CAPTURE_MS_MAX);
        tokio::time::sleep(std::time::Duration::from_millis(ms)).await;
        match result.as_object_mut() {
            Some(object) => {
                object.insert("captureMs".to_string(), json!(ms));
            }
            None => {
                return Err(Self::capture_failed_after_write(
                    result,
                    terminal_id,
                    "write result was not an object",
                ));
            }
        }
        let seq = before_seq.ok_or_else(|| {
            Self::capture_failed_after_write(
                result,
                terminal_id,
                "pre-write output sequence was unavailable",
            )
        })?;
        let (response, truncated) = self
            .capture_response_since(terminal_id, seq)
            .map_err(|error| Self::capture_failed_after_write(result, terminal_id, error))?;
        match result.as_object_mut() {
            Some(object) => {
                object.insert("response".to_string(), json!(response));
                object.insert("responseTruncated".to_string(), json!(truncated));
            }
            None => {
                return Err(Self::capture_failed_after_write(
                    result,
                    terminal_id,
                    "write result stopped being an object during capture",
                ));
            }
        }
        Ok(())
    }

    /// Resolve the workspace containing the given terminal from the bridge terminal list.
    async fn terminal_workspace_id(&self, terminal_id: &str) -> Result<String, CallToolResult> {
        let data = self
            .bridge_raw("query", "terminals", "list", json!({}))
            .await?;
        data.get("instances")
            .and_then(|v| v.as_array())
            .and_then(|arr| {
                arr.iter()
                    .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(terminal_id))
            })
            .and_then(|t| t.get("workspaceId").and_then(|v| v.as_str()))
            .map(|id| id.to_string())
            .ok_or_else(|| {
                CallToolResult::error(vec![Content::text(format!(
                    "Terminal '{}' not found or has no workspace",
                    terminal_id
                ))])
            })
    }

    /// Resolve a resource URI into its read result. Shared between
    /// `ServerHandler::read_resource` and unit tests.
    ///
    /// Returns a structured `McpError` on unknown URIs so clients can
    /// differentiate missing resources from transport errors.
    pub(crate) async fn read_resource_inner(
        &self,
        uri: &str,
    ) -> Result<ReadResourceResult, ErrorData> {
        let Some(parsed) = ResourceUri::parse(uri) else {
            return Err(resource_not_found(uri));
        };
        match parsed {
            ResourceUri::WorkspaceActive => {
                let mut data = self
                    .bridge_raw("query", "workspaces", "getActive", json!({}))
                    .await
                    .map_err(|_| bridge_read_failed(uri, "workspaces.getActive"))?;
                if let Some(panes) = data
                    .get_mut("workspace")
                    .and_then(|ws| ws.get_mut("panes"))
                    .and_then(|v| v.as_array_mut())
                {
                    Self::enrich_with_activity(
                        &self.state.app_state,
                        panes,
                        "terminalId",
                        "terminalActivity",
                    )
                    .map_err(|_| bridge_read_failed(uri, "terminal activity state"))?;
                }
                Ok(read_result_json(uri, &data))
            }
            ResourceUri::WorkspaceList => {
                let data = self
                    .bridge_raw("query", "workspaces", "list", json!({}))
                    .await
                    .map_err(|_| bridge_read_failed(uri, "workspaces.list"))?;
                let summary = workspace_list_summary(&data);
                Ok(read_result_json(uri, &summary))
            }
            ResourceUri::ProfileList => {
                let data = self
                    .bridge_raw("query", "profiles", "list", json!({}))
                    .await
                    .map_err(|_| bridge_read_failed(uri, "profiles.list"))?;
                Ok(read_result_json(uri, &data))
            }
            ResourceUri::Terminal(terminal_id) => {
                // Fetch the full terminal list once and filter down to this id.
                // Individual `query terminals get` may not exist on all bridges,
                // so list+filter keeps behavior aligned with `list_terminals`.
                let mut data = self
                    .bridge_raw("query", "terminals", "list", json!({}))
                    .await
                    .map_err(|_| bridge_read_failed(uri, "terminals.list"))?;
                let instance = if let Some(instances) =
                    data.get_mut("instances").and_then(|v| v.as_array_mut())
                {
                    Self::enrich_with_activity(&self.state.app_state, instances, "id", "activity")
                        .map_err(|_| bridge_read_failed(uri, "terminal activity state"))?;
                    instances
                        .iter()
                        .find(|inst| {
                            inst.get("id").and_then(|v| v.as_str()) == Some(terminal_id.as_str())
                        })
                        .cloned()
                } else {
                    None
                };
                match instance {
                    Some(inst) => Ok(read_result_json(uri, &inst)),
                    None => Err(resource_not_found(uri)),
                }
            }
            ResourceUri::TerminalOutput(terminal_id) => {
                let buffers = match self.lock_output_buffers() {
                    Ok(b) => b,
                    Err(_) => return Err(bridge_read_failed(uri, "output_buffers lock")),
                };
                let buf = buffers
                    .get(&terminal_id)
                    .ok_or_else(|| resource_not_found(uri))?;
                let raw = buf
                    .recent_lines(500)
                    .map_err(|_| bridge_read_failed(uri, "terminal output ring"))?;
                drop(buffers);
                let text = super::helpers::strip_ansi(&raw);
                Ok(read_result_text(uri, text))
            }
        }
    }

    /// Enrich a JSON array of objects by injecting activity state from backend detection.
    /// `id_field` is the JSON key containing the terminal ID (e.g. "id" or "terminalId").
    /// `activity_field` is the key to insert (e.g. "activity" or "terminalActivity").
    /// The inserted value is the flat `TerminalActivity` shape, not `TerminalStateInfo`.
    fn enrich_with_activity(
        app_state: &crate::state::AppState,
        items: &mut [Value],
        id_field: &str,
        activity_field: &str,
    ) -> Result<(), CallToolResult> {
        let states = crate::activity::detect_all_terminal_states(app_state)
            .map_err(|error| CallToolResult::error(vec![Content::text(error.to_string())]))?;
        for item in items.iter_mut() {
            if let Some(id) = item.get(id_field).and_then(|v| v.as_str()) {
                if let Some(state_info) = states.get(id) {
                    if let Some(obj) = item.as_object_mut() {
                        obj.insert(
                            activity_field.to_string(),
                            serde_json::to_value(&state_info.activity).unwrap_or(json!(null)),
                        );
                    }
                }
            }
        }
        Ok(())
    }
}

/// Release this session's entry in the shared subscription registry.
///
/// `StreamableHttpService` creates a fresh [`McpHandler`] per MCP session
/// (see `get_service` in rmcp's stateful HTTP transport). When the session
/// ends — client DELETE, transport close, or timeout — rmcp drops the
/// handler. Without this cleanup the peer handle captured in
/// [`ServerHandler::on_initialized`] and every URI subscription attached
/// to it would accumulate for the lifetime of the process, growing both
/// the `peers` map and the per-notification iteration cost.
impl Drop for McpHandler {
    fn drop(&mut self) {
        if let Ok(mut reg) = self.subscriptions.lock_or_err() {
            reg.unregister_peer(&self.peer_id);
        }
    }
}

/// Create the MCP service for mounting in the axum router.
///
/// Allowed hosts include loopback addresses plus common WSL2 gateway patterns.
/// The axum server binds to 0.0.0.0 for WSL2 access, so we extend the default
/// loopback-only list rather than disabling host validation entirely.
pub fn create_service(
    state: ServerState,
    subscriptions: SharedSubscriptionRegistry,
    is_dev: bool,
    config: StreamableHttpServerConfig,
) -> StreamableHttpService<McpHandler, LocalSessionManager> {
    StreamableHttpService::new(
        move || {
            Ok(McpHandler::new(
                state.clone(),
                subscriptions.clone(),
                is_dev,
            ))
        },
        Arc::new(LocalSessionManager::default()),
        config.with_allowed_hosts(mcp_allowed_hosts()),
    )
}

/// Build the allowed hosts list for MCP host header validation.
///
/// Includes loopback addresses plus all local interface IPs.
/// On Windows, this captures the vEthernet (WSL) adapter IP so that
/// WSL2 clients connecting via the gateway IP are not blocked.
fn mcp_allowed_hosts() -> Vec<String> {
    let mut hosts = vec![
        "localhost".to_string(),
        "127.0.0.1".to_string(),
        "::1".to_string(),
    ];
    hosts.extend(local_interface_ips());
    hosts
}

/// Enumerate local IPv4 addresses so MCP host validation accepts them.
///
/// On Windows, parses `ipconfig` output (locale-independent: matches any
/// line ending in `: <valid_ipv4>`). This captures the vEthernet (WSL)
/// adapter IP that WSL2 clients use as their gateway.
#[cfg(target_os = "windows")]
fn local_interface_ips() -> Vec<String> {
    let output = match crate::process::headless_command("ipconfig").output() {
        Ok(o) => o,
        Err(_) => return vec![],
    };
    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut ips = Vec::new();
    for line in stdout.lines() {
        // ipconfig format (any locale): "   Label . . . : 172.25.160.1"
        if let Some(after_colon) = line.rsplit(':').next() {
            let trimmed = after_colon.trim();
            if trimmed.parse::<std::net::Ipv4Addr>().is_ok() && trimmed != "127.0.0.1" {
                ips.push(trimmed.to_string());
            }
        }
    }
    ips
}

/// On Linux, MCP clients connect via loopback (already in the base list).
#[cfg(not(target_os = "windows"))]
fn local_interface_ips() -> Vec<String> {
    vec![]
}

// ── Tool implementations ──────────────────────────────────────────

#[tool_router]
impl McpHandler {
    /// FIRST step for settings requests: discover the current user control surface (PC or Remote).
    /// Agents run on the PC even when the user works remotely; localhost/OS is NOT the user's surface.
    /// Follow defaultScope for unspecified display/input requests; explicit user targets override it.
    /// Host connection/security policies always use PC /remote. Recheck before applying changes.
    #[tool]
    async fn get_settings_context(&self) -> Result<CallToolResult, ErrorData> {
        Ok(
            match crate::remote_server::device_settings::context(&self.state.app_state) {
                Ok(value) => json_result(&value),
                Err(error) => CallToolResult::error(vec![Content::text(error)]),
            },
        )
    }

    /// Read current PC settings and revision. Omit paths for the full redacted snapshot;
    /// paths such as /profileDefaults/font or /power return a JSON Pointer-to-value map.
    /// Start with get_settings_context to resolve the user's surface, then describe_settings for keys. Remote display and input
    /// preferences belong to get_remote_settings; PC /remote is connection/security policy.
    #[tool]
    async fn get_settings(
        &self,
        Parameters(p): Parameters<GetSettingsParam>,
    ) -> Result<CallToolResult, ErrorData> {
        let settings = match get_settings_snapshot(&self.state).await {
            Ok(settings) => settings,
            Err(error_value) => return Ok(Self::settings_bridge_error(error_value)),
        };
        let selected = match select_settings_paths(&settings, &p.paths) {
            Ok(selected) => selected,
            Err(message) => return Ok(CallToolResult::error(vec![Content::text(message)])),
        };
        Ok(json_result(&json!({
            "settings": selected,
            "revision": settings_revision(&settings),
        })))
    }

    /// 다른 PC로 옮길 수 있는 사용자 설정을 반환한다. 로컬 실행 환경과 복원 상태는 제외한다.
    #[tool]
    async fn export_settings(&self) -> Result<CallToolResult, ErrorData> {
        match tokio::task::spawn_blocking(crate::commands::export_portable_settings).await {
            Ok(Ok(settings)) => Ok(json_result(&json!({"settings":settings}))),
            Ok(Err(error)) => Ok(CallToolResult::error(vec![Content::text(error)])),
            Err(error) => Ok(CallToolResult::error(vec![Content::text(
                error.to_string(),
            )])),
        }
    }

    /// Discover PC setting keys, meanings, valid values, defaults, scope and apply timing.
    /// Omit paths for a section guide; request /section or /section/field for focused details.
    /// Terminal font: /profileDefaults/font (profile/pane overrides win). App content font:
    /// /appearance/font; PC menu size is fixed. Remote display/input: describe_remote_settings.
    /// Workflow: describe → get current values → validate patch → update with expected_revision → read back.
    #[tool]
    async fn describe_settings(
        &self,
        Parameters(p): Parameters<DescribeSettingsParam>,
    ) -> Result<CallToolResult, ErrorData> {
        match describe_settings_contract(&p.paths) {
            Ok(mut description) => {
                if p.paths.iter().any(|path| {
                    ["/keybindings", "/widgets"]
                        .iter()
                        .any(|section| path == section || path.starts_with(&format!("{section}/")))
                }) {
                    match bridge_request(&self.state, "query", "settings", "getCatalog", json!({}))
                        .await
                    {
                        Ok(catalog) if catalog.get("keybindings").is_some() => {
                            description["catalog"] = catalog
                        }
                        Ok(_) => {
                            return Ok(CallToolResult::error(vec![Content::text(
                                "키바인딩 레지스트리를 읽지 못했습니다.",
                            )]))
                        }
                        Err(error) => return Ok(Self::settings_bridge_error(error)),
                    }
                }
                Ok(json_result(&description))
            }
            Err(message) => Ok(CallToolResult::error(vec![Content::text(message)])),
        }
    }

    /// Validate a partial settings patch without saving or changing runtime state.
    /// Objects merge recursively; arrays replace the whole existing array.
    #[tool]
    async fn validate_settings(
        &self,
        Parameters(p): Parameters<ValidateSettingsParam>,
    ) -> Result<CallToolResult, ErrorData> {
        let (_current, prepared) = match validate_settings_patch(&self.state, &p.patch).await {
            Ok(result) => result,
            Err(error_value) => return Ok(Self::settings_bridge_error(error_value)),
        };
        let effective_settings = prepared.candidate.as_ref().map(redact_settings);
        let mut response = serde_json::to_value(&prepared).unwrap_or_else(|_| json!({}));
        if let Some(object) = response.as_object_mut() {
            object.insert(
                "effectiveSettings".into(),
                effective_settings.unwrap_or(Value::Null),
            );
        }
        Ok(json_result(&response))
    }

    /// Validate, persist, and apply a partial settings patch.
    /// Pass expected_revision from get_settings to prevent lost updates.
    #[tool]
    async fn update_settings(
        &self,
        Parameters(p): Parameters<UpdateSettingsParam>,
    ) -> Result<CallToolResult, ErrorData> {
        let prepared = match apply_settings_patch(
            &self.state,
            BridgeOrigin::Mcp,
            &p.patch,
            p.expected_revision.as_deref(),
        )
        .await
        {
            Ok(prepared) => prepared,
            Err(error_value) => return Ok(Self::settings_bridge_error(error_value)),
        };
        let effective_settings = prepared.candidate.as_ref().map(redact_settings);
        let mut response = serde_json::to_value(&prepared).unwrap_or_else(|_| json!({}));
        if let Some(object) = response.as_object_mut() {
            object.insert("applied".into(), Value::Bool(true));
            object.insert("settings".into(), effective_settings.unwrap_or(Value::Null));
        }
        Ok(json_result(&response))
    }

    /// Discover settings for the current Remote surface (see get_settings_context): terminal/composer/menu
    /// font sizes, floating controls, opacity, wheel/touch sensitivity, navigation, input mode, recall and widgets.
    /// These preferences are saved on that device, independently of PC settings and other devices.
    /// Available offline for discovery; get/validate/update require the target device's active control connection.
    #[tool]
    async fn describe_remote_settings(&self) -> Result<CallToolResult, ErrorData> {
        Ok(json_result(
            &crate::remote_server::device_settings::describe(),
        ))
    }

    /// Read the active Remote controller device's local preferences, clientId and revision.
    /// Use for phone/browser settings, not PC /remote connection policies. No connected device
    /// or stale/unsupported page is an explicit error. Read before relative changes such as double scroll speed.
    #[tool]
    async fn get_remote_settings(&self) -> Result<CallToolResult, ErrorData> {
        Ok(
            match crate::remote_server::device_settings::get(&self.state.app_state) {
                Ok(value) => json_result(&value),
                Err(error) => CallToolResult::error(vec![Content::text(error)]),
            },
        )
    }

    /// Dry-run a flat Remote device settings patch without saving: e.g.
    /// {"terminalFontSize":20,"touchScrollSensitivity":2}. Describe and get current settings first.
    /// Rejects unknown keys, wrong types, bounds and inconsistent composer opacities.
    #[tool]
    async fn validate_remote_settings(
        &self,
        Parameters(p): Parameters<ValidateSettingsParam>,
    ) -> Result<CallToolResult, ErrorData> {
        Ok(
            match crate::remote_server::device_settings::validate(&self.state.app_state, &p.patch) {
                Ok(value) => json_result(&value),
                Err(error) => CallToolResult::error(vec![Content::text(error)]),
            },
        )
    }

    /// Save and apply local preferences on the active Remote phone/browser, and wait for
    /// its acknowledgement (up to 20 seconds). Pass client_id and expected_revision from get_remote_settings.
    /// Only the named connected device changes. On conflict reconnect/read and retry; on timeout
    /// read actual values before retrying because acknowledgement may have been lost.
    #[tool]
    async fn update_remote_settings(
        &self,
        Parameters(p): Parameters<UpdateRemoteSettingsParam>,
    ) -> Result<CallToolResult, ErrorData> {
        Ok(
            match crate::remote_server::device_settings::update(
                &self.state.app_state,
                &p.client_id,
                &p.expected_revision,
                &p.patch,
            )
            .await
            {
                Ok(value) => json_result(&value),
                Err(error) => CallToolResult::error(vec![Content::text(error)]),
            },
        )
    }

    // ── Worktree usage (1) ──

    /// Read laymux-only usage of an absolute worktree directory: live terminals,
    /// hidden/saved restore targets, and daemon observation gaps. Git listing,
    /// status, merge checks and removal belong to your own Git tools. Check
    /// complete and warnings: an empty usage array is not evidence of safety
    /// when complete=false. Scope is this laymux build; outside processes are not observed.
    #[tool(annotations(read_only_hint = true, destructive_hint = false))]
    async fn get_worktree_usage(
        &self,
        Parameters(p): Parameters<WorktreeUsageParam>,
    ) -> Result<CallToolResult, ErrorData> {
        let state = self.state.app_state.clone();
        match tokio::task::spawn_blocking(move || super::worktree_usage::query(&state, &p.path))
            .await
        {
            Ok(Ok(value)) => Ok(json_result(&value)),
            Ok(Err(error)) => Ok(CallToolResult::error(vec![Content::text(
                error.to_string(),
            )])),
            Err(error) => Ok(CallToolResult::error(vec![Content::text(
                error.to_string(),
            )])),
        }
    }

    // ── Terminal ──

    /// 사용자가 요청한 짧은 작업(예: aws sso login)을 위해 PC에 플로팅 퀵 터미널을 연다.
    /// 이미 열려 있거나 최소화한 셸을 재사용한다. 셸이 준비되면 terminalId, profile, reused를 반환한다.
    /// 명령은 실행하지 않는다. 프로필과 기존 작업을 확인한 뒤 write_to_terminal의 terminal_id에
    /// 전체 terminalId를 사용한다. 최소화한 셸은 focus_terminal로 다시 열 수 있다.
    #[tool]
    async fn open_quick_terminal(&self) -> Result<CallToolResult, ErrorData> {
        self.bridge("action", "ui", "openQuickTerminal", json!({}))
            .await
    }

    /// List terminal instances with id, profile, syncGroup, workspaceId, cwd, paneIndex, and panePosition.
    /// 전역 퀵 터미널은 필터 없는 목록에서 quickTerminal=true로 표시한다.
    /// Pass workspace_id to filter terminals by workspace (omit for all terminals).
    /// The activity field reflects backend detection: unknown, shell, running, or interactiveApp (with name).
    #[tool]
    async fn list_terminals(
        &self,
        Parameters(p): Parameters<ListTerminalsParam>,
    ) -> Result<CallToolResult, ErrorData> {
        self.bridge_transform("query", "terminals", "list", json!({}), |data| {
            if let Some(instances) = data.get_mut("instances").and_then(|v| v.as_array_mut()) {
                Self::enrich_with_activity(&self.state.app_state, instances, "id", "activity")?;
                if let Some(ref ws_id) = p.workspace_id {
                    instances.retain(|inst| {
                        inst.get("workspaceId")
                            .and_then(|v| v.as_str())
                            .map(|id| id == ws_id)
                            .unwrap_or(false)
                    });
                }
            }
            Ok(())
        })
        .await
    }

    /// Identify a terminal's full context: workspace, pane position (x,y,w,h), and neighboring panes.
    /// Pass the value of the LX_TERMINAL_ID environment variable from your shell.
    /// Use this as the first step to understand your position in the IDE grid.
    #[tool]
    async fn identify_caller(
        &self,
        Parameters(p): Parameters<TerminalIdParam>,
    ) -> Result<CallToolResult, ErrorData> {
        self.bridge(
            "query",
            "terminals",
            "identify",
            json!({ "id": p.terminal_id }),
        )
        .await
    }

    /// Send input without moving the user's workspace or keyboard focus. A new
    /// or hidden terminal is prepared automatically; do not focus or activate it
    /// just to write. Target it with `terminal_id` (stable, preferred),
    /// `pane_ref` (a copied lx:pane:Workspace:1 badge), or `pane_number`
    /// (1-based screen reading order, same as the control bar
    /// badge — convenient but changes with layout). By default the input is
    /// submitted (Enter key) after sending — suitable for running commands or
    /// replying to TUI prompts (Claude Code, Codex, REPLs). Pass `enter: false`
    /// to type without submitting (e.g. inserting text mid-line in vim, composing
    /// a multi-line prompt before a manual submit).
    /// Set `escape` to true for C-style sequences: `\\r` for Enter, `\\n` for
    /// newline, `\\u0003` for Ctrl+C. Leave `escape` false for literal text
    /// (preserves backslashes in Windows paths like `C:\\Users`).
    /// When messaging another LLM agent pane, pass `reply_to` with your own
    /// terminal ID ($LX_TERMINAL_ID) — a standardized footer is appended
    /// telling the agent where to send its result back.
    /// The return includes `activity` — the target pane's state sampled just
    /// BEFORE the write: `{"type":"shell"}` (bare prompt), `{"type":"running"}`
    /// (non-interactive command), or `{"type":"interactiveApp","name":"Codex"}`
    /// (a TUI). Check it right after sending to catch the case where a pane you
    /// assumed was an agent (Codex/Claude) had actually dropped to a shell.
    /// Pass `capture_ms` to additionally block that long and return the target's
    /// new output as `response` — e.g. the shell's `command not found` when your
    /// prompt landed on a bare shell instead of an agent.
    #[tool]
    async fn write_to_terminal(
        &self,
        Parameters(p): Parameters<WriteTerminalParam>,
    ) -> Result<CallToolResult, ErrorData> {
        let terminal_id = match self
            .resolve_terminal_id(
                p.terminal_id.as_deref(),
                p.pane_ref.as_deref(),
                p.pane_number,
                p.workspace_id.as_deref(),
            )
            .await
        {
            Ok(id) => id,
            Err(e) => return Ok(e),
        };
        // Activity + capture start-seq are sampled inside write_input under the
        // per-terminal exec lock, atomic with the write itself.
        match self
            .write_input(
                &terminal_id,
                &p.data,
                p.escape,
                p.enter,
                p.reply_to.as_deref(),
                p.capture_ms.is_some(),
            )
            .await
        {
            Ok(outcome) => {
                let mut result = json!({
                    "written": true,
                    "bytes": outcome.bytes,
                    "bytesWritten": outcome.bytes,
                    "enter": p.enter,
                    "terminalId": terminal_id,
                    "activity": outcome.activity,
                });
                if let Err(error) = self
                    .apply_capture(&mut result, &terminal_id, p.capture_ms, outcome.before_seq)
                    .await
                {
                    return Ok(error);
                }
                Ok(json_result(&result))
            }
            Err(e) => Ok(e),
        }
    }

    /// Write to a neighboring pane by direction. Combines identify_caller + write_to_terminal
    /// in a single call. Pass your own terminal_id (from $LX_TERMINAL_ID) and the direction
    /// of the neighbor you want to send to. Like `write_to_terminal`, input is
    /// submitted by default; pass `enter: false` to type without submitting.
    /// The return includes the neighbor's pre-write `activity` (shell / running /
    /// interactiveApp) and, when `capture_ms` is set, its post-write `response` —
    /// see `write_to_terminal` for how to use them.
    #[tool]
    async fn write_to_neighbor(
        &self,
        Parameters(p): Parameters<WriteToNeighborParam>,
    ) -> Result<CallToolResult, ErrorData> {
        // 1. Identify caller to find neighbor
        let data = match self
            .bridge_raw(
                "query",
                "terminals",
                "identify",
                json!({ "id": p.terminal_id }),
            )
            .await
        {
            Ok(d) => d,
            Err(e) => return Ok(e),
        };
        let dir_str = p.direction.to_string();
        let neighbor_id = data
            .get("neighbors")
            .and_then(|n| n.get(&dir_str))
            .and_then(|n| n.get("terminalId"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());

        let Some(target_id) = neighbor_id else {
            return Ok(CallToolResult::error(vec![Content::text(format!(
                "No neighbor {} of terminal '{}'",
                p.direction, p.terminal_id
            ))]));
        };

        // 2. Write to the neighbor. Activity + capture start-seq are sampled
        // inside write_input under the per-terminal exec lock (see write_to_terminal).
        match self
            .write_input(
                &target_id,
                &p.data,
                p.escape,
                p.enter,
                p.reply_to.as_deref(),
                p.capture_ms.is_some(),
            )
            .await
        {
            Ok(outcome) => {
                let mut result = json!({
                    "written": true,
                    "bytes": outcome.bytes,
                    "enter": p.enter,
                    "targetTerminalId": target_id,
                    "direction": p.direction.to_string(),
                    "activity": outcome.activity,
                });
                if let Err(error) = self
                    .apply_capture(&mut result, &target_id, p.capture_ms, outcome.before_seq)
                    .await
                {
                    return Ok(error);
                }
                Ok(json_result(&result))
            }
            Err(e) => Ok(e),
        }
    }

    /// Read recent terminal output from the ring buffer. Defaults to 100 lines
    /// with raw ANSI escapes; use format="text" for ANSI-stripped text.
    /// WARNING: TUI apps (Claude Code, vim) may return very large output (>100KB)
    /// even for few lines due to escape sequences. Use `take_screenshot` for TUI apps.
    #[tool]
    async fn read_terminal_output(
        &self,
        Parameters(p): Parameters<ReadOutputParam>,
    ) -> Result<CallToolResult, ErrorData> {
        let terminal_id = match self
            .resolve_terminal_id(
                p.terminal_id.as_deref(),
                p.pane_ref.as_deref(),
                p.pane_number,
                p.workspace_id.as_deref(),
            )
            .await
        {
            Ok(id) => id,
            Err(e) => return Ok(e),
        };
        let lines = p.lines.unwrap_or(100) as usize;
        let (raw, buffer_size) = match self.recent_output_lines(&terminal_id, lines) {
            Ok(output) => output,
            Err(e) => return Ok(e),
        };
        let output = match p.format.as_deref() {
            Some("text") => super::helpers::strip_ansi(&raw),
            _ => raw,
        };
        Ok(json_result(&json!({
            "output": output,
            "lines": output.lines().count(),
            "bufferSize": buffer_size,
        })))
    }

    /// Focus a terminal by terminal_id, pane_ref, or 1-based spatial pane_number.
    /// 퀵 터미널은 복사한 quick-<UUID> 전체를 terminal_id로 지정하면 다시 표시한다.
    /// Switches workspace and shows its stacked layer when needed; waits for PTY readiness.
    #[tool]
    async fn focus_terminal(
        &self,
        Parameters(p): Parameters<TerminalTargetParam>,
    ) -> Result<CallToolResult, ErrorData> {
        let terminal_id = match self
            .resolve_terminal_id(
                p.terminal_id.as_deref(),
                p.pane_ref.as_deref(),
                p.pane_number,
                p.workspace_id.as_deref(),
            )
            .await
        {
            Ok(id) => id,
            Err(e) => return Ok(e),
        };
        self.bridge(
            "action",
            "terminals",
            "setFocus",
            json!({ "id": terminal_id }),
        )
        .await
    }

    /// Dev-only: scroll a live xterm viewport without sending input to its PTY.
    /// Negative lines move into scrollback; positive lines move toward the bottom.
    #[tool]
    async fn scroll_terminal(
        &self,
        Parameters(p): Parameters<ScrollTerminalParam>,
    ) -> Result<CallToolResult, ErrorData> {
        self.bridge(
            "action",
            "terminals",
            "scroll",
            json!({ "id": p.terminal_id, "lines": p.lines }),
        )
        .await
    }

    /// Dev-only: inspect xterm's live, reflowed line model.
    /// Returns text and `isWrapped` for each row, independent of WebGL rendering.
    #[tool]
    async fn dump_terminal_buffer(
        &self,
        Parameters(p): Parameters<DumpTerminalBufferParam>,
    ) -> Result<CallToolResult, ErrorData> {
        self.bridge(
            "query",
            "terminals",
            "dumpBuffer",
            json!({ "id": p.terminal_id, "limit": p.limit.unwrap_or(300) }),
        )
        .await
    }

    /// Get backend activity as {states: {terminalId: {activity: {type, name?}}}}.
    /// type is unknown, shell, running, or interactiveApp (with app name).
    #[tool]
    async fn get_terminal_states(&self) -> Result<CallToolResult, ErrorData> {
        let states = match crate::activity::detect_all_terminal_states(&self.state.app_state) {
            Ok(states) => states,
            Err(error) => {
                return Ok(CallToolResult::error(vec![Content::text(
                    error.to_string(),
                )]));
            }
        };
        Ok(json_result(&json!({ "states": states })))
    }

    /// Execute a command in a terminal and return the output. Atomic operation:
    /// verifies the terminal is at a shell prompt, sends the command, waits for
    /// completion (prompt returns), and captures output produced since the write
    /// (shell echo/prompt may be included), with exit_code and duration_ms.
    /// Only works on terminals at a shell prompt (not TUI apps or running commands).
    /// A timeout does not stop the command. Errors with written=true indicate input
    /// was already sent; inspect terminal state/output before retrying.
    /// Note: `exit_code` relies on OSC 133;D shell integration and may be `null`
    /// if the shell doesn't support it, or briefly stale during rapid successive calls.
    #[tool]
    async fn execute_command(
        &self,
        Parameters(p): Parameters<ExecuteCommandParam>,
    ) -> Result<CallToolResult, ErrorData> {
        // Reject commands containing CR/LF to prevent multi-command injection
        if p.command.contains('\r') || p.command.contains('\n') {
            return Ok(CallToolResult::error(vec![Content::text(
                "Command must not contain CR or LF characters (use separate execute_command calls for multiple commands)",
            )]));
        }

        let timeout_ms = p.timeout_ms.unwrap_or(10_000).min(60_000);
        let strip = matches!(p.format.as_deref(), Some("text"));

        // Reject unknown/closed terminals before creating a lock entry so the
        // process-global exec_locks table can't grow from invalid ids (#427).
        let terminal_exists = match self.terminal_exists(&p.terminal_id) {
            Ok(exists) => exists,
            Err(error) => return Ok(error),
        };
        if !terminal_exists {
            return Ok(CallToolResult::error(vec![Content::text(format!(
                "Terminal '{}' not found",
                p.terminal_id
            ))]));
        }

        // Acquire per-terminal lock to serialize concurrent execute_command calls
        let ticket = match self.terminal_exec_lock(&p.terminal_id).await {
            Ok(ticket) => ticket,
            Err(error) => return Ok(error),
        };
        let _guard = ticket.lock.lock().await;

        // 1-2. Revalidate the strict activity authorities after acquiring the
        // per-terminal exec lock, then write command + CR. This is the final
        // pre-side-effect gate: the earlier existence check may have raced a
        // poisoned activity/PTY registry while this call awaited the lock.
        let cmd = format!("{}\r", p.command);
        let (before_seq, bytes_written) = match Self::execute_command_prewrite_and_write_from_state(
            &self.state.app_state,
            &p.terminal_id,
            ticket.generation,
            cmd.as_bytes(),
        ) {
            Ok(outcome) => outcome,
            Err(error) => {
                match Self::generation_is_current_in(
                    &self.state.app_state,
                    &p.terminal_id,
                    ticket.generation,
                ) {
                    Ok(false) => self.remove_terminal_lock(&p.terminal_id, &ticket.lock),
                    Ok(true) => {}
                    Err(generation_error) => {
                        tracing::warn!(terminal_id = %p.terminal_id, error = ?generation_error, "failed to verify terminal generation after execute error");
                    }
                }
                return Ok(error);
            }
        };
        let committed_write = json!({
            "written": true,
            "bytes": bytes_written,
            "bytesWritten": bytes_written,
            "terminalId": p.terminal_id,
        });

        // 3. Poll until prompt returns or timeout
        let start = std::time::Instant::now();
        let timeout = std::time::Duration::from_millis(timeout_ms);
        // Small initial delay to let the shell process the command
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;

        loop {
            if start.elapsed() > timeout {
                return Ok(Self::capture_failed_after_write(
                    &committed_write,
                    &p.terminal_id,
                    format!("Command timed out after {timeout_ms}ms"),
                ));
            }

            let at_prompt = {
                let buffers = match self.state.app_state.output_buffers.lock_or_err() {
                    Ok(buffers) => buffers,
                    Err(error) => {
                        return Ok(Self::capture_failed_after_write(
                            &committed_write,
                            &p.terminal_id,
                            error,
                        ))
                    }
                };
                let Some(buffer) = buffers.get(&p.terminal_id) else {
                    return Ok(Self::capture_failed_after_write(
                        &committed_write,
                        &p.terminal_id,
                        "authoritative output ring disappeared while command was running",
                    ));
                };
                if let Err(error) = buffer.write_seq() {
                    return Ok(Self::capture_failed_after_write(
                        &committed_write,
                        &p.terminal_id,
                        error,
                    ));
                }
                crate::activity::is_terminal_at_prompt_from_buffer(Some(buffer))
            };

            if at_prompt {
                break;
            }

            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        }

        let duration_ms = start.elapsed().as_millis() as u64;

        // 4. Read output using sequence number (immune to ring buffer wrap)
        let output = {
            let buffers = match self.state.app_state.output_buffers.lock_or_err() {
                Ok(buffers) => buffers,
                Err(error) => {
                    return Ok(Self::capture_failed_after_write(
                        &committed_write,
                        &p.terminal_id,
                        error,
                    ))
                }
            };
            match buffers.get(&p.terminal_id) {
                Some(buf) => match buf.bytes_since(before_seq) {
                    Ok(bytes) => bytes,
                    Err(error) => {
                        return Ok(Self::capture_failed_after_write(
                            &committed_write,
                            &p.terminal_id,
                            error,
                        ));
                    }
                },
                None => {
                    return Ok(Self::capture_failed_after_write(
                        &committed_write,
                        &p.terminal_id,
                        "authoritative output ring disappeared before command capture",
                    ))
                }
            }
        };

        let raw_output = String::from_utf8_lossy(&output).to_string();
        let final_output = if strip {
            super::helpers::strip_ansi(&raw_output)
        } else {
            raw_output
        };

        // 5. Try to get exit code from terminal session
        let exit_code = {
            let terminals = match self.state.app_state.terminals.lock_or_err() {
                Ok(terminals) => terminals,
                Err(error) => {
                    return Ok(Self::capture_failed_after_write(
                        &committed_write,
                        &p.terminal_id,
                        error,
                    ))
                }
            };
            terminals
                .get(&p.terminal_id)
                .and_then(|session| session.last_exit_code)
        };

        Ok(json_result(&json!({
            "output": final_output,
            "exit_code": exit_code,
            "duration_ms": duration_ms,
        })))
    }

    // ── Workspace (4) ──

    /// List workspaces. Pass summary=true for compact output (id, name, paneCount, isActive,
    /// hidden). paneCount counts stacked layers, not pane slots. hidden=true marks workspaces
    /// the user hid from the selector list; pendingWorkspaceCloses lists closes still restorable.
    #[tool]
    async fn list_workspaces(
        &self,
        Parameters(p): Parameters<ListWorkspacesParam>,
    ) -> Result<CallToolResult, ErrorData> {
        self.bridge_transform("query", "workspaces", "list", json!({}), |data| {
            if !p.summary.unwrap_or(false) || data.get("workspaces").is_none() {
                return Ok(());
            }
            let mut summary = workspace_list_summary(data);
            summary["workspaceSummaries"] = summary["workspaces"].clone();
            *data = summary;
            Ok(())
        })
        .await
    }

    /// Get the currently active workspace with full pane details, terminal activity states,
    /// and focusedPaneIndex — a single call for complete workspace context.
    /// panes has one entry per stacked layer; paneIndex is the 0-based slot index.
    /// paneNumber is a 1-based spatial locator. Use layer id for stack operations.
    #[tool]
    async fn get_active_workspace(&self) -> Result<CallToolResult, ErrorData> {
        self.bridge_transform("query", "workspaces", "getActive", json!({}), |data| {
            if let Some(panes) = data
                .get_mut("workspace")
                .and_then(|ws| ws.get_mut("panes"))
                .and_then(|v| v.as_array_mut())
            {
                Self::enrich_with_activity(
                    &self.state.app_state,
                    panes,
                    "terminalId",
                    "terminalActivity",
                )?;
            }
            Ok(())
        })
        .await
    }

    /// Switch to a different workspace by ID or name.
    #[tool]
    async fn switch_workspace(
        &self,
        Parameters(p): Parameters<SwitchWorkspaceParam>,
    ) -> Result<CallToolResult, ErrorData> {
        let ws_id =
            if let Some(id) = p.workspace_id {
                id
            } else if let Some(name) = p.name {
                // Resolve name to ID via list
                let data = match self
                    .bridge_raw("query", "workspaces", "list", json!({}))
                    .await
                {
                    Ok(d) => d,
                    Err(e) => return Ok(e),
                };
                let name_lower = name.to_lowercase();
                let all_matches: Vec<&Value> = data
                    .get("workspaces")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter(|ws| {
                                ws.get("name")
                                    .and_then(|n| n.as_str())
                                    .map(|n| n.to_lowercase() == name_lower)
                                    .unwrap_or(false)
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                match all_matches.len() {
                    0 => {
                        return Ok(CallToolResult::error(vec![Content::text(format!(
                            "Workspace '{}' not found",
                            name
                        ))]))
                    }
                    1 => all_matches[0]
                        .get("id")
                        .and_then(|v| v.as_str())
                        .unwrap_or_default()
                        .to_string(),
                    n => {
                        let exact = all_matches
                            .iter()
                            .find(|ws| ws.get("name").and_then(|v| v.as_str()) == Some(&name));
                        let chosen = exact.unwrap_or(&all_matches[0]);
                        let id = chosen
                            .get("id")
                            .and_then(|v| v.as_str())
                            .unwrap_or_default()
                            .to_string();
                        tracing::warn!(
                        "switch_workspace: {} workspaces match '{}' (case-insensitive), using '{}'",
                        n, name, id
                    );
                        id
                    }
                }
            } else {
                return Ok(CallToolResult::error(vec![Content::text(
                    "Either workspace_id or name is required",
                )]));
            };

        self.bridge(
            "action",
            "workspaces",
            "switchActive",
            json!({ "id": ws_id }),
        )
        .await
    }

    /// Create a new workspace, optionally from a layout template. Returns the new workspace's id, name, and pane count.
    /// The user stays where they are (ADR-0324); call switch_workspace to go there.
    #[tool]
    async fn create_workspace(
        &self,
        Parameters(p): Parameters<CreateWorkspaceParam>,
    ) -> Result<CallToolResult, ErrorData> {
        let mut params = json!({ "name": p.name });
        if let Some(layout_id) = p.layout_id {
            params["layoutId"] = json!(layout_id);
        }
        if let Some(cwd) = p.cwd {
            params["cwd"] = json!(cwd);
        }
        self.bridge("action", "workspaces", "add", params).await
    }

    /// Delete a workspace by ID immediately, with no undo. Cannot delete the last workspace.
    /// Prefer close_workspace when the user should be able to restore it.
    #[tool]
    async fn delete_workspace(
        &self,
        Parameters(p): Parameters<WorkspaceIdParam>,
    ) -> Result<CallToolResult, ErrorData> {
        self.bridge(
            "action",
            "workspaces",
            "remove",
            json!({ "id": p.workspace_id }),
        )
        .await
    }

    /// Close a workspace like the user's close button: it disappears now and is removed after a
    /// 5 second host-owned grace, during which restore_workspace_close (or the desktop toast)
    /// brings it back unchanged. Works for hidden workspaces without showing or opening them;
    /// a restored hidden workspace stays hidden. The last visible workspace cannot be closed.
    #[tool]
    async fn close_workspace(
        &self,
        Parameters(p): Parameters<WorkspaceIdParam>,
    ) -> Result<CallToolResult, ErrorData> {
        self.workspace_close_action("requestClose", p.workspace_id)
            .await
    }

    /// Cancel a pending close_workspace within its grace period. Fails if it already expired.
    #[tool]
    async fn restore_workspace_close(
        &self,
        Parameters(p): Parameters<WorkspaceIdParam>,
    ) -> Result<CallToolResult, ErrorData> {
        self.workspace_close_action("restoreClose", p.workspace_id)
            .await
    }

    /// Rename a workspace.
    #[tool]
    async fn rename_workspace(
        &self,
        Parameters(p): Parameters<RenameWorkspaceParam>,
    ) -> Result<CallToolResult, ErrorData> {
        self.bridge(
            "action",
            "workspaces",
            "rename",
            json!({ "id": p.workspace_id, "name": p.name }),
        )
        .await
    }

    /// List available layout templates for create_workspace.
    #[tool]
    async fn list_layouts(&self) -> Result<CallToolResult, ErrorData> {
        self.bridge("query", "layouts", "list", json!({})).await
    }

    // ── Grid/Pane ──

    /// Inspect the grid of workspace_id without navigating (omitted: current workspace).
    /// Focus fields always describe the real human focus: editMode, focusedPaneIndex, activeWorkspaceId, and the
    /// focus pair focusedDock/focusedTerminalId (focus lives on the grid axis or
    /// the dock axis; focusedTerminalId is the resolved winner, null if neither).
    #[tool]
    async fn get_grid_state(
        &self,
        Parameters(p): Parameters<WorkspaceScopeParam>,
    ) -> Result<CallToolResult, ErrorData> {
        self.bridge(
            "query",
            "grid",
            "getState",
            json!({"workspaceId": p.workspace_id}),
        )
        .await
    }

    /// Dev-only: enable or disable grid edit mode for automated layout tests.
    #[tool]
    async fn set_edit_mode(
        &self,
        Parameters(p): Parameters<SetEditModeParam>,
    ) -> Result<CallToolResult, ErrorData> {
        self.bridge(
            "action",
            "grid",
            "setEditMode",
            json!({ "enabled": p.enabled }),
        )
        .await
    }

    /// Explicitly navigate to a pane by stable pane_id or workspace_id + pane_index.
    /// Never use this or switch_workspace to prepare background work.
    /// Get indices from get_active_workspace; terminal pane_number is a different locator.
    #[tool]
    async fn focus_pane(
        &self,
        Parameters(p): Parameters<PaneIndexParam>,
    ) -> Result<CallToolResult, ErrorData> {
        self.bridge(
            "action",
            "grid",
            "focusPane",
            json!({ "index": p.pane_index, "paneId": p.pane_id, "workspaceId": p.workspace_id }),
        )
        .await
    }

    /// Dev-only: simulate pane hover state for screenshot/UI verification.
    /// Pass no pane_index (or null) to clear automation hover.
    #[tool]
    async fn simulate_hover(
        &self,
        Parameters(p): Parameters<SimulateHoverParam>,
    ) -> Result<CallToolResult, ErrorData> {
        self.bridge(
            "action",
            "grid",
            "simulateHover",
            json!({ "index": p.pane_index }),
        )
        .await
    }

    /// Split a pane in any workspace by pane_id or workspace_id + pane_index.
    /// Never switch_workspace before creating, inspecting, writing or removing panes.
    /// Keyboard focus stays on the pane the user had focused (ADR-0324).
    /// The response includes a `ready` field: when false, the terminal is allocated but
    /// its PTY is still starting. `write_to_terminal` waits automatically without
    /// navigation. Only use `focus_terminal` when the user requests a focus change.
    #[tool]
    async fn split_pane(
        &self,
        Parameters(p): Parameters<SplitPaneParam>,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let mut params = json!({ "paneIndex": p.pane_index, "paneId": p.pane_id, "workspaceId": p.workspace_id, "direction": p.direction.to_string() });
        if let Some(profile) = p.profile {
            params["profile"] = json!(profile);
        }
        if let Some(cwd) = p.cwd {
            params["cwd"] = json!(cwd);
        }
        self.create_bridge_pane("split", params, context).await
    }

    /// Stack a background layer in any workspace (pane_id or workspace_id + pane_index).
    /// Never switch_workspace first. Preserves its size,
    /// displayed layer and keyboard focus throughout creation. Defaults to a
    /// TerminalView starting in the slot's active-layer CWD, ready for input without
    /// being displayed. write_to_terminal waits for readiness without navigation. Response is like
    /// split_pane (`stacked`, `newPane` with `ready`, `layerIndex`, `layerCount`) but
    /// without the rect or totalPanes. Switch layers with activate_pane_layer.
    #[tool]
    async fn stack_pane(
        &self,
        Parameters(p): Parameters<StackPaneParam>,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let mut params = json!({ "paneIndex": p.pane_index, "paneId": p.pane_id, "workspaceId": p.workspace_id });
        if let Some(view_type) = p.view_type {
            params["viewType"] = json!(view_type);
        }
        if let Some(profile) = p.profile {
            params["profile"] = json!(profile);
        }
        if let Some(cwd) = p.cwd {
            params["cwd"] = json!(cwd);
        }
        self.create_bridge_pane("stack", params, context).await
    }

    /// Show one stacked layer of its pane slot (ADR-0297), by layer_id or terminal_id.
    /// Always preserves workspace and keyboard focus. Replacing the focused input
    /// layer is rejected. To navigate, call the separate focus_terminal tool,
    /// which reveals the target layer and focuses it; background writes never need activation.
    #[tool]
    async fn activate_pane_layer(
        &self,
        Parameters(p): Parameters<ActivatePaneLayerParam>,
    ) -> Result<CallToolResult, ErrorData> {
        if p.layer_id.is_none() == p.terminal_id.is_none() {
            return Ok(CallToolResult::error(vec![Content::text(
                "Provide exactly one of layer_id or terminal_id",
            )]));
        }
        let mut params = json!({});
        if let Some(layer_id) = p.layer_id {
            params["layerId"] = json!(layer_id);
        }
        if let Some(terminal_id) = p.terminal_id {
            params["terminalId"] = json!(terminal_id);
        }
        self.bridge_transform("action", "panes", "activateLayer", params, |data| {
            if data.get("success").and_then(Value::as_bool) == Some(false) {
                return Err(CallToolResult::error(vec![Content::text(
                    data.get("error")
                        .and_then(Value::as_str)
                        .unwrap_or("Layer activation failed")
                        .to_string(),
                )]));
            }
            Ok(())
        })
        .await
    }

    /// Move a stacked layer (ADR-0298), like dragging a stack tab: onto its own slot
    /// it reorders (`index`), onto another slot of its owning workspace it joins that
    /// stack and is shown there. A slot left empty is removed and its space
    /// redistributed. Keyboard focus does not move. Single-layer panes are layers too,
    /// so this also stacks one pane onto another.
    #[tool]
    async fn move_pane_layer(
        &self,
        Parameters(p): Parameters<MovePaneLayerParam>,
    ) -> Result<CallToolResult, ErrorData> {
        let mut params = match layer_target_json(p.layer_id, p.terminal_id) {
            Ok(params) => params,
            Err(result) => return Ok(result),
        };
        params["targetPaneIndex"] = json!(p.target_pane_index);
        if let Some(index) = p.index {
            params["index"] = json!(index);
        }
        params["workspaceId"] = json!(p.workspace_id);
        self.bridge("action", "panes", "moveLayer", params).await
    }

    /// Pull a stacked layer out into its own pane slot (ADR-0298), splitting its
    /// current slot like split_pane. Fails when the layer's slot has only one layer.
    #[tool]
    async fn extract_pane_layer(
        &self,
        Parameters(p): Parameters<ExtractPaneLayerParam>,
    ) -> Result<CallToolResult, ErrorData> {
        let mut params = match layer_target_json(p.layer_id, p.terminal_id) {
            Ok(params) => params,
            Err(result) => return Ok(result),
        };
        params["direction"] = json!(p.direction.to_string());
        params["workspaceId"] = json!(p.workspace_id);
        self.bridge("action", "panes", "extractLayer", params).await
    }

    /// Stack every layer of pane slot source_index onto slot target_index and remove
    /// the source slot (ADR-0298), like dropping a control bar on a pane's stack band.
    /// The source's shown layer becomes the target's shown layer.
    #[tool]
    async fn merge_panes(
        &self,
        Parameters(p): Parameters<MergePanesParam>,
    ) -> Result<CallToolResult, ErrorData> {
        self.bridge(
            "action",
            "panes",
            "merge",
            json!({ "workspaceId": p.workspace_id, "sourceIndex": p.source_index, "targetIndex": p.target_index }),
        )
        .await
    }

    /// Move a whole pane slot (every stacked layer) from the selected source workspace to
    /// another workspace (ADR-0298), or pass layer_id to move only one tab. The
    /// target's largest pane is split for placement=into. before/after creates a new
    /// workspace containing only the moved slot. A last slot leaves an EmptyView.
    #[tool]
    async fn move_pane_to_workspace(
        &self,
        Parameters(p): Parameters<MovePaneToWorkspaceParam>,
    ) -> Result<CallToolResult, ErrorData> {
        self.bridge(
            "action",
            "panes",
            "moveToWorkspace",
            json!({ "paneIndex": p.pane_index, "paneId": p.pane_id, "sourceWorkspaceId": p.source_workspace_id, "workspaceId": p.workspace_id, "placement": p.placement, "layerId": p.layer_id }),
        )
        .await
    }

    /// Remove a pane directly in any workspace by pane_id or workspace_id + pane_index.
    /// Never switch_workspace for cleanup. In a stacked slot (ADR-0297)
    /// this closes one layer — `layer_id`, or the active layer — and the slot stays;
    /// closing the last layer removes the slot and remaining panes redistribute space.
    #[tool]
    async fn remove_pane(
        &self,
        Parameters(p): Parameters<RemovePaneParam>,
    ) -> Result<CallToolResult, ErrorData> {
        let mut params = json!({ "paneIndex": p.pane_index, "paneId": p.pane_id, "workspaceId": p.workspace_id });
        if let Some(layer_id) = p.layer_id {
            params["layerId"] = json!(layer_id);
        }
        self.bridge("action", "panes", "remove", params).await
    }

    /// Resize a pane by adjusting its width and/or height by a delta value.
    /// dw/dh use normalized workspace units (0.1 requests 10 percentage points).
    /// Moves a shared boundary with neighbors; fails if the axis has no movable boundary.
    /// Provide at least one of dw or dh; the actual movement preserves minimum pane sizes.
    #[tool]
    async fn resize_pane(
        &self,
        Parameters(p): Parameters<ResizePaneParam>,
    ) -> Result<CallToolResult, ErrorData> {
        if p.dw.is_none() && p.dh.is_none() {
            return Ok(CallToolResult::error(vec![Content::text(
                "At least one of dw or dh must be provided",
            )]));
        }
        let mut delta = json!({});
        if let Some(dw) = p.dw {
            let dw = dw.clamp(-1.0, 1.0);
            delta["w"] = json!(dw);
        }
        if let Some(dh) = p.dh {
            let dh = dh.clamp(-1.0, 1.0);
            delta["h"] = json!(dh);
        }
        self.bridge(
            "action",
            "panes",
            "resize",
            json!({ "paneIndex": p.pane_index, "paneId": p.pane_id, "workspaceId": p.workspace_id, "delta": delta }),
        )
        .await
    }

    /// Swap two pane positions in workspace_id (omitted: current workspace), without navigation.
    #[tool]
    async fn swap_panes(
        &self,
        Parameters(p): Parameters<SwapPanesParam>,
    ) -> Result<CallToolResult, ErrorData> {
        self.bridge(
            "action",
            "panes",
            "swap",
            json!({ "workspaceId": p.workspace_id, "sourceIndex": p.source_index, "targetIndex": p.target_index }),
        )
        .await
    }

    /// Dev-only: set a pane's view config directly through the frontend bridge.
    #[tool]
    async fn set_pane_view(
        &self,
        Parameters(p): Parameters<SetPaneViewParam>,
    ) -> Result<CallToolResult, ErrorData> {
        let view = match Self::require_object_param(p.view, "view") {
            Ok(view) => view,
            Err(err) => return Ok(err),
        };
        if view
            .get("type")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .is_empty()
        {
            return Ok(CallToolResult::error(vec![Content::text(
                "'view.type' is required and must be a non-empty string",
            )]));
        }
        self.bridge(
            "action",
            "panes",
            "setView",
            json!({ "paneIndex": p.pane_index, "paneId": p.pane_id, "workspaceId": p.workspace_id, "view": view }),
        )
        .await
    }

    // ── Utility (3) ──

    /// Capture the current laymux screen and return a PNG image to the agent for inspection.
    /// Pass a 0-based pane_index for one pane; omit for the full IDE.
    /// To display an existing image to the user, use open_file_viewer (path) or show_image (base64).
    #[tool]
    async fn take_screenshot(
        &self,
        Parameters(p): Parameters<ScreenshotParam>,
    ) -> Result<CallToolResult, ErrorData> {
        let params = match p.pane_index {
            Some(idx) => json!({ "paneIndex": idx }),
            None => json!({}),
        };
        let data = match self
            .bridge_raw("action", "screenshot", "capture", params)
            .await
        {
            Ok(d) => d,
            Err(e) => return Ok(e),
        };

        let Some(data_url) = data.get("dataUrl").and_then(|v| v.as_str()) else {
            return Ok(CallToolResult::error(vec![Content::text(
                "No dataUrl in screenshot response",
            )]));
        };

        let base64_data = data_url
            .strip_prefix("data:image/png;base64,")
            .unwrap_or(data_url);

        Ok(CallToolResult::success(vec![Content::image(
            base64_data,
            "image/png",
        )]))
    }

    /// List notifications. Supports filtering by workspace, terminal, read status, and limit.
    #[tool]
    async fn list_notifications(
        &self,
        Parameters(p): Parameters<ListNotificationsParam>,
    ) -> Result<CallToolResult, ErrorData> {
        self.bridge_transform("query", "notifications", "list", json!({}), |data| {
            if let Some(notifications) =
                data.get_mut("notifications").and_then(|v| v.as_array_mut())
            {
                if let Some(ref ws_id) = p.workspace_id {
                    notifications
                        .retain(|n| n.get("workspaceId").and_then(|v| v.as_str()) == Some(ws_id));
                }
                if let Some(ref t_id) = p.terminal_id {
                    notifications
                        .retain(|n| n.get("terminalId").and_then(|v| v.as_str()) == Some(t_id));
                }
                if p.unread_only.unwrap_or(false) {
                    notifications.retain(|n| n.get("readAt").and_then(|v| v.as_u64()).is_none());
                }
                notifications.sort_by(|a, b| {
                    let ts_a = a.get("createdAt").and_then(|v| v.as_f64()).unwrap_or(0.0);
                    let ts_b = b.get("createdAt").and_then(|v| v.as_f64()).unwrap_or(0.0);
                    ts_b.partial_cmp(&ts_a).unwrap_or(std::cmp::Ordering::Equal)
                });
                if let Some(limit) = p.limit {
                    notifications.truncate(limit as usize);
                }
            }
            Ok(())
        })
        .await
    }

    /// Clear notifications by ID list or before a timestamp.
    /// Provide exactly one of `ids` or `before`. When using `before`, set
    /// `read_only=true` to preserve older unread notifications. Returns the
    /// number of notifications actually cleared.
    #[tool]
    async fn clear_notifications(
        &self,
        Parameters(p): Parameters<ClearNotificationsParam>,
    ) -> Result<CallToolResult, ErrorData> {
        let has_ids = p.ids.is_some();
        let has_before = p.before.is_some();
        if has_ids == has_before {
            return Ok(CallToolResult::error(vec![Content::text(
                "Provide exactly one of 'ids' or 'before'",
            )]));
        }
        let ids_count = p.ids.as_ref().map(|v| v.len());
        let before = p.before;
        let read_only = p.read_only.unwrap_or(false);

        let mut params = json!({});
        if let Some(ids) = p.ids {
            params["ids"] = json!(ids);
        }
        if let Some(before) = p.before {
            params["before"] = json!(before);
        }
        if let Some(read_only) = p.read_only {
            params["readOnly"] = json!(read_only);
        }
        match self
            .bridge_raw("action", "notifications", "clear", params)
            .await
        {
            Ok(data) => {
                let cleared = data.get("cleared").and_then(|v| v.as_u64()).unwrap_or(0);
                tracing::info!(
                    cleared,
                    ids_count = ?ids_count,
                    before = ?before,
                    read_only,
                    "notifications.clear (MCP)"
                );
                Ok(json_result(&data))
            }
            Err(e) => Ok(e),
        }
    }

    /// Create a notification in the IDE. Omit workspace_id to use the terminal's
    /// workspace; omit both IDs for a workspace-level notification on the active workspace.
    #[tool]
    async fn send_notification(
        &self,
        Parameters(p): Parameters<SendNotificationParam>,
    ) -> Result<CallToolResult, ErrorData> {
        let terminal_id = p.terminal_id.unwrap_or_default();

        // Resolve workspace_id: if terminal_id is given but workspace_id is not,
        // look up the terminal's actual workspace instead of defaulting to active.
        let workspace_id = if let Some(id) = p.workspace_id {
            id
        } else if !terminal_id.is_empty() {
            match self.terminal_workspace_id(&terminal_id).await {
                Ok(id) => id,
                Err(e) => return Ok(e),
            }
        } else {
            // No terminal, no workspace — use active workspace
            let data = match self
                .bridge_raw("query", "grid", "getState", json!({}))
                .await
            {
                Ok(d) => d,
                Err(_) => {
                    return Ok(CallToolResult::error(vec![Content::text(
                        "Failed to resolve active workspace",
                    )]));
                }
            };
            match data.get("activeWorkspaceId").and_then(|v| v.as_str()) {
                Some(id) => id.to_string(),
                None => {
                    return Ok(CallToolResult::error(vec![Content::text(
                        "Failed to resolve active workspace",
                    )]));
                }
            }
        };

        let level = p
            .level
            .map(|level| level.to_string())
            .unwrap_or_else(|| "info".to_string());
        let message = p.message;
        let mut params = json!({
            "terminalId": terminal_id,
            "workspaceId": workspace_id,
            "message": message,
            "level": level,
        });
        if terminal_id.is_empty() {
            params["terminalId"] = json!("");
        }
        self.bridge_transform("action", "notifications", "add", params, |data| {
            if data.get("notification").is_none()
                && data.get("added").and_then(|v| v.as_bool()) == Some(true)
            {
                *data = json!({
                    "added": true,
                    "notification": {
                        "id": Value::Null,
                        "terminalId": terminal_id,
                        "workspaceId": workspace_id,
                        "message": message,
                        "level": level,
                        "createdAt": Value::Null,
                        "readAt": Value::Null,
                    }
                });
            }
            Ok(())
        })
        .await
    }

    /// Search recent ANSI-stripped terminal output for a case-sensitive plain-text
    /// substring (not a regex). Returns matching lines with context and totalMatches.
    #[tool]
    async fn search_terminal_output(
        &self,
        Parameters(p): Parameters<SearchOutputParam>,
    ) -> Result<CallToolResult, ErrorData> {
        let context_lines = p.context_lines.unwrap_or(2);
        let max_results = p.max_results.unwrap_or(10);
        let max_lines = p.max_lines.unwrap_or(1000);

        // Copy raw data under lock, then release before expensive processing
        let (raw, _) = match self.recent_output_lines(&p.terminal_id, max_lines) {
            Ok(output) => output,
            Err(e) => return Ok(e),
        };

        let text = super::helpers::strip_ansi(&raw);
        let lines: Vec<&str> = text.lines().collect();

        let mut matches: Vec<Value> = Vec::new();
        let mut total_matches: usize = 0;
        for (i, line) in lines.iter().enumerate() {
            if line.contains(&p.pattern) {
                total_matches += 1;
                if matches.len() < max_results {
                    let start = i.saturating_sub(context_lines);
                    let end = (i + context_lines + 1).min(lines.len());
                    let context: Vec<&str> = lines[start..end].to_vec();
                    matches.push(json!({
                        "line": i + 1,
                        "match": line,
                        "context": context,
                    }));
                }
            }
        }

        Ok(json_result(&json!({
            "matches": matches,
            "totalMatches": total_matches,
            "returnedMatches": matches.len(),
            "pattern": p.pattern,
        })))
    }

    /// Send the same input to multiple terminals at once. Each terminal is
    /// written via the same path as `write_to_terminal`, so `enter` submits with
    /// the #314 paste-burst-safe body→CR delay and per-terminal serialization.
    #[tool]
    async fn broadcast_write(
        &self,
        Parameters(p): Parameters<BroadcastWriteParam>,
    ) -> Result<CallToolResult, ErrorData> {
        let mut written = Vec::new();
        let mut failed = Vec::new();

        for id in &p.terminal_ids {
            match self
                .write_input(id, &p.data, p.escape, p.enter, None, false)
                .await
            {
                Ok(_) => written.push(id.clone()),
                Err(error) => {
                    let detail = serde_json::to_string(&error.content)
                        .unwrap_or_else(|_| "terminal write failed".to_string());
                    failed.push(json!({ "id": id, "error": detail }));
                }
            }
        }

        Ok(json_result(&json!({
            "written": written,
            "failed": failed,
        })))
    }

    /// Read cached Claude Code usage — session and weekly limits with the
    /// percentage used and the raw reset text, one entry per monitored
    /// `CLAUDE_CONFIG_DIR`.
    ///
    /// Numbers come from Claude Code's own `/usage` panel, so they match what it
    /// reports rather than an estimate, but they are up to ten minutes old
    /// (`capturedAtMs`) and are meaningful only when `status.type` is `ready`.
    /// Reading never starts a probe: an empty list means no `UsageView` pane or
    /// `claudeUsage` widget is monitoring usage, not that usage is zero.
    #[tool]
    async fn get_claude_usage(&self) -> Result<CallToolResult, ErrorData> {
        let snapshots = match self.state.app_state.usage_probe.snapshots() {
            Ok(snapshots) => snapshots,
            Err(error) => {
                let message: String = error.to_string();
                return Ok(CallToolResult::error(vec![Content::text(message)]));
            }
        };
        let payload = super::handlers_backend::build_usage_payload(snapshots);
        Ok(json_result(&payload))
    }

    /// Cached Grok usage snapshots, one per monitored `GROK_HOME`.
    ///
    /// Reading never starts a probe: an empty list means no `GrokUsageView`
    /// pane or `grokUsage` widget is open, not that usage is zero.
    #[tool]
    async fn get_grok_usage(&self) -> Result<CallToolResult, ErrorData> {
        let snapshots = match self.state.app_state.grok_usage_probe.snapshots() {
            Ok(snapshots) => snapshots,
            Err(error) => {
                let message: String = error.to_string();
                return Ok(CallToolResult::error(vec![Content::text(message)]));
            }
        };
        let payload = super::handlers_backend::build_grok_usage_payload(snapshots);
        Ok(json_result(&payload))
    }

    /// List all memos stored in `cache/memo.json` as `{ key, content }` entries.
    /// Returns {memos: [{key, content}], count}, sorted by key. Missing/unreadable
    /// files yield an empty list; a poisoned memo gate returns an error.
    /// Pane memo keys use `memo-<paneId>` (e.g. `memo-pane-abc12345`). Use
    /// list_workspaces to find MemoView layer IDs; pass the exact returned key to read_memo.
    #[tool]
    async fn list_memos(&self) -> Result<CallToolResult, ErrorData> {
        let all = match crate::settings::load_all_memos() {
            Ok(all) => all,
            Err(error) => {
                return Ok(CallToolResult::error(vec![Content::text(error)]));
            }
        };
        let payload = super::handlers_backend::build_memos_list_payload(all);
        Ok(json_result(&payload))
    }

    /// Read the memo content stored under a specific key. Returns an error
    /// when the key is not present (use `list_memos` to discover keys).
    #[tool]
    async fn read_memo(
        &self,
        Parameters(p): Parameters<MemoKeyParam>,
    ) -> Result<CallToolResult, ErrorData> {
        let all = match crate::settings::load_all_memos() {
            Ok(all) => all,
            Err(error) => {
                return Ok(CallToolResult::error(vec![Content::text(error)]));
            }
        };
        Ok(read_memo_result_from_map(&all, &p.key))
    }

    /// List available terminal profiles (e.g. PowerShell, WSL, custom profiles).
    /// Returns all configured profiles from settings, enriched with runtime info from active terminals.
    #[tool]
    async fn list_profiles(&self) -> Result<CallToolResult, ErrorData> {
        // Get runtime info from active terminal sessions
        let mut runtime_info: std::collections::HashMap<String, String> =
            std::collections::HashMap::new();
        if let Ok(terms) = self.state.app_state.terminals.lock_or_err() {
            for session in terms.values() {
                let profile = &session.config.profile;
                if !runtime_info.contains_key(profile) {
                    let shell_type = session
                        .wsl_distro
                        .as_ref()
                        .map(|_| "bash")
                        .unwrap_or("unknown");
                    runtime_info.insert(profile.clone(), shell_type.to_string());
                }
            }
        }

        match self
            .bridge_raw("query", "profiles", "list", json!({}))
            .await
        {
            Ok(data) => {
                // Enrich configured profiles with runtime shell_type
                if let Some(profiles) = data.get("profiles").and_then(|v| v.as_array()) {
                    let enriched: Vec<Value> = profiles
                        .iter()
                        .map(|p| {
                            let name = p.get("name").and_then(|v| v.as_str()).unwrap_or("");
                            let mut profile = p.clone();
                            if let Some(shell_type) = runtime_info.get(name) {
                                profile["shellType"] = json!(shell_type);
                                profile["isRunning"] = json!(true);
                            } else {
                                profile["isRunning"] = json!(false);
                            }
                            profile
                        })
                        .collect();
                    Ok(json_result(&json!({
                        "profiles": enriched,
                        "defaultProfile": data.get("defaultProfile"),
                    })))
                } else {
                    Ok(json_result(&data))
                }
            }
            Err(_) => {
                // Fallback to runtime-only profiles if bridge unavailable
                let profiles: Vec<Value> = runtime_info
                    .iter()
                    .map(|(name, shell_type)| {
                        json!({
                            "name": name,
                            "shellType": shell_type,
                            "isRunning": true,
                        })
                    })
                    .collect();
                Ok(json_result(&json!({ "profiles": profiles })))
            }
        }
    }

    // ── Dev-only frontend controls ──

    /// Dev-only: set the app theme by theme ID.
    #[tool]
    async fn set_app_theme(
        &self,
        Parameters(p): Parameters<SetAppThemeParam>,
    ) -> Result<CallToolResult, ErrorData> {
        if p.theme_id.trim().is_empty() {
            return Ok(CallToolResult::error(vec![Content::text(
                "'theme_id' is required and must be non-empty",
            )]));
        }
        match apply_settings_patch(
            &self.state,
            BridgeOrigin::Mcp,
            &json!({ "appearance": { "themeId": p.theme_id } }),
            None,
        )
        .await
        {
            Ok(prepared) => Ok(json_result(
                &serde_json::to_value(prepared).unwrap_or_default(),
            )),
            Err(error_value) => Ok(Self::settings_bridge_error(error_value)),
        }
    }

    /// Dev-only: merge profile defaults into settings.profileDefaults.
    #[tool]
    async fn set_profile_defaults(
        &self,
        Parameters(p): Parameters<SetProfileDefaultsParam>,
    ) -> Result<CallToolResult, ErrorData> {
        let data = match Self::require_object_param(p.data, "data") {
            Ok(data) => data,
            Err(err) => return Ok(err),
        };
        match apply_settings_patch(
            &self.state,
            BridgeOrigin::Mcp,
            &json!({ "profileDefaults": data }),
            None,
        )
        .await
        {
            Ok(prepared) => Ok(json_result(
                &serde_json::to_value(prepared).unwrap_or_default(),
            )),
            Err(error_value) => Ok(Self::settings_bridge_error(error_value)),
        }
    }

    /// Dev-only: merge a partial profile object into settings.profiles[index].
    #[tool]
    async fn update_profile(
        &self,
        Parameters(p): Parameters<UpdateProfileParam>,
    ) -> Result<CallToolResult, ErrorData> {
        let data = match Self::require_object_param(p.data, "data") {
            Ok(data) => data,
            Err(err) => return Ok(err),
        };
        let index = match usize::try_from(p.index) {
            Ok(index) => index,
            Err(_) => {
                return Ok(CallToolResult::error(vec![Content::text(
                    "profile index is out of range",
                )]))
            }
        };
        match apply_profile_patch(&self.state, BridgeOrigin::Mcp, index, &data).await {
            Ok(prepared) => Ok(json_result(
                &serde_json::to_value(prepared).unwrap_or_default(),
            )),
            Err(error_value) => Ok(Self::settings_bridge_error(error_value)),
        }
    }

    /// Dev-only: open the settings modal.
    #[tool]
    async fn open_settings(&self) -> Result<CallToolResult, ErrorData> {
        self.bridge("action", "ui", "openSettings", json!({})).await
    }

    /// Dev-only: close the settings modal.
    #[tool]
    async fn close_settings(&self) -> Result<CallToolResult, ErrorData> {
        self.bridge("action", "ui", "closeSettings", json!({}))
            .await
    }

    /// Dev-only: toggle the settings modal.
    #[tool]
    async fn toggle_settings(&self) -> Result<CallToolResult, ErrorData> {
        self.bridge("action", "ui", "toggleSettings", json!({}))
            .await
    }

    /// Dev-only: navigate the settings modal to a specific section.
    #[tool]
    async fn navigate_settings(
        &self,
        Parameters(p): Parameters<NavigateSettingsParam>,
    ) -> Result<CallToolResult, ErrorData> {
        self.bridge(
            "action",
            "ui",
            "navigateSettings",
            json!({ "section": p.section.unwrap_or_else(|| "startup".to_string()) }),
        )
        .await
    }

    /// Dev-only: toggle the Remote Access modal.
    #[tool]
    async fn toggle_remote_access(&self) -> Result<CallToolResult, ErrorData> {
        self.bridge("action", "ui", "toggleRemoteAccess", json!({}))
            .await
    }

    /// Dev-only: open the Remote Access modal.
    #[tool]
    async fn open_remote_access(&self) -> Result<CallToolResult, ErrorData> {
        self.bridge("action", "ui", "openRemoteAccess", json!({}))
            .await
    }

    /// Dev-only: close the Remote Access modal.
    #[tool]
    async fn close_remote_access(&self) -> Result<CallToolResult, ErrorData> {
        self.bridge("action", "ui", "closeRemoteAccess", json!({}))
            .await
    }

    /// Dev-only: create an Android pairing session and return the QR payload
    /// text (`laymux://pair/v2?...`) so an emulator without a camera can be
    /// paired by injecting it as a deep link:
    /// `adb shell am start -a android.intent.action.VIEW -d "<payload>"`.
    /// The payload carries the pairing secret; the backing function refuses
    /// to run in release builds.
    #[tool]
    async fn create_android_pairing_payload(&self) -> Result<CallToolResult, ErrorData> {
        match crate::android_pairing::create_with_payload(self.state.app_state.clone()).await {
            Ok(qr) => Ok(CallToolResult::success(vec![Content::text(
                serde_json::to_string_pretty(&json!({
                    "payload": qr.pairing_payload(),
                    "status": qr.status,
                }))
                .unwrap_or_default(),
            )])),
            Err(error) => Ok(CallToolResult::error(vec![Content::text(
                error.to_string(),
            )])),
        }
    }

    /// Dev-only: toggle the notification panel.
    #[tool]
    async fn toggle_notification_panel(&self) -> Result<CallToolResult, ErrorData> {
        self.bridge("action", "ui", "toggleNotificationPanel", json!({}))
            .await
    }

    /// Dev-only: deterministically open or close the hidden-items shelf.
    #[tool]
    async fn set_hidden_items_open(
        &self,
        Parameters(p): Parameters<SetHiddenItemsOpenParam>,
    ) -> Result<CallToolResult, ErrorData> {
        self.bridge(
            "action",
            "ui",
            "setHiddenItemsOpen",
            json!({ "open": p.open }),
        )
        .await
    }

    /// Dev-only: toggle whether a workspace is hidden from the selector list.
    #[tool]
    async fn toggle_workspace_hidden(
        &self,
        Parameters(p): Parameters<ToggleWorkspaceHiddenParam>,
    ) -> Result<CallToolResult, ErrorData> {
        if p.workspace_id.trim().is_empty() {
            return Ok(CallToolResult::error(vec![Content::text(
                "'workspace_id' is required and must be non-empty",
            )]));
        }
        self.bridge(
            "action",
            "ui",
            "toggleWorkspaceHidden",
            json!({ "id": p.workspace_id }),
        )
        .await
    }

    /// Dev-only: toggle whether a pane summary is hidden from the selector list.
    #[tool]
    async fn toggle_pane_hidden(
        &self,
        Parameters(p): Parameters<TogglePaneHiddenParam>,
    ) -> Result<CallToolResult, ErrorData> {
        if p.pane_id.trim().is_empty() {
            return Ok(CallToolResult::error(vec![Content::text(
                "'pane_id' is required and must be non-empty",
            )]));
        }
        self.bridge(
            "action",
            "ui",
            "togglePaneHidden",
            json!({ "id": p.pane_id }),
        )
        .await
    }

    // ── File viewer ──

    /// 이미지·차트·파일을 "화면에 보여줘", "띄워줘" 요청 시 실제로 호출해 laymux 화면에 표시한다.
    /// Display a local image or file to the user on the laymux screen.
    /// Use when asked "show this image", "open the chart", "이미지를 화면에 보여줘",
    /// or to preview a generated file. For an existing file, call this with its
    /// absolute path (e.g. {"path":"C:/work/chart.png"}); no base64 conversion needed.
    /// Opens the shared File Explorer viewer for images, text, PDF, HTML/Markdown,
    /// and other supported files; configured extension viewers take precedence.
    /// new_window=true maximizes inside the existing app window; default is a floating overlay.
    /// Windows /home/... paths use the default WSL distro; an explicit WSL UNC path selects a distro.
    /// This opens the desktop viewer. Remote users see an unread dot on Files and tap it to open.
    /// Success acknowledges opening the viewer; file loading/rendering may still fail.
    /// For image bytes without a host file, use show_image. Inspecting an image with
    /// an agent-only image reader does not display it in laymux for the user.
    /// A display request requires this tool call; a chat path, Markdown image, or
    /// saying "displayed" is insufficient. Report opening only after a successful call.
    #[tool]
    async fn open_file_viewer(
        &self,
        Parameters(p): Parameters<OpenFileViewerParam>,
    ) -> Result<CallToolResult, ErrorData> {
        if p.path.trim().is_empty() {
            return Ok(CallToolResult::error(vec![Content::text(
                "'path' is required and must be non-empty",
            )]));
        }
        self.bridge(
            "action",
            "ui",
            "openFileViewer",
            json!({ "path": p.path, "newWindow": p.new_window }),
        )
        .await
    }

    /// 이미지 데이터만 있고 사용자가 "화면에 보여줘", "띄워줘" 요청하면 이 도구를 실제로 호출한다.
    /// Display image bytes to the user on the laymux screen ("이미지를 화면에 보여줘").
    /// Use for an in-memory/generated image or pasted screenshot without a file
    /// accessible to the laymux host. Pass base64 bytes or a data: URI in data;
    /// set mime_type for bare base64 that is not PNG. Saves a cache file and opens
    /// the desktop viewer; Remote users tap the Files unread dot to open it.
    /// For an existing host file, prefer open_file_viewer with its absolute path.
    /// new_window=true maximizes inside the existing app window; default is a floating overlay.
    /// This displays the image for the user; it does not return image content to the agent.
    /// A Markdown image or data: URI in chat does not open the laymux viewer.
    /// Report opening only after a successful show_image or open_file_viewer call.
    /// Success acknowledges opening the viewer; file loading/rendering may still fail.
    #[tool]
    async fn show_image(
        &self,
        Parameters(p): Parameters<ShowImageParam>,
    ) -> Result<CallToolResult, ErrorData> {
        if p.data.trim().is_empty() {
            return Ok(CallToolResult::error(vec![Content::text(
                "'data' is required and must be non-empty base64 image data",
            )]));
        }
        let path = match save_image_to_dir(&p.data, p.mime_type.as_deref(), &mcp_image_dir()) {
            Ok(path) => path,
            Err(e) => {
                tracing::warn!(error = %e, "show_image failed to save image");
                return Ok(CallToolResult::error(vec![Content::text(e.to_string())]));
            }
        };
        let path_str = path.to_string_lossy().to_string();
        self.bridge(
            "action",
            "ui",
            "openFileViewer",
            json!({ "path": path_str, "newWindow": p.new_window }),
        )
        .await
    }

    /// Close the file viewer overlay opened by `open_file_viewer` / `show_image`.
    /// No-op if the viewer is not open. Leave a requested preview open for the user;
    /// close it when asked or when finishing a temporary verification flow.
    #[tool]
    async fn close_file_viewer(&self) -> Result<CallToolResult, ErrorData> {
        self.bridge("action", "ui", "closeFileViewer", json!({}))
            .await
    }
}

// ── ServerHandler trait ───────────────────────────────────────────

#[tool_handler(router = self.tool_router)]
impl ServerHandler for McpHandler {
    fn get_info(&self) -> ServerInfo {
        // Enable both Tools (existing) and Resources (issue #202).
        // `enable_resources_subscribe` advertises server-side subscription
        // support so clients know they can call `resources/subscribe`.
        let caps = ServerCapabilities::builder()
            .enable_tools()
            .enable_resources()
            .enable_resources_subscribe()
            .enable_resources_list_changed()
            .build();

        ServerInfo::new(caps)
            .with_server_info(rmcp::model::Implementation::new(
                MCP_SERVER_NAME,
                env!("CARGO_PKG_VERSION"),
            ))
            .with_instructions(
                "Laymux IDE automation via MCP. \
                 Display images/files to the user, control terminals, workspaces and grid layout, and inspect screenshots.\n\n\
                 Background work must preserve the user's workspace and keyboard focus. \
                 Target panes with pane_id or workspace_id + pane_index; never switch_workspace \
                 to create, split, stack, inspect, write, rearrange or remove them. \
                 Use switch_workspace, focus_pane and focus_terminal only for user-requested navigation.\n\
                 요청받은 일회성 인증 작업(예: aws sso login)은 open_quick_terminal로 열 수 있다. \
                 기존 셸과 프로필을 확인한 뒤 반환된 terminalId를 write_to_terminal의 terminal_id로 사용한다.\n\n\
                 ## Show images and files to the user\n\
                 이미지·차트·파일을 '화면에 보여줘', '띄워줘' 요청하면 아래 표시 도구를 실제로 호출한다.\n\
                 When the user asks to show, display, open or preview an image/chart/file on screen \
                 (e.g. '이미지를 화면에 보여줘', '띄워줘', 'show me the chart'), you must call a laymux viewer tool \
                 before reporting that the image/file was opened or displayed:\n\
                 - Existing file accessible to the laymux host: open_file_viewer with its absolute path \
                 (e.g. {\"path\":\"C:/work/chart.png\"}). Prefer this for generated files too; no base64 conversion needed.\n\
                 - Image bytes without a host file: show_image with base64 data or a data: URI, and mime_type if needed.\n\
                 - new_window=true maximizes the viewer inside the current app window. Leave the preview open for the user.\n\
                 These tools display in the desktop laymux viewer. Remote users see a Files unread dot and tap Files to open. \
                 A path/link, Markdown image or data: URI in chat, an agent-only image inspection, \
                 or a text claim that it was displayed does not open the laymux viewer. \
                 Do not report a successful display without an actual successful viewer tool call. \
                 take_screenshot captures the current UI for agent inspection; it is not an image-display tool. \
                 Follow an explicitly requested destination or application.\n\n\
                 ## Self-identification\n\
                 Your terminal has the env var LX_TERMINAL_ID (e.g. \"terminal-pane-a1b2c3d4\"). \
                 Read it with `echo $LX_TERMINAL_ID` (bash/zsh) or `echo $env:LX_TERMINAL_ID` (PowerShell), \
                 then call `identify_caller` with that value to learn:\n\
                 - Which workspace you are in (id, name, whether it is active)\n\
                 - Your pane position in the grid (x, y, w, h as 0-1 normalized coordinates, pane index)\n\
                 - Neighboring panes (left, right, above, below) and their terminal IDs\n\
                 - Your terminal metadata (cwd, activity state)\n\n\
                 ## Other env vars\n\
                 - LX_AUTOMATION_PORT: The port this MCP server runs on\n\
                 - LX_GROUP_ID: Your sync group (terminals in the same group share CWD)\n\n\
                 ## Resources (issue #202)\n\
                 Subscribable read-only state is exposed as MCP Resources.\n\
                 Prefer these over the corresponding list_* tools to avoid polling:\n\
                 - workspace://active — currently active workspace with panes & activity\n\
                 - workspace://list   — workspace summaries\n\
                 - profile://list     — available terminal profiles\n\
                 - terminal://{id}    — single terminal state\n\
                 - terminal://{id}/output — recent terminal output (ANSI stripped, text)\n\
                 Call `resources/subscribe` on any URI to receive `notifications/resources/updated` \
                 when the backing state changes. Tools remain available for backward compatibility.\n\n\
                 ## Common workflows\n\
                 - Settings FIRST: get_settings_context. Use its defaultScope when the user omits a target; never infer PC from the agent OS or localhost. Explicit targets override the default. Recheck context before writes.\n\
                 - Change PC settings: describe_settings (section guide, then paths) → get_settings → validate_settings → update_settings with expected_revision → get_settings. Arrays replace the whole list; preserve other entries.\n\
                 - Change this Remote phone/browser: describe_remote_settings → get_remote_settings → validate_remote_settings → update_remote_settings with client_id and expected_revision. PC /remote is connection/security policy, not device display preferences.\n\
                 - Find yourself: echo $LX_TERMINAL_ID (or $env:LX_TERMINAL_ID in PowerShell) → identify_caller\n\
                 - Send command to adjacent pane: identify_caller → use neighbors.right.terminalId → write_to_terminal\n\
                 - Read another pane's output: list_terminals → read_terminal_output with target terminal_id\n\
                 - Message another LLM agent pane and get its result back: write_to_terminal with \
                 reply_to=$LX_TERMINAL_ID — a standardized footer tells the agent where to reply"
                    .to_string(),
            )
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        if !self.is_tool_visible(request.name.as_ref()) {
            return Err(Self::tool_not_found());
        }
        let tcc = ToolCallContext::new(self, request, context);
        self.tool_router.call(tcc).await
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        Ok(ListToolsResult {
            tools: self.visible_tools(),
            meta: None,
            next_cursor: None,
        })
    }

    fn get_tool(&self, name: &str) -> Option<Tool> {
        if !self.is_tool_visible(name) {
            return None;
        }
        self.tool_router.get(name).cloned()
    }

    // ── Resources (MCP issue #202) ──────────────────────────────

    async fn list_resources(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListResourcesResult, ErrorData> {
        let mut resources = static_resources();
        resources.extend(mcp_resources::dynamic_terminal_resources(
            &self.state.app_state,
        ));
        Ok(ListResourcesResult::with_all_items(resources))
    }

    async fn list_resource_templates(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListResourceTemplatesResult, ErrorData> {
        Ok(ListResourceTemplatesResult::with_all_items(
            resource_templates(),
        ))
    }

    async fn read_resource(
        &self,
        request: ReadResourceRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<ReadResourceResult, ErrorData> {
        self.read_resource_inner(&request.uri).await
    }

    async fn subscribe(
        &self,
        request: SubscribeRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<(), ErrorData> {
        // Validate the URI parses as a known scheme before accepting.
        if ResourceUri::parse(&request.uri).is_none() {
            return Err(resource_not_found(&request.uri));
        }
        if let Ok(mut reg) = self.subscriptions.lock_or_err() {
            reg.subscribe(&self.peer_id, &request.uri);
        }
        Ok(())
    }

    async fn unsubscribe(
        &self,
        request: UnsubscribeRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<(), ErrorData> {
        if let Ok(mut reg) = self.subscriptions.lock_or_err() {
            reg.unsubscribe(&self.peer_id, &request.uri);
        }
        Ok(())
    }

    async fn on_initialized(&self, context: NotificationContext<RoleServer>) {
        // Capture the peer handle so the Tauri→MCP bridge can push
        // `notifications/resources/updated` back to this client.
        if let Ok(mut reg) = self.subscriptions.lock_or_err() {
            reg.register_peer(self.peer_id.clone(), context.peer.clone());
        }
        tracing::info!(peer_id = %self.peer_id, "MCP client initialized; peer registered");
    }
}

// ── Helpers ───────────────────────────────────────────────────────

fn json_result(data: &Value) -> CallToolResult {
    let text = serde_json::to_string_pretty(data)
        .unwrap_or_else(|e| format!("{{\"error\": \"serialize failed: {e}\"}}"));
    CallToolResult::success(vec![Content::text(text)])
}

/// Map a MIME type to a sensible image file extension (no leading dot).
///
/// Only emits extensions the shared FileViewer classifier
/// (`commands::file_viewer::IMAGE_EXTENSIONS`) can actually render in the webview;
/// otherwise `read_file_for_viewer` would classify the saved file as text/binary
/// and the image would never display (see PR #289 review). Unknown/blank types
/// and non-webview-renderable formats (e.g. TIFF) fall back to "png" so the
/// viewer still attempts an image render rather than treating it as binary.
fn image_extension_for_mime(mime_type: &str) -> &'static str {
    match mime_type.trim().to_ascii_lowercase().as_str() {
        "image/png" => "png",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/bmp" => "bmp",
        "image/svg+xml" => "svg",
        "image/x-icon" | "image/vnd.microsoft.icon" => "ico",
        "image/avif" => "avif",
        _ => "png",
    }
}

/// Split a possible `data:` URI into `(mime_type, base64_payload)`.
/// For a bare base64 string (no `data:` prefix) returns `(None, input)`.
/// Only base64-encoded data URIs are supported; a non-base64 data URI yields an
/// error string.
fn parse_image_data_uri(raw: &str) -> Result<(Option<String>, &str), String> {
    let trimmed = raw.trim();
    let Some(rest) = trimmed.strip_prefix("data:") else {
        return Ok((None, trimmed));
    };
    // rest looks like: image/png;base64,AAAA  (mime portion may be empty)
    let Some((meta, payload)) = rest.split_once(',') else {
        return Err("Malformed data URI: missing ',' separator".to_string());
    };
    if !meta.split(';').any(|p| p.eq_ignore_ascii_case("base64")) {
        return Err("Only base64-encoded data URIs are supported".to_string());
    }
    let mime = meta
        .split(';')
        .next()
        .map(str::to_string)
        .filter(|m| !m.is_empty());
    Ok((mime, payload))
}

/// Decode a base64 image payload (bare or `data:` URI) and write it to a freshly
/// named file under `dir`. Returns the written file path. The MIME type from a
/// `data:` URI takes precedence over the caller-supplied `mime_type`.
///
/// Pure I/O helper shared by the `show_image` MCP tool and its tests; takes the
/// target directory explicitly so tests can write into a tempdir.
fn save_image_to_dir(
    data: &str,
    mime_type: Option<&str>,
    dir: &std::path::Path,
) -> Result<std::path::PathBuf, AppError> {
    use base64::Engine as _;

    let (uri_mime, payload) = parse_image_data_uri(data).map_err(AppError::Other)?;
    // Strip ALL ASCII whitespace, not just the ends: some data URIs wrap the
    // base64 payload across lines, which the STANDARD engine rejects (PR #289).
    let cleaned: String = payload
        .chars()
        .filter(|c| !c.is_ascii_whitespace())
        .collect();
    if cleaned.is_empty() {
        return Err(AppError::Other("'data' is empty".to_string()));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&cleaned)
        .map_err(|e| AppError::Other(format!("Invalid base64 image data: {e}")))?;
    if bytes.is_empty() {
        return Err(AppError::Other("Decoded image is empty".to_string()));
    }

    let effective_mime = uri_mime.as_deref().or(mime_type).unwrap_or("image/png");
    let ext = image_extension_for_mime(effective_mime);

    std::fs::create_dir_all(dir)?;
    let file_path = dir.join(format!("{MCP_IMAGE_PREFIX}{}.{ext}", uuid::Uuid::new_v4()));
    std::fs::write(&file_path, &bytes)?;
    Ok(file_path)
}

/// Resolve the directory where `show_image` writes temporary image files.
/// Uses laymux's cache dir (`<config>/cache/mcp-images`) when available, else the
/// OS temp dir, so the file is always on the host filesystem the viewer reads.
fn mcp_image_dir() -> std::path::PathBuf {
    crate::settings::cache_dir_path()
        .map(|c| c.join("mcp-images"))
        .unwrap_or_else(|| std::env::temp_dir().join("laymux-mcp-images"))
}

/// Filename prefix for files written by `show_image`. Used both for naming and
/// for the cleanup routine so only our own temp files are ever deleted.
const MCP_IMAGE_PREFIX: &str = "mcp-image-";

/// Delete `mcp-image-*` files older than `max_age_days` from `dir`.
///
/// `show_image` writes a fresh file per call with no overwrite, so without this
/// the directory grows unbounded (PR #289 review). The existing
/// `clipboard::cleanup_old_paste_images` only matches `.png`, but show_image
/// emits jpg/gif/webp/svg/etc., so we match on the `mcp-image-` filename prefix
/// instead of the extension. Returns the number of files removed.
///
/// Pure helper (takes the directory explicitly) so tests can use a tempdir.
fn cleanup_old_mcp_images(dir: &std::path::Path, max_age_days: u64) -> u32 {
    if !dir.exists() {
        return 0;
    }
    let max_age = std::time::Duration::from_secs(max_age_days * 24 * 60 * 60);
    let now = std::time::SystemTime::now();
    let mut removed = 0u32;

    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) => {
            // A persistent failure (e.g. permissions) would otherwise be silent;
            // log once so it's diagnosable, but don't treat cleanup as fatal.
            tracing::debug!(dir = %dir.display(), error = %e, "MCP image cleanup: read_dir failed");
            return 0;
        }
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let is_ours = path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.starts_with(MCP_IMAGE_PREFIX));
        if !is_ours {
            continue;
        }
        let Ok(modified) = entry.metadata().and_then(|m| m.modified()) else {
            continue;
        };
        let is_old = now
            .duration_since(modified)
            .map(|age| age > max_age)
            .unwrap_or(false);
        if is_old && std::fs::remove_file(&path).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// Startup hook: prune stale `show_image` temp files from the cache dir.
/// Thin wrapper over [`cleanup_old_mcp_images`] resolving the real directory.
pub(crate) fn cleanup_mcp_image_cache(max_age_days: u64) -> u32 {
    cleanup_old_mcp_images(&mcp_image_dir(), max_age_days)
}

fn read_memo_result_from_map(
    map: &std::collections::HashMap<String, String>,
    key: &str,
) -> CallToolResult {
    match super::handlers_backend::build_memo_get_response(map, key) {
        Some(json) => json_result(&json),
        None => CallToolResult::error(vec![Content::text(format!("Memo '{key}' not found"))]),
    }
}

/// Collapse a full workspaces/list response into a summary suitable for
/// `workspace://list`. Mirrors the behavior of `list_workspaces(summary=true)`
/// so MCP clients get a compact, cache-friendly payload.
pub(crate) fn workspace_list_summary(data: &Value) -> Value {
    let active_id = data.get("activeWorkspaceId").and_then(|v| v.as_str());
    let summary: Vec<Value> = data
        .get("workspaces")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .map(|ws| {
                    let ws_id = ws.get("id").and_then(|v| v.as_str());
                    json!({
                        "id": ws.get("id"),
                        "name": ws.get("name"),
                        "paneCount": ws
                            .get("panes")
                            .and_then(|p| p.as_array())
                            .map(|a| a.len()),
                        "isActive": active_id.is_some() && ws_id == active_id,
                        "hidden": ws.get("hidden").and_then(|v| v.as_bool()).unwrap_or(false),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    json!({
        "workspaces": summary,
        "activeWorkspaceId": data.get("activeWorkspaceId").cloned().unwrap_or(Value::Null),
        "pendingWorkspaceCloses": data
            .get("pendingWorkspaceCloses")
            .cloned()
            .unwrap_or_else(|| json!([])),
        "workspaceCloseServerTime": data
            .get("workspaceCloseServerTime")
            .cloned()
            .unwrap_or(Value::Null),
    })
}

// ── Tests ─────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frontend_rejection_is_an_mcp_tool_error_instead_of_a_successful_text_result() {
        let result = McpHandler::require_bridge_success(
            json!({"success":false,"error":"Workspace 'missing' not found"}),
        )
        .unwrap_err();
        assert_eq!(result.is_error, Some(true));
        assert!(serde_json::to_string(&result)
            .unwrap()
            .contains("Workspace 'missing' not found"));
        let result =
            McpHandler::require_bridge_success(json!({"success":false,"error":""})).unwrap_err();
        assert!(serde_json::to_string(&result)
            .unwrap()
            .contains("Frontend rejected the request"));
        let partial = json!({"items":[{"success":false}],"complete":false});
        assert_eq!(
            McpHandler::require_bridge_success(partial.clone()).unwrap(),
            partial
        );
    }

    #[test]
    fn param_types_deserialize() {
        let json = r#"{"terminal_id":"t1","data":"ls\r\n"}"#;
        let p: WriteTerminalParam = serde_json::from_str(json).unwrap();
        assert_eq!(p.terminal_id.as_deref(), Some("t1"));
        assert_eq!(p.data, "ls\r\n");
    }

    #[test]
    fn read_output_param_defaults() {
        let json = r#"{"terminal_id":"t1"}"#;
        let p: ReadOutputParam = serde_json::from_str(json).unwrap();
        assert!(p.lines.is_none());
    }

    #[test]
    fn write_terminal_accepts_pane_number_without_terminal_id() {
        // issue #256: address a pane by spatial number instead of terminal_id.
        let json = r#"{"pane_number":3,"data":"ls"}"#;
        let p: WriteTerminalParam = serde_json::from_str(json).unwrap();
        assert!(p.terminal_id.is_none());
        assert!(p.pane_ref.is_none());
        assert_eq!(p.pane_number, Some(3));
        assert!(p.workspace_id.is_none());
    }

    #[test]
    fn write_terminal_accepts_pane_ref_locator() {
        let json = r#"{"pane_ref":"lx:pane:Default:3","data":"ls"}"#;
        let p: WriteTerminalParam = serde_json::from_str(json).unwrap();
        assert_eq!(p.pane_ref.as_deref(), Some("lx:pane:Default:3"));
        assert!(p.terminal_id.is_none());
        assert!(p.pane_number.is_none());
    }

    #[test]
    fn terminal_id_accepts_pane_locator_string() {
        let json = r#"{"terminal_id":"lx:pane:Default:2","data":"ls"}"#;
        let p: WriteTerminalParam = serde_json::from_str(json).unwrap();
        assert_eq!(p.terminal_id.as_deref(), Some("lx:pane:Default:2"));
    }

    #[test]
    fn write_terminal_accepts_both_terminal_id_and_pane_number() {
        let json = r#"{"terminal_id":"t1","pane_number":2,"workspace_id":"ws-1","data":"x"}"#;
        let p: WriteTerminalParam = serde_json::from_str(json).unwrap();
        assert_eq!(p.terminal_id.as_deref(), Some("t1"));
        assert_eq!(p.pane_number, Some(2));
        assert_eq!(p.workspace_id.as_deref(), Some("ws-1"));
    }

    #[test]
    fn write_terminal_accepts_neither_id_nor_number_at_deserialize() {
        // Deserialization must succeed; the missing-target case is handled at call time.
        let json = r#"{"data":"x"}"#;
        let p: WriteTerminalParam = serde_json::from_str(json).unwrap();
        assert!(p.terminal_id.is_none());
        assert!(p.pane_number.is_none());
    }

    #[test]
    fn read_output_accepts_pane_number() {
        let json = r#"{"pane_number":1}"#;
        let p: ReadOutputParam = serde_json::from_str(json).unwrap();
        assert_eq!(p.pane_number, Some(1));
        assert!(p.terminal_id.is_none());
    }

    #[test]
    fn read_output_accepts_pane_ref_locator() {
        let json = r#"{"pane_ref":"lx:pane:Default:1"}"#;
        let p: ReadOutputParam = serde_json::from_str(json).unwrap();
        assert_eq!(p.pane_ref.as_deref(), Some("lx:pane:Default:1"));
        assert!(p.terminal_id.is_none());
    }

    #[test]
    fn terminal_target_param_accepts_pane_number() {
        let json = r#"{"pane_number":2,"workspace_id":"ws-1"}"#;
        let p: TerminalTargetParam = serde_json::from_str(json).unwrap();
        assert!(p.terminal_id.is_none());
        assert_eq!(p.pane_number, Some(2));
        assert_eq!(p.workspace_id.as_deref(), Some("ws-1"));
    }

    #[test]
    fn parse_pane_locator_accepts_canonical_form() {
        let parsed = parse_pane_locator("lx:pane:Default:1").unwrap().unwrap();
        assert_eq!(
            parsed,
            PaneLocator {
                workspace_name: "Default".to_string(),
                pane_number: 1
            }
        );
    }

    #[test]
    fn parse_pane_locator_ignores_non_locator_values() {
        assert!(parse_pane_locator("terminal-pane-abc").unwrap().is_none());
    }

    #[test]
    fn parse_pane_locator_allows_colon_in_workspace_name() {
        // Workspace name normalization only strips whitespace, not colons, so a name like
        // `API:v2` reaches the locator verbatim. The pane number is the last segment.
        let parsed = parse_pane_locator("lx:pane:API:v2:3").unwrap().unwrap();
        assert_eq!(
            parsed,
            PaneLocator {
                workspace_name: "API:v2".to_string(),
                pane_number: 3
            }
        );
    }

    #[test]
    fn parse_pane_locator_rejects_whitespace_workspace_names() {
        let err = parse_pane_locator("lx:pane:My Workspace:1").unwrap_err();
        assert!(err.contains("must not contain whitespace"));
    }

    #[test]
    fn parse_pane_locator_rejects_zero_pane_number() {
        let err = parse_pane_locator("lx:pane:Default:0").unwrap_err();
        assert!(err.contains("greater than 0"));
    }

    #[test]
    fn activate_layer_schema_and_arguments_exclude_focus() {
        let schema = serde_json::to_value(schemars::schema_for!(ActivatePaneLayerParam)).unwrap();
        assert!(schema["properties"].get("focus").is_none());
        assert_eq!(schema["additionalProperties"], false);
        for focus in [json!(true), json!(false), Value::Null] {
            assert!(serde_json::from_value::<ActivatePaneLayerParam>(
                json!({"layer_id": "layer-a", "focus": focus})
            )
            .is_err());
        }
        assert!(serde_json::from_value::<ActivatePaneLayerParam>(
            json!({"terminal_id": "terminal-layer-a"})
        )
        .is_ok());
    }

    #[test]
    fn create_workspace_param_optional_layout() {
        let json = r#"{"name":"test"}"#;
        let p: CreateWorkspaceParam = serde_json::from_str(json).unwrap();
        assert_eq!(p.name, "test");
        assert!(p.layout_id.is_none());
    }

    #[test]
    fn send_notification_param_optional_level() {
        let json = r#"{"terminal_id":"t1","workspace_id":"ws1","message":"hello"}"#;
        let p: SendNotificationParam = serde_json::from_str(json).unwrap();
        assert_eq!(p.message, "hello");
        assert!(p.level.is_none());
    }

    #[test]
    fn send_notification_param_with_level() {
        let json = r#"{"terminal_id":"t1","workspace_id":"ws1","message":"fail","level":"error"}"#;
        let p: SendNotificationParam = serde_json::from_str(json).unwrap();
        assert!(matches!(p.level, Some(NotificationLevel::Error)));
    }

    #[test]
    fn split_direction_enum_deserialize() {
        let json = r#"{"pane_index":0,"direction":"horizontal"}"#;
        let p: SplitPaneParam = serde_json::from_str(json).unwrap();
        assert!(matches!(p.direction, SplitDirection::Horizontal));
        assert_eq!(p.direction.to_string(), "horizontal");

        let json = r#"{"pane_index":1,"direction":"vertical"}"#;
        let p: SplitPaneParam = serde_json::from_str(json).unwrap();
        assert!(matches!(p.direction, SplitDirection::Vertical));
    }

    #[test]
    fn rearrange_params_deserialize() {
        let p: MovePaneLayerParam =
            serde_json::from_str(r#"{"terminal_id":"terminal-a","target_pane_index":2,"index":0}"#)
                .unwrap();
        assert_eq!(p.target_pane_index, 2);
        assert_eq!(p.index, Some(0));
        let p: ExtractPaneLayerParam =
            serde_json::from_str(r#"{"layer_id":"a","direction":"vertical"}"#).unwrap();
        assert!(matches!(p.direction, SplitDirection::Vertical));
        let p: MergePanesParam =
            serde_json::from_str(r#"{"source_index":0,"target_index":1}"#).unwrap();
        assert_eq!((p.source_index, p.target_index), (0, 1));
        let p: MovePaneToWorkspaceParam =
            serde_json::from_str(r#"{"pane_index":1,"workspace_id":"ws-2"}"#).unwrap();
        assert_eq!(p.workspace_id, "ws-2");
    }

    #[test]
    fn layer_target_requires_exactly_one_id() {
        assert_eq!(
            layer_target_json(Some("a".into()), None).unwrap(),
            json!({ "layerId": "a" })
        );
        assert_eq!(
            layer_target_json(None, Some("terminal-a".into())).unwrap(),
            json!({ "terminalId": "terminal-a" })
        );
        assert!(layer_target_json(None, None).is_err());
        assert!(layer_target_json(Some("a".into()), Some("terminal-a".into())).is_err());
    }

    #[test]
    fn split_direction_rejects_invalid() {
        let json = r#"{"pane_index":0,"direction":"diagonal"}"#;
        let result: Result<SplitPaneParam, _> = serde_json::from_str(json);
        assert!(result.is_err());
    }

    #[test]
    fn notification_level_rejects_invalid() {
        let json = r#"{"terminal_id":"t1","workspace_id":"ws1","message":"x","level":"critical"}"#;
        let result: Result<SendNotificationParam, _> = serde_json::from_str(json);
        assert!(result.is_err());
    }

    #[test]
    fn open_file_viewer_param_defaults_new_window_false() {
        let json = r#"{"path":"/tmp/a.txt"}"#;
        let p: OpenFileViewerParam = serde_json::from_str(json).unwrap();
        assert_eq!(p.path, "/tmp/a.txt");
        assert!(!p.new_window);
    }

    #[test]
    fn open_file_viewer_param_accepts_new_window() {
        let json = r#"{"path":"/tmp/a.txt","new_window":true}"#;
        let p: OpenFileViewerParam = serde_json::from_str(json).unwrap();
        assert!(p.new_window);
    }

    #[test]
    fn open_file_viewer_param_requires_path() {
        let json = r#"{"new_window":true}"#;
        let result: Result<OpenFileViewerParam, _> = serde_json::from_str(json);
        assert!(result.is_err());
    }

    // ── show_image ──

    #[test]
    fn show_image_param_defaults() {
        let json = r#"{"data":"AAAA"}"#;
        let p: ShowImageParam = serde_json::from_str(json).unwrap();
        assert_eq!(p.data, "AAAA");
        assert!(p.mime_type.is_none());
        assert!(!p.new_window);
    }

    #[test]
    fn show_image_param_accepts_mime_and_new_window() {
        let json = r#"{"data":"AAAA","mime_type":"image/jpeg","new_window":true}"#;
        let p: ShowImageParam = serde_json::from_str(json).unwrap();
        assert_eq!(p.mime_type.as_deref(), Some("image/jpeg"));
        assert!(p.new_window);
    }

    #[test]
    fn show_image_param_requires_data() {
        let json = r#"{"mime_type":"image/png"}"#;
        let result: Result<ShowImageParam, _> = serde_json::from_str(json);
        assert!(result.is_err());
    }

    #[test]
    fn image_extension_maps_known_mimes() {
        assert_eq!(image_extension_for_mime("image/png"), "png");
        assert_eq!(image_extension_for_mime("image/jpeg"), "jpg");
        assert_eq!(image_extension_for_mime("IMAGE/JPG"), "jpg");
        assert_eq!(image_extension_for_mime("image/gif"), "gif");
        assert_eq!(image_extension_for_mime("image/webp"), "webp");
        assert_eq!(image_extension_for_mime("image/svg+xml"), "svg");
        // AVIF is webview-renderable and recognized by the FileViewer classifier.
        assert_eq!(image_extension_for_mime("image/avif"), "avif");
        // TIFF is not renderable in the webview <img>, so it falls back to png
        // rather than emitting a `.tiff` the viewer would treat as binary (PR #289).
        assert_eq!(image_extension_for_mime("image/tiff"), "png");
        // Unknown falls back to png.
        assert_eq!(image_extension_for_mime("application/octet-stream"), "png");
        assert_eq!(image_extension_for_mime(""), "png");
    }

    #[test]
    fn image_extensions_are_all_viewer_renderable() {
        // Every extension `image_extension_for_mime` can emit must be in the
        // shared FileViewer image classifier, otherwise the saved file would be
        // classified as text/binary and never displayed (PR #289 review).
        for mime in [
            "image/png",
            "image/jpeg",
            "image/jpg",
            "image/gif",
            "image/webp",
            "image/bmp",
            "image/svg+xml",
            "image/x-icon",
            "image/avif",
            "image/tiff",
            "application/octet-stream",
            "",
        ] {
            let ext = format!(".{}", image_extension_for_mime(mime));
            assert!(
                crate::commands::IMAGE_EXTENSIONS.contains(&ext.as_str()),
                "emitted extension {ext} for mime {mime:?} is not viewer-renderable",
            );
        }
    }

    #[test]
    fn parse_data_uri_bare_base64() {
        let (mime, payload) = parse_image_data_uri("  AAAA  ").unwrap();
        assert!(mime.is_none());
        assert_eq!(payload, "AAAA");
    }

    #[test]
    fn parse_data_uri_with_mime() {
        let (mime, payload) = parse_image_data_uri("data:image/gif;base64,Zm9v").unwrap();
        assert_eq!(mime.as_deref(), Some("image/gif"));
        assert_eq!(payload, "Zm9v");
    }

    #[test]
    fn parse_data_uri_rejects_non_base64() {
        // URL-encoded (not base64) data URIs are unsupported.
        assert!(parse_image_data_uri("data:image/svg+xml,<svg/>").is_err());
    }

    #[test]
    fn save_image_writes_decoded_bytes_with_extension() {
        // base64 of the 3 bytes 0x01 0x02 0x03.
        let dir = tempfile::tempdir().unwrap();
        let path = save_image_to_dir("AQID", Some("image/jpeg"), dir.path()).unwrap();
        assert_eq!(path.extension().and_then(|e| e.to_str()), Some("jpg"));
        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(bytes, vec![1u8, 2, 3]);
    }

    #[test]
    fn save_image_data_uri_mime_overrides_param() {
        let dir = tempfile::tempdir().unwrap();
        // data URI says gif; explicit param says png → URI wins.
        let path =
            save_image_to_dir("data:image/gif;base64,AQID", Some("image/png"), dir.path()).unwrap();
        assert_eq!(path.extension().and_then(|e| e.to_str()), Some("gif"));
    }

    #[test]
    fn save_image_defaults_to_png_without_mime() {
        let dir = tempfile::tempdir().unwrap();
        let path = save_image_to_dir("AQID", None, dir.path()).unwrap();
        assert_eq!(path.extension().and_then(|e| e.to_str()), Some("png"));
    }

    #[test]
    fn save_image_rejects_invalid_base64() {
        let dir = tempfile::tempdir().unwrap();
        let err = save_image_to_dir("not valid base64!!!", None, dir.path()).unwrap_err();
        assert!(err.to_string().contains("base64"), "got: {err}");
    }

    #[test]
    fn save_image_rejects_empty_payload() {
        let dir = tempfile::tempdir().unwrap();
        assert!(save_image_to_dir("   ", None, dir.path()).is_err());
        assert!(save_image_to_dir("data:image/png;base64,", None, dir.path()).is_err());
    }

    #[test]
    fn save_image_creates_missing_dir_and_unique_names() {
        let base = tempfile::tempdir().unwrap();
        let nested = base.path().join("does/not/exist/yet");
        let p1 = save_image_to_dir("AQID", None, &nested).unwrap();
        let p2 = save_image_to_dir("AQID", None, &nested).unwrap();
        assert!(p1.exists() && p2.exists());
        assert_ne!(p1, p2, "each call must produce a uniquely named file");
    }

    #[test]
    fn save_image_strips_internal_whitespace() {
        // base64 "AQID" split across lines (as some data URIs wrap it).
        let dir = tempfile::tempdir().unwrap();
        let path = save_image_to_dir("AQ\nID", None, dir.path()).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), vec![1u8, 2, 3]);
    }

    #[test]
    fn cleanup_removes_only_old_mcp_files() {
        let dir = tempfile::tempdir().unwrap();
        // Old + recent show_image files, plus an unrelated old file.
        let old_mcp = save_image_to_dir("AQID", None, dir.path()).unwrap();
        let recent_mcp = save_image_to_dir("AQID", None, dir.path()).unwrap();
        let unrelated = dir.path().join("keep-me.png");
        std::fs::write(&unrelated, [9u8]).unwrap();

        // Backdate the old files to 8 days ago.
        let eight_days_ago =
            std::time::SystemTime::now() - std::time::Duration::from_secs(8 * 24 * 60 * 60);
        for p in [&old_mcp, &unrelated] {
            std::fs::OpenOptions::new()
                .write(true)
                .open(p)
                .unwrap()
                .set_modified(eight_days_ago)
                .unwrap();
        }

        let removed = cleanup_old_mcp_images(dir.path(), 7);
        assert_eq!(removed, 1, "only the old mcp-image file should be removed");
        assert!(!old_mcp.exists(), "old mcp-image must be deleted");
        assert!(recent_mcp.exists(), "recent mcp-image must be kept");
        assert!(unrelated.exists(), "non-mcp file must never be touched");
    }

    #[test]
    fn cleanup_missing_dir_is_noop() {
        let base = tempfile::tempdir().unwrap();
        let missing = base.path().join("nope");
        assert_eq!(cleanup_old_mcp_images(&missing, 7), 0);
    }

    #[test]
    fn json_result_wraps_as_text_content() {
        let data = json!({"key": "value"});
        let result = json_result(&data);
        // is_error is None or Some(false) for success
        assert_ne!(result.is_error, Some(true));
        assert_eq!(result.content.len(), 1);
    }

    #[test]
    fn read_memo_result_uses_shared_http_shape() {
        let mut map = std::collections::HashMap::new();
        map.insert("pane-1".to_string(), "hello".to_string());

        let result = read_memo_result_from_map(&map, "pane-1");
        assert_ne!(result.is_error, Some(true));
        let value = serde_json::to_value(&result.content).unwrap();
        let text = value[0]["text"].as_str().expect("content must be text");
        let payload: Value = serde_json::from_str(text).unwrap();

        assert_eq!(payload["key"], "pane-1");
        assert_eq!(payload["content"], "hello");
        assert_eq!(
            payload,
            super::super::handlers_backend::build_memo_get_response(&map, "pane-1").unwrap()
        );
    }

    #[test]
    fn read_memo_result_reports_missing_key_as_error() {
        let map = std::collections::HashMap::new();
        let result = read_memo_result_from_map(&map, "missing");
        assert_eq!(result.is_error, Some(true));
        let value = serde_json::to_value(&result.content).unwrap();
        assert!(value[0]["text"].as_str().unwrap().contains("missing"));
    }

    #[test]
    fn mcp_allowed_hosts_includes_loopback() {
        let hosts = mcp_allowed_hosts();
        assert!(hosts.contains(&"localhost".to_string()));
        assert!(hosts.contains(&"127.0.0.1".to_string()));
        assert!(hosts.contains(&"::1".to_string()));
    }

    #[test]
    #[cfg(target_os = "windows")]
    fn mcp_allowed_hosts_includes_local_ips() {
        let hosts = mcp_allowed_hosts();
        // On Windows with WSL2, there should be at least one non-loopback IP
        // (e.g. vEthernet adapter, LAN adapter)
        let non_loopback = hosts
            .iter()
            .filter(|h| *h != "localhost" && *h != "127.0.0.1" && *h != "::1")
            .count();
        assert!(
            non_loopback > 0,
            "Expected local interface IPs but got only loopback: {:?}",
            hosts
        );
    }

    #[test]
    #[cfg(target_os = "windows")]
    fn local_interface_ips_returns_valid_ipv4() {
        let ips = local_interface_ips();
        for ip in &ips {
            assert!(
                ip.parse::<std::net::Ipv4Addr>().is_ok(),
                "Not a valid IPv4: {}",
                ip
            );
            assert_ne!(ip, "127.0.0.1", "Should exclude loopback");
        }
    }

    #[test]
    fn write_terminal_escape_true_converts_sequences() {
        // With escape=true, literal \r\n is converted to CR+LF
        let json = r#"{"terminal_id":"t1","data":"ls\\r\\n","escape":true}"#;
        let p: WriteTerminalParam = serde_json::from_str(json).unwrap();
        assert!(p.escape);
        assert_eq!(p.data, r"ls\r\n");
        let unescaped = super::super::helpers::unescape_terminal_input(&p.data);
        assert_eq!(unescaped, "ls\r\n");
    }

    #[test]
    fn write_terminal_escape_true_ctrl_c() {
        let json = r#"{"terminal_id":"t1","data":"\\u0003","escape":true}"#;
        let p: WriteTerminalParam = serde_json::from_str(json).unwrap();
        assert!(p.escape);
        let unescaped = super::super::helpers::unescape_terminal_input(&p.data);
        assert_eq!(unescaped, "\u{0003}");
    }

    #[test]
    fn write_terminal_escape_false_preserves_backslashes() {
        // Default (escape=false): backslashes in Windows paths are preserved
        let json = r#"{"terminal_id":"t1","data":"cd C:\\new\\tmp"}"#;
        let p: WriteTerminalParam = serde_json::from_str(json).unwrap();
        assert!(!p.escape);
        // Without unescape, \n and \t remain literal backslash sequences
        assert_eq!(p.data, r"cd C:\new\tmp");
    }

    #[test]
    fn write_terminal_escape_defaults_to_false() {
        let json = r#"{"terminal_id":"t1","data":"hello"}"#;
        let p: WriteTerminalParam = serde_json::from_str(json).unwrap();
        assert!(!p.escape);
    }

    #[test]
    fn write_terminal_enter_defaults_to_true() {
        // enter 필드를 생략하면 자동으로 Enter 제출이 기본 — 대부분의 MCP 호출
        // 의도(= 프롬프트 제출)와 일치시키기 위함.
        let json = r#"{"terminal_id":"t1","data":"hello"}"#;
        let p: WriteTerminalParam = serde_json::from_str(json).unwrap();
        assert!(p.enter, "enter must default to true");
    }

    #[test]
    fn write_terminal_enter_can_be_disabled() {
        let json = r#"{"terminal_id":"t1","data":"hello","enter":false}"#;
        let p: WriteTerminalParam = serde_json::from_str(json).unwrap();
        assert!(!p.enter);
    }

    #[test]
    fn write_to_neighbor_enter_defaults_to_true() {
        let json = r#"{"terminal_id":"t1","direction":"right","data":"hello"}"#;
        let p: WriteToNeighborParam = serde_json::from_str(json).unwrap();
        assert!(
            p.enter,
            "enter must default to true for neighbor writes too"
        );
    }

    #[test]
    fn write_to_neighbor_enter_can_be_disabled() {
        let json = r#"{"terminal_id":"t1","direction":"right","data":"hello","enter":false}"#;
        let p: WriteToNeighborParam = serde_json::from_str(json).unwrap();
        assert!(!p.enter);
    }

    #[test]
    fn write_terminal_capture_ms_defaults_to_none() {
        // capture_ms 생략 시 응답 캡처 없이 논블로킹 write (기존 동작 유지).
        let json = r#"{"terminal_id":"t1","data":"hello"}"#;
        let p: WriteTerminalParam = serde_json::from_str(json).unwrap();
        assert_eq!(p.capture_ms, None);
    }

    #[test]
    fn write_terminal_capture_ms_parsed() {
        let json = r#"{"terminal_id":"t1","data":"hello","capture_ms":1500}"#;
        let p: WriteTerminalParam = serde_json::from_str(json).unwrap();
        assert_eq!(p.capture_ms, Some(1500));
    }

    #[test]
    fn write_to_neighbor_capture_ms_parsed() {
        let json = r#"{"terminal_id":"t1","direction":"below","data":"hello","capture_ms":800}"#;
        let p: WriteToNeighborParam = serde_json::from_str(json).unwrap();
        assert_eq!(p.capture_ms, Some(800));
    }

    #[test]
    fn exec_locks_are_shared_across_appstate_clones() {
        // Two MCP handlers in different sessions hold clones of the same
        // Arc<AppState>; the exec-lock table lives there, so the same terminal
        // must resolve to the SAME lock Arc across them (cross-session
        // serialization — #427). Different terminals get different locks.
        let a = Arc::new(crate::state::AppState::new());
        let b = a.clone(); // second session's ServerState.app_state
        let la = get_or_create_terminal_lock(&a.exec_locks, "t1", 1).unwrap();
        let lb = get_or_create_terminal_lock(&b.exec_locks, "t1", 1).unwrap();
        assert!(
            Arc::ptr_eq(&la, &lb),
            "same terminal across shared AppState must yield one lock"
        );
        let lc = get_or_create_terminal_lock(&a.exec_locks, "t2", 1).unwrap();
        assert!(
            !Arc::ptr_eq(&la, &lc),
            "different terminals must get distinct locks"
        );
    }

    #[test]
    fn exec_locks_entry_is_dropped_after_removal() {
        // Mirrors close_terminal_session cleanup (#427): once an entry is
        // removed from the table, the next get_or_create makes a fresh lock, so
        // the table does not retain entries for closed terminals forever.
        let state = Arc::new(crate::state::AppState::new());
        let first = get_or_create_terminal_lock(&state.exec_locks, "t1", 1).unwrap();
        state.exec_locks.lock().unwrap().remove("t1");
        assert_eq!(
            state.exec_locks.lock().unwrap().len(),
            0,
            "removal must empty the table"
        );
        let second = get_or_create_terminal_lock(&state.exec_locks, "t1", 2).unwrap();
        assert!(
            !Arc::ptr_eq(&first, &second),
            "a re-created lock after removal must be a distinct Arc"
        );
    }

    #[test]
    fn exec_lock_generation_change_replaces_a_stale_same_id_entry() {
        let state = Arc::new(crate::state::AppState::new());
        let old = get_or_create_terminal_lock(&state.exec_locks, "t1", 41).unwrap();
        let current = get_or_create_terminal_lock(&state.exec_locks, "t1", 42).unwrap();

        assert!(!Arc::ptr_eq(&old, &current));
        assert_eq!(
            state
                .exec_locks
                .lock()
                .unwrap()
                .get("t1")
                .unwrap()
                .generation,
            42
        );
    }

    #[test]
    fn stale_generation_cannot_replace_a_newer_exec_lock_entry() {
        let state = Arc::new(crate::state::AppState::new());
        let current = get_or_create_terminal_lock(&state.exec_locks, "t1", 42).unwrap();

        assert!(get_or_create_terminal_lock(&state.exec_locks, "t1", 41).is_err());
        let after = get_or_create_terminal_lock(&state.exec_locks, "t1", 42).unwrap();
        assert!(Arc::ptr_eq(&current, &after));
    }

    #[test]
    fn remove_terminal_lock_if_only_drops_the_matching_arc() {
        // id reuse + close race (#427): a stale write must not delete a lock
        // that a same-id terminal recreated after it.
        let state = Arc::new(crate::state::AppState::new());
        let stale = get_or_create_terminal_lock(&state.exec_locks, "t1", 1).unwrap();
        // Simulate close + same-id recreation: table now holds a DIFFERENT Arc.
        state.exec_locks.lock().unwrap().remove("t1");
        let current = get_or_create_terminal_lock(&state.exec_locks, "t1", 2).unwrap();
        assert!(!Arc::ptr_eq(&stale, &current));

        // Stale write tries to purge with its old Arc → must be a no-op.
        remove_terminal_lock_if(&state.exec_locks, "t1", &stale).unwrap();
        let after = get_or_create_terminal_lock(&state.exec_locks, "t1", 2).unwrap();
        assert!(
            Arc::ptr_eq(&current, &after),
            "purge with a stale Arc must not evict the current lock"
        );

        // Purge with the matching Arc → removes it.
        remove_terminal_lock_if(&state.exec_locks, "t1", &current).unwrap();
        assert_eq!(state.exec_locks.lock().unwrap().len(), 0);
    }

    #[test]
    fn poisoned_exec_lock_registry_fails_closed_instead_of_splitting_serialization() {
        let state = Arc::new(crate::state::AppState::new());
        let locks = Arc::clone(&state.exec_locks);
        assert!(std::thread::spawn(move || {
            let _registry = locks.lock().unwrap();
            panic!("poison exec lock registry");
        })
        .join()
        .is_err());

        assert!(get_or_create_terminal_lock(&state.exec_locks, "t1", 1).is_err());
        assert!(
            remove_terminal_lock_if(&state.exec_locks, "t1", &Arc::new(TokioMutex::new(())),)
                .is_err()
        );
    }

    #[derive(Clone)]
    struct ExecuteCommandCountingWriter(Arc<std::sync::Mutex<Vec<u8>>>);

    impl std::io::Write for ExecuteCommandCountingWriter {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(bytes);
            Ok(bytes.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    fn execute_command_prompt_state(
    ) -> (crate::state::AppState, Arc<std::sync::Mutex<Vec<u8>>>, u64) {
        let state = crate::state::AppState::new();
        let written = Arc::new(std::sync::Mutex::new(Vec::new()));
        let registration = crate::terminal_output::register_terminal_output_session(
            &state.terminal_protocol_states,
            &state.output_buffers,
            "t1",
        )
        .unwrap();
        let generation = registration.session().generation();
        state.terminals.lock().unwrap().insert(
            "t1".into(),
            crate::terminal::TerminalSession::new(
                "t1".into(),
                crate::terminal::TerminalConfig::default(),
            ),
        );
        state.pty_handles.lock().unwrap().insert(
            "t1".into(),
            crate::pty::PtyHandle::from_test_writer(Box::new(ExecuteCommandCountingWriter(
                Arc::clone(&written),
            ))),
        );
        {
            let mut buffers = state.output_buffers.lock().unwrap();
            let ring = buffers.get_mut("t1").unwrap();
            ring.push(b"\x1b]133;D;0\x07prompt$ ");
            assert!(crate::activity::is_terminal_at_prompt_from_buffer(Some(
                ring
            )));
        }
        registration.commit().unwrap();
        (state, written, generation)
    }

    fn assert_execute_command_error_has_zero_bytes(
        state: &crate::state::AppState,
        written: &Arc<std::sync::Mutex<Vec<u8>>>,
        generation: u64,
    ) {
        let error = McpHandler::execute_command_prewrite_and_write_from_state(
            state,
            "t1",
            generation,
            b"echo safe\r",
        )
        .unwrap_err();

        assert_eq!(error.is_error, Some(true));
        assert!(
            written.lock().unwrap().is_empty(),
            "strict admission failure must happen before the PTY side effect"
        );
    }

    fn assert_execute_command_poison_blocks_before_write(
        poison: impl FnOnce(&crate::state::AppState),
    ) {
        let (state, written, generation) = execute_command_prompt_state();
        assert!(McpHandler::terminal_exists_in(&state, "t1").unwrap());
        poison(&state);
        assert_execute_command_error_has_zero_bytes(&state, &written, generation);
    }

    #[test]
    fn execute_command_strict_shell_prompt_preserves_write_and_sequence() {
        let (state, written, generation) = execute_command_prompt_state();

        let (before_seq, bytes_written) =
            McpHandler::execute_command_prewrite_and_write_from_state(
                &state,
                "t1",
                generation,
                b"echo safe\r",
            )
            .unwrap();

        assert!(before_seq > 0);
        assert_eq!(bytes_written, b"echo safe\r".len());
        assert_eq!(written.lock().unwrap().as_slice(), b"echo safe\r");
    }

    #[test]
    fn execute_command_write_is_rejected_after_update_finalization_fence() {
        let (state, written, generation) = execute_command_prompt_state();
        state
            .session_checkpoint
            .begin_finalization_for_test()
            .unwrap();

        assert_execute_command_error_has_zero_bytes(&state, &written, generation);
    }

    #[tokio::test]
    async fn split_terminal_write_is_rejected_after_update_finalization_fence() {
        let (state, written, generation) = execute_command_prompt_state();
        state
            .session_checkpoint
            .begin_finalization_for_test()
            .unwrap();

        let error = McpHandler::write_input_after_lock_from_state(
            &state,
            "t1",
            generation,
            &[b"new session".to_vec(), b"\r".to_vec()],
            false,
        )
        .await
        .unwrap_err();

        assert_eq!(error.is_error, Some(true));
        assert!(written.lock().unwrap().is_empty());
    }

    #[test]
    fn execute_command_running_prompt_state_still_writes_zero_bytes() {
        let (state, written, generation) = execute_command_prompt_state();
        state
            .output_buffers
            .lock()
            .unwrap()
            .get_mut("t1")
            .unwrap()
            .push(b"\x1b]133;C\x07");

        let error = McpHandler::execute_command_prewrite_and_write_from_state(
            &state,
            "t1",
            generation,
            b"echo unsafe\r",
        )
        .unwrap_err();

        let content = serde_json::to_value(&error.content).unwrap().to_string();
        assert!(content.contains("not at a shell prompt"));
        assert!(written.lock().unwrap().is_empty());
    }

    #[test]
    fn execute_command_known_codex_poison_writes_zero_bytes() {
        assert_execute_command_poison_blocks_before_write(|state| {
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let _known = state.known_codex_terminals.lock().unwrap();
                panic!("poison known Codex cache before execute_command");
            }));
        });
    }

    #[test]
    fn execute_command_known_claude_poison_writes_zero_bytes() {
        assert_execute_command_poison_blocks_before_write(|state| {
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let _known = state.known_claude_terminals.lock().unwrap();
                panic!("poison known Claude cache before execute_command");
            }));
        });
    }

    #[test]
    fn execute_command_grace_cache_poison_writes_zero_bytes() {
        assert_execute_command_poison_blocks_before_write(|state| {
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let _grace = state.last_detected_interactive_app.lock().unwrap();
                panic!("poison activity grace cache before execute_command");
            }));
        });
    }

    #[test]
    fn execute_command_exit_cache_poison_writes_zero_bytes() {
        assert_execute_command_poison_blocks_before_write(|state| {
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let _exit = state.recently_exited_interactive_app.lock().unwrap();
                panic!("poison activity exit cache before execute_command");
            }));
        });
    }

    #[test]
    fn execute_command_pty_registry_poison_writes_zero_bytes() {
        let (state, written, generation) = execute_command_prompt_state();
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _ptys = state.pty_handles.lock().unwrap();
            panic!("poison PTY registry before execute_command admission");
        }));

        assert_execute_command_error_has_zero_bytes(&state, &written, generation);
    }

    #[test]
    fn execute_command_pty_registry_poison_after_exists_writes_zero_bytes() {
        assert_execute_command_poison_blocks_before_write(|state| {
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let _ptys = state.pty_handles.lock().unwrap();
                panic!("poison PTY registry after execute_command existence check");
            }));
        });
    }

    #[test]
    fn poisoned_pty_registry_is_not_collapsed_to_terminal_not_found() {
        let state = crate::state::AppState::new();
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _ptys = state.pty_handles.lock().unwrap();
            panic!("poison PTY registry");
        }));

        let error = McpHandler::terminal_exists_in(&state, "t1").unwrap_err();
        assert_eq!(error.is_error, Some(true));
        let content = serde_json::to_value(&error.content).unwrap().to_string();
        assert!(content.contains("Lock poisoned"));
        assert!(!content.contains("not found"));
    }

    #[test]
    fn poisoned_output_registry_aborts_pre_write_sampling() {
        let state = crate::state::AppState::new();
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _buffers = state.output_buffers.lock().unwrap();
            panic!("poison output registry");
        }));

        let error = McpHandler::sample_activity_and_seq_from_state(&state, "t1", true).unwrap_err();
        assert_eq!(error.is_error, Some(true));
    }

    #[test]
    fn poisoned_ring_aborts_pre_write_sampling() {
        let state = crate::state::AppState::new();
        let ring = crate::output_buffer::TerminalOutputBuffer::default();
        ring.poison_for_test();
        state
            .output_buffers
            .lock()
            .unwrap()
            .insert("t1".into(), ring);

        let error = McpHandler::sample_activity_and_seq_from_state(&state, "t1", true).unwrap_err();
        assert_eq!(error.is_error, Some(true));
    }

    #[test]
    fn poisoned_activity_cache_aborts_mcp_sampling_before_write() {
        let state = crate::state::AppState::new();
        state
            .known_codex_terminals
            .lock()
            .unwrap()
            .insert("t1".into());
        let mut ring = crate::output_buffer::TerminalOutputBuffer::default();
        ring.push(b"\x1b]0;\xe2\xa0\x8b working\x07\x1b]7;file://localhost/C:/tmp\x07");
        state
            .output_buffers
            .lock()
            .unwrap()
            .insert("t1".into(), ring);
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _known = state.known_codex_terminals.lock().unwrap();
            panic!("poison activity cache before MCP sampling");
        }));

        let error = McpHandler::sample_activity_and_seq_from_state(&state, "t1", true).unwrap_err();
        assert_eq!(error.is_error, Some(true));
    }

    #[test]
    fn post_write_capture_poison_reports_the_committed_side_effect() {
        let state = crate::state::AppState::new();
        let ring = crate::output_buffer::TerminalOutputBuffer::default();
        ring.poison_for_test();
        state
            .output_buffers
            .lock()
            .unwrap()
            .insert("t1".into(), ring);

        let capture_error = McpHandler::capture_response_since_state(&state, "t1", 0).unwrap_err();
        let result = json!({
            "written": true,
            "bytes": 4,
            "bytesWritten": 4,
            "terminalId": "t1",
        });
        let error = McpHandler::capture_failed_after_write(&result, "t1", capture_error);

        assert_eq!(error.is_error, Some(true));
        let content = serde_json::to_value(&error.content).unwrap().to_string();
        assert!(content.contains("\\\"written\\\":true"));
        assert!(content.contains("\\\"bytesWritten\\\":4"));
        assert!(content.contains("\\\"captureFailed\\\":true"));
        assert!(content.contains("written before output capture failed"));
    }

    #[test]
    fn truncate_tail_keeps_short_text_verbatim() {
        let (out, trunc) = McpHandler::truncate_tail("short output", 2000);
        assert_eq!(out, "short output");
        assert!(!trunc);
    }

    #[test]
    fn truncate_tail_keeps_the_tail_when_over_max() {
        let s: String = (0..50).map(|i| char::from(b'a' + (i % 26) as u8)).collect();
        let (out, trunc) = McpHandler::truncate_tail(&s, 10);
        assert!(trunc);
        assert_eq!(out.chars().count(), 10);
        // Tail kept, not head: the last 10 chars of the source.
        let expected: String = s.chars().skip(50 - 10).collect();
        assert_eq!(out, expected);
    }

    #[test]
    fn truncate_tail_is_char_boundary_safe_for_multibyte() {
        // 5 multi-byte chars, cap at 2 → must not panic and must yield 2 chars.
        let (out, trunc) = McpHandler::truncate_tail("가나다라마", 2);
        assert!(trunc);
        assert_eq!(out, "라마");
    }

    #[test]
    fn capture_response_pipeline_strips_ansi_then_truncates() {
        // strip_ansi + truncate_tail is the response pipeline; verify ANSI removal
        // composes with tail truncation without splitting escape sequences.
        let raw = "\x1b[31mERROR\x1b[0m: command not found";
        let stripped = super::super::helpers::strip_ansi(raw);
        let (out, trunc) = McpHandler::truncate_tail(stripped.trim(), 2000);
        assert_eq!(out, "ERROR: command not found");
        assert!(!trunc);
    }

    #[test]
    fn prepare_input_body_default_flags_keeps_plain_text() {
        // 본문에는 CR이 붙지 않는다 — 제출 CR은 write_input이 별도로 보낸다.
        let out = McpHandler::prepare_input_body("ls", false, true, None);
        assert_eq!(out, "ls");
    }

    #[test]
    fn prepare_input_body_enter_false_keeps_plain_text() {
        let out = McpHandler::prepare_input_body("ls", false, false, None);
        assert_eq!(out, "ls");
    }

    // ── Issue #314: TUI 줄바꿈-제출 버그 ───────────────────────────────
    // (1) Windows ConPTY/PSReadLine: enter=true 시 data 끝에 개행이 남아
    //     별도 CR과 합쳐져 `...\n\r` 가 되면 줄바꿈만 삽입되고 제출되지 않는다.
    //     → 본문에서 후행 개행을 제거한다.
    // (2) Codex TUI: 텍스트+CR을 한 번의 write로 보내면 붙여넣기로 간주해 CR을
    //     줄바꿈 처리한다. → write_input이 본문과 CR을 분리해 보낸다(ENTER_CR_DELAY_MS).
    // 아래 테스트는 (1)의 본문 정규화를 검증한다.

    #[test]
    fn prepare_input_body_strips_trailing_lf_before_enter() {
        let out = McpHandler::prepare_input_body("ls\n", false, true, None);
        assert_eq!(out, "ls");
    }

    #[test]
    fn prepare_input_body_strips_trailing_crlf_before_enter() {
        let out = McpHandler::prepare_input_body("ls\r\n", false, true, None);
        assert_eq!(out, "ls");
    }

    #[test]
    fn prepare_input_body_strips_trailing_cr_before_enter() {
        let out = McpHandler::prepare_input_body("ls\r", false, true, None);
        assert_eq!(out, "ls");
    }

    #[test]
    fn prepare_input_body_strips_trailing_lf_from_escaped_data() {
        // escape=true + data="ls\\n" → unescape 후 "ls\n" → 후행 개행 제거.
        let out = McpHandler::prepare_input_body(r"ls\n", true, true, None);
        assert_eq!(out, "ls");
    }

    #[test]
    fn prepare_input_body_preserves_internal_newlines_with_enter() {
        // 멀티라인 내용의 내부 개행은 보존하고 후행 개행만 제거한다.
        let out = McpHandler::prepare_input_body("line1\nline2\n", false, true, None);
        assert_eq!(out, "line1\nline2");
    }

    #[test]
    fn prepare_input_body_keeps_trailing_newline_when_enter_false() {
        // enter=false면 사용자가 보낸 후행 개행을 그대로 둔다(제출 의도 없음).
        let out = McpHandler::prepare_input_body("ls\n", false, false, None);
        assert_eq!(out, "ls\n");
    }

    #[test]
    fn prepare_input_body_empty_data_with_enter_is_empty() {
        // 빈 본문 — 제출 CR만 별도로 전송된다(lone CR).
        let out = McpHandler::prepare_input_body("", false, true, None);
        assert_eq!(out, "");
    }

    // ── 에이전트 간 메시징: reply_to 회신 푸터 ────────────────────────

    #[test]
    fn prepare_input_body_reply_to_appends_footer() {
        let out =
            McpHandler::prepare_input_body("do the task", false, true, Some("terminal-pane-aa"));
        assert!(out.starts_with("do the task\n\n[reply-to:"));
        assert!(
            out.ends_with("terminal_id=\"terminal-pane-aa\"]"),
            "footer must close the body without trailing newline: {out:?}"
        );
    }

    #[test]
    fn prepare_input_body_empty_reply_to_is_ignored() {
        let out = McpHandler::prepare_input_body("ls", false, true, Some(""));
        assert_eq!(out, "ls");
    }

    #[test]
    fn prepare_input_body_reply_to_survives_trailing_newline_strip() {
        // 후행 개행 정리 전에 푸터가 붙으므로, data의 후행 개행은 내부 개행이
        // 되어 보존되고 푸터는 잘리지 않는다.
        let out = McpHandler::prepare_input_body("task\n", false, true, Some("t1"));
        assert!(out.ends_with("terminal_id=\"t1\"]"));
    }

    #[test]
    fn write_terminal_param_accepts_reply_to() {
        let json = r#"{"terminal_id":"t1","data":"hi","reply_to":"terminal-pane-bb"}"#;
        let p: WriteTerminalParam = serde_json::from_str(json).unwrap();
        assert_eq!(p.reply_to.as_deref(), Some("terminal-pane-bb"));
    }

    #[test]
    fn write_to_neighbor_param_accepts_reply_to() {
        let json = r#"{"terminal_id":"t1","direction":"right","data":"hi","reply_to":"t1"}"#;
        let p: WriteToNeighborParam = serde_json::from_str(json).unwrap();
        assert_eq!(p.reply_to.as_deref(), Some("t1"));
    }

    // ── Issue #314: write_input 의 PTY write 시퀀스 계획 ──────────────
    // 본문과 제출 CR을 분리된 청크로 보내 Codex paste 오인을 막는다. 아래는
    // write_input 이 실제로 보낼 청크 순서/개수를 순수 함수로 고정한 것이다.

    #[test]
    fn plan_input_writes_submit_splits_body_then_cr() {
        // 평문 제출: 본문 1청크 + CR 1청크 (분리 전송).
        let chunks = McpHandler::plan_input_writes("echo hi", false, true, None);
        assert_eq!(chunks, vec![b"echo hi".to_vec(), b"\r".to_vec()]);
    }

    #[test]
    fn plan_input_writes_lone_cr_is_single_chunk() {
        // 빈 본문 + enter: CR 청크 하나뿐 → write_input 에서 지연 없이 전송.
        let chunks = McpHandler::plan_input_writes("", false, true, None);
        assert_eq!(chunks, vec![b"\r".to_vec()]);
    }

    #[test]
    fn plan_input_writes_no_enter_has_no_cr_chunk() {
        // enter=false: 본문만, CR 청크 없음.
        let chunks = McpHandler::plan_input_writes("ls", false, false, None);
        assert_eq!(chunks, vec![b"ls".to_vec()]);
    }

    #[test]
    fn plan_input_writes_empty_no_enter_is_empty() {
        // 본문도 없고 enter도 없으면 write 가 0회.
        let chunks = McpHandler::plan_input_writes("", false, false, None);
        assert!(chunks.is_empty());
    }

    #[test]
    fn plan_input_writes_strips_trailing_newline_keeps_internal() {
        // 후행 개행 제거 + 내부 개행 보존, 그리고 CR은 분리된 청크.
        let chunks = McpHandler::plan_input_writes("a\nb\n", false, true, None);
        assert_eq!(chunks, vec![b"a\nb".to_vec(), b"\r".to_vec()]);
    }

    #[test]
    fn execute_command_param_deserialize() {
        let json = r#"{"terminal_id":"t1","command":"ls -la"}"#;
        let p: ExecuteCommandParam = serde_json::from_str(json).unwrap();
        assert_eq!(p.command, "ls -la");
        assert!(p.timeout_ms.is_none());
    }

    #[test]
    fn resize_pane_param_optional_fields() {
        let json = r#"{"pane_index":0,"dw":0.1}"#;
        let p: ResizePaneParam = serde_json::from_str(json).unwrap();
        assert_eq!(p.dw, Some(0.1));
        assert!(p.dh.is_none());
    }

    #[test]
    fn scroll_terminal_param_deserialize() {
        let json = r#"{"terminal_id":"terminal-pane-1234","lines":-40}"#;
        let p: ScrollTerminalParam = serde_json::from_str(json).unwrap();
        assert_eq!(p.terminal_id, "terminal-pane-1234");
        assert_eq!(p.lines, -40);
    }

    #[test]
    fn scroll_terminal_is_registered_as_dev_only() {
        let router = McpHandler::tool_router();
        assert!(router.has_route("scroll_terminal"));
        assert!(DEV_ONLY_TOOLS.contains(&"scroll_terminal"));
    }

    #[test]
    fn dump_terminal_buffer_param_deserialize() {
        let json = r#"{"terminal_id":"terminal-pane-1234","limit":120}"#;
        let p: DumpTerminalBufferParam = serde_json::from_str(json).unwrap();
        assert_eq!(p.terminal_id, "terminal-pane-1234");
        assert_eq!(p.limit, Some(120));
    }

    #[test]
    fn dump_terminal_buffer_is_registered_as_dev_only() {
        let router = McpHandler::tool_router();
        assert!(router.has_route("dump_terminal_buffer"));
        assert!(DEV_ONLY_TOOLS.contains(&"dump_terminal_buffer"));
    }

    #[test]
    fn settings_contract_tools_are_registered_and_release_visible() {
        let router = McpHandler::tool_router();
        let release_tools = McpHandler::visible_tools_from_router(&router, false);
        let release_names: Vec<&str> = release_tools
            .iter()
            .map(|tool| tool.name.as_ref())
            .collect();

        for name in [
            "get_settings",
            "describe_settings",
            "validate_settings",
            "update_settings",
            "describe_remote_settings",
            "get_settings_context",
            "get_remote_settings",
            "validate_remote_settings",
            "update_remote_settings",
        ] {
            assert!(
                router.has_route(name),
                "settings tool not registered: {name}"
            );
            assert!(
                release_names.contains(&name),
                "settings tool must be release-visible: {name}",
            );
            assert!(!DEV_ONLY_TOOLS.contains(&name));
        }
    }

    #[test]
    fn worktree_usage_mcp_is_read_only_and_does_not_wrap_git_operations() {
        let router = McpHandler::tool_router();
        let tools = McpHandler::visible_tools_from_router(&router, false);
        let tool = tools
            .iter()
            .find(|tool| tool.name == "get_worktree_usage")
            .expect("laymux-only worktree usage must be release-visible");
        let annotations = tool
            .annotations
            .as_ref()
            .expect("read-only annotation required");
        assert_eq!(annotations.read_only_hint, Some(true));
        assert_eq!(annotations.destructive_hint, Some(false));
        for name in ["list_worktrees", "inspect_worktree", "remove_worktree"] {
            assert!(
                !router.has_route(name),
                "Git operation duplicated as MCP: {name}"
            );
        }
    }

    #[test]
    fn settings_contract_params_deserialize() {
        let get: GetSettingsParam =
            serde_json::from_str(r#"{"paths":["/appearance/themeId"]}"#).unwrap();
        assert_eq!(get.paths, vec!["/appearance/themeId"]);

        let describe: DescribeSettingsParam = serde_json::from_str("{}").unwrap();
        assert!(describe.paths.is_empty());

        let validate: ValidateSettingsParam =
            serde_json::from_str(r#"{"patch":{"language":"ko"}}"#).unwrap();
        assert_eq!(validate.patch["language"], "ko");

        let update: UpdateSettingsParam = serde_json::from_str(
            r#"{"patch":{"appearance":{"themeId":"dracula"}},"expected_revision":"abc"}"#,
        )
        .unwrap();
        assert_eq!(update.patch["appearance"]["themeId"], "dracula");
        assert_eq!(update.expected_revision.as_deref(), Some("abc"));
    }

    #[test]
    fn android_pairing_payload_is_registered_as_dev_only() {
        let router = McpHandler::tool_router();
        assert!(router.has_route("create_android_pairing_payload"));
        assert!(DEV_ONLY_TOOLS.contains(&"create_android_pairing_payload"));
    }

    #[test]
    fn dev_only_tool_names_are_registered() {
        let router = McpHandler::tool_router();
        for name in DEV_ONLY_TOOLS {
            assert!(
                router.has_route(name),
                "dev-only tool not registered: {name}"
            );
        }
    }

    #[test]
    fn hidden_items_set_tool_replaces_hide_mode_toggle() {
        let router = McpHandler::tool_router();
        assert!(router.has_route("set_hidden_items_open"));
        assert!(!router.has_route("toggle_hide_mode"));
        assert!(DEV_ONLY_TOOLS.contains(&"set_hidden_items_open"));
        assert!(!DEV_ONLY_TOOLS.contains(&"toggle_hide_mode"));

        let open: SetHiddenItemsOpenParam = serde_json::from_str(r#"{"open":true}"#).unwrap();
        assert!(open.open);
        assert!(serde_json::from_str::<SetHiddenItemsOpenParam>("{}").is_err());
        assert!(
            serde_json::from_str::<SetHiddenItemsOpenParam>(r#"{"open":true,"extra":1}"#).is_err()
        );
    }

    #[test]
    fn quick_terminal_tool_is_available_in_release_and_dev() {
        let router = McpHandler::tool_router();
        for dev in [false, true] {
            let tools = McpHandler::visible_tools_from_router(&router, dev);
            let open = tools
                .iter()
                .find(|tool| tool.name == "open_quick_terminal")
                .expect("퀵 터미널 도구");
            let description = open.description.as_deref().unwrap_or_default();
            assert!(description.contains("terminalId"));
            assert!(description.contains("aws sso login"));
            assert!(description.contains("write_to_terminal"));
        }
    }

    #[test]
    fn release_tool_list_hides_dev_only_tools() {
        let router = McpHandler::tool_router();
        let release_tools = McpHandler::visible_tools_from_router(&router, false);
        let release_names: Vec<&str> = release_tools
            .iter()
            .map(|tool| tool.name.as_ref())
            .collect();

        for name in DEV_ONLY_TOOLS {
            assert!(
                !release_names.contains(name),
                "release MCP list_tools must hide dev-only tool: {name}",
            );
        }
    }

    #[test]
    fn dev_tool_list_includes_dev_only_tools() {
        let router = McpHandler::tool_router();
        let dev_tools = McpHandler::visible_tools_from_router(&router, true);
        let dev_names: Vec<&str> = dev_tools.iter().map(|tool| tool.name.as_ref()).collect();

        for name in DEV_ONLY_TOOLS {
            assert!(
                dev_names.contains(name),
                "dev MCP list_tools must include dev-only tool: {name}",
            );
        }
    }

    #[test]
    fn dev_only_param_types_deserialize() {
        let theme: SetAppThemeParam = serde_json::from_str(r#"{"theme_id":"dracula"}"#).unwrap();
        assert_eq!(theme.theme_id, "dracula");

        let profile: UpdateProfileParam =
            serde_json::from_str(r#"{"index":1,"data":{"cursorBlink":false}}"#).unwrap();
        assert_eq!(profile.index, 1);
        assert_eq!(profile.data["cursorBlink"], false);

        let defaults: SetProfileDefaultsParam =
            serde_json::from_str(r#"{"data":{"font":{"size":15}}}"#).unwrap();
        assert_eq!(defaults.data["font"]["size"], 15);

        let view: SetPaneViewParam =
            serde_json::from_str(r#"{"pane_index":0,"view":{"type":"MemoView"}}"#).unwrap();
        assert_eq!(view.pane_index, Some(0));
        assert_eq!(view.view["type"], "MemoView");
    }

    // ── Resource capability tests (issue #202) ─────────────────────

    /// Raw JSON shape returned by `build_capabilities_json` should advertise
    /// both tools and resources after issue #202.
    #[test]
    fn server_capabilities_enable_resources_and_subscribe() {
        let caps = ServerCapabilities::builder()
            .enable_tools()
            .enable_resources()
            .enable_resources_subscribe()
            .enable_resources_list_changed()
            .build();
        let value = serde_json::to_value(&caps).unwrap();
        assert!(value.get("tools").is_some(), "tools must be advertised");
        let res = value
            .get("resources")
            .expect("resources capability must be present");
        assert_eq!(res.get("subscribe").and_then(|v| v.as_bool()), Some(true));
        assert_eq!(res.get("listChanged").and_then(|v| v.as_bool()), Some(true));
    }

    #[test]
    fn workspace_list_summary_compacts_full_response() {
        let data = json!({
            "workspaces": [
                {
                    "id": "ws-a",
                    "name": "alpha",
                    "panes": [{}, {}, {}],
                },
                {
                    "id": "ws-b",
                    "name": "beta",
                    "panes": [{}],
                },
            ],
            "activeWorkspaceId": "ws-a",
        });
        let summary = workspace_list_summary(&data);
        let ws = summary["workspaces"].as_array().unwrap();
        assert_eq!(ws.len(), 2);
        assert_eq!(ws[0]["paneCount"], 3);
        assert_eq!(ws[0]["isActive"], true);
        assert_eq!(ws[1]["isActive"], false);
        assert_eq!(summary["activeWorkspaceId"], "ws-a");
    }

    #[test]
    fn workspace_list_summary_exposes_hidden_flag_and_pending_closes() {
        let data = json!({
            "workspaces": [
                { "id": "ws-a", "name": "alpha", "panes": [{}], "hidden": false },
                { "id": "ws-b", "name": "beta", "panes": [{}], "hidden": true },
                { "id": "ws-c", "name": "legacy", "panes": [] },
            ],
            "activeWorkspaceId": "ws-a",
            "pendingWorkspaceCloses": [{ "id": "ws-b", "name": "beta", "expiresAt": 5000 }],
            "workspaceCloseServerTime": 1000,
        });
        let summary = workspace_list_summary(&data);
        assert_eq!(summary["workspaces"][0]["hidden"], false);
        assert_eq!(summary["workspaces"][1]["hidden"], true);
        assert_eq!(summary["workspaces"][2]["hidden"], false);
        assert_eq!(summary["pendingWorkspaceCloses"][0]["id"], "ws-b");
        // Remaining grace is expiresAt - workspaceCloseServerTime (host clock).
        assert_eq!(summary["workspaceCloseServerTime"], 1000);
    }

    #[test]
    fn workspace_close_grace_tools_are_registered_and_release_visible() {
        let router = McpHandler::tool_router();
        let release_tools = McpHandler::visible_tools_from_router(&router, false);
        for name in ["close_workspace", "restore_workspace_close"] {
            assert!(router.has_route(name), "tool not registered: {name}");
            assert!(
                release_tools.iter().any(|tool| tool.name.as_ref() == name),
                "close grace tool must stay visible on release: {name}"
            );
        }
    }

    #[test]
    fn workspace_list_summary_handles_missing_active_id() {
        let data = json!({
            "workspaces": [{ "id": "ws-x", "name": "x", "panes": [] }],
        });
        let summary = workspace_list_summary(&data);
        assert_eq!(summary["workspaces"][0]["isActive"], false);
        assert_eq!(summary["workspaces"][0]["paneCount"], 0);
        assert_eq!(summary["activeWorkspaceId"], Value::Null);
    }

    #[test]
    fn workspace_list_summary_handles_empty_list() {
        let data = json!({ "workspaces": [], "activeWorkspaceId": null });
        let summary = workspace_list_summary(&data);
        assert_eq!(summary["workspaces"].as_array().map(|a| a.len()), Some(0));
    }

    #[test]
    fn enrich_with_activity_injects_flat_activity_shape() {
        let state = crate::state::AppState::new();
        let terminal_id = "terminal-pane-codex";
        let mut buffer = crate::output_buffer::TerminalOutputBuffer::default();
        buffer.push(b"\x1b]0;OpenAI Codex\x07");
        state
            .output_buffers
            .lock()
            .unwrap()
            .insert(terminal_id.to_string(), buffer);
        state.terminals.lock().unwrap().insert(
            terminal_id.to_string(),
            crate::terminal::TerminalSession::new(
                terminal_id.to_string(),
                crate::terminal::TerminalConfig::default(),
            ),
        );

        let mut items = vec![json!({ "id": terminal_id })];
        McpHandler::enrich_with_activity(&state, &mut items, "id", "activity").unwrap();

        assert_eq!(
            items[0]["activity"],
            json!({ "type": "interactiveApp", "name": "Codex" }),
            "MCP list_terminals must expose activity directly, not activity.activity"
        );
        assert!(
            items[0]["activity"].get("activity").is_none(),
            "nested activity.activity breaks clients that read the documented shape"
        );
    }
}

#[cfg(test)]
#[path = "mcp/generation_tests.rs"]
mod generation_tests;
