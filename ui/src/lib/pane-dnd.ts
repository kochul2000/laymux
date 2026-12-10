/** 단일 pane과 스택 전체 핸들이 운반하는 슬롯 ID. */
export const PANE_DND_MIME = "application/x-laymux-pane";

/** dataTransfer 에 드래그 중인 paneId 를 기록한다. */
export function setPaneDragData(e: React.DragEvent, paneId: string): void {
  e.dataTransfer.setData(PANE_DND_MIME, paneId);
  e.dataTransfer.effectAllowed = "move";
}

/** dataTransfer 에서 드래그 중인 paneId 를 읽는다. 없으면 null. */
export function getPaneDragData(e: React.DragEvent): string | null {
  return e.dataTransfer.getData(PANE_DND_MIME) || null;
}

/**
 * 현재 드래그가 pane 드래그인지 판정한다.
 * dragover/drop 시점에는 보안상 getData 가 빈 문자열을 돌려줄 수 있으므로 `types` 로 판정한다.
 * (`types` 는 브라우저에서 항상 제공되지만, 일부 테스트 스텁에는 없을 수 있어 방어한다.)
 */
export function isPaneDrag(e: React.DragEvent): boolean {
  return e.dataTransfer.types?.includes(PANE_DND_MIME) ?? false;
}

/**
 * Dragging one stacked layer (a pane stack tab, ADR-0297). Dropped on a tab it
 * reorders or moves to that position; dropped on another slot it joins that
 * slot's stack.
 */
export const LAYER_DND_MIME = "application/x-laymux-layer";

export function isWorkspacePaneDrag(e: React.DragEvent): boolean {
  return isPaneDrag(e) || (e.dataTransfer.types?.includes(LAYER_DND_MIME) ?? false);
}

export function setLayerDragData(e: React.DragEvent, layerId: string): void {
  e.dataTransfer.setData(LAYER_DND_MIME, layerId);
  e.dataTransfer.effectAllowed = "move";
}

export function getLayerDragData(e: React.DragEvent): string | null {
  return e.dataTransfer.getData(LAYER_DND_MIME) || null;
}
