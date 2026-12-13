use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use serde_json::{json, Map, Value};

use super::terminal_info::RemoteTerminalInfo;
use crate::settings::Keybinding;

const TERMINAL_VIEW: &str = "TerminalView";

#[derive(Clone, Copy)]
struct NavigationSummaryContext<'maps, 'backend, 'frontend> {
    notifications: &'maps [Value],
    hidden_pane_ids: &'maps HashSet<String>,
    backend_by_id: &'maps HashMap<&'backend str, &'backend RemoteTerminalInfo>,
    frontend_by_id: &'maps HashMap<&'frontend str, &'frontend Value>,
}

#[derive(Clone, Copy)]
pub(super) struct RemoteNavigationHostState<'a> {
    pub terminals: &'a [RemoteTerminalInfo],
    pub codex_transcript_scroll_enabled: bool,
    /// ADR-0224 링크 실행 게이트("immediate" | "chip"). 호스트 설정이 정본이고
    /// Remote 페이지는 자기 표면의 탭 처리에만 쓴다(ADR-0218 과 같은 경로).
    pub url_link_activation: &'a str,
    pub path_link_activation: &'a str,
    pub pane_link_enabled: bool,
    /// 사용자 키바인딩 재정의(`settings.json` `keybindings`). 기본값은 Remote
    /// 번들이 공유 키바인딩 코어에서 가진다(ADR-0269).
    pub keybindings: &'a [Keybinding],
    /// ADR-0286: 호스트 실행 명령의 설정이 정본이다.
    pub agent_commands: [&'a str; 3],
}

pub(super) fn build_remote_navigation_payload(
    workspaces_data: &Value,
    active_workspace_data: &Value,
    docks_data: &Value,
    terminal_instances_data: &Value,
    notifications_data: &Value,
    ui_state_data: &Value,
    host_state: RemoteNavigationHostState<'_>,
) -> Value {
    let terminal_instances = terminal_instances_data
        .get("instances")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let frontend_by_id: HashMap<&str, &Value> = terminal_instances
        .iter()
        .filter_map(|terminal| string_field(terminal, "id").map(|id| (id, terminal)))
        .collect();
    let backend_by_id: HashMap<&str, &RemoteTerminalInfo> = host_state
        .terminals
        .iter()
        .map(|terminal| (terminal.id.as_str(), terminal))
        .collect();

    let active_workspace_id = string_field(workspaces_data, "activeWorkspaceId")
        .or_else(|| {
            active_workspace_data
                .get("workspace")
                .and_then(|workspace| string_field(workspace, "id"))
        })
        .unwrap_or_default();
    let hidden_workspace_ids = string_set(ui_state_data, "hiddenWorkspaceIds");
    let hidden_pane_ids = string_set(ui_state_data, "hiddenPaneIds");
    let focused_dock = string_field(ui_state_data, "focusedDock");
    let focused_dock_pane_id = string_field(ui_state_data, "focusedDockPaneId");
    let workspace_display_order = string_vec(workspaces_data, "workspaceDisplayOrder");
    let workspace_selector = ui_state_data
        .get("workspaceSelector")
        .unwrap_or(&Value::Null);
    let workspace_sort_order = string_field(workspace_selector, "sortOrder").unwrap_or("manual");
    let workspace_names = workspace_name_map(workspaces_data, active_workspace_data);
    let notifications = notifications_data
        .get("notifications")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let notification_summaries = summarize_notifications(
        notifications,
        &workspace_names,
        &backend_by_id,
        &frontend_by_id,
    );
    let summary_context = NavigationSummaryContext {
        notifications,
        hidden_pane_ids: &hidden_pane_ids,
        backend_by_id: &backend_by_id,
        frontend_by_id: &frontend_by_id,
    };

    // The active query carries focus metadata and remains a compatibility
    // fallback for bridge clients that do not yet enrich every list pane.
    let active_workspace_source = active_workspace_data
        .get("workspace")
        .filter(|workspace| !workspace.is_null())
        .filter(|workspace| string_field(workspace, "id") == Some(active_workspace_id));

    let workspaces = workspaces_data
        .get("workspaces")
        .and_then(Value::as_array)
        .map(|items| {
            ordered_workspaces(
                items,
                workspace_sort_order,
                &workspace_display_order,
                notifications,
            )
            .into_iter()
            .filter(|workspace| {
                !workspaces_data
                    .get("pendingWorkspaceCloses")
                    .and_then(Value::as_array)
                    .is_some_and(|pending| {
                        pending
                            .iter()
                            .any(|item| item.get("id") == workspace.get("id"))
                    })
            })
            .map(|workspace| {
                let pane_source = if string_field(workspace, "id") == Some(active_workspace_id) {
                    active_workspace_source.unwrap_or(workspace)
                } else {
                    workspace
                };
                let mut summary = summarize_workspace(
                    pane_source,
                    active_workspace_id,
                    terminal_instances,
                    &hidden_workspace_ids,
                    summary_context,
                );
                if let Some(selector_summary) = optional_field(workspace, "selectorSummary") {
                    if let Some(object) = summary.as_object_mut() {
                        object.insert("selectorSummary".to_string(), selector_summary);
                    }
                }
                summary
            })
            .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let active_workspace = active_workspace_data
        .get("workspace")
        .filter(|workspace| !workspace.is_null())
        .map(|workspace| {
            summarize_active_workspace(workspace, active_workspace_id, summary_context)
        })
        .unwrap_or(Value::Null);

    let docks = docks_data
        .get("docks")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|dock| {
                    summarize_dock(dock, summary_context, focused_dock, focused_dock_pane_id)
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let terminals = host_state
        .terminals
        .iter()
        .map(|terminal| {
            terminal_summary_value(terminal, frontend_by_id.get(terminal.id.as_str()).copied())
        })
        .collect::<Vec<_>>();

    json!({
        "activeWorkspaceId": active_workspace_id,
        "workspaces": workspaces,
        "pendingWorkspaceCloses": workspaces_data.get("pendingWorkspaceCloses").cloned().unwrap_or_else(|| json!([])),
        "workspaceCloseServerTime": workspaces_data.get("workspaceCloseServerTime").cloned().unwrap_or(Value::Null),
        "activeWorkspace": active_workspace,
        "docks": docks,
        "terminals": terminals,
        "quickTerminalAvailable": true,
        "notifications": notification_summaries,
        "workspaceSelector": workspace_selector,
        "codexTranscriptScrollEnabled": host_state.codex_transcript_scroll_enabled,
        "urlLinkActivation": host_state.url_link_activation,
        "pathLinkActivation": host_state.path_link_activation,
        "paneLinkEnabled": host_state.pane_link_enabled,
        "keybindings": host_state.keybindings,
        "agentCommands": {
            "claude": { "command": host_state.agent_commands[0] },
            "codex": { "command": host_state.agent_commands[1] },
            "grok": { "command": host_state.agent_commands[2] },
        },
        "unreadNotificationCount": unread_count(notifications, None, None),
    })
}

fn summarize_workspace(
    workspace: &Value,
    active_workspace_id: &str,
    terminal_instances: &[Value],
    hidden_workspace_ids: &HashSet<String>,
    context: NavigationSummaryContext<'_, '_, '_>,
) -> Value {
    let id = string_field(workspace, "id").unwrap_or_default();
    let is_active = id == active_workspace_id;
    let panes = workspace
        .get("panes")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let terminal_pane_count = panes
        .iter()
        .filter(|pane| view_type(pane) == TERMINAL_VIEW)
        .count();
    let live_terminal_count = panes
        .iter()
        .filter(|pane| {
            let pane_id = string_field(pane, "id").unwrap_or_default();
            if view_type(pane) != TERMINAL_VIEW || pane_id.is_empty() {
                return false;
            }
            let terminal_id = format!("terminal-{pane_id}");
            terminal_instances
                .iter()
                .any(|terminal| string_field(terminal, "id") == Some(terminal_id.as_str()))
        })
        .count();
    let pane_summaries = summarize_workspace_panes(panes, id, context);
    let hidden = hidden_workspace_ids.contains(id);

    json!({
        "id": id,
        "name": string_field(workspace, "name").unwrap_or("Workspace"),
        "isActive": is_active,
        "hidden": hidden,
        "collapsed": hidden && !is_active,
        "paneCount": panes.len(),
        "terminalPaneCount": terminal_pane_count,
        "liveTerminalCount": live_terminal_count,
        "unreadCount": unread_count(context.notifications, Some(id), None),
        "panes": pane_summaries,
        "selectorSummary": optional_field(workspace, "selectorSummary"),
    })
}

fn summarize_active_workspace(
    workspace: &Value,
    active_workspace_id: &str,
    context: NavigationSummaryContext<'_, '_, '_>,
) -> Value {
    let panes = workspace
        .get("panes")
        .and_then(Value::as_array)
        .map(|items| summarize_workspace_panes(items, active_workspace_id, context))
        .unwrap_or_default();

    json!({
        "id": string_field(workspace, "id").unwrap_or(active_workspace_id),
        "name": string_field(workspace, "name").unwrap_or("Workspace"),
        "focusedPaneIndex": optional_field(workspace, "focusedPaneIndex"),
        "focusedPaneNumber": optional_field(workspace, "focusedPaneNumber"),
        "paneCount": panes.len(),
        "panes": panes,
    })
}

fn summarize_workspace_panes(
    panes: &[Value],
    workspace_id: &str,
    context: NavigationSummaryContext<'_, '_, '_>,
) -> Vec<Value> {
    let mut summaries = panes
        .iter()
        .enumerate()
        .map(|(index, pane)| {
            let pane_id = string_field(pane, "id").unwrap_or_default();
            summarize_pane(
                pane,
                index,
                Some(workspace_id),
                "workspace",
                context,
                context.hidden_pane_ids.contains(pane_id),
                None,
            )
        })
        .collect::<Vec<_>>();
    summaries.sort_by_key(|pane| {
        let pane_number = number_field(pane, "paneNumber");
        (
            pane_number.is_none(),
            pane_number.unwrap_or_default(),
            number_field(pane, "paneIndex").unwrap_or(i64::MAX),
        )
    });
    summaries
}

fn summarize_dock(
    dock: &Value,
    context: NavigationSummaryContext<'_, '_, '_>,
    focused_dock: Option<&str>,
    focused_dock_pane_id: Option<&str>,
) -> Value {
    let dock_position = string_field(dock, "position").unwrap_or("unknown");
    let panes = dock
        .get("panes")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .enumerate()
                .map(|(index, pane)| {
                    let pane_id = string_field(pane, "id").unwrap_or_default();
                    let is_focused = focused_dock == Some(dock_position)
                        && focused_dock_pane_id == Some(pane_id);
                    summarize_pane(pane, index, None, "dock", context, false, Some(is_focused))
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    json!({
        "position": dock_position,
        "visible": bool_field(dock, "visible").unwrap_or(false),
        "activeView": optional_field(dock, "activeView"),
        "views": optional_field(dock, "views"),
        "size": optional_field(dock, "size"),
        "paneCount": panes.len(),
        "panes": panes,
    })
}

fn summarize_pane(
    pane: &Value,
    fallback_index: usize,
    workspace_id: Option<&str>,
    location: &str,
    context: NavigationSummaryContext<'_, '_, '_>,
    hidden: bool,
    focused_override: Option<bool>,
) -> Value {
    let pane_id = string_field(pane, "id").unwrap_or_default();
    let view_type = view_type(pane);
    let terminal_id = string_field(pane, "terminalId")
        .map(str::to_string)
        .or_else(|| {
            if view_type == TERMINAL_VIEW && !pane_id.is_empty() {
                Some(format!("terminal-{pane_id}"))
            } else {
                None
            }
        });
    let backend = terminal_id
        .as_deref()
        .and_then(|id| context.backend_by_id.get(id))
        .copied();
    let frontend = terminal_id
        .as_deref()
        .and_then(|id| context.frontend_by_id.get(id))
        .copied();
    let title = pane_title(view_type, backend, frontend, terminal_id.as_deref());
    let pane_unread_count = terminal_id
        .as_deref()
        .map(|terminal_id| {
            let count_workspace_id = if location == "dock" {
                None
            } else {
                workspace_id
            };
            unread_count(context.notifications, count_workspace_id, Some(terminal_id))
        })
        .unwrap_or(0);

    json!({
        "id": pane_id,
        "location": location,
        "workspaceId": workspace_id,
        "paneIndex": optional_field(pane, "paneIndex").unwrap_or_else(|| json!(fallback_index)),
        "paneNumber": optional_field(pane, "paneNumber"),
        "viewType": view_type,
        "terminalId": terminal_id,
        "terminalLive": backend.is_some(),
        "title": title,
        "profile": terminal_profile(pane, backend, frontend),
        "cwd": terminal_cwd(pane, backend, frontend),
        "branch": terminal_branch(backend, frontend),
        "activity": terminal_activity(backend, frontend),
        "outputActive": frontend.and_then(|terminal| optional_field(terminal, "outputActive")),
        "commandRunning": backend.map(|terminal| terminal.command_running).unwrap_or(false),
        "lastCommand": frontend.and_then(|terminal| optional_field(terminal, "lastCommand")),
        "lastExitCode": frontend.and_then(|terminal| optional_field(terminal, "lastExitCode")),
        "lastCommandAt": frontend.and_then(|terminal| optional_field(terminal, "lastCommandAt")),
        "activityMessage": frontend.and_then(|terminal| optional_field(terminal, "activityMessage")),
        "selectorStatus": frontend.and_then(|terminal| optional_field(terminal, "selectorStatus")),
        "selectorDisplay": frontend.and_then(|terminal| optional_field(terminal, "selectorDisplay")),
        "isFocused": focused_override
            .map(|focused| json!(focused))
            .or_else(|| frontend.and_then(|terminal| optional_field(terminal, "isFocused")))
            .unwrap_or(Value::Bool(false)),
        "unreadCount": pane_unread_count,
        "hidden": hidden,
        "collapsed": hidden,
        // Pane stack (ADR-0297): one row per layer. Missing fields (dock panes,
        // older frontends) mean an unstacked pane whose only layer is visible.
        "activeLayer": optional_field(pane, "activeLayer").unwrap_or(Value::Bool(true)),
        "layerIndex": optional_field(pane, "layerIndex").unwrap_or_else(|| json!(0)),
        "layerCount": optional_field(pane, "layerCount").unwrap_or_else(|| json!(1)),
        "x": optional_field(pane, "x"),
        "y": optional_field(pane, "y"),
        "w": optional_field(pane, "w"),
        "h": optional_field(pane, "h"),
    })
}

fn terminal_summary_value(terminal: &RemoteTerminalInfo, frontend: Option<&Value>) -> Value {
    let mut value = serde_json::to_value(terminal).unwrap_or_else(|_| Value::Object(Map::new()));
    let Some(object) = value.as_object_mut() else {
        return value;
    };

    for key in [
        "workspaceId",
        "label",
        "paneIndex",
        "paneNumber",
        "panePosition",
        "activity",
        "outputActive",
        "activityMessage",
        "selectorStatus",
        "selectorDisplay",
        "isFocused",
        "lastActivityAt",
        "lastCommand",
        "lastExitCode",
        "lastCommandAt",
    ] {
        if let Some(extra) = frontend.and_then(|terminal| optional_field(terminal, key)) {
            object.insert(key.to_string(), extra);
        }
    }

    value
}

fn summarize_notifications(
    notifications: &[Value],
    workspace_names: &HashMap<String, String>,
    backend_by_id: &HashMap<&str, &RemoteTerminalInfo>,
    frontend_by_id: &HashMap<&str, &Value>,
) -> Vec<Value> {
    let mut indexed = notifications.iter().enumerate().collect::<Vec<_>>();
    indexed.sort_by(|(left_index, left), (right_index, right)| {
        notification_read_rank(left)
            .cmp(&notification_read_rank(right))
            .then_with(|| right_index.cmp(left_index))
    });

    indexed
        .into_iter()
        .map(|(_, notification)| {
            let workspace_id = string_field(notification, "workspaceId");
            let terminal_id = string_field(notification, "terminalId");
            let workspace_name = workspace_id.and_then(|id| workspace_names.get(id));
            let terminal_label =
                notification_terminal_label(terminal_id, backend_by_id, frontend_by_id);
            let title = terminal_label
                .as_deref()
                .or_else(|| workspace_name.map(String::as_str))
                .unwrap_or("Notification");
            let read_at = optional_field(notification, "readAt");
            let is_read = read_at.is_some();

            json!({
                "id": string_field(notification, "id").unwrap_or_default(),
                "title": title,
                "message": string_field(notification, "message").unwrap_or_default(),
                "level": string_field(notification, "level").unwrap_or("info"),
                "createdAt": number_field(notification, "createdAt").unwrap_or_default(),
                "readAt": read_at,
                "isRead": is_read,
                "workspaceId": workspace_id,
                "workspaceName": workspace_name,
                "terminalId": terminal_id,
                "terminalLabel": terminal_label,
                "requiresAction": bool_field(notification, "requiresAction").unwrap_or(false),
            })
        })
        .collect()
}

fn notification_read_rank(notification: &Value) -> u8 {
    if notification
        .get("readAt")
        .is_some_and(|value| !value.is_null())
    {
        1
    } else {
        0
    }
}

fn notification_terminal_label(
    terminal_id: Option<&str>,
    backend_by_id: &HashMap<&str, &RemoteTerminalInfo>,
    frontend_by_id: &HashMap<&str, &Value>,
) -> Option<String> {
    let terminal_id = terminal_id?;
    let frontend = frontend_by_id.get(terminal_id).copied();
    let backend = backend_by_id.get(terminal_id).copied();
    string_field(frontend.unwrap_or(&Value::Null), "label")
        .or_else(|| string_field(frontend.unwrap_or(&Value::Null), "title"))
        .or_else(|| {
            backend
                .map(|terminal| terminal.title.as_str())
                .filter(|title| !title.is_empty())
        })
        .or_else(|| {
            backend
                .map(|terminal| terminal.profile.as_str())
                .filter(|profile| !profile.is_empty())
        })
        .or(Some(terminal_id))
        .map(str::to_string)
}

fn workspace_name_map(
    workspaces_data: &Value,
    active_workspace_data: &Value,
) -> HashMap<String, String> {
    let mut names = HashMap::new();
    if let Some(workspaces) = workspaces_data.get("workspaces").and_then(Value::as_array) {
        for workspace in workspaces {
            if let (Some(id), Some(name)) = (
                string_field(workspace, "id"),
                string_field(workspace, "name"),
            ) {
                names.insert(id.to_string(), name.to_string());
            }
        }
    }
    if let Some(workspace) = active_workspace_data
        .get("workspace")
        .filter(|workspace| !workspace.is_null())
    {
        if let (Some(id), Some(name)) = (
            string_field(workspace, "id"),
            string_field(workspace, "name"),
        ) {
            names.insert(id.to_string(), name.to_string());
        }
    }
    names
}

fn pane_title(
    view_type: &str,
    backend: Option<&RemoteTerminalInfo>,
    frontend: Option<&Value>,
    terminal_id: Option<&str>,
) -> String {
    string_field(frontend.unwrap_or(&Value::Null), "title")
        .or_else(|| {
            backend
                .map(|terminal| terminal.title.as_str())
                .filter(|title| !title.is_empty())
        })
        .or_else(|| string_field(frontend.unwrap_or(&Value::Null), "label"))
        .or_else(|| {
            backend
                .map(|terminal| terminal.profile.as_str())
                .filter(|profile| !profile.is_empty())
        })
        .or(terminal_id)
        .map(str::to_string)
        .unwrap_or_else(|| view_label(view_type).to_string())
}

fn terminal_profile(
    pane: &Value,
    backend: Option<&RemoteTerminalInfo>,
    frontend: Option<&Value>,
) -> Option<String> {
    backend
        .map(|terminal| terminal.profile.clone())
        .or_else(|| string_field(frontend.unwrap_or(&Value::Null), "profile").map(str::to_string))
        .or_else(|| {
            pane.get("view")
                .and_then(|view| string_field(view, "profile"))
                .map(str::to_string)
        })
}

fn terminal_cwd(
    pane: &Value,
    backend: Option<&RemoteTerminalInfo>,
    frontend: Option<&Value>,
) -> Option<String> {
    backend
        .and_then(|terminal| terminal.cwd.clone())
        .or_else(|| string_field(frontend.unwrap_or(&Value::Null), "cwd").map(str::to_string))
        .or_else(|| {
            pane.get("view")
                .and_then(|view| string_field(view, "lastCwd"))
                .map(str::to_string)
        })
}

fn terminal_branch(
    backend: Option<&RemoteTerminalInfo>,
    frontend: Option<&Value>,
) -> Option<String> {
    backend
        .and_then(|terminal| terminal.branch.clone())
        .or_else(|| string_field(frontend.unwrap_or(&Value::Null), "branch").map(str::to_string))
}

fn terminal_activity(backend: Option<&RemoteTerminalInfo>, frontend: Option<&Value>) -> Value {
    if let Some(activity) = frontend.and_then(|terminal| optional_field(terminal, "activity")) {
        return activity;
    }
    if backend
        .map(|terminal| terminal.command_running)
        .unwrap_or(false)
    {
        return json!({ "type": "running" });
    }
    Value::Null
}

fn view_type(value: &Value) -> &str {
    value
        .get("view")
        .and_then(|view| string_field(view, "type"))
        .unwrap_or("EmptyView")
}

fn view_label(view_type: &str) -> &str {
    match view_type {
        "WorkspaceSelectorView" => "Workspace Selector",
        "SettingsView" => "Settings",
        "IssueReporterView" => "Issue Reporter",
        "MemoView" => "Memo",
        "UsageView" => "Claude Usage",
        "CodexUsageView" => "Codex Usage",
        "GrokUsageView" => "Grok Usage",
        "FileExplorerView" => "File Explorer",
        "GitHubView" => "GitHub",
        "WorktreeView" => "Worktrees",
        "TerminalView" => "Terminal",
        _ => "Empty",
    }
}

fn string_field<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value
        .get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
}

fn bool_field(value: &Value, key: &str) -> Option<bool> {
    value.get(key).and_then(Value::as_bool)
}

fn optional_field(value: &Value, key: &str) -> Option<Value> {
    value.get(key).filter(|item| !item.is_null()).cloned()
}

fn ordered_workspaces<'a>(
    workspaces: &'a [Value],
    sort_order: &str,
    display_order: &[String],
    notifications: &[Value],
) -> Vec<&'a Value> {
    let mut indexed = workspaces.iter().enumerate().collect::<Vec<_>>();

    if sort_order == "notification" {
        let latest_by_workspace = latest_unread_by_workspace(notifications);
        indexed.sort_by(|(left_index, left), (right_index, right)| {
            let left_id = string_field(left, "id").unwrap_or_default();
            let right_id = string_field(right, "id").unwrap_or_default();
            let left_latest = latest_by_workspace.get(left_id).copied().unwrap_or(0);
            let right_latest = latest_by_workspace.get(right_id).copied().unwrap_or(0);
            right_latest
                .cmp(&left_latest)
                .then_with(|| left_index.cmp(right_index))
        });
        return indexed
            .into_iter()
            .map(|(_, workspace)| workspace)
            .collect();
    }

    if display_order.is_empty() {
        return indexed
            .into_iter()
            .map(|(_, workspace)| workspace)
            .collect();
    }

    let order_index = display_order
        .iter()
        .enumerate()
        .map(|(index, id)| (id.as_str(), index))
        .collect::<HashMap<_, _>>();
    indexed.sort_by(|(left_index, left), (right_index, right)| {
        let left_id = string_field(left, "id").unwrap_or_default();
        let right_id = string_field(right, "id").unwrap_or_default();
        let left_order = order_index.get(left_id).copied();
        let right_order = order_index.get(right_id).copied();
        match (left_order, right_order) {
            (Some(left_order), Some(right_order)) => left_order
                .cmp(&right_order)
                .then_with(|| left_index.cmp(right_index)),
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (None, None) => left_index.cmp(right_index),
        }
    });
    indexed
        .into_iter()
        .map(|(_, workspace)| workspace)
        .collect()
}

fn latest_unread_by_workspace(notifications: &[Value]) -> HashMap<&str, i64> {
    let mut latest = HashMap::new();
    for notification in notifications {
        if notification
            .get("readAt")
            .is_some_and(|value| !value.is_null())
        {
            continue;
        }
        let Some(workspace_id) = string_field(notification, "workspaceId") else {
            continue;
        };
        let created_at = number_field(notification, "createdAt").unwrap_or_default();
        let entry = latest.entry(workspace_id).or_insert(0);
        if created_at > *entry {
            *entry = created_at;
        }
    }
    latest
}

fn string_set(value: &Value, key: &str) -> HashSet<String> {
    value
        .get(key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn string_vec(value: &Value, key: &str) -> Vec<String> {
    value
        .get(key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn number_field(value: &Value, key: &str) -> Option<i64> {
    value
        .get(key)
        .and_then(|item| {
            item.as_i64()
                .or_else(|| item.as_u64().map(|value| value as i64))
        })
        .or_else(|| {
            value.get(key).and_then(|item| {
                item.as_f64().and_then(|value| {
                    if value.is_finite() {
                        Some(value as i64)
                    } else {
                        None
                    }
                })
            })
        })
}

fn unread_count(
    notifications: &[Value],
    workspace_id: Option<&str>,
    terminal_id: Option<&str>,
) -> usize {
    notifications
        .iter()
        .filter(|notification| {
            if notification
                .get("readAt")
                .is_some_and(|value| !value.is_null())
            {
                return false;
            }
            if let Some(workspace_id) = workspace_id {
                if string_field(notification, "workspaceId") != Some(workspace_id) {
                    return false;
                }
            }
            if let Some(terminal_id) = terminal_id {
                if string_field(notification, "terminalId") != Some(terminal_id) {
                    return false;
                }
            }
            true
        })
        .count()
}

#[cfg(test)]
mod tests {
    use super::super::appearance::{RemoteTerminalAppearance, RemoteTerminalTheme};
    use super::*;

    fn terminal(id: &str, title: &str) -> RemoteTerminalInfo {
        RemoteTerminalInfo {
            id: id.into(),
            title: title.into(),
            profile: "PowerShell".into(),
            cwd: Some("D:\\Project".into()),
            branch: Some("main".into()),
            cols: 120,
            rows: 32,
            sync_group: "ws-1".into(),
            command_running: false,
            geometry_capabilities: crate::pty_geometry::production_geometry_capabilities(),
            appearance: RemoteTerminalAppearance {
                font_family: "Cascadia Mono".into(),
                cursor_style: "bar".into(),
                cursor_width: Some(1),
                font_assets: None,
                theme: RemoteTerminalTheme::default(),
            },
        }
    }

    fn host_state(terminals: &[RemoteTerminalInfo]) -> RemoteNavigationHostState<'_> {
        RemoteNavigationHostState {
            terminals,
            codex_transcript_scroll_enabled: true,
            url_link_activation: "immediate",
            path_link_activation: "immediate",
            pane_link_enabled: true,
            keybindings: &[],
            agent_commands: ["claude", "codex", "grok"],
        }
    }

    #[test]
    fn remote_terminal_payload_advertises_exact_geometry_as_unavailable() {
        let payload = serde_json::to_value(terminal("t1", "Terminal")).unwrap();
        assert_eq!(
            payload["geometryCapabilities"]["exactGeometryCutover"],
            false
        );
        assert_eq!(payload["geometryCapabilities"]["interruptibleRead"], true);
        assert_eq!(payload["geometryCapabilities"]["followUpIssue"], 643);
    }

    #[test]
    fn navigation_payload_keeps_one_row_per_stacked_layer() {
        // ADR-0297: the frontend bridge lists one pane entry per layer with the
        // slot index; Remote keeps every row and marks hidden layers.
        let pane = |id: &str, number: u64, layer_index: u64, active: bool| {
            json!({
                "id": id,
                "paneIndex": 0,
                "paneNumber": number,
                "terminalId": format!("terminal-{id}"),
                "view": { "type": "TerminalView" },
                "slotId": "slot",
                "layerIndex": layer_index,
                "layerCount": 2,
                "activeLayer": active,
                "x": 0, "y": 0, "w": 1, "h": 1
            })
        };
        let panes = json!([pane("slot", 1, 0, true), pane("under", 2, 1, false)]);
        let workspaces_data = json!({
            "activeWorkspaceId": "ws-1",
            "workspaces": [{ "id": "ws-1", "name": "Main", "panes": panes }]
        });
        let active_workspace_data = json!({
            "workspace": { "id": "ws-1", "name": "Main", "focusedPaneIndex": 0, "panes": panes }
        });
        let terminals: Vec<RemoteTerminalInfo> = Vec::new();
        let keybindings: Vec<Keybinding> = Vec::new();
        let payload = build_remote_navigation_payload(
            &workspaces_data,
            &active_workspace_data,
            &json!({ "docks": [] }),
            &json!({ "instances": [] }),
            &json!({ "notifications": [] }),
            &json!({ "hiddenWorkspaceIds": [], "hiddenPaneIds": [] }),
            RemoteNavigationHostState {
                terminals: &terminals,
                codex_transcript_scroll_enabled: false,
                url_link_activation: "chip",
                path_link_activation: "immediate",
                pane_link_enabled: true,
                keybindings: &keybindings,
                agent_commands: ["claude", "codex", "grok"],
            },
        );
        let rows = &payload["activeWorkspace"]["panes"];
        assert_eq!(rows.as_array().unwrap().len(), 2);
        assert_eq!(rows[0]["id"], "slot");
        assert_eq!(rows[0]["activeLayer"], true);
        assert_eq!(rows[1]["id"], "under");
        assert_eq!(rows[1]["paneIndex"], 0);
        assert_eq!(rows[1]["layerIndex"], 1);
        assert_eq!(rows[1]["layerCount"], 2);
        assert_eq!(rows[1]["activeLayer"], false);
        assert_eq!(rows[1]["terminalId"], "terminal-under");
        assert_eq!(payload["workspaces"][0]["terminalPaneCount"], 2);
    }

    #[test]
    fn navigation_pane_rows_default_to_unstacked_without_stack_fields() {
        let panes = json!([{ "id": "p1", "view": { "type": "TerminalView" }, "x": 0, "y": 0, "w": 1, "h": 1 }]);
        let terminals: Vec<RemoteTerminalInfo> = Vec::new();
        let keybindings: Vec<Keybinding> = Vec::new();
        let payload = build_remote_navigation_payload(
            &json!({ "activeWorkspaceId": "ws-1", "workspaces": [{ "id": "ws-1", "name": "M", "panes": panes }] }),
            &json!({ "workspace": { "id": "ws-1", "name": "M", "panes": panes } }),
            &json!({ "docks": [] }),
            &json!({ "instances": [] }),
            &json!({ "notifications": [] }),
            &json!({ "hiddenWorkspaceIds": [], "hiddenPaneIds": [] }),
            RemoteNavigationHostState {
                terminals: &terminals,
                codex_transcript_scroll_enabled: false,
                url_link_activation: "chip",
                path_link_activation: "immediate",
                pane_link_enabled: true,
                keybindings: &keybindings,
                agent_commands: ["claude", "codex", "grok"],
            },
        );
        let row = &payload["activeWorkspace"]["panes"][0];
        assert_eq!(row["activeLayer"], true);
        assert_eq!(row["layerIndex"], 0);
        assert_eq!(row["layerCount"], 1);
    }

    #[test]
    fn navigation_payload_summarizes_workspaces_panes_docks_and_terminals() {
        let workspaces_data = json!({
            "activeWorkspaceId": "ws-1",
            "workspaces": [
                {
                    "id": "ws-1",
                    "name": "Main",
                    "panes": [
                        { "id": "p1", "view": { "type": "TerminalView" }, "x": 0, "y": 0, "w": 1, "h": 1 },
                        { "id": "p2", "view": { "type": "MemoView" }, "x": 0, "y": 0, "w": 1, "h": 1 }
                    ]
                },
                { "id": "ws-2", "name": "Side", "panes": [] }
            ]
        });
        let active_workspace_data = json!({
            "workspace": {
                "id": "ws-1",
                "name": "Main",
                "focusedPaneIndex": 0,
                "focusedPaneNumber": 1,
                "panes": [
                    {
                        "id": "p1",
                        "paneIndex": 0,
                        "paneNumber": 1,
                        "terminalId": "terminal-p1",
                        "view": { "type": "TerminalView" },
                        "x": 0,
                        "y": 0,
                        "w": 1,
                        "h": 1
                    },
                    {
                        "id": "p2",
                        "paneIndex": 1,
                        "paneNumber": 2,
                        "terminalId": null,
                        "view": { "type": "MemoView" },
                        "x": 0,
                        "y": 0,
                        "w": 1,
                        "h": 1
                    }
                ]
            }
        });
        let docks_data = json!({
            "docks": [
                {
                    "position": "left",
                    "visible": true,
                    "activeView": "WorkspaceSelectorView",
                    "views": ["WorkspaceSelectorView"],
                    "size": 240,
                    "panes": [
                        { "id": "dp1", "view": { "type": "TerminalView" }, "x": 0, "y": 0, "w": 0.5, "h": 1 },
                        { "id": "dp2", "view": { "type": "MemoView" }, "x": 0.5, "y": 0, "w": 0.5, "h": 1 }
                    ]
                }
            ]
        });
        let terminal_instances_data = json!({
            "instances": [
                {
                    "id": "terminal-p1",
                    "workspaceId": "ws-1",
                    "label": "PowerShell",
                    "title": "frontend title",
                    "paneIndex": 0,
                    "paneNumber": 1,
                    "activity": { "type": "shell" },
                    "selectorStatus": { "icon": "✓", "color": "var(--green)" },
                    "selectorDisplay": {
                        "environment": "PS",
                        "activity": { "label": "shell", "color": "var(--text-secondary)" },
                        "cwd": "~/Project"
                    },
                    "isFocused": true
                },
                {
                    "id": "terminal-dp1",
                    "workspaceId": "ws-1",
                    "label": "Dock shell",
                    "activity": { "type": "running" },
                    "isFocused": false
                }
            ]
        });
        let terminals = vec![
            terminal("terminal-p1", "backend title"),
            terminal("terminal-dp1", "dock backend"),
        ];
        let keybindings = vec![Keybinding {
            keys: "Ctrl+J".into(),
            command: "composer.remote.send".into(),
        }];

        let payload = build_remote_navigation_payload(
            &workspaces_data,
            &active_workspace_data,
            &docks_data,
            &terminal_instances_data,
            &json!({
                "notifications": [
                    {
                        "id": "dock-unread",
                        "terminalId": "terminal-dp1",
                        "workspaceId": "ws-1",
                        "message": "dock waiting",
                        "level": "info",
                        "createdAt": 5,
                        "readAt": null
                    }
                ]
            }),
            &json!({
                "hiddenWorkspaceIds": [],
                "hiddenPaneIds": [],
                "focusedDock": "left",
                "focusedDockPaneId": "dp1"
            }),
            RemoteNavigationHostState {
                terminals: &terminals,
                codex_transcript_scroll_enabled: false,
                url_link_activation: "chip",
                path_link_activation: "immediate",
                pane_link_enabled: true,
                keybindings: &keybindings,
                agent_commands: [
                    "claude --dangerously-skip-permissions",
                    "codex --yolo --no-daemon",
                    "grok --yolo",
                ],
            },
        );

        assert_eq!(payload["activeWorkspaceId"], "ws-1");
        assert_eq!(payload["codexTranscriptScrollEnabled"], false);
        assert_eq!(
            payload["agentCommands"],
            json!({
                "claude": { "command": "claude --dangerously-skip-permissions" },
                "codex": { "command": "codex --yolo --no-daemon" },
                "grok": { "command": "grok --yolo" },
            })
        );
        // ADR-0224: 두 키는 독립이므로 payload 도 따로 실린다.
        assert_eq!(payload["urlLinkActivation"], "chip");
        assert_eq!(payload["pathLinkActivation"], "immediate");
        assert_eq!(payload["paneLinkEnabled"], true);
        // ADR-0269: Remote 단축키는 PC 재정의를 그대로 받는다.
        assert_eq!(
            payload["keybindings"],
            json!([{ "keys": "Ctrl+J", "command": "composer.remote.send" }])
        );
        assert_eq!(payload["workspaces"][0]["terminalPaneCount"], 1);
        assert_eq!(payload["workspaces"][0]["liveTerminalCount"], 1);
        assert_eq!(
            payload["activeWorkspace"]["panes"][0]["title"],
            "frontend title"
        );
        assert_eq!(payload["activeWorkspace"]["panes"][0]["terminalLive"], true);
        assert_eq!(
            payload["activeWorkspace"]["panes"][1]["viewType"],
            "MemoView"
        );
        assert_eq!(
            payload["docks"][0]["panes"][0]["terminalId"],
            "terminal-dp1"
        );
        assert_eq!(payload["docks"][0]["panes"][0]["workspaceId"], Value::Null);
        assert_eq!(
            payload["docks"][0]["panes"][0]["activity"]["type"],
            "running"
        );
        assert_eq!(payload["docks"][0]["panes"][0]["unreadCount"], 1);
        assert_eq!(payload["docks"][0]["panes"][0]["isFocused"], true);
        assert_eq!(payload["docks"][0]["panes"][1]["viewType"], "MemoView");
        assert_eq!(payload["docks"][0]["panes"][1]["unreadCount"], 0);
        assert_eq!(
            payload["terminals"][0]["appearance"]["fontFamily"],
            "Cascadia Mono"
        );
        assert_eq!(payload["terminals"][0]["paneNumber"], 1);
        assert_eq!(payload["terminals"][0]["selectorStatus"]["icon"], "✓");
        assert_eq!(
            payload["activeWorkspace"]["panes"][0]["selectorDisplay"]["environment"],
            "PS"
        );
    }

    #[test]
    fn navigation_payload_keeps_inactive_panes_and_desktop_selector_status_summary() {
        let workspaces_data = json!({
            "activeWorkspaceId": "ws-1",
            "workspaces": [
                {
                    "id": "ws-1",
                    "name": "Main",
                    "panes": []
                },
                {
                    "id": "ws-2",
                    "name": "Background",
                    "selectorSummary": {
                        "branch": "feature/remote-parity",
                        "cwd": "/work/laymux",
                        "terminalCount": 1,
                        "lastCommand": {
                            "command": "cargo test",
                            "timestamp": 42,
                            "status": { "icon": "✓", "color": "var(--green)" }
                        },
                        "latestNotification": null
                    },
                    "panes": [
                        {
                            "id": "p2",
                            "paneIndex": 0,
                            "paneNumber": 1,
                            "terminalId": "terminal-p2",
                            "view": { "type": "TerminalView" },
                            "x": 0,
                            "y": 0,
                            "w": 1,
                            "h": 1
                        }
                    ]
                }
            ]
        });
        let terminal_instances_data = json!({
            "instances": [
                {
                    "id": "terminal-p2",
                    "workspaceId": "ws-2",
                    "label": "WSL",
                    "lastCommand": "cargo test",
                    "lastExitCode": 0,
                    "lastCommandAt": 42,
                    "selectorStatus": { "icon": "✓", "color": "var(--green)" },
                    "selectorDisplay": {
                        "environment": "WSL",
                        "activity": { "label": "shell", "color": "var(--text-secondary)" },
                        "cwd": "~/laymux"
                    }
                }
            ]
        });

        let payload = build_remote_navigation_payload(
            &workspaces_data,
            &json!({ "workspace": { "id": "ws-1", "name": "Main", "panes": [] } }),
            &json!({ "docks": [] }),
            &terminal_instances_data,
            &json!({ "notifications": [] }),
            &json!({
                "hiddenWorkspaceIds": [],
                "hiddenPaneIds": [],
                "workspaceSelector": {
                    "display": {
                        "minimap": false,
                        "environment": true,
                        "activity": false,
                        "path": true,
                        "result": true
                    }
                }
            }),
            host_state(&[]),
        );

        assert_eq!(
            payload["workspaces"][1]["panes"].as_array().unwrap().len(),
            1
        );
        assert_eq!(
            payload["workspaces"][1]["panes"][0]["selectorStatus"]["icon"],
            "✓"
        );
        assert_eq!(
            payload["workspaces"][1]["panes"][0]["selectorDisplay"]["cwd"],
            "~/laymux"
        );
        assert_eq!(
            payload["workspaces"][1]["selectorSummary"]["lastCommand"]["command"],
            "cargo test"
        );
        assert_eq!(payload["workspaceSelector"]["display"]["minimap"], false);
    }

    #[test]
    fn navigation_payload_orders_workspace_panes_by_spatial_number() {
        let workspaces_data = json!({
            "activeWorkspaceId": "ws-1",
            "workspaces": [
                {
                    "id": "ws-1",
                    "name": "Main",
                    "panes": [
                        { "id": "top-left", "view": { "type": "MemoView" }, "x": 0, "y": 0, "w": 0.5, "h": 0.5 },
                        { "id": "bottom-left", "view": { "type": "MemoView" }, "x": 0, "y": 0.5, "w": 0.5, "h": 0.5 },
                        { "id": "right", "view": { "type": "MemoView" }, "x": 0.5, "y": 0, "w": 0.5, "h": 1 }
                    ]
                }
            ]
        });
        let active_workspace_data = json!({
            "workspace": {
                "id": "ws-1",
                "name": "Main",
                "focusedPaneIndex": 1,
                "focusedPaneNumber": 3,
                "panes": [
                    { "id": "top-left", "paneIndex": 0, "paneNumber": 1, "view": { "type": "MemoView" }, "x": 0, "y": 0, "w": 0.5, "h": 0.5 },
                    { "id": "bottom-left", "paneIndex": 1, "paneNumber": 3, "view": { "type": "MemoView" }, "x": 0, "y": 0.5, "w": 0.5, "h": 0.5 },
                    { "id": "right", "paneIndex": 2, "paneNumber": 2, "view": { "type": "MemoView" }, "x": 0.5, "y": 0, "w": 0.5, "h": 1 }
                ]
            }
        });

        let payload = build_remote_navigation_payload(
            &workspaces_data,
            &active_workspace_data,
            &json!({ "docks": [] }),
            &json!({ "instances": [] }),
            &json!({ "notifications": [] }),
            &json!({ "hiddenWorkspaceIds": [], "hiddenPaneIds": [] }),
            host_state(&[]),
        );

        assert_eq!(
            payload["workspaces"][0]["panes"],
            payload["activeWorkspace"]["panes"]
        );
        for panes in [
            payload["workspaces"][0]["panes"].as_array().unwrap(),
            payload["activeWorkspace"]["panes"].as_array().unwrap(),
        ] {
            let pane_numbers = panes
                .iter()
                .map(|pane| pane["paneNumber"].as_u64().unwrap())
                .collect::<Vec<_>>();
            let pane_indices = panes
                .iter()
                .map(|pane| pane["paneIndex"].as_u64().unwrap())
                .collect::<Vec<_>>();

            assert_eq!(pane_numbers, vec![1, 2, 3]);
            assert_eq!(pane_indices, vec![0, 2, 1]);
        }
    }

    #[test]
    fn navigation_payload_keeps_non_terminal_view_summary_without_live_session() {
        let workspaces_data = json!({
            "activeWorkspaceId": "ws-1",
            "workspaces": [
                {
                    "id": "ws-1",
                    "name": "Main",
                    "panes": [
                        { "id": "settings", "view": { "type": "SettingsView" } }
                    ]
                }
            ]
        });
        let active_workspace_data = json!({
            "workspace": {
                "id": "ws-1",
                "name": "Main",
                "panes": [
                    { "id": "settings", "paneIndex": 0, "paneNumber": 1, "view": { "type": "SettingsView" } }
                ]
            }
        });

        let payload = build_remote_navigation_payload(
            &workspaces_data,
            &active_workspace_data,
            &json!({ "docks": [] }),
            &json!({ "instances": [] }),
            &json!({
                "notifications": [
                    {
                        "id": "n1",
                        "terminalId": "terminal-other",
                        "workspaceId": "ws-1",
                        "message": "workspace unread",
                        "level": "info",
                        "createdAt": 1,
                        "readAt": null
                    }
                ]
            }),
            &json!({ "hiddenWorkspaceIds": [], "hiddenPaneIds": [] }),
            host_state(&[]),
        );

        assert_eq!(
            payload["activeWorkspace"]["panes"][0]["terminalId"],
            Value::Null
        );
        assert_eq!(
            payload["activeWorkspace"]["panes"][0]["terminalLive"],
            false
        );
        assert_eq!(payload["activeWorkspace"]["panes"][0]["title"], "Settings");
        assert_eq!(payload["workspaces"][0]["unreadCount"], 1);
        assert_eq!(payload["activeWorkspace"]["panes"][0]["unreadCount"], 0);
    }

    #[test]
    fn view_label_names_every_usage_view() {
        // A view type missing from this map falls through to "Empty", which reads
        // to the user as an empty pane rather than an unlabeled one.
        assert_eq!(view_label("UsageView"), "Claude Usage");
        assert_eq!(view_label("CodexUsageView"), "Codex Usage");
        assert_eq!(view_label("SomeFutureView"), "Empty");
    }

    #[test]
    fn navigation_payload_collapses_hidden_state_and_counts_unread_notifications() {
        let workspaces_data = json!({
            "activeWorkspaceId": "ws-1",
            "workspaces": [
                {
                    "id": "ws-1",
                    "name": "Main",
                    "panes": [
                        { "id": "p1", "view": { "type": "TerminalView" } },
                        { "id": "p2", "view": { "type": "TerminalView" } }
                    ]
                },
                {
                    "id": "ws-hidden",
                    "name": "Hidden",
                    "panes": [
                        { "id": "p3", "view": { "type": "TerminalView" } }
                    ]
                },
                { "id": "ws-visible", "name": "Visible", "panes": [] }
            ]
        });
        let active_workspace_data = json!({
            "workspace": {
                "id": "ws-1",
                "name": "Main",
                "panes": [
                    { "id": "p1", "view": { "type": "TerminalView" } },
                    { "id": "p2", "view": { "type": "TerminalView" } }
                ]
            }
        });
        let notifications = json!({
            "notifications": [
                {
                    "id": "n1",
                    "terminalId": "terminal-p1",
                    "workspaceId": "ws-1",
                    "message": "waiting",
                    "level": "info",
                    "createdAt": 1,
                    "readAt": null
                },
                {
                    "id": "n2",
                    "terminalId": "terminal-p3",
                    "workspaceId": "ws-hidden",
                    "message": "old",
                    "level": "info",
                    "createdAt": 2,
                    "readAt": null
                },
                {
                    "id": "n3",
                    "terminalId": "terminal-p2",
                    "workspaceId": "ws-1",
                    "message": "read",
                    "level": "info",
                    "createdAt": 3,
                    "readAt": 4
                }
            ]
        });
        let ui_state = json!({
            "hiddenWorkspaceIds": ["ws-hidden"],
            "hiddenPaneIds": ["p2"]
        });

        let payload = build_remote_navigation_payload(
            &workspaces_data,
            &active_workspace_data,
            &json!({ "docks": [] }),
            &json!({ "instances": [] }),
            &notifications,
            &ui_state,
            host_state(&[]),
        );

        let workspace_ids = payload["workspaces"]
            .as_array()
            .unwrap()
            .iter()
            .map(|workspace| workspace["id"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(workspace_ids, vec!["ws-1", "ws-hidden", "ws-visible"]);
        assert_eq!(payload["workspaces"][0]["unreadCount"], 1);
        assert_eq!(payload["workspaces"][1]["hidden"], true);
        assert_eq!(payload["workspaces"][1]["collapsed"], true);
        assert_eq!(
            payload["workspaces"][1]["panes"].as_array().unwrap().len(),
            1
        );
        assert_eq!(payload["unreadNotificationCount"], 2);

        let pane_ids = payload["activeWorkspace"]["panes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|pane| pane["id"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(pane_ids, vec!["p1", "p2"]);
        assert_eq!(payload["activeWorkspace"]["panes"][0]["unreadCount"], 1);
        assert_eq!(payload["activeWorkspace"]["panes"][1]["hidden"], true);
        assert_eq!(payload["activeWorkspace"]["panes"][1]["collapsed"], true);

        let notification_ids = payload["notifications"]
            .as_array()
            .unwrap()
            .iter()
            .map(|notification| notification["id"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(notification_ids, vec!["n2", "n1", "n3"]);
        assert_eq!(payload["notifications"][0]["workspaceName"], "Hidden");
        assert_eq!(payload["notifications"][0]["isRead"], false);
        assert_eq!(payload["notifications"][2]["isRead"], true);
    }

    #[test]
    fn navigation_payload_includes_notification_list_with_desktop_order_and_targets() {
        let workspaces_data = json!({
            "activeWorkspaceId": "ws-a",
            "workspaces": [
                { "id": "ws-a", "name": "Alpha", "panes": [] },
                { "id": "ws-b", "name": "Beta", "panes": [] }
            ]
        });
        let active_workspace_data = json!({
            "workspace": { "id": "ws-a", "name": "Alpha", "panes": [] }
        });
        let terminal_instances_data = json!({
            "instances": [
                { "id": "terminal-a", "workspaceId": "ws-a", "label": "Shell A" }
            ]
        });
        let notifications = json!({
            "notifications": [
                {
                    "id": "read-old",
                    "terminalId": "terminal-a",
                    "workspaceId": "ws-a",
                    "message": "old read",
                    "level": "info",
                    "createdAt": 100,
                    "readAt": 101
                },
                {
                    "id": "unread-old",
                    "terminalId": "terminal-a",
                    "workspaceId": "ws-a",
                    "message": "old unread",
                    "level": "warning",
                    "createdAt": 200,
                    "readAt": null
                },
                {
                    "id": "unread-new",
                    "terminalId": "terminal-b",
                    "workspaceId": "ws-b",
                    "message": "new unread",
                    "level": "error",
                    "createdAt": 300,
                    "readAt": null,
                    "requiresAction": true
                },
                {
                    "id": "read-new",
                    "message": "global read",
                    "level": "success",
                    "createdAt": 400,
                    "readAt": 401
                }
            ]
        });

        let payload = build_remote_navigation_payload(
            &workspaces_data,
            &active_workspace_data,
            &json!({ "docks": [] }),
            &terminal_instances_data,
            &notifications,
            &json!({ "hiddenWorkspaceIds": [], "hiddenPaneIds": [] }),
            host_state(&[terminal("terminal-b", "Backend B")]),
        );

        let notification_ids = payload["notifications"]
            .as_array()
            .unwrap()
            .iter()
            .map(|notification| notification["id"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(
            notification_ids,
            vec!["unread-new", "unread-old", "read-new", "read-old"]
        );
        assert_eq!(payload["notifications"][0]["workspaceId"], "ws-b");
        assert_eq!(payload["notifications"][0]["workspaceName"], "Beta");
        assert_eq!(payload["notifications"][0]["terminalId"], "terminal-b");
        assert_eq!(payload["notifications"][0]["terminalLabel"], "Backend B");
        assert_eq!(payload["notifications"][0]["title"], "Backend B");
        assert_eq!(payload["notifications"][0]["requiresAction"], true);
        assert_eq!(payload["notifications"][1]["terminalLabel"], "Shell A");
        assert_eq!(payload["notifications"][2]["workspaceId"], Value::Null);
        assert_eq!(payload["notifications"][2]["terminalId"], Value::Null);
        assert_eq!(payload["notifications"][2]["isRead"], true);
    }

    #[test]
    fn navigation_payload_matches_workspace_selector_ordering() {
        let base_workspaces = json!([
            { "id": "ws-a", "name": "A", "panes": [] },
            { "id": "ws-b", "name": "B", "panes": [] },
            { "id": "ws-c", "name": "C", "panes": [] }
        ]);
        let active_workspace_data = json!({ "workspace": null });
        let notifications = json!({
            "notifications": [
                { "id": "n1", "workspaceId": "ws-c", "terminalId": "terminal-c", "createdAt": 100, "readAt": null },
                { "id": "n2", "workspaceId": "ws-a", "terminalId": "terminal-a", "createdAt": 200, "readAt": null }
            ]
        });

        let manual_payload = build_remote_navigation_payload(
            &json!({
                "activeWorkspaceId": "ws-a",
                "workspaceDisplayOrder": ["ws-c", "ws-a", "ws-b"],
                "workspaces": base_workspaces
            }),
            &active_workspace_data,
            &json!({ "docks": [] }),
            &json!({ "instances": [] }),
            &notifications,
            &json!({
                "hiddenWorkspaceIds": [],
                "hiddenPaneIds": [],
                "workspaceSelector": { "sortOrder": "manual" }
            }),
            host_state(&[]),
        );
        let manual_ids = manual_payload["workspaces"]
            .as_array()
            .unwrap()
            .iter()
            .map(|workspace| workspace["id"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(manual_ids, vec!["ws-c", "ws-a", "ws-b"]);

        let notification_payload = build_remote_navigation_payload(
            &json!({
                "activeWorkspaceId": "ws-a",
                "workspaceDisplayOrder": ["ws-c", "ws-a", "ws-b"],
                "workspaces": [
                    { "id": "ws-a", "name": "A", "panes": [] },
                    { "id": "ws-b", "name": "B", "panes": [] },
                    { "id": "ws-c", "name": "C", "panes": [] }
                ]
            }),
            &active_workspace_data,
            &json!({ "docks": [] }),
            &json!({ "instances": [] }),
            &notifications,
            &json!({
                "hiddenWorkspaceIds": [],
                "hiddenPaneIds": [],
                "workspaceSelector": { "sortOrder": "notification" }
            }),
            host_state(&[]),
        );
        let notification_ids = notification_payload["workspaces"]
            .as_array()
            .unwrap()
            .iter()
            .map(|workspace| workspace["id"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(notification_ids, vec!["ws-a", "ws-c", "ws-b"]);
    }

    #[test]
    fn navigation_excludes_closing_workspaces_and_shares_undo_deadlines() {
        let pending = json!([{ "id": "ws-b", "name": "B", "expiresAt": 123456 }]);
        let payload = build_remote_navigation_payload(
            &json!({ "activeWorkspaceId": "ws-a", "pendingWorkspaceCloses": pending, "workspaceCloseServerTime": 123000,
                "workspaces": [
                    { "id": "ws-a", "name": "A", "panes": [] },
                    { "id": "ws-b", "name": "B", "panes": [] }
                ] }),
            &json!({ "workspace": null }),
            &json!({ "docks": [] }),
            &json!({ "instances": [] }),
            &json!({ "notifications": [] }),
            &json!({}),
            host_state(&[]),
        );
        assert_eq!(payload["workspaces"].as_array().unwrap().len(), 1);
        assert_eq!(payload["workspaces"][0]["id"], "ws-a");
        assert_eq!(payload["pendingWorkspaceCloses"], pending);
        assert_eq!(payload["workspaceCloseServerTime"], 123000);
    }
}
