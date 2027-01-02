use super::{models::AttributionCoverage, LocalSessionSnapshot};
use crate::error::AppError;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

const SESSION_FIELDS: [(&str, &str); 3] = [
    ("codex", "lastCodexSession"),
    ("claude", "lastClaudeSession"),
    ("grok", "lastGrokSession"),
];
const FRESH: &str = "lastAgentFresh";

fn for_each_view(
    value: &mut Value,
    mut visit: impl FnMut(&str, &mut Value) -> Result<(), AppError>,
) -> Result<(), AppError> {
    for kind in ["workspaces", "docks"] {
        for group in value[kind].as_array_mut().into_iter().flatten() {
            for pane in group["panes"].as_array_mut().into_iter().flatten() {
                if pane["layers"]
                    .as_array()
                    .is_some_and(|layers| !layers.is_empty())
                {
                    for layer in pane["layers"].as_array_mut().into_iter().flatten() {
                        let id = layer["id"].as_str().unwrap_or_default().to_owned();
                        visit(&id, &mut layer["view"])?;
                    }
                } else {
                    let id = pane["id"].as_str().unwrap_or_default().to_owned();
                    visit(&id, &mut pane["view"])?;
                }
            }
        }
    }
    Ok(())
}

pub(super) fn content_views(
    snapshot: &LocalSessionSnapshot,
) -> Result<Vec<(String, Value)>, AppError> {
    let mut value = serde_json::to_value(snapshot)?;
    let mut views = Vec::new();
    for_each_view(&mut value, |id, view| {
        views.push((id.to_owned(), view.clone()));
        Ok(())
    })?;
    Ok(views)
}

// 이번에 확인된 대화와 관측 대상 밖의 보존된 뷰를 먼저 모은다.
// 직접 증명된 공유 대화(ADR-0383)는 건드리지 않고 과거 값의 복제만 막는다.
fn reserved_sessions(
    snapshot: &LocalSessionSnapshot,
    value: &mut Value,
    unresolved: &HashMap<&str, &AttributionCoverage>,
) -> Result<HashSet<(String, String)>, AppError> {
    let mut reserved = HashSet::new();
    if unresolved.is_empty() || snapshot.attribution_lookup_failed {
        return Ok(reserved);
    }
    for entry in &snapshot.coverage {
        if matches!(
            entry.state.as_str(),
            "identified" | "restorePending" | "fresh"
        ) {
            if let (Some(provider), Some(id)) = (&entry.provider, &entry.session_id) {
                reserved.insert((provider.clone(), id.clone()));
            }
        }
    }
    for_each_view(value, |id, view| {
        if !unresolved.contains_key(id) && view["type"] == "TerminalView" {
            for (provider, field) in SESSION_FIELDS {
                if let Some(session) = view[field].as_str() {
                    reserved.insert((provider.to_owned(), session.to_owned()));
                }
            }
        }
        Ok(())
    })?;
    Ok(reserved)
}

// 여러 공급자 ID가 남은 이전 뷰는 앱 시작 시에도 자동 복원하지 않는다.
fn unique_session(view: &Value) -> Option<(&'static str, &'static str, &str)> {
    let mut sessions = SESSION_FIELDS.into_iter().filter_map(|(provider, field)| {
        let session = view[field].as_str().filter(|id| !id.is_empty())?;
        Some((provider, field, session))
    });
    let session = sessions.next()?;
    sessions.next().is_none().then_some(session)
}

pub(super) fn preserve_unresolved(
    previous: &LocalSessionSnapshot,
    snapshot: &mut LocalSessionSnapshot,
) -> Result<(), AppError> {
    let old: HashMap<_, _> = content_views(previous)?.into_iter().collect();
    // 마지막 조회 뒤에도 PTY 출력이 도착할 수 있다. 새 제목이 나타난 대화의
    // 이전 ID는 확정값이나 실행 직후의 복원 요청이어도 저장하지 않는다.
    for entry in &mut snapshot.coverage {
        let title = entry
            .terminal_id
            .strip_prefix("terminal-")
            .and_then(|id| snapshot.live_codex_titles.get(id));
        if entry.provider.as_deref() == Some("codex")
            && entry
                .session_id
                .as_deref()
                .zip(title)
                .is_some_and(|(id, prefix)| !id.starts_with(prefix))
        {
            entry.state = "activeButUnidentified".into();
            entry.provider = None;
            entry.session_id = None;
        }
    }
    let unresolved: HashMap<_, _> = snapshot
        .coverage
        .iter()
        .filter(|c| c.unresolved())
        .filter_map(|c| c.terminal_id.strip_prefix("terminal-").map(|id| (id, c)))
        .collect();
    let mut value = serde_json::to_value(&*snapshot)?;
    let reserved = reserved_sessions(snapshot, &mut value, &unresolved)?;
    for_each_view(&mut value, |id, view| {
        let fields = view
            .as_object_mut()
            .ok_or_else(|| AppError::Other("Pane view metadata must be an object".into()))?;
        if fields.get("type").and_then(Value::as_str) != Some("TerminalView") {
            for (_, field) in SESSION_FIELDS {
                fields.remove(field);
            }
            fields.remove(FRESH);
            return Ok(());
        }
        let previous = old.get(id).filter(|old| {
            old["type"].as_str() == Some("TerminalView")
                && old.get("profile") == fields.get("profile")
                && old.get("configDir") == fields.get("configDir")
        });
        if snapshot.cwd_lookup_failed {
            fields.remove("lastCwd");
            if let Some(cwd) = previous.and_then(|v| v.get("lastCwd")) {
                fields.insert("lastCwd".into(), cwd.clone());
            }
        }
        let pending = unresolved.get(id);
        if pending.is_none() && !snapshot.attribution_lookup_failed {
            return Ok(());
        }
        // 미식별 에이전트에는 같은 공급자의 직전 기록만 허용한다.
        // 공급자 충돌(None)은 세션을 추정할 근거가 되지 않는다.
        // 현재 제목은 이전 대화와의 불일치만 판정한다. 제목으로 ID를 만들지 않는다.
        let live_title = snapshot.live_codex_titles.get(id);
        let compatible = |provider: &str| {
            (live_title.is_none() || provider == "codex")
                && pending.is_none_or(|entry| {
                    (entry.state == "unknown" && entry.provider.is_none())
                        || entry.provider.as_deref() == Some(provider)
                })
        };
        for (_, field) in SESSION_FIELDS {
            fields.remove(field);
        }
        let fresh = fields.remove(FRESH).filter(Value::is_string).or_else(|| {
            // 직전의 빈 세션으로 이미 확인했던 대화 기록을 덮지 않는다. 빈 대화의
            // 임시 ID는 기록이 있다는 증거가 아니므로 표시를 지우지 않는다 (#1410).
            if pending.is_some_and(|entry| entry.session_id.is_some() && !entry.fresh_only) {
                return None;
            }
            previous?.get(FRESH).filter(|v| v.is_string()).cloned()
        });
        if let Some(fresh) = fresh {
            if fresh.as_str().is_some_and(compatible) {
                fields.insert(FRESH.into(), fresh);
            }
        } else if let Some((provider, field, session)) = previous.and_then(unique_session) {
            if compatible(provider)
                && pending
                    .and_then(|entry| entry.session_id.as_deref())
                    .is_none_or(|id| id == session)
                && live_title.is_none_or(|prefix| session.starts_with(prefix))
                && !reserved.contains(&(provider.to_owned(), session.to_owned()))
            {
                fields.insert(field.into(), session.into());
            }
        }
        Ok(())
    })?;
    *snapshot = serde_json::from_value(value)?;
    // 한 번만 확인된 ID는 이전 값의 보존 조건으로만 쓰고 DB에는 확정값으로 남기지 않는다.
    for entry in &mut snapshot.coverage {
        entry.fresh_only = false;
        if entry.unresolved() {
            entry.session_id = None;
        }
    }
    Ok(())
}
