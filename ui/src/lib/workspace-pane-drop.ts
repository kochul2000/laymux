import { useSettingsStore } from "@/stores/settings-store";
import { useNotificationStore } from "@/stores/notification-store";
import {
  useWorkspaceStore,
  type WorkspaceDropPlacement,
  type WorkspaceMoveSource,
} from "@/stores/workspace-store";
import { keepGridFocusOnSlot } from "./keep-grid-focus-on-slot";
import { persistSession } from "./persist-session";
import { sortWorkspaces } from "./workspace-sort";

export function dropPaneOnWorkspace(
  subject: WorkspaceMoveSource,
  anchorId: string,
  placement: WorkspaceDropPlacement,
) {
  const store = useWorkspaceStore.getState();
  const settings = useSettingsStore.getState();
  const freezeOrder =
    placement !== "into" && settings.workspaceSelector.sortOrder === "notification";
  const order = freezeOrder
    ? sortWorkspaces(
        store.workspaces,
        "notification",
        store.workspaceDisplayOrder,
        useNotificationStore.getState().notifications,
      ).map((ws) => ws.id)
    : undefined;
  const moved = keepGridFocusOnSlot(() =>
    store.movePaneToWorkspace(subject, anchorId, placement, order),
  );
  if (moved) {
    if (freezeOrder) settings.setWorkspaceSelector({ sortOrder: "manual" });
    void persistSession({ reason: "mutation" });
  }
  return moved;
}
