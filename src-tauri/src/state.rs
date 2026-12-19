use std::collections::{HashMap, HashSet, VecDeque};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::AtomicU64;
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use crate::lock_ext::MutexExt;
use crate::output_buffer::TerminalOutputBuffer;
use crate::pty::PtyHandle;
use crate::terminal::{SyncGroup, TerminalNotification, TerminalSession};
use crate::terminal_output::SharedTerminalProtocolStates;

/// Global application state shared across all commands and PTY callbacks.
///
/// ## Lock ordering
///
/// When acquiring multiple locks, always follow this order to prevent deadlocks:
///
/// 1. `terminals`
/// 2. terminal-output session registry
/// 3. `terminal_protocol_states` compatibility table / per-terminal protocol gate
/// 4. `output_buffers` compatibility table / per-terminal output ring
/// 5. `known_claude_terminals`
/// 6. `known_codex_terminals`
/// 7. `known_grok_terminals`
/// 8. `last_detected_interactive_app`
/// 9. `recently_exited_interactive_app`
/// 10. `notifications`
/// 11. `sync_groups`
/// 12. `propagated_terminals`
/// 13. `pty_handles` / `automation_channels` / `ipc_socket_path`
/// 14. `remote_access`
/// 15. `remote_control`
/// 16. `cloud_tunnel`
/// 17. `cloud`
/// 18. `exec_locks` (table mutex; held only to get/insert a per-terminal lock,
///     never across `.await` and never while holding another `AppState` lock)
/// 19. `pty_callback_states` (table mutex; held only to get/insert/remove one
///     terminal's `Arc`, never while holding another `AppState` lock)
/// 20. `pty_daemon_adoption_seen` (leaf: may be taken while holding any lock
///     above, and never holds another lock itself)
/// 21. `agent_usage` (leaf, ADR-0330: the detection path records into it while
///     holding any lock above; resolution copies it out and releases it before
///     taking `terminals`, and it is never held across a gate or I/O)
/// 22. `terminal_output_reconnects` (leaf mutex+condvar; the mutex is released
///     before all I/O and before any other AppState lock; close waits only in
///     a blocking worker before touching the terminal catalog)
///
/// Never acquire a lower-numbered lock while holding a higher-numbered one.
/// Inside one terminal-output session, nested locks have their own fixed order:
/// per-terminal protocol gate -> session runtime -> output ring -> desktop flow.
/// Paths that skip a lock, including retirement, preserve the remaining relative
/// order.
///
/// The per-terminal locks *inside* `exec_locks` are `tokio::sync::Mutex` because
/// a writer holds one across `.await` (the body→CR delay); they are acquired
/// only after the `exec_locks` table mutex has been released, so they sit
/// outside this ordering.
/// `settings_update_lock` is also async and is held only across frontend settings
/// snapshot/validation/apply awaits, never together with a synchronous AppState lock.
/// `usage_probe` owns its own registry mutex and participates in no ordering with
/// the locks above: nothing acquires it while holding another `AppState` lock, and
/// its worker threads touch no `AppState` state (ADR-0102).
/// `commands::github_repo` owns its per-repository snapshot registry on the same
/// terms: its locks are taken only on `spawn_blocking` workers that touch no
/// `AppState` state, so they join no ordering above (ADR-0106).
/// `sleep_inhibitor` likewise owns a mutex that guards only itself and is taken
/// from the `set_sleep_inhibit` command alone, never under another lock (ADR-0114).
/// `app_update` likewise owns an isolated status mutex. Updater network and
/// installer awaits never hold it or any ordered `AppState` lock (ADR-0174).
/// `session_checkpoint` likewise owns only its request/ack registry and atomic
/// mutation admission count; its finalization drain acquires `remote_control`
/// only after the checkpoint registry lock is released (ADR-0222).
/// `file_viewer_signal` likewise guards only the last desktop viewer signal; the
/// heartbeat reads it after releasing `remote_control` (ADR-0291).
/// `wsl_guest_snapshots` likewise owns only its run table and per-run outcome
/// mutexes. Callers read `pty_handles` for the catalog and release it before
/// entering; neither mutex is held across guest I/O, while waiting on the
/// other, or with any ordered `AppState` lock (ADR-0335).
/// `session_processes` owns an isolated observation gate and leaf cache. Its
/// callers hold no AppState lock; it may read the catalog before/after OS I/O.
/// `agent_hook_bindings` and `activity_reconcile` are leaf memory locks, never
/// held across I/O or while acquiring another AppState lock (ADR-0362).
/// The Android pairing lifecycle mutex is outside `AppState`, but unlike those
/// isolated registries it may nest `remote_access`: acquire it before every
/// `AppState` lock and never enter it while holding one (ADR-0144).
/// The Android E2E session registry is another external predecessor. Its
/// authorization-commit path may briefly nest `remote_access` then
/// `remote_control`, so the complete relative order is pairing lifecycle ->
/// Android E2E registry -> `remote_access` -> `remote_control`. Never enter the
/// E2E registry while an ordered `AppState` lock is held (ADR-0208).
///
/// ## Poison policy
///
/// Operational access fails closed through `MutexExt::lock_or_err`. Explicit
/// close/rollback may recover a guard only through the discard-only helper and
/// still follows the order above. Recovered state is removed/overwritten or an
/// extracted OS resource is terminated; it is never returned to operation and
/// the mutex poison is not cleared. See ADR-0087 and api-contracts §14.3.
pub struct AppState {
    pub session_processes: crate::process_tree::SessionProcessCache,
    pub(crate) agent_hook_bindings: Mutex<crate::commands::HookStateCache>,
    pub activity_reconcile: crate::activity_reconcile::Demand,

    /// Leaf lock: clone hook observations before any process/filesystem I/O.
    pub agent_hook_observations: Mutex<crate::agent_hooks::observations::HookRegistry>,
    /// Inspection gate precedes AppState locks; cache is a leaf, never held for I/O.
    /// State polling only reads the cache and never waits on the inspection gate.
    pub agent_hook_inspections: crate::agent_hooks::inspections::InspectionCache,
    /// App-lifetime MCP registration status (ADR-0325, ADR-0324 lifecycle).
    pub agent_mcp_inspections: crate::agent_hooks::mcp::McpInspections,
    /// Heuristic Claude/Codex usage per environment for missing notices (ADR-0330).
    pub agent_usage: crate::agent_hooks::usage::AgentUsage,
    pub terminals: Arc<Mutex<HashMap<String, TerminalSession>>>,
    pub sync_groups: Mutex<HashMap<String, SyncGroup>>,
    /// PTY 설치 전에 도착한 그룹 변경. terminals 락 아래에서만 접근하는 리프 락.
    pub pending_terminal_groups: Mutex<HashMap<String, String>>,
    pub pty_handles: Mutex<HashMap<String, PtyHandle>>,
    pub ipc_socket_path: Mutex<Option<String>>,
    pub output_buffers: Arc<Mutex<HashMap<String, TerminalOutputBuffer>>>,
    /// Generation-scoped terminal output registry plus the compatibility
    /// protocol-gate index. The canonical session owns protocol state, ring
    /// identity, retirement, and subscribers as one Arc lifetime.
    pub terminal_protocol_states: SharedTerminalProtocolStates,
    pub automation_channels:
        Mutex<HashMap<String, tokio::sync::oneshot::Sender<serde_json::Value>>>,
    /// Isolated startup/retry gate; its status mutex is a leaf. Never enter the
    /// gate while holding an ordered AppState lock (ADR-0374).
    pub automation_server: Arc<crate::automation_server::lifecycle::ServerLifecycle>,
    /// Terminals that recently received a propagated command (e.g., cd from sync-cwd).
    /// Used to suppress OSC echo loops. Entries expire after PROPAGATION_TIMEOUT.
    pub propagated_terminals: Mutex<HashMap<String, Instant>>,
    /// Single source of truth for Claude Code terminal detection.
    /// Populated proactively by the PTY output callback (real-time) and
    /// by frontend via `mark_claude_terminal` command (from command text detection).
    /// Removed when the terminal title no longer contains "Claude Code" (exit detection)
    /// or when the terminal session closes.
    /// Both backend (CWD skip) and frontend (activity display) consume this state.
    pub known_claude_terminals: Arc<Mutex<HashSet<String>>>,
    /// Single source of truth for Codex terminal detection.
    /// Populated proactively by the PTY output callback and frontend command detection.
    /// Removed when the terminal session closes.
    pub known_codex_terminals: Arc<Mutex<HashSet<String>>>,
    /// Single source of truth for Grok Build terminal detection.
    /// Same lifecycle as the Claude/Codex sets (ADR-0156).
    pub known_grok_terminals: Arc<Mutex<HashSet<String>>>,
    /// The `Arc<PtyCallbackState>` each PTY output callback owns, published here
    /// so an exit observed *outside* that callback can clear its detection
    /// flags.
    ///
    /// `claude_detected` / `codex_detected` are the callback's own memory of
    /// whether the pane is in an agent session, and `resolve_claude_detected`
    /// ORs the flag with `known_claude_terminals` — so clearing the shared set
    /// alone leaves the callback believing the session is still open. It then
    /// reports the *next* app launch as a continuation instead of an entry, and
    /// the entry-only cleanup (dropping the recently-exited marker) never runs.
    /// The reconcile worker owns exits that produced no title (ADR-0135 §4-2),
    /// so it needs the same reach into these flags that the callback has.
    ///
    /// Entries are inserted when the PTY spawns and removed when it closes.
    pub pty_callback_states: Mutex<HashMap<String, Arc<crate::activity::PtyCallbackState>>>,
    /// Per-terminal grace-window cache of the last successfully detected
    /// interactive app name and the `Instant` of that detection.
    ///
    /// Used by `activity::detect_interactive_app_from_live_title` to preserve
    /// the previous detection across title events that evaluate to `None`
    /// (path-like titles, early-splash spinner frames, PowerShell `prompt`
    /// rewrites). Entries older than `INTERACTIVE_APP_GRACE_WINDOW` are
    /// ignored. See issue #237.
    pub last_detected_interactive_app: Arc<Mutex<HashMap<String, (String, Instant)>>>,
    /// Per-terminal negative cache: records the moment an interactive app
    /// (Claude / Codex) was explicitly seen to exit via the PTY title
    /// state machine. Used by `activity::is_claude_terminal_from_buffer`
    /// and its Codex mirror to suppress the buffer-scan strong-signal
    /// branch for the duration of `INTERACTIVE_APP_GRACE_WINDOW`,
    /// preventing the still-resident `Claude Code` / `OpenAI Codex`
    /// banners in the recent 16KB window from re-pinning the cache the
    /// moment the user returns to the shell prompt.
    pub recently_exited_interactive_app: Arc<Mutex<HashMap<String, (String, Instant)>>>,
    /// Single source of truth for terminal notifications.
    /// Stored in backend so `get_terminal_summaries` can return unread counts.
    pub notifications: Arc<Mutex<Vec<TerminalNotification>>>,
    /// Auto-incrementing counter for notification IDs.
    pub notification_counter: AtomicU64,
    /// Direct Remote runtime access gate plus an in-memory snapshot of the
    /// persisted Remote settings used by latency-sensitive owner checks.
    pub remote_access: Mutex<crate::remote_server::RemoteAccessRuntimeState>,
    /// Current Direct Remote Mode controller lease plus local reclaim lockout state.
    pub remote_control: Mutex<crate::remote_server::RemoteControlState>,
    /// Runtime cloud tunnel worker control. Stored separately from status so
    /// disconnect can cancel the long-running WSS task without holding cloud.
    pub cloud_tunnel: Mutex<Option<crate::cloud::tunnel::TunnelControl>>,
    /// Runtime cloud relay connection status. Pairing/tunnel workers update this state.
    pub cloud: Mutex<crate::cloud::CloudStatus>,
    /// Memory-only Android E2E challenges and data sessions (ADR-0146).
    /// Usually the registry is held only to insert/remove/clone one session
    /// Arc. The claim authorization commit is the narrow exception: under the
    /// pairing lifecycle predecessor it retains the registry through the
    /// ordered `remote_access` -> `remote_control` mutation (ADR-0208).
    /// Per-session async locks are never acquired while the registry is held.
    pub android_e2e: crate::android_e2e::AndroidE2eState,
    /// Process-global per-terminal lock table serializing `write_input` /
    /// `execute_command` on the same terminal (#314). Living on the shared
    /// `Arc<AppState>` — not on the per-MCP-session handler — is what makes the
    /// serialization hold **across MCP sessions** (#427). Entries are removed on
    /// terminal close so the table does not grow unbounded.
    ///
    /// The outer table is a `std::sync::Mutex` (held only briefly to get/insert,
    /// never across `.await`, so sync close paths can clean it too); each entry
    /// binds the lock Arc to one terminal generation, and each inner lock is a
    /// `tokio::sync::Mutex` because a writer holds it across the body→CR delay.
    pub exec_locks: SharedExecLocks,
    /// Non-callback cleanup/reaper coordinators for generation-scoped fatal PTY
    /// cleanup. Both exist before AppState becomes usable; per-handle reaper
    /// spawn failures retain and retry the owned job.
    pub terminal_teardown_dispatcher: TerminalTeardownDispatcher,
    /// Serializes settings snapshot → validation → persistence across MCP sessions
    /// and legacy Automation setters so optimistic revisions cannot lose updates.
    pub settings_update_lock: tokio::sync::Mutex<()>,
    /// Frontend responsiveness vitals plus bridge counters, served by
    /// `GET /api/v1/diagnostics/frontend` without a bridge round-trip so a stalled
    /// WebView is still diagnosable (issue #606). Diagnostic, except that the
    /// WebView hang recovery reads when the last report landed (ADR-0336). Its
    /// own `Mutex`/atomics participate in no ordering with the locks above
    /// because nothing reads it while holding another AppState lock.
    pub frontend_health: Arc<crate::frontend_health::FrontendHealthState>,
    /// ADR-0397. GUI setup에서만 활성화하고 테스트 상태는 디스크에 쓰지 않는다.
    pub(crate) render_incidents: crate::render_incidents::Recorder,
    /// Claude usage probes. Owns headless `claude` PTYs that are deliberately
    /// absent from `terminals`, keyed by `CLAUDE_CONFIG_DIR` (ADR-0102).
    pub usage_probe: Arc<crate::usage_probe::UsageProbe>,
    /// Grok usage probes. Owns headless `grok` PTYs that are deliberately
    /// absent from `terminals`, keyed by `GROK_HOME` (ADR-0156).
    pub grok_usage_probe: Arc<crate::grok_usage_probe::GrokUsageProbe>,
    /// The process's only OS sleep inhibitor (ADR-0114). Owns its own mutex and
    /// participates in no ordering above: nothing acquires it while holding
    /// another AppState lock.
    pub sleep_inhibitor: Arc<crate::power::SleepInhibitor>,
    /// Process-global GitHub update status and operation gate (ADR-0174).
    pub app_update: Arc<crate::app_update::UpdateManager>,
    /// Frontend checkpoint request/ack rendezvous plus update finalization gate.
    pub session_checkpoint: crate::session_checkpoint::SessionCheckpointRuntime,
    /// Terminal ids already created once in this GUI process. Only the first
    /// create of an id may adopt a PTY daemon session (ADR-0301).
    pub pty_daemon_adoption_seen: Mutex<std::collections::HashSet<String>>,
    /// Leaf lifecycle claims: serialize output reconnect with explicit close.
    pub(crate) terminal_output_reconnects: crate::commands::TerminalOutputReconnectClaims,
    #[cfg(windows)]
    pub(crate) terminal_clipboard_focus: crate::osc_clipboard::ClipboardFocus,
    /// Set while an update (ADR-0308) or a WebView recovery restart
    /// (ADR-0336) replaces this GUI: its PTY daemon sessions are left running
    /// for the next GUI to adopt instead of being ended.
    pub pty_daemon_update_handoff: std::sync::atomic::AtomicBool,
    /// Last path-less desktop FileViewer signal, served on Remote heartbeats
    /// without a bridge round trip (ADR-0291). Owns its own mutex and joins no
    /// ordering above: nothing acquires it while holding another AppState lock.
    pub file_viewer_signal: crate::remote_server::FileViewerSignalMirror,
    /// Shared WSL guest probe runs — agent process scans and Codex diagnostics
    /// — with single-flight and per-caller freshness (ADR-0335). Leaf: see the
    /// lock-ordering notes above.
    pub wsl_guest_snapshots: crate::wsl_probe::snapshot::GuestProbeCache,
}

/// Process-global per-terminal write/exec serialization table. See
/// [`AppState::exec_locks`].
pub struct TerminalExecLockEntry {
    pub(crate) generation: u64,
    pub(crate) lock: Arc<tokio::sync::Mutex<()>>,
}

pub type SharedExecLocks = Arc<Mutex<HashMap<String, TerminalExecLockEntry>>>;

type TerminalTeardownJob = Box<dyn FnOnce() + Send + 'static>;

#[derive(Clone)]
pub struct TerminalTeardownDispatcher {
    cleanup_sender: Sender<TerminalTeardownJob>,
    reaper_sender: Sender<TerminalTeardownJob>,
}

impl TerminalTeardownDispatcher {
    fn new() -> Self {
        let (cleanup_sender, cleanup_receiver) = mpsc::channel::<TerminalTeardownJob>();
        let (reaper_sender, reaper_receiver) = mpsc::channel::<TerminalTeardownJob>();
        // Both coordinators exist before AppState is returned. `thread::spawn`
        // aborts construction if the OS cannot create either thread, so no live
        // terminal can claim a fatal request without both consumers.
        thread::spawn(move || {
            while let Ok(job) = cleanup_receiver.recv() {
                run_terminal_teardown_job(job, "terminal fatal cleanup job panicked");
            }
        });
        thread::spawn(move || run_terminal_reaper_dispatcher(reaper_receiver));
        Self {
            cleanup_sender,
            reaper_sender,
        }
    }

    pub(crate) fn dispatch_cleanup(&self, job: TerminalTeardownJob) -> Result<(), String> {
        self.cleanup_sender
            .send(job)
            .map_err(|_| "terminal fatal cleanup worker is unavailable".to_string())
    }

    pub(crate) fn dispatch_reaper(&self, job: TerminalTeardownJob) -> Result<(), String> {
        self.reaper_sender
            .send(job)
            .map_err(|_| "terminal fatal reaper coordinator is unavailable".to_string())
    }
}

fn run_terminal_teardown_job(job: TerminalTeardownJob, panic_message: &'static str) {
    if catch_unwind(AssertUnwindSafe(job)).is_err() {
        tracing::error!(panic_message);
    }
}

fn run_terminal_reaper_dispatcher(receiver: mpsc::Receiver<TerminalTeardownJob>) {
    run_terminal_reaper_dispatcher_with(receiver, try_spawn_terminal_reaper);
}

fn run_terminal_reaper_dispatcher_with(
    receiver: mpsc::Receiver<TerminalTeardownJob>,
    mut spawn: impl FnMut(TerminalTeardownJob) -> Result<(), TerminalTeardownJob>,
) {
    let mut pending = VecDeque::new();
    let mut disconnected = false;
    loop {
        if pending.is_empty() && !disconnected {
            match receiver.recv() {
                Ok(job) => pending.push_back(job),
                Err(_) => disconnected = true,
            }
        } else if !disconnected {
            loop {
                match receiver.try_recv() {
                    Ok(job) => pending.push_back(job),
                    Err(mpsc::TryRecvError::Empty) => break,
                    Err(mpsc::TryRecvError::Disconnected) => {
                        disconnected = true;
                        break;
                    }
                }
            }
        }

        let attempts = pending.len();
        let mut retry_needed = false;
        for _ in 0..attempts {
            let Some(job) = pending.pop_front() else {
                break;
            };
            if let Err(job) = spawn(job) {
                pending.push_back(job);
                retry_needed = true;
            }
        }
        if disconnected && pending.is_empty() {
            return;
        }
        if retry_needed {
            thread::sleep(Duration::from_millis(25));
        }
    }
}

fn try_spawn_terminal_reaper(job: TerminalTeardownJob) -> Result<(), TerminalTeardownJob> {
    let slot = Arc::new(Mutex::new(Some(job)));
    let worker_slot = Arc::clone(&slot);
    match thread::Builder::new()
        .name("terminal-fatal-reaper".into())
        .spawn(move || {
            let job = match worker_slot.lock() {
                Ok(mut slot) => slot.take(),
                Err(poisoned) => poisoned.into_inner().take(),
            };
            if let Some(job) = job {
                run_terminal_teardown_job(job, "terminal fatal reaper job panicked");
            }
        }) {
        Ok(_) => Ok(()),
        Err(error) => {
            tracing::warn!(%error, "failed to spawn terminal fatal reaper; retrying");
            let job = match slot.lock() {
                Ok(mut slot) => slot.take(),
                Err(poisoned) => poisoned.into_inner().take(),
            };
            match job {
                Some(job) => Err(job),
                None => {
                    tracing::error!(
                        "terminal fatal reaper job was unavailable after spawn failure"
                    );
                    Ok(())
                }
            }
        }
    }
}

impl AppState {
    pub fn new() -> Self {
        // One read for every settings-derived initializer below: two reads would
        // re-run validation and could observe different snapshots of the same file.
        let settings = crate::settings::load_settings();
        Self {
            terminals: Arc::new(Mutex::new(HashMap::new())),
            session_processes: crate::process_tree::SessionProcessCache::default(),
            agent_hook_bindings: Mutex::new(crate::commands::HookStateCache::default()),
            activity_reconcile: crate::activity_reconcile::Demand::default(),
            agent_hook_observations: Mutex::new(
                crate::agent_hooks::observations::HookRegistry::default(),
            ),
            agent_hook_inspections: Default::default(),
            agent_mcp_inspections: Default::default(),
            agent_usage: Default::default(),
            sync_groups: Mutex::new(HashMap::new()),
            pending_terminal_groups: Mutex::new(HashMap::new()),
            pty_handles: Mutex::new(HashMap::new()),
            ipc_socket_path: Mutex::new(None),
            output_buffers: Arc::new(Mutex::new(HashMap::new())),
            terminal_protocol_states: SharedTerminalProtocolStates::default(),
            automation_channels: Mutex::new(HashMap::new()),
            automation_server: Default::default(),
            propagated_terminals: Mutex::new(HashMap::new()),
            known_claude_terminals: Arc::new(Mutex::new(HashSet::new())),
            known_codex_terminals: Arc::new(Mutex::new(HashSet::new())),
            known_grok_terminals: Arc::new(Mutex::new(HashSet::new())),
            pty_callback_states: Mutex::new(HashMap::new()),
            last_detected_interactive_app: Arc::new(Mutex::new(HashMap::new())),
            recently_exited_interactive_app: Arc::new(Mutex::new(HashMap::new())),
            notifications: Arc::new(Mutex::new(Vec::new())),
            notification_counter: AtomicU64::new(1),
            remote_access: Mutex::new(crate::remote_server::RemoteAccessRuntimeState::new(
                settings.remote.clone(),
            )),
            remote_control: Mutex::new(crate::remote_server::RemoteControlState::default()),
            cloud_tunnel: Mutex::new(None),
            cloud: Mutex::new(crate::cloud::CloudStatus::default()),
            android_e2e: crate::android_e2e::AndroidE2eState::default(),
            exec_locks: Arc::new(Mutex::new(HashMap::new())),
            terminal_teardown_dispatcher: TerminalTeardownDispatcher::new(),
            settings_update_lock: tokio::sync::Mutex::new(()),
            frontend_health: Arc::new(crate::frontend_health::FrontendHealthState::default()),
            render_incidents: Default::default(),
            usage_probe: Arc::new(crate::usage_probe::UsageProbe::new()),
            grok_usage_probe: Arc::new(crate::grok_usage_probe::GrokUsageProbe::new()),
            sleep_inhibitor: Arc::new(crate::power::SleepInhibitor::new()),
            app_update: Arc::new(crate::app_update::UpdateManager::new(
                crate::app_update::UpdateChannel::from_settings_value(&settings.update.channel),
            )),
            session_checkpoint: crate::session_checkpoint::SessionCheckpointRuntime::default(),
            pty_daemon_adoption_seen: Mutex::new(std::collections::HashSet::new()),
            terminal_output_reconnects: crate::commands::TerminalOutputReconnectClaims::default(),
            #[cfg(windows)]
            terminal_clipboard_focus: crate::osc_clipboard::ClipboardFocus::default(),
            pty_daemon_update_handoff: std::sync::atomic::AtomicBool::new(false),
            file_viewer_signal: crate::remote_server::FileViewerSignalMirror::default(),
            wsl_guest_snapshots: crate::wsl_probe::snapshot::GuestProbeCache::default(),
        }
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

impl AppState {
    /// Terminate every child process this app owns.
    ///
    /// Shutdown is not the only caller: the self-update installer cannot
    /// overwrite the bundled ConPTY runtime while a console host spawned for a
    /// terminal still maps it, so the install path runs the same teardown before
    /// handing over (ADR-0201). Both paths must clean up the same set, so the
    /// procedure has one owner.
    ///
    /// Probe PTYs are intentionally absent from `pty_handles` (ADR-0102), so
    /// they need their own teardown or the `claude` children outlive the app.
    ///
    /// The registry is drained under the lock and terminated after it is
    /// released: `terminate()` blocks for as long as a child takes to die, and
    /// holding the registry for that long would stall every other PTY caller.
    pub fn terminate_child_processes(&self) {
        if let Err(err) = self.usage_probe.shutdown_all() {
            tracing::warn!(error = %err, "usage probe cleanup during app shutdown failed");
        }
        if let Err(err) = self.grok_usage_probe.shutdown_all() {
            tracing::warn!(error = %err, "grok usage probe cleanup during app shutdown failed");
        }
        let handles: Vec<(String, PtyHandle)> = self
            .pty_handles
            .lock_or_recover_for_discard("draining PTY handle registry")
            .drain()
            .collect();
        let hand_off = self.update_handoff_started();
        for (terminal_id, handle) in handles {
            // A daemon session handed to an update keeps running for the next
            // GUI. Dropping its handle would drop the daemon master, which asks
            // the daemon to end the session, so the handle is leaked; the
            // process is about to go away (ADR-0308).
            if hand_off && handle.is_backend_owned() {
                std::mem::forget(handle);
                continue;
            }
            let result = if hand_off {
                handle.terminate()
            } else {
                if let Some(retirement) = self.retire_graceful_close_output(&terminal_id) {
                    retirement.finish();
                }
                handle.terminate_gracefully()
            };
            if let Err(err) = result {
                tracing::warn!(terminal_id, error = %err, "PTY cleanup during app shutdown failed");
            }
        }
    }

    /// From now on this GUI detaches from its PTY daemon sessions instead of
    /// ending them: the installer teardown and the app exit path leave them
    /// running for the updated GUI to adopt (ADR-0308). A restart that
    /// replaces a failed WebView hands them over the same way (ADR-0336).
    pub fn begin_update_handoff(&self) {
        self.pty_daemon_update_handoff
            .store(true, std::sync::atomic::Ordering::Release);
    }

    /// The update did not happen; closing the app ends its work again.
    pub fn cancel_update_handoff(&self) {
        self.pty_daemon_update_handoff
            .store(false, std::sync::atomic::Ordering::Release);
    }

    fn update_handoff_started(&self) -> bool {
        self.pty_daemon_update_handoff
            .load(std::sync::atomic::Ordering::Acquire)
    }

    fn retire_graceful_close_output(
        &self,
        terminal_id: &str,
    ) -> Option<crate::terminal_output::TerminalOutputRetirement> {
        match crate::terminal_output::begin_terminal_output_retirement_for_graceful_close(
            &self.terminal_protocol_states,
            &self.output_buffers,
            terminal_id,
        ) {
            Ok(retirement) => retirement,
            Err(error) => {
                tracing::warn!(terminal_id, %error, "graceful close output retirement failed");
                None
            }
        }
    }

    /// App exit runs no `Drop` for this state. Give every backend the same
    /// cooperative foreground shutdown, then invoke its existing PTY teardown.
    /// An update/recovery handoff bypasses both steps (ADR-0364).
    pub fn terminate_daemon_sessions_on_exit(&self) {
        // Restarting into an update or out of a failed WebView hands the
        // sessions over instead (ADR-0308, ADR-0336).
        if self.update_handoff_started() {
            return;
        }
        let handles: Vec<(String, PtyHandle)> = match self.pty_handles.lock_or_err() {
            Ok(handles) => handles
                .iter()
                .map(|(id, handle)| (id.clone(), handle.clone()))
                .collect(),
            Err(err) => {
                tracing::warn!(error = %err, "PTY registry unavailable at app exit");
                return;
            }
        };
        // Requests go out concurrently under one overall deadline, so an
        // unresponsive daemon delays exit by that bound, not by N requests.
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let pending = handles.len();
        for (terminal_id, handle) in handles {
            let retirement = self.retire_graceful_close_output(&terminal_id);
            let done_tx = done_tx.clone();
            std::thread::spawn(move || {
                if let Some(retirement) = retirement {
                    retirement.finish();
                }
                let _ = done_tx.send((terminal_id, handle.terminate_gracefully()));
            });
        }
        drop(done_tx);
        let deadline = std::time::Instant::now()
            + std::time::Duration::from_millis(
                crate::constants::TERMINAL_CLOSE_APP_EXIT_TIMEOUT_MS,
            );
        for _ in 0..pending {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            match done_rx.recv_timeout(remaining) {
                Ok((_, Ok(()))) => {}
                Ok((terminal_id, Err(err))) => {
                    tracing::warn!(terminal_id, error = %err, "PTY termination failed at exit");
                }
                Err(_) => {
                    tracing::warn!("PTY termination did not finish before exit");
                    break;
                }
            }
        }
    }
}

impl Drop for AppState {
    fn drop(&mut self) {
        self.terminate_child_processes();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_empty_state() {
        let state = AppState::new();
        let terminals = state.terminals.lock().unwrap();
        assert!(terminals.is_empty());
        let groups = state.sync_groups.lock().unwrap();
        assert!(groups.is_empty());
        let ptys = state.pty_handles.lock().unwrap();
        assert!(ptys.is_empty());
    }

    /// The update installer runs this teardown without dropping the state
    /// (ADR-0201), so the registry must be emptied by the call itself and every
    /// child must be gone when it returns — not left for a `Drop` that the
    /// installer path never reaches.
    #[test]
    #[cfg(windows)]
    fn terminating_child_processes_empties_the_registry_without_a_drop() {
        use crate::pty::{spawn_pty, PtyOutputControl};
        use crate::terminal::{TerminalConfig, TerminalSession};

        let state = AppState::new();
        let session = TerminalSession::new(
            "terminate-child-processes".into(),
            TerminalConfig {
                profile: "PowerShell".into(),
                command_line: String::new(),
                startup_command: String::new(),
                starting_directory: String::new(),
                cols: 80,
                rows: 24,
                sync_group: "test-group".into(),
                env: Vec::new(),
                advertise_true_color: true,
            },
        );
        let handle = spawn_pty(&session, |_| PtyOutputControl::Continue).expect("spawn");
        state
            .pty_handles
            .lock()
            .unwrap()
            .insert(session.id.clone(), handle);

        state.terminate_child_processes();

        assert!(state.pty_handles.lock().unwrap().is_empty());
    }

    #[test]
    fn default_matches_new() {
        let state = AppState::default();
        let terminals = state.terminals.lock().unwrap();
        assert!(terminals.is_empty());
    }

    #[test]
    fn terminal_teardown_dispatcher_survives_a_panicking_job() {
        let dispatcher = TerminalTeardownDispatcher::new();
        dispatcher
            .dispatch_cleanup(Box::new(|| panic!("injected teardown panic")))
            .unwrap();
        let (tx, rx) = mpsc::channel();
        dispatcher
            .dispatch_cleanup(Box::new(move || tx.send(()).unwrap()))
            .unwrap();

        rx.recv_timeout(std::time::Duration::from_secs(1)).unwrap();
    }

    #[test]
    fn terminal_reaper_does_not_head_of_line_block_a_second_job() {
        let dispatcher = TerminalTeardownDispatcher::new();
        let (started_tx, started_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        dispatcher
            .dispatch_reaper(Box::new(move || {
                started_tx.send(()).unwrap();
                release_rx.recv().unwrap();
            }))
            .unwrap();
        started_rx.recv_timeout(Duration::from_secs(1)).unwrap();

        let (done_tx, done_rx) = mpsc::channel();
        dispatcher
            .dispatch_reaper(Box::new(move || done_tx.send(()).unwrap()))
            .unwrap();
        done_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        release_tx.send(()).unwrap();
    }

    #[test]
    fn terminal_reaper_retries_a_job_after_spawn_failure() {
        let (sender, receiver) = mpsc::channel();
        let attempts = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let worker_attempts = Arc::clone(&attempts);
        let worker = thread::spawn(move || {
            run_terminal_reaper_dispatcher_with(receiver, move |job| {
                if worker_attempts.fetch_add(1, std::sync::atomic::Ordering::AcqRel) == 0 {
                    return Err(job);
                }
                job();
                Ok(())
            });
        });
        let (done_tx, done_rx) = mpsc::channel();
        sender
            .send(Box::new(move || done_tx.send(()).unwrap()))
            .unwrap();
        drop(sender);

        done_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        worker.join().unwrap();
        assert_eq!(attempts.load(std::sync::atomic::Ordering::Acquire), 2);
    }

    #[test]
    fn propagated_terminals_starts_empty() {
        let state = AppState::new();
        let propagated = state.propagated_terminals.lock().unwrap();
        assert!(propagated.is_empty());
    }

    #[test]
    fn known_claude_terminals_starts_empty() {
        let state = AppState::new();
        let known = state.known_claude_terminals.lock().unwrap();
        assert!(known.is_empty());
    }

    #[test]
    fn known_codex_terminals_starts_empty() {
        let state = AppState::new();
        let known = state.known_codex_terminals.lock().unwrap();
        assert!(known.is_empty());
    }

    #[test]
    fn known_grok_terminals_starts_empty() {
        let state = AppState::new();
        let known = state.known_grok_terminals.lock().unwrap();
        assert!(known.is_empty());
    }

    #[test]
    fn notifications_starts_empty() {
        let state = AppState::new();
        let notifs = state.notifications.lock().unwrap();
        assert!(notifs.is_empty());
    }

    #[test]
    fn remote_control_starts_empty() {
        let state = AppState::new();
        let access = state.remote_access.lock().unwrap();
        assert!(!access.enabled);
        assert!(access.auth_token.is_none());
        drop(access);
        let remote = state.remote_control.lock().unwrap();
        assert!(remote.lease.is_none());
        assert!(remote.reclaim_lockout_until.is_none());
    }

    #[test]
    fn cloud_status_starts_disconnected() {
        let state = AppState::new();
        let cloud = state.cloud.lock().unwrap();
        assert!(!cloud.connected);
        assert!(cloud.instance_id.is_none());
        assert!(cloud.last_error.is_none());
    }

    #[test]
    fn cloud_tunnel_control_starts_empty() {
        let state = AppState::new();
        let tunnel = state.cloud_tunnel.lock().unwrap();
        assert!(tunnel.is_none());
    }
}
