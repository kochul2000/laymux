//! Generation-bound WSL liveness, observed only for requested targets (ADR-0362).
//! PTY callbacks read per-target results without crossing the guest boundary.
//! Negatives expire after 8s, positives after 20s; neither is a reason to run
//! periodic whole-app probes. Expiry is Unknown, never proof of Shell.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use crate::lock_ext::MutexExt;
use crate::process_tree::PtyAppLiveness;

#[cfg(windows)]
use crate::state::AppState;

/// Guest-side scan. Only `claude` / `codex` processes are inspected further, so
/// the cost is one `comm` read per process plus a short ancestor walk for the
/// few matches — not an `environ` read for every PID.
///
/// An agent owned by another guest user (`sudo claude`, a `wsl.exe -u root`
/// pane) has an unreadable `environ`, so its own marker cannot be read. The walk
/// therefore continues up the ancestor chain — `sudo claude` still descends from
/// the pane's own shell, whose `environ` the probing user can read — and only
/// gives up when a marker was never found *and* something along the way was
/// unreadable. That case is reported as a `U` row so the pass can refuse
/// authority over the distribution instead of certifying the agent absent. A
/// fully readable chain with no marker is a guest agent that laymux did not
/// start, and is skipped without poisoning anything. See ADR-0134.
///
/// The script receives no interpolated values; the distribution is a `wsl.exe`
/// argv and every other value comes from the guest's own `/proc`.
#[cfg(windows)]
const WSL_LIVENESS_PROBE: &str = r#"
printf 'LAYMUX_WSL_LIVENESS_PROBE_V2\n'
for proc in /proc/[0-9]*; do
  IFS= read -r name < "$proc/comm" 2>/dev/null || continue
  case "$name" in
    claude|codex|grok) ;;
    *) continue ;;
  esac
  if laymux_is_terminated_process "$proc"; then continue; fi
  if laymux_is_agent_helper "$proc" "$name"; then continue; fi
  pid=${proc##*/}
  terminal_id=
  unreadable=0
  depth=0
  current=$pid
  while [ "$depth" -lt 64 ]; do
    if [ -z "$terminal_id" ]; then
      if [ ! -r "/proc/$current/environ" ] || ! laymux_read_environment "/proc/$current"; then
        unreadable=1
      fi
    fi
    parent=
    if [ -r "/proc/$current/status" ]; then
      while read -r key value; do
        if [ "$key" = 'PPid:' ]; then parent=$value; break; fi
      done < "/proc/$current/status" 2>/dev/null
    fi
    [ -n "$parent" ] || break
    [ "$parent" = "0" ] && break
    current=$parent
    depth=$((depth + 1))
  done
  if [ -n "$terminal_id" ]; then
    laymux_owner_digest
    printf 'A\t%s\t%s\t%s\t%s\t%s\n' "$terminal_id" "$pid" "$name" "$depth" "$owner"
  elif [ "$unreadable" = "1" ]; then
    printf 'U\t%s\t%s\n' "$pid" "$name"
  fi
done
printf 'LAYMUX_WSL_LIVENESS_PROBE_END\n'
"#;

const PROBE_HEADER: &str = "LAYMUX_WSL_LIVENESS_PROBE_V2";
const PROBE_END: &str = "LAYMUX_WSL_LIVENESS_PROBE_END";

/// One `claude` / `codex` process seen in a guest, attributed to the pane whose
/// `LX_TERMINAL_ID` it (or its nearest readable ancestor) carries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WslAgentRow {
    pub terminal_id: String,
    pub pid: u32,
    pub app: &'static str,
    /// Ancestor count up to the guest's init. Used only to rank processes
    /// within one pane, so absolute values do not need to match the host.
    pub depth: u32,
}

/// One probe pass's output for a distribution: attributable agents plus whether
/// an agent existed that could not be attributed at all.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WslProbeReading {
    pub rows: Vec<WslAgentRow>,
    /// An agent process existed whose owning pane could not be determined
    /// because part of its ancestor chain was unreadable. The pass must not
    /// claim authority over this distribution's panes.
    pub unattributable_agent: bool,
}

/// What the last probe pass learned, per pane it could speak for.
///
/// The verdict is keyed by PTY generation as well as terminal id: a pane can be
/// torn down and respawned under the same id (Restart View, profile change), and
/// a verdict about the previous PTY says nothing about the new one.
/// `Some(app)` is "this app is running", `None` is "nothing is running here".
/// A pane absent from the map has no verdict at all — never "empty".
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WslLivenessSnapshot {
    pub verdicts: HashMap<String, (u64, Option<&'static str>)>,
}

struct CacheEntry {
    taken_at: Instant,
    generation: u64,
    app: Option<&'static str>,
}

static CACHE: std::sync::LazyLock<std::sync::Mutex<HashMap<String, CacheEntry>>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(HashMap::new()));

/// Per-pane timestamps: observing B cannot renew an old negative about A.
pub fn liveness(terminal_id: &str, generation: u64) -> PtyAppLiveness {
    let Ok(guard) = CACHE.lock_or_err() else {
        return PtyAppLiveness::Unknown;
    };
    let Some(entry) = guard.get(terminal_id) else {
        return PtyAppLiveness::Unknown;
    };
    decide_entry(
        entry.generation,
        entry.app,
        entry.taken_at.elapsed(),
        generation,
    )
}

pub(crate) fn for_observation(
    id: &str,
    generation: u64,
    observation: Option<(&WslLivenessSnapshot, Duration)>,
) -> PtyAppLiveness {
    match observation {
        Some((snapshot, age)) => decide(snapshot, age, id, generation),
        None => liveness(id, generation),
    }
}

/// Freshness policy, split out so the asymmetry is testable without a clock.
pub fn decide(
    snapshot: &WslLivenessSnapshot,
    age: Duration,
    terminal_id: &str,
    generation: u64,
) -> PtyAppLiveness {
    let Some((verdict_generation, app)) = snapshot.verdicts.get(terminal_id) else {
        return PtyAppLiveness::Unknown;
    };
    decide_entry(*verdict_generation, *app, age, generation)
}

fn decide_entry(
    verdict_generation: u64,
    app: Option<&'static str>,
    age: Duration,
    generation: u64,
) -> PtyAppLiveness {
    if verdict_generation != generation {
        return PtyAppLiveness::Unknown;
    }
    match app {
        Some(app) if age <= crate::constants::WSL_LIVENESS_POSITIVE_MAX_AGE => {
            PtyAppLiveness::Running(app)
        }
        None if age <= crate::constants::WSL_LIVENESS_AUTHORITATIVE_MAX_AGE => {
            PtyAppLiveness::NoneAlive
        }
        _ => PtyAppLiveness::Unknown,
    }
}

pub fn forget(terminal_id: &str) {
    if let Ok(mut guard) = CACHE.lock_or_err() {
        guard.remove(terminal_id);
    }
}

fn publish_selected(snapshot: &WslLivenessSnapshot, selected: &HashSet<String>) {
    if let Ok(mut guard) = CACHE.lock_or_err() {
        let now = Instant::now();
        for id in selected {
            guard.remove(id);
        }
        for (id, &(generation, app)) in &snapshot.verdicts {
            if selected.contains(id) {
                guard.insert(
                    id.clone(),
                    CacheEntry {
                        taken_at: now,
                        generation,
                        app,
                    },
                );
            }
        }
    }
}

/// The timeout to give the next probe, or `None` when the pass is out of
/// budget and the remaining distributions must be skipped.
///
/// A probe never gets more than its own timeout, and never more than what is
/// left of the pass. A sliver too short to complete a `wsl.exe` round trip is
/// not worth the spawn, so the tail of the budget skips instead.
#[cfg_attr(not(windows), allow(dead_code))]
fn probe_timeout(remaining: Duration) -> Option<Duration> {
    /// Shorter than this and the probe would be killed before the guest shell
    /// even started, so it can only burn spawn cost.
    const MIN_PROBE_SLICE: Duration = Duration::from_millis(500);

    if remaining < MIN_PROBE_SLICE {
        return None;
    }
    Some(remaining.min(crate::constants::WSL_LIVENESS_PROBE_TIMEOUT))
}

/// Probe every distribution that hosts a WSL pane and publish one snapshot.
///
/// Called once per activity reconcile pass, never from the PTY callback thread.
///
/// The whole pass shares `WSL_LIVENESS_PASS_BUDGET`, because the pass — not the
/// individual probe — is what separates two published snapshots, and a verdict
/// older than `WSL_LIVENESS_AUTHORITATIVE_MAX_AGE` stops being authoritative.
/// Each probe still gets its own timeout within that budget, so one hanging
/// distribution cannot eat the whole pass, and the starting index rotates per
/// pass so the distributions dropped when the budget runs out are not the same
/// ones every time.
#[cfg(windows)]
pub fn refresh(state: &AppState) {
    let ids = pty_generations(state)
        .unwrap_or_default()
        .into_keys()
        .collect();
    refresh_selected(state, &ids);
}

#[cfg(windows)]
pub(crate) fn refresh_selected(state: &AppState, selected: &HashSet<String>) {
    observe_selected(state, selected);
}

/// Keep a checkpoint's own result even if a concurrent display refresh
/// replaces the shared cache before provider I/O completes.
#[cfg(windows)]
pub(crate) fn observe_selected(
    state: &AppState,
    selected: &HashSet<String>,
) -> WslLivenessSnapshot {
    let snapshot = scan_selected(state, selected);
    publish_selected(&snapshot, selected);
    snapshot
}

#[cfg(windows)]
fn scan_selected(state: &AppState, selected: &HashSet<String>) -> WslLivenessSnapshot {
    if selected.is_empty() {
        return WslLivenessSnapshot::default();
    }
    use std::sync::atomic::{AtomicUsize, Ordering};
    static PASS: AtomicUsize = AtomicUsize::new(0);

    let pass_deadline = Instant::now() + crate::constants::WSL_LIVENESS_PASS_BUDGET;
    // Resolution is a `wsl.exe` spawn of its own and is charged to the same
    // budget: on a cache miss it would otherwise add a full probe timeout on
    // top of every probe below.
    let target_deadline =
        pass_deadline.min(Instant::now() + crate::constants::WSL_LIVENESS_PROBE_TIMEOUT);
    let targets =
        match crate::wsl_probe::wsl_terminal_targets_scoped(state, target_deadline, Some(selected))
        {
            Ok(targets) => targets,
            Err(error) => {
                tracing::warn!(%error, "WSL liveness target resolution failed");
                return WslLivenessSnapshot::default();
            }
        };
    if targets.targets.is_empty() {
        return WslLivenessSnapshot::default();
    }
    if targets.lookup_failed {
        tracing::warn!("one or more WSL liveness targets could not resolve a distribution");
    }

    let generations = targets.generations;
    let mut by_distro: HashMap<String, Vec<String>> = HashMap::new();
    for (terminal_id, distro) in targets.targets {
        // A pane whose distribution cannot be resolved gets no verdict; the
        // title/buffer heuristics keep owning it.
        let Some(distro) = distro else { continue };
        if !generations.contains_key(&terminal_id) {
            continue;
        }
        by_distro.entry(distro).or_default().push(terminal_id);
    }

    let mut distros: Vec<_> = by_distro.into_iter().collect();
    distros.sort_by(|left, right| left.0.cmp(&right.0));
    if !distros.is_empty() {
        let offset = PASS.fetch_add(1, Ordering::Relaxed) % distros.len();
        distros.rotate_left(offset);
    }

    let mut snapshot = WslLivenessSnapshot::default();
    let mut out_of_budget = 0usize;
    for (distro, terminal_ids) in distros {
        let Some(timeout) = probe_timeout(pass_deadline.saturating_duration_since(Instant::now()))
        else {
            // Leaving these panes without a verdict is the safe half: the
            // heuristics keep owning them for a pass. Publishing late would
            // instead age the whole snapshot out of its authoritative window.
            out_of_budget += 1;
            continue;
        };
        let mut unverified = HashSet::new();
        let reading = match crate::wsl_probe::run_probe_script(
            &distro,
            &crate::wsl_probe::with_agent_role_probe(WSL_LIVENESS_PROBE),
            "laymux-wsl-liveness-probe",
            timeout,
        )
        .and_then(|stdout| parse_owned_probe(&stdout, &targets.owners, &mut unverified))
        {
            Ok(reading) => reading,
            Err(error) => {
                // No verdict for this distribution's panes this pass.
                tracing::debug!(%distro, %error, "WSL liveness probe failed");
                continue;
            }
        };
        if reading.unattributable_agent {
            // An agent is running that this probe could not pin to a pane, so
            // "no agent here" cannot be asserted for any pane in this
            // distribution. Leave them all without a verdict.
            tracing::debug!(
                %distro,
                "WSL liveness saw an unattributable agent; skipping this distribution"
            );
            continue;
        }
        let (apps, ambiguous) = resolve_rows(reading.rows);
        for terminal_id in terminal_ids {
            if unverified.contains(&terminal_id) || ambiguous.contains(&terminal_id) {
                continue;
            }
            let Some(generation) = generations.get(&terminal_id).copied() else {
                continue;
            };
            let app = apps.get(&terminal_id).copied();
            snapshot.verdicts.insert(terminal_id, (generation, app));
        }
    }
    if out_of_budget > 0 {
        tracing::warn!(
            out_of_budget,
            "WSL liveness pass ran out of budget; distributions left without a verdict"
        );
    }
    snapshot
}

/// Current PTY generation per terminal. Taken after `terminals` is released so
/// the AppState lock order (`terminals` before `pty_handles`) is preserved.
#[cfg(windows)]
fn pty_generations(state: &AppState) -> Result<HashMap<String, u64>, crate::error::AppError> {
    let handles = state.pty_handles.lock_or_err()?;
    Ok(handles
        .iter()
        .map(|(terminal_id, handle)| (terminal_id.clone(), handle.terminal_generation()))
        .collect())
}

fn app_from_comm(name: &str) -> Option<&'static str> {
    match name.trim() {
        "claude" => Some("Claude"),
        "codex" => Some("Codex"),
        "grok" => Some("Grok"),
        _ => None,
    }
}

/// Parse the probe's stdout. Sentinels bound the payload so a truncated run
/// (timeout kill, distribution shutting down) fails instead of publishing a
/// partial guest view as an authoritative negative.
pub fn parse_probe_output(output: &[u8]) -> Result<WslProbeReading, String> {
    parse_rows(output, |_, _| true)
}

#[cfg(any(windows, test))]
fn parse_owned_probe(
    output: &[u8],
    owners: &crate::wsl_probe::owner::Owners,
    unverified: &mut HashSet<String>,
) -> Result<WslProbeReading, String> {
    parse_rows(output, |id, digest| match owners.owns(id, digest) {
        Ok(owned) => owned,
        Err(_) => {
            unverified.insert(id.to_owned());
            false
        }
    })
}

fn parse_rows(
    output: &[u8],
    mut include: impl FnMut(&str, &str) -> bool,
) -> Result<WslProbeReading, String> {
    let text = std::str::from_utf8(output).map_err(|_| "WSL liveness output was not UTF-8")?;
    let lines: Vec<&str> = text.lines().collect();
    if lines.first().copied() != Some(PROBE_HEADER) || lines.last().copied() != Some(PROBE_END) {
        return Err("WSL liveness output was incomplete".into());
    }
    let mut reading = WslProbeReading::default();
    for line in lines[1..lines.len() - 1]
        .iter()
        .filter(|line| !line.is_empty())
    {
        let fields: Vec<&str> = line.split('\t').collect();
        match fields.as_slice() {
            ["A", terminal_id, pid, name, depth, owner] => {
                let Some(app) = app_from_comm(name) else {
                    return Err("WSL liveness row named an unexpected process".into());
                };
                if terminal_id.is_empty() {
                    return Err("WSL liveness row had no terminal marker".into());
                }
                let row = WslAgentRow {
                    terminal_id: (*terminal_id).to_string(),
                    pid: pid
                        .parse::<u32>()
                        .ok()
                        .filter(|pid| *pid > 0)
                        .ok_or_else(|| "WSL liveness row had an invalid PID".to_string())?,
                    app,
                    depth: depth
                        .parse::<u32>()
                        .map_err(|_| "WSL liveness row had an invalid depth".to_string())?,
                };
                if include(terminal_id, owner) {
                    reading.rows.push(row);
                }
            }
            ["U", pid, name] => {
                if app_from_comm(name).is_none() {
                    return Err("WSL liveness row named an unexpected process".into());
                }
                pid.parse::<u32>()
                    .ok()
                    .filter(|pid| *pid > 0)
                    .ok_or_else(|| "WSL liveness row had an invalid PID".to_string())?;
                reading.unattributable_agent = true;
            }
            _ => return Err("WSL liveness row had an invalid shape".into()),
        }
    }
    Ok(reading)
}

/// A read-only diagnostic has no daemon metadata. Seed its synthetic PTYs
/// from a separate observation, refusing to guess between distinct owners.
#[cfg(all(windows, test))]
pub(crate) fn diagnostic_owners(distro: &str) -> HashMap<String, String> {
    let bytes = crate::wsl_probe::run_probe_script(
        distro,
        &crate::wsl_probe::with_agent_role_probe(WSL_LIVENESS_PROBE),
        "laymux-wsl-liveness-probe",
        crate::constants::WSL_LIVENESS_PROBE_TIMEOUT,
    )
    .unwrap();
    let mut owners = HashMap::<String, String>::new();
    parse_rows(&bytes, |id, digest| {
        let seen = owners
            .entry(id.to_string())
            .or_insert_with(|| digest.to_string());
        if seen != digest {
            seen.clear();
        }
        false
    })
    .unwrap();
    owners
}

/// Reduce rows to one app per pane: the shallowest process wins, so a Claude
/// pane that shells out to Codex still reports Claude.
///
/// Returns the resolved apps and the panes that must get **no** verdict — two
/// different agents tied at the same depth cannot be ranked, and guessing there
/// would be worse than letting the title heuristics decide.
pub fn resolve_rows(rows: Vec<WslAgentRow>) -> (HashMap<String, &'static str>, HashSet<String>) {
    let mut best: HashMap<String, (u32, &'static str)> = HashMap::new();
    let mut ambiguous: HashSet<String> = HashSet::new();
    for row in rows {
        match best.get(&row.terminal_id) {
            Some(&(depth, _)) if depth < row.depth => {}
            Some(&(depth, app)) if depth == row.depth => {
                if app != row.app {
                    ambiguous.insert(row.terminal_id);
                }
            }
            _ => {
                ambiguous.remove(&row.terminal_id);
                best.insert(row.terminal_id, (row.depth, row.app));
            }
        }
    }
    let apps = best
        .into_iter()
        .filter(|(terminal_id, _)| !ambiguous.contains(terminal_id))
        .map(|(terminal_id, (_, app))| (terminal_id, app))
        .collect();
    (apps, ambiguous)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::constants::{
        ACTIVITY_FALLBACK_INTERVAL, WSL_LIVENESS_AUTHORITATIVE_MAX_AGE, WSL_LIVENESS_PASS_BUDGET,
        WSL_LIVENESS_POSITIVE_MAX_AGE, WSL_LIVENESS_PROBE_TIMEOUT,
    };

    const GEN: u64 = 7;

    fn snapshot(verdicts: &[(&str, u64, Option<&'static str>)]) -> WslLivenessSnapshot {
        WslLivenessSnapshot {
            verdicts: verdicts
                .iter()
                .map(|(id, generation, app)| ((*id).to_string(), (*generation, *app)))
                .collect(),
        }
    }

    fn fresh() -> WslLivenessSnapshot {
        snapshot(&[("t-claude", GEN, Some("Claude")), ("t-empty", GEN, None)])
    }

    #[test]
    fn display_fallback_does_not_extend_control_liveness() {
        assert!(ACTIVITY_FALLBACK_INTERVAL > WSL_LIVENESS_POSITIVE_MAX_AGE);
        assert!(WSL_LIVENESS_AUTHORITATIVE_MAX_AGE <= WSL_LIVENESS_POSITIVE_MAX_AGE);
        assert_eq!(
            decide(
                &fresh(),
                WSL_LIVENESS_AUTHORITATIVE_MAX_AGE + Duration::from_millis(1),
                "t-empty",
                GEN
            ),
            PtyAppLiveness::Unknown
        );
    }

    /// The budget has to cover more than one probe: resolution spends from it
    /// first, and every distribution spends from what is left.
    #[test]
    fn the_pass_budget_leaves_room_for_more_than_one_probe() {
        assert!(WSL_LIVENESS_PASS_BUDGET > WSL_LIVENESS_PROBE_TIMEOUT);
    }

    #[test]
    fn a_probe_never_outlives_its_own_timeout_or_the_pass() {
        assert_eq!(
            probe_timeout(WSL_LIVENESS_PASS_BUDGET),
            Some(WSL_LIVENESS_PROBE_TIMEOUT)
        );
        assert_eq!(
            probe_timeout(Duration::from_secs(1)),
            Some(Duration::from_secs(1))
        );
    }

    /// Once the budget is gone the remaining distributions are skipped: a probe
    /// that cannot finish would only delay the publish and age every other
    /// pane's verdict out of its window.
    #[test]
    fn an_exhausted_budget_skips_the_probe_instead_of_shortening_it() {
        assert_eq!(probe_timeout(Duration::ZERO), None);
        assert_eq!(probe_timeout(Duration::from_millis(100)), None);
    }

    #[test]
    fn fresh_snapshot_answers_both_ways() {
        let snap = fresh();
        assert_eq!(
            decide(&snap, Duration::from_millis(10), "t-claude", GEN),
            PtyAppLiveness::Running("Claude")
        );
        assert_eq!(
            decide(&snap, Duration::from_millis(10), "t-empty", GEN),
            PtyAppLiveness::NoneAlive
        );
    }

    #[test]
    fn pane_without_a_verdict_never_gets_one() {
        let snap = fresh();
        assert_eq!(
            decide(&snap, Duration::from_millis(10), "t-other", GEN),
            PtyAppLiveness::Unknown
        );
        assert_eq!(
            decide(
                &WslLivenessSnapshot::default(),
                Duration::ZERO,
                "t-claude",
                GEN
            ),
            PtyAppLiveness::Unknown
        );
    }

    /// A pane can be torn down and respawned under the same id (Restart View,
    /// profile change). A verdict about the previous PTY must not describe the
    /// replacement — otherwise the new shell inherits the old app state, and the
    /// CWD-propagation gate reads it too.
    #[test]
    fn verdict_from_a_previous_pty_generation_is_ignored() {
        let snap = fresh();
        assert_eq!(
            decide(&snap, Duration::from_millis(10), "t-claude", GEN + 1),
            PtyAppLiveness::Unknown
        );
        assert_eq!(
            decide(&snap, Duration::from_millis(10), "t-empty", GEN + 1),
            PtyAppLiveness::Unknown
        );
    }

    #[test]
    fn stale_negative_degrades_but_stale_positive_survives() {
        // A stale negative must not keep blocking the title/buffer heuristics:
        // that is exactly the failure this module exists to remove.
        let snap = fresh();
        let stale = WSL_LIVENESS_AUTHORITATIVE_MAX_AGE + Duration::from_secs(1);
        assert_eq!(
            decide(&snap, stale, "t-empty", GEN),
            PtyAppLiveness::Unknown
        );
        assert_eq!(
            decide(&snap, stale, "t-claude", GEN),
            PtyAppLiveness::Running("Claude")
        );
    }

    #[test]
    fn positive_expires_once_it_outlives_its_own_window() {
        let snap = fresh();
        assert_eq!(
            decide(
                &snap,
                WSL_LIVENESS_POSITIVE_MAX_AGE + Duration::from_secs(1),
                "t-claude",
                GEN
            ),
            PtyAppLiveness::Unknown
        );
    }

    #[test]
    fn parses_bounded_probe_rows() {
        let output = concat!(
            "LAYMUX_WSL_LIVENESS_PROBE_V2\n",
            "A\tterminal-pane-a\t20\tclaude\t3\t\n",
            "A\tterminal-pane-b\t40\tcodex\t3\t\n",
            "LAYMUX_WSL_LIVENESS_PROBE_END\n",
        );
        let reading = parse_probe_output(output.as_bytes()).unwrap();
        assert_eq!(reading.rows.len(), 2);
        assert_eq!(reading.rows[0].app, "Claude");
        assert_eq!(reading.rows[1].pid, 40);
        assert!(!reading.unattributable_agent);
    }

    /// An agent the probe could not pin to a pane (`sudo claude` whose whole
    /// chain is another user's) must stop the pass from certifying any pane in
    /// that distribution as empty.
    #[test]
    fn an_unattributable_agent_is_reported_so_coverage_can_be_refused() {
        let output = concat!(
            "LAYMUX_WSL_LIVENESS_PROBE_V2\n",
            "A\tterminal-pane-a\t20\tclaude\t3\t\n",
            "U\t99\tcodex\n",
            "LAYMUX_WSL_LIVENESS_PROBE_END\n",
        );
        let reading = parse_probe_output(output.as_bytes()).unwrap();
        assert_eq!(reading.rows.len(), 1);
        assert!(reading.unattributable_agent);
    }

    #[test]
    fn truncated_or_malformed_output_fails_closed() {
        assert!(parse_probe_output(b"A\tterminal-pane-a\t20\tclaude\t3\t\n").is_err());
        assert!(parse_probe_output(
            b"LAYMUX_WSL_LIVENESS_PROBE_V2\nA\tterminal-pane-a\t20\tclaude\t3\t\n"
        )
        .is_err());
        assert!(parse_probe_output(
            b"LAYMUX_WSL_LIVENESS_PROBE_V2\nA\tterminal-pane-a\t0\tclaude\t3\t\nLAYMUX_WSL_LIVENESS_PROBE_END\n"
        )
        .is_err());
        assert!(parse_probe_output(
            b"LAYMUX_WSL_LIVENESS_PROBE_V2\nA\tterminal-pane-a\t20\tbash\t3\t\nLAYMUX_WSL_LIVENESS_PROBE_END\n"
        )
        .is_err());
        assert!(parse_probe_output(
            b"LAYMUX_WSL_LIVENESS_PROBE_V2\nU\t20\tbash\nLAYMUX_WSL_LIVENESS_PROBE_END\n"
        )
        .is_err());
        assert!(parse_probe_output(
            b"LAYMUX_WSL_LIVENESS_PROBE_V2\nU\t0\tclaude\nLAYMUX_WSL_LIVENESS_PROBE_END\n"
        )
        .is_err());
    }

    #[test]
    fn shallowest_process_wins_within_one_pane() {
        let rows = vec![
            WslAgentRow {
                terminal_id: "t".into(),
                pid: 30,
                app: "Codex",
                depth: 5,
            },
            WslAgentRow {
                terminal_id: "t".into(),
                pid: 20,
                app: "Claude",
                depth: 3,
            },
        ];
        let (apps, ambiguous) = resolve_rows(rows);
        assert_eq!(apps.get("t"), Some(&"Claude"));
        assert!(ambiguous.is_empty());
    }

    #[test]
    fn equal_depth_rivals_leave_the_pane_without_a_verdict() {
        let rows = vec![
            WslAgentRow {
                terminal_id: "t".into(),
                pid: 20,
                app: "Claude",
                depth: 3,
            },
            WslAgentRow {
                terminal_id: "t".into(),
                pid: 21,
                app: "Codex",
                depth: 3,
            },
        ];
        let (apps, ambiguous) = resolve_rows(rows);
        assert!(apps.is_empty());
        assert!(ambiguous.contains("t"));
    }

    #[test]
    fn a_shallower_row_clears_an_earlier_tie() {
        let rows = vec![
            WslAgentRow {
                terminal_id: "t".into(),
                pid: 20,
                app: "Claude",
                depth: 3,
            },
            WslAgentRow {
                terminal_id: "t".into(),
                pid: 21,
                app: "Codex",
                depth: 3,
            },
            WslAgentRow {
                terminal_id: "t".into(),
                pid: 10,
                app: "Claude",
                depth: 1,
            },
        ];
        let (apps, ambiguous) = resolve_rows(rows);
        assert_eq!(apps.get("t"), Some(&"Claude"));
        assert!(ambiguous.is_empty());
    }

    #[test]
    fn checkpoint_retains_its_own_guest_observation_during_a_display_refresh() {
        let id = "wsl-test-concurrent-checkpoint";
        let selected = HashSet::from([id.to_owned()]);
        let empty = snapshot(&[(id, GEN, None)]);
        let failed = WslLivenessSnapshot::default();
        publish_selected(&empty, &selected);
        publish_selected(&failed, &selected);
        assert_eq!(liveness(id, GEN), PtyAppLiveness::Unknown);
        assert_eq!(
            for_observation(id, GEN, Some((&empty, Duration::ZERO))),
            PtyAppLiveness::NoneAlive
        );
        assert_eq!(
            for_observation(id, GEN + 1, Some((&empty, Duration::ZERO))),
            PtyAppLiveness::Unknown
        );
        publish_selected(&empty, &selected);
        assert_eq!(
            for_observation(id, GEN, Some((&failed, Duration::ZERO))),
            PtyAppLiveness::Unknown
        );
        forget(id);
    }

    #[test]
    fn only_verified_owners_can_change_a_pane_liveness_verdict() {
        use sha2::{Digest, Sha256};
        let token = uuid::Uuid::new_v4().to_string();
        let mut owners = crate::wsl_probe::owner::Owners::default();
        for id in ["active", "empty", "missing", "invalid"] {
            owners.register(id, &token);
        }
        let old = format!("{:x}", Sha256::digest("old"));
        let current = format!("{:x}", Sha256::digest(&token));
        let rows = format!(
            "{PROBE_HEADER}\nA\tactive\t11\tclaude\t2\t{old}\nA\tactive\t13\tcodex\t4\t{current}\nA\tempty\t14\tgrok\t3\t{old}\nA\tmissing\t44\tcodex\t2\t\nA\tinvalid\t99\tclaude\t1\tbad\n{PROBE_END}\n"
        );
        let mut missing = HashSet::new();
        let reading = parse_owned_probe(rows.as_bytes(), &owners, &mut missing).unwrap();
        assert_eq!(
            missing,
            HashSet::from(["missing".to_owned(), "invalid".to_owned()])
        );
        assert_eq!(reading.rows.len(), 1);
        assert_eq!(reading.rows[0].pid, 13);
        assert!(!reading.unattributable_agent);
    }
    #[cfg(windows)]
    #[test]
    fn owner_and_generation_cannot_come_from_different_ptys() {
        use crate::terminal::{InitialExecutionHost, TerminalSession};
        let state = AppState::new();
        let id = "wsl-replaced";
        let replace = |generation| {
            let mut session = TerminalSession::new(id.into(), Default::default());
            session.initial_execution_host = InitialExecutionHost::Wsl;
            session.wsl_distro = Some("Ubuntu".into());
            state.terminals.lock().unwrap().insert(id.into(), session);
            state.pty_handles.lock().unwrap().insert(
                id.into(),
                crate::pty::PtyHandle::from_test_writer_for_generation(
                    Box::new(std::io::sink()),
                    generation,
                )
                .with_wsl_backed(true),
            );
        };
        replace(GEN);
        let targets =
            crate::wsl_probe::wsl_terminal_targets(&state, Instant::now() + Duration::from_secs(1))
                .unwrap();
        replace(GEN + 1);
        let captured = targets.generations[id];
        assert_eq!(captured, GEN);
        let observed = snapshot(&[(id, captured, None)]);
        assert_eq!(
            decide(&observed, Duration::ZERO, id, GEN + 1),
            PtyAppLiveness::Unknown
        );
    }
}
