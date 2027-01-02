//! Backend selection for new terminals and the daemon endpoint identity.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::client::MissedOutput;
use super::control::{list_sessions, terminate_by_id, while_refused};
use super::discovery::DaemonRoot;
use super::launcher;
use super::wire::SessionInfo;
use crate::constants::{
    ENV_LAYMUX_PTY_DAEMON, PTY_DAEMON_GENERATION_GC_MIN_AGE_MS, PTY_DAEMON_METADATA_PROFILE,
    PTY_DAEMON_OTHER_GENERATIONS_TTL_MS,
};
use crate::lock_ext::MutexExt;
use crate::pty::PtyBackend;

/// Address and credential of one live daemon instance.
#[derive(Clone)]
pub struct DaemonEndpoint {
    pub(crate) endpoint: String,
    pub(crate) token: String,
}

impl DaemonEndpoint {
    /// The daemon generation, for logs: the directory its socket is in.
    pub(crate) fn generation(&self) -> &str {
        std::path::Path::new(&self.endpoint)
            .parent()
            .and_then(|dir| dir.file_name())
            .and_then(|name| name.to_str())
            .unwrap_or_default()
    }
}

impl std::fmt::Debug for DaemonEndpoint {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DaemonEndpoint")
            .field("endpoint", &self.endpoint)
            .field("token", &"<redacted>")
            .finish()
    }
}

/// Daemon session identity for one terminal generation. Generations restart
/// at 1 in every GUI process, so a random suffix keeps a new GUI's key from
/// colliding with a session an earlier GUI left running, and a restarted
/// terminal from colliding with a predecessor that is still shutting down.
pub fn session_key(terminal_id: &str, terminal_generation: u64) -> String {
    format!(
        "{terminal_id}#{terminal_generation}-{}",
        uuid::Uuid::new_v4().simple()
    )
}

/// On by default (ADR-0301). `LAYMUX_PTY_DAEMON=0` keeps PTYs in the GUI
/// process as a rollback switch.
pub fn is_enabled() -> bool {
    enabled_for(std::env::var(ENV_LAYMUX_PTY_DAEMON).ok().as_deref())
}

fn enabled_for(value: Option<&str>) -> bool {
    value != Some("0")
}

/// A live session of an earlier GUI to take over, and the daemon (of
/// whichever generation) that runs it.
#[derive(Debug, Clone)]
pub struct DaemonAdoption {
    pub endpoint: DaemonEndpoint,
    pub session_id: String,
    /// What of the terminal's first output is the backlog it missed
    /// (ADR-0309).
    pub missed_output: Arc<MissedOutput>,
}

/// Terminals that may have a running session this GUI could not see or take
/// when it created them, and that therefore got a new one (ADR-0418).
static OBSCURED: Mutex<Option<HashSet<String>>> = Mutex::new(None);

/// Keep the periodic cleanup away from whatever this terminal left behind.
pub(crate) fn mark_obscured(terminal_id: &str) {
    match OBSCURED.lock_or_err() {
        Ok(mut obscured) => {
            obscured
                .get_or_insert_with(HashSet::new)
                .insert(terminal_id.to_owned());
        }
        // The cleanup reads the same lock and ends nothing without it.
        Err(error) => tracing::warn!(terminal_id, %error, "cannot protect an unseen session"),
    }
}

/// An error must stop the cleanup: without the set it could end that work.
pub(crate) fn obscured_terminals() -> Result<HashSet<String>, String> {
    Ok(OBSCURED.lock_or_err()?.clone().unwrap_or_default())
}

/// ADR-0409. A WebView hint must never spawn a replacement, retire a different
/// child or pick the newest of conflicting candidates.
fn quick_adoption(
    catalogs: &[&[SessionInfo]],
    terminal_id: &str,
    profile: &str,
) -> Option<(usize, String)> {
    let raw = terminal_id.strip_prefix(crate::constants::QUICK_TERMINAL_ID_PREFIX)?;
    let uuid = uuid::Uuid::parse_str(raw).ok()?;
    if uuid.get_version_num() != 4 || uuid.to_string() != raw {
        return None;
    }
    let mut matching = catalogs.iter().enumerate().flat_map(|(index, sessions)| {
        sessions
            .iter()
            .filter(move |session| session.terminal_id == terminal_id)
            .map(move |session| (index, session))
    });
    let (index, session) = matching.next()?;
    if matching.next().is_some()
        || session.attached
        || session.exited
        || session.terminating
        || session.metadata.get(PTY_DAEMON_METADATA_PROFILE)?.as_str() != profile
    {
        return None;
    }
    Some((index, session.session_id.clone()))
}

/// Find the original shell without starting a daemon or using a cached listing.
/// The daemon atomically checks the live child again when claiming the session.
pub(crate) fn resume_quick_backend(terminal_id: &str, profile: &str) -> Result<PtyBackend, String> {
    if !is_enabled() {
        return Err("Quick terminal handoff requires the PTY daemon".into());
    }
    let root = DaemonRoot::for_current_build()?;
    let Listing {
        catalogs: mut live,
        complete,
    } = list_generations(&root, |_| true)?;
    let listings: Vec<_> = live
        .iter()
        .map(|(_, sessions)| sessions.as_slice())
        .collect();
    let Some((index, session_id)) = quick_adoption(&listings, terminal_id, profile) else {
        if complete {
            return Err("No detached quick terminal matches this handoff".into());
        }
        // No pane or hint leads back to it, so the session list in the
        // settings is where the user finds it.
        mark_obscured(terminal_id);
        return Err("A PTY daemon that may run this quick terminal did not answer".into());
    };
    let endpoint = live.swap_remove(index).0;
    Ok(PtyBackend::Daemon {
        endpoint: endpoint.clone(),
        adopt: Some(DaemonAdoption {
            endpoint,
            session_id,
            missed_output: Arc::default(),
        }),
    })
}

/// The backend a user terminal should use.
///
/// New sessions always go to the current build's daemon generation
/// (ADR-0308). With `allow_adopt` (the first create of this terminal id in
/// this GUI process), a live session an earlier GUI left detached for the
/// same terminal and profile is adopted instead of spawning a new child, from
/// any live generation that speaks this protocol, so a crashed, killed or
/// updated GUI does not start the same work twice. Later creates of the id
/// (restart, profile change, StrictMode remount) always start fresh.
///
/// When the daemon cannot be started or reached, the terminal falls back to
/// an in-process PTY: with the daemon on by default, failing every terminal
/// would be worse than losing crash survival for this one (ADR-0301).
pub fn terminal_backend(terminal_id: &str, profile: &str, allow_adopt: bool) -> PtyBackend {
    if !is_enabled() {
        return PtyBackend::Local;
    }
    let started = DaemonRoot::for_current_build().and_then(|root| {
        let paths = root.current()?;
        let endpoint = launcher::ensure_running(&paths)?;
        Ok((root, paths.generation(), endpoint))
    });
    let (root, current, endpoint) = match started {
        Ok(started) => started,
        Err(error) => {
            tracing::warn!(terminal_id, %error, "PTY daemon unavailable; using an in-process PTY");
            if allow_adopt {
                mark_obscured(terminal_id);
            }
            return PtyBackend::Local;
        }
    };
    // Its sessions must not end while this GUI runs (ADR-0312).
    super::presence::keep(&endpoint);
    collect_unused_generations_once(&root, &current);
    let adopt = if allow_adopt {
        match catalogs(&root, &current, &endpoint) {
            Ok(Listing { catalogs, complete }) => {
                let listings: Vec<&[SessionInfo]> = catalogs
                    .iter()
                    .map(|(_, sessions)| sessions.as_slice())
                    .collect();
                let choice = choose_adoption(&listings, terminal_id, profile);
                if !complete || !choice.kept.is_empty() {
                    mark_obscured(terminal_id);
                }
                if !choice.kept.is_empty() {
                    tracing::warn!(
                        terminal_id,
                        sessions = ?choice.kept,
                        "other PTY daemon generations still run sessions of this terminal; leaving them running"
                    );
                }
                end_stale_sessions(&catalogs, choice.stale);
                choice.adopt.map(|(catalog, session_id)| {
                    super::presence::keep(&catalogs[catalog].0);
                    DaemonAdoption {
                        endpoint: catalogs[catalog].0.clone(),
                        session_id,
                        missed_output: Arc::default(),
                    }
                })
            }
            Err(error) => {
                // Without the catalog the safe choice is a new child:
                // adopting blindly could take over the wrong work.
                tracing::warn!(terminal_id, %error, "PTY daemon catalog unavailable; spawning new session");
                mark_obscured(terminal_id);
                None
            }
        }
    } else {
        None
    };
    PtyBackend::Daemon { endpoint, adopt }
}

/// The current generation's sessions first, then those of every other live
/// generation of this protocol. A current catalog that cannot be read is an
/// error; another generation that cannot be read is skipped and leaves the
/// listing incomplete.
fn catalogs(
    root: &DaemonRoot,
    current: &str,
    endpoint: &DaemonEndpoint,
) -> Result<Listing, String> {
    let mut catalogs = vec![(
        endpoint.clone(),
        while_refused(|| list_sessions(endpoint)).map_err(|error| error.to_string())?,
    )];
    let others = other_generations(root, current)?;
    catalogs.extend(others.catalogs);
    Ok(Listing {
        catalogs,
        complete: others.complete,
    })
}

type Catalog = (DaemonEndpoint, Vec<SessionInfo>);

#[derive(Clone)]
struct Listing {
    catalogs: Vec<Catalog>,
    /// Every live generation of this protocol answered. Otherwise a session
    /// missing here may still be running.
    complete: bool,
}

/// The other live generations' sessions, newest generation first, listed
/// at most once per `PTY_DAEMON_OTHER_GENERATIONS_TTL_MS`. A restored layout
/// creates its panes one after another, and a generation that holds its lock
/// without answering would otherwise cost every pane the handshake timeout.
/// A listing that went stale is safe: adoption is claimed atomically, and a
/// stale session is ended only with the epoch it was listed with.
fn other_generations(root: &DaemonRoot, current: &str) -> Result<Listing, String> {
    static LISTED: Mutex<Option<(Instant, Listing)>> = Mutex::new(None);
    let mut listed = LISTED.lock_or_err()?;
    if let Some((at, listing)) = listed.as_ref() {
        if at.elapsed() < Duration::from_millis(PTY_DAEMON_OTHER_GENERATIONS_TTL_MS) {
            return Ok(listing.clone());
        }
    }
    let listing = list_generations(root, |generation| generation != current)?;
    *listed = Some((Instant::now(), listing.clone()));
    Ok(listing)
}

fn list_generations(root: &DaemonRoot, include: impl Fn(&str) -> bool) -> Result<Listing, String> {
    let mut catalogs = Vec::new();
    let mut complete = true;
    for live in launcher::live_generations(root, include)? {
        let endpoint = match live.state {
            launcher::GenerationState::Ready(endpoint)
            | launcher::GenerationState::Refusing(endpoint) => endpoint,
            launcher::GenerationState::Unreachable => {
                tracing::warn!(generation = %live.generation, "PTY daemon generation does not answer; its sessions cannot be taken over");
                complete = false;
                continue;
            }
            launcher::GenerationState::Incompatible(_) => continue,
        };
        // Taking a refusal for "no sessions" opens new shells next to running
        // work, so a daemon that is full is asked again for a moment.
        let sessions = while_refused(|| list_sessions(&endpoint));
        // Its sessions may wait for a pane this GUI has not mounted yet.
        super::presence::keep(&endpoint);
        match sessions {
            Ok(sessions) => catalogs.push((endpoint, sessions)),
            Err(error) => {
                tracing::warn!(generation = %live.generation, %error, "PTY daemon generation did not list its sessions; they cannot be taken over");
                complete = false;
            }
        }
    }
    Ok(Listing { catalogs, complete })
}

#[cfg(test)]
pub(super) fn listing_is_complete(root: &DaemonRoot) -> bool {
    list_generations(root, |_| true).unwrap().complete
}

/// Collect generations no daemon uses, once per GUI process and off the
/// terminal-creation path.
fn collect_unused_generations_once(root: &DaemonRoot, current: &str) {
    static COLLECTED: AtomicBool = AtomicBool::new(false);
    if COLLECTED.swap(true, Ordering::AcqRel) {
        return;
    }
    let (root, current) = (root.clone(), current.to_owned());
    std::thread::spawn(move || {
        launcher::collect_unused_generations(
            &root,
            &current,
            Duration::from_millis(PTY_DAEMON_GENERATION_GC_MIN_AGE_MS),
        );
    });
}

#[derive(Debug, PartialEq, Eq)]
struct AdoptionChoice {
    /// (catalog index, session id)
    adopt: Option<(usize, String)>,
    /// Other detached sessions of this terminal in the same generation. A
    /// pane shows one session, so these could never be adopted and would only
    /// keep running unseen. (catalog index, session id, attach epoch when
    /// listed)
    stale: Vec<(usize, String, u64)>,
    /// Detached sessions of this terminal in other generations. An earlier GUI
    /// may have opened a new shell only because that daemon turned it away, so
    /// the user never gave this work up (ADR-0418). The session list in the
    /// settings shows them and can end them.
    kept: Vec<String>,
}

/// A session is a candidate when it belongs to this terminal, no GUI holds
/// it, and it is neither exiting nor being terminated. The first candidate
/// wins: catalogs are in preference order (the current generation first),
/// and within one the newest by that daemon's creation order. It is adopted
/// if it was started with the same profile; every other candidate of its
/// generation is stale, and those of other generations are kept.
fn choose_adoption(
    catalogs: &[&[SessionInfo]],
    terminal_id: &str,
    profile: &str,
) -> AdoptionChoice {
    let mut candidates: Vec<(usize, &SessionInfo)> = catalogs
        .iter()
        .enumerate()
        .flat_map(|(catalog, sessions)| sessions.iter().map(move |session| (catalog, session)))
        .filter(|(_, session)| {
            session.terminal_id == terminal_id
                && !session.attached
                && !session.exited
                && !session.terminating
        })
        .collect();
    candidates.sort_by_key(|(catalog, session)| (*catalog, std::cmp::Reverse(session.created_seq)));
    let adopt = candidates
        .first()
        .filter(|(_, first)| {
            first
                .metadata
                .get(PTY_DAEMON_METADATA_PROFILE)
                .is_some_and(|started_with| started_with == profile)
        })
        .map(|(catalog, first)| (*catalog, first.session_id.clone()));
    let preferred = candidates.first().map(|(catalog, _)| *catalog);
    let (same, other): (Vec<_>, Vec<_>) = candidates
        .into_iter()
        .filter(|(catalog, session)| {
            adopt.as_ref() != Some(&(*catalog, session.session_id.clone()))
        })
        .partition(|(catalog, _)| Some(*catalog) == preferred);
    AdoptionChoice {
        adopt,
        stale: same
            .into_iter()
            .map(|(catalog, session)| (catalog, session.session_id.clone(), session.attach_epoch))
            .collect(),
        kept: other
            .into_iter()
            .map(|(_, session)| session.session_id.clone())
            .collect(),
    }
}

/// Each request carries the epoch the session was listed with, so one that
/// was adopted in the meantime is left to its new owner.
fn end_stale_sessions(
    catalogs: &[(DaemonEndpoint, Vec<SessionInfo>)],
    stale: Vec<(usize, String, u64)>,
) {
    if stale.is_empty() {
        return;
    }
    let stale: Vec<_> = stale
        .into_iter()
        .map(|(catalog, session_id, epoch)| (catalogs[catalog].0.clone(), session_id, epoch))
        .collect();
    std::thread::spawn(move || {
        for (endpoint, session_id, attach_epoch) in stale {
            if let Err(error) = terminate_by_id(&endpoint, &session_id, Some(attach_epoch)) {
                tracing::warn!(%session_id, %error, "failed to end a stale PTY daemon session");
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    fn info(session_id: &str, terminal_id: &str, created_seq: u64, profile: &str) -> SessionInfo {
        SessionInfo {
            session_id: session_id.into(),
            terminal_id: terminal_id.into(),
            created_seq,
            attach_epoch: 1,
            metadata: BTreeMap::from([(
                PTY_DAEMON_METADATA_PROFILE.to_owned(),
                profile.to_owned(),
            )]),
            child_pid: Some(1),
            attached: false,
            exited: false,
            terminating: false,
        }
    }

    fn choose(sessions: &[SessionInfo], terminal_id: &str, profile: &str) -> AdoptionChoice {
        choose_adoption(&[sessions], terminal_id, profile)
    }

    #[test]
    fn only_a_detached_live_session_of_the_same_terminal_is_a_candidate() {
        let mut attached = info("a1", "pane-a", 1, "PS");
        attached.attached = true;
        let mut exited = info("a2", "pane-a", 2, "PS");
        exited.exited = true;
        let mut terminating = info("a3", "pane-a", 3, "PS");
        terminating.terminating = true;
        let other = info("b1", "pane-b", 4, "PS");
        assert_eq!(
            choose(
                &[attached, exited, terminating, other.clone()],
                "pane-a",
                "PS"
            ),
            AdoptionChoice {
                adopt: None,
                stale: vec![],
                kept: vec![]
            }
        );
        assert_eq!(
            choose(&[other, info("a4", "pane-a", 5, "PS")], "pane-a", "PS").adopt,
            Some((0, "a4".into()))
        );
    }

    #[test]
    fn the_newest_candidate_wins_by_creation_order_and_the_rest_are_stale() {
        // Keys sort opposite to creation order on purpose.
        let choice = choose(
            &[
                info("z-old", "pane-a", 1, "PS"),
                info("a-new", "pane-a", 9, "PS"),
            ],
            "pane-a",
            "PS",
        );
        assert_eq!(choice.adopt, Some((0, "a-new".into())));
        assert_eq!(choice.stale, vec![(0, "z-old".to_owned(), 1)]);
    }

    #[test]
    fn a_session_started_with_another_profile_is_not_adopted() {
        let choice = choose(&[info("a1", "pane-a", 1, "WSL")], "pane-a", "PS");
        assert_eq!(choice.adopt, None);
        assert_eq!(choice.stale, vec![(0, "a1".to_owned(), 1)]);
    }

    #[test]
    fn a_session_of_an_earlier_generation_is_adopted_from_its_own_daemon() {
        let current = [info("b1", "pane-b", 1, "PS")];
        let earlier = [info("a1", "pane-a", 7, "PS")];
        let choice = choose_adoption(&[&current, &earlier], "pane-a", "PS");
        assert_eq!(choice.adopt, Some((1, "a1".into())));
        assert!(choice.stale.is_empty());
    }

    #[test]
    fn the_current_generation_is_preferred_whatever_the_creation_order() {
        // Creation order is per daemon and says nothing across generations.
        let current = [info("new", "pane-a", 1, "PS")];
        let earlier = [info("old", "pane-a", 50, "PS")];
        let choice = choose_adoption(&[&current, &earlier], "pane-a", "PS");
        assert_eq!(choice.adopt, Some((0, "new".into())));
        // The earlier one may be work the user lost sight of, not a leftover.
        assert!(choice.stale.is_empty());
        assert_eq!(choice.kept, ["old"]);
    }

    #[test]
    fn quick_hint_matches_one_live_detached_child_across_builds() {
        let id = "quick-11111111-2222-4333-8444-555555555555";
        let running = info("original", id, 1, "WSL");
        let unrelated = info("other", "terminal-pane-a", 2, "WSL");
        let catalogs = &[&[unrelated][..], std::slice::from_ref(&running)];
        assert_eq!(
            quick_adoption(catalogs, id, "WSL"),
            Some((1, "original".into()))
        );
        assert_eq!(quick_adoption(catalogs, id, "PowerShell"), None);
        assert_eq!(quick_adoption(catalogs, "terminal-pane-a", "WSL"), None);
        assert_eq!(quick_adoption(&[], id, "WSL"), None);
        let duplicate = info("another", id, 3, "WSL");
        assert_eq!(
            quick_adoption(&[&[duplicate], &[running.clone()]], id, "WSL"),
            None
        );
        for (attached, exited, terminating) in [
            (true, false, false),
            (false, true, false),
            (false, false, true),
        ] {
            let invalid = SessionInfo {
                attached,
                exited,
                terminating,
                ..running.clone()
            };
            assert_eq!(quick_adoption(&[&[invalid]], id, "WSL"), None);
        }
    }

    #[test]
    fn the_daemon_is_on_unless_explicitly_disabled() {
        assert!(enabled_for(None));
        assert!(enabled_for(Some("1")));
        assert!(enabled_for(Some("")));
        assert!(!enabled_for(Some("0")));
    }
}
