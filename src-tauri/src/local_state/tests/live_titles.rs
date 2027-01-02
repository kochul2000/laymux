use super::*;

const PREVIOUS: &str = "01a0ec06-451a-7e61-ac51-bd98fab4ed82";
const OTHER: &str = "01a0ec07-451a-7e61-ac51-bd98fab4ed83";

#[test]
fn live_switch_vetoes_even_an_earlier_positive_observation() {
    for state in ["identified", "restorePending", "fresh"] {
        let (_temp, store, mut snapshot) = fixture();
        snapshot.workspaces[0].panes[0].content_views_mut()[0].extra["lastCodexSession"] =
            PREVIOUS.into();
        snapshot.coverage[0].session_id = Some(PREVIOUS.into());
        store.commit_session(&snapshot).unwrap();
        snapshot.coverage[0].state = state.into();
        snapshot
            .live_codex_titles
            .insert("native".into(), OTHER[..29].into());
        let commit = store.commit_session(&snapshot).unwrap();
        assert!(commit.needs_retry, "{state}");
        let saved = store.load_session().unwrap().unwrap();
        let proof = &saved.coverage[0];
        assert!(proof.unresolved() && proof.provider.is_none() && proof.session_id.is_none());
        assert!(
            saved.workspaces[0].panes[0].content_views()[0].1.extra["lastCodexSession"].is_null()
        );
    }
}

#[test]
fn one_positive_observation_may_only_preserve_the_same_previous_conversation() {
    for (id, keep) in [("old", true), ("new", false)] {
        let (_temp, store, mut snapshot) = fixture();
        let mut views = snapshot.workspaces[0].panes[0].content_views_mut();
        let extra = &mut views[0].extra;
        extra.as_object_mut().unwrap().remove("lastCodexSession");
        extra["lastClaudeSession"] = "old".into();
        snapshot.coverage[0].provider = Some("claude".into());
        snapshot.coverage[0].session_id = Some("old".into());
        store.commit_session(&snapshot).unwrap();
        snapshot.coverage[0].state = "unknown".into();
        snapshot.coverage[0].session_id = Some(id.into());
        let commit = store.commit_session(&snapshot).unwrap();
        assert!(commit.needs_retry);
        let saved = store.load_session().unwrap().unwrap();
        let extra = &saved.workspaces[0].panes[0].content_views()[0].1.extra;
        assert_eq!(extra["lastClaudeSession"].as_str(), keep.then_some("old"));
        assert!(saved.coverage[0].session_id.is_none());
    }
}

#[test]
fn unresolved_or_failed_lookups_cannot_restore_an_id_contradicted_by_a_live_title() {
    for state in ["unknown", "activeButUnidentified", "global"] {
        for (title, keep) in [
            (None, true),
            (Some(&PREVIOUS[..29]), true),
            (Some(&OTHER[..29]), false),
        ] {
            let (_temp, store, mut snapshot) = fixture();
            snapshot.workspaces[0].panes[0].content_views_mut()[0].extra["lastCodexSession"] =
                PREVIOUS.into();
            snapshot.coverage[0].session_id = Some(PREVIOUS.into());
            store.commit_session(&snapshot).unwrap();
            if state == "global" {
                snapshot.attribution_lookup_failed = true;
                snapshot.coverage.clear();
            } else {
                snapshot.coverage[0].state = state.into();
                snapshot.coverage[0].session_id = None;
            }
            if let Some(prefix) = title {
                snapshot
                    .live_codex_titles
                    .insert("native".into(), prefix.into());
            }
            let commit = store.commit_session(&snapshot).unwrap();
            assert!(commit.needs_retry);
            assert!(commit.snapshot.live_codex_titles.is_empty());
            let saved = store.load_session().unwrap().unwrap();
            let extra = &saved.workspaces[0].panes[0].content_views()[0].1.extra;
            assert_eq!(
                extra["lastCodexSession"].as_str(),
                keep.then_some(PREVIOUS),
                "{state} {title:?}"
            );
        }
    }
}

#[test]
fn a_webview_cannot_provide_or_observe_live_title_vetoes() {
    let (_temp, _store, mut snapshot) = fixture();
    snapshot
        .live_codex_titles
        .insert("native".into(), OTHER.into());
    let mut value = serde_json::to_value(&snapshot).unwrap();
    assert!(value.get("liveCodexTitles").is_none());
    value["liveCodexTitles"] = serde_json::json!({"native": OTHER});
    let incoming: LocalSessionSnapshot = serde_json::from_value(value).unwrap();
    assert!(incoming.live_codex_titles.is_empty());
}

#[test]
fn a_known_conversation_cannot_fall_back_to_a_saved_fresh_marker() {
    let (_temp, store, mut snapshot) = fixture();
    snapshot.workspaces[0].panes[0].content_views_mut()[0].extra =
        serde_json::json!({"lastAgentFresh": "codex"});
    snapshot.coverage[0].state = "fresh".into();
    store.commit_session(&snapshot).unwrap();
    snapshot.workspaces[0].panes[0].content_views_mut()[0].extra = serde_json::json!({});
    snapshot.coverage[0].state = "unknown".into();
    snapshot.coverage[0].session_id = Some(PREVIOUS.into());
    let commit = store.commit_session(&snapshot).unwrap();
    assert!(commit.needs_retry);
    let saved = store.load_session().unwrap().unwrap();
    let view = saved.workspaces[0].panes[0].content_views()[0].1;
    assert!(view.extra["lastAgentFresh"].is_null());
    assert!(view.extra["lastCodexSession"].is_null());
}

/// UI의 `compareCheckpointObservations`가 넘기는 두 관측의 네 조합 (#1410).
/// 같은 입력을 persist-session.test.ts 가 저장 함수의 출력으로 고정한다.
#[test]
fn a_blank_conversation_seen_once_keeps_the_saved_fresh_marker() {
    for (case, coverage, marker, retry) in [
        (
            "fresh/fresh",
            serde_json::json!({"state": "fresh", "provider": "codex", "sessionId": PREVIOUS}),
            true,
            false,
        ),
        (
            "fresh/unknown, unknown/fresh",
            serde_json::json!({"state": "unknown", "provider": "codex", "sessionId": PREVIOUS, "freshOnly": true}),
            true,
            true,
        ),
        (
            "unknown/unknown",
            serde_json::json!({"state": "unknown"}),
            true,
            true,
        ),
        (
            "기록이 확인된 대화",
            serde_json::json!({"state": "unknown", "provider": "codex", "sessionId": PREVIOUS}),
            false,
            true,
        ),
        (
            "전환·종료·충돌",
            serde_json::json!({"state": "activeButUnidentified"}),
            false,
            true,
        ),
    ] {
        let (_temp, store, mut snapshot) = fixture();
        let fresh = serde_json::json!({"lastAgentFresh": "codex"});
        snapshot.workspaces[0].panes[0].content_views_mut()[0].extra = fresh.clone();
        snapshot.coverage[0].state = "fresh".into();
        store.commit_session(&snapshot).unwrap();

        let mut entry = coverage;
        entry["terminalId"] = "terminal-native".into();
        entry["generation"] = 2.into();
        snapshot.coverage = vec![serde_json::from_value(entry).unwrap()];
        if retry {
            snapshot.workspaces[0].panes[0].content_views_mut()[0].extra = serde_json::json!({});
        }
        let commit = store.commit_session(&snapshot).unwrap();
        assert_eq!(commit.needs_retry, retry, "{case}");
        let echoed = serde_json::to_value(&commit.snapshot.coverage[0]).unwrap();
        assert!(echoed.get("freshOnly").is_none(), "{case}");

        let saved = store.load_session().unwrap().unwrap();
        let extra = &saved.workspaces[0].panes[0].content_views()[0].1.extra;
        assert_eq!(
            extra["lastAgentFresh"].as_str(),
            marker.then_some("codex"),
            "{case}"
        );
        assert!(extra["lastCodexSession"].is_null(), "{case}");
    }
}

#[test]
fn a_blank_conversation_seen_once_cannot_reopen_the_previous_recorded_one() {
    let (_temp, store, mut snapshot) = fixture();
    store.commit_session(&snapshot).unwrap();
    snapshot.coverage[0].state = "unknown".into();
    snapshot.coverage[0].session_id = Some(OTHER.into());
    snapshot.coverage[0].fresh_only = true;
    assert!(store.commit_session(&snapshot).unwrap().needs_retry);
    let saved = store.load_session().unwrap().unwrap();
    let extra = &saved.workspaces[0].panes[0].content_views()[0].1.extra;
    assert!(extra["lastCodexSession"].is_null());
    assert!(extra["lastAgentFresh"].is_null());
}

#[test]
fn a_matching_title_alone_cannot_override_a_process_conflict() {
    let (_temp, store, mut snapshot) = fixture();
    snapshot.workspaces[0].panes[0].content_views_mut()[0].extra["lastCodexSession"] =
        PREVIOUS.into();
    snapshot.coverage[0].session_id = Some(PREVIOUS.into());
    store.commit_session(&snapshot).unwrap();
    // 프로세스가 다른 대화를 선택했지만 OSC는 아직 직전 ID인 상황.
    snapshot
        .live_codex_titles
        .insert("native".into(), PREVIOUS[..29].into());
    snapshot.coverage[0].state = "activeButUnidentified".into();
    snapshot.coverage[0].provider = None;
    snapshot.coverage[0].session_id = None;
    let commit = store.commit_session(&snapshot).unwrap();
    assert!(commit.needs_retry);
    let saved = store.load_session().unwrap().unwrap();
    let view = saved.workspaces[0].panes[0].content_views()[0].1;
    assert!(view.extra["lastCodexSession"].is_null());
}
