/**
 * Names what a pane drag carries — one stack tab or the whole stack (ADR-0392).
 *
 * The unit is fixed when the drag starts, so the drag image shows it at once and
 * drop targets can repeat it. dataTransfer payloads are unreadable during
 * dragover, hence the module-level record of the drag in flight.
 */
export type PaneDragUnit = "tab" | "stack";

export interface PaneDragLabel {
  unit: PaneDragUnit;
  text: string;
}

let current: PaneDragLabel | null = null;

function clear(): void {
  current = null;
  window.removeEventListener("dragend", clear, true);
  window.removeEventListener("drop", clearAfterDrop, true);
}

// Drop targets read the label during their own drop handler; clear afterwards.
function clearAfterDrop(): void {
  window.setTimeout(clear, 0);
}

/** Record the drag's unit and replace the browser's snapshot with a labelled chip. */
export function beginPaneDragLabel(e: React.DragEvent, label: PaneDragLabel): void {
  clear();
  current = label;
  // The source element can unmount on drop, so its own dragend never reaches us.
  window.addEventListener("dragend", clear, true);
  window.addEventListener("drop", clearAfterDrop, true);
  if (typeof e.dataTransfer.setDragImage !== "function") return;
  const chip = document.createElement("div");
  chip.className = "pane-drag-chip";
  chip.dataset.unit = label.unit;
  chip.textContent = label.text;
  document.body.appendChild(chip);
  e.dataTransfer.setDragImage(chip, -12, -10);
  // The browser snapshots the chip synchronously; it must not stay in the page.
  window.setTimeout(() => chip.remove(), 0);
}

/** The drag in flight, if it was started with a label. */
export function currentPaneDragLabel(): PaneDragLabel | null {
  return current;
}
