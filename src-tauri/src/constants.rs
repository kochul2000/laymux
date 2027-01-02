use std::time::Duration;

/// Allow the dev failure-injection HTTP response to leave before server abort.
pub const AUTOMATION_FAILURE_INJECTION_DELAY: Duration = Duration::from_millis(300);

/// Static Linux x64 companion, staged beside the Windows application.
pub const WSL_CODEX_PROBE_FILE: &str = "laymux-wsl-codex-probe";

/// One random identifier per floating shell, retained during daemon handoff.
pub const QUICK_TERMINAL_ID_PREFIX: &str = "quick-";
/// Terminal ids are `terminal-{paneId}` for grid and dock panes alike.
pub const TERMINAL_ID_PREFIX: &str = "terminal-";
pub const FILE_VIEWER_TERMINAL_ID_PREFIX: &str = "terminal-global-file-viewer:";

// ── OS credential-store names ────────────────────────────────────

pub const KEYRING_SERVICE: &str = "laymux";
pub const KEYRING_SERVICE_DEV: &str = "laymux-dev";
pub const ANDROID_PAIRING_KEYRING_ACCOUNT: &str = "android-pairing-v1";

// ── Tauri event names ──────────────────────────────────────────────
// These must match the frontend `listen()` / `useAutomationBridge` strings.

pub const EVENT_SYNC_CWD: &str = "sync-cwd";
pub const EVENT_SYNC_BRANCH: &str = "sync-branch";
pub const EVENT_LX_NOTIFY: &str = "lx-notify";
pub const EVENT_SET_TAB_TITLE: &str = "set-tab-title";
pub const EVENT_COMMAND_STATUS: &str = "command-status";
pub const EVENT_OPEN_FILE: &str = "open-file";
pub const EVENT_CLAUDE_TERMINAL_DETECTED: &str = "claude-terminal-detected";
pub const EVENT_AUTOMATION_REQUEST: &str = "automation-request";
pub const EVENT_TERMINAL_CWD_CHANGED: &str = "terminal-cwd-changed";
pub const EVENT_TERMINAL_TITLE_CHANGED: &str = "terminal-title-changed";
pub const EVENT_TERMINAL_DISPLAY_CLEARED: &str = "terminal-display-cleared";
pub const EVENT_CLAUDE_MESSAGE_CHANGED: &str = "claude-message-changed";
pub const EVENT_TERMINAL_OUTPUT_ACTIVITY: &str = "terminal-output-activity";
pub const EVENT_REMOTE_CONTROL_CHANGED: &str = "remote-control-changed";
/// A Claude usage probe published a new snapshot (ADR-0102).
pub const EVENT_USAGE_SNAPSHOT_CHANGED: &str = "usage-snapshot-changed";
/// A Grok usage probe published a new snapshot (ADR-0156).
pub const EVENT_GROK_USAGE_SNAPSHOT_CHANGED: &str = "grok-usage-snapshot-changed";
/// Emitted when the OS sleep inhibitor state changes without a request having
/// asked for it — the watchdog re-acquiring or losing one (ADR-0114).
pub const EVENT_SLEEP_INHIBIT_CHANGED: &str = "sleep-inhibit-changed";
pub const EVENT_APP_UPDATE_STATUS_CHANGED: &str = "app-update-status-changed";
pub const EVENT_COMPOSER_STARRED_ENTRIES_CHANGED: &str = "composer-starred-entries-changed";

/// Explicitly persisted Composer entries (ADR-0226, ADR-0229).
pub const COMPOSER_STARRED_ENTRIES_MAX: usize = 200;
pub const COMPOSER_STARRED_ENTRY_MAX_BYTES: usize = 16 * 1024;
pub const COMPOSER_STARRED_ENTRY_LABEL_MAX_BYTES: usize = 256;
pub const REMOTE_COMPOSER_STARRED_REQUEST_MAX_BYTES: usize =
    COMPOSER_STARRED_ENTRY_MAX_BYTES * 6 * 3 + COMPOSER_STARRED_ENTRY_LABEL_MAX_BYTES * 6 + 1024;
pub const GITHUB_UPDATE_HOST: &str = "github.com";
pub const GITHUB_UPDATE_OWNER: &str = "kochul2000";
pub const GITHUB_UPDATE_REPOSITORY: &str = "laymux";
/// Channel manifests live on a workflow-owned orphan branch; the raw host serves
/// them as the single source of truth for "what is newest on this channel"
/// (ADR-0190). GitHub has no stable alias for the latest prerelease.
pub const UPDATE_CHANNEL_MANIFEST_BRANCH: &str = "release-channels";
pub const UPDATE_CHANNEL_MANIFEST_HOST: &str = "raw.githubusercontent.com";
pub const UPDATE_CHECK_RETRY_DELAY: Duration = Duration::from_secs(1);
/// The installer cannot overwrite a file some child process still holds, so the
/// install path tears its children down and then waits for the bundled runtime
/// to become writable before handing over (ADR-0201). The ceiling is generous
/// because exceeding it means the user sees the installer fail; the wait ends as
/// soon as the files are actually free, so the common case never approaches it.
pub const UPDATE_INSTALL_LOCK_RELEASE_TIMEOUT_MS: u64 = 10_000;
pub const UPDATE_INSTALL_LOCK_RELEASE_POLL_MS: u64 = 100;
/// How often the module list of this process is requested before the wait gives
/// up on it. The request fails while the loader is changing the list.
pub const UPDATE_INSTALL_MODULE_SNAPSHOT_ATTEMPTS: u32 = 5;
/// Fired when the OS remote-desktop (RDP / Terminal Services) session state of
/// the laymux process flips. Payload is a bool: `true` while the window is being
/// viewed over a remote session. The UI uses it to auto-open the Remote Access
/// panel when the window is entered from a phone RDP client (see
/// `useAutoRemoteAccessPrompt`).
pub const EVENT_REMOTE_SESSION_CHANGED: &str = "remote-session-changed";
pub const EVENT_TERMINAL_OUTPUT_V2_PREFIX: &str = "terminal-output-v2-";
/// Generation-scoped bounded desktop envelope stream (ADR-0095).
pub const EVENT_TERMINAL_OUTPUT_V3_PREFIX: &str = "terminal-output-v3-";
/// Production exact geometry entry remains fail-closed until #636 supplies an
/// OS-proven producer-freeze/drain or kernel byte-epoch adapter (ADR-0085).
pub const EXACT_GEOMETRY_CUTOVER_UNAVAILABLE: &str =
    "exact terminal geometry cutover is unavailable on this PTY backend (follow-up issue #636)";

/// Poll interval for the OS remote-session watcher. RDP connect/disconnect is a
/// rare, human-scale event, so a slow poll keeps the cost negligible.
pub const REMOTE_SESSION_POLL: Duration = Duration::from_secs(2);

// ── Environment variable names ─────────────────────────────────────

/// Fixed path of this build kind's `lx` endpoint file (ADR-0304). The file, not
/// the environment, names the current GUI's IPC endpoint.
pub const ENV_LX_ENDPOINT_FILE: &str = "LX_ENDPOINT_FILE";
/// Private `lx` directory beside the local state database, and the endpoint
/// file in it (ADR-0304, ADR-0305).
pub const LX_DIR_NAME: &str = "lx";
pub const LX_ENDPOINT_FILE_NAME: &str = "endpoint.json";
/// `lx` IPC socket name in `LX_DIR_NAME`: prefix + GUI pid + suffix.
pub const LX_SOCKET_PREFIX: &str = "lx-";
pub const LX_SOCKET_SUFFIX: &str = ".sock";
/// Attempts, with doubling delay from `LX_ENDPOINT_PUBLISH_RETRY_MS`, to
/// replace the endpoint file while another process briefly holds it.
pub const LX_ENDPOINT_PUBLISH_ATTEMPTS: u32 = 5;
pub const LX_ENDPOINT_PUBLISH_RETRY_MS: u64 = 20;
pub const ENV_LX_TERMINAL_ID: &str = "LX_TERMINAL_ID";
pub const ENV_LX_GROUP_ID: &str = "LX_GROUP_ID";
pub const ENV_LX_AUTOMATION_PORT: &str = "LX_AUTOMATION_PORT";
pub const ENV_LX_PROPAGATED: &str = "LX_PROPAGATED";
pub const ENV_TERM_PROGRAM: &str = "TERM_PROGRAM";
pub const ENV_TERM_PROGRAM_VERSION: &str = "TERM_PROGRAM_VERSION";
pub const ENV_COLORTERM: &str = "COLORTERM";
pub const ENV_TERM: &str = "TERM";
pub const ENV_NO_COLOR: &str = "NO_COLOR";
pub const ENV_FORCE_COLOR: &str = "FORCE_COLOR";
pub const ENV_WT_SESSION: &str = "WT_SESSION";
pub const ENV_WT_PROFILE_ID: &str = "WT_PROFILE_ID";
pub const ENV_WSLENV: &str = "WSLENV";
/// Claude Code's config directory override. Set on a usage probe PTY so one
/// probe can monitor a non-default profile.
pub const ENV_CLAUDE_CONFIG_DIR: &str = "CLAUDE_CONFIG_DIR";
/// Grok Build state directory override. Set on a usage probe PTY so one
/// probe can monitor a non-default `$GROK_HOME`.
pub const ENV_GROK_HOME: &str = "GROK_HOME";
/// Codex CLI's state directory override. Session rollout discovery follows it.
pub const ENV_CODEX_HOME: &str = "CODEX_HOME";
/// Codex CLI's SQLite state directory override. Defaults to `CODEX_HOME`.
pub const ENV_CODEX_SQLITE_HOME: &str = "CODEX_SQLITE_HOME";

/// Maximum bytes read from one Codex rollout `session_meta` JSONL header.
pub const CODEX_SESSION_META_MAX_BYTES: usize = 256 * 1024;
/// Codex stores rollout files below `sessions/YYYY/MM/DD`.
pub const CODEX_SESSION_DIRECTORY_DEPTH: u8 = 3;
/// Backend-issued task scope for an exact live OSC title and unique rollout.
pub const CODEX_TITLE_SELECTION_PREFIX: &str = "title:";
/// Codex diagnostic DB filename prefixes. Versions are independent.
pub const CODEX_SQLITE_LOG_PREFIX: &str = "logs_";
pub const CODEX_SQLITE_STATE_PREFIX: &str = "state_";
/// Do not wait through shutdown when Codex has an SQLite writer lock.
pub const CODEX_SQLITE_BUSY_TIMEOUT: u64 = 100;
pub const CODEX_LOG_FLOOR_CAPACITY: usize = 64;
pub const CODEX_LOG_FLOOR_TTL: Duration = Duration::from_secs(30);
/// Upper bound for each Windows→WSL metadata probe used during session save.
/// A shared guest run (ADR-0335) gets exactly this as its own timeout.
pub const WSL_AGENT_PROBE_TIMEOUT: Duration = Duration::from_secs(3);
/// Panes one WSL Codex diagnostics run reads, one after another inside the
/// guest: one `wsl.exe` per chunk instead of one per pane. Chunks of the same
/// distribution run concurrently, so a large SQLite log cannot serialize many
/// panes past the shared deadline (ADR-0335).
pub const WSL_CODEX_PROBE_BATCH_PANES: usize = 4;

pub const TERM_PROGRAM_LAYMUX: &str = "laymux";
pub const COLORTERM_TRUECOLOR: &str = "truecolor";

/// Enable verbose PTY byte-stream tracing (pty↔ui directions, detected
/// escape-sequence signals, printable preview). Off by default — the
/// trace logs are only useful when diagnosing cursor/flicker issues.
pub const ENV_LAYMUX_PTY_TRACE: &str = "LAYMUX_PTY_TRACE";

/// Terminal PTYs run inside the detached PTY daemon by default (ADR-0300,
/// ADR-0301). `0` keeps them in the GUI process as a rollback switch.
pub const ENV_LAYMUX_PTY_DAEMON: &str = "LAYMUX_PTY_DAEMON";
/// Overrides the PTY daemon state directory (discovery, lock, socket, log) so
/// an isolated dev worktree or test never meets another build's daemon.
pub const ENV_LAYMUX_PTY_DAEMON_DIR: &str = "LAYMUX_PTY_DAEMON_DIR";
/// Command-line flag that makes the `laymux` binary run as the PTY daemon
/// before any Tauri/GUI initialization.
pub const PTY_DAEMON_CLI_FLAG: &str = "--pty-daemon";

/// xterm's DEFAULT mouse encoding is the fixed-width `CSI M Pb Px Py`
/// binary report. `onBinary` currently emits only this encoding.
pub const XTERM_DEFAULT_MOUSE_REPORT_PREFIX: &[u8; 3] = b"\x1b[M";
pub const XTERM_DEFAULT_MOUSE_REPORT_LEN: usize = 6;
/// ConPTY's pseudoconsole channel is UTF-8, so only single-byte UTF-8 values
/// can cross it without changing the fixed-width DEFAULT mouse report.
#[cfg(windows)]
pub const XTERM_DEFAULT_MOUSE_CONPTY_MAX_BYTE: u8 = 0x7f;

/// Enables a diagnostic path where the UI tracer ships batched
/// shadow-cursor events to the Rust side via a single `invoke` per
/// `requestAnimationFrame` — the server-side stream is the same
/// `tracing` sink as the PTY trace, so both layers interleave naturally
/// in the log. Only meaningful together with the matching UI gate
/// (`VITE_LAYMUX_CURSOR_TRACE` build flag or
/// `localStorage["laymux:cursor-trace"]="1"` at runtime). Setting
/// `LAYMUX_PTY_TRACE` alone implicitly enables cursor trace collection
/// so the two streams stay correlated.
pub const ENV_LAYMUX_CURSOR_TRACE: &str = "LAYMUX_CURSOR_TRACE";

// ── Timeouts & limits ──────────────────────────────────────────────

/// How long a propagation flag remains valid before expiring.
pub const PROPAGATION_TIMEOUT: Duration = Duration::from_secs(5);

/// Default inactivity window for a browser remote controller lease.
/// This spans several cloud-tunnel reconnect attempts while the host keeps an
/// explicit, immediate reclaim path.
pub const DEFAULT_REMOTE_HEARTBEAT_TIMEOUT_SECONDS: u64 = 45;

/// Lowest effective remote lease timeout, including for older settings that
/// persisted the former 5-15 second values.
pub const MIN_REMOTE_HEARTBEAT_TIMEOUT_SECONDS: u64 = 30;

// ── Settings enum values ──────────────────────────────────────────

pub const SETTINGS_LANGUAGES: &[&str] = &["system", "ko", "en"];
pub const APP_THEME_IDS: &[&str] = &["catppuccin-mocha", "dracula", "wsl-dark", "github-light"];
/// xterm parser admission class shares (ADR-0101). Defaults are 5 (focused) /
/// 3 (other visible) / 2 (hidden together); the sum is one admission cycle.
pub const PARSER_ADMISSION_FOCUSED_SHARE_DEFAULT: u32 = 5;
pub const PARSER_ADMISSION_VISIBLE_SHARE_DEFAULT: u32 = 3;
pub const PARSER_ADMISSION_HIDDEN_SHARE_DEFAULT: u32 = 2;
/// A class at zero would pause its parsers, which the lossless contract forbids.
pub const PARSER_ADMISSION_SHARE_MIN: u32 = 1;
/// Bounds the admission cycle a settings file can ask the scheduler to honour.
pub const PARSER_ADMISSION_SHARE_MAX: u32 = 1000;
/// Wheel scroll multipliers handed to xterm (`scrollSensitivity` /
/// `fastScrollSensitivity`). Both surfaces — the desktop terminal and the
/// Remote browser page — share these bounds and defaults, which are xterm's
/// own defaults. xterm rejects a non-positive sensitivity, so the floor is a
/// small positive value rather than 0.
pub const DEFAULT_SCROLL_SENSITIVITY: f32 = 1.0;
pub const DEFAULT_FAST_SCROLL_SENSITIVITY: f32 = 5.0;
pub const MIN_SCROLL_SENSITIVITY: f32 = 0.1;
pub const MAX_SCROLL_SENSITIVITY: f32 = 20.0;
/// Composer past-input history sharing scope (ADR-0055).
pub const COMPOSER_HISTORY_SCOPES: &[&str] = &["global", "workspace", "pane"];
/// Link execution gate (ADR-0224). `immediate` keeps the single-gesture open;
/// `chip` shows an action chip and executes only from it. Order is display order.
pub const LINK_ACTIVATION_MODES: &[&str] = &[LINK_ACTIVATION_IMMEDIATE, LINK_ACTIVATION_CHIP];
pub const LINK_ACTIVATION_IMMEDIATE: &str = "immediate";
pub const LINK_ACTIVATION_CHIP: &str = "chip";
pub const PASTE_PATH_SEPARATORS: &[&str] = &["space", "newline", "comma", "semicolon"];
pub const CONTROL_BAR_MODES: &[&str] = &["hover", "pinned", "minimized"];
pub const NOTIFICATION_DISMISS_MODES: &[&str] = &["workspace", "paneFocus", "manual"];
pub const WORKSPACE_SORT_ORDERS: &[&str] = &["manual", "notification"];
pub const WORKSPACE_LAST_INPUT_MODES: &[&str] = &["perPane", "workspaceLatest"];
/// Update channels a build can follow (ADR-0190). Order is display order.
pub const UPDATE_CHANNELS: &[&str] = &[UPDATE_CHANNEL_STABLE, UPDATE_CHANNEL_BETA];
pub const UPDATE_CHANNEL_STABLE: &str = "stable";
pub const UPDATE_CHANNEL_BETA: &str = "beta";
pub const PROFILE_CURSOR_SHAPES: &[&str] = &[
    "bar",
    "underscore",
    "filledBox",
    "emptyBox",
    "doubleUnderscore",
    "vintage",
];
pub const PROFILE_BELL_STYLES: &[&str] = &["audible", "none", "window", "taskbar", "all"];
pub const PROFILE_CLOSE_ON_EXIT_VALUES: &[&str] = &["automatic", "graceful", "always", "never"];
pub const PROFILE_ANTIALIASING_MODES: &[&str] = &["grayscale", "cleartype", "aliased"];

/// Widget `type` names that may appear in `widgets.*` slots (ADR-0105).
///
/// This is the canonical list the write path validates against; the frontend
/// registry must offer exactly these. A name here is an external contract —
/// renaming one orphans the placements users already saved.
pub const WIDGET_TYPES: &[&str] = &[
    "claudeUsage",
    "codexUsage",
    "grokUsage",
    "terminalActivity",
    "notifications",
    "cwd",
];
/// How a slot sheds widgets when its width budget runs out (ADR-0105).
pub const WIDGET_OVERFLOW_MODES: &[&str] = &["collapse"];
/// Shared widget text size. The upper bound keeps one-line chrome inside the
/// fixed 28 px top/status bars while still allowing a clearly larger label.
pub const WIDGET_FONT_SIZE_MIN: u64 = 6;
pub const WIDGET_FONT_SIZE_MAX: u64 = 20;
pub const WIDGET_FONT_SIZE_DEFAULT: u16 = 9;
/// Rendering styles a usage widget may pick. The rows themselves stay owned by
/// `usage.*.visibleRows` (ADR-0103), so this only decides how each row is drawn.
pub const USAGE_WIDGET_DISPLAY_MODES: &[&str] = &["bar", "number", "both"];
/// Which terminals a `terminalActivity` widget counts.
pub const TERMINAL_ACTIVITY_WIDGET_SCOPES: &[&str] = &["workspace", "all"];
/// Bar thickness a usage widget may ask for, in px. The floor is 1 because a
/// zero-height bar is an invisible one; the ceiling keeps a widget inside the
/// single row every surface gives it.
pub const USAGE_WIDGET_BAR_HEIGHT_MIN: u64 = 1;
pub const USAGE_WIDGET_BAR_HEIGHT_MAX: u64 = 10;
/// Width of each consumed/elapsed track in a usage widget, in px.
pub const USAGE_WIDGET_BAR_WIDTH_MIN: u64 = 8;
pub const USAGE_WIDGET_BAR_WIDTH_MAX: u64 = 200;

/// Maximum number of notifications to keep. When exceeded, oldest read
/// notifications are evicted first. Unread notifications are never evicted.
pub const MAX_NOTIFICATIONS: usize = 500;

/// Maximum number of bytes to write to a PTY in a single `write_all()` call.
/// ConPTY on Windows can silently truncate large writes; chunking prevents this.
pub const PTY_WRITE_CHUNK_SIZE: usize = 1024;

/// Maximum queued PTY input/resize jobs per terminal.
pub const PTY_CONTROL_QUEUE_CAPACITY: usize = 64;
/// Native Codex startup snapshot writes must not wait behind a busy stdin FIFO.
pub const CODEX_STARTUP_COLOR_WRITE_TIMEOUT_MS: u64 = 50;
/// Ephemeral daemon spawn metadata; removed before publishing session metadata.
pub const PTY_DAEMON_METADATA_CODEX_STARTUP_COLORS: &str = "codex_startup_colors";

/// Maximum age of the generation-local ConPTY bootstrap Primary DA exchange.
/// A later replay reply could land in the shell's input editor after ConPTY has
/// already abandoned its startup query, so the backend drops it fail-closed.
pub const TERMINAL_BOOTSTRAP_DA_REPLY_MAX_AGE_MS: u64 = 2_500;
/// End-to-end deadline for a human PTY input or resize job.
pub const PTY_CONTROL_JOB_TIMEOUT_MS: u64 = 15_000;
/// Poll cadence used while waiting for owner cancellation or worker completion.
pub const PTY_CONTROL_WAIT_POLL_MS: u64 = 10;
/// Delay inserted between the input body and the submit carriage return so a
/// TUI (Codex/Claude Code) or shell (PowerShell/PSReadLine, WSL) registers the
/// CR as a distinct Enter keypress instead of folding it into a bracketed paste
/// of the body. Sending them fused makes the line get typed but never submitted
/// until a second lone CR arrives (#490; the MCP write path already splits this
/// way per #314). Harmless where unneeded — only adds latency.
pub const ENTER_SUBMIT_CR_DELAY_MS: u64 = 300;
/// Grace after cancellation before the PTY is faulted and terminated.
pub const PTY_CONTROL_CANCEL_GRACE_MS: u64 = 250;
/// Final bounded wait for the platform worker to acknowledge PTY termination.
pub const PTY_CONTROL_TERMINATE_GRACE_MS: u64 = 250;
/// Deadline for the Windows process-tree helper used during PTY teardown.
/// A stalled `taskkill.exe` must not hold a global finalization fence forever.
pub const PTY_PROCESS_TREE_KILL_TIMEOUT_MS: u64 = 1_000;
/// Bound for an interruptible PTY reader to acknowledge a generation wake.
pub const PTY_READER_WAKE_TIMEOUT_MS: u64 = 500;
/// Bound for the generation-scoped reader lifecycle to reach terminal state
/// after the PTY master/child teardown has been requested.
pub const PTY_READER_EXIT_TIMEOUT_MS: u64 = 1_000;
/// Private PTY daemon IPC frame ceiling. Output frames carry at most one PTY
/// read chunk and input frames one write chunk, so anything larger is a
/// protocol violation rather than a payload to buffer.
pub const PTY_DAEMON_MAX_FRAME_BYTES: usize = 1024 * 1024;
/// Output a detached daemon session retains for the next attach. The oldest
/// bytes are dropped (and counted) so a session nobody watches never stalls
/// its child on a full pipe nor grows without bound.
pub const PTY_DAEMON_DETACHED_BACKLOG_BYTES: usize = 1024 * 1024;
/// Size of a session's screen model until its PTY is spawned with the real size.
pub const PTY_DAEMON_SCREEN_DEFAULT_ROWS: u16 = 24;
pub const PTY_DAEMON_SCREEN_DEFAULT_COLS: u16 = 80;
/// Client-side bound on received-but-unconsumed daemon output per terminal.
/// When full the client stops reading its socket, which pushes backpressure
/// back to the daemon's PTY reader exactly like a blocked in-process callback.
pub const PTY_DAEMON_CLIENT_QUEUE_BYTES: usize = 64 * 1024;
/// Daemon session metadata key carrying the agent hook token baked into the
/// child's environment, so an adopting GUI accepts that child's hooks.
pub const PTY_DAEMON_METADATA_AGENT_HOOK_TOKEN: &str = "agentHookToken";
/// Metadata keys for the profile a session was started with and whether its
/// child is a WSL relay, so adoption matches the profile and restores the
/// WSL attribution domain of the running child.
pub const PTY_DAEMON_METADATA_PROFILE: &str = "profile";
pub const PTY_DAEMON_METADATA_DISPLAY_CONTEXT: &str = "displayContext";
pub const PTY_DAEMON_METADATA_WSL_BACKED: &str = "wslBacked";
/// Largest frame accepted before a connection has authenticated.
pub const PTY_DAEMON_HELLO_MAX_BYTES: usize = 4 * 1024;
/// Concurrent daemon connections (one per terminal plus short control
/// connections). Further connections are refused, not queued.
pub const PTY_DAEMON_MAX_CONNECTIONS: usize = 256;
/// Open-connection counts logged the first time a daemon reaches them, so a
/// leak shows before the limit refuses anyone.
pub const PTY_DAEMON_CONNECTION_MARKS: [usize; 3] = [
    PTY_DAEMON_MAX_CONNECTIONS / 4,
    PTY_DAEMON_MAX_CONNECTIONS / 2,
    PTY_DAEMON_MAX_CONNECTIONS / 4 * 3,
];
/// How long taking over a running session waits for a daemon that turns
/// connections away to have room again (ADR-0418), and how often it asks.
pub const PTY_DAEMON_REFUSED_PATIENCE_MS: u64 = 2_000;
pub const PTY_DAEMON_REFUSED_RETRY_MS: u64 = 200;
/// Refused connections after the first are logged together once per this long.
pub const PTY_DAEMON_REFUSAL_LOG_INTERVAL_MS: u64 = 60_000;
/// Deadline for the authenticated handshake on a fresh daemon connection.
/// It bounds the whole handshake, not each read, so a client trickling bytes
/// cannot hold a connection slot past it.
pub const PTY_DAEMON_HANDSHAKE_TIMEOUT_MS: u64 = 5_000;
/// A blocking close waits outside AppState locks for a reconnect to settle.
pub const TERMINAL_OUTPUT_RECONNECT_CLOSE_TIMEOUT_MS: u64 = 20_000;
/// Largest input pause a client frame can ask the daemon to replay. Pauses
/// exist to keep deliberate gaps (the submit CR gap) intact; longer idle
/// stretches carry no meaning at the PTY.
pub const PTY_DAEMON_INPUT_PAUSE_MAX_MS: u64 = 1_000;
/// Connect + acknowledge budget for one out-of-band terminate request.
pub const PTY_DAEMON_TERMINATE_REQUEST_TIMEOUT_MS: u64 = 1_000;
/// Attempts (and the pause between them) for a terminate request that
/// nothing can report a failure for (dropping a PTY master).
pub const PTY_DAEMON_TERMINATE_ATTEMPTS: u32 = 3;
pub const PTY_DAEMON_TERMINATE_RETRY_MS: u64 = 200;
/// Explicit close gets a bounded cooperative phase before the existing PTY kill.
pub const TERMINAL_CLOSE_GRACE_MS: u64 = 12_000;
pub const TERMINAL_CLOSE_HELPER_TIMEOUT_MS: u64 = 14_000;
pub const TERMINAL_CLOSE_APP_EXIT_TIMEOUT_MS: u64 = 18_000;
/// 패닉 기록 (ADR-0417). 설정 디렉터리에 둔다.
pub const CRASH_LOG: &str = "crash.log";
pub const CRASH_PREVIOUS_LOG: &str = "crash.previous.log";
pub const CRASH_LOG_MAX_BYTES: u64 = 512 * 1024;
pub const EXIT_LOG: &str = "exit.jsonl";
pub const EXIT_PREVIOUS_LOG: &str = "exit.previous.jsonl";
pub const EXIT_LOG_MAX_BYTES: u64 = 512 * 1024;
/// 세션 체크포인트 요청 결과 (ADR-0411). `state.db` 옆에 둔다.
pub const CHECKPOINT_LOG: &str = "checkpoint.jsonl";
pub const CHECKPOINT_PREVIOUS_LOG: &str = "checkpoint.previous.jsonl";
pub const CHECKPOINT_LOG_MAX_BYTES: u64 = 512 * 1024;
/// 프론트가 보낸 실패 사유를 진단 파일에 남길 때의 상한.
pub const CHECKPOINT_LOG_ERROR_MAX_CHARS: usize = 500;
/// 앱 본체의 경고·오류와 수명 주기 단계 (ADR-0412). `state.db` 옆에 둔다.
pub const APP_LOG: &str = "app.jsonl";
pub const APP_PREVIOUS_LOG: &str = "app.previous.jsonl";
pub const APP_LOG_MAX_BYTES: u64 = 4 * 1024 * 1024;
/// 수명 주기 단계만 따로 한 번 더 남긴다. 다른 기록이 밀어내지 못한다.
pub const LIFECYCLE_LOG: &str = "lifecycle.jsonl";
pub const LIFECYCLE_PREVIOUS_LOG: &str = "lifecycle.previous.jsonl";
pub const LIFECYCLE_LOG_MAX_BYTES: u64 = 256 * 1024;
/// `tracing` 대상. 시작·업데이트·종료 단계는 정보 수준도 남긴다.
pub const APP_LOG_LIFECYCLE_TARGET: &str = "lifecycle";
/// `tracing` 대상. WebView가 보낸 기록.
pub const APP_LOG_FRONTEND_TARGET: &str = "frontend";
/// `tracing` 대상. 사람 입력 뒤 첫 출력까지의 지연 (ADR-0413).
pub const APP_LOG_INPUT_ECHO_TARGET: &str = "laymux::input_echo";
/// 지연 기록의 한 값이 가질 수 있는 상한. 프론트가 잘못된 값을 보내도 줄이 커지지 않는다.
pub const INPUT_ECHO_MAX_MS: f64 = 3_600_000.0;
pub const INPUT_ECHO_TERMINAL_ID_MAX_CHARS: usize = 64;
/// `tracing` 대상. 숨김 회수와 다시 시작의 시도 (ADR-0414).
pub const APP_LOG_EVICTION_TARGET: &str = "laymux::eviction";
/// `tracing` 대상. 실행되지 못한 브리지 동작 (ADR-0414). 요청을 보낸 표면마다 대상이 달라
/// 한 표면의 되풀이되는 실패가 다른 표면의 줄을 호출 지점 한도로 밀어내지 못한다.
pub const APP_LOG_ACTION_TARGET_AUTOMATION: &str = "laymux::action::automation";
pub const APP_LOG_ACTION_TARGET_MCP: &str = "laymux::action::mcp";
pub const APP_LOG_ACTION_TARGET_REMOTE: &str = "laymux::action::remote";
/// 같은 단계에서 되풀이되는 숨김 회수 실패를 한 줄로 줄이는 구간. 실패한 회수는 몇 초마다 다시 온다.
pub const EVICTION_LOG_REPEAT_WINDOW: std::time::Duration = std::time::Duration::from_secs(300);
/// 숨김 회수의 연속 실패가 끝난 것으로 보는 공백. 다시 시도는 몇 초마다 오므로 이만큼
/// 조용했으면 다시 시도가 멈췄던 것이고, 그 뒤의 실패는 앞의 실패와 이어지지 않는다.
pub const EVICTION_FAILURE_STREAK_GAP: std::time::Duration = std::time::Duration::from_secs(300);
/// 동작·회수 기록에 싣는 사유 문구와 식별자의 상한.
pub const DIAGNOSTIC_REASON_MAX_CHARS: usize = 300;
pub const DIAGNOSTIC_ID_MAX_CHARS: usize = 64;
/// 회수 기록 한 줄에 싣는 대상 터미널 수. 넘는 수는 개수로 남긴다.
pub const EVICTION_LOG_MAX_TERMINALS: usize = 8;
/// `tracing` 대상. 터미널 바이트 미리보기를 싣는 추적은 파일에 남기지 않는다.
pub const PTY_TRACE_TARGET: &str = "pty_trace";
/// 기록과 묶음 요약에 쓰는 빌드 종류.
pub const BUILD_KIND: &str = if cfg!(debug_assertions) {
    "dev"
} else {
    "release"
};
/// 기록 스레드로 넘기는 큐. 가득 차면 버리고 버린 수를 그 자리에 남긴다.
pub const APP_LOG_QUEUE: usize = 256;
/// 같은 호출 지점이 한 구간에 남길 수 있는 줄 수.
pub const APP_LOG_CALLSITE_BURST: u32 = 20;
pub const APP_LOG_CALLSITE_WINDOW: std::time::Duration = std::time::Duration::from_secs(60);
/// 몇 시간씩 되풀이되는 기록의 한도 (ADR-0417). 수명 주기 단계에는 두지 않는다.
pub const APP_LOG_CALLSITE_SUSTAINED: u32 = 60;
pub const APP_LOG_CALLSITE_SUSTAINED_WINDOW: std::time::Duration =
    std::time::Duration::from_secs(60 * 60);
pub const APP_LOG_MESSAGE_MAX_CHARS: usize = 2_000;
pub const APP_LOG_FIELD_MAX_CHARS: usize = 2_000;
pub const APP_LOG_MAX_FIELDS: usize = 16;
/// 프로세스가 끝나기 직전에 큐가 비기를 기다리는 시간.
pub const APP_LOG_FLUSH_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(1);
/// 큐가 가득 차 있을 때 비우라는 신호를 다시 넣어 보는 간격.
pub const APP_LOG_FLUSH_RETRY: std::time::Duration = std::time::Duration::from_millis(5);
/// 파일을 쓰는 스레드의 이름.
pub const APP_LOG_THREAD: &str = "app-log";
/// 앱 자신의 크레이트가 쓰는 `tracing` 대상의 머리. 이 대상만 정보 수준을 남긴다.
pub const APP_LOG_OWN_TARGET_PREFIX: &str = "laymux";
/// 프론트가 보낸 기록의 상한. 프론트의 자체 제한이 깨져도 파일을 지킨다.
pub const FRONTEND_LOG_MESSAGE_MAX_CHARS: usize = 1_000;
pub const FRONTEND_LOG_STACK_MAX_CHARS: usize = 2_000;
/// 프론트의 기록 전체가 한 구간에 남길 수 있는 줄 수.
pub const FRONTEND_LOG_PER_MINUTE: u32 = 120;
/// 프론트가 보낸 수명 주기 단계가 한 구간에 남길 수 있는 줄 수. 콘솔 기록과 따로 센다.
pub const FRONTEND_LIFECYCLE_PER_MINUTE: u32 = 60;
/// 프론트가 잡은 시각보다 이만큼 늦게 닿은 기록에 늦은 시간을 싣는다. IPC가 막혀 있던 시간이다.
pub const FRONTEND_LOG_LATE_MS: u64 = 1_000;
/// 내보낸 진단 묶음 (ADR-0412). 상태 디렉터리 아래에 최근 몇 개만 둔다.
pub const DIAGNOSTICS_EXPORT_DIR: &str = "diagnostics";
pub const DIAGNOSTICS_EXPORT_PREFIX: &str = "laymux-diagnostics-";
/// 묶음 요약에 적는 앱 이름.
pub const DIAGNOSTICS_EXPORT_APP: &str = "laymux";
pub const DIAGNOSTICS_EXPORT_KEEP: usize = 3;
/// 만드는 중이던 묶음이 이보다 오래 남아 있으면 버려진 것이다.
pub const DIAGNOSTICS_EXPORT_PARTIAL_MAX_AGE: std::time::Duration =
    std::time::Duration::from_secs(60 * 60);
/// 묶음에 넣는 파일 하나의 상한. 넘으면 끝부분만 넣는다.
pub const DIAGNOSTICS_EXPORT_FILE_MAX_BYTES: u64 = 4 * 1024 * 1024;
pub const TERMINAL_CLOSE_CONSOLE_CLI_FLAG: &str = "--terminal-close-console";
pub const ENV_TERMINAL_CLOSE_TOKEN: &str = "LAYMUX_PTY_CLOSE_TOKEN";
pub const PTY_DAEMON_METADATA_CLOSE_DISTRO: &str = "closeWslDistro";
pub const PTY_DAEMON_METADATA_CLOSE_USER: &str = "closeWslUser";
/// How long an installing GUI waits for the daemon to end its sessions and
/// exit (each session teardown is bounded by the PTY terminate grace).
pub const PTY_DAEMON_SHUTDOWN_TIMEOUT_MS: u64 = 5_000;
/// How long the GUI waits for a freshly launched daemon to publish discovery.
pub const PTY_DAEMON_LAUNCH_TIMEOUT_MS: u64 = 5_000;
/// After a failed launch the GUI creates terminals in-process for this long
/// before trying the daemon again, so one unavailable daemon costs the
/// launch timeout once rather than once per terminal.
pub const PTY_DAEMON_UNAVAILABLE_RETRY_MS: u64 = 30_000;
/// The daemon exits after this long with no session and no connection.
pub const PTY_DAEMON_IDLE_EXIT_MS: u64 = 60_000;
/// How often the daemon re-evaluates its idle state.
pub const PTY_DAEMON_IDLE_POLL_MS: u64 = 250;
/// How long the daemon keeps its sessions with no GUI connected
/// (`terminal.ptyDaemonGraceMinutes`, ADR-0312): long enough for an update to
/// install and start the new GUI, which adopts them.
pub const PTY_DAEMON_GRACE_DEFAULT_MINUTES: u32 = 10;
pub const PTY_DAEMON_GRACE_MIN_MINUTES: u32 = 1;
pub const PTY_DAEMON_GRACE_MAX_MINUTES: u32 = 24 * 60;
/// How often a GUI's presence connection checks for a changed grace.
pub const PTY_DAEMON_PRESENCE_POLL_MS: u64 = 1_000;
/// How often a GUI ends the daemon sessions no pane will ever adopt and
/// renews its presence. Longer than the idle exit: each pass connects to every
/// daemon, which would otherwise keep an empty one from ever exiting.
pub const PTY_DAEMON_DETACHED_SWEEP_MS: u64 = 120_000;
/// Back-off after a failed `accept` so a persistent error does not spin.
pub const PTY_DAEMON_ACCEPT_RETRY_MS: u64 = 50;
/// Poll cadence while a freshly launched daemon publishes discovery.
pub const PTY_DAEMON_LAUNCH_POLL_MS: u64 = 50;
/// Size of `daemon.log` at which it becomes the previous file (ADR-0417).
/// Checked on every line: a daemon can run for weeks.
pub const PTY_DAEMON_LOG_MAX_BYTES: u64 = 4 * 1024 * 1024;
/// Daemon state directory under the per-build local state root, and the
/// files inside it (data-flow §8.23).
pub const PTY_DAEMON_DIR_NAME: &str = "pty-daemon";
pub const PTY_DAEMON_DISCOVERY_FILE: &str = "daemon.json";
pub const PTY_DAEMON_LOCK_FILE: &str = "daemon.lock";
pub const PTY_DAEMON_LOG_FILE: &str = "daemon.log";
pub const PTY_DAEMON_PREVIOUS_LOG_FILE: &str = "daemon.previous.log";
/// Windows: private copies of the daemon executable and ConPTY runtime.
#[cfg(windows)]
pub const PTY_DAEMON_RUNTIME_DIR: &str = "runtime";
/// A runtime copy published more recently than this is never collected:
/// its launcher may not have started the daemon that will lock it yet.
#[cfg(windows)]
pub const PTY_DAEMON_RUNTIME_GC_MIN_AGE_MS: u64 = 60_000;
pub const PTY_DAEMON_SOCKET_FILE: &str = "daemon.sock";
/// Each executable build runs its own daemon in a generation directory
/// `<pty-daemon>/g<protocol>-<build>/` (ADR-0308).
pub const PTY_DAEMON_GENERATION_PREFIX: &str = "g";
/// An unused generation directory younger than this is never collected: a
/// GUI of that build may be about to start its daemon.
pub const PTY_DAEMON_GENERATION_GC_MIN_AGE_MS: u64 = 60_000;
/// How long a GUI reuses its listing of the other daemon generations when it
/// looks for a session to adopt (ADR-0308).
pub const PTY_DAEMON_OTHER_GENERATIONS_TTL_MS: u64 = 30_000;
/// Windows: image name of the staged daemon copy. The update installer ends
/// every running `laymux.exe` by image name, so the daemon must not carry it;
/// the uninstaller ends the release one by this name (ADR-0308). A dev
/// build's daemon has its own, so uninstalling the release never ends it.
#[cfg(all(windows, not(debug_assertions)))]
pub const PTY_DAEMON_STAGED_IMAGE: &str = "laymux-pty-daemon.exe";
#[cfg(all(windows, debug_assertions))]
pub const PTY_DAEMON_STAGED_IMAGE: &str = "laymux-dev-pty-daemon.exe";

/// Shared upper bound for one owner transition, including worker polling,
/// cancellation grace, terminal teardown, and scheduler slack.
pub const REMOTE_OWNER_TRANSITION_TIMEOUT_MS: u64 = 750;

/// Maximum complete physical payload accepted by the human structured-input
/// API, including bracketed-paste markers and an optional submit CR.
pub const TERMINAL_STRUCTURED_INPUT_MAX_BYTES: usize = 1024 * 1024;

/// Bounded, owner-checked agent composer clearing (ADR-0355).
pub const AGENT_CLEAR_DELETE_PAIR: &[u8] = b"\x7f\x1b[3~";
pub const AGENT_CLEAR_DELETE_BATCH: usize = 128;
pub const AGENT_CLEAR_COMMAND: &str = "/clear";
pub const AGENT_CLEAR_MAX_WAIT_MS: u64 = 3_000;

/// Remote attachment cache quota expressed in attachments of the configured
/// maximum size (`remote.attachmentMaxMib`, ADR-0227): 256 MiB at the 16 MiB
/// default (ADR-0353). Attachments are short-lived files a CLI reads soon and
/// the 7-day startup cleanup removes, so 16 of the largest is enough.
pub const REMOTE_TERMINAL_ATTACHMENT_CACHE_FILES_OF_MAX_SIZE: usize = 16;
/// Maximum regular-file count retained in the Remote attachment cache. This
/// also bounds zero-byte attachments and the cost of cache scans.
pub const REMOTE_TERMINAL_ATTACHMENT_CACHE_MAX_FILES: usize = 1024;
/// Slack for the non-`data` fields of one Remote attachment JSON body
/// (lease id, bounded file name and MIME type, JSON syntax).
pub const REMOTE_TERMINAL_ATTACHMENT_REQUEST_SLACK_BYTES: usize = 16 * 1024;
/// Cloud relay bound for one browser HTTP request body forwarded over the
/// tunnel (laymux-server `TUNNEL_HTTP_REQUEST_BYTES_LIMIT`). Attachments that
/// arrive through the relay are capped to what fits under it (ADR-0227). 24 MiB
/// leaves room for a 16 MiB attachment's base64 JSON (about 21.4 MiB, ADR-0353).
pub const CLOUD_RELAY_HTTP_REQUEST_BYTES_LIMIT: usize = 24 * 1024 * 1024;
/// Cloud relay bound for one binary Android E2E RPC request body (laymux-server
/// `TUNNEL_HTTP_REQUEST_BYTES_LIMIT` on `POST /api/android/e2e/rpc/binary`). The
/// relay streams that body without buffering it, under the same cumulative byte
/// cap as the browser tunnel path (ADR-0351).
pub const CLOUD_RELAY_ANDROID_E2E_RPC_BODY_LIMIT: usize = CLOUD_RELAY_HTTP_REQUEST_BYTES_LIMIT;
/// Upper bound and default of `remote.attachmentMaxMib` (ADR-0227, ADR-0353).
/// Its base64 JSON body and its Android binary envelope (both about 21.4 MiB)
/// fit under the Cloud relay's 24 MiB request bound.
pub const REMOTE_TERMINAL_ATTACHMENT_MAX_MIB: u32 = 16;
const _: () = assert!(
    android_e2e_rpc_body_limit(REMOTE_TERMINAL_ATTACHMENT_MAX_MIB as usize * 1024 * 1024)
        <= CLOUD_RELAY_ANDROID_E2E_RPC_BODY_LIMIT
);
const _: () = assert!(
    remote_attachment_request_limit(REMOTE_TERMINAL_ATTACHMENT_MAX_MIB as usize * 1024 * 1024)
        <= CLOUD_RELAY_HTTP_REQUEST_BYTES_LIMIT
);
/// Base64 length of the largest decoded attachment a policy allows.
pub const fn remote_attachment_encoded_limit(max_bytes: usize) -> usize {
    max_bytes.div_ceil(3) * 4
}
/// JSON body bound for one attachment request at the given decoded maximum.
pub const fn remote_attachment_request_limit(max_bytes: usize) -> usize {
    remote_attachment_encoded_limit(max_bytes) + REMOTE_TERMINAL_ATTACHMENT_REQUEST_SLACK_BYTES
}
/// Largest inner request plaintext an Android E2E envelope may carry: the
/// attachment JSON at the configurable cap plus the `PlainRequest` wrapper.
pub const ANDROID_E2E_MAX_REQUEST_PLAINTEXT_BYTES: usize =
    remote_attachment_request_limit(REMOTE_TERMINAL_ATTACHMENT_MAX_MIB as usize * 1024 * 1024)
        + REMOTE_TERMINAL_ATTACHMENT_REQUEST_SLACK_BYTES;
/// Fixed prefix of the binary Android E2E RPC request envelope (ADR-0351):
/// format byte, 22-char base64url `sessionId`, u64 big-endian `sequence`.
pub const ANDROID_E2E_RPC_ENVELOPE_PREFIX_BYTES: usize = 1 + 22 + 8;
/// AES-256-GCM tag appended to every Android E2E ciphertext.
pub const ANDROID_E2E_AEAD_TAG_BYTES: usize = 16;
/// Floor of the Android E2E RPC request bound: the 2 MiB the envelope always
/// allowed, so a small host attachment maximum never shrinks ordinary RPCs.
pub const ANDROID_E2E_RPC_BODY_LIMIT_FLOOR: usize = 2 * 1024 * 1024;
/// Body bound for one binary Android E2E RPC request carrying an attachment of
/// the given decoded maximum (ADR-0351): the attachment JSON plus the
/// `PlainRequest` wrapper slack, sealed raw (tag only, no base64 layer) behind
/// the fixed prefix. Never below `ANDROID_E2E_RPC_BODY_LIMIT_FLOOR`.
pub const fn android_e2e_rpc_body_limit(max_bytes: usize) -> usize {
    let derived = remote_attachment_request_limit(max_bytes)
        + REMOTE_TERMINAL_ATTACHMENT_REQUEST_SLACK_BYTES
        + ANDROID_E2E_AEAD_TAG_BYTES
        + ANDROID_E2E_RPC_ENVELOPE_PREFIX_BYTES;
    if derived > ANDROID_E2E_RPC_BODY_LIMIT_FLOOR {
        derived
    } else {
        ANDROID_E2E_RPC_BODY_LIMIT_FLOOR
    }
}
/// Largest binary Android E2E RPC request body any host setting admits: the
/// envelope of an attachment at `REMOTE_TERMINAL_ATTACHMENT_MAX_MIB`.
pub const ANDROID_E2E_RPC_MAX_BODY_BYTES: usize =
    android_e2e_rpc_body_limit(REMOTE_TERMINAL_ATTACHMENT_MAX_MIB as usize * 1024 * 1024);
/// Desktop route of the binary Android E2E RPC request (ADR-0351), shared by
/// the router, the Tailscale Direct guard and the Cloud tunnel allowlist.
pub const ANDROID_E2E_RPC_PATH: &str = "/remote/v1/e2e/rpc";
/// Cloud relay mirror: concurrent binary Android E2E RPC requests the relay
/// admits per instance (laymux-server
/// `android_e2e_rpc_binary_instance_max_requests`, ADR-0351). The desktop
/// tunnel sizes its socket-wide pending budget so this many maximum-size
/// bodies fit at once.
pub const CLOUD_RELAY_ANDROID_E2E_RPC_INSTANCE_MAX_REQUESTS: usize = 4;
/// Cloud relay mirror: idle deadline of a binary Android E2E RPC request body
/// (laymux-server `android_e2e_rpc_binary_body_idle_timeout_seconds`). The
/// desktop tunnel's own backstop must be longer so the relay's 408 reaches the
/// client first.
pub const CLOUD_RELAY_ANDROID_E2E_RPC_BODY_IDLE_TIMEOUT_SECS: u64 = 30;
/// Desktop tunnel backstop for a stalled binary Android E2E RPC body: longer
/// than the relay idle deadline, so it only fires when the relay misbehaves.
pub const ANDROID_E2E_RPC_TUNNEL_BODY_IDLE_TIMEOUT_SECS: u64 = 40;
/// Tailscale Direct: longest gap between two body chunks while the rest of an
/// early-rejected request body is read and discarded (ADR-0352). Matches the
/// relay idle deadline so both transports tolerate the same client stall.
pub const ANDROID_E2E_RPC_DISCARD_IDLE_TIMEOUT_SECS: u64 = 30;
/// Tailscale Direct: total time spent discarding the rest of an
/// early-rejected request body (ADR-0352), mirroring the relay's total body
/// deadline so a trickling caller cannot hold the connection indefinitely.
pub const ANDROID_E2E_RPC_DISCARD_TOTAL_TIMEOUT_SECS: u64 = 300;
/// Startup cleanup age for Remote attachment cache files.
pub const REMOTE_TERMINAL_ATTACHMENT_MAX_AGE_DAYS: u64 = 7;

/// Delay suggested to a Remote client when a Local human-input operation is
/// already draining ahead of its claim reservation.
pub const REMOTE_CLAIM_RETRY_AFTER_MS: u64 = 25;

/// Short lease for a one-shot claim reservation returned with `input_busy`.
/// Each authenticated retry with the matching token renews this lifetime while
/// older Local input is still draining; an abandoned browser therefore blocks
/// new Local input for at most this bounded interval.
pub const REMOTE_CLAIM_RESERVATION_TTL_MS: u64 = 2_000;

/// Base live source bytes accepted ahead of the desktop's contiguous parsed ACK.
pub const TERMINAL_OUTPUT_DESKTOP_BASE_CREDIT_BYTES: usize = 512 * 1024;
/// Maximum materialized payload carried by one desktop v3 envelope.
pub const TERMINAL_OUTPUT_ENVELOPE_MAX_BYTES: usize = 64 * 1024;
/// Maximum number of physical PTY deltas represented by one v3 envelope.
pub const TERMINAL_OUTPUT_ENVELOPE_MAX_DELTAS: usize = 8 * 1024;
/// Strict compact-JSON ceiling for one serialized v3 envelope.
pub const TERMINAL_OUTPUT_ENVELOPE_MAX_WIRE_BYTES: usize = 1024 * 1024;
/// Quiet batching interval before a non-full envelope is emitted.
pub const TERMINAL_OUTPUT_ENVELOPE_QUIET_MS: u64 = 4;
/// Maximum batching delay before a non-full envelope is emitted.
pub const TERMINAL_OUTPUT_ENVELOPE_MAX_DELAY_MS: u64 = 16;
/// Server-side bound for a lost envelope receipt or continuation control.
///
/// This is deliberately longer than the frontend's 5 s control watchdog. It
/// covers one bounded 5 s WebView stall, the pull watchdog's 3 s recovery
/// interval, one 15 s repair invoke, the worst-case hold -> close -> receipt
/// FIFO (3 * 5 s), and 2 s of scheduling margin (ADR-0126).
pub const TERMINAL_OUTPUT_SERVER_DELIVERY_EXPIRY_MS: u64 = 40_000;
/// Bound for one synchronous desktop event-emitter call.
pub const TERMINAL_OUTPUT_ENVELOPE_EMITTER_CALL_TIMEOUT_MS: u64 = 5_000;
/// Bound for joining the desktop delivery workers after close/retirement.
pub const TERMINAL_OUTPUT_DELIVERY_WORKER_SHUTDOWN_TIMEOUT_MS: u64 = 5_000;
/// Maximum direct-event head start before an exact pull may return its envelope.
pub const TERMINAL_OUTPUT_ENVELOPE_DIRECT_EVENT_GRACE_MAX_MS: u64 = 1_000;
/// Total attempts for one immutable envelope before emit fail-stop.
pub const TERMINAL_OUTPUT_ENVELOPE_EMIT_MAX_ATTEMPTS: usize = 3;
pub const TERMINAL_OUTPUT_ENVELOPE_REPAIR_MAX_ATTEMPTS: u8 = 3;
/// ADR-0399. 한 번에 확인하는 데스크톱 v3 유휴 리스 수.
pub const TERMINAL_OUTPUT_IDLE_PROBE_MAX_REQUESTS: usize = 16;
pub const EVENT_TERMINAL_OUTPUT_FAIL_STOPPED: &str = "terminal-output-fail-stopped";
/// Interruptible delay between exact retries of the same envelope.
pub const TERMINAL_OUTPUT_ENVELOPE_EMIT_RETRY_MS: u64 = 5;
/// Maximum bytes in one normal DECSET 2026 frame continuation, opener through terminator.
pub const TERMINAL_OUTPUT_DEC2026_CONTINUATION_MAX_BYTES: usize = 1024 * 1024;
/// One platform PTY callback can already own this many bytes when a credit edge is observed.
pub const TERMINAL_OUTPUT_MAX_READ_CHUNK_BYTES: usize = crate::pty::PTY_READ_BUFFER_BYTES;
/// Lossless desktop retention bound from ADR-0095: B + F + two read-boundary overshoots.
pub const TERMINAL_OUTPUT_MAX_DESKTOP_RETAINED_BYTES: usize =
    TERMINAL_OUTPUT_DESKTOP_BASE_CREDIT_BYTES
        + TERMINAL_OUTPUT_DEC2026_CONTINUATION_MAX_BYTES
        + 2 * TERMINAL_OUTPUT_MAX_READ_CHUNK_BYTES;
/// Bytes retained in each generation-scoped terminal output ring.
pub const TERMINAL_OUTPUT_RING_MAX_BYTES: usize = TERMINAL_OUTPUT_MAX_DESKTOP_RETAINED_BYTES;
/// Backwards-compatible name for the base desktop parsed-credit window.
pub const TERMINAL_OUTPUT_DESKTOP_FLOW_WINDOW_BYTES: usize =
    TERMINAL_OUTPUT_DESKTOP_BASE_CREDIT_BYTES;
/// A desktop attach can carry the complete retained, unparsed prefix without truncation.
pub const TERMINAL_ATTACH_SNAPSHOT_MAX_BYTES: usize = TERMINAL_OUTPUT_MAX_DESKTOP_RETAINED_BYTES;

/// Default scrollback budget (KiB) for the reconstructable screen checkpoint
/// sent to a Remote client on terminal attach.
pub const DEFAULT_REMOTE_SNAPSHOT_MAX_KIB: u32 = 4;

/// Effective bounds for a Remote device's local `snapshotMaxKib` request. The
/// upper bound matches the serialized checkpoint hard cap. The current
/// viewport, alternate buffer and restore modes remain mandatory even when
/// their minimum serialization is larger than the requested soft budget.
pub const MIN_REMOTE_SNAPSHOT_MAX_KIB: u32 = 1;
pub const MAX_REMOTE_SNAPSHOT_MAX_KIB: u32 = 1024;
/// Absolute serialized xterm checkpoint limit, independent of its soft
/// scrollback budget.
pub const REMOTE_RENDER_CHECKPOINT_ABSOLUTE_MAX_BYTES: usize = 1024 * 1024;

/// Maximum source bytes returned by one Remote FileViewer render request.
/// The frontend may expand images through base64 and preview documents, so the
/// source cap stays deliberately small and is enforced before image reads.
pub const MAX_REMOTE_FILE_VIEWER_BYTES: usize = 8 * 1024 * 1024;

/// Android E2E FileViewer source cap. Base64-bearing render/download payloads
/// must still fit the route-scoped inner JSON limit and the 4 MiB encrypted
/// plaintext envelope (ADR-0208).
pub const MAX_ANDROID_E2E_FILE_VIEWER_BYTES: usize = 2 * 1024 * 1024;
/// Maximum serialized inner JSON response for Android E2E FileViewer RPCs.
/// This is enforced in the frontend before the Tauri IPC response is built
/// and again at the Rust dispatcher boundary.
pub const MAX_ANDROID_E2E_FILE_VIEWER_RESPONSE_BYTES: usize = 3 * 1024 * 1024;

/// Maximum Unicode scalar count accepted from one Remote terminal selection
/// before the desktop path-link parser runs. This matches the maximum valid
/// `terminal.pathLinkMaxLength` setting.
pub const MAX_REMOTE_PATH_LINK_SELECTION_CHARS: usize = 4096;

/// Maximum lines accepted from one Remote terminal selection, matching the
/// desktop selection parser's line cap (ADR-0148).
pub const MAX_REMOTE_PATH_LINK_SELECTION_LINES: usize = 8;

/// Maximum paths accepted by one `stat_paths` batch. A selection contributes at
/// most 16 candidates (ADR-0148), while a Remote idle screen scan can carry a
/// whole viewport worth of paths (ADR-0188); this is the ceiling on filesystem
/// lookups one batch may perform, not the selection candidate cap.
pub const MAX_PATH_LINK_CANDIDATES: usize = 64;

/// Maximum terminal rows the Remote idle scan may send as one screen, and the
/// candidate cap applied to it. Beyond these the scan drops the tail rather
/// than abandoning the screen (ADR-0188).
pub const MAX_REMOTE_PATH_LINK_SCREEN_LINES: usize = 64;

/// Maximum Unicode scalar count accepted across all lines of one Remote idle
/// screen scan request.
pub const MAX_REMOTE_PATH_LINK_SCREEN_CHARS: usize = 8192;

/// Maximum Unicode scalar count accepted for the terminal id attached to a
/// Remote path-link validation request. Runtime terminal ids are much shorter;
/// this only prevents an authenticated client from forwarding an unbounded id
/// through the async frontend bridge.
pub const MAX_REMOTE_PATH_LINK_TERMINAL_ID_CHARS: usize = 256;

/// Maximum entries returned by one Remote FileViewer directory listing
/// (ADR-0198). Past this the bridge truncates the sorted list and reports
/// `truncated:true` — partial front-of-list beats failing the whole directory.
pub const MAX_REMOTE_FILE_VIEWER_LIST_ENTRIES: usize = 1000;

/// Secret-capability header required by Remote FileViewer endpoints.
pub const REMOTE_FILE_VIEWER_CAPABILITY_HEADER: &str = "x-laymux-remote-file-viewer";

/// Source bytes the desktop FileViewer reads when the caller names no limit.
/// Remote always passes `MAX_REMOTE_FILE_VIEWER_BYTES` instead; this is the
/// in-process default, so it only has to stay under "instant to render".
pub const DEFAULT_FILE_VIEWER_BYTES: usize = 1024 * 1024;

/// Largest PDF the desktop viewer inlines as a base64 data URL. Past this the
/// viewer reports the file as binary and offers to open it in the host app —
/// base64 inflates by a third and the whole string crosses the IPC boundary,
/// so a large PDF costs far more than it looks.
pub const MAX_INLINE_PDF_BYTES: u64 = 32 * 1024 * 1024;

/// Archive entries listed in one viewer response. Past this the listing reports
/// itself truncated together with the real total, so a jar with 50k class files
/// stays readable instead of freezing the pane.
pub const MAX_ARCHIVE_ENTRIES: usize = 5_000;

/// Inflated bytes a `.tar.gz` listing may consume while walking headers. Only
/// the gzip layer is decompressed and only far enough to read 512-byte headers,
/// but a crafted archive can inflate without ever ending — this bounds it.
pub const MAX_ARCHIVE_INFLATE_BYTES: u64 = 256 * 1024 * 1024;

/// Number of bytes to scan from the end of a terminal output buffer when
/// detecting activity state or Claude Code presence. 16KB covers terminal
/// title sequences even when OSC 133 markers have scrolled out.
pub const ACTIVITY_SCAN_BYTES: usize = 16384;

/// Maximum bytes to scan forward from a Claude Code status marker (● or ·)
/// to extract message text. TUI cursor-addressing can spread text across many bytes.
pub const STATUS_MESSAGE_SCAN_BYTES: usize = 500;

/// DEC 2026 Synchronized Output set sequence: ESC [ ? 2 0 2 6 h
/// TUI apps (Claude Code, neovim) send this before each frame redraw.
/// Shell commands never use it, making it a high-confidence activity signal.
pub const DEC_SYNC_OUTPUT_SET: &[u8] = b"\x1b[?2026h";

// ── MCP (Model Context Protocol) ──────────────────────────────────

pub const MCP_SERVER_NAME: &str = "laymux";

/// MCP Resource URIs.
///
/// Resources provide read-only, subscribable views of IDE state for MCP clients.
/// The full URI for a parameterized resource follows the pattern
/// `terminal://{terminal_id}` / `terminal://{terminal_id}/output`.
pub const MCP_URI_WORKSPACE_ACTIVE: &str = "workspace://active";
pub const MCP_URI_WORKSPACE_LIST: &str = "workspace://list";
pub const MCP_URI_PROFILE_LIST: &str = "profile://list";

/// Scheme prefixes used when parsing resource URIs.
pub const MCP_SCHEME_TERMINAL: &str = "terminal://";
pub const MCP_SCHEME_WORKSPACE: &str = "workspace://";
pub const MCP_SCHEME_PROFILE: &str = "profile://";

/// Tauri event broadcast whenever any workspace state (list, active, panes)
/// changes. The MCP resource bridge listens for this to emit
/// `notifications/resources/updated` on subscribed workspace:// URIs.
pub const EVENT_WORKSPACE_STATE_CHANGED: &str = "workspace-state-changed";

/// Tauri event broadcast whenever the set of live terminals changes (a terminal
/// is created or closed). The MCP resource bridge listens for this to emit
/// `notifications/resources/list_changed` to every connected peer so clients
/// re-query `resources/list` and discover new / removed `terminal://{id}` URIs.
pub const EVENT_TERMINALS_LIST_CHANGED: &str = "terminals-list-changed";

/// Fallback delay (ms) to arm the notify gate for shells without preexec
/// (e.g., PowerShell without PSReadLine). After this delay,
/// notifications are enabled even without observing a user command.
pub const NOTIFY_GATE_FALLBACK_MS: u64 = 3000;

/// Grace window for preserving a previously detected interactive app when the
/// current title evaluation returns `None` (issue #237).
///
/// TUI apps (Claude Code, Codex, etc.) periodically emit OSC 0/2 title updates
/// that do not carry the app name:
///   - Path-like titles (`~/project`, `C:\Users\...`, `//wsl.localhost/...`)
///     are rejected outright by `detect_interactive_app_from_title`.
///   - Braille / star spinner titles appear before the output buffer has
///     accumulated the "Claude Code" / "OpenAI Codex" banner string that
///     `known_*_terminals` relies on.
///   - PowerShell's `prompt` function rewrites the window title on every
///     keystroke while Claude is running.
///
/// Within this window after the last successful detection, the live-title
/// detector keeps returning the previously detected app instead of `None`,
/// so the frontend never briefly sees `interactiveApp: null` and flips the
/// workspace icon back to "shell". New detections (including transitions
/// to a different app) refresh the timestamp immediately.
///
/// 5 seconds is long enough to absorb the Claude splash / Codex banner
/// initialization gap observed in practice while staying short enough that
/// a process that actually exited becomes visible quickly. Process-exit
/// integration (child exit signals / OSC 133;D fallback) is tracked as a
/// follow-up to issue #237.
pub const INTERACTIVE_APP_GRACE_WINDOW: Duration = Duration::from_secs(5);

// ── Activity reconcile (ADR-0135) ──────────────────────────────────

/// Event carrying the panes whose authoritative activity no longer matches what
/// the backend last published. Payload:
/// `[{ terminalId, activity, activitySequence }]`.
pub const EVENT_TERMINAL_ACTIVITY_RECONCILED: &str = "terminal-activity-reconciled";

/// Memory-only scheduling wakeup; it does not refresh process snapshots.
pub const ACTIVITY_RECONCILE_INTERVAL: Duration = Duration::from_millis(250);
/// Metadata-only wakeup above; OS/guest observations are demand driven.
pub const ACTIVITY_FALLBACK_INTERVAL: Duration = Duration::from_secs(120);
pub const ACTIVITY_DOMAIN_SPACING: Duration = Duration::from_secs(2);
/// Storage lifetime only. It grants neither negative liveness nor fresh input.
pub const ACTIVITY_DISPLAY_RETENTION: Duration = Duration::from_secs(180);

// ── WSL interactive-app liveness (ADR-0134) ────────────────────────

/// Upper bound for one `wsl.exe --exec` liveness probe.
pub const WSL_LIVENESS_PROBE_TIMEOUT: Duration = Duration::from_secs(3);

/// Upper bound for a whole `wsl_liveness::refresh` pass — default-distribution
/// resolution plus every distribution's probe, together.
///
/// A per-probe timeout alone does not bound the pass: resolution can burn one
/// timeout before the first probe starts, and each distribution costs another,
/// so the pass grows with the number of distributions. Since the pass is what
/// separates two published snapshots, an unbounded pass is an unbounded verdict
/// age, and a negative that outlives `WSL_LIVENESS_AUTHORITATIVE_MAX_AGE`
/// degrades to `Unknown` — handing an exited agent's still-resident banner back
/// to the heuristics. Work that does not fit the budget is skipped, which costs
/// those panes a verdict for one pass instead of the freshness of every pane.
pub const WSL_LIVENESS_PASS_BUDGET: Duration = Duration::from_secs(4);

/// How long a published snapshot may assert that **nothing** is running in a
/// pane.
pub const WSL_LIVENESS_AUTHORITATIVE_MAX_AGE: Duration = Duration::from_secs(8);

/// How long a published snapshot may keep asserting that an app **is** running.
/// Longer than the negative window on purpose: a stale positive only delays
/// noticing an exit, while a stale negative would suppress live detection.
pub const WSL_LIVENESS_POSITIVE_MAX_AGE: Duration = Duration::from_secs(20);

/// On-demand HOME resolution cache; never a periodic default-distro scan.
pub const WSL_HOME_CACHE_TTL: Duration = Duration::from_secs(60);
pub const WSL_USER_REGISTRY_KEY: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Lxss";
pub const WSL_DEFAULT_DISTRIBUTION_VALUE: &str = "DefaultDistribution";
pub const WSL_DISTRIBUTION_NAME_VALUE: &str = "DistributionName";

// ── Shared WSL guest observations (ADR-0335) ───────────────────────

/// How long a completed WSL guest observation — the agent process scan or a
/// Codex diagnostics batch — keeps serving display polling.
///
/// Persistence and exit verification never take it on age: they accept only an
/// observation that started at or after their own boundary. Two bounds, both
/// asserted in `wsl_probe::snapshot`:
///
/// - at least `WSL_AGENT_PROBE_TIMEOUT`, so a polling caller joins a run that is
///   still in flight instead of starting a second one beside it;
/// - at most `ACTIVITY_RECONCILE_INTERVAL`, so attribution polling is never
///   staler than one pass of the liveness verdict it is combined with.
pub const WSL_GUEST_SNAPSHOT_MAX_AGE: Duration = Duration::from_secs(3);

// ── Console-less WSL runs (ADR-0334) ───────────────────────────────

/// File name of the WSL client. Bare, it resolves to the inbox launcher in
/// `System32`; joined to the lifted install location it is the real client.
pub const WSL_EXE: &str = "wsl.exe";

/// Registry key (under `HKEY_LOCAL_MACHINE`) where the lifted WSL package
/// records where it is installed.
pub const WSL_MSI_REGISTRY_KEY: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Lxss\MSI";

/// Value under [`WSL_MSI_REGISTRY_KEY`] holding the install directory.
pub const WSL_MSI_INSTALL_LOCATION_VALUE: &str = "InstallLocation";

// ── Sleep prevention (ADR-0114) ────────────────────────────────────

/// How often a held inhibitor is checked for having died behind our back.
///
/// The frontend only calls in on a *change*, so without this a `systemd-inhibit`
/// child killed from outside would stay unnoticed for as long as the user's
/// mode and terminals hold still — which in `always` mode is forever.
pub const SLEEP_INHIBIT_WATCHDOG_INTERVAL: Duration = Duration::from_secs(30);

/// How long a freshly spawned `systemd-inhibit` is watched before its lock
/// is believed.
///
/// `systemd-inhibit` execs fine and *then* exits non-zero when the inhibit
/// call itself fails — no D-Bus session, no seat, a container, a polkit
/// denial. Without this window that failure is indistinguishable from
/// success, and the UI would claim the machine is being kept awake while it
/// sleeps through the user's build.
pub const SLEEP_INHIBIT_SPAWN_GRACE: Duration = Duration::from_millis(300);

/// Step between `try_wait()` checks while watching the child spawn or exit.
pub const SLEEP_INHIBIT_POLL_INTERVAL: Duration = Duration::from_millis(10);

/// How long the child is given to notice EOF on its stdin before it is killed.
pub const SLEEP_INHIBIT_RELEASE_GRACE: Duration = Duration::from_millis(300);

/// Cap on captured `systemd-inhibit` stderr. Enough for a diagnostic, bounded
/// so a chatty child cannot grow it without limit.
pub const SLEEP_INHIBIT_STDERR_CAPTURE_LIMIT: usize = 4096;

pub const EVENT_AGENT_HOOK_INSPECTION_NEEDED: &str = "agent-hook-inspection-needed";
pub const AGENT_HOOK_INSPECTION_MAX_TARGETS: usize = 512;
/// Live (terminal, Claude|Codex) usage observations kept for missing-integration
/// notices (ADR-0330); closed terminals are forgotten.
pub const AGENT_USAGE_MAX_OBSERVATIONS: usize = 1024;
/// Resolved (provider, environment) usage targets kept for the app run (ADR-0330).
pub const AGENT_USAGE_MAX_TARGETS: usize = 64;

// ── WebView2 process failure recovery (ADR-0336) ───────────────────

/// Label of the one webview window `tauri.conf.json` declares.
pub const MAIN_WINDOW_LABEL: &str = "main";

/// Automatic GUI restarts allowed inside [`WEBVIEW_RECOVERY_WINDOW_MS`]. A
/// session that keeps killing WebView2 — the USER handle exhaustion of
/// ADR-0334 — fails again right after a restart, so the budget is small and
/// the next failure asks the user instead.
pub const WEBVIEW_RECOVERY_MAX_RESTARTS: usize = 2;

/// Sliding window of the restart budget. Kept on disk with the restarts:
/// each restart is a new process that remembers nothing of the last one.
pub const WEBVIEW_RECOVERY_WINDOW_MS: u64 = 10 * 60 * 1000;

/// An unresponsive-renderer report restarts the GUI only once the frontend
/// has sent no health report (ADR-0080, every second while its main thread
/// runs) for this long. An output flood can keep the main thread busy for
/// seconds (#606) and still let the probe through.
pub const WEBVIEW_HANG_SILENCE_MS: u64 = 30_000;

/// The recent recovery restarts, in the cache directory.
pub const WEBVIEW_RECOVERY_HISTORY_FILE: &str = "webview-recovery.json";

/// First argument of a GUI started to replace one whose WebView failed; the
/// second is the PID of that predecessor.
pub const GUI_RELAUNCH_AFTER_CLI_FLAG: &str = "--relaunch-after";

/// How long a relaunched GUI waits for its predecessor to exit before it
/// starts anyway. Exiting normally takes well under a second.
pub const GUI_RELAUNCH_PREDECESSOR_WAIT_MS: u32 = 10_000;

/// Explicit pane restart checkpoint reason (ADR-0348).
pub const SESSION_CHECKPOINT_REASON_RESTART: &str = "restart";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn composer_star_request_limit_accepts_every_maximum_escaped_field() {
        let value = "\0".repeat(COMPOSER_STARRED_ENTRY_MAX_BYTES);
        let label = "\0".repeat(COMPOSER_STARRED_ENTRY_LABEL_MAX_BYTES);
        let body = serde_json::to_vec(&serde_json::json!({
            "leaseId": "lease",
            "value": value,
            "text": value,
            "previousValue": value,
            "starred": true,
            "label": label,
            "send": true,
        }))
        .unwrap();

        assert!(body.len() <= REMOTE_COMPOSER_STARRED_REQUEST_MAX_BYTES);
    }

    #[test]
    fn propagation_timeout_is_positive() {
        assert!(PROPAGATION_TIMEOUT.as_secs() > 0);
    }

    #[test]
    fn event_names_are_kebab_case() {
        let events = [
            EVENT_SYNC_CWD,
            EVENT_SYNC_BRANCH,
            EVENT_LX_NOTIFY,
            EVENT_SET_TAB_TITLE,
            EVENT_COMMAND_STATUS,
            EVENT_OPEN_FILE,
            EVENT_CLAUDE_TERMINAL_DETECTED,
            EVENT_AUTOMATION_REQUEST,
            EVENT_TERMINAL_CWD_CHANGED,
            EVENT_TERMINAL_TITLE_CHANGED,
            EVENT_CLAUDE_MESSAGE_CHANGED,
            EVENT_TERMINAL_OUTPUT_ACTIVITY,
            EVENT_REMOTE_CONTROL_CHANGED,
            EVENT_REMOTE_SESSION_CHANGED,
            EVENT_WORKSPACE_STATE_CHANGED,
            EVENT_TERMINALS_LIST_CHANGED,
        ];
        for name in events {
            assert!(!name.is_empty(), "Event name should not be empty");
            assert!(
                !name.contains(' '),
                "Event '{name}' should not contain spaces"
            );
        }
    }

    #[test]
    fn mcp_resource_uris_have_expected_schemes() {
        assert!(MCP_URI_WORKSPACE_ACTIVE.starts_with(MCP_SCHEME_WORKSPACE));
        assert!(MCP_URI_WORKSPACE_LIST.starts_with(MCP_SCHEME_WORKSPACE));
        assert!(MCP_URI_PROFILE_LIST.starts_with(MCP_SCHEME_PROFILE));
        assert!(MCP_SCHEME_TERMINAL.ends_with("://"));
        assert!(MCP_SCHEME_WORKSPACE.ends_with("://"));
        assert!(MCP_SCHEME_PROFILE.ends_with("://"));
    }

    #[test]
    fn detect_dec_2026_in_pty_chunk() {
        let chunk = b"some text\x1b[?2026h\x1b[1;1Hcontent\x1b[?2026l";
        assert!(chunk
            .windows(DEC_SYNC_OUTPUT_SET.len())
            .any(|w| w == DEC_SYNC_OUTPUT_SET));
    }

    #[test]
    fn no_dec_2026_in_shell_output() {
        let chunk = b"total 42\ndrwxr-xr-x 2 user user 4096\n";
        assert!(!chunk
            .windows(DEC_SYNC_OUTPUT_SET.len())
            .any(|w| w == DEC_SYNC_OUTPUT_SET));
    }

    #[test]
    fn env_names_are_screaming_snake_case() {
        let envs = [
            ENV_LX_ENDPOINT_FILE,
            ENV_LX_TERMINAL_ID,
            ENV_LX_GROUP_ID,
            ENV_LX_AUTOMATION_PORT,
            ENV_LX_PROPAGATED,
            ENV_CODEX_HOME,
            ENV_CODEX_SQLITE_HOME,
        ];
        for name in envs {
            assert!(
                name.chars().all(|c| c.is_ascii_uppercase() || c == '_'),
                "Env var '{name}' should be SCREAMING_SNAKE_CASE"
            );
        }
    }
}
