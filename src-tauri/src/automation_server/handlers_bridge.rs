use axum::extract::{Path, Query, State as AxumState};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::Json;
use tauri::Emitter;

use super::helpers::{bridge_request, err_json, BridgeOrigin};
use super::settings_bridge::{apply_profile_patch, apply_settings_patch};
use super::types::*;
use super::ServerState;
use crate::constants::EVENT_WORKSPACE_STATE_CHANGED;

/// Broadcast `workspace-state-changed` so the MCP resource bridge (and any
/// other listeners) treat `workspace://active` / `workspace://list` as dirty.
/// Failures to emit are logged but never propagate back to the HTTP caller;
/// an emit failure after a successful bridge action would be misleading.
pub(crate) fn emit_workspace_state_changed(
    state: &ServerState,
    source: &str,
    detail: serde_json::Value,
) {
    let payload = serde_json::json!({ "source": source, "detail": detail });
    if let Err(e) = state
        .app_handle
        .emit(EVENT_WORKSPACE_STATE_CHANGED, payload)
    {
        tracing::warn!(
            error = %e,
            source,
            "failed to emit workspace-state-changed after bridge action"
        );
    }
}

// -- Workspace endpoints --

pub async fn workspaces_request_close(
    AxumState(state): AxumState<ServerState>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    workspace_close_action(&state, id, "requestClose").await
}

pub async fn workspaces_restore_close(
    AxumState(state): AxumState<ServerState>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    workspace_close_action(&state, id, "restoreClose").await
}

async fn workspace_close_action(
    state: &ServerState,
    id: String,
    action: &str,
) -> impl IntoResponse {
    match bridge_request(
        state,
        "action",
        "workspaces",
        action,
        serde_json::json!({ "id": id }),
    )
    .await
    {
        Ok(data) => {
            emit_workspace_state_changed(state, action, serde_json::json!({ "id": id }));
            (StatusCode::OK, Json(data))
        }
        Err(error) => error,
    }
}

pub async fn workspaces_list(AxumState(state): AxumState<ServerState>) -> impl IntoResponse {
    match bridge_request(&state, "query", "workspaces", "list", serde_json::json!({})).await {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn workspaces_get_active(AxumState(state): AxumState<ServerState>) -> impl IntoResponse {
    match bridge_request(
        &state,
        "query",
        "workspaces",
        "getActive",
        serde_json::json!({}),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn workspaces_switch_active(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<SwitchWorkspaceBody>,
) -> impl IntoResponse {
    match bridge_request(
        &state,
        "action",
        "workspaces",
        "switchActive",
        serde_json::json!({ "id": body.id }),
    )
    .await
    {
        Ok(data) => {
            emit_workspace_state_changed(
                &state,
                "workspaces.switchActive",
                serde_json::json!({ "id": body.id }),
            );
            (StatusCode::OK, Json(data))
        }
        Err(e) => e,
    }
}

pub async fn workspaces_create(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<CreateWorkspaceBody>,
) -> impl IntoResponse {
    match bridge_request(
        &state,
        "action",
        "workspaces",
        "add",
        serde_json::json!({ "name": body.name, "layoutId": body.layout_id }),
    )
    .await
    {
        Ok(data) => {
            emit_workspace_state_changed(
                &state,
                "workspaces.add",
                serde_json::json!({ "name": body.name, "layoutId": body.layout_id }),
            );
            (StatusCode::CREATED, Json(data))
        }
        Err(e) => e,
    }
}

/// Broadcast Ctrl+L to every TerminalView pane of a workspace (issue #726, ADR-0113/0137).
///
/// The frontend owns the write; this route only forwards the workspace id and
/// returns the per-terminal outcome so a caller can see which panes were
/// skipped.
pub async fn workspaces_clear(
    AxumState(state): AxumState<ServerState>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match bridge_request(
        &state,
        "action",
        "workspaces",
        "clear",
        serde_json::json!({ "id": id }),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

/// Clear one grid or dock terminal pane by its globally unique pane id (ADR-0158).
pub async fn panes_clear(
    AxumState(state): AxumState<ServerState>,
    Path(pane_id): Path<String>,
) -> impl IntoResponse {
    match bridge_request(
        &state,
        "action",
        "panes",
        "clear",
        serde_json::json!({ "paneId": pane_id }),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn workspaces_rename(
    AxumState(state): AxumState<ServerState>,
    Path(id): Path<String>,
    Json(body): Json<RenameWorkspaceBody>,
) -> impl IntoResponse {
    match bridge_request(
        &state,
        "action",
        "workspaces",
        "rename",
        serde_json::json!({ "id": id, "name": body.name }),
    )
    .await
    {
        Ok(data) => {
            emit_workspace_state_changed(
                &state,
                "workspaces.rename",
                serde_json::json!({ "id": id, "name": body.name }),
            );
            (StatusCode::OK, Json(data))
        }
        Err(e) => e,
    }
}

pub async fn workspaces_delete(
    AxumState(state): AxumState<ServerState>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match bridge_request(
        &state,
        "action",
        "workspaces",
        "remove",
        serde_json::json!({ "id": id }),
    )
    .await
    {
        Ok(data) => {
            emit_workspace_state_changed(
                &state,
                "workspaces.remove",
                serde_json::json!({ "id": id }),
            );
            (StatusCode::OK, Json(data))
        }
        Err(e) => e,
    }
}

pub async fn workspaces_reorder(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<serde_json::Value>,
) -> impl IntoResponse {
    let from_id = body.get("fromId").and_then(|v| v.as_str()).unwrap_or("");
    let to_id = body.get("toId").and_then(|v| v.as_str()).unwrap_or("");
    let position = body
        .get("position")
        .and_then(|v| v.as_str())
        .unwrap_or("top");
    match bridge_request(
        &state,
        "action",
        "workspaces",
        "reorder",
        serde_json::json!({ "fromId": from_id, "toId": to_id, "position": position }),
    )
    .await
    {
        Ok(data) => {
            emit_workspace_state_changed(
                &state,
                "workspaces.reorder",
                serde_json::json!({ "fromId": from_id, "toId": to_id, "position": position }),
            );
            (StatusCode::OK, Json(data))
        }
        Err(e) => e,
    }
}

pub async fn layouts_export(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<ExportLayoutBody>,
) -> impl IntoResponse {
    let name = body.name.as_deref().unwrap_or("");
    let layout_id = body.layout_id.as_deref().unwrap_or("");
    if layout_id.is_empty() && name.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(
                serde_json::json!({"error": "either 'name' (to create new) or 'layoutId' (to overwrite) is required"}),
            ),
        );
    }
    let (action, params) = if !layout_id.is_empty() {
        ("exportTo", serde_json::json!({ "layoutId": layout_id }))
    } else {
        ("exportNew", serde_json::json!({ "name": name }))
    };
    match bridge_request(&state, "action", "layouts", action, params).await {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

// -- Grid endpoints --

pub async fn grid_get_state(
    AxumState(state): AxumState<ServerState>,
    Query(query): Query<WorkspaceScopeQuery>,
) -> impl IntoResponse {
    match bridge_request(
        &state,
        "query",
        "grid",
        "getState",
        serde_json::json!({"workspaceId": query.workspace_id}),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn grid_set_edit_mode(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<EditModeBody>,
) -> impl IntoResponse {
    match bridge_request(
        &state,
        "action",
        "grid",
        "setEditMode",
        serde_json::json!({ "enabled": body.enabled }),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn grid_focus_pane(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<FocusPaneBody>,
) -> impl IntoResponse {
    match bridge_request(
        &state,
        "action",
        "grid",
        "focusPane",
        serde_json::json!({ "index": body.pane_index, "paneId": body.pane_id, "workspaceId": body.workspace_id }),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn grid_simulate_hover(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<SimulateHoverBody>,
) -> impl IntoResponse {
    match bridge_request(
        &state,
        "action",
        "grid",
        "simulateHover",
        serde_json::json!({ "index": body.index }),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

// -- Pane endpoints --

pub async fn panes_split(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<SplitPaneBody>,
) -> impl IntoResponse {
    let mut params = serde_json::json!({ "paneIndex": body.pane_index, "paneId": body.pane_id, "workspaceId": body.workspace_id, "direction": body.direction });
    if let Some(profile) = body.profile {
        params["profile"] = serde_json::Value::String(profile);
    }
    if let Some(cwd) = body.cwd {
        params["cwd"] = serde_json::Value::String(cwd);
    }

    match bridge_request(&state, "action", "panes", "split", params).await {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

/// Stack a new layer on a slot (ADR-0297). Mirrors `panes_split`.
pub async fn panes_stack(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<StackPaneBody>,
) -> impl IntoResponse {
    let mut params = serde_json::json!({ "paneIndex": body.pane_index, "paneId": body.pane_id, "workspaceId": body.workspace_id });
    if let Some(view_type) = body.view_type {
        params["viewType"] = serde_json::Value::String(view_type);
    }
    if let Some(profile) = body.profile {
        params["profile"] = serde_json::Value::String(profile);
    }
    if let Some(cwd) = body.cwd {
        params["cwd"] = serde_json::Value::String(cwd);
    }

    match bridge_request(&state, "action", "panes", "stack", params).await {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

/// Show one stacked layer, by layer id or terminal id (ADR-0297).
pub async fn panes_activate_layer(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<ActivateLayerBody>,
) -> impl IntoResponse {
    if body.layer_id.is_none() == body.terminal_id.is_none() {
        return (
            StatusCode::BAD_REQUEST,
            Json(err_json(
                "exactly one of 'layerId' or 'terminalId' is required",
            )),
        );
    }
    let mut params = serde_json::json!({});
    if let Some(layer_id) = body.layer_id {
        params["layerId"] = serde_json::Value::String(layer_id);
    }
    if let Some(terminal_id) = body.terminal_id {
        params["terminalId"] = serde_json::Value::String(terminal_id);
    }

    match bridge_request(&state, "action", "panes", "activateLayer", params).await {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

/// Layer id or terminal id, exactly one — shared by the layer endpoints.
fn layer_target_params(
    layer_id: Option<String>,
    terminal_id: Option<String>,
) -> Result<serde_json::Value, (StatusCode, Json<serde_json::Value>)> {
    match (layer_id, terminal_id) {
        (Some(layer_id), None) => Ok(serde_json::json!({ "layerId": layer_id })),
        (None, Some(terminal_id)) => Ok(serde_json::json!({ "terminalId": terminal_id })),
        _ => Err((
            StatusCode::BAD_REQUEST,
            Json(err_json(
                "exactly one of 'layerId' or 'terminalId' is required",
            )),
        )),
    }
}

/// Move a layer onto a slot of its owning workspace (ADR-0298).
pub async fn panes_move_layer(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<MoveLayerBody>,
) -> impl IntoResponse {
    let mut params = match layer_target_params(body.layer_id, body.terminal_id) {
        Ok(params) => params,
        Err(e) => return e,
    };
    params["targetPaneIndex"] = serde_json::json!(body.target_pane_index);
    if let Some(index) = body.index {
        params["index"] = serde_json::json!(index);
    }
    params["workspaceId"] = serde_json::json!(body.workspace_id);
    match bridge_request(&state, "action", "panes", "moveLayer", params).await {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

/// Pull a stacked layer out into its own split slot (ADR-0298).
pub async fn panes_extract_layer(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<ExtractLayerBody>,
) -> impl IntoResponse {
    if body.direction != "horizontal" && body.direction != "vertical" {
        return (
            StatusCode::BAD_REQUEST,
            Json(err_json("'direction' must be 'horizontal' or 'vertical'")),
        );
    }
    let mut params = match layer_target_params(body.layer_id, body.terminal_id) {
        Ok(params) => params,
        Err(e) => return e,
    };
    params["direction"] = serde_json::Value::String(body.direction);
    params["workspaceId"] = serde_json::json!(body.workspace_id);
    match bridge_request(&state, "action", "panes", "extractLayer", params).await {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

/// Stack a whole slot onto another slot (ADR-0298).
pub async fn panes_merge(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<MergePanesBody>,
) -> impl IntoResponse {
    let params = serde_json::json!({
        "workspaceId": body.workspace_id,
        "sourceIndex": body.source_index,
        "targetIndex": body.target_index,
    });
    match bridge_request(&state, "action", "panes", "merge", params).await {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

/// Carry a whole slot to another workspace (ADR-0298).
pub async fn panes_move_to_workspace(
    AxumState(state): AxumState<ServerState>,
    Path(index): Path<usize>,
    Json(body): Json<MovePaneToWorkspaceBody>,
) -> impl IntoResponse {
    let params = serde_json::json!({ "paneIndex": index, "paneId": body.pane_id, "sourceWorkspaceId": body.source_workspace_id, "workspaceId": body.workspace_id, "placement": body.placement, "layerId": body.layer_id });
    match bridge_request(&state, "action", "panes", "moveToWorkspace", params).await {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn panes_remove(
    AxumState(state): AxumState<ServerState>,
    Path(index): Path<usize>,
    Query(query): Query<RemovePaneQuery>,
) -> impl IntoResponse {
    let mut params = serde_json::json!({ "paneIndex": index, "paneId": query.pane_id, "workspaceId": query.workspace_id });
    if let Some(layer_id) = query.layer_id {
        params["layerId"] = serde_json::Value::String(layer_id);
    }
    match bridge_request(&state, "action", "panes", "remove", params).await {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

/// Resize a pane by a width/height delta (fraction of the grid). Used to
/// drive fine-grained, drag-like resize sequences for reflow verification
/// (issue #285). Body: { "dw": <f64>, "dh": <f64> } — either optional.
pub async fn panes_resize(
    AxumState(state): AxumState<ServerState>,
    Path(index): Path<usize>,
    Json(body): Json<serde_json::Value>,
) -> impl IntoResponse {
    let mut delta = serde_json::json!({});
    if let Some(dw) = body.get("dw").and_then(|v| v.as_f64()) {
        delta["w"] = serde_json::json!(dw);
    }
    if let Some(dh) = body.get("dh").and_then(|v| v.as_f64()) {
        delta["h"] = serde_json::json!(dh);
    }
    if delta.as_object().map(|o| o.is_empty()).unwrap_or(true) {
        return (
            StatusCode::BAD_REQUEST,
            Json(err_json(
                "at least one of 'dw' or 'dh' (number) is required",
            )),
        );
    }
    match bridge_request(
        &state,
        "action",
        "panes",
        "resize",
        serde_json::json!({ "paneIndex": index, "paneId": body.get("paneId"), "workspaceId": body.get("workspaceId"), "delta": delta }),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn panes_set_view(
    AxumState(state): AxumState<ServerState>,
    Path(index): Path<usize>,
    Json(body): Json<SetViewBody>,
) -> impl IntoResponse {
    let mut view_config = body.extra;
    view_config.insert("type".into(), serde_json::Value::String(body.view_type));

    match bridge_request(
        &state,
        "action",
        "panes",
        "setView",
        serde_json::json!({ "paneIndex": index, "paneId": body.pane_id, "workspaceId": body.workspace_id, "view": view_config }),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

// -- Dock endpoints --

pub async fn docks_list(AxumState(state): AxumState<ServerState>) -> impl IntoResponse {
    match bridge_request(&state, "query", "docks", "list", serde_json::json!({})).await {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn docks_set_active_view(
    AxumState(state): AxumState<ServerState>,
    Path(position): Path<String>,
    Json(body): Json<SetDockViewBody>,
) -> impl IntoResponse {
    match bridge_request(
        &state,
        "action",
        "docks",
        "setActiveView",
        serde_json::json!({ "position": position, "view": body.view }),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn docks_toggle_layout_mode(
    AxumState(state): AxumState<ServerState>,
) -> impl IntoResponse {
    match bridge_request(
        &state,
        "action",
        "docks",
        "toggleLayoutMode",
        serde_json::json!({}),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn docks_toggle_visible(
    AxumState(state): AxumState<ServerState>,
    Path(position): Path<String>,
) -> impl IntoResponse {
    match bridge_request(
        &state,
        "action",
        "docks",
        "toggleVisible",
        serde_json::json!({ "position": position }),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn docks_set_size(
    AxumState(state): AxumState<ServerState>,
    Path(position): Path<String>,
    Json(body): Json<serde_json::Value>,
) -> impl IntoResponse {
    let size = body.get("size").and_then(|v| v.as_f64()).unwrap_or(240.0);
    match bridge_request(
        &state,
        "action",
        "docks",
        "setSize",
        serde_json::json!({ "position": position, "size": size }),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn docks_set_views(
    AxumState(state): AxumState<ServerState>,
    Path(position): Path<String>,
    Json(body): Json<serde_json::Value>,
) -> impl IntoResponse {
    let views = body.get("views").cloned().unwrap_or(serde_json::json!([]));
    match bridge_request(
        &state,
        "action",
        "docks",
        "setViews",
        serde_json::json!({ "position": position, "views": views }),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn docks_split_pane(
    AxumState(state): AxumState<ServerState>,
    Path(position): Path<String>,
    Json(body): Json<serde_json::Value>,
) -> impl IntoResponse {
    let pane_id = body
        .get("paneId")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    match bridge_request(
        &state,
        "action",
        "docks",
        "splitPane",
        serde_json::json!({ "position": position, "paneId": pane_id }),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn docks_remove_pane(
    AxumState(state): AxumState<ServerState>,
    Path((position, pane_id)): Path<(String, String)>,
) -> impl IntoResponse {
    match bridge_request(
        &state,
        "action",
        "docks",
        "removeDockPane",
        serde_json::json!({ "position": position, "paneId": pane_id }),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn docks_set_pane_view(
    AxumState(state): AxumState<ServerState>,
    Path((position, pane_id)): Path<(String, String)>,
    Json(body): Json<serde_json::Value>,
) -> impl IntoResponse {
    let view = body
        .get("view")
        .cloned()
        .unwrap_or(serde_json::json!({"type": "EmptyView"}));
    match bridge_request(
        &state,
        "action",
        "docks",
        "setDockPaneView",
        serde_json::json!({ "position": position, "paneId": pane_id, "view": view }),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

// -- Notifications --

pub async fn notifications_list(AxumState(state): AxumState<ServerState>) -> impl IntoResponse {
    match bridge_request(
        &state,
        "query",
        "notifications",
        "list",
        serde_json::json!({}),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn notifications_add(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<AddNotificationBody>,
) -> impl IntoResponse {
    let mut params = serde_json::json!({
        "terminalId": body.terminal_id,
        "workspaceId": body.workspace_id,
        "message": body.message,
    });
    if let Some(level) = body.level {
        params["level"] = serde_json::Value::String(level);
    }
    match bridge_request(&state, "action", "notifications", "add", params).await {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn notifications_mark_read(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<MarkReadBody>,
) -> impl IntoResponse {
    match bridge_request(
        &state,
        "action",
        "notifications",
        "markRead",
        serde_json::json!({ "workspaceId": body.workspace_id }),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

/// DELETE /api/v1/notifications — clear notifications by IDs or before a
/// timestamp. Enforces that exactly one of `ids` or `before` is provided.
pub async fn notifications_clear(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<ClearNotificationsBody>,
) -> impl IntoResponse {
    let has_ids = body.ids.is_some();
    let has_before = body.before.is_some();
    if has_ids == has_before {
        return (
            StatusCode::BAD_REQUEST,
            Json(super::helpers::err_json(
                "Provide exactly one of 'ids' or 'before'",
            )),
        );
    }
    let ids_count = body.ids.as_ref().map(|v| v.len());
    let before = body.before;
    let read_only = body.read_only.unwrap_or(false);

    let mut params = serde_json::json!({});
    if let Some(ids) = body.ids {
        params["ids"] = serde_json::json!(ids);
    }
    if let Some(before) = body.before {
        params["before"] = serde_json::json!(before);
    }
    if let Some(read_only) = body.read_only {
        params["readOnly"] = serde_json::json!(read_only);
    }
    match bridge_request(&state, "action", "notifications", "clear", params).await {
        Ok(data) => {
            let cleared = data.get("cleared").and_then(|v| v.as_u64()).unwrap_or(0);
            tracing::info!(
                cleared,
                ids_count = ?ids_count,
                before = ?before,
                read_only,
                "notifications.clear (REST)"
            );
            (StatusCode::OK, Json(data))
        }
        Err(e) => e,
    }
}

pub async fn workspaces_get_summary(
    AxumState(state): AxumState<ServerState>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match bridge_request(
        &state,
        "query",
        "workspaces",
        "getSummary",
        serde_json::json!({ "id": id }),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn terminals_list(AxumState(state): AxumState<ServerState>) -> impl IntoResponse {
    match bridge_request(&state, "query", "terminals", "list", serde_json::json!({})).await {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn terminals_set_focus(
    AxumState(state): AxumState<ServerState>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match bridge_request(
        &state,
        "action",
        "terminals",
        "setFocus",
        serde_json::json!({ "id": id }),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

/// Dump xterm's reflowed line buffer (text + isWrapped) for a terminal.
/// Reflects xterm's own wrapping model after a resize — used to verify
/// ConPTY scrollback reflow on width changes (issue #285) without screenshots.
pub async fn terminal_buffer_dump(
    AxumState(state): AxumState<ServerState>,
    Path(id): Path<String>,
    Query(q): Query<BufferDumpQuery>,
) -> impl IntoResponse {
    let mut params = serde_json::json!({ "id": id });
    // Forward the line cap to the frontend (0 = whole buffer). Without this the
    // JS handler always falls back to its default, so `?limit=` was ignored.
    if let Some(limit) = q.limit {
        params["limit"] = serde_json::json!(limit);
    }
    match bridge_request(&state, "query", "terminals", "dumpBuffer", params).await {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

// -- Layouts --

pub async fn layouts_list(AxumState(state): AxumState<ServerState>) -> impl IntoResponse {
    match bridge_request(&state, "query", "layouts", "list", serde_json::json!({})).await {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

// -- UI actions --

pub async fn ui_toggle_settings(AxumState(state): AxumState<ServerState>) -> impl IntoResponse {
    match bridge_request(
        &state,
        "action",
        "ui",
        "toggleSettings",
        serde_json::json!({}),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn ui_remote_access(
    AxumState(state): AxumState<ServerState>,
    body: Option<Json<serde_json::Value>>,
) -> impl IntoResponse {
    let method = match body
        .as_ref()
        .and_then(|Json(value)| value.get("open"))
        .and_then(|value| value.as_bool())
    {
        Some(true) => "openRemoteAccess",
        Some(false) => "closeRemoteAccess",
        None => "toggleRemoteAccess",
    };

    match bridge_request(&state, "action", "ui", method, serde_json::json!({})).await {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn ui_navigate_settings(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<serde_json::Value>,
) -> impl IntoResponse {
    let section = body
        .get("section")
        .and_then(|v| v.as_str())
        .unwrap_or("startup");
    match bridge_request(
        &state,
        "action",
        "ui",
        "navigateSettings",
        serde_json::json!({ "section": section }),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

/// Dev-only keyboard injection for the autonomous verification loop: the
/// frontend dispatches a `keydown` at the focused element, so shortcuts travel
/// the real terminal pass-through → document handler path. Debug builds only.
/// Body: `{ "key": "ArrowRight", "ctrl"?: bool, "alt"?: bool, "shift"?: bool }`.
pub async fn ui_dispatch_key(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<serde_json::Value>,
) -> impl IntoResponse {
    if !cfg!(debug_assertions) {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": "dev-only key dispatch" })),
        );
    }
    if body
        .get("key")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .is_empty()
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(err_json("'key' is required and must be non-empty")),
        );
    }
    match bridge_request(&state, "action", "ui", "dispatchKey", body).await {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

/// Select an existing hook environment in the mounted Settings panel.
pub async fn ui_hook_environment(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<serde_json::Value>,
) -> impl IntoResponse {
    if !cfg!(debug_assertions) {
        return (
            StatusCode::FORBIDDEN,
            Json(err_json("dev-only hook environment selection")),
        );
    }
    match bridge_request(&state, "action", "ui", "selectHookEnvironment", body).await {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

/// Dev-only lifecycle preview and explicit desktop close confirmation controls.
pub async fn ui_lifecycle(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<serde_json::Value>,
) -> impl IntoResponse {
    if !cfg!(debug_assertions) {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": "dev-only lifecycle preview" })),
        );
    }
    match bridge_request(&state, "action", "ui", "lifecycle", body).await {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

/// POST /api/v1/ui/file-viewer — open the unified file viewer overlay for a path.
/// Accepts `{ "path": "...", "newWindow": bool? }`. Backs the MCP
/// `open_file_viewer` tool and the global Ctrl+Shift+O shortcut.
pub async fn ui_open_file_viewer(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<serde_json::Value>,
) -> impl IntoResponse {
    let path = body.get("path").and_then(|v| v.as_str()).unwrap_or("");
    if path.trim().is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(err_json("'path' is required and must be non-empty")),
        );
    }
    let new_window = body
        .get("newWindow")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    match bridge_request(
        &state,
        "action",
        "ui",
        "openFileViewer",
        serde_json::json!({ "path": path, "newWindow": new_window }),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn settings_set_app_theme(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<serde_json::Value>,
) -> impl IntoResponse {
    let theme_id = body
        .get("themeId")
        .and_then(|v| v.as_str())
        .unwrap_or("catppuccin-mocha");
    match apply_settings_patch(
        &state,
        BridgeOrigin::Automation,
        &serde_json::json!({ "appearance": { "themeId": theme_id } }),
        None,
    )
    .await
    {
        Ok(prepared) => (
            StatusCode::OK,
            Json(serde_json::json!({ "applied": true, "result": prepared })),
        ),
        Err(e) => e,
    }
}

pub async fn settings_set_profile_defaults(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<serde_json::Value>,
) -> impl IntoResponse {
    match apply_settings_patch(
        &state,
        BridgeOrigin::Automation,
        &serde_json::json!({ "profileDefaults": body }),
        None,
    )
    .await
    {
        Ok(prepared) => (
            StatusCode::OK,
            Json(serde_json::json!({ "applied": true, "result": prepared })),
        ),
        Err(e) => e,
    }
}

pub async fn settings_update_profile(
    AxumState(state): AxumState<ServerState>,
    Path(index): Path<usize>,
    Json(body): Json<serde_json::Value>,
) -> impl IntoResponse {
    match apply_profile_patch(&state, BridgeOrigin::Automation, index, &body).await {
        Ok(prepared) => (
            StatusCode::OK,
            Json(serde_json::json!({ "applied": true, "result": prepared })),
        ),
        Err(e) => e,
    }
}

pub async fn ui_toggle_notification_panel(
    AxumState(state): AxumState<ServerState>,
) -> impl IntoResponse {
    match bridge_request(
        &state,
        "action",
        "ui",
        "toggleNotificationPanel",
        serde_json::json!({}),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn ui_set_quick_terminal_open(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<HiddenItemsOpenBody>,
) -> impl IntoResponse {
    match bridge_request(
        &state,
        "action",
        "ui",
        "setQuickTerminalOpen",
        serde_json::json!({ "open": body.open }),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn ui_set_hidden_items_open(
    AxumState(state): AxumState<ServerState>,
    Json(body): Json<HiddenItemsOpenBody>,
) -> impl IntoResponse {
    match bridge_request(
        &state,
        "action",
        "ui",
        "setHiddenItemsOpen",
        serde_json::json!({ "open": body.open }),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn ui_toggle_workspace_hidden(
    AxumState(state): AxumState<ServerState>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match bridge_request(
        &state,
        "action",
        "ui",
        "toggleWorkspaceHidden",
        serde_json::json!({ "id": id }),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

pub async fn ui_toggle_pane_hidden(
    AxumState(state): AxumState<ServerState>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match bridge_request(
        &state,
        "action",
        "ui",
        "togglePaneHidden",
        serde_json::json!({ "id": id }),
    )
    .await
    {
        Ok(data) => (StatusCode::OK, Json(data)),
        Err(e) => e,
    }
}

// -- Screenshot --

pub async fn screenshot_capture(AxumState(state): AxumState<ServerState>) -> impl IntoResponse {
    // Request screenshot from frontend
    let data = match bridge_request(
        &state,
        "action",
        "screenshot",
        "capture",
        serde_json::json!({}),
    )
    .await
    {
        Ok(data) => data,
        Err(e) => return e,
    };

    // Extract base64 data URL from frontend response
    let data_url = match data.get("dataUrl").and_then(|v| v.as_str()) {
        Some(url) => url.to_string(),
        None => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(err_json("No dataUrl in screenshot response")),
            )
        }
    };
    let capture_started_at_ms = data
        .get("captureStartedAtMs")
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    let terminal_output_v3_at_capture_start = data
        .get("terminalOutputV3AtCaptureStart")
        .cloned()
        .unwrap_or_else(|| serde_json::json!({}));

    // Strip "data:image/png;base64," prefix
    let base64_data = data_url
        .strip_prefix("data:image/png;base64,")
        .unwrap_or(&data_url);

    // Decode base64 to bytes
    use std::io::Write;
    let bytes = match super::helpers::base64_decode(base64_data) {
        Ok(b) => b,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(err_json(&format!("Base64 decode error: {e}"))),
            )
        }
    };

    // Save to .screenshots/ in the project root (parent of src-tauri/)
    let project_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| {
            std::env::current_dir().unwrap_or_else(|_| std::path::PathBuf::from("."))
        });
    let screenshots_dir = project_root.join(".screenshots");
    let _ = std::fs::create_dir_all(&screenshots_dir);

    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let filename = format!("screenshot_{timestamp}.png");
    let filepath = screenshots_dir.join(&filename);

    match std::fs::File::create(&filepath).and_then(|mut f| f.write_all(&bytes)) {
        Ok(()) => (
            StatusCode::OK,
            Json(serde_json::json!({
                "success": true,
                "path": filepath.to_string_lossy(),
                "filename": filename,
                "size": bytes.len(),
                "dataUrl": data_url,
                "captureStartedAtMs": capture_started_at_ms,
                "terminalOutputV3AtCaptureStart": terminal_output_v3_at_capture_start,
            })),
        ),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(err_json(&format!("File write error: {e}"))),
        ),
    }
}
