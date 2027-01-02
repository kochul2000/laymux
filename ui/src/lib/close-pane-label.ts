import i18n from "@/i18n";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { useDockStore } from "@/stores/dock-store";
import { toPaneId } from "./pane-ids";
import { paneNumberFor } from "./pane-numbers";
import { findLayerInWorkspaces } from "./pane-layers";

export function paneLabel(terminalId: string): string {
  const paneId = toPaneId(terminalId);
  // Workspace content lives in stacked layers (ADR-0297); dock panes are content.
  const found = findLayerInWorkspaces(useWorkspaceStore.getState().workspaces, paneId);
  const workspace = found?.workspace;
  const dock = useDockStore
    .getState()
    .docks.find((item) => item.panes.some((pane) => pane.id === paneId));
  const panes = workspace?.panes ?? dock?.panes;
  if (!panes) return terminalId;
  const location = workspace?.name ?? i18n.t(`closeDock.${dock!.position}`);
  const number = paneNumberFor(panes, paneId);
  return `pane ${number} · ${location}`;
}
