import { create } from "zustand";
import type {
  Layout,
  LayoutPane,
  PaneLayer,
  Workspace,
  WorkspacePane,
  ViewInstanceConfig,
} from "./types";
import { persistSession } from "@/lib/persist-session";
import { removePaneAndRedistribute } from "./pane-removal";
import { useOverridesStore } from "./overrides-store";
import { useCwdPropagateStore } from "./cwd-propagate-store";
import { useTerminalRestartStore } from "./terminal-restart-store";
import { seedInheritedPaneCwd } from "@/lib/pane-cwd";
import { resolveNewPaneView } from "@/lib/pane-profile";
import { clearComposerHistoryForWorkspace } from "@/lib/terminal-input-composer-state";
import {
  activeLayer,
  activeLayerIndex,
  findSlotIndex,
  insertLayer,
  layoutPaneLayers,
  makeLayoutPane,
  makeSlot,
  moveLayerWithin,
  removeLayer,
  setActiveLayer as setActiveLayerOf,
  updateLayerView,
} from "@/lib/pane-layers";

/** A new pane copies configuration, but cannot own the source's conversation. */
function copyViewConfig(view: ViewInstanceConfig): ViewInstanceConfig {
  const copy = { ...view };
  delete copy.lastClaudeSession;
  delete copy.lastCodexSession;
  delete copy.lastGrokSession;
  delete copy.lastAgentFresh;
  return copy;
}

/** Convert a workspace slot (all of its layers) to a layout template. */
function toLayoutPane(p: WorkspacePane): LayoutPane {
  return makeLayoutPane(
    p,
    p.layers.map((layer) => ({
      viewType: layer.view.type,
      viewConfig: copyViewConfig(layer.view),
    })),
    activeLayerIndex(p),
  );
}

/** Also sanitize old persisted templates when creating an independent pane. */
function toWorkspacePane(p: LayoutPane): WorkspacePane {
  const slotId = generateId("pane");
  const { layers, activeIndex } = layoutPaneLayers(p);
  // Creation rule (ADR-0297): the first layer shares the slot id.
  const paneLayers: PaneLayer[] = layers.map((layer, index) => ({
    id: index === 0 ? slotId : generateId("pane"),
    view: layer.viewConfig ? copyViewConfig(layer.viewConfig) : { type: layer.viewType },
  }));
  return {
    id: slotId,
    x: p.x,
    y: p.y,
    w: p.w,
    h: p.h,
    layers: paneLayers,
    activeLayerId: paneLayers[activeIndex].id,
  };
}

/**
 * Drop the per-content side state a removed layer owns. When the layer shares
 * its id with a surviving slot, only the view-level override goes — the
 * pane-level override (control bar mode) belongs to the slot (ADR-0297).
 */
function forgetLayerState(layerId: string, keepSlotOverride: boolean): void {
  const overrides = useOverridesStore.getState();
  if (keepSlotOverride) overrides.clearViewOverride(layerId);
  else overrides.clearAll(layerId);
  // 1회성 CWD 전파 요청 버스 정리(issue #296 P3-a).
  useCwdPropagateStore.getState().clear(layerId);
  // 재시작 요청도 콘텐츠 수명에 묶인다(ADR-0113).
  useTerminalRestartStore.getState().forgetRestart(layerId);
}

/** Carry a renamed slot's chrome override (control bar mode) to its new id. */
function movePaneOverride(fromId: string, toId: string): void {
  const overrides = useOverridesStore.getState();
  const existing = overrides.getPaneOverride(fromId);
  if (!existing) return;
  overrides.setPaneOverride(toId, existing);
  overrides.clearPaneOverride(fromId);
}

/** Drop the side state of a removed slot and every one of its layers. */
function forgetSlotState(slot: WorkspacePane): void {
  useOverridesStore.getState().clearAll(slot.id);
  for (const layer of slot.layers) forgetLayerState(layer.id, false);
}

/** Replace one slot of one workspace. */
function replaceSlot(
  workspaces: Workspace[],
  workspaceId: string,
  slotIndex: number,
  slot: WorkspacePane,
): Workspace[] {
  return workspaces.map((w) =>
    w.id === workspaceId ? { ...w, panes: w.panes.map((p, i) => (i === slotIndex ? slot : p)) } : w,
  );
}

function generateId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

function normalizeWorkspaceName(name: string): string {
  return name.trim().replace(/\s+/g, "-");
}

/** Return a name that doesn't collide with existing workspace names. */
function ensureUniqueName(name: string, existing: { name: string }[]): string {
  const names = new Set(existing.map((ws) => ws.name));
  if (!names.has(name)) return name;
  let n = 2;
  while (names.has(`${name}-${n}`)) n++;
  return `${name}-${n}`;
}

// First-install default: a two-pane, side-by-side split so the workspace
// opens ready to hold two views.
const defaultLayout: Layout = {
  id: "default-layout",
  name: "Default",
  panes: [
    { x: 0, y: 0, w: 0.5, h: 1, viewType: "EmptyView" },
    { x: 0.5, y: 0, w: 0.5, h: 1, viewType: "EmptyView" },
  ],
};

const defaultWorkspace: Workspace = {
  id: "ws-default",
  name: "Default",
  panes: [
    makeSlot(generateId("pane"), { x: 0, y: 0, w: 0.5, h: 1 }, { type: "EmptyView" }),
    makeSlot(generateId("pane"), { x: 0.5, y: 0, w: 0.5, h: 1 }, { type: "EmptyView" }),
  ],
};

export type WorkspaceMoveSource = string | { layerId: string };
export type WorkspaceDropPlacement = "into" | "before" | "after";

function insertIntoLargestPane(panes: WorkspacePane[], moved: WorkspacePane): WorkspacePane[] {
  // 대상의 가장 큰 pane 을 반으로 나눠 그 자리에 옮겨온 pane 을 둔다.
  //    (splitPane 과 같은 기하학: 더 긴 축을 따라 절반으로 가른다.)
  let hostIdx = 0;
  let hostArea = -1;
  panes.forEach((p, i) => {
    const area = p.w * p.h;
    if (area > hostArea) {
      hostArea = area;
      hostIdx = i;
    }
  });
  const host = panes[hostIdx];
  const splitVertical = host.w >= host.h; // 가로가 더 길면 좌우로 분할
  let hostSlot: Pick<WorkspacePane, "x" | "y" | "w" | "h">;
  let movedSlot: Pick<WorkspacePane, "x" | "y" | "w" | "h">;
  if (splitVertical) {
    const halfW = host.w / 2;
    hostSlot = { x: host.x, y: host.y, w: halfW, h: host.h };
    movedSlot = { x: host.x + halfW, y: host.y, w: halfW, h: host.h };
  } else {
    const halfH = host.h / 2;
    hostSlot = { x: host.x, y: host.y, w: host.w, h: halfH };
    movedSlot = { x: host.x, y: host.y + halfH, w: host.w, h: halfH };
  }

  // 슬롯 통째(모든 레이어)를 옮긴다(ADR-0297).
  const movedPane: WorkspacePane = { ...moved, ...movedSlot };
  const newTargetPanes = panes.map((p, i) => (i === hostIdx ? { ...p, ...hostSlot } : p));
  newTargetPanes.splice(hostIdx + 1, 0, movedPane);

  return newTargetPanes;
}

export interface PendingWorkspaceClose {
  id: string;
  name: string;
  expiresAt: number;
}

interface WorkspaceState {
  layouts: Layout[];
  workspaces: Workspace[];
  activeWorkspaceId: string;
  /** Display order for WorkspaceSelectorView. Empty = natural workspaces array order. */
  workspaceDisplayOrder: string[];
  /** Host-owned undo grace period; never persisted. */
  pendingWorkspaceCloses: PendingWorkspaceClose[];

  getActiveWorkspace: () => Workspace | undefined;
  /** Return workspaces sorted by display order (respects DnD reordering). */
  getOrderedWorkspaces: () => Workspace[];
  setActiveWorkspace: (id: string) => void;
  /**
   * Append a workspace built from `layoutId` without activating it. With
   * `cwd`, every layer becomes a TerminalView starting there (Automation
   * `create_workspace`, ADR-0324).
   */
  addWorkspace: (name: string, layoutId: string, options?: { cwd?: string }) => void;
  /**
   * Clone a workspace and return the IDs needed to propagate per-pane UI state
   * (e.g. `ui-store.hiddenPaneIds`). Returns `null` if the source does not exist.
   * `paneIdMap` is keyed by the source pane ID and maps to the freshly-minted
   * duplicate pane ID, so callers can replay ID-keyed state onto the copy.
   */
  duplicateWorkspace: (
    id: string,
  ) => { newWorkspaceId: string; paneIdMap: Record<string, string> } | null;
  removeWorkspace: (id: string) => void;
  renameWorkspace: (id: string, name: string) => void;
  reorderWorkspaces: (fromId: string, toId: string, position?: "top" | "bottom") => void;

  // Pane manipulation (paneIndex = slot index, ADR-0297)
  splitPane: (
    paneIndex: number,
    direction: "horizontal" | "vertical",
    workspaceId?: string,
    initialView?: ViewInstanceConfig,
  ) => void;
  /**
   * Close one layer of the slot: `layerId`, or the active layer. Closing the
   * slot's last layer removes the slot and redistributes its space. The only
   * layer of the only slot cannot be closed.
   */
  removePane: (paneIndex: number, layerId?: string, workspaceId?: string) => void;
  /** Close one content layer by stable id without switching its owning workspace. */
  removePaneById: (layerId: string) => boolean;
  /**
   * Remove the whole slot with all of its layers and redistribute its space.
   * Used when the slot's geometry itself goes away (boundary collapse).
   */
  removeSlot: (paneIndex: number) => void;
  /**
   * Stack a new layer at `index`, defaulting to right after the active layer (ADR-0297). Automation uses
   * activate: false to preserve the displayed layer atomically (ADR-0328).
   * Returns the new layer id, or null for an invalid slot.
   */
  stackPane: (
    paneIndex: number,
    view?: ViewInstanceConfig,
    options?: { activate?: boolean; sourceLayerId?: string; index?: number },
    workspaceId?: string,
  ) => string | null;
  /**
   * Make `layerId` the active layer of its slot in `workspaceId`. A pure state
   * setter: focus commits go through `workspace-transition.activatePaneLayer`.
   */
  setActiveLayer: (workspaceId: string, layerId: string) => boolean;
  resizePane: (
    paneIndex: number,
    delta: Partial<Pick<WorkspacePane, "x" | "y" | "w" | "h">>,
    workspaceId?: string,
  ) => void;
  swapPanes: (srcIndex: number, tgtIndex: number, workspaceId?: string) => void;
  /** A pane id moves the slot. An explicit layer id moves one tab. */
  movePaneToWorkspace: (
    subject: WorkspaceMoveSource,
    anchorId: string,
    placement?: WorkspaceDropPlacement,
    displayOrder?: string[],
  ) => Workspace | null;
  /**
   * Move a layer to slot `targetSlotId` of its owning workspace (ADR-0297).
   * `index` is the position among the target's other layers (default: after
   * its active layer). Inside one slot this reorders; across slots the moved
   * layer becomes active in the target, and a source left empty is removed
   * with its space redistributed. Returns false when nothing changed.
   */
  moveLayer: (layerId: string, targetSlotId: string, index?: number) => boolean;
  /**
   * Pull a layer out of its stack into a new slot that splits the source slot
   * like `splitPane` (ADR-0297). Returns the new slot id, or null when the
   * layer is not stacked.
   */
  extractLayer: (layerId: string, direction: "horizontal" | "vertical") => string | null;
  /**
   * Stack every layer of slot `srcSlotId` onto slot `tgtSlotId` right after the
   * target's active layer, show the source's active layer and remove the
   * source slot (ADR-0297). Returns false when nothing changed.
   */
  mergeSlotIntoStack: (srcSlotId: string, tgtSlotId: string) => boolean;
  /** Replace the view of `layerId` (default: the active layer) in the slot. */
  setPaneView: (
    paneIndex: number,
    view: ViewInstanceConfig,
    layerId?: string,
    workspaceId?: string,
  ) => void;

  // Layout actions
  exportAsNewLayout: (name: string, workspaceId?: string) => boolean;
  exportToLayout: (layoutId: string) => boolean;

  // Layout management
  renameLayout: (layoutId: string, name: string) => void;
  removeLayout: (layoutId: string) => void;
  duplicateLayout: (layoutId: string, newName: string) => void;
  setDefaultLayout: (layoutId: string) => void;
}

export const useWorkspaceStore = create<WorkspaceState>()((set, get) => ({
  layouts: [defaultLayout],
  workspaces: [defaultWorkspace],
  activeWorkspaceId: defaultWorkspace.id,
  workspaceDisplayOrder: [] as string[],
  pendingWorkspaceCloses: [],

  getActiveWorkspace: () => {
    const { workspaces, activeWorkspaceId } = get();
    return workspaces.find((ws) => ws.id === activeWorkspaceId);
  },

  getOrderedWorkspaces: () => {
    const { workspaces: allWorkspaces, workspaceDisplayOrder, pendingWorkspaceCloses } = get();
    const workspaces = allWorkspaces.filter(
      (ws) => !pendingWorkspaceCloses.some((p) => p.id === ws.id),
    );
    if (workspaceDisplayOrder.length === 0) return workspaces;
    const orderMap = new Map(workspaceDisplayOrder.map((id, i) => [id, i]));
    return [...workspaces].sort(
      (a, b) => (orderMap.get(a.id) ?? Infinity) - (orderMap.get(b.id) ?? Infinity),
    );
  },

  setActiveWorkspace: (id) => {
    const { workspaces, pendingWorkspaceCloses } = get();
    if (workspaces.some((ws) => ws.id === id) && !pendingWorkspaceCloses.some((p) => p.id === id)) {
      set({ activeWorkspaceId: id });
    }
  },

  addWorkspace: (name, layoutId, options = {}) => {
    const { layouts, workspaces } = get();
    const layout = layouts.find((l) => l.id === layoutId);
    if (!layout) return;

    const uniqueName = ensureUniqueName(normalizeWorkspaceName(name), workspaces);
    const { cwd } = options;
    const panes = layout.panes.map(toWorkspacePane);

    const ws: Workspace = {
      id: generateId("ws"),
      name: uniqueName,
      // Every layer of every slot, hidden stacked layers included (ADR-0297).
      panes: cwd
        ? panes.map((slot) => ({
            ...slot,
            layers: slot.layers.map((layer) => ({
              ...layer,
              view: {
                ...(layer.view.type === "TerminalView" ? layer.view : { type: "TerminalView" }),
                lastCwd: cwd,
              },
            })),
          }))
        : panes,
    };

    set((state) => ({
      workspaces: [...state.workspaces, ws],
      workspaceDisplayOrder:
        state.workspaceDisplayOrder.length > 0 ? [...state.workspaceDisplayOrder, ws.id] : [],
    }));
  },

  duplicateWorkspace: (id) => {
    const { workspaces } = get();
    const source = workspaces.find((ws) => ws.id === id);
    if (!source) return null;

    // Build the new panes alongside a source→new pane ID map so the caller can
    // replay ID-keyed state (hidden flags, bar modes, etc.) onto the duplicate.
    // The map covers slot ids (pane overrides) and layer ids (hidden flags,
    // view overrides); a layer that shares its slot's id keeps sharing it.
    const paneIdMap: Record<string, string> = {};
    const newPanes: WorkspacePane[] = source.panes.map((p) => {
      const newSlotId = generateId("pane");
      paneIdMap[p.id] = newSlotId;
      const layers = p.layers.map((layer) => {
        const newLayerId = layer.id === p.id ? newSlotId : generateId("pane");
        paneIdMap[layer.id] = newLayerId;
        return { id: newLayerId, view: copyViewConfig(layer.view) };
      });
      return {
        id: newSlotId,
        x: p.x,
        y: p.y,
        w: p.w,
        h: p.h,
        layers,
        activeLayerId: paneIdMap[activeLayer(p).id],
      };
    });

    const duplicate: Workspace = {
      id: generateId("ws"),
      name: ensureUniqueName(source.name ? `${source.name}-Copy` : "Copy", workspaces),
      panes: newPanes,
    };

    set((state) => ({
      workspaces: [...state.workspaces, duplicate],
      workspaceDisplayOrder:
        state.workspaceDisplayOrder.length > 0
          ? [...state.workspaceDisplayOrder, duplicate.id]
          : [],
    }));

    return { newWorkspaceId: duplicate.id, paneIdMap };
  },

  removeWorkspace: (id) => {
    const { workspaces, activeWorkspaceId, pendingWorkspaceCloses } = get();
    if (workspaces.length <= 1) return;
    if (
      !pendingWorkspaceCloses.some((p) => p.id === id) &&
      get().getOrderedWorkspaces().length <= 1
    )
      return;

    const victim = workspaces.find((ws) => ws.id === id);
    const filtered = workspaces.filter((ws) => ws.id !== id);
    const newActive =
      activeWorkspaceId === id
        ? (
            filtered.find((ws) => !pendingWorkspaceCloses.some((p) => p.id === ws.id)) ??
            filtered[0]
          ).id
        : activeWorkspaceId;

    set((state) => ({
      workspaces: filtered,
      activeWorkspaceId: newActive,
      workspaceDisplayOrder: state.workspaceDisplayOrder.filter((wsId) => wsId !== id),
      pendingWorkspaceCloses: state.pendingWorkspaceCloses.filter((item) => item.id !== id),
    }));

    if (victim) {
      // 워크스페이스 단위 Composer history 버킷은 pane 보다 오래 살기 때문에
      // 워크스페이스가 사라질 때 여기서 폐기한다(ADR-0055 수명 규칙).
      clearComposerHistoryForWorkspace(id);
      // 워크스페이스 삭제도 다중 pane 제거 경로이므로 슬롯·레이어의 오버라이드,
      // 1회성 CWD 전파 요청(issue #296 P3), 재시작 요청(ADR-0113)을 정리한다.
      for (const p of victim.panes) forgetSlotState(p);
    }
  },

  renameWorkspace: (id, name) => {
    const { workspaces } = get();
    const others = workspaces.filter((ws) => ws.id !== id);
    const uniqueName = ensureUniqueName(normalizeWorkspaceName(name), others);
    set((state) => ({
      workspaces: state.workspaces.map((ws) => (ws.id === id ? { ...ws, name: uniqueName } : ws)),
    }));
  },

  reorderWorkspaces: (fromId, toId, position = "top") => {
    if (fromId === toId) return;
    const { workspaces, workspaceDisplayOrder } = get();
    // Materialise display order if empty (first reorder)
    const order =
      workspaceDisplayOrder.length > 0 ? [...workspaceDisplayOrder] : workspaces.map((ws) => ws.id);
    const fromIdx = order.indexOf(fromId);
    const toIdx = order.indexOf(toId);
    if (fromIdx === -1 || toIdx === -1) return;

    order.splice(fromIdx, 1);
    const insertIdx = order.indexOf(toId);
    order.splice(position === "bottom" ? insertIdx + 1 : insertIdx, 0, fromId);
    set({ workspaceDisplayOrder: order });
  },

  splitPane: (paneIndex, direction, workspaceId, initialView) => {
    const ws = get().workspaces.find((w) => w.id === (workspaceId ?? get().activeWorkspaceId));
    if (!ws) return;
    if (paneIndex < 0 || paneIndex >= ws.panes.length) return;

    const pane = ws.panes[paneIndex];
    let updatedPane: WorkspacePane;
    let newPane: WorkspacePane;
    const view = resolveNewPaneView(activeLayer(pane), initialView);

    if (direction === "horizontal") {
      const halfH = pane.h / 2;
      updatedPane = { ...pane, h: halfH };
      newPane = makeSlot(
        generateId("pane"),
        { x: pane.x, y: pane.y + halfH, w: pane.w, h: halfH },
        view,
      );
    } else {
      const halfW = pane.w / 2;
      updatedPane = { ...pane, w: halfW };
      newPane = makeSlot(
        generateId("pane"),
        { x: pane.x + halfW, y: pane.y, w: halfW, h: pane.h },
        view,
      );
    }

    const newPanes = [...ws.panes];
    newPanes[paneIndex] = updatedPane;
    newPanes.splice(paneIndex + 1, 0, newPane);

    // 요청은 새 TerminalView가 관측되기 전에 준비한다. 명시 경로는 변환 표식이 없다.
    if (typeof view.lastCwd === "string" && view.lastCwd) {
      useTerminalRestartStore.getState().requestRestart(newPane.id, view.lastCwd);
    } else seedInheritedPaneCwd(newPane.id, activeLayer(pane));
    set((state) => ({
      workspaces: state.workspaces.map((w) => (w.id === ws.id ? { ...w, panes: newPanes } : w)),
    }));
  },

  stackPane: (paneIndex, view, options = {}, workspaceId) => {
    const ws = get().workspaces.find((w) => w.id === (workspaceId ?? get().activeWorkspaceId));
    if (!ws) return null;
    const pane = ws.panes[paneIndex];
    if (!pane) return null;
    const source = options.sourceLayerId
      ? pane.layers.find((layer) => layer.id === options.sourceLayerId)
      : activeLayer(pane);
    if (!source) return null;

    const layer: PaneLayer = {
      id: generateId("pane"),
      view: view ?? resolveNewPaneView(activeLayer(pane)),
    };
    const updated = insertLayer(pane, layer, options);
    if (typeof layer.view.lastCwd === "string" && layer.view.lastCwd) {
      useTerminalRestartStore.getState().requestRestart(layer.id, layer.view.lastCwd);
    } else seedInheritedPaneCwd(layer.id, source, !!options.sourceLayerId);
    set((state) => ({ workspaces: replaceSlot(state.workspaces, ws.id, paneIndex, updated) }));

    // Remote는 sourceLayerId, 일반 UI는 활성 레이어가 기준이다(ADR-0363).
    return layer.id;
  },

  setActiveLayer: (workspaceId, layerId) => {
    const ws = get().workspaces.find((w) => w.id === workspaceId);
    if (!ws) return false;
    const slotIndex = ws.panes.findIndex((p) => p.layers.some((layer) => layer.id === layerId));
    if (slotIndex < 0) return false;
    const pane = ws.panes[slotIndex];
    const updated = setActiveLayerOf(pane, layerId);
    if (updated !== pane) {
      set((state) => ({ workspaces: replaceSlot(state.workspaces, ws.id, slotIndex, updated) }));
    }
    return true;
  },

  removePane: (paneIndex, layerId, workspaceId) => {
    const ws = get().workspaces.find((w) => w.id === (workspaceId ?? get().activeWorkspaceId));
    if (!ws) return;
    const slot = ws.panes[paneIndex];
    if (!slot) return;
    const targetLayerId = layerId ?? activeLayer(slot).id;
    if (slot.layers.some((layer) => layer.id === targetLayerId))
      get().removePaneById(targetLayerId);
  },

  removePaneById: (targetLayerId) => {
    const ws = get().workspaces.find((workspace) =>
      workspace.panes.some((pane) => pane.layers.some((layer) => layer.id === targetLayerId)),
    );
    if (!ws) return false;
    const paneIndex = ws.panes.findIndex((pane) =>
      pane.layers.some((layer) => layer.id === targetLayerId),
    );
    const slot = ws.panes[paneIndex];

    // A stacked slot loses one layer and keeps its place (ADR-0297).
    const remaining = removeLayer(slot, targetLayerId);
    if (remaining) {
      set((state) => ({ workspaces: replaceSlot(state.workspaces, ws.id, paneIndex, remaining) }));
      forgetLayerState(targetLayerId, targetLayerId === slot.id);
      return true;
    }

    const panes = removePaneAndRedistribute(ws.panes, paneIndex);
    if (!panes) return false;
    set((state) => ({
      workspaces: state.workspaces.map((workspace) =>
        workspace.id === ws.id ? { ...workspace, panes } : workspace,
      ),
    }));
    forgetSlotState(slot);
    return true;
  },

  removeSlot: (paneIndex) => {
    const ws = get().getActiveWorkspace();
    if (!ws) return;
    const slot = ws.panes[paneIndex];
    if (!slot) return;

    const result = removePaneAndRedistribute(ws.panes, paneIndex);
    if (!result) return;

    set((state) => ({
      workspaces: state.workspaces.map((w) => (w.id === ws.id ? { ...w, panes: result } : w)),
    }));
    forgetSlotState(slot);
  },

  resizePane: (paneIndex, delta, workspaceId) => {
    const ws = get().workspaces.find((w) => w.id === (workspaceId ?? get().activeWorkspaceId));
    if (!ws) return;
    if (paneIndex < 0 || paneIndex >= ws.panes.length) return;

    const newPanes = ws.panes.map((p, i) => (i === paneIndex ? { ...p, ...delta } : p));

    set((state) => ({
      workspaces: state.workspaces.map((w) => (w.id === ws.id ? { ...w, panes: newPanes } : w)),
    }));
  },

  swapPanes: (srcIndex, tgtIndex, workspaceId) => {
    const ws = get().workspaces.find((w) => w.id === (workspaceId ?? get().activeWorkspaceId));
    if (!ws) return;
    if (srcIndex < 0 || srcIndex >= ws.panes.length) return;
    if (tgtIndex < 0 || tgtIndex >= ws.panes.length) return;

    const src = ws.panes[srcIndex];
    const tgt = ws.panes[tgtIndex];
    const srcPos = { x: src.x, y: src.y, w: src.w, h: src.h };
    const tgtPos = { x: tgt.x, y: tgt.y, w: tgt.w, h: tgt.h };

    const newPanes = ws.panes.map((p, i) => {
      if (i === srcIndex) return { ...p, ...tgtPos };
      if (i === tgtIndex) return { ...p, ...srcPos };
      return p;
    });

    set((state) => ({
      workspaces: state.workspaces.map((w) => (w.id === ws.id ? { ...w, panes: newPanes } : w)),
    }));
  },

  movePaneToWorkspace: (subject, anchorId, placement = "into", displayOrder) => {
    const paneId = typeof subject === "string" ? subject : subject.layerId;
    const { workspaces, pendingWorkspaceCloses, workspaceDisplayOrder } = get();
    const source =
      workspaces.find((w) => w.panes.some((p) => p.id === paneId)) ??
      workspaces.find((w) => findSlotIndex(w.panes, paneId) >= 0);
    const anchor = workspaces.find((w) => w.id === anchorId);
    if (
      !source ||
      !anchor ||
      pendingWorkspaceCloses.some((p) => p.id === anchorId || p.id === source.id)
    )
      return null;
    if (placement === "into" && source === anchor) return null;

    const index = findSlotIndex(source.panes, paneId);
    const slot = source.panes[index];
    const full = { x: 0, y: 0, w: 1, h: 1 };
    let moved = slot;
    let remaining: WorkspacePane[] | null;
    let renamedSourceId: string | undefined;
    const layer =
      typeof subject === "object" ? slot.layers.find((l) => l.id === subject.layerId) : undefined;
    if (typeof subject === "object" && !layer) return null;
    if (layer && slot.layers.length > 1) {
      const kept = removeLayer(slot, layer.id)!;
      if (slot.id === layer.id) renamedSourceId = generateId("pane");
      remaining = source.panes.map((p) =>
        p === slot ? { ...kept, id: renamedSourceId ?? kept.id } : p,
      );
      moved = { ...full, id: layer.id, activeLayerId: layer.id, layers: [layer] };
    } else {
      remaining =
        source.panes.length === 1
          ? [makeSlot(generateId("pane"), full, { type: "EmptyView" })]
          : removePaneAndRedistribute(source.panes, index);
    }
    if (!remaining) return null;
    const updated = workspaces.map((ws) => (ws === source ? { ...ws, panes: remaining } : ws));
    let target: Workspace;
    if (placement === "into") {
      target = { ...anchor, panes: insertIntoLargestPane(anchor.panes, moved) };
      updated[workspaces.indexOf(anchor)] = target;
      set({ workspaces: updated });
    } else {
      target = {
        id: generateId("ws"),
        name: ensureUniqueName("Workspace", workspaces),
        panes: [{ ...moved, ...full }],
      };
      const order = [
        ...new Set([...(displayOrder ?? workspaceDisplayOrder), ...workspaces.map((ws) => ws.id)]),
      ];
      const offset = placement === "after" ? 1 : 0;
      order.splice(order.indexOf(anchorId) + offset, 0, target.id);
      updated.splice(workspaces.indexOf(anchor) + offset, 0, target);
      set({ workspaces: updated, workspaceDisplayOrder: order });
    }
    if (renamedSourceId) movePaneOverride(slot.id, renamedSourceId);
    return target;
  },

  moveLayer: (layerId, targetSlotId, index) => {
    const ws = get().workspaces.find((w) =>
      w.panes.some((p) => p.layers.some((l) => l.id === layerId)),
    );
    if (!ws) return false;
    const srcIndex = ws.panes.findIndex((p) => p.layers.some((layer) => layer.id === layerId));
    const tgtIndex = ws.panes.findIndex((p) => p.id === targetSlotId);
    if (srcIndex < 0 || tgtIndex < 0) return false;
    const src = ws.panes[srcIndex];

    if (srcIndex === tgtIndex) {
      if (index === undefined) return false;
      const reordered = moveLayerWithin(src, layerId, index);
      if (reordered === src) return false;
      set((state) => ({ workspaces: replaceSlot(state.workspaces, ws.id, srcIndex, reordered) }));
      return true;
    }

    const layer = src.layers.find((candidate) => candidate.id === layerId)!;
    let panes = [...ws.panes];
    panes[tgtIndex] = insertLayer(ws.panes[tgtIndex], layer, { index });
    const remaining = removeLayer(src, layerId);
    // Invariant (ADR-0297): a slot id may equal only one of its own layer ids.
    // A slot that loses its id-sharing layer takes a fresh id.
    const renamedFrom = remaining && layerId === src.id ? src.id : null;
    if (remaining) {
      panes[srcIndex] = renamedFrom ? { ...remaining, id: generateId("pane") } : remaining;
    } else {
      const redistributed = removePaneAndRedistribute(panes, srcIndex);
      if (!redistributed) return false;
      panes = redistributed;
    }
    set((state) => ({
      workspaces: state.workspaces.map((w) => (w.id === ws.id ? { ...w, panes } : w)),
    }));
    // An emptied source slot is gone; its layer lives on in the target.
    if (!remaining) useOverridesStore.getState().clearPaneOverride(src.id);
    if (renamedFrom) movePaneOverride(renamedFrom, panes[srcIndex].id);
    return true;
  },

  extractLayer: (layerId, direction) => {
    const ws = get().workspaces.find((w) =>
      w.panes.some((p) => p.layers.some((l) => l.id === layerId)),
    );
    if (!ws) return null;
    const srcIndex = ws.panes.findIndex((p) => p.layers.some((layer) => layer.id === layerId));
    if (srcIndex < 0) return null;
    const src = ws.panes[srcIndex];
    const remaining = removeLayer(src, layerId);
    if (!remaining || remaining === src) return null;
    const layer = src.layers.find((candidate) => candidate.id === layerId)!;

    // Creation rule: the new slot shares its layer's id. When that id was the
    // source slot's own, the source keeps its place under a fresh id so a slot
    // id never names another slot's layer (ADR-0297).
    const newSlotId = layerId;
    const renamedFrom = layerId === src.id ? src.id : null;
    const sourceId = renamedFrom ? generateId("pane") : src.id;
    let kept: Pick<WorkspacePane, "x" | "y" | "w" | "h">;
    let rect: Pick<WorkspacePane, "x" | "y" | "w" | "h">;
    if (direction === "horizontal") {
      const halfH = src.h / 2;
      kept = { x: src.x, y: src.y, w: src.w, h: halfH };
      rect = { x: src.x, y: src.y + halfH, w: src.w, h: halfH };
    } else {
      const halfW = src.w / 2;
      kept = { x: src.x, y: src.y, w: halfW, h: src.h };
      rect = { x: src.x + halfW, y: src.y, w: halfW, h: src.h };
    }
    const newSlot: WorkspacePane = {
      id: newSlotId,
      ...rect,
      layers: [layer],
      activeLayerId: layer.id,
    };
    const panes = [...ws.panes];
    panes[srcIndex] = { ...remaining, ...kept, id: sourceId };
    panes.splice(srcIndex + 1, 0, newSlot);
    set((state) => ({
      workspaces: state.workspaces.map((w) => (w.id === ws.id ? { ...w, panes } : w)),
    }));
    if (renamedFrom) movePaneOverride(renamedFrom, sourceId);
    return newSlotId;
  },

  mergeSlotIntoStack: (srcSlotId, tgtSlotId) => {
    const ws = get().workspaces.find((w) => w.panes.some((p) => p.id === srcSlotId));
    if (!ws || srcSlotId === tgtSlotId) return false;
    const srcIndex = ws.panes.findIndex((p) => p.id === srcSlotId);
    const tgtIndex = ws.panes.findIndex((p) => p.id === tgtSlotId);
    if (srcIndex < 0 || tgtIndex < 0) return false;
    const src = ws.panes[srcIndex];

    let target = ws.panes[tgtIndex];
    let at = activeLayerIndex(target) + 1;
    for (const layer of src.layers) {
      target = insertLayer(target, layer, { index: at, activate: false });
      at += 1;
    }
    target = setActiveLayerOf(target, activeLayer(src).id);
    const panes = [...ws.panes];
    panes[tgtIndex] = target;
    const redistributed = removePaneAndRedistribute(panes, srcIndex);
    if (!redistributed) return false;
    set((state) => ({
      workspaces: state.workspaces.map((w) =>
        w.id === ws.id ? { ...w, panes: redistributed } : w,
      ),
    }));
    useOverridesStore.getState().clearPaneOverride(src.id);
    return true;
  },

  setPaneView: (paneIndex, view, layerId, workspaceId) => {
    const ws = get().workspaces.find((w) => w.id === (workspaceId ?? get().activeWorkspaceId));
    if (!ws) return;
    if (paneIndex < 0 || paneIndex >= ws.panes.length) return;

    const slot = ws.panes[paneIndex];
    const prev = layerId ? slot.layers.find((layer) => layer.id === layerId) : activeLayer(slot);
    if (!prev) return;
    const viewTypeChanged = prev.view.type !== view.type;
    const updated = updateLayerView(slot, prev.id, view);

    set((state) => ({ workspaces: replaceSlot(state.workspaces, ws.id, paneIndex, updated) }));

    // View 타입이 바뀌면 view 인스턴스 오버라이드는 의미가 없어지므로 비운다.
    // Pane 인스턴스 오버라이드(controlBar 모드 등)는 슬롯 속성이라 유지.
    if (viewTypeChanged) {
      useOverridesStore.getState().clearViewOverride(prev.id);
      // 미소비 재시작 요청도 같이 버린다(ADR-0113). pane id 는 살아 있으므로
      // 기동 시 gcStale 이 잡지 못하고, 나중에 다시 TerminalView 로 바꾸면
      // 옛 cwd 로 fresh 재시작이 걸려 세션 복원을 건너뛴다.
      if (prev.view.type === "TerminalView") {
        useTerminalRestartStore.getState().forgetRestart(prev.id);
      }
    }
  },

  // Layout actions per docs/architecture/overview.md §4.1
  exportAsNewLayout: (name, workspaceId) => {
    const ws =
      workspaceId === undefined
        ? get().getActiveWorkspace()
        : get().workspaces.find((workspace) => workspace.id === workspaceId);
    if (!ws) return false;

    const newLayout: Layout = {
      id: generateId("layout"),
      name,
      panes: ws.panes.map(toLayoutPane),
    };

    set((state) => ({ layouts: [...state.layouts, newLayout] }));
    persistSession();
    return true;
  },

  exportToLayout: (layoutId) => {
    const ws = get().getActiveWorkspace();
    if (!ws) return false;

    const { layouts } = get();
    if (!layouts.some((l) => l.id === layoutId)) return false;

    const updatedPanes = ws.panes.map(toLayoutPane);

    set((state) => ({
      layouts: state.layouts.map((l) => (l.id === layoutId ? { ...l, panes: updatedPanes } : l)),
    }));
    persistSession();
    return true;
  },

  renameLayout: (layoutId, name) => {
    set((state) => ({
      layouts: state.layouts.map((l) => (l.id === layoutId ? { ...l, name } : l)),
    }));
  },

  removeLayout: (layoutId) => {
    const { layouts } = get();
    if (layouts.length <= 1) return; // Can't remove last layout

    set({ layouts: layouts.filter((l) => l.id !== layoutId) });
  },

  duplicateLayout: (layoutId, newName) => {
    const layout = get().layouts.find((l) => l.id === layoutId);
    if (!layout) return;

    const newLayout = {
      id: generateId("layout"),
      name: newName,
      panes: layout.panes.map((p) => ({
        ...p,
        ...(p.viewConfig ? { viewConfig: copyViewConfig(p.viewConfig) } : {}),
        ...(p.layers
          ? {
              layers: p.layers.map((layer) => ({
                ...layer,
                ...(layer.viewConfig ? { viewConfig: copyViewConfig(layer.viewConfig) } : {}),
              })),
            }
          : {}),
      })),
    };

    set((state) => ({
      layouts: [...state.layouts, newLayout],
    }));
  },

  setDefaultLayout: (layoutId) => {
    // Move the target layout to the first position (first = default)
    set((state) => {
      const target = state.layouts.find((l) => l.id === layoutId);
      if (!target) return state;
      const rest = state.layouts.filter((l) => l.id !== layoutId);
      return { layouts: [target, ...rest] };
    });
  },
}));
