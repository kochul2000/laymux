import { useMemo, useState } from "react";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { useGridStore } from "@/stores/grid-store";
import { useDockStore } from "@/stores/dock-store";
import { useUiStore } from "@/stores/ui-store";
import { usePaneRevealStore } from "@/stores/pane-reveal-store";
import type { TerminalLocation } from "@/stores/settings-store";
import { activatePaneLayer, focusWorkspacePane } from "@/lib/workspace-transition";
import {
  extractLayerToSplit,
  mergeSlotIntoStack,
  moveLayerTo,
  stackPaneAt,
} from "@/lib/pane-stack-actions";
import { PaneGrid } from "./PaneGrid";
import { useCwdDefaultsResolver } from "./useCwdDefaultsResolver";

export function WorkspaceArea() {
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  // Panes auto-closed after staying hidden (issue #269). Their TerminalView is
  // dropped from the background workspace so the PTY is torn down; un-hiding the
  // pane removes it from this set and re-mounts a fresh terminal.
  const evictedPaneIds = useUiStore((s) => s.evictedPaneIds);
  const focusedPaneIndex = useGridStore((s) => s.focusedPaneIndex);
  const automationHoverIndex = useGridStore((s) => s.automationHoverIndex);
  const focusedDock = useDockStore((s) => s.focusedDock);
  const setPaneView = useWorkspaceStore((s) => s.setPaneView);
  const splitPane = useWorkspaceStore((s) => s.splitPane);
  const removePane = useWorkspaceStore((s) => s.removePane);
  const swapPanes = useWorkspaceStore((s) => s.swapPanes);
  const location: TerminalLocation = "workspace";
  const resolveCwdDefaults = useCwdDefaultsResolver(location);
  const revealRequests = usePaneRevealStore((s) => s.requestCounts);

  // Lazy mount: only render panes for workspaces that have been activated at least once.
  // Prevents unnecessary TerminalView/WebGL initialization for never-visited workspaces,
  // reducing GPU pressure at startup (fixes WebView2 GPU process crash).
  // A workspace holding a pane that an Automation request is starting is mounted
  // too, still display:none: the terminal starts rendererless without the user
  // being switched there (ADR-0324).
  const [mountedWsIds, setMountedWsIds] = useState(() => new Set([activeWorkspaceId]));
  const requiredWsIds = [activeWorkspaceId];
  if (Object.keys(revealRequests).length > 0) {
    for (const ws of workspaces) {
      if (ws.panes.some((slot) => slot.layers.some((layer) => revealRequests[layer.id]))) {
        requiredWsIds.push(ws.id);
      }
    }
  }
  const unmountedWsIds = requiredWsIds.filter((id) => !mountedWsIds.has(id));
  if (unmountedWsIds.length > 0) {
    setMountedWsIds(new Set([...mountedWsIds, ...unmountedWsIds]));
  }

  // A moved layer keeps its mounted box even in a never-visited destination.
  // That destination's unrelated panes still follow lazy activation.
  const [mountedLayers, setMountedLayers] = useState<Set<string>>(() => new Set());
  const backgrounds = useMemo(
    () =>
      workspaces
        .filter((ws) => ws.id !== activeWorkspaceId)
        .map((ws) => {
          const panes = ws.panes.flatMap((slot) => {
            const layers = slot.layers.filter(
              (layer) =>
                !evictedPaneIds.has(layer.id) &&
                (mountedWsIds.has(ws.id) || mountedLayers.has(layer.id)),
            );
            if (layers.length === 0) return [];
            return layers.length === slot.layers.length ? [slot] : [{ ...slot, layers }];
          });
          return { workspaceId: ws.id, workspaceName: ws.name, panes };
        }),
    [workspaces, activeWorkspaceId, evictedPaneIds, mountedWsIds, mountedLayers],
  );
  const ws = workspaces.find((w) => w.id === activeWorkspaceId);
  const liveLayers = new Set(
    [...(ws?.panes ?? []), ...backgrounds.flatMap((group) => group.panes)].flatMap((slot) =>
      slot.layers.map((layer) => layer.id),
    ),
  );
  if (
    liveLayers.size !== mountedLayers.size ||
    [...liveLayers].some((id) => !mountedLayers.has(id))
  ) {
    const surviving = [...mountedLayers].filter((id) => liveLayers.has(id));
    setMountedLayers(new Set([...surviving, ...liveLayers]));
  }
  if (!ws) return null;
  const indexMap = new Map(ws.panes.map((p, i) => [p.id, i]));
  const idxOf = (paneId: string) => indexMap.get(paneId) ?? -1;
  return (
    <PaneGrid
      containerTestId="workspace-area"
      backgroundWorkspaces={backgrounds}
      layerMountOrder={mountedLayers}
      panes={ws.panes}
      showPaneNumbers
      containerClassName="relative h-full w-full"
      testIdFn={(_pane, i) => `workspace-pane-${i}`}
      isFocused={(paneId) => focusedPaneIndex === idxOf(paneId) && focusedDock === null}
      onPaneFocus={(paneId) => {
        // 포커스 변경만 기록한다. 알림 해제는 focusedPaneIndex 변화를 감지하는
        // AppLayout 의 자동 해제 effect 가 입력 종류와 무관하게 처리한다 (ADR 0010).
        focusWorkspacePane(ws.id, idxOf(paneId));
      }}
      onSetPaneView={(paneId, config, layerId) => setPaneView(idxOf(paneId), config, layerId)}
      onSplitPane={(paneId, dir) => splitPane(idxOf(paneId), dir)}
      onRemovePane={(paneId, layerId) => removePane(idxOf(paneId), layerId)}
      onStackPane={(paneId, index) => stackPaneAt(idxOf(paneId), undefined, undefined, index)}
      onActivateLayer={(_paneId, layerId) => {
        activatePaneLayer(ws.id, layerId);
      }}
      onMoveLayer={(layerId, targetPaneId, index) => {
        moveLayerTo(layerId, targetPaneId, index);
      }}
      onExtractLayer={(layerId, direction) => {
        extractLayerToSplit(layerId, direction);
      }}
      onMergeSlot={(srcPaneId, tgtPaneId) => {
        mergeSlotIntoStack(srcPaneId, tgtPaneId);
      }}
      onSwapPanes={(srcPaneId, tgtPaneId) => swapPanes(idxOf(srcPaneId), idxOf(tgtPaneId))}
      getCwdDefaults={resolveCwdDefaults}
      isHoveredOverride={
        automationHoverIndex !== null
          ? (paneId) => automationHoverIndex === idxOf(paneId)
          : undefined
      }
      workspaceId={ws.id}
      workspaceName={ws.name}
      location="workspace"
    />
  );
}
