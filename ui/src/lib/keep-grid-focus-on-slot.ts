import { useWorkspaceStore } from "@/stores/workspace-store";
import { useGridStore } from "@/stores/grid-store";
import type { WorkspacePane } from "@/stores/types";
import { GRID_EPS } from "./pane-numbers";
import { activeLayer } from "./pane-layers";
import { focusWorkspacePane } from "./workspace-transition";

/**
 * Run a slot-array change while keeping grid focus on the slot the user had
 * focused (ADR-0298: Automation rearrangement never moves keyboard focus).
 * Grid focus is a slot index, so it is re-resolved after the change: the same
 * slot id; else a slot at the same origin that still holds the old slot's
 * layers (a source renamed after losing its id-sharing layer, ADR-0297); else
 * the slot that now shows the old slot's shown layer (merged source); else the
 * nearest in-range index. Dock focus (null grid focus) is left untouched.
 * Re-indexing commits through `focusWorkspacePane` (ADR-0081).
 */
export function keepGridFocusOnSlot<T>(change: () => T): T {
  const before = useWorkspaceStore.getState().getActiveWorkspace();
  const focusedIndex = useGridStore.getState().focusedPaneIndex;
  const slot = before && focusedIndex !== null ? before.panes[focusedIndex] : undefined;
  const result = change();
  if (!before || !slot || focusedIndex === null) return result;
  const after = useWorkspaceStore.getState().getActiveWorkspace();
  if (!after || after.id !== before.id || after.panes.length === 0) return result;
  // The change may itself have moved focus (or the user did meanwhile).
  if (useGridStore.getState().focusedPaneIndex !== focusedIndex) return result;

  const oldLayerIds = new Set(slot.layers.map((layer) => layer.id));
  const shownLayerId = activeLayer(slot).id;
  const findIndex = (match: (pane: WorkspacePane) => boolean) => after.panes.findIndex(match);
  let index = findIndex((pane) => pane.id === slot.id);
  if (index < 0) {
    index = findIndex(
      (pane) =>
        Math.abs(pane.x - slot.x) < GRID_EPS &&
        Math.abs(pane.y - slot.y) < GRID_EPS &&
        pane.layers.some((layer) => oldLayerIds.has(layer.id)),
    );
  }
  if (index < 0) {
    index = findIndex((pane) => pane.layers.some((layer) => layer.id === shownLayerId));
  }
  if (index < 0) index = Math.min(focusedIndex, after.panes.length - 1);
  if (index !== focusedIndex) focusWorkspacePane(after.id, index);
  return result;
}
